// The Sessions page: every chat, sorted by project, with pins, finished chats, own names and a search in the messages.
import { h, get, when, short, num, plural, folder } from './app.js';
import { list, goTo, openSheet, closeSheet } from './fit.js';
import { heading, portal } from './team.js';
import { post, continueChat } from './desk.js';

const view = { group: 'all', text: '', hits: null, asked: '', problem: '' };
let rows = [], sorting = false, box = null, timer;

const key = (s) => (s.place ?? s.project ?? '').toLowerCase();
const nameOf = (place) => { const same = new Set(rows.filter((s) => folder(s.place) === folder(place)).map(key)); return same.size > 1 ? place : folder(place); };
const btn = (label, onclick, o = {}) => h('button', { type: 'button', class: 'more flat tiny', ...o, onclick }, label);
const alive = () => box?.isConnected;

async function mark(s, b) {
  try { await post('/api/chats/mark', { id: s.id, ...b }); view.problem = ''; await load(); } catch (e) { view.problem = e.message; }
  if (alive()) draw();
}
async function load() { const d = await get('/api/sessions'); rows = d.rows; sorting = d.sorting; }

/** Looks in the messages too. Only the answer to the latest text is used. */
function look() {
  clearTimeout(timer);
  const q = view.text.trim();
  if (q.length < 2) { view.hits = null; view.asked = ''; return; }
  if (view.asked === q) return;
  timer = setTimeout(async () => {
    try { const r = await get(`/api/search?q=${encodeURIComponent(q)}`); if (view.text.trim() !== q) return; view.hits = new Map(r.map((x, i) => [x.id, { ...x, i }])); view.asked = q; view.problem = ''; } catch (e) { if (view.text.trim() !== q) return; view.asked = q; view.hits = new Map(); view.problem = e.message; }
    if (alive()) draw();
  }, 350);
}

function groups() {
  const now = rows.filter((s) => !s.done), by = new Map();
  for (const s of now) { const g = by.get(key(s)) ?? { id: key(s), place: s.place, n: 0, last: 0, open: 0 }; g.n++; g.last = Math.max(g.last, s.last_ts); g.open += s.open ? 1 : 0; by.set(key(s), g); }
  return [{ id: 'all', name: 'All chats', n: now.length }, { id: 'pin', name: 'Pinned', n: now.filter((s) => s.pin).length }, { id: 'done', name: 'Finished', n: rows.length - now.length }, { title: 'Projects' },
    ...[...by.values()].sort((a, b) => b.last - a.last).map((g) => ({ ...g, name: nameOf(g.place) }))];
}
function chosen() {
  const f = view.text.trim().toLowerCase();
  if (f) {
    // A search looks everywhere, also in finished chats.
    const hit = (s) => view.hits?.get(s.id), title = (s) => `${s.title} ${s.place ?? ''} ${s.branch ?? ''}`.toLowerCase().includes(f);
    return rows.filter((s) => hit(s) || title(s)).sort((a, b) => (hit(a)?.i ?? 99) - (hit(b)?.i ?? 99) || b.last_ts - a.last_ts);
  }
  const g = view.group;
  return rows.filter((s) => (g === 'done' ? s.done : !s.done && (g === 'all' || (g === 'pin' ? s.pin : key(s) === g)))).sort((a, b) => !!b.pin - !!a.pin || b.last_ts - a.last_ts);
}

function row(s) {
  const hit = view.text.trim() ? view.hits?.get(s.id) : null;
  return h('div', { class: 'chat-row' }, h('div', { class: 'chat-what' },
    h('div', { class: 'chat-name' }, s.pin > 0 && h('span', { class: 'pinned', role: 'img', 'aria-label': 'Pinned', title: 'Pinned' }, '★'), h('a', { href: `#session/${s.id}`, class: 'one' }, s.title), s.open && h('span', { class: 'badge open-now' }, 'Open'), s.done && h('span', { class: 'badge done-now' }, 'Finished')),
    hit?.text && h('p', { class: 'hit' }, h('strong', null, hit.you ? 'You: ' : 'Claude: '), hit.text),
    h('p', { class: 'sub one' }, [nameOf(s.place), when(hit?.ts ?? s.last_ts), hit?.count > 1 ? `${num(hit.count)} messages fit` : `${short(s.written)} tokens written`, s.errors > 0 && !hit && plural(s.errors, 'error')].filter(Boolean).join(' · '))),
  h('div', { class: 'tools' }, btn('Continue', () => continueChat(s.id, s.title), { 'data-k': `go${s.id}`, title: 'Write the next message to this chat' }), !s.done && btn(s.pin ? 'Unpin' : 'Pin', () => mark(s, { pin: !s.pin }), { 'data-k': `pin${s.id}` }), btn(s.done ? 'Bring back' : 'Finish', () => mark(s, { done: !s.done }), { 'data-k': `done${s.id}`, title: s.done ? 'Shows it in its project again' : 'Hides it from the list. Nothing is deleted.' }), btn('Edit', () => edit(s), { 'data-k': `edit${s.id}`, title: 'Change the name or the project' })));
}

function edit(s) {
  const name = h('input', { type: 'text', maxlength: 140, 'aria-label': 'Name' }), places = [...new Map(rows.map((x) => [key(x), x.place])).values()].sort((a, b) => folder(a).localeCompare(folder(b)));
  name.value = s.title;
  const place = h('select', { 'aria-label': 'Project' }, s.moved && h('option', { value: '-' }, 'Find it automatically'), places.map((p) => h('option', { value: p }, nameOf(p))), h('option', { value: '+' }, 'New group…'));
  place.value = places.find((p) => p?.toLowerCase() === key(s)) ?? '';
  const own = h('input', { type: 'text', maxlength: 60, placeholder: 'Name of the group', 'aria-label': 'Name of the group', hidden: true }), bad = h('p', { class: 'bad', role: 'alert' });
  place.addEventListener('change', () => { own.hidden = place.value !== '+'; if (!own.hidden) own.focus(); });
  const save = async (e) => {
    e?.preventDefault();
    const b = {}, p = place.value;
    if (name.value.trim() !== s.title) b.name = name.value.trim();
    if (p === '+') { if (!own.value.trim()) { bad.textContent = 'Type a name for the group.'; return; } b.place = own.value.trim(); } else if (p === '-') b.place = ''; else if (p && p.toLowerCase() !== key(s)) b.place = p;
    if (Object.keys(b).length) try { await post('/api/chats/mark', { id: s.id, ...b }); } catch (x) { bad.textContent = x.message; return; }
    closeSheet(); await load(); if (alive()) draw();
  };
  openSheet('Edit chat', 'Only this monitor uses these. Claude keeps its own name for the chat.', h('form', { class: 'confirm chat-edit', onsubmit: save }, h('label', null, 'Name', name), h('label', null, 'Project', place), own, bad, h('div', { class: 'acts' }, h('button', { class: 'main-btn' }, 'Save'), s.named && btn('Use the old name again', () => { name.value = ''; save(); }, { class: 'more flat' }))));
  document.querySelector('.sheet-in').classList.add('small-sheet');
  name.focus(); name.select();
}

function draw() {
  const focus = document.activeElement?.dataset?.k, q = view.text.trim(), all = groups();
  if (!['pin', 'done'].includes(view.group) && !all.some((g) => g.id === view.group)) view.group = 'all';
  const now = all.find((g) => g.id === view.group), shown = chosen(), waiting = q.length > 1 && view.asked !== q;
  const left = list('chat-groups', all, (g) => (g.title ? h('p', { class: 'group-title sub' }, g.title) : h('button', { type: 'button', class: 'group-row', 'data-k': `g${g.id}`, title: g.place, 'aria-pressed': String(!q && g.id === view.group), onclick: () => { view.group = g.id; view.text = ''; view.hits = null; view.asked = ''; const i = document.querySelector('[data-k=search]'); if (i) i.value = ''; goTo('chats', 0); draw(); } }, h('span', { class: 'one' }, g.name), g.open > 0 && h('span', { class: 'dot working', title: `${plural(g.open, 'open chat')}` }), h('b', null, num(g.n)))));
  const right = list('chats', shown, row, { empty: waiting ? 'Looking through your messages…' : q ? 'No chat fits. Try fewer or other words.' : view.group === 'pin' ? 'Press Pin on a chat to keep it here.' : view.group === 'done' ? 'Press Finish on a chat you are done with. It moves here and stays saved.' : 'No chats here.' });
  box.replaceChildren(h('section', { class: 'card grow2' }, left), h('section', { class: 'card grow2' }, h('div', { class: 'nums' }, h('h2', { class: 'one' }, q ? `Results for "${q}"` : now.name), h('span', { class: view.problem ? 'bad small' : 'sub nowrap', role: 'status' }, view.problem || (waiting ? 'Looking through your messages…' : q ? plural(shown.length, 'chat') : sorting ? 'Sorting chats into projects…' : plural(shown.length, 'chat')))), right));
  left.lay(); right.lay();
  if (focus && document.activeElement === document.body) box.querySelector(`[data-k="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
}

export async function chatsPage() {
  await load();
  box = h('div', { class: 'grow halves chats' });
  const input = h('input', { type: 'search', 'data-k': 'search', placeholder: 'Search titles and messages', 'aria-label': 'Search titles and messages', oninput: (e) => { view.text = e.target.value; goTo('chats', 0); look(); draw(); } });
  input.value = view.text;
  requestAnimationFrame(() => { if (alive()) draw(); });
  draw(); look();
  return [h('div', { class: 'head band' }, heading('strange', 'Sessions', h('p', { class: 'sub' }, `${plural(rows.length, 'chat')} saved`)), rows.length > 0 && portal(rows.map((s) => s.last_ts)), input), box];
}
