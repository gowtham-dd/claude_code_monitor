// The ClickUp page: all your tickets in one place. Every change goes to ClickUp at once.
import { h, get, plural, when, store } from './app.js';
import { list, goTo, openSheet, closeSheet, pages } from './fit.js';
import { post, follow } from './desk.js';
import { confirm } from './tokens.js';
import { heading, shield, pic } from './team.js';

const cu = { data: null, show: '', list: '', sort: store.get('cu-order') ?? 'status', q: '', pick: '', side: '', more: new Map(), notes: new Map(), note: '', bad: false, busy: 0, loading: false };
const PRIORITY = [[1, 'Urgent'], [2, 'High'], [3, 'Normal'], [4, 'Low']];
const SORTS = [['status', 'Status'], ['updated', 'Last changed'], ['due', 'Due date'], ['priority', 'Priority'], ['place', 'Project'], ['created', 'Newest'], ['title', 'Name']];
const btn = (label, onclick, o = {}) => h('button', { type: 'button', class: 'more flat', ...o, onclick }, label);
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const day = (d) => new Date(`${d}T12:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(d.slice(0, 4) !== today().slice(0, 4) && { year: 'numeric' }) });
const safe = (u) => /^https:\/\/app\.clickup\.com\//.test(u ?? '');
const options = (rows, value, o) => { const s = h('select', o, rows.map(([v, l]) => h('option', { value: v }, l))); s.value = value ?? ''; return s; };
let root = null, plate, left, right, count, bar, timer, redrawAll = () => {};

const find = (id) => { const t = cu.data?.tickets.find((x) => x.id === id); if (t) return t; for (const m of cu.more.values()) { const s = m.subs.find((x) => x.id === id); if (s) return s; } return undefined; };
/** Newest first, so what was added today is seen at once. */
const subsOf = (id) => (cu.more.get(id)?.subs ?? cu.data.tickets).filter((t) => t.parent === id).sort((a, b) => b.created - a.created);
const isNew = (t) => t.created >= new Date().setHours(0, 0, 0, 0);
/** A subtask of a ticket that is not yours is shown on its own. */
const tops = () => { const ids = new Set(cu.data.tickets.map((t) => t.id)); return cu.data.tickets.filter((t) => !t.parent || !ids.has(t.parent)); };
const statusRank = (t) => { const all = cu.data.statuses[t.list] ?? [], i = all.findIndex((s) => s.name === t.status); return ['open', 'custom', 'done', 'closed'].indexOf(t.type) * 100 + Math.max(i, 0); };
const ORDER = { updated: (a, b) => b.updated - a.updated, created: (a, b) => b.created - a.created, title: (a, b) => a.title.localeCompare(b.title), place: (a, b) => a.place.localeCompare(b.place) || b.updated - a.updated, priority: (a, b) => (a.priority ?? 9) - (b.priority ?? 9) || b.updated - a.updated, due: (a, b) => (a.due ?? '9').localeCompare(b.due ?? '9') || b.updated - a.updated, status: (a, b) => statusRank(a) - statusRank(b) || b.updated - a.updated };

// ---- statuses: always ClickUp's own names and colours
const colorOf = (l, name) => (cu.data?.statuses[l] ?? []).find((s) => s.name === name)?.color ?? '#87909e';
/** Black or white text, whichever is easier to read on this colour. */
function ink(c) { const [r, g, b] = [1, 3, 5].map((i) => { const v = parseInt(c.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.24 ? '#191919' : '#fff'; }
const paint = (c) => (/^#[0-9a-f]{6}$/i.test(c ?? '') ? `background:${c};color:${ink(c)}` : 'background:#87909e;color:#191919');
/** all: [{ name, color }] of one ClickUp list. */
export function statusSelect(all, value, pick, o = {}) {
  const rows = all.some((s) => s.name === value) || !value ? all : [{ name: value }, ...all], color = () => rows.find((s) => s.name === el.value)?.color;
  const el = h('select', { 'aria-label': 'Status', ...o, class: `status ${o.class ?? ''}` }, rows.map((s) => h('option', { value: s.name, style: paint(s.color) }, s.name.toUpperCase())));
  el.value = value ?? rows[0]?.name ?? ''; el.setAttribute('style', paint(color()));
  el.addEventListener('change', () => { el.setAttribute('style', paint(color())); pick(el.value, el); });
  return el;
}
const badge = (l, name, n) => h('span', { class: 'badge', style: paint(colorOf(l, name)) }, name.toUpperCase(), n != null && ` ${n}`);

// ---- people
const HUES = ['#1757ac', '#0b7a53', '#9a3d00', '#6a3fb5', '#a3195b', '#4a5a6a'];
const face = (name) => h('span', { class: 'face', title: name, 'aria-label': name, role: 'img', style: `background:${HUES[[...name].reduce((n, c) => n + c.charCodeAt(0), 0) % HUES.length]}` }, name.split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0].toUpperCase()).join(''));
const people = (names) => h('span', { class: 'people' }, names.slice(0, 3).map(face), names.length > 3 && h('span', { class: 'sub' }, `+${names.length - 3}`));

// ---- the list
function row(t) {
  // A status heading stays with its first ticket, so it is never left alone at the end of a page.
  if (t.head) return h('div', null, h('div', { class: 'group' }, badge(t.first.list, t.head), h('span', { class: 'sub' }, String(t.n))), row(t.first));
  // Until a ticket is opened, only the sub tickets assigned to you are known.
  const s = subsOf(t.id), all = cu.more.has(t.id), added = s.filter(isNew).length;
  return h('button', { type: 'button', class: 'repo', 'data-k': `cu-${t.id}`, 'aria-pressed': String(t.id === cu.pick || t.id === cu.top), title: t.title, onclick: () => choose(t.id, '') },
    h('span', { class: 'nums' }, h('strong', { class: 'one' }, t.title), cu.sort === 'status' ? people(t.who) : badge(t.list, t.status)),
    h('span', { class: 'tags' }, h('span', { class: 'one' }, t.place), s.length > 0 && h('span', null, all ? plural(s.length, 'sub ticket') : `${plural(s.length, 'sub ticket')} of yours`), added > 0 && h('span', { class: 'fresh' }, `${added} added today`), t.priority && h('span', { class: t.priority < 3 ? 'late' : '' }, PRIORITY[t.priority - 1][1]), t.due && h('span', { class: t.open && t.due < today() ? 'late' : '' }, `Due ${day(t.due)}`)));
}
function drawList() {
  const f = cu.q.trim().toLowerCase(), all = tops(), hit = (t) => [t.title, t.place, t.status, t.by, ...t.who, ...t.tags].join(' ').toLowerCase().includes(f);
  const here = all.filter((t) => (!cu.list || t.list === cu.list) && (!f || hit(t) || subsOf(t.id).some(hit)));
  const names = [...new Map([...here].sort(ORDER.status).map((t) => [t.status, t.list]))];
  if (cu.show && !names.some(([n]) => n === cu.show)) names.push([cu.show, all.find((t) => t.status === cu.show)?.list]);
  const chip = (name, l, n) => h('button', { type: 'button', class: 'pick-status', 'data-k': `cus-${name}`, 'aria-pressed': String(cu.show === name), onclick: () => { cu.show = name; goTo('cu-list', 0); drawList(); bar.querySelector('[aria-pressed=true]')?.focus(); } }, name && h('i', { style: `background:${colorOf(l, name)}` }), name ? name.toUpperCase() : 'ALL', h('span', { class: 'sub' }, String(n)));
  bar.replaceChildren(chip('', '', here.length), ...names.map(([n, l]) => chip(n, l, here.filter((t) => t.status === n).length)));
  let rows = here.filter((t) => !cu.show || t.status === cu.show).sort(ORDER[cu.sort] ?? ORDER.status);
  if (!find(cu.pick)) { cu.pick = rows[0]?.id ?? ''; cu.top = ''; }
  if (cu.sort === 'status') rows = rows.map((t, i) => (rows[i - 1]?.status === t.status ? t : { head: t.status, first: t, n: rows.filter((x) => x.status === t.status).length }));
  plate.replaceChildren(shield(all));
  count.textContent = `${plural(all.length, 'ticket')} assigned to ${cu.data.me}. Checked ${when(cu.data.at)}.`;
  left.replaceChildren(list('cu-list', rows, row, { empty: f ? 'No ticket matches that search.' : 'No tickets here.' }));
  left.firstChild.lay();
}
const mark = () => { for (const b of left.querySelectorAll('.repo')) b.setAttribute('aria-pressed', String([cu.pick, cu.top].includes(b.dataset.k.slice(3)))); };
function say(text, bad = false) { cu.note = text; cu.bad = bad; const el = right.querySelector('.saved'); if (el) { el.textContent = text; el.classList.toggle('bad', bad); } }

/** top: the main ticket, when a sub ticket is opened from it. */
async function choose(id, top = '') {
  if (cu.pick !== id) { cu.pick = id; cu.note = ''; cu.bad = false; cu.side = cu.notes.get(id)?.text ? 'comments' : ''; goTo('cu-subs', 0); }
  cu.top = top; mark(); drawOne(); loadMore(id);
}
/** Sub tickets, comments, pictures and the newest state of one ticket. */
async function loadMore(id) {
  if (!id) return;
  try {
    const { ticket, ...m } = await get(`/api/clickup/ticket?id=${encodeURIComponent(id)}`);
    if (cu.busy) return;
    const old = JSON.stringify([find(id), cu.more.get(id)]); cu.more.set(id, m); take(ticket);
    if (cu.pick === id && !typing() && JSON.stringify([find(id), m]) !== old) { drawList(); drawOne(); }
  } catch (e) { if (cu.pick === id && !cu.more.has(id)) { cu.more.set(id, { subs: subsOf(id), files: [], comments: [], error: e.message }); if (!typing()) drawOne(); cu.more.delete(id); } }
}
const typing = () => right?.contains(document.activeElement) && document.activeElement !== document.body && /^(TEXTAREA|INPUT|SELECT)$/.test(document.activeElement.tagName);

/** Puts what ClickUp answered into the page. */
function take(t) {
  const i = cu.data.tickets.findIndex((x) => x.id === t.id);
  if (i >= 0) cu.data.tickets[i] = t; else if (t.who.includes(cu.data.me)) cu.data.tickets.unshift(t);
  for (const m of cu.more.values()) { const j = m.subs.findIndex((x) => x.id === t.id); if (j >= 0) m.subs[j] = t; }
  const up = cu.more.get(t.parent); if (up && !up.subs.some((x) => x.id === t.id)) up.subs.push(t);
}
async function save(id, set, el) {
  cu.busy++; say('Saving in ClickUp…');
  let ok = true;
  try { take(await post('/api/clickup/change', { id, set })); } catch (e) { ok = false; say(e.message, true); }
  cu.busy--;
  if (ok && !cu.busy) say(`Saved in ClickUp${set.status ? `: ${set.status.toUpperCase()}` : ''} at ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`);
  if (!root?.isConnected) return ok;
  drawList();
  // Do not redraw while another box is being typed in. A failed text stays, so it can be sent again.
  if (el?.tagName === 'TEXTAREA' ? ok && !typing() : !typing() || document.activeElement === el) drawOne();
  return ok;
}
/** Text is saved with Enter or when you leave the box. */
function text(value, label, done, o = {}) {
  const el = h('textarea', { rows: 1, 'aria-label': label, maxlength: 500, ...o }); el.value = value;
  let last = value;
  const go = () => { const v = el.value.replace(/\s+/g, ' ').trim(); if (!v) { el.value = last; return; } if (v !== last) { const old = last; last = v; done(v, el).then((ok) => { if (!ok && last === v) last = old; }); } };
  el.addEventListener('blur', go);
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); el.blur(); } else if (e.key === 'Escape') { el.value = last; el.blur(); } });
  return el;
}
const statusBox = (t, o) => statusSelect(cu.data.statuses[t.list] ?? [{ name: t.status }], t.status, (status, el) => save(t.id, { status }, el), { 'data-k': `st-${t.id}`, ...o });
function remove(t) {
  const s = subsOf(t.id);
  confirm('Delete this ticket?', [h('strong', null, t.title), s.length ? `Its ${plural(s.length, 'sub ticket')} are deleted too.` : null, t.by && t.by !== cu.data.me ? `${t.by} made this ticket.` : null, 'It disappears from ClickUp for the whole team. ClickUp keeps it in its Trash for a while.'].filter(Boolean), 'Delete ticket', async () => {
    cu.busy++;
    try { await post('/api/clickup/remove', { id: t.id }); } finally { cu.busy--; }
    cu.data.tickets = cu.data.tickets.filter((x) => x.id !== t.id && x.parent !== t.id); cu.more.delete(t.id);
    for (const m of cu.more.values()) m.subs = m.subs.filter((x) => x.id !== t.id && x.parent !== t.id);
    if (cu.pick === t.id) { cu.pick = cu.top; cu.top = ''; }
    cu.note = 'Deleted from ClickUp'; cu.bad = false; drawList(); drawOne();
  });
}
// ---- pictures and comments
const src = (f, small) => `/api/clickup/picture?id=${f.key}${small ? '&small' : ''}`;
function picture(f) {
  const tall = 132, w = f.w && f.h ? Math.min(230, Math.max(44, Math.round(tall * f.w / f.h))) : null;
  const img = h('img', { src: src(f, true), alt: f.name, style: w && `width:${w}px` });
  const el = h('button', { type: 'button', class: 'shot', title: `Open ${f.name}`, onclick: () => openSheet(f.name, '', h('div', { class: 'full' }, h('img', { src: src(f), alt: f.name })), [h('a', { class: 'more flat plain-btn', href: src(f), target: '_blank', rel: 'noreferrer' }, 'Open full size')]) }, img);
  img.addEventListener('error', () => el.replaceWith(h('span', { class: 'sub' }, `${f.name} (open it in ClickUp)`)));
  return el;
}
const file = (f) => (f.picture ? picture(f) : h('span', { class: 'chip' }, `${f.name} (open it in ClickUp)`));
const comment = (c) => h('div', { class: `comment ${c.reply ? 'reply' : ''}` }, h('div', { class: 'who' }, face(c.who), h('strong', null, c.who), h('time', { class: 'sub' }, when(c.at)), c.todo && h('span', { class: 'tag warn' }, `Assigned to ${c.todo}`), h('button', { type: 'button', class: 'linkish answer', onclick: () => { const n = noteOf(cu.pick); n.reply = { id: c.root, who: c.who }; drawOne(); right.querySelector('[data-k=cu-say]')?.focus(); } }, 'Reply')),
  c.parts.map((p) => (p.file ? file(p.file) : p.text.trim() && h('p', { class: 'words' }, p.text.trim()))));

/** The comment you are writing for a ticket. Kept while you look at other tickets. */
const noteOf = (id) => { if (!cu.notes.has(id)) cu.notes.set(id, { text: '', files: [], reply: null, busy: '', error: '' }); return cu.notes.get(id); };
const again = (id) => { if (cu.pick === id && root?.isConnected) drawOne(); };
const size = (n) => (n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : `${(n / 1e6).toFixed(1)} MB`);
function attach(id, list) {
  const n = noteOf(id), time = new Date().toTimeString().slice(0, 8).replaceAll(':', '-');
  n.error = '';
  for (const f of list) {
    if (n.files.length >= 10) { n.error = 'You can add 10 files to one comment.'; break; }
    if (f.size > 100 * 1024 * 1024) { n.error = `${f.name} is over 100 MB. Add it in ClickUp.`; continue; }
    // A pasted screenshot has no name of its own.
    n.files.push({ file: f, name: /^image\.png$/i.test(f.name) ? `screenshot-${time}${n.files.length ? `-${n.files.length + 1}` : ''}.png` : f.name });
  }
  again(id); right.querySelector('[data-k=cu-say]')?.focus();
}
async function sendNote(id) {
  const n = noteOf(id);
  if (n.busy || (!n.text.trim() && !n.files.length)) return;
  n.error = ''; cu.busy++;
  const step = (t) => { n.busy = t; again(id); };
  document.activeElement?.blur();
  try {
    // A file that is already uploaded is not sent twice when you try again.
    for (const [i, f] of n.files.entries()) if (!f.key) {
      step(`Uploading ${n.files.length > 1 ? `file ${i + 1} of ${n.files.length}` : 'the file'}…`);
      const r = await fetch(`/api/clickup/attach?id=${encodeURIComponent(id)}&name=${encodeURIComponent(f.name)}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f.file }).catch(() => { throw new Error('The file could not be sent. Is the monitor still running?'); });
      if (!r.ok) throw new Error(`${f.name}: ${await r.text()}`);
      f.key = (await r.json()).key;
    }
    step('Sending…');
    await post('/api/clickup/comment', { id, text: n.text, files: n.files.map((f) => f.key), reply: n.reply?.id ?? null });
    cu.notes.delete(id); cu.side = 'comments'; if (cu.pick === id) say(n.reply ? 'Reply added in ClickUp' : 'Comment added in ClickUp');
  } catch (e) { n.error = e.message; }
  n.busy = ''; cu.busy--;
  if (!cu.notes.has(id)) await loadMore(id);
  again(id);
}
function writeNote(t) {
  const n = noteOf(t.id), off = !!n.busy;
  const words = h('textarea', { rows: 1, 'aria-label': n.reply ? 'Your reply' : 'New comment', placeholder: n.reply ? `Reply to ${n.reply.who}` : 'Write a comment', maxlength: 10000, 'data-k': 'cu-say', disabled: off }); words.value = n.text;
  const go = h('button', { type: 'button', class: 'main-btn tiny', 'data-k': 'cu-send', title: 'Ctrl + Enter', onclick: () => sendNote(t.id) }, n.reply ? 'Reply' : 'Comment'), ready = () => { go.disabled = off || (!n.text.trim() && !n.files.length); };
  words.addEventListener('input', () => { n.text = words.value; ready(); });
  words.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); sendNote(t.id); } });
  words.addEventListener('paste', (e) => { const f = [...e.clipboardData.files]; if (f.length) { e.preventDefault(); attach(t.id, f); } });
  const pickFile = h('input', { type: 'file', multiple: true, hidden: true }); pickFile.addEventListener('change', () => attach(t.id, pickFile.files));
  const box = h('div', { class: 'say-box' }, n.error && h('p', { class: 'bad small', role: 'alert' }, n.error),
    (n.reply || n.files.length > 0 || n.busy) && h('div', { class: 'say-line' }, n.busy ? h('span', { class: 'sub', role: 'status' }, n.busy) : n.reply && h('button', { type: 'button', class: 'chip to', title: 'Make it a new comment instead', onclick: () => { n.reply = null; drawOne(); } }, h('span', { class: 'one' }, `To ${n.reply.who}`), ' ×'),
      n.files.map((f) => h('button', { type: 'button', class: 'chip', title: `Remove ${f.name}, ${size(f.file.size)}`, disabled: off, onclick: () => { n.files = n.files.filter((x) => x !== f); drawOne(); } }, h('span', { class: 'one' }, f.name), ' ×'))),
    h('div', { class: 'say-line' }, words, btn('Attach files', () => pickFile.click(), { class: 'more flat tiny', 'data-k': 'cu-file', disabled: off }), go), pickFile);
  box.addEventListener('dragover', (e) => { e.preventDefault(); box.classList.add('drop'); }); box.addEventListener('dragleave', () => box.classList.remove('drop'));
  box.addEventListener('drop', (e) => { e.preventDefault(); if (!off) attach(t.id, e.dataTransfer.files); });
  ready();
  return box;
}

// ---- a Claude chat about a ticket
async function startClaude(t) {
  const title = 'Start Claude on this ticket', small = () => document.querySelector('.sheet-in').classList.add('small-sheet', 'wide-sheet');
  openSheet(title, t.title, h('div', { class: 'middle-note' }, h('span', { class: 'busy' }), h('p', null, 'Reading the ticket from ClickUp.')));
  const mine = document.querySelector('#sheet .middle-note'); let b;
  try { b = await get(`/api/clickup/brief?id=${encodeURIComponent(t.id)}`); } catch (e) { if (mine.isConnected) openSheet(title, t.title, h('div', { class: 'middle-note' }, h('p', null, e.message))); return; }
  if (!mine.isConnected) return;
  const error = h('p', { class: 'bad', role: 'alert' }), where = options([['', 'Choose a folder'], ...b.projects.map((p) => [p, p])], b.project);
  const words = h('textarea', { class: 'long' }); words.value = b.text;
  const check = (on, label) => { const c = h('input', { type: 'checkbox' }); c.checked = on; return [c, h('label', { class: 'tick' }, c, label)]; };
  const [pics, picsRow] = check(true, `Send ${plural(b.pictures, 'picture')} from the ticket too`), [move, moveRow] = check(t.type === 'open', `Set the ticket to ${(b.doing ?? '').toUpperCase()}`);
  const go = h('button', { type: 'button', class: 'main-btn', onclick: async () => {
    if (!where.value) { error.textContent = 'Choose the folder where Claude should work.'; return; }
    go.disabled = true; go.textContent = 'Starting…'; error.textContent = '';
    try {
      const r = await post('/api/clickup/start', { id: t.id, project: where.value, text: words.value, pictures: b.pictures > 0 && pics.checked, ...(b.doing && b.doing !== t.status && move.checked && { status: b.doing }) });
      cu.more.delete(t.id); closeSheet(); dispatchEvent(new Event('tickets-changed')); await follow(r.id, r.note);
    } catch (e) { error.textContent = e.message; go.disabled = false; go.textContent = 'Start Claude'; }
  } }, 'Start Claude');
  openSheet(title, 'Claude asks you here before it changes files or runs commands.', h('div', { class: 'make' }, h('label', null, 'Folder', where), h('label', null, 'Message to Claude. Change it if you like.', words), b.pictures > 0 && picsRow, b.doing && b.doing !== t.status && moveRow, error, h('div', { class: 'acts' }, go, btn('Cancel', closeSheet))));
  small(); (b.project ? go : where).focus();
}

function drawOne() {
  const t = find(cu.pick);
  if (!t) return right.replaceChildren(h('p', { class: 'sub' }, 'Choose a ticket, or make a new one.'));
  const focus = document.activeElement?.dataset?.k, s = subsOf(t.id), m = cu.more.get(t.id), top = cu.top && find(cu.top);
  const pr = options([['', 'None'], ...PRIORITY], t.priority, { 'aria-label': 'Priority', 'data-k': 'cu-pr' }); pr.addEventListener('change', () => save(t.id, { priority: Number(pr.value) || null }, pr));
  // A typed date passes through half-typed years, so it is saved when you leave the box.
  const due = h('input', { type: 'date', 'aria-label': 'Due date', 'data-k': 'cu-due', max: '2099-12-31', min: '2000-01-01' }); due.value = t.due ?? '';
  const saveDue = () => { const v = due.value || null; if (v === (find(t.id)?.due ?? null) || !due.validity.valid) return; save(t.id, { due: v }, due); };
  due.addEventListener('blur', saveDue); due.addEventListener('keydown', (e) => { if (e.key === 'Enter') due.blur(); });
  const tag = options([['', '+ tag'], ...(cu.data.tags[t.space] ?? []).filter((x) => !t.tags.includes(x)).map((x) => [x, x])], '', { 'aria-label': 'Add a tag', class: 'addtag', 'data-k': 'cu-tag' }); tag.addEventListener('change', () => save(t.id, { addTag: tag.value }, tag));
  const more = h('textarea', { rows: 1, 'aria-label': 'New sub ticket', placeholder: 'Add a sub ticket and press Enter', maxlength: 500, 'data-k': 'cu-more' });
  more.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const title = more.value.trim(); if (!title || more.disabled) return;
    more.disabled = true; cu.busy++; say('Saving in ClickUp…');
    let ok = false;
    try { take((await post('/api/clickup/add', { parent: t.id, title })).ticket); ok = true; say('Added in ClickUp'); } catch (x) { say(x.message, true); }
    cu.busy--; more.disabled = false;
    if (!ok) return more.focus();
    drawList();
    if (cu.pick === t.id) { drawOne(); right.querySelector('[data-k=cu-more]').focus(); }
  });
  const fact = (name, ...kids) => h('div', { class: 'fact' }, h('span', { class: 'sub' }, name), h('div', { class: 'val' }, kids));
  const subRow = (x) => h('div', { class: 'subrow' }, statusBox(x, { class: 'small-status' }), h('button', { type: 'button', class: 'open-sub', title: 'Open this sub ticket', 'data-k': `sub-${x.id}`, onclick: () => choose(x.id, cu.top || t.id) }, x.title, isNew(x) && h('span', { class: 'fresh' }, 'Today')), people(x.who));
  const sides = [['comments', 'Comments', m?.comments.filter((c) => !c.reply).length ?? 0], ['text', 'Description', t.text ? 1 : 0], ['files', 'Pictures and files', m?.files.length ?? 0]];
  const side = cu.side || (m ? sides.find(([, , n]) => n)?.[0] : '') || 'comments';
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Show' }, sides.map(([k, l, n]) => h('button', { type: 'button', 'data-k': `side-${k}`, 'aria-pressed': String(k === side), onclick: () => { cu.side = k; drawOne(); right.querySelector(`[data-k=side-${k}]`).focus(); } }, k === 'text' ? l : `${l}${n ? ` ${n}` : ''}`)));
  const none = (x) => h('p', { class: 'sub' }, x);
  const body = !m ? none('Reading from ClickUp…') : m.error ? h('p', { class: 'bad' }, m.error) : side === 'text' ? (t.text ? pages([h('div', { class: 'words' }, t.text)]) : none('No description.')) : side === 'files' ? (m.files.length ? pages([h('div', { class: 'shots' }, m.files.map(file))]) : none('No pictures or files here. Pictures in comments are shown in the comments.')) : m.comments.length ? pages(m.comments.map(comment)) : none('No comments yet.');
  right.replaceChildren(h('div', { class: 'edit' },
    h('div', { class: 'nums' }, h('span', { class: 'sub one' }, t.place, top && [' › ', h('button', { type: 'button', class: 'linkish', 'data-k': 'cu-up', onclick: () => choose(top.id, '') }, top.title)]), h('span', { class: 'tools' }, h('span', { class: `saved ${cu.bad ? 'bad' : ''}`, role: 'status' }, cu.note), m?.chat && btn('Open chat', () => { location.hash = `session/${m.chat}`; }, { class: 'more flat tiny', 'data-k': 'cu-chat' }), h('button', { type: 'button', class: 'main-btn tiny', 'data-k': 'cu-start', onclick: () => startClaude(t) }, 'Start Claude'), safe(t.url) && h('a', { href: t.url, target: '_blank', rel: 'noreferrer', class: 'tinylink' }, 'Open in ClickUp'), btn('Delete', () => remove(t), { class: 'more flat tiny', 'data-k': 'cu-del' }))),
    text(t.title, 'Heading', (title, el) => save(t.id, { title }, el), { 'data-k': 'cu-title' }),
    h('div', { class: 'facts' }, fact('Status', statusBox(t)), fact('Assigned to', t.who.length ? [people(t.who), h('span', { class: 'one' }, t.who.length === 1 ? t.who[0] : t.who.map((x) => x.split(' ')[0]).join(', '))] : 'Nobody'), fact('Created by', t.by ? [face(t.by), h('span', { class: 'one' }, t.by)] : 'Not known', t.created > 0 && h('span', { class: 'sub nowrap' }, day(new Date(t.created).toLocaleDateString('en-CA')))),
      fact('Priority', pr), fact('Due date', due), fact('Tags', t.tags.map((x) => h('button', { type: 'button', class: 'chip', title: 'Remove this tag', onclick: () => save(t.id, { dropTag: x }) }, `${x} ×`)), tag))),
  h('div', { class: 'two' }, h('section', { class: 'col-box' }, h('h2', null, 'Sub tickets', s.length > 0 && h('span', { class: 'sub' }, ` ${s.length}`)), list('cu-subs', s, subRow, { empty: 'No sub tickets yet.' }), h('div', { class: 'subrow new' }, more)),
    h('section', { class: 'col-box' }, seg, body, m && !m.error && side === 'comments' && writeNote(t))));
  for (const x of right.querySelectorAll('.fitlist')) x.lay();
  if (focus) right.querySelector(`[data-k="${CSS.escape(focus)}"]`)?.focus();
}

// ---- a new ticket
let fresh = null; // kept while the window is closed, so a slip does not lose your text
async function newTicket() {
  fresh ??= { title: '', list: cu.list || store.get('cu-last') || '', status: '', priority: '', due: '', tags: [], subs: '' };
  const f = fresh, error = h('p', { class: 'bad', role: 'alert' });
  if (!cu.data.lists.some((l) => l.id === f.list)) f.list = '';
  const title = h('input', { type: 'text', maxlength: 500 }); title.value = f.title; title.addEventListener('input', () => { f.title = title.value; });
  const where = options([['', 'Choose a project'], ...cu.data.lists.map((l) => [l.id, l.name])], f.list);
  const status = h('div'), pr = options([['', 'None'], ...PRIORITY], f.priority), due = h('input', { type: 'date', min: '2000-01-01', max: '2099-12-31' }); due.value = f.due;
  const tags = h('div', { class: 'filters edit' }), subs = h('textarea', { rows: 5, placeholder: 'One per line' }); subs.value = f.subs; subs.addEventListener('input', () => { f.subs = subs.value; });
  pr.addEventListener('change', () => { f.priority = pr.value; }); due.addEventListener('change', () => { f.due = due.value; });
  const drawTags = () => {
    const all = cu.data.tags[cu.data.lists.find((l) => l.id === f.list)?.space] ?? []; f.tags = f.tags.filter((x) => all.includes(x));
    const add = options([['', '+ tag'], ...all.filter((x) => !f.tags.includes(x)).map((x) => [x, x])], '', { class: 'addtag', 'aria-label': 'Add a tag', disabled: !f.list }); add.addEventListener('change', () => { f.tags.push(add.value); drawTags(); });
    tags.replaceChildren(...f.tags.map((x) => h('button', { type: 'button', class: 'chip', title: 'Remove this tag', onclick: () => { f.tags = f.tags.filter((y) => y !== x); drawTags(); } }, `${x} ×`)), add);
  };
  const statuses = async () => {
    const id = f.list; status.replaceChildren(h('select', { disabled: true }, h('option', null, id ? 'Reading…' : 'Choose a project first')));
    if (!id) return;
    try { const s = cu.data.statuses[id] ??= await get(`/api/clickup/statuses?id=${id}`); if (f.list !== id) return; f.status = s.some((x) => x.name === f.status) ? f.status : s[0]?.name ?? ''; status.replaceChildren(statusSelect(s, f.status, (v) => { f.status = v; })); } catch (e) { error.textContent = e.message; }
  };
  where.addEventListener('change', () => { f.list = where.value; statuses(); drawTags(); });
  const go = h('button', { type: 'button', class: 'main-btn', onclick: async () => {
    if (!f.title.trim() || !f.list) { error.textContent = f.title.trim() ? 'Choose a project first.' : 'Type a heading first.'; return; }
    go.disabled = true; go.textContent = 'Saving in ClickUp…'; error.textContent = ''; cu.busy++;
    try {
      const { ticket, failed } = await post('/api/clickup/add', { title: f.title, list: f.list, ...(f.status && { status: f.status }), priority: Number(f.priority) || null, due: f.due || null, tags: f.tags, subs: f.subs.split('\n') });
      store.set('cu-last', f.list); fresh = null;
      take(ticket); cu.pick = ticket.id; cu.top = ''; cu.show = ''; cu.q = ''; if (cu.list !== ticket.list) cu.list = '';
      cu.note = failed.length ? `Added, but these sub tickets failed: ${failed.join(', ')}` : 'Added in ClickUp'; cu.bad = failed.length > 0;
      closeSheet(); redrawAll();
    } catch (e) { error.textContent = e.message; go.disabled = false; go.textContent = 'Add ticket'; } finally { cu.busy--; }
  } }, 'Add ticket');
  drawTags(); statuses();
  openSheet('New ticket', `It goes to ClickUp when you press Add ticket. Assigned to ${cu.data.me}.`, h('div', { class: 'make' }, h('label', null, 'Heading', title), h('div', { class: 'fields' }, h('label', null, 'Project', where), h('label', null, 'Status', status), h('label', null, 'Priority', pr), h('label', null, 'Due date', due)), tags, h('label', null, 'Sub tickets', subs), error, h('div', { class: 'acts' }, go, btn('Cancel', () => { fresh = null; closeSheet(); }))));
  document.querySelector('.sheet-in').classList.add('small-sheet', 'wide-sheet');
  title.focus();
}

// ---- reading
async function refresh(force = false) {
  if (cu.loading || (cu.busy && !force)) return;
  cu.loading = true;
  try {
    const d = await get(`/api/clickup${force ? '?refresh' : ''}`);
    if (cu.busy) return;
    cu.data = d;
    if (!root?.isConnected) return;
    drawList(); if (!typing()) { drawOne(); loadMore(cu.pick); }
  } catch (e) { if (!cu.data) throw e; if (root?.isConnected) count.textContent = e.message; } finally { cu.loading = false; }
}

/** Opens a ticket from anywhere. */
export function openTicket(id) {
  cu.pick = id; cu.show = ''; cu.q = ''; cu.list = ''; cu.note = ''; cu.side = '';
  const t = find(id); cu.top = t?.parent && find(t.parent) ? t.parent : '';
  if (location.hash === '#clickup') redrawAll(); else location.hash = 'clickup';
}
addEventListener('tickets-changed', () => { if (cu.data) { cu.more.clear(); refresh(); } });

export async function clickupPage(redraw) {
  redrawAll = redraw;
  if (!cu.data) {
    if (cu.error) { const m = cu.error; cu.error = ''; return [h('div', { class: 'head' }, h('h1', null, 'ClickUp'), btn('Try again', redraw)), h('p', { class: 'warnbox', role: 'alert' }, m)]; }
    cu.first ??= refresh().catch((e) => { cu.error = e.message; }).finally(() => { cu.first = null; if (location.hash === '#clickup') redraw(); });
    return [h('h1', null, 'ClickUp'), h('div', { class: 'middle-note' }, pic('cap', 'big-hero'), h('span', { class: 'busy' }), h('p', null, 'Reading your tickets from ClickUp.'))];
  }
  plate = h('div'); count = h('p', { class: 'sub one' }); left = h('section', { class: 'card grow2' }); right = h('section', { class: 'card grow2' });
  const q = h('input', { type: 'search', placeholder: 'Search tickets', 'aria-label': 'Search tickets', 'data-k': 'cu-q' }); q.value = cu.q; q.addEventListener('input', () => { cu.q = q.value; goTo('cu-list', 0); drawList(); });
  bar = h('div', { class: 'picks', role: 'group', 'aria-label': 'Status' });
  const places = [...new Map(cu.data.tickets.map((t) => [t.list, t.place]))].sort((a, b) => a[1].localeCompare(b[1]));
  if (!places.some(([k]) => k === cu.list)) cu.list = '';
  const where = options([['', 'All projects'], ...places], cu.list, { 'aria-label': 'Project', 'data-k': 'cu-where' }); where.addEventListener('change', () => { cu.list = where.value; goTo('cu-list', 0); drawList(); });
  const sort = options(SORTS.map(([k, l]) => [k, `Sort: ${l}`]), cu.sort, { 'aria-label': 'Sort by', 'data-k': 'cu-sort' }); sort.addEventListener('change', () => { cu.sort = sort.value; store.set('cu-order', cu.sort); goTo('cu-list', 0); drawList(); });
  const again = btn('Refresh', async () => { again.disabled = true; again.textContent = 'Checking…'; await refresh(true); again.disabled = false; again.textContent = 'Refresh'; }, { 'data-k': 'cu-again' });
  root = h('div', { class: 'grow halves board' }, left, right);
  clearInterval(timer);
  timer = setInterval(() => { if (!root.isConnected) clearInterval(timer); else if (!document.hidden) refresh(); }, 60_000);
  setTimeout(() => { drawList(); drawOne(); loadMore(cu.pick); if (Date.now() - cu.data.at > 45_000) refresh(); });
  return [h('div', { class: 'head band' }, heading('cap', 'ClickUp', count), plate, h('div', { class: 'bar' }, q, where, sort, again, h('button', { type: 'button', class: 'main-btn', 'data-k': 'cu-new', onclick: newTicket }, 'New ticket'))), bar, root];
}
