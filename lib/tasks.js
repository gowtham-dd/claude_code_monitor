// Chats you start from the page. Each one is a normal Claude Code run on this PC,
// signed in as you, that asks the page before it changes anything.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';

const PRINT = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--permission-prompt-tool', 'stdio', '--permission-mode', 'manual'];

/** Drops what another Claude session may have left behind, so a chat never thinks it belongs to that one. */
export function cleanEnv(env = process.env) {
  const out = { ...env };
  for (const k of Object.keys(out)) if (/^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_AGENT_SDK_VERSION|CLAUDE_CODE_(CHILD|SESSION|MESSAGING|ENTRYPOINT|EXECPATH|HOST|STARTER|EMIT|STARTUP|QUESTION|ENABLE_SDK).*)$/.test(k)) delete out[k];
  return out;
}

const shorten = (s, n = 60) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n).replace(/\s+\S*$/, '')}…` : t;
};

export class Tasks {
  constructor({ asks, onChange = () => {}, command = process.env.CLAUDE_PATH || 'claude', prefix = [], extra = [] }) {
    Object.assign(this, { asks, onChange, command, prefix, extra });
    this.map = new Map();
    this.notes = []; // chats that stopped with a problem
  }

  has(id) { return this.map.has(id); }

  /** Claude's status file does not say when these chats finish a message, so it is taken from their output. */
  busy(id) { const t = this.map.get(id); return t && { on: t.busy, since: t.since }; }
  mark(t, on) { if (t.busy === on) return; t.busy = on; t.since = Date.now(); this.onChange(); }

  /** from: continue that chat. copy: continue it as a new chat and leave the first one alone. */
  start({ project, text, from = null, copy = false, images = [] }) {
    const id = from && !copy ? from : crypto.randomUUID();
    const title = shorten(text);
    const args = [...this.prefix, ...PRINT, ...this.extra];
    if (from) args.push('--resume', from);
    if (from && copy) args.push('--fork-session');
    if (!from || copy) args.push('--session-id', id, `--name=${title}`);
    const child = spawn(this.command, args, { cwd: project, env: cleanEnv(), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const t = { id, project, title, child, asks: new Map(), replies: new Map(), err: '', closing: false, busy: false, since: Date.now() };
    this.map.set(id, t);
    let rest = '';
    child.stdout.setEncoding('utf8').on('data', (d) => {
      const lines = (rest + d).split('\n');
      rest = lines.pop();
      for (const l of lines) { let m; try { m = JSON.parse(l); } catch { continue; } this.message(t, m); }
    });
    child.stderr.setEncoding('utf8').on('data', (d) => { t.err = (t.err + d).slice(-600); });
    child.stdin.on('error', () => {}); // it closed first; 'close' below reports it
    child.on('error', (e) => { t.err = e.code === 'ENOENT' ? 'Claude Code was not found on this PC.' : e.message; });
    child.on('close', (code) => {
      if (this.map.get(id) === t) this.map.delete(id);
      for (const a of t.asks.values()) this.asks.drop(a, false);
      if (code && !t.closing) this.note(t, t.err.trim() || 'Claude stopped unexpectedly.');
      this.onChange();
    });
    this.send(id, text, images);
    return id;
  }

  note(t, text) {
    this.notes = [...this.notes, { id: crypto.randomUUID(), session: t.id, title: t.title, text: String(text).slice(0, 600) }].slice(-5);
  }

  message(t, m) {
    if (m.type === 'control_request') {
      const r = m.request ?? {};
      if (r.subtype !== 'can_use_tool') return this.write(t, { type: 'control_response', response: { subtype: 'error', request_id: m.request_id, error: 'Not supported here' } });
      const a = this.asks.add({
        session: t.id, agent: r.agent_id ?? null, project: t.project, tool: r.tool_name, input: r.input, suggestions: r.permission_suggestions,
        respond: (d) => { t.asks.delete(m.request_id); this.write(t, { type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: d } }); },
      });
      t.asks.set(m.request_id, a.id);
    } else if (m.type === 'control_response') {
      t.replies.get(m.response?.request_id)?.(m.response);
    } else if (m.type === 'control_cancel_request') {
      this.asks.drop(t.asks.get(m.request_id), false);
      t.asks.delete(m.request_id);
    } else if (m.type === 'result') {
      if (m.is_error && !t.stopping) { this.note(t, m.result || m.errors?.join(' ') || 'Claude stopped with an error.'); }
      t.stopping = false;
      this.mark(t, false);
      this.onChange();
    } else if (m.type === 'assistant') this.mark(t, true);
  }

  write(t, o) { if (t.child.stdin.writable) t.child.stdin.write(`${JSON.stringify(o)}\n`); }

  /** images: [{ type: 'image/png', data }] */
  send(id, text, images = []) {
    const t = this.map.get(id);
    if (!t || t.closing) return false;
    this.write(t, { type: 'user', message: { role: 'user', content: images.length ? [{ type: 'text', text }, ...images.map((x) => ({ type: 'image', source: { type: 'base64', media_type: x.type, data: x.data.toString('base64') } }))] : text } });
    this.mark(t, true);
    return true;
  }

  /** Resolves once a chat that is being closed has fully ended. */
  ended(id) {
    const t = this.map.get(id);
    return t?.closing ? new Promise((r) => t.child.once('close', r)) : null;
  }

  /** Stops the current work but keeps the chat open. */
  stop(id) {
    const t = this.map.get(id);
    if (!t) return false;
    t.stopping = true;
    this.write(t, { type: 'control_request', request_id: crypto.randomUUID(), request: { subtype: 'interrupt' } });
    return true;
  }

  /** Stops one subagent and lets the rest of the chat go on. */
  stopAgent(id, agent) {
    const t = this.map.get(id);
    if (!t) return Promise.resolve(false);
    const request_id = crypto.randomUUID();
    return new Promise((ok, no) => {
      const timer = setTimeout(() => { t.replies.delete(request_id); no(new Error('Claude did not answer. Stop the whole chat instead.')); }, 10_000);
      t.replies.set(request_id, (r) => { clearTimeout(timer); t.replies.delete(request_id); if (r.subtype === 'success') ok(true); else no(new Error('This subagent could not be stopped alone. It may have finished. You can stop the whole chat instead.')); });
      this.write(t, { type: 'control_request', request_id, request: { subtype: 'stop_task', task_id: agent } });
    });
  }

  close(id) {
    const t = this.map.get(id);
    if (!t) return false;
    this.stop(id);
    t.closing = true;
    t.child.stdin.end();
    const kill = setTimeout(() => t.child.kill(), 8000);
    kill.unref();
    t.child.once('close', () => clearTimeout(kill));
    return true;
  }

  async closeAll() {
    await Promise.all([...this.map.values()].map((t) => new Promise((r) => { t.child.once('close', r); this.close(t.id); })));
  }
}
