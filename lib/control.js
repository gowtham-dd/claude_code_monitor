// Ends chats that are open in other windows, and moves chats out of Claude's history and back.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** Ends one Claude program. The start time must match too, so a reused number can never hit another program.
 * Programs it started, such as a dev server, are left alone. */
export function endProcess({ pid, start }) {
  if (process.platform !== 'win32') return Promise.reject(new Error('Ending chats of other windows works only on Windows.'));
  if (!Number.isInteger(pid) || pid <= 0 || !/^\d{15,20}$/.test(start ?? '')) return Promise.reject(new Error('Claude Code did not say which program this chat is. Close it in its own window.'));
  const script = `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if (-not $p) { 'gone'; exit }; if ($p.StartTime.ToFileTimeUtc() -ne ${start}) { 'other'; exit }; $p.Kill(); if ($p.WaitForExit(5000)) { 'ended' } else { 'still' }`;
  return new Promise((ok, no) => {
    const c = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 20_000 });
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.on('error', no);
    c.on('close', () => (/ended|gone/.test(out) ? ok() : no(new Error('Windows could not end this chat. Close it in its own window.'))));
  });
}

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function move(from, to) {
  for (let i = 0; ; i++) {
    try { fs.renameSync(from, to); return; } catch (e) { if (i > 8 || !['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e; }
    await wait(250); // Windows can hold a file for a moment after its program ended
  }
}

/** Removed chats are only moved, on the same drive, so each one can be put back. */
export class Bin {
  constructor(claudeDir) { this.root = path.join(claudeDir, 'projects'); this.dir = path.join(claudeDir, 'removed-by-claude-monitor'); this.busy = new Set(); }

  list() {
    let names;
    try { names = fs.readdirSync(this.dir); } catch { return []; }
    return names.filter((n) => ID.test(n)).flatMap((n) => { try { return [{ ...JSON.parse(fs.readFileSync(path.join(this.dir, n, 'about.json'), 'utf8')), id: n }]; } catch { return []; } }).sort((a, b) => b.at - a.at);
  }
  ids() { return new Set(this.list().map((x) => x.id)); }

  async remove(id, about) {
    if (!ID.test(id)) throw new Error('Bad id');
    return this.once(id, async () => {
      const box = path.join(this.dir, id);
      const items = fs.readdirSync(this.root, { withFileTypes: true }).filter((d) => d.isDirectory()).flatMap((d) => [`${id}.jsonl`, id].filter((n) => fs.existsSync(path.join(this.root, d.name, n))).map((n) => [d.name, n]));
      if (!items.length) throw new Error('No saved files were found for this chat.');
      if (fs.existsSync(path.join(box, 'about.json'))) throw new Error('This chat was already removed.');
      fs.mkdirSync(box, { recursive: true });
      // Written first: if anything stops halfway, the note says where every part belongs.
      fs.writeFileSync(path.join(box, 'about.json'), JSON.stringify({ title: about.title, project: about.project, at: Date.now(), items }));
      const done = [];
      try {
        for (const [d, n] of items) { fs.mkdirSync(path.join(box, d), { recursive: true }); await move(path.join(this.root, d, n), path.join(box, d, n)); done.push([d, n]); }
      } catch (e) {
        for (const [d, n] of done) await move(path.join(box, d, n), path.join(this.root, d, n));
        this.clean(box, items);
        throw new Error(`The chat could not be removed (${e.code ?? e.message}). Nothing was changed.`);
      }
    });
  }

  async restore(id) {
    if (!ID.test(id)) throw new Error('Bad id');
    return this.once(id, async () => {
      const box = path.join(this.dir, id), about = this.list().find((x) => x.id === id);
      if (!about) throw new Error('This chat is not in the removed list.');
      const safe = (s) => typeof s === 'string' && s && s !== '..' && s !== '.' && path.basename(s) === s;
      if (!about.items.every(([d, n]) => safe(d) && (n === id || n === `${id}.jsonl`))) throw new Error('The note of this chat is damaged.');
      const left = about.items.filter(([d, n]) => fs.existsSync(path.join(box, d, n)));
      if (left.some(([d, n]) => fs.existsSync(path.join(this.root, d, n)))) throw new Error('A chat with the same id is already in your history.');
      for (const [d, n] of left) { fs.mkdirSync(path.join(this.root, d), { recursive: true }); await move(path.join(box, d, n), path.join(this.root, d, n)); }
      this.clean(box, about.items);
    });
  }

  /** Removes the note and empty folders only. rmdir refuses a folder that still holds something. */
  clean(box, items) {
    fs.rmSync(path.join(box, 'about.json'), { force: true });
    for (const d of new Set(items.map(([x]) => x))) try { fs.rmdirSync(path.join(box, d)); } catch { /* not there */ }
    try { fs.rmdirSync(box); } catch { /* still holds something */ }
  }

  async once(id, fn) {
    if (this.busy.has(id)) throw new Error('This chat is already being moved.');
    this.busy.add(id);
    try { return await fn(); } finally { this.busy.delete(id); }
  }
}
