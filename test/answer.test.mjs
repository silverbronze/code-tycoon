// Claude's questions are answered in the page's own message box (web/src/answer.ts, board.ts, chat.ts, permcard.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const { aimOf, askBar, askValue, permBar, wantAfter } = await import('../web/src/answer.ts');
const { barOf } = await import('../web/src/taskstate.ts');
const src = f => readFileSync(new URL('../web/src/' + f, import.meta.url), 'utf8');

test('the box answers the first open question, or the one picked', () => {
  assert.equal(aimOf(['a', 'b'], null, false), 'a');
  assert.equal(aimOf(['a', 'b'], 'b', true), 'b');
  assert.equal(aimOf(['b'], 'a', false), 'b'); // answered: on to the next
  assert.equal(aimOf([], 'a', false), null);
});

test('words written for something else never become an answer by themselves', () => {
  const want = wantAfter(null, null, true); // typed while nothing was asked
  assert.equal(aimOf(['a'], want, true), null);
  assert.equal(aimOf(['b'], wantAfter('a', null, true), true), null); // its question was answered elsewhere
  assert.equal(aimOf(['a'], wantAfter(null, want, false), false), 'a'); // the box was emptied
  assert.equal(aimOf(['a', 'b'], wantAfter('b', 'b', false), false), 'b'); // a picked question stays picked
});

// regression: with a question open, the box at the foot said "First answer what it needs, right above"
test('with a question open the message box sends the answer', () => {
  const t = { state: 'needs-you', runs: [{}], open: 1, live: null };
  const b = barOf(t, askBar({ kind: 'decision', options: ['Blue', 'Green'] }));
  assert.deepEqual([b.kind, b.send], ['answer', 'Send answer']);
  assert.match(askBar({ kind: 'secret', options: [] }).hint, /Never paste the secret/);
  assert.deepEqual([askBar({ kind: 'action', options: [] }).bare, askValue('action', '')], [true, 'Done']);
  assert.equal(askBar({ kind: 'info', options: [] }, 3).send, 'Send to all 3');
  // the button says that words on a permission are a no
  assert.match(askBar({ kind: 'permission', options: [] }).send, /Deny/);
  assert.equal(askValue('permission', 'use the copy'), 'Deny: use the copy');
  assert.match(permBar({ kind: 'command' }).send, /no/);
  assert.match(permBar({ kind: 'question' }, 'Which font?').hint, /Which font\?/);
});

test('on a page with a message box the questions have none of their own', () => {
  assert.match(src('board.ts'), /if \(page\) return h\('div'[\s\S]*?const box = h\('textarea', \{ class: 'bd-ans'/);
  assert.match(src('permcard.ts'), /this\.instead = this\.bar \? null/);
  assert.match(src('permcard.ts'), /const other = this\.bar \? null/);
  assert.match(src('chat.ts'), /\{ changed: \(\) => this\.composer\.sync\(\), aim:/);
});
