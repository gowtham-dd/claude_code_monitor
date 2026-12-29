import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { News, addedIn, pacific, wordsOf } from '../lib/news.js';

const dirs = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const LOG = '# Changelog\n\n## 2.0.2\n\n- Fixed a thing\n- [VSCode] Added a button\n\n## 2.0.1\n\n- Added a command\n';
const page = (text, updated) => `<h1 class="x">Winter offer</h1><script>"lastUpdatedDate":"${updated}"</script><article class="b"><p>${text}</p><script>bad()</script></article>`;

function make(o = {}) {
  let now = Date.parse('2026-12-22T00:00:00Z'); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'news-')); dirs.push(dir);
  const s = { runs: 0, urls: [], toasts: [], text: 'From December 21, 2026 at 11am PT to January 3, 2027 at 4pm PT you get 2x &amp; more. Use your reset by December 24 at 11:59pm PT.', log: LOG, list: 'articles/9-winter-promotion articles/8-why-is-a-promotion-missing articles/7-tax-id', answer: { offers: [{ page: 0, title: '2x usage', text: 'Twice', use: 'By itself', start: '2026-12-21 11:00', end: '2027-01-03 16:00', reset_until: '2026-12-24 23:59', reset_note: 'All plans' }], features: [{ title: 'A button', text: 'x', use: 'y', version: '2.0.2' }, { title: 'Made up', text: 'x', use: 'y', version: '9.9.9' }] } };
  const n = new News({ dataDir: dir, clock: () => now, toast: (...a) => s.toasts.push(a), ask: async (x) => { s.runs++; s.prompt = x.prompt; if (o.noClaude) throw new Error('limit'); return { structured_output: s.answer }; },
    fetcher: async (u, q) => { s.urls.push([u, q]); if (s.down) throw new Error('offline'); return new Response(u.includes('?q=') ? s.list : u.includes('CHANGELOG') ? s.log : page(s.text, '2026-12-21T18:00:00Z')); } });
  return { n, s, at: (t) => { now = Date.parse(t); } };
}

test('Pacific times, page words and new lines are read correctly', () => {
  assert.equal(new Date(pacific('2027-01-03 16:00')).toISOString(), '2027-01-04T00:00:00.000Z'); assert.equal(new Date(pacific('2026-07-01 12:00')).toISOString(), '2026-07-01T19:00:00.000Z'); assert.equal(pacific('soon'), null);
  assert.equal(wordsOf(page('A &gt; B', 'x')), 'A > B');
  assert.deepEqual(addedIn(LOG, '2.0.1'), [{ version: '2.0.2', lines: ['[VSCode] Added a button'] }]); assert.equal(addedIn(LOG, '2.0.10').length, 0);
});

test('an offer and its free reset are shown while they last, and Claude is asked once', async () => {
  const { n, s, at } = make(); await n.check();
  let l = n.list('2.0.1'); assert.equal(s.runs, 1); assert.equal(s.toasts.length, 1); assert.deepEqual(l.notes.map((x) => x.title), ['2x usage', 'A button']); // the made-up version is dropped
  assert.equal(new Date(l.free.until).toISOString(), '2026-12-25T07:59:00.000Z'); assert.equal(l.notes[1].update, true); assert.equal(l.unread, 2);
  n.markSeen(l.notes.map((x) => x.id)); assert.equal(n.list().unread, 0);
  await n.check(); assert.equal(s.urls.length, 3); at('2026-12-22T07:00:00Z'); await n.check(); assert.equal(s.runs, 1); assert.equal(s.toasts.length, 1);
  at('2026-12-29T00:00:00Z'); l = n.list(); assert.equal(l.free, null); assert.ok(l.last); await n.check(); assert.equal(s.runs, 2); // a part has ended, so it is read again
  at('2027-01-03T12:00:00Z'); assert.equal(n.list().unread, 1); assert.equal(n.list().notes[0].soon, true); // the last day rings once more
  at('2027-01-04T00:00:01Z'); assert.ok(!n.list().notes.some((x) => x.kind === 'offer'));
  for (const [u, q] of s.urls) { assert.match(u, /^https:\/\/(support\.claude\.com|raw\.githubusercontent\.com)\//); assert.deepEqual(q.headers, { 'User-Agent': 'claude-monitor' }); }
});

test('dates the page does not name are not believed, and it works without Claude or internet', async () => {
  const a = make(); a.s.answer.offers[0].end = '2027-02-09 16:00'; await a.n.check(); assert.equal(a.n.list().notes[0].until, null);
  const b = make({ noClaude: true }); await b.n.check(); assert.equal(b.n.list().notes[0].title, 'Winter offer'); assert.match(b.n.list().notes[0].text, /2x & more/);
  b.s.down = true; await b.n.check(true); assert.equal(b.n.list().problem, 'offline'); assert.equal(b.n.list().notes.length, 1);
  const c = make(); c.s.list = '<html>new design</html>'; await c.n.check(); assert.match(c.n.list().problem, /changed its pages/);
});

test('your own limits: an early refill, a full limit again, and unused limit before the reset', () => {
  const { n, s, at } = make(), W = (used, resetsAt) => [{ name: 'Weekly limit', used, left: 100 - used, resetsAt: Date.parse(resetsAt) }];
  n.sample(W(80, '2026-12-25T00:00:00Z')); assert.equal(n.list().notes.length, 0); n.sample(W(78, '2026-12-25T00:00:00Z')); assert.equal(n.list().notes.length, 0);
  n.sample(W(0, '2026-12-25T00:00:00Z')); assert.match(n.list().notes[0].title, /refilled early/); assert.equal(s.toasts.length, 1);
  at('2026-12-24T12:00:00Z'); n.sample(W(40, '2026-12-25T00:00:00Z')); assert.ok(n.list().notes.some((x) => x.title === '60% of your weekly limit is still free'));
  n.sample(W(90, '2026-12-25T00:00:00Z')); at('2026-12-25T01:00:00Z'); n.sample(W(1, '2027-01-01T00:00:00Z')); assert.ok(n.list().notes.some((x) => /full again/.test(x.title)));
});
