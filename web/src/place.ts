// Where you were on a page, kept through anything that builds the page anew: a reload (a browser
// that dropped a background tab, a phone that closed the app behind another one, the server's
// pull to reload), Back from a session, a turned phone, a task opened in a new tab. Each page
// makes one Place for the element that scrolls; after every draw it calls back(), and what was on
// screen returns to where it stood as soon as it is drawn again. A wheel, a touch or a key ends
// that: the reader goes first. The choice of the anchor is keepPlace()'s (util.ts).
import { anchorsIn } from './util';

// what is kept: the scroll position, the item it is anchored on and its distance from the top of
// the box, and what the page wants back with it (open rows, how many are shown)
export type Spot = { top: number; key: string | null; dy: number; end?: boolean; s?: any; at: number };
type Opts = { state?: () => unknown; end?: () => boolean; shared?: boolean };

const PRE = 'vz-place:';
const WAIT = 10e3;        // how long what was on screen may take to come
const SETTLE = 3e3;       // once there: how long it is held, while the rest above it still loads
const SHORT = 30 * 60e3;  // how long a place outlives its tab (phone app, sidebar)
const MAX = 60;           // places kept per tab
// the home-screen app starts as a new tab when the phone had closed it
const app = () => { try { return matchMedia('(display-mode: standalone)').matches || !!(navigator as any).standalone; } catch { return false; } };

export function readSpot(name: string, shared = false, now = Date.now()): Spot | null {
  const get = (s: Storage, max: number) => { const v = JSON.parse(s.getItem(PRE + name) || 'null') as Spot | null; return v && now - v.at < max ? v : null; };
  try { return get(sessionStorage, 24 * 3600e3) || (shared || app() ? get(localStorage, SHORT) : null); } catch { return null; }
}
export function writeSpot(name: string, v: Spot, shared = false) {
  const put = (s: Storage) => {
    s.setItem(PRE + name, JSON.stringify(v));
    const keys = Object.keys(s).filter(k => k.startsWith(PRE));
    if (keys.length <= MAX) return;
    const at = (k: string) => { try { return JSON.parse(s.getItem(k)!).at || 0; } catch { return 0; } };
    keys.map(k => [at(k), k] as const).sort((a, b) => a[0] - b[0]).slice(0, keys.length - MAX).forEach(x => s.removeItem(x[1]));
  };
  try { put(sessionStorage); if (shared || app()) put(localStorage); } catch { /* full or blocked: the place is only forgotten */ }
}
// the next visit starts at the top
export function forgetPlace(name: string) {
  for (const p of live) if (p.name === name) p.dead = true;
  try { sessionStorage.removeItem(PRE + name); localStorage.removeItem(PRE + name); } catch {}
}

const live = new Set<Place>();
const flush = () => { for (const p of live) p.save(); };
let wired = false;
function wire() {
  if (wired) return;
  wired = true;
  addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  for (const t of ['wheel', 'touchstart', 'pointerdown', 'keydown']) addEventListener(t, e => { for (const p of live) p.reader(e); }, { capture: true, passive: true });
}

export class Place {
  was: Spot | null;
  dead = false;
  private want: Spot | null = null;
  private until = 0;
  private soon = 0;
  private done = 0;
  // what is drawn without calling back() (a panel's own numbers) is seen too, before the paint
  private mo: MutationObserver | null = null;
  private onScroll = () => this.later();

  constructor(public name: string, private sc: HTMLElement, private o: Opts = {}) {
    wire();
    flush(); // the same page, built anew (a turned phone): its old self says where it was
    this.was = readSpot(name, o.shared);
    this.aim(this.was);
    live.add(this);
    sc.addEventListener('scroll', this.onScroll, { passive: true });
  }
  private aim(s: Spot | null) {
    this.stop();
    if (!s || s.end || !(s.top > 0)) return;
    this.want = s; this.until = Date.now() + WAIT;
    this.done = window.setTimeout(() => this.stop(), WAIT);
    // it is drawn where it belongs at once: a slide would be measured half-way (motion.ts)
    this.sc.setAttribute('data-still', '');
    this.mo = new MutationObserver(() => this.back());
    this.mo.observe(this.sc, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['style', 'hidden', 'open'] });
  }
  private stop() { clearTimeout(this.done); this.mo?.disconnect(); this.mo = null; if (this.want) this.sc.removeAttribute('data-still'); this.want = null; }
  // the box was off the page and lost its position
  again() { this.aim(readSpot(this.name, this.o.shared)); this.back(); }
  // the page starts at its end instead (a working conversation): what was open is still kept
  drop() { this.stop(); if (this.was) this.was = { ...this.was, top: 0, key: null, dy: 0, end: true }; }
  // on its way back to where it was
  get coming() { return !!this.want; }

  // after a draw
  back() {
    const w = this.want;
    if (!w) { this.later(); return; }
    const sc = this.sc, box = sc.getBoundingClientRect();
    if (!sc.isConnected || !box.height) return;
    const els = w.key == null ? [] : sc.querySelectorAll(`[data-key="${CSS.escape(w.key)}"]`);
    const el = els.length === 1 ? els[0] : null;
    const to = el ? sc.scrollTop + el.getBoundingClientRect().top - box.top - w.dy : w.top;
    if (Math.abs(sc.scrollTop - to) >= 1) sc.scrollTop = to;
    // found, and there is enough below it: there. Else more is on its way
    if (el && Math.abs(sc.scrollTop - to) < 2 && this.until > Date.now() + SETTLE) {
      this.until = Date.now() + SETTLE;
      clearTimeout(this.done); this.done = window.setTimeout(() => this.stop(), SETTLE);
    }
  }
  reader(e: Event) { if (this.want && (e.type === 'keydown' || e.type === 'pointerdown' || this.sc.contains(e.target as Node))) this.stop(); }

  private later() { if (!this.soon && !this.want) this.soon = window.setTimeout(() => { this.soon = 0; this.save(); }, 200); }
  save() {
    const sc = this.sc;
    if (this.want || this.dead || !sc.isConnected || !sc.clientHeight) return;
    const a = sc.scrollTop > 0 ? anchorsIn(sc, sc, 1)[0] : null, v = a?.getAttribute('data-key') ?? null;
    writeSpot(this.name, { top: sc.scrollTop, key: v, dy: a ? Math.round(a.getBoundingClientRect().top - sc.getBoundingClientRect().top) : 0,
      end: this.o.end?.() || undefined, s: this.o.state?.(), at: Date.now() }, this.o.shared);
  }
  // before the page goes; a newer one of the same name has taken over already
  dispose() {
    clearTimeout(this.soon);
    live.delete(this);
    this.mo?.disconnect(); clearTimeout(this.done);
    if (![...live].some(p => p.name === this.name)) this.save();
    this.sc.removeEventListener('scroll', this.onScroll);
  }
}

// The home-screen app always starts on "/": the page it was on, if that was a moment ago.
const PAGE = 'vz-page';
export function notePage() { if (app()) try { localStorage.setItem(PAGE, JSON.stringify({ hash: location.hash, at: Date.now() })); sessionStorage.setItem(PAGE, '1'); } catch {} }
export function lastPage(now = Date.now()): string | null {
  try {
    if (!app() || location.hash || sessionStorage.getItem(PAGE)) return null;
    const p = JSON.parse(localStorage.getItem(PAGE) || 'null');
    return p && now - p.at < SHORT && /^#\/./.test(p.hash) ? p.hash : null;
  } catch { return null; }
}
