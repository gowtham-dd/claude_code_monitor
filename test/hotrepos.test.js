import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HotRepos, real, trending } from '../lib/hotrepos.js';

const dirs = []; after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const NOW = Date.parse('2026-12-29T12:00:00Z'), H = 3_600_000, ago = (d) => new Date(NOW - d * 24 * H).toISOString();
const page = (rows) => `<html>${rows.map(([n, g, w]) => `<article class="Box-row"><h2 class="h3"><a data-x="1" href="/${n}">x</a></h2><p>text</p><span>${g} stars ${w}</span></article>`).join('')}</html>`;
const node = (name, description, o = {}) => ({ nameWithOwner: name, url: `https://github.com/${name}`, isPrivate: false, description, stargazerCount: 5000, forkCount: 300, createdAt: ago(400), issues: { totalCount: 40 }, pullRequests: { totalCount: 30 }, mentionableUsers: { totalCount: 12 }, primaryLanguage: { name: 'Python' }, repositoryTopics: { nodes: [] }, owner: { createdAt: ago(2000) }, defaultBranchRef: { target: { history: { totalCount: 500 } } }, ...o });
const FAKE = { stargazerCount: 689, forkCount: 0, createdAt: ago(9), issues: { totalCount: 0 }, pullRequests: { totalCount: 0 }, mentionableUsers: { totalCount: 1 }, owner: { createdAt: ago(20) }, defaultBranchRef: { target: { history: { totalCount: 12 } } } };
const REPOS = { 'a/agent': node('a/agent', 'An AI agent'), 'b/scan': node('b/scan', 'Finds a vulnerability'), 'c/boat': node('c/boat', 'A nice boat') };

function make(o = {}) {
  let now = NOW; const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hot-')); dirs.push(dir); const s = { runs: 0, calls: [], pages: [], known: 9000 };
  const n = new HotRepos({ dataDir: dir, clock: () => now,
    ask: async (x) => { s.runs++; s.prompt = x.prompt; if (o.noClaude) throw new Error('limit'); return { structured_output: { repos: [...x.prompt.matchAll(/^(\d+): (\S+)/gm)].map((m) => ({ item: Number(m[1]), area: m[2] === 'b/scan' ? 'both' : 'ai', text: `About ${m[2]}` })).concat({ item: 99, area: 'ai', text: 'Made up' }) } }; },
    fetcher: async (u, q) => { s.pages.push([u, q]); if (o.offline) throw new Error('offline'); return new Response(page(/trending\?since=daily/.test(u) ? [['a/agent', '1,234', 'today'], ['c/boat', '900', 'today']] : /weekly/.test(u) ? [['a/agent', '7,000', 'this week'], ['b/scan', '700', 'this week'], ['x"){y}/z', '9', 'today']] : [])); },
    run: async (args) => { s.calls.push(args); const q = args[2]; if (o.offline || (o.noFeed && q.includes('viewer'))) throw new Error('GitHub is signed out');
      if (q.includes('viewer')) { const r = (name, isPrivate = false) => ({ nameWithOwner: name, url: `https://github.com/${name}`, isPrivate, description: 'd', stargazerCount: 7, primaryLanguage: null }); return { data: { viewer: { following: { nodes: [{ login: 'amy', starredRepositories: { edges: [{ starredAt: ago(1), node: r('n/ew') }, { starredAt: ago(2), node: r('se/cret', true) }, { starredAt: ago(90), node: r('o/ld') }] } }] }, starredRepositories: { nodes: [{ ...r('m/ine'), releases: { nodes: [{ name: 'x', tagName: 'v2', publishedAt: ago(3), url: 'https://github.com/m/ine/releases/tag/v2' }] } }, { ...r('no/rel'), releases: { nodes: [] } }] } } } }; }
      if (q.includes('k0:')) return { data: { k0: { nodes: [node('k/nown', 'Security tool', { stargazerCount: s.known })] } } };
      if (q.includes('search(')) return { data: { security0: { nodes: [node('bad/radare2', 'Security tool for Windows', FAKE), node('new/tool', 'Pentest helper', { stargazerCount: 900, createdAt: ago(10) })] } } };
      return { data: Object.fromEntries([...q.matchAll(/(r\d+):repository\(owner:"([^"]+)",name:"([^"]+)"/g)].map((m) => [m[1], REPOS[`${m[2]}/${m[3]}`] ?? null])) }; } });
  return { n, s, dir, go: (h) => { now += h * H; } };
}

test('trending pages are read, and copies with bought stars are left out', () => {
  assert.deepEqual(trending(page([['a/b', '1,234', 'today'], ['c/d', '9', 'this week']]), 'daily').map((x) => [x.name, x.gain]), [['a/b', 1234], ['c/d', 9]]);
  assert.deepEqual(trending('<html>new design</html>', 'daily'), []);
  assert.ok(real(REPOS['a/agent'], NOW)); assert.ok(!real(node('x/y', 'z', FAKE), NOW)); assert.ok(!real({ ...REPOS['a/agent'], isPrivate: true }, NOW)); assert.ok(!real(node('x/y', '', { owner: null }), NOW));
});

test('AI and security repos are sorted, described once, and nothing is changed on GitHub', async () => {
  const { n, s, dir, go } = make(); await n.check(); const l = n.list();
  assert.deepEqual(l.ai.map((r) => [r.name, r.today, r.week, r.text]), [['a/agent', 1234, 0, 'About a/agent'], ['b/scan', 0, 700, 'About b/scan'], ['new/tool', 0, 0, 'About new/tool']]);
  assert.deepEqual(l.security.map((r) => r.name), ['b/scan']); assert.ok(!/radare2|boat|Made up/.test(JSON.stringify(l)));
  assert.deepEqual(l.feed.map((x) => [x.name, x.note]), [['n/ew', 'amy starred this'], ['m/ine', 'New version v2']]);
  for (const a of s.calls) { assert.deepEqual([a.length, a[0], a[1]], [3, 'graphql', '-f']); assert.doesNotMatch(a[2], /mutation|y\}/); } for (const [u, q] of s.pages) { assert.match(u, /^https:\/\/github\.com\/trending/); assert.deepEqual(q.headers, { 'User-Agent': 'claude-monitor' }); }
  assert.equal(l.unread, 0); n.markSeen(); const c = s.calls.length; await n.check(); assert.equal(s.calls.length, c);
  s.known += 400; go(24); await n.check(); assert.equal(n.data.repos.find((r) => r.name === 'k/nown').speed, 400); assert.equal(n.list().unread, 1); assert.equal(s.runs, 2); assert.doesNotMatch(s.prompt, /a\/agent/); // only the new one is described
  go(24); await n.check(); assert.equal(s.runs, 2); assert.ok(new HotRepos({ dataDir: dir }).list().ai.length);
});

test('it works without Claude, without your feed and without internet', async () => {
  const a = make({ noClaude: true }); await a.n.check(); assert.deepEqual(a.n.list().security.map((r) => [r.name, r.text]), [['b/scan', 'Finds a vulnerability'], ['new/tool', 'Pentest helper']]);
  a.go(7); await a.n.check(); assert.equal(a.s.runs, 1); a.go(7); await a.n.check(); assert.equal(a.s.runs, 2);
  const b = make({ noFeed: true }); await b.n.check(); assert.ok(b.n.list().ai.length); assert.match(b.n.list().feedProblem, /signed out/); assert.equal(b.n.list().problem, '');
  const c = make({ offline: true }); await c.n.check(); assert.match(c.n.list().problem, /signed out/); assert.equal(c.s.runs, 0);
});
