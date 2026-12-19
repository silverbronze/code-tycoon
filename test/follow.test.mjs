// A task's page follows the last line until the reader scrolls, and its message box stays at the
// foot (web/src/follow.ts, taskstate.ts barOf, taskpage.css).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const { Follow, opensAtEnd, KEEP_LIVE, cameBack, isBack } = await import('../web/src/follow.ts');
const { barOf, nextOf } = await import('../web/src/taskstate.ts');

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

// regression: "Anything to add before it continues" next to a grey Continue said neither why the task
// had stopped nor what the button does
test('a task that is not running says what its box is for and what its button does', () => {
  assert.match(nextOf(t('stopped')).why, /stopped before it finished.*picks up/);
  assert.match(nextOf(t('failed')).why, /ended before it finished.*picks up/);
  assert.deepEqual([nextOf(t('stopped')).send, nextOf(t('stopped')).sendText], ['Continue', 'Send and continue']);
  for (const s of ['done', 'stopped', 'failed']) { // a task's page and an open row say the same
    const { send, sendText, hint } = nextOf(t(s)), b = barOf(t(s));
    assert.deepEqual([b.send, b.sendText, b.hint], [send, sendText, hint]);
  }
});

// regression: the send button floated beside or under the box depending on its width and text, and
// stayed grey after a suggestion was put in
test('every box that messages a session has its send button in the same place, black when it can send', () => {
  const ts = readFileSync(new URL('../web/src/board.ts', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../web/src/board.css', import.meta.url), 'utf8');
  assert.equal((ts.match(/this\.composer\(/g) || []).length, 5); // reply, finished task, question, open row, running task
  assert.doesNotMatch(ts, /bd-answer|bd-tell/);
  assert.match(css, /\.bd-next \{ display: grid;/);
  assert.match(css, /\.bd-next:is\(\.ready, :has\([^{]*\.bd-send \{[^}]*background: var\(--text\)/);
});

// regression: on a phone Attach lay over the permissions picker and the model's name was cut off
// since 2026-12-19 the pickers are icons and stand on one line with the mic, Attach and Terminal (the
// user), Go! on a line of its own under them; the gate's session-picks scene measures it
test('on a phone the pickers of a task page share a line with the icons, Go! has its own', () => {
  const css = readFileSync(new URL('../web/src/taskpage.css', import.meta.url), 'utf8');
  assert.match(css, /max-width: 600px\) \{[^}]*\}\s*\.tp-opts \{ flex: none; order: -2;/);
  assert.match(css, /\.tp-row::before \{ content: ''; order: 0; flex: 0 0 100%/);
});

// regression: a working task opened where it had been read hours before, near its top, not at the work it does now
test('a working conversation opens at its latest line; a place kept a moment ago still comes back', () => {
  const now = 1e9, read = { end: false, at: now - 3 * 3600e3 };
  assert.ok(opensAtEnd(null, true, now));
  assert.ok(opensAtEnd(read, true, now));
  assert.ok(!opensAtEnd({ end: false, at: now - KEEP_LIVE / 2 }, true, now)); // a reload, a quick switch of tabs
  assert.ok(!opensAtEnd(read, false, now)); // finished: read on where you were
  assert.ok(opensAtEnd({ end: true, at: now - 10 }, false, now));
  const conv = readFileSync(new URL('../web/src/conv.ts', import.meta.url), 'utf8');
  assert.match(conv, /opensAtEnd\(this\.place\.was, !!t\.live, Date\.now\(\), isBack\(location\.hash\)\)\) this\.place\.drop\(\)/);
});

// regression: closing a file opened from a working session put the session back at its last line, not where the file was opened
test('back from a file, a conversation opens where it was read, however long the file was', () => {
  const now = 1e9, read = { end: false, at: now - 3600e3 };
  assert.ok(!opensAtEnd(read, true, now, true));
  assert.ok(opensAtEnd({ end: true, at: now }, true, now, true)); // it was following the end: the end still
  cameBack('#/p/x/chat/s1', now);
  assert.ok(isBack('#/p/x/chat/s1', now + 1000));
  assert.ok(!isBack('#/p/x/chat/s2', now + 1000));
  assert.ok(!isBack('#/p/x/chat/s1', now + 60e3)); // only the page that turned just now
  const main = readFileSync(new URL('../web/src/main.ts', import.meta.url), 'utf8');
  assert.match(main, /if \(viewKind === 'doc' && key !== 'doc'\) cameBack\(at\)/);
  assert.match(main, /tabs\.open\(at, shownAt\)/);
});
