// Which session goes on from which: a fresh session started from another one's page (handoff.mjs)
// is kept with the one it came from (kv `session-from:<new sid>`), so the lists nest it under that
// one and each page links to the other. A board task keeps the same on itself (`from`, board.mjs).
import { db, kvGet, kvSet } from './db.mjs';
import { tasksFrom, taskFrom } from './board.mjs';

export const cameFrom = (sid, { sid: from, title, prompt }) => kvSet('session-from:' + sid, { sid: from, title: title || '', prompt: String(prompt || '').slice(0, 1000), at: Date.now() });
// { sid, title, prompt, at } | null
export const fromOf = sid => kvGet('session-from:' + sid) || null;

const kids = db.prepare("SELECT k, v FROM kv WHERE k >= 'session-from:' AND k < 'session-from;' AND v LIKE ?");
const one = s => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 140);
// the session's page: what it goes on from, and what went on from it, the first one first
export function lineage(sid) {
  const f = taskFrom(sid) || fromOf(sid);
  const own = kids.all(`%"sid":${JSON.stringify(sid)}%`).map(r => ({ k: r.k, v: JSON.parse(r.v) })).filter(r => r.v?.sid === sid)
    .map(r => ({ task: null, sid: r.k.slice('session-from:'.length), title: one(r.v.prompt), at: r.v.at }));
  return { from: f ? { task: f.task || null, sid: f.sid, title: f.title } : null, next: [...tasksFrom(sid), ...own].sort((a, b) => a.at - b.at) };
}
// an open session as the lists show it: where it came from, and its prompt as its name until it has a title
export function withFrom(s) {
  const f = fromOf(s.id);
  return f ? { ...s, title: s.title || one(f.prompt), prompt: s.prompt || f.prompt, from: { task: null, sid: f.sid, title: f.title } } : s;
}
