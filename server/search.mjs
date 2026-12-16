// Search in all chats (GET /api/search): every message of every session and everything on the task
// board. This side only tells the worker what exists (sessions, their files, the board's tasks)
// and puts names on what it finds; index and ranking are in searchindex.mjs, words in searchtext.mjs.
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { db } from './db.mjs';
import { DATA_DIR, claudeIds, findTranscript } from './paths.mjs';
import { withoutTwins } from './gemini.mjs';
import { searchTasks } from './board.mjs';

const FILE = process.env.CODETYCOON_DB ? process.env.CODETYCOON_DB.replace(/\.db$/, '') + '.search.db' : path.join(DATA_DIR, 'search.db');
const TIMEOUT = 20e3, FRESH = 2000;

const agentOf = slug => slug?.startsWith('codex:') ? 'codex' : slug?.startsWith('gemini:') ? 'gemini' : 'claude';
const lost = new Map(); // board sessions of untracked projects: sid -> transcript (or null, looked for again later)
function fileOf(sid) {
  const l = lost.get(sid);
  if (l && (l.file || Date.now() - l.at < 60e3)) return l.file;
  const file = findTranscript(sid) || null;
  lost.set(sid, { file, at: Date.now() });
  return file;
}

// One entry per session and per board task; a task's sessions are grouped under it.
export function sources() {
  const out = new Map(), files = new Map(), agents = new Set();
  for (const r of db.prepare('SELECT session_id s, file, slug FROM transcripts WHERE agent_id IS NULL').all()) {
    // a workflow's subagents (and its journal) were once indexed as sessions of their own
    if (claudeIds(r.file).agentId) { agents.add(r.s); continue; }
    const l = files.get(r.s) || [];
    l.push({ file: r.file, agent: agentOf(r.slug) });
    files.set(r.s, l);
  }
  for (const [s, l] of files) if (l.length > 1) { const keep = new Set(withoutTwins(l.map(f => f.file))); files.set(s, l.filter(f => keep.has(f.file))); }
  for (const s of db.prepare('SELECT id, project_id pid, title, last_prompt p, last_ts ts FROM sessions').all())
    if (files.has(s.id) || !agents.has(s.id)) out.set(s.id, { key: s.id, group: null, pid: s.pid, ts: s.ts, title: s.title || String(s.p || '').replace(/\s+/g, ' ').slice(0, 140) || null, files: files.get(s.id) || [] });
  for (const t of searchTasks()) {
    const key = 'task:' + t.id;
    out.set(key, { key, group: key, pid: t.pid, ts: t.updated, title: t.title, docs: t.docs, files: [] });
    for (const sid of t.sids) {
      const s = out.get(sid);
      if (s) { s.group = key; continue; }
      const f = fileOf(sid);
      if (f) out.set(sid, { key: sid, group: key, pid: t.pid, ts: t.updated, title: null, files: [{ file: f, agent: 'claude' }] });
    }
  }
  return [...out.values()];
}

let worker = null, sent = 0, n = 0;
const waiting = new Map();
function up() {
  if (worker) return worker;
  const w = worker = new Worker(new URL('./searchworker.mjs', import.meta.url), { workerData: { file: FILE } });
  sent = 0;
  const gone = why => {
    if (worker === w) worker = null; // the next search starts a new one
    for (const [id, p] of waiting) if (p.w === w) { waiting.delete(id); p.no(new Error(why)); }
  };
  w.on('message', m => { const p = waiting.get(m.id); if (!p) return; waiting.delete(m.id); if (m.error) p.no(new Error(m.error)); else p.ok(m.r); });
  w.on('error', e => { console.warn('[search]', e.message); gone(e.message); });
  w.on('exit', () => gone('the search stopped'));
  w.unref(); // after the listeners: adding one holds the process open again
  return w;
}
function freshSources() {
  if (Date.now() - sent < FRESH) return undefined;
  const s = sources();
  sent = Date.now();
  return s;
}

export async function search(q, { pid = null, limit = 30 } = {}) {
  const w = up(), id = ++n;
  const r = await new Promise((ok, no) => {
    const t = setTimeout(() => { waiting.delete(id); no(new Error('the search took too long')); }, TIMEOUT);
    waiting.set(id, { w, ok: v => { clearTimeout(t); ok(v); }, no: e => { clearTimeout(t); no(e); } });
    w.postMessage({ id, q: String(q), opts: { pid, limit: Math.min(Math.max(Number(limit) || 30, 1), 100) }, sources: freshSources() });
  });
  const names = new Map(db.prepare('SELECT id, name FROM projects').all().map(p => [p.id, p.name]));
  const tasks = new Map(searchTasks(true).map(t => ['task:' + t.id, t]));
  return { q, ...r, rows: r.rows.map(({ group, previews, ...x }) => {
    const t = tasks.get(group);
    // s: the session to open; in a task, of a preview (none: the words are the board's own)
    return { ...x, task: t ? t.id : null, s: t ? null : group, state: t?.state || null, project: names.get(x.pid) || t?.project || null,
      previews: previews.map(({ key, ...p }) => ({ ...p, s: key.startsWith('task:') ? null : key })) };
  }) };
}

// Builds the index in the background after the start, and keeps it close to what is said.
export function startSearch() {
  const tick = () => { try { const w = up(), s = freshSources(); if (s) w.postMessage({ sources: s }); } catch (e) { console.warn('[search]', e.message); } };
  setTimeout(tick, 20e3).unref(); // not during the startup backfill
  setInterval(tick, 60e3).unref();
}
