// What the desktop's sidebar lists (pure: tested in test/tasklist.test.mjs; drawn by sidebar.ts):
// board tasks and the user's own sessions alike, each once, in three parts: what needs the user,
// what works, what has finished.
import type { BoardTask, OpenSession, PermRequest, Reply } from './api';
import { chatHash, needsAnswer } from './phonelist';
import { taskHash } from './routes';
import { kinKey, nestUnder, type Nested } from './nest';
import { chipOf, isFinished, LAND, landOf, landOfReply, taskNeeds, titleOf, waits, type Land } from './taskstate';

// href null: a session Code Tycoon can't open (its project isn't tracked)
export type SideRow = { key: string; href: string | null; cls: string; label: string; project: string; title: string; full: string; at: number; i: number;
  asks?: boolean; // Claude waits for an answer right now
  up?: string | null; from?: string; // the row it went on from in a fresh session, and that one's name
  land?: Land | null; // finished: committed, live, or neither
  unread?: boolean }; // finished, and not looked at yet (unread.ts)
export type SideList = { needs: SideRow[]; working: SideRow[]; finished: SideRow[] };

export const endOf = (t: BoardTask) => t.ended ?? t.runs.at(-1)?.ended ?? t.updated;
const replyNeeds = (r: Reply) => !!r.follow?.error || !!r.follow?.asks?.length || needsAnswer(r.text);
// a request no page of its own can show: the home keeps its card
export const homeless = (p: Pick<PermRequest, 'owner' | 'sid' | 'pid'>) => p.owner.kind !== 'task' && !(p.sid && p.pid);

export function sideList(tasks: BoardTask[], sessions: OpenSession[], replies: Reply[], perms: PermRequest[], now = Date.now()): SideList {
  const out: SideList = { needs: [], working: [], finished: [] };
  const asked = perms.filter(p => p.until > now);
  const askedTasks = new Set(asked.map(p => p.owner.kind === 'task' ? p.owner.id : ''));
  for (const t of tasks) {
    const needs = taskNeeds(t) || askedTasks.has(t.id), done = isFinished(t);
    const chip = chipOf(t);
    const [cls, label] = needs && !waits(t) && t.ship?.state !== 'unconfirmed' ? ['needs-you', 'Needs you'] : chip;
    out[needs ? 'needs' : done ? 'finished' : 'working'].push({ key: 't:' + t.id, href: taskHash(t.id), cls, label, project: t.project || '', title: titleOf(t), full: t.text.slice(0, 300),
      // while it works a row stays where the task was given; a finished one stands by when it ended
      at: needs || done ? endOf(t) : t.created, i: t.group?.i ?? 0, asks: askedTasks.has(t.id), ...(t.from ? { up: kinKey(t.from), from: t.from.title } : null), ...(!needs && done ? { land: landOf(t) } : null), ...(!needs && done && t.seen === false ? { unread: true } : null) });
  }
  // the user's own sessions: what is open now, the last reply of each finished turn, what Claude asks
  const own = new Map<string, { s?: OpenSession; r?: Reply; p?: PermRequest }>();
  const of = (sid: string) => own.get(sid) || own.set(sid, {}).get(sid)!;
  for (const s of sessions) if (!s.task) of(s.id).s = s;
  for (const r of replies) of(r.sid).r = r;
  for (const p of asked) if (p.owner.kind !== 'task' && !homeless(p)) of(p.sid!).p = p;
  for (const [sid, { s, r, p }] of own) {
    const works = s?.state === 'working' || r?.follow?.state === 'running';
    const part = p || s?.state === 'needs-you' ? 'needs' : works ? 'working' : !r ? null : replyNeeds(r) ? 'needs' : 'finished';
    if (!part) continue; // idle, or its last reply was OK'd
    const land = part === 'finished' ? landOfReply(r!) : null;
    const kin = s?.from || r?.from;
    const pid = p?.pid || s?.pid || r?.pid, full = s?.title || r?.title || p?.title || s?.prompt || r?.prompt || 'Session ' + sid.slice(0, 8);
    out[part].push({ key: 's:' + sid, href: pid && (p || r || s?.tracked !== false) ? chatHash(pid, sid) : null,
      cls: part === 'needs' ? 'needs-you' : part === 'working' ? 'running' : 'done', label: part === 'needs' ? 'Needs you' : part === 'working' ? 'Working' : land ? LAND[land.at] : 'Finished', ...(land ? { land } : null),
      project: s?.project || r?.project || p?.project || '', title: titleOf({ text: full }), full: full.slice(0, 300), at: p?.at ?? (part === 'finished' || !s ? r!.at : s.since), i: 0, asks: !!p, ...(kin ? { up: kinKey(kin), from: kin.title } : null), ...(part === 'finished' && r!.seen === false ? { unread: true } : null) });
  }
  for (const l of Object.values(out)) l.sort((a, b) => b.at - a.at || a.i - b.i);
  return out;
}

// The lists as they are drawn: a fresh session under the one it went on from. What needs the user
// stands alone in its box; the rest keeps together, so a thread is under Working while any of it works.
// The numbers beside the headings stay those of sideList(): each row counts for what it is itself.
export function threads(l: SideList): { working: Nested<SideRow>[][]; finished: Nested<SideRow>[][] } {
  const all = new Map([...l.needs, ...l.working, ...l.finished].map(r => [r.key, r])), alone = new Set(l.needs.map(r => r.key));
  // past one that stands in the box above, to the one before it
  const up = (r: SideRow) => { const seen = new Set<string>(); let k = r.up || null; while (k && alone.has(k) && !seen.has(k)) { seen.add(k); k = all.get(k)!.up || null; } return k; };
  const works = new Set(l.working.map(r => r.key));
  const t = nestUnder([...l.working, ...l.finished], r => r.key, up);
  return { working: t.filter(x => x.some(n => works.has(n.row.key))), finished: t.filter(x => !x.some(n => works.has(n.row.key))) };
}

// A thread folds under its first row (the user, 2026-12-18): a line under it says how many went on
// from it, the latest time and whether one is unread, and opens the rest as one drawer. A thread that
// works shows open, a finished one (the history) folded, one with the page on screen open; what the
// user picked wins. picked: root key -> open; here: the row on screen.
export type ThreadFold = { key: string; n: number; at: number; unread: boolean; open: boolean };
export function foldOf(t: Nested<SideRow>[], works: boolean, picked: ReadonlyMap<string, boolean>, here: (r: SideRow) => boolean): ThreadFold | null {
  if (t.length < 2) return null;
  const root = t[0].row, rest = t.slice(1).map(n => n.row);
  const open = picked.get(root.key) ?? (works || rest.some(here));
  return { key: root.key, n: rest.length, at: Math.max(...rest.map(r => r.at)), unread: rest.some(r => !!r.unread), open };
}
