import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ClickUp, pickStatus } from '../lib/clickup.js';
import { Jarvis } from '../lib/jarvis.js';
import { createServer } from '../server.js';
import { pretend } from './fake-clickup.mjs';

const dirs = []; after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cclk-')); dirs.push(d); fs.writeFileSync(path.join(d, 'clickup-key'), 'pk_test\n'); return d; };
const STATUS = [{ status: 'todo', type: 'open' }, { status: 'in progress', type: 'custom' }, { status: 'done', type: 'done' }, { status: 'Closed', type: 'closed' }];
function fake({ failAt = 0 } = {}) {
  const made = [], calls = []; let posts = 0;
  const task = (id, name, type, parent) => ({ id, name, parent, list: { id: 'l1' }, space: { id: 's1' }, tags: [{ name: 'demo' }], status: { type }, url: `https://app.clickup.com/t/${id}` });
  const answer = (p) => p === '/user' ? { user: { id: 7, username: 'Me' } } : p === '/team' ? { teams: [{ id: 't' }] } : p.includes('/space?') ? { spaces: [{ id: 's1', name: 'S' }] } : p.includes('/folder?') ? { folders: [{ name: 'App', lists: [{ id: 'l1', name: 'Backend' }] }] }
    : p.includes('/list?') ? { lists: [{ id: 'l2', name: 'Loose' }] } : p.endsWith('/tag') ? { tags: [{ name: 'demo' }, { name: 'ai' }] } : p.includes('/team/t/task') ? { tasks: [task('o1', 'Open one', 'custom', null), task('c1', 'Closed one', 'closed', null), task('x', 'Sub', 'open', 'o1')] } : { statuses: STATUS };
  const fetcher = async (u, o) => { const p = u.replace('https://api.clickup.com/api/v2', ''); calls.push(`${o.method} ${p}`); assert.equal(o.headers.Authorization, 'pk_test');
    if (o.method === 'POST') { if (++posts === failAt) return new Response('{"err":"Oops"}', { status: 400 }); const b = JSON.parse(o.body); made.push({ list: p.split('/')[2], ...b }); return Response.json({ id: `n${posts}`, url: `https://app.clickup.com/t/n${posts}` }); }
    return Response.json(answer(p)); };
  return { fetcher, made, calls };
}
const ticket = (o) => ({ key: 'ticket-0001', title: 'Voice agent', list: 'l1', tags: ['ai', 'made-up'], status: 'doing', subs: [{ text: 'Added calls', done: true }, { text: 'Check price', done: false }], ...o });

test('ClickUp: heading, sub headings, tag, project and you as assignee', async () => {
  const f = fake(), c = new ClickUp({ dataDir: tmp(), fetcher: f.fetcher });
  const p = await c.places(); assert.deepEqual(p.lists.map((l) => l.name), ['App / Backend', 'S / Loose']); assert.deepEqual(p.mine.map((x) => [x.id, x.open]), [['o1', true], ['c1', false]]); assert.equal(f.made.length, 0);
  const [r] = await c.send('D', [ticket()]); assert.equal(r.ok, true);
  assert.deepEqual(f.made.map((m) => [m.list, m.name, m.status, m.parent, m.tags, m.assignees, m.description]), [['l1', 'Voice agent', 'in progress', undefined, ['ai'], [7], undefined], ['l1', 'Added calls', 'done', 'n1', undefined, [7], undefined], ['l1', 'Check price', 'todo', 'n1', undefined, [7], undefined]]);
  await c.send('D', [ticket()]); assert.equal(f.made.length, 3); assert.equal(c.sentOn('D').length, 1);
  await c.send('D', [ticket({ key: 'ticket-0002', under: 'o1', subs: [{ text: 'More', done: true }] })]); assert.equal(f.made.length, 4); assert.equal(f.made[3].parent, 'o1');
});

test('ClickUp: a retry goes on where it failed, and bad input creates nothing', async () => {
  const f = fake({ failAt: 2 }), c = new ClickUp({ dataDir: tmp(), fetcher: f.fetcher });
  const [r] = await c.send('D', [ticket()]); assert.equal(r.ok, false); assert.match(r.error, /Oops/); assert.equal(f.made.length, 1);
  assert.equal((await c.send('D', [ticket()]))[0].ok, true); assert.deepEqual(f.made.map((m) => m.name), ['Voice agent', 'Added calls', 'Check price']);
  for (const bad of [{ list: 'zz' }, { title: ' ' }, { under: 'c9' }, { key: '../x' }]) await assert.rejects(c.send('D', [ticket({ key: 'ticket-0009' }), ticket(bad)])); assert.equal(f.made.length, 3);
  assert.equal(pickStatus([{ status: 'complete', type: 'done' }], 'done'), 'complete');
  const leads = [{ status: 'leads', type: 'open' }, { status: 'warm', type: 'custom' }, { status: 'not interested', type: 'done' }]; assert.equal(pickStatus(leads, 'done'), undefined);
  c.statuses.clear(); const real = c.fetcher; c.fetcher = async (u, o) => (u.endsWith('/list/l2') ? Response.json({ statuses: leads }) : real(u, o));
  assert.deepEqual((await c.check([ticket(), ticket({ list: 'l2' })])).map((t) => t.list), ['l1', null]);
  await assert.rejects(c.send('D', [ticket({ key: 'ticket-0010' }), ticket({ key: 'ticket-0011', list: 'l2' })]), /Loose/); assert.equal(f.made.length, 3);
  // Real status names of the project are used as they are, others are refused.
  await c.send('D', [ticket({ key: 'ticket-0012', status: 'Closed', subs: [{ text: 's', status: 'in progress' }] })]); assert.deepEqual(f.made.slice(-2).map((m) => m.status), ['Closed', 'in progress']);
  await assert.rejects(c.send('D', [ticket({ key: 'ticket-0013', status: 'made up' })]), /status/); assert.equal(f.made.length, 5);
  await assert.rejects(new ClickUp({ dataDir: path.join(os.tmpdir(), 'none-here') }).places(), /key/);
});

test('suggestions: only real lists, tags and open tickets survive', async () => {
  const p = await new ClickUp({ dataDir: tmp(), fetcher: fake().fetcher }).places(), j = new Jarvis({ cwd: '.' }); let asked;
  j.run = async (o) => { asked = o.prompt; return { structured_output: { tickets: [{ work: 2, list: -1, under: 0, tags: [] }, { work: 0, list: 0, under: -1, tags: ['ai', 'nope'] }, { work: 1, list: 99, under: 5, tags: ['ai'] }] } }; };
  const line = (title) => ({ title, text: 'more words' }), work = (name, waiting = []) => ({ name, folder: 'f', done: [line('Did it')], waiting });
  const t = await j.tickets({ work: [work('A'), work('B', [line('Check it')]), work('C'), work('D')] }, p);
  assert.deepEqual(t.map((x) => [x.title, x.list, x.under, x.tags, x.status]), [['A', 'l1', null, ['ai'], 'doing'], ['B', null, null, [], 'doing'], ['C', 'l1', 'o1', [], p.mine[0].status], ['D', null, null, [], 'doing']]);
  assert.deepEqual(t[1].subs, [{ text: 'Did it', done: true }]); assert.ok(!asked.includes('pk_test'));
});

test('the page: a draft creates nothing, only the upload does', async () => {
  const dir = tmp(), f = fake(), claude = path.join(dir, 'claude'); fs.mkdirSync(path.join(claude, 'projects'), { recursive: true });
  const app = createServer({ claudeDir: claude, dataDir: dir, token: 'a'.repeat(64), usage: { get: async () => ({}) }, clickup: new ClickUp({ dataDir: dir, fetcher: f.fetcher }) });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r)); await app.start(); const o = `http://127.0.0.1:${app.server.address().port}`;
  const post = (p, b, h) => fetch(o + p, { method: 'POST', headers: { cookie: `claude_monitor=${'a'.repeat(64)}`, origin: o, 'content-type': 'application/json', ...h }, body: JSON.stringify(b) });
  try {
    assert.equal((await post('/api/tickets/draft', { day: 'today' })).status, 409); assert.equal((await post('/api/tickets/send', { day: 'today', tickets: [] })).status, 400);
    assert.equal((await post('/api/tickets/send', { day: 'today', tickets: [ticket()] }, { origin: 'https://evil.example' })).status, 403); assert.equal(f.made.length, 0);
    assert.equal((await (await post('/api/tickets/send', { day: 'today', tickets: [ticket()] })).json()).results[0].ok, true); assert.equal(f.made.length, 3);
  } finally { await app.stop(); }
});

// One lasting ticket for each product, and the days' work under it.
const T = (id, name, status, parent = null, o = {}) => ({ id, name, parent, list: { id: 'l1', name: 'Backend' }, folder: { name: 'App' }, space: { id: 's1' }, status: { status, type: status === 'done' ? 'done' : status === 'todo' ? 'open' : 'custom' }, assignees: parent ? [] : [{ id: 7, username: 'Me' }], tags: [], date_created: '5', date_updated: String(Date.now()), ...o });
const TREE = () => [T('m1', 'Shop', 'in progress'), T('m2', 'Reports', 'done'), T('m3', 'BUG-7 wrong total', 'todo'), T('s1', 'Order emails: sorts them', 'in progress', 'm1'), T('s2', 'Search', 'done', 'm1')];
const L = (title) => ({ title, text: 'words' }), W = (name, done, waiting = []) => ({ name, folder: 'f', done: done.map(L), waiting: waiting.map(L) });
async function suggest(work, rows, o = {}) {
  const f = pretend(TREE()), c = new ClickUp({ dataDir: tmp(), fetcher: f.fetcher }), p = await c.places(), homes = c.homes(p.mine), there = {}; for (const t of homes) there[t.id] = await c.subsOf(t.id);
  const j = new Jarvis({ cwd: '.' }); let asked; j.run = async (x) => { asked = x.prompt; return { structured_output: { tickets: rows(homes) } }; };
  return { c, f, homes, asked: () => asked, t: await c.check(await j.tickets({ work }, p, { homes, there, ...o })) };
}

test('the day goes under the lasting ticket of the product, never into a second one', async () => {
  const { t, asked, homes, f } = await suggest([W('Shop App – Checkout', ['Checkout', 'Order emails', 'Mail rules']), W('Shop – Search', ['Search', 'Checkout']), W('Reports Tool – Export', ['Excel']), W('New Thing – Start', ['Setup'])],
    () => [{ work: 0, list: -1, under: -1, same: [{ line: 2, sub: 0 }], tags: [] }, { work: 1, list: -1, under: 0, same: [{ line: 1, sub: 99 }], tags: [] }, { work: 2, list: 0, under: 2, same: [], tags: [] }, { work: 3, list: 0, under: -1, same: [], tags: ['ai'] }], { since: 10 });
  assert.deepEqual(homes.map((x) => x.id), ['m1', 'm3', 'm2']); assert.match(asked(), /sub 0: Order emails/); assert.ok(!/sub \d+: Search/.test(asked()));
  assert.deepEqual(t.map((x) => [x.title, x.under, x.status]), [['Shop App', 'm1', 'in progress'], ['Reports Tool', 'm2', 'in progress'], ['New Thing', null, 'in progress']]);
  // Both pieces of Shop are one entry, a line that is there already is linked, and the same line does not come twice.
  assert.deepEqual(t[0].subs.map((s) => [s.text, s.sub ?? null]), [['Checkout', null], ['Order emails', 's1'], ['Mail rules', 's1'], ['Search', null]]); assert.equal(f.writes.length, 0);
});

test('where you put a product before is used again, but an open ticket wins over a finished one', async () => {
  const row = (under) => () => [{ work: 0, list: 0, under, same: [], tags: [] }], under = async (n, r, chosen) => (await suggest([W(n, ['x'])], row(r), { chosen })).t[0].under;
  assert.equal(await under('Total fixer – a', 0, { 'total fixer': 'm3' }), 'm3'); assert.equal(await under('Total fixer – a', 0, { 'total fixer': 'm2' }), 'm1'); assert.equal(await under('Total fixer – a', -1, { 'total fixer': 'm2' }), 'm2'); assert.equal(await under('Total fixer – a', -1, { 'total fixer': 'gone' }), null);
});

test('upload: new lines, changed statuses and the main ticket, in that order, and only what was sent', async () => {
  const f = pretend(TREE()), c = new ClickUp({ dataDir: tmp(), fetcher: f.fetcher }); await c.places(); const t = (o) => ticket({ under: 'm1', status: 'in progress', subs: [], ...o });
  await assert.rejects(c.send('D', [t({})]), /nothing to change/); await assert.rejects(c.send('D', [t({ moves: [{ id: 'm3', status: 'done' }] })]), /not there any more/); await assert.rejects(c.send('D', [t({ moves: [{ id: 's1', status: 'nope' }] })]), /status/); assert.equal(f.writes.length, 0); assert.equal(c.sending, false);
  const [r] = await c.send('D', [t({ status: 'done', subs: [{ text: 'New one', status: 'done' }], moves: [{ id: 's1', status: 'done' }] })]);
  assert.deepEqual([r.ok, r.id], [true, 'm1']); assert.deepEqual(f.writes.map(([m, p, b]) => [m, p, b.name ?? '', b.status, b.parent ?? '']), [['POST', '/list/l1/task', 'New one', 'done', 'm1'], ['PUT', '/task/s1', '', 'done', ''], ['PUT', '/task/m1', '', 'done', '']]);
  assert.equal(c.sentOn('D').length, r.url ? 1 : 0); assert.equal((await c.subsOf('m1')).find((s) => s.id === 's1').open, false);
});

test('a card with exactly the same name is used, and what was uploaded today does not come twice', async () => {
  const { t } = await suggest([W('BUG-7 wrong total', ['Search'])], () => [{ work: 0, list: 0, under: 0, same: [], tags: [] }], { since: 10 }); assert.equal(t[0].under, 'm3');
  const again = await suggest([W('Shop', ['Added search'])], () => [{ work: 0, list: 0, under: 0, same: [{ line: 0, sub: 1 }], tags: [] }], { since: 5 }); assert.match(again.asked(), /sub 1: Search/); assert.deepEqual(again.t[0].subs.map((s) => s.sub), ['s2']);
});

test('the work of a day is in progress, and is known as earlier work on the next day', async () => {
  const f = pretend(TREE()), c = new ClickUp({ dataDir: tmp(), fetcher: f.fetcher }); await c.places();
  const [x] = await c.check([ticket({ under: 'm1', status: 'in progress', subs: [{ text: 'New one', done: true }] })]); assert.equal(x.subs[0].status, 'in progress');
  const day = new Date(Date.now() - 86_400_000).toDateString(), [r] = await c.send(day, [x]); assert.equal(r.ok, true); assert.equal(f.writes[0][2].status, 'in progress');
  const p = await c.places(); await c.mine(); const homes = c.homes(p.mine), subs = await c.subsOf('m1'), mine = subs.find((s) => s.title === 'New one'), there = { m1: subs }, today = new Date().setHours(0, 0, 0, 0);
  assert.equal(mine.day, Date.parse(day)); assert.equal(mine.mine, true); // uploaded today, but it is work of yesterday
  assert.deepEqual((await c.unfinished(homes, there, today)).map((t) => t.id), ['m1']); assert.deepEqual(await c.unfinished(homes, { m1: [mine] }, Date.parse(day)), []); assert.deepEqual(await c.unfinished(homes, { m1: [{ ...mine, mine: false }] }, today), []);
});
