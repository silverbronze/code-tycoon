// A board task that is running is also an open session: on the phone it showed twice, once as a
// task and once as a session. Sessions win; a task is listed only while it has no open session
// (still being routed, queued, waiting on you, failed) and only until it is finished.
type T = { state: string; sid: string | null };

const GONE = new Set(['done', 'stopped']);

export function withoutSessions<X extends T>(tasks: X[], openSids: Iterable<string>, keepFinished = false): X[] {
  const open = new Set(openSids);
  return tasks.filter(t => !(t.sid && open.has(t.sid)) && (keepFinished || !GONE.has(t.state)));
}
