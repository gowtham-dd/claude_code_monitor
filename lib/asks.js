// Things Claude is waiting for you to decide: permissions, questions and plans.
// Kept in memory only, never written to disk.
import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { eachChunk, listTranscripts } from './reader.js';

const LOOK_BACK = 8 * 1024 * 1024;
const EDITS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

/** The "don't ask again" choice Claude offers, always limited to this one chat. */
function remember(tool, suggestions) {
  const list = Array.isArray(suggestions) ? suggestions : [];
  const rules = list.filter((s) => s.type === 'addRules' && s.behavior === 'allow' && s.rules?.length);
  if (rules.length) {
    const names = rules.flatMap((s) => s.rules).map((r) => (r.ruleContent ? `${r.toolName}: ${r.ruleContent}` : `everything with ${r.toolName}`));
    return { label: `Allow, and don't ask again in this chat for ${names.join(', ')}`, updates: rules.map((s) => ({ ...s, destination: 'session' })) };
  }
  if (EDITS.has(tool) && list.some((s) => s.type === 'setMode' && s.mode === 'acceptEdits')) {
    return { label: 'Allow, and let Claude edit files in this chat without asking', updates: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] };
  }
  return null;
}

export class Asks {
  constructor(onChange = () => {}) { this.map = new Map(); this.onChange = onChange; }

  /** respond(decision) gives your answer to Claude. release() steps back without an answer. */
  add({ session, agent = null, project, tool, input, suggestions, respond, release = () => {}, outside = false }) {
    const a = { id: crypto.randomUUID(), at: Date.now(), session, agent, project, tool, input: input ?? {}, remember: remember(tool, suggestions), respond, release, outside };
    this.map.set(a.id, a);
    this.onChange();
    return a;
  }

  list() {
    return [...this.map.values()].map((a) => ({ id: a.id, at: a.at, session: a.session, agent: a.agent, project: a.project, tool: a.tool }));
  }

  detail(id) {
    const a = this.map.get(id);
    return a && { id, tool: a.tool, input: a.input, remember: a.remember?.label ?? null, outside: a.outside };
  }

  /** Returns false if it was already answered somewhere else. */
  answer(id, { allow, remember: keep, message, answers }) {
    const a = this.map.get(id);
    if (!a) return false;
    let d;
    if (allow === true) {
      d = { behavior: 'allow', updatedInput: a.input };
      if (a.tool === 'AskUserQuestion') {
        const ok = {};
        for (const q of a.input.questions ?? []) if (typeof answers?.[q.question] === 'string' && answers[q.question].trim()) ok[q.question] = answers[q.question].trim().slice(0, 4000);
        if (Object.keys(ok).length !== (a.input.questions ?? []).length) throw Object.assign(new Error('Please answer every question.'), { code: 400 });
        d.updatedInput = { ...a.input, answers: ok };
      }
      if (keep === true && a.remember) d.updatedPermissions = a.remember.updates;
    } else {
      const why = typeof message === 'string' ? message.trim().slice(0, 4000) : '';
      d = { behavior: 'deny', message: why ? `The user said no: ${why}` : 'The user said no.' };
    }
    this.map.delete(id);
    a.respond(d);
    this.onChange();
    return true;
  }

  drop(id, release = true) {
    const a = this.map.get(id);
    if (!a) return;
    this.map.delete(id);
    if (release) a.release();
    this.onChange();
  }

  /** Ids of finished steps that match this request exactly. */
  async finished(root, a) {
    const f = listTranscripts(root).find((x) => (a.agent ? x.path.includes(a.session) && x.path.endsWith(`agent-${a.agent}.jsonl`) : x.path.endsWith(`${a.session}.jsonl`)));
    if (!f || f.size === a.size) return null;
    a.size = f.size;
    const same = new Set(), done = new Set();
    await eachChunk(f.path, Math.max(0, f.size - LOOK_BACK), f.size, (data) => {
      for (const l of data.toString('utf8').split('\n')) {
        if (!l.includes('"tool_')) continue;
        let o;
        try { o = JSON.parse(l); } catch { continue; }
        if (!Array.isArray(o.message?.content)) continue;
        for (const b of o.message.content) {
          if (b.type === 'tool_use' && b.name === a.tool && isDeepStrictEqual(b.input, a.input)) same.add(b.id);
          else if (b.type === 'tool_result') done.add(b.tool_use_id);
        }
      }
    });
    return [...same].filter((x) => done.has(x));
  }

  /** Call once when it arrives: equal steps that finished earlier do not count as an answer. */
  async baseline(root, a) { a.before = new Set(await this.finished(root, a) ?? []); }

  /** Claude does not say when you answered in the other app, so look for the result in its file. */
  async sweep(root, live, watched) {
    for (const a of [...this.map.values()]) {
      if (!a.outside) continue;
      if (!watched) { this.drop(a.id); continue; }
      if (a.before && (await this.finished(root, a))?.some((x) => !a.before.has(x))) { this.drop(a.id); continue; }
      const s = live.find((x) => x.id === a.session);
      if (!a.agent && s?.status === 'idle' && Date.now() - a.at > 3000) this.drop(a.id);
    }
  }
}
