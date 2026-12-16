// A sent prompt is on screen at once, before the server answers (web/src/sending.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { newTaskId, pendingTask, withPending, guess, startStage, sendTask, idFor, twinNote } = await import('../web/src/sending.ts');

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

// regression: a task said "Needs you" until the server had answered, though its last question was
test('the last answer makes a task read as running at once; an earlier one, or a failed ship\'s, does not', () => {
  const t = { ...pend('a', 'c:/x'), state: 'needs-you', open: 2, asks: [{ id: 'q1', answer: null }, { id: 'q2', answer: null }] };
  assert.equal(guess(t, 'answer', { ask: 'q1' }, () => null), null);
  t.asks[0].answer = 'yes';
  assert.equal(guess(t, 'answer', { ask: 'q2' }, () => null).state, 'running');
  t.asks[1].shipAsk = true;
  assert.equal(guess(t, 'answer', { ask: 'q2' }, () => null), null);
});

test('every moment between sending and the session says what happens', () => {
  assert.equal(startStage(pend('a')), 'Finding the project');
  assert.equal(startStage(pend('a', 'c:/x')), 'Starting');
  assert.equal(startStage({ state: 'running', pid: 'c:/x', runs: [] }), 'Planning the work');
  assert.equal(startStage({ state: 'running', pid: 'c:/x', runs: [{}] }), null);
  assert.equal(startStage({ state: 'running', pid: 'c:/x', runs: [], ran: true }), null); // the lite list leaves runs out
});

// regression: the answer to a sent prompt got lost, the page said "Not sent", and sending it again made a second task
test('a lost answer is sent again quietly; only a real no comes back as an error', async () => {
  const fail = status => Object.assign(new Error('x'), status ? { status } : {});
  let n = 0;
  const flaky = async () => { if (++n < 3) throw fail(n === 1 ? 504 : 0); return { task: pend('aaaaaaaaaa') }; };
  assert.equal((await sendTask(flaky, () => false, [1, 1])).id, 'aaaaaaaaaa');
  assert.equal(n, 3);
  n = 0;
  await assert.rejects(sendTask(async () => { n++; throw fail(400); }, () => false, [1, 1]));
  assert.equal(n, 1);
  n = 0;
  await assert.rejects(sendTask(async () => { n++; throw fail(); }, () => false, [1, 1]));
  assert.equal(n, 3);
  n = 0; // a live message brought the task meanwhile
  assert.equal(await sendTask(async () => { n++; throw fail(); }, () => n > 0, [1, 1]), null);
  assert.equal(n, 1);
});

test('a prompt put back in the box keeps its id when sent unchanged', () => {
  const u = { id: 'aaaaaaaaaa', text: 'do it' };
  assert.equal(idFor('do it', u), u.id);
  assert.notEqual(idFor('do it now', u), u.id);
  assert.match(idFor('do it', null), /^[0-9a-f]{10}$/);
});

test('a prompt the server already had under another id says so', () => {
  assert.equal(twinNote('aaaaaaaaaa', { id: 'aaaaaaaaaa' }), '');
  assert.equal(twinNote('aaaaaaaaaa', null), '');
  assert.match(twinNote('aaaaaaaaaa', { id: 'bbbbbbbbbb' }), /already sent/);
});
