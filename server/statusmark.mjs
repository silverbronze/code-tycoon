// A status the user set by hand on a finished task or a session of their own (the user, 2026-12-22:
// "let the user change the status of a session"). The statuses are those of the search's Status menu
// that a person can decide (searchfilter.mjs STATUS); Working and Unread are facts, not picks.
// A mark holds until the task or session works again: a newer turn says where it stands by itself.
// kv `status-mark:<key>` = { s, at }; key: 'task:<id>' or a session id.
import { kvGet, kvSet } from './db.mjs';

export const MARKS = ['needs', 'done', 'live', 'failed', 'stopped'];
// the key a task or a session is marked under
export const markKey = ({ task, sid }) => task ? 'task:' + task : sid || null;

// pure: the mark, if nothing happened after it was set. last: when it last worked (a run's start, a turn's end)
export const holds = (m, last) => !!m && MARKS.includes(m.s) && (m.at || 0) >= (last || 0) ? m.s : null;

export function markOf(key, last) { return key ? holds(kvGet('status-mark:' + key), last) : null; }
export function rawMark(key) { return key ? kvGet('status-mark:' + key) : null; }
// s '' (or null): as it ran, the mark goes
export function setMark(key, s, now = Date.now()) {
  if (!key) return { error: 'what to mark?' };
  if (s && !MARKS.includes(s)) return { error: 'unknown status' };
  kvSet('status-mark:' + key, s ? { s, at: now } : null);
  return { ok: true, key, status: s || null };
}
