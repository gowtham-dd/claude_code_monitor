// Keeps the daily summaries and ticket drafts, and writes them by itself in the evening.
// It only prepares. Nothing here can send anything to ClickUp.
import fs from 'node:fs';
import path from 'node:path';
import { midnight } from './queries.js';
import { readFile, writeFile } from './store.js';

const KEEP = 45, TRIES = 3, AGAIN = 10 * 60_000, BACK = 7;
const two = (n) => String(n).padStart(2, '0');
export const isoOf = (t) => { const d = new Date(t); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
/** How many days ago: "today", "yesterday" or a date. Null if it is not a day this can work with. */
export function daysBack(day, now) {
  if (day === undefined || day === 'today') return 0;
  if (day === 'yesterday') return 1;
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(day), n = m && Math.round((midnight(now) - new Date(+m[1], m[2] - 1, +m[3])) / 86_400_000);
  return m && n >= 0 && n <= 31 ? n : null;
}

/** True if a path is this folder or something in it. */
export const within = (dir, p) => { const r = path.relative(dir.toLowerCase(), String(p ?? '').toLowerCase()); return !!p && !/^\.\.([\\/]|$)/.test(r) && !path.isAbsolute(r); };

export class Evening {
  /** last(iso): time of the latest message of that day, or 0. write(iso), draft(iso): do the work. sent(iso): tickets already uploaded. */
  constructor({ dataDir, last, write, draft, sent, toast = () => {}, changed = () => {}, clock = Date.now }) {
    Object.assign(this, { file: path.join(dataDir, 'days.json'), last, write, draft, sent, toast, changed, clock, running: null });
    this.data = readFile(this.file, { settings: { on: true, at: '21:00', morning: true }, since: isoOf(clock()), days: {} });
  }
  save() {
    const old = Object.keys(this.data.days).sort().slice(0, -KEEP);
    for (const k of old) delete this.data.days[k];
    writeFile(this.file, this.data);
  }
  get settings() { return this.data.settings; }
  set(b) {
    if (b.at !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(b.at)) throw new Error('That is not a time.');
    for (const k of ['on', 'morning']) if (typeof b[k] === 'boolean') this.settings[k] = b[k];
    if (typeof b.folder === 'string') {
      const f = b.folder.trim().slice(0, 260);
      if (f && !(path.isAbsolute(f) && fs.statSync(f, { throwIfNoEntry: false })?.isDirectory())) throw new Error('That folder was not found.');
      this.settings.folder = f && path.resolve(f);
    }
    if (b.at) this.settings.at = b.at;
    // Days from before it was switched on again are not written afterwards.
    if (b.on === true) this.data.since = isoOf(this.clock());
    this.save(); this.changed();
    return this.settings;
  }
  day(iso) { return this.data.days[iso] ?? {}; }
  put(iso, patch) { this.data.days[iso] = { ...this.data.days[iso], ...patch }; this.save(); }

  /** Remembers under which ticket the user put a product. */
  home(names, id) {
    const all = Object.entries(this.data.homes ?? {});
    for (const n of (Array.isArray(names) ? names : []).slice(0, 8)) if (typeof n === 'string' && n && id) { const i = all.findIndex(([k]) => k === n); if (i >= 0) all.splice(i, 1); all.push([n.slice(0, 110), id]); }
    this.data.homes = Object.fromEntries(all.slice(-200)); this.save();
  }

  /** Today after the set time, otherwise the last working day that was missed because the PC was off. */
  due() {
    const now = this.clock(), [h, m] = this.settings.at.split(':').map(Number), at = new Date(now).setHours(h, m, 0, 0);
    if (now >= at && this.last(isoOf(now))) return isoOf(now);
    for (let back = 1; back <= BACK; back++) { const iso = isoOf(midnight(now, back)); if (iso < this.data.since) return null; if (this.last(iso)) return iso; }
    return null;
  }
  /** Called often. Does something at most once a day, apart from retries. */
  async step() {
    if (this.running || !this.settings.on) return;
    const iso = this.due(), d = iso && this.day(iso);
    if (!iso || d.auto || this.clock() < (d.next ?? 0)) return;
    const last = this.last(iso);
    if (!last) return;
    if (this.sent(iso).length) return this.put(iso, { auto: 'skipped' });
    this.running = iso; this.changed();
    try {
      if (!(d.summary?.at >= last)) await this.write(iso);
      if (this.day(iso).summary) {
        let ticketError = '';
        if (!this.day(iso).tickets) try { await this.draft(iso); } catch (e) { if (this.stopped) throw e; ticketError = e.message; }
        this.put(iso, { auto: 'ready', seen: false, ticketError, error: '', next: 0 });
        const n = this.day(iso).tickets?.length ?? 0;
        // No project names, because an alert can appear while you share your screen.
        this.toast('Your daily summary is ready', n ? `${n} ${n === 1 ? 'ticket is' : 'tickets are'} prepared. Nothing goes to ClickUp until you press Update.` : 'Open Claude Monitor to read it.');
      } else this.put(iso, { auto: 'skipped' });
    } catch (e) {
      if (this.stopped) return; // the monitor was turned off meanwhile, so this was no real try
      const tries = (d.tries ?? 0) + 1;
      this.put(iso, { tries, error: e.message, next: this.clock() + AGAIN, ...(tries >= TRIES && { auto: 'failed', seen: false }) });
      if (tries >= TRIES) this.toast('Your daily summary could not be written', 'Open Claude Monitor to try again.');
    } finally { this.running = null; this.changed(); }
  }
  /** The newest draft you have not looked at yet. */
  waiting() {
    const from = isoOf(midnight(this.clock(), BACK)), k = Object.keys(this.data.days).sort().reverse().find((x) => x >= from && ['ready', 'failed'].includes(this.data.days[x].auto));
    return k && !this.data.days[k].seen && !this.sent(k).length ? { day: k, state: this.data.days[k].auto, tickets: this.data.days[k].tickets?.length ?? 0 } : null;
  }
  look(iso) { if (this.day(iso).auto && !this.day(iso).seen) this.put(iso, { seen: true }); }

  // ---- the plan in the morning
  planDue() { const now = this.clock(); return this.settings.morning && new Date(now).getHours() >= 5 && this.data.plan !== isoOf(now); }
  planSeen() { const iso = isoOf(this.clock()); if (this.data.plan === iso) return; this.data.plan = iso; this.save(); this.changed(); }
  /** True once a day, so the page is never opened twice. */
  openOnce() { const iso = isoOf(this.clock()); if (!this.planDue() || this.data.opened === iso) return false; this.data.opened = iso; this.save(); return true; }
}
