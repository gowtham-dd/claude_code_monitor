const MIN = 60_000;
export const SLOW_MS = MIN;
const WAITS_FOR_YOU = new Set(['AskUserQuestion', 'ExitPlanMode']);

export const midnight = (now, back = 0) => { const d = new Date(now); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - back); return d.getTime(); };

// "written" is the number of tokens Claude wrote, the plainest measure of how much it did.
const SESSION_ROWS = `SELECT s.id, s.project, COALESCE(NULLIF(s.title,''),'Untitled session') title, s.branch, s.first_ts, s.last_ts, s.pr_url,
  (SELECT COALESCE(SUM(output),0) FROM messages WHERE session_id=s.id) written,
  (SELECT COUNT(*) FROM tools WHERE session_id=s.id) tools,
  (SELECT COALESCE(SUM(error),0) FROM tools WHERE session_id=s.id) errors FROM sessions s`;

export function now(db, live, labels, t = Date.now()) {
  const lastPrompt = db.prepare("SELECT MAX(ts) ts FROM events WHERE session_id=? AND kind='prompt'");
  const row = db.prepare(`${SESSION_ROWS} WHERE s.id=?`);
  const openTools = db.prepare('SELECT id,name,agent_id,ts,called_ts FROM tools WHERE session_id=? AND end_ts IS NULL AND ts>=? ORDER BY ts');
  const agents = db.prepare('SELECT * FROM agents WHERE session_id=? AND last_ts>=? ORDER BY first_ts');
  const active = live.map((l) => {
    const s = row.get(l.id) ?? { id: l.id, project: l.cwd, title: l.name || 'New session', written: 0, tools: 0, errors: 0 };
    const since = lastPrompt.get(l.id)?.ts ?? 0;
    const busy = l.status === 'busy' || l.status === 'waiting';
    const steps = busy ? openTools.all(l.id, since).map((x) => ({
      name: x.name, label: labels.get(x.id) ?? '', since: x.called_ts ?? x.ts, agent: x.agent_id,
      waiting: WAITS_FOR_YOU.has(x.name) })) : [];
    const subs = agents.all(l.id, since).map((a) => ({
      id: a.id, tool: a.tool_use_id, type: a.type, description: a.description, first_ts: a.first_ts, last_ts: a.last_ts,
      state: a.finished ? 'done' : !busy ? 'ended' : t - a.last_ts > 10 * MIN ? 'quiet' : 'running' }));
    const quiet = t - Math.max(s.last_ts ?? 0, l.since ?? 0);
    let state = 'working';
    if (l.status === 'idle') state = 'idle';
    else if (!busy) state = 'other';
    else if (l.status === 'waiting' || steps.some((x) => x.waiting)) state = 'needs-you';
    else if (quiet > 5 * MIN) state = 'quiet';
    return { ...s, state, raw: l.status, since: l.since, quiet, steps, subs };
  });
  const order = { 'needs-you': 0, quiet: 1, other: 2, working: 3, idle: 4 };
  active.sort((a, b) => order[a.state] - order[b.state] || (b.last_ts ?? 0) - (a.last_ts ?? 0));
  const ids = new Set(live.map((l) => l.id));
  const recent = db.prepare(`${SESSION_ROWS} WHERE s.last_ts IS NOT NULL ORDER BY s.last_ts DESC LIMIT 20`).all()
    .filter((s) => !ids.has(s.id)).slice(0, 8);
  return { active, recent };
}

export function activity(db, { days = 30, project = null } = {}, t = Date.now()) {
  const from = days ? midnight(t, days - 1) : 0;
  const base = 'FROM messages m JOIN sessions s ON s.id=m.session_id WHERE m.ts>=:from AND (:project IS NULL OR lower(s.project)=:project)';
  const args = { from, project: project ? project.toLowerCase() : null };
  const all = (sql) => db.prepare(sql).all(args);
  const total = all(`SELECT COALESCE(SUM(output),0) written, COUNT(*) replies, COUNT(DISTINCT m.session_id) sessions, MIN(m.ts) first ${base}`)[0];
  return {
    from: days ? from : total.first, to: t, total,
    history_from: db.prepare('SELECT MIN(ts) t FROM messages').get().t,
    daily: all(`SELECT strftime('%Y-%m-%d', m.ts/1000, 'unixepoch', 'localtime') day, model, SUM(output) written ${base} GROUP BY 1,2 ORDER BY 1`),
    models: all(`SELECT model, COUNT(*) replies, SUM(input) input, SUM(output) written, SUM(cache_read) cache_read, SUM(cache_write) cache_write ${base} GROUP BY model ORDER BY written DESC`),
    projects: all(`SELECT MAX(s.project) project, COUNT(DISTINCT s.id) sessions, SUM(output) written ${base} GROUP BY lower(s.project) ORDER BY written DESC`),
    top: all(`SELECT s.id, COALESCE(NULLIF(s.title,''),'Untitled session') title, s.project, SUM(output) written, MAX(m.ts) last_ts ${base} GROUP BY s.id ORDER BY written DESC LIMIT 10`),
    allProjects: db.prepare('SELECT MAX(project) project FROM sessions WHERE project IS NOT NULL GROUP BY lower(project) ORDER BY 1').all().map((r) => r.project),
  };
}

/** Folders you have used Claude in, most recent first. */
export const projects = (db) => db.prepare('SELECT MAX(project) project FROM sessions WHERE project IS NOT NULL GROUP BY lower(project) ORDER BY MAX(last_ts) DESC').all().map((r) => r.project);
export const sessionPlace = (db, id) => db.prepare("SELECT project, COALESCE(NULLIF(title,''),'Untitled session') title FROM sessions WHERE id=?").get(id);

/** Chats that did something in a period, busiest first. */
export const chatsBetween = (db, from, to) => db.prepare(`SELECT s.id, s.project, COALESCE(NULLIF(s.title,''),'Untitled session') title, SUM(m.output) written, COUNT(*) replies, MAX(m.ts) last_ts
  FROM messages m JOIN sessions s ON s.id=m.session_id WHERE m.ts>=? AND m.ts<? GROUP BY s.id ORDER BY written DESC`).all(from, to);

export const sessions = (db) => db.prepare(`${SESSION_ROWS} WHERE s.last_ts IS NOT NULL ORDER BY s.last_ts DESC`).all();

export function session(db, id) {
  const s = db.prepare(`${SESSION_ROWS} WHERE s.id=?`).get(id);
  if (!s) return null;
  const events = db.prepare('SELECT ts,kind FROM events WHERE session_id=? ORDER BY ts').all(id);
  const msgs = db.prepare('SELECT ts,agent_id,output,input+cache_read+cache_write context FROM messages WHERE session_id=? ORDER BY ts').all(id);
  const tools = db.prepare('SELECT id,name,agent_id,ts,called_ts,end_ts,error FROM tools WHERE session_id=? ORDER BY ts').all(id);
  const agents = db.prepare(`SELECT a.id,a.type,a.description,a.finished,a.first_ts,a.last_ts,
    (SELECT COALESCE(SUM(output),0) FROM messages WHERE agent_id=a.id) written, (SELECT COUNT(*) FROM tools WHERE agent_id=a.id) tools
    FROM agents a WHERE a.session_id=? ORDER BY a.first_ts`).all(id);

  // Group everything under the prompt that caused it.
  const prompts = events.filter((e) => e.kind === 'prompt').map((e) => e.ts);
  const firstTs = Math.min(msgs[0]?.ts ?? Infinity, tools[0]?.ts ?? Infinity);
  const early = firstTs < (prompts[0] ?? Infinity);
  const turns = [...(early ? [firstTs] : []), ...prompts].map((ts, i) => (
    { n: early ? i : i + 1, start: early && i === 0, ts, end: ts, written: 0, context: 0, errors: 0, slow: 0, steps: [] }));
  const at = (ts) => { let lo = 0, hi = turns.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (turns[mid].ts <= ts) lo = mid; else hi = mid - 1; } return turns[lo]; };
  for (const m of msgs) {
    const x = at(m.ts); x.written += m.output; x.end = Math.max(x.end, m.ts);
    if (!m.agent_id) x.context = Math.max(x.context, m.context);
  }
  const byTool = new Map();
  for (const k of tools) {
    const x = at(k.ts);
    const waits = WAITS_FOR_YOU.has(k.name);
    const ms = k.end_ts ? Math.max(0, k.end_ts - (k.called_ts ?? k.ts)) : null;
    const slow = !waits && ms >= SLOW_MS;
    x.steps.push({ id: k.id, kind: 'tool', name: k.name, ts: k.ts, ms, error: !!k.error, slow, waits, sub: !!k.agent_id });
    x.errors += k.error; x.slow += slow ? 1 : 0; x.end = Math.max(x.end, k.end_ts ?? k.ts);
    const g = byTool.get(k.name) ?? { name: k.name, count: 0, errors: 0, ms: 0, waits };
    g.count++; g.errors += k.error; g.ms += ms ?? 0; byTool.set(k.name, g);
  }
  if (turns.length) for (const e of events) if (e.kind !== 'prompt') at(e.ts).steps.push({ kind: e.kind, ts: e.ts });
  for (const x of turns) x.steps.sort((a, b) => a.ts - b.ts);
  return {
    ...s, turns, agents, tools_by_name: [...byTool.values()].sort((a, b) => b.ms - a.ms),
    working_ms: turns.reduce((n, x) => n + (x.end - x.ts), 0),
    peak_context: Math.max(0, ...turns.map((x) => x.context)),
    compactions: events.filter((e) => e.kind === 'compact').length,
  };
}

export const issues = (db) => db.prepare('SELECT kind,count FROM issues ORDER BY count DESC').all();
