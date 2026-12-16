// A task's page follows the last line until the reader scrolls, and its message box stays at the
// foot (web/src/follow.ts, taskstate.ts barOf, taskpage.css).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const { Follow } = await import('../web/src/follow.ts');
const { barOf } = await import('../web/src/taskstate.ts');

test('it follows from the start, and growth alone never stops it', () => {
  const f = new Follow();
  assert.ok(f.on);
  f.scrolled(500, 1000, 500); // at the end
  f.scrolled(500, 1400, 500); // more lines came below
  assert.ok(f.on);
  f.scrolled(700, 1400, 500); // on its way down to them (a smooth scroll)
  assert.ok(f.on);
});

// regression: a scroll of a few lines counted as "at the end", and the next line pulled the reader back
test('the smallest scroll up stops it; new lines leave it stopped', () => {
  const f = new Follow();
  f.scrolled(500, 1000, 500); f.scrolled(480, 1000, 500);
  assert.equal(f.on, false);
  f.sized(2000, 500); f.scrolled(480, 2000, 500); f.scrolled(600, 2000, 500); // reading on, not at the end yet
  assert.equal(f.on, false);
});

// regression: making the window smaller moved the text up, which counted as a scroll by the reader
test('a move that comes with a new size is not the reader\'s', () => {
  const f = new Follow();
  f.scrolled(500, 1000, 500); f.scrolled(400, 1200, 300);
  assert.ok(f.on);
  f.sized(1300, 300); f.scrolled(390, 1300, 300); // this one is
  assert.equal(f.on, false);
});

test('back at the end it follows again', () => {
  const f = new Follow();
  f.scrolled(500, 1000, 500); f.scrolled(100, 1000, 500); f.scrolled(498, 1000, 500);
  assert.ok(f.on);
});

const t = (state, o = {}) => ({ state, runs: [{}], open: 0, live: null, ...o });
test('what the message box sends, in every state', () => {
  assert.equal(barOf(t('running', { live: {} })).kind, 'say');
  assert.equal(barOf(t('running')).kind, 'wait'); // a run that takes no messages
  assert.equal(barOf(t('needs-you', { open: 2 })).kind, 'wait');
  assert.deepEqual([barOf(t('done')).kind, barOf(t('done')).send], ['follow', 'Send follow-up']);
  for (const s of ['failed', 'stopped', 'needs-you']) assert.equal(barOf(t(s)).send, 'Continue');
  for (const s of ['routing', 'queued', 'ready', 'failed']) assert.equal(barOf(t(s, { runs: [] })).kind, 'wait');
  assert.equal(barOf(t('routing', { pending: true })).kind, 'wait');
});

test('the task page itself does not scroll, so the box stays at its foot', () => {
  const css = readFileSync(new URL('../web/src/taskpage.css', import.meta.url), 'utf8');
  assert.match(css, /\.phone\.taskpage \{[^}]*flex-direction: column; overflow: hidden/);
});
