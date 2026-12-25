import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { guardedTurn, ownSlide, turnKind } from '../web/src/turnguard.ts';

// a view transition the browser never moves on: its callback never runs, finished never comes
const stalled = () => {
  const t = { skipped: 0, cb: null, ready: new Promise(() => {}), finished: new Promise(() => {}) };
  t.skipTransition = () => { t.skipped++; t.cb?.(); };
  return t;
};
const clock = () => { const q = []; const later = (f, ms) => q.push({ f, ms }); later.run = () => q.splice(0).forEach(x => x.f()); later.q = q; return later; };

// regression: on an iPhone a page turn stalled and every page stood frozen, dead to taps, until a reload
test('a stalled page turn is skipped after its deadline and the next page is still made', () => {
  const t = stalled(), later = clock();
  let swaps = 0;
  guardedTurn(cb => { t.cb = cb; return t; }, () => swaps++, 1500, later);
  assert.equal(swaps, 0);
  assert.equal(later.q[0].ms, 1500);
  later.run();
  assert.equal(t.skipped, 1, 'the transition is skipped');
  assert.equal(swaps, 1, 'the new page is made once, not twice');
});

test('a page turn that goes well swaps once and is left alone', async () => {
  const later = clock();
  let swaps = 0, skipped = 0;
  guardedTurn(cb => { cb(); return { ready: Promise.resolve(), finished: Promise.resolve(), skipTransition: () => skipped++ }; }, () => swaps++, 1500, later);
  await new Promise(r => setTimeout(r, 0));
  later.run();
  assert.equal(swaps, 1);
  assert.equal(skipped, 0);
});

test('a browser that throws on the turn still swaps', () => {
  let swaps = 0;
  assert.equal(guardedTurn(() => { throw new Error('InvalidStateError'); }, () => swaps++, 1500, clock()), null);
  assert.equal(swaps, 1);
});

test("iOS's own swipe back gets no second slide", () => {
  assert.equal(ownSlide(true, 40), true);
  assert.equal(ownSlide(true, 5000), false);
  assert.equal(ownSlide(false, 40), false);
});

test('turnPage goes through the guard', () => {
  const s = readFileSync(new URL('../web/src/motion.ts', import.meta.url), 'utf8');
  assert.match(s, /guardedTurn\(go, swap, TURN_MAX\)/);
  assert.doesNotMatch(s, /const t = go\(swap\)/);
});

// regression: on an iPhone the Back arrow of a session's page froze the whole app, dead to taps, even
// with the guard above (the user, 2026-12-21, after three fixes): Safari's view transitions are not
// trusted at all on iOS any more; the next page slides in by itself, the screen is never a picture
test('an iPhone never turns a page through a view transition', () => {
  assert.equal(turnKind(true, 5000, true), 'slide');
  assert.equal(turnKind(true, 40, true), 'none', 'its own swipe back slides already');
  assert.equal(turnKind(false, 40, true), 'view');
  assert.equal(turnKind(false, 5000, false), 'none');
  const s = readFileSync(new URL('../web/src/motion.ts', import.meta.url), 'utf8');
  assert.match(s, /turnKind\(/);
});
