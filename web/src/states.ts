// The words and marks of a found task or session, for a row that only names them (searchrow.ts,
// landmark.ts). What a task's state is worked out from: taskstate.ts.
import type { BoardState } from './core';

export const STATE: Record<BoardState, string> = { routing: 'Finding project', unrouted: 'Pick project', targets: 'Pick projects', ready: 'Ready', queued: 'Queued', running: 'Working',
  'needs-you': 'Needs you', done: 'Done', failed: 'Failed', stopped: 'Stopped' };

// How far the work of something finished got, drawn as one small icon in its state label (landmark.ts):
// live: in use; committed: in the project's main branch, not known to be live; none: not in use yet.
// null: nothing to say (not finished, changed nothing, or no git to tell by)
export type Land = { at: 'live' | 'committed' | 'none'; tip: string };
