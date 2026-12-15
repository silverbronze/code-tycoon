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
    asks: [], summary: null, error: null, open: 0, group: null, after: null, wait: null, steps: [], pause: false, pending: true, analytics };
}

// the list to draw: prompts still on their way first (the server's copy wins once it is here),
// then the server's tasks, with what a click just started drawn over them
export function withPending(tasks: BoardTask[], pending: Iterable<BoardTask>, over?: Map<string, Partial<BoardTask>>): BoardTask[] {
  const here = new Set(tasks.map(t => t.id));
  return [...[...pending].filter(t => !here.has(t.id)).reverse(), ...(over?.size ? tasks.map(t => over.has(t.id) ? { ...t, ...over.get(t.id) } : t) : tasks)];
}

// what a click makes of a task, until the server says so itself; null = wait for the answer
export function guess(t: BoardTask, action: string, b: Record<string, unknown>, nameOf: (pid: string) => string | null): Partial<BoardTask> | null {
  const go: Partial<BoardTask> = { state: 'running', error: null, wait: null };
  if (action === 'run' || action === 'again') return go;
  if (action === 'route') return { ...go, pid: b.pid === '*' ? null : String(b.pid), project: b.pid === '*' ? 'All projects' : nameOf(String(b.pid)) };
  if (action === 'fan' && b.run !== false && Array.isArray(b.pids) && b.pids.length)
    return { ...go, project: b.pids.length === 1 ? nameOf(String(b.pids[0])) : b.pids.length + ' projects' };
  return null;
}

// a sent prompt on its way to its session: what happens right now, in two or three words
export function startStage(t: Pick<BoardTask, 'state' | 'pid' | 'runs' | 'pending' | 'ran' | 'analytics'>): string | null {
  if (t.state === 'routing') return t.pending && (t.pid || t.analytics) ? 'Starting' : 'Finding the project';
  if (t.state === 'running' && !t.runs.length && !t.ran) return 'Planning the work';
  return null;
}
