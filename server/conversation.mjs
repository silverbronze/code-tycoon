// One session as a conversation, the way Claude Code shows it: your prompts, Claude's replies,
// and each tool call with what went in and what came back. Read straight from the session's
// transcript files (the DB only keeps what the city draws); Codex and Gemini sessions, whose
// files have other formats, fall back to the prompts and tool calls the indexer stored.
import fs from 'node:fs';
import path from 'node:path';
import { db } from './db.mjs';
import { findTranscript } from './paths.mjs';
import { isCodexFile } from './codex.mjs';
import { isGeminiFile } from './gemini.mjs';
import { parseConversation, one } from './convparse.mjs';
export { MARK, parseHandoff, toolView, parseConversation } from './convparse.mjs';

// Codex / Gemini: what the indexer kept (prompts and tool calls), no replies.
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

function filesOf(sid) {
  const fs1 = db.prepare('SELECT file FROM transcripts WHERE session_id=? AND agent_id IS NULL').all(sid).map(r => r.file).filter(f => fs.existsSync(f));
  if (fs1.length) return fs1;
  const f = findTranscript(sid);
  return f ? [f] : [];
}

// changes whenever a file of the session grows: the page asks with it and gets { same: true } back
export function conversationVersion(sid) {
  let v = 0;
  for (const f of filesOf(sid)) { try { const s = fs.statSync(f); v += s.size + Math.floor(s.mtimeMs); } catch {} }
  return String(v);
}

// The session, its last `limit` messages, and how many there are in all. known: what the board
// knows of a task's session (taskSession), for one that is not in the index (untracked project).
export function conversation(sid, { limit = 400, known = null } = {}) {
  const s = db.prepare('SELECT s.*, p.name project, p.root FROM sessions s LEFT JOIN projects p ON p.id = s.project_id WHERE s.id=?').get(sid);
  if (!s && !known) return null;
  const files = filesOf(sid);
  if (!s) {
    if (!files.length) return null;
    let msgs = [];
    try { msgs = parseConversation(fs.readFileSync(files[0], 'utf8').split('\n'), known.cwd); } catch {}
    if (!msgs.length) return null; // just created: no line of it yet
    return { session: { ...known, last: msgs.at(-1).ts || known.last, unindexed: true }, total: msgs.length, messages: msgs.slice(-limit), ver: conversationVersion(sid) };
  }
  const claude = files.filter(f => !isCodexFile(f) && !isGeminiFile(f));
  let msgs;
  if (claude.length) {
    msgs = [];
    for (const f of claude) {
      let txt; try { txt = fs.readFileSync(f, 'utf8'); } catch { continue; }
      msgs.push(...parseConversation(txt.split('\n'), s.cwd));
    }
    if (claude.length > 1) msgs.sort((a, b) => (a.ts || 0) - (b.ts || 0));
  } else msgs = fromDb(sid);
  const total = msgs.length;
  return {
    session: { id: s.id, pid: s.project_id, project: s.project || (s.root ? path.basename(s.root) : null), title: s.title, cwd: s.cwd, branch: s.branch,
      model: s.model, entrypoint: s.entrypoint, first: s.first_ts, last: s.last_ts, source: claude.length ? 'transcript' : 'index' },
    total, messages: msgs.slice(Math.max(0, total - limit)), ver: conversationVersion(sid),
  };
}
