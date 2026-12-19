// Where the voice panel stands: always inside the visible screen, next to the mic
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { panelAt } from '../web/src/voiceplace.ts';

const phone = { left: 0, top: 0, width: 390, height: 844 };

// regression: on a phone the mic sits bottom left in the prompt box, the panel was set by its right edge and opened off the left of the screen
test('a mic at the bottom left opens the panel above it, from its left edge', () => {
  const p = panelAt({ left: 12, right: 56, top: 780, bottom: 824 }, phone);
  assert.equal(p.left, 12);
  assert.equal(p.right, null);
  assert.equal(p.up, true);
  assert.equal(p.bottom, 844 - 780 + 8);
  assert.ok(p.maxWidth <= 390 - 24);
});

test('a mic at the top right opens the panel under it, from its right edge', () => {
  const p = panelAt({ left: 1800, right: 1840, top: 20, bottom: 60 }, { left: 0, top: 0, width: 1900, height: 1000 });
  assert.equal(p.right, 60);
  assert.equal(p.left, null);
  assert.equal(p.up, false);
  assert.equal(p.top, 72);
});

// regression: with the iPhone keyboard up the visible part of the page is smaller than innerHeight and moved down; the panel stood behind the keyboard
test('the visible part of the page, not the layout, sets where it goes', () => {
  const kb = { left: 0, top: 300, width: 390, height: 400 }; // scrolled, keyboard covering the rest
  const p = panelAt({ left: 12, right: 56, top: 640, bottom: 684 }, kb, 1000);
  assert.equal(p.up, true);
  // bottom is counted from the layout's foot (fixed elements), 1000 tall here
  assert.equal(p.bottom, 1000 - 640 + 8);
  assert.ok(p.maxHeight <= 640 - 300 - 8 - 12);
});

test('a mic off the screen still gets a panel on it', () => {
  const p = panelAt({ left: -100, right: -60, top: 400, bottom: 440 }, phone);
  assert.ok(p.left >= 12);
});
