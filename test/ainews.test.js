import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AiNews, SOURCES, anthropic, deepseek, markdown, models, openaiDocs, rss, talked } from '../lib/ainews.js';

const dirs = []; after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const iso = (t) => new Date(t).toISOString().slice(0, 10), NOW = Date.parse('2026-12-29T12:00:00Z');
const RSS = '<rss><item><title><![CDATA[Big &amp; new model]]></title><link>https://a.example/1</link><pubDate>Mon, 28 Dec 2026 10:00:00 GMT</pubDate><description>&lt;p&gt;It is &lt;b&gt;fast&lt;/b&gt;&lt;/p&gt;</description></item><item><title>Old</title><link>https://a.example/2</link><pubDate>Mon, 01 Jun 2026 10:00:00 GMT</pubDate></item><item><title>Bad link</title><link>javascript:alert(1)</link><pubDate>Mon, 28 Dec 2026 10:00:00 GMT</pubDate></item></rss>';
const HTML = { claude: '<article class="x"><header><p><a href="/news/policy">Policy</a></p><time>Dec 28, 2026</time></header><a class="t" href="/news/thing"><h3 class="y">A &#x27;thing&#x27;</h3><p>Words</p></a></article><article><header><time>Dec 27, 2026</time></header><a href="/big-one"><img alt="Big one"/></a></article>',
  md: '# Notes\n\n## December 28, 2026 {#12-28-2026}\n\n*   **New thing**: Does [it](https://x) well.\n    More.\n* Second `point` here. Rest\n\n## December 1, 2026 {#12-1-2026}\n\n* Old\n', deepseek: '<h2>Date: 2026-12-28<a>\u200b</a></h2><h3>V9 is here</h3><p>It is good.</p><h3>Second</h3><p>b</p>',
  openai: '<h3>December, 2026</h3><div>Dec 28</div><div>Feature</div><div>gpt-9</div><p>Now faster.</p><div>Dec 27</div><div>Update</div><p>Old API ends.</p>', models: JSON.stringify({ data: [{ id: 'x/new', name: 'X: New', created: NOW / 1000 - 3600, context_length: 1e6, description: 'Nice' }, { id: 'x/new:free', name: 'v', created: NOW / 1000 }] }),
  hn: JSON.stringify({ hits: [{ title: 'Claude does it', points: 500, url: '', objectID: '7', created_at: '2026-12-28T20:00:00Z' }, { title: 'A nice boat', points: 900, url: 'https://b.example', objectID: '8', created_at: '2026-12-28T20:00:00Z' }] }) };
const answer = (u) => (/anthropic\.com/.test(u) ? HTML.claude : /overview\.md|\.md\.txt/.test(u) ? HTML.md : /deepseek/.test(u) ? HTML.deepseek : /developers\.openai/.test(u) ? HTML.openai : /openrouter/.test(u) ? HTML.models : /algolia/.test(u) ? HTML.hn : RSS);
function make(o = {}) {
  let now = NOW; const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ain-')); dirs.push(dir); const s = { runs: 0, calls: [], pick: () => [] };
  const n = new AiNews({ dataDir: dir, clock: () => now, ask: async (x) => { s.runs++; s.prompt = x.prompt; if (o.noClaude) throw new Error('limit'); const at = (w) => Number(x.prompt.match(new RegExp(`^(\\d+): \\[[^\\]]*\\] ${w}`, 'm'))?.[1] ?? -1); return { structured_output: { news: s.pick(at) } }; },
    fetcher: async (u, q) => { s.calls.push([u, q]); if (s.down?.test(u)) throw new Error('offline'); return new Response(s.empty?.test(u) ? '<html>new design</html>' : answer(u)); } });
  return { n, s, dir, go: (h) => { now += h * 3_600_000; } };
}

test('each kind of page is read correctly', () => {
  const [a] = rss(RSS); assert.deepEqual([a.title, a.url, iso(a.at), a.text], ['Big & new model', 'https://a.example/1', '2026-12-28', 'It is fast']);
  assert.deepEqual(anthropic(HTML.claude).map((x) => [x.title, x.url, iso(x.at)]), [["A 'thing'", 'https://www.anthropic.com/news/thing', '2026-12-28'], ['Big one', 'https://www.anthropic.com/big-one', '2026-12-27']]);
  const m = markdown(HTML.md, 'https://d.example', (d, head) => head.match(/#[\w-]+/)[0]); assert.deepEqual(m.slice(0, 2).map((x) => [x.title, x.url, iso(x.at)]), [['New thing', 'https://d.example#12-28-2026', '2026-12-28'], ['Second point here', 'https://d.example#12-28-2026', '2026-12-28']]);
  assert.deepEqual(deepseek(HTML.deepseek).map((x) => [x.title, iso(x.at)]), [['V9 is here', '2026-12-28'], ['Second', '2026-12-28']]);
  assert.deepEqual(openaiDocs(HTML.openai).map((x) => [x.title, iso(x.at)]), [['gpt-9 Now faster.', '2026-12-28'], ['Old API ends.', '2026-12-27']]);
  assert.deepEqual(models(HTML.models).map((x) => x.title), ['New model: X: New']); assert.deepEqual(talked(HTML.hn).map((x) => [x.title, x.url]), [['Claude does it', 'https://news.ycombinator.com/item?id=7']]);
});

test('Claude picks once, links come only from the pages, and nothing about you is sent', async () => {
  const { n, s, dir, go } = make(); s.pick = (at) => [{ item: at('Big one'), same: [at('Claude does')], title: 'A big model', text: 'It is new.', tag: 'model', big: true }, { item: 999, same: [], title: 'Made up', text: 'x', tag: 'model', big: true }];
  await n.check(); assert.equal(s.runs, 1); assert.equal(s.calls.length, SOURCES.length); for (const [u, q] of s.calls) { assert.match(u, /^https:/); assert.deepEqual(q.headers, { 'User-Agent': 'claude-monitor' }); }
  let l = n.list(); assert.deepEqual(l.items.map((x) => [x.title, x.url, x.points, x.hot]), [['A big model', 'https://www.anthropic.com/big-one', 500, true]]); assert.equal(l.unread, 1); assert.ok(!/javascript:|Old\b.*Jun/.test(JSON.stringify(n.data.items)));
  n.markSeen(); assert.equal(n.list().unread, 0); await n.check(); assert.equal(s.calls.length, SOURCES.length); go(1); await n.check(true); assert.equal(s.runs, 1); // nothing new, so no second run
  assert.equal(new AiNews({ dataDir: dir, clock: () => NOW }).list().items.length, 1); go(24 * 11); assert.equal(n.list().items.length, 0);
});

test('it works without Claude, with broken pages and without internet', async () => {
  const a = make({ noClaude: true }); await a.n.check(); const t = a.n.list().items.map((x) => x.title); assert.ok(t.includes('Big one') && t.includes('Claude does it')); assert.equal(a.n.list().unread, 0);
  a.go(3); await a.n.check(); assert.equal(a.s.runs, 1); a.go(3); await a.n.check(); assert.equal(a.s.runs, 2); // it tries again later, not all the time
  const b = make(); b.s.empty = /deepseek/; b.s.down = /mistral/; await b.n.check(); assert.deepEqual(b.n.list().bad, ['Mistral', 'DeepSeek docs']); assert.equal(b.n.list().problem, '');
  const c = make(); c.s.down = /./; await c.n.check(); assert.match(c.n.list().problem, /internet/); assert.equal(c.s.runs, 0);
});
