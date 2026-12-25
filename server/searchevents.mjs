// The sessions a filter of the chat search picks from what they did, not from what they said:
// the files they read or edited (file:), the commands they ran (ran:), the documents they wrote
// (docs). Read from the events table of the main database; called in the search's thread
// (searchworker.mjs), since a LIKE over every event takes about a second.
import { likeOf } from './searchfilter.mjs';

const DOC = /\.(md|markdown|html?|txt|pdf|csv)$/i;
const MAX = 3; // notes per session
const cut = (s, n = 90) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
// a path as the project names it, else its last three parts
const short = (p, root) => {
  p = String(p || '').replace(/\\/g, '/');
  const wt = /\/\.claude\/worktrees\/[^/]+\/(.+)$/.exec(p); // a board task's worktree: the path in the project
  if (wt) return wt[1];
  const r = String(root || '').replace(/\\/g, '/').replace(/\/$/, '');
  if (r && p.toLowerCase().startsWith(r.toLowerCase() + '/')) return p.slice(r.length + 1);
  return p.split('/').slice(-3).join('/');
};

// f: { file, ran, docs, pid } -> Map(session id -> notes: ['edited web/src/board.ts', …]), or null
// when f asks for none of them. A session must pass every filter given.
export function eventKeys(db, f) {
  const parts = [];
  const pid = f.pid ? ' AND project_id = $pid' : '';
  const arg = o => (f.pid ? { ...o, pid: f.pid } : o);
  if (f.file) parts.push(db.prepare(`SELECT session_id s, project_id root, kind, path FROM events WHERE kind IN ('write', 'read') AND lower(path) LIKE $p ESCAPE '\\'${pid} ORDER BY ts DESC`)
    .all(arg({ p: likeOf(f.file) })).map(r => [r.s, `${r.kind === 'write' ? 'edited' : 'read'} ${short(r.path, r.root)}`, r.kind === 'write']));
  if (f.ran) parts.push(db.prepare(`SELECT session_id s, detail FROM events WHERE kind = 'cmd' AND lower(detail) LIKE $p ESCAPE '\\'${pid} ORDER BY ts DESC`)
    .all(arg({ p: likeOf(f.ran) })).map(r => [r.s, 'ran ' + cut(r.detail)]));
  if (f.docs) parts.push(db.prepare(`SELECT session_id s, project_id root, path FROM events WHERE kind = 'write' AND tool = 'Write'${pid} ORDER BY ts DESC`)
    .all(arg({})).filter(r => DOC.test(r.path || '')).map(r => [r.s, 'wrote ' + short(r.path, r.root)]));
  if (!parts.length) return null;
  let out = null;
  for (const rows of parts) {
    const m = new Map();
    for (const [s, note, first] of rows) {
      if (!s) continue;
      const l = m.get(s) || [];
      // an edit says more than a read of the same file: it goes first
      if (!l.includes(note) && l.length < MAX * 2) first ? l.unshift(note) : l.push(note);
      m.set(s, l);
    }
    if (!out) { out = m; continue; }
    for (const s of [...out.keys()]) if (m.has(s)) out.set(s, [...out.get(s), ...m.get(s)]); else out.delete(s);
  }
  for (const [s, l] of out) out.set(s, [...new Set(l.filter(n => !(n.startsWith('read ') && l.includes('edited ' + n.slice(5)))))].slice(0, MAX));
  return out;
}
