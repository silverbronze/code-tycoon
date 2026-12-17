// A prompt just sent shows as a task at once, before the server has answered: the box empties,
// its row stands in the list ("Finding project", or "Starting" when the project was picked), and
// the server's task takes the same row over, because the page picks the task's id (board.mjs
// create() takes it). Same for a click that starts a task: it reads as running right away.
// Pure (no DOM): tested in test/sending.test.mjs.
import type { PermMode, BoardTask } from './api';

// the server's id format: 10 hex digits. getRandomValues, not randomUUID: the app is also
// opened over plain http from a phone, where randomUUID does not exist.
export const newTaskId = () => [...crypto.getRandomValues(new Uint8Array(5))].map(b => b.toString(16).padStart(2, '0')).join('');

type New = { id: string; text: string; pid: string | null; project: string | null; mode: PermMode; now?: number; analytics?: 'plan' | 'api' | null };
export function pendingTask({ id, text, pid, project, mode, now = Date.now(), analytics = null }: New): BoardTask {
  return { id, text, created: now, updated: now, pid, project, root: null, route: null, mode, autoRun: true, state: 'routing', runs: [], sid: null, cost: 0,
    asks: [], summary: null, error: null, open: 0, group: null, after: null, wait: null, steps: [], pending: true, analytics };
}

// the list to draw: prompts still on their way first (the server's copy wins once it is here),
// then the server's tasks, with what a click just started drawn over them
export function withPending(tasks: BoardTask[], pending: Iterable<BoardTask>, over?: Map<string, Partial<BoardTask>>): BoardTask[] {
  const here = new Set(tasks.map(t => t.id));
  return [...[...pending].filter(t => !here.has(t.id)).reverse(), ...(over?.size ? tasks.map(t => over.has(t.id) ? { ...t, ...over.get(t.id) } : t) : tasks)];
}

// Sends a prompt until the server says yes or no. A lost answer (the connection dropped, the PC
// was too busy to reply in time) does not mean a lost prompt: the task often exists already, and
// putting the words back in the box made people send it twice. So the same id is sent again
// (create() in board.mjs answers with the task it has) and the row just stays. here(): the task
// arrived another way (a live message), nothing left to send.
const RETRY = [1e3, 2e3, 4e3, 8e3, 15e3, 30e3];
export async function sendTask(send: () => Promise<{ task: BoardTask }>, here: () => boolean, waits = RETRY): Promise<BoardTask | null> {
  for (let i = 0; ; i++) {
    try { return (await send()).task; } catch (e) {
      if (here()) return null;
      const s = (e as { status?: number }).status;
      if ((s && s >= 400 && s < 500) || i >= waits.length) throw e; // a real no, or out of tries
    }
    await new Promise(r => setTimeout(r, waits[i]));
    if (here()) return null;
  }
}

// Tells the sidebar (sidebar.ts) about a prompt the moment it is sent, and once the server has said
// yes (its task) or no (null); the page that sent it keeps its own list.
// lost: the words of a prompt that did not go out, for the task box of the home.
export type Lost = { id: string; text: string; pid: string | null; error: string };
export type SentNews = { sent: BoardTask } | { settled: string; task: BoardTask | null; lost?: Lost };
// what is on its way right now: the task's own page opens before the server has it (taskpage.ts)
export const outbox = new Map<string, BoardTask>();
let lost: Lost | null = null;
export const takeLost = () => { const l = lost; lost = null; return l; };
const hears = new Set<(e: SentNews) => void>();
export const onSent = (fn: (e: SentNews) => void) => { hears.add(fn); return () => { hears.delete(fn); }; };
export const tellSent = (e: SentNews) => {
  if ('sent' in e) outbox.set(e.sent.id, e.sent); else { outbox.delete(e.settled); if (e.lost) lost = e.lost; }
  for (const fn of hears) fn(e);
};

// A prompt that went back in the box: sent again unchanged it keeps its id, so it can't become
// a second task if the first try did reach the server.
export type Unsent = { id: string; text: string } | null;
export const idFor = (text: string, unsent: Unsent) => unsent?.text === text ? unsent.id : newTaskId();

// The server answered with another task than the one sent: the same prompt is already under way
// (sentAlready() in board.mjs). Says so, since the new row goes away again.
export const twinNote = (id: string, task: Pick<BoardTask, 'id'> | null) => task && task.id !== id ? 'You already sent this one. It is in the list below.' : '';

// what a click makes of a task, until the server says so itself; null = wait for the answer
export function guess(t: BoardTask, action: string, b: Record<string, unknown>, nameOf: (pid: string) => string | null): Partial<BoardTask> | null {
  const go: Partial<BoardTask> = { state: 'running', error: null, wait: null };
  if (action === 'run' || action === 'again') return go;
  // the last open answer sends the task back to work (not a failed ship's: "Leave it" ends it)
  if (action === 'answer') {
    const a = t.asks.find(x => x.id === b.ask);
    return t.state === 'needs-you' && a && !a.shipAsk && t.asks.every(x => x === a || x.answer != null) ? { ...go, open: 0 } : null;
  }
  if (action === 'route') return { ...go, pid: b.pid === '*' ? null : String(b.pid), project: b.pid === '*' ? 'All projects' : nameOf(String(b.pid)) };
  if (action === 'fan' && b.run !== false && Array.isArray(b.pids) && b.pids.length)
    return { ...go, project: b.pids.length === 1 ? nameOf(String(b.pids[0])) : b.pids.length + ' projects' };
  return null;
}

// a sent prompt on its way to its session: what happens right now, in two or three words
export function startStage(t: Pick<BoardTask, 'state' | 'pid' | 'runs' | 'pending' | 'ran' | 'analytics'> & { from?: object | null }): string | null {
  if (t.state === 'routing') return t.pending && (t.pid || t.analytics) ? 'Starting' : 'Finding the project';
  if (t.state === 'running' && !t.runs.length && !t.ran) return t.from && !('brief' in t.from) ? 'Writing a brief of the earlier session' : 'Planning the work';
  return null;
}
