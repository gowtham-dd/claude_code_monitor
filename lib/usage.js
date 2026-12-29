// Gets the numbers from Claude Code's own "/usage" report. Claude Code signs in
// by itself, so this program never sees the login. The report uses no quota.
import { spawn } from 'node:child_process';

function nameOf({ kind, scope }) {
  if (kind === 'session') return '5-hour limit';
  if (kind === 'weekly_all') return 'Weekly limit';
  // Some plans also have a limit for one model or product.
  const part = typeof scope === 'string' ? scope : scope?.model?.display_name ?? scope?.display_name;
  const base = String(kind).startsWith('weekly') ? 'Weekly limit' : String(kind).replaceAll('_', ' ');
  return part ? `${base}, ${part}` : base === 'Weekly limit' ? 'Other weekly limit' : base;
}

/** Picks the limits out of Claude Code's messages (one JSON object per line). */
export function readReport(text) {
  const rows = String(text).split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
  const result = rows.find((r) => r.type === 'result');
  if (!result) throw new Error('Claude Code did not answer. Check your internet connection.');
  const found = rows.find((r) => r.usage_report)?.usage_report.rate_limits?.limits ?? [];
  const limits = found.filter((l) => Number.isFinite(l.percent)).map((l) => {
    const used = Math.min(100, Math.max(0, Math.round(l.percent * 10) / 10));
    return { name: nameOf(l), used, left: Math.round((100 - used) * 10) / 10, resetsAt: Date.parse(l.resets_at) || null };
  });
  return { turns: result.num_turns, text: String(result.result ?? ''), limits };
}

/** Runs Claude Code once. No tools, plugins or saved session. */
export function runClaude(cwd) {
  return new Promise((resolve, reject) => {
    const args = ['-p', '/usage', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--safe-mode', '--tools', ''];
    const child = spawn(process.env.CLAUDE_PATH || 'claude', args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 45_000 });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (c) => { out += c; });
    child.stderr.resume();
    child.on('error', (e) => reject(new Error(e.code === 'ENOENT' ? 'Claude Code was not found on this PC.' : e.message)));
    child.on('close', () => { try { resolve(readReport(out)); } catch (e) { reject(e); } });
  });
}

/** Keeps the latest answer and asks again only when it is old. */
export class Usage {
  constructor({ run, every = 5 * 60_000, min = 15_000, clock = Date.now }) {
    Object.assign(this, { run, every, min, clock, data: null, error: null, tried: -Infinity, off: false, busy: null });
  }

  async get(force = false) {
    const age = this.clock() - this.tried;
    const due = age >= (force || this.error ? this.min : this.every);
    if (!this.off && (due || this.busy)) await (this.busy ??= this.load().finally(() => { this.busy = null; }));
    return { ...this.data, error: this.error };
  }

  async load() {
    this.tried = this.clock();
    try {
      const j = await this.run();
      // A real report costs no turns. Anything else means "/usage" was sent to
      // Claude as a chat message, which would use quota, so never repeat it.
      if (j.turns !== 0) {
        this.off = true;
        throw new Error('This version of Claude Code no longer gives a usage report this way, so checking has stopped. Type /usage in Claude Code instead.');
      }
      if (!j.limits.length) throw new Error(/log ?in|sign ?in|auth/i.test(j.text) ? 'Claude Code is signed out. Sign in there, then refresh.' : 'Claude Code gave no limits for this account. Type /usage in Claude Code to see what it says.');
      this.data = { limits: j.limits, at: this.clock() };
      this.error = null;
    } catch (e) { this.error = e.message; }
  }
}
