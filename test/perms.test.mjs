// Permission prompts answered from Code Tycoon (server/perms.mjs): the same card for the hook and
// the prompt tool, the answers VS Code offers, and what each one changes for the rest of a run.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { repo, scratch, write } from './helpers.mjs';
import { agent, installFakeAgent } from './fake-agent.mjs';

await installFakeAgent();
const { db } = await import('../server/db.mjs');
const { projectId, norm } = await import('../server/paths.mjs');
const root = norm(repo({ 'README.md': '# permproj\n', 'src/app.js': 'export const v = 1;\n' }, 'permproj')), pid = projectId(root);
db.prepare('INSERT OR REPLACE INTO projects(id, root, name, prompts) VALUES(?,?,?,1)').run(pid, root, 'permproj');
const board = await import('../server/board.mjs');
await new Promise(r => setImmediate(r));
const perms = await import('../server/perms.mjs');
const replies = await import('../server/replies.mjs');
const permrun = await import('../server/permrun.mjs');
const { permView, diffOf, cleanSuggestions, savedTo, saveLocalRules } = await import('../server/permview.mjs');
const { alwaysLabel } = await import('../web/src/permlabel.ts');
const { modeAllows, toMode, cliMode } = await import('../server/permmodes.mjs');

const cards = () => perms.listPerms().perms;
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(what, fn, ms = 10e3) { const end = Date.now() + ms; for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out: ' + what); await sleep(10); } }
// a hook request; .got is undefined while it is held
function hook(h) {
  const o = { got: undefined };
  o.handle = perms.onPermissionRequest({ session_id: 's-own', cwd: root, ...h }, b => { o.got = b; });
  return o;
}
const decision = o => o.got?.hookSpecificOutput?.decision;
const npm = [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test *' }], behavior: 'allow', destination: 'localSettings' }];
const bash = (command, extra = {}) => ({ tool_name: 'Bash', tool_input: { command, description: 'Run it' }, permission_suggestions: npm, ...extra });
afterEach(() => { for (const c of cards()) perms.answerPerm(c.id, { choice: 'no' }); });

let srv, base;
before(async () => {
  srv = http.createServer((req, res) => { let b = ''; req.on('data', d => { b += d; }); req.on('end', () => perms.onPermTool(req.url.split('/')[2], b, req, res)); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + srv.address().port;
});
after(() => { srv.closeAllConnections(); srv.close(); });
const rpc = (key, method, params, signal) => fetch(`${base}/mcp/${key}`, { method: 'POST', signal, body: JSON.stringify({ jsonrpc: '2.0', id: 7, method, params }) });
const toolAnswer = async res => JSON.parse(JSON.parse(/^data: (.*)$/m.exec(await res.text())[1]).result.content[0].text);

// ---------------------------------------------------------------- what a card shows
test('the headers read like Claude Code’s own prompts', () => {
  const head = (tool, input) => permView(tool, input).head.join('');
  assert.equal(head('Bash', { command: 'ls' }), 'Allow this bash command?');
  assert.equal(head('Bash', { command: 'ls', dangerouslyDisableSandbox: true }), 'Run outside sandbox?');
  assert.equal(head('Edit', { file_path: 'C:\\x\\a.ts', old_string: 'a', new_string: 'b' }), 'Make this edit to a.ts?');
  assert.equal(head('Write', { file_path: '/x/new.ts', content: 'hi' }), 'Allow write to new.ts?');
  assert.equal(head('ExitPlanMode', { plan: '# Do it' }), 'Accept this plan?');
  assert.equal(head('WebFetch', { url: 'https://a.b' }), 'Allow fetching this URL?');
  assert.equal(head('mcp__gmail__send', { to: 'x' }), 'Do you want to proceed with send (gmail)?');
});

test('an edit shows its diff; a write is compared with the file it replaces', () => {
  assert.equal(diffOf('a\nb\nc', 'a\nX\nc'), '  a\n- b\n+ X\n  c');
  const d = scratch('w'); write(d, { 'a.txt': 'one\ntwo\n' });
  assert.equal(permView('Write', { file_path: 'a.txt', content: 'one\nthree\n' }, d).diff, '  one\n- two\n+ three');
  assert.equal(permView('Write', { file_path: 'none.txt', content: 'x\n' }, d).diff, '+ x');
});

test('suggestions never carry a way to switch the checks off', () => {
  assert.deepEqual(cleanSuggestions([{ type: 'setMode', mode: 'bypassPermissions' }, { type: 'addRules', behavior: 'deny', rules: [{ toolName: 'Bash' }] }, ...npm]), npm);
  assert.equal(savedTo(npm, 'userSettings')[0].destination, 'userSettings');
  assert.equal(savedTo(npm, 'nonsense')[0].destination, 'localSettings');
});

test('modes: the old two ids still mean what they meant', () => {
  assert.deepEqual([toMode('ask'), toMode('plan'), toMode('x'), toMode(undefined)], ['ask', 'plan', 'full', 'full']);
  assert.deepEqual(['manual', 'ask', 'plan', 'auto', 'full'].map(cliMode), ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions']);
  assert.ok(modeAllows('ask', 'Edit') && !modeAllows('ask', 'Bash') && !modeAllows('manual', 'Edit'));
  assert.ok(!modeAllows('full', 'AskUserQuestion'), 'a question is the user’s in every mode');
});

// ---------------------------------------------------------------- answers (the user's own session)
test('Yes is once; Yes with a saved rule goes back with the picked place; the edited command runs', () => {
  const a = hook(bash('npm test a'));
  assert.equal(a.got, undefined, 'held');
  assert.deepEqual(perms.answerPerm(cards()[0].id, { choice: 'yes' }), { ok: true });
  assert.deepEqual(decision(a), { behavior: 'allow' });
  const b = hook(bash('npm test b'));
  perms.answerPerm(cards()[0].id, { choice: 'always', dest: 'userSettings' });
  assert.deepEqual(decision(b).updatedPermissions, [{ ...npm[0], destination: 'userSettings' }]);
  const c = hook(bash('npm test c'));
  perms.answerPerm(cards()[0].id, { choice: 'yes', command: 'npm test -- c' });
  assert.deepEqual(decision(c).updatedInput, { command: 'npm test -- c', description: 'Run it' });
});

test('a plain No stops the session; a No with words tells Claude what to do instead', () => {
  const a = hook(bash('rm -rf x'));
  perms.answerPerm(cards()[0].id, { choice: 'no' });
  assert.equal(decision(a).interrupt, true);
  assert.match(decision(a).message, /STOP what you are doing/);
  const b = hook(bash('rm -rf x'));
  perms.answerPerm(cards()[0].id, { choice: 'no', text: 'move it to trash' });
  assert.equal(decision(b).interrupt, undefined);
  assert.match(decision(b).message, /reason for the rejection: move it to trash$/);
});

test('a question needs every answer, and takes the user’s own words', () => {
  const q = hook({ tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Colour?', header: 'Colour', multiSelect: false, options: [{ label: 'Red', description: '' }, { label: 'Blue', description: '' }] }, { question: 'Size?', header: 'Size', options: [{ label: 'S' }] }] } });
  const c = cards()[0];
  assert.deepEqual(c.questions.map(x => x.options.length), [2, 1]);
  assert.match(perms.answerPerm(c.id, { choice: 'yes', answers: { 'Colour?': 'Red' } }).error, /every question/);
  perms.answerPerm(c.id, { choice: 'yes', answers: { 'Colour?': 'teal, please', 'Size?': 'S' } });
  assert.deepEqual(decision(q).updatedInput.answers, { 'Colour?': 'teal, please', 'Size?': 'S' });
  assert.equal(decision(q).updatedInput.questions.length, 2, 'the questions go back with them');
});

test('a plan: auto-accept edits, approve edits by hand, or keep planning', () => {
  const plan = () => hook({ tool_name: 'ExitPlanMode', tool_input: { plan: '# Plan' } });
  const go = b => { const p = plan(); perms.answerPerm(cards()[0].id, b); return decision(p); };
  assert.equal(go({ choice: 'yes' }).updatedPermissions[0].mode, 'acceptEdits');
  assert.equal(go({ choice: 'always' }).updatedPermissions[0].mode, 'default');
  const no = go({ choice: 'no', text: 'use sqlite' });
  assert.equal(no.behavior, 'deny');
  assert.match(no.message, /stay in plan mode.*use sqlite/);
});

test('answers from a page loaded before this still work', () => {
  const a = hook(bash('npm test z'));
  assert.deepEqual(perms.answerPerm(cards()[0].id, 'Allow'), { ok: true });
  assert.equal(decision(a).behavior, 'allow');
  assert.match(perms.answerPerm('nope', 'Allow').error, /already answered/);
});

test('answered in the terminal first: only that call’s card goes', () => {
  const a = hook(bash('npm test 1')), b = hook(bash('npm test 2'));
  perms.dropFor('s-own', { tool_name: 'Bash', tool_input: { command: 'npm test 1' } });
  assert.equal(a.got, null);
  assert.equal(b.got, undefined);
  assert.equal(cards().length, 1);
});

// ---------------------------------------------------------------- the prompt tool
test('the prompt tool speaks MCP only for a live run', async () => {
  permrun.setPermBase(base);
  assert.equal((await rpc('nokey', 'tools/list')).status, 404);
  const key = permrun.openRun({ kind: 'session', sid: 's-new' }, root, 'manual');
  assert.equal((await (await rpc(key, 'initialize', { protocolVersion: '2025-11-25' })).json()).result.protocolVersion, '2025-11-25');
  assert.deepEqual((await (await rpc(key, 'tools/list')).json()).result.tools.map(t => t.name), ['approve']);
  assert.equal((await (await rpc(key, 'server/discover')).json()).error.code, -32601);
  const args = permrun.permArgs(key);
  assert.ok(args[1].includes('/mcp/' + key));
  assert.equal(args[2], '--permission-prompt-tool', '--mcp-config is variadic: a flag must follow');
  permrun.closeRun(key);
  assert.equal((await rpc(key, 'tools/list')).status, 404);
  assert.deepEqual(permrun.permArgs(null), []);
});

test('hook and prompt tool are one card, which outlives the hook; waiting is not run time', async () => {
  permrun.setPermBase(base);
  const key = permrun.openRun({ kind: 'session', sid: 's-run' }, root, 'manual');
  const h = hook({ session_id: 's-run', ...bash('npm test x') });
  const res = await rpc(key, 'tools/call', { name: 'approve', arguments: { tool_name: 'Bash', input: { command: 'npm test x', description: 'Run it' } } });
  assert.equal(cards().length, 1);
  assert.ok(cards()[0].until - Date.now() > 3600e3, 'it waits for hours, not for the hook’s minutes');
  perms.dropRequest(h.handle); // the hook timed out
  assert.equal(cards().length, 1);
  await sleep(30);
  assert.ok(permrun.waitedMs(key) >= 20);
  perms.answerPerm(cards()[0].id, { choice: 'always', dest: 'session' });
  const d = await toolAnswer(res);
  assert.equal(d.behavior, 'allow');
  assert.deepEqual(d.updatedInput, { command: 'npm test x', description: 'Run it' }, 'an allow from the tool needs the input back');
  assert.equal(d.updatedPermissions[0].destination, 'session');
  const w = permrun.waitedMs(key); await sleep(20);
  assert.equal(permrun.waitedMs(key), w, 'the clock runs again once answered');
  permrun.closeRun(key);
});

test('a run that ends, or drops the call, takes its card along', async () => {
  permrun.setPermBase(base);
  const key = permrun.openRun({ kind: 'session', sid: 's-end' }, root, 'manual');
  const call = (c, signal) => rpc(key, 'tools/call', { name: 'approve', arguments: { tool_name: 'Bash', input: { command: c } } }, signal);
  const ac = new AbortController();
  await call('one', ac.signal);
  ac.abort();
  await until('the card to go', () => !cards().length);
  const res = await call('two');
  permrun.closeRun(key);
  assert.equal((await toolAnswer(res)).behavior, 'deny');
  assert.equal(cards().length, 0);
});

// ---------------------------------------------------------------- board tasks
async function running(token, mode, fn) {
  let out;
  agent.task(token, { summary: 'Done.', run: async o => { o.onSpawn({ kill() {} }); out = await fn(o); } });
  const t = board.create({ text: token + ' do it', pid, mode, autoRun: true }).task;
  return { id: t.id, get: () => board.listBoard().tasks.find(x => x.id === t.id), done: () => until(token + ' to end', () => { const x = board.listBoard().tasks.find(y => y.id === t.id); return x.runs.length && x.runs.at(-1).ended && x; }), out: () => out };
}

test('a task: the saved rule lands in the main folder, not in the worktree that goes away', async () => {
  const held = [];
  const t = await running('[t-prule]', 'manual', async o => {
    assert.deepEqual(o.asker.kind, 'task');
    assert.match(o.prompt, /AskUserQuestion/);
    const h = hook({ session_id: 'x', cwd: o.cwd, ...bash('npm test q') });
    held.push(h); await until('answer', () => h.got);
  });
  const c = await until('card', () => cards()[0]);
  assert.deepEqual(c.owner, { kind: 'task', id: t.id });
  perms.answerPerm(c.id, { choice: 'always', dest: 'localSettings' });
  assert.equal(decision(held[0]).updatedPermissions[0].destination, 'session');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, '.claude/settings.local.json'), 'utf8')).permissions.allow, ['Bash(npm test *)']);
  await t.done();
  assert.ok(t.get().allow === undefined || t.get().allow.includes('Bash(npm test *)'));
});

// regression: answering saved the new mode first, and the sweep over waiting cards answered this
// card too, so the CLI never got the mode change or the edited command
test('a task: allowing all edits switches it to Accept edits and lets the other edits through', async () => {
  const held = [];
  const t = await running('[t-pedit]', 'manual', async o => {
    const e = f => ({ session_id: 'x', cwd: o.cwd, tool_name: 'Edit', tool_input: { file_path: f, old_string: 'a', new_string: 'b' }, permission_suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] });
    held.push(hook(e('a')), hook(e('b')), hook({ session_id: 'x', cwd: o.cwd, ...bash('npm test w') }));
    await until('answers', () => held.every(h => h.got));
  });
  await until('cards', () => cards().length === 3);
  perms.answerPerm(cards().find(c => c.path === 'a').id, { choice: 'always' });
  assert.equal(decision(held[0]).updatedPermissions[0].mode, 'acceptEdits');
  assert.equal(decision(held[1]).behavior, 'allow');
  assert.equal(held[2].got, undefined, 'commands still ask');
  assert.equal(t.get().mode, 'ask');
  // the mode menu on the task answers what it covers
  board.boardAction(t.id, 'mode', { mode: 'full' });
  assert.equal(decision(held[2]).behavior, 'allow');
  await t.done();
});

test('a task: a plain No makes it stop and ask in its report; it never becomes a second Allow card', async () => {
  let d;
  agent.task('[t-pno]', { summary: 'Stopped.', denials: [{ tool_name: 'Bash', tool_input: { command: 'npm publish' } }, { tool_name: 'AskUserQuestion', tool_input: {} }], run: async o => {
    o.onSpawn({ kill() {} });
    const h = hook({ session_id: 'x', cwd: o.cwd, ...bash('npm publish') });
    await until('answer', () => h.got); d = decision(h);
  } });
  const t = board.create({ text: '[t-pno] go', pid, mode: 'ask', autoRun: true }).task;
  perms.answerPerm((await until('card', () => cards()[0])).id, { choice: 'no' });
  const x = await until('end', () => { const y = board.listBoard().tasks.find(z => z.id === t.id); return y.runs.at(-1)?.ended && y; });
  assert.equal(d.interrupt, undefined, 'an interrupted -p run ends in an error');
  assert.match(d.message, /needs-you/);
  assert.equal(x.asks.length, 0);
});

test('a task in plan mode skips the board’s planner; the approved plan sets its next mode', async () => {
  const held = [];
  const t = await running('[t-pplan]', 'plan', async o => {
    assert.equal(o.perm, 'plan');
    assert.match(o.prompt, /ExitPlanMode/);
    assert.doesNotMatch(o.prompt, /"plan": \[/);
    const h = hook({ session_id: 'x', cwd: o.cwd, tool_name: 'ExitPlanMode', tool_input: { plan: '1. do' } });
    held.push(h); await until('answer', () => h.got);
  });
  perms.answerPerm((await until('card', () => cards()[0])).id, { choice: 'always' });
  await t.done();
  assert.equal(t.get().mode, 'manual');
});

test('bypass permissions stays unattended: no prompt tool, the old prompt', async () => {
  const t = await running('[t-pfull]', 'full', async o => { assert.equal(o.asker, null); assert.match(o.prompt, /You run unattended/); return true; });
  await t.done();
  assert.equal(t.out(), true);
});

test('a follow-up’s mode: every mode is kept, unknown ones mean bypass', () => {
  db.prepare('INSERT INTO sessions (id, project_id, title, cwd, last_ts) VALUES (?, ?, ?, ?, ?)').run('s-fm', pid, 'x', root, Date.now());
  assert.equal(replies.followMode('s-fm'), 'full');
  replies.setPerm('s-fm', 'plan');
  assert.equal(replies.followMode('s-fm'), 'plan');
});

test('saving rules keeps the rest of the settings file', () => {
  const d = scratch('set'); write(d, { '.claude/settings.local.json': '{"env":{"A":"1"},"permissions":{"allow":["Read"],"deny":["X"]}}' });
  assert.equal(saveLocalRules(d, ['Bash(a)', 'Read']), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(d, '.claude/settings.local.json'), 'utf8')), { env: { A: '1' }, permissions: { allow: ['Read', 'Bash(a)'], deny: ['X'] } });
  assert.equal(saveLocalRules(d, ['Read']), false);
});

test('the second button reads like VS Code’s', () => {
  const say = s => { const l = alwaysLabel(s); return l.before + (l.place ? '<place>' : '') + l.after; };
  assert.equal(say(npm), 'Yes, allow npm test * for <place>');
  assert.equal(say([{ type: 'setMode', mode: 'acceptEdits' }]), 'Yes, allow all edits and deletes this session');
  assert.equal(say([{ type: 'addRules', rules: [{ toolName: 'WebSearch' }, { toolName: 'A' }, { toolName: 'B' }] }]), 'Yes, allow WebSearch and 2 more for <place>');
});
