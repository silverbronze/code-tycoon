// Analytics charts (web/src/charts.ts): SVG bars, day ticks, shares that add up, short numbers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { barsSvg, dayTicks, tickPos, shares, compact, mins } = await import('../web/src/charts.ts');

test('bars scale to the largest value; zero draws nothing; alarm bars are marked; hovers say the value', () => {
  const svg = barsSvg({ values: [0, 5, 10], labels: ['a', 'b', 'c<'], h: 104, tip: v => v + ' x', alarm: v => v === 10 });
  const heights = [...svg.matchAll(/class="ch-bar[^"]*"[^>]*height="([\d.]+)"/g)].map(m => Number(m[1]));
  assert.deepEqual(heights, [0, 50, 100]);
  assert.equal((svg.match(/ch-bar alarm/g) || []).length, 1);
  assert.match(svg, /<title>b: 5 x<\/title>/);
  assert.match(svg, /c&lt;: 10 x/, 'labels are escaped');
  assert.doesNotMatch(barsSvg({ values: [0, 0], labels: ['a', 'b'] }), /NaN/);
});

test('day ticks: every 7th day counted back from today, centred under their bars', () => {
  const days = ['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07'];
  const t = dayTicks(days);
  assert.equal(t.at(-1), 'Dec 7');
  assert.equal(t[1], 'Nov 30');
  assert.equal(t[2], null, 'no month-start label crowding its neighbour');
  assert.deepEqual(tickPos(['a', null, null, 'b']), [{ text: 'a', left: 12.5 }, { text: 'b', left: 87.5 }]);
});

test('shares add up to 100, and all zeros stay zero', () => {
  assert.equal(shares([1, 1, 1]).reduce((a, b) => a + b, 0), 100);
  assert.deepEqual(shares([966, 27, 7]), [96, 3, 1], 'largest remainders get the leftover points');
  assert.deepEqual(shares([0, 0]), [0, 0]);
});

test('compact numbers and minutes', () => {
  assert.equal(compact(950), '950');
  assert.equal(compact(1500), '1.5k');
  assert.equal(compact(39_577_410), '39.6M');
  assert.equal(compact(8_570_899_583), '8.6B');
  assert.equal(mins(17.6), '18 min');
  assert.equal(mins(86), '1.4 h');
  assert.equal(mins(null), '–');
});
