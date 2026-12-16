// Back buttons return to the page the user came from (the overview, the board, the city…), not a
// fixed parent page. Every in-app hash change marks the new history entry as "reached from inside
// the app"; the mark lives in history.state, so it survives back/forward. An entry opened directly
// (a pasted link, a reload) has no mark, and its back button falls back to its parent page.
type Hist = Pick<History, 'state' | 'replaceState' | 'back'>;

const MARK = 'vzFromApp';

export function markEntry(hist: Hist = history) {
  if (hist.state?.[MARK]) return;
  hist.replaceState({ ...(hist.state || {}), [MARK]: true }, '');
}

export function cameFromApp(hist: Hist = history): boolean { return !!hist.state?.[MARK]; }

// The phone's home search: its words stay with the history entry a found session was opened from,
// so Back finds the results again, once. Any other way to the home starts with the task box.
const WORDS = 'vzSearch';
export function keepSearch(q: string, hist: Hist = history) { hist.replaceState({ ...(hist.state || {}), [WORDS]: q }, ''); }
export function takeSearch(hist: Hist = history): string {
  const { [WORDS]: q, ...rest } = hist.state || {};
  if (q) hist.replaceState(rest, '');
  return q || '';
}

// onclick for a back link: go back in history when there is an in-app page behind, otherwise let
// the link's own href (the parent page) do its job.
export function goBack(ev: Event, hist: Hist = history) {
  if (!cameFromApp(hist)) return;
  ev.preventDefault();
  const href = (ev.currentTarget as HTMLAnchorElement | null)?.href, at = globalThis.location?.href;
  hist.back();
  // a restored tab or home-screen app keeps the mark but not the pages behind it: back() then
  // does nothing, so the link goes to the parent page after all
  if (href && at) setTimeout(() => { if (location.href === at) location.href = href; }, 500);
}
