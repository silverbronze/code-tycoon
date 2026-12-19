// The task board end to end: routing, running, asks, steps, merging and shipping, with real
// git projects and a scripted agent in place of Claude Code (fake-agent.mjs). No model is called.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { repo, scratch, git, write } from './helpers.mjs';
import { agent, calls, installFakeAgent } from './fake-agent.mjs';

await installFakeAgent();
const { db, kvSet } = await import('../server/db.mjs');
const { projectId, norm } = await import('../server/paths.mjs');

// every project exists before the board first lists them (it caches the list for 10 minutes)
const P = {};
function addProject(name, root) {
  root = norm(root);
  const id = projectId(root);
  db.prepare('INSERT OR REPLACE INTO projects(id, root, name, prompts) VALUES(?,?,?,1)').run(id, root, name);
  return (P[name] = { name, root, pid: id });
}
for (const name of ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta']) addProject(name, repo({ 'README.md': `# ${name}\n`, 'src/app.js': 'export const v = 1;\n' }, name));
{ const d = scratch('plainproj'); write(d, { 'package.json': '{"name":"plainproj"}' }); addProject('plainproj', d); }

// a project whose package goes by another name than its folder, and one with a template's name
addProject('oldfolder', repo({ 'package.json': '{"name":"@me/zebra-tycoon"}' }, 'oldfolder'));
addProject('starter1', repo({ 'package.json': '{"name":"my-app"}' }, 'starter1'));

const recipe = (check, ship) => ({ recipe: { check: [{ run: check, when: null }], ship: [{ run: ship, when: null }], verify: null, live: null, screenshot: false, notes: null }, confirmed: true, off: false });
const ok = 'node -e "process.exit(0)"', fail = 'node -e "console.error(\'2 tests failed\'); process.exit(1)"';
const shipCmd = 'node -e "require(\'fs\').writeFileSync(\'SHIPPED\', \'1\')"';
kvSet('ship:' + P.gamma.pid, recipe(ok, shipCmd));
kvSet('ship:' + P.delta.pid, recipe(fail, shipCmd));
// ships only while an (untracked) file UP is in the main folder, and counts its tries
const upCmd = 'node -e "const f=require(\'fs\');f.appendFileSync(\'TRIES\',\'x\');if(!f.existsSync(\'UP\')){console.error(\'FAIL: page.goto timeout\');process.exit(1)}"';
for (const n of ['epsilon', 'zeta', 'eta']) kvSet('ship:' + P[n].pid, recipe(ok, upCmd));

// a task an older version left waiting between two steps
db.exec('CREATE TABLE IF NOT EXISTS board(id TEXT PRIMARY KEY, created INTEGER, v TEXT)');
db.prepare('INSERT INTO board(id, created, v) VALUES(?,?,?)').run('old-paused', 1, JSON.stringify({ id: 'old-paused', created: 1, updated: 1, text: '[t-oldpause] draft then polish', pid: P.plainproj.pid, project: 'plainproj', root: P.plainproj.root,
  mode: 'full', fullDefault: true, autoRun: true, state: 'paused', pause: true, planned: true, cost: 0, sid: null, asks: [], allow: [], after: null, group: null,
  runs: [{ n: 0, step: 1, started: 1, ended: 2, sid: null, cost: 0, status: 'done', summary: 'Drafted.', error: null }],
  steps: [{ n: 1, title: 'Draft', after: [], state: 'done', summary: 'Drafted.', cost: 0, runs: [0] }, { n: 2, title: 'Polish', after: [1], state: 'todo', summary: null, cost: 0, runs: [] }] }));

// a task whose last answer was saved but never reached its session
db.prepare('INSERT INTO board(id, created, v) VALUES(?,?,?)').run('old-answered', 2, JSON.stringify({ id: 'old-answered', created: 2, updated: 2, text: '[t-oldans] paint it', pid: P.plainproj.pid, project: 'plainproj', root: P.plainproj.root,
  mode: 'full', fullDefault: true, autoRun: true, state: 'needs-you', planned: true, cost: 0, sid: 'sid-oldans', provider: 'claude', allow: [], after: null, group: null, steps: [],
  asks: [{ id: 'q', run: 0, kind: 'decision', question: 'Which colour?', options: [], answer: 'Green', sent: false }],
  runs: [{ n: 0, step: null, started: 1, ended: 2, sid: 'sid-oldans', cost: 0, status: 'needs-you', summary: '', error: null }] }));

const board = await import('../server/board.mjs');
await new Promise(r => setImmediate(r)); // the module re-routes saved tasks right after load
const { refreshProjectNames, create, start, answer, fanOut, boardAction, listBoard, denialAsks, taskOfSession, pendingTask, taskSession, sessionRuns, seeTasks } = board;
const { conversation } = await import('../server/conversation.mjs');
const { CLAUDE_PROJECT_DIRS } = await import('../server/paths.mjs');
const { promptFor } = await import('../server/suggest.mjs');
const handoff = await import('../server/handoff.mjs');
const { lineage } = await import('../server/lineage.mjs');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const task = id => listBoard().tasks.find(t => t.id === id);
async function until(what, fn, ms = 20e3) {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting for ' + what);
    await sleep(25);
  }
}
const settle = (id, states = ['done', 'failed', 'needs-you', 'stopped']) => until(`task ${id} to settle`, () => { const t = task(id); return t && states.includes(t.state) && !t.runs.some(r => !r.ended) ? t : null; });
// a route answer naming projects by the p<n> numbers the router's prompt gave them
const pn = (o, name) => 'p' + /(?:^|\n)p(\d+): (\S+) /g[Symbol.matchAll](o.prompt).find(m => m[2] === name)?.[1];

// ---------------------------------------------------------------- creating and routing
// regression: a board task's session was listed in Analytics by the board's instructions, "You are ..."
test('a session the board runs is listed by its task\'s words', () => {
  const own = board.asListed({ id: 'sid-oldans', title: null, prompt: 'You are working on one task from a board' });
  assert.equal(own.title, '[t-oldans] paint it');
  assert.equal(own.prompt, own.title);
  const other = { id: 'not-the-boards', title: 'Mine', prompt: 'hello' };
  assert.equal(board.asListed(other), other);
});

test('the picked model and effort run the task, and can change before its next run', async () => {
  agent.task('[t-effort]', {}, {});
  const { task: t } = create({ text: '[t-effort] tidy up', pid: P.alpha.pid, model: 'claude-opus-5-5', effort: 'high', autoRun: true });
  const done = await settle(t.id);
  const run = () => agent.runs('[t-effort]').at(-1);
  assert.deepEqual([run().want, run().effort], ['claude-opus-5-5', 'high']);
  assert.deepEqual([done.runs[0].model, done.runs[0].effort], ['claude-opus-5-5', 'high']);
  assert.match(boardAction(t.id, 'model', { model: 'claude-opus-5-5', effort: 'huge' }).error, /effort/);
  assert.match(boardAction(t.id, 'model', { model: 'llama-9' }).error, /not available/);
  boardAction(t.id, 'model', { model: null, effort: 'low' });
  boardAction(t.id, 'again', { note: 'once more' });
  await until('the second run', () => agent.runs('[t-effort]').length === 2);
  assert.equal(run().effort, 'low');
  await settle(t.id);
  assert.equal(create({ text: '[t-bad] x', pid: P.alpha.pid, effort: '"; rm' }).task.effort, null);
});

test('create: a picked project, and the errors', () => {
  const r = create({ text: '[t-pick] tidy up', pid: P.alpha.pid });
  assert.equal(r.task.state, 'ready');
  assert.equal(r.task.route.how, 'you');
  assert.equal(r.task.project, 'alpha');
  assert.equal(create({ text: '   ' }).error, 'write a task first');
  assert.equal(create({ text: 'x', pid: 'no/such/project' }).error, 'unknown project');
  assert.match(create({ text: 'x'.repeat(8001) }).error, /too long/);
  boardAction(r.task.id, 'delete');
});

test('create: takes the id the page already shows the task under, never one in use', () => {
  const a = create({ id: 'abcdef0123', text: '[t-id] tidy', pid: P.alpha.pid }).task;
  assert.equal(a.id, 'abcdef0123');
  const b = create({ id: 'abcdef0123', text: '[t-id] something else', pid: P.alpha.pid }).task;
  assert.notEqual(b.id, a.id);
  // regression: the same prompt sent again after a lost answer became a second task
  const n = listBoard().tasks.length;
  assert.equal(create({ id: 'abcdef0123', text: ' [t-id] tidy ', pid: P.alpha.pid }).task.id, a.id);
  assert.equal(listBoard().tasks.length, n);
  const c = create({ id: '../x', text: '[t-id] a third', pid: P.alpha.pid }).task;
  assert.match(c.id, /^[0-9a-f]{10}$/);
  for (const t of [a, b, c]) boardAction(t.id, 'delete');
});

// regression: Delete on a task that had run took its session's place in the history away
test('delete: only a task that never ran; one with a session is kept', async () => {
  const fresh = create({ text: '[t-del] never started', pid: P.alpha.pid }).task;
  assert.deepEqual(boardAction(fresh.id, 'delete'), { ok: true });
  assert.equal(task(fresh.id), undefined);
  const t = create({ text: '[t-del] tidy', pid: P.alpha.pid, autoRun: true }).task;
  await settle(t.id);
  assert.match(boardAction(t.id, 'delete').error, /sessions are kept/);
  assert.equal(task(t.id).id, t.id);
  assert.ok(db.prepare('SELECT 1 FROM board WHERE id=?').get(t.id));
});

// regression: the same prompt sent again a minute later under a new id (page reloaded, other device) ran twice
test('create: the same prompt sent twice is one task until it is finished', async () => {
  const text = '[t-twice] does it still pull the messages?';
  let free; const gate = new Promise(r => { free = r; });
  agent.route('[t-twice]', o => ({ tasks: [{ text, project: pn(o, 'alpha'), confidence: 0.97 }] }));
  agent.task('[t-twice]', { run: () => gate });
  const send = o => create({ text, autoRun: true, ...o }).task;
  const a = send({ id: 'aaaaaaaa01' });
  assert.equal(send({ id: 'aaaaaaaa02' }).id, a.id); // while its project is being found
  await until('the run', () => agent.runs('[t-twice]').length === 1);
  assert.equal(send({ id: 'aaaaaaaa03' }).id, a.id); // while it runs
  assert.equal(send({ pid: P.alpha.pid }).id, a.id);
  assert.equal(listBoard().tasks.filter(t => t.text === text).length, 1);
  const other = create({ text, pid: P.beta.pid, autoRun: true }).task; // another project on purpose
  assert.notEqual(other.id, a.id);
  free();
  await settle(a.id); await settle(other.id);
  const again = send({ pid: P.alpha.pid }); // finished: asked again on purpose
  assert.notEqual(again.id, a.id);
  await settle(again.id);
});

test('a project is also known by its package name, so naming it needs no model call', async () => {
  for (const text of ['[t-alias] On Zebra Tycoon: fix the header', '[t-alias] zebra-tycoon header is off']) {
    const { task: t } = create({ text });
    assert.equal(t.project, 'oldfolder');
    assert.equal(t.route.how, 'named');
    boardAction(t.id, 'delete');
  }
  // a template's name is plain words: not a name
  agent.route('[t-myapp]', { tasks: [{ text: 'x', project: null, confidence: 0 }] });
  const { task: t } = create({ text: '[t-myapp] fix my app login' });
  assert.equal(t.state, 'routing');
  await until('the route', () => task(t.id).state === 'unrouted');
  boardAction(t.id, 'delete');
});

test('a renamed project: its tasks show the new name, and the old folder name still finds it', () => {
  const old = create({ text: '[t-ren] tidy', pid: P.eta.pid }).task;
  const set = n => { db.prepare('UPDATE projects SET name=? WHERE id=?').run(n, P.eta.pid); refreshProjectNames(); };
  set('quokka.co.uk');
  assert.equal(task(old.id).project, 'quokka.co.uk');
  const folder = path.basename(P.eta.root);
  for (const call of ['quokka.co.uk', 'Quokka', folder]) {
    const { task: t } = create({ text: `[t-ren] on ${call}: fix the header` });
    assert.equal(t.project, 'quokka.co.uk', call);
    assert.equal(t.route.how, 'named');
    boardAction(t.id, 'delete');
  }
  boardAction(old.id, 'delete');
  set('eta');
});

test('a session is matched to the task it runs for from its first run on, by its worktree', async () => {
  let seen;
  const other = P.alpha.root;
  agent.task('[t-own]', { run: o => {
    db.prepare('INSERT INTO transcripts(file, slug, session_id) VALUES(?,?,?)').run('x.jsonl', path.resolve(o.cwd).replace(/[^a-zA-Z0-9]/g, '-'), 'nohooks');
    seen = { nohooks: taskOfSession('nohooks'), own: taskOfSession('new-sid', path.join(o.cwd, 'src')), byHand: taskOfSession('mine', other), unknown: taskOfSession('nobody') }; } });
  const { task: t } = create({ text: '[t-own] tidy', pid: P.alpha.pid, autoRun: true });
  const d = await settle(t.id);
  assert.deepEqual(seen, { nohooks: t.id, own: t.id, byHand: null, unknown: null });
  assert.equal(taskOfSession(d.sid), null); // over: its session is nobody's
});

test('a task that names one project is routed there without a model call', async () => {
  const { task: t } = create({ text: '[t-named] fix the beta login redirect' });
  assert.equal(t.state, 'ready');
  assert.equal(t.project, 'beta');
  assert.equal(t.route.how, 'named');
  await sleep(20);
  assert.equal(calls.filter(c => c.want === 'route' && c.token === '[t-named]').length, 0);
  boardAction(t.id, 'delete');
});

test('the router places a task when sure, and asks the user when not', async () => {
  agent.route('[t-sure]', o => ({ tasks: [{ text: '[t-sure] add caching', project: pn(o, 'gamma'), confidence: 0.92, why: 'caching lives there' }] }));
  agent.route('[t-unsure]', o => ({ tasks: [{ text: '[t-unsure] something vague', project: pn(o, 'gamma'), confidence: 0.4, why: 'maybe', others: [{ project: pn(o, 'delta'), why: 'or here' }] }] }));
  const a = create({ text: '[t-sure] add caching' }).task, b = create({ text: '[t-unsure] something vague' }).task;
  const ta = await until('routed', () => task(a.id)?.state === 'ready' && task(a.id));
  assert.equal(ta.project, 'gamma');
  const tb = await until('unrouted', () => task(b.id)?.state === 'unrouted' && task(b.id));
  assert.deepEqual(tb.route.picks.map(p => p.name), ['gamma', 'delta']);
  assert.equal(boardAction(b.id, 'route', { pid: P.delta.pid }).task.project, 'delta', 'the user picks');
  boardAction(a.id, 'delete'); boardAction(b.id, 'delete');
});

// regression: same-project pieces must be merged back, only a split across projects is worth it
test('a list splits across projects only, and keeps what waits for what', async () => {
  agent.route('[t-split]', o => ({ tasks: [
    { text: '[t-split] build the API', project: pn(o, 'alpha'), confidence: 0.9 },
    { text: '[t-split] use the API in the app', project: pn(o, 'beta'), confidence: 0.9, after: 1 },
    { text: '[t-split] document the API', project: pn(o, 'alpha'), confidence: 0.9 },
  ] }));
  const first = create({ text: '[t-split]\n- build the API\n- use it in the app\n- document it' }).task;
  const all = await until('split', () => { const l = listBoard().tasks.filter(t => t.group?.id === first.id); return l.length === 2 && l.every(t => t.state === 'ready') && l; });
  const api = all.find(t => t.project === 'alpha'), app = all.find(t => t.project === 'beta');
  assert.match(api.text, /build the API[\s\S]*document the API/, 'the two alpha pieces are one task');
  assert.equal(app.after, api.id, 'the app task waits for the API task');
  assert.equal(app.group.source, '[t-split]\n- build the API\n- use it in the app\n- document it');
  for (const t of all) boardAction(t.id, 'delete');
});

test('one change for several projects waits for the user to confirm them, then fans out', async () => {
  agent.route('[t-fan]', o => ({ tasks: [{ text: '[t-fan] add a privacy page', project: null, projects: [pn(o, 'alpha'), pn(o, 'beta')], why: 'both are sites' }] }));
  const t = create({ text: '[t-fan] add a privacy page to all my sites' }).task;
  const w = await until('targets', () => task(t.id)?.state === 'targets' && task(t.id));
  assert.deepEqual(w.fan.picks.map(p => p.name).sort(), ['alpha', 'beta']);
  fanOut(t.id, [P.alpha.pid, P.beta.pid], false);
  const kids = listBoard().tasks.filter(x => x.group?.id === t.id);
  assert.deepEqual(kids.map(x => x.project).sort(), ['alpha', 'beta']);
  assert.ok(kids.every(x => x.group.fan && x.state === 'ready'));
  // a task's own page loads that task, with its twins in the other projects, and nothing else
  assert.ok(listBoard().tasks.length > 2);
  for (const x of kids) assert.deepEqual(listBoard({ id: x.id }).tasks.map(k => k.id).sort(), kids.map(k => k.id).sort());
  assert.deepEqual(listBoard({ id: 'old-paused' }).tasks.map(k => k.id), ['old-paused']);
  assert.deepEqual(listBoard({ id: 'nope' }).tasks, []);
  for (const x of kids) boardAction(x.id, 'delete');
});

test('a question about all projects runs once, in a folder of its own', async () => {
  agent.route('[t-all]', () => ({ tasks: [{ text: '[t-all] which projects have no tests?', project: null, scope: 'all', why: 'a look across all' }] }));
  const t = create({ text: '[t-all] which projects have no tests?' }).task;
  const r = await until('across', () => task(t.id)?.state === 'ready' && task(t.id));
  assert.equal(r.across, true);
  assert.equal(r.pid, null);
  assert.equal(r.project, 'All projects');
  boardAction(t.id, 'delete');
});

// regression: the Analytics box was a chat of its own, unlike every other task box
test('a task from the Analytics page runs as a task named Analytics, with the numbers, and takes follow-ups', async () => {
  let release;
  const gate = new Promise(r => { release = r; });
  agent.task('[t-an]', { answer: 'alpha, 3% of the week.', run: () => gate }, { answer: 'beta, 1%.' });
  agent.task('[t-an2]', { answer: 'Two.' });
  const t = create({ text: '[t-an] which project used the most?', scope: 'analytics', unit: 'api', autoRun: true }).task;
  assert.deepEqual([t.project, t.pid, t.analytics], ['Analytics', null, 'api']);
  // a second question does not wait for the first
  const t2 = create({ text: '[t-an2] how many?', scope: 'analytics', autoRun: true }).task;
  assert.equal((await settle(t2.id)).answer, 'Two.');
  assert.equal(task(t.id).state, 'running');
  release();
  const r = await settle(t.id);
  assert.deepEqual([r.state, r.answer, r.seen], ['done', 'alpha, 3% of the week.', false]);
  const run = agent.runs('[t-an]')[0];
  assert.match(run.prompt, /projectsLast7Days/);
  const file = path.join(run.cwd, 'analytics.json');
  fs.rmSync(file);
  boardAction(t.id, 'again', { note: 'and the second?' });
  assert.equal((await settle(t.id)).answer, 'beta, 1%.');
  assert.ok(agent.runs('[t-an]')[1].resume, 'the same session');
  assert.ok(fs.existsSync(file), 'the numbers are written again for a follow-up');
});

// ---------------------------------------------------------------- running, merging, shipping
test('a finished task is merged into main and shipped after its checks pass', async () => {
  agent.task('[t-ship]', { write: { 'src/feature.js': 'export const feature = true;\n' }, summary: 'Added the feature.' });
  const t = create({ text: '[t-ship] add the feature', pid: P.gamma.pid, autoRun: true }).task;
  const done = await until('live', () => task(t.id)?.ship?.state === 'live' && task(t.id), 30e3);
  assert.equal(done.state, 'done');
  assert.equal(done.wt.merge.state, 'merged');
  assert.ok(fs.existsSync(path.join(P.gamma.root, 'src/feature.js')), 'the change is in the main folder');
  assert.match(git(P.gamma.root, 'log', '-1', '--format=%s'), /^Merge task: /);
  assert.ok(fs.existsSync(path.join(P.gamma.root, 'SHIPPED')), 'the ship step ran');
  assert.equal(git(P.gamma.root, 'worktree', 'list').split('\n').length, 1, 'the worktree is gone');
  const run = agent.runs('[t-ship]')[0];
  assert.ok(norm(run.cwd).includes('/.claude/worktrees/task-') || run.cwd.includes(path.join('.claude', 'worktrees')), 'it ran in its own worktree');
  assert.equal(run.perm, 'full');
});

// regression: every project's first finished task paid for a recipe guess and then sat under
// "Needs you" as "Not shipped" until the user confirmed how a project they never meant to deploy goes live
test('shipping is opt-in: a merged task is done, nothing is worked out or asked until "Ship after merge" is on', async () => {
  const guesses = () => calls.filter(c => /how this software project is checked and put live/.test(c.prompt || '') && norm(c.cwd) === P.beta.root).length;
  agent.task('[t-noship]', { write: { 'src/plain.js': 'export const plain = 1;\n' }, summary: 'Added it.' });
  const t = create({ text: '[t-noship] add plain', pid: P.beta.pid, autoRun: true }).task;
  const done = await until('merged and done', () => task(t.id)?.ship?.state === 'off' && task(t.id), 30e3);
  assert.equal(done.state, 'done');
  assert.equal(done.wt.merge.state, 'merged');
  assert.equal(done.open, 0, 'nothing waits on the user');
  assert.equal(guesses(), 0, 'no model call to guess how it ships');
  assert.equal(board.getShip(P.beta.pid).on, false);
  // switched on: the recipe is worked out for the user to confirm; off again, it is done as before
  assert.equal(board.putShip(P.beta.pid, { on: true }).on, true);
  await until('the recipe guess', () => guesses() === 1, 10e3);
  await until('the guess to end', () => !board.getShip(P.beta.pid).detecting, 10e3);
  assert.equal(board.getShip(P.beta.pid).on, true, 'working the recipe out keeps the switch on');
  assert.equal(board.putShip(P.beta.pid, { on: false }).on, false);
});

// the gate: a check that fails goes back to the session to fix, and after FIX_TRIES the
// merge is reverted; the ship steps never run
test('a failing check never ships: the session gets the output, then the merge is reverted', async () => {
  agent.task('[t-gate]',
    { write: { 'src/broken.js': 'export const broken = 1;\n' }, summary: 'Added it.' },
    { summary: 'Looked at the failure.' },
    { summary: 'Tried again.' });
  const t = create({ text: '[t-gate] add a broken thing', pid: P.delta.pid, autoRun: true }).task;
  const failed = await until('ship to give up', () => task(t.id)?.ship?.state === 'failed' && task(t.id), 40e3);
  assert.equal(failed.state, 'needs-you');
  assert.equal(failed.ship.stage, 'check');
  assert.ok(failed.ship.back?.ok, 'the merge was reverted');
  assert.ok(!fs.existsSync(path.join(P.delta.root, 'SHIPPED')), 'nothing shipped');
  assert.ok(!fs.existsSync(path.join(P.delta.root, 'src/broken.js')), 'the change is out of main');
  const runs = agent.runs('[t-gate]');
  assert.equal(runs.length, 3, 'the first run and two fixes');
  assert.match(runs[1].prompt, /Shipping your work failed at the check step[\s\S]*2 tests failed/);
  assert.equal(runs[1].resume, failed.sid, 'the fix resumes the same session');
  const ask = failed.asks.find(a => a.shipAsk && a.answer == null);
  assert.match(ask.question, /Shipping failed/);
  answer(t.id, ask.id, 'Leave it');
  assert.equal(task(t.id).state, 'done');
});

const shipTries = p => { try { return fs.readFileSync(path.join(p.root, 'TRIES'), 'utf8').length; } catch { return 0; } };
const setUp = p => fs.writeFileSync(path.join(p.root, 'UP'), '1');

// regression: a slow server failed the ship, and the board kept shipping again, tried to take the
// good change out of main, and left a "What now?" card that a later release never closed
test('a ship that fails for an outside cause stops, keeps the change, and a later ship closes it', async () => {
  agent.task('[t-slow]', { write: { 'src/slow.js': 'export const a = 1;\n' }, summary: 'Added it.' },
    { summary: 'The server is overloaded; the code is fine.', ship: 'hold', cause: 'outside' });
  const t = create({ text: '[t-slow] add it', pid: P.epsilon.pid, autoRun: true }).task;
  const stuck = await until('the ship to stop', () => task(t.id)?.state === 'needs-you' && task(t.id), 30e3);
  assert.equal(shipTries(P.epsilon), 1, 'not shipped again for nothing');
  assert.equal(stuck.ship.state, 'failed');
  assert.ok(fs.existsSync(path.join(P.epsilon.root, 'src/slow.js')), 'the change stays in main');
  const ask = stuck.asks.find(a => a.shipAsk && a.answer == null);
  assert.match(ask.question, /The server is overloaded; the code is fine\./);
  assert.match(ask.question, /still in the main branch/);
  assert.match(ask.why, /FAIL: page\.goto timeout/);
  assert.match(agent.runs('[t-slow]')[1].prompt, /"hold"/);

  setUp(P.epsilon);
  agent.task('[t-later]', { write: { 'src/later.js': 'export const b = 1;\n' }, summary: 'Added more.' });
  const l = create({ text: '[t-later] add more', pid: P.epsilon.pid, autoRun: true }).task;
  await until('the later task to be live', () => task(l.id)?.ship?.state === 'live', 30e3);
  const closed = await until('the stuck task to close', () => task(t.id).state === 'done' && task(t.id));
  assert.equal(closed.ship.state, 'live');
  assert.equal(closed.open, 0);
  assert.match(closed.ship.proof.why, /later task's release/);
});

// regression: the session said "already live with another release", and the board shipped again
test('a session that finds its change already live only gets the live check', async () => {
  agent.task('[t-already]', { write: { 'src/x.js': 'export const x = 1;\n' }, summary: 'Added it.' },
    { summary: 'Live since the other release.', ship: 'live', cause: 'outside' });
  const t = create({ text: '[t-already] add x', pid: P.zeta.pid, autoRun: true }).task;
  const d = await until('live', () => task(t.id)?.ship?.state === 'live' && task(t.id), 30e3);
  assert.equal(shipTries(P.zeta), 1);
  assert.equal(d.state, 'done');
  assert.match(d.ship.proof.why, /already live/);
});

// regression: "Try again" started a session, and when that changed no file the ship ended as "nothing"
test('"Try again" ships again without a session; words of your own go to the session and then ship', async () => {
  const hold = { summary: 'Busy server.', ship: 'hold', cause: 'outside' };
  agent.task('[t-retry]', { write: { 'src/r.js': 'export const r = 1;\n' }, summary: 'Added it.' }, hold, hold, { summary: 'Restarted it.' });
  const t = create({ text: '[t-retry] add r', pid: P.eta.pid, autoRun: true }).task;
  const stuck = () => until('the question', () => task(t.id)?.state === 'needs-you' && task(t.id).asks.find(a => a.shipAsk && a.answer == null), 30e3);
  const first = await stuck();
  answer(t.id, first.id, 'Try again');
  assert.equal(agent.runs('[t-retry]').length, 2, 'no session was started to ship again');
  const second = await stuck();
  assert.equal(shipTries(P.eta), 2);
  setUp(P.eta);
  answer(t.id, second.id, 'Restart the server first');
  await until('live', () => task(t.id)?.ship?.state === 'live', 30e3);
  assert.equal(shipTries(P.eta), 3);
  assert.match(agent.runs('[t-retry]').at(-1).prompt, /Restart the server first/);
});

// regression: a run that ended "waiting for" its agents was reported as done
test('a reply without a report is resumed, then fails; it is never done', async () => {
  const words = { text: 'I started three agents and am waiting for them.' };
  agent.task('[t-cut]', words, words, words);
  const t = create({ text: '[t-cut] research the options', pid: P.plainproj.pid, autoRun: true }).task;
  const r = await settle(t.id);
  assert.equal(r.state, 'failed');
  assert.match(r.error, /without finishing its work/);
  const runs = agent.runs('[t-cut]');
  assert.equal(runs.length, 3);
  assert.match(runs[1].prompt, /ended without the JSON report/);
  assert.equal(runs[2].resume, runs[1].resume);
});

test('questions become the user\'s to-do; the answer resumes the session once', async () => {
  agent.task('[t-ask]',
    { status: 'needs-you', summary: 'Need a colour.', asks: [{ kind: 'decision', question: 'Blue or green buttons?', options: ['Blue', 'Green'] }] },
    { summary: 'Made them green.' });
  const t = create({ text: '[t-ask] restyle the buttons', pid: P.plainproj.pid, autoRun: true }).task;
  const w = await settle(t.id);
  assert.equal(w.state, 'needs-you');
  assert.equal(w.open, 1);
  // regression: a question waiting for you had no suggested answer, only finished replies did
  const ctx = board.askContext(t.id, w.asks[0].id);
  assert.equal(ctx.question.question, 'Blue or green buttons?');
  assert.deepEqual(ctx.question.options, ['Blue', 'Green']);
  assert.equal(ctx.prompt, '[t-ask] restyle the buttons');
  assert.ok(ctx.text);
  const p = promptFor(ctx);
  assert.match(p, /waiting for the developer's answer/);
  assert.match(p, /Blue or green buttons\?[\s\S]*"Blue", "Green"/);
  answer(t.id, w.asks[0].id, 'Green');
  assert.equal(board.askContext(t.id, w.asks[0].id), null, 'an answered question needs no suggestion');
  const d = await until('done', () => task(t.id)?.state === 'done' && task(t.id));
  const runs = agent.runs('[t-ask]');
  assert.equal(runs[1].resume, d.sid);
  assert.match(runs[1].prompt, /Blue or green buttons\?[\s\S]*answered[^:]*: Green/);
  assert.equal(answer(t.id, w.asks[0].id, 'Blue').error, 'already answered');
});

test('the answer to a question is the reply itself, and the prompt adds little to the task', async () => {
  agent.task('[t-plain]', { text: 'There are two ways: a and b.\n\n{"status": "done", "tldr": "Two ways.", "summary": "Explained.", "answer": true, "asks": []}' });
  const t = create({ text: '[t-plain] how is it installed?', pid: P.plainproj.pid, autoRun: true }).task;
  const r = await settle(t.id);
  assert.deepEqual([r.state, r.answer, r.tldr], ['done', 'There are two ways: a and b.', 'Two ways.']);
  const { boardTurn } = await import('../server/boardprompt.mjs'), p = agent.runs('[t-plain]')[0].prompt;
  assert.equal(boardTurn(p).text, '[t-plain] how is it installed?', 'the page shows only your words');
  assert.ok(p.length < 2600, 'the board wrote ' + p.length + ' characters around the task');
});

// regression: the project's folder had been renamed when the answer came: the answer was saved, the
// session never started, and the task stayed under Needs you with nothing left to answer
test('a task with every question answered never stays under Needs you', async () => {
  agent.task('[t-gone]', { status: 'needs-you', asks: [{ kind: 'action', question: 'Rename the folder' }] }, { summary: 'Went on.' });
  const t = create({ text: '[t-gone] rename it', pid: P.plainproj.pid, autoRun: true }).task;
  const w = await settle(t.id);
  const away = P.plainproj.root + '-away';
  fs.renameSync(P.plainproj.root, away);
  try { answer(t.id, w.asks[0].id, 'Done'); } finally { fs.renameSync(away, P.plainproj.root); }
  assert.equal(task(t.id).state, 'failed');
  assert.match(task(t.id).error, /answer is saved.*folder not found/);
  board.again(t.id, '');
  await until('done', () => task(t.id)?.state === 'done');
  assert.match(agent.runs('[t-gone]')[1].prompt, /Rename the folder[\s\S]*answered[^:]*: Done/);
  // and one left so by an older version can be continued after a restart
  assert.equal(task('old-answered').state, 'stopped');
  assert.match(task('old-answered').error, /Continue/);
});

// regression: a prompt sent from the page of a waiting task's session ran beside the task, which
// kept saying "Needs you" while its session worked
test('a prompt on the page of a task\'s session is the task\'s next turn: it is running, not waiting', async () => {
  const { send, preview } = await import('../server/handoff.mjs');
  agent.task('[t-page]', { status: 'needs-you', asks: [{ kind: 'decision', question: 'Blue or green?' }, { kind: 'info', question: 'Which font?' }] }, { summary: 'Plain it is.' });
  const t = create({ text: '[t-page] restyle', pid: P.plainproj.pid, autoRun: true }).task;
  const w = await settle(t.id);
  db.prepare('INSERT INTO sessions (id, project_id, title, cwd, last_ts) VALUES (?, ?, ?, ?, ?)').run(w.sid, P.plainproj.pid, 'Restyle', P.plainproj.root, Date.now());
  assert.equal(preview(w.sid, 'a long enough prompt to look like new work').mode, 'continue');
  const r = await send(w.sid, { prompt: 'Leave the styling, only fix the layout', mode: 'auto', perm: 'full' });
  assert.equal(r.mode, 'continue');
  assert.deepEqual([task(t.id).state, task(t.id).open], ['running', 0]);
  await until('done', () => task(t.id)?.state === 'done');
  const run = agent.runs('[t-page]')[1];
  assert.equal(run.resume, w.sid);
  assert.match(run.prompt, /Blue or green\?[\s\S]*Which font\?[\s\S]*only fix the layout/);
  const { boardTurn } = await import('../server/boardprompt.mjs');
  assert.equal(boardTurn(run.prompt).text, 'Leave the styling, only fix the layout', 'the conversation shows your words only');
});

test('blocked commands become Allow/Deny asks, and an answer carries into the next run', async () => {
  agent.task('[t-perm]',
    { status: 'done', summary: 'Could not publish.', denials: [
      { tool_name: 'Bash', tool_input: { command: 'npm publish', description: 'Publish the package' } },
      { tool_name: 'Bash', tool_input: { command: 'ls -la && cat package.json' } }] },
    { summary: 'Published.' });
  const t = create({ text: '[t-perm] publish it', pid: P.plainproj.pid, mode: 'ask', autoRun: true }).task;
  const w = await settle(t.id);
  assert.equal(w.state, 'needs-you');
  assert.deepEqual(w.asks.map(a => a.cmd), ['npm publish'], 'a blocked look-around is not worth a to-do');
  answer(t.id, w.asks[0].id, 'Allow');
  await until('done', () => task(t.id)?.state === 'done');
  const runs = agent.runs('[t-perm]');
  assert.ok(runs[1].allow.includes('Bash(npm publish)'));
  assert.equal(runs[1].perm, 'ask');
});

test('a no with words reaches the session with its words, and allows nothing', async () => {
  agent.task('[t-permno]', { status: 'done', summary: 'Could not publish.', denials: [{ tool_name: 'Bash', tool_input: { command: 'npm publish' } }] }, { summary: 'Packed.' });
  const t = create({ text: '[t-permno] publish it', pid: P.plainproj.pid, mode: 'ask', autoRun: true }).task;
  const w = await settle(t.id);
  answer(t.id, w.asks[0].id, 'Deny: only run npm pack');
  await until('done', () => task(t.id)?.state === 'done');
  const run = agent.runs('[t-permno]')[1];
  assert.match(run.prompt, /denied\.[^\n]*The user said: only run npm pack/);
  assert.ok(!run.allow.includes('Bash(npm publish)'));
});

// An Agent SDK run (claudesdk.mjs) hands the board a handle that takes messages and mode
// switches, and streams what it does; a -p run's child process has neither
test('a running SDK task shows its activity, takes messages and switches mode at once', async () => {
  const got = { sent: [], modes: [] };
  let release;
  const gate = new Promise(r => { release = r; });
  agent.task('[t-live]', { summary: 'Done live.', run: async o => {
    o.onSpawn({ send: x => (got.sent.push(x), true), setMode: m => got.modes.push(m), kill() {} });
    o.onEvent({ kind: 'tool', label: 'Edit src/app.js' });
    o.onEvent({ kind: 'say', label: 'Fixing the redirect.' });
    await gate;
  } });
  const t = create({ text: '[t-live] fix the redirect', pid: P.plainproj.pid, autoRun: true }).task;
  const live = await until('live activity', () => task(t.id)?.live?.log.length && task(t.id));
  assert.equal(live.live.log[0].label, 'Edit src/app.js');
  assert.equal(live.live.say, 'Fixing the redirect.');
  assert.equal(boardAction(t.id, 'say', { text: 'Also keep the old URL working.' }).task.state, 'running');
  assert.deepEqual(got.sent, ['Also keep the old URL working.']);
  boardAction(t.id, 'mode', { mode: 'ask' });
  assert.deepEqual(got.modes, ['ask']);
  assert.ok(agent.runs('[t-live]')[0].isDone('x {"status": "done"}'), 'the run is told what "done" looks like');
  release();
  const d = await settle(t.id);
  assert.equal(d.state, 'done');
  assert.equal(d.live, null, 'activity goes when the run ends');
  assert.ok(d.asks.some(a => a.answer === 'Also keep the old URL working.' && a.sent), 'the message stays in the task\'s history');
  assert.match(boardAction(t.id, 'say', { text: 'late' }).error, /running task/);
});

test('denialAsks: one ask per command, look-arounds skipped, tools by name', () => {
  const asks = denialAsks([
    { tool_name: 'Bash', tool_input: { command: 'rm -rf dist' } },
    { tool_name: 'Bash', tool_input: { command: 'rm -rf dist' } },
    { tool_name: 'Bash', tool_input: { command: 'git status && ls' } },
    { tool_name: 'Bash', tool_input: { command: 'cat a > b' } },
    { tool_name: 'WebFetch', tool_input: { url: 'https://x.dev' } },
  ], 0);
  assert.deepEqual(asks.map(a => a.cmd || a.tool), ['rm -rf dist', 'cat a > b', 'WebFetch']);
  assert.deepEqual(asks[0].rules, ['Bash(rm -rf dist)', 'PowerShell(rm -rf dist)']);
});

test('a planned task runs one step per turn in the same session', async () => {
  agent.steps('[t-steps]', [{ title: 'Gather examples', after: [] }, { title: 'Build the page', after: [1] }]);
  agent.task('[t-steps]', { step: 1, summary: 'Gathered.' }, { step: 2, summary: 'Built.' });
  const t = create({ text: '[t-steps] collect examples, then build a page', pid: P.plainproj.pid, autoRun: true }).task;
  const d = await until('done', () => task(t.id)?.state === 'done' && task(t.id));
  assert.deepEqual(d.steps.map(s => [s.title, s.state]), [['Gather examples', 'done'], ['Build the page', 'done']]);
  const runs = agent.runs('[t-steps]');
  assert.match(runs[0].prompt, /Now do step 1: Gather examples/);
  assert.match(runs[1].prompt, /Now do step 2: Build the page/);
  assert.equal(runs[1].resume, d.sid);
});

// regression: "Pause after each step" was removed; a plan never stops between its steps by itself
test('a plan goes through all its steps, and a task left paused by the old switch can continue', async () => {
  agent.steps('[t-pause]', [{ title: 'Draft', after: [] }, { title: 'Polish', after: [1] }]);
  agent.task('[t-pause]', { step: 1, summary: 'Drafted.' }, { step: 2, summary: 'Polished.' });
  const t = create({ text: '[t-pause] draft then polish', pid: P.plainproj.pid, autoRun: true, pause: true }).task;
  assert.equal((await settle(t.id)).state, 'done');
  assert.equal(agent.runs('[t-pause]').length, 2);
  assert.ok(boardAction(t.id, 'pause', { pause: true }).error);

  const old = task('old-paused'); // saved as 'paused' before the board loaded (top of the file)
  assert.equal(old.state, 'stopped');
  assert.equal('pause' in old, false);
  agent.task('[t-oldpause]', { step: 2, summary: 'Polished.' });
  boardAction('old-paused', 'again');
  assert.equal((await settle('old-paused')).state, 'done');
});

// regression: a task's session could only be opened once a run had ended (or a hook named it)
test('a running task names its session from the start, and its page is never "not found"', async () => {
  let during;
  agent.task('[t-open]', { run: o => { const r = task(t.id).runs.at(-1); during = { given: o.sessionId, sid: r.sid, page: pendingTask(r.sid), owner: taskOfSession(r.sid) }; } }, {});
  const { task: t } = create({ text: '[t-open] tidy', pid: P.plainproj.pid, autoRun: true });
  const d = await settle(t.id);
  assert.match(during.given, /^[0-9a-f-]{36}$/);
  assert.equal(during.sid, during.given);
  assert.equal(during.owner, t.id);
  assert.deepEqual([during.page.state, during.page.session.pid, during.page.messages[0].text], ['working', P.plainproj.pid, '[t-open] tidy']);
  boardAction(t.id, 'again', { note: 'more' });
  await until('the second run', () => agent.runs('[t-open]').length === 2);
  assert.equal(agent.runs('[t-open]')[1].sessionId, null, 'a resumed session keeps its own id');
  assert.equal((await settle(t.id)).runs[1].sid, d.sid);
  assert.equal(pendingTask('nobody'), null);
});

// regression: a task in an untracked project (or one whose folder was renamed) had no session page
test('a task session that is not indexed is read from its transcript file', async () => {
  agent.task('[t-unindexed]', {});
  const { task: t } = create({ text: '[t-unindexed] tidy', pid: P.plainproj.pid, autoRun: true });
  const { sid } = await settle(t.id);
  assert.equal(conversation(sid, { known: taskSession(sid) }), null, 'no file: the page shows pendingTask');
  assert.match(pendingTask(sid).messages[1].text, /no longer on this machine/);
  assert.equal(sessionRuns(sid), false);
  const at = new Date().toISOString();
  write(path.join(CLAUDE_PROJECT_DIRS[0], 'some-slug'), { [sid + '.jsonl']: [
    { type: 'user', timestamp: at, message: { role: 'user', content: 'tidy it' } },
    { type: 'assistant', timestamp: at, message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'Tidied.' }] } },
  ].map(x => JSON.stringify(x)).join('\n') });
  const c = conversation(sid, { known: taskSession(sid) });
  assert.deepEqual(c.messages.map(m => m.text), ['tidy it', 'Tidied.']);
  assert.deepEqual([c.session.pid, c.session.unindexed], [P.plainproj.pid, true]);
  assert.equal(conversation(sid), null, 'only for sessions the board knows');
  assert.equal(taskSession('nobody'), null);
});

test('outside git, tasks of one project take turns in the main folder', async () => {
  agent.task('[t-q1]', { run: () => sleep(150), summary: 'One.' });
  agent.task('[t-q2]', { summary: 'Two.' });
  const a = create({ text: '[t-q1] first', pid: P.plainproj.pid }).task, b = create({ text: '[t-q2] second', pid: P.plainproj.pid }).task;
  start(a.id);
  await until('first running', () => task(a.id)?.state === 'running');
  assert.equal(start(b.id).task.state, 'queued');
  await until('both done', () => task(a.id)?.state === 'done' && task(b.id)?.state === 'done');
  const [ra] = agent.runs('[t-q1]'), [rb] = agent.runs('[t-q2]');
  assert.equal(norm(ra.cwd), P.plainproj.root);
  assert.ok(calls.indexOf(rb) > calls.indexOf(ra));
});

test('a report after code with braces is still found', async () => {
  agent.task('[t-braces]', { text: 'Here is the fix:\n```js\nconst o = { status: 1 };\n```\n{"status": "done", "summary": "Fixed with braces around.", "tldr": "Fixed."}' });
  const t = create({ text: '[t-braces] fix it', pid: P.plainproj.pid, autoRun: true }).task;
  const d = await settle(t.id);
  assert.equal(d.state, 'done');
  assert.equal(d.summary, 'Fixed with braces around.');
  assert.equal(d.tldr, 'Fixed.');
});

test('a finished task is unread until it is looked at, and reading it does not move it in the lists', async () => {
  agent.task('[t-unread]', {});
  const { task: t } = create({ text: '[t-unread] tidy', pid: P.plainproj.pid, autoRun: true });
  await settle(t.id);
  const lite = () => listBoard({ lite: true }).tasks.find(x => x.id === t.id), was = lite();
  assert.equal(was.seen, false);
  await sleep(5);
  assert.deepEqual(seeTasks([t.id, 'nope']), [t.id]);
  assert.equal(lite().seen, true);
  assert.equal(lite().updated, was.updated);
  assert.equal(JSON.parse(db.prepare('SELECT v FROM board WHERE id=?').get(t.id).v).seen, true);
  assert.deepEqual(seeTasks([t.id]), []); // read already
});

// regression: another task merged while the session was resolving, so the result conflicted
// again and the task was left on "Not merged" after a single round
test('a base that moves while conflicts are resolved gets another round', async () => {
  const root = P.alpha.root, app = v => ({ 'src/app.js': `export const v = ${v};\n` });
  const land = v => { write(root, app(v)); git(root, 'commit', '-qam', 'other ' + v); };
  agent.task('[t-moved]',
    { write: app("'task'"), run: () => land("'one'") },
    { write: app("'task+one'"), run: () => land("'two'") },
    { write: app("'task+one+two'") });
  const { task: t } = create({ text: '[t-moved] change v', pid: P.alpha.pid, autoRun: true });
  const d = await until('the merge', () => { const x = task(t.id); return ['merged', 'conflict', 'failed'].includes(x.wt?.merge?.state) && x; });
  assert.equal(d.wt.merge.state, 'merged', d.wt.merge.why);
  assert.equal(agent.pending('[t-moved]'), 0);
  assert.match(fs.readFileSync(path.join(root, 'src/app.js'), 'utf8'), /task\+one\+two/);
});

test('the light list says how a task\'s merge and ship stand, and nothing more of them', () => {
  const full = listBoard().tasks.find(t => t.wt?.merge && t.ship), lite = listBoard({ lite: true }).tasks;
  assert.ok(full, 'an earlier test merged and shipped a task');
  const l = lite.find(t => t.id === full.id);
  assert.deepEqual(l.wt, { merge: { state: full.wt.merge.state } });
  const { proof, back } = full.ship;
  assert.deepEqual(l.ship, { state: full.ship.state, shas: full.ship.shas.slice(-1), ...(back?.ok ? { back: { ok: true } } : null), ...(proof ? { proof: { at: proof.at } } : null) });
  assert.equal(lite.length, listBoard().tasks.length); // no pid: every project's tasks
});

const agentFile = sid => { const file = path.join(scratch(), sid + '.jsonl'); write(path.dirname(file), { [sid + '.jsonl']: JSON.stringify({ type: 'user', timestamp: '2026-12-01T10:00:00Z', sessionId: sid, message: { role: 'user', content: 'x' } }) + '\n' }); return { file }; };
// Fresh + brief on a task's page (handoff.mjs): a task of its own, kept with the one it came from
test('a finished task goes on in a fresh task that gets a brief and stands under it', async () => {
  agent.task('[t-first]', { status: 'done', summary: 'Made the list.' }, { status: 'done', summary: 'Once more.' });
  const { task: a } = create({ text: '[t-first] make the list', pid: P.plainproj.pid, autoRun: true });
  await until('first done', () => task(a.id)?.state === 'done');
  const sid = task(a.id).sid;
  db.prepare('INSERT OR IGNORE INTO sessions (id, project_id, title, cwd, last_ts) VALUES (?, ?, ?, ?, ?)').run(sid, P.plainproj.pid, 'Make the list', P.plainproj.root, Date.now());
  agent.task('[t-second]', { status: 'done', summary: 'Made the cart.' });
  const r = await handoff.send(sid, { prompt: '[t-second] now the cart', mode: 'fresh' });
  assert.equal(r.mode, 'fresh');
  assert.notEqual(r.task, a.id);
  await until('second done', () => task(r.task)?.state === 'done');
  const b = task(r.task);
  assert.equal(b.from.task, a.id);
  assert.equal(b.from.sid, sid);
  assert.equal(b.pid, P.plainproj.pid);
  const run = agent.runs('[t-second]').at(-1);
  assert.equal(run.resume || null, null);
  assert.match(run.prompt, /This task goes on from an earlier session:/);
  assert.match(run.prompt, /<brief>/);
  assert.equal(lineage(sid).next[0].task, b.id);
  assert.equal(lineage(b.sid).from.task, a.id);
  // and Continue is the task's own next turn
  const { file } = agentFile(sid);
  db.prepare('INSERT OR IGNORE INTO transcripts (file, project_id, session_id) VALUES (?, ?, ?)').run(file, P.plainproj.pid, sid);
  const c = await handoff.send(sid, { prompt: '[t-first] once more', mode: 'continue' });
  assert.equal(c.task, a.id, c.error);
  await until('again', () => task(a.id)?.runs.length === 2 && task(a.id).state === 'done');
});
test('the page shows such a task’s first prompt as the user wrote it, with its brief folded', async () => {
  const run = agent.runs('[t-second]').at(-1), { boardTurn } = await import('../server/boardprompt.mjs');
  const t = boardTurn(run.prompt);
  assert.equal(t.text, '[t-second] now the cart');
  assert.ok(t.from);
});
