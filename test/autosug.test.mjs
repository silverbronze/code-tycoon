// To-do cards that need no answer fetch their suggested follow-up by themselves (web/src/autosug.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { pickAuto } = await import('../web/src/autosug.ts');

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
