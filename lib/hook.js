// Adds or removes one entry in Claude Code's settings.json. It tells Claude to also
// ask this page when it needs permission. Everything else in the file stays as it is.
import fs from 'node:fs';
import path from 'node:path';

const OURS = /^http:\/\/127\.0\.0\.1:\d+\/hook\/permission$/;
const entry = (port, key) => ({ hooks: [{ type: 'http', url: `http://127.0.0.1:${port}/hook/permission`, timeout: 3600, headers: { Authorization: `Bearer ${key}` } }] });

function read(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return { text: null, data: {} }; throw e; }
  let data;
  try { data = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { /* below */ }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Object.assign(new Error("Claude's settings.json could not be read, so nothing was changed."), { code: 409 });
  return { text, data };
}

export class Hook {
  constructor({ file, backup, port, key }) { Object.assign(this, { file, backup, port, key }); }

  on() {
    try {
      const want = JSON.stringify(entry(this.port, this.key));
      return (read(this.file).data.hooks?.PermissionRequest ?? []).some((g) => JSON.stringify(g) === want);
    } catch { return false; }
  }

  set(on) {
    const { text, data } = read(this.file);
    const groups = (data.hooks?.PermissionRequest ?? [])
      .map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !OURS.test(h.url ?? '')) })).filter((g) => g.hooks.length);
    if (on) groups.push(entry(this.port, this.key));
    const hooks = { ...data.hooks, PermissionRequest: groups };
    if (!groups.length) delete hooks.PermissionRequest;
    const next = { ...data, hooks };
    if (!Object.keys(hooks).length) delete next.hooks;
    if (text !== null) fs.writeFileSync(this.backup, text, { mode: 0o600 });
    const real = text === null ? this.file : fs.realpathSync(this.file);
    const tmp = path.join(path.dirname(real), `settings.${process.pid}.tmp`);
    fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, real);
    return this.on();
  }
}
