// What state a board task is in, in words (pure: tested in test/tasklist.test.mjs). The board's
// rows and the desktop sidebar (sidebar.ts) read the same rules, so they never disagree.
import type { BoardTask, Reply } from './api';
import { waitsOnYou } from './phonelist';
import type { AnswerBar } from './answer';

// a task of several steps shows its plan on its page until it is finished
export const planShown = (t: Pick<BoardTask, 'steps' | 'state'>) => (t.steps?.length || 0) > 1 && t.state !== 'done';
export const STATE: Record<BoardTask['state'], string> = { routing: 'Finding project', unrouted: 'Pick project', targets: 'Pick projects', ready: 'Ready', queued: 'Queued', running: 'Working',
  'needs-you': 'Needs you', done: 'Done', failed: 'Failed', stopped: 'Stopped' };

// a task's own branch (git projects): where its merge into the main folder stands
export const unmerged = (t: BoardTask) => !!t.wt?.merge && !['merged', 'nothing'].includes(t.wt.merge.state);
export const canMerge = (t: BoardTask) => t.state === 'done' && !!t.wt?.merge && ['waiting', 'conflict', 'failed'].includes(t.wt.merge.state);
// a merge that needs the user: a conflict or failure at once, a wait (another task in the
// main folder, a moment of uncommitted changes) only once it has lasted 15 minutes
export const stuck = (t: BoardTask) => canMerge(t) && (t.wt!.merge!.state !== 'waiting' || Date.now() - (t.runs.at(-1)?.ended || t.updated) > 15 * 60e3);
export const waits = (t: BoardTask) => waitsOnYou(t.state, stuck(t));

// Only a task that never ran has a Delete: one with a session is history, and the app keeps that
// (server: remove() in board.mjs). ran: the light list, which leaves the runs out
export const canDelete = (t: Pick<BoardTask, 'state' | 'runs' | 'sid' | 'pending'> & { ran?: boolean }) =>
  !t.pending && t.state !== 'running' && !t.sid && !t.ran && !t.runs?.length;

export const SHIP_BUSY = ['queued', 'checking', 'shipping', 'restarting', 'verifying'];
export const shipBusy = (t: BoardTask) => !!t.ship && SHIP_BUSY.includes(t.ship.state);
// Finished, on every screen: nothing of it runs any more and nothing of it waits for the user. The
// desktop's sidebar and the phone's home count by this one rule, each task on its own.
export const taskNeeds = (t: BoardTask) => !t.pending && (waits(t) || t.open > 0 || t.state === 'done' && t.ship?.state === 'unconfirmed');
export const isFinished = (t: BoardTask) => !taskNeeds(t) && (t.state === 'failed' || t.state === 'stopped' || t.state === 'done' && !shipBusy(t));
// How far the work of something finished got, drawn as one small icon in its state label (landmark.ts):
// live: in use; committed: in the project's main branch, not known to be live; none: not in use yet.
// null: nothing to say (not finished, changed nothing, or no git to tell by)
export type Land = { at: 'live' | 'committed' | 'none'; tip: string };
const LIVE = 'Live: committed and in use';
export function landOf(t: BoardTask): Land | null {
  if (!isFinished(t) || !t.pid) return null;
  const s = t.ship, m = t.wt?.merge?.state;
  if (t.state !== 'done') return t.ran || t.runs.length ? { at: 'none', tip: 'Not live: its last run did not finish' } : null;
  if (m && m !== 'merged' && m !== 'nothing') return { at: 'none', tip: 'Not live: not merged into the main branch yet' };
  // a follow-up that changed nothing leaves what went out before as it was
  if (s?.state === 'live' || s?.state === 'nothing' && s.proof) return { at: 'live', tip: LIVE };
  if (s?.back?.ok) return { at: 'none', tip: 'Not live: the change was taken back out' };
  const failed = s?.state === 'failed' || s?.state === 'stopped';
  if (m === 'merged' || s?.shas?.length) return { at: 'committed', tip: failed ? 'Committed, not live: shipping did not finish' : s?.state === 'off' ? 'Committed, not live: shipping is off for this project' : 'Committed, not shipped from here' };
  return failed ? { at: 'none', tip: 'Not live: shipping did not finish' } : null;
}
// the same for a finished session of the user's own: nothing ships it, so whether it is live is not known
export function landOfReply(r: Pick<Reply, 'merge' | 'follow'>): Land | null {
  const m = r.merge;
  if (!m || m.kind === 'none' || r.follow?.state === 'running') return null;
  const n = m.kind === 'main' ? m.count : m.dirty;
  if (n) return { at: 'none', tip: `Not committed: ${n} file${n === 1 ? '' : 's'}` };
  if (m.kind === 'worktree' && m.ahead) return { at: 'committed', tip: `Committed on its own branch, not merged into ${m.base}` };
  return m.landed ? { at: 'committed', tip: 'Committed. It was not shipped from here, so Code Tycoon can’t tell if it is live' } : null;
}
export const LAND: Record<Land['at'], string> = { live: 'Live', committed: 'Committed', none: 'Uncommitted' };
// several projects in one card: as far as the one that is furthest behind
const FAR: Land['at'][] = ['none', 'committed', 'live'];
export function landOfAll(ts: BoardTask[]): Land | null {
  const all = ts.map(landOf).filter(l => !!l).sort((a, b) => FAR.indexOf(a.at) - FAR.indexOf(b.at));
  if (!all.length || !ts.every(isFinished)) return null;
  const n = all.filter(l => l.at === 'live').length;
  return { at: all[0].at, tip: n === all.length ? LIVE : `Live in ${n} of ${all.length} projects` };
}
// nothing of it runs: it stands in line, or waits for the running tasks before a restart
export const shipWaits = (t: BoardTask) => t.ship?.state === 'queued' || t.ship?.state === 'restarting' && !!t.ship.wait;
// what "Ship now" does to a waiting ship (server: shipNow() in board.mjs); null: it does not wait, or was told already
export function shipNowTip(t: BoardTask): string | null {
  if (!shipWaits(t) || t.ship!.now) return null;
  return t.ship!.state === 'queued' ? 'Ship it next, without waiting for running tasks'
    : 'Restart Code Tycoon now: running tasks are paused and go on by themselves after it';
}
// What Stop asks before it stops (stopask.ts); null: no Stop. Only a running task has one, not one
// that ships or waits to ship (the user, 2026-12-17)
export const stopAsk = (t: BoardTask): { title: string; text: string } | null =>
  t.state === 'running' ? { title: 'Stop this task?', text: 'Claude stops where it is. You can continue it later.' } : null;
export const canClose = (t: Pick<BoardTask, 'state' | 'pending'>) => !t.pending && t.state !== 'running' && t.state !== 'done';
// an open row's Details wait until it has stopped working (the user, 2026-12-16); a task's page has none
export const hasDetails = (t: Pick<BoardTask, 'state' | 'pending'>) => !t.pending && t.state !== 'running';
// what a ship in line waits for, in words
export function queuedLine(t: BoardTask) {
  const a = t.ship?.ahead, what = a ? `“${titleOf(a, 70)}”` : 'another task';
  return t.ship?.now ? `Ships next, when ${what} is done` : `Waits to ship: ${what} ships in this project first`;
}
// the state chip: a done task reads as shipping, live or not shipped
export function stateOf(t: BoardTask): [string, string] {
  const s = t.ship?.state;
  if (t.pending && (t.pid || t.analytics)) return ['routing', 'Starting'];
  if (t.state !== 'done') return [t.state, STATE[t.state]];
  if (shipWaits(t)) return ['queued', 'Waits to ship']; // not working yet: its label stays still
  if (s && SHIP_BUSY.includes(s)) return ['running', 'Shipping'];
  if (s === 'unconfirmed') return ['unconfirmed', 'Not shipped'];
  if (s === 'failed' || s === 'stopped') return ['failed', 'Not shipped'];
  const at = landOf(t)?.at;
  return ['done', at && at !== 'none' ? LAND[at] : STATE.done];
}
// the chip with the one state stateOf() leaves to its callers: done, but its branch did not merge
export const chipOf = (t: BoardTask): [string, string] => stuck(t) ? ['needs-you', 'Not merged'] : stateOf(t);

// the dot before the last line of a task's page (conv.ts): the same state as a colour
export const dotOf = (t: BoardTask): 'ok' | 'bad' | 'warn' | 'live' | 'none' => {
  const s = chipOf(t)[0];
  return s === 'done' ? 'ok' : s === 'failed' ? 'bad' : s === 'running' || s === 'routing' ? 'live' : s === 'queued' || s === 'ready' ? 'none' : 'warn';
};

// The message box at the foot of a task's page: what a send does now. say: into the running session;
// follow: its next turn; answer: the question above the box (answer.ts); wait: nothing can be sent yet (what is typed stays in the box).
// sendText: the button once something is typed
export type Bar = { kind: 'say' | 'follow' | 'wait' | 'answer'; send: string; sendText?: string; hint: string; bare?: boolean };
// A task that is not running, in words: what its box is for, and what its button does
export function nextOf(t: Pick<BoardTask, 'state'>) {
  return t.state === 'done'
    ? { title: 'Ask for more', why: 'Claude goes on in the same session and remembers what it did.', hint: 'Ask for a change or the next step', send: 'Send follow-up', sendText: 'Send follow-up' }
    : { title: 'Continue this task', why: (t.state === 'stopped' ? 'It was stopped before it finished.' : t.state === 'failed' ? 'Its last run ended before it finished.' : 'It is not finished yet.') + ' Claude picks up where it left off.',
      hint: 'Add a note first, or just press Continue', send: 'Continue', sendText: 'Send and continue' };
}
// A task at work: its page shows every call with its output, nothing folded (conv.ts, term.css).
// since: when this run started; note: the step of its plan. null: it does not work, its calls are folded
export type Term = { since: number | null; note: string };
export function termOf(t: Pick<BoardTask, 'state' | 'runs' | 'steps'> | null): Term | null {
  if (!t || t.state !== 'routing' && t.state !== 'running') return null;
  const run = t.state === 'running' ? t.runs.at(-1) : null, step = run?.step != null ? t.steps?.find(s => s.n === run.step) : null;
  return { since: run?.started ?? null, note: step ? `step ${step.n} of ${t.steps.length}: ${step.title}` : '' };
}
export function barOf(t: BoardTask, to: AnswerBar | null = null): Bar {
  if (to) return { kind: 'answer', ...to };
  if (t.state === 'running') return t.live ? { kind: 'say', send: 'Send', hint: 'Message it while it works: a correction, a detail it missed' }
    : { kind: 'wait', send: 'Send', hint: 'Your next message: it can be sent when this run is done' };
  if (t.open) return { kind: 'wait', send: 'Send', hint: 'First answer what it needs, right above' };
  if (!t.runs.length || t.pending || !['done', 'failed', 'stopped', 'needs-you'].includes(t.state)) return { kind: 'wait', send: 'Send', hint: 'Your next message: it can be sent once the task has started' };
  const { send, sendText, hint } = nextOf(t);
  return { kind: 'follow', send, sendText, hint };
}
// What a task's own page is about: the task, and the same change in its other projects (a fan-out).
// group.id is the id of the task the others were made from, so the page of that one keeps its address.
export const isOf = (t: BoardTask, id: string, one?: BoardTask | null) => t.id === id || !!t.group?.fan && t.group.id === (one?.group?.id ?? id);
export const ofTask = (tasks: BoardTask[], id: string) => { const one = tasks.find(t => t.id === id); return tasks.filter(t => isOf(t, id, one)); };
// a task in one line. Not just its first line: that is often only "For code tycoon:"
export const titleOf = (t: Pick<BoardTask, 'text'>, max = 140) => {
  const l = t.text.replace(/\s+/g, ' ').trim();
  return l.length > max ? l.slice(0, max - 1) + '…' : l;
};
