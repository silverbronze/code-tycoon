// The permissions menu on the prompt boxes, on a stand-in DOM with just what it touches.
import { test } from 'node:test';
import assert from 'node:assert/strict';

class El {
  constructor(tag) { this.tag = tag; this.kids = []; this.attrs = {}; this.on = {}; this.style = {}; this.className = ''; this.parent = null; }
  setAttribute(k, v) { this.attrs[k] = v; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(t, f) { (this.on[t] ??= []).push(f); }
  appendChild(c) { c.parent = this; this.kids.push(c); return c; }
  remove() { if (this.parent) this.parent.kids = this.parent.kids.filter(c => c !== this); this.parent = null; }
  contains(x) { for (; x; x = x.parent) if (x === this) return true; return false; }
  closest(sel) {
    const at = /^\[([\w-]+)(?:="?([^"\]]*)"?)?\]$/.exec(sel); // [data-key], [aria-haspopup="menu"]
    for (let x = this; x; x = x.parent) if (at ? at[1] in x.attrs && (at[2] == null || x.attrs[at[1]] === at[2]) : x.className.split(' ').includes(sel.slice(1))) return x;
    return null;
  }
  get isConnected() { return document.body.contains(this); }
  getBoundingClientRect() { return { left: 0, top: 0, bottom: 20, width: 100, height: 20 }; }
  focus() {}
}
const win = {};
Object.assign(globalThis, {
  Node: El, innerWidth: 1000, innerHeight: 800,
  addEventListener: (t, f) => { (win[t] ??= new Set()).add(f); },
  removeEventListener: (t, f) => { win[t]?.delete(f); },
  document: { body: new El('body'), createElement: t => new El(t), createTextNode: () => new El('#text') },
});
const { permSwitch } = await import('../web/src/permswitch.ts');

const menus = () => document.body.kids.filter(k => k.className === 'perm-menu').length;
// what a mouse click is: a press seen by the window first, then the click on the element
const click = el => {
  for (const f of [...(win.pointerdown ?? [])]) f({ target: el });
  for (const f of el.on.click ?? []) f({ target: el, preventDefault() {} });
};
const card = key => { const c = new El('div'); c.setAttribute('data-key', key); return document.body.appendChild(c); };

// regression: the press closed the menu and the click of the same press opened it again
test('a click on the permissions button closes its open menu', () => {
  const b = card('a').appendChild(permSwitch('full', () => {}));
  click(b); assert.equal(menus(), 1);
  click(b); assert.equal(menus(), 0);
  click(b); assert.equal(menus(), 1);
  click(document.body); assert.equal(menus(), 0, 'a click elsewhere closes it too');
});

test('the button still closes the menu after a redraw replaced it', () => {
  const c = card('t1'), b = c.appendChild(permSwitch('full', () => {}));
  click(b);
  b.remove();
  click(c.appendChild(permSwitch('full', () => {})));
  assert.equal(menus(), 0);
});

test('another box\'s button moves the menu there', () => {
  const a = card('x').appendChild(permSwitch('full', () => {})), b = card('y').appendChild(permSwitch('full', () => {}));
  click(a); click(b); assert.equal(menus(), 1);
  click(b); assert.equal(menus(), 0);
});

// regression: the new-task boxes' menu ended in a "For the tasks you add here." line
test('a menu without a scope has no line under the modes', () => {
  const lines = o => {
    const b = card('s').appendChild(permSwitch('full', () => {}, o));
    click(b);
    const n = document.body.kids.find(k => k.className === 'perm-menu').kids.filter(k => k.tag === 'p').length;
    click(b);
    return n;
  };
  assert.equal(lines({ local: true }), 0);
  assert.equal(lines({ scope: 'for this task' }), 1);
});
