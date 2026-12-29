import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from '../server.js';
import { openDb } from '../lib/db.js';
import { Watch, spending } from '../lib/watch.js';
import { Bin, endProcess } from '../lib/control.js';
import { Reader, readFills } from '../lib/reader.js';

const SID = '11111111-2222-3333-4444-555555555555', FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-claude.mjs');
const MIN = 60_000, T = new Date(new Date().setHours(15, 0, 0, 0)).getTime();
const dirs = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ctok-')); dirs.push(d); return d; };
let n = 0;
function data() {
  const db = openDb(':memory:');
  db.prepare('INSERT INTO sessions(id,title,project) VALUES(?,?,?)').run(SID, 'Build it', 'd:\\X');
  const msg = (t, { sid = SID, agent = null, model = 'claude-opus-5-6', input = 0, out = 1000, read = 0, write = 0 } = {}) => db.prepare('INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?)').run(`m${n++}`, sid, agent, t, model, input, out, read, write);
  for (let d = 1; d <= 10; d++) for (let i = 0; i < 10; i++) msg(T - d * 86_400_000 + i * 10 * MIN, { sid: 'old' }); // a calm history
  return { db, msg };
}
const chat = (o = {}) => ({ id: SID, title: 'Build it', project: 'd:\\X', state: 'working', subs: [], ...o });
const kinds = (w) => w.map((x) => x.kind).sort();

test('shares: big models and writing weigh more, and subagents sit inside their chat', () => {
  const { db, msg } = data();
  msg(T, { out: 1000 }); msg(T, { agent: 'a1', out: 1000, model: 'claude-sonnet-5-6' }); msg(T, { sid: 'other', out: 0, read: 50_000 });
  const s = spending(db, T - MIN);
  assert.deepEqual(s.chats.map((c) => [c.id, c.use]), [[SID, 7500], ['other', 2500]]);
  assert.equal(s.chats[0].share, 0.75); assert.equal(s.chats[0].agents[0].share, 0.25);
});

test('normal work raises nothing; each kind of waste is named once', () => {
  const { db, msg } = data(); const recent = new Map(); const w = new Watch(db, recent);
  msg(T, { out: 800 }); assert.deepEqual(w.check([chat()], T), []);
  msg(T, { out: 15_000 }); assert.deepEqual(kinds(w.check([chat()], T)), ['fast']);
  assert.equal(w.check([chat()], T + MIN)[0].since, T); // the same warning, not a new one
  w.hide(`fast:${SID}`, T); assert.deepEqual(w.check([chat()], T + MIN), []);
  assert.deepEqual(new Watch(db).check([], T), []); // closed chats raise nothing

  const steps = (key, k = 6) => Array.from({ length: k }, (_, i) => ({ id: i, ts: T + i, agent: null, name: 'Bash', key: key ?? `k${i}` }));
  const w2 = new Watch(data().db, recent);
  recent.set(SID, steps(null)); assert.deepEqual(w2.check([chat()], T + MIN), []);
  recent.set(SID, steps('same', 5)); assert.deepEqual(w2.check([chat()], T + MIN), []);
  recent.set(SID, steps('same')); assert.deepEqual(kinds(w2.check([chat()], T + MIN)), ['loop']);
  assert.deepEqual(kinds(new Watch(data().db, recent).check([chat({ state: 'idle' })], T + MIN)), []);
  assert.deepEqual(kinds(new Watch(data().db).check([chat({ subs: Array(6).fill({ state: 'running' }) })], T)), ['many']);
});

test('failing steps, long work alone, long chats, and history sent again', () => {
  const { db, msg } = data();
  for (let i = 0; i < 10; i++) db.prepare('INSERT INTO tools(id,session_id,name,ts,end_ts,error) VALUES(?,?,?,?,?,?)').run(`t${i}`, SID, 'Bash', T - MIN, T - MIN + i, i < 7 ? 1 : 0);
  db.prepare('INSERT INTO events VALUES(?,?,?,?)').run('p', SID, T - 130 * MIN, 'prompt');
  msg(T - MIN, { out: 10 }); assert.deepEqual(kinds(new Watch(db).check([chat()], T)), ['alone', 'errors']);
  const b = data(); b.msg(T - 30 * MIN, { out: 1, read: 320_000 });
  const [tip] = new Watch(b.db).check([chat({ state: 'idle' })], T); assert.equal(tip.kind, 'long'); assert.equal(tip.level, 'tip'); assert.match(tip.text, /320K/);
  const c = data(); for (let i = 0; i < 3; i++) c.msg(T - (40 - i) * MIN, { out: 1, write: 120_000 });
  assert.equal(new Watch(c.db).check([chat({ state: 'idle' })], T).find((x) => x.kind === 'resend').level, 'alert');
});

test('limits: warns when the pace empties one before it resets', () => {
  const check = (from, to, resets) => { const w = new Watch(data().db); w.sample([{ name: '5-hour limit', used: from, left: 100 - from, resetsAt: T + resets }], T - 20 * MIN); w.sample([{ name: '5-hour limit', used: to, left: 100 - to, resetsAt: T + resets }], T); return kinds(w.check([], T)); };
  assert.deepEqual(check(40, 60, 180 * MIN), ['limit']); assert.deepEqual(check(40, 60, 20 * MIN), []); assert.deepEqual(check(58, 60, 180 * MIN), []); assert.deepEqual(check(92, 92, 180 * MIN), ['limit']);
});

test('repeated steps are noticed from the files, without keeping what they said', async () => {
  const dir = tmp(), db = openDb(':memory:'); fs.mkdirSync(path.join(dir, 'p'));
  const use = (i, cmd) => JSON.stringify({ type: 'assistant', uuid: `u${i}`, timestamp: new Date().toISOString(), sessionId: SID, message: { id: `r${i}`, model: 'claude-opus-5-6', usage: { output_tokens: 1 }, content: [{ type: 'tool_use', id: `x${i}`, name: 'Bash', input: { command: cmd } }] } });
  fs.writeFileSync(path.join(dir, 'p', `${SID}.jsonl`), [1, 2, 3, 4, 5, 6].map((i) => use(i, 'SECRET-CMD')).join('\n') + '\n');
  const r = new Reader(db, dir); await r.scan();
  assert.deepEqual(kinds(new Watch(db, r.recent).check([chat()])), ['loop']); assert.ok(!JSON.stringify([...r.recent]).includes('SECRET'));
});

test('what fills a chat: biggest first, only since it was shortened', async () => {
  const dir = tmp(); fs.mkdirSync(path.join(dir, 'p'));
  const row = (type, content, x) => JSON.stringify({ type, uuid: `f${n++}`, sessionId: SID, message: { content }, ...x });
  const step = (id, file, size) => [row('assistant', [{ type: 'tool_use', id, name: 'Read', input: { file_path: `d:\\a\\${file}` } }]), row('user', [{ type: 'tool_result', tool_use_id: id, content: 'x'.repeat(size) }])];
  fs.writeFileSync(path.join(dir, 'p', `${SID}.jsonl`), [...step('0', 'old.js', 90_000), JSON.stringify({ type: 'system', subtype: 'compact_boundary' }), ...step('1', 'big.js', 40_000), ...step('2', 'big.js', 40_000), ...step('3', 'small.js', 400), row('user', 'hello')].join('\n') + '\n');
  const f = await readFills(dir, SID);
  assert.deepEqual([f.rows[0].label, f.rows[0].tokens, f.rows[0].times], ['big.js', 20_000, 2]); assert.ok(!f.rows.some((r) => r.label === 'old.js')); assert.equal(await readFills(dir, SID.replace('1', '2')), null);
});

test('remove moves the chat out and restore puts every part back', async () => {
  const dir = tmp(), p = path.join(dir, 'projects', 'demo'); fs.mkdirSync(path.join(p, SID, 'subagents'), { recursive: true });
  const f = path.join(p, `${SID}.jsonl`), a = path.join(p, SID, 'subagents', 'agent-a1.jsonl'); fs.writeFileSync(f, 'main'); fs.writeFileSync(a, 'agent');
  const other = path.join(p, 'aaaaaaaa-2222-3333-4444-555555555555.jsonl'); fs.writeFileSync(other, 'other');
  const b = new Bin(dir);
  await b.remove(SID, { title: 'T', project: 'd:\\X' });
  assert.deepEqual([fs.existsSync(f), fs.existsSync(path.join(p, SID)), fs.existsSync(other)], [false, false, true]); assert.equal(b.list()[0].title, 'T');
  await assert.rejects(b.remove('../../x', {})); await assert.rejects(b.restore('..')); await assert.rejects(b.remove(SID, {}));
  fs.writeFileSync(f, 'new'); await assert.rejects(b.restore(SID), /already/); assert.equal(fs.readFileSync(f, 'utf8'), 'new'); fs.rmSync(f);
  await b.restore(SID);
  assert.equal(fs.readFileSync(f, 'utf8'), 'main'); assert.equal(fs.readFileSync(a, 'utf8'), 'agent'); assert.equal(b.list().length, 0); assert.ok(!fs.existsSync(path.join(dir, 'removed-by-claude-monitor', SID)));
});

test('ending a program needs the exact start time', { skip: process.platform !== 'win32' }, async () => {
  const c = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' }); const over = new Promise((r) => c.once('exit', r));
  try {
    const start = execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${c.pid}).StartTime.ToFileTimeUtc()`]).toString().trim();
    await assert.rejects(endProcess({ pid: c.pid, start: String(BigInt(start) + 1n) })); assert.equal(c.exitCode, null);
    await assert.rejects(endProcess({ pid: c.pid, start: undefined })); await assert.rejects(endProcess({ pid: c.pid, start: '1; calc' }));
    await endProcess({ pid: c.pid, start }); await over; await endProcess({ pid: c.pid, start });
  } finally { c.kill(); }
});

test('the page can end, remove and restore chats, and stop one subagent', async () => {
  const dir = tmp(), claude = path.join(dir, 'claude'), work = path.join(dir, 'work'); for (const d of ['projects/demo', 'sessions']) fs.mkdirSync(path.join(claude, d), { recursive: true }); fs.mkdirSync(work);
  const file = path.join(claude, 'projects', 'demo', `${SID}.jsonl`), status = path.join(claude, 'sessions', `${process.pid}.json`);
  fs.writeFileSync(file, `${JSON.stringify({ type: 'user', uuid: 'u1', timestamp: new Date().toISOString(), sessionId: SID, cwd: work, message: { role: 'user', content: 'hi' } })}\n`);
  fs.writeFileSync(status, JSON.stringify({ pid: process.pid, procStart: '123456789012345678', sessionId: SID, status: 'busy', cwd: work, statusUpdatedAt: Date.now() }));
  const ended = [];
  const app = createServer({ claudeDir: claude, dataDir: path.join(dir, 'data'), token: 'a'.repeat(64), pollMs: 30, usage: { get: async () => ({}) }, endChat: async (l) => { ended.push([l.pid, l.start]); fs.rmSync(status); }, taskOptions: { command: process.execPath, prefix: [FAKE] } });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r)); await app.start();
  const o = `http://127.0.0.1:${app.server.address().port}`, headers = { cookie: `claude_monitor=${'a'.repeat(64)}`, origin: o, 'content-type': 'application/json' };
  const post = async (p, b) => { const r = await fetch(o + p, { method: 'POST', headers, body: JSON.stringify(b) }); return [r.status, await r.text()]; }, get = async (p) => (await fetch(o + p, { headers })).json();
  try {
    assert.equal((await get('/api/tokens')).rows[0].open, true); assert.equal((await post('/api/agent/stop', { id: SID, agent: 'a1' }))[0], 409);
    for (const p of ['/api/end', '/api/remove', '/api/restore']) assert.ok((await post(p, { id: '../x' }))[0] >= 400);
    assert.equal((await post('/api/remove', { id: SID }))[0], 200); assert.deepEqual(ended, [[process.pid, '123456789012345678']]);
    assert.equal((await get('/api/sessions')).rows.length, 0); assert.ok(!fs.existsSync(file)); assert.equal((await get('/api/tokens')).removed[0].id, SID); assert.equal((await post('/api/task', { session: SID, text: 'x' }))[0], 409);
    assert.equal((await post('/api/restore', { id: SID }))[0], 200); assert.equal((await get('/api/sessions')).rows.length, 1);
    const id = app.tasks.start({ project: work, text: 'go' });
    assert.equal((await post('/api/agent/stop', { id, agent: 'a1' }))[0], 200); assert.equal((await post('/api/agent/stop', { id, agent: 'a2' }))[0], 409);
    assert.equal((await post('/api/end', { id }))[0], 200); assert.equal(app.tasks.has(id), false);
  } finally { await app.stop(); }
});

test('runs in the background, starts only once, and turns off from the page only', async () => {
  const dir = tmp(), server = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server.js'), port = 20_000 + Math.floor(Math.random() * 20_000);
  const env = { ...process.env, PORT: String(port), MONITOR_DATA: path.join(dir, 'data'), CLAUDE_CONFIG_DIR: path.join(dir, 'claude') };
  const start = () => execFileSync(process.execPath, [server, '--background'], { env, timeout: 25_000 });
  const o = `http://127.0.0.1:${port}`, log = () => fs.readFileSync(path.join(dir, 'data', 'log.txt'), 'utf8');
  start(); start();
  const headers = { origin: o, 'content-type': 'application/json', cookie: `claude_monitor=${fs.readFileSync(path.join(dir, 'data', 'token'), 'utf8').trim()}` };
  const quit = (h) => fetch(`${o}/api/quit`, { method: 'POST', headers: { ...headers, ...h }, body: '{}' });
  try { assert.equal(log().match(/Started/g).length, 1); assert.equal((await quit({ cookie: '' })).status, 401); assert.equal((await quit({ origin: 'https://evil.example' })).status, 403); } finally { assert.equal((await quit()).status, 200); }
  for (let i = 0; i < 50; i++) { await new Promise((r) => setTimeout(r, 100)); if (!await fetch(o).then(() => true, () => false)) break; }
  await assert.rejects(fetch(o)); assert.match(log(), /Turned off from the page/);
});
