import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { GitHub } from '../lib/github.js';
import { Repos, nameFrom, norm } from '../lib/repos.js';

const dirs = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const SHA = 'a'.repeat(40);
const repo = (n, pushed = '2026-12-28T10:00:00Z') => ({ nameWithOwner: n, url: `https://github.com/${n}`, isPrivate: true, pushedAt: pushed, issues: { totalCount: 0 }, pullRequests: { totalCount: 2 } });

function fake({ fail } = {}) {
  const calls = [];
  const run = async (args) => {
    calls.push(args);
    if (fail?.()) throw new Error('signed out');
    const q = args[2] ?? '';
    if (args[0].startsWith('repos/')) return [{ timestamp: '2026-12-28T10:00:00Z', activity_type: 'push', ref: 'refs/heads/feat/x', actor: { login: 'amy' }, after: SHA }];
    if (q.includes('year:')) return { data: { viewer: { login: 'me', year: { contributionCalendar: { totalContributions: 3, weeks: [{ contributionDays: [{ date: '2026-12-27', contributionCount: 1 }, { date: '2026-12-28', contributionCount: 2 }] }] } },
      month: { commitContributionsByRepository: [{ repository: { nameWithOwner: 'Me/Mine' }, contributions: { totalCount: 5 } }], pullRequestContributionsByRepository: [], pullRequestReviewContributionsByRepository: [], issueContributionsByRepository: [] } } } };
    if (q.includes('repositories(')) return { data: { viewer: { repositories: { totalCount: 9, nodes: [repo('Org/App')] } } } };
    if (q.includes('object(')) return { data: Object.fromEntries([...q.matchAll(/(c\d+):/g)].map((m) => [m[1], { object: { messageHeadline: 'Fix it', url: 'https://github.com/x' } }])) };
    if (q.includes('pullRequests(states:OPEN,first')) return { data: { repository: { pullRequests: { nodes: [{ number: 1, title: 'T', url: 'u', isDraft: false, updatedAt: '2026-12-28T10:00:00Z', author: null }] } } } };
    return { data: Object.fromEntries([...q.matchAll(/(r\d+):repository\(owner:"([^"]+)",name:"([^"]+)"/g)].map((m) => [m[1], m[3] === 'gone' ? null : repo(m[3] === 'old' ? 'Org/New' : `${m[2]}/${m[3]}`)])) };
  };
  return { run, calls };
}

test('GitHub: joins your work, recent repos and clones, and only ever reads', async () => {
  const f = fake(); const g = new GitHub({ run: f.run });
  const d = await g.get(['org/old', 'org/gone', 'bad"){x}/y']);
  assert.deepEqual(d.repos.map((r) => r.name).sort(), ['Org/App', 'Org/New', 'me/mine'].sort());
  assert.equal(d.renamed['org/old'], 'org/new'); assert.equal(d.total, 3); assert.equal(d.days.length, 2);
  const app = d.repos.find((r) => r.name === 'Org/App');
  assert.deepEqual([app.last.who, app.last.branch, app.last.text], ['amy', 'feat/x', 'Fix it']);
  for (const c of f.calls) { const t = c.join(' '); assert.doesNotMatch(t, /mutation|-X|--method|bad"/); assert.ok(c[0] === 'graphql' || c.length === 1); }
  const n = f.calls.length; await g.get([]); assert.equal(f.calls.length, n); // kept for a while
  const r = await g.repo('Org/App'); assert.equal(r.prs[0].who, 'Someone'); assert.equal(await g.repo('Other/Repo'), null);
});

test('GitHub: a problem keeps the last data and says what is wrong', async () => {
  let bad = false, t = 0; const g = new GitHub({ run: fake({ fail: () => bad }).run, clock: () => t });
  await g.get([]); bad = true; t += 6 * 60_000;
  const d = await g.get([]); assert.equal(d.error, 'signed out'); assert.equal(d.login, 'me');
});

test('git folders: names, unpushed work, and which repo a chat works in', async () => {
  assert.equal(nameFrom('https://user:pw@github.com/A/b.c.git'), 'A/b.c'); assert.equal(nameFrom('git@github.com:A/b.git'), 'A/b'); assert.equal(nameFrom('https://gitlab.com/A/b.git'), null);
  assert.equal(norm('cd "/d/Work\\\\X"'), 'cd "d:/work/x"');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crepo-')); dirs.push(dir);
  const git = (d, ...a) => execFileSync('git', ['-C', d, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'ignore' });
  for (const n of ['shop', 'shop-api']) { const d = path.join(dir, n); fs.mkdirSync(d); git(d, 'init'); git(d, 'remote', 'add', 'origin', `https://github.com/Org/${n}.git`); fs.writeFileSync(path.join(d, 'a.txt'), '1'); }
  const r = new Repos(); const all = await r.find([dir]); await r.states();
  assert.deepEqual(all.map((x) => x.name).sort(), ['Org/shop', 'Org/shop-api']); assert.equal(all[0].state.changed, 1); assert.equal(all[0].state.ahead, null);
  const at = (...t) => r.forChat(dir, t.map(norm))?.label;
  assert.equal(at(path.join(dir, 'shop-api', 'x.js')), 'shop-api'); assert.equal(at('cd shop && npm test'), 'shop'); assert.equal(at('npm test'), undefined);
  assert.equal(at(path.join(dir, 'shop', 'a'), path.join(dir, 'shop-api', 'b'), path.join(dir, 'shop-api', 'c')), 'shop-api');
  assert.equal(r.forChat(path.join(dir, 'shop', 'src'), []).label, 'shop');
});

test('git folders: two searches at once share one list, so the state is never lost', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crepo-')); dirs.push(dir);
  const add = (n) => { fs.mkdirSync(path.join(dir, n)); execFileSync('git', ['-C', path.join(dir, n), 'init'], { stdio: 'ignore' }); fs.writeFileSync(path.join(dir, n, 'a.txt'), '1'); };
  add('one');
  const r = new Repos();
  const [a, b] = await Promise.all([r.find([dir]), r.find([dir])]);
  assert.equal(a, b); await r.states(); assert.equal(a[0].state.changed, 1);
  add('two');
  const c = await r.find([dir, path.join(dir, 'two')]); await r.states(); // a new folder is checked at once
  assert.deepEqual(c.map((x) => x.state?.changed), [1, 1]);
});

test('git folders: another order of the same folders does not search again', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crepo-')); dirs.push(dir);
  const r = new Repos(); let n = 0; const search = r.search; r.search = function (f) { n++; return search.call(this, f); };
  const inner = path.join(dir, 'x'); fs.mkdirSync(inner);
  const a = await r.find([dir, inner]); assert.equal(await r.find([inner, dir]), a); assert.equal(r.at > 0, true);
});
