// The motion rule: nothing comes or goes at once (web/src/motion.ts, its plan in motionplan.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const { plan } = await import('../web/src/motionplan.ts');
const { opening } = await import('../web/src/motion.ts');

const V = { top: 0, bottom: 800, left: 0, right: 1000 };
const box = (y, h = 50, up = null) => ({ up, x: 0, y, w: 500, h });
const of = (m, id) => m.find(x => x.id === id);

test('a card that goes slides out, then the ones under it close the gap', () => {
  const m = plan(new Map([['a', box(0)], ['b', box(60)], ['c', box(120)]]), new Map([['a', box(0)], ['c', box(60)]]), V);
  assert.deepEqual(m.map(x => [x.id, x.kind]), [['b', 'out'], ['c', 'move']]);
  assert.equal(of(m, 'c').dy, 60, 'it starts where it stood');
  assert.ok(of(m, 'c').delay > 0, 'after the card has left');
});

test('a new card comes in after the others have made room', () => {
  const m = plan(new Map([['a', box(0)]]), new Map([['n', box(0)], ['a', box(60)]]), V);
  assert.equal(of(m, 'a').dy, -60);
  assert.equal(of(m, 'n').kind, 'in');
  assert.ok(of(m, 'n').delay > of(m, 'a').delay);
});

test('nothing moves when nothing changed, or when it is off screen', () => {
  const same = new Map([['a', box(0)], ['b', box(60)]]);
  assert.deepEqual(plan(same, new Map(same), V), []);
  assert.deepEqual(plan(new Map([['a', box(900)]]), new Map([['b', box(2000)]]), V), []);
});

test('what is inside a moving, new or leaving item travels with it', () => {
  const before = new Map([['s', box(0, 100)], ['s1', box(10, 50, 's')], ['x', box(110, 100)], ['x1', box(120, 50, 'x')]]);
  const after = new Map([['n', box(0, 60)], ['n1', box(5, 20, 'n')], ['s', box(70, 100)], ['s1', box(80, 50, 's')]]);
  assert.deepEqual(plan(before, after, V).map(x => [x.id, x.kind]), [['x', 'out'], ['s', 'move'], ['n', 'in']]);
});

test('an opened row unfolds and pushes the next one down', () => {
  const m = plan(new Map([['a', box(0)], ['b', box(60)]]), new Map([['a', { ...box(0, 300), swapped: true }], ['b', box(310)]]), V);
  assert.deepEqual([of(m, 'a').grow, of(m, 'a').dy, of(m, 'b').grow, of(m, 'b').dy], [250, 0, 0, -250]);
  // what it shows unfolds with it; a list that grew by a card still slides the card in
  const grew = swapped => plan(new Map([['a', box(0)]]), new Map([['a', { ...box(0, 300), swapped }], ['a1', box(60, 50, 'a')]]), V).map(x => x.id);
  assert.deepEqual([grew(true), grew(false)], [['a'], ['a1']]);
});

test('a long list comes in without a long wait', () => {
  const m = plan(new Map(), new Map(Array.from({ length: 40 }, (_, i) => ['r' + i, box(i * 20, 18)])), V);
  assert.equal(m.length, 40);
  assert.ok(Math.max(...m.map(x => x.delay)) <= 400);
});

// the rule itself: outside the maps (which hide labels every frame) an element is shown and hidden
// through showEl(), so it slides
test('nothing is shown or hidden by hand', () => {
  const dir = fileURLToPath(new URL('../web/src/', import.meta.url));
  // labels and layers placed every frame; a chart's tooltip under the pointer; overlays with their own motion
  const own = new Set(['motion.ts', 'domain.ts', 'schematic.ts', 'cityview.ts', 'coach.ts', 'busy.ts']);
  const bad = [];
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.ts') && !own.has(f)))
    fs.readFileSync(path.join(dir, f), 'utf8').split('\n').forEach((l, i) => {
      if (/\.style\.display\s*=[^=]/.test(l) || /\.hidden\s*=[^=]/.test(l) && !/input\.hidden = true/.test(l)) bad.push(`${f}:${i + 1} ${l.trim().slice(0, 90)}`);
    });
  assert.deepEqual(bad, [], 'use showEl() (web/src/motion.ts)');
});

// regression: a session's page slid in with a placeholder, then all its messages slid in again, as
// if it had loaded twice
test('a page that opens stands still until its content is drawn', () => {
  const attrs = new Set(), root = { setAttribute: a => attrs.add(a), removeAttribute: a => attrs.delete(a) };
  const ready = opening(root);
  assert.ok(attrs.has('data-still'));
  ready(); assert.ok(!attrs.has('data-still'));
  attrs.add('data-still'); ready(); // only once: a later redraw changes nothing
  assert.ok(attrs.has('data-still'));
  for (const f of ['chat', 'taskpage']) assert.match(fs.readFileSync(new URL('../web/src/' + f + '.ts', import.meta.url), 'utf8'), /= opening\(this\.root\)/, f);
  // and what is not there yet is not drawn as if it were all there is
  assert.match(fs.readFileSync(new URL('../web/src/conv.ts', import.meta.url), 'utf8'), /if \(this\.loading\) \{ morph\(this\.list, h\('div', \{ class: 'cv-wait'/);
});
