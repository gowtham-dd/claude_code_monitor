import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Usage, readReport } from '../lib/usage.js';

const NOW = Date.parse('2026-12-28T11:00:00Z');
const limit = (kind, percent, scope = null) => ({ kind, percent, resets_at: '2026-12-31T09:00:00+00:00', scope });
const lines = (limits, turns = 0, text = 'report') => [{ type: 'system' }, limits && { type: 'assistant', usage_report: { rate_limits: { limits } } }, { type: 'result', num_turns: turns, result: text }].filter(Boolean).map((x) => JSON.stringify(x)).join('\n');
const GOOD = readReport(lines([limit('session', 14), limit('weekly_all', 21), limit('weekly_scoped', 0.5, { model: { display_name: 'Opus' } })]));

test('reads every limit', () => {
  assert.deepEqual(GOOD.limits.map((x) => [x.name, x.used, x.left]), [['5-hour limit', 14, 86], ['Weekly limit', 21, 79], ['Weekly limit, Opus', 0.5, 99.5]]);
  assert.equal(GOOD.limits[0].resetsAt, Date.parse('2026-12-31T09:00:00Z'));
  assert.equal(readReport(lines([{ ...limit('session', 120), resets_at: null }])).limits[0].left, 0);
  assert.throws(() => readReport('not json'), /did not answer/);
});
test('signed out, or an account with no limits, is explained', async () => {
  const say = (text) => new Usage({ run: async () => readReport(lines(null, 0, text)) }).get();
  assert.match((await say('Please run /login')).error, /signed out/);
  assert.match((await say('Nothing here')).error, /no limits/);
});
test('asks rarely, shares one check, keeps old numbers on failure', async () => {
  let t = NOW, calls = 0, fail = false;
  const u = new Usage({ clock: () => t, run: async () => { calls++; if (fail) throw new Error('offline'); return GOOD; } });
  await Promise.all([u.get(), u.get(), u.get(true)]); assert.equal(calls, 1);
  t += 60_000; await u.get(); assert.equal(calls, 1);
  await u.get(true); await u.get(true); assert.equal(calls, 2);
  t += 300_000; fail = true; const r = await u.get();
  assert.equal(r.error, 'offline'); assert.equal(r.limits.length, 3);
  fail = false; t += 15_000; assert.equal((await u.get()).error, null);
});
test('stops for good if the report ever starts using quota', async () => {
  let t = NOW, calls = 0;
  const u = new Usage({ clock: () => t, run: async () => { calls++; return readReport(lines(null, 1, 'Hello!')); } });
  assert.match((await u.get()).error, /checking has stopped/);
  t += 1e9; await u.get(true); await u.get(); assert.equal(calls, 1);
});
