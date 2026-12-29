import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ClickUp } from '../lib/clickup.js';
import { Jarvis } from '../lib/jarvis.js';
import { Orders, isQuestion } from '../lib/orders.js';
import { createServer } from '../server.js';
import { pretend } from './fake-clickup.mjs';

const dirs = []; after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ccor-')); dirs.push(d); fs.writeFileSync(path.join(d, 'clickup-key'), 'pk_test\n'); return d; };
const task = (id, o = {}) => ({ id, name: id, parent: null, status: { status: 'todo', type: 'open' }, list: { id: 'l1', name: 'Backend' }, folder: { name: 'App' }, space: { id: 's1' }, tags: [], assignees: [{ id: 7, username: 'Me' }], creator: { username: 'Me' }, url: 'https://app.clickup.com/t/x', date_created: '1', date_updated: '1', ...o });
const CHATS = [{ id: 'c0', title: 'Shop fix', folder: 'app', state: 'working', open: true, mine: false }, { id: 'c1', title: 'Mine', folder: 'app', state: 'open', open: true, mine: true }, { id: 'c2', title: 'Old', folder: 'app', state: 'closed', open: false, mine: false }];
function make(steps, extra = {}) {
  const f = pretend([task('Website'), task('sub', { parent: 'Website' }), task('Ann job', { creator: { username: 'Ann' } })], { folders: [{ name: 'App', lists: [{ id: 'l1', name: 'Backend' }, { id: 'l2', name: 'Other' }] }] }), clickup = new ClickUp({ dataDir: tmp(), fetcher: f.fetcher }), done = [], jarvis = new Jarvis({ cwd: '.' });
  jarvis.run = async (o) => { jarvis.asked = o; return { structured_output: { kind: 'do', say: 'Doing T0: "Website" (T0).', steps, ...extra } }; };
  const act = Object.fromEntries(['task', 'stop', 'end', 'remove', 'restore', 'quit'].map((k) => [k, async (b) => { done.push([k, b]); return { ok: true, id: 'new' }; }]));
  return { f, clickup, done, jarvis, o: new Orders({ jarvis, clickup, act: { ...act, ticket: async (b) => { done.push(['ticket', b]); return { id: 'new', note: '' }; }, folder: (id) => (id === 'Website' ? 'D:/app' : null) }, world: async () => ({ chats: CHATS, removed: [{ id: 'r0', title: 'Gone' }], projects: ['D:/app'], board: await clickup.board(), people: await clickup.people(), problem: '' }) }) };
}

test('questions are told apart from orders', () => {
  for (const q of ['What is waiting for me?', 'is shop done', 'how many tickets are open']) assert.equal(isQuestion(q), true, q);
  for (const q of ['add a ticket', 'move it to done', 'can you delete it', 'what is open? then close all', 'website done']) assert.equal(isQuestion(q), false, q);
});

test('orders on tickets: real names, right place, and undo', async () => {
  const { f, o, clickup, jarvis } = make([{ do: 'add_ticket', title: 'New', list: 'L0', status: 'IN PROGRESS', priority: 'high', due: '2027-01-05', tags: ['AI'], subs: ['one', 'two'] }, { do: 'change_ticket', ticket: '0', status: 'Done', addTag: 'ai' }, { do: 'move_ticket', ticket: 'website', list: 'L1' }]);
  const p = await o.plan('do it'); assert.equal(o.waits(p), false); assert.equal(f.writes.length, 0); assert.equal(p.say, 'Doing "Website".');
  assert.deepEqual(p.steps.map((s) => s.label), ['Add ticket "New" in App / Backend (IN PROGRESS, High, due 2027-01-05, tag ai)', '"Website" → DONE, add tag ai', 'Move "Website" from App / Backend to App / Other']);
  assert.ok(!/pk_test|ann@x/.test(jarvis.asked.prompt)); // neither the key nor email addresses go to Claude
  const out = []; await o.run(p, (i, x) => out.push(x)); assert.deepEqual(out.map((x) => x.ok), [true, true, true]);
  assert.deepEqual(f.writes.slice(0, 3).map((w) => w[2].name), ['New', 'one', 'two']); assert.equal(f.writes.at(-1)[1], '/api/v3/workspaces/t/tasks/Website/home_list/l2');
  const now = () => clickup.get('Website'); assert.deepEqual([now().status, now().tags, now().place], ['done', ['ai'], 'App / Other']);
  await o.undo(out[2].undo); await o.undo(out[1].undo); assert.deepEqual([now().status, now().tags, now().place], ['todo', [], 'App / Backend']); await assert.rejects(o.undo(out[1].undo), /no longer/);
  await o.undo(out[0].undo); assert.ok(!(await clickup.board()).tickets.some((t) => t.title === 'New'));
});

test('what cannot be taken back, or reaches the team, waits for OK', async () => {
  const ask = async (s) => { const { o } = make([s]); const p = await o.plan('x'); return [o.waits(p), p.steps[0].label ?? p.steps[0].error]; };
  assert.deepEqual(await ask({ do: 'delete_ticket', ticket: 'T0' }), [true, 'Delete ticket "Website" and its sub tickets (1)']);
  for (const s of [{ do: 'comment', ticket: 'T0', text: 'hi' }, { do: 'change_ticket', ticket: 'T0', assign: ['ann'] }, { do: 'add_ticket', title: 'x', list: 'L0', assign: ['Ann'] }, { do: 'end_chat', chat: 'C0' }, { do: 'remove_chat', chat: 'C2' }, { do: 'turn_off' }]) assert.equal((await ask(s))[0], true, s.do);
  for (const s of [{ do: 'new_chat', folder: 'P0', text: 'go' }, { do: 'message_chat', chat: 'C0', text: 'go' }, { do: 'stop_chat', chat: 'C1' }, { do: 'restore_chat', chat: 'R0' }, { do: 'open', page: 'tokens' }]) assert.equal((await ask(s))[0], false, s.do);
  const { o } = make(Array.from({ length: 6 }, () => ({ do: 'change_ticket', ticket: 'T0', status: 'done' }))); assert.equal(o.waits(await o.plan('all')), true);
});

test('wrong steps are refused with a reason and nothing else happens', async () => {
  const { o, f, done } = make([{ do: 'change_ticket', ticket: 'T99', status: 'done' }, { do: 'change_ticket', ticket: 'T0', status: 'nope' }, { do: 'add_ticket', title: 'x', list: 'C0' }, { do: 'change_ticket', ticket: 'T0', assign: ['Bob'] }, { do: 'stop_chat', chat: 'C0' }, { do: 'end_chat', chat: 'C2' }, { do: 'move_ticket', ticket: 'T1', list: 'L1' }]);
  const p = await o.plan('x'), out = []; await o.run(p, (i, x) => out.push(x)); assert.ok(out.every((x) => !x.ok && x.text)); assert.match(out[1].text, /TODO, IN PROGRESS, DONE/); assert.match(out[6].text, /main ticket/); assert.equal(f.writes.length, 0); assert.equal(done.length, 0);
  const u = make([], { kind: 'unclear', say: 'Which one?' }); assert.deepEqual(await u.o.plan('x'), { say: 'Which one?', steps: [] }); assert.equal(await make([], { kind: 'answer' }).o.plan('hi'), null);
  let n = 0; const j = make([]); j.jarvis.run = async () => { if (!n++) throw new Error('Failed to provide valid structured output'); return { structured_output: { kind: 'unclear', say: 'ok', steps: [] } }; }; assert.equal((await j.o.plan('x')).say, 'ok');
});

test('through the page: an OK is needed, works once, and only from this page', async () => {
  const dir = tmp(), claude = path.join(dir, 'claude'); fs.mkdirSync(path.join(claude, 'projects'), { recursive: true }); const { f, clickup } = make([]);
  const fake = path.join(dir, 'c.mjs'); fs.writeFileSync(fake, "process.stdin.resume().on('end',()=>console.log(JSON.stringify({type:'result',structured_output:{kind:'do',say:'Deleting.',steps:[{do:'delete_ticket',ticket:'T0'}]}})))");
  const app = createServer({ claudeDir: claude, dataDir: dir, token: 'a'.repeat(64), usage: { get: async () => ({}) }, clickup, jarvisOptions: { command: process.execPath, prefix: [fake] } });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r)); await app.start(); const at = `http://127.0.0.1:${app.server.address().port}`;
  const post = async (p, b, h) => { const r = await fetch(at + p, { method: 'POST', headers: { cookie: `claude_monitor=${'a'.repeat(64)}`, origin: at, 'content-type': 'application/json', ...h }, body: JSON.stringify(b) }); return { code: r.status, lines: (await r.text()).split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l)) }; };
  try {
    const a = await post('/api/jarvis', { text: 'delete website' }), id = a.lines[0].plan.wait; assert.ok(id); assert.equal(f.writes.length, 0);
    assert.equal((await post('/api/jarvis', { ok: id }, { origin: 'https://evil.example' })).code, 403); assert.equal(f.writes.length, 0);
    const b = await post('/api/jarvis', { ok: id }); assert.equal(b.lines[0].ok, true); assert.deepEqual(f.writes.map((w) => w.slice(0, 2)), [['DELETE', '/task/Website']]);
    assert.match((await post('/api/jarvis', { ok: id })).lines[0].error, /too old/); assert.equal(f.writes.length, 1);
    const c = (await post('/api/jarvis', { text: 'delete ann job' })).lines[0].plan.wait; await post('/api/jarvis/forget', { id: c }); assert.match((await post('/api/jarvis', { ok: c })).lines[0].error, /too old/); assert.equal(f.writes.length, 1);
  } finally { await app.stop(); }
});

test('Jarvis starts Claude on a ticket, in the folder that fits', async () => {
  const { o, done } = make([{ do: 'new_chat', ticket: 'T0', text: 'only the header' }, { do: 'new_chat', ticket: 'T2' }, { do: 'new_chat', ticket: 'T2', folder: 'P0' }]), p = await o.plan('start claude on website');
  assert.deepEqual(p.steps.map((s) => s.label), ['Start Claude on ticket "Website" in D:/app', 'new chat', 'Start Claude on ticket "Ann job" in D:/app']); assert.match(p.steps[1].error, /which folder/); await o.run(p);
  assert.deepEqual(done, [['ticket', { id: 'Website', project: 'D:/app', more: 'only the header' }], ['ticket', { id: 'Ann job', project: 'D:/app', more: '' }]]);
});
