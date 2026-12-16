// The reader's place survives what builds a page anew (web/src/place.ts), and no redraw moves the
// page under a scroll (web/src/util.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const on = {};
globalThis.addEventListener = (t, f) => { (on[t] ??= []).push(f); };
const fire = (t, e = {}) => (on[t] || []).forEach(f => f(e));
class Store { getItem(k) { return Object.hasOwn(this, k) ? this[k] : null; } setItem(k, v) { this[k] = String(v); } removeItem(k) { delete this[k]; } }
globalThis.sessionStorage = new Store(); globalThis.localStorage = new Store();
globalThis.window = globalThis;
globalThis.HTMLTextAreaElement = class {};
globalThis.CSS = { escape: s => s };
globalThis.MutationObserver = class { constructor(f) { this.f = f; } observe() { seers.add(this.f); } disconnect() { seers.delete(this.f); } };
const seers = new Set();
globalThis.document = { visibilityState: 'visible', addEventListener() {}, scrollingElement: null };
globalThis.getComputedStyle = e => ({ overflowY: e.scrolls ? 'auto' : 'visible', position: e.pos || 'static' });
const { heldBy, installScrollHold, anchorsIn } = await import('../web/src/util.ts');
const { Place, readSpot, writeSpot, forgetPlace } = await import('../web/src/place.ts');
installScrollHold();

// a list of rows in a box that scrolls: rows = [key, height, position?][]
function box(rows, view = 400) {
  const sc = { scrolls: true, isConnected: true, clientHeight: view, parentElement: null, attrs: {}, top: 0, rows: [],
    get scrollHeight() { return this.rows.reduce((n, r) => n + r.h, 0); },
    get scrollTop() { return this.top; }, set scrollTop(v) { this.top = Math.max(0, Math.min(v, this.scrollHeight - view)); },
    getBoundingClientRect: () => ({ top: 100, bottom: 100 + view, height: view, width: 300 }),
    querySelectorAll(q) { const k = /"(.*)"/.exec(q)?.[1]; return this.rows.filter(r => k == null || r.key === k); },
    contains(x) { return x === this || this.rows.includes(x); },
    addEventListener() {}, removeEventListener() {},
    setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; } };
  sc.draw = rs => { sc.rows = rs.map(([key, h, pos]) => ({ key, h, pos, parentElement: sc, contains(x) { return x === this; }, getAttribute: () => key,
    getBoundingClientRect() { let y = 100 - sc.top; for (const r of sc.rows) { if (r === this) break; y += r.h; } if (pos === 'sticky') y = Math.max(100, y); return { top: y, bottom: y + h, height: h, width: 300 }; } }));
    sc.scrollTop = sc.top; [...seers].forEach(f => f()); };
  sc.draw(rows);
  return sc;
}
const list = (n, from = 0) => Array.from({ length: n }, (_, i) => ['r' + (i + from), 100]);
const y = (sc, key) => sc.rows.find(r => r.key === key).getBoundingClientRect().top;

// regression: after a reload, Back or a new tab the finished tasks were folded and at the top
test('a page built anew returns to the row that was read, though new rows came above it', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1e12 });
  const a = box(list(30)), p = new Place('t1', a, { state: () => ({ open: ['r12'] }) });
  a.scrollTop = 1230; p.dispose();
  const at = y(a, 'r12');
  const b = box([]), q = new Place('t1', b);
  assert.deepEqual(q.was.s, { open: ['r12'] });
  b.draw(list(3)); q.back();                       // only the start is here yet
  assert.equal(q.coming, true);
  b.draw([['new', 100], ...list(30)]); q.back();
  assert.equal(y(b, 'r12'), at);
  b.draw([['late', 60], ['new', 100], ...list(30)]); // drawn by a panel of its own
  assert.equal(y(b, 'r12'), at);
  t.mock.timers.tick(4000);
  assert.equal(q.coming, false);
  assert.equal('data-still' in b.attrs, false);
  q.dispose();
});

test('the reader goes first: a wheel or a key ends the way back', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1e12 });
  writeSpot('t2', { top: 900, key: 'r9', dy: 0, at: Date.now() });
  const b = box(list(3)), q = new Place('t2', b);
  fire('wheel', { type: 'wheel', target: b });
  b.draw(list(30)); q.back();
  assert.equal(b.scrollTop, 0);
  q.dispose();
});

// regression: the prompt pinned at the top of a conversation stands still at any scroll position
test('a pinned row is never the anchor', () => {
  const a = box([['pin', 80, 'sticky'], ...list(20)]);
  a.scrollTop = 900;
  assert.equal(anchorsIn(a, a, 1)[0].key, 'r8');
});

test('places: following the end is not a place, old ones go, a forgotten one starts at the top', () => {
  writeSpot('e', { top: 500, key: null, dy: 0, end: true, at: Date.now() });
  const p = new Place('e', box(list(20))); assert.equal(p.coming, false); p.dispose();
  writeSpot('side', { top: 5, key: null, dy: 0, at: Date.now() }, true);
  delete sessionStorage['vz-place:side'];
  assert.equal(readSpot('side', true).top, 5, 'a new tab takes the sidebar of the last one');
  assert.equal(readSpot('side', false), null);
  assert.equal(readSpot('side', true, Date.now() + 3600e3), null);
  for (let i = 0; i < 80; i++) writeSpot('n' + i, { top: 1, key: null, dy: 0, at: i });
  assert.ok(Object.keys(sessionStorage).length <= 60);
  writeSpot('home', { top: 5, key: null, dy: 0, at: Date.now() }); forgetPlace('home');
  assert.equal(readSpot('home'), null);
});

// regression: a redraw replaced the row under the finger and stopped the glide
test('redraws wait until the reader’s scroll has come to rest; scrolls by code hold nothing', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 2e12 });
  const root = { contains: x => x === root }; let n = 0;
  fire('scroll', { target: root });
  assert.equal(heldBy(root, () => n++), false);
  fire('touchstart', { touches: [1] }); fire('touchmove'); fire('scroll', { target: root });
  assert.equal(heldBy(root, () => n++), true);
  t.mock.timers.tick(1000);
  assert.equal(n, 0, 'the finger is still down');
  fire('touchend', { touches: [] });
  for (let i = 0; i < 10; i++) { fire('scroll', { target: root }); t.mock.timers.tick(50); }
  assert.equal(n, 0, 'gliding');
  t.mock.timers.tick(200); t.mock.timers.tick(1);
  assert.equal(n, 1);
  assert.equal(heldBy(root, () => n++), false);
});

// regression: a swipe on a header or a short page was the browser's own pull to reload
test('the browser’s pull to reload is off', () => {
  const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /html, body \{[^}]*overscroll-behavior: none/);
});
