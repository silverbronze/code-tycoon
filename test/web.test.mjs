// Pure parts of the web UI, run straight from web/src (TypeScript, no build).
import { test } from 'node:test';
import assert from 'node:assert/strict';
// util.ts listens on the page at load; a no-op stands in for the browser's window
globalThis.addEventListener ??= () => {};
const { money, bytes, dur, ago, tail } = await import('../web/src/util.ts');
const { StreetGrid } = await import('../web/src/city/route.ts');

test('formatters', () => {
  assert.equal(money(0), '$0');
  assert.equal(money(0.0123), '$0.012');
  assert.equal(money(4.5), '$4.50');
  assert.equal(money(250.4), '$250');
  assert.equal(bytes(512), '512 B');
  assert.equal(bytes(2048), '2.0 KB');
  assert.equal(bytes(5 * 1024 ** 3), '5.00 GB');
  assert.equal(dur(59e3), '59s');
  assert.equal(dur(3 * 3600e3 + 5 * 60e3), '3h 5m');
  assert.equal(dur(-5), '0s');
  const now = Date.now();
  assert.equal(ago(null), '—');
  assert.equal(ago(now - 10e3, now), 'just now');
  assert.equal(ago(now - 5 * 60e3, now), '5m ago');
  assert.equal(ago(now - 3 * 86400e3, now), '3d ago');
  assert.equal(tail('a/b/c/d.ts'), 'c/d.ts');
});

// roads and schematic connectors: right angles only, never through a plot
test('StreetGrid routes between two places on open ground, at right angles', () => {
  const places = [{ x0: 0, z0: 0, x1: 4, z1: 4 }, { x0: 12, z0: 8, x1: 16, z1: 12 }, { x0: 6, z0: 0, x1: 10, z1: 6 }];
  const g = new StreetGrid(places);
  const cells = g.route(0, 1, { share: 0.35, turn: 0.6, near: 0.15 });
  assert.ok(cells && cells.length > 1, 'a route exists');
  for (const c of cells) assert.equal(g.owner[c], -1, 'every cell is open ground');
  for (let i = 1; i < cells.length; i++) {
    const [ax, az] = g.center(cells[i - 1]), [bx, bz] = g.center(cells[i]);
    assert.equal(Math.abs(ax - bx) + Math.abs(az - bz), 1, 'neighbouring cells, no diagonal steps');
  }
  const pts = g.corners(cells);
  for (let i = 1; i < pts.length; i++) assert.ok(pts[i][0] === pts[i - 1][0] || pts[i][1] === pts[i - 1][1], 'each leg is straight');
});
