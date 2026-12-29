// Finds old chats by what was said in them. The text is read from Claude's files when you
// search, kept only in memory, and dropped again when you have not searched for a while.
import fs from 'node:fs';
import path from 'node:path';
import { eachChunk, listTranscripts } from './reader.js';
import { itemsFrom } from './feed.js';

const KEEP_MS = 15 * 60_000;
const MAIN = /([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/;
const COMMON = new Set(`a an the and or but if of to in on at for from by with about into over is are was were be been am do does did done has have had will would can could should may might
i me my we us our you your it its he she they them their this that these those there here what which who whom when where why how all any some not no yes ok please chat chats session claude find show tell search look see`.split(/\s+/));
// People paste keys into chats. They must not appear in a list on the screen.
const SECRET = /\b(?:pk|sk|rk|gh[pousr]|github_pat|glpat|xox[abprs]|AKIA|AIza|eyJ)[\w.-]{14,}/g;
export const hideKeys = (s) => s.replace(SECRET, '[key hidden]');

/** The words that matter, without endings, so that "fixed" also finds "fix". */
export function wordsOf(query) {
  const all = [...new Set(String(query).toLowerCase().match(/[\p{L}\p{N}]+(?:[-_.][\p{L}\p{N}]+)*/gu) ?? [])];
  const real = all.filter((w) => !COMMON.has(w) && (w.length > 1 || /\p{N}/u.test(w)));
  return (real.length ? real : all).slice(0, 12).map((w) => (/^[a-z]{5,}$/.test(w) ? w.replace(/(?:ing|ed|es|s)$/, '') : w));
}
/** Where a word starts in a text, or -1. Short words must match in full, apart from their ending. */
function find(low, w) {
  for (let i = low.indexOf(w); i !== -1; i = low.indexOf(w, i + 1)) {
    if (i && /[\p{L}\p{N}]/u.test(low[i - 1])) continue;
    if (w.length > 3 || /^(?:e?s|ed|ing)?(?![\p{L}\p{N}])/u.test(low.slice(i + w.length, i + w.length + 4))) return i;
  }
  return -1;
}
const around = (text, at) => {
  const from = Math.max(0, at - 70), t = text.slice(from, from + 260).replace(/\s+/g, ' ').trim();
  return `${from ? '…' : ''}${from ? t.replace(/^\S*\s/, '') : t}${from + 260 < text.length ? '…' : ''}`;
};

const SIGNS = ['.git', 'package.json', 'requirements.txt', 'pyproject.toml', 'README.md', 'docker-compose.yml', 'Dockerfile', 'pom.xml', 'go.mod'];
/** The projects inside a folder that is only a place to keep projects in. Nothing if the folder is a project itself. */
export function inside(dir) {
  try {
    if (['.git', 'package.json', 'pyproject.toml'].some((x) => fs.existsSync(path.join(dir, x)))) return [];
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && !/^(\.|_|node_modules$)/.test(d.name)).map((d) => d.name).filter((n) => SIGNS.some((x) => fs.existsSync(path.join(dir, n, x))) || holds(path.join(dir, n)));
  } catch { return []; }
}
const holds = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).some((d) => d.isDirectory() && !d.name.startsWith('.') && SIGNS.slice(0, 6).some((x) => fs.existsSync(path.join(dir, d.name, x)))); } catch { return false; } };

export class Search {
  constructor(root, { clock = Date.now } = {}) { Object.assign(this, { root, clock, files: new Map(), at: 0, reading: null, ready: false }); }

  /** Reads what was added since last time. The first time reads everything. */
  load(chats = []) {
    this.at = this.clock();
    this.reading ??= this.read(new Map(chats.map((s) => [s.id, s.project]))).finally(() => { this.reading = null; });
    return this.reading;
  }
  async read(projects) {
    const kids = new Map(), kidsOf = (p) => kids.get(p) ?? kids.set(p, new Map(inside(p).map((n) => [n.toLowerCase(), n]))).get(p);
    for (const f of listTranscripts(this.root)) {
      const id = f.path.match(MAIN)?.[1];
      if (!id) continue;
      let c = this.files.get(f.path);
      if (!c || f.size < c.offset) c = { id, offset: 0, rows: [], seen: new Set(), named: new Map(), st: { tasks: new Map(), asked: new Set() } };
      this.files.set(f.path, c);
      if (f.size === c.offset) continue;
      const project = projects.get(id), under = project && kidsOf(project).size ? { mark: path.basename(project), kids: kidsOf(project), project } : null;
      if (under) c.under = under;
      try { c.offset = await eachChunk(f.path, c.offset, f.size, (data) => { this.chunk(c, data); if (c.under) this.mentions(c, data); }); } catch (e) { if (!['ENOENT', 'EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e; }
    }
    this.ready = true;
  }
  /** Files can be hundreds of MB, so only lines that can hold a message are looked at. */
  chunk(c, data) {
    const next = (mark, from) => { const i = data.indexOf(mark, from); return i === -1 ? Infinity : i; };
    let a = next('"type":"text"', 0), b = next('"role":"user","content":"', 0);
    while (a !== Infinity || b !== Infinity) {
      const hit = Math.min(a, b), from = data.lastIndexOf(10, hit) + 1, to = data.indexOf(10, hit);
      try {
        const o = JSON.parse(data.toString('utf8', from, to));
        if (!o.isSidechain && (o.type === 'user' || o.type === 'assistant') && !c.seen.has(o.uuid)) for (const x of itemsFrom(o, c.st)) {
          if (x.kind !== 'ask' && (x.kind !== 'say' || x.note)) continue;
          c.seen.add(o.uuid);
          c.rows.push({ ts: x.ts, you: x.kind === 'ask', text: x.text, low: x.text.toLowerCase() });
        }
      } catch { /* not a record we understand */ }
      if (a < to) a = next('"type":"text"', to);
      if (b < to) b = next('"role":"user","content":"', to);
    }
  }
  /** Counts which project inside the chat's folder its paths point to. */
  mentions(c, data) {
    const { mark, kids } = c.under;
    for (let i = data.indexOf(mark); i !== -1; i = data.indexOf(mark, i + mark.length)) {
      const name = data.toString('utf8', i + mark.length, i + mark.length + 80).match(/^(?:\\{1,4}|\/)([^\\/"'`<>|:*?\n]+)/)?.[1]?.trim().toLowerCase();
      if (kids.has(name)) c.named.set(name, (c.named.get(name) ?? 0) + 1);
    }
  }
  /** chat -> the folder of the project it is really about, for chats that were opened one folder higher. */
  places() {
    const out = new Map();
    for (const c of this.files.values()) {
      if (!c.under) continue;
      const top = [...c.named].sort((a, b) => b[1] - a[1]), all = top.reduce((n, [, x]) => n + x, 0);
      out.set(c.id, top.length && top[0][1] >= 10 && top[0][1] / all >= 0.6 ? path.join(c.under.project, c.under.kids.get(top[0][0])) : c.under.project);
    }
    return out;
  }
  /** Forgets everything when nobody searched for a while. */
  tidy() { if (!this.reading && this.files.size && this.clock() - this.at > KEEP_MS) { this.files.clear(); this.ready = false; } }

  /** chats: [{ id, title, project }]. Best first, each with the message that fits best. */
  async find(query, chats, max = 60) {
    const words = wordsOf(query);
    if (!words.length) return [];
    await this.load(chats);
    const rows = new Map();
    for (const c of this.files.values()) rows.set(c.id, [...(rows.get(c.id) ?? []), ...c.rows]);
    // A word that is in few chats says more than one that is in all of them.
    const hits = chats.map((s) => {
      const head = `${s.title} ${s.project ?? ''}`.toLowerCase(), mine = rows.get(s.id) ?? [];
      return { s, head: words.map((w) => find(head, w) !== -1), rows: mine.map((r) => ({ r, at: words.map((w) => find(r.low, w)) })).filter((x) => x.at.some((i) => i !== -1)) };
    }).filter((x) => x.rows.length || x.head.some(Boolean));
    const weight = words.map((_, i) => Math.log(1 + chats.length / (1 + hits.filter((h) => h.head[i] || h.rows.some((x) => x.at[i] !== -1)).length)) + 0.2);
    const total = weight.reduce((n, w) => n + w, 0);
    return hits.flatMap(({ s, head, rows: found }) => {
      const sum = (yes) => weight.reduce((n, w, i) => n + (yes(i) ? w : 0), 0) / total;
      const all = sum((i) => head[i] || found.some((x) => x.at[i] !== -1));
      if (all < (words.length > 2 ? 0.55 : 0.999)) return [];
      let best = null;
      for (const x of found) { const n = sum((i) => x.at[i] !== -1) + (x.r.you ? 0.03 : 0); if (!best || n >= best.n) best = { n, x }; }
      return [{ id: s.id, score: all + (best?.n ?? 0) * 1.5 + sum((i) => head[i]) + Math.min(0.3, found.length / 100), count: found.length, ...(best && { ts: best.x.r.ts, you: best.x.r.you, text: hideKeys(around(best.x.r.text, Math.min(...best.x.at.filter((i) => i !== -1)))) }) }];
    }).sort((a, b) => b.score - a.score).slice(0, max);
  }
}
