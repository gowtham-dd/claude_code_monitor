import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ClickUp } from '../lib/clickup.js';
import { createServer } from '../server.js';
import { pretend } from './fake-clickup.mjs';

const dirs = []; after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cclb-')); dirs.push(d); fs.writeFileSync(path.join(d, 'clickup-key'), 'pk_test\n'); return d; };
const task = (id, o = {}) => ({ id, name: id, parent: null, status: { status: 'todo', type: 'open' }, list: { id: 'l1', name: 'Backend' }, folder: { name: 'App' }, space: { id: 's1' }, tags: [], assignees: [{ id: 7, username: 'Me' }], creator: { username: 'Me' }, url: `https://app.clickup.com/t/${id}`, date_created: '1', date_updated: '1', ...o });
const make = (o) => { const f = pretend([task('a'), task('b', { parent: 'a' }), task('c', { status: { status: 'done', type: 'done' }, creator: { username: 'Ann' } }), task('x', { parent: 'a', assignees: [{ id: 8, username: 'Ann' }] })], o); let now = 1e12; const c = new ClickUp({ dataDir: tmp(), fetcher: f.fetcher, clock: () => now }); return { f, c, later: (ms) => { now += ms; } }; };

test('the board shows all of my tickets, over several pages, and teammates\' sub tickets on request', async () => {
  const { f, c } = make({ perPage: 2 }), b = await c.board();
  assert.deepEqual(b.tickets.map((t) => [t.id, t.parent, t.open]), [['a', null, true], ['b', 'a', true], ['c', null, false]]);
  assert.equal(b.tickets[0].place, 'App / Backend'); assert.deepEqual(b.statuses.l1.map((s) => s.name), ['todo', 'in progress', 'done']); assert.equal(f.writes.length, 0);
  assert.deepEqual((await c.detail('a')).subs.map((t) => [t.id, t.list, t.place]), [['b', 'l1', 'App / Backend'], ['x', 'l1', 'App / Backend']]); // ClickUp leaves out the project here
  assert.equal((await c.change('x', { status: 'done' })).open, false);
});

test('each change is sent at once and only the changed field is touched', async () => {
  const { f, c } = make(); await c.board();
  assert.equal((await c.change('a', { status: 'in progress' })).status, 'in progress'); assert.deepEqual(f.writes.at(-1), ['PUT', '/task/a', { status: 'in progress' }]);
  await c.change('a', { title: '  New\n name ' }); assert.deepEqual(f.writes.at(-1)[2], { name: 'New name' });
  const due = await c.change('a', { due: '2026-12-31' }); assert.equal(due.due, '2026-12-31'); assert.equal(f.writes.at(-1)[2].due_date_time, false);
  assert.equal((await c.change('a', { due: null, priority: 2 })).due, null); assert.equal((await c.change('a', { priority: null })).priority, null);
  assert.deepEqual((await c.change('a', { addTag: 'my tag' })).tags, ['my tag']); assert.deepEqual(f.writes.at(-1).slice(0, 2), ['POST', '/task/a/tag/my%20tag']); assert.deepEqual((await c.change('a', { dropTag: 'my tag' })).tags, []);
  const n = f.writes.length;
  for (const bad of [{ title: ' ' }, { status: 'nope' }, { priority: 9 }, { due: 'soon' }, { addTag: 'zz' }, {}]) await assert.rejects(c.change('a', bad));
  await assert.rejects(c.change('../user', { title: 'x' }), /not in your list/); await assert.rejects(c.remove('zz'), /not in your list/); assert.equal(f.writes.length, n);
});

test('comments with replies and pictures, without telling the file store or the page too much', async () => {
  const url = 'https://t1.p.clickup-attachments.com/t1/pic.png', asked = []; let signed = false;
  const note = (i, o) => ({ id: String(i), date: String(1e12 - i), user: { username: 'Ann' }, reply_count: 0, comment: [{ text: `n${i}` }], ...o });
  const { c } = make({ comments: { a: [note(0, { reply_count: 1, comment: [{ text: 'See ' }, { type: 'tag', user: { username: 'Me' }, text: '@Me' }, { type: 'image', image: { url: `${url}?view=open`, title: 'pic.png', width: 10, height: 20 } }] }), ...Array.from({ length: 29 }, (_, i) => note(i + 1))] }, replies: { 0: [note(99)] },
    files: async (u, o) => { asked.push([u, o.headers]); if (!u.includes('authz_token') && !u.includes('bad')) return new Response('login', { headers: { 'content-type': 'text/html' } }); return new Response('PNG', { headers: { 'content-type': u.includes('bad') ? 'image/svg+xml' : 'image/png' } }); } });
  const real = c.fetcher; c.fetcher = async (u, o) => { const r = await real(u, o); if (!signed || !u.includes('/task/a?')) return r; return Response.json({ ...await r.json(), attachments: [{ url: `${url}?authz_token=x`, title: 'pic.png' }] }); };
  await c.board(); const d = await c.detail('a'); assert.equal(d.comments.length, 31); assert.deepEqual([d.comments[1].reply, d.comments[1].parts], [true, [{ text: 'n99' }]]);
  const [words, { file }] = d.comments[0].parts; assert.equal(words.text, 'See @Me'); assert.deepEqual([file.name, file.picture, file.w, file.h], ['pic.png', true, 10, 20]); assert.ok(!JSON.stringify(d.comments).includes('clickup-attachments'));
  await assert.rejects(c.picture(file.key), /did not send/); // no pass yet, and none on the ticket
  signed = true; asked.length = 0; const p = await c.picture(file.key, false); assert.equal(asked.length, 2); asked.shift(); // the pass is fetched and it is tried again
 assert.deepEqual([p.type, String(p.data)], ['image/png', 'PNG']); assert.deepEqual(asked, [[`${url}?authz_token=x`, {}]]); // the key is not sent
  await assert.rejects(c.picture('nope'), /not known/); await assert.rejects(c.picture(c.file({ url: 'https://evil.example/a.png' }).key), /not kept in ClickUp/); await assert.rejects(c.picture(c.file({ url: 'http://t1.p.clickup-attachments.com/a.png' }).key), /not kept/); await assert.rejects(c.picture(c.file({ url: 'https://t1.p.clickup-attachments.com/bad.png' }).key), /did not send/);
});

test('add and delete, also while ClickUp\'s own list is behind', async () => {
  const { f, c, later } = make(); await c.board();
  await assert.rejects(c.add({ title: 'T', list: 'zz' }), /project/); await assert.rejects(c.add({ title: ' ', list: 'l1' }), /heading/); assert.equal(f.writes.length, 0);
  const { ticket, failed } = await c.add({ title: 'T', list: 'l1', status: 'todo', priority: null, due: null, tags: ['my tag', 'zz'], subs: ['one', ' ', 'two'] });
  assert.deepEqual(failed, []); assert.deepEqual(f.writes.map((w) => w[2].name), ['T', 'one', 'two']); assert.deepEqual(f.writes[0][2], { assignees: [7], notify_all: false, name: 'T', status: 'todo', tags: ['my tag'] }); assert.equal(f.writes[1][2].parent, ticket.id);
  await c.remove('a'); f.freeze();
  assert.deepEqual((await c.board(true)).tickets.map((t) => t.title).sort(), ['T', 'c', 'one', 'two']); // b went with a
  later(60_000); f.thaw(); assert.deepEqual((await c.board()).tickets.map((t) => t.title).sort(), ['T', 'c', 'one', 'two']);
  f.failNext(); await assert.rejects(c.change('c', { title: 'z' }), /Oops/); assert.equal(c.get('c').title, 'c');
});

test('the page may change tickets, another website may not', async () => {
  const { f, c } = make(), dir = tmp(), claude = path.join(dir, 'claude'); fs.mkdirSync(path.join(claude, 'projects'), { recursive: true });
  const app = createServer({ claudeDir: claude, dataDir: dir, token: 'a'.repeat(64), usage: { get: async () => ({}) }, clickup: c });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r)); await app.start(); const o = `http://127.0.0.1:${app.server.address().port}`, cookie = `claude_monitor=${'a'.repeat(64)}`;
  const post = (p, b, h) => fetch(o + p, { method: 'POST', headers: { cookie, origin: o, 'content-type': 'application/json', ...h }, body: JSON.stringify(b) });
  try {
    const got = await (await fetch(`${o}/api/clickup`, { headers: { cookie } })).text(); assert.equal(JSON.parse(got).tickets.length, 3); assert.ok(!got.includes('pk_test'));
    assert.equal((await fetch(`${o}/api/clickup`)).status, 401); assert.equal((await fetch(`${o}/api/clickup/statuses?id=..`, { headers: { cookie } })).status, 409);
    for (const p of ['change', 'add', 'remove']) assert.equal((await post(`/api/clickup/${p}`, { id: 'a' }, { origin: 'https://evil.example' })).status, 403); assert.equal(f.writes.length, 0);
    assert.equal((await (await post('/api/clickup/change', { id: 'a', set: { status: 'done' } })).json()).open, false); assert.equal((await post('/api/clickup/remove', { id: 'a' })).status, 200); assert.equal(f.writes.length, 2);
  } finally { await app.stop(); }
});
