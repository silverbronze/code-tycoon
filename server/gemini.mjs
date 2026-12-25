// Google Gemini CLI sessions. Gemini writes one JSONL file per session to
// ~/.gemini/tmp/<project>/chats/session-<time>-<id8>.jsonl (subagents: chats/<parent id>/<id>.jsonl),
// and tmp/<project>/.project_root names the project folder. This turns its records into the
// same items the Claude Code parser produces. The format is undocumented: unknown records are
// ignored rather than fatal.
//
// The file is an append log. A message is written again under the same `id` each time it
// changes (tool calls go from "scheduled" to "success"), so items are emitted once per tool
// call id and results once per finished call. `$set` (metadata), `$patch` (late tool results)
// and `$rewindTo` lines follow the same idea.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { HOME, norm, key, slugFor } from './paths.mjs';
import { cleanPrompt, toolItems } from './transcript.mjs';

export const GEMINI_HOME = path.join(process.env.GEMINI_CLI_HOME || HOME, '.gemini');
export const GEMINI_DIR = path.join(GEMINI_HOME, 'tmp');
const geminiKey = key(GEMINI_DIR) + '/';

export const isGeminiFile = f => !!key(f)?.startsWith(geminiKey) && /[\\/]chats[\\/]/.test(f);
// transcripts.slug for a Gemini project: one per cwd, never equal to a ~/.claude/projects folder name
export const geminiSlug = cwd => 'gemini:' + slugFor(cwd);

// Before the JSONL log a session was one JSON object, session-<time>-<id8>.json. Resuming such a
// session writes a .jsonl beside it with everything in it: then only that one is read.
const OLD = /^session-.+\.json$/i;
const sameAs = f => f.replace(/\.jsonl?$/i, '').toLowerCase();
export function withoutTwins(files) {
  const logs = new Set(files.filter(f => /\.jsonl$/i.test(f)).map(sameAs));
  return files.filter(f => !/\.json$/i.test(f) || !logs.has(sameAs(f)));
}
export const isOldGemini = f => isGeminiFile(f) && /\.json$/i.test(f);
// the old object as the lines of a log: its header, then one message a line
export function geminiLines(text) {
  let o; try { o = JSON.parse(text); } catch { return []; }
  const { messages, ...head } = o || {};
  return [head, ...(Array.isArray(messages) ? messages : [])].map(x => JSON.stringify(x));
}

// Older still: the project's folder under tmp/ is named by the sha256 of its path, with nothing
// inside to say which. Gemini copies it to a named one the next time it runs in that project and
// leaves the old; until then the folders known from elsewhere are tried (setGeminiRoots).
const HASHED = /^[0-9a-f]{64}$/i;
const hashes = new Map(), tried = new Set();
export function setGeminiRoots(roots) {
  for (const r of roots) {
    if (!r || tried.has(r)) continue;
    tried.add(r);
    const back = r.replace(/\//g, '\\');
    for (const v of /^[A-Za-z]:/.test(r) ? [back, back[0].toLowerCase() + back.slice(1), back.toLowerCase(), r] : [r])
      hashes.set(crypto.createHash('sha256').update(v).digest('hex'), r);
  }
}
function registryRoots() {
  try { setGeminiRoots(Object.keys(JSON.parse(fs.readFileSync(path.join(GEMINI_HOME, 'projects.json'), 'utf8')).projects || {}).map(real)); } catch {}
}
// Gemini lowercases the folder on Windows; the folder's real spelling keeps paths equal to Claude's
const real = root => { try { return norm(fs.realpathSync.native(root)); } catch { return norm(root); } };

// chats/<parent session id>/<id>.jsonl is a subagent of that session
function parentOf(f) {
  const dir = path.basename(path.dirname(f));
  return dir === 'chats' ? null : dir;
}

// Every session file (main sessions first, then subagents), oldest name first.
export function geminiFiles() {
  const main = [], subs = [], named = new Set();
  let projects; try { projects = fs.readdirSync(GEMINI_DIR, { withFileTypes: true }); } catch { return []; }
  if (projects.some(p => HASHED.test(p.name))) registryRoots();
  // named folders first: what was copied out of a hashed one is not read twice
  for (const p of projects.sort((a, b) => HASHED.test(a.name) - HASHED.test(b.name))) {
    if (!p.isDirectory()) continue;
    const chats = path.join(GEMINI_DIR, p.name, 'chats');
    let es; try { es = fs.readdirSync(chats, { withFileTypes: true }); } catch { continue; }
    for (const e of es.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.isFile() && (e.name.endsWith('.jsonl') || OLD.test(e.name))) {
        const id = sameAs(e.name);
        if (HASHED.test(p.name) ? named.has(id) : !named.add(id)) continue;
        main.push(path.join(chats, e.name));
      }
      else if (e.isDirectory()) {
        try { for (const s of fs.readdirSync(path.join(chats, e.name)).sort()) if (s.endsWith('.jsonl')) subs.push(path.join(chats, e.name, s)); } catch {}
      }
    }
  }
  return [...withoutTwins(main), ...subs];
}

// The project folder, from tmp/<project>/.project_root. Cached: a session never moves.
const cwdCache = new Map();
export function geminiCwd(f) {
  if (cwdCache.has(f)) return cwdCache.get(f);
  let dir = path.dirname(f);
  while (path.basename(dir) !== 'chats' && path.dirname(dir) !== dir) dir = path.dirname(dir);
  let cwd = null;
  try {
    cwd = real(fs.readFileSync(path.join(path.dirname(dir), '.project_root'), 'utf8').trim()) || null;
  } catch { cwd = hashes.get(path.basename(path.dirname(dir)).toLowerCase()) || null; }
  if (cwd) cwdCache.set(f, cwd);
  return cwd;
}

// { sid, agentId }: the session id is in the header line; a subagent file belongs to its parent.
const idCache = new Map();
export function geminiIds(f) {
  if (idCache.has(f)) return idCache.get(f);
  const parent = parentOf(f);
  let sid = null, fd;
  try {
    fd = fs.openSync(f, 'r');
    const buf = Buffer.alloc(4096);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    sid = /"sessionId":\s*"([^"]+)"/.exec(buf.toString('utf8', 0, n))?.[1] || null;
  } catch {} finally { if (fd !== undefined) fs.closeSync(fd); }
  const own = sid || path.basename(f).replace(/\.jsonl?$/i, '');
  const ids = parent ? { sid: parent, agentId: own } : { sid: own, agentId: null };
  if (sid) idCache.set(f, ids);
  return ids;
}

// Lines that never carry anything we draw: metadata updates.
export const geminiQuickSkip = line => line.startsWith('{"$set"') || line.startsWith('{"$rewindTo"');

function toPath(p, cwd) {
  if (!p || typeof p !== 'string') return null;
  const n = norm(p);
  return /^([A-Za-z]:\/|\/)/.test(n) || !cwd ? n : norm(path.posix.join(cwd, n));
}
const brief = (s, n = 160) => s ? String(s).replace(/\s+/g, ' ').slice(0, n) : null;
const firstUrl = s => /https?:\/\/[^\s"'<>)]+/.exec(String(s || ''))?.[0] || null;

// One Gemini tool call -> items, in the Claude parser's terms.
export function geminiToolItems(tc, cwd) {
  const name = tc.name || '', a = tc.args || {}, id = tc.id;
  const base = { tool: name, tuid: id };
  const dir = toPath(a.dir_path || a.path, cwd) || cwd;
  switch (name) {
    case 'read_file': return [{ ...base, kind: 'read', path: toPath(a.file_path || a.absolute_path || a.path, cwd) }];
    case 'write_file': case 'replace': case 'edit':
      return [{ ...base, kind: 'write', path: toPath(a.file_path || a.absolute_path || a.path, cwd) }];
    case 'read_many_files':
      return [{ ...base, kind: 'search', path: cwd, detail: brief([].concat(a.include || a.paths || []).join(' ')) }];
    case 'glob': case 'grep_search': case 'search_file_content': case 'list_directory':
      return [{ ...base, kind: 'search', path: dir, detail: brief(a.pattern) }];
    case 'run_shell_command':
      return toolItems({ name: 'Bash', input: { command: a.command || '', description: a.description }, id }, dir).map(it => ({ ...it, tool: name }));
    case 'web_fetch': {
      const u = a.url || firstUrl(a.prompt);
      let h = null; try { h = new URL(u).hostname.replace(/^www\./, ''); } catch {}
      return [{ ...base, kind: 'remote', target: h || 'web', detail: brief(u || a.prompt) }];
    }
    case 'google_web_search': return [{ ...base, kind: 'remote', target: 'web search', detail: brief(a.query) }];
    case 'invoke_agent': case 'codebase_investigator':
      return [{ ...base, kind: 'spawn', target: a.agent_name || a.name || name, detail: brief(a.prompt || a.objective || a.task || a.description, 120) }];
    case 'activate_skill': return [{ ...base, kind: 'skill', target: a.name || a.skill_name, detail: null }];
    case 'ask_user': return [{ ...base, kind: 'ask', detail: brief(a.question || a.questions?.[0]?.question) }];
    case 'update_topic': case 'write_todos': case 'save_memory': case 'get_internal_docs': case 'complete_task':
    case 'enter_plan_mode': case 'exit_plan_mode': case 'list_mcp_resources':
      return [];
  }
  if (/^tracker_/.test(name)) return [];
  // MCP tools are named mcp_<server>_<tool>; server names can hold underscores too, so the
  // server is taken from the record when Gemini names it, else the first part
  // displayName says it exactly: "get_weather (weather MCP Server)"
  const shown = /^(.+) \((.+) MCP Server\)$/.exec(tc.displayName || '');
  if (shown) return [{ ...base, kind: 'remote', target: shown[2], detail: brief(shown[1]) }];
  const mcp = /^mcp_([^_]+)_(.+)$/.exec(name);
  if (mcp || tc.serverName) return [{ ...base, kind: 'remote', target: tc.serverName || mcp[1], detail: brief(mcp ? mcp[2] : name) }];
  return [{ ...base, kind: 'other', detail: brief(tc.displayName || name) }];
}

export const GEMINI_DONE = new Set(['success', 'error', 'cancelled', 'canceled', 'failed']);
export const geminiResult = tc => {
  const parts = Array.isArray(tc.result) ? tc.result : [];
  const out = parts.map(p => p?.functionResponse?.response?.output ?? p?.functionResponse?.response?.error ?? '').filter(Boolean).join('\n');
  return String(out || (typeof tc.resultDisplay === 'string' ? tc.resultDisplay : '') || '').replace(/<\/?untrusted_context>/g, '');
};

// What the user typed, or null for injected context, slash commands and tool results.
export function geminiPrompt(content) {
  const parts = typeof content === 'string' ? [{ text: content }] : Array.isArray(content) ? content : [];
  const texts = parts.filter(p => typeof p?.text === 'string').map(p => p.text);
  if (!texts.length) return null;
  const raw = texts.join('\n').trim();
  if (!raw || /^(\/|\?|<session_context>|<hook_context>)/.test(raw)) return null;
  return cleanPrompt(raw);
}

// A whole session file -> its messages as Gemini itself would load them: the last copy of each, in
// order, with late results patched in and what was rewound taken out.
export function geminiMessages(text) {
  const old = geminiLines(text), lines = old.length ? old : text.split('\n'); // a log does not parse as one object
  const all = new Map();
  const patch = u => {
    const m = all.get(u?.id);
    if (!m) return;
    if (u.content !== undefined) m.content = u.content;
    for (const tc of Array.isArray(u.toolCalls) ? u.toolCalls : []) {
      const t = m.toolCalls?.find(x => x.id === tc.id);
      if (t && 'result' in tc) Object.assign(t, { result: tc.result, status: tc.status || (GEMINI_DONE.has(t.status) ? t.status : 'success') });
    }
  };
  for (const l of lines) {
    if (!l.trim()) continue;
    let o; try { o = JSON.parse(l); } catch { continue; }
    if (typeof o.$rewindTo === 'string') {
      let gone = !all.has(o.$rewindTo);
      for (const id of [...all.keys()]) if (gone ||= id === o.$rewindTo) all.delete(id);
    } else if (o.$patch) {
      patch(o.$patch);
      for (const u of Array.isArray(o.$patch.updates) ? o.$patch.updates : []) patch(u);
      for (const id of Array.isArray(o.$patch.removeIds) ? o.$patch.removeIds : []) all.delete(id);
    } else if (o.$set) {
      if (Array.isArray(o.$set.messages)) { all.clear(); for (const m of o.$set.messages) if (m?.id) all.set(m.id, m); }
    } else if (o.id && o.type) all.set(o.id, o);
  }
  return [...all.values()];
}

// One record -> { meta, items, results }. ctx carries cwd, model and the tool calls already
// seen across records (and, through ctx.known, across earlier indexing runs).
export function parseGeminiRecord(o, ctx) {
  const meta = {}, items = [], results = [];
  const t = o.timestamp ? Date.parse(o.timestamp) : null;
  if (t) meta.ts = t;
  const seenCall = id => ctx.seen.has(id) || (ctx.known?.(id) && (ctx.seen.add(id), true));
  const finish = tc => {
    if (!tc.id || ctx.done.has(tc.id) || !GEMINI_DONE.has(tc.status)) return;
    ctx.done.add(tc.id);
    results.push({ tuid: tc.id, err: tc.status !== 'success', text: geminiResult(tc) });
  };
  if (o.sessionId && o.projectHash && !o.type) {
    meta.entrypoint = 'gemini';
    if (ctx.cwd) meta.cwd = ctx.cwd;
    if (o.startTime) meta.ts = Date.parse(o.startTime) || null;
    return { meta, items, results };
  }
  if (o.$patch) {
    for (const u of [o.$patch, ...(Array.isArray(o.$patch.updates) ? o.$patch.updates : [])])
      for (const tc of Array.isArray(u?.toolCalls) ? u.toolCalls : []) if (tc.status || tc.result) finish({ ...tc, status: tc.status || 'success' });
    return { meta, items, results };
  }
  switch (o.type) {
    case 'user': {
      if (ctx.agentId) break; // a subagent's task comes from its parent, not from a person
      const text = geminiPrompt(o.content);
      if (text == null) break;
      items.push({ kind: 'prompt', ts: t, text: text || '(no text)', uuid: o.id });
      meta.kind = 'user'; meta.stop = 'running';
      break;
    }
    case 'gemini': {
      if (o.model) { ctx.model = o.model; meta.model = o.model; }
      const tk = o.tokens;
      if (tk && o.id) {
        // Gemini counts cached tokens inside input and bills thinking as output
        const cached = tk.cached || 0;
        meta.usage = { id: 'gemini:' + o.id, model: o.model || ctx.model || null,
          u: { input_tokens: Math.max(0, (tk.input || 0) - cached), output_tokens: (tk.output || 0) + (tk.thoughts || 0),
            cache_read_input_tokens: cached, cache_creation_input_tokens: 0 } };
      }
      const calls = Array.isArray(o.toolCalls) ? o.toolCalls : [];
      for (const tc of calls) {
        if (!tc?.id) continue;
        if (!seenCall(tc.id)) {
          ctx.seen.add(tc.id);
          for (const it of geminiToolItems(tc, ctx.cwd)) items.push({ ...it, ts: Date.parse(tc.timestamp) || t });
        }
        finish(tc);
      }
      const said = typeof o.content === 'string' ? o.content.trim() : Array.isArray(o.content) ? o.content.some(p => p?.text?.trim()) : false;
      meta.kind = 'assistant';
      meta.stop = calls.length ? 'tool_use' : said ? 'end_turn' : 'running';
      break;
    }
    case 'error': meta.kind = 'assistant'; meta.stop = 'end_turn'; break;
  }
  for (const it of items) it.ts ??= t;
  return { meta, items, results };
}
