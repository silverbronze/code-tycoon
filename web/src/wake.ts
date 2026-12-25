// The page comes back on screen: from another tab, another app, a phone that slept. One signal for
// everything that keeps state across that time (the keyboard, fingers on the glass, a press held, the
// live line). Chrome on an iPhone often fires no visibilitychange when its tabs are switched: the page
// is frozen and thawed while it says it was shown all along (phone-taps.log, 2026-12-22: stalls of 3
// to 15 minutes with hidden false, one with kb-open stuck and no keyboard). So a timer that comes
// back far too late counts as a wake as well, and so do pageshow and the window's focus.
// No DOM at import: node tests import the modules that use it.
const EVERY = 1000, SLEPT = 3000, ONCE = 1500;

// pure: a timer due every `every` ms came `gap` ms after the last one
export const slept = (gap: number, every: number) => gap - every > SLEPT;

type Fn = (ms: number, how: string) => void;
const fns: Fn[] = [];
let wired = false, hidAt = 0, blurAt = 0, lastWake = 0;

function wake(ms: number, how: string) {
  const now = Date.now();
  if (now - lastWake < ONCE) return; // one wake gives several of these at once
  lastWake = now;
  for (const f of fns) try { f(ms, how); } catch (e) { console.error(e); }
}

function wire() {
  // node tests stand in a bare `document`
  if (wired || typeof document === 'undefined' || typeof document.addEventListener !== 'function' || typeof addEventListener !== 'function') return;
  wired = true;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') { hidAt = Date.now(); return; }
    wake(hidAt ? Date.now() - hidAt : 0, 'visible');
  });
  addEventListener('pageshow', e => { if ((e as PageTransitionEvent).persisted) wake(60e3, 'pageshow'); });
  // a phone only: on a desktop going to another window and back is no sleep, and a slow read may go on
  if (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches) {
    addEventListener('blur', () => { blurAt = Date.now(); });
    addEventListener('focus', () => { const ms = blurAt ? Date.now() - blurAt : 0; if (ms > SLEPT) wake(ms, 'focus'); });
  }
  let last = Date.now();
  setInterval(() => {
    const now = Date.now(), gap = now - last;
    last = now;
    if (document.visibilityState === 'visible' && slept(gap, EVERY)) wake(gap, 'late');
  }, EVERY);
}

// fn(ms, how): back after `ms` (0 when unknown), told by `how` (visible, pageshow, focus, late)
export function onWake(fn: Fn) {
  fns.push(fn);
  wire();
  return () => { const i = fns.indexOf(fn); if (i >= 0) fns.splice(i, 1); };
}
