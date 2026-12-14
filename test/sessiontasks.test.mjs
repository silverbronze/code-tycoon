// A running board task is also an open session: the phone lists it once, as the session
// (web/src/sessiontasks.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { withoutSessions } = await import('../web/src/sessiontasks.ts');

const tasks = [
  { id: 'a', state: 'running', sid: 's1' },   // its session is open: shown as the session
  { id: 'b', state: 'running', sid: null },   // just started, no session yet: still a task
  { id: 'c', state: 'queued', sid: null },
  { id: 'd', state: 'needs-you', sid: 's2' }, // its session ended: the task carries the question
  { id: 'e', state: 'done', sid: 's3' },
  { id: 'f', state: 'stopped', sid: null },
];

// regression: a running task showed twice on the phone, under Tasks and under Open sessions
test('a task with an open session is not listed again', () => {
  assert.deepEqual(withoutSessions(tasks, ['s1']).map(t => t.id), ['b', 'c', 'd']);
});

test('finished tasks stay only when asked for', () => {
  assert.deepEqual(withoutSessions(tasks, ['s1', 's3'], true).map(t => t.id), ['b', 'c', 'd', 'f']);
});
