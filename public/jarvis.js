// Jarvis: the panel on the right of every page. It answers questions and carries out orders.
import { h, live, store } from './app.js';
import { pages } from './fit.js';
import * as desk from './desk.js';
import { say, hush, think, summary, update } from './hud.js';
import { makeTickets } from './tickets.js';
import { openTicket } from './clickup.js';
import { pic } from './team.js';

const box = document.querySelector('#jarvis');
const all = []; // { q, a, steps, out, state: thinking | wait | done | error, plan }
let at = -1, running = null, body, input;
const btn = (label, onclick, o = {}) => h('button', { type: 'button', class: 'more flat tiny', ...o, onclick }, label);
const EXAMPLES = [['What is waiting for me?', true], ['What are my open tickets?', true], ['Where did we work on '], ['Add a ticket for '], ['Start a new chat in '], ['Move all refix required tickets to ready for QA'], ['Daily summary for today', true]];

export function openJarvis() {
  if (!box.hidden) return void input.focus();
  box.hidden = false; document.body.classList.add('talk');
  if (!input) build();
  draw(); input.focus();
}
export function closeJarvis() { if (box.hidden) return; box.hidden = true; document.body.classList.remove('talk'); hush(); document.querySelector('#talk')?.focus(); }
export const toggleJarvis = () => (box.hidden ? openJarvis() : closeJarvis());

function build() {
  input = h('textarea', { rows: 2, 'aria-label': 'Message to Jarvis', placeholder: 'Ask, or say what to do', maxlength: 8000 });
  const go = (aloud) => { const q = input.value.trim(); if (!q || running) return; mic?.stop(); input.value = ''; ask(q, aloud === true); };
  const foot = h('div', { class: 'talk-foot' }), mic = desk.speaker(input, foot, () => go(true)); // a spoken question gets a spoken answer
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); go(); } });
  body = h('div', { class: 'talk-body' });
  box.replaceChildren(h('div', { class: 'nums' }, h('h2', { class: 'comic with-pic' }, pic('iron'), 'Jarvis'), h('span', { class: 'tools' }, h('span', { class: 'turns' }), btn('Close', closeJarvis))), body, h('div', { class: 'talk-in' }, input, h('div', { class: 'talk-btns' }, mic?.btn, h('button', { type: 'button', class: 'main-btn', onclick: go }, 'Send'))), foot);
  box.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeJarvis(); });
}

const SIGN = { ok: ['✓', 'Done'], bad: ['✕', 'Not done'], run: ['…', 'Working'], wait: ['○', 'Waiting for your OK'] };
function step(x, s, i) {
  const o = x.out[i], kind = s.error || (o && !o.ok) ? 'bad' : o ? 'ok' : x.state === 'wait' ? 'wait' : x.state === 'thinking' ? 'run' : 'bad';
  const text = s.error ?? o?.text;
  return h('div', { class: `step-row ${kind}` }, h('span', { class: 'sign', role: 'img', 'aria-label': SIGN[kind][1] }, SIGN[kind][0]), h('div', null, h('p', null, s.error ? s.error : s.label), !s.error && s.lines?.length > 0 && h('ul', null, s.lines.map((l) => h('li', null, l))), !s.error && text && h('p', { class: kind === 'bad' ? 'bad small' : 'sub small' }, text),
    o?.ok && (o.open || o.chat || o.undo || o.undone) && h('div', { class: 'tools' }, o.open && !o.undone && btn('Open ticket', () => openTicket(o.open)), o.chat && btn('See the chat', () => { closeJarvis(); live.pick = o.chat; desk.aim(o.chat, 'Your chat'); if (/^(#live)?$/.test(location.hash)) update(); else location.hash = 'live'; }), o.undone ? h('span', { class: 'sub' }, 'Undone') : o.undo && btn('Undo', async (e) => { e.target.disabled = true; e.target.textContent = 'Undoing…'; try { await desk.post('/api/jarvis/undo', { id: o.undo }); o.undone = true; } catch (err) { o.text = err.message; } changed(); draw(); }))));
}
function draw() {
  if (box.hidden) return;
  const x = all[at], nav = box.querySelector('.turns');
  nav.replaceChildren(...(all.length > 1 ? [btn('‹', () => { at--; draw(); }, { disabled: at === 0, 'aria-label': 'Earlier' }), h('span', { class: 'sub' }, `${at + 1} of ${all.length}`), btn('›', () => { at++; draw(); }, { disabled: at === all.length - 1, 'aria-label': 'Later' })] : []));
  if (!x) return body.replaceChildren(h('div', { class: 'talk-hello' }, h('p', null, 'Ask me about your chats, tickets and repos, or tell me what to do. I can add, change, move and delete tickets, and start, message, sort, end or remove Claude chats. I can also find old chats by what was said in them.'), h('p', { class: 'sub' }, 'Anything that deletes, ends a chat or notifies your team asks you first.'), h('div', { class: 'talk-tips' }, EXAMPLES.map(([t, now]) => btn(now ? t : `${t.trim()}${t.endsWith(' ') ? '…' : ''}`, () => { if (now) return ask(t); input.value = t; input.focus(); }, { class: 'more flat' })))));
  const waiting = x.state === 'wait', danger = waiting && x.steps.some((s) => s.danger), n = x.steps.filter((s) => !s.error).length;
  const view = pages([h('p', { class: 'mine' }, x.q), (x.a || x.state === 'thinking') && h('p', { class: `words ${x.state === 'error' ? 'bad' : ''}` }, x.a || 'Thinking…'), ...x.steps.map((s, i) => step(x, s, i))].filter(Boolean));
  body.replaceChildren(view, h('div', { class: 'acts' }, waiting && [h('button', { type: 'button', class: `main-btn ${danger ? 'danger' : ''}`, 'data-k': 'jarvis-ok', onclick: () => ok(x) }, n > 1 ? `OK, do these ${n}` : 'OK, do it'), btn('Cancel', () => { desk.post('/api/jarvis/forget', { id: x.plan }).catch(() => {}); x.state = 'done'; x.a = 'Cancelled. Nothing was changed.'; x.steps = []; draw(); input.focus(); }, { class: 'more flat' })], running && at === all.length - 1 && !x.doing && btn('Stop', () => running?.abort())));
  view.lay();
}
/** Other parts of the page show the new state at once. */
const changed = () => { dispatchEvent(new Event('tickets-changed')); desk.refresh(); };

async function onPage(p) {
  if (p.do === 'open') { if (p.page === 'plan') await (await import('./plan.js')).openPlan(); else if (p.page === 'clickup' && p.id) openTicket(p.id); else location.hash = p.page === 'session' ? `session/${p.id}` : p.page; } else if (p.do === 'summary') { const s = await desk.post('/api/summary', { day: p.day }); await summary(p.day, !!s.none); } else if (p.do === 'summary_tickets') { if ((await desk.post('/api/summary', { day: p.day })).none) await summary(p.day, true); await makeTickets(p.day); } else if (p.do === 'voice') { live.voice = p.on; store.set('voice', p.on ? 'on' : 'off'); if (!p.on) hush(); desk.refresh(); } else if (p.do === 'alerts' && desk.alerts.on !== p.on) { const m = await desk.alerts.toggle(); desk.refresh(); if (m) throw new Error(m); }
}
async function send(x, data) {
  const me = running = new AbortController(), later = [];
  think(true); draw();
  let text = '', end = null, error = '';
  try {
    const r = await fetch('/api/jarvis', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), signal: me.signal });
    if (!r.ok) throw new Error(await r.text());
    let rest = '';
    const read = r.body.pipeThrough(new TextDecoderStream()).getReader();
    for (;;) {
      const { value, done } = await read.read();
      if (done) break;
      const lines = (rest + value).split('\n');
      rest = lines.pop();
      for (const l of lines) {
        const m = JSON.parse(l);
        if (m.t) { text += m.t; x.a = text; const p = all[at] === x && body?.querySelector('.words'); if (p) p.textContent = text; }
        if (m.plan) { x.a = m.plan.say; x.steps = m.plan.steps; x.plan = m.plan.wait; x.doing = !m.plan.wait && x.steps.length > 0; draw(); }
        if (m.step != null) { x.out[m.step] = m; if (m.page) later.push(m); draw(); }
        if (m.end != null) end = m.end;
        if (m.error) error = m.error;
      }
    }
    if (end == null && !error) error = 'The connection was lost. Look at the page to see what was done.';
  } catch (e) { error = me.signal.aborted ? 'Stopped.' : e.message === 'Failed to fetch' ? 'Claude Monitor is not running. Start it with start.cmd.' : e.message; }
  if (running === me) { running = null; think(false); }
  x.doing = false; x.state = error ? 'error' : x.plan ? 'wait' : 'done'; x.a = error || end || x.a;
  if (x.steps.length && !x.plan) changed();
  draw();
  for (const m of later) try { await onPage(m.page); } catch (e) { m.ok = false; m.text = e.message; draw(); }
  // Enter must never delete something by accident.
  if (x.plan && !x.steps.some((s) => s.danger)) box.querySelector('[data-k=jarvis-ok]')?.focus();
  if (!error) { const bad = x.steps.filter((s, i) => s.error || x.out[i]?.ok === false).length; say(x.plan ? `${x.a} Shall I do it?` : `${x.a}${bad ? ` ${bad} of ${x.steps.length} did not work.` : ''}`, x.aloud); }
}
export function ask(q, aloud = false) {
  running?.abort(); hush(); openJarvis();
  for (const y of all) if (y.state === 'wait') { desk.post('/api/jarvis/forget', { id: y.plan }).catch(() => {}); y.state = 'done'; y.plan = null; y.a = 'Not done, because you went on with something else.'; y.steps = []; }
  const x = { q, a: '', steps: [], out: {}, state: 'thinking', plan: null, aloud };
  all.push(x); if (all.length > 30) all.shift(); at = all.length - 1;
  return send(x, { text: q });
}
function ok(x) { const id = x.plan; x.plan = null; x.state = 'thinking'; x.doing = true; return send(x, { ok: id }); }
