import { list, goTo } from './fit.js';
import { githubPage } from './github.js';
import { heading, hammer, portal, pic, PAGE } from './team.js';

const $ = (s) => document.querySelector(s);
const view = $('#view'), tip = $('#tip');

// All text goes in as text nodes, never as HTML.
export function h(tag, props, ...kids) {
  const svg = ['svg', 'g', 'circle', 'rect', 'path', 'line', 'text'].includes(tag);
  const el = svg ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(9).filter((x) => x != null && x !== false));
  return el;
}

export const num = (n) => (n ?? 0).toLocaleString('en-US');
export const short = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}K` : num(n));
export const plural = (n, w) => `${num(n)} ${w}${n === 1 ? '' : 's'}`;
export function dur(ms) {
  if (ms == null) return '';
  const s = Math.round(ms / 1000);
  if (s < 1) return '<1s';
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const hr = Math.floor(m / 60);
  return hr < 48 ? `${hr}h ${m % 60}m` : `${Math.floor(hr / 24)}d`;
}
export const clock = (t, sec) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: sec ? '2-digit' : undefined });
const dayName = (d, o = { day: 'numeric', month: 'short' }) => new Date(d).toLocaleDateString('en-GB', o);
export const when = (t) => (!t ? '' : new Date(t).toDateString() === new Date().toDateString() ? `Today ${clock(t)}` : `${dayName(t)}, ${clock(t)}`);
export const folder = (p) => (p ?? '').split(/[\\/]/).filter(Boolean).pop() || 'Unknown folder';
const toolName = (n) => n.replace(/^mcp__(.+?)__(.+)$/, (_, s, t) => `${t} (${s.replace(/^claude_ai_/, '').replaceAll('_', ' ')})`);

const NAMES = { fable: 'Fable', opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku', mythos: 'Mythos' };
const modelName = (m) => { const x = m.match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?!\d)/); return x ? `${NAMES[x[1]] ?? x[1]} ${x[2]}${x[3] ? `.${x[3]}` : ''}` : m; };
// A model keeps its colour whatever the filter shows. The order is the stacking order,
// chosen so that neighbours stay distinct for colour-blind readers. Anything else is "Other".
const COLORS = [['claude-sonnet-5-6', '#ee7fac'], ['claude-sonnet-5-5', '#f2a600'], ['claude-opus-5-6', '#257de0'], ['claude-haiku-5-5', '#00b894'], ['claude-opus-5-5', '#f47230'], ['claude-fable-5-2', '#6a4ce2']];
const OTHER = '#9aa0a8';
const seriesOf = (m) => COLORS.find(([p]) => m === p || m.startsWith(`${p}[`))?.[0] ?? 'other';
const seriesName = (k) => (k === 'other' ? 'Other models' : modelName(k));
const colorOf = (k) => COLORS.find(([p]) => p === k)?.[1] ?? OTHER;

export async function get(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(r.status === 401 ? 'You are signed out. Open Claude Monitor again with start.cmd.' : await r.text());
  return r.json();
}

// ---- hover details
export function showTip(e, title, rows) {
  tip.replaceChildren(h('div', { class: 'h' }, title), ...rows.map(([v, l, c]) => h('div', null, c && h('i', { style: `background:${c}` }), h('b', null, v), h('span', null, l))));
  tip.hidden = false;
  const box = e.currentTarget.getBoundingClientRect();
  const x = e.clientX || box.x + box.width / 2, y = e.clientY || box.y + 20;
  const w = tip.offsetWidth, ht = tip.offsetHeight;
  tip.style.left = `${Math.max(8, x + 16 + w > innerWidth ? x - w - 16 : x + 16)}px`;
  tip.style.top = `${Math.max(8, Math.min(innerHeight - ht - 8, y - ht / 2))}px`;
}
export const hideTip = () => { tip.hidden = true; };
const tipOn = (title, rows) => { const f = (e) => showTip(e, title, rows); return { onpointermove: f, onfocus: f, onpointerleave: hideTip, onblur: hideTip }; };

function niceMax(v) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 4, 5, 10].find((k) => k * p >= v) * p;
}
const axis = (v) => (v >= 1e6 ? `${+(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `${+(v / 1e3).toFixed(2)}K` : num(+v.toFixed(1)));

/** Stacked columns. cols: [{label, title, parts:[{key,name,color,value}], onclick}] */
function columns(cols, { width = 900, height = 240, label, extra } = {}) {
  const L = 52, B = 26, T = 10, plotH = height - B - T, slot = (width - L) / cols.length;
  const w = Math.max(1, Math.min(24, slot - 2));
  const max = niceMax(Math.max(...cols.map((c) => c.parts.reduce((n, p) => n + p.value, 0))));
  const y = (v) => T + plotH * (1 - v / max);
  const svg = h('svg', { class: 'chart', viewBox: `0 0 ${width} ${height}`, role: 'group', 'aria-label': label });
  for (const f of [0, 0.25, 0.5, 0.75, 1]) {
    svg.append(h('line', { x1: L, x2: width, y1: y(max * f), y2: y(max * f), stroke: f ? '#e7e7e7' : '#c2c2c2' }),
      h('text', { x: L - 8, y: y(max * f) + 4, 'text-anchor': 'end' }, axis(max * f)));
  }
  const every = Math.ceil(56 / slot);
  cols.forEach((c, i) => {
    const x = L + slot * i + (slot - w) / 2;
    const total = c.parts.reduce((n, p) => n + p.value, 0);
    const rows = c.parts.filter((p) => p.value > 0).map((p) => [num(p.value), p.name, p.color]).reverse();
    const all = [...(rows.length > 1 || !rows.length ? [[num(total), 'tokens in total']] : []), ...rows, ...(extra?.(c) ?? [])];
    const g = h('g', { class: 'col', tabindex: 0, role: c.onclick ? 'button' : 'img', 'aria-label': `${c.title}: ${all.map((r) => `${r[0]} ${r[1]}`).join(', ')}`,
      style: c.onclick && 'cursor:pointer', onclick: c.onclick, onkeydown: c.onclick && ((e) => { if (e.key === 'Enter') c.onclick(); }), ...tipOn(c.title, all) },
    h('rect', { class: 'hit', x: L + slot * i, y: T, width: slot, height: plotH }));
    let base = 0;
    const shown = c.parts.filter((p) => p.value > 0);
    shown.forEach((p, j) => {
      const y1 = y(base), y0 = y(base + p.value), last = j === shown.length - 1;
      base += p.value;
      const gap = last ? 0 : Math.min(2, (y1 - y0) / 2);
      const top = y0 + gap, r = last ? Math.min(4, w / 2, y1 - top) : 0;
      g.append(h('path', { fill: p.color, d: `M${x} ${y1}V${top + r}Q${x} ${top} ${x + r} ${top}H${x + w - r}Q${x + w} ${top} ${x + w} ${top + r}V${y1}Z` }));
    });
    svg.append(g);
    if (i % every === 0 && L + slot * (i + 0.5) < width - 8) svg.append(h('text', { x: L + slot * (i + 0.5), y: height - 6, 'text-anchor': 'middle' }, c.label));
  });
  return svg;
}

function bars(rows, max) {
  return h('div', { class: 'bars' }, rows.map((r) => [
    h('span', { class: 'name' }, r.name),
    h('div', { class: 'bar', tabindex: 0, 'aria-label': `${r.name}: ${r.text}`, ...tipOn(r.name, r.tip) }, h('i', { style: `width:${(r.value / max) * 72}%` }), h('b', null, r.text))]));
}

const stat = (v, l, cls = '') => h('div', { class: `stat ${cls}` }, h('b', null, v), h('span', null, l));
const link = (s) => h('a', { href: `#session/${s.id}` }, s.title);
export const tick = (since) => h('time', { 'data-since': since }, dur(Date.now() - since));

// ---- shared with the Live screen
export function resetText(l, brief) {
  if (!l.resetsAt) return '';
  const left = l.resetsAt - Date.now();
  if (left <= 0) return 'This limit has just reset. Refresh to see the new number.';
  const m = Math.ceil(left / 60_000), hr = Math.floor(m / 60), d = Math.floor(hr / 24);
  const wait = m < 60 ? `${m} min` : hr < 24 ? `${hr} h ${m % 60} min` : `${plural(d, 'day')} ${hr % 24} h`;
  const on = new Date(l.resetsAt), next = new Date(); next.setDate(next.getDate() + 1);
  const day = on.toDateString() === new Date().toDateString() ? 'today' : on.toDateString() === next.toDateString() ? 'tomorrow' : dayName(on, { weekday: 'long', day: 'numeric', month: 'short' });
  if (brief) return `Resets in ${wait}`;
  return `Resets in ${wait}, ${day} at ${on.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
}
// ---- Live: who is working on what, and who is talking to whom
export const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private window */ } } };
export const live = { pick: '', seen: null, voice: store.get('voice') === 'on' };
export const STATES = { working: 'Working', 'needs-you': 'Needs your answer', quiet: 'No activity for a while', idle: 'Waiting for you' };
export const SUB = { running: 'Working', done: 'Finished', ended: 'Ended', quiet: 'No recent activity' };
export const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** A step in plain words. */
export function describe(name, label) {
  const l = label ? `: ${label}` : '';
  const verb = { Bash: 'Running a command', PowerShell: 'Running a command', Read: 'Reading a file', Write: 'Writing a file', Edit: 'Editing a file', NotebookEdit: 'Editing a notebook',
    Grep: 'Searching the code', Glob: 'Looking for files', WebSearch: 'Searching the web', WebFetch: 'Reading a web page', Agent: 'Working with a subagent', Task: 'Working with a subagent',
    Skill: 'Using a skill', AskUserQuestion: 'Asking you a question', ExitPlanMode: 'Waiting for you to approve a plan', ToolSearch: 'Finding the right tool', TodoWrite: 'Updating its plan', Workflow: 'Running a team of agents', Monitor: 'Watching for a change' }[name];
  return (verb ?? `Using ${toolName(name)}`) + l;
}
export function doing(s) {
  if (s.state === 'idle') return 'Finished. Waiting for your next message.';
  const mine = s.steps.filter((x) => !x.agent);
  if (s.state === 'needs-you') return s.asks?.length ? `Waiting for your decision` : !mine.some((x) => x.waiting) ? 'Waiting for your permission in its own window.' : mine.find((x) => x.waiting)?.name === 'ExitPlanMode' ? 'Waiting for you to approve its plan.' : 'Asked you a question and is waiting.';
  const busy = s.subs.filter((a) => a.state === 'running').length;
  const own = mine.filter((x) => x.name !== 'Agent' && x.name !== 'Task');
  if (own.length) return describe(own.at(-1).name, own.at(-1).label) + (own.length > 1 ? ` (and ${own.length - 1} more)` : '');
  if (busy) return `Waiting for ${plural(busy, 'subagent')}`;
  return s.state === 'other' ? `Status: ${s.raw}` : 'Thinking or writing';
}

const sessionTable = (rows) => tableList('sessions', ['Session', 'Last active', '#Steps', '#Errors', '#Tokens written'], rows, (s) => [
  [link(s), h('div', { class: 'sub' }, folder(s.project))], when(s.last_ts), num(s.tools), s.errors ? h('span', { class: 'bad' }, num(s.errors)) : '0', short(s.written)], { empty: 'No session matches that search.' });

// ---- small views inside a page, one at a time so that nothing scrolls
const views = {};
function tabs(name, items) {
  const all = items.filter(Boolean);
  const body = h('section', { class: 'card grow' });
  const bar = h('div', { class: 'seg', role: 'group', 'aria-label': 'Show' });
  const show = (k) => {
    views[name] = k;
    const [, , make] = all.find(([x]) => x === k) ?? all[0];
    bar.replaceChildren(...all.map(([x, label]) => h('button', { type: 'button', 'data-k': `${name}-${x}`, 'aria-pressed': String(x === (all.some(([y]) => y === k) ? k : all[0][0])), onclick: () => { show(x); bar.querySelector(`[data-k="${name}-${x}"]`).focus(); } }, label)));
    body.replaceChildren(...[make()].flat(9).filter(Boolean));
    layAll(body);
  };
  show(views[name] ?? all[0][0]);
  return { bar, body, show };
}
/** Draws a chart again when its box gets a size. */
const chart = (make) => { const el = h('div', { class: 'fit' }); const lay = () => { if (el.clientHeight > 60) el.replaceChildren(make(el.clientWidth, el.clientHeight)); }; new ResizeObserver(lay).observe(el); el.lay = lay; return el; };
const layAll = (el) => { for (const x of el.querySelectorAll('.fitlist,.fit')) x.lay?.(); };
const tableList = (key, heads, rows, draw, o = {}) => list(key, rows, (r) => h('tr', null, draw(r).map((c, i) => h('td', { class: heads[i].startsWith('#') ? 'n' : i === 0 ? 't' : null }, c))), { ...o, wrap: (body) => h('table', null, h('thead', null, h('tr', null, heads.map((x) => h('th', { scope: 'col', class: x.startsWith('#') ? 'n' : null }, x.replace('#', ''))))), body) });

// ---- Activity
const saved = { days: 30, project: '' };
async function activityPage() {
  const d = await get(`/api/activity?days=${saved.days}&project=${encodeURIComponent(saved.project)}`);
  const set = (k, v) => { saved[k] = v; render(); };
  const keys = [...COLORS.map(([k]) => k), 'other'].filter((k) => d.daily.some((r) => seriesOf(r.model) === k));
  const map = new Map();
  for (const r of d.daily) { const o = map.get(r.day) ?? {}; const k = seriesOf(r.model); o[k] = (o[k] ?? 0) + r.written; map.set(r.day, o); }
  const days = [];
  if (d.total.replies) for (let x = new Date(d.from); x <= d.to; x.setDate(x.getDate() + 1)) {
    const iso = `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
    days.push({ day: iso, label: dayName(x), title: dayName(x, { weekday: 'short', day: 'numeric', month: 'short' }), parts: keys.map((k) => ({ key: k, name: seriesName(k), color: colorOf(k), value: map.get(iso)?.[k] ?? 0 })) });
  }
  const range = saved.days === 1 ? 'today' : saved.days ? `in the last ${saved.days} days` : 'since your first saved session';
  const filled = days.filter((c) => c.parts.some((p) => p.value)).reverse();
  const t = d.total.replies && tabs('activity', [
    ['days', 'By day', () => [h('div', { class: 'head' }, h('h2', null, 'Tokens written by day'), keys.length > 1 && h('div', { class: 'legend' }, keys.map((k) => h('span', null, h('i', { style: `background:${colorOf(k)}` }), seriesName(k))))),
      chart((width, height) => columns(days, { width, height, label: 'Tokens written by day and model' }))]],
    ['table', 'Table', () => tableList('act-days', ['Day', ...keys.map((k) => `#${seriesName(k)}`), '#Total'], filled, (c) => [c.title, ...c.parts.map((p) => num(p.value)), num(c.parts.reduce((n, p) => n + p.value, 0))])],
    ['projects', 'Projects', () => { const max = d.projects[0]?.written || 1; return list('act-projects', d.projects, (p) => bars([{ name: folder(p.project), value: p.written, text: short(p.written), tip: [[num(p.written), 'tokens written'], [num(p.sessions), p.sessions === 1 ? 'session' : 'sessions'], ['', p.project ?? '']] }], max)); }],
    ['top', 'Busiest sessions', () => tableList('act-top', ['Session', '#Tokens written'], d.top, (s) => [[link(s), h('div', { class: 'sub' }, `${folder(s.project)} · ${when(s.last_ts)}`)], short(s.written)])],
    ['models', 'Models', () => tableList('act-models', ['Model', '#Replies', '#Input', '#Cache writes', '#Cache reads', '#Written'], d.models, (m) => [modelName(m.model), num(m.replies), short(m.input), short(m.cache_write), short(m.cache_read), short(m.written)])],
  ]);
  return [
    h('div', { class: 'filters band' }, heading('thor', 'Activity'),
      h('div', { class: 'seg', role: 'group', 'aria-label': 'Period' }, [[1, 'Today'], [7, '7 days'], [30, '30 days'], [90, '90 days'], [0, 'All']].map(([v, l]) => h('button', { type: 'button', 'data-k': `d${v}`, 'aria-pressed': String(saved.days === v), onclick: () => set('days', v) }, l))),
      (() => { const s = h('select', { 'aria-label': 'Project', 'data-k': 'project', onchange: (e) => set('project', e.target.value) }, h('option', { value: '' }, 'All projects'),
        d.allProjects.map((p) => h('option', { value: p }, d.allProjects.filter((q) => folder(q) === folder(p)).length > 1 ? p : folder(p)))); s.value = saved.project; return s; })(),
      days.length > 1 && hammer(days.map((c) => c.parts.reduce((n, p) => n + p.value, 0))),
      h('p', { class: 'foot' }, `History starts on ${dayName(d.history_from, { day: 'numeric', month: 'long', year: 'numeric' })} and covers this PC only.`)),
    h('div', { class: 'head' }, h('div', { class: 'stats' }, stat(short(d.total.written), `Tokens Claude wrote ${range}`), stat(num(d.total.sessions), d.total.sessions === 1 ? 'Session' : 'Sessions'), stat(num(d.total.replies), 'Claude replies')), t && t.bar),
    t ? t.body : h('p', { class: 'empty' }, 'No Claude activity for this period and project.'),
  ];
}

// ---- Sessions
let search = '';
async function sessionsPage() {
  const all = await get('/api/sessions');
  const box = h('section', { class: 'card grow' });
  const fill = () => {
    const f = search.trim().toLowerCase();
    box.replaceChildren(sessionTable(all.filter((s) => !f || `${s.title} ${s.project} ${s.branch ?? ''}`.toLowerCase().includes(f))));
    layAll(box);
  };
  fill();
  const input = h('input', { type: 'search', 'data-k': 'search', placeholder: 'Search title, folder or branch', 'aria-label': 'Search sessions', oninput: (e) => { search = e.target.value; goTo('sessions', 0); fill(); } });
  input.value = search;
  return [h('div', { class: 'head band' }, heading('strange', 'Sessions', h('p', { class: 'sub' }, `${plural(all.length, 'session')} saved`)), all.length > 0 && portal(all.map((s) => s.last_ts)), input), box];
}

// ---- One session
let state = {};
async function sessionPage(id) {
  if (state.id !== id) { state = { id, open: new Set(), filter: 'all', labels: {}, fetched: false }; goTo('turns', 0); views.session = 'turns'; }
  const st = state;
  const s = await get(`/api/session?id=${encodeURIComponent(id)}`);
  const match = (x) => st.filter === 'all' || (st.filter === 'errors' ? x.error || x.kind === 'api_error' : x.slow);
  const what = (x) => {
    if (x.kind === 'compact') return 'Conversation was shortened to free up space';
    if (x.kind === 'api_error') return h('span', { class: 'bad' }, 'Connection to Claude failed');
    return [h('strong', null, toolName(x.name)), st.labels[x.id] ? ` ${st.labels[x.id]}` : '', x.sub && h('em', null, ' · subagent'), x.waits && h('em', null, ' · waiting for you'), x.error && h('span', { class: 'bad' }, ' · Error')];
  };
  const errs = s.errors ?? 0, slow = s.turns.reduce((n, t) => n + t.slow, 0);
  const isOpen = (t) => st.filter !== 'all' || st.open.has(t.n);
  /** Messages, with the steps of the opened ones listed under them. */
  const rows = () => s.turns.filter((t) => st.filter === 'all' || t.steps.some(match)).reverse().flatMap((t) => [{ t }, ...(isOpen(t) ? (t.steps.length ? t.steps.filter(match).map((x) => ({ x })) : [{ none: true }]) : [])]);
  const drawRow = ({ t, x }) => {
    if (t) return h('div', { class: 'turn' }, h('button', { type: 'button', 'aria-expanded': String(isOpen(t)), 'data-k': `t${t.n}`, onclick: () => { if (st.filter !== 'all') return; st.open.has(t.n) ? st.open.delete(t.n) : st.open.add(t.n); goTo('turns', rows().findIndex((r) => r.t === t)); tab.show('turns'); view.querySelector(`[data-k=t${t.n}]`)?.focus(); } },
      h('span', null, h('strong', null, t.start ? 'Before your first message' : `Your message ${t.n}`), h('span', { class: 'sub' }, `  ${when(t.ts)}`)),
      h('span', { class: 'facts' }, t.errors > 0 && h('span', { class: 'bad' }, plural(t.errors, 'error')), t.slow > 0 && h('span', null, `${t.slow} slow`), h('span', null, plural(t.steps.length, 'step')), h('span', null, dur(t.end - t.ts)), h('span', null, `${short(t.written)} tokens`))));
    if (!x) return h('p', { class: 'stepline' }, h('span'), h('em', null, 'Claude replied without using any tools.'));
    return h('div', { class: `stepline ${x.error || x.kind === 'api_error' ? 'err' : x.slow ? 'slow' : ''}` }, h('time', null, clock(x.ts, true)), h('span', { class: 'what' }, what(x)), h('span', { class: 'd' }, x.kind !== 'tool' ? '' : x.ms == null ? 'No result' : dur(x.ms)));
  };
  const wrote = s.turns.filter((t) => t.written > 0);
  const jump = (t) => { st.filter = 'all'; st.open.add(t.n); goTo('turns', rows().findIndex((r) => r.t === t)); hideTip(); tab.show('turns'); };
  const tab = tabs('session', [
    ['turns', 'Messages', () => [h('div', { class: 'head' }, h('p', { class: 'sub' }, 'Newest first. Select a message to see its steps. Slow means over a minute.'),
      h('div', { class: 'seg', role: 'group', 'aria-label': 'Filter' }, [['all', 'All'], ['errors', `Errors (${errs})`], ['slow', `Slow (${slow})`]].map(([v, l]) => h('button', { type: 'button', 'data-k': `f${v}`, 'aria-pressed': String(st.filter === v), onclick: () => { st.filter = v; goTo('turns', 0); tab.show('turns'); view.querySelector(`[data-k=f${v}]`).focus(); } }, l)))),
    list('turns', rows(), drawRow, { newest: true, empty: st.filter === 'errors' ? 'No errors in this session.' : st.filter === 'slow' ? 'No step took longer than a minute.' : 'No messages yet.' })]],
    wrote.length > 1 && ['tokens', 'Tokens', () => [h('p', { class: 'sub' }, 'Tokens written by message. Select a column to open that message.'), chart((width, height) => columns(wrote.map((t) => ({ label: String(t.n), title: t.start ? 'Before your first message' : `Message ${t.n}, ${when(t.ts)}`, parts: [{ name: 'tokens written', color: '#257de0', value: t.written }], t, onclick: () => jump(t) })),
      { width, height, label: 'Tokens written for each message', extra: (c) => [[num(c.t.steps.length), 'steps'], [short(c.t.context), 'tokens of context']] }))]],
    s.tools_by_name.length > 0 && ['tools', 'Tools', () => [h('p', { class: 'sub' }, 'Time includes waiting for your approval. Steps that ran together are each counted in full.'), tableList('tools', ['Tool', '#Uses', '#Errors', '#Total time'], s.tools_by_name, (t) => [[toolName(t.name), t.waits && h('div', { class: 'sub' }, 'Waiting for you')], num(t.count), t.errors ? h('span', { class: 'bad' }, num(t.errors)) : '0', dur(t.ms)])]],
    s.agents.length > 0 && ['agents', 'Subagents', () => tableList('agents', ['Subagent', '#Steps', '#Time', '#Tokens written'], s.agents, (a) => [[a.type || 'Subagent', h('div', { class: 'sub' }, a.description)], num(a.tools), dur(a.last_ts - a.first_ts), short(a.written)])],
  ]);
  const wanted = s.turns.reduce((n, t) => n + t.steps.length, 0);
  if (st.fetched !== wanted) { st.fetched = wanted; get(`/api/labels?id=${id}`).then((l) => { st.labels = l; if (state === st && views.session === 'turns' && tab.body.isConnected) tab.show('turns'); }).catch(() => { st.fetched = false; }); }
  return [
    h('div', { class: 'head band' }, h('span', { class: 'stand' }, pic('strange')), h('div', { class: 'title' }, h('h1', { class: 'one' }, s.title),
      h('p', { class: 'sub one' }, h('a', { href: '#sessions' }, 'Sessions'), ' · ', [folder(s.project), s.branch, s.first_ts && `${when(s.first_ts)} to ${when(s.last_ts)}`].filter(Boolean).join(' · '), s.pr_url && [' · ', h('a', { href: s.pr_url, target: '_blank', rel: 'noreferrer' }, 'Pull request')])),
    s.removed ? h('p', { class: 'sub' }, 'Removed. Restore it on the Tokens page.') : control && h('div', { class: 'filters' }, s.open && h('button', { type: 'button', class: 'more flat', 'data-k': 'end', onclick: () => control.endChat({ ...s, mine: false }) }, 'End chat'), h('button', { type: 'button', class: 'more flat', 'data-k': 'remove', onclick: () => control.removeChat(s, () => { location.hash = 'sessions'; }) }, 'Remove'), h('button', { type: 'button', class: 'main-btn', 'data-k': 'continue', onclick: () => desk.continueChat(s.id, s.title) }, 'Send a message to this chat'))),
    h('div', { class: 'head' }, h('div', { class: 'stats' }, stat(short(s.written), 'Tokens written'), stat(dur(s.working_ms) || '0s', 'Working time'),
      stat(num(s.tools), 'Steps'), stat(num(errs), 'Errors'), stat(short(s.peak_context), 'Largest context'), s.compactions > 0 && stat(num(s.compactions), 'Times shortened')), tab.bar),
    tab.body,
  ];
}

// ---- drawing and live updates
let seq = 0;
let desk = null, hud = null, control = null;
async function render({ live = false } = {}) {
  const me = ++seq;
  const [name, id] = (location.hash.slice(1) || 'live').split('/');
  const page = { tokens: async () => (await import('./tokens.js')).tokensPage(() => render()), github: () => githubPage(() => render()), clickup: async () => (await import('./clickup.js')).clickupPage(() => render()), activity: activityPage, sessions: sessionsPage, session: () => sessionPage(id) }[name];
  if (live && name === 'clickup' && view.querySelector('.board')) return; // it keeps itself up to date, and you may be typing
  $('#hud').hidden = !!page; view.hidden = !page;
  const enter = document.body.dataset.page !== name;
  const dress = () => { document.body.dataset.page = name; document.body.dataset.hero = PAGE[name] ?? 'iron'; };
  for (const a of document.querySelectorAll('nav a')) {
    const on = a.hash === `#${name === 'session' ? 'sessions' : name}`;
    on ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current');
  }
  if (!page) { dress(); $('#headline').hidden = false; document.title = 'Claude Monitor'; view.replaceChildren(); hideTip(); await hud?.update().catch(() => {}); return; }
  $('#headline').hidden = true;
  if (!live) view.classList.add('stale');
  let kids;
  try { kids = await page(); } catch (e) { if (live && view.childElementCount) return; kids = [h('p', { class: 'empty' }, e.message === 'Failed to fetch' ? 'Claude Monitor is not running. Start it with start.cmd.' : e.message)]; }
  if (me !== seq) return;
  const focus = document.activeElement?.dataset?.k;
  const caret = document.activeElement?.selectionStart;
  dress();
  view.replaceChildren(...kids.flat(9).filter(Boolean));
  view.classList.remove('stale');
  if (enter) { view.classList.remove('enter'); void view.offsetWidth; view.classList.add('enter'); setTimeout(() => view.classList.remove('enter'), 900); }
  hideTip();
  layAll(view);
  if (focus) { const f = view.querySelector(`[data-k="${focus}"]`); f?.focus({ preventScroll: true }); if (caret != null && f?.setSelectionRange) f.setSelectionRange(caret, caret); }
  document.title = `${view.querySelector('h1')?.textContent ?? 'Activity'} · Claude Monitor`;
}

async function status() {
  const s = await get('/api/status').catch(() => null);
  if (!s) return;
  const n = $('#notice');
  const broken = s.issues.filter((i) => !i.kind.startsWith('new record'));
  if (!s.ready) { n.hidden = false; n.textContent = `Reading your Claude history: ${s.total ? Math.min(99, Math.floor((s.done / s.total) * 100)) : 0}%. Numbers will grow until this finishes.`; setTimeout(status, 1000); if (location.hash !== '#sessions') render({ live: true }); return; }
  n.hidden = !broken.length;
  if (broken.length) n.textContent = `Some Claude records could not be read (${broken.map((i) => `${i.kind}: ${i.count}`).join(', ')}). A Claude Code update may have changed its format, so numbers may be too low.`;
}

let pending;
let pressed = false; // redrawing between press and release would lose the click
addEventListener('pointerdown', () => { pressed = true; });
for (const e of ['pointerup', 'pointercancel']) addEventListener(e, () => { pressed = false; });
function changed() {
  desk?.changed();
  if (pending) return;
  // Heavier pages refresh less often than the live page.
  pending = setTimeout(() => {
    pending = null;
    if (document.hidden || pressed || !tip.hidden || String(getSelection())) return void (missed = true);
    render({ live: true });
  }, /^#(activity|session|github|tokens)/.test(location.hash) ? 5000 : 400);
}
let missed = false;
document.addEventListener('visibilitychange', () => { if (!document.hidden && missed) { missed = false; render({ live: true }); } });
setInterval(() => {
  if (missed && !document.hidden && !pressed && tip.hidden && !String(getSelection())) { missed = false; render({ live: true }); }
  for (const t of document.querySelectorAll('[data-since]')) t.textContent = dur(Date.now() - t.dataset.since);
}, 1000);
// "No activity" depends on the clock, not on new data.
setInterval(() => { if (!document.hidden && /^(#live)?$/.test(location.hash)) render({ live: true }); }, 30_000);

const events = new EventSource('/api/events');
events.onopen = () => { $('#link').textContent = 'Live'; status(); desk?.changed(); render({ live: true }); };
events.onerror = () => { $('#link').textContent = 'Not connected'; };
events.onmessage = changed;
let version = '';
events.addEventListener('version', (e) => { if (version && version !== e.data) location.reload(); version = e.data; });
let resize;
addEventListener('resize', () => { clearTimeout(resize); resize = setTimeout(() => render({ live: true }), 200); });
addEventListener('hashchange', () => { scrollTo(0, 0); render(); view.focus({ preventScroll: true }); });
// Loaded here because it uses the helpers above.
import('./hud.js').then(async (m) => { hud = m; desk = await import('./desk.js'); control = await import('./tokens.js'); await desk.refresh(); render({ live: true }); });
render();
