import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createServer } from '../server.js';
import { Hook } from '../lib/hook.js';
import { cleanEnv } from '../lib/tasks.js';

const SID = '11111111-2222-3333-4444-555555555555';
const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-claude.mjs');
const dirs = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const until = async (f, what) => { for (let i = 0; i < 200; i++) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 20)); } throw new Error(`never happened: ${what}`); };

async function setup({ page = true, open = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cctl-')); dirs.push(dir);
  const claude = path.join(dir, 'claude'), work = path.join(dir, 'work');
  for (const d of [path.join(claude, 'projects', 'demo'), path.join(claude, 'sessions'), work]) fs.mkdirSync(d, { recursive: true });
  const file = path.join(claude, 'projects', 'demo', `${SID}.jsonl`);
  const row = (type, message) => fs.appendFileSync(file, `${JSON.stringify({ type, uuid: `u${Math.random()}`, timestamp: new Date().toISOString(), sessionId: SID, cwd: work, isSidechain: false, message })}\n`);
  row('user', { role: 'user', content: 'hello' });
  if (open) fs.writeFileSync(path.join(claude, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: SID, status: 'busy', cwd: work, statusUpdatedAt: Date.now() }));
  const app = createServer({ claudeDir: claude, dataDir: path.join(dir, 'data'), token: 'a'.repeat(64), hookKey: 'k'.repeat(64), pollMs: 30, usage: { get: async () => ({}) }, taskOptions: { command: process.execPath, prefix: [FAKE] } });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r)); await app.start();
  const { port } = app.server.address(), origin = `http://127.0.0.1:${port}`;
  const cookie = `claude_monitor=${'a'.repeat(64)}`;
  const call = (method, p, data, headers = {}) => new Promise((ok, no) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => { let b = ''; res.on('data', (c) => (b += c)).on('end', () => ok({ code: res.statusCode, body: b })).on('error', no); });
    r.on('error', no); r.end(data === undefined ? undefined : JSON.stringify(data));
  });
  const post = (p, data, extra) => call('POST', p, data, { cookie, origin, 'content-type': 'application/json', ...extra });
  const desk = async () => JSON.parse((await call('GET', '/api/desk', undefined, { cookie })).body);
  const ask = (data, headers) => call('POST', '/hook/permission', { session_id: SID, cwd: work, tool_name: 'Bash', tool_input: { command: 'npm test' }, ...data }, { authorization: `Bearer ${'k'.repeat(64)}`, ...headers });
  let stream;
  if (page) await new Promise((r) => { stream = http.get({ host: '127.0.0.1', port, path: '/api/events', headers: { cookie } }, (res) => res.once('data', r)); stream.on('error', () => {}); });
  return { app, claude, work, port, origin, cookie, call, post, desk, ask, row, stop: () => { stream?.destroy(); return app.stop(); } };
}

test('only this page can give orders', async () => {
  const x = await setup();
  try {
    const go = { project: x.work, text: 'hi' };
    for (const bad of [{ origin: 'https://evil.example' }, { origin: 'http://127.0.0.1:1' }, { cookie: 'claude_monitor=wrong' }, { 'content-type': 'text/plain' }, { 'sec-fetch-site': 'same-site' }]) assert.ok([401, 403].includes((await x.post('/api/task', go, bad)).code), JSON.stringify(bad));
    assert.equal((await x.call('POST', '/api/task', go, { cookie: x.cookie, 'content-type': 'application/json' })).code, 403);
    assert.equal((await x.post('/api/task', { ...go, project: 'C:\\Windows' })).code, 400);
    assert.equal((await x.post('/api/task', { ...go, text: '  ' })).code, 400);
    assert.equal((await x.post('/api/task', { text: 'hi', session: '../../x' })).code, 400);
    for (const p of ['/api/constructor', '/api/nothing']) assert.equal((await x.post(p, {})).code, 404);
    assert.equal(x.app.tasks.map.size, 0);
  } finally { await x.stop(); }
});

test('a chat from the page: ask, allow, more messages, stop, close', async () => {
  const x = await setup();
  try {
    const seen = []; const real = x.app.tasks.message; x.app.tasks.message = function (t, m) { seen.push(m); return real.call(this, t, m); };
    const { id } = JSON.parse((await x.post('/api/task', { project: x.work, text: '--resume "x" & calc' })).body);
    const a = (await until(async () => { const d = await x.desk(); return d.asks.length && d; }, 'ask')).asks[0];
    assert.equal(a.session, id); assert.equal(a.input, undefined); assert.equal(x.app.tasks.busy(id).on, true);
    const args = seen.find((m) => m.type === 'args').args;
    assert.equal(args[args.indexOf('--session-id') + 1], id); assert.equal(args[args.indexOf('--permission-mode') + 1], 'manual');
    assert.ok(!args.includes('--resume')); assert.equal(args.at(-1), '--name=--resume "x" & calc');
    const d = JSON.parse((await x.call('GET', `/api/ask?id=${a.id}`, undefined, { cookie: x.cookie })).body);
    assert.equal(d.input.new_string, '--resume "x" & calc'); assert.match(d.remember, /edit files in this chat/);
    assert.equal(JSON.parse((await x.post('/api/answer', { id: a.id, allow: true, remember: true })).body).ok, true);
    assert.equal(JSON.parse((await x.post('/api/answer', { id: a.id, allow: true })).body).ok, false);
    const told = await until(() => seen.find((m) => m.type === 'told'), 'answer arrives');
    assert.deepEqual(told.d.response.updatedPermissions, [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }]);
    await x.post('/api/task', { session: id, text: 'second' });
    const b = (await until(async () => { const y = await x.desk(); return y.asks.length && y; }, 'second ask')).asks[0];
    await x.post('/api/answer', { id: b.id, allow: 'yes', message: 'not now' });
    const no = await until(() => seen.filter((m) => m.type === 'told')[1], 'second answer');
    assert.deepEqual(no.d.response, { behavior: 'deny', message: 'The user said no: not now' });
    await x.post('/api/task', { session: id, text: 'third' });
    await until(async () => (await x.desk()).asks.length, 'third ask');
    await x.post('/api/stop', { id });
    await until(async () => !(await x.desk()).asks.length, 'stop clears it');
    assert.equal((await x.desk()).notes.length, 0); assert.ok(x.app.tasks.has(id)); await until(() => !x.app.tasks.busy(id).on, 'finished');
    await x.post('/api/close', { id });
    const old = x.app.tasks.map.get(id);
    fs.writeFileSync(path.join(x.claude, "projects", "demo", `${id}.jsonl`), `${JSON.stringify({ type: "user", uuid: "z", timestamp: new Date().toISOString(), sessionId: id, cwd: x.work, message: { role: "user", content: "hi" } })}\n`);
    await until(async () => JSON.parse((await x.call("GET", "/api/sessions", undefined, { cookie: x.cookie })).body).rows.some((s) => s.id === id), "saved");
    await x.post('/api/task', { session: id, text: 'again' }); // straight after closing
    await until(async () => (await x.desk()).asks.length, 'continued');
    assert.notEqual(x.app.tasks.map.get(id), old); assert.ok(old.child.exitCode !== null);
    await x.post('/api/close', { id });
    await until(() => !x.app.tasks.has(id), 'closed');
  } finally { await x.stop(); }
});

test('an open chat is copied, a closed one is continued, a crash is reported', async () => {
  for (const open of [true, false]) {
    const x = await setup({ open });
    try {
      let args; const real = x.app.tasks.message; x.app.tasks.message = function (t, m) { if (m.type === 'args') args = m.args; return real.call(this, t, m); };
      const r = JSON.parse((await x.post('/api/task', { session: SID, text: 'go on' })).body);
      await until(() => args, 'start');
      assert.equal(args[args.indexOf('--resume') + 1], SID); assert.equal(args.includes('--fork-session'), open); assert.equal(r.id !== SID, open);
      await x.post('/api/task', { project: x.work, text: 'crash' });
      const d = await until(async () => { const y = await x.desk(); return y.notes.length && y; }, 'note');
      assert.equal(d.notes[0].text, 'No conversation found');
    } finally { await x.stop(); }
  }
});

test('permission from another window: answered here, there, or not at all', async () => {
  const x = await setup({ open: true });
  try {
    assert.equal((await x.ask({}, { authorization: 'Bearer wrong' })).code, 403);
    assert.equal((await x.ask({}, { origin: x.origin })).code, 403);
    const one = async (data) => { const p = x.ask(data); const d = await until(async () => { const y = await x.desk(); return y.asks.length && y; }, 'ask'); return { p, a: d.asks[0], d }; };
    // here
    const h1 = await one({ permission_suggestions: [{ type: 'addRules', behavior: 'allow', destination: 'userSettings', rules: [{ toolName: 'Bash', ruleContent: 'npm test' }] }] });
    assert.equal(h1.d.active[0].state, 'needs-you');
    await x.post('/api/answer', { id: h1.a.id, allow: true, remember: true });
    const dec = JSON.parse((await h1.p).body).hookSpecificOutput.decision;
    assert.equal(dec.behavior, 'allow'); assert.equal(dec.updatedInput, undefined); assert.equal(dec.updatedPermissions[0].destination, 'session');
    // there: an equal step that finished earlier must not count
    const step = (id) => { x.row('assistant', { id: `m${id}`, model: 'm', usage: {}, content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'npm test' } }] }); };
    const done = (id) => x.row('user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] });
    step('t1'); done('t1'); step('t2');
    const h2 = await one({});
    x.row('user', { role: 'user', content: 'x' }); await new Promise((r) => setTimeout(r, 150));
    assert.equal((await x.desk()).asks.length, 1);
    done('t2');
    const r2 = await h2.p; assert.equal(r2.code, 200); assert.equal(r2.body, '');
    assert.equal((await x.desk()).asks.length, 0);
    // a question needs every answer
    const h3 = await one({ tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Colour?' }, { question: 'Size?' }] } });
    assert.equal((await x.post('/api/answer', { id: h3.a.id, allow: true, answers: { 'Colour?': 'Red' } })).code, 400);
    await x.post('/api/answer', { id: h3.a.id, allow: true, answers: { 'Colour?': 'Red', 'Size?': 'Big', extra: 'no' } });
    assert.deepEqual(JSON.parse((await h3.p).body).hookSpecificOutput.decision.updatedInput.answers, { 'Colour?': 'Red', 'Size?': 'Big' });
  } finally { await x.stop(); }
});

test('with no page open, Claude is not kept waiting', async () => {
  const x = await setup({ page: false });
  try { const t = Date.now(); const r = await x.ask({}); assert.equal(r.body, ''); assert.ok(Date.now() - t < 1000); } finally { await x.stop(); }
});

test('the hook switch touches only its own entry', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chook-')); dirs.push(dir);
  const file = path.join(dir, 'settings.json'), backup = path.join(dir, 'b.json');
  const mine = { model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'x' }] }], PermissionRequest: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'y' }] }] } };
  const text = JSON.stringify(mine, null, 2); fs.writeFileSync(file, text);
  const h = new Hook({ file, backup, port: 4830, key: 'k' });
  assert.equal(h.on(), false); assert.equal(h.set(true), true); h.set(true);
  const now = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(now.hooks.PermissionRequest.length, 2); assert.deepEqual(now.hooks.PermissionRequest[0], mine.hooks.PermissionRequest[0]);
  assert.equal(h.set(false), false); assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), mine);
  fs.writeFileSync(file, '{ broken'); assert.throws(() => h.set(true), /nothing was changed/); assert.equal(fs.readFileSync(file, 'utf8'), '{ broken');
  const none = new Hook({ file: path.join(dir, 'new.json'), backup, port: 1, key: 'k' });
  none.set(true); assert.equal(none.set(false), false); assert.deepEqual(JSON.parse(fs.readFileSync(none.file, 'utf8')), {});
});

test('a new chat does not inherit another chat', () => {
  const e = cleanEnv({ PATH: 'p', CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'x', CLAUDE_CODE_MESSAGING_TOKEN: 't', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CONFIG_DIR: 'c' });
  assert.deepEqual(e, { PATH: 'p', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CONFIG_DIR: 'c' });
});

test("Claude's own waiting mark shows as needing you", async () => {
  const x = await setup({ open: true });
  try {
    const f = path.join(x.claude, "sessions", `${process.pid}.json`); const j = JSON.parse(fs.readFileSync(f, "utf8"));
    fs.writeFileSync(f, JSON.stringify({ ...j, status: "waiting" }));
    assert.equal((await x.desk()).active[0].state, "needs-you");
  } finally { await x.stop(); }
});
