import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { quickSkip, redact, cleanPrompt, checkKind, scanCommand, toolResults, resultText, toolItems, parseRecord } from '../server/transcript.mjs';
import { scratch } from './helpers.mjs';

const at = '2026-12-01T10:00:00.000Z', T = Date.parse(at);

test('quickSkip drops bulky records without parsing them', () => {
  assert.ok(quickSkip('{"type":"api-request","x":1}'));
  assert.ok(quickSkip('{"type":"user","message":{"role":"user","content":[{"tool_use_id":"t1","type":"tool_result"}]}}'));
  assert.ok(!quickSkip('{"type":"user","message":{"role":"user","content":"hello"}}'));
  assert.ok(!quickSkip('{"type":"assistant","message":{}}'));
});

test('redact masks keys, tokens and passwords', () => {
  assert.equal(redact('key sk-ant-abcdefghijklmnopqrstuv here'), 'key [secret] here');
  assert.match(redact('ghp_' + 'a'.repeat(30)), /\[secret\]/);
  assert.equal(redact('password: hunter22'), 'password: [secret]');
  assert.equal(redact('my api key is abcd1234'), 'my api key is [secret]');
  assert.equal(redact('plain words stay'), 'plain words stay');
});

test('cleanPrompt strips harness wrappers and shortens pasted blocks', () => {
  const t = cleanPrompt('<system-reminder>noise</system-reminder>fix the bug\n\n\n\n<pasted_content id="x">' + 'line '.repeat(100) + '</pasted_content id="x">');
  assert.ok(t.startsWith('fix the bug\n\n[pasted: line line'));
  assert.ok(!t.includes('noise'));
  assert.ok(t.length < 260);
  assert.equal(cleanPrompt([{ type: 'text', text: 'a' }, { type: 'image' }]), 'a\n[image]');
  assert.equal(cleanPrompt(42), '');
});

test('checkKind names test, type, lint and build runs, never watchers', () => {
  assert.equal(checkKind('npx tsc --noEmit -p .'), 'types');
  assert.equal(checkKind('npm test'), 'test');
  assert.equal(checkKind('node --test test/'), 'test');
  assert.equal(checkKind('npm run lint'), 'lint');
  assert.equal(checkKind('npm run build'), 'build');
  assert.equal(checkKind('vitest --watch'), null);
  assert.equal(checkKind('npm run dev'), null);
  assert.equal(checkKind('ls -la'), null);
});

test('scanCommand keeps only paths that exist, and remote hosts', () => {
  const d = scratch('scan');
  fs.mkdirSync(path.join(d, 'src'));
  fs.writeFileSync(path.join(d, 'src', 'a.js'), '');
  const s = scanCommand('cat src/a.js src/missing.js && curl https://api.example.com/x && ssh root@deploy.example.org ls && curl http://localhost:3000', d);
  assert.equal(s.paths.length, 1);
  assert.ok(s.paths[0].endsWith('/src/a.js'));
  assert.deepEqual(s.hosts.sort(), ['api.example.com', 'deploy.example.org']);
});

test('toolResults reads tool outcomes from the raw line', () => {
  const line = JSON.stringify({ type: 'user', message: { role: 'user', content: [
    { tool_use_id: 't1', type: 'tool_result', content: 'ok' },
    { tool_use_id: 't2', type: 'tool_result', content: 'boom', is_error: true },
  ] }, timestamp: at });
  const r = toolResults(line);
  assert.equal(r.ts, T);
  assert.deepEqual(r.results.map(x => [x.tuid, x.err]), [['t1', false], ['t2', true]]);
  assert.equal(resultText(r.results[1].block), 'boom');
  assert.equal(toolResults('{"type":"assistant"}'), null);
});

test('toolItems maps each tool to the items the city draws', () => {
  assert.deepEqual(toolItems({ name: 'Edit', id: 'a', input: { file_path: 'C:\\r\\x.ts' } }), [{ tool: 'Edit', tuid: 'a', kind: 'write', path: 'C:/r/x.ts' }]);
  assert.equal(toolItems({ name: 'Read', id: 'a', input: { file_path: '/r/x' } })[0].kind, 'read');
  assert.deepEqual(toolItems({ name: 'TodoWrite', id: 'a', input: {} }), []);
  const cmd = toolItems({ name: 'Bash', id: 'b', input: { command: 'npm test', description: 'Run tests' } });
  assert.equal(cmd[0].kind, 'cmd');
  assert.equal(cmd[0].chk, 'test');
  const mcp = toolItems({ name: 'mcp__claude-in-chrome__navigate', id: 'c', input: { url: 'https://www.example.com/a' } });
  assert.equal(mcp[0].target, 'example.com', 'a browser call is work on the site it points at');
  assert.equal(toolItems({ name: 'mcp__claude_ai_Slack__send', id: 'd', input: {} })[0].target, 'Slack');
  assert.equal(toolItems({ name: 'Agent', id: 'e', input: { description: 'look', subagent_type: 'Explore' } })[0].target, 'Explore');
});

test('parseRecord counts human prompts only', () => {
  const human = parseRecord({ type: 'user', timestamp: at, uuid: 'u1', origin: { kind: 'human' }, sessionId: 's', cwd: 'C:/r', message: { content: 'build it' } });
  assert.deepEqual(human.items, [{ kind: 'prompt', ts: T, text: 'build it', uuid: 'u1' }]);
  assert.equal(human.meta.sessionId, 's');
  // regression: scripted `claude -p` prompts are turnOrigin "sdk" and must not count as tasks
  assert.deepEqual(parseRecord({ type: 'user', timestamp: at, turnOrigin: 'sdk', message: { content: 'x' } }).items, []);
  assert.equal(parseRecord({ type: 'user', timestamp: at, turnOrigin: 'human', message: { content: 'x' } }).items.length, 1);
  assert.deepEqual(parseRecord({ type: 'user', isSidechain: true, origin: { kind: 'human' }, message: { content: 'x' } }).items, []);
  assert.deepEqual(parseRecord({ type: 'user', origin: { kind: 'human' }, message: { content: [{ type: 'tool_result', tool_use_id: 't' }] } }).items, []);
  assert.deepEqual(parseRecord({ type: 'user', origin: { kind: 'human' }, message: { content: 'This session is being continued from a previous conversation...' } }).items, []);
});

test('parseRecord reads assistant tool calls, usage and compactions', () => {
  const r = parseRecord({ type: 'assistant', timestamp: at, cwd: 'C:/r', message: { id: 'm1', model: 'claude-opus-5-5', stop_reason: 'tool_use', usage: { input_tokens: 5 },
    content: [{ type: 'text', text: 'hi' }, { type: 'tool_use', id: 't1', name: 'Write', input: { file_path: 'C:/r/a.md' } }] } });
  assert.equal(r.meta.model, 'claude-opus-5-5');
  assert.equal(r.meta.stop, 'tool_use');
  assert.equal(r.meta.usage.id, 'm1');
  assert.deepEqual(r.items, [{ tool: 'Write', tuid: 't1', kind: 'write', path: 'C:/r/a.md', ts: T }]);
  assert.equal(parseRecord({ type: 'assistant', message: { model: '<synthetic>', usage: {} } }).meta.usage, undefined);
  const c = parseRecord({ type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'auto', preTokens: 100, postTokens: 10 } });
  assert.deepEqual(c.meta.compact, { trigger: 'auto', pre: 100, post: 10 });
  assert.equal(parseRecord({ type: 'ai-title', aiTitle: 'Fix login' }).meta.title, 'Fix login');
});

test('parseRecord: a queued human prompt counts once, with its source uuid', () => {
  const r = parseRecord({ type: 'attachment', timestamp: at, uuid: 'x', attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'human' }, prompt: 'next', source_uuid: 'src' } });
  assert.deepEqual(r.items, [{ kind: 'prompt', ts: T, text: 'next', uuid: 'src', queued: true }]);
});

test('unknown record types are ignored, never fatal', () => {
  assert.deepEqual(parseRecord({ type: 'something-new', foo: 1 }).items, []);
  assert.deepEqual(parseRecord({}).items, []);
});
