// Everything that knows Claude Code's transcript format lives in this file.
// The format is not a published standard, so when a Claude Code update breaks
// something, this is the place to fix. Files are only ever opened for reading.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const CHUNK = 4 * 1024 * 1024;
const KNOWN = new Set(`session-owner api-request-route queue-operation user attachment
file-history-snapshot atis-latch last-prompt api-request-shape api-request-blob api-request ai-title
call-started tools-used assistant system file-history-delta cost-state mode pr-link
artifact-autoreact-ledger artifact-comment-monitor permission-mode isolation-latch custom-title summary
agent-name agent-color agent-setting progress`.split(/\s+/));

export function listTranscripts(root) {
  const out = [];
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.jsonl')) {
        try {
          const s = fs.statSync(p);
          out.push({ path: p, size: s.size, born: s.birthtimeMs });
        } catch { /* deleted between listing and stat */ }
      }
    }
  };
  walk(root);
  return out.sort((a, b) => a.born - b.born);
}

/** Calls fn with whole lines only, a few MB at a time. Returns where to continue next time. */
export async function eachChunk(file, offset, size, fn) {
  const fh = await fs.promises.open(file, 'r');
  try {
    let parts = []; // pieces of a line that is not finished yet
    let pos = offset;
    let done = offset;
    while (pos < size) {
      const buf = Buffer.allocUnsafe(Math.min(CHUNK, size - pos));
      const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
      if (!bytesRead) break;
      pos += bytesRead;
      const got = buf.subarray(0, bytesRead);
      const cut = got.lastIndexOf(10) + 1;
      if (cut) {
        const data = Buffer.concat([...parts, got.subarray(0, cut)]);
        const end = done + data.length;
        fn(data, end, data.length);
        done = end;
        parts = [];
      }
      parts.push(got.subarray(cut));
      await new Promise(setImmediate); // keep the page responsive during long reads
    }
    return done;
  } finally { await fh.close(); }
}

const clip = (s, n = 90) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, n) : '');

/** A short hint about a step. Sent to the page on request, never stored. */
export function labelFor(input) {
  if (!input || typeof input !== 'object') return '';
  const file = input.file_path || input.notebook_path;
  if (typeof file === 'string') return clip(file.split(/[\\/]/).pop());
  if (input.description) return clip(input.description);
  if (input.skill) return clip(input.skill);
  if (typeof input.url === 'string') { try { return new URL(input.url).host; } catch { return ''; } }
  return '';
}

export function isPrompt(o) {
  if (o.isSidechain || o.isMeta || o.isCompactSummary) return false;
  if (o.origin?.kind && o.origin.kind !== 'human') return false;
  const c = o.message?.content;
  if (Array.isArray(c) && c.some((b) => b.type === 'tool_result')) return false;
  const text = typeof c === 'string' ? c : c?.find?.((b) => b.type === 'text')?.text ?? '';
  return !/^\s*(\[Request interrupted|<(local-command|command-|task-notification|system-reminder|bash-))/.test(text);
}

export class Reader {
  constructor(db, root) {
    this.db = db;
    this.root = root;
    this.labels = new Map(); // steps still running: tool id -> hint, memory only
    this.recent = new Map(); // chat -> its last steps as fingerprints, to notice repeats. Memory only
    this.metaSeen = new Map();
    this.progress = { ready: false, done: 0, total: 0 };
    const p = (sql) => db.prepare(sql);
    this.q = {
      getFile: p('SELECT offset FROM files WHERE path=?'),
      setFile: p('INSERT INTO files VALUES(?,?) ON CONFLICT(path) DO UPDATE SET offset=excluded.offset'),
      session: p(`INSERT INTO sessions(id,project,branch,version,first_ts,last_ts) VALUES(?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET project=COALESCE(project,excluded.project),
        branch=COALESCE(excluded.branch,branch), version=COALESCE(excluded.version,version),
        first_ts=MIN(COALESCE(first_ts,excluded.first_ts),excluded.first_ts),
        last_ts=MAX(COALESCE(last_ts,0),excluded.last_ts)`),
      stub: p('INSERT OR IGNORE INTO sessions(id) VALUES(?)'),
      title: p('UPDATE sessions SET title=?, title_rank=? WHERE id=? AND title_rank<=?'),
      pr: p('UPDATE sessions SET pr_url=? WHERE id=?'),
      message: p(`INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
        output=excluded.output WHERE excluded.output>output`),
      tool: p('INSERT OR IGNORE INTO tools(id,session_id,agent_id,name,ts) VALUES(?,?,?,?,?)'),
      called: p('UPDATE tools SET called_ts=? WHERE id=? AND called_ts IS NULL'),
      result: p('UPDATE tools SET end_ts=?, error=? WHERE id=? AND end_ts IS NULL'),
      event: p('INSERT OR IGNORE INTO events VALUES(?,?,?,?)'),
      agentSeen: p(`INSERT INTO agents(id,session_id,first_ts,last_ts) VALUES(?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET first_ts=MIN(COALESCE(first_ts,excluded.first_ts),excluded.first_ts),
        last_ts=MAX(COALESCE(last_ts,0),excluded.last_ts)`),
      agentMeta: p(`INSERT INTO agents(id,session_id,type,description,tool_use_id,finished) VALUES(?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET type=excluded.type, description=excluded.description,
        tool_use_id=excluded.tool_use_id, finished=excluded.finished`),
      issue: p('INSERT INTO issues VALUES(?,1) ON CONFLICT(kind) DO UPDATE SET count=count+1'),
    };
  }

  line(text) {
    let o;
    try { o = JSON.parse(text); } catch { this.q.issue.run('unreadable line'); return; }
    const q = this.q;
    const sid = o.sessionId;
    if (!KNOWN.has(o.type)) q.issue.run(`new record type: ${clip(String(o.type), 40)}`);
    if (!sid) return;
    const ts = Date.parse(o.timestamp) || null;

    switch (o.type) {
      case 'assistant': case 'user': case 'system': break;
      case 'ai-title': q.stub.run(sid); q.title.run(clip(o.aiTitle, 140), 1, sid, 1); return;
      case 'custom-title': q.stub.run(sid); q.title.run(clip(o.customTitle, 140), 2, sid, 2); return;
      case 'pr-link': q.stub.run(sid); if (/^https:\/\//.test(o.prUrl)) q.pr.run(o.prUrl, sid); return;
      case 'call-started': if (ts) q.called.run(ts, o.toolUseId ?? ''); return;
      default: return;
    }
    if (!ts) return;
    const agent = o.isSidechain ? o.agentId ?? null : null;
    q.session.run(sid, o.cwd ?? null, o.gitBranch && o.gitBranch !== 'HEAD' ? o.gitBranch : null, o.version ?? null, ts, ts);
    if (agent) q.agentSeen.run(agent, sid, ts, ts);

    if (o.type === 'system') {
      const kind = { compact_boundary: 'compact', api_error: 'api_error' }[o.subtype];
      if (kind) q.event.run(o.uuid, sid, ts, kind);
      return;
    }
    const content = o.message?.content;
    if (o.type === 'user') {
      if (Array.isArray(content)) for (const b of content) {
        if (b.type !== 'tool_result') continue;
        q.result.run(ts, b.is_error ? 1 : 0, b.tool_use_id);
        this.labels.delete(b.tool_use_id);
      }
      if (isPrompt(o)) q.event.run(o.uuid, sid, ts, 'prompt');
      return;
    }

    const model = o.message?.model;
    if (model === '<synthetic>') return; // written by Claude Code itself, not a real reply
    const u = o.message?.usage;
    if (!u || !model || !o.message.id) { q.issue.run('reply without usage data'); return; }
    // One reply is written as several rows with the same id and the same usage.
    // The id is the key, so each reply is counted once.
    q.message.run(o.message.id, sid, agent, ts, model, u.input_tokens || 0, u.output_tokens || 0,
      u.cache_read_input_tokens || 0, u.cache_creation_input_tokens || 0);
    if (Array.isArray(content)) for (const b of content) {
      if (b.type !== 'tool_use') continue;
      q.tool.run(b.id, sid, agent, clip(b.name, 80), ts);
      this.labels.set(b.id, labelFor(b.input));
      if (Date.now() - ts < 3_600_000) {
        const list = this.recent.get(sid) ?? this.recent.set(sid, []).get(sid);
        if (!list.some((x) => x.id === b.id)) list.push({ id: b.id, ts, agent, name: clip(b.name, 80), key: crypto.createHash('sha1').update(`${b.name}\n${JSON.stringify(b.input)}`).digest('base64') });
        if (list.length > 150) list.splice(0, list.length - 150);
      }
    }
  }

  /** Read only what was added since last time. Returns true if anything was read. */
  async file({ path: file, size }) {
    let offset = this.q.getFile.get(file)?.offset ?? 0;
    if (size < offset) offset = 0; // file was rewritten; ids stop double counting
    if (size === offset) return false;
    await eachChunk(file, offset, size, (data, end, read) => {
      this.db.exec('BEGIN');
      try {
        for (const l of data.toString('utf8').split('\n')) if (l.trim()) this.line(l);
        this.q.setFile.run(file, end);
        this.db.exec('COMMIT');
      } catch (e) { this.db.exec('ROLLBACK'); throw e; }
      this.progress.done += read;
    });
    return true;
  }

  meta(file) {
    const m = file.match(/([0-9a-f-]{36})[\\/]subagents[\\/].*agent-([^\\/]+)\.jsonl$/);
    if (!m) return false;
    const p = file.replace(/\.jsonl$/, '.meta.json');
    try {
      const { mtimeMs } = fs.statSync(p);
      if (this.metaSeen.get(p) === mtimeMs) return false;
      const j = JSON.parse(fs.readFileSync(p, 'utf8'));
      this.q.agentMeta.run(m[2], m[1], j.agentType ?? null, clip(j.description), j.toolUseId ?? null, j.finished ? 1 : 0);
      this.metaSeen.set(p, mtimeMs);
      return true;
    } catch { return false; }
  }

  async scan() {
    const files = listTranscripts(this.root);
    if (!this.progress.ready) {
      this.progress.total = files.reduce((n, f) => n + Math.max(0, f.size - (this.q.getFile.get(f.path)?.offset ?? 0)), 0);
    }
    let changed = false;
    for (const f of files) {
      try {
        if (await this.file(f)) changed = true;
        if (this.meta(f.path)) changed = true;
      } catch (e) {
        // A locked or vanished file is retried on the next scan.
        if (!['ENOENT', 'EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e;
      }
    }
    this.progress.ready = true;
    return changed;
  }
}

/** Step hints for one session, read from the transcripts on request and kept in memory only. */
const hintCache = new Map(); // file -> { offset, labels }, most recent files last
export async function readLabels(root, sessionId) {
  const out = {};
  for (const f of listTranscripts(root)) {
    if (!f.path.includes(sessionId)) continue;
    let c = hintCache.get(f.path);
    if (!c || f.size < c.offset) c = { offset: 0, labels: {} };
    hintCache.delete(f.path);
    hintCache.set(f.path, c);
    c.offset = await eachChunk(f.path, c.offset, f.size, (data) => {
      // Only parse lines that hold a tool call. Transcripts can be hundreds of MB.
      for (let hit = data.indexOf('"tool_use"'); hit !== -1;) {
        const from = data.lastIndexOf(10, hit) + 1;
        const to = data.indexOf(10, hit);
        try {
          const o = JSON.parse(data.toString('utf8', from, to));
          if (o.type === 'assistant') for (const b of o.message.content) if (b.type === 'tool_use') c.labels[b.id] = labelFor(b.input);
        } catch { /* not a record we understand */ }
        hit = data.indexOf('"tool_use"', to);
      }
    });
    Object.assign(out, c.labels);
  }
  while (hintCache.size > 60) hintCache.delete(hintCache.keys().next().value);
  return out;
}

/** What takes up space in one chat since it was last shortened, biggest first. Sizes are estimates. */
export async function readFills(root, sessionId) {
  const f = listTranscripts(root).find((x) => path.basename(x.path) === `${sessionId}.jsonl`);
  if (!f) return null;
  let rows = new Map(), names = new Map(), seen = new Set();
  const add = (what, label, chars) => { if (!chars) return; const k = `${what}\n${label}`, r = rows.get(k) ?? { what, label, tokens: 0, times: 0 }; r.tokens += chars / 4; r.times++; rows.set(k, r); };
  // A picture is counted as about 1,500 tokens, not by the size of its file.
  const size = (c) => (typeof c === 'string' ? c.length : Array.isArray(c) ? c.reduce((n, b) => n + (b.type === 'text' ? b.text?.length ?? 0 : b.type === 'image' ? 6000 : 0), 0) : 0);
  await eachChunk(f.path, 0, f.size, (data) => {
    for (const l of data.toString('utf8').split('\n')) {
      if (l.includes('"compact_boundary"')) { try { if (JSON.parse(l).subtype === 'compact_boundary') { rows = new Map(); names = new Map(); } } catch { /* not a record */ } continue; }
      if (!l.includes('"message"')) continue;
      let o;
      try { o = JSON.parse(l); } catch { continue; }
      if (o.isSidechain || !o.message || (o.uuid && seen.has(o.uuid))) continue;
      seen.add(o.uuid);
      const c = o.message.content;
      if (o.type === 'assistant' && Array.isArray(c)) for (const b of c) {
        if (b.type === 'tool_use') { names.set(b.id, [clip(b.name, 80), labelFor(b.input)]); add('said', '', JSON.stringify(b.input ?? {}).length); } else if (b.type === 'text') add('said', '', b.text?.length);
      } else if (o.type === 'user') {
        if (Array.isArray(c)) for (const b of c) if (b.type === 'tool_result') { const [n, label] = names.get(b.tool_use_id) ?? ['Tool', '']; add(n, label, size(b.content)); }
        add(o.isCompactSummary ? 'summary' : 'asked', '', size(Array.isArray(c) ? c.filter((b) => b.type !== 'tool_result') : c));
      }
    }
  });
  const all = [...rows.values()].sort((a, b) => b.tokens - a.tokens);
  return { total: Math.round(all.reduce((n, r) => n + r.tokens, 0)), rows: all.slice(0, 60).map((r) => ({ ...r, tokens: Math.round(r.tokens) })) };
}

const folder = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));

/** Claude Code keeps a small status file per open session. ownDir is where our own limits check runs, which is not your work. */
export function readLive(claudeDir, ownDir) {
  const dir = path.join(claudeDir, 'sessions');
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const n of names) {
    if (!/^\d+\.json$/.test(n)) continue; // skips the .key files beside them
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
      if (ownDir && j.cwd && folder(j.cwd) === folder(ownDir)) continue;
      try { process.kill(j.pid, 0); } catch (e) { if (e.code !== 'EPERM') continue; } // signal 0 only checks it exists
      out.push({ id: j.sessionId, status: j.status, since: j.statusUpdatedAt, cwd: j.cwd, name: j.name, pid: j.pid, start: j.procStart });
    } catch { /* being rewritten */ }
  }
  return out;
}
