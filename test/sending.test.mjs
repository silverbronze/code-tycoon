// A sent prompt is on screen at once, before the server answers (web/src/sending.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { newTaskId, pendingTask, withPending, guess, startStage } = await import('../web/src/sending.ts');

const pend = (id, pid = null) => pendingTask({ id, text: 'do it', pid, project: null, mode: 'full', now: 5 });

test('the page picks ids in the server\'s format', () => {
  const ids = new Set(Array.from({ length: 50 }, newTaskId));
  assert.equal(ids.size, 50);
  for (const id of ids) assert.match(id, /^[0-9a-f]{10}$/);
});

test('a prompt on its way is listed first, newest on top, and once: the server\'s copy replaces it', () => {
  const a = pend('aaaaaaaaaa'), b = pend('bbbbbbbbbb'), old = { ...pend('cccccccccc'), pending: undefined, state: 'running' };
  assert.deepEqual(withPending([old], [a, b]).map(t => t.id), [b.id, a.id, old.id]);
  const real = { ...a, pending: undefined, state: 'running' };
  const list = withPending([real, old], [a, b]);
  assert.deepEqual(list.map(t => t.id), [b.id, a.id, old.id]);
  assert.equal(list[1].state, 'running');
});

test('a click that starts a task shows it running before the answer', () => {
  const t = { ...pend('aaaaaaaaaa'), pending: undefined, state: 'unrouted' };
  const g = guess(t, 'route', { pid: 'c:/x' }, () => 'X');
  assert.equal(g.state, 'running'); assert.equal(g.project, 'X');
  assert.equal(withPending([t], [], new Map([[t.id, g]]))[0].state, 'running');
  assert.equal(t.state, 'unrouted'); // the list itself is untouched, so a failure just drops the guess
  assert.equal(guess(t, 'run', {}, () => null).state, 'running');
  assert.equal(guess(t, 'fan', { pids: ['a', 'b'] }, () => null).project, '2 projects');
  for (const a of ['stop', 'pause', 'mode', 'merge', 'say']) assert.equal(guess(t, a, {}, () => null), null, a);
});

test('every moment between sending and the session says what happens', () => {
  assert.equal(startStage(pend('a')), 'Finding the project');
  assert.equal(startStage(pend('a', 'c:/x')), 'Starting');
  assert.equal(startStage({ state: 'running', pid: 'c:/x', runs: [] }), 'Planning the work');
  assert.equal(startStage({ state: 'running', pid: 'c:/x', runs: [{}] }), null);
  assert.equal(startStage({ state: 'running', pid: 'c:/x', runs: [], ran: true }), null); // the lite list leaves runs out
});
