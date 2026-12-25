// Click feedback for every button in the app, without touching each one.
//
// A click (or Enter in a one-line field, or a changed select/checkbox) opens a short claim window. Any
// fetch() started inside it, and any promise handed to busyWhile() (a lazy page load), belongs
// to that control: if the work is still running after SHOW_AFTER ms, a soft light sweeps across
// the control (the app is working on it, no spinner, no page bar) until all of it settles, then
// a ✓ (or a red ✕ when the change failed) pops on it. Every press also gets an instant ripple
// from the finger/pointer (press()), so a tap answers before any network does.
//
// Only work that changes something (a POST/PUT/PATCH/DELETE) gets the ✓ / ✕. Reads (GETs, lazy
// page loads) show a spinner only when really slow and then just go away: a timer poll that
// happens to start right after a click (opening a row, a dropdown) is not the click's doing.
//
// The badge is an overlay on <body>, never a class on the control: panels redraw through
// morph() (util.ts), which compares outerHTML, so a class would make a busy button look
// "changed" and get it rebuilt. When a redraw does replace the control (its label became
// "Merging…", it got disabled), the overlay finds the new one by its keyed card, tag, class
// and place among its siblings (find()).

import { isSend } from './enter';
export const CLAIM_MS = 800;  // a fetch started this long after a click still belongs to it
export const SHOW_AFTER = 150; // quicker work shows nothing (no flicker on fast buttons)
export const READ_SHOW_AFTER = 600; // a read shows its spinner only after this long
export const DONE_MS = 700;    // how long the ✓ / ✕ stays

type Job<T> = { owner: T; n: number; failed: boolean; started: number; shown: boolean; write: boolean };

// The DOM-free part: who owns which pending work, and when to show/hide. Tested in node.
export class Tracker<T> {
  private last: { owner: T; at: number } | null = null;
  readonly jobs = new Map<T, Job<T>>();
  constructor(private now: () => number, private hooks: { show(o: T): void; done(o: T, ok: boolean | null): void; idle(busy: boolean): void }) {}
  clicked(owner: T) { this.last = { owner, at: this.now() }; }
  release() { this.last = null; }
  // the control a request starting now belongs to, if any
  claim(): T | null { return this.last && this.now() - this.last.at <= CLAIM_MS ? this.last.owner : null; }
  // write: the request changes something (only those report ✓ / ✕)
  begin(owner: T, write = false) {
    let j = this.jobs.get(owner);
    if (!j) { j = { owner, n: 0, failed: false, started: this.now(), shown: false, write }; this.jobs.set(owner, j); }
    j.write ||= write;
    j.n++;
    return j;
  }
  // called on a timer: shows jobs that have run longer than SHOW_AFTER (READ_SHOW_AFTER for reads)
  tick() {
    for (const j of this.jobs.values()) if (!j.shown && this.now() - j.started >= (j.write ? SHOW_AFTER : READ_SHOW_AFTER)) { j.shown = true; this.hooks.show(j.owner); }
    this.hooks.idle(this.shownCount() > 0);
  }
  // write: what ended was a change. A read that failed beside it (a poll of the page) is not the
  // click's failure: a sent prompt got a red ✕ for it
  end(owner: T, ok: boolean, write = false) {
    const j = this.jobs.get(owner);
    if (!j) return;
    if (!ok && write) j.failed = true;
    if (--j.n > 0) return;
    this.jobs.delete(owner);
    // a read just clears (null): only a change of state earns a ✓ / ✕
    if (j.shown) this.hooks.done(owner, j.write ? !j.failed : null);
    this.hooks.idle(this.shownCount() > 0);
  }
  private shownCount() { let n = 0; for (const j of this.jobs.values()) if (j.shown) n++; return n; }
}

// The home, a task and a session open the moment they are clicked: the page is the answer, and what it
// reads for itself is not the link's work (a sweep ran over the row just left).
export const opensPage = (href: string | null) => !!href && /^#(\/?$|\/task\/|\/doc\/|\/p\/[^/]+\/chat\/)/.test(href);

// The buttons that send a prompt box (the key that does is enter.ts). The page itself shows a prompt on
// its way (the box is held, the conversation goes on) and says in words when it did not go out, so
// nothing is drawn over the box: a sweep there looked like another text field flashing in its place.
export const SENDS = '.bd-send, .ch-send, .tp-row > .chip.go';

// ---- DOM glue ----

const CONTROL = 'button, a[href], [role=button], [role=switch], select, input[type=checkbox], input[type=radio], .chip';
// (no <summary>: opening a row is local; a fetch right after it is a poll, not its doing)

type Spot = { el: Element; root: Element | null; tag: string; cls: string; text: string; idx: number; badge?: HTMLElement; ring?: HTMLElement };

const keyed = (el: Element) => el.closest('[data-key]');
function spotOf(el: Element): Spot {
  const root = keyed(el), scope = root ?? document.body;
  const same = [...scope.querySelectorAll(el.tagName)];
  return { el, root, tag: el.tagName, cls: el.getAttribute('class') ?? '', text: (el.textContent ?? '').trim(), idx: same.indexOf(el) };
}
// the control again after a redraw replaced it: same keyed card, same tag, then the same label,
// else the same class at the same place
function find(s: Spot): Element | null {
  if (s.el.isConnected) return s.el;
  let scope: Element | null = document.body;
  if (s.root) {
    const k = s.root.getAttribute('data-key')!;
    scope = [...document.querySelectorAll('[data-key]')].find(e => e.getAttribute('data-key') === k) ?? null;
    if (!scope) return null;
  }
  const same = [...scope.querySelectorAll(s.tag)];
  const cls = (e?: Element) => (e?.getAttribute('class') ?? '') === s.cls;
  // another label at the same place is the same control only inside its own card: on the page at
  // large, or with another class, it is a stranger, and the light jumped onto it
  const hit = same.find(e => (e.textContent ?? '').trim() === s.text && cls(e)) ?? (s.root && same[s.idx] && cls(same[s.idx]) ? same[s.idx] : null);
  if (hit) s.el = hit;
  return hit;
}

let tracker: Tracker<Spot> | null = null;
let raf = 0;
const flashing = new Set<Spot>();

// What shows of a control: these overlays lie over the whole page, so a control that scrolled under
// the edge of its list, or under something pinned or opened over it, must not shine through there.
export type Edges = { left: number; top: number; right: number; bottom: number };
export function shownOf(r: Edges, boxes: Edges[]): Edges | null {
  const c = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  for (const b of boxes) { c.left = Math.max(c.left, b.left); c.top = Math.max(c.top, b.top); c.right = Math.min(c.right, b.right); c.bottom = Math.min(c.bottom, b.bottom); }
  return c.right - c.left > 1 && c.bottom - c.top > 1 ? c : null;
}
function shown(el: Element, r: DOMRect): Edges | null {
  const boxes: Edges[] = [{ left: 0, top: 0, right: innerWidth, bottom: innerHeight }];
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { const o = getComputedStyle(p); if (/auto|scroll|hidden|clip/.test(o.overflowY + o.overflowX)) boxes.push(p.getBoundingClientRect()); }
  const c = shownOf(r, boxes);
  if (!c || getComputedStyle(el).pointerEvents === 'none') return c;
  const top = document.elementFromPoint((c.left + c.right) / 2, (c.top + c.bottom) / 2);
  return !top || el.contains(top) || top.contains(el) ? c : null;
}
const cutTo = (r: DOMRect, c: Edges) => `inset(${c.top - r.top}px ${r.right - c.right}px ${r.bottom - c.bottom}px ${c.left - r.left}px)`;

function place(s: Spot) {
  const el = find(s);
  const r = el?.getBoundingClientRect();
  const c = el && r ? shown(el, r) : null;
  for (const node of [s.ring, s.badge]) if (node) node.style.display = c ? 'block' : 'none';
  if (!c || !r || !el) return;
  if (s.ring) {
    Object.assign(s.ring.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px', borderRadius: getComputedStyle(el).borderRadius, clipPath: cutTo(r, c) });
  }
  if (s.badge) { s.badge.style.left = r.right - 8 + 'px'; s.badge.style.top = r.top - 8 + 'px'; }
}
function loop() {
  raf = 0;
  if (!tracker) return;
  for (const j of tracker.jobs.values()) if (j.shown) place(j.owner);
  for (const s of flashing) place(s);
  if ([...tracker.jobs.values()].some(j => j.shown) || flashing.size) raf = requestAnimationFrame(loop);
}
const kick = () => { if (!raf) raf = requestAnimationFrame(loop); };
function drop(s: Spot) { s.badge?.remove(); s.ring?.remove(); s.badge = s.ring = undefined; }

function show(s: Spot) {
  flashing.delete(s); drop(s);
  // the sweep takes the control's own text colour, so it shows on light and dark buttons alike
  const el = find(s);
  s.ring = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'vz-busy-ring' }));
  if (el) s.ring.style.setProperty('--c', getComputedStyle(el).color);
  place(s); kick();
}
function done(s: Spot, ok: boolean | null) {
  if (!s.ring) return;
  if (ok === null) { flashing.delete(s); drop(s); return; }
  s.ring.remove(); s.ring = undefined;
  s.badge = document.body.appendChild(document.createElement('div'));
  s.badge.className = 'vz-busy-badge ' + (ok ? 'ok' : 'bad');
  s.badge.textContent = ok ? '✓' : '✕';
  if (!ok) s.badge.title = 'That did not work';
  flashing.add(s); place(s); kick();
  setTimeout(() => { flashing.delete(s); drop(s); }, ok ? DONE_MS : DONE_MS * 3);
}
// no page-wide bar or progress cursor: the work shows on the control that started it
function idle(busy: boolean) { document.documentElement.classList.toggle('vz-busy', busy); }

// The instant answer to a press: a ripple spreading from where the pointer went down, drawn in
// an overlay clipped to the control (never inside it, see morph() above), in its text colour.
const PRESS = CONTROL + ', summary, [data-key][tabindex], .ph-prow';
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
function press(e: PointerEvent) {
  if (e.button !== 0 || !(e.target instanceof Element)) return;
  const el = e.target.closest(PRESS);
  if (!el || (el as HTMLButtonElement).disabled || el.matches('input[type=text], input[type=search], input:not([type]), textarea, select, [data-prompt]')) return;
  const r = el.getBoundingClientRect();
  if (r.width < 4 || r.height < 4 || r.width * r.height > 600 * 400) return; // not a whole panel
  const cs = getComputedStyle(el);
  const box = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'vz-press' }));
  Object.assign(box.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px', borderRadius: cs.borderRadius });
  box.style.setProperty('--c', cs.color);
  const x = e.clientX - r.left, y = e.clientY - r.top;
  const d = 2 * Math.hypot(Math.max(x, r.width - x), Math.max(y, r.height - y));
  const dot = box.appendChild(document.createElement('i'));
  Object.assign(dot.style, { left: x - d / 2 + 'px', top: y - d / 2 + 'px', width: d + 'px', height: d + 'px' });
  if (still()) dot.style.animation = 'none';
  // it stays on its control when that moves, and goes with it: left behind it lay over whatever came there
  const stay = () => {
    if (!box.isConnected) return;
    const q = el.getBoundingClientRect(), c = el.isConnected ? shown(el, q) : null;
    if (!c) { box.remove(); return; }
    Object.assign(box.style, { left: q.left + 'px', top: q.top + 'px', clipPath: cutTo(q, c) });
    requestAnimationFrame(stay);
  };
  requestAnimationFrame(stay);
  // the ripple holds while the finger is down, then fades out
  const up = () => { removeEventListener('pointerup', up, true); removeEventListener('pointercancel', up, true); box.classList.add('out'); setTimeout(() => box.remove(), 400); };
  addEventListener('pointerup', up, true); addEventListener('pointercancel', up, true);
  setTimeout(up, 2000); // a lost pointerup never leaves one behind
}

function own<T>(p: Promise<T>, okOf: (v: T) => boolean = () => true, write = false): Promise<T> {
  const owner = tracker?.claim();
  if (!tracker || !owner) return p;
  const t = tracker;
  t.begin(owner, write);
  setTimeout(() => t.tick(), SHOW_AFTER + 5);
  setTimeout(() => t.tick(), READ_SHOW_AFTER + 5);
  p.then(v => t.end(owner, okOf(v), write), () => t.end(owner, false, write));
  return p;
}

// Lets work that isn't a fetch (a lazy import of a page) show on the control that started it.
export function busyWhile<T>(p: Promise<T>): Promise<T> { return own(p); }

// The page has already answered this click itself (a sent prompt stands in the list and its box
// is free again): the request behind it shows nothing on the control.
export function answered() { tracker?.release(); }

export function installBusy() {
  if (tracker || typeof document === 'undefined') return;
  tracker = new Tracker<Spot>(() => performance.now(), { show, done, idle });
  const t = tracker;
  const note = (target: EventTarget | null) => {
    const el = target instanceof Element ? target.closest(CONTROL) : null;
    if (el && (el.matches(SENDS) || opensPage(el.getAttribute('href')))) { t.release(); return; }
    if (el && !(el as HTMLButtonElement).disabled) t.clicked(spotOf(el));
  };
  addEventListener('pointerdown', press, true);
  addEventListener('click', e => note(e.target), true);
  addEventListener('change', e => note(e.target), true);
  // Enter in a one-line field sends it: the field is the control. A prompt box shows its own send (SENDS)
  addEventListener('keydown', e => {
    if (e.key !== 'Enter' || !(e.target instanceof HTMLElement)) return;
    if (e.target.matches('textarea, [data-prompt]') && isSend(e)) t.release();
    else if (e.target.matches('input')) t.clicked(spotOf(e.target));
  }, true);
  const orig = window.fetch.bind(window);
  const writes = (a: Parameters<typeof fetch>) => !/^(GET|HEAD)$/i.test(a[1]?.method ?? (a[0] instanceof Request ? a[0].method : 'GET'));
  window.fetch = ((...a: Parameters<typeof fetch>) => own(orig(...a), r => r.ok, writes(a))) as typeof fetch;
}
