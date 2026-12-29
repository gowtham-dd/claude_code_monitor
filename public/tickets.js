// The day's work as tickets: one lasting ticket for each product, today's new sub tickets to tick,
// and the sub tickets that are already there. Nothing goes to ClickUp before you press Update.
import { h, get, when } from './app.js';
import { openSheet, closeSheet, list, pages } from './fit.js';
import { post } from './desk.js';
import { statusSelect, openTicket } from './clickup.js';
import { localDay, dayTitle, summary, readAloud } from './hud.js';

const drafts = {}; // day -> what you are editing
const btn = (label, onclick, o = {}) => h('button', { type: 'button', class: 'more flat', ...o, onclick }, label);
const safe = (u) => /^https:\/\/app\.clickup\.com\//.test(u ?? '');
const busy = (title, text) => openSheet(title, '', h('div', { class: 'middle-note' }, h('span', { class: 'busy' }), h('p', null, text)));
const waiting = () => document.querySelector('#sheet .middle-note');
const finished = (s) => s?.type === 'done' || s?.type === 'closed';
const tick = (on, label, go) => { const c = h('input', { type: 'checkbox', 'aria-label': label }); c.checked = on; c.addEventListener('change', () => go(c.checked)); return c; };
const plural = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

export async function makeTickets(which, again = false) {
  const day = localDay(which), title = `${dayTitle(day)}: work update`;
  // What you changed is kept, unless the summary was written again since then.
  if (drafts[day] && !again) { const s = await post('/api/summary', { day }).catch(() => null); if (!s || s.none || s.at === drafts[day].at) return reopen(day); }
  busy(title, 'Finding your ClickUp cards. This can take half a minute.');
  let d;
  try { d = await post('/api/tickets/draft', { day, again }); } catch (e) { if (waiting()) await plain(day, title, e.message, again); return; }
  // Only cards that are open in ClickUp are ticked. A new ticket is never made unless you choose it.
  drafts[day] = { ...d, pick: 0, tickets: d.tickets.map((t) => ({ ...t, on: !!d.homes.find((x) => x.id === t.under)?.open, moves: {}, subs: t.subs.map((s) => ({ ...s, on: true })) })) };
  for (const t of drafts[day].tickets) settle(drafts[day], t);
  if (waiting()) cards(day);
}
/** ClickUp cannot be reached: the summary alone. */
async function plain(day, title, problem, again) {
  const s = await post('/api/summary', { day }).catch(() => null);
  openSheet(title, '', h('div', { class: 'summary' }, h('p', { class: 'warnbox small' }, `ClickUp: ${problem}`), pages((s?.work ?? []).map((w) => h('section', { class: 'work' }, h('h3', null, w.name), h('ul', null, w.done.map((x) => h('li', null, x.title))))), 380)), [...days(day), h('button', { type: 'button', class: 'main-btn', onclick: () => makeTickets(day, again) }, 'Try again')]);
}

/** Opens what you were editing, with the statuses ClickUp has now. */
async function reopen(day) {
  const d = drafts[day];
  await Promise.all(Object.keys(d.there).map((id) => get(`/api/clickup/subs?id=${id}`).then((s) => { d.there[id] = s; }).catch(() => {})));
  cards(day);
}

const homeOf = (d, t) => d.homes.find((x) => x.id === t.under);
const listOf = (d, t) => homeOf(d, t)?.list ?? t.list;
/** Lines that continue a sub ticket which is already there change that one, instead of making a second one. */
const linked = (d, t) => t.subs.filter((s) => s.sub && t.under && d.there[t.under]?.some((x) => x.id === s.sub));
const fresh = (d, t) => { const old = linked(d, t); return t.subs.filter((s) => !old.includes(s)); };
const named = (all, ...names) => names.map((n) => all.find((s) => s.name.toLowerCase() === n)).find(Boolean);
const going = (all) => (named(all, 'in progress', 'doing', 'ongoing', 'started') ?? all[0])?.name;
const ended = (all) => (named(all, 'done', 'complete', 'completed', 'closed', 'finished') ?? all.find(finished))?.name;
/** Work of earlier days that is still in progress. It is finished with this update, unless you untick it. */
const earlier = (d, t) => { const all = d.statuses[listOf(d, t)], now = all && going(all), tied = linked(d, t); return !t.under || !all ? [] : (d.there[t.under] ?? []).filter((x) => x.mine && x.status === now && x.day < d.since && !tied.some((s) => s.sub === x.id)); };
/** Only the statuses this project has in ClickUp. Another project can have other names, so they are matched again by kind. */
function settle(d, t) {
  const all = d.statuses[listOf(d, t)];
  if (!all) return;
  const fit = (now, none) => (all.some((s) => s.name === now) ? now : none);
  t.status = fit(t.status, going(all));
  for (const s of t.subs) s.status = fit(s.status, going(all));
  // Work on a sub ticket that was not started yet starts it. Each one is suggested only once, so your own choice stays.
  const suggest = (x, status) => { t.asked ??= {}; if (!t.asked[x.id]) { t.asked[x.id] = true; t.moves[x.id] = status; } };
  for (const x of earlier(d, t)) suggest(x, ended(all));
  for (const s of linked(d, t)) { const x = d.there[t.under].find((y) => y.id === s.sub); if (all.find((y) => y.name === x.status)?.type === 'open') suggest(x, going(all)); }
}
const moved = (d, t) => (t.under ? (d.there[t.under] ?? []).filter((x) => t.moves[x.id] && t.moves[x.id] !== x.status) : []);
const added = (d, t) => fresh(d, t).filter((s) => s.on && s.text.trim());
const work = (d, t) => !t.under || added(d, t).length + moved(d, t).length > 0 || t.status !== homeOf(d, t)?.status;
const chosen = (d) => d.tickets.filter((t) => t.on && work(d, t));

const days = (day) => [...new Set([localDay('today'), localDay('yesterday'), day])].map((x) => btn(dayTitle(x), () => summary(x), { 'aria-pressed': String(x === day) }));
/** The whole day on one screen: your cards, and under each one what was done. */
function cards(day, problem = '') {
  const d = drafts[day], home = d.tickets.filter((t) => homeOf(d, t) || (t.on && t.list)), none = d.tickets.filter((t) => !home.includes(t));
  const go = h('button', { type: 'button', class: 'main-btn', onclick: () => send(day, error) }), error = h('p', { class: 'bad', role: 'alert' }, problem);
  const count = () => { const n = chosen(d).length; go.textContent = n ? `Update ${plural(n, 'card')} in ClickUp` : 'Nothing to update'; go.disabled = !n; };
  const change = (t) => btn('Change', () => { d.pick = d.tickets.indexOf(t); edit(day); }, { class: 'linkish' });
  const line = (t, s, box) => {
    const old = t.under && d.there[t.under]?.find((x) => x.id === s.sub), on = old ? !!t.moves[s.sub] : s.on;
    if (old && !on) return h('li', { class: 'in' }, h('span', { 'aria-hidden': 'true' }, '✓'), h('span', null, s.text, h('span', { class: 'sub' }, ` already in ClickUp: ${old.title === s.text ? old.status.toUpperCase() : `"${old.title}"`}`)));
    return h('li', { class: on ? null : 'off' }, h('label', null, tick(on, s.text, (v) => { if (!old) s.on = v; else if (v) t.moves[s.sub] = s.status; else delete t.moves[s.sub]; box.replaceWith(card(t)); count(); }), h('span', null, s.text, old && h('span', { class: 'sub' }, ` starts "${old.title}"`))));
  };
  const card = (t) => {
    const up = homeOf(d, t), box = h('section', { class: `work wcard${t.on ? '' : ' off'}` });
    box.append(h('div', { class: 'wtop' }, h('label', null, tick(t.on, `Update ${up?.title ?? t.title}`, (v) => { t.on = v; box.replaceWith(card(t)); count(); }), h('h3', null, up?.title ?? t.title)), h('span', { class: 'sub' }, up ? (t.status ?? up.status).toUpperCase() : 'NEW'), change(t)),
      ...[up && !up.open && h('p', { class: 'sub small' }, 'This card is finished in ClickUp. Tick it to open it again.')].filter(Boolean), h('ul', { class: 'wlines' }, t.subs.filter((s) => s.text.trim()).map((s) => line(t, s, box))));
    const was = earlier(d, t), all = d.statuses[listOf(d, t)];
    if (was.length) box.append(h('p', { class: 'wold' }, `From earlier days, now ${ended(all).toUpperCase()}:`), h('ul', { class: 'wlines' }, was.map((x) => { const on = !!t.moves[x.id] && t.moves[x.id] !== x.status; return h('li', { class: on ? null : 'off' }, h('label', null, tick(on, `Finish ${x.title}`, (v) => { if (v) t.moves[x.id] = ended(all); else delete t.moves[x.id]; box.replaceWith(card(t)); count(); }), h('span', null, x.title))); })));
    return box;
  };
  const rest = none.map((t) => h('section', { class: 'work wcard nocard' }, h('div', { class: 'wtop' }, h('h3', null, t.title), h('span', { class: 'sub' }, 'NO CARD YET'), btn('Choose a card', () => { d.pick = d.tickets.indexOf(t); edit(day); }, { class: 'linkish' })), h('ul', null, t.subs.map((s) => h('li', null, s.text)))));
  const spoken = d.tickets.map((t) => `${homeOf(d, t)?.title ?? t.title}. ${t.subs.map((s) => s.text).join('. ')}`).join('. ');
  openSheet(`${dayTitle(day)}: work update`, 'New work goes in as IN PROGRESS. Work of earlier days is finished. Untick what is not right, then press Update.', h('div', { class: 'summary' }, error,
    d.sent.length > 0 && h('p', { class: 'warnbox small one' }, `Already updated for this day: ${d.sent.map((s) => s.title).join(', ')}`),
    d.tickets.length ? pages([...home.map(card), ...rest], 400) : h('p', null, d.sent.length ? 'Everything for this day is in ClickUp.' : 'There is no work to put in ClickUp for this day.')),
  [...days(day), d.tickets.length > 0 && go, d.tickets.length > 0 && btn('Read aloud', () => readAloud(spoken)), btn('Write again', () => summary(day, true))].filter(Boolean));
  count();
}

function edit(day, problem = '') {
  const d = drafts[day], error = h('p', { class: 'bad', role: 'alert' }, problem);
  const go = h('button', { type: 'button', class: 'main-btn', onclick: () => send(day, error) });
  const one = h('section', { class: 'tk-one' });
  const side = list('tk-side', d.tickets, (t) => {
    const on = d.tickets[d.pick] === t, up = homeOf(d, t), n = added(d, t).length, m = moved(d, t).length;
    return h('div', { class: `tk-pick${on ? ' on' : ''}${t.on ? '' : ' off'}` }, tick(t.on, `Upload ${t.title}`, (v) => { t.on = v; draw(); }),
      h('button', { type: 'button', 'aria-pressed': String(on), onclick: () => { d.pick = d.tickets.indexOf(t); draw(); } }, h('strong', null, up?.title ?? (t.title || 'No heading')),
        h('span', { class: 'sub' }, [!up && 'New ticket', !up && !t.list && 'choose a project', n && `${n} new`, m && `${m} changed`, up && !n && !m && 'nothing new'].filter(Boolean).join(' · '))));
  });
  const count = () => { const n = chosen(d).length; go.textContent = `Update ${plural(n, 'card')} in ClickUp`; go.disabled = !n; side.lay(); };
  const draw = () => { d.pick = Math.min(d.pick, d.tickets.length - 1); const t = d.tickets[d.pick]; if (t) detail(one, t, d, draw, count); one.classList.toggle('off', !t?.on); count(); for (const x of one.querySelectorAll('.fitlist')) x.lay(); };
  openSheet(`${dayTitle(day)}: tickets for ClickUp`, 'Untick what you do not want. Nothing goes to ClickUp until you press Update.', h('div', { class: 'summary' },
    d.sent.length > 0 && h('p', { class: 'warnbox small one' }, `Already uploaded for this day: ${d.sent.map((s) => s.title).join(', ')}`), error, d.tickets.length ? h('div', { class: 'tk' }, side, one) : h('p', null, 'There is no work left to make tickets from.')),
  [btn('Back', () => cards(day)), go, btn('Suggest again', () => makeTickets(day, true))]);
  draw();
}

/** Loads what is missing after another ticket or project was chosen. */
async function need(d, t, draw) {
  const id = listOf(d, t), jobs = [];
  if (id && !d.statuses[id]) jobs.push(get(`/api/clickup/statuses?id=${id}`).then((s) => { d.statuses[id] = s; }));
  if (t.under && !d.there[t.under]) { const up = t.under; jobs.push(get(`/api/clickup/subs?id=${up}`).then((s) => { d.there[up] = s; })); }
  if (!jobs.length) return;
  try { await Promise.all(jobs); settle(d, t); draw(); } catch (e) { const x = document.querySelector('#sheet .bad'); if (x) x.textContent = e.message; }
}

function detail(el, t, d, draw, count) {
  const up = homeOf(d, t), id = listOf(d, t), all = d.statuses[id], space = d.lists.find((l) => l.id === id)?.space, there = t.under ? d.there[t.under] : [];
  const open = d.homes.filter((x) => x.open), closed = d.homes.filter((x) => !x.open), group = (label, rows, draw1) => rows.length > 0 && h('optgroup', { label }, rows.map(draw1)), home = (x) => h('option', { value: `u:${x.id}` }, x.title);
  const where = h('select', { 'aria-label': 'Goes into' }, h('option', { value: '' }, 'Choose a ticket or project'), group('My open tickets', open, home), group('My finished tickets', closed, home), group('New ticket in', d.lists, (l) => h('option', { value: `l:${l.id}` }, l.name)));
  where.value = t.under ? `u:${t.under}` : t.list ? `l:${t.list}` : '';
  where.addEventListener('change', () => {
    const k = where.value[0], v = where.value.slice(2);
    t.under = k === 'u' ? v : null; if (k === 'l') t.list = v; else if (!k) t.list = null;
    t.on = !!k; t.moves = {}; t.asked = {};
    const now = homeOf(d, t), s = d.lists.find((l) => l.id === listOf(d, t))?.space;
    // A finished ticket that gets new work is open again.
    t.status = now?.open ? now.status : d.statuses[listOf(d, t)]?.find((x) => x.name.toLowerCase() === 'in progress')?.name ?? 'in progress';
    t.tags = t.tags.filter((x) => d.tags[s]?.includes(x)); settle(d, t); draw();
  });
  const name = h('input', { class: 'name', 'aria-label': 'Heading', maxlength: 200, value: t.title }); name.addEventListener('input', () => { t.title = name.value; count(); });
  const tag = h('select', { 'aria-label': 'Add a tag', class: 'addtag' }, h('option', { value: '' }, '+ tag'), (d.tags[space] ?? []).filter((x) => !t.tags.includes(x)).map((x) => h('option', { value: x }, x))); tag.addEventListener('change', () => { t.tags.push(tag.value); draw(); });
  const every = (go) => { const s = h('select', { class: 'tk-all', 'aria-label': 'Set all to' }, h('option', { value: '' }, 'Set all to…'), all?.map((x) => h('option', { value: x.name }, x.name.toUpperCase()))); s.addEventListener('change', () => { go(s.value); draw(); }); return s; };
  const lines = fresh(d, t), tied = linked(d, t), old = [...(there ?? [])].filter((x) => x.open || tied.some((s) => s.sub === x.id) || t.moves[x.id]).sort((a, b) => Number(tied.some((s) => s.sub === b.id)) - Number(tied.some((s) => s.sub === a.id))), hidden = (there?.length ?? 0) - old.length;
  const row = (s) => {
    const text = h('input', { 'aria-label': 'Sub heading', maxlength: 200, value: s.text, title: s.text }); text.addEventListener('input', () => { s.text = text.value; count(); });
    return h('div', { class: `tk-line${s.on ? '' : ' off'}` }, tick(s.on, `Upload ${s.text}`, (v) => { s.on = v; draw(); }), text, all && statusSelect(all, s.status, (v) => { s.status = v; s.done = finished(all.find((x) => x.name === v)); }, { class: 'small-status' }));
  };
  const was = (x) => { const s = tied.find((y) => y.sub === x.id), now = t.moves[x.id] ?? x.status; return h('div', { class: `tk-line there${now !== x.status ? ' changed' : ''}` }, h('span', { title: x.title }, h('span', { class: 'one' }, x.title), s && h('span', { class: 'sub one' }, `Worked on: ${s.text}`)), s && h('button', { type: 'button', class: 'linkish', title: 'Make a new sub ticket for this line and leave the old one as it is', onclick: () => { delete t.moves[x.id]; for (const y of tied) if (y.sub === x.id) delete y.sub; draw(); } }, 'Add as new'), all && statusSelect(all, now, (v) => { t.moves[x.id] = v; draw(); }, { class: 'small-status' })); };
  el.replaceChildren(...[
    h('div', { class: 'tk-top' }, up ? h('strong', { class: 'name one', title: up.title }, up.title) : name, all && statusSelect(all, t.status, (v) => { t.status = v; draw(); }), up && btn('Open', () => { closeSheet(); openTicket(up.id); })),
    h('div', { class: 'tk-top' }, h('span', { class: 'sub' }, 'Goes into'), where, !up && [t.tags.map((x) => h('button', { type: 'button', class: 'chip', title: 'Remove this tag', onclick: () => { t.tags = t.tags.filter((y) => y !== x); draw(); } }, `${x} ×`)), id && tag]),
    up && !up.open && h('p', { class: 'warnbox small' }, `This ticket is finished. It goes to "${t.status}" when you upload.`),
    h('div', { class: `tk-cols${up ? ' two' : ''}` },
      h('section', null, h('div', { class: 'tk-head' }, h('h3', null, up ? 'New sub tickets' : 'Sub tickets'), all && lines.length > 1 && every((v) => { for (const s of lines) { s.status = v; s.done = finished(all.find((x) => x.name === v)); } })), list(`tk-new-${t.key}`, [...lines, null], (s) => (s ? row(s) : h('button', { type: 'button', class: 'linkish', onclick: () => { t.subs.push({ text: '', done: false, on: true }); settle(d, t); draw(); [...el.querySelectorAll('.tk-line:not(.there) input:not([type])')].at(-1)?.focus(); } }, 'Add a line')))),
      up && h('section', null, h('div', { class: 'tk-head' }, h('h3', null, 'Already in this ticket'), all && old.length > 1 && every((v) => { for (const x of old) t.moves[x.id] = v; })), there ? list(`tk-old-${t.under}`, old, was, { empty: hidden ? '' : 'No sub tickets yet.' }) : h('p', { class: 'sub' }, 'Reading ClickUp…'), hidden > 0 && h('p', { class: 'sub small' }, `${plural(hidden, 'finished one')} not shown`)))].filter(Boolean));
  need(d, t, draw);
}

async function send(day, error) {
  const d = drafts[day], go = chosen(d), bad = go.find((t) => !t.under && (!t.list || !t.title.trim()));
  if (bad) { error.textContent = bad.title.trim() ? `Choose where "${bad.title}" goes.` : 'Every ticket needs a heading.'; return; }
  const body = go.map((t) => ({ key: t.key, title: t.title, under: t.under, list: t.list, tags: t.tags, status: t.status, work: t.work, subs: added(d, t).map(({ text, status, done }) => ({ text, status, done })), moves: moved(d, t).map((x) => ({ id: x.id, status: t.moves[x.id] })) }));
  busy('Uploading to ClickUp', 'Please wait. Do not close the monitor.');
  let r;
  try { r = (await post('/api/tickets/send', { day, tickets: body })).results; } catch (e) { return cards(day, e.message); }
  const failed = r.filter((x) => !x.ok), good = new Set(r.filter((x) => x.ok).map((x) => x.key)), told = (x) => { const b = body.find((y) => y.key === x.key); return [!b.under && 'New ticket', b.subs.length && `${plural(b.subs.length, 'new sub ticket')}`, b.moves.length && `${b.moves.length} changed`].filter(Boolean).join(' · ') || 'Status changed'; };
  d.tickets = d.tickets.filter((t) => !good.has(t.key));
  d.sent.push(...r.filter((x) => x.ok).map(({ title, url }) => ({ title, url, at: Date.now() })));
  dispatchEvent(new Event('tickets-changed'));
  openSheet(failed.length ? 'Some tickets were not finished' : 'Uploaded to ClickUp', `${good.size} of ${r.length} uploaded · ${when(Date.now())}`, pages(r.map((x) => h('div', { class: 'warning' }, h('strong', null, safe(x.url) ? h('a', { href: x.url, target: '_blank', rel: 'noreferrer' }, x.title) : x.title), h('p', { class: x.ok ? 'sub' : 'bad' }, x.ok ? told(x) : x.error, x.ok && x.id && [' ', btn('Show in the monitor', () => { closeSheet(); openTicket(x.id); }, { class: 'linkish' })]))), 380),
    failed.length ? [btn('Back', () => cards(day))] : []);
}
