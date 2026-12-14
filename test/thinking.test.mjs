// "Still working" words for a sent prompt (web/src/thinking.ts): which words a seed gets.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { pick, WORDS, SLOTS } = await import('../web/src/thinking.ts');

test('a seed always gets the same five words, so an unchanged card keeps the same HTML', () => {
  assert.deepEqual(pick('task-42'), pick('task-42'));
  assert.equal(pick('task-42').length, SLOTS);
});

test('the five words each have a different glyph and come from the word list', () => {
  for (const seed of ['a', 'b', 'session-123', '', 'add:17']) {
    const p = pick(seed);
    assert.equal(new Set(p.map(([icon]) => icon)).size, SLOTS, seed);
    for (const w of p) assert.ok(WORDS.some(x => x[0] === w[0] && x[1] === w[1]), w.join(' '));
  }
});

test('different prompts get different words', () => {
  const firsts = new Set(Array.from({ length: 40 }, (_, i) => pick('t' + i).map(w => w[1]).join()));
  assert.ok(firsts.size > 20, `only ${firsts.size} distinct sets`);
});
