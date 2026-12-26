// Antigravity CLI (`agy`) sessions. It keeps each conversation as a log of steps,
// ~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript_full.jsonl, which names neither the
// folder nor the parent; those are in conversation_summaries.db beside it. Like OpenCode's (opencode.mjs)
// they are written out as transcripts in Claude Code's format, <data dir>/antigravity/<slug>/<id>.jsonl, so
// every reader takes them as they are, and a conversation deleted in Antigravity stays readable here.
// Read only, in the thread that reads OpenCode's database (opencodeworker.mjs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { ANTIGRAVITY_DIR } from './paths.mjs';
import { transcriptLines } from './opencode.mjs';

export const ANTIGRAVITY_HOME = path.join(os.homedir(), '.gemini', 'antigravity-cli');
// the first line of our own hidden runs' prompts (llm.mjs): never written out, deleted when they are over
export const HIDDEN_MARK = '[Code Tycoon background job]';
// Prefixed, as OpenCode's: the same folder's Claude Code sessions have a slug too
export const ANTIGRAVITY_SLUG = 'antigravity--';
const STALE = 10 * 60e3, ID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;

// ------------------------------------------------------------------ one tool call, in Claude Code's names
export function antigravityCall(tool, args) {
  const a = args && typeof args === 'object' ? args : {};
  switch (tool) {
    case 'read_file': return { name: 'Read', input: { file_path: a.Path, offset: a.StartLine, limit: a.EndLine ? a.EndLine - (a.StartLine || 1) + 1 : undefined } };
    case 'write_file': return { name: 'Write', input: { file_path: a.Path, content: a.Content } };
    case 'edit_file': return Array.isArray(a.Edits) && a.Edits.length
      ? { name: 'MultiEdit', input: { file_path: a.Path, edits: a.Edits.map(e => ({ old_string: e.Target, new_string: e.Replacement })) } }
      : { name: 'Edit', input: { file_path: a.Path, old_string: a.Target, new_string: a.Replacement } };
    case 'run_command': return { name: 'Bash', input: { command: a.CommandLine, description: a.toolSummary } };
    case 'search_web': return { name: 'WebSearch', input: { query: a.query } };
    case 'invoke_subagent': return { name: 'Agent', input: { description: a.Role, prompt: a.Prompt, subagent_type: a.TypeName } };
    case 'update_steps': return { name: 'TodoWrite', input: { todos: (a.steps || []).map(s => ({ content: s.title, status: s.status === 'done' ? 'completed' : s.status })) } };
    case 'ask_question': return { name: 'AskUserQuestion', input: { questions: (a.questions || []).map(q => ({ question: q.question, multiSelect: !!q.is_multi_select, options: (q.options || []).map(label => ({ label })) })) } };
  }
  return { name: tool || 'tool', input: a };
}
// "gemini-4-neon-high" is the model and its level: "antigravity/gemini-4-neon" here (models.mjs lists it so)
export const antigravityModel = m => m ? 'antigravity/' + String(m).replace(/-(none|low|medium|high|xhigh|max)$/, '') : null;

// the model a conversation last ran on: a run on Antigravity's own default is not told which that is
export function lastModel(id, home = ANTIGRAVITY_HOME) {
  let text; try { text = fs.readFileSync(path.join(home, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl'), 'utf8'); } catch { return null; }
  for (const l of text.split('\n').reverse()) { let o; try { o = JSON.parse(l); } catch { continue; } if (o?.model) return antigravityModel(o.model); }
  return null;
}

// ------------------------------------------------------------------ steps -> messages (opencode.mjs's shape)
const said = s => (/<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/.exec(s)?.[1] ?? String(s || '')).trim();
// what a parent told its subagent comes as a message of the system
const told = s => /\bcontent=([\s\S]*?)\n?<\/SYSTEM_MESSAGE>/.exec(String(s || ''))?.[1].trim() || '';
const bare = s => String(s || '').replace(/^Created At: .*\n(Completed At: .*\n)?/, '');
// a call it may not make without asking ends the turn when nobody can be asked (`agy -p`)
export const REFUSED = /\buser denied permission\b/i;
export function fromSteps(cid, steps, sub = false) {
  const out = [];
  for (const [i, s] of steps.entries()) {
    const base = { id: `${cid}:${s.step_index}`, ts: Date.parse(s.created_at) || 0 };
    if (s.type === 'USER_INPUT') out.push({ ...base, role: 'user', text: said(s.content) });
    else if (sub && !i && s.type === 'SYSTEM_MESSAGE') out.push({ ...base, role: 'user', text: told(s.content) });
    else if (s.type === 'ERROR_MESSAGE') {
      // it tries again by itself: only an error nothing came after is one to show
      const next = steps[i + 1];
      if (!next || next.type === 'USER_INPUT') out.push({ ...base, role: 'assistant', model: null, blocks: [], ended: null, usage: null, error: String(s.error || 'an error').replace(/\s+/g, ' ').slice(0, 600) });
    } else if (s.type === 'PLANNER_RESPONSE') {
      const done = s.status !== 'RUNNING', blocks = [], calls = s.tool_calls || [];
      if (s.thinking) blocks.push({ id: 'think', type: 'think', ts: base.ts, text: s.thinking, done });
      if (s.content) blocks.push({ id: 'text', type: 'text', ts: base.ts, text: s.content, done });
      let refused = false;
      // the results are the next steps, in the order of the calls; nothing else ties them together
      for (const [k, c] of calls.entries()) {
        const r = steps.slice(i + 1, i + 2 + k).every(x => x.source === 'MODEL' && x.type !== 'PLANNER_RESPONSE') ? steps[i + 1 + k] : null;
        const failed = r && (r.error || r.status === 'ERROR' || r.exit_code > 0);
        if (REFUSED.test(r?.error || '')) refused = true;
        blocks.push({ id: `${cid.slice(0, 8)}-${s.step_index}-${k}`, type: 'tool', ts: base.ts, end: Date.parse(r?.created_at) || base.ts, calls: [antigravityCall(c.name, c.args)],
          status: !r || r.status === 'RUNNING' ? 'running' : failed ? 'error' : 'completed', out: r?.error || bare(r?.content) });
      }
      out.push({ ...base, role: 'assistant', model: antigravityModel(s.model), blocks, ended: done ? base.ts : null, finish: calls.length && !refused ? 'tool-calls' : 'stop', error: null,
        // its input_tokens leave the cached ones out, its output_tokens hold the thinking
        usage: s.input_tokens == null ? null : { input_tokens: s.input_tokens, output_tokens: s.output_tokens || 0, cache_read_input_tokens: s.cache_read_tokens || 0, cache_creation_input_tokens: 0 } });
    }
  }
  return out;
}

// ------------------------------------------------------------------ the folder, looked at again and again
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const folderOf = uris => { try { return fileURLToPath(JSON.parse(uris)[0]); } catch { return null; } };
export class AntigravitySync {
  constructor({ dir = ANTIGRAVITY_DIR, home = ANTIGRAVITY_HOME } = {}) {
    Object.assign(this, { dir, home, state: path.join(dir, '.state.json') });
    this.have = new Map();   // conversation -> ids of the lines its file has
    this.open = new Map();   // conversation -> when it was last read, unfinished
    this.seen = readJson(this.state) || {}; // conversation -> its log's time and size, all of it read
  }
  logs(id) { return path.join(this.home, 'brain', id, '.system_generated', 'logs'); }
  // one look at every conversation; returns how many lines were written
  tick(now = Date.now()) {
    let ids; try { ids = fs.readdirSync(path.join(this.home, 'brain')).filter(d => ID.test(d)); } catch { return 0; }
    const todo = [];
    for (const id of ids) {
      let st; try { st = fs.statSync(path.join(this.logs(id), 'transcript_full.jsonl')); } catch { continue; }
      const stamp = st.mtimeMs + ':' + st.size, open = this.open.get(id);
      // unchanged: only what is unfinished may have become old enough to be written as it is
      if (open ? open.stamp === stamp && now - open.at < 60e3 : this.seen[id] === stamp) continue;
      todo.push({ id, stamp, at: st.mtimeMs });
    }
    if (!todo.length) return 0;
    const row = this.rows();
    let n = 0, moved = false;
    for (const { id, stamp, at } of todo) {
      const r = this.session(id, row, now - at > STALE);
      n += r.lines;
      if (r.open) this.open.set(id, { stamp, at: now });
      else { this.open.delete(id); this.seen[id] = stamp; moved = true; }
    }
    // after the files: a crash in between only reads the same again
    if (moved) { fs.mkdirSync(this.dir, { recursive: true }); fs.writeFileSync(this.state, JSON.stringify(this.seen)); }
    return n;
  }
  // conversation -> { cwd, parent, title }
  rows() {
    const got = new Map(), last = readJson(path.join(this.home, 'cache', 'last_conversations.json')) || {};
    let db;
    try {
      db = new DatabaseSync(path.join(this.home, 'conversation_summaries.db'), { readOnly: true });
      db.exec('PRAGMA busy_timeout=2000');
      for (const r of db.prepare('SELECT conversation_id id, title, workspace_uris w, parent_conversation_id p FROM conversation_summaries').all())
        got.set(r.id, { cwd: folderOf(r.w), parent: r.p || null, title: r.title || null });
    } catch (e) { if (!/locked|busy|unable to open/i.test(e.message)) console.warn('[antigravity]', e.message); }
    finally { try { db?.close(); } catch {} }
    return id => {
      const r = got.get(id) || { cwd: null, parent: null, title: null };
      return r.cwd ? r : { ...r, cwd: Object.keys(last).find(k => last[k] === id) || null };
    };
  }
  // the log is also kept in pieces (logs/chunks): together they are whole even when the one file is cut
  steps(id) {
    const at = this.logs(id), files = [], by = new Map(), parts = path.join(at, 'chunks', 'transcript_full');
    try { files.push(...fs.readdirSync(parts).filter(f => f.endsWith('.jsonl')).sort().map(f => path.join(parts, f))); } catch {}
    for (const f of [...files, path.join(at, 'transcript_full.jsonl')]) {
      let text; try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
      // a step written twice: the later one counts
      for (const l of text.split('\n')) { let o; try { o = JSON.parse(l); } catch { continue; } if (Number.isInteger(o?.step_index)) by.set(o.step_index, o); }
    }
    return [...by.values()].sort((a, b) => a.step_index - b.step_index);
  }
  session(id, row, old) {
    const none = { lines: 0, open: false }, me = row(id), steps = this.steps(id);
    if (!steps.length) return { lines: 0, open: !old };
    let root = id;
    for (let i = 0, p = me.parent; p && i < 8; i++, p = row(p).parent) root = p;
    // a subagent whose parent is gone: one of our own hidden jobs', or deleted by the user
    if (root === id ? steps[0].type === 'SYSTEM_MESSAGE' : !fs.existsSync(this.logs(root))) return { lines: 0, open: root === id && !old };
    const first = (root === id ? steps : this.steps(root)).find(s => s.type === 'USER_INPUT');
    if (said(first?.content).startsWith(HIDDEN_MARK)) return none;
    // its folder is written down a moment after its first step
    if (!me.cwd) return { lines: 0, open: !old };
    const sub = root !== id, dir = path.join(this.dir, ANTIGRAVITY_SLUG + (row(root).cwd || me.cwd).replace(/[^a-zA-Z0-9]/g, '-'));
    const file = sub ? path.join(dir, root, 'subagents', `agent-${id}.jsonl`) : path.join(dir, id + '.jsonl');
    const have = this.known(id, file), who = { id: root, cwd: me.cwd, sub: sub ? id : null, entry: 'antigravity', cli: 'Antigravity' };
    const lines = [], msgs = fromSteps(id, steps, sub);
    let open = false;
    for (const [i, m] of msgs.entries()) {
      const over = i < msgs.length - 1 || old;
      lines.push(...transcriptLines(who, m, have, over));
      if (m.role !== 'user' && !have.has(m.id) && !over) open = true;
    }
    if (!sub && me.title && have.title !== me.title) { have.title = me.title; lines.push(JSON.stringify({ type: 'ai-title', aiTitle: me.title, sessionId: id, cwd: me.cwd })); }
    if (lines.length) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, lines.join('\n') + '\n'); }
    return { lines: lines.length, open };
  }
  // what a session's file holds already, read back once after a start
  known(id, file) {
    let have = this.have.get(id);
    if (have) return have;
    have = new Set();
    try {
      const text = fs.readFileSync(file, 'utf8');
      if (text && !text.endsWith('\n')) fs.appendFileSync(file, '\n'); // a line cut off by a crash
      for (const l of text.split('\n')) { let o; try { o = JSON.parse(l); } catch { continue; } if (o.uuid) have.add(o.uuid); if (o.aiTitle) have.title = o.aiTitle; }
    } catch {}
    this.have.set(id, have);
    return have;
  }
}
