// To-do cards that need no answer fetch their suggested follow-up by themselves (web/src/autosug.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const { pickAuto, sugBox } = await import('../web/src/autosug.ts');

const c = (key, quiet = true, stamp = '1') => ({ key, stamp, quiet });

test('only cards that need no answer are fetched, newest first, a few at a time', () => {
  const got = pickAuto([c('a'), c('b', false), c('c'), c('d'), c('e')], new Map(), new Set());
  assert.deepEqual(got.map(x => x.key), ['a', 'c', 'd']);
});

test('suggestions already loading count against the cap', () => {
  const sugs = new Map([['x', { stamp: '1', state: 'loading' }], ['y', { stamp: '1', state: 'loading' }]]);
  assert.deepEqual(pickAuto([c('a'), c('b')], sugs, new Set()).map(x => x.key), ['a']);
});

test('a card is tried once per finished turn, and again after a new turn', () => {
  const sugs = new Map([['a', { stamp: '1', state: 'err' }], ['b', { stamp: '1', state: 'ok' }]]);
  const tried = new Set(['c@1']);
  assert.deepEqual(pickAuto([c('a'), c('b'), c('c')], sugs, tried), []);
  assert.deepEqual(pickAuto([c('a', true, '2'), c('c', true, '2')], sugs, tried).map(x => x.key), ['a', 'c']);
});

test('a suggestion stands in the empty box, named as one; without it the box keeps its hint', () => {
  assert.deepEqual(sugBox({ state: 'ok', text: 'Ship it' }, 'Ask'), { ghost: true, placeholder: 'Suggestion: Ship it', note: '' });
  assert.equal(sugBox({ state: 'loading', text: '' }, 'Ask').placeholder, 'Ask');
  for (const s of [null, { state: 'err', text: 'timed out' }]) assert.deepEqual(sugBox(s, 'Ask'), { ghost: false, placeholder: 'Ask', note: '' });
});

// regression: a task's page and an open row only had a "Suggest a message for me" button to press first
test('no box asks to be told to suggest: the suggestion comes by itself', () => {
  const ts = readFileSync(new URL('../web/src/board.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(ts, /for me`|Put in the box/);
  assert.match(ts, /next\.hint, true\) : null/);
  assert.match(ts, /this\.showSug\(this\.text, .*, true\)/);
});
