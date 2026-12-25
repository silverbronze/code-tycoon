// Search in all chats (GET /api/search): every message of every session and everything on the task
// board. This side only tells the worker what exists (sessions, their files, the board's tasks)
// and puts names on what it finds; index and ranking are in searchindex.mjs, words in searchtext.mjs.
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { db, DB_FILE, kvGet, kvSet } from './db.mjs';
import { DATA_DIR, claudeIds, findTranscript, agentOfSlug, isOpencodeFile } from './paths.mjs';
import { sessions as live } from './live.mjs';
import { plugs } from './plugs.mjs';
import { narrows, STATUS, isFinished, MARK_FOR, asMarked } from './searchfilter.mjs';
import { holds } from './statusmark.mjs';
import { withoutTwins } from './gemini.mjs';

const FILE = process.env.CODETYCOON_DB ? process.env.CODETYCOON_DB.replace(/\.db$/, '') + '.search.db' : path.join(DATA_DIR, 'search.db');
const TIMEOUT = 20e3, FRESH = 2000;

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
    l.push({ file: r.file, agent: agentOfSlug(r.slug) });
    files.set(r.s, l);
  }
  for (const [s, l] of files) if (l.length > 1) { const keep = new Set(withoutTwins(l.map(f => f.file))); files.set(s, l.filter(f => keep.has(f.file))); }
  for (const s of db.prepare('SELECT id, project_id pid, title, last_prompt p, last_ts ts FROM sessions').all())
    if (files.has(s.id) || !agents.has(s.id)) out.set(s.id, { key: s.id, group: null, pid: s.pid, ts: s.ts, title: s.title || String(s.p || '').replace(/\s+/g, ' ').slice(0, 140) || null, files: files.get(s.id) || [] });
  for (const t of plugs.searchTasks()) {
    const key = 'task:' + t.id;
    out.set(key, { key, group: key, pid: t.pid, ts: t.updated, title: t.title, docs: t.docs, files: [] });
    for (const sid of t.sids) {
      const s = out.get(sid);
      if (s) { s.group = key; continue; }
      const f = fileOf(sid);
      if (f) out.set(sid, { key: sid, group: key, pid: t.pid, ts: t.updated, title: null, files: [{ file: f, agent: isOpencodeFile(f) ? 'opencode' : 'claude' }] });
    }
  }
  return [...out.values()];
}

let worker = null, sent = 0, n = 0;
const waiting = new Map();
function up() {
  if (worker) return worker;
  const w = worker = new Worker(new URL('./searchworker.mjs', import.meta.url), { workerData: { file: FILE, main: DB_FILE } });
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

// The chats in a state (filter `state`): { keys: Set } (every one must be in it) or { skip: Set }.
// A board task by its own state, a session of the user's own by what live.mjs knows of it now;
// unread: a finished task not opened yet, or a session whose last turn was not opened.
function stateKeys(state) {
  const tasks = plugs.searchTasks(true).map(asMarked), boardSids = new Set(tasks.flatMap(t => t.sids));
  const now = new Set();
  const add = (pick, live) => {
    for (const t of tasks) if (pick(t)) now.add('task:' + t.id);
    for (const s of live ? [...liveSessions()] : []) if (!boardSids.has(s.id) && live(s)) now.add(s.id);
  };
  const st = STATUS[state];
  if (st) {
    add(st.task, st.live || null);
    // sessions of the user's own with a status set by hand: the mark, not what live.mjs knows
    const want = MARK_FOR[state] || [];
    for (const [sid, m] of ownMarks()) if (!boardSids.has(sid)) { if (want.includes(m) !== !!st.not) now.add(sid); else now.delete(sid); }
    if (st.not) return { skip: now };
  }
  else if (state === 'unread') {
    add(t => isFinished(t) && t.seen === false, null);
    const since = kvGet('unread-since') || 0, busy = new Set([...liveSessions()].filter(s => s.state === 'working' || s.state === 'needs-you').map(s => s.id));
    const seen = new Map(db.prepare("SELECT k, v FROM kv WHERE k >= 'reply-seen:' AND k < 'reply-seen;'").all().map(r => [r.k.slice(11), Number(r.v) || 0]));
    for (const s of db.prepare('SELECT s.id, s.last_ts FROM sessions s JOIN projects p ON p.id = s.project_id WHERE p.tracked = 1 AND s.last_ts > ? AND s.prompts > 0').all(since))
      if (!boardSids.has(s.id) && !busy.has(s.id) && (seen.get(s.id) || 0) < s.last_ts) now.add(s.id);
  }
  return { keys: [now] };
}
const liveSessions = () => live.values();
// sid -> the status the user set on it, while it holds (statusmark.mjs)
function ownMarks() {
  const out = new Map(), last = db.prepare('SELECT last_ts FROM sessions WHERE id=?');
  for (const r of db.prepare("SELECT k, v FROM kv WHERE k >= 'status-mark:' AND k < 'status-mark;'").all()) {
    const sid = r.k.slice(12);
    if (sid.startsWith('task:')) continue;
    const m = holds(JSON.parse(r.v), last.get(sid)?.last_ts || 0);
    if (m) out.set(sid, m);
  }
  return out;
}

// f: the filters (searchfilter.mjs); with any that narrows, the words may be left out
export async function search(q, f = {}, limit = 30) {
  const w = up(), id = ++n;
  const opts = { pid: f.pid || null, since: f.since || 0, who: f.who || null, where: f.where || null, cli: f.cli || null, sort: f.sort || null,
    file: f.file || null, ran: f.ran || null, docs: !!f.docs, browse: narrows(f), limit: Math.min(Math.max(Number(limit) || 30, 1), 100), ...(f.state ? stateKeys(f.state) : null) };
  const r = await new Promise((ok, no) => {
    const t = setTimeout(() => { waiting.delete(id); no(new Error('the search took too long')); }, TIMEOUT);
    waiting.set(id, { w, ok: v => { clearTimeout(t); ok(v); }, no: e => { clearTimeout(t); no(e); } });
    w.postMessage({ id, q: String(q), opts, sources: freshSources() });
  });
  const names = projectNames();
  const tasks = new Map(plugs.searchTasks(true).map(t => ['task:' + t.id, t]));
  return { q, ...r, projects: (r.projects || []).map(p => ({ ...p, name: names.get(p.pid) || null })), rows: r.rows.map(({ group, previews, ...x }) => {
    const t = tasks.get(group);
    // s: the session to open; in a task, of a preview (none: the words are the board's own)
    return { ...x, task: t ? t.id : null, s: t ? null : group, state: t?.state || null, project: names.get(x.pid) || t?.project || null, ...threadOf(t, group),
      previews: previews.map(({ key, ...p }) => ({ ...p, s: key.startsWith('task:') ? null : key })) };
  }) };
}
const projectNames = () => new Map(db.prepare('SELECT id, name FROM projects').all().map(p => [p.id, p.name]));
// what a found chat goes on from, and how many went on from it (lineage.mjs)
function threadOf(t, sid) {
  if (t) return t.from ? { from: { task: t.from.task, sid: t.from.sid, title: t.from.title || '' } } : {};
  try {
    const l = plugs.lineage(sid);
    return { ...(l.from ? { from: { task: l.from.task, sid: l.from.sid, title: l.from.title || '' } } : null), ...(l.next.length ? { next: l.next.length } : null) };
  } catch { return {}; }
}

// What the search shows before anything is typed: the last searches, the chats opened lately and the
// projects to pick from, the latest first (kv search-recent, search-opened; shared by every screen).
const KEEP = 8;
export function searchStart() {
  const names = projectNames(), tasks = new Map(plugs.searchTasks(true).map(t => [t.id, t]));
  const one = db.prepare('SELECT id, project_id pid, title, last_prompt p, last_ts ts FROM sessions WHERE id=?');
  const opened = (kvGet('search-opened') || []).map(o => {
    if (o.task) { const t = tasks.get(o.task); return t && { task: t.id, s: null, pid: t.pid, project: t.project || names.get(t.pid) || null, title: t.title, state: t.state, ts: o.at }; }
    const s = one.get(o.s);
    return s && { task: null, s: s.id, pid: s.pid, project: names.get(s.pid) || null, title: s.title || String(s.p || '').replace(/\s+/g, ' ').slice(0, 140) || null, state: null, ts: o.at };
  }).filter(Boolean).slice(0, KEEP);
  const projects = db.prepare(`SELECT p.id pid, p.name, MAX(s.last_ts) at FROM projects p JOIN sessions s ON s.project_id = p.id
    GROUP BY p.id HAVING SUM(s.prompts) > 0 OR MAX(p.tracked) = 1 ORDER BY at DESC LIMIT 100`).all().map(p => ({ pid: p.pid, name: p.name, at: p.at }));
  return { searches: kvGet('search-recent') || [], opened, projects };
}
// a search that was used (a result opened, or Enter): { q, f: { key: value } as in the address }
export function rememberSearch(q, f) {
  q = String(q || '').trim().slice(0, 200);
  const ff = {};
  for (const [k, v] of Object.entries(f && typeof f === 'object' ? f : {})) if (/^[a-z]{2,6}$/.test(k) && v != null && String(v).length) ff[k] = String(v).slice(0, 200);
  if (q.length < 2 && !Object.keys(ff).length) return;
  const same = o => o.q === q && JSON.stringify(o.f || {}) === JSON.stringify(ff);
  kvSet('search-recent', [{ q, f: ff, at: Date.now() }, ...(kvGet('search-recent') || []).filter(o => !same(o))].slice(0, KEEP));
}
export function forgetSearches() { kvSet('search-recent', []); }
// a task's or a session's page was opened: { task } or { s }
export function rememberOpened(o) {
  const task = typeof o?.task === 'string' ? o.task.slice(0, 100) : null, s = !task && typeof o?.s === 'string' ? o.s.slice(0, 100) : null;
  if (!task && !s) return;
  kvSet('search-opened', [{ task, s, at: Date.now() }, ...(kvGet('search-opened') || []).filter(x => (task ? x.task !== task : x.s !== s))].slice(0, KEEP * 2));
}

// Builds the index in the background after the start, and keeps it close to what is said.
export function startSearch() {
  const tick = () => { try { const w = up(), s = freshSources(); if (s) w.postMessage({ sources: s }); } catch (e) { console.warn('[search]', e.message); } };
  setTimeout(tick, 20e3).unref(); // not during the startup backfill
  setInterval(tick, 60e3).unref();
}
