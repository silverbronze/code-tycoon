// What state a board task is in, in words (pure: tested in test/tasklist.test.mjs). The board's
// rows and the desktop sidebar (sidebar.ts) read the same rules, so they never disagree.
import type { BoardTask } from './api';
import { waitsOnYou } from './phonelist';

export const STATE: Record<BoardTask['state'], string> = { routing: 'Finding project', unrouted: 'Pick project', targets: 'Pick projects', ready: 'Ready', queued: 'Queued', running: 'Running',
  'needs-you': 'Needs you', done: 'Done', failed: 'Failed', stopped: 'Stopped' };

// a task's own branch (git projects): where its merge into the main folder stands
export const unmerged = (t: BoardTask) => !!t.wt?.merge && !['merged', 'nothing'].includes(t.wt.merge.state);
export const canMerge = (t: BoardTask) => t.state === 'done' && !!t.wt?.merge && ['waiting', 'conflict', 'failed'].includes(t.wt.merge.state);
// a merge that needs the user: a conflict or failure at once, a wait (another task in the
// main folder, a moment of uncommitted changes) only once it has lasted 15 minutes
export const stuck = (t: BoardTask) => canMerge(t) && (t.wt!.merge!.state !== 'waiting' || Date.now() - (t.runs.at(-1)?.ended || t.updated) > 15 * 60e3);
export const waits = (t: BoardTask) => waitsOnYou(t.state, stuck(t));

export const SHIP_BUSY = ['queued', 'checking', 'shipping', 'restarting', 'verifying'];
export const shipBusy = (t: BoardTask) => !!t.ship && SHIP_BUSY.includes(t.ship.state);
// the state chip: a done task reads as shipping, live or not shipped
export function stateOf(t: BoardTask): [string, string] {
  const s = t.ship?.state;
  if (t.pending && (t.pid || t.analytics)) return ['routing', 'Starting'];
  if (t.state !== 'done' || !s) return [t.state, STATE[t.state]];
  if (s === 'live') return ['done', 'Live'];
  if (s === 'queued') return ['queued', 'Waits to ship']; // not working yet: its label stays still
  if (SHIP_BUSY.includes(s)) return ['running', 'Shipping'];
  if (s === 'unconfirmed') return ['unconfirmed', 'Not shipped'];
  if (s === 'failed' || s === 'stopped') return ['failed', 'Not shipped'];
  return ['done', 'Done'];
}
// the chip with the one state stateOf() leaves to its callers: done, but its branch did not merge
export const chipOf = (t: BoardTask): [string, string] => stuck(t) ? ['needs-you', 'Not merged'] : stateOf(t);

// The sidebar's list: every task, running or finished, the newest on top. The order is the time a
// task was given, never its last change, so a row stays where it is while its task works.
export const newestFirst = (tasks: BoardTask[]) => [...tasks].sort((a, b) => b.created - a.created || (a.group?.i ?? 0) - (b.group?.i ?? 0));
// The message box at the foot of a task's page: what a send does now. say: into the running session;
// follow: its next turn; wait: nothing can be sent yet (what is typed stays in the box).
export type Bar = { kind: 'say' | 'follow' | 'wait'; send: string; hint: string };
export function barOf(t: BoardTask): Bar {
  if (t.state === 'running') return t.live ? { kind: 'say', send: 'Send', hint: 'Message it while it works: a correction, a detail it missed' }
    : { kind: 'wait', send: 'Send', hint: 'Your next message: it can be sent when this run is done' };
  if (t.open) return { kind: 'wait', send: 'Send', hint: 'First answer what it needs, right above' };
  if (!t.runs.length || t.pending || !['done', 'failed', 'stopped', 'needs-you'].includes(t.state)) return { kind: 'wait', send: 'Send', hint: 'Your next message: it can be sent once the task has started' };
  return t.state === 'done' ? { kind: 'follow', send: 'Send follow-up', hint: 'A follow-up for the same session' } : { kind: 'follow', send: 'Continue', hint: 'Anything to add before it continues' };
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
