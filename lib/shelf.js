// How you sorted your chats: pinned, finished, your own names, and the project each one is about.
// Nothing here changes Claude's own files.
import path from 'node:path';
import { readFile, writeFile } from './store.js';

const RANK = 3; // above the names Claude Code gives
const STALE = 2 * 3_600_000;
const words = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

export class Shelf {
  constructor(db, dataDir, clock = Date.now) {
    Object.assign(this, { file: path.join(dataDir, 'chats.json'), clock });
    this.data = readFile(this.file, { marks: {}, auto: {} });
    this.q = { stub: db.prepare('INSERT OR IGNORE INTO sessions(id) VALUES(?)'), get: db.prepare('SELECT title, title_rank FROM sessions WHERE id=?'), set: db.prepare('UPDATE sessions SET title=?, title_rank=? WHERE id=?') };
    // The database can be made again from Claude's files. Your names are put back then.
    for (const [id, m] of Object.entries(this.data.marks)) if (m.name) { this.q.stub.run(id); this.q.set.run(m.name, RANK, id); }
  }
  save() { writeFile(this.file, this.data); }

  /** b: any of pin, done, name, place. An empty name or place goes back to the automatic one. */
  mark(id, b) {
    const m = { ...this.data.marks[id] };
    if (typeof b.pin === 'boolean') { if (b.pin) m.pin = this.clock(); else delete m.pin; }
    if (typeof b.done === 'boolean') { if (b.done) { m.done = this.clock(); delete m.pin; } else delete m.done; }
    if (typeof b.place === 'string') { const p = words(b.place, 260); if (p) m.place = p; else delete m.place; }
    if (typeof b.name === 'string') {
      const name = words(b.name, 140), row = this.q.get.get(id);
      if (name) { if (!m.name) m.was = [row?.title ?? null, row?.title_rank ?? 0]; m.name = name; this.q.set.run(name, RANK, id); } else if (m.name) { this.q.set.run(m.was?.[0] ?? null, m.was?.[1] ?? 0, id); delete m.name; delete m.was; }
    }
    if (Object.keys(m).length) this.data.marks[id] = m; else delete this.data.marks[id];
    this.save();
  }
  /** A finished chat comes back by itself when it is used again. */
  view(s) {
    const m = this.data.marks[s.id] ?? {}, place = m.place ?? this.data.auto[s.id]?.[0] ?? s.project;
    return { ...s, place, pin: m.pin ?? 0, done: !!m.done && (s.last_ts ?? 0) <= m.done, named: !!m.name, moved: !!m.place };
  }
  placeOf(s) { return this.data.marks[s.id]?.place ?? this.data.auto[s.id]?.[0] ?? s.project; }

  /** True if the project of some chat was never looked up, or long before its latest message. */
  stale(rows) { return rows.some((s) => { const a = this.data.auto[s.id]; return !a || (s.last_ts ?? 0) - a[1] > STALE; }); }
  learn(rows, places) {
    const now = this.clock(), was = JSON.stringify(Object.entries(this.data.auto).map(([k, [p]]) => [k, p]));
    for (const s of rows) this.data.auto[s.id] = [places.get(s.id) ?? s.project ?? '', now];
    this.save();
    return was !== JSON.stringify(Object.entries(this.data.auto).map(([k, [p]]) => [k, p]));
  }
}
