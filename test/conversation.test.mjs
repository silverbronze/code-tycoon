// A session read as a conversation (server/conversation.mjs): what "Open session" shows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConversation, toolView } from '../server/conversation.mjs';

const at = (s) => `2026-12-01T10:00:${String(s).padStart(2, '0')}.000Z`;
const L = o => JSON.stringify(o);
const lines = [
  L({ type: 'file-history-snapshot', snapshot: {} }),
  L({ type: 'user', timestamp: at(1), cwd: '/home/x/proj', message: { role: 'user', content: 'Fix the <b>login</b> bug<system-reminder>secret stuff</system-reminder>' } }),
  L({ type: 'assistant', timestamp: at(2), message: { id: 'm1', model: 'claude-opus', content: [{ type: 'text', text: 'Looking at it.' }] } }),
  L({ type: 'assistant', timestamp: at(2), message: { id: 'm1', model: 'claude-opus', content: [{ type: 'tool_use', id: 'tu1', name: 'Edit', input: { file_path: '/home/x/proj/src/login.ts', old_string: 'a', new_string: 'b' } }] } }),
  L({ type: 'user', timestamp: at(3), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'The file was updated' }] } }),
  L({ type: 'assistant', timestamp: at(4), message: { id: 'm2', content: [{ type: 'tool_use', id: 'tu2', name: 'Bash', input: { command: 'npm test', description: 'Run tests' } }] } }),
  L({ type: 'user', timestamp: at(5), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu2', is_error: true, content: [{ type: 'text', text: '1 failing' }] }] } }),
  L({ type: 'assistant', timestamp: at(6), message: { id: 'm3', content: [{ type: 'text', text: 'Part one.' }] } }),
  L({ type: 'assistant', timestamp: at(6), message: { id: 'm3', content: [{ type: 'text', text: 'Part two.' }] } }),
  L({ type: 'user', timestamp: at(7), isSidechain: true, message: { role: 'user', content: 'subagent prompt' } }),
  L({ type: 'user', timestamp: at(8), message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } }),
  '{not json',
];

test('a transcript reads as prompts, replies, tool calls with results, and notes', () => {
  const m = parseConversation(lines);
  assert.deepEqual(m.map(x => x.k), ['user', 'text', 'tool', 'tool', 'text', 'note']);
  assert.equal(m[0].text, 'Fix the <b>login</b> bug');
  assert.equal(m[2].name, 'Edit');
  assert.equal(m[2].title, 'src/login.ts');
  assert.equal(m[2].input, '- a\n+ b');
  assert.equal(m[2].out, 'The file was updated');
  assert.equal(m[3].title, 'Run tests');
  assert.equal(m[3].err, true);
  assert.equal(m[3].out, '1 failing');
  assert.equal(m[4].text, 'Part one.\n\nPart two.');
  assert.match(m[5].text, /Interrupted/);
});

test('a reply followed by more work in the same turn is marked mid, the turn\'s last reply is not', () => {
  const m = parseConversation(lines);
  assert.equal(m[1].mid, true);        // "Looking at it." then an Edit
  assert.equal(m[4].mid, undefined);   // the last words before the next prompt
});

test('a tool call that has not answered yet has no output', () => {
  const m = parseConversation(lines.slice(0, 6));
  assert.equal(m.at(-1).k, 'tool');
  assert.equal(m.at(-1).out, null);
});

test('tool results are clipped and keys masked', () => {
  const big = 'x'.repeat(9000);
  const m = parseConversation([
    L({ type: 'assistant', timestamp: at(1), message: { id: 'a', content: [{ type: 'tool_use', id: 't', name: 'Read', input: { file_path: '/a/b.ts' } }] } }),
    L({ type: 'user', timestamp: at(2), message: { content: [{ type: 'tool_result', tool_use_id: 't', content: big + ' sk-ant-abcdefghijklmnopqrstuv' }] } }),
  ]);
  assert.ok(m[0].out.length < 4200);
  assert.match(m[0].out, /more characters/);
  const k = parseConversation([L({ type: 'assistant', message: { id: 'b', content: [{ type: 'text', text: 'key sk-ant-abcdefghijklmnopqrstuv' }] } })]);
  assert.equal(k[0].text, 'key [secret]');
});

test('toolView names MCP tools by server and keeps paths outside the folder whole', () => {
  assert.deepEqual(toolView({ name: 'mcp__claude_ai_Gmail__search_threads', input: {} }, null).name, 'Gmail');
  assert.equal(toolView({ name: 'Read', input: { file_path: 'C:\\other\\x.ts' } }, 'C:/proj').title, 'C:/other/x.ts');
});

// regression: a background command's end came into the session as a user turn and the page showed a
// raw "<tool-use-…" prompt card (2026-12-21 phone audit): it is a note, worded
test('a background task notification is a note, not a prompt', () => {
  const text = '<task-notification>\n<task-id>b0m</task-id>\n<tool-use-id>toolu_1</tool-use-id>\n<output-file>C:\\x\\b0m.output</output-file>\n<status>failed</status>\n<summary>Background command "npm run ui &gt; log 2&gt;&amp;1" failed with exit code 1</summary>\n</task-notification>';
  const m = parseConversation([L({ type: 'user', timestamp: at(1), origin: { kind: 'task-notification' }, message: { role: 'user', content: text } })]);
  assert.equal(m.filter(x => x.k === 'user').length, 0);
  assert.deepEqual(m.map(x => [x.k, x.text]), [['note', 'Background command "npm run ui > log 2>&1" failed with exit code 1']]);
});
