// The motion rule: nothing appears on the screen or leaves it at once. What is new slides in, what
// is gone slides out, and what that pushed around slides to its new place. It is kept here, in one
// place, so a new panel gets it without doing anything:
// - lists and panels drawn with morph() (util.ts): every item that comes, goes, moves or changes
//   height. morph() calls moving() before it touches the page; the rest happens in a microtask,
//   after the whole redraw (and keepPlace's scroll correction), before the browser paints.
// - a conversation that is being written (data-flow on its list): its items move as one column, so
//   nothing that comes is drawn over the line under it (flows() in motionplan.ts).
// - popups, menus and dialogs put straight on <body>: watched by installMotion().
// Where it comes from: the side it hangs on, and it goes back there (Way in motionplan.ts). Under a
// line it comes down from that line, in a row it comes out of the one before it, at the foot of a
// page it rises, a menu comes out of the button that opened it. An arrow (util.ts) points that way.
// Each part of the screen (a page, the sidebar, the tabs: the children of #app) moves by itself: a
// redraw of one never animates another, or a page that turns plays its content a second time.
// - something switched by style.display or hidden: use showEl(), never style.display by hand
//   (test/motion.test.mjs checks). Other one-off changes: slideIn(), swap().
// - page to page: turnPage().
// Only the Web Animations API is used: it leaves classes and attributes alone, which morph()
// compares. Layout is final at once (only transforms, opacity and clip-path move), so scroll
// positions and measuring code never see a half-way state. What leaves is a copy, drawn over the
// page until it is gone; the real element goes at once, so nothing waits for an animation.
// "Reduce motion" in the system settings turns all of it off.
import { plan, besideOne, edgeOf, dropWay, calm, OUT_MS, MOVE_MS, IN_MS, type Box, type View, type Way } from './motionplan';
import { guardedTurn, turnKind, type Turn } from './turnguard';
import { onWake } from './wake';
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
const PANE = '#app > *, body > *';
let turning = 0; // page turns under way
// A page on its way in moves as one: what is drawn in it meanwhile comes with it. The sidebar and
// the tabs stand still beside it, so they move as ever.
const riding = (el: Element) => turning > 0 && !el.closest('.side, .tabs');
// fingers on the glass now (touch only: a mouse button held is no reason to stand still)
let touches = 0;
if (typeof addEventListener === 'function') {
  addEventListener('pointerdown', e => { if (e.pointerType === 'touch') touches++; }, true);
  const up = (e: PointerEvent) => { if (e.pointerType === 'touch') touches = Math.max(0, touches - 1); };
  addEventListener('pointerup', up, true); addEventListener('pointercancel', up, true);
  addEventListener('blur', () => { touches = 0; }); // a lost pointerup must not stop motion for good
  onWake(() => { touches = 0; }); // back from another tab: no finger is down any more (wake.ts)
}
const still = () => typeof document === 'undefined' || calm({ reduce: matchMedia('(prefers-reduced-motion: reduce)').matches, hidden: document.visibilityState !== 'visible', touches, kb: document.documentElement.classList.contains('kb-open') });

// scroll positions, remembered as they happen: an element off the page has none, and its copy
// would leave scrolled to the top
const tops = new WeakMap<Element, number>();
const ours = new WeakSet<Node>(); // copies this module put on the page

// at: how far its slide-in had come; wait: how long its move still held back for what was leaving
// par: what it was in (an element taken off the page no longer knows)
type Unit = Box & { el: HTMLElement; par: HTMLElement | null; at: number | null; way?: Way; wait?: number };
type Batch = { root: Element; around: Set<Element>; known: Set<Element>; units: Map<string, Unit>; arrows: Map<string, { el: Element; from: string }> };
const running = new Map<Element, { kind: 'in' | 'move'; anim: Animation; way?: Way }>();
const lists = new Set<Element>(); // every element morph() has drawn into
// copies of what is leaving: when it comes back before its copy is gone, there would be two of it
const copies = new Map<string | Element, HTMLElement>();
const copyKey = (el: Element) => el.getAttribute('data-key') ?? el;
const back = (el: Element) => { const k = copyKey(el); copies.get(k)?.remove(); copies.delete(k); };
let batches: Batch[] = [];

function run(el: HTMLElement, kind: 'in' | 'move', frames: Keyframe[], o: KeyframeAnimationOptions, at: number | null = null, way?: Way) {
  running.get(el)?.anim.cancel();
  const anim = el.animate(frames, { easing: EASE, fill: 'backwards', ...o });
  if (at != null) anim.currentTime = at;
  const r = { kind, anim, way };
  running.set(el, r);
  const end = () => { if (running.get(el) === r) running.delete(el); };
  anim.onfinish = end; anim.oncancel = end;
}

// Out of the way: a little off towards where it comes from, cut there, so it is never drawn over
// what it comes out of.
const away = (way: Way): Keyframe => {
  const d = way === 'left' || way === 'right' ? 18 : 14, p = '-20px', at = (w: Way) => w === way ? d + 'px' : p;
  return { opacity: 0, transform: way === 'top' ? `translateY(-${d}px)` : way === 'bottom' ? `translateY(${d}px)` : `translateX(${way === 'left' ? -d : d}px)`, clipPath: `inset(${at('top')} ${at('right')} ${at('bottom')} ${at('left')})` };
};
const HERE: Keyframe = { opacity: 1, transform: 'none', clipPath: 'inset(-20px -20px -20px -20px)' };
const boxOf = (e: Element) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
// in: what it stands in. A panel over the city belongs to the edge it is nearest to
function wayOf(b: { x: number; y: number; w: number; h: number }, host: Element | null, beside: boolean): Way {
  const city = host?.closest('.cityview');
  if (city && !host!.closest('[data-key]')) { const r = city.getBoundingClientRect(); return edgeOf(b, { left: r.left, right: r.right, top: r.top, bottom: r.bottom }); }
  if (beside) return 'left';
  // at the foot of a page, outside anything that scrolls, it rises from the edge
  const pane = host?.closest(PANE);
  if (!pane) return 'top';
  for (let p = host; p; p = p.parentElement) { if (/auto|scroll/.test(getComputedStyle(p).overflowY)) return 'top'; if (p === pane) break; }
  const r = pane.getBoundingClientRect();
  return b.y + b.h / 2 > r.top + r.height / 2 ? 'bottom' : 'top';
}
const wayHere = (el: Element) => { const b = boxOf(el); return wayOf(b, el.parentElement, besideOne(b, [...el.parentElement?.children || []].filter(c => c !== el && !c.matches(SIDE)).map(boxOf))); };
export const slideIn = (el: HTMLElement, delay = 0, at: number | null = null, way?: Way) => {
  back(el);
  if (still() || riding(el)) return;
  const w = way || wayHere(el);
  run(el, 'in', [away(w), HERE], { duration: IN_MS, delay }, at, w);
};

// The city's floating panels are laid out from each other's boxes (frame() in cityview.ts): a
// transform would be measured half-way, so those are uncovered in place instead, from their edge.
const placed = (el: Element) => !!el.closest('.cityview');
const uncover = (el: HTMLElement) => {
  const w = wayOf(boxOf(el), el.parentElement, false), at = (x: Way, opp: Way) => w === opp ? '100%' : '-40px';
  run(el, 'in', [{ opacity: 0, clipPath: `inset(${at('top', 'bottom')} ${at('right', 'left')} ${at('bottom', 'top')} ${at('left', 'right')})` }, { opacity: 1, clipPath: 'inset(-40px -40px -40px -40px)' }], { duration: IN_MS }, null, w);
};

// ------------------------------------------------------------------ lists and panels
const nums = new WeakMap<Element, number>();
let lastNum = 0;
// what an item stands in: a turn of a conversation (data-turn, conv.ts) only pins its prompt, its
// items are the list's own
const listOf = (el: Element) => { const p = el.parentElement!; return p.hasAttribute('data-turn') ? p.parentElement || p : p; };
const numOf = (el: Element) => { let n = nums.get(el); if (!n) nums.set(el, n = ++lastNum); return n; };

// The boxes under root: every item with a data-key, every direct child of a list, and what stands
// around it (`around`: the boxes it is in, whose other children get pushed too). An item a
// redraw replaced is the same box if it has the same key (or, without one, the same place and class).
// known: the lists there were before the redraw. One met during it has had no "before", and all in it
// would come in as if it were new
function measure(root: Element, around: Set<Element>, known: Set<Element>): Map<string, Unit> | null {
  const els = new Set<Element>(root.querySelectorAll('[data-key]'));
  for (const l of known) { if (!l.isConnected) lists.delete(l); else if (root.contains(l)) for (const c of l.children) els.add(c); }
  for (const a of around) if (a.isConnected) for (const c of a.children) els.add(c);
  if (els.size > MAX) return null;
  const order = [...els].sort((a, b) => a.compareDocumentPosition(b) & 4 ? -1 : 1);
  const ids = new Map<Element, string>(), units = new Map<string, Unit>();
  for (const el of order) {
    if (!(el instanceof HTMLElement) || el.matches(SIDE) || el.hasAttribute('data-turn')) continue;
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
    const flow = listOf(el).hasAttribute('data-flow') ? { flow: numOf(listOf(el)), pin: getComputedStyle(el).position === 'sticky', part: cut > 1 } : {};
    units.set(id, { el, par: el.parentElement, ...(fold != null ? { fold: 'k:' + fold } : {}), ...flow, up, x: r.left, y: r.top, w: r.width, h: r.height - Math.max(0, cut), at: a?.kind === 'in' ? Number(a.anim.currentTime) || 0 : null, way: a?.way,
      wait: a?.kind === 'move' ? Math.max(0, (a.anim.effect?.getTiming().delay || 0) - (Number(a.anim.currentTime) || 0)) : 0 });
  }
  return units;
}

// Every arrow under root, by the item it is in, with how far it is turned now. One that a redraw
// replaced by one pointing another way turns there.
const TURN: Record<string, string> = { up: '-90deg', down: '90deg', right: '0deg' };
const dirOf = (a: Element) => a.classList.contains('up') ? 'up' : a.classList.contains('down') ? 'down' : 'right';
function arrowsIn(root: Element) {
  const m = new Map<string, { el: Element; from: string }>(), n = new Map<string, number>();
  for (const el of root.querySelectorAll('.vz-arrow')) {
    if (el.closest(SIDE + '[aria-hidden]')) continue;
    const host = el.closest('[data-key]'), k = host?.getAttribute('data-key') ?? '', i = n.get(k) || 0;
    n.set(k, i + 1);
    m.set(k + '#' + i, { el, from: el.getAnimations().length ? getComputedStyle(el).rotate : TURN[dirOf(el)] });
  }
  return m;
}

// The page under el is about to change. Takes down where everything stands now (mid-slide
// included) and plays the difference once the redraw is over. Any number of calls in one redraw
// is one move.
export function moving(el: Element, list = true) {
  if (list) lists.add(el);
  if (!el.isConnected || still() || riding(el) || el.closest('[data-still]')) return;
  if (batches.some(b => b.root.contains(el))) return;
  const sc = scrollerOf(el), doc = sc === document.documentElement || sc === document.body;
  const root = doc ? el.closest(PANE) || el : sc;
  // over the city the panels are placed by code that measures them: only what is inside one moves
  const around = new Set<Element>();
  if (!placed(el)) for (let p = el.parentElement; p && root.contains(p); p = p.parentElement) around.add(p);
  const known = new Set(lists), units = measure(root, around, known);
  if (!units) return;
  // layout is measured without the slides still going on; they go on from where they were
  for (const [e, r] of running) if (root.contains(e)) { running.delete(e); r.anim.cancel(); }
  if (!batches.length) queueMicrotask(play);
  batches.push({ root, around, known, units, arrows: arrowsIn(root) });
}
// for code that measures the page itself (keepPlace): a slide going on would mislead it
export const settle = (el: Element) => { if (running.size) moving(el, false); };

function play() {
  const now = batches; batches = [];
  for (const { root, around, known, units, arrows } of now) {
    if (!root.isConnected || riding(root) || root.closest('[data-still]')) continue;
    for (const [k, a] of arrowsIn(root)) { const o = arrows.get(k), to = TURN[dirOf(a.el)]; if (o && o.el !== a.el && o.from !== to) a.el.animate([{ rotate: o.from === 'none' ? '0deg' : o.from }, { rotate: to }], { duration: 240, easing: EASE }); }
    const after = measure(root, around, known);
    if (!after) continue;
    for (const [id, u] of after) { const o = units.get(id); u.swapped = !!o && o.el !== u.el; }
    const s = root.getBoundingClientRect(), v = { top: Math.max(0, s.top), bottom: Math.min(innerHeight, s.bottom), left: Math.max(0, s.left), right: Math.min(innerWidth, s.right) };
    const fresh = new Set<string>();
    for (const m of plan(units, after, v)) {
      const was = units.get(m.id), is = after.get(m.id);
      if (m.kind === 'in') { fresh.add(m.id); slideIn(is!.el, m.delay, null, wayOf(is!, is!.el.parentElement, m.beside)); }
      else if (m.kind === 'out') leave(was!, root, v, units, after, wayOf(was!, was!.par?.isConnected ? was!.par : root, m.beside));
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
          leave(was!, root, v, units, after, 'top', is!, m.cut);
          is!.el.animate([{ opacity: 0 }, { opacity: 0 }], { duration: MOVE_MS });
        }
      }
    }
    for (const [id, u] of units) if (u.at != null && !fresh.has(id) && after.has(id)) slideIn(after.get(id)!.el, 0, u.at, u.way);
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

// A copy of what left, where it stood, fading out the way it came in. It hangs under copies of the
// elements it was in (display: contents), so the styles that depend on them still hold, and inside
// the box that scrolled it, so a pinned header stays on top of it.
function leave(u: Unit, root: Element, v: View, units: Map<string, Unit>, after: Map<string, Unit>, way: Way, into?: Unit, cut?: [number, number]) {
  const { el, layer } = ghost(u, root, v, units, after, into && u.par?.isConnected ? u.par : root);
  const a = into
    ? el.animate([{ clipPath: `inset(0 0 ${cut?.[0] ?? 0}px 0)`, transform: 'none' }, { clipPath: `inset(0 0 ${cut?.[1] ?? Math.max(0, u.h - into.h)}px 0)`, transform: `translate(${into.x - u.x}px, ${into.y - u.y}px)` }], { duration: MOVE_MS, easing: EASE, fill: 'forwards' })
    : el.animate([HERE, away(way)], { duration: OUT_MS, easing: LEAVE, fill: 'forwards' });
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
// Show or hide an element that stays on the page. `as` is its display while shown ('' = what the
// stylesheet says; a rule with display: none needs a value).
export function showEl(el: HTMLElement, on: boolean, as = '') {
  if ((el.style.display !== 'none' && !el.hidden) === on) { if (on) el.style.display = as; return; }
  const quiet = still() || riding(el) || !!el.closest('[data-still]');
  if (!on && el.isConnected && !quiet) {
    const r = el.getBoundingClientRect();
    if (r.width && r.height) {
      const sc = scrollerOf(el), root = sc === document.documentElement || sc === document.body || sc === el ? el.parentElement! : sc;
      leave({ el, par: el.parentElement, up: null, x: r.left, y: r.top, w: r.width, h: r.height, at: null }, root, { top: 0, left: 0, right: innerWidth, bottom: innerHeight }, new Map(), new Map(), wayHere(el));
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
  // one that stands on its foot (a menu over its button) grows up
  if (d > 4) el.animate([{ clipPath: rises(el) ? `inset(${d}px -40px -40px -40px)` : `inset(-40px -40px ${d}px -40px)` }, { clipPath: 'inset(-40px -40px -40px -40px)' }], { duration: MOVE_MS, easing: EASE });
  for (const c of el.children) c.animate([{ opacity: 0 }, { opacity: 1 }], { duration: IN_MS, easing: EASE });
}

// A block in the flow whose height has just changed from h0 (0: it has just come): it unfolds to the new
// one, and what stands around it moves along.
export function unfold(el: HTMLElement, h0: number) {
  const h1 = el.offsetHeight;
  if (still() || !el.isConnected || Math.abs(h1 - h0) < 4) return null;
  const cs = getComputedStyle(el), shut = { height: '0px', minHeight: '0px', paddingTop: '0px', paddingBottom: '0px', marginTop: '0px', marginBottom: '0px', opacity: 0, overflow: 'hidden' };
  const open = (h: number) => ({ height: (cs.boxSizing === 'border-box' ? h : h - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)) + 'px', minHeight: '0px', overflow: 'hidden' });
  const last = h0 ? open(h1) : { ...open(h1), paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom, marginTop: cs.marginTop, marginBottom: cs.marginBottom, opacity: 1 };
  return el.animate([h0 ? open(h0) : shut, last], { duration: MOVE_MS, easing: EASE });
}

// ------------------------------------------------------------------ popups on <body>
// a dialog over the whole page fades its backdrop and moves the box in it; a menu comes out of the
// button that opened it, down or up, and goes back into it
const wide = (r: DOMRect) => r.width >= innerWidth * 0.95 && r.height >= innerHeight * 0.9;
const rises = (el: HTMLElement) => !!el.style.bottom && el.style.bottom !== 'auto';
let pressed: DOMRect | null = null; // what was pressed last
const cameBy = new WeakMap<Element, Way>();
function pop(el: HTMLElement, on: boolean, was: Element = el) {
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  const o: KeyframeAnimationOptions = on ? { duration: 300, easing: EASE } : { duration: 260, easing: LEAVE, fill: 'forwards' };
  const go = (e: Element, from: Keyframe) => { const k = [from, { opacity: 1, transform: 'none' }]; return e.animate(on ? k : k.reverse(), o); };
  if (wide(r)) { const box = el.firstElementChild; if (box) go(box, { opacity: 1, transform: 'translateY(32px)' }); return go(el, { opacity: 0, transform: 'none' }); }
  const way = !on && cameBy.get(was) || dropWay(r, pressed, rises(el));
  cameBy.set(was, way);
  return go(el, { opacity: 0, transform: `translateY(${way === 'bottom' ? 14 : -14}px)` });
}
const SKIP = '#app, .vz-press, .vz-busy-ring, .vz-busy-badge, .vc, .vc-panel, script, style, a, input';

export function installMotion() {
  document.addEventListener('scroll', e => { if (e.target instanceof Element) tops.set(e.target, e.target.scrollTop); }, { capture: true, passive: true });
  const note = (e: Event) => { const t = e.target instanceof Element && e.target.closest('button, a, summary, [role=button], input, textarea, [data-prompt]'); if (t) pressed = t.getBoundingClientRect(); };
  for (const t of ['pointerdown', 'keydown', 'click']) document.addEventListener(t, note, { capture: true, passive: true });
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
      const a = pop(c, false, n);
      if (a) a.onfinish = a.oncancel = () => c.remove(); else c.remove();
    }
  }).observe(document.body, { childList: true });
}

// ------------------------------------------------------------------ page to page
// The old page slides away and the new one slides in, from the right going in, from the left going
// back (styles.css ::view-transition-*). `swap` runs a moment later, so anything the router
// compares must be set before the call.
export function turnPage(swap: () => void, back: boolean) {
  const go = (document as any).startViewTransition?.bind(document) as ((f: () => void) => Turn) | undefined;
  const how = turnKind(document.documentElement.classList.contains('ios'), Date.now() - popped, !!go && !still() && !document.hidden);
  // iOS: no view transition, but what is drawn in the new page during its turn still comes with
  // it, never by itself (regression: the gate's open-session as an iPhone, a reply slid in 53 ms after
  // the page: 'content loads twice'); quietTurn() counts a plain swap as a turn on every screen
  if (how === 'slide') { ride(); return slidePage(swap, back); }
  if (how === 'none' || !go) return quietTurn(swap);
  document.documentElement.dataset.turn = back ? 'back' : 'on';
  turning++;
  let left = false;
  const over = () => { if (!left) { left = true; turning--; } };
  const t = guardedTurn(go, swap, TURN_MAX); // a stalled turn froze the whole page (turnguard.ts)
  if (!t) return over();
  t.finished.then(over, over);
  setTimeout(over, TURN_MAX + 100);
}
// iOS (turnKind): the page is swapped at once and the new one slides in on its own, as the view
// transition's new side does (styles.css vz-page-in). Taps reach it all the while.
// A page swapped without a slide of ours (iOS after its own swipe, nearly every iOS turn: ownSlide)
// still counts as a turn for a moment: what the new page draws while it loads its content is part of
// it and comes with it, not slid in by itself afterwards ("content loads twice", iPhone only).
function quietTurn(swap: () => void) {
  turning++;
  let left = false;
  const over = () => { if (!left) { left = true; turning--; } };
  try { swap(); } finally { setTimeout(over, QUIET_TURN); }
}
const QUIET_TURN = 600; // a page's first content (a conversation from memory or the server) is in by then
// It counts as a turn while it plays, so what the new page draws meanwhile rides with it (riding()):
// uncounted, every message of the page slid in again on its own, the "content loads twice" the gate's
// open-session scene saw on the iPhone only (2026-12-21). Opacity only: a transform on the page makes
// it the containing block of its position:fixed parts (they stood 12vw off), and moves every target
// under the finger while it plays.
function slidePage(swap: () => void, back: boolean) {
  const app = document.getElementById('app');
  const before = new Set(app ? app.children : []);
  const quiet = !app || still() || document.hidden;
  if (!quiet) turning++;
  swap();
  if (quiet) return;
  const anims: Animation[] = [];
  for (const el of app.children) {
    if (before.has(el) || !(el instanceof HTMLElement) || el.matches('.side, .tabs')) continue;
    anims.push(el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, easing: EASE }));
  }
  let left = false;
  const over = () => { if (!left) { left = true; turning--; } };
  Promise.all(anims.map(a => a.finished)).then(over, over);
  setTimeout(over, 400); // a finished that never comes must not hold every later redraw still
  void back;
}
// a turn without a view transition: the page counts as on its way in for as long as one would take
function ride() { turning++; setTimeout(() => { turning--; }, TURN_MS); }
const TURN_MS = 520; // styles.css ::view-transition-* (vz-page-in)
const TURN_MAX = 1500; // the slide is 0.52 s (styles.css ::view-transition-*)
let popped = -1e9;
if (typeof addEventListener === 'function') addEventListener('popstate', () => { popped = Date.now(); }); // node tests import this
// for scrollIntoView / scrollTo: the page travels there, so the eye can follow
export const glide = (): ScrollBehavior => still() ? 'auto' : 'smooth';
