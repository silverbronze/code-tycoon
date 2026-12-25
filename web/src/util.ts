import { moving, scrollerOf, settle } from './motion';
import { onWake } from './wake';
export { scrollerOf };

type Child = Node | string | number | null | undefined | false | Child[];

// The listeners h() added to each element ("onclick,oninput,"), for morph() below.
const ON = new WeakMap<Element, string>();

// morph(el, ...children): put() for panels that redraw on a timer or a live message. Instead of
// replacing everything, it keeps each old element that is unchanged (same HTML, same listeners),
// so hover, focus, an open <select>, typed text and scroll positions survive the refresh.
// Changed elements are swapped whole, never edited in place, because their listeners close over
// the elements built with them (a Send button reads its own answer box). The rule that keeps
// this safe:
// - an element with `data-key` is one self-contained item (a card, a row, a task): its
//   listeners refer only to itself and its own children. Items are matched by key and kept
//   when unchanged, even when their neighbours change.
// - an unkeyed container with no listeners of its own, same tag and attributes, is patched
//   inside (a grid of keyed cards).
// - when anything at one level changes, every unkeyed sibling that has listeners outside a
//   keyed item is rebuilt too, since one of them may refer to the part that changed.
export function morph(el: Element, ...children: Child[]) {
  const fresh: Node[] = [];
  const add = (c: Child) => { if (c == null || c === false) return; if (Array.isArray(c)) c.forEach(add); else fresh.push(c instanceof Node ? c : document.createTextNode(String(c))); };
  children.forEach(add);
  patch(el, fresh);
  return el;
}
// data-turn: a box around keyed items that is no item itself (a turn of a conversation, conv.ts)
const keyOf = (n: Node) => n instanceof Element ? n.getAttribute('data-key') ?? n.getAttribute('data-turn') : null;
// data-side: an element another module put next to a morphed one (the attachment tray in front
// of its prompt box, attach.ts). morph never compares it, removes it or counts it.
const SIDE = '[data-side]';
// A prompt box (promptbox.ts, a contenteditable div) holds its words as children, a textarea held
// them out of its HTML: compared with its words, every redraw replaced the box being typed in.
// Only its own attributes count, not what it holds or whether it is empty.
const PROMPT = '[data-prompt]';
const shut = (p: Element) => { p.replaceChildren(); p.removeAttribute('data-empty'); };
function sig(n: Node) {
  if (!(n instanceof Element)) return n.nodeType + ':' + n.nodeValue;
  let s = n.outerHTML;
  const side = !!n.querySelector(SIDE), prompt = n.matches(PROMPT) || !!n.querySelector(PROMPT);
  if (side || prompt) {
    const c = n.cloneNode(true) as Element;
    c.querySelectorAll(SIDE).forEach(x => x.remove());
    if (c.matches(PROMPT)) shut(c);
    c.querySelectorAll(PROMPT).forEach(shut);
    s = c.outerHTML;
  }
  const walk = (e: Element) => { const o = ON.get(e); if (o) s += '|' + o; for (const c of e.children) walk(c); };
  walk(n);
  return s;
}
// listeners not enclosed in a keyed item (an item's own listeners count as enclosed)
function loose(n: Node): boolean {
  if (!(n instanceof Element)) return false;
  const walk = (e: Element): boolean => { if (e !== n && e.hasAttribute('data-key')) return false; if (ON.has(e)) return true; for (const c of e.children) if (walk(c)) return true; return false; };
  return n.hasAttribute('data-key') ? false : walk(n);
}
function plain(o: Element, n: Element) {
  if (o.tagName !== n.tagName || ON.has(o) || ON.has(n) || o.matches(PROMPT) || o.attributes.length !== n.attributes.length) return false;
  for (const a of n.attributes) if (o.getAttribute(a.name) !== a.value) return false;
  return true;
}
function patch(el: Element, fresh: Node[]) {
  // side elements step out while the children are matched, then go back in front of the node
  // they stood before (if it is still here)
  const side = [...el.children].filter(c => c.matches(SIDE)).map(x => ({ x, at: x.nextSibling }));
  side.forEach(s => s.x.remove());
  patchKids(el, fresh);
  for (const s of side) if (s.at && s.at.parentNode === el) el.insertBefore(s.x, s.at);
}
function patchKids(el: Element, fresh: Node[]) {
  const old = [...el.childNodes];
  const byKey = new Map<string, Node>();
  for (const o of old) { const k = keyOf(o); if (k != null && !byKey.has(k)) byKey.set(k, o); }
  type Step = { n: Node; o?: Node; how: 'keep' | 'patch' | 'new' };
  let changed = old.length !== fresh.length;
  const steps: Step[] = fresh.map((n, i) => {
    const k = keyOf(n);
    let o: Node | undefined;
    if (k != null) { o = byKey.get(k); byKey.delete(k); }
    else if (old[i] && keyOf(old[i]) == null) o = old[i];
    if (o === n) return { n, o, how: 'keep' };
    if (!o || n.isConnected) { changed = true; return { n, how: 'new' }; }
    if (sig(o) === sig(n)) { if (o !== old[i]) changed = true; return { n, o, how: 'keep' }; }
    changed = true;
    // a drawer (data-fold), a turn or a data-box is keyed, but only a box around keyed items: the ones in it are kept too
    if ((k == null || n instanceof Element && n.matches('[data-fold], [data-turn], [data-box]')) && o instanceof Element && n instanceof Element && plain(o, n)) return { n, o, how: 'patch' };
    return { n, how: 'new' };
  });
  if (changed) for (const s of steps) if (s.o && s.o !== s.n && keyOf(s.n) == null && loose(s.o)) { s.how = 'new'; s.o = undefined; }
  if (changed) moving(el); // what comes, goes or shifts slides (motion.ts)
  const next = steps.map(s => {
    if (s.how === 'patch') patch(s.o as Element, [...s.n.childNodes]);
    return s.how === 'new' ? s.n : s.o!;
  });
  next.forEach((n, i) => { if (el.childNodes[i] !== n) el.insertBefore(n, el.childNodes[i] ?? null); });
  while (el.childNodes.length > next.length) el.lastChild!.remove();
}

// Our boxes take prompts and answers, never logins, cards or addresses: without these a phone's
// browser lays its passwords / cards / addresses bar over the keyboard (Chrome, Safari) and
// password managers put their icon in the box (the user, 2026-12-18).
export const NO_FILL = { autocomplete: 'off', 'data-1p-ignore': 'true', 'data-lpignore': 'true', 'data-bwignore': 'true', 'data-form-type': 'other' };
// Chrome on Android ignores autocomplete=off: it lays its key / card / location bar over the keyboard
// for every plain text <input> while the user has anything saved, and holds it back only on
// type=search (the user, 2026-12-18, it was still there). So our text inputs are search fields;
// styles.css takes off the look a search field brings, and Escape no longer empties them.
export function noFill(tag: string, attrs: Record<string, any>): Record<string, any> {
  if (tag !== 'textarea' && tag !== 'input') return attrs;
  if ('autocomplete' in attrs && attrs.autocomplete !== 'off') return attrs; // a field that wants filling (email, a real login)
  attrs = { ...NO_FILL, ...attrs };
  // on touch the strip sits in the keyboard's suggestion bar, which a field asking for no corrections
  // keeps down (keyHints() in prompttext.ts, as for prompt boxes)
  if (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches) attrs = { autocorrect: 'off', spellcheck: 'false', ...attrs };
  if (tag === 'input' && (attrs.type == null || attrs.type === 'text')) {
    const own = attrs.onkeydown;
    attrs = { ...attrs, type: 'search', onkeydown: (e: KeyboardEvent) => { if (e.key === 'Escape') e.preventDefault(); return own?.(e); } };
  }
  return attrs;
}
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, any> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  attrs = noFill(tag, attrs);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') { el.addEventListener(k.slice(2).toLowerCase(), v); ON.set(el, (ON.get(el) || '') + k + ','); }
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  const add = (c: Child) => {
    if (c == null || c === false) return;
    if (Array.isArray(c)) c.forEach(add);
    else el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  };
  children.forEach(add);
  return el;
}

// A click is a press and a release on the same element. Panels that rebuild their DOM on a
// timer or a live message replaced the button between the two, and the browser dropped the
// click (the "have to click twice" bug). heldBy(root, redo) returns true while a press that
// started inside root is still down, and runs redo once after the release (the click has
// fired by then), so a render just returns when it is held.
// A press is held for 2 s at most: a native <select> list can swallow the release. A press in a
// textarea made with a mouse has no limit: it is a drag of its corner (or of a selection), its release always
// comes, and a redraw in the middle replaced the box under the pointer.
// A finger's click comes later than its release: an iPhone sends pointerup, then takes its time to decide it
// was a tap. A redraw in that gap replaced the row, and Safari drops a click whose element has gone: a
// working task (its row changes at every message) didn't open while a finished one beside it did (the
// user, 2026-12-22). So a finger's press lasts until its click, or CLICK_WAIT when none comes: longer
// than deadtap.ts waits before it makes up a lost one.
const CLICK_WAIT = 450;
let pressed: Element | null = null, pressedAt = 0, giveUp = 0, byTouch = false, clickDue = 0;
// a box the user writes in: a textarea, or a prompt box (promptbox.ts)
type Box = HTMLTextAreaElement | HTMLElement;
const writable = (e: unknown): e is Box => e instanceof HTMLTextAreaElement || e instanceof HTMLElement && e.hasAttribute('data-prompt');
const held = new Map<Element, () => void>();
addEventListener('pointerdown', e => { clearTimeout(clickDue); clickDue = 0; pressed = e.target as Element; pressedAt = Date.now(); byTouch = e.pointerType === 'touch'; }, true);
const release = () => {
  if (writable(pressed)) keepSize(pressed);
  pressed = null; clearTimeout(giveUp); clearTimeout(clickDue); clickDue = 0;
  if (!roller) letGo(); // still gliding: still() lets go
};
const letGo = () => {
  if (!held.size) return;
  const fns = [...held.values()]; held.clear();
  setTimeout(() => fns.forEach(f => f()), 0); // after the click event of this release
};
addEventListener('pointerup', e => {
  if (e.pointerType !== 'touch') return release();
  clearTimeout(clickDue); clickDue = window.setTimeout(release, CLICK_WAIT);
}, true);
addEventListener('click', () => { if (byTouch) release(); }, true); // its own handlers run first: letGo() is a timer
addEventListener('pointercancel', release, true);
addEventListener('blur', release);
// back from another tab (wake.ts): a press, a finger or a glide from before is over
onWake(() => { finger = false; roller = null; release(); });
// The arrow of everything that opens: it points where a press takes you. Down: more comes out under
// it; up: it folds up again (or a menu that opens upwards); right: another page. It is drawn anew
// with its row and turns by itself (motion.ts). Never write ▸ or ▾ (test/look.test.mjs).
export type Dir = 'down' | 'up' | 'right';
export const arrow = (dir: Dir | boolean, cls = '') => {
  const s = h('span', { class: `vz-arrow ${typeof dir === 'string' ? dir : dir ? 'up' : 'down'}${cls && ' ' + cls}`, 'aria-hidden': 'true' });
  s.innerHTML = '<svg viewBox="0 0 16 16" width="12" height="12"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  return s;
};

// A placeholder while content is on its way: shimmering grey lines shaped like text, never a
// "Loading…" word (styles.css .vz-skel). The lines differ in width so it reads as a paragraph.
export function skeleton(lines = 3, label = 'Loading') {
  const w = [92, 78, 85, 60, 70];
  return h('div', { class: 'vz-skel', role: 'status', 'aria-label': label, 'aria-busy': 'true' },
    ...Array.from({ length: lines }, (_, i) => h('i', { style: { width: (i === lines - 1 && lines > 1 ? 45 : w[i % w.length]) + '%' } })));
}

// The reader's own scroll (wheel, finger and the glide after it, keys, the scrollbar). A redraw in the
// middle replaced the row under the finger and corrected the position: the glide stopped dead or
// the page jumped. heldBy() holds redraws until it has come to rest. Scrolls made by code don't count.
const REST = 160, ROLL_MAX = 8000;
let moved = 0, rolled = 0, rollStart = 0, finger = false, rest = 0;
let roller: Node | null = null;
const rolling = (root: Element) => !!roller && (roller.contains(root) || root.contains(roller));
const still = () => {
  clearTimeout(rest);
  rest = window.setTimeout(() => {
    if (finger && Date.now() - rollStart < ROLL_MAX) return still(); // resting on the glass, not let go yet
    roller = null;
    letGo(); // each one asks heldBy() again, so a press still down holds it as before
  }, REST);
};
export function installScrollHold() {
  const hint = () => { moved = Date.now(); };
  const o = { capture: true, passive: true };
  for (const t of ['wheel', 'touchmove', 'keydown', 'pointerdown']) addEventListener(t, hint, o);
  addEventListener('touchstart', () => { finger = true; }, o);
  for (const t of ['touchend', 'touchcancel']) addEventListener(t, e => { finger = (e as TouchEvent).touches.length > 0; if (roller) moved = Date.now(); }, o);
  addEventListener('scroll', e => {
    const now = Date.now();
    if (now - moved > 250 && !(roller && now - rolled < REST)) return;
    if (!roller) rollStart = now;
    if (now - rollStart > ROLL_MAX) { if (!finger && now - moved > 250) return; rollStart = now; } // something else keeps it moving
    rolled = now; roller = e.target as Node; still();
  }, o);
}

export function heldBy(root: Element, redo: () => void) {
  if (rolling(root)) { held.set(root, redo); return true; }
  if (!pressed || !root.contains(pressed)) return false;
  // a finger drags no corner, and an iPhone often loses the release of a tap in a prompt box (the
  // keyboard comes up): without the 2 s limit the phone's home never redrew again, frozen
  const drag = writable(pressed) && !byTouch;
  const left = 2000 - (Date.now() - pressedAt);
  if (left <= 0 && !drag) return false;
  if (!held.size && !drag) giveUp = window.setTimeout(release, left);
  held.set(root, redo);
  return true;
}

// A textarea that grows with its text up to its CSS max-height, then scrolls.
// Returns a fit() to call after setting .value from code.
// Measuring collapses the box to height:auto for a moment; near the bottom of a scrolled page
// that shortened the page, the browser clamped the scroll position, and the screen jumped on
// every key typed. The scroll positions of its ancestors are put back after measuring.
// A box whose corner was dragged keeps that height instead, also when a redraw replaces it by a
// new box with the same data-k.
const FITS = new WeakMap<Box, () => void>();
const fitted = new WeakMap<Box, string>(); // the height fit() gave it
const sizedEl = new WeakMap<Box, number>(), sizedKey = new Map<string, number>();
export function keepSize(ta: Box) {
  if (!FITS.has(ta) || !ta.style.height || ta.style.height === fitted.get(ta)) return;
  const px = parseFloat(ta.style.height), k = ta.getAttribute('data-k');
  if (!(px > 0)) return;
  if (k) sizedKey.set(k, px); else sizedEl.set(ta, px);
  FITS.get(ta)!();
}
export function autoGrow(ta: Box) {
  const fit = () => {
    if (!ta.isConnected) return;
    const cs = getComputedStyle(ta);
    const max = parseFloat(cs.maxHeight) || Infinity;
    const k = ta.getAttribute('data-k'), own = k ? sizedKey.get(k) : sizedEl.get(ta);
    if (own) {
      ta.style.height = Math.min(own, max) + 'px'; ta.style.overflowY = 'auto';
      fitted.set(ta, ta.style.height);
      return;
    }
    // a prompt box (a div) grows with its words by itself, up to its max-height, then scrolls
    if (!(ta instanceof HTMLTextAreaElement)) { ta.style.height = ''; fitted.set(ta, ''); ta.style.overflowY = 'auto'; return; }
    const edge = cs.boxSizing === 'border-box' ? parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth) : -(parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom));
    const saved: [Element, number][] = [];
    for (let p = ta.parentElement; p; p = p.parentElement) if (p.scrollTop) saved.push([p, p.scrollTop]);
    ta.style.height = 'auto';
    const want = ta.scrollHeight + edge;
    ta.style.height = Math.min(want, max) + 'px';
    fitted.set(ta, ta.style.height);
    ta.style.overflowY = want > max ? 'auto' : 'hidden';
    for (const [p, top] of saved) if (p.scrollTop !== top) p.scrollTop = top;
  };
  FITS.set(ta, fit);
  ta.addEventListener('input', fit);
  ta.addEventListener('focus', fit);
  requestAnimationFrame(fit);
  return fit;
}
// Fit every autoGrow() box under root now: a box a re-render just put on the page is one row
// high until its first frame, and that frame's growth pushed everything below it down.
export function refit(root: Element) {
  for (const ta of root.querySelectorAll<Box>('textarea, [data-prompt]')) FITS.get(ta)?.();
}

// keepPlace(root, redraw): run a redraw of root and keep what the user is looking at where it
// was on screen. A refresh that grows or shrinks something above (a new to-do item, a reply,
// a longer line) moved the box being typed in, and the browser's own scroll anchoring lost its
// anchor whenever that item was replaced. The anchor is the focused box if it is on screen,
// else the first items on screen, innermost first (the line being read, not the long row it is in,
// whose top is far above); an item a redraw replaced is found again by its data-key
// (or data-k), and when one is gone (a to-do item just OK'd) the next one holds the place.
// The items of root on screen in the box sc, the best to hold on to first. What scrolls in a box
// of its own inside root doesn't count: it moves by itself.
export function anchorsIn(root: Element, sc: Element, max = 6): Element[] {
  const vr = viewOf(sc), leaf: Element[] = [], around: Element[] = [];
  let skip: Element | null = null;
  for (const el of root.querySelectorAll('[data-key]')) {
    if (skip?.contains(el)) continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || r.bottom <= vr.top) continue;
    const own = el.parentElement ? scrollerOf(el.parentElement) : sc;
    if (own !== sc && root.contains(own) && own !== root) { skip = own; continue; }
    if (r.top >= vr.bottom) break;
    if (/sticky|fixed/.test(getComputedStyle(el).position)) continue; // pinned: it stands still whatever the page does
    // an item that holds another one on screen comes after it
    while (leaf.length && leaf[leaf.length - 1].contains(el)) around.unshift(leaf.pop()!);
    leaf.push(el);
    if (leaf.length > max) break; // one more than asked: the last one may still hold others
  }
  return [...leaf, ...around].slice(0, max);
}
const viewOf = (sc: Element) => sc === document.scrollingElement || sc === document.documentElement ? { top: 0, bottom: innerHeight } : sc.getBoundingClientRect();

// keepPlace for what is drawn around a list: at the very top of the page nothing is held, so the
// page opens with its header on screen
export const keepBelow = (root: Element, redraw: () => void) => { if (scrollerOf(root).scrollTop > 0) keepPlace(root, redraw); else redraw(); };

export function keepPlace<T>(root: Element, redraw: () => T): T {
  settle(root);
  const sc = scrollerOf(root);
  const vr = viewOf(sc);
  const marks: { find: () => Element | null; top: number }[] = [];
  const mark = (el: Element, attr: string | null) => {
    const r = el.getBoundingClientRect();
    if (r.bottom <= vr.top || r.top >= vr.bottom || (!r.width && !r.height)) return false;
    const v = attr ? el.getAttribute(attr) : null;
    const sel = v != null ? `[${attr}="${CSS.escape(v)}"]` : null;
    marks.push({ find: () => { if (el.isConnected) return el; const l = sel ? root.querySelectorAll(sel) : []; return l.length === 1 ? l[0] : null; }, top: r.top });
    return true;
  };
  const a = document.activeElement;
  if (a && a !== document.body && root.contains(a)) mark(a, a.hasAttribute('data-k') ? 'data-k' : null);
  for (const el of anchorsIn(root, sc)) mark(el, 'data-key');
  const out = redraw();
  for (const m of marks) {
    const el = m.find(); if (!el) continue;
    const d = el.getBoundingClientRect().top - m.top;
    if (Math.abs(d) >= 1) sc.scrollTop += d;
    break;
  }
  return out;
}

// append children, skipping null/false (native append rejects them)
export function put(el: Element, ...children: Child[]) {
  const add = (c: Child) => { if (c == null || c === false) return; if (Array.isArray(c)) c.forEach(add); else el.appendChild(c instanceof Node ? c : document.createTextNode(String(c))); };
  children.forEach(add);
  return el;
}

export { ago, dur } from './when';
export function clock(ts: number) {
  const d = new Date(ts);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
export function shortTime(ts: number) {
  const d = new Date(ts), now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}
export function bytes(n: number) {
  if (n < 1024) return n + ' B';
  if (n < 1024 ** 2) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1024 ** 3) return (n / 1024 ** 2).toFixed(1) + ' MB';
  return (n / 1024 ** 3).toFixed(2) + ' GB';
}
export function tail(p: string, n = 2) { return p.split('/').slice(-n).join('/'); }
export function money(n: number) { return n >= 100 ? '$' + Math.round(n) : n >= 1 ? '$' + n.toFixed(2) : n > 0 ? '$' + n.toFixed(3) : '$0'; }

// setInterval that rests while the page is hidden (a phone in a pocket, a background tab) and
// runs once as soon as it is shown again, if a tick was missed. Returns the stop function.
export function every(ms: number, fn: () => void) {
  let last = Date.now();
  const tick = () => { if (document.visibilityState === 'visible') { last = Date.now(); fn(); } };
  const t = window.setInterval(tick, ms);
  const vis = () => { if (document.visibilityState === 'visible' && Date.now() - last >= ms) tick(); };
  document.addEventListener('visibilitychange', vis);
  return () => { clearInterval(t); document.removeEventListener('visibilitychange', vis); };
}
