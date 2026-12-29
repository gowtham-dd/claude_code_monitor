// The bell: AI news, trending GitHub repos, and small notes about offers, free resets, your limits and new Claude Code features.
import { h, get, store } from './app.js';
import { pages } from './fit.js';
import { post, refresh } from './desk.js';

const box = document.querySelector('#bell-box');
const KIND = { offer: 'Offer', limit: 'Your limits', new: 'New feature' };
const day = (t) => new Date(t).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
const safe = (u) => /^https:\/\/(support\.claude\.com|code\.claude\.com|claude\.ai)\//.test(u ?? '');
const link = (url, text) => safe(url) && h('a', { href: url, target: '_blank', rel: 'noreferrer' }, text);

export const bell = (n) => h('button', { type: 'button', class: 'more flat tiny bell', id: 'bell', 'aria-expanded': String(!box.hidden), 'aria-label': n ? `Notes, ${n} new` : 'Notes', title: 'AI news, trending repos, offers, resets and new features', onclick: () => (box.hidden ? open() : close()) },
  h('svg', { viewBox: '0 0 24 24', width: 17, height: 17, 'aria-hidden': 'true' }, h('path', { d: 'M12 3a6 6 0 0 0-6 6v4l-2 4h16l-2-4V9a6 6 0 0 0-6-6zM9.5 19.5a2.5 2.5 0 0 0 5 0', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.9, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' })), n > 0 && h('b', null, String(n)));

function note(x) {
  const time = x.from ? `Starts ${day(x.from)}` : x.until ? `${x.reset ? 'Resets' : x.soon ? 'Last day, ends' : 'Until'} ${day(x.until)}` : '';
  return h('section', { class: `bell-note ${x.kind} ${x.unread ? 'unread' : ''}` }, h('div', { class: 'bell-kind' }, h('span', null, KIND[x.kind]), x.unread && h('i', { role: 'img', 'aria-label': 'New' }), time && h('span', { class: `sub ${x.soon ? 'late' : ''}` }, time)),
    h('strong', null, x.title), h('p', null, x.text), x.use && h('p', null, h('b', null, 'How to use: '), x.use), (x.url || x.update) && h('p', { class: 'sub' }, x.update && `Needs Claude Code ${x.version}. Update first. `, link(x.url, x.kind === 'new' ? 'All changes' : 'Read the rules')));
}
function reset(d) {
  return h('section', { class: `bell-reset ${d.free ? 'yes' : ''}` }, h('strong', null, d.free ? 'You may have a free reset' : !d.at ? 'Not checked yet for a free reset' : 'No free reset is on offer now'),
    h('p', null, d.free ? `${d.free.note ? `${d.free.note} ` : ''}Use it before ${day(d.free.until)}: open Settings, Usage in Claude. If it is listed there, press "Reset for free".` : `${d.last ? `The last one ended ${day(d.last)}. ` : ''}Only Claude's own page shows if your account has one left.`), link(d.usage, 'Check my account'));
}
// ---- AI news
const TAG = { model: 'New model', docs: 'Docs', product: 'Product', research: 'Research', business: 'Business', safety: 'Safety', talk: 'Talked about' };
const SHOW = [['', 'All', () => true], ['model', 'Models', (x) => x.tag === 'model'], ['docs', 'Docs', (x) => x.tag === 'docs' || / docs$/.test(x.from)], ['hot', 'Hot', (x) => x.hot]];
let show = '';
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
const dayName = (t) => { const d = new Date(t).toDateString(); return d === new Date().toDateString() ? 'Today' : d === new Date(Date.now() - 86_400_000).toDateString() ? 'Yesterday' : new Date(t).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' }); };
const story = (x, first) => h('section', { class: `ai-item ${x.big ? 'big' : ''}` }, first && h('h3', null, dayName(x.at)),
  h('div', { class: 'bell-kind' }, h('span', { class: `ai-tag ${x.tag}` }, TAG[x.tag] ?? 'News'), h('span', { class: 'one' }, x.from === host(x.url) || !/News$|Crunch|Verge/.test(x.from) ? x.from : host(x.url)), x.unread && h('i', { role: 'img', 'aria-label': 'New' }), x.points >= 100 && h('span', { class: 'sub', title: 'Points on Hacker News' }, `${x.points} points`)),
  /^https:\/\//.test(x.url) ? h('a', { href: x.url, target: '_blank', rel: 'noreferrer' }, x.title) : h('strong', null, x.title), x.text && h('p', null, x.text));
function drawAi(d) {
  const rows = d.items.filter(SHOW.find(([k]) => k === show)[2]);
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Show' }, SHOW.map(([k, l]) => h('button', { type: 'button', 'aria-pressed': String(k === show), onclick: () => { show = k; drawAi(d); box.querySelector('.seg [aria-pressed=true]')?.focus(); } }, l)));
  const view = pages(rows.length ? rows.map((x, i) => story(x, !i || dayName(rows[i - 1].at) !== dayName(x.at))) : [h('p', { class: 'sub' }, d.checking || !d.at ? 'Reading the news. This takes about half a minute.' : 'Nothing here in the last days.')]);
  frame(d, 'ai', '/api/ainews/check', drawAi, seg, view, d.problem || (d.bad.length ? `Not read: ${d.bad.join(', ')}. ` : ''));
}

// ---- trending repos
const AREA = { ai: 'AI', security: 'Security' }, LISTS = [['ai', 'AI'], ['security', 'Security'], ['feed', 'My feed']];
const short = (n) => (n < 1000 ? String(n) : `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`);
let list = 'ai';
const grew = (r) => (r.today ? `+${short(r.today)} stars today` : r.week ? `+${short(r.week)} stars this week` : r.days ? `New, ${r.days} ${r.days === 1 ? 'day' : 'days'} old` : `About +${short(r.speed)} stars a day`);
const repo = (r) => h('section', { class: 'ai-item' },
  h('div', { class: 'bell-kind' }, r.area?.map((a) => h('span', { class: `ai-tag ${a === 'ai' ? 'model' : 'safety'}` }, AREA[a])), h('span', { class: 'one' }, r.note ? `${r.note}, ${new Date(r.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : grew(r)), r.unread && h('i', { role: 'img', 'aria-label': 'New' }), h('span', { class: 'sub repo-size' }, [`${short(r.stars)} stars`, r.language].filter(Boolean).join(' · '))),
  /^https:\/\/github\.com\//.test(r.url) ? h('a', { href: r.url, target: '_blank', rel: 'noreferrer' }, r.name) : h('strong', null, r.name), r.text && h('p', { class: 'repo-text' }, r.text));
function drawRepos(d) {
  const feed = list === 'feed', rows = d[list];
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Show' }, LISTS.map(([k, l]) => h('button', { type: 'button', 'aria-pressed': String(k === list), onclick: () => { list = k; drawRepos(d); box.querySelector('.seg [aria-pressed=true]')?.focus(); } }, l)));
  const none = d.checking || !d.at ? 'Reading GitHub. This takes about half a minute.' : feed ? 'Nothing new from the people you follow or the repos you starred.' : 'Nothing is trending here now.';
  const view = pages(rows.length ? rows.map(repo) : [h('p', { class: 'sub' }, none)]);
  frame(d, 'repos', '/api/hotrepos/check', drawRepos, h('div', { class: 'bell-top' }, seg, h('span', { class: 'sub' }, 'Popular is not the same as safe.')), view, feed ? d.feedProblem : d.problem);
}

// ---- the box
/** All lists look the same around the notes. */
function frame(d, tab, url, again, top, view, problem) {
  const go = h('button', { type: 'button', class: 'linkish', onclick: async () => { go.disabled = true; go.textContent = 'Checking…'; try { const x = await post(url, {}); if (tab === at) again(x); } catch (e) { go.textContent = e.message; } } }, 'Check now');
  box.replaceChildren(h('div', { class: 'nums' }, h('div', { class: 'bell-tabs', role: 'group', 'aria-label': 'Notes' }, [['ai', 'AI news'], ['repos', 'Repos'], ['mine', 'My notes']].map(([k, l]) => h('button', { type: 'button', 'data-k': `bell-${k}`, 'aria-pressed': String(k === tab), onclick: () => { at = k; store.set('bell', k); load().then(() => box.querySelector(`[data-k=bell-${k}]`)?.focus()); } }, l, waiting[k] > 0 && h('b', null, String(waiting[k]))))), h('button', { type: 'button', class: 'more flat tiny', onclick: close }, 'Close')),
    ...[top].filter(Boolean), view, h('div', { class: 'bell-foot sub' }, h('span', { class: problem ? 'bad one' : 'one', title: problem }, problem || (d.at ? `Checked ${day(d.at)}` : 'Not checked yet')), go));
  view.lay();
}
const draw = (d) => frame(d, 'mine', '/api/news/check', draw, null, pages([reset(d), ...d.notes.map(note)]), d.problem && 'News could not be checked.');
let back = null, at = store.get('bell') ?? 'ai';
const waiting = { ai: 0, repos: 0, mine: 0 };
async function load() {
  const tab = at;
  try {
    const [ai, repos, mine] = await Promise.all([get('/api/ainews'), get('/api/hotrepos'), get('/api/news')]);
    if (box.hidden || tab !== at) return;
    Object.assign(waiting, { ai: ai.unread, repos: repos.unread, mine: mine.unread, [tab]: 0 });
    if (tab !== 'mine') {
      const [was, url, show] = tab === 'ai' ? [ai, '/api/ainews', drawAi] : [repos, '/api/hotrepos', drawRepos];
      show(was);
      if (tab === 'repos' ? was.at : was.unread) { await post(`${url}/seen`, {}); refresh(); }
      // Opening the news brings it up to date. You are not disturbed while you read the second page.
      const x = await post(`${url}/check`, {}); if (!box.hidden && at === tab && x.at !== was.at && (!was.at || /^$|^Page 1 /.test(box.querySelector('.pager .sub')?.textContent ?? ''))) show(x);
    } else { draw(mine); if (mine.unread) { await post('/api/news/seen', { ids: mine.notes.map((x) => x.id) }); refresh(); } }
  } catch (e) { if (!box.hidden) box.replaceChildren(h('p', { class: 'bad' }, e.message)); }
}
async function open() {
  back = '#bell'; box.hidden = false;
  box.replaceChildren(h('p', { class: 'sub' }, 'Loading…'));
  const first = load(); setTimeout(() => box.querySelector('button')?.focus(), 200); await first;
}
function close() { box.hidden = true; box.replaceChildren(); document.querySelector(back)?.focus(); document.querySelector('#bell')?.setAttribute('aria-expanded', 'false'); }
addEventListener('keydown', (e) => { if (e.key === 'Escape' && !box.hidden) close(); });
addEventListener('pointerdown', (e) => { if (!box.hidden && !box.contains(e.target) && !e.target.closest('#bell')) { box.hidden = true; box.replaceChildren(); } });
addEventListener('hashchange', () => { if (!box.hidden) close(); });
