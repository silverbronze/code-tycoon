// What the desktop's sidebar lists (pure: tested in test/tasklist.test.mjs; drawn by sidebar.ts):
// board tasks and the user's own sessions alike, each once, in three parts: what needs the user,
// what works, what has finished.
import type { BoardTask, OpenSession, PermRequest, Reply } from './api';
import { chatHash, needsAnswer } from './phonelist';
import { taskHash } from './routes';
import { chipOf, isFinished, LAND, landOf, landOfReply, taskNeeds, titleOf, waits, type Land } from './taskstate';

// href null: a session Code Tycoon can't open (its project isn't tracked)
export type SideRow = { key: string; href: string | null; cls: string; label: string; project: string; title: string; full: string; at: number; i: number;
  asks?: boolean; // Claude waits for an answer right now
  land?: Land | null; // finished: committed, live, or neither
  unread?: boolean }; // finished, and not looked at yet (unread.ts)
export type SideList = { needs: SideRow[]; working: SideRow[]; finished: SideRow[] };

const endOf = (t: BoardTask) => t.ended ?? t.runs.at(-1)?.ended ?? t.updated;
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
      at: needs || done ? endOf(t) : t.created, i: t.group?.i ?? 0, asks: askedTasks.has(t.id), ...(!needs && done ? { land: landOf(t) } : null), ...(!needs && done && t.seen === false ? { unread: true } : null) });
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
    const pid = p?.pid || s?.pid || r?.pid, full = s?.title || r?.title || p?.title || s?.prompt || r?.prompt || 'Session ' + sid.slice(0, 8);
    out[part].push({ key: 's:' + sid, href: pid && (p || r || s?.tracked !== false) ? chatHash(pid, sid) : null,
      cls: part === 'needs' ? 'needs-you' : part === 'working' ? 'running' : 'done', label: part === 'needs' ? 'Needs you' : part === 'working' ? 'Working' : land ? LAND[land.at] : 'Finished', ...(land ? { land } : null),
      project: s?.project || r?.project || p?.project || '', title: titleOf({ text: full }), full: full.slice(0, 300), at: p?.at ?? (part === 'finished' || !s ? r!.at : s.since), i: 0, asks: !!p, ...(part === 'finished' && r!.seen === false ? { unread: true } : null) });
  }
  for (const l of Object.values(out)) l.sort((a, b) => b.at - a.at || a.i - b.i);
  return out;
}
