// A prompt box keeps the height its corner was dragged to (util.ts autoGrow/keepSize).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const on = {};
globalThis.addEventListener = (t, f) => { (on[t] ??= []).push(f); };
globalThis.requestAnimationFrame = f => f();
globalThis.getComputedStyle = () => ({ maxHeight: '360px', boxSizing: 'border-box', borderTopWidth: '1px', borderBottomWidth: '1px' });
globalThis.HTMLTextAreaElement = class {
  isConnected = true; parentElement = null; style = {}; scrollHeight = 46;
  constructor(k) { this.k = k; }
  getAttribute() { return this.k; }
  addEventListener() {}
};
const { autoGrow, heldBy } = await import('../web/src/util.ts');
const fire = (t, target) => on[t].forEach(f => f({ target }));
const root = { contains: () => true };

// regression: a redraw put a dragged box back to the height of its text
test('a dragged box keeps its height, also in the box that replaces it', () => {
  const a = new HTMLTextAreaElement('ship:p:check'), fit = autoGrow(a);
  assert.equal(a.style.height, '48px');
  fire('pointerdown', a); a.style.height = '200px'; fire('pointerup', a);
  fit();
  assert.equal(a.style.height, '200px');
  const b = new HTMLTextAreaElement('ship:p:check'); autoGrow(b);
  assert.equal(b.style.height, '200px');
  const other = new HTMLTextAreaElement('ship:p:ship'); autoGrow(other);
  assert.equal(other.style.height, '48px');
});

test('a plain click leaves the box growing with its text', () => {
  const a = new HTMLTextAreaElement('x'), fit = autoGrow(a);
  fire('pointerdown', a); fire('pointerup', a);
  a.scrollHeight = 98; fit();
  assert.equal(a.style.height, '100px');
});

// regression: a redraw 2 s into a drag replaced the box under the pointer
test('a drag in a textarea holds redraws until it is released', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  globalThis.window = globalThis;
  const a = new HTMLTextAreaElement('y'); let redrawn = 0;
  fire('pointerdown', a); t.mock.timers.tick(5000);
  assert.equal(heldBy(root, () => redrawn++), true);
  t.mock.timers.tick(5000);
  assert.equal(redrawn, 0);
  fire('pointerup', a); t.mock.timers.tick(1);
  assert.equal(redrawn, 1);
});

// regression: flex: 1 in the Ship? card's column ignored the box's height, so its corner did nothing
test('the ship recipe boxes are sized by their own height', () => {
  const css = readFileSync(new URL('../web/src/board.css', import.meta.url), 'utf8');
  assert.match(css, /\.bd-recipe > \.bd-ans \{ flex: none; \}/);
});
