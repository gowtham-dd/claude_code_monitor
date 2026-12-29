// Who said what to whom in the open sessions. Read from Claude's files when the
// page asks, kept in memory only and never written to disk.
import { norm } from './repos.js';
import { eachChunk, isPrompt, labelFor, listTranscripts } from './reader.js';

const KEEP = 120;
const FIRST = 4 * 1024 * 1024;

const tidy = (s, n = 900) => {
  const t = String(s ?? '').replace(/```[^\n]*\n?/g, '').replace(/\*\*|`/g, '').replace(/^#{1,6} /gm, '')
    .replace(/^[ \t]*\|[ \t:|-]+\|[ \t]*$\n?/gm, '').replace(/^[ \t]*\|(.+)\|[ \t]*$/gm, (_, r) => r.split('|').map((c) => c.trim()).filter(Boolean).join(' · '))
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\n{3,}/g, '\n\n').trim();
  return t.length > n ? `${t.slice(0, n).trimEnd()}…` : t;
};
/** Your own words first. Pasted text is only hinted at, since it can be long or private. */
function yourWords(text) {
  const pasted = [];
  const own = tidy(text.replace(/<(ide_\w+|system-reminder)[^>]*>[\s\S]*?<\/\1>/g, '')
    .replace(/<pasted_content[^>]*>([\s\S]*?)<\/pasted_content[^>]*>/g, (_, p) => { pasted.push(p); return ''; }));
  if (own) return pasted.length ? `${own} (with pasted text)` : own;
  return pasted.length ? `Pasted text: ${tidy(pasted[0].replace(/\s+/g, ' '), 100)}` : 'Sent a file or selection';
}
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b.type === 'text').map((b) => b.text).join('\n') : '');

/** The files and commands a record used, to see which repo it is about. */
function used(o) {
  if (o.type !== 'assistant' || !Array.isArray(o.message.content)) return [];
  return o.message.content.filter((b) => b.type === 'tool_use').map((b) => norm([b.input?.file_path, b.input?.notebook_path, b.input?.path, typeof b.input?.command === 'string' && b.input.command.slice(0, 3000)].filter(Boolean).join(' '))).filter(Boolean);
}

/** Turns one transcript record into feed items. st carries what earlier records told us. */
export function itemsFrom(o, st) {
  const ts = Date.parse(o.timestamp);
  if (!ts || !o.message) return [];
  const agent = o.isSidechain ? o.agentId : null;
  const out = [];
  const add = (x) => out.push({ id: `${o.uuid}:${out.length}`, ts, agent, ...x });
  const content = o.message.content;

  if (o.type === 'user') {
    if (Array.isArray(content)) for (const b of content) {
      if (b.type !== 'tool_result') continue;
      const task = st.tasks.get(b.tool_use_id);
      const text = tidy(textOf(b.content));
      if (task && !/^Async agent launched/.test(text)) add({ kind: 'report', who: task, tool: b.tool_use_id, text: b.is_error ? `Failed: ${text}` : text });
      else if (st.asked.has(b.tool_use_id)) add({ kind: 'ask', text: text.replace(/^Your questions have been answered: ([\s\S]*?)\. You can now continue[\s\S]*$/, '$1') });
      else if (b.is_error) add({ kind: 'error', text: tidy(text || 'A step failed', 300) });
    }
    if (agent) return out;
    const text = textOf(content);
    if (isPrompt(o)) {
      if (text.trim()) add({ kind: 'ask', text: yourWords(text) });
      else add({ kind: 'ask', text: 'Sent an image' });
    } else if (o.origin?.kind && o.origin.kind !== 'human') {
      const body = text.match(/<agent-message[^>]*>([\s\S]*?)<\/agent-message>/)?.[1]?.replace(/^[\s\S]*?The report follows:/, '');
      const summary = text.match(/<summary>([\s\S]*?)<\/summary>/)?.[1];
      const tool = text.match(/<tool-use-id>([\s\S]*?)<\/tool-use-id>/)?.[1]?.trim();
      if (body) add({ kind: 'report', who: 'Subagent', text: tidy(body) });
      else if (summary) add({ kind: 'report', who: st.tasks.get(tool) ?? 'Background task', tool, text: tidy(summary) });
    }
    return out;
  }
  if (o.type !== 'assistant' || o.message.model === '<synthetic>' || !Array.isArray(content)) return out;
  for (const b of content) {
    if (b.type === 'text' && b.text?.trim()) add({ kind: 'say', text: tidy(b.text) });
    else if (b.type === 'thinking' && b.thinking?.trim()) add({ kind: 'say', note: true, text: tidy(b.thinking, 400) });
    else if (b.type === 'tool_use') {
      const i = b.input ?? {};
      if (b.name === 'Agent' || b.name === 'Task') {
        const who = tidy(i.subagent_type || 'Subagent', 60);
        st.tasks.set(b.id, who);
        add({ kind: 'task', who, tool: b.id, text: tidy(i.description || i.prompt, 300) });
      } else if (b.name === 'SendMessage') add({ kind: 'task', who: tidy(i.to || 'another agent', 60), text: tidy(typeof i.message === 'string' ? i.message : i.summary, 400) });
      else if (b.name === 'AskUserQuestion') {
        st.asked.add(b.id);
        add({ kind: 'question', text: tidy((i.questions ?? []).map((q) => q.question).filter(Boolean).join('\n') || 'Claude has a question for you') });
      } else add({ kind: 'step', name: b.name, label: labelFor(i) });
    }
  }
  return out;
}

export class Feed {
  constructor(root) { this.root = root; this.files = new Map(); this.queue = Promise.resolve(); }

  /** wanted: [{ id: session id, agents: [subagent ids] }] */
  get(wanted) {
    // One at a time, so two open pages cannot read the same lines twice.
    const run = this.queue.then(() => this.read(wanted));
    this.queue = run.catch(() => {});
    return run;
  }

  async read(wanted) {
    const out = {};
    const used = new Set();
    const all = listTranscripts(this.root);
    for (const w of wanted) {
      const items = [], touched = [];
      let goal = null;
      for (const f of all) {
        if (!f.path.includes(w.id)) continue;
        const sub = f.path.match(/agent-([^\\/]+)\.jsonl$/)?.[1];
        if (sub ? !w.agents.includes(sub) : !f.path.endsWith(`${w.id}.jsonl`)) continue;
        used.add(f.path);
        const st = await this.tail(f, !sub);
        items.push(...st.items);
        touched.push(...st.touched);
        if (!sub) goal = st.goal;
      }
      items.sort((a, b) => a.ts - b.ts);
      out[w.id] = { goal, touched, items: items.slice(-KEEP) };
    }
    for (const k of this.files.keys()) if (!used.has(k)) this.files.delete(k);
    return out;
  }

  async tail(f, main) {
    let st = this.files.get(f.path);
    if (st && f.size >= st.offset) { await this.more(f, st); return st; }
    // Start near the end. Go further back only if your last message is not there.
    for (let size = FIRST; ; size *= 4) {
      const offset = Math.max(0, f.size - size);
      st = { offset, items: [], touched: [], goal: null, tasks: new Map(), asked: new Set() };
      await this.more(f, st);
      if (!offset || !main || st.goal) break;
    }
    this.files.set(f.path, st);
    return st;
  }

  async more(f, st) {
    if (f.size === st.offset) return;
    st.offset = await eachChunk(f.path, st.offset, f.size, (data) => {
      for (const l of data.toString('utf8').split('\n')) {
        if (!l.includes('"message"')) continue;
        let o;
        try { o = JSON.parse(l); } catch { continue; } // the first line can be cut in half
        if (o.type !== 'user' && o.type !== 'assistant') continue;
        st.touched.push(...used(o));
        for (const x of itemsFrom(o, st)) {
          st.items.push(x);
          if (x.kind === 'ask' && !x.agent) st.goal = x.text;
        }
      }
      if (st.touched.length > 40) st.touched.splice(0, st.touched.length - 40);
      if (st.items.length > KEEP) st.items.splice(0, st.items.length - KEEP);
    });
  }
}
