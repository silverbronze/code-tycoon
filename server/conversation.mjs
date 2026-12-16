// One session as a conversation, the way Claude Code shows it: your prompts, Claude's replies,
// and each tool call with what went in and what came back. Read straight from the session's
// transcript files (the DB only keeps what the city draws); Codex and Gemini sessions, whose
// files have other formats, fall back to the prompts and tool calls the indexer stored.
import fs from 'node:fs';
import path from 'node:path';
import { db } from './db.mjs';
import { findTranscript } from './paths.mjs';
import { cleanPrompt, redact, noiseLine } from './transcript.mjs';
import { isCodexFile } from './codex.mjs';
import { isGeminiFile } from './gemini.mjs';
import { boardTurn, withoutReport } from './boardprompt.mjs';

const CLIP = 4000;
const LONG_THOUGHT = 10e3;
// a fresh session started from the session page (handoff.mjs) opens with this line
export const MARK = '[Handoff from session ';

// the marked prompt, back into its parts (conversation.mjs)
export function parseHandoff(text) {
  if (!String(text).startsWith(MARK)) return null;
  const head = /^\[Handoff from session ([^:\]]+): "([^"\n]*)"\]/.exec(text);
  const brief = /<brief>\n?([\s\S]*?)\n?<\/brief>/.exec(text)?.[1] || '';
  const i = text.indexOf('[New request]\n');
  return { from: head?.[1] || null, title: head?.[2] || '', brief, text: i >= 0 ? text.slice(i + 14).trim() : '' };
}
function clip(s, n = CLIP) {
  s = String(s ?? '').replace(/\x1b\[[0-9;]*m/g, '').replace(/\r\n/g, '\n').replace(/^\n+|\s+$/g, '');
  return redact(s.length > n ? s.slice(0, n) + `\n… ${s.length - n} more characters` : s);
}
const one = s => String(s ?? '').replace(/\s+/g, ' ').trim();

// a path as the session would say it: relative to its folder when inside it
function relTo(p, cwd) {
  if (!p) return '';
  const a = String(p).replace(/\\/g, '/'), c = cwd ? String(cwd).replace(/\\/g, '/').replace(/\/$/, '') : '';
  return c && a.toLowerCase().startsWith(c.toLowerCase() + '/') ? a.slice(c.length + 1) : a;
}

// One tool_use block -> { name, title, input }: the line Claude Code shows, and the call's body.
export function toolView(b, cwd) {
  const name = b.name || 'tool', i = b.input || {};
  const p = relTo(i.file_path || i.notebook_path || i.path, cwd);
  switch (name) {
    case 'Read': return { name, title: p + (i.offset && i.limit ? ` (lines ${i.offset}-${Number(i.offset) + Number(i.limit) - 1})` : i.offset ? ` (from line ${i.offset})` : ''), input: '' };
    case 'Write': return { name, title: p, input: clip(i.content, 2500), lang: 'code' };
    case 'Edit': return { name, title: p, input: diff(i.old_string, i.new_string), lang: 'diff' };
    case 'MultiEdit': return { name, title: p, input: (i.edits || []).map(e => diff(e.old_string, e.new_string)).join('\n…\n'), lang: 'diff' };
    case 'NotebookEdit': return { name, title: p, input: clip(i.new_source, 2500), lang: 'code' };
    case 'Bash': case 'PowerShell': return { name, title: one(i.description) || one(i.command).slice(0, 120), input: clip(i.command, 3000), lang: 'shell' };
    case 'Grep': return { name, title: `"${one(i.pattern)}"` + (p ? ` in ${p}` : '') + (i.glob ? ` (${i.glob})` : ''), input: '' };
    case 'Glob': return { name, title: one(i.pattern) + (p ? ` in ${p}` : ''), input: '' };
    case 'WebFetch': return { name, title: one(i.url), input: clip(i.prompt, 1500) };
    case 'WebSearch': return { name, title: one(i.query), input: '' };
    case 'Agent': case 'Task': return { name: 'Agent', title: one(i.description) + (i.subagent_type ? ` (${i.subagent_type})` : ''), input: clip(i.prompt, 3000) };
    case 'Skill': return { name, title: one(i.skill) + (i.args ? ' ' + one(i.args).slice(0, 80) : ''), input: '' };
    case 'TodoWrite': return { name: 'Todos', title: `${(i.todos || []).length} items`, input: (i.todos || []).map(t => `${t.status === 'completed' ? '[x]' : t.status === 'in_progress' ? '[~]' : '[ ]'} ${one(t.content)}`).join('\n') };
    case 'AskUserQuestion': return { name: 'Question', title: one(i.questions?.[0]?.question), input: (i.questions || []).map(q => one(q.question) + '\n' + (q.options || []).map(o => '  - ' + one(o.label)).join('\n')).join('\n\n') };
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  const body = Object.keys(i).length ? clip(JSON.stringify(i, null, 2), 2500) : '';
  if (mcp) return { name: mcp[1].replace(/^claude_ai_/, '').replace(/^plugin_[^_]+_/, ''), title: mcp[2].replace(/_/g, ' '), input: body };
  return { name, title: '', input: body };
}
function diff(a, b) {
  const lines = (s, m) => String(s ?? '').split('\n').map(l => m + l);
  return clip([...lines(a, '- '), ...lines(b, '+ ')].join('\n'), 3000);
}

function resultOf(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map(b => b?.type === 'text' ? b.text : b?.type === 'image' ? '[image]' : '').filter(Boolean).join('\n');
  return '';
}

// What a finished call changed or read, counted before anything is clipped:
//   add/del lines of an edit (and its diff with the lines around it), created, rows of output
function factsOf(t, body, r) {
  const f = {}, p = Array.isArray(r?.structuredPatch) ? r.structuredPatch : null;
  if (p?.length) {
    const rows = p.map(x => x.lines || []);
    f.add = rows.flat().filter(l => l[0] === '+').length;
    f.del = rows.flat().filter(l => l[0] === '-').length;
    f.input = clip(rows.map(ls => ls.map(l => (l[0] || ' ') + ' ' + l.slice(1)).join('\n')).join('\n…\n'), 6000);
  } else if (t.tool === 'Write' && !t.err && typeof r?.content === 'string') f.add = r.content.replace(/\n$/, '').split('\n').length;
  if (r?.type === 'create') f.created = true;
  f.rows = body.trim() ? body.replace(/\s+$/, '').split('\n').length : 0;
  return f;
}
// how a failed call ended, in VS Code's words
function endOf(out) {
  if (/^The user doesn't want to (proceed|take this action)/.test(out)) return 'declined';
  if (/requested permissions? to|has been denied|permission .*denied/i.test(out.slice(0, 300))) return 'blocked';
  if (/^\[Request interrupted/.test(out)) return 'stopped';
  return 'failed';
}

// Claude Code transcript lines -> messages, in order.
//   { k: 'user', text }  { k: 'text', text, summed? }  { k: 'note', text }  { k: 'think', text, ms }
//   { k: 'tool', id, tool, name, title, input, out, err, end?, add?, del?, created?, rows? }
export function parseConversation(lines, cwd = null) {
  const out = [], tools = new Map();
  let lastMsg = null, board = false;
  for (const line of lines) {
    if (!line || line[0] !== '{' || noiseLine(line)) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.isSidechain) continue;
    const ts = Date.parse(o.timestamp) || null;
    cwd = o.cwd || cwd;
    if (o.type === 'system' && o.subtype === 'compact_boundary') { out.push({ k: 'note', ts, text: 'Conversation compacted' }); lastMsg = null; continue; }
    if (o.type === 'user') {
      const c = o.message?.content;
      if (Array.isArray(c)) for (const b of c) if (b?.type === 'tool_result') {
        const t = tools.get(b.tool_use_id);
        if (t) {
          const body = resultOf(b.content).replace(/^<tool_use_error>([\s\S]*)<\/tool_use_error>$/, '$1');
          t.out = clip(body); t.err = !!b.is_error;
          if (t.err) t.end = endOf(body);
          Object.assign(t, factsOf(t, body, o.toolUseResult));
        }
      }
      if (o.isMeta || (Array.isArray(c) && c.every(b => b?.type === 'tool_result'))) continue;
      const text = cleanPrompt(c);
      if (!text) continue;
      lastMsg = null;
      if (/^This session is being continued from a previous conversation/.test(text)) { out.push({ k: 'note', ts, text: 'Continued from an earlier conversation (summary sent to Claude)' }); continue; }
      if (/^\[Request interrupted by user/.test(text)) { out.push({ k: 'note', ts, text: 'Interrupted by you' }); continue; }
      const ho = parseHandoff(text);
      if (ho) { out.push({ k: 'handoff', ts, ...ho }); continue; }
      const bt = boardTurn(text);
      if (bt) {
        board = true;
        if (bt.text) out.push({ k: 'user', ts, text: bt.text });
        for (const n of bt.notes) out.push({ k: 'note', ts, text: n });
        continue;
      }
      out.push({ k: 'user', ts, text });
      continue;
    }
    if (o.type === 'attachment' && o.attachment?.type === 'queued_command' && o.attachment.commandMode === 'prompt') {
      const text = cleanPrompt(o.attachment.prompt);
      if (text) { out.push({ k: 'user', ts, text, queued: true }); lastMsg = null; }
      continue;
    }
    if (o.type !== 'assistant') continue;
    const m = o.message || {};
    for (const b of Array.isArray(m.content) ? m.content : []) {
      if (b?.type === 'text' && b.text?.trim()) {
        if (m.model === '<synthetic>' && /^No response requested/.test(b.text)) continue;
        // one reply is often written across several records: keep it one message
        if (lastMsg && lastMsg.mid === m.id && m.id) { lastMsg.text += '\n\n' + redact(b.text.trim()); continue; }
        lastMsg = { k: 'text', ts, text: redact(b.text.trim()), mid: m.id };
        out.push(lastMsg);
      } else if (b?.type === 'thinking') {
        // newer models write their updates between calls as a "thinking" block (thinkingDisplay
        // 'updates'): VS Code shows those as Claude's words, marked summarized. A thought kept
        // without its text shows only when it was a long one.
        const said = String(b.thinking || '').trim(), ms = Number(o.thinkingDurationMs) || null;
        if (said && o.thinkingDisplay === 'updates') out.push({ k: 'text', ts, text: redact(said), summed: true });
        else if (said || ms >= LONG_THOUGHT) out.push({ k: 'think', ts, text: clip(said, 6000), ms });
        else continue;
        lastMsg = null;
      } else if (b?.type === 'tool_use') {
        const t = { k: 'tool', ts, id: b.id, tool: b.name || 'Tool', ...toolView(b, cwd), out: null, err: false };
        tools.set(b.id, t); out.push(t); lastMsg = null;
      }
    }
  }
  // a reply with more tool calls after it in the same turn is a mid-task message, not the answer
  let work = false;
  for (let i = out.length - 1; i >= 0; i--) {
    const m = out[i];
    delete m.mid;
    if (board && m.k === 'text') { m.text = withoutReport(m.text); if (!m.text) { out.splice(i, 1); continue; } }
    if (m.k === 'user' || m.k === 'handoff' || m.k === 'note') work = false;
    else if (m.k === 'tool') work = true;
    else if (m.k === 'text' && work) m.mid = true;
  }
  return out;
}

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
