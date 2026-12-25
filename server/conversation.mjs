// One session as a conversation, the way Claude Code shows it: your prompts, Claude's replies,
// and each tool call with what went in and what came back. Read straight from the session's
// transcript files (the DB only keeps what the city draws), whichever CLI wrote them, or from our
// copy when the CLI deleted its own (sessioncopy.mjs). With neither left, the prompts and tool
// calls the indexer stored are shown.
import fs from 'node:fs';
import path from 'node:path';
import { db } from './db.mjs';
import { findTranscript } from './paths.mjs';
import { withoutTwins } from './gemini.mjs';
import { readable } from './sessioncopy.mjs';
import { readMessages, loadMessages } from './convcache.mjs';
import { one } from './convparse.mjs';
import { findImage } from './convimage.mjs';
export { MARK, parseHandoff, toolView, parseConversation } from './convparse.mjs';

// What the indexer kept (prompts and tool calls), no replies.
function fromDb(sid) {
  const out = [];
  const tasks = db.prepare('SELECT id, ts, prompt FROM tasks WHERE session_id=? ORDER BY ts').all(sid);
  const evs = db.prepare("SELECT task_id, ts, kind, tool, path, target, detail FROM events WHERE session_id=? AND inferred=0 AND kind != 'prompt' ORDER BY ts LIMIT 20000").all(sid);
  const byTask = new Map();
  for (const e of evs) { const l = byTask.get(e.task_id) || []; l.push(e); byTask.set(e.task_id, l); }
  for (const t of tasks) {
    out.push({ k: 'user', ts: t.ts, text: t.prompt || '(no text)' });
    for (const e of byTask.get(t.id) || []) out.push({ k: 'tool', ts: e.ts, id: null, tool: e.tool || e.kind, name: e.tool || e.kind, title: one(e.detail || e.path || e.target), input: '', out: null, err: false });
  }
  return out;
}

const agentOf = slug => /^(codex|gemini):/.exec(slug || '')?.[1] || 'claude';
// [{ file, agent }]: file is where it can be read now
function filesOf(sid) {
  const rows = db.prepare('SELECT file, slug FROM transcripts WHERE session_id=? AND agent_id IS NULL').all(sid);
  const keep = new Set(withoutTwins(rows.map(r => r.file)));
  const have = rows.filter(r => keep.has(r.file)).map(r => ({ file: readable(r.file), agent: agentOf(r.slug) })).filter(r => r.file);
  if (have.length) return have;
  const f = findTranscript(sid);
  return f ? [{ file: f, agent: 'claude' }] : [];
}

// changes whenever a file of the session grows: the page asks with it and gets { same: true } back
export const conversationVersion = sid => versionOf(filesOf(sid));
function versionOf(files) {
  let v = 0;
  for (const f of files) { try { const s = fs.statSync(f.file); v += s.size + Math.floor(s.mtimeMs); } catch {} }
  return String(v);
}

// Reads the session's files in a thread when that is a long read, so that conversation() right
// after it finds them read: await it first wherever a page waits (opening a session).
export async function warmConversation(sid, known = null) {
  const s = db.prepare('SELECT cwd FROM sessions WHERE id=?').get(sid);
  if (!s && !known) return;
  const files = filesOf(sid);
  await Promise.all((s ? files : files.slice(0, 1)).map(f => loadMessages(f, s ? s.cwd : known.cwd).catch(() => null)));
}

// The session, its last `limit` messages, and how many there are in all. known: what the board
// knows of a task's session (taskSession), for one that is not in the index (untracked project).
export function conversation(sid, { limit = 400, known = null } = {}) {
  const s = db.prepare('SELECT s.*, p.name project, p.root FROM sessions s LEFT JOIN projects p ON p.id = s.project_id WHERE s.id=?').get(sid);
  if (!s && !known) return null;
  // the version first: a line written while the file is read is then asked for again, not missed
  const files = filesOf(sid), ver = versionOf(files);
  if (!s) {
    if (!files.length) return null;
    let msgs = [];
    try { msgs = readMessages(files[0], known.cwd); } catch {}
    if (!msgs.length) return null; // just created: no line of it yet
    return { session: { ...known, last: msgs.at(-1).ts || known.last, unindexed: true }, total: msgs.length, messages: msgs.slice(-limit), ver };
  }
  let msgs;
  if (files.length) {
    msgs = [];
    for (const f of files) try { msgs = msgs.concat(readMessages(f, s.cwd)); } catch {}
    if (files.length > 1) msgs.sort((a, b) => (a.ts || 0) - (b.ts || 0));
  } else msgs = fromDb(sid);
  const total = msgs.length;
  return {
    session: { id: s.id, pid: s.project_id, project: s.project || (s.root ? path.basename(s.root) : null), title: s.title, cwd: s.cwd, branch: s.branch,
      model: s.model, entrypoint: s.entrypoint, first: s.first_ts, last: s.last_ts, source: files.length ? 'transcript' : 'index' },
    total, messages: msgs.slice(Math.max(0, total - limit)), ver,
  };
}

// { type, bytes } of image n in the result of call `ref` of this session (convimage.mjs), or null.
// Claude Code files only: Codex and Gemini tool results are read as text (docs/session-sources.md).
export async function sessionImage(sid, ref, n) {
  for (const f of filesOf(sid)) if (f.agent === 'claude') {
    const im = await findImage(f.file, ref, n).catch(() => null);
    if (im) return im;
  }
  return null;
}
