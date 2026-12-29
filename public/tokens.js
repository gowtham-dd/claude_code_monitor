// The Tokens page: which chats use the most and why, warnings, and the buttons to stop, end or remove a chat.
import { h, get, folder, num, plural, when, cap, describe, showTip, hideTip, STATES } from './app.js';
import { list, goTo, openSheet, closeSheet } from './fit.js';
import { post, tell } from './desk.js';

const pc = (x) => (x > 0 && x < 0.01 ? 'under 1%' : `${Math.round(x * 100)}%`);
const tok = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : num(n));
const btn = (label, onclick, o = {}) => h('button', { type: 'button', class: 'more flat tiny', ...o, onclick }, label);
const view = { period: 'day', side: 'warnings' };

// ---- asking first
export function confirm(title, lines, label, go) {
  const error = h('p', { class: 'bad', role: 'alert' });
  const yes = h('button', { type: 'button', class: 'main-btn danger', onclick: async () => {
    yes.disabled = true; yes.textContent = 'Please wait…'; error.textContent = '';
    try { await go(); if (yes.isConnected) { closeSheet(); dispatchEvent(new Event('hashchange')); } } catch (e) { error.textContent = e.message; yes.disabled = false; yes.textContent = label; }
  } }, label);
  openSheet(title, '', h('div', { class: 'confirm' }, lines.map((l) => h('p', null, l)), error, h('div', { class: 'acts' }, yes, btn('Cancel', closeSheet, { class: 'more flat' }))));
  document.querySelector('.sheet-in').classList.add('small-sheet');
}
export const endChat = (s) => confirm('End this chat?', [h('strong', null, s.title), s.mine ? 'Claude stops and the chat closes.' : 'This closes Claude for this chat at once, also in Antigravity or the terminal. If it is changing a file right now, that change can be left half done.',
  'The chat is saved. You can continue it later. Programs it started, such as a dev server, keep running.'], 'End chat', () => post('/api/end', { id: s.id }));
export const removeChat = (s, then) => confirm('Remove this chat?', [h('strong', null, s.title), s.open ? 'The chat is open, so it is ended first. If it is changing a file right now, that change can be left half done.' : null,
  "It disappears from this page and from Claude Code's own history. Nothing is deleted: you can restore it under Tokens, Removed."].filter(Boolean), 'Remove chat', async () => { await post('/api/remove', { id: s.id }); then?.(); });
export function stopAgent(s, a) {
  const name = cap(a.type || 'Subagent');
  if (s.mine) return confirm('Stop this subagent?', [h('strong', null, `${name}: ${a.description ?? ''}`), 'Only this subagent stops. The chat goes on without it.'], 'Stop subagent', () => post('/api/agent/stop', { id: s.id, agent: a.id }));
  confirm('Stop this subagent?', [h('strong', null, `${name}: ${a.description ?? ''}`), 'This chat is open in another window. Claude Code lets only that window stop a single subagent. From here you can end the whole chat, which also stops its subagents.',
    'The chat is saved and you can continue it later.'], 'End the whole chat', () => post('/api/end', { id: s.id }));
}
export function turnOff() {
  confirm('Turn off Claude Monitor?', ['This page, its alerts and approvals stop. Chats started from this page are closed and saved. Chats in Antigravity go on as usual.', 'It starts again when you next sign in to Windows, or when you double-click start.cmd in the claude-monitor folder.'], 'Turn off', async () => {
    await post('/api/quit', {});
    openSheet('Claude Monitor is off', '', h('div', { class: 'confirm' }, h('p', null, 'You can close this tab. To start it again, double-click start.cmd in the claude-monitor folder.')));
    document.querySelector('.sheet-in').classList.add('small-sheet');
  });
}
export const stopNow = (id) => post('/api/stop', { id }).catch((e) => tell(e.message));

const WHAT = { said: "Claude's own replies and commands", asked: 'Your messages, files and pasted text', summary: 'Summary of the shortened conversation' };
export async function fills(s) {
  openSheet('What fills this chat', s.title, h('div', { class: 'middle-note' }, h('span', { class: 'busy' }), h('p', null, 'Reading the chat…')));
  let d;
  try { d = await get(`/api/fills?id=${s.id}`); } catch (e) { d = { error: e.message }; }
  if (!document.querySelector('#sheet .middle-note')) return;
  goTo('fills', 0);
  const max = d.rows?.[0]?.tokens || 1;
  openSheet('What fills this chat', s.title, d.error ? h('p', { class: 'bad' }, d.error) : [h('p', { class: 'sub' }, `About ${tok(d.total)} tokens since the chat began or was last shortened. All of it is sent again with every step, so big outputs keep costing. Sizes are estimates.`),
    list('fills', d.rows, (r) => h('div', { class: 'fill' }, h('span', { class: 'one' }, WHAT[r.what] ?? describe(r.what, r.label), !WHAT[r.what] && r.times > 1 && h('span', { class: 'sub' }, `  ${r.times} times`)), h('div', { class: 'meter thin' }, h('i', { style: `width:${(r.tokens / max) * 100}%` })), h('b', null, tok(r.tokens))), { empty: 'This chat is empty.' })]);
  for (const l of document.querySelectorAll('#sheet .fitlist')) l.lay();
}

// ---- the page
const PARTS = [['history', 'Old conversation sent again', '#257de0'], ['fresh', 'New content: files, results, your text', '#f47230'], ['writing', 'Claude writing', '#00b894']];
const tips = (r) => ({ onpointermove: (e) => showTip(e, r.title, PARTS.map(([k, l, c]) => [pc(r[k] / r.use), l, c])), onpointerleave: hideTip });
const WARN = { alert: 'Unusual', tip: 'Tip' };

export async function tokensPage(redraw) {
  const d = await get(`/api/tokens?period=${view.period}`);
  const flagged = new Map();
  for (const w of d.warnings) if (w.session && flagged.get(w.session) !== 'alert') flagged.set(w.session, w.level);
  const rows = d.rows.filter((r) => !r.removed || r.use > 0).sort((a, b) => b.use - a.use).flatMap((r) => [{ r }, ...r.agents.filter((a) => a.running || a.share >= 0.02).map((a) => ({ r, a }))]);
  const top = Math.max(...d.rows.map((r) => r.share), 0.01);
  const seg = (k, items) => h('div', { class: 'seg', role: 'group' }, items.map(([v, l]) => h('button', { type: 'button', 'data-k': `tk-${v}`, 'aria-pressed': String(view[k] === v), onclick: () => { view[k] = v; if (k === 'period') goTo('tk-chats', 0); redraw(); } }, l)));
  const chat = ({ r, a }) => {
    if (a) return h('div', { class: 'use agent' }, h('div', { class: 'nums' }, h('span', { class: 'one' }, h('strong', null, cap(a.type || 'Subagent')), ` ${a.description ?? ''}`), h('span', { class: 'nowrap' }, `${pc(a.share)}`, a.running && [' ', btn('Stop agent', () => stopAgent(r, a), { 'data-k': `sa-${a.id}` })])));
    const dead = r.removed;
    return h('div', { class: 'use' },
      h('div', { class: 'nums' }, h('span', { class: 'one' }, dead ? h('strong', null, r.title) : h('a', { href: `#session/${r.id}`, class: 'plainlink' }, r.title)), h('b', null, pc(r.share))),
      h('div', { class: 'parts', style: `width:${Math.max(1, (r.share / top) * 100)}%`, role: 'img', 'aria-label': r.use ? PARTS.map(([k, l]) => `${l} ${pc(r[k] / r.use)}`).join(', ') : 'No use', ...(r.use ? tips(r) : {}) }, r.use > 0 && PARTS.map(([k, , c]) => h('i', { style: `flex:${r[k] / r.use};background:${c}` }))),
      h('div', { class: 'nums' }, h('span', { class: 'one sub' }, h('span', { class: `dot ${r.open ? r.state : 'idle'}` }), ` ${dead ? 'Removed' : r.open ? STATES[r.state] ?? 'Open' : 'Closed'} · ${folder(r.project)}${r.context ? ` · sends ${tok(r.context)} each step` : ''}`),
        h('span', { class: 'tools' }, flagged.has(r.id) && h('span', { class: `tag ${flagged.get(r.id) === 'alert' ? 'hot' : 'warn'}` }, WARN[flagged.get(r.id)]), !dead && [btn('What fills it', () => fills(r), { 'data-k': `fi-${r.id}` }),
          r.mine && r.state === 'working' && btn('Stop', () => stopNow(r.id), { 'data-k': `st-${r.id}`, title: 'Stops the current work. The chat stays open.' }), r.open && btn('End', () => endChat(r), { 'data-k': `en-${r.id}` }), btn('Remove', () => removeChat(r), { 'data-k': `re-${r.id}` })])));
  };
  const warn = (w) => { const r = w.session && d.rows.find((x) => x.id === w.session); return h('div', { class: "warning" },
    h('div', { class: 'nums' }, h('strong', null, w.title), h('span', { class: `tag ${w.level === 'alert' ? 'hot' : 'warn'}` }, WARN[w.level])), w.chat && h('p', { class: 'sub one' }, w.chat), h('p', null, w.text, ' ', w.advice),
    h('div', { class: 'tools' }, r && [r.mine && r.state === 'working' && btn('Stop', () => stopNow(r.id)), btn('End chat', () => endChat(r)), ['long', 'resend'].includes(w.kind) && btn('What fills it', () => fills(r))], btn('Hide for today', () => post('/api/warning/hide', { id: w.id }).then(redraw)))); };
  const gone = (x) => h('div', { class: 'warning' }, h('div', { class: 'nums' }, h('strong', { class: 'one' }, x.title ?? 'Chat'), btn('Restore', async (e) => { e.currentTarget.disabled = true; try { await post('/api/restore', { id: x.id }); redraw(); } catch (err) { openSheet('Could not restore', x.title, h('p', { class: 'bad' }, err.message)); } })), h('p', { class: 'sub' }, `${folder(x.project)} · removed ${when(x.at)}`));
  const st = (v, l) => h('div', { class: 'stat' }, h('b', null, v), h('span', null, l));
  const label = { hour: 'in the last hour', day: 'today', week: 'in the last 7 days' }[view.period];
  const alerts = d.warnings.filter((w) => w.level === 'alert').length;
  return [
    h('section', { class: 'card' }, h('div', { class: 'head' }, h('div', { class: 'title' }, h('h1', null, 'Tokens'), h('p', { class: 'sub' }, 'What uses your Claude limits. Shares are estimates.')),
      h('div', { class: 'stats' }, d.normal?.day && st(pc(d.today / d.normal.day), 'of a usual day, so far today'), st(num(d.replies), `Claude replies ${label}`), st(num(alerts), alerts === 1 ? 'unusual thing now' : 'unusual things now')), seg('period', [['hour', 'Last hour'], ['day', 'Today'], ['week', '7 days']]))),
    h('div', { class: 'grow halves tokens' },
      h('section', { class: 'card grow2' }, h('div', { class: 'head' }, h('h2', null, 'Who uses the most'), h('div', { class: 'legend' }, PARTS.map(([, l, c]) => h('span', null, h('i', { style: `background:${c}` }), l.split(':')[0])))), list('tk-chats', rows, chat, { empty: `No chats ${label}.` })),
      h('section', { class: 'card grow2' }, h('div', { class: 'head' }, h('h2', null, view.side === 'warnings' ? 'Warnings' : 'Removed chats'), seg('side', [['warnings', `Warnings (${d.warnings.length})`], ['removed', `Removed (${d.removed.length})`]])),
        view.side === 'warnings' ? list('tk-warn', d.warnings, warn, { empty: 'Nothing unusual right now.' }) : list('tk-gone', d.removed, gone, { empty: 'No removed chats.' }))),
  ];
}
