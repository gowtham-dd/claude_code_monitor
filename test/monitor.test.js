import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createServer } from '../server.js';
import { openDb } from '../lib/db.js';
import { Reader, readLabels, readLive, labelFor } from '../lib/reader.js';
import { Usage } from '../lib/usage.js';
import { Feed } from '../lib/feed.js';
import * as q from '../lib/queries.js';

const SID = '11111111-2222-3333-4444-555555555555';
const SECRET = 'TOPSECRET-prompt-text';
const T0 = Date.now() - 600_000;
const iso = (s) => new Date(T0 + s * 1000).toISOString();
const row = (type, s, extra) => ({ type, uuid: `u${type}${s}${Math.random()}`, timestamp: iso(s), sessionId: SID, cwd: 'd:\\Work\\Demo', gitBranch: 'main', version: '1', isSidechain: false, ...extra });
const prompt = (s, text = SECRET) => row('user', s, { origin: { kind: 'human' }, message: { role: 'user', content: [{ type: 'text', text }] } });
const usage = { input_tokens: 10, output_tokens: 100, cache_read_input_tokens: 1000, cache_creation_input_tokens: 500, cache_creation: { ephemeral_1h_input_tokens: 500, ephemeral_5m_input_tokens: 0 }, speed: 'standard' };
const reply = (s, id, content, extra) => row('assistant', s, { message: { id, model: 'claude-opus-5-6', usage, content: [content] }, ...extra });
const tool = (id, name = 'Bash', input = { command: `echo ${SECRET}`, description: 'Say hello' }) => ({ type: 'tool_use', id, name, input });
const result = (s, id, is_error = false) => row('user', s, { message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: SECRET, is_error }] } });
const text = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';

const dirs = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
function home() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmon-')); dirs.push(dir);
  const proj = path.join(dir, 'claude', 'projects', 'demo'); fs.mkdirSync(proj, { recursive: true });
  fs.mkdirSync(path.join(dir, 'claude', 'sessions'));
  return { dir, claude: path.join(dir, 'claude'), root: path.join(dir, 'claude', 'projects'), file: path.join(proj, `${SID}.jsonl`), proj };
}

test('a reply split over rows counts once, also when read in pieces', async () => {
  const x = home(); const db = openDb(':memory:'); const r = new Reader(db, x.root);
  const all = text([prompt(0), reply(1, 'm1', { type: 'text', text: SECRET }), reply(2, 'm1', tool('t1')), result(5, 't1', true), reply(6, 'm2', { type: 'text', text: 'é✓' })]);
  const buf = Buffer.from(all);
  for (let cut = 0; cut < buf.length; cut += 97) { fs.writeFileSync(x.file, buf.subarray(0, cut)); await r.scan(); }
  fs.writeFileSync(x.file, buf); await r.scan();
  assert.equal(await r.scan(), false);
  const s = q.session(db, SID);
  assert.equal(s.written, 200); assert.equal(s.peak_context, 1510);
  assert.equal(s.turns.length, 1); assert.equal(s.turns[0].n, 1);
  assert.equal(s.errors, 1); assert.equal(s.turns[0].steps[0].ms, 3000);
  assert.deepEqual(q.issues(db), []);
  fs.writeFileSync(x.file, text([prompt(0), reply(1, 'm1', { type: 'text', text: 'x' })])); await r.scan();
  assert.equal(q.session(db, SID).written, 200, 'rewritten file must not double count');
  db.close();
});

test('nothing from the conversation is stored', async () => {
  const x = home(); const file = path.join(x.dir, 'm.db'); const db = openDb(file); const r = new Reader(db, x.root);
  fs.writeFileSync(x.file, text([prompt(0), { type: 'last-prompt', lastPrompt: SECRET, sessionId: SID }, reply(1, 'm1', tool('t1')), result(2, 't1'), { type: 'ai-title', aiTitle: 'Demo title', sessionId: SID }]));
  await r.scan();
  assert.equal(q.session(db, SID).title, 'Demo title');
  assert.equal((await readLabels(x.root, SID)).t1, 'Say hello');
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.close();
  assert.deepEqual(await readLabels(x.root, SID), { t1: 'Say hello' }, 'second read uses the cache');
  const raw = fs.readFileSync(file);
  assert.ok(!raw.includes('TOPSECRET')); assert.ok(!raw.includes('Say hello'));
  assert.equal(labelFor({ command: SECRET }), '');
});

test('bad and unknown records are reported, not fatal', async () => {
  const x = home(); const db = openDb(':memory:');
  fs.writeFileSync(x.file, `{broken\n${text([{ type: 'brand-new', sessionId: SID }, row('assistant', 1, { message: { id: 'z' } }), prompt(2)])}`);
  await new Reader(db, x.root).scan();
  assert.deepEqual(q.issues(db).map((i) => i.kind).sort(), ['new record type: brand-new', 'reply without usage data', 'unreadable line']);
  assert.equal(q.session(db, SID).turns.length, 1); db.close();
});

test('live states, subagents and grouping', async () => {
  const x = home(); const db = openDb(':memory:'); const r = new Reader(db, x.root);
  const sub = path.join(x.proj, SID, 'subagents'); fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(x.file, text([prompt(0), reply(1, 'm1', tool('a1', 'Agent', { description: 'Look around', prompt: SECRET })), prompt(500, '<task-notification>done')]));
  fs.writeFileSync(path.join(sub, 'agent-x9.jsonl'), text([reply(590, 's1', tool('t9'), { isSidechain: true, agentId: 'x9' })]));
  fs.writeFileSync(path.join(sub, 'agent-x9.meta.json'), JSON.stringify({ agentType: 'Explore', description: 'Look around', toolUseId: 'a1' }));
  await r.scan();
  const live = (status) => q.now(db, [{ id: SID, status, since: T0 }], r.labels).active[0];
  let n = live('busy');
  assert.equal(n.state, 'working'); assert.equal(n.steps.length, 2); assert.equal(n.steps[0].label, 'Look around');
  assert.deepEqual(n.subs.map((s) => [s.type, s.state]), [['Explore', 'running']]);
  assert.equal(live('idle').state, 'idle'); assert.equal(live('something-new').state, 'other');
  assert.equal(q.now(db, [{ id: SID, status: 'busy', since: T0 }], r.labels, Date.now() + 20 * 60_000).active[0].state, 'quiet');
  fs.appendFileSync(x.file, text([reply(595, 'm3', tool('ask', 'AskUserQuestion', {}))])); await r.scan();
  assert.equal(live('busy').state, 'needs-you');
  assert.equal(q.session(db, SID).turns.length, 1, 'notifications are not your messages');
  assert.equal(q.session(db, SID).agents[0].tools, 1);
  fs.writeFileSync(path.join(sub, 'agent-x9.meta.json'), JSON.stringify({ agentType: 'Explore', description: 'Look around', toolUseId: 'a1', finished: true }));
  fs.utimesSync(path.join(sub, 'agent-x9.meta.json'), new Date(), new Date(Date.now() + 5000));
  await r.scan(); assert.equal(live('busy').subs[0].state, 'done');
  const c = q.activity(db, { days: 0 }); assert.equal(c.total.replies, 3); assert.equal(c.projects[0].project, 'd:\\Work\\Demo');
  assert.equal(q.activity(db, { days: 30, project: 'D:\\WORK\\demo' }).total.replies, 3);
  assert.equal(q.activity(db, { days: 30, project: 'nope' }).total.replies, 0); db.close();
});

test('live files: skips dead programs and key files', () => {
  const x = home(); const d = path.join(x.claude, 'sessions');
  fs.writeFileSync(path.join(d, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: SID, status: 'busy' }));
  fs.writeFileSync(path.join(d, '999999999.json'), JSON.stringify({ pid: 999999999, sessionId: 'dead', status: 'busy' }));
  fs.writeFileSync(path.join(d, '1.abc.key'), 'secret');
  assert.deepEqual(readLive(x.claude).map((l) => l.id), [SID]);
});

test('live files: our own limits check is not shown as a session', () => {
  const x = home(); const own = path.join(x.dir, 'data');
  const put = (cwd) => fs.writeFileSync(path.join(x.claude, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: SID, status: 'busy', cwd }));
  put(own); assert.equal(readLive(x.claude, own).length, 0);
  put(x.dir); assert.equal(readLive(x.claude, own).length, 1);
});

test('tables in a reply read as plain lines', async () => {
  const x = home();
  fs.writeFileSync(x.file, text([prompt(0), reply(1, 'm1', { type: 'text', text: 'Two files.\n\n| File | Where |\n|---|---|\n| a.xlsx | row 3 |' })]));
  const f = await new Feed(x.root).get([{ id: SID, agents: [] }]);
  assert.equal(f[SID].items.at(-1).text, 'Two files.\n\nFile · Where\na.xlsx · row 3');
});

test('server: locked down, and looking never writes to the Claude folder', async () => {
  const x = home(); const token = 'a'.repeat(64);
  fs.writeFileSync(x.file, text([prompt(0), reply(1, 'm1', tool('t1'))]));
  const snap = () => fs.readdirSync(x.claude, { recursive: true }).sort().map((f) => { const s = fs.statSync(path.join(x.claude, f)); return `${f}:${s.size}:${s.mtimeMs}`; });
  const before = snap();
  const app = createServer({ claudeDir: x.claude, dataDir: path.join(x.dir, 'data'), token, pollMs: 50, usage: new Usage({ run: async () => ({ turns: 0, text: '', limits: [{ name: '5-hour limit', used: 14, left: 86 }] }) }) });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r)); await app.start();
  const port = app.server.address().port;
  const hit = (p, headers = {}, method = 'GET') => new Promise((ok, no) => http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => { let b = ''; res.on('data', (c) => (b += c)).on('end', () => ok({ code: res.statusCode, body: b, headers: res.headers })); }).on('error', no).end());
  const auth = { cookie: `claude_monitor=${token}` };
  try {
    for (const p of ['/', '/api/live', '/api/usage', '/api/events', '/app.js']) assert.equal((await hit(p)).code, 401, p);
    assert.equal((await hit('/?token=wrong')).code, 401);
    const login = await hit(`/?token=${token}`);
    assert.equal(login.code, 302); assert.match(login.headers['set-cookie'][0], /HttpOnly; SameSite=Strict/);
    assert.equal((await hit('/api/live', { ...auth, host: 'evil.example' })).code, 403);
    assert.equal((await hit('/api/events', { ...auth, origin: 'https://evil.example' })).code, 403);
    assert.equal((await hit('/api/live', { ...auth, 'sec-fetch-site': 'cross-site' })).code, 403);
    assert.equal((await hit('/api/live', auth, 'POST')).code, 403);
    assert.equal((await hit('/api/live', auth, 'PUT')).code, 405);
    assert.equal((await hit('/api/live', { ...auth, 'sec-fetch-site': 'same-site' })).code, 403);
    for (const p of ['/../server.js', '/%2e%2e/data/token', '/token', '/monitor.db']) assert.equal((await hit(p, auth)).code, 404, p);
    assert.equal((await hit('/api/labels?id=..', auth)).code, 400);
    for (const p of ['/', '/app.js', '/style.css', '/icon.svg', '/desk.js', '/api/desk', '/api/status', '/api/live', '/api/usage', '/api/activity?days=30', '/api/sessions', `/api/session?id=${SID}`, `/api/labels?id=${SID}`]) assert.equal((await hit(p, auth)).code, 200, p);
    const pushed = new Promise((ok) => { const rq = http.get({ host: '127.0.0.1', port, path: '/api/events', headers: auth }, (res) => res.on('data', (c) => { if (String(c).includes('change')) { rq.destroy(); ok(); } })); rq.on('error', () => {}); });
    assert.deepEqual(snap(), before);
    await new Promise((r) => setTimeout(r, 120));
    fs.appendFileSync(x.file, text([result(3, 't1')]));
    await Promise.race([pushed, new Promise((_, no) => setTimeout(() => no(new Error('no live update')), 3000))]);
  } finally { await app.stop(); }
});

test('conversation feed: who said what to whom, read once, only for wanted agents', async () => {
  const x = home(); const sub = path.join(x.proj, SID, 'subagents'); fs.mkdirSync(sub, { recursive: true });
  const feed = new Feed(x.root); const want = [{ id: SID, agents: ['x9'] }];
  const say = (s, id, t, extra) => reply(s, id, { type: 'text', text: t }, extra);
  fs.writeFileSync(x.file, text([prompt(0, '<ide_opened_file>noise</ide_opened_file>Fix the **login**'), say(1, 'm1', 'On it'), reply(2, 'm2', tool('t1')),
    reply(3, 'm3', tool('a1', 'Agent', { subagent_type: 'Explore', description: 'Find login code', prompt: 'long' }))]));
  fs.writeFileSync(path.join(sub, 'agent-x9.jsonl'), text([say(4, 's1', 'Looking', { isSidechain: true, agentId: 'x9' })]));
  fs.writeFileSync(path.join(sub, 'agent-zz.jsonl'), text([say(4, 's2', 'Old agent', { isSidechain: true, agentId: 'zz' })]));
  let f = (await feed.get(want))[SID];
  assert.equal(f.goal, 'Fix the login');
  assert.deepEqual(f.items.map((i) => [i.kind, i.agent, i.text ?? i.label]), [['ask', null, 'Fix the login'], ['say', null, 'On it'], ['step', null, 'Say hello'], ['task', null, 'Find login code'], ['say', 'x9', 'Looking']]);
  fs.appendFileSync(x.file, text([row('user', 5, { message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a1', content: [{ type: 'text', text: 'It is in auth.js' }] }] } }),
    reply(6, 'm4', tool('q1', 'AskUserQuestion', { questions: [{ question: 'Which one?' }] })), result(7, 't1', true)]));
  const [a, b] = await Promise.all([feed.get(want), feed.get(want)]);
  assert.equal(a[SID].items.length, 8); assert.equal(b[SID].items.length, 8);
  f = a[SID]; assert.deepEqual(f.items.slice(5).map((i) => i.kind), ['report', 'question', 'error']);
  assert.equal(f.items[5].who, 'Explore'); assert.equal(f.items[6].text, 'Which one?');
});

test('pasted text and editor notes are kept out of the way', async () => {
  const x = home(); const ask = async (t) => { fs.writeFileSync(x.file, text([prompt(0, t)])); return (await new Feed(x.root).get([{ id: SID, agents: [] }]))[SID].goal; };
  assert.equal(await ask('Check this <pasted_content id="a1">curl secret</pasted_content id="a1">'), 'Check this (with pasted text)');
  assert.equal(await ask(`<pasted_content id="a1">${'y'.repeat(500)}</pasted_content>`), `Pasted text: ${'y'.repeat(100)}…`);
});

test('feed finds your last message even when it is far back in a big file', async () => {
  const x = home(); const big = JSON.stringify({ type: 'attachment', pad: 'x'.repeat(1_000_000) });
  fs.writeFileSync(x.file, text([prompt(0, 'Far back')]) + (big + '\n').repeat(6) + text([reply(9, 'm1', { type: 'text', text: 'Done' })]));
  const f = (await new Feed(x.root).get([{ id: SID, agents: [] }]))[SID];
  assert.equal(f.goal, 'Far back'); assert.equal(f.items.at(-1).text, 'Done');
});
