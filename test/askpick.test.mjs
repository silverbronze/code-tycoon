// Several questions of one task are picked first and sent together (web/src/askpick.ts, board.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const { holds, pickOf, ownOf, sendOf } = await import('../web/src/askpick.ts');
const { askBar } = await import('../web/src/answer.ts');
const src = f => readFileSync(new URL('../web/src/' + f, import.meta.url), 'utf8');

// regression: with several questions a press on an option sent that answer at once, and a mis-click could not be taken back
test('with several questions a press only picks, and can be changed or taken back', () => {
  assert.equal(holds(1), false); // a lone question still goes at the first press
  assert.equal(holds(2), true);
  let p = pickOf(new Map(), 'a', 'Yes', true);
  assert.equal(p.get('a'), 'Yes');
  p = pickOf(p, 'a', 'No', true); // changed
  assert.equal(p.get('a'), 'No');
  p = pickOf(p, 'a', 'No', true); // the same press again takes it back
  assert.equal(p.has('a'), false);
  p = pickOf(p, 'a', '  my own words ', false);
  assert.equal(p.get('a'), 'my own words');
  assert.equal(pickOf(p, 'a', 'my own words', false).get('a'), 'my own words'); // a written answer never toggles off
});

test('nothing is sent until every question has an answer', () => {
  const keys = ['a', 'b'];
  assert.equal(sendOf(keys, new Map([['a', 'Yes']])).ready, false);
  assert.equal(sendOf(keys, new Map([['a', 'Yes']])).line, '1 of 2 answered');
  const all = sendOf(keys, new Map([['a', 'Yes'], ['b', 'x']]));
  assert.equal(all.ready, true);
  assert.equal(all.label, 'Send 2 answers');
  assert.match(all.line, /change/);
});

test('"Other" is the answer in the user\'s own words', () => {
  assert.equal(ownOf(['Yes', 'No'], 'Yes'), null);
  assert.equal(ownOf(['Yes', 'No'], 'Only on Fridays'), 'Only on Fridays');
  assert.equal(ownOf(['Yes'], undefined), null);
  // every question with options offers it, beside them
  assert.match(src('board.ts'), /'Other…'/);
});

test('the message box only sets the answer while several wait', () => {
  assert.equal(askBar({ kind: 'decision', options: ['a'] }, 0, true).send, 'Use as answer');
  assert.equal(askBar({ kind: 'decision', options: ['a'] }).send, 'Send answer');
});
