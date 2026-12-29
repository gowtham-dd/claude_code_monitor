// The git folders on this PC: which GitHub repo each one is, what is not pushed yet, and
// which one a chat is working in. Git is only asked to look, never to change anything.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { each } from './github.js';

const git = (dir, args) => new Promise((ok) => {
  execFile('git', ['--no-optional-locks', '-C', dir, ...args], { windowsHide: true, timeout: 8000, maxBuffer: 20 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (e, out) => ok(e ? null : out));
});
export const nameFrom = (url) => String(url ?? '').trim().match(/github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i)?.[1] ?? null;
/** One way of writing a path, whichever program wrote it. */
export const norm = (s) => String(s ?? '').replace(/[\\/]+/g, '/').replace(/(^|[\s"'=])\/([a-z])\//gi, '$1$2:/').toLowerCase();

export class Repos {
  constructor({ clock = Date.now } = {}) { Object.assign(this, { clock, list: [], at: -Infinity, key: '', finding: null, stateAt: -Infinity, busy: null }); }

  /** Repos in, or directly inside, the folders you use Claude in. */
  find(folders) {
    // One search at a time: a second one would replace the list while git is still answering.
    this.finding ??= this.search(folders).finally(() => { this.finding = null; });
    return this.finding;
  }

  async search(folders) {
    const key = [...folders].sort().join('|'); // the order changes whenever another chat is active
    if (key === this.key && this.clock() - this.at < 10 * 60_000) return this.list;
    const dirs = new Map();
    const add = (d) => { if (fs.existsSync(path.join(d, '.git'))) dirs.set(norm(d), d); };
    for (const f of folders) {
      for (let d = f, up = path.dirname(d); ; d = up, up = path.dirname(d)) { add(d); if (up === d) break; }
      try { for (const e of fs.readdirSync(f, { withFileTypes: true })) if (e.isDirectory()) add(path.join(f, e.name)); } catch { /* folder is gone */ }
    }
    const old = new Map(this.list.map((r) => [r.key, r]));
    this.list = await each([...dirs], 6, async ([k, dir]) => ({ ...old.get(k), key: k, dir, label: path.basename(dir), name: nameFrom(await git(dir, ['remote', 'get-url', 'origin'])) }));
    if (this.list.some((r) => r.state === undefined)) this.stateAt = -Infinity;
    this.key = key; this.at = this.clock();
    return this.list;
  }

  async states() {
    if (this.clock() - this.stateAt < 60_000) return;
    this.busy ??= each(this.list, 6, async (r) => {
      const out = await git(r.dir, ['status', '--porcelain=v2', '--branch']);
      if (out == null) { r.state = null; return; }
      const ab = out.match(/^# branch\.ab \+(\d+) -(\d+)/m);
      r.state = { branch: out.match(/^# branch\.head (.+)$/m)?.[1] ?? '', ahead: ab ? +ab[1] : null, changed: out.split('\n').filter((l) => /^[12u?] /.test(l)).length };
    }).finally(() => { this.stateAt = this.clock(); this.busy = null; });
    await this.busy;
  }

  /** touched: files and commands a chat used, oldest first. */
  forChat(project, touched) {
    const home = norm(project);
    const scores = new Map();
    const inside = this.list.filter((r) => r.key.startsWith(`${home}/`));
    touched.slice(-40).forEach((text, i) => {
      const t = `${text}/`;
      const hits = this.list.filter((r) => t.includes(`${r.key}/`) || new RegExp(`${r.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'\\s]`).test(text) || (inside.includes(r) && new RegExp(`(^|[\\s"'=])(\\./)?${r.label.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(/|["'\\s]|$)`).test(text)));
      // The deepest folder counts, and newer steps count more.
      const best = hits.sort((a, b) => b.key.length - a.key.length)[0];
      if (best) scores.set(best, (scores.get(best) ?? 0) + 1 + i / 20);
    });
    return [...scores].sort((a, b) => b[1] - a[1])[0]?.[0] ?? this.list.filter((r) => home === r.key || home.startsWith(`${r.key}/`)).sort((a, b) => b.key.length - a.key.length)[0] ?? null;
  }
}
