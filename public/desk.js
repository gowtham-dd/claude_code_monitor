// The part of the page that talks back: messages to Claude, permissions and alerts.
import { h, get, folder, live } from './app.js';
import { pages } from './fit.js';
import { say, hush, drawToday, pick, update, summary } from './hud.js';
import { ask, toggleJarvis } from './jarvis.js';
import { pic } from './team.js';
import { bell } from './bell.js';
import { makeTickets } from './tickets.js';

const $ = (s) => document.querySelector(s);
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private window */ } } };

export async function post(url, data) {
  let r;
  try { r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }); } catch { throw new Error('Claude Monitor is not running. Start it with start.cmd.'); }
  if (!r.ok) throw new Error(r.status === 401 ? 'You are signed out. Open Claude Monitor again with start.cmd.' : await r.text());
  return r.json();
}

// ---- permissions, questions and plans
const cards = new Map(); // a card is drawn once and never moved, so a click always hits what you read
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;
/** Shows characters that would otherwise be invisible or reorder the text. */
const plain = (s) => String(s ?? '').replace(/\r\n/g, '\n').replace(HIDDEN, (c) => `[U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}]`);
const code = (text, cls) => {
  const lines = plain(text).split('\n').length;
  return [h('pre', { class: cls, tabindex: '0' }, plain(text)), lines > 14 && h('p', { class: 'sub' }, `${lines} lines`)];
};

function wants(a) {
  const i = a.input;
  const named = i.file_path ?? i.notebook_path;
  if ((a.tool === 'Bash' || a.tool === 'PowerShell') && typeof i.command === 'string') return ['Claude wants to run a command', [i.description && h('p', null, plain(i.description)), code(i.command), i.dangerouslyDisableSandbox && h('p', { class: 'bad' }, 'This runs outside the sandbox.')]];
  if (a.tool === 'Write') return ['Claude wants to write a file', [h('p', { class: 'path' }, plain(named)), code(i.content)]];
  if (a.tool === 'Edit' && typeof i.new_string === 'string') return ['Claude wants to change a file', [h('p', { class: 'path' }, plain(named), i.replace_all && ' (every match)'), h('p', { class: 'sub' }, 'Remove'), code(i.old_string, 'del'), h('p', { class: 'sub' }, 'Put in its place'), code(i.new_string, 'add')]];
  if (a.tool === 'WebFetch') return ['Claude wants to open a web page', [code(i.url), i.prompt && h('p', null, plain(i.prompt))]];
  if (a.tool === 'ExitPlanMode') return ['Claude wants you to approve its plan', [typeof i.plan === 'string' ? h('div', { class: 'plan', tabindex: '0' }, plain(i.plan)) : code(JSON.stringify(i, null, 2))]];
  const mcp = a.tool.match(/^mcp__(.+?)__(.+)$/);
  return [`Claude wants to use ${mcp ? `${mcp[2]} from ${mcp[1].replace(/^claude_ai_/, '').replaceAll('_', ' ')}` : a.tool}`, code(JSON.stringify(i, null, 2))];
}

function card(info, a, where) {
  const box = h('section', { class: 'ask-card', 'aria-label': 'Claude is waiting for you' });
  const error = h('p', { class: 'bad', role: 'alert' });
  const reply = async (data) => {
    for (const b of box.querySelectorAll('button')) b.disabled = true;
    try {
      const r = await post('/api/answer', { id: info.id, ...data });
      if (r.ok) { box.remove(); return; }
      error.textContent = 'This was already answered somewhere else.';
      setTimeout(() => box.remove(), 2500);
    } catch (e) { error.textContent = e.message; for (const b of box.querySelectorAll('button')) b.disabled = false; }
  };
  const btn = (label, cls, onclick) => h('button', { type: 'button', class: cls, onclick }, label);
  const top = (title) => h('div', { class: 'head' }, h('span', { class: 'stand' }, pic('fury')), h('div', { class: 'title' }, h('h2', null, title), h('p', { class: 'sub' }, where)), h('div', { class: 'filters' }, h('span', { class: 'sub count' }), btn('Decide later', 'more flat', () => { later = true; showNext(); })));

  if (a.tool === 'AskUserQuestion' && Array.isArray(a.input.questions)) {
    const parts = a.input.questions.map((q, n) => {
      const other = h('input', { type: 'text', placeholder: 'Or type your own answer', 'aria-label': `Your own answer to: ${q.question}` });
      const picks = (q.options ?? []).map((o) => {
        const i = h('input', { type: q.multiSelect ? 'checkbox' : 'radio', name: `${info.id}-${n}` });
        i.addEventListener('change', () => { if (!q.multiSelect) other.value = ''; });
        return { i, o };
      });
      other.addEventListener('input', () => { if (!q.multiSelect && other.value) for (const p of picks) p.i.checked = false; });
      const el = h('fieldset', null, h('legend', null, plain(q.question)), picks.map(({ i, o }) => h('label', { class: 'pick' }, i, h('span', null, h('strong', null, plain(o.label)), o.description && h('span', { class: 'sub' }, plain(o.description))))), other);
      return { q, el, read: () => [...picks.filter((p) => p.i.checked).map((p) => p.o.label), other.value.trim()].filter(Boolean).join(', ') };
    });
    box.append(top('Claude has a question for you'), pages(parts.map((p) => p.el)), h('div', { class: 'acts' },
      btn('Send answer', 'main-btn', () => {
        const answers = Object.fromEntries(parts.map((p) => [p.q.question, p.read()]));
        if (Object.values(answers).some((v) => !v)) { error.textContent = 'Please answer every question.'; return; }
        reply({ allow: true, answers });
      }), btn('Skip', 'more flat', () => reply({ allow: false, message: 'they skipped the question.' }))), error);
    return box;
  }
  const [title, body] = wants(a);
  const isPlan = a.tool === 'ExitPlanMode';
  const why = h('input', { type: 'text', placeholder: isPlan ? 'What should change? (optional)' : 'Reason for saying no (optional)', 'aria-label': 'Reason for saying no' });
  box.append(top(title), pages([body].flat(9).filter(Boolean)), h('div', { class: 'acts' },
    btn(isPlan ? 'Approve plan' : 'Allow', 'main-btn', () => reply({ allow: true })),
    h('span', { class: 'no' }, btn(isPlan ? 'Keep planning' : "Don't allow", 'more flat', () => reply({ allow: false, message: why.value })), why)),
  ...(a.remember ? [btn(plain(a.remember), 'linkish always', () => reply({ allow: true, remember: true }))] : []), error);
  return box;
}

let later = false;
/** One at a time. The next one is locked for a moment, so a double click cannot answer it. */
function showNext() {
  const box = $('#asks'), all = [...box.children];
  all.forEach((el, i) => {
    const on = i === 0 && !later;
    if (on && el.hidden) { const b = [...el.querySelectorAll('.acts button, .always')]; for (const x of b) x.disabled = true; setTimeout(() => { for (const x of b) x.disabled = false; }, 700); }
    el.hidden = !on;
    const c = el.querySelector('.count');
    if (c) c.textContent = all.length > 1 ? `1 of ${all.length}` : '';
  });
  if (!all.length) later = false;
  drawToggles();
}
new MutationObserver(showNext).observe($('#asks'), { childList: true });

function drawAsks(d) {
  const box = $('#asks');
  const now = new Set(d.asks.map((a) => a.id));
  for (const [id, c] of cards) if (!now.has(id)) { c.el?.remove(); c.gone = true; cards.delete(id); }
  for (const x of d.asks) {
    if (cards.has(x.id)) continue;
    const c = {};
    cards.set(x.id, c);
    const s = d.active.find((y) => y.id === x.session);
    get(`/api/ask?id=${x.id}`).then((a) => {
      if (c.gone) return;
      c.el = card(x, a, [folder(x.project), s?.title, x.agent && 'asked by a subagent', a.outside && 'you can also answer in its own window'].filter(Boolean).join(' · '));
      c.el.hidden = true;
      later = false; // something new: show it
      box.append(c.el);
    }).catch(() => { if (cards.get(x.id) === c) cards.delete(x.id); });
  }
}

// ---- message box
const form = $('#composer'), text = $('#say'), to = $('#to'), hint = $('#hint'), problem = $('#problem');
let desk = { warnings: [], asks: [], active: [], projects: [], notes: [], approvals: false };
let target = { kind: 'jarvis', id: '' }; // or { kind: 'new' | 'chat', id, label }
/** The unusual thing about a chat right now, if any. */
export const hotCount = () => desk.warnings.filter((w) => w.level === 'alert').length;
export const warned = (id) => desk.warnings.find((w) => w.session === id && w.level === 'alert')?.title;
let listed = '';
const sent = { pick: null };

const name = (p) => (desk.projects.filter((q) => folder(q) === folder(p)).length > 1 ? p : folder(p));
function drawTargets() {
  const open = desk.active.map((s) => [s.id, `${s.title} (${folder(s.project)})`]);
  const closed = target.kind === 'chat' && !open.some(([id]) => id === target.id) ? [[target.id, target.label ?? 'Closed chat']] : [];
  const sig = JSON.stringify([desk.projects, open, closed]);
  if (sig !== listed && document.activeElement !== to) {
    listed = sig;
    const group = (label, kind, list) => list.length > 0 && h('optgroup', { label }, list.map(([id, l]) => h('option', { value: `${kind}:${id}` }, l)));
    to.replaceChildren(h('option', { value: 'jarvis:' }, 'Jarvis (ask or give an order)'), ...[group('New chat in', 'new', desk.projects.map((p) => [p, name(p)])), group('Open chats', 'chat', open), group(target?.starting ? 'Starting' : 'Closed chats', 'chat', closed)].filter(Boolean));
  }
  if (target) to.value = `${target.kind}:${target.id}`;
  if (target?.starting && desk.active.some((x) => x.id === target.id)) target.starting = false;
  const s = target?.kind === 'chat' && desk.active.find((x) => x.id === target.id);
  text.placeholder = target.kind === 'jarvis' ? 'Ask Jarvis, or tell it what to do' : 'Tell Claude what to do';
  if (!told) hint.textContent = target.kind === 'jarvis' ? 'For example: "move SHOP-012 to done" or "start a new chat in my-app to fix the login".'
    : target.kind === 'new' ? 'Starts a new chat. Claude asks you here before it changes files or runs commands.'
      : !s ? (target.starting ? 'Claude is starting.' : 'Continues this closed chat. Claude asks you here before it changes files or runs commands.')
        : s.mine ? (s.state === 'working' ? 'Claude is working. It will read your message when it can.' : 'Adds to this chat.')
          : 'Open in another window, such as Antigravity. Your message starts a copy with the same history. The original stays as it is.';
}
let told = 0;
/** A short message under the box. */
export function tell(msg, bad = true) {
  clearTimeout(told); told = 0;
  problem.textContent = bad ? msg : '';
  if (!bad) { hint.textContent = msg; told = setTimeout(() => { told = 0; drawTargets(); }, 12_000); }
}
export function aim(id, label) { target = id ? { kind: 'chat', id, label } : { kind: 'jarvis', id: '' }; drawTargets(); }
/** Shows a chat that was just started somewhere else. */
export async function follow(id, note = '') { target = { kind: 'chat', id, label: 'Your chat', starting: true }; sent.pick = id; if (!/^(#live)?$/.test(location.hash)) location.hash = 'live'; await refresh(); await update(); if (note) tell(note); }
/** Opens the message box for a chat from another page. */
export function continueChat(id, label) { aim(id, label); location.hash = 'live'; setTimeout(() => text.focus(), 300); }
export const takePick = (active) => { const id = sent.pick; if (id && active.some((s) => s.id === id)) { sent.pick = null; return id; } return null; };

to.addEventListener('change', () => { const i = to.value.indexOf(':'); target = { kind: to.value.slice(0, i), id: to.value.slice(i + 1), label: to.selectedOptions[0]?.textContent }; problem.textContent = ''; drawTargets(); });
const grow = () => { text.style.height = 'auto'; text.style.height = `${Math.min(84, text.scrollHeight + 2)}px`; };
text.addEventListener('input', () => { grow(); store.set('draft', text.value); });
text.value = store.get('draft') ?? '';
text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } });
let sending = false;
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (sending || !text.value.trim() || !target) return;
  if (listening) { const r = listening; listening = null; r.stop(); }
  problem.textContent = '';
  if (target.kind === 'jarvis') { const q = text.value.trim(), aloud = spokenNow; spokenNow = false; text.value = ''; store.set('draft', ''); grow(); ask(q, aloud); return; }
  sending = true; $('#send').disabled = true;
  try {
    const r = await post('/api/task', { text: text.value, ...(target.kind === 'new' ? { project: target.id } : { session: target.id }) });
    text.value = ''; store.set('draft', ''); grow();
    target = { kind: 'chat', id: r.id, label: 'Your chat', starting: true };
    sent.pick = r.id;
    await refresh(); await update();
  } catch (x) { problem.textContent = x.message; }
  sending = false; $('#send').disabled = false; text.focus();
});

// ---- speaking instead of typing
const Speech = window.SpeechRecognition ?? window.webkitSpeechRecognition;
let listening = null;
let spokenNow = false; // a spoken question gets a spoken answer
const mic = $('#mic');
mic.hidden = !Speech;
function listen() {
  const r = new Speech();
  r.lang = navigator.language?.startsWith('en') ? navigator.language : 'en-IN'; r.continuous = target.kind !== 'jarvis'; r.interimResults = true;
  const before = text.value ? `${text.value.trimEnd()} ` : '';
  r.onresult = (e) => { text.value = before + [...e.results].map((x) => x[0].transcript).join(''); grow(); };
  r.onerror = (e) => { if (e.error !== 'aborted' && e.error !== 'no-speech') problem.textContent = e.error === 'not-allowed' ? 'The browser is blocking the microphone for this page.' : 'Listening did not work. Please type instead.'; };
  const quick = target.kind === 'jarvis';
  r.onend = () => { if (quick && listening === r && text.value.trim() && text.value !== before) { spokenNow = true; setTimeout(() => form.requestSubmit()); }
    listening = null; mic.textContent = 'Speak'; mic.setAttribute('aria-pressed', 'false'); };
  problem.textContent = ''; hush();
  listening = r; mic.textContent = 'Stop listening'; mic.setAttribute('aria-pressed', 'true');
  r.start();
}
mic.addEventListener('click', () => {
  if (listening) return listening.stop();
  if (store.get('mic') === 'ok') return listen();
  $('#micnote').hidden = false; hint.hidden = true;
});
$('#micyes').addEventListener('click', () => { store.set('mic', 'ok'); $('#micnote').hidden = true; hint.hidden = false; listen(); });
$('#micno').addEventListener('click', () => { $('#micnote').hidden = true; hint.hidden = false; });

// ---- desktop alerts and voice
const has = 'Notification' in window;
export const alerts = {
  get on() { return has && Notification.permission === 'granted' && store.get('alerts') === 'on'; },
  async toggle() {
    if (this.on) { store.set('alerts', 'off'); return ''; }
    if (!has) return 'This browser does not support desktop alerts.';
    if (await Notification.requestPermission() !== 'granted') return 'The browser is blocking alerts for this page. Allow notifications in its site settings.';
    store.set('alerts', 'on');
    new Notification('Alerts are on', { body: 'You will see one when Claude finishes, gets stuck, needs you or uses unusually many tokens.', tag: 'on' });
    return '';
  },
};
let warnedOf = null;
/** Unusual token use. Tips stay on the Tokens page and never pop up. */
function warnAll(list) {
  const now = list.filter((w) => w.level === 'alert');
  if (warnedOf) for (const w of now) {
    if (warnedOf.has(w.id)) continue;
    say(`Unusual token use. ${w.title}. ${w.chat ?? ''}`);
    if (alerts.on && !document.hasFocus()) {
      const n = new Notification('Unusual token use', { body: `${w.title}${w.chat ? `: ${w.chat}` : ''}. ${w.text}`, tag: w.id });
      n.onclick = () => { window.focus(); location.hash = 'tokens'; n.close(); };
    }
  }
  warnedOf = new Set([...(warnedOf ?? []), ...now.map((w) => w.id)]);
}
let known = null;
function announce(active) {
  const next = new Map(active.map((s) => [s.id, s]));
  if (known) for (const s of active) {
    const was = known.get(s.id);
    const fresh = s.asks.some((a) => !was?.asks.includes(a));
    if (was ? was.state === s.state && !fresh : !fresh) continue;
    const place = folder(s.project);
    const [title, spoken] = s.state === 'needs-you' ? ['Claude needs you', `Claude needs your answer in ${place}. ${s.title}.`]
      : s.state === 'idle' ? ['Claude has finished', `Claude has finished in ${place}. ${s.title}.`]
        : s.state === 'quiet' ? ['Claude may be stuck', `Claude has had no activity for a while in ${place}. ${s.title}.`] : [];
    if (!title) continue;
    say(spoken);
    // What Claude wants to do is left out, because a pop-up can appear while you share your screen.
    if (alerts.on && !document.hasFocus()) {
      const n = new Notification(title, { body: `${place}: ${s.title}`, tag: `${s.id}`, renotify: true });
      n.onclick = () => { window.focus(); sent.pick = s.id; if (!/^(#live)?$/.test(location.hash)) location.hash = 'live'; else update(); n.close(); };
    }
  }
  known = next;
}

function drawNotes() {
  $('#notes').replaceChildren(...desk.notes.map((n) => h('div', { class: 'note' }, h('div', null, h('strong', null, `Problem in "${n.title}"`), h('p', null, n.text)),
    h('button', { type: 'button', class: 'more flat', onclick: () => post('/api/note', { id: n.id }).then(refresh) }, 'Dismiss'))));
}

function drawToggles() {
  const flip = (label, on, title, go) => h('button', { type: 'button', class: 'more flat tiny', 'aria-pressed': String(on), title, onclick: async () => {
    try { const m = await go(); if (m) tell(m); } catch (e) { tell(e.message); }
    drawToggles();
  } }, `${label}: ${on ? 'on' : 'off'}`);
  const n = $('#asks').children.length;
  const hot = desk.warnings.filter((w) => w.level === 'alert').length;
  $('#toggles').replaceChildren(...[hot > 0 && h('a', { class: 'main-btn tiny hotlink', href: '#tokens' }, `${hot} token ${hot === 1 ? 'alert' : 'alerts'}`), later && n > 0 && h('button', { type: 'button', class: 'main-btn tiny amber', onclick: () => { later = false; showNext(); } }, `${n} waiting for you`),
    desk.evening?.waiting && h('button', { type: 'button', class: 'main-btn tiny amber', onclick: async () => { const w = desk.evening.waiting; await (w.tickets ? makeTickets(w.day) : summary(w.day)); refresh(); } }, desk.evening.waiting.state === 'ready' ? 'Draft ready' : 'Draft failed'),
    flip('Approve here', desk.approvals, 'Lets you answer permission requests from chats in other windows, such as Antigravity', async () => { await post('/api/approvals', { on: !desk.approvals }); await refresh(); }),
    flip('Alerts', alerts.on, 'Shows a Windows pop-up when Claude finishes, gets stuck, needs you or uses tokens in an unusual way', () => alerts.toggle()),
    flip('Voice', live.voice, 'Jarvis speaks its answers, and tells you when a chat finishes or needs you', () => { live.voice = !live.voice; store.set('voice', live.voice ? 'on' : 'off'); if (live.voice) say('Voice is on.'); else hush(); }), h('button', { type: 'button', class: 'main-btn tiny', id: 'talk', title: 'Ask Jarvis, or tell it what to do', onclick: () => toggleJarvis() }, 'Jarvis'), h('button', { type: 'button', class: 'more flat tiny', title: 'Turns Claude Monitor off', onclick: async () => (await import('./tokens.js')).turnOff() }, 'Turn off'), bell(desk.news ?? 0)].filter(Boolean));
}
export async function refresh() {
  const d = await get('/api/desk').catch(() => null);
  if (!d) return;
  const was = JSON.stringify(desk.evening);
  desk = d;
  morning(was !== JSON.stringify(d.evening)).catch(() => {});
  drawAsks(d); drawTargets(); drawNotes(); drawToggles(); drawToday(d.day); announce(d.active); warnAll(d.warnings);
}
/** Shows the plan once a day when you first look at the page, and keeps an open plan up to date. */
async function morning(news) {
  const sheet = $('#sheet'), busy = !sheet.hidden || desk.asks.length || (document.activeElement?.matches('input,textarea,select') && document.activeElement.value);
  if (!(desk.plan && !busy && document.visibilityState === 'visible') && !(news && sheet.querySelector('.day-plan'))) return;
  await (await import('./plan.js')).openPlan();
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
let soon;
export function changed() { soon ??= setTimeout(() => { soon = null; refresh(); }, 250); }
setInterval(refresh, 30_000); // "stuck" depends on the clock, not on new data
