// The desktop sidebar's list of tasks (web/src/taskstate.ts, sidebar.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const { newestFirst, titleOf, chipOf, ofTask, isOf, termOf } = await import('../web/src/taskstate.ts');
const { pendingTask, withPending, onSent, tellSent, outbox, takeLost } = await import('../web/src/sending.ts');
const { taskHash, taskRoute, projectRoute } = await import('../web/src/routes.ts');

const t = (id, created, o = {}) => ({ id, text: 'do ' + id, created, updated: created, pid: 'c:/x', state: 'done', runs: [], ...o });

test('running and finished tasks are one list, the newest given on top', () => {
  const list = [t('old', 1, { updated: 99 }), t('run', 3, { state: 'running' }), t('mid', 2)];
  assert.deepEqual(newestFirst(list).map(x => x.id), ['run', 'mid', 'old']); // a late change moves nothing
  assert.deepEqual(list.map(x => x.id), ['old', 'run', 'mid']); // the given list is left alone
});

test('the parts of one split keep their order', () => {
  const g = i => ({ id: 'g', i, n: 2 });
  assert.deepEqual(newestFirst([t('b', 5, { group: g(1) }), t('a', 5, { group: g(0) })]).map(x => x.id), ['a', 'b']);
});

test('a prompt just sent stands on top, once', () => {
  const sent = pendingTask({ id: 'new', text: 'x', pid: 'c:/x', project: null, mode: 'full', now: 10 });
  assert.deepEqual(newestFirst(withPending([t('a', 1)], [sent])).map(x => x.id), ['new', 'a']);
  assert.deepEqual(newestFirst(withPending([t('a', 1), t('new', 10)], [sent])).map(x => x.id), ['new', 'a']);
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

test('a task\'s page is a terminal while it works, and only then', () => {
  const steps = [{ n: 1, title: 'Look' }, { n: 2, title: 'Build' }];
  assert.deepEqual(termOf(t('a', 1, { state: 'running', steps, runs: [{ started: 5, step: 2 }] })), { since: 5, note: 'step 2 of 2: Build' });
  assert.deepEqual(termOf(t('a', 1, { state: 'routing', steps: [] })), { since: null, note: '' });
  for (const state of ['done', 'failed', 'stopped', 'needs-you', 'queued', 'ready']) assert.equal(termOf(t('a', 1, { state })), null);
  assert.equal(termOf(null), null);
});
