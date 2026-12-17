// The motion rule: nothing appears on the screen or leaves it at once. What is new slides in, what
// is gone slides out, and what that pushed around slides to its new place. It is kept here, in one
// place, so a new panel gets it without doing anything:
// - lists and panels drawn with morph() (util.ts): every item that comes, goes, moves or changes
//   height. morph() calls moving() before it touches the page; the rest happens in a microtask,
//   after the whole redraw (and keepPlace's scroll correction), before the browser paints.
// - a conversation that is being written (data-flow on its list): its items move as one column, so
//   nothing that comes is drawn over the line under it (flows() in motionplan.ts).
// - popups, menus and dialogs put straight on <body>: watched by installMotion().
// - something switched by style.display or hidden: use showEl(), never style.display by hand
//   (test/motion.test.mjs checks). Other one-off changes: slideIn(), swap().
// - page to page: turnPage().
// Only the Web Animations API is used: it leaves classes and attributes alone, which morph()
// compares. Layout is final at once (only transforms, opacity and clip-path move), so scroll
// positions and measuring code never see a half-way state. What leaves is a copy, drawn over the
// page until it is gone; the real element goes at once, so nothing waits for an animation.
// "Reduce motion" in the system settings turns all of it off.
import { plan, OUT_MS, MOVE_MS, IN_MS, type Box, type View } from './motionplan';
// (no util.ts import: util.ts imports this, and node tests load modules that use it)

// The element that scrolls el: el itself, an ancestor, or the page.
export function scrollerOf(el: Element): Element {
  for (let p: Element | null = el; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return document.scrollingElement || document.documentElement;
}

const EASE = 'cubic-bezier(.22, .8, .3, 1)', LEAVE = 'cubic-bezier(.5, 0, .75, .4)';
const SIDE = '[data-side]';
const MAX = 800; // boxes: past this, measuring costs more than it gives
const still = () => typeof document === 'undefined' || document.visibilityState !== 'visible' || matchMedia('(prefers-reduced-motion: reduce)').matches;

// scroll positions, remembered as they happen: an element off the page has none, and its copy
// would leave scrolled to the top
const tops = new WeakMap<Element, number>();
const ours = new WeakSet<Node>(); // copies this module put on the page

// at: how far its slide-in had come; wait: how long its move still held back for what was leaving
// par: what it was in (an element taken off the page no longer knows)
type Unit = Box & { el: HTMLElement; par: HTMLElement | null; at: number | null; wait?: number };
type Batch = { root: Element; around: Set<Element>; units: Map<string, Unit> };
const running = new Map<Element, { kind: 'in' | 'move'; anim: Animation }>();
const lists = new Set<Element>(); // every element morph() has drawn into
// copies of what is leaving: when it comes back before its copy is gone, there would be two of it
const copies = new Map<string | Element, HTMLElement>();
const copyKey = (el: Element) => el.getAttribute('data-key') ?? el;
const back = (el: Element) => { const k = copyKey(el); copies.get(k)?.remove(); copies.delete(k); };
let batches: Batch[] = [];

function run(el: HTMLElement, kind: 'in' | 'move', frames: Keyframe[], o: KeyframeAnimationOptions, at: number | null = null) {
  running.get(el)?.anim.cancel();
  const anim = el.animate(frames, { easing: EASE, fill: 'backwards', ...o });
  if (at != null) anim.currentTime = at;
  const r = { kind, anim };
  running.set(el, r);
  const end = () => { if (running.get(el) === r) running.delete(el); };
  anim.onfinish = end; anim.oncancel = end;
}
export const slideIn = (el: HTMLElement, delay = 0, at: number | null = null) => {
  back(el);
  if (!still()) run(el, 'in', [{ opacity: 0, transform: 'translateX(-28px)' }, { opacity: 1, transform: 'none' }], { duration: IN_MS, delay }, at);
};

// The city's floating panels are laid out from each other's boxes (frame() in cityview.ts): a
// transform would be measured half-way, so those are uncovered in place instead.
const placed = (el: Element) => !!el.closest('.cityview');
const uncover = (el: HTMLElement) => run(el, 'in', [{ opacity: 0, clipPath: 'inset(-40px 100% -40px -40px)' }, { opacity: 1, clipPath: 'inset(-40px)' }], { duration: IN_MS });

// ------------------------------------------------------------------ lists and panels
const nums = new WeakMap<Element, number>();
let lastNum = 0;
const numOf = (el: Element) => { let n = nums.get(el); if (!n) nums.set(el, n = ++lastNum); return n; };

// The boxes under root: every item with a data-key, every direct child of a list, and what stands
// around it (`around`: the boxes it is in, whose other children get pushed too). An item a
// redraw replaced is the same box if it has the same key (or, without one, the same place and class).
function measure(root: Element, around: Set<Element>): Map<string, Unit> | null {
  const els = new Set<Element>(root.querySelectorAll('[data-key]'));
  for (const l of lists) { if (!l.isConnected) lists.delete(l); else if (root.contains(l)) for (const c of l.children) els.add(c); }
  for (const a of around) if (a.isConnected) for (const c of a.children) els.add(c);
  if (els.size > MAX) return null;
  const order = [...els].sort((a, b) => a.compareDocumentPosition(b) & 4 ? -1 : 1);
  const ids = new Map<Element, string>(), units = new Map<string, Unit>();
  for (const el of order) {
    if (!(el instanceof HTMLElement) || el.matches(SIDE)) continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const key = el.getAttribute('data-key');
    const base = key != null ? 'k:' + key : `${numOf(el.parentElement!)}:${el.tagName}.${el.classList[0] || ''}`;
    let id = base;
    for (let n = 2; units.has(id); n++) id = base + '#' + n;
    let up: string | null = null;
    for (let p = el.parentElement; p && p !== root; p = p.parentElement) { const u = ids.get(p); if (u) { up = u; break; } }
    ids.set(el, id);
    const a = running.get(el);
    // half uncovered: as tall as what shows of it
    const cut = a?.kind === 'move' ? parseFloat(/^inset\(\S+ \S+ (-?[\d.]+)px/.exec(getComputedStyle(el).clipPath)?.[1] || '0') : 0;
    const fold = el.getAttribute('data-fold');
    const flow = el.parentElement!.hasAttribute('data-flow') ? { flow: numOf(el.parentElement!), pin: getComputedStyle(el).position === 'sticky', part: cut > 1 } : {};
    units.set(id, { el, par: el.parentElement, ...(fold != null ? { fold: 'k:' + fold } : {}), ...flow, up, x: r.left, y: r.top, w: r.width, h: r.height - Math.max(0, cut), at: a?.kind === 'in' ? Number(a.anim.currentTime) || 0 : null,
      wait: a?.kind === 'move' ? Math.max(0, (a.anim.effect?.getTiming().delay || 0) - (Number(a.anim.currentTime) || 0)) : 0 });
  }
  return units;
}

// The page under el is about to change. Takes down where everything stands now (mid-slide
// included) and plays the difference once the redraw is over. Any number of calls in one redraw
// is one move.
export function moving(el: Element, list = true) {
  if (list) lists.add(el);
  if (!el.isConnected || still() || el.closest('[data-still]')) return;
  if (batches.some(b => b.root.contains(el))) return;
  const sc = scrollerOf(el), doc = sc === document.documentElement || sc === document.body;
  const root = doc ? el.closest('body > *') || el : sc;
  // over the city the panels are placed by code that measures them: only what is inside one moves
  const around = new Set<Element>();
  if (!placed(el)) for (let p = el.parentElement; p && root.contains(p); p = p.parentElement) around.add(p);
  const units = measure(root, around);
  if (!units) return;
  // layout is measured without the slides still going on; they go on from where they were
  for (const [e, r] of running) if (root.contains(e)) { running.delete(e); r.anim.cancel(); }
  if (!batches.length) queueMicrotask(play);
  batches.push({ root, around, units });
}
// for code that measures the page itself (keepPlace): a slide going on would mislead it
export const settle = (el: Element) => { if (running.size) moving(el, false); };

function play() {
  const now = batches; batches = [];
  for (const { root, around, units } of now) {
    if (!root.isConnected) continue;
    const after = measure(root, around);
    if (!after) continue;
    for (const [id, u] of after) { const o = units.get(id); u.swapped = !!o && o.el !== u.el; }
    const s = root.getBoundingClientRect(), v = { top: Math.max(0, s.top), bottom: Math.min(innerHeight, s.bottom), left: Math.max(0, s.left), right: Math.min(innerWidth, s.right) };
    const fresh = new Set<string>();
    for (const m of plan(units, after, v)) {
      const was = units.get(m.id), is = after.get(m.id);
      if (m.kind === 'in') { fresh.add(m.id); slideIn(is!.el, m.delay); }
      else if (m.kind === 'out') leave(was!, root, v, units, after);
      else if (m.kind === 'shut') shut(m.from, m.to, was!, root, v, units, after);
      else if (m.kind !== 'move') {
        const b = is!; back(b.el);
        const clip = (e: [number, number], dy: number) => `inset(${e[0] - b.y - dy}px -20px ${b.y + dy + b.h - e[1]}px)`;
        run(b.el, 'move', [{ transform: `translate(0, ${m.dy}px)`, clipPath: clip(m.from, m.dy), ...(m.fade ? { opacity: 0 } : {}) }, { transform: 'none', clipPath: clip(m.to, 0), ...(m.fade ? { opacity: 1 } : {}) }], { duration: MOVE_MS });
      }
      else {
        const from = `translate(${m.dx}px, ${m.dy}px)`, pad = '-20px -20px ', grows = m.grow > 0;
        if (m.grow) back(is!.el);
        run(is!.el, 'move', grows ? [{ transform: from, clipPath: `inset(${pad}${m.cut?.[0] ?? m.grow}px)` }, { transform: 'none', clipPath: `inset(${pad}${m.cut?.[1] ?? 0}px)` }]
          : [{ transform: from }, { transform: m.ty ? `translate(0, ${m.ty}px)` : 'none' }], { duration: MOVE_MS, delay: Math.max(m.delay, was!.wait || 0) });
        // folded up: its old self closes down to the new one's size, and only then the new one shows
        // (a fade from one to the other drew their last lines over each other)
        if (m.grow < 0 && was!.el !== is!.el && !was!.el.isConnected) {
          leave(was!, root, v, units, after, is!, m.cut);
          is!.el.animate([{ opacity: 0 }, { opacity: 0 }], { duration: MOVE_MS });
        }
      }
    }
    for (const [id, u] of units) if (u.at != null && !fresh.has(id) && after.has(id)) slideIn(after.get(id)!.el, 0, u.at);
  }
}

// A drawer closes: a copy of it stands still while its edges meet under its line, and what was
// under it comes up with the edge. The copy hangs in the list itself, so a pinned prompt covers it.
function shut(from: [number, number], to: [number, number], u: Unit, root: Element, v: View, units: Map<string, Unit>, after: Map<string, Unit>) {
  const { el, layer } = ghost(u, root, v, units, after, u.par?.isConnected ? u.par : root);
  const clip = (e: [number, number]) => `inset(${e[0] - u.y}px -20px ${u.y + u.h - e[1]}px)`;
  const a = el.animate([{ clipPath: clip(from) }, { clipPath: clip(to) }], { duration: MOVE_MS, easing: EASE, fill: 'forwards' });
  a.onfinish = a.oncancel = () => gone(u.el, layer);
}

// A copy of what left, where it stood, sliding out to the right. It hangs under copies of the
// elements it was in (display: contents), so the styles that depend on them still hold, and inside
// the box that scrolled it, so a pinned header stays on top of it.
function leave(u: Unit, root: Element, v: View, units: Map<string, Unit>, after: Map<string, Unit>, into?: Unit, cut?: [number, number]) {
  const { el, layer } = ghost(u, root, v, units, after, into && u.par?.isConnected ? u.par : root);
  const a = into
    ? el.animate([{ clipPath: `inset(0 0 ${cut?.[0] ?? 0}px 0)`, transform: 'none' }, { clipPath: `inset(0 0 ${cut?.[1] ?? Math.max(0, u.h - into.h)}px 0)`, transform: `translate(${into.x - u.x}px, ${into.y - u.y}px)` }], { duration: MOVE_MS, easing: EASE, fill: 'forwards' })
    : el.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateX(56px)' }], { duration: OUT_MS, easing: LEAVE, fill: 'forwards' });
  a.onfinish = a.oncancel = () => gone(u.el, layer);
}
const gone = (el: Element, layer: HTMLElement) => { layer.remove(); const k = copyKey(el); if (copies.get(k) === layer) copies.delete(k); };
function ghost(u: Unit, root: Element, v: View, units: Map<string, Unit>, after: Map<string, Unit>, host: Element) {
  back(u.el);
  const el = copy(u.el);
  Object.assign(el.style, { position: 'absolute', margin: '0', width: u.w + 'px', height: u.h + 'px', boxSizing: 'border-box', maxWidth: 'none', display: el.style.display === 'none' ? '' : el.style.display });
  let top: HTMLElement = el;
  for (let p = u.par; p && p !== root && p !== host; ) {
    const c = p.cloneNode(false) as HTMLElement;
    bare(c); c.style.setProperty('display', 'contents', 'important');
    c.append(top); top = c;
    // that parent was replaced too: go on from the one in its place
    const id = p.parentElement ? null : [...units].find(([, x]) => x.el === p)?.[0];
    p = p.parentElement || (id && after.get(id)?.el.parentElement) || null;
  }
  const layer = document.createElement('div');
  layer.setAttribute('data-side', ''); layer.setAttribute('aria-hidden', 'true'); layer.inert = true;
  layer.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;margin:0;padding:0;border:0;pointer-events:none;';
  layer.append(top);
  ours.add(layer); copies.set(copyKey(u.el), layer);
  if (host === root) root.append(layer); else host.prepend(layer);
  const o = layer.getBoundingClientRect(), x0 = v.left - o.left, x1 = v.right - o.left, y0 = v.top - o.top, y1 = v.bottom - o.top;
  layer.style.clipPath = `polygon(${x0}px ${y0}px, ${x1}px ${y0}px, ${x1}px ${y1}px, ${x0}px ${y1}px)`;
  el.style.left = u.x - o.left + 'px'; el.style.top = u.y - o.top + 'px';
  rescroll(u.el, el);
  return { el, layer };
}

const bare = (el: Element) => { for (const a of ['id', 'data-key', 'data-k', 'data-conv']) el.removeAttribute(a); };
function copy(el: HTMLElement) {
  const c = el.cloneNode(true) as HTMLElement;
  bare(c); c.querySelectorAll('[data-key], [data-k], [data-conv]').forEach(bare);
  const from = el.querySelectorAll<HTMLInputElement>('textarea, input, select'), to = c.querySelectorAll<HTMLInputElement>('textarea, input, select');
  from.forEach((f, i) => { if (to[i] && f.type !== 'file') to[i].value = f.value; });
  return c;
}
function rescroll(from: Element, to: Element) {
  const a = [from, ...from.querySelectorAll('*')], b = [to, ...to.querySelectorAll('*')];
  a.forEach((e, i) => { const t = tops.get(e); if (t && b[i]) b[i].scrollTop = t; });
}

// A page that opens before its content is here: until it is, what is drawn in it stands still, and
// it comes in once, as one: with the page if that still slides in (turnPage), else with a short
// fade. Without this the page slid in with a placeholder, and then every message slid in again: it
// looked as if the page had loaded twice. Returns what to call once the content is drawn.
export function opening(root: HTMLElement) {
  root.setAttribute('data-still', '');
  let on = true;
  return (content?: HTMLElement) => {
    if (!on) return;
    on = false;
    root.removeAttribute('data-still');
    if (content?.isConnected && !turning && !still()) content.animate([{ opacity: 0 }, { opacity: 1 }], { duration: IN_MS, easing: EASE });
  };
}

// ------------------------------------------------------------------ one element
// An arrow that a redraw replaced by one pointing another way turns there. from: its old `rotate`
export const turned = (el: Element | null | undefined, from: string | undefined) => { if (el && from && !still()) el.animate([{ rotate: from === 'none' ? '0deg' : from }, {}], { duration: 200, easing: EASE }); };
// Show or hide an element that stays on the page. `as` is its display while shown ('' = what the
// stylesheet says; a rule with display: none needs a value).
export function showEl(el: HTMLElement, on: boolean, as = '') {
  if ((el.style.display !== 'none' && !el.hidden) === on) { if (on) el.style.display = as; return; }
  const quiet = still() || !!el.closest('[data-still]');
  if (!on && el.isConnected && !quiet) {
    const r = el.getBoundingClientRect();
    if (r.width && r.height) {
      const sc = scrollerOf(el), root = sc === document.documentElement || sc === document.body || sc === el ? el.parentElement! : sc;
      leave({ el, par: el.parentElement, up: null, x: r.left, y: r.top, w: r.width, h: r.height, at: null }, root, { top: 0, left: 0, right: innerWidth, bottom: innerHeight }, new Map(), new Map());
    }
  }
  el.hidden = false;
  el.style.display = on ? as : 'none';
  if (on && el.isConnected && !quiet) { if (placed(el)) uncover(el); else slideIn(el); }
}

// New content in a box that stays (a popup whose data arrived): it unfolds to its new height.
export function swap(el: HTMLElement, fill: () => void) {
  const h0 = el.isConnected ? el.offsetHeight : 0;
  fill();
  if (!h0 || still()) return;
  const d = el.offsetHeight - h0;
  if (d > 4) el.animate([{ clipPath: `inset(-40px -40px ${d}px)` }, { clipPath: 'inset(-40px)' }], { duration: MOVE_MS, easing: EASE });
  for (const c of el.children) c.animate([{ opacity: 0 }, { opacity: 1 }], { duration: IN_MS, easing: EASE });
}

// ------------------------------------------------------------------ popups on <body>
// a dialog over the whole page fades its backdrop and moves the box in it; a menu drops from its button
const wide = (r: DOMRect) => r.width >= innerWidth * 0.95 && r.height >= innerHeight * 0.9;
function pop(el: HTMLElement, on: boolean) {
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  const o: KeyframeAnimationOptions = on ? { duration: 300, easing: EASE } : { duration: 260, easing: LEAVE, fill: 'forwards' };
  const go = (e: Element, from: Keyframe) => { const k = [from, { opacity: 1, transform: 'none' }]; return e.animate(on ? k : k.reverse(), o); };
  if (wide(r)) { const box = el.firstElementChild; if (box) go(box, { opacity: 1, transform: 'translateY(32px)' }); return go(el, { opacity: 0, transform: 'none' }); }
  return go(el, { opacity: 0, transform: `translateY(${el.style.bottom && el.style.bottom !== 'auto' ? 14 : -14}px)` });
}
const SKIP = '#app, .vz-press, .vz-busy-ring, .vz-busy-badge, .vc, .vc-panel, script, style, a, input';

export function installMotion() {
  document.addEventListener('scroll', e => { if (e.target instanceof Element) tops.set(e.target, e.target.scrollTop); }, { capture: true, passive: true });
  new MutationObserver(ms => {
    if (still()) return;
    const mine = (n: Node): n is HTMLElement => n instanceof HTMLElement && !ours.has(n) && !n.matches(SKIP);
    const came = new Set<HTMLElement>(), went = new Set<HTMLElement>();
    for (const m of ms) { m.addedNodes.forEach(n => { if (mine(n)) came.add(n); }); m.removedNodes.forEach(n => { if (mine(n)) went.add(n); }); }
    for (const n of came) if (n.isConnected && !went.has(n)) pop(n, true);
    for (const n of went) {
      if (n.isConnected || came.has(n)) continue;
      const c = copy(n);
      c.setAttribute('aria-hidden', 'true'); c.inert = true; c.style.pointerEvents = 'none';
      ours.add(c); document.body.append(c); rescroll(n, c);
      const a = pop(c, false);
      if (a) a.onfinish = a.oncancel = () => c.remove(); else c.remove();
    }
  }).observe(document.body, { childList: true });
}

// ------------------------------------------------------------------ page to page
// The old page slides away and the new one slides in, from the right going in, from the left going
// back (styles.css ::view-transition-*). `swap` runs a moment later, so anything the router
// compares must be set before the call.
let turning = 0; // page turns under way
export function turnPage(swap: () => void, back: boolean) {
  const go = (document as any).startViewTransition?.bind(document) as ((f: () => void) => { ready: Promise<void>; finished: Promise<void> }) | undefined;
  if (!go || still()) return swap();
  document.documentElement.dataset.turn = back ? 'back' : 'on';
  turning++;
  const t = go(swap), over = () => { turning--; };
  t.ready.catch(() => {}); // skipped: the swap still runs
  t.finished.then(over, over);
}
// for scrollIntoView / scrollTo: the page travels there, so the eye can follow
export const glide = (): ScrollBehavior => still() ? 'auto' : 'smooth';
