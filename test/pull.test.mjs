// The long pull on a phone that reloads the server: the gesture's numbers and the wait
// (web/src/pullmath.ts), and what the server answers (server/restart.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeAgent } from './fake-agent.mjs';
import { ARM, SPOKES, armed, cameBack, follow, progress, runningText, spoke } from '../web/src/pullmath.ts';

await installFakeAgent();
const { askRestart } = await import('../server/restart.mjs');

test('only a long pull arms, and the page follows the finger less and less', () => {
  assert.equal(follow(-30), 0);
  assert.ok(follow(100) > follow(50) && follow(100) - follow(50) < follow(50));
  assert.ok(!armed(ARM - 1) && armed(ARM));
  assert.ok(ARM >= 180, 'an ordinary flick down must not restart the server');
});

test('the wheel fills spoke by spoke and is whole when armed', () => {
  const at = p => Array.from({ length: SPOKES }, (_, i) => spoke(i, p));
  assert.ok(at(0).every(o => o === 0));
  assert.deepEqual(at(0.5), [1, 1, 1, 1, 0, 0, 0, 0]);
  assert.ok(at(progress(ARM * 2)).every(o => o === 1));
});

test('waits through the outage for a server with another start time', async () => {
  const answers = [{ started: 1 }, null, null, { started: 2 }];
  const ask = async () => { const a = answers.shift(); if (!a) throw new Error('down'); return a; };
  assert.equal(await cameBack(1, ask, { sleep: async () => {} }), true);
  assert.equal(answers.length, 0);
  assert.equal(await cameBack(1, async () => ({ started: 1 }), { tries: 3, sleep: async () => {} }), false, 'the old one still answers');
});

test('a restart that would stop work asks first, and happens once', () => {
  let n = 2, restarts = 0;
  const on = { running: () => n, watched: () => false, restart: () => restarts++ };
  assert.deepEqual(askRestart({}, on), { error: 'busy', running: 2 });
  assert.deepEqual(askRestart({ force: 'yes' }, on), { error: 'busy', running: 2 });
  assert.match(askRestart({}, { ...on, watched: () => true }).error, /npm run dev/);
  assert.equal(restarts, 0);
  assert.deepEqual(askRestart({ force: true }, on), { ok: true });
  assert.deepEqual(askRestart({ force: true }, on), { ok: true });
  assert.equal(restarts, 1);
  assert.equal(runningText(1), '1 task is running and would be stopped.');
});
