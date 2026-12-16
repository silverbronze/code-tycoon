// Words typed in a page's box and not sent yet, kept while the page is away: another tab is shown
// (tabs.ts), Back, a reload. Each page stashes its box as it goes and takes the words back when it
// is built again. A prompt on its way is not stashed, or it would come back and be sent twice.
const PRE = 'vz-draft:';
const live = new Set<() => void>();
let wired = false;

export function stash(key: string, text: string) {
  try { if (text.trim()) sessionStorage.setItem(PRE + key, text); else sessionStorage.removeItem(PRE + key); } catch { /* full or blocked: the words are only not kept */ }
}
export function unstash(key: string): string {
  try { const v = sessionStorage.getItem(PRE + key) || ''; sessionStorage.removeItem(PRE + key); return v; } catch { return ''; }
}
// save: called when the browser drops the page. Returns the page's own end: save, and stop listening
export function keepDraft(save: () => void) {
  if (!wired) { wired = true; addEventListener('pagehide', () => { for (const f of live) f(); }); }
  live.add(save);
  return () => { if (live.delete(save)) save(); };
}
