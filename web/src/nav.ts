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

// onclick for a back link: go back in history when there is an in-app page behind, otherwise let
// the link's own href (the parent page) do its job.
export function goBack(ev: Event, hist: Hist = history) {
  if (!cameFromApp(hist)) return;
  ev.preventDefault();
  hist.back();
}
