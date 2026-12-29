// Comments with files, and Claude chats that start from a ticket.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ClickUp } from '../lib/clickup.js';
import { createServer } from '../server.js';
import { pretend } from './fake-clickup.mjs';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-claude.mjs'), dirs = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const task = (id, o = {}) => ({ id, name: id, parent: null, list: { id: 'l1', name: 'Backend' }, folder: { name: 'App' }, space: { id: 's1' }, status: { status: 'todo', type: 'open' }, assignees: [{ id: 7, username: 'Me' }], tags: [], date_created: '1', date_updated: '1', ...o });
const until = async (f) => { for (let i = 0; i < 200; i++) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 20)); } throw new Error('never happened'); };
async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccwk-')), claudeDir = path.join(dir, 'c'), dataDir = path.join(dir, 'data'), work = path.join(dir, 'shop-app'), other = path.join(dir, 'other'); dirs.push(dir);
  for (const x of [path.join(claudeDir, 'projects', 'p'), dataDir, work, other]) fs.mkdirSync(x, { recursive: true });
  [work, other].forEach((cwd, i) => fs.writeFileSync(path.join(claudeDir, 'projects', 'p', `1111111${i}-2222-3333-4444-555555555555.jsonl`), `${JSON.stringify({ type: 'user', uuid: `u${i}`, timestamp: new Date().toISOString(), sessionId: `1111111${i}-2222-3333-4444-555555555555`, cwd, message: { role: 'user', content: 'hi' } })}\n`));
  fs.writeFileSync(path.join(dataDir, 'clickup-key'), 'k');
  const f = pretend([task('a', { name: 'Shop checkout fails', text_content: 'It breaks on phones' }), task('b', { name: 'Strange thing' }), task('s', { name: 'Test on iPhone', parent: 'a' })], { comments: { a: [{ id: '5', date: '20', user: { username: 'Ann' }, reply_count: 0, comment: [{ text: 'Still broken' }, { type: 'image', image: { url: 'https://t1.p.clickup-attachments.com/t1/x/shot.png?authz_token=x', title: 'shot.png' } }] }, { id: '4', date: '10', user: { username: 'Bob' }, reply_count: 0, comment: [{ text: 'First' }] }] }, files: async () => new Response('PNG', { headers: { 'content-type': 'image/png' } }) });
  const app = createServer({ claudeDir, dataDir, token: 'a'.repeat(64), usage: { get: async () => ({}) }, clickup: new ClickUp({ dataDir, fetcher: f.fetcher }), taskOptions: { command: process.execPath, prefix: [FAKE] }, pollMs: 30 });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r)); await app.start(); const o = `http://127.0.0.1:${app.server.address().port}`, cookie = `claude_monitor=${'a'.repeat(64)}`;
  const call = async (p, body, h = {}) => { const r = await fetch(o + p, { method: body === undefined ? 'GET' : 'POST', headers: { cookie, origin: o, 'content-type': 'application/json', ...h }, body: body === undefined || body instanceof Uint8Array ? body : JSON.stringify(body) }), t = await r.text(); let j = t; try { j = JSON.parse(t); } catch { /* an error text */ } return [r.status, j]; };
  await call('/api/clickup'); return { app, f, call, work, other };
}
const RAW = { 'content-type': 'application/octet-stream' };

test('a comment with files, and an answer to a comment', async () => {
  const { app, f, call } = await setup();
  try {
    await call('/api/clickup/ticket?id=a'); const up = (name, h = RAW) => call(`/api/clickup/attach?id=a&name=${encodeURIComponent(name)}`, new Uint8Array([1, 2, 3]), h);
    assert.equal((await up('x.png', { ...RAW, origin: 'https://evil.example' }))[0], 403); assert.equal((await up('x.png', { 'content-type': 'text/plain' }))[0], 403); assert.equal((await call('/api/clickup/attach?id=zz&name=x', new Uint8Array([1]), RAW))[0], 409); assert.equal(f.writes.length, 0);
    const [code, file] = await up('../my pic.png'); assert.equal(code, 200); assert.deepEqual([file.name, file.picture, 'url' in file], ['..-my pic.png', true, false]); assert.equal(f.writes[0][2].file.size, 3);
    assert.equal((await call('/api/clickup/comment', { id: 'a', text: 'Look', files: [file.key] }))[0], 200); assert.deepEqual(f.writes[1][2].comment.map((x) => x.text), ['Look\n', '..-my pic.png']); assert.equal(f.writes[1][2].notify_all, false);
    assert.equal((await call('/api/clickup/comment', { id: 'a', text: 'Fixed *now*', reply: '5' }))[0], 200); assert.deepEqual(f.writes[2].slice(1), ['/comment/5/reply', { comment_text: 'Fixed *now*', notify_all: false }]);
    const [, d] = await call('/api/clickup/ticket?id=a'); assert.equal(d.comments[0].parts[1].file.name, '..-my pic.png'); assert.equal(d.files.length, 0); // shown in the comment, so not twice
    const answer = d.comments.find((c) => c.reply); assert.deepEqual([answer.root, answer.parts[0].text], ['5', 'Fixed *now*']);
    const n = f.writes.length; for (const bad of [{ text: ' ' }, { text: 'x', reply: '999' }, { text: 'x', files: ['nope'] }]) assert.equal((await call('/api/clickup/comment', { id: 'a', ...bad }))[0], 409);
    assert.equal((await call('/api/clickup/comment', { id: 'b', text: 'x', files: [file.key] }))[0], 409); assert.equal(f.writes.length, n); // a file of another ticket
  } finally { await app.stop(); }
});

test('Claude starts from a ticket with its text and pictures, and the ticket remembers the chat and folder', async () => {
  const { app, f, call, work, other } = await setup();
  try {
    const [, b] = await call('/api/clickup/brief?id=a'); assert.deepEqual([b.project, b.pictures, b.doing], [work, 1, 'in progress']); assert.equal((await call('/api/clickup/brief?id=b'))[1].project, null);
    assert.match(b.text, /^Shop checkout fails\n/); assert.match(b.text, /It breaks on phones[\s\S]*Test on iPhone[\s\S]*Bob: First\n- Ann: Still broken \[file shot.png\]/); assert.equal(f.writes.length, 0);
    const seen = []; const start = app.tasks.send.bind(app.tasks); app.tasks.send = (id, text, images) => { seen.push([text, images]); return start(id, text, images); };
    assert.equal((await call('/api/clickup/start', { id: 'a', project: 'C:/nowhere', text: 'x' }))[0], 409); assert.equal(seen.length, 0);
    const [code, r] = await call('/api/clickup/start', { id: 'a', project: work, text: 'Please fix it', status: 'in progress' }); assert.equal(code, 200); assert.equal(r.note, '');
    assert.equal(seen[0][0], 'Please fix it'); assert.deepEqual(seen[0][1].map((x) => [x.type, String(x.data)]), [['image/png', 'PNG']]); assert.deepEqual(f.writes.map((w) => [w[1], w[2]]), [['/task/a', { status: 'in progress' }]]);
    await until(async () => (await call('/api/clickup/ticket?id=a'))[1].chat === r.id);
    const [, r2] = await call('/api/clickup/start', { id: 'b', project: other, more: 'Only look', status: 'made up' }); assert.match(r2.note, /not changed/); assert.match(seen[1][0], /^Strange thing[\s\S]*Only look$/); assert.deepEqual(seen[1][1], []);
    assert.equal((await call('/api/clickup/brief?id=b'))[1].project, other); assert.equal((await call('/api/clickup/brief?id=s'))[1].project, work); // a sub ticket uses the folder of its main ticket
  } finally { await app.stop(); }
});
