// The bell: small notes about offers, free resets, your limits and new Claude Code features.
import { h, get } from './app.js';
import { pages } from './fit.js';
import { post, refresh } from './desk.js';

const box = document.querySelector('#bell-box');
const KIND = { offer: 'Offer', limit: 'Your limits', new: 'New feature' };
const day = (t) => new Date(t).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
const safe = (u) => /^https:\/\/(support\.claude\.com|code\.claude\.com|claude\.ai)\//.test(u ?? '');
const link = (url, text) => safe(url) && h('a', { href: url, target: '_blank', rel: 'noreferrer' }, text);

export const bell = (n) => h('button', { type: 'button', class: 'more flat tiny bell', id: 'bell', 'aria-expanded': String(!box.hidden), 'aria-label': n ? `Notes, ${n} new` : 'Notes', title: 'Offers, resets and new features', onclick: () => (box.hidden ? open() : close()) },
  h('svg', { viewBox: '0 0 24 24', width: 17, height: 17, 'aria-hidden': 'true' }, h('path', { d: 'M12 3a6 6 0 0 0-6 6v4l-2 4h16l-2-4V9a6 6 0 0 0-6-6zM9.5 19.5a2.5 2.5 0 0 0 5 0', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.9, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' })), n > 0 && h('b', null, String(n)));

function note(x) {
  const time = x.from ? `Starts ${day(x.from)}` : x.until ? `${x.reset ? 'Resets' : x.soon ? 'Last day, ends' : 'Until'} ${day(x.until)}` : '';
  return h('section', { class: `bell-note ${x.kind} ${x.unread ? 'unread' : ''}` }, h('div', { class: 'bell-kind' }, h('span', null, KIND[x.kind]), x.unread && h('i', { role: 'img', 'aria-label': 'New' }), time && h('span', { class: `sub ${x.soon ? 'late' : ''}` }, time)),
    h('strong', null, x.title), h('p', null, x.text), x.use && h('p', null, h('b', null, 'How to use: '), x.use), (x.url || x.update) && h('p', { class: 'sub' }, x.update && `Needs Claude Code ${x.version}. Update first. `, link(x.url, x.kind === 'new' ? 'All changes' : 'Read the rules')));
}
function reset(d) {
  return h('section', { class: `bell-reset ${d.free ? 'yes' : ''}` }, h('strong', null, d.free ? 'You may have a free reset' : 'No free reset is on offer now'),
    h('p', null, d.free ? `${d.free.note ? `${d.free.note} ` : ''}Use it before ${day(d.free.until)}: open Settings, Usage in Claude. If it is listed there, press "Reset for free".` : `${d.last ? `The last one ended ${day(d.last)}. ` : ''}Only Claude's own page shows if your account has one left.`), link(d.usage, 'Check my account'));
}
function draw(d) {
  const view = pages([reset(d), ...d.notes.map(note)]);
  const again = h('button', { type: 'button', class: 'linkish', onclick: async () => { again.disabled = true; again.textContent = 'Checking…'; try { draw(await post('/api/news/check', {})); } catch (e) { again.textContent = e.message; } } }, 'Check now');
  box.replaceChildren(h('div', { class: 'nums' }, h('h2', null, 'Notes'), h('button', { type: 'button', class: 'more flat tiny', onclick: close }, 'Close')), view, h('div', { class: 'bell-foot sub' }, h('span', { class: d.problem ? 'bad' : 'one' }, d.problem ? 'News could not be checked. ' : d.at ? `Checked ${day(d.at)}` : 'Not checked yet'), again));
  view.lay();
}
let back = null;
async function open() {
  back = '#bell'; box.hidden = false;
  box.replaceChildren(h('p', { class: 'sub' }, 'Loading…'));
  try { const d = await get('/api/news'); if (box.hidden) return; draw(d); if (d.unread) { await post('/api/news/seen', { ids: d.notes.map((x) => x.id) }); refresh(); } } catch (e) { box.replaceChildren(h('p', { class: 'bad' }, e.message)); }
  box.querySelector('button')?.focus();
}
function close() { box.hidden = true; box.replaceChildren(); document.querySelector(back)?.focus(); document.querySelector('#bell')?.setAttribute('aria-expanded', 'false'); }
addEventListener('keydown', (e) => { if (e.key === 'Escape' && !box.hidden) close(); });
addEventListener('pointerdown', (e) => { if (!box.hidden && !box.contains(e.target) && !e.target.closest('#bell')) { box.hidden = true; box.replaceChildren(); } });
addEventListener('hashchange', () => { if (!box.hidden) close(); });
