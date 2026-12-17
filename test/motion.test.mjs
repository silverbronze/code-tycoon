// The motion rule: nothing comes or goes at once (web/src/motion.ts, its plan in motionplan.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const { plan, besideOne, edgeOf, dropWay } = await import('../web/src/motionplan.ts');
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

// regression: closing "Read 2 files, ran a command" in a session let its steps fly out sideways over the
// text that came up, with a hole between them. It is a drawer now: its foot and what is under it
// are at the same place in every frame
const drawer = (y, h) => ({ ...box(y, h), fold: 'line' });
const opened = new Map([['top', box(0)], ['line', box(60, 20)], ['in', drawer(80, 300)], ['s1', box(90, 40, 'in')], ['b', box(380)], ['c', box(440)]]);
const closed = new Map([['top', box(0)], ['line', box(60, 20)], ['b', box(80)], ['c', box(140)]]);
test('a fold closes and opens in place, in step with what is under it', () => {
  const m = plan(opened, closed, V);
  assert.deepEqual(m.map(x => [x.id, x.kind, x.delay]), [['in', 'shut', 0], ['b', 'move', 0], ['c', 'move', 0]], 'nothing waits, nothing leaves sideways');
  assert.deepEqual([of(m, 'in').from, of(m, 'in').to], [[80, 380], [80, 80]]);
  assert.equal(80 + of(m, 'b').dy, of(m, 'in').from[1]);
  const o = plan(closed, opened, V);
  assert.deepEqual(o.map(x => [x.id, x.kind, x.delay]), [['in', 'open', 0], ['b', 'move', 0], ['c', 'move', 0]]);
  assert.deepEqual([of(o, 'in').from, of(o, 'in').to], [[80, 80], [80, 380]]);
  assert.equal(380 + of(o, 'b').dy, 80);
});

test('a fold taller than the screen still moves as one with what is under it', () => {
  const tall = new Map([['line', box(60, 20)], ['in', drawer(80, 3000)], ['b', box(3080)]]), shut = new Map([['line', box(60, 20)], ['b', box(80)]]);
  const m = plan(tall, shut, V), o = plan(shut, tall, V);
  assert.deepEqual([of(m, 'in').from[1], 80 + of(m, 'b').dy], [800, 800], 'from the edge of the view, not from far outside it');
  assert.deepEqual([of(o, 'in').to[1], 3080 + of(o, 'b').ty], [800, 800]);
  // the same for a row that opens by itself: what is under it used to jump
  const r = plan(new Map([['a', box(0, 3000)], ['b', box(3000)]]), new Map([['a', { ...box(0), swapped: true }], ['b', box(50)]]), V);
  assert.deepEqual([of(r, 'a').cut, 50 + of(r, 'b').dy], [[2200, 2950], 800]);
});

test('closed from its far end, the list around it stands still and its items come into view', () => {
  const was = new Map([['list', box(-500, 2000)], ['line', box(-300, 20, 'list')], ['in', { ...drawer(-280, 700), up: 'list' }], ['b', box(420, 50, 'list')]]);
  const is = new Map([['list', box(-190, 1300)], ['line', box(10, 20, 'list')], ['b', box(30, 50, 'list')]]);
  const m = plan(was, is, V);
  assert.ok(!of(m, 'list'), 'a moving list would carry the closing copy with it');
  assert.deepEqual([10 + of(m, 'line').dy, 30 + of(m, 'b').dy], [-20, 420]);
  assert.deepEqual([of(m, 'in').from, of(m, 'in').to], [[0, 420], [30, 30]]);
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

// regression: while Claude works, each new step was drawn across the moving "working" line and the
// text beside it. The edges of two neighbours must keep their order in every frame
const col = (y, h, o = {}) => ({ ...box(y, h), flow: 1, ...o });
// where each item shows (top, foot) when its way is done by p
function edges(m, after, p) {
  return [...after].map(([id, b]) => {
    const x = of(m, id), mix = (a, c) => a + (c - a) * p;
    if (!x) return [id, b.y, b.y + b.h];
    if (x.kind === 'open') return [id, Math.max(b.y + mix(x.dy, 0), mix(x.from[0], x.to[0])), Math.min(b.y + b.h + mix(x.dy, 0), mix(x.from[1], x.to[1]))];
    return [id, b.y + mix(x.dy, 0), b.y + b.h + mix(x.dy, 0) - mix(Math.max(0, x.grow), 0)];
  }).filter(([, a, b]) => b - a > 0.5);
}
function apart(before, after) {
  const m = plan(before, after, V);
  for (let p = 0; p <= 1; p += 0.05) { const e = edges(m, after, p); for (let i = 1; i < e.length; i++) assert.ok(e[i][1] >= e[i - 1][2] - 0.5, `${e[i - 1]} over ${e[i]} at ${p.toFixed(2)}`); }
  return m;
}
test('a step that comes above the working line is never drawn over it', () => {
  // the list is shorter than the page: the working line makes room
  apart(new Map([['a', col(0, 50)], ['work', col(50, 30)]]), new Map([['a', col(0, 50)], ['n', col(50, 200)], ['work', col(250, 30)]]));
  // the page follows the last line: the working line stands still, the rest goes up
  const m = apart(new Map([['a', col(600, 150)], ['work', col(750, 30)]]), new Map([['a', col(400, 150)], ['n', col(550, 120)], ['n2', col(670, 80)], ['work', col(750, 30)]]));
  assert.deepEqual([of(m, 'n').kind, of(m, 'work')], ['open', undefined]);
  // a call gets its output while the next one comes
  apart(new Map([['a', col(600, 40)], ['work', col(640, 30)]]), new Map([['a', col(500, 100, { swapped: true })], ['n', col(600, 40)], ['work', col(640, 30)]]));
});
test('what is further than the page away fades in where it stands', () => {
  const m = plan(new Map([['a', col(600, 150)], ['work', col(750, 30)]]), new Map([['a', col(-1400, 150)], ['n', col(-1250, 2000)], ['work', col(750, 30)]]), V);
  assert.deepEqual(m.map(x => [x.id, x.kind, x.dy, x.fade]), [['n', 'open', 0, true]]);
});
test('the last line of a finished task takes the place of the working line', () => {
  const m = plan(new Map([['a', col(0)], ['work', col(50, 30)]]), new Map([['a', col(0)], ['state', col(50, 40)]]), V);
  assert.deepEqual(m.map(x => [x.id, x.kind]), [['state', 'open']], 'the old one is not drawn under it');
});

// regression: everything came in from the left and left to the right, whatever it hung on
test('what comes and goes does so from the side it hangs on', () => {
  const row = plan(new Map([['a', { ...box(0, 30), w: 80 }]]), new Map([['a', { ...box(0, 30), w: 80 }], ['n', { ...box(0, 30), x: 90, w: 80 }]]), V);
  assert.equal(of(row, 'n').beside, true, 'in a row: out of the one before it');
  const list = plan(new Map([['a', box(0)], ['b', box(60)]]), new Map([['a', box(0)], ['n', box(60)]]), V);
  assert.deepEqual([of(list, 'b').beside, of(list, 'n').beside], [false, false], 'in a list: down from the line above, and back up');
  assert.equal(besideOne(box(0), [box(0)]), false, 'one over the other is not a row');
  const F = { left: 0, top: 0, right: 1000, bottom: 800 };
  assert.deepEqual([{ x: 0, y: 100, w: 200, h: 600 }, { x: 800, y: 100, w: 200, h: 600 }, { x: 300, y: 700, w: 400, h: 100 }, { x: 300, y: 5, w: 400, h: 40 }].map(b => edgeOf(b, F)), ['left', 'right', 'bottom', 'top']);
  const by = { top: 700, bottom: 730 };
  assert.deepEqual([dropWay({ top: 400, bottom: 694 }, by, false), dropWay({ top: 736, bottom: 790 }, by, true), dropWay({ top: 0, bottom: 50 }, null, true)], ['bottom', 'top', 'bottom'], 'a menu comes out of its button');
});

// regression: the tabs are redrawn while a page turns, and that measured the whole app: every message
// of the new page slid in again on top of the page (scene open-session in scripts/ui.mjs watches it)
test('each part of the screen moves by itself, and a page that turns moves as one', () => {
  const src = fs.readFileSync(new URL('../web/src/motion.ts', import.meta.url), 'utf8');
  assert.match(src, /const PANE = '#app > \*, body > \*'/);
  assert.match(src, /doc \? el\.closest\(PANE\)/);
  assert.match(src, /still\(\) \|\| riding\(el\) \|\| el\.closest\('\[data-still\]'\)/);
});
