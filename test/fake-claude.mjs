// Stands in for Claude Code: asks permission for every message, then reports what it was told.
import readline from 'node:readline';
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
let n = 0;
out({ type: 'args', args: process.argv.slice(2) });
readline.createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (m.type === 'user' && m.message.content === 'crash') { process.stderr.write('No conversation found'); process.exit(1); }
  if (m.type === 'user') out({ type: 'control_request', request_id: `r${++n}`, request: { subtype: 'can_use_tool', tool_name: 'Edit', input: { file_path: 'a.txt', old_string: '1', new_string: m.message.content }, permission_suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'localSettings' }] } });
  if (m.type === 'control_response') out({ type: 'told', d: m.response });
  if (m.type === 'control_request' && m.request.subtype === 'stop_task') return out({ type: 'control_response', response: { subtype: m.request.task_id === 'a1' ? 'success' : 'error', request_id: m.request_id } });
  if (m.type === 'control_request') { out({ type: 'control_cancel_request', request_id: `r${n}` }); out({ type: 'result', is_error: true }); }
}).on('close', () => process.exit(0));
