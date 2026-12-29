// The team: which hero stands for which kind of work, their pictures, and the infographics.
import { h, plural, num, showTip, hideTip } from './app.js';
import { openSheet } from './fit.js';

export const HEROES = {
  iron: ['Iron Man', '#c7241c', 'Builds: writes and changes files. Jarvis works for this one.', 'live'],
  thor: ['Thor', '#2f7fd0', 'Runs commands. Keeps the Activity page.', 'activity'],
  hawk: ['Hawkeye', '#7c3aed', 'Finds things: reads files and searches the code.'],
  spider: ['Spider-Man', '#d3202b', 'Searches the web. Keeps the GitHub page.', 'github'],
  strange: ['Doctor Strange', '#d9780f', 'Thinks and writes. Keeps your old sessions.', 'sessions'],
  ant: ['Ant-Man', '#a81f22', 'The small helpers: subagents.'],
  vision: ['Vision', '#1f8f63', 'Uses skills, connectors and other tools.'],
  fury: ['Nick Fury', '#3d4252', 'Waits for your decision: questions and permissions.'],
  cap: ['Captain America', '#2a62bd', 'Work done, waiting for your next order. Keeps the ClickUp missions.', 'clickup'],
  hulk: ['Hulk', '#4f9a35', 'Token use. Gets angry when a chat wastes tokens or is stuck.', 'tokens'],
  panther: ['Black Panther', '#5b3fa8', 'Guards your Claude limits.'],
  widow: ['Black Widow', '#c4351f', 'Knows everything you did: the daily summary.'],
};
export const PAGE = { live: 'iron', tokens: 'hulk', github: 'spider', clickup: 'cap', activity: 'thor', sessions: 'strange', session: 'strange' };
const TOOL = { Bash: 'thor', PowerShell: 'thor', Write: 'iron', Edit: 'iron', NotebookEdit: 'iron', Read: 'hawk', Grep: 'hawk', Glob: 'hawk', ToolSearch: 'hawk', WebSearch: 'spider', WebFetch: 'spider', Agent: 'ant', Task: 'ant', Workflow: 'ant', TodoWrite: 'strange', AskUserQuestion: 'fury', ExitPlanMode: 'fury' };

/** The hero for what a chat is doing right now. */
export function heroOf(s) {
  if (s.state === 'needs-you') return 'fury';
  if (s.state === 'idle') return 'cap';
  if (s.state === 'quiet') return 'hulk';
  const mine = s.steps.filter((x) => !x.agent), own = mine.filter((x) => TOOL[x.name] !== 'ant').at(-1);
  if (own) return TOOL[own.name] ?? 'vision';
  return mine.length || s.subs.some((a) => a.state === 'running') ? 'ant' : 'strange';
}
export const pic = (k, cls = '') => h('img', { src: `hero-${k}.svg`, alt: '', class: `hero ${cls}`, decoding: 'sync', draggable: 'false', style: `--hero:${HEROES[k][1]}` });
/** A page heading with its hero. */
export const heading = (k, name, ...under) => h('div', { class: 'title hero-title' }, h('span', { class: 'stand' }, pic(k)), h('div', { class: 'title' }, h('h1', { class: 'comic' }, name), ...under));

// ---- the team strip on the Live screen
let seen = new Map(), first = true;
export function drawTeam(box, { active, alerts, left, chats }) {
  const n = {};
  for (const s of active) { const k = heroOf(s); n[k] = (n[k] ?? 0) + 1; const subs = s.subs.filter((a) => a.state === 'running').length; if (subs) n.ant = (n.ant ?? 0) + subs - (k === 'ant' ? 1 : 0); }
  if (alerts) n.hulk = (n.hulk ?? 0) + alerts;
  const badge = (k) => (k === 'panther' ? (left == null ? null : `${left}%`) : k === 'widow' ? chats || null : n[k] ?? null);
  box.replaceChildren(h('button', { type: 'button', class: `team ${first ? 'assemble' : ''}`, 'data-k': 'team', 'aria-label': 'The team: who does what', onclick: () => roster(badge) }, Object.keys(HEROES).map((k, i) => {
    const b = badge(k), was = seen.get(k); seen.set(k, b);
    return h('span', { class: `mate ${b ? 'on' : ''} ${b && was !== undefined && !was ? 'hop' : ''}`, style: `--hero:${HEROES[k][1]};--i:${i}`, title: `${HEROES[k][0]}. ${HEROES[k][2]}` }, pic(k), b && h('b', null, String(b)));
  })));
  if (active.length || chats) first = false;
}
function roster(badge) {
  openSheet('The team', 'Each hero stands for one kind of work. Coloured heroes are busy right now.', h('div', { class: 'roster' }, Object.entries(HEROES).map(([k, [name, , job, page]]) => {
    const b = badge(k), inside = [pic(k), h('span', null, h('strong', { class: 'comic' }, name), h('span', { class: 'sub' }, job)), b && h('b', { class: 'count-badge' }, String(b))];
    return page ? h('a', { href: `#${page}`, class: `mate-card ${b ? 'on' : ''}`, style: `--hero:${HEROES[k][1]}`, onclick: () => document.querySelector('#shut')?.click() }, inside) : h('div', { class: `mate-card ${b ? 'on' : ''}`, style: `--hero:${HEROES[k][1]}` }, inside);
  })));
}

// ---- infographics
const svg = (w, ht, label, ...kids) => h('svg', { width: w, height: ht, viewBox: `0 0 ${w} ${ht}`, role: 'img', 'aria-label': label, class: 'info' }, ...kids);
const xy = (x, y, r, a) => `${(x + r * Math.sin(a)).toFixed(1)} ${(y - r * Math.cos(a)).toFixed(1)}`;
const arc = (x, y, r, a, b) => `M${xy(x, y, r, a)}A${r} ${r} 0 ${b - a > Math.PI ? 1 : 0} 1 ${xy(x, y, r, b)}`;
const said = (g, words, note) => h('div', { class: 'infographic' }, g, h('div', null, h('strong', null, words), h('span', { class: 'sub' }, note)));

/** Hulk's anger: today's use against a usual day. The scale ends at twice a usual day. */
export function anger(share) {
  const P = Math.PI, at = (v) => -P / 2 + P * Math.min(1, v / 2), a = at(share), mood = share < 0.75 ? 'Calm' : share < 1.25 ? 'Grumpy' : 'Hulk angry!';
  return said(svg(112, 64, `${Math.round(share * 100)}% of a usual day`, [[0, 0.75, '#8fd069'], [0.75, 1.25, '#f0b429'], [1.25, 2, '#d8402f']].map(([f, t, c]) => h('path', { d: arc(56, 57, 44, at(f) + 0.03, at(t) - 0.03), stroke: c, 'stroke-width': 13, fill: 'none' })),
    h('path', { d: `M${xy(56, 57, 6, a - P / 2)}L${xy(56, 57, 42, a)}L${xy(56, 57, 6, a + P / 2)}Z`, fill: '#1a1c2c' }), h('circle', { cx: 56, cy: 57, r: 6, fill: '#1a1c2c' })), mood, `${Math.round(share * 100)}% of a usual day`);
}
/** Spider-Man's web: contributions for each day of the week, all year. */
export function web(days) {
  const sum = Array(7).fill(0), names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  for (const d of days) sum[new Date(`${d.date}T00:00`).getDay()] += d.n;
  const max = Math.max(...sum, 1), X = 78, Y = 66, R = 46, a = (i) => (i * 2 * Math.PI) / 7, best = sum.indexOf(Math.max(...sum));
  const ring = (r) => `M${xy(X, Y, r, 0)}${names.map((_, i) => `Q${xy(X, Y, r * 0.8, a(i + 0.5))} ${xy(X, Y, r, a(i + 1))}`).join('')}Z`;
  return h('div', { class: 'webbox', title: `Contributions by day of the week. Busiest: ${names[best]}` }, svg(156, 128, `Contributions by day of the week: ${names.map((x, i) => `${x} ${num(sum[i])}`).join(', ')}`, [0.33, 0.66, 1].map((k) => h('path', { d: ring(R * k), fill: 'none', stroke: '#c9ced8' })), names.map((_, i) => h('path', { d: `M${X} ${Y}L${xy(X, Y, R + 3, a(i))}`, stroke: '#c9ced8' })),
    h('path', { d: `M${sum.map((v, i) => xy(X, Y, Math.max(3, (R * v) / max), a(i))).join('L')}Z`, fill: '#d3202b', 'fill-opacity': 0.24, stroke: '#d3202b', 'stroke-width': 2, 'stroke-linejoin': 'round' }), sum.map((v, i) => { const [x, y] = xy(X, Y, Math.max(3, (R * v) / max), a(i)).split(' '); return h('circle', { cx: x, cy: y, r: 2.6, fill: '#d3202b' }); }),
    names.map((x, i) => { const [tx, ty] = xy(X, Y, R + 13, a(i)).split(' '); return h('text', { x: tx, y: +ty + 4, 'text-anchor': i === 0 ? 'middle' : i < 4 ? 'start' : 'end', class: i === best ? 'best' : null }, x); })));
}
/** Captain America's shield: how much of the missions is finished and in work. */
export function shield(tickets) {
  const all = tickets.length || 1, done = tickets.filter((t) => t.type === 'done' || t.type === 'closed').length, work = tickets.filter((t) => t.type === 'custom').length, T = Math.PI * 2;
  const ring = (r, v, c) => [h('circle', { cx: 32, cy: 32, r, fill: 'none', stroke: '#e3e7ee', 'stroke-width': 6 }), v > 0 && (v >= 1 ? h('circle', { cx: 32, cy: 32, r, fill: 'none', stroke: c, 'stroke-width': 6 }) : h('path', { d: arc(32, 32, r, 0, T * v), fill: 'none', stroke: c, 'stroke-width': 6 }))];
  const star = Array.from({ length: 10 }, (_, i) => xy(32, 32, i % 2 ? 4.4 : 11, (i * Math.PI) / 5)).join('L');
  return said(svg(64, 64, `${done} of ${tickets.length} finished, ${work} in work`, ring(28, done / all, '#c7241c'), ring(20, work / all, '#2a62bd'), h('circle', { cx: 32, cy: 32, r: 14, fill: '#2a62bd' }), h('path', { d: `M${star}Z`, fill: '#fff' })), `${done} of ${tickets.length} done`, [h('i', { class: 'key red' }), 'done ', h('i', { class: 'key blue' }), `${work} in work`]);
}
/** Thor's hammer: the latest day against the best day of the period. */
export function hammer(totals) {
  const best = Math.max(...totals, 1), k = totals.at(-1) / best, x = 16 + 118 * k, bolt = 'M0 0L8 0L4 7L10 7L-3 20L1 10L-5 10Z';
  return said(svg(160, 46, `Today is ${Math.round(k * 100)}% of the best day`, h('rect', { x: 16, y: 32, width: 122, height: 9, rx: 4.5, fill: '#dbe7f5' }), h('rect', { x: 16, y: 32, width: Math.max(9, 122 * k), height: 9, rx: 4.5, fill: '#2f7fd0' }), h('path', { d: bolt, transform: 'translate(146 20)', fill: '#f0b429', stroke: '#1a1c2c', 'stroke-width': 1.4, 'stroke-linejoin': 'round' }),
    h('g', { transform: `translate(${x} 0)` }, h('path', { d: 'M-12 3H12L14 6V17L12 20H-12L-14 17V6Z', fill: '#b9c5d4', stroke: '#1a1c2c', 'stroke-width': 2, 'stroke-linejoin': 'round' }), h('rect', { x: -2.500, y: 20, width: 5, height: 13, fill: '#8b5a2b', stroke: '#1a1c2c', 'stroke-width': 1.500 }))), k >= 1 ? 'Best day yet!' : `${Math.round(k * 100)}% of your best day`, 'tokens written today');
}
/** Doctor Strange's portal: at which hours your sessions were last active. */
export function portal(times) {
  const n = Array(24).fill(0); for (const t of times) if (t) n[new Date(t).getHours()]++;
  const max = Math.max(...n, 1), top = n.indexOf(Math.max(...n)), hour = (x) => `${x % 12 || 12} ${x < 12 ? 'am' : 'pm'}`, C = 36;
  const show = (i) => ({ onpointermove: (e) => showTip(e, `${hour(i)} to ${hour((i + 1) % 24)}`, [[num(n[i]), n[i] === 1 ? 'session' : 'sessions', '#d9780f']]), onpointerleave: hideTip });
  return said(svg(72, 72, `Sessions by hour of the day. Most at ${hour(top)}`, h('circle', { cx: C, cy: C, r: 34.500, fill: 'none', stroke: '#ffb84d', 'stroke-width': 1.500 }), n.map((v, i) => { const a = (i * Math.PI) / 12; return h('path', { d: `M${xy(C, C, 13, a)}L${xy(C, C, 13 + 1.500 + (19 * v) / max, a)}`, stroke: i === top ? '#c7241c' : '#d9780f', 'stroke-width': 3.400, 'stroke-linecap': 'round', ...show(i) }); }), h('circle', { cx: C, cy: C, r: 8, fill: '#e4b23a', stroke: '#1a1c2c', 'stroke-width': 1.500 }), h('circle', { cx: C, cy: C, r: 3.500, fill: '#35d07f' })), `Busiest at ${hour(top)}`, `${plural(times.length, 'session')} by hour, midnight on top`);
}
