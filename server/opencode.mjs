// OpenCode sessions. OpenCode (its terminal CLI and its desktop app) keeps them in a SQLite database,
// ~/.local/share/opencode/opencode.db, not in files. This writes each one out as a transcript in Claude
// Code's own format, <data dir>/opencode/<slug>/<session>.jsonl, so the indexer, the conversation, the
// search and the city read it like any other (OPENCODE_DIR is one of TRANSCRIPT_DIRS in paths.mjs). It is
// also our copy: a session deleted in OpenCode stays readable here.
//
// Two layouts, told apart by their tables:
//   1.x (npm opencode-ai)            session, message, part (one row per piece of a message)
//   2.x (npm @opencode/cli, desktop) session_v2, session_message (a message with its pieces inside)
// The database is only ever opened read-only, in a thread of its own (opencodeworker.mjs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { OPENCODE_DIR } from './paths.mjs';
import { boardTurn } from './boardprompt.mjs';
import { patchFiles } from './codex.mjs';

// the title of our own hidden runs (llm.mjs): never written out, deleted when they are over
export const HIDDEN_TITLE = 'Code Tycoon background job';
// Prefixed: the same folder's Claude Code sessions have a slug too, and this tells them apart
export const OPENCODE_SLUG = 'opencode--';
const slugOf = cwd => OPENCODE_SLUG + String(cwd).replace(/[^a-zA-Z0-9]/g, '-');
const CLIP = 60e3, STALE = 10 * 60e3;

export function opencodeDbs(env = process.env) {
  const dir = path.join(env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'opencode');
  if (env.OPENCODE_DB && env.OPENCODE_DB !== ':memory:') return [path.resolve(dir, env.OPENCODE_DB)].filter(f => fs.existsSync(f));
  // a release channel has a database of its own: opencode-beta.db
  try { return fs.readdirSync(dir).filter(f => /^opencode(-[\w.]+)?\.db$/.test(f)).map(f => path.join(dir, f)); } catch { return []; }
}

// ------------------------------------------------------------------ one tool call, in Claude Code's names
const NAMES = { bash: 'Bash', shell: 'Bash', read: 'Read', write: 'Write', edit: 'Edit', grep: 'Grep', glob: 'Glob', list: 'Glob', webfetch: 'WebFetch',
  websearch: 'WebSearch', codesearch: 'WebSearch', task: 'Agent', subagent: 'Agent', skill: 'Skill', todowrite: 'TodoWrite', question: 'AskUserQuestion' };
export const claudeTool = name => NAMES[name] || (/^(apply_patch|patch|multiedit)$/.test(name) ? 'Edit' : name || 'tool');
// -> [{ name, input }]: a patch is one call per file it touches
export function claudeCalls(tool, input, cwd) {
  const i = input && typeof input === 'object' ? input : {}, name = claudeTool(tool);
  const at = p => !p ? undefined : /^([A-Za-z]:[\\/]|[\\/])/.test(p) || !cwd ? p : path.posix.join(String(cwd).replace(/\\/g, '/'), String(p).replace(/\\/g, '/'));
  const file = at(i.filePath || i.path || i.file_path);
  switch (tool) {
    case 'apply_patch': case 'patch': {
      const files = patchFiles(i.patchText || i.patch || i.input);
      if (!files.length) break;
      return files.map(f => f.type === 'add' ? { name: 'Write', input: { file_path: at(f.path), content: f.content } }
        : { name: 'Edit', input: { file_path: at(f.path), old_string: side(f.unified_diff, '+'), new_string: side(f.unified_diff, '-') } });
    }
    case 'multiedit': return [{ name: 'MultiEdit', input: { file_path: file, edits: (i.edits || []).map(e => ({ old_string: e.oldString, new_string: e.newString })) } }];
    case 'read': return [{ name, input: { file_path: file, offset: i.offset, limit: i.limit } }];
    case 'write': return [{ name, input: { file_path: file, content: i.content } }];
    case 'edit': return [{ name, input: { file_path: file, old_string: i.oldString, new_string: i.newString } }];
    case 'bash': case 'shell': return [{ name, input: { command: i.command, description: i.description } }];
    case 'grep': return [{ name, input: { pattern: i.pattern, path: file, glob: i.include || i.glob } }];
    case 'glob': case 'list': return [{ name, input: { pattern: i.pattern || '*', path: file } }];
    case 'task': case 'subagent': return [{ name, input: { description: i.description, prompt: i.prompt, subagent_type: i.subagent_type || i.agent } }];
    case 'skill': return [{ name, input: { skill: i.name || i.id } }];
  }
  return [{ name, input: i }];
}
// one side of a diff: without the lines that start with `drop`
const side = (diff, drop) => String(diff || '').split('\n').filter(l => l[0] !== drop && !l.startsWith('@@')).map(l => l.slice(1)).join('\n');

// ------------------------------------------------------------------ both layouts -> one shape
// { id, role: 'user' | 'assistant', ts, text?, model, blocks: [{ id, type: 'text' | 'think' | 'tool', ts, text, done, tool, input, status, out }],
//   ended, finish, usage, error }
const usageOf = (tk, cost) => tk && { input_tokens: tk.input || 0, output_tokens: (tk.output || 0) + (tk.reasoning || 0),
  cache_read_input_tokens: tk.cache?.read || 0, cache_creation_input_tokens: tk.cache?.write || 0, ...(cost > 0 ? { cost_usd: cost } : {}) };
const modelOf = (prov, id) => prov && id ? `opencode/${prov}/${id}` : null;
const words = e => e ? String(e.data?.message || e.message || e.name || e.type || 'an error').replace(/\s+/g, ' ').slice(0, 600) : null;
const attached = files => files.map(f => `\n[Attached: ${f.filename || f.name || f.mime || 'a file'}]`).join('');

export function fromV1(m, parts) {
  const base = { id: m.id, role: m.role, ts: m.time?.created || 0 };
  if (m.role === 'user') return { ...base, text: parts.filter(p => p.type === 'text' && !p.synthetic && !p.ignored).map(p => p.text).join('\n') + attached(parts.filter(p => p.type === 'file')) };
  return { ...base, model: modelOf(m.providerID, m.modelID), ended: m.time?.completed || null, finish: m.finish, usage: usageOf(m.tokens, m.cost), error: words(m.error),
    blocks: parts.map(p => p.type === 'text' || p.type === 'reasoning' ? { id: p.id, type: p.type === 'text' ? 'text' : 'think', ts: p.time?.end || p.time?.start, text: p.text, done: !!p.time?.end }
      : p.type === 'tool' ? { id: p.callID || p.id, type: 'tool', ts: p.state?.time?.start, end: p.state?.time?.end, tool: p.tool, input: p.state?.input, status: p.state?.status,
        out: p.state?.status === 'error' ? p.state.error : p.state?.output } : null).filter(Boolean) };
}
export function fromV2(type, id, d) {
  const base = { id, role: type, ts: d.time?.created || 0 };
  if (type === 'user') return { ...base, text: String(d.text || '') + attached(d.files || []) };
  // the end of a turn: only a failed one has something to say
  if (type === 'idle') return d.outcome === 'failed' || d.error ? { ...base, role: 'assistant', model: null, blocks: [], ended: base.ts, finish: 'error', usage: null, error: words(d.error) || 'the turn failed' } : null;
  if (type !== 'assistant') return null;
  const textOf = c => (Array.isArray(c) ? c : []).map(x => x?.text || '').filter(Boolean).join('\n');
  return { ...base, model: modelOf(d.model?.providerID, d.model?.id), ended: d.time?.completed || null, finish: d.finish, usage: usageOf(d.tokens, d.cost), error: null, // told by `idle`
    blocks: (d.content || []).map((p, i) => p.type === 'text' || p.type === 'reasoning' ? { id: String(i), type: p.type === 'text' ? 'text' : 'think', ts: p.time?.completed, text: p.text, done: !!p.time?.completed }
      : p.type === 'tool' ? { id: p.id, type: 'tool', ts: p.time?.ran || p.time?.created, end: p.time?.completed, tool: p.name, input: p.state?.input, status: p.state?.status,
        out: p.state?.status === 'error' ? words(p.state.error) : textOf(p.state?.content) } : null).filter(Boolean) };
}

// ------------------------------------------------------------------ messages -> transcript lines
// Only what is finished is written, once: `have` holds the ids of the lines already there and gets the new
// ones. s: { id, cwd, version, sub, entry, cli } (entry, cli: another CLI's, antigravity.mjs). over: nothing more comes for this message (a later one is there, or
// it rested for long): what is unfinished in it is written as it is.
export function transcriptLines(s, m, have, over = false) {
  const out = [], iso = t => new Date(t || m.ts || 0).toISOString();
  const put = (id, ts, o) => {
    if (have.has(id)) return;
    have.add(id);
    // the order of the keys matters: transcript.mjs finds a tool result by the head of its line
    out.push(JSON.stringify({ type: o.type, ...o, uuid: id, sessionId: s.id, cwd: s.cwd, version: s.version, entrypoint: s.entry || 'opencode', ...(s.sub ? { isSidechain: true, agentId: s.sub } : {}), timestamp: iso(ts) }));
  };
  if (m.role === 'user') {
    const text = String(m.text || '').trim();
    // the board's own prompts are not the user's: the task says what they asked
    if (text) put(m.id, m.ts, { type: 'user', message: { role: 'user', content: text }, ...(boardTurn(text) ? { turnOrigin: 'sdk' } : { origin: { kind: 'human' } }) });
    return out;
  }
  const say = (id, ts, content, more = {}) => put(id, ts, { type: 'assistant', message: { id: m.id, role: 'assistant', model: m.model || '<synthetic>', content, ...more } });
  let settled = true;
  for (const [n, b] of m.blocks.entries()) {
    const last = n === m.blocks.length - 1;
    if (b.type !== 'tool') {
      if (!b.done && last && !m.ended && !over) { settled = false; break; }
      if (b.text?.trim()) say(`${m.id}:${b.id}`, b.ts, [b.type === 'text' ? { type: 'text', text: b.text } : { type: 'thinking', thinking: b.text }]);
      continue;
    }
    const ended = b.status === 'completed' || b.status === 'error';
    // its input still comes in
    if (!ended && b.status !== 'running' && !over) { settled = false; break; }
    const calls = b.calls || claudeCalls(b.tool, b.input, s.cwd), idOf = i => i ? `${b.id}:${i}` : b.id;
    say(`${m.id}:${b.id}`, b.ts, calls.map((c, i) => ({ type: 'tool_use', id: idOf(i), ...c })), { stop_reason: 'tool_use' });
    if (!ended) { settled &&= over; continue; }
    const text = String(b.out ?? ''), cut = text.length > CLIP ? text.slice(0, CLIP) + `\n… ${text.length - CLIP} more characters` : text;
    put(`${m.id}:${b.id}:r`, b.end || b.ts, { type: 'user', message: { role: 'user', content: calls.map((c, i) => ({ tool_use_id: idOf(i), type: 'tool_result', content: cut, is_error: b.status === 'error' })) } });
  }
  if (settled && (m.ended || over)) {
    const aborted = m.error && /abort|interrupt|cancel/i.test(m.error);
    say(m.id, m.ended || m.ts, m.error ? [{ type: 'text', text: aborted ? 'Stopped.' : `${s.cli || 'OpenCode'} stopped: ${m.error}` }] : [],
      { stop_reason: m.finish === 'tool-calls' && !m.error ? 'tool_use' : 'end_turn', ...(m.usage && m.model ? { usage: m.usage } : {}) });
  }
  return out;
}

// ------------------------------------------------------------------ the database, looked at again and again
export class OpencodeSync {
  constructor({ dir = OPENCODE_DIR, dbs = opencodeDbs } = {}) {
    this.dir = dir; this.dbs = dbs;
    this.state = path.join(dir, '.state.json'); // how far each database was read
    this.have = new Map();   // session -> ids of the lines its file has
    this.open = new Map();   // database -> sessions with a message still being written
    this.stamp = new Map();  // database -> its files' times at the last look
    try { this.seen = JSON.parse(fs.readFileSync(this.state, 'utf8')); } catch { this.seen = {}; }
  }
  // one look at every database; returns how many lines were written
  tick(now = Date.now()) {
    let n = 0;
    for (const file of this.dbs()) {
      const stamp = [file, file + '-wal'].map(f => { try { const s = fs.statSync(f); return s.mtimeMs + ':' + s.size; } catch { return ''; } }).join('|');
      const was = this.stamp.get(file);
      // unchanged: only what is unfinished may have become old enough to be written as it is
      if (was?.stamp === stamp && !(this.open.get(file)?.size && now - was.at > 60e3)) continue;
      let db;
      try {
        db = new DatabaseSync(file, { readOnly: true });
        db.exec('PRAGMA busy_timeout=2000');
        n += this.read(db, file, now);
        this.stamp.set(file, { stamp, at: now });
      } catch (e) { if (!/locked|busy/i.test(e.message)) { this.stamp.set(file, { stamp, at: now }); console.warn('[opencode]', file, e.message); } }
      finally { try { db?.close(); } catch {} }
    }
    return n;
  }
  read(db, file, now) {
    const has = t => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
    const layouts = [has('session_v2') && has('session_message') && { v: 2, ses: 'session_v2', msg: 'session_message' },
      has('session') && has('message') && has('part') && { v: 1, ses: 'session', msg: 'message' }].filter(Boolean);
    // a minute back: two processes write with their own clocks
    const since = (this.seen[file] || 0) - 60e3, todo = new Map();
    let top = this.seen[file] || 0;
    for (const l of layouts) for (const t of l.v === 1 ? ['message', 'part'] : [l.msg])
      for (const r of db.prepare(`SELECT session_id s, MAX(time_updated) t FROM ${t} WHERE time_updated > ? GROUP BY session_id`).all(since)) {
        top = Math.max(top, r.t);
        if (!todo.has(r.s)) todo.set(r.s, l); // moved from 1.x to 2.x: in both, the newer one counts
      }
    const open = this.open.get(file) || new Map();
    for (const [s, l] of open) if (!todo.has(s)) todo.set(s, l);
    let n = 0;
    for (const [sid, l] of todo) {
      const r = this.session(db, l, sid, now);
      n += r.lines;
      if (r.open) open.set(sid, l); else open.delete(sid);
    }
    this.open.set(file, open);
    // after the files: a crash in between only reads the same again
    const mark = open.size ? this.seen[file] || 0 : top;
    if (mark !== this.seen[file]) { this.seen[file] = mark; fs.mkdirSync(this.dir, { recursive: true }); fs.writeFileSync(this.state, JSON.stringify(this.seen)); }
    return n;
  }
  session(db, l, sid, now) {
    const none = { lines: 0, open: false };
    if (!/^[\w-]+$/.test(sid)) return none;
    const get = db.prepare(`SELECT id, parent_id, directory, title, version FROM ${l.ses} WHERE id=?`), s = get.get(sid);
    if (!s?.directory || s.title === HIDDEN_TITLE) return none;
    // a subagent's session goes under the one a person sees, as Claude Code keeps them
    let root = s;
    for (let i = 0; root.parent_id && i < 8; i++) { const p = get.get(root.parent_id); if (!p) break; root = p; }
    if (root.title === HIDDEN_TITLE) return none;
    const dir = path.join(this.dir, slugOf(root.directory));
    const file = root === s ? path.join(dir, sid + '.jsonl') : path.join(dir, root.id, 'subagents', `agent-${sid}.jsonl`);
    const have = this.known(sid, file), who = { id: root.id, cwd: s.directory, version: s.version, sub: root === s ? null : sid };
    const order = l.v === 2 ? 'seq' : 'time_created, id', rows = db.prepare(`SELECT id FROM ${l.msg} WHERE session_id=? ORDER BY ${order}`).all(sid);
    const one = db.prepare(`SELECT * FROM ${l.msg} WHERE id=?`), partsOf = l.v === 1 ? db.prepare('SELECT id, data FROM part WHERE message_id=? ORDER BY id') : null;
    const lines = [];
    let open = false;
    for (const [i, { id }] of rows.entries()) {
      if (have.has(id)) continue;
      const r = one.get(id);
      let m; try { const d = JSON.parse(r.data); m = l.v === 2 ? fromV2(r.type, id, d) : fromV1({ ...d, id }, partsOf.all(id).map(p => ({ ...JSON.parse(p.data), id: p.id }))); } catch { continue; }
      if (!m) { have.add(id); continue; }
      const over = i < rows.length - 1 || now - r.time_updated > STALE;
      lines.push(...transcriptLines(who, m, have, over));
      if (!have.has(id)) { if (over || m.role === 'user' && now - r.time_updated > 5000) have.add(id); else open = true; }
    }
    const title = root === s && s.title && !/^New session\b/i.test(s.title) ? s.title : null;
    if (title && have.title !== title && (lines.length || have.size)) { have.title = title; lines.push(JSON.stringify({ type: 'ai-title', aiTitle: title, sessionId: sid, cwd: s.directory })); }
    if (lines.length) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, lines.join('\n') + '\n'); }
    return { lines: lines.length, open };
  }
  // what a session's file holds already, read back once after a start
  known(sid, file) {
    let have = this.have.get(sid);
    if (have) return have;
    have = new Set();
    try {
      const text = fs.readFileSync(file, 'utf8');
      // a line cut off by a crash: close it, so the next one starts on its own
      if (text && !text.endsWith('\n')) fs.appendFileSync(file, '\n');
      for (const l of text.split('\n')) { let o; try { o = JSON.parse(l); } catch { continue; } if (o.uuid) have.add(o.uuid); if (o.aiTitle) have.title = o.aiTitle; }
    } catch {}
    this.have.set(sid, have);
    return have;
  }
}
