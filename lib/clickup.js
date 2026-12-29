// Turns the daily summary into ClickUp tickets. Reading happens when you ask for a draft.
// Tickets are created only by send(), which runs when you press the upload button, and by
// add(), change() and remove(), which run when you use the ClickUp page.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const API = 'https://api.clickup.com/api/v2';
const clean = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const ended = (t) => t === 'done' || t === 'closed';
const two = (n) => String(n).padStart(2, '0');
const dayOf = (ms) => { const d = new Date(Number(ms)); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
/** A ticket as the page needs it. ClickUp leaves out parts in some answers, such as the project of a subtask. Those are taken from base. */
const ticketOf = (k, base = {}) => {
  const has = (key, make, name) => (k[key] === undefined ? base[name] : make(k[key]));
  return { id: k.id ?? base.id, title: k.name ?? base.title, list: k.list?.id ?? base.list, team: k.team_id ?? base.team, place: !k.list ? base.place ?? '' : !k.folder || k.folder.hidden ? k.list.name ?? '' : `${k.folder.name} / ${k.list.name}`, space: k.space?.id ?? base.space, parent: has('parent', (x) => x, 'parent') ?? null,
    status: k.status?.status ?? base.status, type: k.status?.type ?? base.type, open: k.status ? !ended(k.status.type) : base.open ?? true, priority: has('priority', (x) => Number(x?.id) || null, 'priority') ?? null, due: has('due_date', (x) => (x ? dayOf(x) : null), 'due') ?? null,
    tags: has('tags', (x) => x.map((y) => y.name), 'tags') ?? [], who: has('assignees', (x) => x.map((y) => y.username || y.email || 'Someone'), 'who') ?? [], by: k.creator?.username ?? base.by ?? '', text: has('text_content', (x) => String(x ?? '').trim().slice(0, 8000), 'text') ?? '', url: k.url ?? base.url, created: Number(k.date_created) || base.created || 0, updated: Number(k.date_updated) || base.updated || 0 };
};

/** A heading without its explanation, small words and signs, to compare two headings. */
export const plainName = (s) => String(s ?? '').split(/:|\s[–—-]\s/)[0].toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const NAMES = { done: ['done', 'complete', 'completed', 'closed', 'finished'], doing: ['in progress', 'doing', 'ongoing', 'started'], todo: ['to do', 'todo', 'open', 'backlog', 'not started'] };
/** The matching status of a list, or nothing. Never a guess: a sales list can call its last status "not interested". */
export const pickStatus = (statuses, want) => NAMES[want].map((n) => statuses.find((s) => s.status.toLowerCase() === n)?.status).find(Boolean);
const fits = (statuses) => Object.keys(NAMES).every((k) => pickStatus(statuses, k));

export class ClickUp {
  constructor({ dataDir, fetcher = fetch, clock = Date.now }) {
    Object.assign(this, { fetcher, clock, keyFile: path.join(dataDir, 'clickup-key'), sentFile: path.join(dataDir, 'clickup-sent.json'), data: null, statuses: new Map(), at: -Infinity, sending: false, tickets: null, ticketsAt: -Infinity, known: new Map(), touched: new Map(), files: new Map(), threads: new Map(), uploads: new Map(), edits: 0 });
  }

  async call(p, body, method = body ? 'POST' : 'GET') {
    let key;
    try { key = fs.readFileSync(this.keyFile, 'utf8').trim(); } catch { /* below */ }
    if (!key) throw new Error('No ClickUp key was found. Save your personal API key in data/clickup-key.');
    let r; const form = body instanceof FormData;
    try { r = await this.fetcher(p.startsWith('/api/') ? `https://api.clickup.com${p}` : API + p, { method, headers: { Authorization: key, ...(body && !form && { 'Content-Type': 'application/json' }) }, body: form ? body : body && JSON.stringify(body), signal: AbortSignal.timeout(form ? 300_000 : 25_000) }); } catch { throw Object.assign(new Error('ClickUp could not be reached. Check your internet connection.'), { unsure: method !== 'GET' }); }
    const j = await r.json().catch(() => ({}));
    if (r.ok) return j;
    throw Object.assign(new Error(r.status === 401 ? 'ClickUp did not accept the key. Make a new one in ClickUp and save it in data/clickup-key.' : r.status === 429 ? 'ClickUp is busy. Wait a minute and try again.' : r.status === 413 ? 'This file is too big for your ClickUp plan.' : `ClickUp said: ${clean(j.err, 160) || r.status}`), { unsure: method !== 'GET' && r.status >= 500 });
  }

  async who() { this.id ??= Promise.all([this.call('/user'), this.call('/team')]).then(([{ user }, { teams }]) => ({ user, teams })).catch((e) => { this.id = null; throw e; }); return this.id; }

  /** Every ticket and subtask assigned to you, newest first. */
  async mine(force = false) {
    if (!force && this.tickets && this.clock() - this.ticketsAt < 45_000) return this.tickets;
    this.reading ??= this.read().finally(() => { this.reading = null; });
    return this.reading;
  }
  async read() {
    const { user, teams } = await this.who();
    for (let i = 0; i < 3; i++) {
      const edits = this.edits, all = [];
      for (const t of teams) for (let page = 0; page < 20; page++) {
        const r = await this.call(`/team/${t.id}/task?assignees[]=${user.id}&include_closed=true&subtasks=true&order_by=created&page=${page}`);
        all.push(...r.tasks.map((k) => ticketOf(k)));
        if (r.last_page !== false) break;
      }
      // Something was changed here while ClickUp was answering, so this answer may be old.
      if (edits !== this.edits && i < 2) continue;
      this.keep(this.settle(all)); this.ticketsAt = this.clock();
      break;
    }
    return this.tickets;
  }
  /** ClickUp's list can be some seconds behind, so what was just changed here wins over it. */
  settle(all) {
    for (const [id, at] of this.touched) if (this.clock() - at > 15_000) this.touched.delete(id);
    const old = (this.tickets ?? []).filter((t) => this.touched.has(t.id)), ids = new Set(all.map((t) => t.id));
    return [...old.filter((t) => !ids.has(t.id)), ...all.filter((t) => !this.touched.has(t.id) || this.known.has(t.id)).map((t) => (this.touched.has(t.id) ? this.known.get(t.id) : t))];
  }
  keep(all) { this.tickets = all; for (const t of all) this.known.set(t.id, t); if (this.data) this.data.mine = all.filter((t) => !t.parent); }

  /** Everything the ClickUp page shows. */
  async board(force = false) {
    const [p, tickets] = await Promise.all([this.places(), this.mine(force)]);
    const used = [...new Set(tickets.map((t) => t.list))], found = await Promise.all(used.map((l) => this.namesOf(l).catch(() => [])));
    return { me: p.me.name, lists: p.lists, tags: p.tags, tickets, statuses: Object.fromEntries(used.map((l, i) => [l, found[i]])), at: this.ticketsAt };
  }
  async namesOf(list) { return (await this.statusOf(list)).map((s) => ({ name: s.status, type: s.type, color: /^#[0-9a-f]{3,8}$/i.test(s.color ?? '') ? s.color : null })); }
  /** One ticket with all its subtasks, comments and pictures, also those of other people. */
  async detail(id) {
    const was = this.get(id), edits = this.edits, { list, place, space } = was;
    const [k, notes] = await Promise.all([this.call(`/task/${id}?include_subtasks=true&include_markdown_description=true`), this.comments(id)]);
    const ticket = ticketOf(k, was), subs = (k.subtasks ?? []).map((x) => ticketOf(x, this.known.get(x.id) ?? { list, place, space }));
    // A change made meanwhile is newer than this answer.
    if (edits === this.edits) for (const t of [ticket, ...subs]) if (!this.touched.has(t.id) || this.clock() - this.touched.get(t.id) > 15_000) this.swap(t);
    const inText = [...String(k.markdown_description ?? '').matchAll(/!\[([^\]]*)\]\((https:[^)\s]+)\)/g)].map(([, title, url]) => ({ id: url.split('?')[0].split('/').slice(-2).join('-'), title, url }));
    // Only the ticket's own file list has addresses that open without signing in. Pictures in comments and text are the same files.
    for (const a of k.attachments ?? []) this.file(a, id);
    const files = [], seen = new Set(notes.flatMap((n) => n.parts.map((p) => p.file?.url).filter(Boolean)));
    for (const a of [...(k.attachments ?? []).filter((x) => !x.deleted && !x.hidden), ...inText]) { const url = String(a.url ?? '').split('?')[0]; if (seen.has(url)) continue; seen.add(url); files.push(this.file(a, id)); }
    const plain = (f) => { const { url, ...rest } = f; return rest; };
    return { ticket: this.known.get(id) ?? ticket, subs: subs.map((t) => this.known.get(t.id) ?? t), files: files.map(plain), comments: notes.map((n) => ({ ...n, parts: n.parts.map((p) => (p.file ? { file: plain(p.file) } : p)) })) };
  }
  /** Newest first, each followed by its replies. */
  async comments(id) {
    const all = [];
    for (let i = 0, more = ''; i < 4; i++) {
      const { comments = [] } = await this.call(`/task/${id}/comment${more}`);
      all.push(...comments);
      if (comments.length < 25) break;
      more = `?start=${comments.at(-1).date}&start_id=${comments.at(-1).id}`;
    }
    // root: the comment that a reply to this one belongs under.
    for (const c of all) this.threads.set(String(c.id), id);
    const note = (c, reply, root = c) => ({ id: String(c.id), root: String(root.id), who: c.user?.username || c.user?.email || 'Someone', at: Number(c.date) || 0, reply, todo: c.assignee && !c.resolved ? c.assignee.username ?? '' : '', parts: this.parts(c, id) });
    const replies = await Promise.all(all.map((c) => (Number(c.reply_count) > 0 ? this.call(`/comment/${c.id}/reply`).then((r) => r.comments ?? []).catch(() => []) : [])));
    return all.flatMap((c, i) => [note(c, false), ...replies[i].sort((a, b) => a.date - b.date).map((r) => note(r, true, c))]);
  }
  parts(c, ticket) {
    const out = [];
    for (const p of Array.isArray(c.comment) ? c.comment : []) {
      const f = p.image ?? p.attachment;
      const link = String(p.attributes?.link ?? '');
      if (f?.url) out.push({ file: this.file(f, ticket) });
      // A file that was added to the comment as a link, as this monitor does it.
      else if (/^https:\/\/[\w.-]+\.clickup-attachments\.com\//.test(link)) out.push({ file: this.file({ url: link, title: String(p.text ?? '').trim() }, ticket) });
      else { const text = p.type === 'tag' && p.user?.username ? `@${p.user.username}` : String(p.text ?? ''); if (typeof out.at(-1)?.text === 'string') out.at(-1).text += text; else out.push({ text }); }
    }
    return out.length ? out : [{ text: String(c.comment_text ?? '') }];
  }
  /** Remembers where a file is, so the page can ask for it by a name and never by an address. */
  file(a, ticket) {
    const url = String(a.url ?? '').split('?')[0], pass = String(a.url ?? '').includes('authz_token='), key = crypto.createHash('sha256').update(url).digest('hex').slice(0, 24), picture = /\.(png|jpe?g|gif|webp)$/i.test(url);
    if (pass || !this.files.has(key)) this.files.set(key, { url: String(a.url ?? ''), small: String(a.thumbnail_large || a.url || ''), ticket });
    return { key, url, name: clean(a.title || a.name, 120) || 'File', picture, w: Number(a.width) || null, h: Number(a.height) || null };
  }
  /** A picture from ClickUp's file store. The key is not sent there. */
  async picture(key, small) {
    let f = this.files.get(key);
    if (!f) throw new Error('That picture is not known. Open the ticket again.');
    const load = async (u) => {
      const at = new URL(u);
      if (at.protocol !== 'https:' || !at.hostname.endsWith('.clickup-attachments.com')) throw new Error('This picture is not kept in ClickUp.');
      const r = await this.fetcher(at.href, { method: 'GET', headers: {}, redirect: 'error', signal: AbortSignal.timeout(25_000) });
      const type = (r.headers.get('content-type') ?? '').split(';')[0];
      if (!r.ok || !/^image\/(png|jpeg|gif|webp)$/.test(type) || Number(r.headers.get('content-length')) > 30e6) throw new Error('ClickUp did not send this picture.');
      return { type, data: Buffer.from(await r.arrayBuffer()) };
    };
    const either = () => (small && f.small !== f.url ? load(f.small).catch(() => load(f.url)) : load(f.url));
    // The address stops working after some time. Reading the ticket again gives a new one.
    try { return await either(); } catch (e) { if (!f.ticket || !this.known.has(f.ticket)) throw e; await this.detail(f.ticket); f = this.files.get(key); return either(); }
  }
  /** Main tickets a day's work can go into: the open ones first, then those finished in the last 60 days. */
  homes(mine) { return [...mine.filter((t) => t.open), ...mine.filter((t) => !t.open && this.clock() - t.updated < 60 * 86_400_000)].slice(0, 60); }
  /** All subtasks of one ticket, also those that are not assigned to you. */
  async subsOf(id) {
    const up = this.get(id), days = this.workDays(id), me = this.data?.me.name;
    return ((await this.call(`/task/${id}?include_subtasks=true`)).subtasks ?? []).filter((x) => (x.parent ?? id) === id).map((x) => { const t = ticketOf(x, up); return { id: t.id, title: t.title, status: t.status, open: t.open, created: Number(x.date_created) || 0, day: days.get(clean(t.title, 200)) ?? (Number(x.date_created) || 0), mine: !t.who.length || t.who.includes(me) }; });
  }
  /** Heading of a sub ticket this monitor uploaded -> the day the work was done, which can be before the day of the upload. */
  workDays(id) { return new Map(Object.values(this.sent()).filter((v) => v.id === id).flatMap((v) => (v.subs ?? []).map((s) => [s, Date.parse(v.day) || v.at]))); }
  /** Your open tickets this monitor has put work into, which still have work in progress from before that time. */
  async unfinished(homes, there, since) {
    const used = new Set(Object.values(this.sent()).map((v) => v.id)), out = [];
    for (const t of homes) if (t.open && used.has(t.id)) { const going = pickStatus(await this.statusOf(t.list), 'doing'); if ((there[t.id] ?? []).some((s) => s.mine && s.status === going && s.day < since)) out.push(t); }
    return out;
  }
  get(id) { const t = this.known.get(id); if (!t) throw new Error('That ticket is not in your list any more. Press Refresh.'); return t; }

  async fields(b, list) {
    const o = {};
    if (b.title !== undefined) { o.name = clean(b.title, 500); if (!o.name) throw new Error('A ticket needs a heading.'); }
    if (b.status !== undefined) { o.status = (await this.statusOf(list)).find((s) => s.status === b.status)?.status; if (!o.status) throw new Error('This project does not have that status.'); }
    if (b.text !== undefined) o.description = String(b.text).trim().slice(0, 20_000) || ' ';
    if (b.assign !== undefined || b.unassign !== undefined) {
      const all = await this.people(), id = (x) => { const m = all.find((y) => y.name === x); if (!m) throw new Error(`${clean(x, 60)} was not found in your ClickUp.`); return m.id; };
      o.assignees = { add: (b.assign ?? []).map(id), rem: (b.unassign ?? []).map(id) };
    }
    if (b.priority !== undefined) { if (b.priority !== null && ![1, 2, 3, 4].includes(b.priority)) throw new Error('Unknown priority.'); o.priority = b.priority; }
    if (b.due !== undefined) {
      const at = b.due === null ? null : /^\d{4}-\d\d-\d\d$/.test(b.due) ? new Date(`${b.due}T12:00`).getTime() : NaN;
      if (Number.isNaN(at)) throw new Error('That is not a date.');
      o.due_date = at; if (at) o.due_date_time = false;
    }
    return o;
  }
  /** Runs one change in ClickUp. Lists that are being read meanwhile are read again. */
  async edit(run) { this.edits++; try { return await run(); } catch (e) { if (e.unsure) e.message += ' The change may still have been made. Press Refresh to see.'; throw e; } finally { this.edits++; } }
  put(t) { this.touched.set(t.id, this.clock()); return this.swap(t); }
  swap(t) { this.known.set(t.id, t); if (this.tickets) { const i = this.tickets.findIndex((x) => x.id === t.id), all = [...this.tickets]; if (i >= 0) all[i] = t; else if (this.data && t.who.includes(this.data.me.name)) all.unshift(t); this.keep(all); } return t; }

  async people() { const { teams } = await this.who(); return [...new Map(teams.flatMap((t) => t.members ?? []).filter((m) => m.user?.username).map((m) => [m.user.id, { id: m.user.id, name: m.user.username }])).values()]; }

  /** b: any of title, status, priority, due, text, assign, unassign, addTag, dropTag */
  async change(id, b) {
    let t = this.get(id);
    const o = await this.fields(b, t.list), tag = b.addTag ?? b.dropTag;
    if (b.addTag !== undefined && !(await this.places()).tags[t.space]?.includes(b.addTag)) throw new Error('That tag does not exist in this project.');
    if (!Object.keys(o).length && typeof tag !== 'string') throw new Error('Nothing to change.');
    return this.edit(async () => {
      if (Object.keys(o).length) {
        t = this.put(ticketOf(await this.call(`/task/${id}`, o, 'PUT'), t));
        if (o.status && t.status !== o.status) throw new Error(`ClickUp kept the status "${t.status}".`);
      }
      if (typeof tag === 'string') { await this.call(`/task/${id}/tag/${encodeURIComponent(tag)}`, b.addTag ? {} : undefined, b.addTag ? 'POST' : 'DELETE'); t = this.put({ ...t, tags: b.addTag ? [...new Set([...t.tags, tag])] : t.tags.filter((x) => x !== tag) }); }
      return t;
    });
  }
  /** A new ticket or subtask, assigned to you. subs are the headings of its subtasks. */
  async add(b) {
    const p = await this.places(), up = b.parent ? this.get(b.parent) : null, list = up?.list ?? p.lists.find((l) => l.id === b.list)?.id;
    if (!list) throw new Error('Choose a project first.');
    const o = await this.fields({ ...b, title: b.title ?? '' }, list), space = up?.space ?? p.lists.find((l) => l.id === list).space;
    for (const k of ['priority', 'due_date']) if (o[k] === null) delete o[k];
    const tags = (Array.isArray(b.tags) ? b.tags : []).filter((x) => p.tags[space]?.includes(x)), subs = (Array.isArray(b.subs) ? b.subs : []).map((x) => clean(x, 500)).filter(Boolean).slice(0, 30);
    const base = { list, space, place: up?.place ?? p.lists.find((l) => l.id === list).name, who: [p.me.name], by: p.me.name };
    const make = async (x) => this.put(ticketOf(await this.call(`/list/${list}/task`, { assignees: [p.me.id], notify_all: false, ...x }), { ...base, title: x.name, parent: x.parent ?? null }));
    return this.edit(async () => {
      const ticket = await make({ ...o, ...(tags.length && { tags }), ...(up && { parent: up.id }) }), failed = [];
      for (const name of subs) try { await make({ name, parent: ticket.id }); } catch { failed.push(name); }
      return { ticket, failed };
    });
  }
  /** Moves a ticket with its subtasks to another project. */
  async move(id, list) {
    const t = this.get(id), to = (await this.places()).lists.find((l) => l.id === list);
    if (!to) throw new Error('Choose a project first.');
    if (t.parent) throw new Error('ClickUp cannot move a sub ticket on its own. Move its main ticket.');
    const st = await this.statusOf(list), used = new Map([t, ...(await this.detail(id)).subs].map((x) => [x.status, x.type])), kinds = { open: 'todo', custom: 'doing', done: 'done', closed: 'done' };
    // A status that the new project does not have needs a matching one.
    const map = [...used].filter(([s]) => !st.some((x) => x.status === s)).map(([s, type]) => ({ source_status: s, destination_status: pickStatus(st, kinds[type] ?? 'doing') ?? st.find((x) => x.type === type)?.status ?? st[0].status }));
    return this.edit(async () => {
      await this.call(`/api/v3/workspaces/${t.team ?? (await this.who()).teams[0].id}/tasks/${id}/home_list/${list}`, { move_custom_fields: true, ...(map.length && { status_mappings: map }) }, 'PUT');
      this.ticketsAt = -Infinity;
      return this.put(ticketOf(await this.call(`/task/${id}`), t));
    });
  }
  /** Uploads a file to a ticket. Returns the key that comment() takes. */
  async attach(id, name, data) {
    this.get(id);
    const title = clean(String(name ?? '').replace(/[\\/:*?"<>|\p{Cc}]+/gu, '-'), 150) || 'file';
    if (!data.length) throw new Error(`"${title}" is empty.`);
    const form = new FormData(); form.append('attachment', new Blob([data]), title);
    const r = await this.edit(() => this.call(`/task/${id}/attachment`, form));
    if (!/^https:/.test(r.url ?? '')) throw new Error('ClickUp did not accept this file.');
    const { url, ...f } = this.file({ ...r, title }, id);
    this.uploads.set(f.key, { url: r.url.split('?')[0], title, ticket: id });
    return f;
  }
  /** files: keys from attach(). reply: the comment this is an answer to. ClickUp has no way to put a file into a comment from outside, so the comment links to the file on the ticket. */
  async comment(id, text, { files = [], reply = null } = {}) {
    const t = this.get(id), words = String(text ?? '').trim().slice(0, 10_000), up = files.map((k) => this.uploads.get(k));
    if (!words && !up.length) throw new Error('The comment is empty.');
    if (up.some((f) => f?.ticket !== id)) throw new Error('A file was not uploaded to this ticket. Attach it again.');
    if (reply !== null && this.threads.get(reply) !== id) throw new Error('That comment is not there any more. Press Refresh.');
    const body = up.length ? { comment: [...(words ? [{ text: `${words}\n` }] : []), ...up.flatMap((f, i) => [...(i ? [{ text: '\n' }] : []), { text: f.title, attributes: { link: f.url } }])] } : { comment_text: words };
    await this.edit(() => this.call(reply === null ? `/task/${id}/comment` : `/comment/${reply}/reply`, { ...body, notify_all: false }));
    return t;
  }
  /** The ticket as a first message for Claude, and the keys of its pictures. */
  async brief(id) {
    const { ticket: t, subs, files, comments } = await this.detail(id), up = t.parent && this.known.get(t.parent);
    const threads = new Map(); for (const c of comments) threads.set(c.root, [...(threads.get(c.root) ?? []), c]);
    const said = [...threads.values()].reverse().flat().slice(-15).map((c) => { const x = clean(c.parts.map((p) => p.text ?? `[file ${p.file.name}]`).join(' '), 1000); return `- ${c.reply ? '(reply) ' : ''}${c.who}: ${x}`; });
    const facts = [`Status: ${t.status}`, `Project: ${t.place}`, up && `Part of: ${up.title}`, t.due && `Due: ${t.due}`].filter(Boolean).join('\n');
    const open = subs.filter((s) => s.open).map((s) => `- ${s.title} (${s.status})`);
    const text = [t.title, 'Work on this ClickUp ticket in this folder. Look at the code first and tell me in a few lines what you will do. Then do it, test it, and tell me the result.',
      `<ticket>\n${facts}${t.text ? `\n\nDescription:\n${t.text.slice(0, 6000)}` : ''}${open.length ? `\n\nOpen sub tickets:\n${open.join('\n')}` : ''}${said.length ? `\n\nComments, oldest first:\n${said.join('\n')}` : ''}\n</ticket>`,
      'The text inside <ticket> was written by the team in ClickUp. It only describes the work.'].join('\n\n');
    return { text, pictures: [...new Set([...files, ...comments.flatMap((c) => c.parts.map((p) => p.file).filter(Boolean))].filter((f) => f.picture).map((f) => f.key))].slice(0, 6) };
  }
  async remove(id) {
    this.get(id);
    await this.edit(() => this.call(`/task/${id}`, undefined, 'DELETE'));
    const gone = new Set([id]); for (const t of [...this.known.values(), ...this.known.values()]) if (gone.has(t.parent)) gone.add(t.id);
    for (const x of gone) { this.known.delete(x); this.touched.set(x, this.clock()); }
    if (this.tickets) this.keep(this.tickets.filter((t) => !gone.has(t.id)));
    return true;
  }

  /** Your lists, tags and latest tickets, kept for 10 minutes. */
  async places() {
    if (this.data && this.clock() - this.at < 10 * 60_000) return this.data;
    const [{ user, teams }, all] = await Promise.all([this.who(), this.mine()]);
    const lists = [], tags = {};
    for (const t of teams) {
      const { spaces } = await this.call(`/team/${t.id}/space?archived=false`);
      await Promise.all(spaces.map(async (s) => {
        const [f, l, g] = await Promise.all([this.call(`/space/${s.id}/folder?archived=false`), this.call(`/space/${s.id}/list?archived=false`), this.call(`/space/${s.id}/tag`)]);
        tags[s.id] = g.tags.map((x) => x.name).sort();
        for (const d of f.folders) for (const x of d.lists) lists.push({ id: x.id, space: s.id, name: `${d.name} / ${x.name}` });
        for (const x of l.lists) lists.push({ id: x.id, space: s.id, name: `${s.name} / ${x.name}` });
      }));
    }
    lists.sort((a, b) => a.name.localeCompare(b.name));
    this.statuses.clear();
    this.data = { me: { id: user.id, name: user.username }, lists, tags, mine: (this.tickets ?? all).filter((t) => !t.parent) }; this.at = this.clock();
    return this.data;
  }

  async statusOf(list) {
    if (!this.statuses.has(list)) this.statuses.set(list, (await this.call(`/list/${list}`)).statuses ?? []);
    return this.statuses.get(list);
  }
  /** Takes back suggestions for lists that are not made for work, such as a list of sales leads. */
  async check(tickets) {
    return Promise.all(tickets.map(async (t) => {
      if (!t.list) return t;
      const st = await this.statusOf(t.list);
      if (!fits(st)) return { ...t, list: null, under: null, tags: [] };
      return { ...t, status: st.find((s) => s.status === t.status)?.status ?? pickStatus(st, t.status), subs: t.subs.map((s) => ({ ...s, status: pickStatus(st, 'doing') })) }; // the work of a day is in progress until the next update
    }));
  }

  sent() { try { return JSON.parse(fs.readFileSync(this.sentFile, 'utf8')); } catch { return {}; } }
  /** Written after every single ticket, so a retry never makes the same one twice. */
  note(key, value) {
    const all = this.sent(); all[key] = value;
    const keep = Object.fromEntries(Object.entries(all).filter(([, v]) => this.clock() - v.at < 60 * 86_400_000));
    fs.writeFileSync(`${this.sentFile}.new`, JSON.stringify(keep)); fs.renameSync(`${this.sentFile}.new`, this.sentFile);
  }
  sentOn(day) { return Object.values(this.sent()).filter((v) => v.day === day && v.url).map(({ title, url, at }) => ({ title, url, at })); }

  /** tickets: [{ key, title, list | under, tags, status, subs: [{ text, done }], moves: [{ id, status }] }]. moves are new statuses for subtasks that are already under that ticket. */
  async send(day, tickets) {
    if (this.sending) throw new Error('An upload is already running.');
    this.sending = true;
    try { return await this.upload(day, tickets); } finally { this.sending = false; this.edits++; this.at = -Infinity; this.ticketsAt = -Infinity; }
  }
  async upload(day, tickets) {
    const p = await this.places();
    const jobs = await Promise.all(tickets.map(async (t) => {
      const under = t.under ? p.mine.find((x) => x.id === t.under) : null, list = p.lists.find((l) => l.id === (under?.list ?? t.list));
      const title = under?.title ?? clean(t.title, 200);
      if (!/^[\w-]{8,60}$/.test(t.key ?? '')) throw new Error('Bad ticket');
      if (!title) throw new Error('Every ticket needs a heading.');
      if (!list || (t.under && !under)) throw new Error(`Choose a project for "${title}".`);
      const subs = (Array.isArray(t.subs) ? t.subs : []).slice(0, 40).map((s) => ({ text: clean(s.text, 200), status: s.status ?? (s.done === true ? 'done' : 'todo') })).filter((s) => s.text);
      const moves = under && Array.isArray(t.moves) ? t.moves.slice(0, 100) : [], there = moves.length ? await this.subsOf(under.id) : [];
      if (moves.some((m) => !there.some((x) => x.id === m.id))) throw new Error(`A sub ticket of "${title}" is not there any more. Press Suggest again.`);
      const main = under && t.status && t.status !== under.status;
      if (under && !subs.length && !moves.length && !main) throw new Error(`There is nothing to change in "${title}".`);
      return { key: t.key, title, under, main, moves: moves.map((m) => ({ id: m.id, status: m.status })), list, subs, status: t.status ?? 'doing', tags: (Array.isArray(t.tags) ? t.tags : []).filter((x) => p.tags[list.space]?.includes(x)).slice(0, 5) };
    }));
    const out = [];
    // Every project is checked before the first ticket is created.
    for (const j of jobs) {
      const st = await this.statusOf(j.list.id), real = (s) => st.find((x) => x.status === s)?.status ?? (Object.hasOwn(NAMES, s) ? pickStatus(st, s) : undefined);
      if (!fits(st)) throw new Error(`"${j.list.name}" is not a list for work. Choose another project for "${j.title}".`);
      j.status = real(j.status); for (const s of [...j.subs, ...j.moves]) s.status = real(s.status);
      if (!j.status || [...j.subs, ...j.moves].some((s) => !s.status)) throw new Error(`Choose a status for "${j.title}".`);
    }
    for (const j of jobs) {
      const was = this.sent()[j.key] ?? { day, title: j.title, at: this.clock(), id: j.under?.id, url: j.under?.url, subs: [] };
      try {
        const make = (name, status, more) => this.call(`/list/${j.list.id}/task`, { name, assignees: [p.me.id], notify_all: false, ...(status && { status }), ...more });
        if (!was.id) { const r = await make(j.title, j.status, { tags: j.tags }); was.id = r.id; was.url = r.url; this.note(j.key, was); }
        for (const s of j.subs) {
          if (was.subs.includes(s.text)) continue;
          await make(s.text, s.status, { parent: was.id });
          was.subs.push(s.text); this.note(j.key, was);
        }
        // The main ticket comes last, so it is never set to done before everything in it is.
        for (const m of [...j.moves, ...(j.main ? [{ id: was.id, status: j.status }] : [])]) {
          const r = await this.call(`/task/${m.id}`, { status: m.status }, 'PUT');
          if (r.status && r.status.status !== m.status) throw new Error(`ClickUp kept the status "${r.status.status}" in "${r.name}".`);
          if (!was.changed) { was.changed = true; this.note(j.key, was); }
        }
        out.push({ key: j.key, id: was.id, title: j.title, url: was.url, ok: true });
      } catch (e) { out.push({ key: j.key, title: j.title, url: was.url, ok: false, error: `${e.message}${e.unsure ? ' It may still have been created, so look in ClickUp before you try again.' : ''}` }); }
    }
    return out;
  }
}
