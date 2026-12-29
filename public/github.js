// The GitHub page, and the small GitHub box on the Live screen.
import { h, get, folder, num, plural, when, showTip, hideTip } from './app.js';
import { list, goTo } from './fit.js';
import { heading, web, pic } from './team.js';

const $ = (s) => document.querySelector(s);
let data = null, asked = 0, loading = null;
const gh = { scope: 'mine', pick: '', tab: 'pushes', detail: new Map(), failed: '' };

export function load(force = false) {
  loading ??= read(force).finally(() => { loading = null; });
  return loading;
}
async function read(force) {
  asked = Date.now();
  try { data = await get(`/api/github${force ? '?refresh' : ''}`); } catch (e) { data = { ...data, error: e.message === 'Failed to fetch' ? 'Claude Monitor is not running. Start it with start.cmd.' : e.message }; }
  drawBox();
}
export function ago(t) {
  const m = Math.floor((Date.now() - t) / 60_000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : m < 43_200 ? `${Math.floor(m / 1440)} d ago` : new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}
const DID = { push: 'pushed to', force_push: 'replaced the history of', branch_creation: 'created branch', branch_deletion: 'deleted branch', pr_merge: 'merged a pull request into', merge_queue_merge: 'merged a pull request into' };
const did = (p) => `${DID[p.kind] ?? 'changed'} ${p.branch}`;
const out = (url, text, cls) => (/^https:\/\/github\.com\//.test(url ?? '') ? h('a', { href: url, target: '_blank', rel: 'noreferrer', class: cls }, text) : h('span', { class: cls }, text));

// ---- the calendar: one colour, darker means more
const SHADES = ['#e8eaef', '#f6c3c3', '#ea8686', '#d3444b', '#8f1119'];
const shadeOf = (n, max) => (n ? SHADES[Math.min(4, Math.ceil((n / max) ** 0.6 * 4))] : SHADES[0]);
function calendar(days, weeks, cell) {
  const first = new Date(`${days[0].date}T00:00`).getDay();
  const cols = [];
  days.forEach((d, i) => { const c = Math.floor((i + first) / 7); (cols[c] ??= []).push(d); });
  const shown = cols.slice(-weeks), max = Math.max(...days.map((d) => d.n), 1);
  const gap = Math.max(2, Math.round(cell / 6)), step = cell + gap, top = 16;
  const sum = shown.flat().reduce((n, d) => n + d.n, 0);
  const svg = h('svg', { width: shown.length * step, height: 7 * step + top, viewBox: `0 0 ${shown.length * step} ${7 * step + top}`, role: 'img', 'aria-label': `${num(sum)} contributions in the last ${shown.length} weeks` });
  let month = -1, lastX = -99;
  shown.forEach((col, x) => {
    const m = new Date(`${col[0].date}T00:00`).getMonth();
    if (m !== month && x * step - lastX > 34 && x < shown.length - 2) { svg.append(h('text', { x: x * step, y: 10 }, new Date(`${col[0].date}T00:00`).toLocaleDateString('en-GB', { month: 'short' }))); lastX = x * step; }
    month = m;
    for (const d of col) {
      const day = new Date(`${d.date}T00:00`);
      svg.append(h('rect', { x: x * step, y: top + day.getDay() * step, width: cell, height: cell, rx: Math.max(1.5, cell / 5), fill: shadeOf(d.n, max),
        onpointermove: (e) => showTip(e, day.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }), [[num(d.n), d.n === 1 ? 'contribution' : 'contributions']]), onpointerleave: hideTip }));
    }
  });
  return svg;
}
/** The last 14 days in one row, for the small box. */
function strip(days) {
  const max = Math.max(...days.map((d) => d.n), 1), last = days.slice(-14);
  return h('svg', { width: 14 * 16.5, height: 14, viewBox: '0 0 231 14', role: 'img', 'aria-label': `Contributions in the last 14 days: ${last.map((d) => d.n).join(', ')}` }, last.map((d, i) => h('rect', { x: i * 16.5, y: 0, width: 14, height: 14, rx: 3, fill: shadeOf(d.n, max),
    onpointermove: (e) => showTip(e, new Date(`${d.date}T00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }), [[num(d.n), d.n === 1 ? 'contribution' : 'contributions']]), onpointerleave: hideTip })));
}
function streak(days) {
  let n = 0, i = days.length - 1;
  if (days[i] && !days[i].n) i--; // today may still be empty
  for (; i >= 0 && days[i].n; i--) n++;
  return n;
}
const week = (days) => days.slice(-7).reduce((n, d) => n + d.n, 0);

/** The box on the Live screen. */
export function drawBox() {
  const box = $('#hub');
  if (!box) return;
  const d = data, now = `${d?.at} ${d?.error} ${new Date().getDate()}`;
  if (box.shown === now) return; // nothing new to draw
  box.shown = now;
  const head = h('div', { class: 'head' }, h('h2', { class: 'with-pic' }, pic('spider'), 'GitHub'), h('a', { href: '#github', class: 'tinylink' }, 'Open'));
  if (!d?.days) return box.replaceChildren(head, h('p', { class: d?.error ? 'bad small' : 'sub small' }, d?.error ?? 'Checking…'));
  box.replaceChildren(head, h('p', { class: 'small' }, h('strong', null, num(week(d.days))), ` ${week(d.days) === 1 ? 'contribution' : 'contributions'} in the last 7 days`), strip(d.days));
}
export const keepFresh = () => { drawBox(); if (Date.now() - asked > 5 * 60_000) load(); };

// ---- the page
const worked = (m) => [m.commits && plural(m.commits, 'commit'), m.pulls && plural(m.pulls, 'pull request'), m.reviews && plural(m.reviews, 'review'), m.opened && plural(m.opened, 'issue')].filter(Boolean).join(', ');
function local(l) {
  const s = l?.state;
  if (!s) return null;
  const parts = [s.ahead > 0 && `${plural(s.ahead, 'commit')} not pushed`, s.changed > 0 && `${plural(s.changed, 'file')} not committed`].filter(Boolean);
  return parts.length ? `On this PC: ${parts.join(', ')}` : null;
}

export async function githubPage(redraw) {
  if (!data?.repos && (loading || !data)) {
    load().then(() => { if (location.hash === '#github') redraw(); });
    return [h('h1', { class: 'comic' }, 'GitHub'), h('div', { class: 'middle-note' }, pic('spider', 'big-hero'), h('span', { class: 'busy' }), h('p', null, 'Reading your repos from GitHub. The first time takes about 15 seconds.'))];
  }
  if (Date.now() - asked > 60_000) await load();
  const d = data;
  const refresh = h('button', { type: 'button', class: 'more flat', 'data-k': 'gh-refresh', onclick: async (e) => { e.target.disabled = true; e.target.textContent = 'Checking…'; gh.detail.clear(); await load(true); redraw(); } }, 'Refresh');
  if (!d?.repos) return [h('div', { class: 'head' }, h('h1', { class: 'comic' }, 'GitHub'), refresh), h('p', { class: 'warnbox', role: 'alert' }, d?.error ?? 'GitHub did not answer.')];
  const rows = d.repos.filter((r) => gh.scope === 'all' || r.me || r.local || r.chats.length);
  // Repos with an open chat first, then the latest push.
  const sorted = [...rows].sort((a, b) => (b.chats.length > 0) - (a.chats.length > 0) || (b.last?.at ?? b.pushed) - (a.last?.at ?? a.pushed));
  if (!sorted.some((r) => r.name === gh.pick)) gh.pick = sorted[0]?.name ?? '';
  const right = h('section', { class: 'card grow2' });
  const choose = (name) => { gh.pick = name; goTo('gh-pushes', 0); goTo('gh-prs', 0); for (const b of left.querySelectorAll('.repo')) b.setAttribute('aria-pressed', String(b.dataset.k === `repo-${name}`)); detail(); };
  const left = h('section', { class: 'card grow2' }, h('div', { class: 'head' }, h('h2', null, 'Repos'), h('div', { class: 'seg', role: 'group', 'aria-label': 'Which repos' }, [['mine', 'My repos'], ['all', 'All recent']].map(([k, l]) => h('button', { type: 'button', 'data-k': `gh-${k}`, 'aria-pressed': String(gh.scope === k), onclick: () => { gh.scope = k; goTo('gh-repos', 0); redraw(); } }, l)))),
    list('gh-repos', sorted, (r) => h('button', { type: 'button', class: 'repo', 'data-k': `repo-${r.name}`, 'aria-pressed': String(r.name === gh.pick), title: r.name, onclick: () => choose(r.name) },
      h('span', { class: 'nums' }, h('strong', { class: 'one' }, r.name.split('/')[1], h('span', { class: 'sub' }, `  ${r.name.split('/')[0]}`)), h('span', { class: 'sub nowrap' }, ago(r.last?.at ?? r.pushed))),
      r.last && h('span', { class: 'one' }, h('strong', null, r.last.who === d.login ? 'You' : r.last.who), ` ${did(r.last)}`, r.last.text && `: ${r.last.text}`),
      h('span', { class: 'tags' }, r.chats.map((c) => h('span', { class: 'chip one' }, h('strong', null, 'Claude'), ` ${c}`)), local(r.local) && h('span', { class: 'tag warn' }, local(r.local)), r.me && h('span', { class: 'tag' }, `You, 30 days: ${worked(r.me)}`), r.prs > 0 && h('span', { class: 'tag' }, `${plural(r.prs, 'open pull request')}`))),
    { empty: 'No repos yet.' }));

  const paint = () => {
    const r = d.repos.find((x) => x.name === gh.pick), x = gh.detail.get(gh.pick);
    if (!r) return right.replaceChildren(h('p', { class: 'sub' }, 'Choose a repo.'));
    const tab = (k, l) => h('button', { type: 'button', 'data-k': `ghd-${k}`, 'aria-pressed': String(gh.tab === k), onclick: () => { gh.tab = k; paint(); } }, l);
    right.replaceChildren(h('div', { class: 'head' }, h('h2', { class: 'one' }, out(r.url, r.name.split('/')[1])), h('div', { class: 'seg', role: 'group', 'aria-label': 'Show' }, tab('pushes', 'Activity'), tab('prs', `Pull requests (${num(r.prs)})`))),
      gh.failed ? h('p', { class: 'bad' }, gh.failed) : !x ? h('p', { class: 'sub' }, 'Reading from GitHub…')
        : gh.tab === 'pushes' ? list('gh-pushes', x.pushes, (p) => h('div', { class: 'msg' }, h('span', { class: 'who' }, h('span', { class: 'one' }, h('strong', null, p.who === d.login ? 'You' : p.who), ` ${did(p)}`), h('time', { title: when(p.at) }, ago(p.at))), p.text && out(p.url, p.text, 'text')), { newest: true, empty: 'No activity found.' })
          : list('gh-prs', x.prs, (p) => h('div', { class: 'msg' }, h('span', { class: 'who' }, h('span', { class: 'one' }, h('strong', null, p.who === d.login ? 'You' : p.who), ` #${p.n}${p.draft ? ', draft' : ''}`), h('time', { title: when(p.at) }, ago(p.at))), out(p.url, p.title, 'text')), { empty: 'No open pull requests.' }));
    for (const l of right.querySelectorAll('.fitlist')) l.lay();
  };
  const detail = async () => {
    const name = gh.pick;
    gh.failed = '';
    paint();
    if (!name || Date.now() - (gh.detail.get(name)?.at ?? 0) < 120_000) return;
    try { gh.detail.set(name, await get(`/api/github/repo?name=${encodeURIComponent(name)}`)); } catch (e) { if (gh.pick === name && !gh.detail.has(name)) gh.failed = e.message; }
    if (gh.pick === name && right.isConnected) paint();
  };
  setTimeout(detail);
  const st = (v, l) => h('div', { class: 'stat' }, h('b', null, v), h('span', null, l));
  const run = streak(d.days), cell = innerHeight < 640 ? 9 : 11;
  return [
    h('section', { class: 'card hubtop band' }, h('div', { class: 'hubinfo' }, h('div', { class: 'head' }, heading('spider', 'GitHub', h('p', { class: 'sub' }, `Signed in as ${d.login}. Checked ${ago(d.at)}.`)), refresh), d.error && h('p', { class: 'bad small' }, d.error),
      h('div', { class: 'stats' }, st(num(d.total), 'contributions in a year'), st(num(week(d.days)), 'last 7 days'), st(run ? plural(run, 'day') : '0', 'in a row'))),
    web(d.days), h('div', { class: 'cal' }, calendar(d.days, 53, cell), h('div', { class: 'legend' }, h('span', { class: 'why', title: 'Work on other branches, such as develop, is counted when it is merged into the main branch.' }, 'GitHub counts commits once they reach the main branch.'), 'Less', SHADES.map((c) => h('i', { style: `background:${c}` })), 'More'))),
    h('div', { class: 'grow halves' }, left, right),
  ];
}
