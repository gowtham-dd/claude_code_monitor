// A pretend ClickUp that remembers what is changed in it. Nothing here goes to the internet.
export function pretend(tasks, { perPage = 100, statuses = [{ status: 'todo', type: 'open', color: '#87909e' }, { status: 'in progress', type: 'custom' }, { status: 'done', type: 'done' }], spaces = [{ id: 's1', name: 'S' }], folders = [{ name: 'App', lists: [{ id: 'l1', name: 'Backend' }] }], tags = ['my tag', 'ai'], me = { id: 7, username: 'Me' }, wait = 0, comments = {}, replies = {}, files = null } = {}) {
  let all = structuredClone(tasks), frozen = null, broken = false, n = 0; const writes = [];
  const kind = (s) => statuses.find((x) => x.status === s) ?? { status: s, type: 'custom' };
  const fetcher = async (u, o) => {
    if (!u.startsWith('https://api.clickup.com/')) return files(u, o);
    const p = u.replace(/^https:\/\/api\.clickup\.com(\/api\/v2)?/, ''), b = o.body && JSON.parse(o.body), url = new URL(u);
    if (wait) await new Promise((r) => setTimeout(r, wait));
    if (o.method !== 'GET') { if (broken) { broken = false; return Response.json({ err: 'Oops' }, { status: 400 }); } writes.push([o.method, p, b]); }
    const id = p.match(/^\/task\/([^/?]+)/)?.[1], t = all.find((x) => x.id === id);
    if (o.method === 'POST' && p.startsWith('/list/')) { const up = all.find((x) => x.id === b.parent), k = { ...structuredClone(all[0]), id: `n${++n}`, name: b.name, parent: b.parent ?? null, status: kind(b.status ?? statuses[0].status), priority: b.priority ? { id: String(b.priority) } : null, due_date: b.due_date ?? null, tags: (b.tags ?? []).map((name) => ({ name })), assignees: [me], creator: me, text_content: '', list: up?.list ?? { id: p.split('/')[2], name: folders.flatMap((f) => f.lists).find((l) => l.id === p.split('/')[2])?.name }, url: `https://app.clickup.com/t/n${n}`, date_created: String(Date.now()), date_updated: String(Date.now()) }; all.unshift(k); return Response.json(k); }
    if (p.startsWith('/comment/')) return Response.json({ comments: replies[p.split('/')[2]] ?? [] });
    if (id && /\/comment(\?|$)/.test(p)) { const from = url.searchParams.get('start_id'), rows = comments[id] ?? [], at = from ? rows.findIndex((x) => x.id === from) + 1 : 0; return Response.json({ comments: rows.slice(at, at + 25) }); }
    if (id && !t) return Response.json({ err: 'Not found' }, { status: 404 });
    if (o.method === 'PUT' && p.includes('/home_list/')) { const [, tid, lid] = p.match(/tasks\/([^/]+)\/home_list\/(.+)$/), to = folders.flatMap((f) => f.lists).find((l) => l.id === lid); for (const x of all) if (x.id === tid || x.parent === tid) x.list = to; return Response.json({}); }
    if (o.method === 'PUT') { if (b.assignees) t.assignees = [...t.assignees.filter((x) => !b.assignees.rem.includes(x.id)), ...b.assignees.add.map((x) => (x === me.id ? me : { id: x, username: 'Ann' }))]; if (b.description) t.text_content = b.description; if (b.name) t.name = b.name; if (b.status) t.status = kind(b.status); if ('priority' in b) t.priority = b.priority ? { id: String(b.priority) } : null; if ('due_date' in b) t.due_date = b.due_date && String(b.due_date); t.date_updated = String(Date.now()); return Response.json(t); }
    if (o.method === 'POST' && p.endsWith('/comment')) { (comments[id] ??= []).unshift({ id: `c${writes.length}`, date: String(Date.now()), user: me, comment: [{ text: b.comment_text }] }); return Response.json({}); }
    if (o.method === 'POST') { t.tags.push({ name: decodeURIComponent(p.split('/').pop()) }); return Response.json({}); }
    if (o.method === 'DELETE') { if (p.includes('/tag/')) t.tags = t.tags.filter((x) => x.name !== decodeURIComponent(p.split('/').pop())); else all = all.filter((x) => x.id !== id && x.parent !== id); return new Response(null, { status: 204 }); }
    if (id) return Response.json({ ...t, subtasks: all.filter((x) => x.parent === id).map(({ list, folder, space, text_content, ...x }) => x) });
    if (/^\/team\/[^/]+\/task/.test(p)) { const page = Number(url.searchParams.get('page')), mine = (frozen ?? all).filter((x) => x.assignees.some((a) => a.id === me.id)); return Response.json({ tasks: mine.slice(page * perPage, (page + 1) * perPage), last_page: (page + 1) * perPage >= mine.length }); }
    return Response.json(p === '/user' ? { user: me } : p === '/team' ? { teams: [{ id: 't', members: [{ user: me }, { user: { id: 8, username: 'Ann', email: 'ann@x.example' } }] }] } : p.includes('/space?') ? { spaces } : p.includes('/folder?') ? { folders: p.startsWith(`/space/${spaces[0].id}/`) ? folders : [] } : p.includes('/list?') ? { lists: [] } : p.endsWith('/tag') ? { tags: tags.map((name) => ({ name })) } : { statuses });
  };
  return { fetcher, writes, freeze: () => { frozen = structuredClone(tasks); }, thaw: () => { frozen = null; }, failNext: () => { broken = true; } };
}
