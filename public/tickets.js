// The tickets sheet: suggestions from the daily summary, which you can change before they go to ClickUp.
import { h, get, when } from './app.js';
import { openSheet, pages } from './fit.js';
import { post } from './desk.js';
import { statusSelect } from './clickup.js';

const drafts = {}; // day -> what you are editing
const btn = (label, onclick, o = {}) => h('button', { type: 'button', class: 'more flat', ...o, onclick }, label);
const safe = (u) => /^https:\/\/app\.clickup\.com\//.test(u ?? '');
const busy = (title, text) => openSheet(title, '', h('div', { class: 'middle-note' }, h('span', { class: 'busy' }), h('p', null, text)));
const waiting = () => document.querySelector('#sheet .middle-note');

export async function makeTickets(day, again = false) {
  const title = 'Tickets for ClickUp';
  if (drafts[day] && !again) return edit(day);
  busy(title, 'Preparing your tickets. This takes about half a minute.');
  let d;
  try { d = await post('/api/tickets/draft', { day, again }); } catch (e) { if (waiting()) openSheet(title, '', h('div', { class: 'middle-note' }, h('p', null, e.message), btn('Try again', () => makeTickets(day, again)))); return; }
  // Work without a clear project stays unticked until you choose one.
  drafts[day] = { ...d, tickets: d.tickets.map((t) => ({ ...t, on: !!t.list, subs: t.subs.map((s) => ({ ...s })) })) };
  if (waiting()) edit(day);
}

function edit(day, problem = '') {
  const d = drafts[day], error = h('p', { class: 'bad', role: 'alert' }, problem);
  const go = h('button', { type: 'button', class: 'main-btn', onclick: () => send(day, error) });
  const count = () => { const n = d.tickets.filter((t) => t.on).length; go.textContent = `Upload ${n} ${n === 1 ? 'ticket' : 'tickets'}`; go.disabled = !n; };
  const body = pages(d.tickets.map((t) => { const el = h('section', { class: 'ticket' }); draw(el, t, d, () => { count(); body.lay(); }); return el; }), 440);
  count();
  openSheet('Tickets for ClickUp', `Nothing is uploaded until you press the button. Assigned to ${d.me}.`, h('div', { class: 'summary' },
    d.sent.length > 0 && h('p', { class: 'warnbox small' }, `Already uploaded for this day: ${d.sent.map((s) => s.title).join(', ')}. Untick work that is already there.`), error, d.tickets.length ? body : h('p', null, 'There is no work to make tickets from.')),
  [go, btn('Suggest again', () => makeTickets(day, true))]);
  body.lay();
}

function draw(el, t, d, changed) {
  const again = () => { draw(el, t, d, changed); changed(); };
  const list = d.lists.find((l) => l.id === (d.open.find((o) => o.id === t.under)?.list ?? t.list));
  const on = h('input', { type: 'checkbox', 'aria-label': 'Upload this ticket' }); on.checked = t.on; on.addEventListener('change', () => { t.on = on.checked; again(); });
  const title = h('textarea', { rows: 1, class: 'name', 'aria-label': 'Heading', maxlength: 200, disabled: !!t.under }); title.value = t.under ? d.open.find((o) => o.id === t.under)?.title ?? t.title : t.title; title.addEventListener('input', () => { t.title = title.value; changed(); });
  const where = h('select', { 'aria-label': 'Project' }, h('option', { value: '' }, 'Choose a project'), d.open.length > 0 && h('optgroup', { label: 'Add under my open ticket' }, d.open.map((o) => h('option', { value: `u:${o.id}` }, o.title))), h('optgroup', { label: 'New ticket in' }, d.lists.map((l) => h('option', { value: `l:${l.id}` }, l.name))));
  where.value = t.under ? `u:${t.under}` : t.list ? `l:${t.list}` : '';
  where.addEventListener('change', () => { const [k, id] = [where.value[0], where.value.slice(2)]; t.under = k === 'u' ? id : null; if (k === 'l') t.list = id; else if (!k) t.list = null; t.on = !!k; const s = d.lists.find((l) => l.id === t.list)?.space; t.tags = t.tags.filter((x) => d.tags[s]?.includes(x)); again(); });
  const tag = h('select', { 'aria-label': 'Add a tag', class: 'addtag' }, h('option', { value: '' }, '+ tag'), (d.tags[list?.space] ?? []).filter((x) => !t.tags.includes(x)).map((x) => h('option', { value: x }, x)));
  tag.addEventListener('change', () => { t.tags.push(tag.value); again(); });
  // Only the statuses this project has in ClickUp. Another project can have other names, so they are matched again by kind.
  const all = list && d.statuses[list.id];
  if (list && !all) get(`/api/clickup/statuses?id=${list.id}`).then((s) => { d.statuses[list.id] = s; if (el.isConnected) again(); }).catch(() => {});
  if (all) { const fit = (now, done) => (all.some((s) => s.name === now) ? now : (done ? all.find((s) => s.type === 'done' || s.type === 'closed') : all[0])?.name); t.status = fit(t.status, t.subs.every((s) => s.done)); for (const s of t.subs) s.status = fit(s.status, s.done); }
  const status = all && statusSelect(all, t.status, (v) => { t.status = v; });
  el.classList.toggle('off', !t.on);
  el.replaceChildren(h('div', { class: 'line' }, on, title), where,
    ...(t.under ? [h('p', { class: 'sub small' }, 'The lines below are added to this ticket.')] : [h('div', { class: 'line wrap' }, status, t.tags.map((x) => h('button', { type: 'button', class: 'chip', title: 'Remove this tag', onclick: () => { t.tags = t.tags.filter((y) => y !== x); again(); } }, `${x} ×`)), list && tag)]),
    h('div', { class: 'subs' }, t.subs.map((s, i) => {
      const text = h('textarea', { rows: 1, 'aria-label': 'Sub heading', maxlength: 200 }); text.value = s.text; text.addEventListener('input', () => { s.text = text.value; changed(); });
      const state = all ? statusSelect(all, s.status, (v) => { s.status = v; s.done = ['done', 'closed'].includes(all.find((x) => x.name === v)?.type); }, { class: 'small-status' }) : false;
      return h('div', { class: 'line sub-line' }, state, text, h('button', { type: 'button', class: 'linkish', 'aria-label': 'Remove this line', onclick: () => { t.subs.splice(i, 1); again(); } }, '×'));
    })), h('button', { type: 'button', class: 'linkish', onclick: () => { t.subs.push({ text: '', done: true }); again(); el.querySelector('.sub-line:last-of-type textarea')?.focus(); } }, 'Add a line'));
}

async function send(day, error) {
  const d = drafts[day], chosen = d.tickets.filter((t) => t.on);
  const bad = chosen.find((t) => !t.under && (!t.list || !t.title.trim()));
  if (bad) { error.textContent = bad.title.trim() ? `Choose a project for "${bad.title}".` : 'Every ticket needs a heading.'; return; }
  busy('Uploading to ClickUp', 'Please wait. Do not close the monitor.');
  let r;
  try { r = (await post('/api/tickets/send', { day, tickets: chosen.map(({ on, ...t }) => t) })).results; } catch (e) { return edit(day, e.message); }
  const failed = r.filter((x) => !x.ok), good = new Set(r.filter((x) => x.ok).map((x) => x.key));
  d.tickets = d.tickets.filter((t) => !good.has(t.key));
  d.sent.push(...r.filter((x) => x.ok).map(({ title, url }) => ({ title, url, at: Date.now() })));
  openSheet(failed.length ? 'Some tickets were not finished' : 'Uploaded to ClickUp', `${good.size} of ${r.length} uploaded · ${when(Date.now())}`, pages(r.map((x) => h('div', { class: 'warning' }, h('strong', null, safe(x.url) ? h('a', { href: x.url, target: '_blank', rel: 'noreferrer' }, x.title) : x.title), h('p', { class: x.ok ? 'sub' : 'bad' }, x.ok ? 'Uploaded' : x.error))), 380),
    failed.length ? [btn('Back to the tickets', () => edit(day))] : []);
}
