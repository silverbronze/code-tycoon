// The Agent SDK runner (server/claudesdk.mjs) against a scripted query(): no CLI, no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.CODETYCOON_SDK_BG_GRACE_MS = '60';
const sdk = await import('../server/claudesdk.mjs');
const { runClaudeSdk, _setSdkQuery, setPermissionAsker, sdkSession, toolLabel } = sdk;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const REPORT = '{"status": "done", "summary": "ok"}';
const result = (text, total = 0.5, extra = {}) => ({ type: 'result', subtype: 'success', result: text, total_cost_usd: total, permission_denials: [], session_id: 'sid-1', ...extra });
const assistant = content => ({ type: 'assistant', parent_tool_use_id: null, session_id: 'sid-1', message: { content } });
const bgChanged = n => ({ type: 'system', subtype: 'background_tasks_changed', session_id: 'sid-1', tasks: Array.from({ length: n }, (_, i) => ({ task_id: 't' + i, task_type: 'local_agent', description: 'x' })) });

// A fake query(): script(ctl) emits messages with ctl.emit and reads the user's input with
// ctl.next(); ctl.log records interrupt / close / setPermissionMode calls
function fakeQuery(script) {
  const ctl = { log: [], options: null, inputs: [] };
  _setSdkQuery(({ prompt, options }) => {
    ctl.options = options;
    const out = [];
    let wake = null, done = false;
    ctl.emit = m => { out.push(m); wake?.(); };
    ctl.end = () => { done = true; wake?.(); };
    const it = prompt[Symbol.asyncIterator]();
    ctl.next = async () => { const r = await it.next(); if (!r.done) ctl.inputs.push(r.value.message.content); return r.done ? null : r.value.message.content; };
    (async () => { await script(ctl); ctl.end(); })().catch(e => { ctl.error = e; ctl.end(); });
    return {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          while (out.length) yield out.shift();
          if (done) return;
          await new Promise(r => { wake = r; });
          wake = null;
        }
      },
      interrupt: async () => { ctl.log.push('interrupt'); ctl.onInterrupt?.(); },
      close: () => { ctl.log.push('close'); ctl.end(); },
      setPermissionMode: async m => { ctl.log.push('mode:' + m); },
    };
  });
  return ctl;
}

const base = { want: null, tools: 'task', cwd: process.cwd(), prompt: 'do it', perm: 'ask', allow: ['Bash(npm test)'], persist: true, timeoutMs: 10e3 };
const isDone = t => t.includes('"status"');

test('a turn with its report ends the run; cost is what this run added to the session', async () => {
  const ctl = fakeQuery(async c => {
    await c.next();
    c.emit({ type: 'system', subtype: 'init', session_id: 'sid-1' });
    c.emit(assistant([{ type: 'tool_use', name: 'Edit', input: { file_path: 'C:\\x\\web\\src\\board.ts' } }]));
    c.emit(result('Done.\n' + REPORT, 1.25));
  });
  const events = [];
  const r = await runClaudeSdk({ ...base, isDone, costBase: 1, onEvent: e => events.push(e) }, 'claude-sonnet-5-5');
  assert.equal(r.sid, 'sid-1');
  assert.equal(r.cost, 0.25);
  assert.equal(r.total, 1.25);
  assert.match(r.text, /"status"/);
  assert.deepEqual(events, [{ kind: 'tool', label: 'Edit web/src/board.ts' }]);
  assert.deepEqual(ctl.inputs, ['do it']);
  assert.equal(ctl.options.permissionMode, 'acceptEdits');
  assert.deepEqual(ctl.options.allowedTools, ['Bash(npm test)']);
  assert.ok(ctl.log.includes('close'));
});

// regression: a -p run that ended its turn waiting for background agents was over for good
// (cut short); an SDK session stays open and its next turn brings the report
test('a turn that ends while background tasks are out waits for the turn they start', async () => {
  fakeQuery(async c => {
    await c.next();
    c.emit(bgChanged(2));
    c.emit(result('Started two agents, waiting for them.'));
    await sleep(30);
    c.emit(bgChanged(0));
    c.emit(assistant([{ type: 'text', text: 'Both are back.' }]));
    c.emit(result('Both are back.\n' + REPORT, 0.9));
  });
  const events = [];
  const r = await runClaudeSdk({ ...base, isDone, onEvent: e => events.push(e) }, null);
  assert.match(r.text, /Both are back/);
  assert.equal(r.cost, 0.9);
  assert.ok(events.some(e => e.kind === 'wait'));
});

test('no report and nothing out: the run ends at once (the board resumes it as cut short)', async () => {
  fakeQuery(async c => { await c.next(); c.emit(result('I think it is fine.')); await sleep(500); });
  const t0 = Date.now();
  const r = await runClaudeSdk({ ...base, isDone }, null);
  assert.equal(r.text, 'I think it is fine.');
  assert.ok(Date.now() - t0 < 2000);
});

test('background tasks back but no new turn: the run ends after the grace period', async () => {
  fakeQuery(async c => {
    await c.next();
    c.emit(bgChanged(1));
    c.emit(result('Waiting for the agent.'));
    await sleep(10);
    c.emit(bgChanged(0));
    await sleep(500);
  });
  const r = await runClaudeSdk({ ...base, isDone }, null);
  assert.equal(r.text, 'Waiting for the agent.');
});

test('a message sent while it runs goes into the same session', async () => {
  let handle;
  const ctl = fakeQuery(async c => {
    await c.next();
    c.emit({ type: 'system', subtype: 'init', session_id: 'sid-1' });
    await sleep(10);
    handle.send('use the old URL too');
    const said = await c.next();
    c.emit(result('Kept both.\n' + REPORT));
    assert.equal(said, 'use the old URL too');
  });
  const events = [];
  await runClaudeSdk({ ...base, isDone, onSpawn: h => { handle = h; }, onEvent: e => events.push(e) }, null);
  assert.deepEqual(ctl.inputs, ['do it', 'use the old URL too']);
  assert.ok(events.some(e => e.kind === 'you'));
  assert.equal(handle.send('too late'), false);
});

test('Stop interrupts the turn first, then the run counts as stopped', async () => {
  let handle;
  const ctl = fakeQuery(async c => {
    await c.next();
    c.onInterrupt = () => c.emit(result('Interrupted.', 0.1, { subtype: 'error_during_execution', errors: ['interrupted'] }));
    await sleep(500);
  });
  setTimeout(() => { handle.stopped = true; handle.kill(); }, 20);
  await assert.rejects(runClaudeSdk({ ...base, isDone, onSpawn: h => { handle = h; } }, null), /stopped/);
  assert.equal(ctl.log[0], 'interrupt');
  assert.ok(ctl.log.includes('close'));
});

test('permission requests go to the asker with the suggestions, and its decision goes back', async () => {
  const asked = [];
  setPermissionAsker(async h => { asked.push(h); assert.ok(sdkSession(h.session_id), 'the hook path lets this session through'); return { 'npm test': { behavior: 'allow', updatedPermissions: h.permission_suggestions }, 'npm publish': { behavior: 'deny', message: 'use yarn' }, 'rm -rf dist': null }[h.tool_input.command]; });
  const answers = [];
  const ctl = fakeQuery(async c => {
    await c.next();
    c.emit({ type: 'system', subtype: 'init', session_id: 'sid-1' });
    await sleep(5);
    for (const command of ['npm test', 'npm publish', 'rm -rf dist']) answers.push(await c.options.canUseTool('Bash', { command }, { signal: new AbortController().signal, suggestions: ['sug'] }));
    c.emit(result(REPORT));
  });
  ctl.options = null;
  await runClaudeSdk({ ...base, isDone }, null);
  assert.equal(asked.length, 3);
  assert.deepEqual(answers[0], { behavior: 'allow', updatedInput: { command: 'npm test' }, updatedPermissions: ['sug'] });
  assert.equal(answers[1].message, 'use yarn');
  assert.match(answers[2].message, /Nobody answered/);
  assert.equal(sdkSession('sid-1'), false, 'the session is let go when the run ends');
  setPermissionAsker(null);
});

test('questions are asked live, except from an unattended board run (bypass permissions)', async () => {
  setPermissionAsker(async () => ({ behavior: 'allow', updatedInput: { answers: { a: 'b' } } }));
  const askIn = async o => {
    const ctl = fakeQuery(async c => { await c.next(); c.emit({ type: 'system', subtype: 'init', session_id: 'sid-1' }); c.answer = await c.options.canUseTool('AskUserQuestion', { questions: [] }, {}); c.emit(result(REPORT)); });
    await runClaudeSdk({ ...base, ...o }, null);
    return ctl.answer;
  };
  assert.equal((await askIn({ perm: 'full', isDone })).behavior, 'deny', 'questions go in the report, where the board shows them');
  assert.deepEqual((await askIn({ perm: 'manual', isDone })).updatedInput, { answers: { a: 'b' } });
  assert.equal((await askIn({ perm: 'full' })).behavior, 'allow');
  setPermissionAsker(null);
});

test('a failed start is an error, not an empty result', async () => {
  fakeQuery(async c => { await c.next(); throw Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }); });
  await assert.rejects(runClaudeSdk({ ...base, isDone }, null), /CLI not found|without a result/);
});

// perms.mjs: an SDK session's PermissionRequest hook must not be held (it would answer before
// canUseTool is asked); canUseTool's card waits for the user and resolves with the answer
test('perms: the hook lets an SDK session through; askLive shows a card and returns the answer', async () => {
  const perms = await import('../server/perms.mjs');
  let hookAnswer = 'unset';
  const ctl = fakeQuery(async c => {
    await c.next();
    c.emit({ type: 'system', subtype: 'init', session_id: 'sid-hook' });
    await sleep(5);
    perms.onPermissionRequest({ session_id: 'sid-hook', tool_name: 'Bash', tool_input: { command: 'npm publish' }, cwd: process.cwd() }, b => { hookAnswer = b; });
    const p = c.options.canUseTool('Bash', { command: 'npm publish' }, { signal: new AbortController().signal });
    await sleep(5);

    const card = perms.listPerms().perms.find(x => x.cmd === 'npm publish');
    assert.ok(card, 'the card is up');
    assert.ok(card.until - card.at > 30 * 60e3, 'it waits as long as a task run may last, not 9 minutes');
    assert.deepEqual(perms.answerPerm(card.id, 'Allow all'), { ok: true });
    c.answer = await p;
    c.emit(result(REPORT));
  });
  await runClaudeSdk({ ...base, isDone }, null);
  assert.equal(hookAnswer, null, 'no decision from the hook');
  assert.equal(ctl.answer.behavior, 'allow');
  // a run that ends takes its open card with it
  const ac = new AbortController();
  const q = perms.askLive({ session_id: 'sid-x', tool_name: 'Write', tool_input: { file_path: 'a' }, cwd: process.cwd() }, ac.signal);
  assert.equal(perms.listPerms().perms.length, 1);
  ac.abort();
  assert.equal(await q, null);
  assert.equal(perms.listPerms().perms.length, 0);
  setPermissionAsker(null);
});

test('toolLabel: one short line per tool call', () => {
  assert.equal(toolLabel('Bash', { command: 'npm test -- board', description: 'Run the board tests' }), 'Bash npm test -- board');
  assert.equal(toolLabel('Read', { file_path: '/home/x/proj/server/board.mjs' }), 'Read proj/server/board.mjs');
  assert.equal(toolLabel('Grep', { pattern: 'runAgent' }), 'Grep runAgent');
  assert.equal(toolLabel('TodoWrite', {}), 'TodoWrite');
});
