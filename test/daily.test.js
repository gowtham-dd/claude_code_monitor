import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../server.js';
import { openDb } from '../lib/db.js';
import { ClickUp } from '../lib/clickup.js';
import { Evening, daysBack, isoOf, within } from '../lib/evening.js';
import { Search, wordsOf, hideKeys } from '../lib/search.js';
import { Shelf } from '../lib/shelf.js';
import { pretend } from './fake-clickup.mjs';

const dirs = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 })));
const dir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'day-')); dirs.push(d); return d; };
const A = '11111111-2222-3333-4444-555555555555', B = '21111111-2222-3333-4444-555555555555';
const row = (id, n, type, text, cwd) => `${JSON.stringify({ type, uuid: `${id}${n}`, timestamp: new Date(1e12 + n * 1000).toISOString(), sessionId: id, cwd, isSidechain: false, message: type === 'user' ? { role: type, content: text } : { role: type, id: `m${id}${n}`, model: 'claude-opus-5-6', usage: { output_tokens: 5 }, content: [{ type: 'text', text }] } })}\n`;

/** An evening helper with a clock that can be moved. */
function make(start, o = {}) {
  let now = new Date(start).getTime(); const did = [], work = { '2026-03-02': 1, '2026-03-03': 1, '2026-03-04': 1, ...o.work }, dataDir = o.dataDir ?? dir(), sent = new Set();
  const e = new Evening({ dataDir, clock: () => now, last: (iso) => (work[iso] ? new Date(`${iso}T18:00`).getTime() : 0), sent: (iso) => (sent.has(iso) ? [1] : []), toast: (t, x) => did.push(`toast ${t}: ${x}`),
    write: async (iso) => { did.push(`write ${iso}`); if (o.fail?.()) throw new Error('No internet'); e.put(iso, { summary: { at: now, work: [] }, tickets: null }); },
    draft: async (iso) => { did.push(`draft ${iso}`); if (o.noClickup) throw new Error('No key'); e.put(iso, { tickets: [{ key: 'a' }, { key: 'b' }] }); } });
  return { e, did, sent, dataDir, at: (t) => { now = new Date(t).getTime(); } };
}

test('the evening draft is made once, after the set time, and only prepares', async () => {
  const x = make('2026-03-03T20:59');
  await x.e.step(); assert.deepEqual(x.did, []);
  x.at('2026-03-03T21:00'); await Promise.all([x.e.step(), x.e.step()]); await x.e.step();
  assert.deepEqual(x.did, ['write 2026-03-03', 'draft 2026-03-03', 'toast Your daily summary is ready: 2 tickets are prepared. Nothing goes to ClickUp until you press Update.']);
  assert.deepEqual(x.e.waiting(), { day: '2026-03-03', state: 'ready', tickets: 2 }); x.e.look('2026-03-03'); assert.equal(x.e.waiting(), null);
  const again = make('2026-03-03T22:00', { dataDir: x.dataDir }); await again.e.step(); assert.deepEqual(again.did, []); // also after a restart
});

test('a day missed because the PC was off is written at the next start, but never one from before', async () => {
  const x = make('2026-03-03T10:00', { work: { '2026-03-04': 0, '2026-03-05': 0 } });
  await x.e.step(); assert.deepEqual(x.did, []); // the 2nd was before this was installed
  x.at('2026-03-06T09:00'); await x.e.step(); assert.equal(x.did[0], 'write 2026-03-03'); const n = x.did.length; await x.e.step(); assert.equal(x.did.length, n);
});

test('it tries three times, then says so; uploaded days, quiet days and "off" are left alone', async () => {
  let bad = true; const x = make('2026-03-03T21:00', { fail: () => bad });
  await x.e.step(); await x.e.step(); assert.equal(x.did.length, 1);
  x.at('2026-03-03T21:11'); await x.e.step(); x.at('2026-03-03T21:22'); await x.e.step();
  assert.match(x.did.at(-1), /could not be written/); assert.equal(x.e.waiting().state, 'failed'); x.at('2026-03-03T23:00'); await x.e.step(); assert.equal(x.did.length, 4);
  const up = make('2026-03-03T21:00'); up.sent.add('2026-03-03'); await up.e.step(); assert.deepEqual(up.did, []);
  const quiet = make('2026-03-07T21:00'); await quiet.e.step(); assert.deepEqual(quiet.did, []);
  const off = make('2026-03-03T21:00'); off.e.set({ on: false }); await off.e.step(); assert.deepEqual(off.did, []);
  off.at('2026-03-04T08:00'); off.e.set({ on: true }); await off.e.step(); assert.deepEqual(off.did, []); assert.throws(() => off.e.set({ at: '25:00' }));
  const lone = make('2026-03-03T21:00', { noClickup: true }); await lone.e.step(); assert.match(lone.did.at(-1), /is ready: Open/); assert.equal(lone.e.day('2026-03-03').ticketError, 'No key');
});

test('the plan is due once a day, from 5 in the morning', () => {
  const x = make('2026-03-03T04:00'); assert.equal(x.e.planDue(), false); x.at('2026-03-03T08:00'); assert.equal(x.e.planDue(), true);
  assert.equal(x.e.openOnce(), true); assert.equal(x.e.openOnce(), false); x.e.planSeen(); assert.equal(x.e.planDue(), false); x.at('2026-03-04T08:00'); assert.equal(x.e.planDue(), true);
  x.e.set({ morning: false }); assert.equal(x.e.planDue(), false);
  const now = new Date('2026-03-03T08:00').getTime();
  assert.deepEqual(['today', 'yesterday', '2026-03-03', '2026-03-01', '2026-03-04', '2025-01-01', 'x', 5].map((d) => daysBack(d, now)), [0, 1, 0, 2, null, null, null, null]);
});

test('search finds chats by their messages, best first, and hides keys', async () => {
  assert.deepEqual(wordsOf('where did we fix the Zoho API?'), ['fix', 'zoho', 'api']);
  const root = dir(), file = path.join(root, 'p', `${A}.jsonl`); fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, row(A, 1, 'user', 'The Zoho API gives an error', 'x') + row(A, 2, 'assistant', `Fixed the Zoho API login. The key is ${'pk'}_12345678901234567890.`, 'x'));
  fs.writeFileSync(path.join(root, 'p', `${B}.jsonl`), row(B, 1, 'user', 'Make the login page blue', 'x'));
  let now = 0; const s = new Search(root, { clock: () => now }), chats = [{ id: A, title: 'Books' }, { id: B, title: 'Page' }];
  const hit = await s.find('where did we fix the zoho api', chats);
  assert.equal(hit.length, 1); assert.equal(hit[0].id, A); assert.equal(hit[0].you, false); assert.match(hit[0].text, /\[key hidden\]/); assert.ok(!hit[0].text.includes('123456'));
  assert.deepEqual((await s.find('login', chats)).map((x) => x.id).sort(), [A, B]); assert.equal((await s.find('purple', chats)).length, 0); assert.equal((await s.find('page', chats))[0].id, B);
  fs.appendFileSync(file, row(A, 3, 'user', 'now purple please', 'x')); assert.equal((await s.find('purple', chats))[0].id, A); // new messages are found too
  now = 16 * 60_000; s.tidy(); assert.equal(s.files.size, 0); assert.equal(hideKeys('sk-ant-abcdefghijklmnopqrs ok'), '[key hidden] ok');
});

test('a chat opened in a folder of projects is sorted into the right one', async () => {
  const work = path.join(dir(), 'Work'), root = dir(); for (const p of ['Shop', 'Site']) { fs.mkdirSync(path.join(work, p), { recursive: true }); fs.writeFileSync(path.join(work, p, 'package.json'), '{}'); }
  const about = (p, n) => Array.from({ length: n }, () => path.join(work, p, 'a.js')).join(' ');
  fs.writeFileSync(path.join(root, `${A}.jsonl`), row(A, 1, 'user', about('Shop', 20) + about('Site', 3), work)); fs.writeFileSync(path.join(root, `${B}.jsonl`), row(B, 1, 'user', about('Shop', 11) + about('Site', 11), work));
  const s = new Search(root); await s.load([{ id: A, project: work }, { id: B, project: work }]);
  assert.equal(s.places().get(A), path.join(work, 'Shop')); assert.equal(s.places().get(B), work); // unclear stays where it is
});

test('pins, finished chats, names and groups are kept, and a used chat comes back', () => {
  const d = dir(), db = openDb(':memory:'); let now = 100; const add = (x) => x.prepare('INSERT INTO sessions(id,project,title,title_rank,last_ts) VALUES(?,?,?,1,50)').run(A, 'C:\\w', 'Old');
  add(db); const s = new Shelf(db, d, () => now), title = (x = db) => x.prepare('SELECT title FROM sessions WHERE id=?').get(A).title, chat = { id: A, project: 'C:\\w', last_ts: 50 };
  s.mark(A, { pin: true, name: ' My  name ', place: 'Clients' }); assert.equal(title(), 'My name'); assert.deepEqual([s.view(chat).pin, s.view(chat).place, s.view(chat).done], [100, 'Clients', false]);
  s.mark(A, { done: true }); assert.deepEqual([s.view(chat).done, s.view(chat).pin], [true, 0]); assert.equal(s.view({ ...chat, last_ts: 200 }).done, false);
  const db2 = openDb(':memory:'); add(db2); const again = new Shelf(db2, d); assert.equal(title(db2), 'My name'); // the database was made again
  again.mark(A, { name: '', place: '', done: false }); assert.equal(title(db2), 'Old'); assert.equal(again.view(chat).place, 'C:\\w'); db.close(); db2.close();
});

test('over the web: summary and tickets survive a restart, and another website cannot change anything', async () => {
  const d = dir(), claudeDir = path.join(d, 'c'), dataDir = path.join(d, 'data'), work = path.join(d, 'Shop'); for (const x of [path.join(claudeDir, 'projects', 'p'), dataDir, work]) fs.mkdirSync(x, { recursive: true });
  const line = (type, t, content) => `${JSON.stringify({ type, uuid: `${type}${t}`, timestamp: new Date(t).toISOString(), sessionId: A, cwd: work, message: { role: type, id: `m${t}`, model: 'm', usage: { output_tokens: 5 }, content } })}\n`, yesterday = Date.now() - 86_400_000;
  fs.writeFileSync(path.join(claudeDir, 'projects', 'p', `${A}.jsonl`), line('user', yesterday, 'Fix the cart') + line('assistant', yesterday + 1, [{ type: 'text', text: 'The cart works' }]));
  fs.writeFileSync(path.join(dataDir, 'clickup-key'), 'k'); const f = pretend([{ id: 'a', name: 'T', list: { id: 'l1', name: 'Backend' }, folder: { name: 'App' }, space: { id: 's1' }, status: { status: 'todo', type: 'open' }, assignees: [{ id: 7, username: 'Me' }], tags: [] }]);
  const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-jarvis.mjs'), shown = [];
  const run = async (go) => {
    const app = createServer({ claudeDir, dataDir, token: 'a'.repeat(64), usage: { get: async () => ({}) }, jarvisOptions: { command: process.execPath, prefix: [FAKE] }, clickup: new ClickUp({ dataDir, fetcher: f.fetcher }), toast: (...a) => shown.push(a) });
    await new Promise((r) => app.server.listen(0, '127.0.0.1', r)); await app.start(); const o = `http://127.0.0.1:${app.server.address().port}`, cookie = `claude_monitor=${'a'.repeat(64)}`;
    const get = async (p) => (await fetch(o + p, { headers: { cookie } })).json(), post = async (p, b, h = {}) => { const r = await fetch(o + p, { method: 'POST', headers: { cookie, origin: o, 'content-type': 'application/json', ...h }, body: JSON.stringify(b) }); return [r.status, await r.json().catch(() => null)]; };
    try { await go({ get, post, app }); } finally { await app.stop(); }
  };
  const iso = isoOf(yesterday);
  await run(async ({ get, post, app }) => {
    const p = await get('/api/plan'); assert.equal(p.day, iso); assert.equal(p.summary, null); assert.equal(p.chats.length, 1);
    assert.equal((await post('/api/summary', { day: '1999-01-01' }))[0], 400); assert.equal((await post('/api/plan/settings', { at: '9' }))[0], 400); assert.equal((await post('/api/plan/settings', { at: '18:30' }))[1].at, '18:30');
    for (const u of ['/api/chats/mark', '/api/plan/settings', '/api/plan/seen']) assert.equal((await post(u, { id: A, done: true, on: false }, { origin: 'https://evil.example' }))[0], 403);
    app.evening.data.since = iso; await app.evening.step(); assert.equal(shown.length, 1); assert.equal((await get('/api/desk')).evening.waiting.day, iso); assert.equal(f.writes.length, 0); // nothing was uploaded
    assert.equal((await post('/api/chats/mark', { id: A, name: 'Cart' }))[0], 200); assert.equal((await post('/api/chats/mark', { id: B, pin: true }))[0], 404);
    assert.equal((await get('/api/sessions')).rows[0].title, 'Cart'); assert.equal((await get('/api/search?q=cart%20works'))[0].id, A);
  });
  await run(async ({ get, post }) => {
    const s = (await post('/api/summary', { day: iso }))[1]; assert.equal(s.headline, 'Good day'); assert.equal((await get('/api/plan')).summary.headline, 'Good day'); assert.equal((await get('/api/desk')).evening.waiting, null);
    assert.equal((await post('/api/summary', { day: 'today' }))[1].none, true); assert.equal((await get('/api/sessions')).rows[0].title, 'Cart');
  });
  assert.equal(f.writes.length, 0);
});

test('only chats in the work folder count, never personal ones or the ones about this monitor', async () => {
  assert.deepEqual([['C:\\Work', 'c:\\work\\Shop'], ['C:\\Work', 'C:\\Work'], ['C:\\Work', 'C:\\Workshop'], ['C:\\Work', 'D:\\x'], ['C:\\Work', null]].map(([a, b]) => within(a, b)), [true, true, false, false, false]);
  const d = dir(), claudeDir = path.join(d, 'c'), dataDir = path.join(d, 'data'), work = path.join(d, 'Work'), own = path.join(work, 'monitor'), at = Date.now(), ids = [A, B, '31111111-2222-3333-4444-555555555555'];
  for (const x of [path.join(claudeDir, 'projects', 'p'), dataDir, own, path.join(work, 'Shop'), path.join(d, 'Hobby')]) fs.mkdirSync(x, { recursive: true });
  [[path.join(work, 'Shop'), 'paid work'], [path.join(d, 'Hobby'), 'my hobby'], [own, 'the screen']].forEach(([cwd, text], i) => fs.writeFileSync(path.join(claudeDir, 'projects', 'p', `${ids[i]}.jsonl`), ['user', 'assistant'].map((type, n) => `${JSON.stringify({ type, uuid: `${i}${n}`, timestamp: new Date(at + n).toISOString(), sessionId: ids[i], cwd, message: { role: type, id: `m${i}`, model: 'm', usage: { output_tokens: 5 }, content: [{ type: 'text', text }] } })}\n`).join('')));
  const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-jarvis.mjs'), app = createServer({ claudeDir, dataDir, ownDir: own, token: 'a'.repeat(64), usage: { get: async () => ({}) }, jarvisOptions: { command: process.execPath, prefix: [FAKE] } }); let notes = null;
  const run = app.jarvis.run; app.jarvis.run = function (o) { notes = o.prompt; return run.call(this, o); };
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r)); await app.start(); const o = `http://127.0.0.1:${app.server.address().port}`;
  const post = async (p, b) => { const r = await fetch(o + p, { method: 'POST', headers: { cookie: `claude_monitor=${'a'.repeat(64)}`, origin: o, 'content-type': 'application/json' }, body: JSON.stringify(b) }); return [r.status, await r.json().catch(() => null)]; };
  try {
    assert.equal((await post('/api/plan/settings', { folder: 'nowhere' }))[0], 400); assert.equal((await post('/api/plan/settings', { folder: work }))[1].folder, work);
    await post('/api/summary', { day: 'today', make: true }); assert.match(notes, /paid work/); assert.doesNotMatch(notes, /my hobby|the screen/);
    notes = null; await post('/api/plan/settings', { folder: path.join(d, 'Hobby') }); fs.rmSync(path.join(work, 'x'), { force: true }); await post('/api/summary', { day: 'today', make: true }); assert.match(notes, /my hobby/); assert.doesNotMatch(notes, /paid work/);
  } finally { await app.stop(); }
});
