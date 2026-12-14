// Click feedback for every button in the app, without touching each one.
//
// A click (or Enter in a box, or a changed select/checkbox) opens a short claim window. Any
// fetch() started inside it, and any promise handed to busyWhile() (a lazy page load), belongs
// to that control: if the work is still running after SHOW_AFTER ms, a spinner badge sits on
// the control and a thin bar runs along the top of the page until all of it settles, then a
// ✓ (or a red ✕ when a response failed) flashes on it.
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
  end(owner: T, ok: boolean) {
    const j = this.jobs.get(owner);
    if (!j) return;
    if (!ok) j.failed = true;
    if (--j.n > 0) return;
    this.jobs.delete(owner);
    // a read just clears (null): only a change of state earns a ✓ / ✕
    if (j.shown) this.hooks.done(owner, j.write ? !j.failed : null);
    this.hooks.idle(this.shownCount() > 0);
  }
  private shownCount() { let n = 0; for (const j of this.jobs.values()) if (j.shown) n++; return n; }
}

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
// else the same class at the same place, else the same place
function find(s: Spot): Element | null {
  if (s.el.isConnected) return s.el;
  let scope: Element | null = document.body;
  if (s.root) {
    const k = s.root.getAttribute('data-key')!;
    scope = [...document.querySelectorAll('[data-key]')].find(e => e.getAttribute('data-key') === k) ?? null;
    if (!scope) return null;
  }
  const same = [...scope.querySelectorAll(s.tag)];
  const hit = same.find(e => (e.textContent ?? '').trim() === s.text && (e.getAttribute('class') ?? '') === s.cls)
    ?? (same[s.idx] && (same[s.idx].getAttribute('class') ?? '') === s.cls ? same[s.idx] : null)
    ?? same[s.idx] ?? null;
  if (hit) s.el = hit;
  return hit;
}

let tracker: Tracker<Spot> | null = null;
let bar: HTMLElement | null = null;
let raf = 0;
const flashing = new Set<Spot>();

function place(s: Spot) {
  const el = find(s);
  const r = el?.getBoundingClientRect();
  const visible = !!r && (r.width > 0 || r.height > 0);
  for (const node of [s.ring, s.badge]) if (node) node.style.display = visible ? 'block' : 'none';
  if (!visible || !r || !el) return;
  if (s.ring) {
    Object.assign(s.ring.style, { left: r.left - 2 + 'px', top: r.top - 2 + 'px', width: r.width + 4 + 'px', height: r.height + 4 + 'px', borderRadius: getComputedStyle(el).borderRadius });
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
  s.ring = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'vz-busy-ring' }));
  s.badge = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'vz-busy-badge' }));
  place(s); kick();
}
function done(s: Spot, ok: boolean | null) {
  if (!s.badge) return;
  if (ok === null) { flashing.delete(s); drop(s); return; }
  s.ring?.remove(); s.ring = undefined;
  s.badge.className = 'vz-busy-badge ' + (ok ? 'ok' : 'bad');
  s.badge.textContent = ok ? '✓' : '✕';
  if (!ok) s.badge.title = 'That did not work';
  flashing.add(s); kick();
  setTimeout(() => { flashing.delete(s); drop(s); }, ok ? DONE_MS : DONE_MS * 3);
}
function idle(busy: boolean) {
  document.documentElement.classList.toggle('vz-busy', busy);
  if (busy && !bar) bar = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'vz-busy-bar' }));
  if (!busy && bar) { bar.remove(); bar = null; }
}

function own<T>(p: Promise<T>, okOf: (v: T) => boolean = () => true, write = false): Promise<T> {
  const owner = tracker?.claim();
  if (!tracker || !owner) return p;
  const t = tracker;
  t.begin(owner, write);
  setTimeout(() => t.tick(), SHOW_AFTER + 5);
  setTimeout(() => t.tick(), READ_SHOW_AFTER + 5);
  p.then(v => t.end(owner, okOf(v)), () => t.end(owner, false));
  return p;
}

// Lets work that isn't a fetch (a lazy import of a page) show on the control that started it.
export function busyWhile<T>(p: Promise<T>): Promise<T> { return own(p); }

export function installBusy() {
  if (tracker || typeof document === 'undefined') return;
  tracker = new Tracker<Spot>(() => performance.now(), { show, done, idle });
  const t = tracker;
  const note = (target: EventTarget | null) => {
    const el = target instanceof Element ? target.closest(CONTROL) : null;
    if (el && !(el as HTMLButtonElement).disabled) t.clicked(spotOf(el));
  };
  addEventListener('click', e => note(e.target), true);
  addEventListener('change', e => note(e.target), true);
  // Enter / Ctrl+Enter in a box sends it: the box is the control
  addEventListener('keydown', e => {
    if (e.key !== 'Enter' || !(e.target instanceof HTMLElement)) return;
    if (e.target.matches('input, textarea')) t.clicked(spotOf(e.target));
  }, true);
  const orig = window.fetch.bind(window);
  const writes = (a: Parameters<typeof fetch>) => !/^(GET|HEAD)$/i.test(a[1]?.method ?? (a[0] instanceof Request ? a[0].method : 'GET'));
  window.fetch = ((...a: Parameters<typeof fetch>) => own(orig(...a), r => r.ok, writes(a))) as typeof fetch;
}
