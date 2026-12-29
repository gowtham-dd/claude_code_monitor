// The plan for today: what was done on the last working day, what is still open, and today's tickets.
import { h, get, folder, live, STATES } from './app.js';
import { list, pages, openSheet, closeSheet } from './fit.js';
import { post, refresh } from './desk.js';
import { summary, dayTitle, localDay } from './hud.js';
import { makeTickets } from './tickets.js';
import { openTicket } from './clickup.js';
import { pic } from './team.js';

const isOpen = () => !!document.querySelector('#sheet .day-plan');
export const planOpen = isOpen;
const btn = (label, onclick, o = {}) => h('button', { type: 'button', class: 'more flat', ...o, onclick }, label);
const part = (hero, title, note, ...kids) => h('section', { class: 'plan-part' }, h('h2', { class: 'with-pic' }, pic(hero), title), note && h('p', { class: 'sub small' }, note), ...kids);
const chatRow = (s, state) => h('button', { type: 'button', class: 'plan-row', onclick: () => { closeSheet(); if (state) { live.pick = s.id; location.hash = 'live'; } else location.hash = `session/${s.id}`; } }, h('strong', { class: 'one' }, s.title), h('span', { class: 'sub one' }, [folder(s.place), state].filter(Boolean).join(' · ')));

const today = () => localDay('today');
const late = (t) => t.due && t.due < today();
/** Due first, then what is already in work, then the rest by priority. */
export function forToday(tickets) {
  const due = (t) => t.due && t.due <= today(), rank = (t) => (due(t) ? 0 : t.type === 'custom' ? 1 : 2);
  return tickets.filter((t) => t.open && (!t.parent || due(t))).sort((a, b) => rank(a) - rank(b) || (rank(a) ? 0 : a.due.localeCompare(b.due)) || (a.priority ?? 5) - (b.priority ?? 5) || (a.due ?? '9').localeCompare(b.due ?? '9') || b.updated - a.updated);
}
const PRIORITY = { 1: 'Urgent', 2: 'High' };
function ticketRow(t, board) {
  const color = board.statuses[t.list]?.find((s) => s.name === t.status)?.color ?? '#9aa0a8';
  return h('button', { type: 'button', class: 'plan-row', title: t.title, onclick: () => { closeSheet(); openTicket(t.id); } }, h('strong', { class: 'one' }, t.title),
    h('span', { class: 'plan-facts sub' }, h('span', { class: 'plan-status' }, h('i', { style: `background:${color}` }), t.status.toUpperCase()), t.due && h('span', { class: late(t) ? 'late' : t.due === today() ? 'now' : null }, late(t) ? `Late, was due ${dayTitle(t.due)}` : t.due === today() ? 'Due today' : `Due ${dayTitle(t.due)}`), PRIORITY[t.priority] && h('span', null, PRIORITY[t.priority])));
}

function done(p) {
  if (!p.day) return part('widow', 'Done last', '', h('p', { class: 'sub' }, 'No Claude chats in the last two weeks.'));
  const title = `Done ${p.day === localDay('yesterday') ? 'yesterday' : `on ${dayTitle(p.day)}`}`, s = p.summary;
  const acts = h('div', { class: 'acts' }, s ? !(p.tickets > 0 && !p.sent) && btn('Full summary', () => summary(p.day)) : h('button', { type: 'button', class: 'main-btn', disabled: p.writing, onclick: () => summary(p.day, true) }, p.writing ? 'Being written…' : 'Write summary'), s && p.tickets > 0 && !p.sent && h('button', { type: 'button', class: 'main-btn', onclick: () => makeTickets(p.day) }, 'Update ClickUp'));
  if (!s) return part('widow', title, 'No summary was written for this day. These chats were used:', list('plan-chats', p.chats, (c) => chatRow(c)), acts);
  return part('widow', title, p.tickets > 0 && !p.sent ? 'This day is prepared but not in ClickUp yet.' : '', pages([...s.work.filter((w) => w.done.length).map((w) => h('div', { class: 'plan-work' }, h('strong', null, w.name), h('ul', null, w.done.map((x) => h('li', null, x.title))))), p.later.length > 0 && h('div', { class: 'plan-work' }, h('strong', null, 'Chats used after the summary'), h('ul', null, p.later.map((c) => h('li', null, c.title))))].filter(Boolean)), acts);
}
function open(p) {
  const wait = (p.summary?.work ?? []).flatMap((w) => w.waiting.map((x) => ({ ...x, work: w.name.split(' – ')[0] })));
  const rows = [...wait.map((x) => h('div', { class: 'plan-row still' }, h('strong', null, x.title), h('span', { class: 'plan-text' }, x.text), h('span', { class: 'sub one' }, x.work))), ...p.open.map((s) => chatRow(s, STATES[s.state] ?? 'Open'))];
  return part('fury', 'Still open', 'Waiting for you, and chats that are open now', list('plan-open', rows, (x) => x, { empty: 'Nothing is waiting for you.' }));
}
function footer(p) {
  const s = p.settings, say = h('span', { class: 'bad', role: 'alert' });
  const set = async (b) => { try { await post('/api/plan/settings', b); say.textContent = ''; } catch (e) { say.textContent = e.message; } };
  const box = (on, label, go) => { const c = h('input', { type: 'checkbox' }); c.checked = on; c.addEventListener('change', () => go(c.checked)); return h('label', null, c, label); };
  const at = h('input', { type: 'time', 'aria-label': 'Time of the evening draft' }); at.value = s.at;
  at.addEventListener('change', () => { if (at.value) set({ at: at.value }); });
  const dir = h('input', { type: 'text', 'aria-label': 'Work folder', placeholder: 'all folders', value: s.folder ?? '' }); dir.addEventListener('change', () => set({ folder: dir.value }));
  return h('div', { class: 'plan-foot sub' }, h('span', { class: 'plan-time' }, box(s.on, 'Prepare the daily summary and tickets every evening at', (on) => set({ on })), at), box(s.morning, 'Show this plan every morning', (morning) => set({ morning })), h('label', { title: 'Chats in other folders are personal and never go into the summary' }, 'Work folder', dir), say);
}

let turn = 0;
export async function openPlan() {
  const me = ++turn, before = !isOpen(), title = 'Plan for today', sub = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
  let p;
  try { p = await get('/api/plan'); } catch (e) { if (me === turn) openSheet(title, sub, h('div', { class: 'middle-note' }, h('p', null, e.message))); return; }
  if (me !== turn || (!before && !isOpen())) return;
  const tickets = h('section', { class: 'plan-part' }), body = h('div', { class: 'day-plan' }, done(p), open(p), tickets);
  const fill = (note, ...kids) => { tickets.replaceChildren(...part('cap', 'Tickets for today', note, ...kids).childNodes); for (const x of tickets.querySelectorAll('.fitlist')) x.lay(); };
  fill('', h('p', { class: 'sub' }, 'Reading ClickUp…'));
  openSheet(title, sub, h('div', { class: 'summary' }, body, footer(p)), []);
  for (const x of body.querySelectorAll('.fitlist')) x.lay();
  post('/api/plan/seen', {}).catch(() => {});
  try {
    const b = await get('/api/clickup'), rows = forToday(b.tickets), n = rows.filter((t) => t.due && t.due <= today()).length;
    if (!body.isConnected) return;
    fill(rows.length ? `${n ? `${n} due today or late` : 'Nothing is due today'} · ${rows.length} open` : '', list('plan-tickets', rows, (t) => ticketRow(t, b), { empty: 'You have no open tickets.' }));
  } catch (e) { if (body.isConnected) fill('', h('p', { class: 'bad' }, e.message), btn('Try again', openPlan)); }
}
addEventListener('sheetclosed', () => { turn++; refresh(); });
