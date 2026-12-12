import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { parseCodexRecord, isCodexFile, CODEX_DIR } from '../server/codex.mjs';

const at = '2026-12-01T10:00:00.000Z', T = Date.parse(at);
const ev = item => ({ type: 'event_msg', timestamp: at, payload: { type: 'item_completed', item } });

test('session_meta and turn_context carry cwd and model forward', () => {
  const ctx = { sid: 's' };
  const m = parseCodexRecord({ type: 'session_meta', timestamp: at, payload: { cwd: 'C:\\r\\proj', cli_version: '0.166', git: { branch: 'main' } } }, ctx);
  assert.deepEqual(m.meta, { ts: T, cwd: 'C:/r/proj', branch: 'main', version: '0.166', entrypoint: 'codex' });
  parseCodexRecord({ type: 'turn_context', payload: { model: 'gpt-5' } }, ctx);
  assert.equal(ctx.model, 'gpt-5');
  assert.equal(ctx.cwd, 'C:/r/proj');
});

// Codex counts cached tokens inside input_tokens; Claude doesn't. The split keeps prices comparable.
test('token usage splits cached tokens out of input', () => {
  const ctx = { sid: 's', model: 'gpt-5' };
  const r = parseCodexRecord({ type: 'token_usage_record', timestamp: at, payload: { response_id: 'r1', usage: { input_tokens: 1000, cached_input_tokens: 700, output_tokens: 50 } } }, ctx);
  assert.deepEqual(r.meta.usage, { id: 'r1', model: 'gpt-5', u: { input_tokens: 300, output_tokens: 50, cache_read_input_tokens: 700, cache_creation_input_tokens: 0 } });
});

test('a user message is a prompt; task events set the session state', () => {
  const r = parseCodexRecord(ev({ id: 'u1', type: 'UserMessage', content: [{ type: 'text', text: 'add a test' }] }), {});
  assert.deepEqual(r.items, [{ kind: 'prompt', ts: T, text: 'add a test', uuid: 'u1' }]);
  assert.equal(parseCodexRecord({ type: 'event_msg', payload: { type: 'task_complete' } }, {}).meta.stop, 'end_turn');
  assert.equal(parseCodexRecord({ type: 'event_msg', payload: { type: 'task_started' } }, {}).meta.stop, 'running');
});

test('a shell command unwraps its interpreter and reports its outcome', () => {
  const ctx = { cwd: 'C:/r' };
  const r = parseCodexRecord(ev({ id: 'c1', type: 'CommandExecution', command: ['powershell.exe', '-Command', 'npm test'], status: 'failed', exit_code: 1, aggregated_output: '1 failing',
    parsed_cmd: [{ type: 'read', path: 'C:/Users/a/.codex/skills/deploy/SKILL.md' }] }), ctx);
  const cmd = r.items.find(i => i.kind === 'cmd');
  assert.equal(cmd.tool, 'shell');
  assert.equal(cmd.chk, 'test');
  assert.ok(r.items.some(i => i.kind === 'read'));
  assert.ok(r.items.some(i => i.kind === 'skill' && i.target === 'deploy'), 'reading a SKILL.md is using the skill');
  assert.deepEqual(r.results, [{ tuid: 'c1', err: true, text: '1 failing' }]);
});

test('a file change writes every file it touches, moves included', () => {
  const r = parseCodexRecord(ev({ id: 'p1', type: 'FileChange', changes: { 'C:/r/a.ts': {}, 'C:/r/b.ts': { move_path: 'C:/r/c.ts' } } }), { cwd: 'C:/r' });
  assert.deepEqual(r.items.map(i => [i.kind, i.path]), [['write', 'C:/r/a.ts'], ['write', 'C:/r/b.ts'], ['write', 'C:/r/c.ts']]);
});

test('rollout files are recognised by their folder', () => {
  assert.ok(isCodexFile(path.join(CODEX_DIR, '2026', '12', '01', 'rollout-2026-12-01T10-00-00-abc.jsonl')));
  assert.ok(!isCodexFile('C:/Users/a/.claude/projects/x/abc.jsonl'));
});
