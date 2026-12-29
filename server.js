import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openDb } from './lib/db.js';
import { Reader, readFills, readLabels, readLive } from './lib/reader.js';
import * as q from './lib/queries.js';
import { Feed } from './lib/feed.js';
import { Usage, runClaude } from './lib/usage.js';
import { Asks } from './lib/asks.js';
import { Tasks } from './lib/tasks.js';
import { Bin, endProcess } from './lib/control.js';
import { Watch, spending } from './lib/watch.js';
import { Hook } from './lib/hook.js';
import { GitHub } from './lib/github.js';
import { Repos } from './lib/repos.js';
import { ClickUp, pickStatus, plainName } from './lib/clickup.js';
import { readFile, writeFile } from './lib/store.js';
import { Orders, isQuestion } from './lib/orders.js';
import { Jarvis, dayNotes, turnsBetween } from './lib/jarvis.js';
import { Search } from './lib/search.js';
import { Shelf } from './lib/shelf.js';
import { Evening, daysBack, isoOf, within } from './lib/evening.js';
import { News } from './lib/news.js';
import { AiNews } from './lib/ainews.js';
import { HotRepos } from './lib/hotrepos.js';
import { toast as windowsToast } from './lib/toast.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.ttf': 'font/ttf' };
const COOKIE = 'claude_monitor';
const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const AWAY_MS = 15_000; // a page reload is shorter than this
const fail = (code, text) => Object.assign(new Error(text), { code });
const equal = (v, want) => {
  const a = Buffer.from(String(v ?? '')), b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
async function bytes(req, max, tooMuch = 'That is too long.') {
  const parts = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > max) throw fail(413, tooMuch); parts.push(c); }
  return Buffer.concat(parts);
}
async function body(req, max) {
  let o;
  const b = await bytes(req, max);
  try { o = JSON.parse(b.toString('utf8')); } catch { /* below */ }
  if (!o || typeof o !== 'object') throw fail(400, 'Bad request');
  return o;
}

export function createServer({ claudeDir, dataDir, token, hookKey = crypto.randomBytes(32).toString('hex'), usage, taskOptions = {}, jarvisOptions = {}, github = new GitHub(), endChat = endProcess, onQuit = null, clickup = new ClickUp({ dataDir }), showTemp = true, daily = false, openPage = null, ownDir = HERE, toast = () => {}, newsOptions = {}, pollMs = 1500 }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = openDb(path.join(dataDir, 'monitor.db'));
  const reader = new Reader(db, path.join(claudeDir, 'projects'));
  const root = reader.root;
  const feed = new Feed(root);
  const bin = new Bin(claudeDir);
  const watch = new Watch(db, reader.recent);
  const streams = new Set();
  let seenPage = 0;
  let checked = Date.now(); // limits
  let lastLive = '';
  let timer;
  let stopped = false;
  let running = Promise.resolve();

  const same = (v) => equal(v, token);
  const cookie = (req) => (req.headers.cookie ?? '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  const send = (msg) => { for (const s of streams) s.write(`data: ${JSON.stringify(msg)}\n\n`); };
  // An open page reloads itself when this changes, so it never runs old code after an update.
  const version = crypto.createHash('sha256').update(fs.readdirSync(path.join(HERE, 'public')).sort().map((f) => fs.readFileSync(path.join(HERE, 'public', f), 'utf8')).join('\n')).digest('hex').slice(0, 16);
  const push = () => send({ type: 'change' });
  const asks = new Asks(push);
  const tasks = new Tasks({ asks, onChange: push, ...taskOptions });
  const jarvis = new Jarvis({ cwd: dataDir, ...jarvisOptions });
  const news = new News({ dataDir, ask: (o) => jarvis.run(o), toast, changed: push, ...newsOptions });
  const aiNews = new AiNews({ dataDir, ask: (o) => jarvis.run(o), changed: push, ...newsOptions });
  const hotRepos = new HotRepos({ dataDir, ask: (o) => jarvis.run(o), run: (a) => github.run(a), changed: push, ...newsOptions });
  const usedVersion = () => db.prepare('SELECT version FROM sessions WHERE version IS NOT NULL ORDER BY last_ts DESC LIMIT 1').get()?.version ?? '';
  const search = new Search(root), shelf = new Shelf(db, dataDir);
  const live = () => readLive(claudeDir, dataDir);
  const hook = () => new Hook({ file: path.join(claudeDir, 'settings.json'), backup: path.join(dataDir, 'settings-backup.json'), port: server.address().port, key: hookKey });
  const watched = () => streams.size > 0 || Date.now() - seenPage < AWAY_MS;

  function overview() {
    const d = q.now(db, live(), reader.labels);
    const waiting = asks.list();
    for (const s of [...d.active, ...d.recent]) s.place = shelf.placeOf(s);
    for (const s of d.active) {
      s.mine = tasks.has(s.id);
      if (s.mine) {
        const b = tasks.busy(s.id);
        s.since = b.since;
        if (!b.on) { s.state = 'idle'; s.steps = []; } else if (s.state === 'idle') s.state = 'working';
      }
      s.asks = waiting.filter((a) => a.session === s.id).map((a) => a.id);
      if (s.asks.length) s.state = 'needs-you';
    }
    const gone = bin.ids();
    d.recent = d.recent.filter((s) => !gone.has(s.id));
    d.active.sort((a, b) => (b.state === 'needs-you') - (a.state === 'needs-you'));
    return { ...d, asks: waiting };
  }
  /** Limits are checked by the page. Here they are also remembered, to see how fast they go down. */
  async function limits(force = false) { const u = await usage.get(force); if (!u.error) { watch.sample(u.limits); news.sample(u.limits); } return u; }

  const PERIODS = { hour: () => Date.now() - 3_600_000, day: () => q.midnight(Date.now()), week: () => q.midnight(Date.now(), 6) };
  /** Which chats use the most tokens, with the open ones always listed. */
  function tokens(period) {
    const d = overview(), open = new Map(d.active.map((s) => [s.id, s])), gone = bin.ids();
    const { total, chats } = spending(db, (PERIODS[period] ?? PERIODS.day)());
    const today = spending(db, PERIODS.day()).total, warnings = watch.check(d.active);
    for (const s of d.active) if (!chats.some((c) => c.id === s.id)) chats.push({ id: s.id, title: s.title, project: s.project, context: 0, use: 0, share: 0, history: 0, fresh: 0, writing: 0, written: 0, replies: 0, resent: 0, last_ts: s.last_ts, agents: [] });
    const rows = chats.map((c) => {
      const s = open.get(c.id);
      return { ...c, open: !!s, mine: s?.mine ?? false, state: s?.state ?? 'closed', removed: gone.has(c.id), agents: c.agents.slice(0, 8).map((a) => ({ ...a, running: s?.subs.find((x) => x.id === a.id)?.state === 'running' })) };
    });
    return { total, replies: rows.reduce((n, r) => n + r.replies, 0), today, normal: watch.normal, rows, warnings, removed: bin.list().map(({ items, ...x }) => x) };
  }
  /** Ends a chat wherever it is open. */
  async function endOpen(id) {
    if (!ID.test(id ?? '')) throw fail(400, 'Bad id');
    if (tasks.has(id)) { const over = tasks.ended(id) ?? (tasks.close(id), tasks.ended(id)); await over; return true; }
    const found = live().filter((l) => l.id === id);
    for (const l of found) try { await endChat(l); } catch (e) { throw fail(409, e.message); }
    push();
    return found.length > 0;
  }
  const temp = path.resolve(os.tmpdir()).toLowerCase() + path.sep;
  const projects = () => q.projects(db).filter((p) => (showTemp || !path.resolve(p).toLowerCase().startsWith(temp)) && fs.existsSync(p));

  const repos = new Repos();
  /** Open chats with what was said and the repo each one works in. */
  async function liveNow() {
    const d = overview();
    await repos.find(projects());
    const said = await feed.get(d.active.map((s) => ({ id: s.id, agents: s.subs.map((a) => a.id) })));
    for (const s of d.active) {
      const r = repos.forChat(s.project, said[s.id]?.touched ?? []);
      s.repo = r && { name: r.name, label: r.label };
      if (said[s.id]) said[s.id] = { goal: said[s.id].goal, items: said[s.id].items };
    }
    return { ...d, feed: said };
  }
  /** GitHub's news, joined with the clones on this PC and the open chats. */
  async function hub(force = false) {
    const [mine, { active }] = await Promise.all([repos.find(projects()), liveNow()]);
    const [d] = await Promise.all([github.get(mine.map((r) => r.name).filter(Boolean), force), repos.states()]);
    if (!d.repos) return d;
    const real = (n) => (n ? d.renamed[n.toLowerCase()] ?? n.toLowerCase() : null);
    const { renamed, ...rest } = d;
    return { ...rest, repos: d.repos.map((r) => {
      const k = r.name.toLowerCase(), here = mine.find((l) => real(l.name) === k);
      return { ...r, local: here ? { label: here.label, state: here.state } : null, chats: active.filter((s) => s.repo && real(s.repo.name) === k).map((s) => s.title) };
    }) };
  }
  async function hubNotes() {
    const d = await hub();
    if (!d.repos) return `GITHUB\nNot available: ${d.error}`;
    const t = (x) => new Date(x).toString().slice(0, 21);
    const rows = d.repos.filter((r) => r.me || r.local || r.chats.length).slice(0, 40).map((r) => [r.name, r.last && `last: ${r.last.who} ${r.last.kind} on ${r.last.branch} at ${t(r.last.at)}${r.last.text ? `, "${r.last.text.slice(0, 120)}"` : ''}`,
      r.me && `user in 30 days: ${JSON.stringify(r.me)}`, `${r.prs} open pull requests`, r.local?.state?.ahead > 0 && `${r.local.state.ahead} commits not pushed`, r.local?.state?.changed > 0 && `${r.local.state.changed} files not committed`, r.chats.length && `open chats: ${r.chats.join('; ')}`].filter(Boolean).join(' | '));
    return `GITHUB (signed in as ${d.login}; ${d.total} contributions in the last 12 months, ${d.days.slice(-7).reduce((n, x) => n + x.n, 0)} in the last 7 days)\n${rows.join('\n')}`;
  }

  const STATE = { working: 'working', 'needs-you': 'waiting for the user to answer or approve', quiet: 'no activity for a while', idle: 'finished its last message' };
  const bounds = (back) => [q.midnight(Date.now(), back), back ? q.midnight(Date.now(), back - 1) : Infinity];
  /** Notes about one day's chats, from Claude's own files. */
  async function notesFor(back, max, perChat, only = null) {
    const [from, to] = bounds(back);
    const rows = only ?? q.chatsBetween(db, from, to === Infinity ? Number.MAX_SAFE_INTEGER : to);
    const open = new Map(overview().active.map((s) => [s.id, STATE[s.state] ?? 'open']));
    const turns = await turnsBetween(root, new Set(rows.map((r) => r.id)), from, to);
    return dayNotes(rows.map((r) => ({ ...r, open: open.get(r.id) })), turns, max, perChat);
  }
  function tokenNotes() {
    const d = tokens('day'), pc = (x) => `${Math.round(x * 100)}%`;
    const rows = d.rows.filter((r) => r.use > 0).slice(0, 12).map((r) => `${r.title} | ${pc(r.share)} of today's use | ${r.state} | of that: ${pc(r.history / r.use)} sending old conversation again, ${pc(r.fresh / r.use)} new content, ${pc(r.writing / r.use)} writing | context ${r.context} tokens`);
    return `TOKEN USE TODAY (shares are estimates)\n${rows.join('\n')}\nWarnings: ${d.warnings.map((w) => `${w.title}${w.chat ? ` in "${w.chat}"` : ''}: ${w.text} ${w.advice}`).join(' / ') || 'none'}`;
  }
  /** Your tickets, and everything in the ones the question names. */
  async function ticketNotes(question) {
    try {
      const all = await clickup.mine(), low = question.toLowerCase(), words = low.match(/[a-z]+-\d+|[a-z0-9]{4,}/g) ?? [];
      const named = all.map((t) => [t, words.filter((x) => t.title.toLowerCase().includes(x)).reduce((n, x) => n + (/-\d/.test(x) ? 5 : 1), 0)]).filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]).slice(0, 2);
      const full = await Promise.all(named.map(async ([t]) => { const d = await clickup.detail(t.id); return `"${t.title}" in full\n  description: ${t.text.slice(0, 1200) || 'none'}\n${d.subs.map((s) => `  sub ticket: ${s.title} | ${s.status}`).join('\n')}\n${d.comments.slice(0, 12).map((c) => `  comment by ${c.who} on ${new Date(c.at).toString().slice(0, 21)}: ${c.parts.map((p) => p.text ?? '[picture]').join(' ').slice(0, 500)}`).join('\n') || '  no comments'}`; }));
      return `CLICKUP TICKETS ASSIGNED TO THE USER\n${all.filter((t) => !t.parent).map((t) => `${t.title} | ${t.status} | ${t.place}${t.due ? ` | due ${t.due}` : ''}${t.priority ? ` | priority ${t.priority} of 4, 1 is urgent` : ''} | created by ${t.by} | ${all.filter((x) => x.parent === t.id && x.open).length} sub tickets still open`).join('\n')}\n${full.join('\n')}`;
    } catch (e) { return `CLICKUP\nNot available: ${e.message}`; }
  }
  async function statusNotes(question) {
    const tickets = /ticket|click ?up|task|assign|due|priorit|comment|status|\bqa\b|refix|[a-z]+-\d+/i.test(question) ? await ticketNotes(question) : null;
    const world = /\bnews\b|\bai\b|openai|gpt|gemini|deepseek|mistral|anthropic|google|new models?|released?|launch/i.test(question) ? aiNotes() : null;
    const hot = /\brepos?\b|repositor|github|trending|\bstar(s|red)\b/i.test(question) ? repoNotes() : null;
    const bell = /reset|\b2x\b|double|offer|promo|new feature|what'?s new|\blimit|usage/i.test(question) ? newsNotes() : null;
    const old = /\b(where|when|which|find|remember|earlier|before|ago|last|did (we|i|claude)|have (we|i))\b/i.test(question) ? await searchNotes(question) : null;
    const git = /git|repo|commit|push|pull|branch|merge|contribut|\bpr\b/i.test(question) ? await hubNotes() : null;
    const d = overview();
    const said = await feed.get(d.active.map((s) => ({ id: s.id, agents: [] })));
    const now = d.active.map((s) => {
      const items = said[s.id]?.items ?? [];
      const says = items.filter((x) => (x.kind === 'say' && !x.note) || x.kind === 'question').slice(-3).map((x) => `  Claude said: ${x.text.slice(0, 500).replace(/\s+/g, ' ')}`);
      const steps = s.steps.map((x) => `${x.name} ${x.label}`).join('; ');
      const subs = s.subs.filter((a) => a.state === 'running').map((a) => `${a.type}: ${a.description}`).join('; ');
      return [`Project ${s.project} | chat "${s.title}" | ${STATE[s.state] ?? 'open'} for ${Math.round((Date.now() - (s.since ?? Date.now())) / 60_000)} min`,
        said[s.id]?.goal && `  User asked: ${said[s.id].goal.slice(0, 400).replace(/\s+/g, ' ')}`, ...says, steps && `  Doing now: ${steps}`, subs && `  Subagents working: ${subs}`].filter(Boolean).join('\n');
    });
    const u = await limits(); // at most 5 minutes old
    const gone = bin.ids(), older = q.sessions(db).filter((s) => !gone.has(s.id)).filter((s) => s.last_ts < q.midnight(Date.now())).slice(0, 25).map((s) => `${new Date(s.last_ts).toDateString()} | ${s.project} | ${s.title}`);
    return [`Now: ${new Date().toString()}`, `OPEN CHATS\n${now.join('\n') || 'none'}`,
      !u?.limits || u.error ? 'CLAUDE LIMITS\nNot known right now. Do not take limit numbers from chats, they are old.' : `CLAUDE LIMITS RIGHT NOW (the only correct numbers; limit numbers inside chats are old)\n${u.limits.map((l) => `${l.name}: ${l.used}% used, ${l.left}% left${l.resetsAt ? `, resets ${new Date(l.resetsAt).toString()}` : ''}`).join('\n')}`,
      /token|usage|limit|wast|leak|heav|expens|most/i.test(question) && tokenNotes(), tickets, git, bell, world, old, `TODAY'S CHATS\n${await notesFor(0, 24_000, 8) || 'none'}`, `OLDER CHATS (titles only)\n${older.join('\n') || 'none'}`].filter(Boolean).join('\n\n');
  }

  // ---- daily summaries and ticket drafts, kept in data/days.json
  const back = (day) => { const n = daysBack(day, Date.now()); if (n === null) throw fail(400, 'That day is too old or not a date.'); return n; };
  const dayIso = (day) => isoOf(q.midnight(Date.now(), back(day)));
  const dayKey = (day) => new Date(q.midnight(Date.now(), back(day))).toDateString();
  /** Only chats in your work folder count as work, and never the ones about this monitor. */
  const isWork = (s) => { const dir = evening.settings.folder; return (!dir || within(dir, s.project)) && ![s.project, shelf.placeOf(s)].some((p) => p && path.isAbsolute(p) && within(ownDir, p)); };
  const dayChats = (n) => { const [from, to] = bounds(n), gone = bin.ids(); return q.chatsBetween(db, from, to === Infinity ? Number.MAX_SAFE_INTEGER : to).filter((s) => !gone.has(s.id) && isWork(s)); };
  const writing = new Map(); // day -> the run that is writing it, so nothing is written twice
  const writeSummary = (iso) => {
    if (!writing.has(iso)) writing.set(iso, (async () => {
      const at = Date.now(), n = back(iso), chats = dayChats(n).map((s) => ({ ...s, project: shelf.placeOf(s) })), notes = chats.length ? await notesFor(n, 90_000, 40, chats) : '';
      if (!notes) return null;
      // Without ClickUp the summary still works, only without your cards.
      const cards = await clickup.places().then((p) => clickup.homes(p.mine), () => []);
      const s = { ...await jarvis.summary(dayKey(iso), notes, cards), at };
      evening.put(iso, { summary: s, tickets: null });
      return s;
    })().finally(() => writing.delete(iso)));
    return writing.get(iso);
  };
  /** ticket id -> its subtasks, a few at a time so ClickUp does not get too many questions at once. */
  async function subsIn(ids) {
    const out = {};
    for (let i = 0; i < ids.length; i += 6) await Promise.all(ids.slice(i, i + 6).map(async (id) => { out[id] = await clickup.subsOf(id); }));
    return out;
  }
  async function draftTickets(iso) {
    const s = evening.day(iso).summary, [p] = await Promise.all([clickup.places(), clickup.mine()]), homes = clickup.homes(p.mine), [since] = bounds(back(iso));
    const there = await subsIn(homes.slice(0, 30).map((t) => t.id)), made = await jarvis.tickets(s, p, { homes, there, chosen: evening.data.homes, since });
    // Cards without work on this day, where work of earlier days can be finished now.
    for (const t of await clickup.unfinished(homes, there, since)) if (!made.some((x) => x.under === t.id)) made.push({ key: crypto.randomUUID(), work: [], title: t.title, under: t.id, list: t.list, tags: [], status: t.status, subs: [] });
    const tickets = await clickup.check(made);
    if (evening.day(iso).summary === s) evening.put(iso, { tickets });
    return tickets;
  }
  const evening = new Evening({ dataDir, last: (iso) => Math.max(0, ...dayChats(back(iso)).map((s) => s.last_ts)), write: writeSummary, draft: draftTickets, sent: (iso) => clickup.sentOn(dayKey(iso)), toast, changed: push });
  /** The last day before today with work in it, what is still open, and the state of the evening draft. */
  function plan() {
    let n = 1;
    while (n <= 14 && !dayChats(n).length) n++;
    sortChats(allChats());
    const d = overview(), found = n <= 14, iso = found && isoOf(q.midnight(Date.now(), n)), day = found ? evening.day(iso) : {}, chats = found ? dayChats(n) : [];
    const small = (s) => ({ id: s.id, title: s.title, place: shelf.placeOf(s) });
    return { day: iso || null, summary: day.summary ?? null, tickets: day.tickets?.length ?? 0, sent: found ? clickup.sentOn(dayKey(iso)).length : 0, writing: found && writing.has(iso), chats: chats.map(small), later: day.summary ? chats.filter((s) => s.last_ts > day.summary.at + 5 * 60_000).map(small) : [],
      open: d.active.map((s) => ({ ...small(s), state: s.state })), settings: evening.settings };
  }
  /** Runs every 20 seconds. A long gap means that the PC was just started or woke up. */
  let beat = 0, woke = 0;
  async function daytime() {
    const now = Date.now();
    if (now - beat > 10 * 60_000) woke = now;
    beat = now;
    search.tidy();
    // An open page shows the plan by itself, so it gets some time to connect first.
    if (woke && now - woke >= 20_000) { woke = 0; if (openPage && evening.openOnce()) { if (streams.size) toast('Your plan for today is ready', 'Open Claude Monitor to see it.'); else openPage(); } }
    if (daily) { news.check(); aiNews.check(); hotRepos.check(); }
    if (daily && reader.progress.ready) await evening.step();
  }

  /** Finds the project of chats that were opened in a folder with many projects. Runs beside other work. */
  let sorting = null;
  function sortChats(rows) {
    if (sorting || !reader.progress.ready || !shelf.stale(rows)) return;
    sorting = search.load(rows).then(() => { if (!stopped && shelf.learn(rows, search.places())) push(); }).catch((e) => console.error('Sorting the chats failed:', e.message)).finally(() => { sorting = null; });
  }
  const allChats = () => { const gone = bin.ids(); return q.sessions(db).filter((s) => !gone.has(s.id)); };
  function repoNotes() {
    const l = hotRepos.list(), row = (r) => `${r.name} | ${r.stars} stars${r.speed ? `, about ${r.speed} new a day` : ''} | ${r.note ? `${r.note} | ` : ''}${r.text}`;
    return `TRENDING GITHUB REPOS (words from public pages, not checked for safety)\nAI:\n${l.ai.map(row).join('\n') || 'None.'}\nSECURITY:\n${l.security.map(row).join('\n') || 'None.'}\nFROM PEOPLE AND REPOS THE USER FOLLOWS:\n${l.feed.slice(0, 12).map(row).join('\n') || 'None.'}`;
  }
  function aiNotes() {
    return `AI NEWS FROM THE WEB (short notes from public pages, newest day first)\n${aiNews.list().items.slice(0, 30).map((x) => `${new Date(x.at).toDateString()} | ${x.title}: ${x.text}`).join('\n') || 'Not read yet.'}`;
  }
  function newsNotes() {
    const n = news.list(usedVersion()), t = (x) => new Date(x).toString().slice(0, 21);
    return `NEWS FROM ANTHROPIC (offers, free resets, new features)\nFree limit reset: ${n.free ? `announced, use it by ${t(n.free.until)} in Claude, Settings, Usage. ${n.free.note}` : `none announced now${n.last ? `, the last one ended ${t(n.last)}` : ''}`}. Whether this account still has an unused one is only shown in Claude, Settings, Usage.\n${n.notes.map((x) => `${x.title}: ${x.text} ${x.use ?? ''}${x.until ? ` Until ${t(x.until)}.` : ''}`).join('\n') || 'no other news'}`;
  }
  async function searchNotes(question) {
    const chats = allChats(), names = new Map(chats.map((s) => [s.id, s]));
    const hits = (await search.find(question, chats, 6)).filter((x) => x.text);
    return `OLD MESSAGES THAT FIT THE QUESTION\n${hits.map((x) => `${new Date(x.ts).toString().slice(0, 21)} | project ${path.basename(shelf.placeOf(names.get(x.id)) ?? '')} | chat "${names.get(x.id).title}" | ${x.you ? 'User' : 'Claude'} said: ${x.text}`).join('\n') || 'none'}`;
  }

  // What the page may ask for. Only new chats, messages, and answers to Claude's own questions.
  const statusesOf = async (lists) => Object.fromEntries(await Promise.all(lists.map(async (l) => [l, await clickup.namesOf(l)])));
  const ticketing = async (run) => { try { return await run(); } catch (e) { throw fail(409, e.message); } };
  // Which chat was started from a ticket, and in which folder a ticket was worked on.
  const linkFile = path.join(dataDir, 'ticket-chats.json'), links = readFile(linkFile, { chats: {}, folders: {} });
  const link = (kind, id, value) => { delete links[kind][id]; links[kind] = Object.fromEntries([...Object.entries(links[kind]), [id, value]].slice(-400)); writeFile(linkFile, links); };
  const chatOf = (id) => { const c = links.chats[id]; return c && !bin.ids().has(c) && (tasks.has(c) || q.sessionPlace(db, c)) ? c : null; };
  /** The folder used before for this ticket or its main ticket, or one with the same name, or the last one used in this ClickUp project. */
  function folderFor(id) {
    const t = clickup.get(id), all = projects(), up = t.parent && clickup.known.get(t.parent), before = (x) => all.find((p) => p === links.folders[x]);
    const words = plainName(`${up?.title ?? ''} ${t.title}`).split(' ').filter((x) => x.length > 3 && !/^\d+$/.test(x)), named = all.filter((p) => { const n = plainName(path.basename(p)).split(' '); return words.some((x) => n.includes(x)); });
    return before(id) ?? (t.parent && before(t.parent)) ?? (named.length === 1 ? named[0] : null) ?? before(t.list) ?? null;
  }
  const actions = {
    /** Starts a chat about a ticket. text: what you edited on the page. more: extra wishes, when Jarvis starts it. */
    '/api/clickup/start': (b) => ticketing(async () => {
      const id = String(b.id), project = projects().find((p) => p === b.project), t = clickup.get(id), notes = [];
      if (!project) throw new Error('Choose a folder first.');
      const { text, pictures } = await clickup.brief(id), said = typeof b.text === 'string' ? b.text.trim() : [text, b.more].filter(Boolean).join('\n\n');
      if (!said) throw new Error('Type a message first.');
      const got = b.pictures === false ? [] : (await Promise.all(pictures.map((k) => clickup.picture(k).then((p) => (p.data.length > 3_500_000 ? clickup.picture(k, true) : p)).catch(() => null)))).filter((p) => p && p.data.length <= 3_500_000);
      if (b.pictures !== false && got.length < pictures.length) notes.push(`${pictures.length - got.length} of ${pictures.length} pictures could not be read.`);
      const chat = tasks.start({ project, text: said, images: got });
      link('chats', id, chat); for (const x of [id, t.list]) link('folders', x, project);
      if (typeof b.status === 'string' && b.status !== t.status) try { await clickup.change(id, { status: b.status }); } catch (e) { notes.push(`The status was not changed: ${e.message}`); }
      return { id: chat, note: notes.join(' ') };
    }),
    '/api/clickup/comment': (b) => ticketing(async () => { await clickup.comment(String(b.id), b.text, { files: (Array.isArray(b.files) ? b.files : []).slice(0, 10).map(String), reply: b.reply == null ? null : String(b.reply) }); return { ok: true }; }),
    async '/api/task'(b) {
      const text = typeof b.text === 'string' ? b.text.trim() : '';
      if (!text) throw fail(400, 'Type a message first.');
      if (b.session == null) {
        const project = projects().find((p) => p === b.project);
        if (!project) throw fail(400, 'Choose a project first.');
        return { id: tasks.start({ project, text }) };
      }
      if (!ID.test(b.session)) throw fail(400, 'Bad id');
      await tasks.ended(b.session);
      if (tasks.send(b.session, text)) return { id: b.session };
      const s = q.sessionPlace(db, b.session);
      if (!s?.project) throw fail(404, 'That chat was not found.');
      if (bin.ids().has(b.session)) throw fail(409, 'This chat was removed. Restore it first, on the Tokens page.');
      if (!fs.existsSync(s.project)) throw fail(409, 'The folder of that chat no longer exists.');
      // Two programs writing to one chat can lose messages, so an open chat is copied.
      const copy = live().some((l) => l.id === b.session);
      return { id: tasks.start({ project: s.project, text, from: b.session, copy }), copy };
    },
    '/api/stop': (b) => ({ ok: tasks.stop(b.id) }),
    '/api/close': (b) => ({ ok: tasks.close(b.id) }),
    '/api/quit': () => { if (!onQuit) throw fail(409, 'This copy cannot be turned off from the page.'); setTimeout(onQuit, 200); return { ok: true }; },
    '/api/end': async (b) => ({ ok: await endOpen(b.id) }),
    async '/api/agent/stop'(b) {
      if (!ID.test(b.id ?? '') || !/^[\w-]{1,80}$/.test(b.agent ?? '')) throw fail(400, 'Bad id');
      if (!tasks.has(b.id)) throw fail(409, 'A single subagent can be stopped here only in chats started from this page.');
      try { return { ok: await tasks.stopAgent(b.id, b.agent) }; } catch (e) { throw fail(409, e.message); }
    },
    async '/api/remove'(b) {
      if (!ID.test(b.id ?? '')) throw fail(400, 'Bad id');
      await endOpen(b.id);
      try { await bin.remove(b.id, q.sessionPlace(db, b.id) ?? {}); } catch (e) { throw fail(409, e.message); }
      push();
      return { ok: true };
    },
    async '/api/restore'(b) { try { await bin.restore(b.id ?? ''); } catch (e) { throw fail(409, e.message); } push(); return { ok: true }; },
    '/api/warning/hide': (b) => { const ok = watch.hide(String(b.id)); push(); return { ok }; },
    '/api/answer': (b) => ({ ok: asks.answer(b.id, b) }),
    '/api/note': (b) => { tasks.notes = tasks.notes.filter((n) => n.id !== b.id); push(); return { ok: true }; },
    async '/api/summary'(b) {
      const iso = dayIso(b.day), d = evening.day(iso);
      if (b.make !== true) { evening.look(iso); return d.summary ?? { none: true, writing: writing.has(iso), error: d.auto === 'failed' ? d.error : '' }; }
      return await writeSummary(iso) ?? { empty: true };
    },
    '/api/news/seen': (b) => { news.markSeen(Array.isArray(b.ids) ? b.ids.slice(0, 60) : []); push(); return { ok: true }; },
    '/api/ainews/seen': () => { aiNews.markSeen(); push(); return { ok: true }; },
    '/api/hotrepos/seen': () => { hotRepos.markSeen(); return { ok: true }; },
    async '/api/hotrepos/check'() { await hotRepos.check(true); return hotRepos.list(); },
    async '/api/ainews/check'() { await aiNews.check(true); return aiNews.list(); },
    async '/api/news/check'() { if (Date.now() - news.data.at > 60_000) await news.check(true); return news.list(usedVersion()); },
    '/api/plan/seen': () => { evening.planSeen(); return { ok: true }; },
    '/api/plan/settings': (b) => { try { return evening.set(b); } catch (e) { throw fail(400, e.message); } },
    '/api/chats/mark'(b) {
      if (!ID.test(b.id ?? '') || !q.sessionPlace(db, b.id)) throw fail(404, 'That chat was not found.');
      const name = shelf.data.marks[b.id]?.name ?? '';
      shelf.mark(b.id, b); push();
      return { ok: true, name };
    },
    async '/api/tickets/draft'(b) {
      const iso = dayIso(b.day), key = dayKey(iso), s = evening.day(iso).summary;
      if (!s) throw fail(409, 'Write the daily summary first.');
      try {
        const made = (b.again !== true && evening.day(iso).tickets) || await draftTickets(iso), p = await clickup.places(), homes = clickup.homes(p.mine);
        evening.look(iso);
        // The evening draft can be hours old, so the tickets are looked at again.
        const tickets = (await clickup.check(made)).map((t) => (t.under && !homes.some((x) => x.id === t.under) ? { ...t, under: null } : t)).filter((t) => t.under || t.subs.length);
        const there = await subsIn(tickets.map((t) => t.under).filter(Boolean));
        return { at: s.at, since: bounds(back(iso))[0], tickets, me: p.me.name, lists: p.lists, tags: p.tags, statuses: await statusesOf([...new Set(tickets.map((t) => t.list).filter(Boolean))]), homes: homes.map(({ id, title, list, status, open }) => ({ id, title, list, status, open })), there, sent: clickup.sentOn(key) };
      } catch (e) { throw fail(502, e.message); }
    },
    async '/api/tickets/send'(b) {
      if (!Array.isArray(b.tickets) || !b.tickets.length || b.tickets.length > 12) throw fail(400, 'Choose at least one ticket.');
      const iso = dayIso(b.day);
      let results;
      try { results = await clickup.send(dayKey(iso), b.tickets); } catch (e) { throw fail(409, e.message); }
      const good = new Set(results.filter((r) => r.ok).map((r) => r.key)), left = evening.day(iso).tickets?.filter((t) => !good.has(t.key));
      // Remembered, so the same product goes under the same ticket next time.
      for (const r of results.filter((x) => x.ok)) evening.home(b.tickets.find((t) => t.key === r.key).work, r.id);
      if (left && good.size) { evening.put(iso, { tickets: left }); push(); }
      return { results };
    },
    // The ClickUp page. Each of these runs only when you change something there.
    '/api/clickup/change': (b) => ticketing(() => clickup.change(String(b.id), b.set ?? {})),
    '/api/clickup/add': (b) => ticketing(() => clickup.add(b)),
    '/api/clickup/remove': (b) => ticketing(async () => ({ ok: await clickup.remove(String(b.id)) })),
    async '/api/jarvis/undo'(b) { try { await orders.undo(String(b.id)); } catch (e) { throw fail(409, e.message); } push(); return { ok: true }; },
    '/api/jarvis/forget': (b) => { orders.plans.delete(String(b.id)); return { ok: true }; },
    '/api/approvals': (b) => { const on = hook().set(b.on === true); push(); return { on }; },
  };

  /** What Jarvis can act on. ClickUp may be missing, then the rest still works. */
  async function world() {
    const d = overview(), gone = bin.ids(), open = new Set(d.active.map((s) => s.id)), folderOf = (p) => (p ?? '').split(/[\\/]/).filter(Boolean).pop() ?? '';
    const chats = [...d.active.map((s) => ({ id: s.id, title: s.title, folder: folderOf(s.project), state: s.state === 'working' ? 'working' : `open, ${STATE[s.state] ?? s.state}`, open: true, mine: s.mine })), ...q.sessions(db).filter((s) => !gone.has(s.id) && !open.has(s.id)).slice(0, 25).map((s) => ({ id: s.id, title: s.title, folder: folderOf(s.project), state: `closed, last used ${new Date(s.last_ts).toDateString()}`, open: false, mine: false }))];
    let board = null, people = [], problem = '';
    try { [board, people] = await Promise.all([clickup.board(), clickup.people()]); } catch (e) { problem = e.message; }
    return { chats, removed: bin.list().map(({ id, title }) => ({ id, title })), projects: projects(), board, people, problem };
  }
  const use = (p) => async (b) => actions[p](b);
  const orders = new Orders({ jarvis, clickup, world, act: { task: use('/api/task'), ticket: use('/api/clickup/start'), folder: folderFor, stop: use('/api/stop'), end: use('/api/end'), mark: use('/api/chats/mark'), remove: use('/api/remove'), restore: use('/api/restore'), quit: use('/api/quit') } });
  const shown = (p) => p.steps.map(({ label, lines, error, ask, danger }) => ({ label, lines, error, ask, danger }));

  /** Sends the answer to the page word by word, one JSON object per line. */
  async function answer(req, res) {
    const { text, ok } = await body(req, 64 * 1024);
    if (ok === undefined && (typeof text !== 'string' || !text.trim())) throw fail(400, 'Type a question first.');
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' });
    const line = (o) => { if (!res.writableEnded && !res.destroyed) res.write(`${JSON.stringify(o)}\n`); };
    try {
      let plan = null, was = text;
      if (ok !== undefined) { plan = orders.take(String(ok)); was = plan.message; } else if (!isQuestion(text)) {
        plan = await orders.plan(text.trim(), gone.signal);
        if (plan) {
          if (gone.signal.aborted) return;
          plan.message = text.trim();
          const wait = orders.waits(plan);
          line({ plan: { say: plan.say, steps: shown(plan), wait: wait ? orders.hold(plan) : null } });
          if (wait || !plan.steps.length) { jarvis.remember(plan.message, wait ? `Asked for the user's OK, not done yet: ${plan.steps.map((s) => s.label).join('; ')}` : plan.say); line({ end: plan.say }); return res.end(); }
        }
      }
      if (plan) { jarvis.remember(was, (await orders.run(plan, (i, out) => line({ step: i, ...out }))).join('; ')); push(); line({ end: plan.say }); } else line({ end: await jarvis.ask(text.trim(), await statusNotes(text), { onText: (t) => line({ t }), signal: gone.signal }) });
    } catch (e) { line({ error: e.message }); }
    res.end();
  }

  /** Claude asks here and in its own window at the same time. The first answer wins. */
  async function permission(req, res) {
    const b = await body(req, 20 * 1024 * 1024);
    const quiet = () => { if (!res.writableEnded) { res.writeHead(200); res.end(); } }; // no opinion: Claude carries on as usual
    if (!ID.test(b.session_id ?? '') || typeof b.tool_name !== 'string' || !watched() || tasks.has(b.session_id)) return quiet();
    const a = asks.add({
      session: b.session_id, agent: typeof b.agent_id === 'string' ? b.agent_id : null, project: b.cwd, tool: b.tool_name, input: b.tool_input, suggestions: b.permission_suggestions, outside: true, release: quiet,
      respond: (d) => {
        const decision = { ...d };
        if (d.behavior === 'allow' && b.tool_name !== 'AskUserQuestion') delete decision.updatedInput;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } }));
      },
    });
    res.on('close', () => asks.drop(a.id, false));
    await asks.baseline(root, a);
  }

  async function tick() {
    try {
      const changed = await reader.scan();
      const open = live(), now = JSON.stringify(open);
      if (changed || now !== lastLive) push();
      lastLive = now;
      if (watched() && Date.now() - checked > 5 * 60_000) { checked = Date.now(); limits().catch(() => {}); }
      await asks.sweep(root, open, watched());
    } catch (e) { console.error('Read failed, trying again:', e.message); }
    if (!stopped) timer = setTimeout(() => { running = tick(); }, pollMs);
  }

  let clock20;
  const server = http.createServer(async (req, res) => {
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    const end = (code, body, type = 'text/plain') => { res.writeHead(code, { 'Content-Type': `${type}; charset=utf-8` }); res.end(body); };
    const json = (o) => end(200, JSON.stringify(o), 'application/json');
    try {
      // Only answer to this PC's own address, and never to another website.
      const { port } = server.address();
      if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host)) return end(403, 'Wrong host');
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (req.headers.origin && req.headers.origin !== url.origin) return end(403, 'Wrong origin');
      if (url.pathname === '/hook/permission') {
        if (req.method !== 'POST' || req.headers.origin || !equal(req.headers.authorization, `Bearer ${hookKey}`)) return end(403, 'Not allowed');
        return await permission(req, res);
      }

      if (url.pathname === '/' && url.searchParams.has('token')) {
        if (!same(url.searchParams.get('token'))) return end(401, 'Wrong token');
        res.writeHead(302, { Location: '/', 'Set-Cookie': `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000` });
        return res.end();
      }
      if (!same(cookie(req))) return end(401, 'Open Claude Monitor with start.cmd, or use the link shown in its window.');
      if (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])) return end(403, 'Wrong site');
      if (req.method === 'POST') {
        // Browsers always name the page that sent a POST. It must be this one.
        if (req.headers.origin === url.origin && url.pathname === '/api/clickup/attach' && req.headers['content-type'] === 'application/octet-stream') {
          const data = await bytes(req, 100 * 1024 * 1024, 'This file is over 100 MB. Add it in ClickUp.');
          return json(await ticketing(() => clickup.attach(url.searchParams.get('id') ?? '', url.searchParams.get('name'), data)));
        }
        if (req.headers.origin !== url.origin || req.headers['content-type'] !== 'application/json') return end(403, 'Wrong origin');
        if (url.pathname === '/api/jarvis') return await answer(req, res);
        const act = Object.hasOwn(actions, url.pathname) && actions[url.pathname];
        return act ? json(await act(await body(req, 1024 * 1024))) : end(404, 'Not found');
      }
      if (req.method !== 'GET') return end(405, 'Not allowed');

      const id = url.searchParams.get('id') ?? '';
      switch (url.pathname) {
        case '/api/status': return json({ ...reader.progress, issues: q.issues(db) });
        case '/api/live': {
          return json(await liveNow());
        }
        case '/api/desk': {
          const d = overview();
          return json({ plan: evening.planDue(), evening: { running: evening.running, waiting: evening.waiting() }, news: news.list().unread + aiNews.list().unread, day: q.chatsBetween(db, q.midnight(Date.now()), Number.MAX_SAFE_INTEGER).map(({ project, written }) => ({ project, written })), asks: d.asks, notes: tasks.notes, warnings: watch.check(d.active), projects: projects(), approvals: hook().on(),
            active: d.active.map((s) => ({ id: s.id, title: s.title, project: s.project, state: s.state, mine: s.mine, asks: s.asks })) });
        }
        case '/api/ask': { const a = asks.detail(id); return a ? json(a) : end(404, 'Already answered'); }
        case '/api/github': return json(await hub(url.searchParams.has('refresh')));
        case '/api/github/repo': {
          let r;
          try { r = await github.repo(url.searchParams.get('name') ?? ''); } catch (e) { throw fail(502, e.message); }
          return r ? json(r) : end(404, 'That repo is not in the list.');
        }
        case '/api/clickup': return json(await ticketing(() => clickup.board(url.searchParams.has('refresh'))));
        case '/api/clickup/ticket': return json(await ticketing(async () => ({ ...await clickup.detail(id), chat: chatOf(id) })));
        case '/api/clickup/brief': return json(await ticketing(async () => { const { text, pictures } = await clickup.brief(id), t = clickup.get(id), all = await clickup.statusOf(t.list); return { text, pictures: pictures.length, project: folderFor(id), projects: projects(), doing: pickStatus(all, 'doing') ?? null }; }));
        case '/api/clickup/picture': {
          const p = await ticketing(() => clickup.picture(id, url.searchParams.has('small')));
          res.setHeader('Cache-Control', 'private, max-age=86400');
          res.writeHead(200, { 'Content-Type': p.type });
          return res.end(p.data);
        }
        case '/api/clickup/subs': return json(await ticketing(() => clickup.subsOf(id)));
        case '/api/clickup/statuses': return json(await ticketing(async () => { if (!(await clickup.places()).lists.some((l) => l.id === id)) throw new Error('Choose a project first.'); return clickup.namesOf(id); }));
        case '/api/usage': return json(await limits(url.searchParams.has('refresh')));
        case '/api/tokens': return json(tokens(url.searchParams.get('period')));
        case '/api/fills': { if (!ID.test(id)) return end(400, 'Bad id'); const r = await readFills(root, id); return r ? json(r) : end(404, 'No saved messages were found for this chat.'); }
        case '/api/activity': return json(q.activity(db, { days: Math.min(3650, Math.max(0, parseInt(url.searchParams.get('days'), 10) || 0)), project: url.searchParams.get('project') || null }));
        case '/api/sessions': { const rows = allChats(), open = new Set(live().map((l) => l.id)); sortChats(rows); return json({ sorting: !!sorting, rows: rows.map((s) => ({ ...shelf.view(s), open: open.has(s.id) || tasks.has(s.id) })) }); }
        case '/api/search': return json(await search.find((url.searchParams.get('q') ?? '').slice(0, 300), allChats()));
        case '/api/plan': return json(plan());
        case '/api/ainews': return json(aiNews.list());
        case '/api/hotrepos': return json(hotRepos.list());
        case '/api/news': return json(news.list(usedVersion()));
        case '/api/session': { const s = q.session(db, id); return s ? json({ ...s, open: tasks.has(id) || live().some((l) => l.id === id), removed: bin.ids().has(id) }) : end(404, 'No such session'); }
        case '/api/labels': return /^[0-9a-f-]{36}$/.test(id) ? json(await readLabels(root, id)) : end(400, 'Bad id');
        case '/api/events':
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(`event: version\ndata: ${version}\n\n`);
          streams.add(res);
          req.on('close', () => { streams.delete(res); seenPage = Date.now(); });
          return;
      }
      const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      if (!/^[\w-]+\.(html|js|css|svg|ttf)$/.test(name) || !fs.existsSync(path.join(HERE, 'public', name))) return end(404, 'Not found');
      end(200, fs.readFileSync(path.join(HERE, 'public', name)), TYPES[path.extname(name)]);
    } catch (e) {
      if (typeof e.code === 'number' && !res.headersSent) return end(e.code, e.message);
      console.error(e);
      if (!res.headersSent) end(500, 'Something went wrong. See data/log.txt in the Claude Monitor folder.');
    }
  });

  return {
    server, db, reader, asks, tasks, jarvis, evening, shelf, news, aiNews, hotRepos,
    start() { running = tick(); clock20 = setInterval(() => { daytime().catch((e) => console.error(e)); }, 20_000); return running.then((x) => { daytime().catch((e) => console.error(e)); return x; }); },
    async stop() {
      stopped = evening.stopped = true; clearTimeout(timer); clearInterval(clock20);
      await running; clearTimeout(timer);
      jarvis.stopAll();
      await Promise.allSettled([...writing.values()]);
      await tasks.closeAll();
      for (const a of asks.list()) asks.drop(a.id);
      for (const s of streams) s.end();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      db.close();
    },
  };
}

function loadToken(dataDir, name = 'token') {
  fs.mkdirSync(dataDir, { recursive: true });
  const f = path.join(dataDir, name);
  try { const t = fs.readFileSync(f, 'utf8').trim(); if (t.length >= 32) return t; } catch { /* first run */ }
  const t = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(f, t, { mode: 0o600 });
  return t;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 4830;
  const claudeDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const dataDir = process.env.MONITOR_DATA || path.join(HERE, 'data');
  const token = loadToken(dataDir);
  // Says when and why the monitor started or stopped. Never holds messages or commands.
  const logFile = path.join(dataDir, 'log.txt');
  const log = (text) => { try { if (fs.existsSync(logFile) && fs.statSync(logFile).size > 200_000) fs.rmSync(logFile); fs.appendFileSync(logFile, `${new Date().toLocaleString('en-GB')}  ${text}\n`); } catch { /* the log is only a help */ } };
  process.on('uncaughtExceptionMonitor', (e) => log(`Stopped by an error: ${e?.stack ?? e}`));
  process.on('SIGHUP', () => { log('Stopped: its window was closed.'); process.exit(0); });
  const link = `http://127.0.0.1:${port}/?token=${token}`;
  const openPage = (always) => {
    if (always !== true && !process.argv.includes('--open')) return;
    const [cmd, args] = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', link]]
      : process.platform === 'darwin' ? ['open', [link]] : ['xdg-open', [link]];
    spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
  };
  const printError = console.error;
  console.error = (...a) => { printError(...a); log(a.map((x) => x?.stack ?? x).join(' ')); };
  // Starts the monitor without a window, waits until it answers, and ends.
  if (process.argv.includes('--background')) {
    const answers = () => new Promise((ok) => http.get({ host: '127.0.0.1', port, path: '/icon.svg', timeout: 1000 }, (r) => { r.resume(); ok(true); }).on('error', () => ok(false)));
    const was = await answers();
    if (!was) spawn(process.execPath, [fileURLToPath(import.meta.url)], { cwd: HERE, detached: true, windowsHide: true, stdio: 'ignore' }).unref();
    let up = was;
    for (let i = 0; i < 60 && !up; i++) { await new Promise((r) => setTimeout(r, 250)); up = await answers(); }
    if (up) openPage(); else { log('Did not start in the background.'); console.log('Claude Monitor did not start. data\\log.txt may say why.'); }
    process.exit(up ? 0 : 1);
  }
  // Claim the port first, so a second copy never touches the database.
  const probe = http.createServer().once('error', (e) => {
    if (e.code !== 'EADDRINUSE') throw e;
    console.log(`Port ${port} is already in use. If that is Claude Monitor, the page will open now.`);
    openPage();
  });
  probe.listen(port, '127.0.0.1', () => probe.close(() => {
    const app = createServer({ claudeDir, dataDir, token, hookKey: loadToken(dataDir, 'hook-key'), showTemp: false, daily: true, openPage: () => openPage(true), toast: (title, text) => windowsToast(title, text, `http://127.0.0.1:${port}/`), onQuit: () => { log('Turned off from the page.'); app.stop().finally(() => process.exit(0)); }, usage: new Usage({ run: () => runClaude(dataDir) }) });
    app.server.listen(port, '127.0.0.1', () => {
      console.log(`Claude Monitor is running.\n\n  ${link}\n\nKeep this link private. Close this window to stop.`);
      log(`Started on port ${port}.`);
      openPage();
      app.start().then(() => console.log('History loaded.'));
    });
    for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { log('Stopped with Ctrl+C.'); return app.stop().then(() => process.exit(0)); });
  }));
}
