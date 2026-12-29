// Finds chats that use far more tokens than they should, and says why in plain words.
// Everything is worked out from numbers already in the database. Nothing is sent to Claude.
import { midnight } from './queries.js';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export const BIG = 300_000; // tokens sent with every step
const HOLD = 10 * MIN; // a warning stays this long after the cause was last seen

// Tokens do not weigh the same: reading saved history is cheap, writing is not, and small models
// are lighter. The weights follow Anthropic's public price ratios. How the subscription limits
// count is not published, so shares are estimates.
const MODEL = "(CASE WHEN m.model LIKE '%haiku%' THEN 0.1 WHEN m.model LIKE '%sonnet%' THEN 0.5 WHEN m.model LIKE '%fable%' OR m.model LIKE '%mythos%' THEN 2 ELSE 1 END)";
const PART = { history: `m.cache_read*0.05*${MODEL}`, fresh: `(m.input+m.cache_write*2)*${MODEL}`, writing: `m.output*5*${MODEL}` };
const USE = `(${PART.history}+${PART.fresh}+${PART.writing})`;
// The whole history was sent again instead of being read from Claude's short-term memory.
const RESENT = 'm.cache_write>=100000 AND m.cache_read<m.cache_write*0.25';

const at = (sorted, f) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * f))] ?? 0;
export const short = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(Math.round(n)));

/** Who used how much since a moment, biggest first. Subagents are listed inside their chat. */
export function spending(db, from, to = Number.MAX_SAFE_INTEGER) {
  const rows = db.prepare(`SELECT m.session_id id, m.agent_id agent, SUM(${USE}) use, SUM(${PART.history}) history, SUM(${PART.fresh}) fresh, SUM(${PART.writing}) writing,
    SUM(m.output) written, COUNT(*) replies, SUM(CASE WHEN ${RESENT} THEN 1 ELSE 0 END) resent, MAX(m.ts) last_ts FROM messages m WHERE m.ts>=? AND m.ts<=? GROUP BY 1,2`).all(from, to);
  const place = db.prepare("SELECT project, COALESCE(NULLIF(title,''),'Untitled session') title FROM sessions WHERE id=?");
  const agent = db.prepare('SELECT type, description, finished FROM agents WHERE id=?');
  const context = db.prepare('SELECT input+cache_read+cache_write c FROM messages WHERE session_id=? AND agent_id IS NULL AND ts<=? ORDER BY ts DESC LIMIT 1');
  const total = rows.reduce((n, r) => n + r.use, 0);
  const chats = new Map();
  for (const r of rows) {
    let c = chats.get(r.id);
    if (!c) chats.set(r.id, c = { id: r.id, ...place.get(r.id), context: context.get(r.id, to)?.c ?? 0, use: 0, history: 0, fresh: 0, writing: 0, written: 0, replies: 0, resent: 0, last_ts: 0, agents: [] });
    for (const k of ['use', 'history', 'fresh', 'writing', 'written', 'replies', 'resent']) c[k] += r[k];
    c.last_ts = Math.max(c.last_ts, r.last_ts);
    if (r.agent) c.agents.push({ id: r.agent, ...agent.get(r.agent), use: r.use, share: r.use / (total || 1), written: r.written, replies: r.replies });
  }
  const list = [...chats.values()].sort((a, b) => b.use - a.use);
  for (const c of list) { c.share = c.use / (total || 1); c.agents.sort((a, b) => b.use - a.use); }
  return { total, chats: list };
}

/** What is normal for you: ten busy minutes of one chat, and a whole day. */
export function usual(db, t = Date.now()) {
  const from = t - 30 * DAY, today = midnight(t);
  const tens = db.prepare(`SELECT SUM(${USE}) u FROM messages m WHERE m.ts>=? AND m.ts<? GROUP BY m.session_id, m.ts/600000 ORDER BY u`).all(from, today).map((r) => r.u);
  const days = db.prepare(`SELECT SUM(${USE}) u FROM messages m WHERE m.ts>=? AND m.ts<? GROUP BY date(m.ts/1000,'unixepoch','localtime') ORDER BY u`).all(from, today).map((r) => r.u);
  return { ten: tens.length >= 50 ? at(tens, 0.95) : null, day: days.length >= 5 ? at(days, 0.5) : null, busyDay: days.length >= 5 ? at(days, 0.9) : null };
}

export class Watch {
  constructor(db, recent = new Map()) { Object.assign(this, { db, recent, now: new Map(), hidden: new Map(), samples: [], normal: null, normalAt: 0 }); }

  /** Remembers each limits check, to see how fast a limit is being used up. */
  sample(limits, t = Date.now()) {
    if (!limits?.length || t - (this.samples.at(-1)?.t ?? 0) < MIN) return;
    this.samples.push({ t, limits });
    this.samples = this.samples.filter((s) => t - s.t < HOUR);
  }

  hide(id, t = Date.now()) { this.hidden.set(id, midnight(t, -1)); return this.now.delete(id); }
  list() { return [...this.now.values()].sort((a, b) => (a.level === 'tip') - (b.level === 'tip') || b.since - a.since); }

  /** active: the open chats, as the Live screen shows them. */
  check(active, t = Date.now()) {
    if (!this.normal || t - this.normalAt > HOUR) { this.normal = usual(this.db, t); this.normalAt = t; }
    const found = [...this.limits(t), ...this.day(t), ...active.flatMap((s) => this.chat(s, t))];
    const open = new Set(active.map((s) => s.id));
    for (const w of found) if (!(this.hidden.get(w.id) > t)) this.now.set(w.id, { ...w, since: this.now.get(w.id)?.since ?? t, seen: t });
    for (const [id, w] of this.now) if ((w.session && !open.has(w.session)) || t - w.seen > HOLD) this.now.delete(id);
    return this.list();
  }

  chat(s, t) {
    const out = [], busy = s.state !== 'idle';
    const add = (kind, level, title, text, advice, more) => out.push({ id: `${kind}:${s.id}${more?.agent ? `:${more.agent}` : ''}`, kind, level, session: s.id, chat: s.title, project: s.project, title, text, advice, ...more });
    const one = (sql, ...a) => this.db.prepare(sql).get(...a);
    const mins = (ms) => (ms < 2 * HOUR ? `${Math.round(ms / MIN)} minutes` : `${Math.floor(ms / HOUR)} hours`);

    const ten = one(`SELECT SUM(${USE}) u FROM messages m WHERE m.session_id=? AND m.ts>? AND m.ts<=?`, s.id, t - 10 * MIN, t).u ?? 0;
    if (this.normal.ten && ten > this.normal.ten * 2) add('fast', 'alert', 'Using tokens very fast', `In the last 10 minutes it used ${(ten / this.normal.ten).toFixed(1)} times as much as a very busy 10 minutes of yours.`, 'Check what it is doing. Stop it if you did not expect this.');

    if (busy) {
      const groups = new Map();
      for (const x of this.recent.get(s.id) ?? []) if (x.ts <= t && t - x.ts < 30 * MIN) { const k = x.agent ?? ''; groups.set(k, [...(groups.get(k) ?? []), x].slice(-12)); }
      for (const [agent, steps] of groups) {
        const count = new Map();
        for (const x of steps) count.set(x.key, [...(count.get(x.key) ?? []), x]);
        const most = [...count.values()].sort((a, b) => b.length - a.length)[0];
        if (most?.length >= 6) add('loop', 'alert', 'Repeating the same step', `${agent ? 'A subagent' : 'Claude'} did exactly the same step ${most.length} times in its last ${steps.length} steps (${most[0].name}).`, 'It may be going in circles. Stop it and tell it what to do differently.', agent ? { agent } : {});
      }
      const last = this.db.prepare('SELECT error, end_ts FROM tools WHERE session_id=? AND end_ts IS NOT NULL AND end_ts>? AND end_ts<=? ORDER BY end_ts DESC LIMIT 10').all(s.id, t - 30 * MIN, t);
      const bad = last.filter((x) => x.error).length;
      if (last.length === 10 && bad >= 7) add('errors', 'alert', 'Most steps are failing', `${bad} of its last 10 steps failed.`, 'Stop it and check the error in its messages.');
      const asked = one("SELECT MAX(ts) t FROM events WHERE session_id=? AND kind='prompt' AND ts<=?", s.id, t).t;
      if (asked && t - asked > 2 * HOUR && ten > 0) add('alone', 'alert', 'Working a long time without you', `It has been working for ${mins(t - asked)} since your last message.`, 'Check that it is still doing what you asked.');
      const subs = s.subs.filter((a) => a.state === 'running').length;
      if (subs >= 6) add('many', 'alert', 'Many subagents at once', `${subs} subagents are running. Each one uses tokens on its own.`, 'Stop it if you did not ask for this many.');
    }

    const recent = one('SELECT m.input+m.cache_read+m.cache_write c FROM messages m WHERE m.session_id=? AND m.agent_id IS NULL AND m.ts>? AND m.ts<=? ORDER BY m.ts DESC LIMIT 1', s.id, t - HOUR, t)?.c ?? 0;
    if (recent >= BIG) add('long', 'tip', 'This chat is very long', `Every step sends about ${short(recent)} tokens of old conversation again.`, 'Start a new chat for the next piece of work, or type /compact in this one.');
    const again = this.db.prepare(`SELECT m.cache_write w FROM messages m WHERE m.session_id=? AND m.agent_id IS NULL AND m.ts>? AND m.ts<=? AND ${RESENT} ORDER BY m.ts DESC`).all(s.id, t - HOUR, t);
    if (again.length >= 3) add('resend', 'alert', 'Sending its whole history again and again', `It sent about ${short(again[0].w)} tokens in full ${again.length} times in the last hour.`, 'Start a new chat for the next piece of work.');
    else if (again[0]?.w >= 200_000) add('resend', 'tip', 'Sent its whole history again', `About ${short(again[0].w)} tokens were sent in full. This happens when you continue a long chat after a break.`, 'After a long break, a new chat uses far less.');
    return out;
  }

  day(t) {
    const { day, busyDay } = this.normal;
    if (!day) return [];
    const used = spendingTotal(this.db, midnight(t), t);
    if (used < Math.max(day * 2, busyDay)) return [];
    return [{ id: `day:${midnight(t)}`, kind: 'day', level: 'alert', title: 'A very heavy day', text: `Today you used ${(used / day).toFixed(1)} times as much as on a usual day.`, advice: 'See below which chats used the most.' }];
  }

  limits(t) {
    const last = this.samples.at(-1), out = [];
    if (!last || t - last.t > 15 * MIN) return out;
    for (const l of last.limits) {
      const resets = l.resetsAt ?? Infinity;
      if (resets <= t) continue;
      const add = (text) => out.push({ id: `limit:${l.name}:${l.resetsAt ?? ''}`, kind: 'limit', level: 'alert', title: `${l.name} is running out`, text, advice: 'Stop chats you do not need now, or use a smaller model.' });
      // Compare with the oldest check of the same limit period, at least 10 minutes ago.
      const old = this.samples.map((s) => ({ t: s.t, l: s.limits.find((x) => x.name === l.name) })).find((s) => s.l && Math.abs((s.l.resetsAt ?? 0) - (l.resetsAt ?? 0)) < 10 * MIN);
      const pace = old && last.t - old.t >= 10 * MIN ? (l.used - old.l.used) / (last.t - old.t) : 0;
      const empty = pace > 0 ? last.t + (100 - l.used) / pace : Infinity;
      const time = (x) => new Date(x).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
      if (l.used >= 90) add(`Only ${l.left}% is left.`);
      else if (l.used >= 40 && empty < resets - 10 * MIN && empty - t < 90 * MIN) add(`At this speed it is empty at about ${time(empty)}. It resets at ${time(resets)}.`);
    }
    return out;
  }
}
const spendingTotal = (db, from, to) => db.prepare(`SELECT COALESCE(SUM(${USE}),0) u FROM messages m WHERE m.ts>=? AND m.ts<=?`).get(from, to).u;
