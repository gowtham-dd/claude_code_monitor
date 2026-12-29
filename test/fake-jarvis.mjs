// Stands in for Claude Code when Jarvis asks it something.
let text = '';
process.stdin.on('data', (d) => { text += d; }).on('end', () => {
  const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
  if (text.includes('Question: fail')) { out({ type: 'result', is_error: true, result: 'Limit reached' }); return; }
  if (text.includes('Question: wait')) { setTimeout(() => {}, 60_000); return; }
  if (process.argv.includes('--json-schema')) { out({ type: 'result', is_error: false, structured_output: { headline: 'Good day', work: [{ name: 'Shop', folder: 'shop', done: [...'abcdefghijk'].map((title) => ({ title, text: 'did it' })), waiting: [] }, { name: 'Empty', folder: 'x', done: [], waiting: [] }] } }); return; }
  for (const t of ['Two ', 'words']) out({ type: 'stream_event', event: { delta: { type: 'text_delta', text: t } } });
  out({ type: 'result', is_error: false, result: 'Two words', echo: { args: process.argv.slice(2), text } });
});
