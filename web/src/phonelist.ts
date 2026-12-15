// What a phone shows (pure: tested in test/). A phone is for two things: giving a task, and
// seeing what runs or waits on you. Finished work sits folded under "Finished tasks"; idle sessions, costs and stats stay on the desktop.

// Sessions on a phone: only those that wait on you or are working, each once.
// - ended, idle and "your turn" (finished a turn) sessions never show: a finished turn that asks
//   something shows as its reply card in the to-do instead (phoneReply)
// - a session of a running board task never shows: the task's own row does, the same one from the
//   moment the prompt was sent until it is done
// - a session already shown elsewhere on the same page (a reply card, a board task) is left out
type S = { id: string; state: 'needs-you' | 'working' | 'waiting' | 'idle' | 'ended'; since: number; task?: string | null };
const ORDER = ['needs-you', 'working'];

export function phoneSessions<T extends S>(list: T[], shownElsewhere: Set<string> = new Set()) {
  return list.filter(s => ORDER.includes(s.state) && !s.task && !shownElsewhere.has(s.id))
    .sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || b.since - a.since);
}

// Does a finished turn's last message ask the user something? Its last paragraph has a question
// or a request for a choice, or the message has a "Questions" heading. "X is done" does not, and
// neither does "X is done. Want me to also do Y?": an offer to do more is a finished job, not a
// decision (the phone lists those under Finished tasks).
const ASKING = /\b(let me know which|your call|up to you|which (one|option|of these)|please (confirm|choose|pick|decide|approve)|need(s)? (you|your))\b/i;
const OFFER = /^(and |also |or |if so,? )?(should I|shall I|want me to|do you want me to|would you like me to|if you('d| would)? like|if you want|let me know if|i can also|happy to|ready to)\b/i;
export function needsAnswer(md: string | null | undefined) {
  if (!md) return false;
  // code (fenced or inline) is not the session talking: `a?.b` or `x ? y : z` asks nothing
  const text = md.replace(/```[\s\S]*?(```|$)/g, ' ').replace(/`[^`\n]*`/g, ' ').trim();
  if (/^\s*#{1,6}\s*(open\s+)?questions?\b/im.test(text)) return true;
  const paras = text.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
  const last = paras[paras.length - 1] || '';
  return last.split(/(?<=[.!?])\s+/).map(s => s.replace(/^[\s*_>-]+/, '').trim())
    .some(s => !OFFER.test(s) && (/\?/.test(s) || ASKING.test(s)));
}

// A reply card on a phone shows only when it needs a decision: the session asked something,
// a follow-up waits on Allow / Deny, runs, or failed, or the card holds a draft or an error.
export function phoneReply(r: { text: string | null; asks: number; running: boolean; failed: boolean; draft: boolean; error: boolean }) {
  return r.asks > 0 || r.running || r.failed || r.draft || r.error || needsAnswer(r.text);
}

// Plan limits on a phone: nothing until one nears the end (at least `at` percent used).
export function limitWarning<L extends { percent: number }>(limits: L[] | null | undefined, at = 90) {
  return (limits || []).filter(l => l.percent >= at).sort((a, b) => b.percent - a.percent);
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

// The phone home has two tabs: Sessions (the task box, what runs) by default, To-do (Needs you,
// Finished tasks) when the link asks for it (#/todo: a notification of a question)
export type PhoneTab = 'sessions' | 'todo';
export const phoneTab = (hash: string): PhoneTab => /^#\/todo\/?$/.test(hash) ? 'todo' : 'sessions';
// The tab a changed address asks for; null when the address is another page. The home page is still
// on screen while that page's code loads, and taking any hash as its own put '#/' back in the
// address: Analytics then sat under '#/', and its Home link (to '#/') did nothing.
export const homeTab = (hash: string): PhoneTab | null => /^(#\/?)?$/.test(hash) || phoneTab(hash) === 'todo' ? phoneTab(hash) : null;
export const tabHash = (t: PhoneTab) => t === 'todo' ? '#/todo' : '#/';

// A task that waits for its project (the router wasn't sure: 'unrouted') or for the projects of
// a fan-out ('targets') carries its picker on its own row too: the Sessions tab lists the task
// as "Pick project", while the to-do with the same picker sits on the other tab.
export const rowPicker = (state: string): 'route' | 'targets' | null =>
  state === 'unrouted' ? 'route' : state === 'targets' ? 'targets' : null;
