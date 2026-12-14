// Click feedback (web/src/busy.ts): which pending work belongs to a clicked control, and
// when its spinner shows, clears and reports a failure. The DOM part is not loaded here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { Tracker, CLAIM_MS, SHOW_AFTER } = await import('../web/src/busy.ts');

function setup() {
  let t = 0;
  const log = [];
  const tr = new Tracker(() => t, { show: o => log.push(['show', o]), done: (o, ok) => log.push(['done', o, ok]), idle: b => log.push(['idle', b]) });
  return { tr, log, at: ms => { t = ms; } };
}

test('a request started right after a click belongs to that control; a later one does not', () => {
  const { tr, at } = setup();
  assert.equal(tr.claim(), null, 'nothing clicked yet');
  at(1000); tr.clicked('save');
  at(1000 + CLAIM_MS); assert.equal(tr.claim(), 'save');
  at(1001 + CLAIM_MS); assert.equal(tr.claim(), null, 'a timer poll long after the click is not the click');
});

test('quick work shows nothing; slow work shows a spinner until every request of the click settles', () => {
  const { tr, log, at } = setup();
  tr.clicked('a'); tr.begin('a'); at(SHOW_AFTER - 1); tr.tick(); tr.end('a', true);
  assert.deepEqual(log.filter(l => l[0] !== 'idle'), [], 'no spinner, no ✓ for a fast request');

  log.length = 0;
  at(0); tr.clicked('b'); tr.begin('b'); tr.begin('b');
  at(SHOW_AFTER); tr.tick();
  assert.deepEqual(log.at(-2), ['show', 'b']);
  assert.deepEqual(log.at(-1), ['idle', true], 'the top bar runs');
  tr.end('b', false);
  assert.ok(!log.some(l => l[0] === 'done'), 'still one request open');
  tr.end('b', true);
  assert.deepEqual(log.at(-2), ['done', 'b', false], 'one failed request marks the click as failed');
  assert.deepEqual(log.at(-1), ['idle', false]);
  assert.equal(tr.jobs.size, 0);
});
