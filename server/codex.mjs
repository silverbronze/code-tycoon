// OpenAI Codex CLI sessions. Codex writes one JSONL "rollout" per session to
// ~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl; this turns its records
// into the same items the Claude Code parser produces, so everything downstream
// (city, drones, tasks, alerts) treats both alike. Like Claude's transcripts the
// format is undocumented, so unknown records are ignored rather than fatal.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOME, norm, key, slugFor } from './paths.mjs';
import { cleanPrompt, toolItems } from './transcript.mjs';

const CODEX_HOME = process.env.CODEX_HOME || path.join(HOME, '.codex');
export const CODEX_DIR = path.join(CODEX_HOME, 'sessions');
// `codex archive` moves a rollout here, under the same name and without the date folders
export const CODEX_ARCHIVE = path.join(CODEX_HOME, 'archived_sessions');
export const CODEX_DIRS = [CODEX_DIR, CODEX_ARCHIVE];
const codexKeys = CODEX_DIRS.map(d => key(d) + '/');

export const isCodexFile = f => { const k = key(f); return !!k && codexKeys.some(c => k.startsWith(c)); };
// transcripts.slug for a Codex project: one per cwd, never equal to a ~/.claude/projects folder name
export const codexSlug = cwd => 'codex:' + slugFor(cwd);
export const codexSessionId = f => /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(f)?.[1] || path.basename(f, '.jsonl');

// Every rollout file, oldest day first, then the archived ones.
export function codexFiles() {
  const out = [];
  const walk = (dir, depth) => {
    let es; try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of es.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.isDirectory() && depth < 3) walk(path.join(dir, e.name), depth + 1);
      else if (e.isFile() && e.name.startsWith('rollout-') && e.name.endsWith('.jsonl')) out.push(path.join(dir, e.name));
    }
  };
  for (const d of CODEX_DIRS) walk(d, 0);
  return out;
}

// The session's cwd, from session_meta on the first line. A rollout never moves, so it is cached.
const cwdCache = new Map();
export function codexCwd(f) {
  if (cwdCache.has(f)) return cwdCache.get(f);
  let cwd = null, fd;
  try {
    fd = fs.openSync(f, 'r');
    const buf = Buffer.alloc(64 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const m = /"cwd":"((?:[^"\\]|\\.)+)"/.exec(buf.toString('utf8', 0, n));
    if (m) cwd = norm(JSON.parse('"' + m[1] + '"'));
  } catch {} finally { if (fd !== undefined) fs.closeSync(fd); }
  if (cwd) cwdCache.set(f, cwd);
  return cwd;
}

// Records that never carry anything we draw (the big ones are the tool list and system prompt).
const SKIP = /^\{"timestamp":"[^"]*","ordinal":\d+,"type":"(response_item|world_state)"/;
export const codexQuickSkip = line => SKIP.test(line.slice(0, 120));

function toPath(p, cwd) {
  if (!p || typeof p !== 'string') return null;
  if (p.startsWith('file://')) try { p = fileURLToPath(p); } catch { return null; }
  const n = norm(p);
  return /^([A-Za-z]:\/|\/)/.test(n) || !cwd ? n : norm(path.posix.join(cwd, n));
}

// ["powershell.exe", "-Command", "x"] / ["bash", "-lc", "x"] -> "x"
export function commandText(c) {
  if (typeof c === 'string') return c;
  if (!Array.isArray(c)) return '';
  if (c.length >= 3 && /^(-c|-lc|-Command|\/c)$/i.test(c[1])) return c.slice(2).join(' ');
  return c.map(a => /\s/.test(a) ? JSON.stringify(a) : a).join(' ');
}

function commandItems(id, command, cwd, parsed) {
  const cmd = commandText(command);
  const items = toolItems({ name: 'Bash', input: { command: cmd }, id }, cwd).map(it => ({ ...it, tool: 'shell' }));
  // Codex classifies simple commands itself; a read or search names its file
  for (const p of Array.isArray(parsed) ? parsed : []) {
    if (p?.type === 'read' && (p.path || p.name)) {
      const path = toPath(p.path || p.name, cwd);
      items.push({ tool: 'shell', tuid: id, kind: 'read', path });
      // Codex has no skill tool: it uses a skill by reading its SKILL.md
      const skill = /\/skills\/([^/]+)\/SKILL\.md$/i.exec(path || '')?.[1];
      if (skill) items.push({ tool: 'skill', tuid: id, kind: 'skill', target: skill, detail: null });
    }
    else if (p?.type === 'search' || p?.type === 'list_files') items.push({ tool: 'shell', tuid: id, kind: 'search', path: toPath(p.path, cwd) || cwd, detail: p.query || null });
  }
  return items;
}

function patchItems(id, changes, cwd) {
  const items = [];
  for (const [p, ch] of Object.entries(changes || {})) {
    items.push({ tool: 'apply_patch', tuid: id, kind: 'write', path: toPath(p, cwd) });
    if (ch?.move_path) items.push({ tool: 'apply_patch', tuid: id, kind: 'write', path: toPath(ch.move_path, cwd) });
  }
  return items;
}

// What was typed: the VS Code extension puts open files and the selection in front of it
export function codexPrompt(content) {
  const text = cleanPrompt(typeof content === 'string' ? content : (content || []).filter(c => /^text$/i.test(c?.type)).map(c => ({ type: 'text', text: c.text })));
  const i = text.startsWith('# Context from my IDE') ? text.indexOf('## My request for Codex:') : -1;
  return i < 0 ? text : text.slice(i + 24).trim();
}

// Sessions from before `item_completed` (history_mode "legacy", or no such field): words are
// event_msg user_message / agent_message, tools are response_item calls with their outcome in a
// record of its own. Newer rollouts hold response_item too, as a second copy, so the file says
// which kind it is. Read from its head; a young file may not show it yet, so only "new" is kept.
const pagedFiles = new Set();
export function codexLegacy(f) {
  if (pagedFiles.has(f)) return false;
  let fd, head = '';
  try {
    fd = fs.openSync(f, 'r');
    const buf = Buffer.alloc(1024 * 1024);
    head = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, 0));
  } catch {} finally { if (fd !== undefined) fs.closeSync(fd); }
  if (!/"history_mode":"paginated"/.test(head) && !/"type":"item_completed".{0,400}"type":"UserMessage"/.test(head)) return true;
  pagedFiles.add(f);
  return false;
}

// "*** Begin Patch" text -> its files, in the shape of a FileChange
export function patchFiles(text) {
  const out = [];
  let f = null;
  for (const l of String(text || '').split(/\r?\n/)) {
    const m = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(l);
    if (m) { out.push(f = { type: m[1].toLowerCase(), path: m[2].trim(), body: [] }); continue; }
    if (!f) continue;
    const mv = /^\*\*\* Move to: (.+)$/.exec(l);
    if (mv) { f.move_path = mv[1].trim(); continue; }
    if (/^\*\*\* End/.test(l)) continue;
    f.body.push(l);
  }
  return out.map(({ body, ...x }) => x.type === 'add' ? { ...x, content: body.map(l => l.replace(/^\+/, '')).join('\n') } : { ...x, unified_diff: body.join('\n') });
}

// An old tool call -> { id, kind: 'shell' | 'patch' | 'mcp' | 'other' | 'none', … }, or null
export function legacyCall(p) {
  if (p.type === 'local_shell_call') return { id: p.call_id || p.id, kind: 'shell', command: commandText(p.action?.command), cwd: p.action?.working_directory };
  if (p.type !== 'function_call' && p.type !== 'custom_tool_call') return null;
  const id = p.call_id || p.id, name = p.name || 'tool';
  let a = p.type === 'custom_tool_call' ? p.input : p.arguments;
  if (typeof a === 'string' && p.type === 'function_call') try { a = JSON.parse(a); } catch {}
  if (name === 'apply_patch') return { id, kind: 'patch', files: patchFiles(typeof a === 'string' ? a : a?.input || a?.patch) };
  if (['shell', 'shell_command', 'exec_command', 'container.exec', 'local_shell'].includes(name)) {
    const c = a?.command ?? a?.cmd ?? a;
    // the patch tool is also run as a command: ["apply_patch", "*** Begin Patch…"]
    const patch = /\*\*\* Begin Patch[\s\S]*/.exec(Array.isArray(c) ? c.at(-1) : String(c ?? ''))?.[0];
    if (patch && (Array.isArray(c) ? c.join(' ') : String(c)).includes('apply_patch')) return { id, kind: 'patch', files: patchFiles(patch) };
    return { id, kind: 'shell', command: typeof c === 'object' && !Array.isArray(c) ? '' : commandText(c), cwd: a?.workdir };
  }
  if (name === 'update_plan' || name === 'write_stdin') return { id, kind: 'none' };
  const mcp = /^(?:mcp__)?(.+?)__(.+)$/.exec(name);
  return mcp ? { id, kind: 'mcp', server: mcp[1], tool: mcp[2], args: a } : { id, kind: 'other', name, args: a };
}
// …and what came back: { id, text, err }
export function legacyOutcome(p) {
  if (p.type !== 'function_call_output' && p.type !== 'custom_tool_call_output') return null;
  let o = p.output, code = null;
  if (typeof o === 'string' && o[0] === '{') try { const j = JSON.parse(o); if (typeof j.output === 'string') { code = j.metadata?.exit_code ?? null; o = j.output; } } catch {}
  const text = typeof o === 'string' ? o : Array.isArray(o) ? o.map(x => x?.text || '').filter(Boolean).join('\n') : typeof o?.content === 'string' ? o.content : '';
  code ??= /^(?:Exit code:|Process exited with code) (-?\d+)/m.exec(text.slice(0, 400))?.[1] ?? null;
  return { id: p.call_id, text: text.replace(/^(?:(?:Chunk ID|Exit code|Wall time|Process exited with code|Total output lines|Original token count)\b[^\n]*\n)+(?:Output:\n)?/, ''), err: code != null ? Number(code) !== 0 : o?.success === false };
}

// The same items parseCodexRecord makes of item_completed, from an old call
function legacyItems(p, ctx) {
  const c = legacyCall(p), at = { tuid: c.id };
  switch (c.kind) {
    case 'shell': return commandItems(c.id, c.command, toPath(c.cwd, ctx.cwd) || ctx.cwd);
    case 'patch': return patchItems(c.id, Object.fromEntries(c.files.map(f => [f.path, f])), ctx.cwd);
    case 'mcp': return [{ tool: 'mcp', ...at, kind: 'remote', target: c.server, detail: brief(c.tool) }];
    case 'other': return [{ tool: c.name, ...at, kind: 'other', detail: brief(c.name) }];
  }
  return [];
}

const brief = (s, n = 160) => s ? String(s).replace(/\s+/g, ' ').slice(0, n) : null;

// One rollout record -> { meta, items, results }. ctx carries cwd and model
// between records (model comes from turn_context, usage arrives later), and legacy: an old file.
// results are tool outcomes; Codex logs them on the same record as the call.
export function parseCodexRecord(o, ctx) {
  const t = o.timestamp ? Date.parse(o.timestamp) : null;
  const p = o.payload || {};
  const meta = {}, items = [], results = [];
  if (t) meta.ts = t;
  switch (o.type) {
    case 'session_meta':
      if (p.cwd) { ctx.cwd = norm(p.cwd); meta.cwd = ctx.cwd; }
      if (p.git?.branch) meta.branch = p.git.branch;
      if (p.cli_version) meta.version = p.cli_version;
      meta.entrypoint = 'codex';
      break;
    case 'turn_context':
      if (p.cwd) ctx.cwd = norm(p.cwd);
      if (p.model) { ctx.model = p.model; meta.model = p.model; }
      break;
    case 'token_usage_record': {
      const u = p.usage; if (!u) break;
      // OpenAI counts cached tokens inside input_tokens; split them out like Claude's usage
      const cached = u.cached_input_tokens || 0, wrote = u.cache_write_input_tokens || 0;
      meta.usage = { id: p.response_id || (ctx.sid + ':' + t), model: ctx.model || null,
        u: { input_tokens: Math.max(0, (u.input_tokens || 0) - cached - wrote), output_tokens: u.output_tokens || 0,
          cache_read_input_tokens: cached, cache_creation_input_tokens: wrote } };
      break;
    }
    case 'event_msg':
      switch (p.type) {
        case 'task_started': meta.stop = 'running'; meta.kind = 'user'; break;
        case 'task_complete': case 'turn_aborted': meta.stop = 'end_turn'; meta.kind = 'assistant'; break;
        case 'item_completed': if (p.item?.type === 'UserMessage') ctx.paged = true; itemCompleted(p.item || {}, ctx, t, meta, items, results); break;
        case 'user_message':
          if (ctx.paged) break;
          items.push({ kind: 'prompt', ts: t, text: codexPrompt(p.message) || '(no text)', uuid: p.id || null });
          meta.kind = 'user';
          break;
        case 'agent_message': if (!ctx.paged) meta.kind = 'assistant'; break;
        case 'token_count': {
          // written again unchanged with each rate limit update: the running total names the call
          const u = ctx.legacy && p.info?.last_token_usage;
          if (!u) break;
          const cached = u.cached_input_tokens || 0;
          meta.usage = { id: ctx.sid + ':' + (p.info.total_token_usage?.total_tokens ?? t), model: ctx.model || null,
            u: { input_tokens: Math.max(0, (u.input_tokens || 0) - cached), output_tokens: u.output_tokens || 0, cache_read_input_tokens: cached, cache_creation_input_tokens: 0 } };
          break;
        }
      }
      break;
    case 'response_item': {
      if (!ctx.legacy) break;
      if (legacyCall(p)) { items.push(...legacyItems(p, ctx)); break; }
      const r = legacyOutcome(p);
      if (r) results.push({ tuid: r.id, err: r.err, text: r.text });
      break;
    }
  }
  for (const it of items) it.ts ??= t;
  return { meta, items, results };
}

function itemCompleted(it, ctx, t, meta, items, results) {
  const id = it.id;
  switch (it.type) {
    case 'UserMessage': {
      const text = codexPrompt(it.content);
      items.push({ kind: 'prompt', ts: t, text: text || '(no text)', uuid: id });
      meta.kind = 'user';
      break;
    }
    case 'AgentMessage': meta.kind = 'assistant'; break;
    case 'CommandExecution': {
      const cwd = toPath(it.cwd) || ctx.cwd;
      items.push(...commandItems(id, it.command, cwd, it.parsed_cmd));
      if (it.status === 'completed' || it.status === 'failed')
        results.push({ tuid: id, err: it.status === 'failed' || (it.exit_code != null && it.exit_code !== 0), text: it.aggregated_output || '' });
      break;
    }
    case 'FileChange':
      items.push(...patchItems(id, it.changes, ctx.cwd));
      if (it.status === 'failed') results.push({ tuid: id, err: true, text: it.stderr || it.stdout || '' });
      break;
    case 'McpToolCall': {
      const server = it.server || it.server_name || 'mcp';
      items.push({ tool: 'mcp', tuid: id, kind: 'remote', target: server, detail: brief(it.tool || it.tool_name) });
      break;
    }
    case 'WebSearch':
      items.push({ tool: 'web_search', tuid: id, kind: 'remote', target: 'web search', detail: brief(it.query) });
      break;
  }
}
