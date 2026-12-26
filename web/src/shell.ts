// The app around the pages: which page an address opens, and how one takes the other's place. It knows
// no page: main.ts (the full app) and alone.ts (analytics alone, the public version) hand it theirs.
import './fonts';
import './styles.css';
import { core as api, live } from './core';
import { openedOf } from './searchquery';
import { guardFetch, loadedOr } from './line';
import { installBusy, busyWhile } from './busy';
import { installBeat } from './beat';
import { markEntry, firstEntry } from './nav';
import { installMotion, turnPage } from './motion';
import { installScrollHold } from './util';
import { lastPage, notePage } from './place';
import { watchKeyboard, letGo } from './keyboard';
import { PHONE_MQ, isPhone } from './phonemq';

export type View = { dispose(): void; focusWhenReady?(sid: string): void; showTab?(tab: string): void };
// key: the kind of page; id: which one of them (null: there is only one). An address that asks for the
// page on screen goes to `again`.
export type Found = {
  key: unknown; id?: string | null;
  depth: number;                     // going to a shallower page slides back
  beside?: boolean;                  // the lists and tabs stand beside it (Around)
  load?: () => Promise<any>;         // its code, when it is fetched on demand
  make: (parent: HTMLElement, code: any) => View;
  again?: (v: View) => void;
};
// an address that does something and then goes on to another one. mine(): nothing else was asked for since
export type Go = { go: (mine: () => boolean) => void };
export type Page = (hash: string, phone: boolean) => Found | Go | null;
// what stands around the pages on a desktop and follows them (the full app: the sidebar and the tabs)
export type Around = {
  // the page at `at` was asked for from the one at `from`: does it slide back? (null: by depth)
  open(at: string, from: string, beside: boolean): boolean | null;
  leave(from: unknown, to: unknown, at: string): void;
  // byUser: opened by the user, not come back by itself
  show(at: string, beside: boolean, byUser: boolean): void;
  still(at: string): boolean; // it takes the other's place without a turn
};

export function startShell(app: HTMLElement, pages: Page[], around: Around | null = null) {
  let view: View | null = null, viewId: string | null = null, viewKey: unknown = null, viewDepth = 0;
  let shownAt = ''; // the address of the page on screen
  let seq = 0;
  // the first page came by itself: a reload, a tab the browser brought back, or the phone's app where it was left
  const cameBySelf = () => !!was || (document as { wasDiscarded?: boolean }).wasDiscarded === true || !['navigate', undefined].includes((performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type);

  // the code of a page; gone with an older version of the app: the app is loaded anew (line.ts)
  // (no line at all: the page is opened once there is one)
  let missed = false;
  const code = <T>(p: Promise<T>) => busyWhile(loadedOr(p, () => location.reload(), { there: api.version }).catch(e => { missed = true; throw e; }));
  live.on(m => { if (m.type === 'connected' && missed) { missed = false; route(); } });

  async function route() {
    let f: Found | Go | null = null;
    for (const p of pages) if ((f = p(location.hash, isPhone()))) break;
    if (!f) return;
    if ('go' in f) { const my = ++seq; f.go(() => my === seq); return; }
    const at = f, id = f.id ?? null;
    // back on the page on screen: what was still on its way (a `go`, a page's code) is not wanted any more
    if (view && id === viewId && f.key === viewKey) { seq++; f.again?.(view); return; }
    const my = ++seq;
    const c = f.load ? await code(f.load()) : null;
    if (my === seq) show(at, id, () => at.make(app, c)); // else another route started while this one loaded
  }
  function show(f: Found, id: string | null, make: () => View) {
    const first = !view, at = location.hash, key = f.key, beside = !!f.beside && !isPhone();
    // not when the window only changed its width
    const byUser = !(first ? cameBySelf() : shownAt === at);
    const back = around?.open(at, shownAt, beside) ?? f.depth < viewDepth;
    around?.leave(viewKey, key, at);
    shownAt = at;
    viewId = id; viewKey = key; viewDepth = f.depth;
    const swap = () => {
      if (viewId !== id || viewKey !== key) return; // another page was asked for meanwhile
      const old = view;
      around?.show(at, beside, byUser);
      // the keyboard goes down before the box it types into goes: an iPhone that loses its focused
      // box with the keyboard up keeps the page scrolled under it and stops answering taps (the
      // session page's Back "froze everything", the user 2026-12-21; keyboard.ts puts the scroll back)
      letGo(document.activeElement);
      old?.dispose(); // first: the next page may take back the words this one kept (drafts.ts)
      view = make();
      // the first page fades in (opacity only: a transform here would become the containing block
      // of every position:fixed panel inside the page); the next ones slide (motion.ts)
      if (first) app.classList.add('vz-enter');
      (window as any).__view = view; // handy for debugging from the console
      dispatchEvent(new Event('vz-view')); // the mic docks into the new page's header (voice.ts)
      if (location.hash !== at) route(); // the address moved on while the old page was leaving
    };
    if (first || around?.still(at)) swap(); else turnPage(swap, back);
  }

  // what was opened, for the search's "Lately opened" (searchquery.ts openedOf)
  let lastOpened = '';
  const noteOpened = () => { const h = location.hash, o = h !== lastOpened && openedOf(h); lastOpened = h; if (o) api.rememberOpened(o); };
  window.addEventListener('hashchange', () => { markEntry(); notePage(); route(); noteOpened(); }); // back buttons return here (nav.ts)
  // turning a phone, or resizing a desktop window past the line, swaps the view
  // (the keyboard of a tablet makes the window short too: not while something is being typed)
  let phoneNow = isPhone();
  const turned = () => {
    const a = document.activeElement;
    if (matchMedia('(pointer: coarse)').matches && a && (/^(TEXTAREA|INPUT)$/.test(a.tagName) || a.hasAttribute('data-prompt'))) { a.addEventListener('blur', () => setTimeout(turned, 400), { once: true }); return; }
    if (isPhone() === phoneNow) return;
    phoneNow = isPhone(); viewKey = null; route();
  };
  matchMedia(PHONE_MQ).addEventListener('change', turned);
  // the phone had closed the app behind another one: it opens where it was, not on its first page
  const was = lastPage();
  if (was) history.replaceState(history.state, '', was);
  firstEntry(); // coming back to it later is not a page reached from inside the app (nav.ts)
  notePage();
  route();
  noteOpened();
  return { view: () => view };
}

// what every page counts on, once, before the first of them
export function installShell() {
  window.fetch = guardFetch(window.fetch.bind(window)); // no request waits for good on a dead line (line.ts); before busy.ts wraps it
  installBusy(); // press ripple + working sweep + ✓/✕ on any clicked control (busy.ts)
  installBeat(); // the fade of running labels survives redraws (beat.ts)
  installScrollHold(); // no redraw while the reader scrolls (util.ts)
  watchKeyboard(); // html.kb-open while a phone keyboard shows (keyboard.ts)
  installMotion(); // popups slide in and out, as the lists do (motion.ts)
}
// fetched while the first page sits idle, so opening it stays quick
export function warm(load: () => Promise<unknown>) {
  const go = () => { load().catch(() => {}); };
  if ('requestIdleCallback' in window) requestIdleCallback(go, { timeout: 4000 }); else setTimeout(go, 2000);
}
