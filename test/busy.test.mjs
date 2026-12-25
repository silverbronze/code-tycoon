// Click feedback (web/src/busy.ts): which pending work belongs to a clicked control, and
// when its spinner shows, clears and reports a failure. The DOM part is not loaded here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { opensPage, shownOf, Tracker, CLAIM_MS, SHOW_AFTER, READ_SHOW_AFTER } = await import('../web/src/busy.ts');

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

// regression: a light swept over the row of a task just opened, while its page was reading
test('a link to a page that opens at once gets no working sweep; the ones that load first do', () => {
  for (const x of ['#/', '#', '#/task/ab12', '#/p/c%3A%2Fx/chat/s1']) assert.equal(opensPage(x), true, x);
  for (const x of ['#/analytics', '#/p/c%3A%2Fx/city', 'https://x.dev', null]) assert.equal(opensPage(x), false, String(x));
});

test('quick work shows nothing; slow work shows a spinner until every request of the click settles', () => {
  const { tr, log, at } = setup();
  tr.clicked('a'); tr.begin('a', true); at(SHOW_AFTER - 1); tr.tick(); tr.end('a', true);
  assert.deepEqual(log.filter(l => l[0] !== 'idle'), [], 'no spinner, no ✓ for a fast request');

  log.length = 0;
  at(0); tr.clicked('b'); tr.begin('b', true); tr.begin('b');
  at(SHOW_AFTER); tr.tick();
  assert.deepEqual(log.at(-2), ['show', 'b']);
  assert.deepEqual(log.at(-1), ['idle', true], 'the page knows work is showing');
  tr.end('b', false, true);
  assert.ok(!log.some(l => l[0] === 'done'), 'still one request open');
  tr.end('b', true);
  assert.deepEqual(log.at(-2), ['done', 'b', false], 'a failed change marks the click as failed');
  assert.deepEqual(log.at(-1), ['idle', false]);
  assert.equal(tr.jobs.size, 0);
});

// regression: opening a process row under RAM flashed a ✓ — the pulse poll (a GET) started
// right after the click and was credited to it, though nothing changed
test('a read shows no ✓ or ✕, and a spinner only when it is really slow; a write still reports', () => {
  const { tr, log, at } = setup();
  at(0); tr.clicked('row'); tr.begin('row');
  at(SHOW_AFTER); tr.tick();
  assert.ok(!log.some(l => l[0] === 'show'), 'no spinner for an ordinary read');
  tr.end('row', true);
  assert.ok(!log.some(l => l[0] === 'done' && l[2] !== null), 'no ✓ for a read');

  log.length = 0;
  at(0); tr.clicked('load'); tr.begin('load');
  at(READ_SHOW_AFTER); tr.tick();
  assert.deepEqual(log.find(l => l[0] === 'show'), ['show', 'load'], 'a slow read gets a spinner');
  tr.end('load', false);
  assert.deepEqual(log.find(l => l[0] === 'done'), ['done', 'load', null], 'it just goes away, even when it failed');

  log.length = 0;
  at(0); tr.clicked('save'); tr.begin('save', true);
  at(SHOW_AFTER); tr.tick(); tr.end('save', true);
  assert.deepEqual(log.find(l => l[0] === 'done'), ['done', 'save', true], 'a write gets its ✓');
});

// regression: a follow-up that was sent got a red ✕, for a read of the page that failed beside it
test('a failed read beside a change that worked is not a ✕', () => {
  const { tr, log, at } = setup();
  at(0); tr.clicked('send'); tr.begin('send', true); tr.begin('send');
  at(SHOW_AFTER); tr.tick();
  tr.end('send', true, true); tr.end('send', false);
  assert.deepEqual(log.find(l => l[0] === 'done'), ['done', 'send', true]);
});

// regression: the sent prompt's box kept sweeping as if busy after it was already free again
test('a click the page answered itself claims no request', () => {
  const t = new Tracker(() => 0, { show() {}, done() {}, idle() {} });
  t.clicked('box');
  assert.equal(t.claim(), 'box');
  t.release();
  assert.equal(t.claim(), null);
});

// regression: the ripple and the working light lie over the whole page, so on a button scrolled
// half out of its list they were drawn over what stands beside the list
test('the light shows only where its control shows', () => {
  const list = { left: 0, top: 100, right: 400, bottom: 500 };
  assert.deepEqual(shownOf({ left: 10, top: 80, right: 110, bottom: 120 }, [list]), { left: 10, top: 100, right: 110, bottom: 120 });
  assert.equal(shownOf({ left: 10, top: 520, right: 110, bottom: 560 }, [list]), null);
});
