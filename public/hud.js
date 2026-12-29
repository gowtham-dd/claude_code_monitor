// The Live screen: Jarvis in the middle, chats around, limits and today on the left, messages on the right.
import { h, get, folder, short, num, plural, clock, cap, tick, describe, doing, resetText, store, live, STATES, SUB } from './app.js';
import { Scene } from './scene.js';
import { list, pages, openSheet, goTo } from './fit.js';
import { keepFresh } from './github.js';
import * as desk from './desk.js';
import { makeTickets } from './tickets.js';
import { openJarvis, closeJarvis } from './jarvis.js';
import { pic, heroOf, HEROES, drawTeam } from './team.js';
import { endChat, stopAgent } from './tokens.js';

const $ = (s) => document.querySelector(s);
const scene = new Scene($('#scene'));
let data = { active: [], recent: [], feed: {} };
let turn = 0; // which group of chats is shown when there are too many

// ---- what Jarvis says
let talking = false, thinking = false;
function mood() {
  const st = (s) => data.active.filter((x) => x.state === s).length;
  const need = st('needs-you'), work = st('working');
  scene.mode = thinking ? 'thinking' : talking ? 'speaking' : need ? 'needs' : work ? 'working' : 'ready';
  $('#mood').textContent = thinking ? 'Hmm, let me think…' : talking ? 'Listen up!' : need ? `${plural(need, 'chat')} ${need === 1 ? 'needs' : 'need'} you!` : work ? `${plural(work, 'chat')} hard at work!` : data.active.length ? 'All done. What is next?' : 'All quiet. Ask me!';
}
let voiceNow = null;
/** Speaks with a voice that runs on this PC, so nothing is sent anywhere. */
export function say(text, force = false) {
  if ((!live.voice && !force) || !window.speechSynthesis) return;
  const v = speechSynthesis.getVoices().filter((x) => x.localService && x.lang.startsWith('en'));
  if (!v.length) return;
  const u = new SpeechSynthesisUtterance(text);
  u.voice = v.find((x) => x.lang === 'en-IN') ?? v.find((x) => x.lang === 'en-GB') ?? v[0];
  u.onstart = () => { talking = true; voiceNow = u; mood(); };
  u.onend = u.onerror = () => { if (voiceNow === u) { talking = false; mood(); } };
  speechSynthesis.speak(u);
}
export const hush = () => { window.speechSynthesis?.cancel(); talking = false; mood(); };

// ---- chats around Jarvis
const was = new Map(); // the hero each chat had, so that a change can be shown
function node(s) {
  const k = heroOf(s), swap = was.has(s.id) && was.get(s.id) !== k; was.set(s.id, k);
  const subs = s.subs.filter((a) => a.state === 'running');
  return h('div', { class: 'spot' }, h('button', { type: 'button', class: `node ${s.state}`, 'data-s': s.id, 'data-k': `n${s.id}`, 'aria-pressed': String(live.pick === s.id), style: `--hero:${HEROES[k][1]}`, title: `${HEROES[k][0]}: ${HEROES[k][2]}\n${s.title}\n${s.project ?? ''}${s.repo?.name ? `\nGitHub: ${s.repo.name}` : ''}`, onclick: () => pick(live.pick === s.id ? '' : s.id) },
    h('span', { class: `disc ${swap ? 'swap' : ''}` }, pic(k)), h('span', { class: 'state' }, h('span', { class: `dot ${s.state}` }), h('span', { class: 'one' }, STATES[s.state] ?? 'Open'), s.since && h('span', { class: 'sub' }, tick(s.since))),
    h('strong', null, s.title), h('span', { class: 'one' }, h('em', { title: s.repo?.name ?? s.project }, s.repo?.label ?? folder(s.project)), ` · ${desk.warned(s.id) ?? (s.state === 'idle' ? 'Finished' : doing(s))}`)),
  subs.length > 0 && h('div', { class: 'subs' }, subs.slice(0, 2).map((a) => {
    const step = s.steps.filter((x) => x.agent === a.id).at(-1);
    return h('span', { class: 'chip one', 'data-a': a.id, title: a.description }, pic('ant'), h('strong', null, cap(a.type || 'Subagent')), ` ${step ? describe(step.name, step.label) : a.description || 'Thinking'}`);
  }), subs.length > 2 && h('span', { class: 'chip' }, `and ${subs.length - 2} more subagents`)));
}

function place() {
  const stage = $('#stage'), w = stage.clientWidth, ht = stage.clientHeight;
  if (!w || !ht) return;
  const cardW = Math.max(170, Math.min(272, w * 0.29)), inner = w - 2 * cardW;
  stage.style.setProperty('--card', `${cardW}px`);
  const r = Math.max(60, Math.min(inner * 0.4, ht * 0.37));
  const y = ht / 2 + 6;
  scene.size(w, ht, r, y);
  $('#core').style.top = `${y}px`; stage.style.setProperty('--r', `${r}px`);
  // Keep chats of one project together, in an order that does not jump around.
  const all = [...data.active].sort((a, b) => (a.project ?? '').localeCompare(b.project ?? '') || a.id.localeCompare(b.id));
  const tall = all.some((s) => s.subs.some((a) => a.state === 'running'));
  const side = Math.max(1, Math.floor((ht - 6) / (tall ? 132 : 98))), room = side * 2;
  const groups = Math.max(1, Math.ceil(all.length / room));
  turn = Math.min(turn, groups - 1);
  const urgent = all.filter((s) => s.state === 'needs-you'), calm = all.filter((s) => s.state !== 'needs-you');
  const shown = groups > 1 ? [...urgent, ...calm].slice(turn * room, (turn + 1) * room) : all;
  const half = Math.ceil(shown.length / 2);
  stage.classList.toggle('roomy', half * (tall ? 156 : 122) < ht); // long names get a second line
  $('#sideL').replaceChildren(...shown.slice(half).map(node));
  $('#sideR').replaceChildren(...shown.slice(0, half).map(node));
  if (groups > 1) $('#sideR').append(h('button', { type: 'button', class: 'linkish', 'data-k': 'more', onclick: () => { turn = (turn + 1) % groups; draw(); } }, `Show the other ${all.length - shown.length} chats`));
  // Curve the two columns around Jarvis.
  for (const [id, sign] of [['#sideL', -1], ['#sideR', 1]]) {
    const kids = [...$(id).querySelectorAll('.spot')];
    const bend = Math.max(0, Math.min(60, (inner / 2 - r * 1.45) * 0.6));
    for (const k of kids) { const f = kids.length < 2 ? 0 : Math.abs((k.offsetTop + k.offsetHeight / 2) / ht - 0.5) * 2; k.style.transform = `translateX(${-sign * bend * f * f}px)`; }
  }
  const box = stage.getBoundingClientRect();
  scene.connect(shown.map((s, i) => { const b = stage.querySelector(`[data-s="${s.id}"]`).getBoundingClientRect(); return { id: s.id, state: s.state, color: HEROES[heroOf(s)][1], x: (i < half ? b.left : b.right) - box.left - stage.clientLeft, y: b.top + b.height / 2 - box.top - stage.clientTop }; }));
}

function flashes() {
  const seen = new Set(), fresh = [];
  for (const s of data.active) for (const x of data.feed[s.id]?.items ?? []) { seen.add(x.id); if (live.seen && !live.seen.has(x.id)) fresh.push([s, x]); }
  live.seen = seen;
  for (const [s, x] of fresh.slice(-8)) {
    const sub = x.agent ?? s.subs.find((a) => a.tool && a.tool === x.tool)?.id;
    if (!x.agent && x.kind === 'ask') scene.pulse(s.id, false);
    else if (!x.agent && (x.kind === 'say' || x.kind === 'question')) scene.pulse(s.id, true);
    else if (sub && x.kind !== 'step') { const c = document.querySelector(`[data-a="${CSS.escape(sub)}"]`); c?.classList.add('flash'); }
  }
}

export function pick(id) {
  live.pick = id;
  if (id) closeJarvis(); // the messages are behind the Jarvis panel
  goTo('talk', 0);
  const s = data.active.find((x) => x.id === id);
  desk.aim(s?.id, s?.title);
  draw();
}

// ---- messages
function people(x) {
  const sub = x.agent ? cap(x.s.subs.find((a) => a.id === x.agent)?.type ?? 'Subagent') : null, me = sub ?? 'Claude';
  return { ask: ['You', 'Claude'], question: ['Claude', 'You'], say: [me, sub ? 'Claude' : x.note ? null : 'You'], task: [me, cap(x.who ?? 'Subagent')], report: [cap(x.who ?? 'Subagent'), 'Claude'], step: [me], error: [me] }[x.kind];
}
function messages() {
  const rows = data.active.filter((s) => !live.pick || s.id === live.pick).flatMap((s) => (data.feed[s.id]?.items ?? []).map((x) => ({ ...x, s }))).sort((a, b) => b.ts - a.ts);
  const out = [];
  for (const x of rows) {
    const last = out.at(-1);
    if (x.kind === 'step' && last?.steps && last.s === x.s && last.agent === x.agent) last.steps.push(x); // steps in a row become one line
    else out.push(x.kind === 'step' ? { ...x, steps: [x] } : x);
  }
  return out;
}
const textOf = (x) => (x.steps ? (x.steps.length > 1 ? `${x.steps.length} steps. Latest: ${describe(x.name, x.label)}` : describe(x.name, x.label)) : x.kind === 'error' ? `A step failed. ${x.text}` : x.text);
function line(x) {
  const [from, to] = people(x), text = textOf(x);
  const inside = [h('span', { class: 'who' }, h('span', null, h('strong', null, from), to && [' to ', h('strong', null, to)]), h('time', null, clock(x.ts))),
    !live.pick && !x.steps && h('span', { class: 'sub one' }, x.s.title), h('span', { class: 'text' }, text)];
  if (x.steps) return h('div', { class: 'msg step' }, inside);
  return h('button', { type: 'button', class: `msg ${x.kind}`, title: 'Read all', onclick: () => openSheet(to ? `${from} to ${to}` : from, `${x.s.repo?.label ?? folder(x.s.project)} · ${x.s.title} · ${clock(x.ts)}`, pages(h('div', { class: 'read' }, text), 460)) }, inside);
}
function drawRight() {
  const s = data.active.find((x) => x.id === live.pick);
  const act = (url) => desk.post(url, { id: s.id }).catch((e) => desk.tell(e.message));
  const btn = (label, onclick, title) => h('button', { type: 'button', class: 'more flat tiny', title, onclick }, label);
  const l = list('talk', messages(), line, { newest: true, empty: 'Messages between you, Claude and the subagents appear here.' });
  $('#msgs').replaceChildren(s ? h('h2', { class: 'two-lines' }, s.title) : h('div', { class: 'nums' }, h('h2', null, 'Messages'), btn('New chat', () => desk.newChat(), 'Starts a new Claude chat in one of your projects')), ...(s ? [h('div', { class: 'filters' },
    btn('Show all', () => pick('')), s.mine && s.state !== 'idle' && btn('Stop Claude', () => act('/api/stop')), btn('End chat', () => endChat(s)), ...s.subs.filter((a) => a.state === 'running').slice(0, 2).map((a) => btn(`Stop ${cap(a.type || 'subagent')}`, () => stopAgent(s, a), a.description)), btn('Details', () => { location.hash = `session/${s.id}`; }))] : []), l);
  l.lay();
}

// ---- limits and today
let usage = null, asked = 0;
async function loadLimits(force) {
  asked = Date.now();
  try { usage = await get(`/api/usage${force ? '?refresh' : ''}`); } catch (e) { usage = { ...usage, error: e.message }; }
  drawLimits();
}
function drawLimits() {
  const d = usage;
  $('#limits').replaceChildren(h('div', { class: 'head' }, h('h2', { class: 'with-pic' }, pic('panther'), 'Claude limits'), h('button', { type: 'button', class: 'linkish', onclick: () => loadLimits(true) }, 'Refresh')),
    ...(d?.error ? [h('p', { class: 'bad' }, d.error)] : []), ...(!d ? [h('p', { class: 'sub' }, 'Checking…')] : []),
    ...(d?.limits ?? []).slice(0, 4).map((l) => {
      const level = l.used >= 90 ? 'out' : l.used >= 75 ? 'low' : '';
      return h('div', { class: `limit ${level}`, title: resetText(l) }, h('div', { class: 'nums' }, h('span', null, l.name), h('b', null, `${l.left}% left`)),
        h('div', { class: 'meter', role: 'img', 'aria-label': `${l.used}% used` }, h('i', { style: `width:${l.used}%` })), h('p', { class: 'sub one' }, resetText(l, true)));
    }));
}
export function drawToday(day) {
  chatsToday = day.length;
  const by = new Map();
  for (const r of day) { const k = folder(r.project); by.set(k, (by.get(k) ?? 0) + r.written); }
  const top = [...by].sort((a, b) => b[1] - a[1]).slice(0, 2), max = top[0]?.[1] || 1;
  $('#today').replaceChildren(h('h2', { class: 'with-pic' }, pic('widow'), 'Today'),
    h('div', { class: 'stats' }, h('div', { class: 'stat' }, h('b', null, num(day.length)), h('span', null, day.length === 1 ? 'chat' : 'chats')), h('div', { class: 'stat' }, h('b', null, short(day.reduce((n, r) => n + r.written, 0))), h('span', null, 'tokens written'))),
    h('div', { class: 'mini' }, top.map(([k, v]) => [h('div', { class: 'nums' }, h('span', { class: 'one' }, k), h('span', { class: 'sub' }, short(v))), h('div', { class: 'meter thin' }, h('i', { style: `width:${(v / max) * 100}%` }))])),
    h('div', { class: 'two-btns' }, h('button', { type: 'button', class: 'more flat', 'data-k': 'plan', onclick: async () => (await import('./plan.js')).openPlan() }, 'Day plan'), h('button', { type: 'button', class: 'main-btn', 'data-k': 'summary', onclick: () => summary('today') }, 'Summary')));
}

// ---- daily summary
const two = (n) => String(n).padStart(2, '0');
/** A day as a date, so that a page left open over midnight never mixes up two days. */
export function localDay(day) { if (day !== 'today' && day !== 'yesterday') return day; const d = new Date(); if (day === 'yesterday') d.setDate(d.getDate() - 1); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; }
export const dayTitle = (iso) => (iso === localDay('today') ? 'Today' : iso === localDay('yesterday') ? 'Yesterday' : new Date(`${iso}T00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }));
let making = '';
export async function summary(which, make = false) {
  const day = localDay(which), title = dayTitle(day), when = title === 'Today' ? 'today' : title === 'Yesterday' ? 'yesterday' : `on ${title}`;
  const pickDay = [...new Set([localDay('today'), localDay('yesterday'), day])].map((d) => h('button', { type: 'button', class: 'more flat', 'aria-pressed': String(d === day), onclick: () => { hush(); summary(d); } }, dayTitle(d)));
  const show = (sub, body, extra = []) => openSheet(`${title}: summary`, sub, body, [...pickDay, ...extra]);
  const note = (t, ...more) => h('div', { class: 'middle-note' }, h('p', null, t), ...more);
  const go = (label) => h('button', { type: 'button', class: 'main-btn', onclick: () => summary(day, true) }, label);
  if (make || making === day) show('Claude is reading your chats', h('div', { class: 'middle-note' }, pic('widow', 'big-hero'), h('p', null, 'Writing your summary. This takes about a minute.'), h('span', { class: 'busy' })));
  if (making) { if (making !== day) show('', note('Another summary is still being written. Please wait a moment.')); return; }
  let s;
  if (make) making = day;
  try { s = await desk.post('/api/summary', { day, make }); } catch (e) { making = ''; return show('', note(e.message, go('Try again'))); }
  if (make) making = '';
  if (make && ($('#sheet').hidden || !$('#sheet .middle-note'))) { desk.tell('Your daily summary is ready. Press Daily summary to read it.', false); return; }
  if (s.empty) return show('', note(`No Claude chats ${when === 'today' ? 'yet today' : when}.`));
  if (s.none && s.writing) return summary(day, true);
  if (s.none) return show('', note(`${s.error ? `The evening draft did not work: ${s.error} ` : ''}See what was done in each piece of work ${when} and what is waiting for you. This uses a little of your Claude limit.`, go('Write summary')));
  const told = (a) => a.map((x) => `${x.title}: ${x.text}`).join('. '), subs = (a) => a.map((x) => h('li', null, h('strong', null, `${x.title}: `), x.text));
  const spoken = [s.headline, ...s.work.map((w) => `${w.name}. ${told(w.done)}${w.waiting.length ? `. Waiting for you: ${told(w.waiting)}` : ''}`)].join('. ');
  show(`Written by Claude at ${clock(s.at)}. It can miss or mix up details.`, h('div', { class: 'summary' }, h('p', { class: 'lead' }, s.headline), pages(s.work.map((w, i) => h('section', { class: 'work' }, h('h3', { title: w.folder }, `${i + 1}. ${w.name}`),
    w.done.length > 0 && h('ol', null, subs(w.done)), w.waiting.length > 0 && h('div', { class: 'wait' }, h('strong', null, 'Waiting for you'), h('ul', null, subs(w.waiting))))), 440)),
  [h('button', { type: 'button', class: 'main-btn', onclick: () => { hush(); makeTickets(day); } }, 'Make ClickUp tickets'), h('button', { type: 'button', class: 'more flat', onclick: () => { if (talking) hush(); else say(spoken, true); } }, 'Read aloud / stop'), h('button', { type: 'button', class: 'more flat', onclick: () => summary(day, true) }, 'Update')]);
}
addEventListener('sheetclosed', hush);

// ---- asking Jarvis
/** The picture shows when Jarvis is thinking. */
export function think(on) { thinking = on; mood(); }

// ---- drawing
function headline(a) {
  const n = (st) => a.filter((s) => s.state === st).length;
  if (!a.length) return 'No Claude chats are open';
  const need = n('needs-you'), work = a.length - need - n('idle'), idle = n('idle');
  return `${plural(a.length, 'chat')}: ${[need && `${need} ${need === 1 ? 'needs' : 'need'} you`, work && `${work} working`, idle && `${idle} done`].filter(Boolean).join(', ')}`;
}
const team = () => drawTeam($('#reply'), { active: data.active, alerts: desk.hotCount(), left: usage?.limits?.length ? Math.min(...usage.limits.map((l) => l.left)) : null, chats: chatsToday });
let chatsToday = 0;
export function draw() {
  const focus = document.activeElement?.dataset?.k;
  $('#headline').textContent = headline(data.active);
  mood(); team(); place(); drawRight();
  if (focus && document.activeElement === document.body) document.querySelector(`#hud [data-k="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
}
let updating = null, again = false;
/** One update at a time. Slow answers would otherwise pile up and block the other pages. */
export function update() {
  if (updating) { again = true; return updating; }
  updating = (async () => { do { again = false; await updateNow(); } while (again); })().finally(() => { updating = null; });
  return updating;
}
async function updateNow() {
  if (Date.now() - asked > 55_000) loadLimits(false); else if (usage) drawLimits();
  keepFresh();
  data = await get('/api/live');
  const jump = desk.takePick(data.active);
  if (jump) { live.pick = jump; const s = data.active.find((x) => x.id === jump); desk.aim(jump, s?.title); }
  if (live.pick && !data.active.some((s) => s.id === live.pick)) live.pick = '';
  draw(); flashes();
}
drawLimits();
$('#core').addEventListener('click', () => { pick(''); openJarvis(); });
new ResizeObserver(() => { if (!$('#hud').hidden) place(); }).observe($('#stage'));
