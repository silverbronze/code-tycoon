// Which sessions a phone list shows, so each session shows up once (pure: tested in test/).
// - ended sessions never show
// - a session already shown elsewhere on the same page (a reply card in the to-do, a board
//   task's card) is left out of the session list
// - idle sessions (open, but untouched for a long while) fold into one line, not a card each
type S = { id: string; state: 'needs-you' | 'working' | 'waiting' | 'idle' | 'ended'; since: number };
const ORDER = ['needs-you', 'working', 'waiting', 'idle'];

export function phoneSessions<T extends S>(list: T[], shownElsewhere: Set<string> = new Set()) {
  const live = list.filter(s => s.state !== 'ended' && !shownElsewhere.has(s.id))
    .sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || b.since - a.since);
  return { cards: live.filter(s => s.state !== 'idle'), idle: live.filter(s => s.state === 'idle') };
}

// The page for one session on a phone: the conversation, never the project list it sits in.
export const chatHash = (pid: string, sid: string) => '#/p/' + encodeURIComponent(pid) + '/chat/' + encodeURIComponent(sid);

// A reply card on a phone starts folded (two lines and OK / Open) unless it needs the full card:
// blocked commands to allow, a follow-up running or failed, a draft or an error in it.
export function foldReply(r: { asks: number; running: boolean; failed: boolean; draft: boolean; error: boolean }, opened: boolean) {
  return !opened && !r.asks && !r.running && !r.failed && !r.draft && !r.error;
}

// A reply's Markdown as one plain line, for the folded card's two-line preview.
export function plainPreview(md: string, max = 240) {
  const t = md.replace(/```[\s\S]*?(```|$)/g, ' ').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '').replace(/[*_`|]+/g, '').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

// The session page's reply bar (chat.ts): the same OK / Commit / Merge a reply card in the
// to-do offers, so a session opened from its card can be finished right there.
type RM = { kind: 'worktree'; branch: string; base: string; dirty: number; ahead: number; can: boolean }
  | { kind: 'main'; branch: string; count: number; can: boolean } | { kind: 'none'; why: string; can: false };
export function replyBar(m: RM) {
  const n = (k: number, w: string) => k + ' ' + w + (k === 1 ? '' : 's');
  if (m.kind === 'worktree') return { line: m.dirty || m.ahead ? 'Its work is on branch ' + m.branch + ', not in ' + m.base : 'Nothing left to merge', merge: m.can ? 'Merge' : null };
  if (m.kind === 'main') return { line: m.count ? n(m.count, 'file') + ' not committed on ' + m.branch : 'Nothing left uncommitted', merge: m.can && m.count ? 'Commit' : null };
  return { line: m.why, merge: null };
}

// The phone home's three tabs. The open one is kept per browser tab (sessionStorage), so the
// back button from a session lands on the tab it was opened from; unknown values mean To-do.
export const TABS = ['todo', 'sessions', 'projects'] as const;
export type Tab = typeof TABS[number];
export const TAB_KEY = 'vz-phone-tab';
export const pickTab = (saved: string | null | undefined): Tab => (TABS as readonly string[]).includes(saved || '') ? saved as Tab : 'todo';
// the number on a tab: what waits on you (to-do), what runs (sessions); nothing on Projects
export const tabBadge = (tab: Tab, n: { todo: number; sessions: number }) => tab === 'projects' ? 0 : n[tab];
