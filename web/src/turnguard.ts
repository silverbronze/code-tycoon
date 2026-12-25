// A page turn (motion.ts turnPage) runs inside the browser's view transition: until it is over the
// screen is a picture of the two pages and no tap reaches the page, and the next page is only made
// in its callback. iPhone Safari can stall one (right after its own swipe back, or with the
// keyboard going down): the page stood frozen and dead to taps until a reload (the user,
// 2026-12-21). So a turn has a deadline: after `ms` it is skipped, and the swap runs once, whatever
// the browser did with it. Pure, so a test can drive it with a fake transition and clock.
export type Turn = { ready: Promise<void>; finished: Promise<void>; skipTransition?: () => void };
type Later = (f: () => void, ms: number) => unknown;

export function guardedTurn(go: (f: () => void) => Turn, swap: () => void, ms: number, later: Later = setTimeout): Turn | null {
  let swapped = false;
  const once = () => { if (swapped) return; swapped = true; swap(); };
  let t: Turn;
  try { t = go(once); } catch { once(); return null; }
  let over = false;
  const end = () => { over = true; };
  t.finished.then(end, end);
  t.ready.catch(() => {}); // skipped: the swap still runs
  later(() => {
    if (!over) try { t.skipTransition?.(); } catch { /* already over */ }
    once();
  }, ms);
  return t;
}

// iOS draws its own slide for a swipe back (and forward); a view transition started on top of it
// is the one Safari stalls, and it would slide the page a second time anyway
export const ownSlide = (ios: boolean, sincePop: number) => ios && sincePop < 300;

// How a page turns. iOS never gets a view transition, guarded or not: even with the deadline above
// the Back arrow of a session's page left the whole app frozen on an iPhone (the user, 2026-12-21,
// the fourth report). There the next page slides in by itself (motion.ts) and the screen is never
// a picture. 'none' = just swap.
export function turnKind(ios: boolean, sincePop: number, canView: boolean): 'none' | 'slide' | 'view' {
  if (ios) return ownSlide(ios, sincePop) ? 'none' : 'slide';
  return canView ? 'view' : 'none';
}
