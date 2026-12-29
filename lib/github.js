// Reads GitHub through its own program, gh, which is already signed in on this PC.
// This file never sees the sign-in and only ever asks questions; it changes nothing.
import { execFile } from 'node:child_process';

const NAME = /^[\w.-]+\/[\w.-]+$/, SHA = /^[0-9a-f]{40}$/, DAY = 86_400_000;

export function runGh(args) {
  return new Promise((resolve, reject) => {
    execFile('gh', ['api', ...args], { maxBuffer: 30 * 1024 * 1024, windowsHide: true, timeout: 40_000, env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' } }, (e, out, err) => {
      let j;
      try { j = JSON.parse(out); } catch { /* below */ }
      if (j && (!e || j.data)) return resolve(j); // a missing repo is reported beside the good data
      if (e?.code === 'ENOENT') return reject(new Error('The GitHub program (gh) is not installed. Get it from cli.github.com, then run: gh auth login'));
      if (/auth login|HTTP 401|Bad credentials/i.test(err)) return reject(new Error('GitHub is signed out on this PC. Open a terminal and run: gh auth login'));
      reject(new Error(/rate limit/i.test(err) ? 'GitHub asks us to wait a while before checking again.' : /HTTP 40[34]/.test(err) ? 'GitHub does not let this account see that.' : 'GitHub did not answer. Check your internet connection.'));
    });
  });
}

/** Does the work a few at a time. */
export async function each(list, n, fn) {
  const out = new Array(list.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => { while (i < list.length) { const k = i++; out[k] = await fn(list[k], k); } }));
  return out;
}

const INFO = 'nameWithOwner url isPrivate pushedAt issues(states:OPEN){totalCount} pullRequests(states:OPEN){totalCount}';
const info = (r) => ({ name: r.nameWithOwner, url: r.url, private: r.isPrivate, pushed: Date.parse(r.pushedAt) || 0, issues: r.issues.totalCount, prs: r.pullRequests.totalCount });
const branch = (ref) => String(ref ?? '').replace(/^refs\/(heads|tags)\//, '');
const pushOf = (a) => ({ at: Date.parse(a.timestamp), who: a.actor?.login ?? 'Someone', kind: a.activity_type, branch: branch(a.ref), sha: a.after });

export class GitHub {
  constructor({ run = runGh, every = 5 * 60_000, clock = Date.now } = {}) {
    Object.assign(this, { run, every, clock, data: null, error: null, tried: -Infinity, busy: null, details: new Map() });
  }

  query(q) { return this.run(['graphql', '-f', `query=${q}`]).then((j) => { if (!j.data) throw new Error('GitHub did not answer. Check your internet connection.'); return j.data; }); }

  /** local: names of the repos cloned on this PC. */
  async get(local = [], force = false) {
    const age = this.clock() - this.tried;
    if (age >= (force || this.error ? 15_000 : this.every) || this.busy) {
      this.busy ??= this.load(local).catch((e) => { this.error = e.message; }).finally(() => { this.busy = null; });
      await this.busy;
    }
    return { ...this.data, error: this.error };
  }

  async load(local) {
    this.tried = this.clock();
    const by = (k) => `${k}ContributionsByRepository(maxRepositories:50){repository{nameWithOwner} contributions{totalCount}}`;
    const [me, recent] = await Promise.all([
      this.query(`{viewer{login year:contributionsCollection{contributionCalendar{totalContributions weeks{contributionDays{date contributionCount}}}} month:contributionsCollection(from:"${new Date(this.clock() - 30 * DAY).toISOString()}"){${['commit', 'pullRequest', 'pullRequestReview', 'issue'].map(by).join(' ')}}}}`),
      this.query(`{viewer{repositories(first:24,orderBy:{field:PUSHED_AT,direction:DESC},affiliations:[OWNER,COLLABORATOR,ORGANIZATION_MEMBER],ownerAffiliations:[OWNER,COLLABORATOR,ORGANIZATION_MEMBER]){totalCount nodes{${INFO}}}}}`),
    ]);
    const v = me.viewer, mine = new Map();
    for (const [k, field] of [['commits', 'commit'], ['pulls', 'pullRequest'], ['reviews', 'pullRequestReview'], ['opened', 'issue']]) {
      for (const x of v.month[`${field}ContributionsByRepository`]) { const n = x.repository.nameWithOwner; mine.set(n, { ...mine.get(n), [k]: x.contributions.totalCount }); }
    }
    const repos = new Map(recent.viewer.repositories.nodes.filter(Boolean).map((r) => [r.nameWithOwner.toLowerCase(), info(r)]));
    const renamed = new Map(); // a clone can still use an old name
    const need = [...new Set([...mine.keys(), ...local].filter((n) => NAME.test(n)).map((n) => n.toLowerCase()))].filter((n) => !repos.has(n));
    for (let i = 0; i < need.length; i += 20) {
      const part = need.slice(i, i + 20);
      const d = await this.query(`{${part.map((n, k) => { const [o, r] = n.split('/'); return `r${k}:repository(owner:"${o}",name:"${r}"){${INFO}}`; }).join(' ')}}`).catch(() => ({}));
      part.forEach((n, k) => { const r = d[`r${k}`]; if (r) { const x = info(r); repos.set(x.name.toLowerCase(), x); renamed.set(n, x.name.toLowerCase()); } });
    }
    const all = [...repos.values()].sort((a, b) => b.pushed - a.pushed);
    for (const r of all) r.me = mine.get(r.name) ?? null;
    // Who pushed last, and what.
    await each(all, 8, async (r) => { const a = await this.run([`repos/${r.name}/activity?per_page=1`]).catch(() => []); if (Array.isArray(a) && a[0]) r.last = pushOf(a[0]); });
    await this.titles(all.filter((r) => r.last).map((r) => ({ repo: r.name, push: r.last })));
    const days = v.year.contributionCalendar.weeks.flatMap((w) => w.contributionDays.map((d) => ({ date: d.date, n: d.contributionCount })));
    this.data = { login: v.login, total: v.year.contributionCalendar.totalContributions, count: recent.viewer.repositories.totalCount, days, repos: all, renamed: Object.fromEntries(renamed), at: this.clock() };
    this.error = null;
  }

  /** Adds the commit message to each push. */
  async titles(list) {
    const ok = list.filter((x) => NAME.test(x.repo) && SHA.test(x.push.sha) && !/^0+$/.test(x.push.sha));
    const parts = [];
    for (let i = 0; i < ok.length; i += 25) parts.push(ok.slice(i, i + 25));
    await Promise.all(parts.map(async (part) => {
      const d = await this.query(`{${part.map((x, k) => { const [o, r] = x.repo.split('/'); return `c${k}:repository(owner:"${o}",name:"${r}"){object(oid:"${x.push.sha}"){... on Commit{messageHeadline url}}}`; }).join(' ')}}`).catch(() => ({}));
      part.forEach((x, k) => { const c = d[`c${k}`]?.object; if (c) { x.push.text = c.messageHeadline; x.push.url = c.url; } });
    }));
  }

  /** The latest pushes on any branch, and the open pull requests, of one repo we already listed. */
  async repo(name) {
    const r = this.data?.repos.find((x) => x.name === name);
    if (!r) return null;
    const old = this.details.get(name);
    if (old && this.clock() - old.at < 120_000) return old;
    const [o, n] = name.split('/');
    const [acts, d] = await Promise.all([this.run([`repos/${name}/activity?per_page=30`]),
      this.query(`{repository(owner:"${o}",name:"${n}"){pullRequests(states:OPEN,first:30,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{number title url isDraft updatedAt author{login}}}}}`)]);
    const pushes = acts.map(pushOf);
    await this.titles(pushes.map((push) => ({ repo: name, push })));
    const out = { name, url: r.url, at: this.clock(), pushes, prs: (d.repository?.pullRequests.nodes ?? []).map((p) => ({ n: p.number, title: p.title, url: p.url, draft: p.isDraft, at: Date.parse(p.updatedAt), who: p.author?.login ?? 'Someone' })) };
    this.details.set(name, out);
    return out;
  }
}
