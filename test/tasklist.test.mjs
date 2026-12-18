// The desktop sidebar's list of tasks (web/src/taskstate.ts, sidebar.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const { titleOf, chipOf, ofTask, isOf, termOf, dotOf, shipNowTip, queuedLine, canDelete, stopAsk, hasDetails, canClose, landOf, landOfAll, landOfReply } = await import('../web/src/taskstate.ts');
const { pendingTask, withPending, onSent, tellSent, outbox, takeLost } = await import('../web/src/sending.ts');
const { isFinished } = await import('../web/src/taskstate.ts');
const { finishedCount } = await import('../web/src/phonelist.ts');
const { keepConv, keptConv } = await import('../web/src/convcache.ts');
const { sideList, homeless } = await import('../web/src/sidelist.ts');
const { taskHash, taskRoute, projectRoute } = await import('../web/src/routes.ts');

const t = (id, created, o = {}) => ({ id, text: 'do ' + id, created, updated: created, pid: 'c:/x', state: 'done', runs: [], open: 0, ...o });
const s = (id, state, since, o = {}) => ({ id, pid: 'c:/x', project: 'x', title: 'session ' + id, state, since, tracked: true, ...o });
const r = (sid, at, text = 'Done.', follow = null) => ({ sid, pid: 'c:/x', project: 'x', title: 'session ' + sid, prompt: 'p', at, text, follow });
const p = (sid, owner, o = {}) => ({ id: 'p' + sid, sid, pid: 'c:/x', owner, at: 5, until: Date.now() + 60e3, ...o });
const ids = l => Object.fromEntries(Object.entries(l).map(([k, v]) => [k, v.map(x => x.key)]));
const newestFirst = list => sideList(list, [], [], []).working.map(x => ({ id: x.key.slice(2) }));

// regression: a task that had run (a session, to the user) had a Delete on its page
test('only a task that never ran can be deleted', () => {
  for (const state of ['unrouted', 'targets', 'ready', 'queued', 'done']) assert.equal(canDelete(t('a', 1, { state })), true, state);
  for (const state of ['done', 'failed', 'stopped', 'needs-you', 'queued']) assert.equal(canDelete(t('a', 1, { state, runs: [{}] })), false, state);
  assert.equal(canDelete(t('a', 1, { ran: true })), false, 'the light list');
  assert.equal(canDelete(t('a', 1, { sid: 'x' })), false);
  assert.equal(canDelete(t('a', 1, { state: 'running' })), false);
});

// regression: a finished task that shipped, or waited to ship, still had a Stop
test('Stop asks first, and only a running task has it', () => {
  assert.equal(stopAsk(t('a', 1, { state: 'running' })).title, 'Stop this task?');
  for (const state of ['queued', 'checking', 'shipping', 'restarting', 'verifying']) assert.equal(stopAsk(t('a', 1, { state: 'done', ship: { state } })), null, state);
  for (const o of [{ state: 'done' }, { state: 'done', ship: { state: 'live' } }, { state: 'queued' }, { state: 'stopped' }]) assert.equal(stopAsk(t('a', 1, o)), null);
  // no way to stop a task past the question
  const src = readFileSync(new URL('../web/src/board.ts', import.meta.url), 'utf8');
  for (const l of src.split('\n').filter(l => /act(All)?\([^)]*'stop'|=> 'stop'/.test(l))) assert.match(l, /askStop\(/, l.trim());
});

test('Mark done is offered until a task is done, never while it works', () => {
  for (const [state, can] of [['failed', true], ['stopped', true], ['needs-you', true], ['queued', true], ['running', false], ['done', false]]) assert.equal(canClose(t('a', 1, { state })), can, state);
});

test('a working task has no Details; it has them again once it stops', () => {
  assert.equal(hasDetails(t('a', 1, { state: 'running' })), false);
  assert.equal(hasDetails(t('a', 1, { state: 'ready', pending: true })), false);
  for (const state of ['done', 'failed', 'stopped', 'needs-you', 'queued']) assert.equal(hasDetails(t('a', 1, { state })), true, state);
});

test('what needs the user stands apart from what works and what has finished, tasks and sessions alike', () => {
  const tasks = [t('ask', 1, { state: 'needs-you', open: 1 }), t('pick', 2, { state: 'unrouted' }), t('run', 3, { state: 'running' }), t('ok', 4), t('bad', 5, { state: 'failed' }), t('live', 6, { ship: { state: 'unconfirmed' } }), t('ship', 7, { ship: { state: 'checking' } }), t('both', 8, { state: 'running', open: 1 })];
  const sessions = [s('w', 'working', 10), s('n', 'needs-you', 11), s('idle', 'idle', 12), s('of-task', 'working', 13, { task: 'run' })];
  const l = sideList(tasks, sessions, [r('fin', 20), r('q', 21, 'Which one should I use?'), r('go', 22, 'x', { state: 'running', asks: [] }), r('blk', 23, 'x', { state: 'done', asks: [{ id: 'a' }] })], []);
  assert.deepEqual(ids(l), { needs: ['s:blk', 's:q', 's:n', 't:both', 't:live', 't:pick', 't:ask'], working: ['s:go', 's:w', 't:ship', 't:run'], finished: ['s:fin', 't:bad', 't:ok'] });
  assert.equal(l.needs.find(x => x.key === 't:both').label, 'Needs you'); // not Running: something is asked
  assert.equal(l.finished[0].href, '#/p/c%3A%2Fx/chat/fin');
});

test('a request of Claude\'s puts its task or session under Needs you, once, until it runs out', () => {
  const at = perms => ids(sideList([t('run', 1, { state: 'running' })], [s('w', 'working', 2)], [], perms));
  assert.deepEqual(at([p('x', { kind: 'task', id: 'run' }), p('w', { kind: 'session', sid: 'w' })]), { needs: ['s:w', 't:run'], working: [], finished: [] });
  assert.deepEqual(at([p('w', { kind: 'session', sid: 'w' }, { until: 1 })]).needs, []);
  // with no session to open, the home keeps its card
  const lone = p(null, { kind: 'session', sid: null });
  assert.ok(homeless(lone));
  assert.deepEqual(at([lone]).needs, []);
});

test('a finished task or session that was not opened yet is unread, nothing else is', () => {
  const l = sideList([t('new', 5, { seen: false }), t('old', 4, { seen: true }), t('before', 3), t('bad', 2, { state: 'failed', seen: false }), t('ship', 1, { seen: false, ship: { state: 'checking' } }), t('ask', 1, { seen: false, open: 1 })],
    [], [{ ...r('a', 20), seen: false }, { ...r('b', 19), seen: true }, { ...r('q', 18, 'Which one?'), seen: false }], []);
  assert.deepEqual([...l.needs, ...l.working, ...l.finished].filter(x => x.unread).map(x => x.key), ['s:a', 't:new', 't:bad']);
});

test('a conversation opened a moment ago is kept, up to twelve, and never with fewer messages than asked', () => {
  const c = n => ({ ver: 'v' + n, total: 0, messages: [] });
  for (let i = 0; i < 13; i++) keepConv('c' + i, c(i), 400);
  assert.equal(keptConv('c0', 400), null);
  assert.equal(keptConv('c12', 400).ver, 'v12');
  assert.equal(keptConv('c12', 1400), null);
  assert.equal(keptConv(null, 400), null);
});

// regression: the phone said 122 finished and the desktop 136: a change in 13 projects counted as one
test('the phone and the desktop count the same finished tasks', () => {
  const fan = i => ({ group: { id: 'g', i, n: 3, fan: true } });
  const tasks = [t('a', 1), t('f0', 2, fan(0)), t('f1', 2, fan(1)), t('f2', 2, fan(2)), t('bad', 3, { state: 'failed' }), t('off', 4, { state: 'stopped' }), t('run', 5, { state: 'running' }), t('ship', 6, { ship: { state: 'checking' } }), t('ask', 7, { ship: { state: 'unconfirmed' } }), t('open', 8, { open: 1 })];
  const done = tasks.filter(isFinished), cards = [done.filter(x => x.group), ...done.filter(x => !x.group).map(x => [x])];
  assert.equal(cards.length, 4);
  assert.equal(finishedCount(cards, 1), sideList(tasks, [], [r('fin', 20)], []).finished.length);
});

test('a session Code Tycoon cannot open is listed without a link', () => {
  assert.equal(sideList([], [s('n', 'needs-you', 1, { tracked: false })], [], []).needs[0].href, null);
});

test('the task that ended last stands first under Finished', () => {
  assert.deepEqual(ids(sideList([t('long', 1, { ended: 90 }), t('short', 5, { runs: [{ ended: 9 }] })], [], [], [])).finished, ['t:long', 't:short']);
});

test('running tasks keep the order they were given in, the newest on top', () => {
  const run = { state: 'running' }, list = [t('old', 1, { ...run, updated: 99 }), t('run', 3, run), t('mid', 2, run)];
  assert.deepEqual(newestFirst(list).map(x => x.id), ['run', 'mid', 'old']); // a late change moves nothing
  assert.deepEqual(list.map(x => x.id), ['old', 'run', 'mid']); // the given list is left alone
});

test('the parts of one split keep their order', () => {
  const g = i => ({ id: 'g', i, n: 2 });
  assert.deepEqual(newestFirst([t('b', 5, { state: 'running', group: g(1) }), t('a', 5, { state: 'running', group: g(0) })]).map(x => x.id), ['a', 'b']);
});

test('a prompt just sent stands on top, once', () => {
  const sent = pendingTask({ id: 'new', text: 'x', pid: 'c:/x', project: null, mode: 'full', now: 10 });
  assert.deepEqual(newestFirst(withPending([t('a', 1, { state: 'running' })], [sent])).map(x => x.id), ['new', 'a']);
  assert.deepEqual(newestFirst(withPending([t('a', 1, { state: 'running' }), t('new', 10, { state: 'running' })], [sent])).map(x => x.id), ['new', 'a']);
  assert.deepEqual(chipOf(sent), ['routing', 'Starting']);
});

test('a sent prompt is told to whoever listens, until it stops listening', () => {
  const got = [], off = onSent(e => got.push(e));
  tellSent({ settled: 'a', task: null }); off(); tellSent({ settled: 'b', task: null });
  assert.deepEqual(got, [{ settled: 'a', task: null }]);
});

test('a row says what the task\'s own row says: shipping, live, not merged', () => {
  assert.deepEqual(chipOf(t('a', 1)), ['done', 'Done']);
  assert.deepEqual(chipOf(t('a', 1, { ship: { state: 'live' } })), ['done', 'Live']);
  assert.deepEqual(chipOf(t('a', 1, { ship: { state: 'checking' } })), ['running', 'Shipping']);
  assert.deepEqual(chipOf(t('a', 1, { wt: { merge: { state: 'conflict' } } })), ['needs-you', 'Not merged']);
  assert.deepEqual(chipOf(t('a', Date.now(), { wt: { merge: { state: 'waiting' } } })), ['done', 'Done']);
});

test('a finished task says how far its work got: live, committed, or not in use yet', () => {
  const at = o => landOf(t('a', 1, { ran: true, ...o }))?.at ?? null, merged = { merge: { state: 'merged' } };
  assert.equal(at({ wt: merged, ship: { state: 'live' } }), 'live');
  assert.equal(at({ wt: { merge: { state: 'nothing' } }, ship: { state: 'nothing', shas: ['x'], proof: { at: 1 } } }), 'live', 'a follow-up that changed nothing');
  for (const ship of [undefined, { state: 'off' }, { state: 'failed', shas: ['x'] }, { state: 'stopped', shas: ['x'] }]) assert.equal(at({ wt: merged, ship }), 'committed', ship?.state);
  assert.equal(at({ wt: merged, ship: { state: 'failed', shas: ['x'], back: { ok: true } } }), 'none', 'taken back out');
  assert.equal(landOf(t('a', Date.now(), { wt: { merge: { state: 'waiting' } } })).at, 'none');
  for (const state of ['failed', 'stopped']) assert.equal(at({ state }), 'none', state);
  // nothing to say: changed nothing, never ran, not finished, a question across projects
  for (const o of [{}, { wt: { merge: { state: 'nothing' } } }, { state: 'stopped', ran: false }, { state: 'running', ship: { state: 'live' } }, { wt: merged, ship: { state: 'checking' } }, { pid: null, ship: { state: 'live' } }]) assert.equal(at(o), null, JSON.stringify(o));
  // the word beside the icon says the same
  assert.deepEqual(chipOf(t('a', 1, { wt: merged })), ['done', 'Committed']);
  assert.deepEqual(chipOf(t('a', 1, { wt: merged, ship: { state: 'failed', shas: ['x'] } })), ['failed', 'Not shipped']);
  // one change in several projects is as far as the last of them
  const live = t('l', 1, { ship: { state: 'live' } }), com = t('c', 1, { wt: merged });
  assert.deepEqual(landOfAll([live, com]), { at: 'committed', tip: 'Live in 1 of 2 projects' });
  assert.equal(landOfAll([live, live]).at, 'live');
  assert.equal(landOfAll([live, t('r', 1, { state: 'running' })]), null);
});

test('a finished session says whether its work is committed, never that it is live', () => {
  const at = merge => landOfReply({ ...r('a', 1), merge })?.at ?? null;
  assert.equal(at({ kind: 'main', count: 2 }), 'none');
  assert.equal(at({ kind: 'main', count: 0, landed: true }), 'committed');
  assert.equal(at({ kind: 'main', count: 0 }), null, 'it wrote nothing');
  assert.equal(at({ kind: 'worktree', dirty: 1, ahead: 1 }), 'none');
  assert.equal(at({ kind: 'worktree', dirty: 0, ahead: 1 }), 'committed');
  assert.equal(at({ kind: 'none' }), null);
  const rows = sideList([t('ok', 1, { ship: { state: 'live' } })], [], [{ ...r('s', 2), merge: { kind: 'main', count: 1 } }], []).finished;
  assert.deepEqual(rows.map(x => [x.label, x.land.at]), [['Uncommitted', 'none'], ['Live', 'live']]);
});

// regression: a task that waits to ship had no way to be shipped, only Stop
test('a ship that waits reads so, says what for, and can be shipped now', () => {
  const inLine = t('a', 1, { ship: { state: 'queued', ahead: { id: 'b', text: 'Fix\nthe login', state: 'checking' } } });
  const wait = t('a', 1, { ship: { state: 'restarting', wait: 2 } });
  for (const x of [inLine, wait]) { assert.deepEqual(chipOf(x), ['queued', 'Waits to ship']); assert.ok(shipNowTip(x)); }
  assert.match(queuedLine(inLine), /“Fix the login” ships in this project first/);
  assert.match(queuedLine({ ...inLine, ship: { ...inLine.ship, now: 1 } }), /^Ships next/);
  // told already, or at work: nothing to press
  for (const ship of [{ ...inLine.ship, now: 1 }, { state: 'restarting', wait: 0 }, { state: 'checking' }, { state: 'live' }]) assert.equal(shipNowTip(t('a', 1, { ship })), null);
});

test('the title is the text in one line, cut to length', () => {
  assert.equal(titleOf({ text: '\n  \n For the app: \nfix   the login' }), 'For the app: fix the login');
  assert.equal(titleOf({ text: 'x'.repeat(50) }, 10), 'x'.repeat(9) + '…');
});

test('a task has an address of its own, which is no project\'s', () => {
  assert.equal(taskHash('abc'), '#/task/abc');
  assert.equal(projectRoute(taskHash('abc')), null);
  assert.equal(taskRoute(taskHash('a b/c')), 'a b/c');
  for (const x of ['#/', '#/task/', '#/p/x', '#/analytics', '#/task/%']) assert.equal(taskRoute(x), null);
});

test('only the desktop makes the sidebar', () => {
  const main = readFileSync(new URL('../web/src/main.ts', import.meta.url), 'utf8');
  assert.match(main, /beside = !isPhone\(\)/);
  assert.match(main, /if \(beside\) side \|\|= new TaskSidebar/);
});

test('a task\'s page is about that task, and its fan-out twins', () => {
  const fan = i => ({ id: 'f0', i, n: 2, fan: true });
  const list = [t('a', 1), t('f0', 2, { group: fan(0) }), t('f1', 2, { group: fan(1) }), t('s1', 3, { group: { id: 's0', i: 1, n: 2 } })];
  assert.deepEqual(ofTask(list, 'a').map(x => x.id), ['a']);
  assert.deepEqual(ofTask(list, 'f1').map(x => x.id), ['f0', 'f1']);
  assert.deepEqual(ofTask(list, 's0'), []); // the parts of a split went to other projects: pages of their own
  assert.ok(isOf(list[2], 'f0')); // a twin just made, while the page still has the first one only
});

test('the task page finds a prompt on its way; one that did not go out keeps its words', () => {
  const sent = pendingTask({ id: 'p1', text: 'x', pid: null, project: null, mode: 'full' });
  tellSent({ sent });
  assert.equal(outbox.get('p1'), sent);
  const lost = { id: 'p1', text: 'x', pid: null, error: 'no' };
  tellSent({ settled: 'p1', task: null, lost });
  assert.equal(outbox.size, 0);
  assert.equal(takeLost(), lost);
  assert.equal(takeLost(), null); // once
});

test('a task\'s page folds nothing while it works, and only then', () => {
  const steps = [{ n: 1, title: 'Look' }, { n: 2, title: 'Build' }];
  assert.deepEqual(termOf(t('a', 1, { state: 'running', steps, runs: [{ started: 5, step: 2 }] })), { since: 5, note: 'step 2 of 2: Build' });
  assert.deepEqual(termOf(t('a', 1, { state: 'routing', steps: [] })), { since: null, note: '' });
  for (const state of ['done', 'failed', 'stopped', 'needs-you', 'queued', 'ready']) assert.equal(termOf(t('a', 1, { state })), null);
  assert.equal(termOf(null), null);
});

test('the last line of a task\'s page has a dot in the colour of its state', () => {
  const dot = o => dotOf(t('a', 1, { runs: [], ...o }));
  assert.equal(dot({ state: 'done' }), 'ok');
  assert.equal(dot({ state: 'done', ship: { state: 'live' } }), 'ok');
  assert.equal(dot({ state: 'done', ship: { state: 'shipping' } }), 'live');
  assert.equal(dot({ state: 'done', ship: { state: 'failed' } }), 'bad');
  assert.equal(dot({ state: 'failed' }), 'bad');
  assert.equal(dot({ state: 'needs-you' }), 'warn');
  assert.equal(dot({ state: 'stopped' }), 'warn');
  assert.equal(dot({ state: 'queued' }), 'none');
});

// regression: the header and the facts above the conversation came back once a task stopped working
test('no bars above a conversation on the desktop: only a phone gets the header', () => {
  const src = f => readFileSync(new URL('../web/src/' + f, import.meta.url), 'utf8');
  assert.match(src('taskpage.ts'), /this\.phone \? this\.top : null/);
  assert.match(src('chat.ts'), /this\.phone \? h\('header', \{ class: 'ph-top' \}/);
  assert.match(src('board.ts'), /one-task' \}, this\.convEl,/); // the conversation comes first
});
