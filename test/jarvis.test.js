import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Jarvis, dayNotes, turnsBetween } from '../lib/jarvis.js';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-jarvis.mjs');
const dirs = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const make = () => new Jarvis({ cwd: os.tmpdir(), command: process.execPath, prefix: [FAKE] });

test('Jarvis has no tools, saves nothing, streams, and remembers the last answers', async () => {
  const j = make(); const seen = []; let raw; const run = j.run; j.run = async function (o) { raw = await run.call(this, o); return raw; };
  assert.equal(await j.ask('how?', 'NOTES', { onText: (t) => seen.push(t) }), 'Two words');
  assert.deepEqual(seen, ['Two ', 'words']);
  const { args, text } = raw.echo;
  assert.equal(args[args.indexOf('--tools') + 1], ''); assert.ok(args.includes('--safe-mode') && args.includes('--no-session-persistence'));
  assert.match(text, /<notes>\nNOTES\n<\/notes>/); assert.doesNotMatch(text, /<earlier>/);
  await j.ask('and?', 'NOTES'); assert.match(raw.echo.text, /User: how\?\nJarvis: Two words/);
  await assert.rejects(j.ask('fail', ''), /Limit reached/);
  const stop = new AbortController(); setTimeout(() => stop.abort(), 300);
  await assert.rejects(j.ask('wait', '', { signal: stop.signal }), /Stopped/); assert.equal(j.running.size, 0);
});

test('the summary is checked before it is shown', async () => {
  const s = await make().summary('today', 'x');
  assert.equal(s.work.length, 1); assert.equal(s.work[0].done.length, 9); assert.deepEqual(s.work[0].done[0], { title: 'a', text: 'did it' });
});

test('notes hold only the wanted chats and times, and stay under the limit', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jar-')); dirs.push(dir);
  const A = '11111111-2222-3333-4444-555555555555', B = '21111111-2222-3333-4444-555555555555';
  const row = (type, t, text) => JSON.stringify({ type, uuid: `u${t}${type}`, timestamp: new Date(t).toISOString(), message: { role: type, content: [{ type: 'text', text }] } });
  for (const id of [A, B]) fs.writeFileSync(path.join(dir, `${id}.jsonl`), [row('user', 1000, 'old'), row('assistant', 1500, 'old reply'), row('user', 5000, 'fix it'), row('assistant', 6000, 'looking'), row('assistant', 7000, 'fixed')].join('\n') + '\n');
  const t = await turnsBetween(dir, new Set([A]), 4000, 9000);
  assert.deepEqual([...t.keys()], [A]); assert.deepEqual(t.get(A), [{ ts: 5000, ask: 'fix it', said: 'fixed' }]);
  const many = new Map([[A, Array.from({ length: 90 }, (_, i) => ({ ts: i, ask: 'q'.repeat(300), said: `${i} `.repeat(100) }))]]);
  const notes = dayNotes([{ id: A, project: 'p', title: 't' }], many, 10_000, 50);
  assert.ok(notes.length < 10_000); assert.match(notes, /89 89/); // the newest is kept
});
