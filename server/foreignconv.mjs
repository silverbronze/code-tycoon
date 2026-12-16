// Codex and Gemini session files, read as the messages of a conversation: the same shapes
// parseConversation() makes of a Claude Code transcript, so the session page draws all three
// alike. No database here. The formats: docs/session-sources.md.
import { toolView, userTurn, finishTurns, clip, one } from './convparse.mjs';
import { redact } from './transcript.mjs';
import { codexPrompt, commandText, legacyCall, legacyOutcome } from './codex.mjs';
import { geminiMessages, geminiPrompt, geminiResult, GEMINI_DONE } from './gemini.mjs';

const textOf = c => typeof c === 'string' ? c : Array.isArray(c) ? c.map(p => typeof p === 'string' ? p : p?.text || '').filter(Boolean).join('\n') : '';
const rowsOf = s => { const t = String(s || '').replace(/\s+$/, ''); return t ? t.split('\n').length : 0; };
const tool = (ts, id, name, input, cwd, more = {}) => ({ k: 'tool', ts, id, tool: name, ...toolView({ name, input }, cwd), out: null, err: false, ...more });
function answer(t, out, err) { t.out = clip(out); t.err = !!err; t.rows = rowsOf(out); if (t.err) t.end = 'failed'; }
// a call to an MCP server or a tool of the CLI's own: "server  tool", what went in as JSON
const other = (ts, id, name, title, args) => {
  const body = args && typeof args === 'object' ? (Object.keys(args).length ? JSON.stringify(args, null, 2) : '') : String(args || '');
  return { k: 'tool', ts, id, tool: name, name, title: one(title), input: clip(body, 2500), out: null, err: false };
};

// ------------------------------------------------------------------ Codex
// a unified diff's body as the lines the page colours
function diffLines(d) {
  const ls = String(d || '').replace(/\n$/, '').split('\n').filter(l => !/^(---|\+\+\+|\\ No newline)/.test(l));
  return { input: clip(ls.map(l => l.startsWith('@@') ? '…' : (l[0] || ' ') + ' ' + l.slice(1)).join('\n').replace(/^…\n/, ''), 6000),
    add: ls.filter(l => l[0] === '+').length, del: ls.filter(l => l[0] === '-').length };
}
function fileChange(ts, id, p, ch, cwd) {
  if (ch?.type === 'add') return tool(ts, id, 'Write', { file_path: p, content: ch.content }, cwd, { created: true, add: rowsOf(ch.content), out: '' });
  const t = tool(ts, id, 'Edit', { file_path: p }, cwd, { out: '', input: '' });
  if (ch?.type === 'delete') return { ...t, title: t.title + ' (deleted)', del: rowsOf(ch.content) };
  if (ch?.move_path) t.title += ' → ' + tool(ts, id, 'Edit', { file_path: ch.move_path }, cwd).title;
  return Object.assign(t, diffLines(ch?.unified_diff));
}

function codexItem(it, ts, cwd) {
  const id = it.id || null;
  switch (it.type) {
    case 'Reasoning': {
      const said = [].concat(it.summary_text || [], it.raw_content || []).map(x => typeof x === 'string' ? x : x?.text || '').filter(Boolean).join('\n\n').trim();
      return said ? [{ k: 'think', ts, text: clip(said, 6000), ms: null }] : [];
    }
    case 'CommandExecution': {
      const t = tool(ts, id, 'Bash', { command: commandText(it.command) }, cwd);
      if (it.status === 'completed' || it.status === 'failed' || it.status === 'declined') answer(t, it.aggregated_output || '', it.status !== 'completed' || (it.exit_code != null && it.exit_code !== 0));
      if (it.status === 'declined') t.end = 'declined';
      return [t];
    }
    case 'FileChange': return Object.entries(it.changes || {}).map(([p, ch], i) => {
      const t = fileChange(ts, id + ':' + i, p, ch, cwd);
      if (it.status === 'failed' || it.status === 'declined') { answer(t, it.stderr || it.stdout || '', true); if (it.status === 'declined') t.end = 'declined'; }
      return t;
    });
    case 'McpToolCall': {
      const t = other(ts, id, it.server || it.server_name || 'mcp', String(it.tool || it.tool_name || '').replace(/_/g, ' '), it.arguments);
      const r = it.result?.Ok || it.result, e = it.error || it.result?.Err;
      answer(t, e ? (typeof e === 'string' ? e : e.message || JSON.stringify(e)) : textOf(r?.content) || '', !!e || it.status === 'failed' || r?.is_error || r?.isError);
      return [t];
    }
    case 'WebSearch': return [tool(ts, id, 'WebSearch', { query: it.query }, cwd, { out: '' })];
  }
  return [];
}

export function codexConversation(lines, cwd = null) {
  const out = [], calls = new Map();
  let board = false, paged = false;
  const you = (ts, text) => { if (text) board = userTurn(out, ts, text) || board; };
  const says = (ts, text) => { if (text.trim()) out.push({ k: 'text', ts, text: redact(text.trim()) }); };
  for (const line of lines) {
    if (!line || line[0] !== '{') continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    const ts = Date.parse(o.timestamp) || null, p = o.payload || {};
    if (o.type === 'session_meta') { paged ||= p.history_mode === 'paginated'; cwd = p.cwd || cwd; continue; }
    if (o.type === 'turn_context') { cwd = p.cwd || cwd; continue; }
    if (o.type === 'compacted') { out.push({ k: 'note', ts, text: 'Conversation compacted' }); continue; }
    if (o.type === 'event_msg') {
      if (p.type === 'item_completed') {
        const it = p.item || {};
        if (it.type === 'UserMessage') { paged = true; you(ts, codexPrompt(it.content)); }
        else if (it.type === 'AgentMessage') says(ts, textOf(it.content));
        else out.push(...codexItem(it, ts, cwd));
      } else if (p.type === 'turn_aborted') out.push({ k: 'note', ts, text: 'Interrupted by you' });
      // sessions from before item_completed: the words here, the tool calls as response_item
      else if (paged) continue;
      else if (p.type === 'user_message') you(ts, codexPrompt(p.message));
      else if (p.type === 'agent_message') says(ts, String(p.message || ''));
      else if (p.type === 'agent_reasoning' && p.text?.trim()) out.push({ k: 'think', ts, text: clip(p.text.trim(), 6000), ms: null });
      continue;
    }
    if (o.type !== 'response_item' || paged) continue;
    const c = legacyCall(p);
    if (c) {
      const ts1 = c.kind === 'shell' ? [tool(ts, c.id, 'Bash', { command: c.command }, cwd)]
        : c.kind === 'patch' ? c.files.map((f, i) => fileChange(ts, c.id + ':' + i, f.path, f, cwd))
        : c.kind === 'mcp' ? [other(ts, c.id, c.server, c.tool.replace(/_/g, ' '), c.args)]
        : c.kind === 'other' ? [other(ts, c.id, c.name, '', c.args)] : [];
      out.push(...ts1); if (c.id) calls.set(c.id, ts1);
      continue;
    }
    const r = legacyOutcome(p);
    for (const t of (r && calls.get(r.id)) || []) if (r.err || !['Edit', 'Write'].includes(t.tool)) answer(t, r.text, r.err);
  }
  return finishTurns(out, board);
}

// ------------------------------------------------------------------ Gemini
function geminiTool(tc, ts, cwd) {
  const a = tc.args || {}, name = tc.name || 'tool', id = tc.id || null, file = a.file_path || a.absolute_path || a.path;
  const at = Date.parse(tc.timestamp) || ts;
  const T = (n, input, more) => tool(at, id, n, input, cwd, more);
  switch (name) {
    case 'run_shell_command': return T('Bash', { command: a.command, description: a.description });
    case 'read_file': return T('Read', { file_path: file });
    case 'write_file': return T('Write', { file_path: file, content: a.content }, { add: rowsOf(a.content) });
    case 'replace': case 'edit': return T('Edit', { file_path: file, old_string: a.old_string, new_string: a.new_string });
    case 'grep_search': case 'search_file_content': return T('Grep', { pattern: a.pattern, path: a.dir_path || a.path, glob: a.include });
    case 'glob': return T('Glob', { pattern: a.pattern, path: a.dir_path || a.path });
    case 'web_fetch': return T('WebFetch', { url: a.url || one(a.prompt).slice(0, 160), prompt: a.url ? a.prompt : '' });
    case 'google_web_search': return T('WebSearch', { query: a.query });
    case 'invoke_agent': case 'codebase_investigator': return T('Agent', { description: a.agent_name || a.name || name, prompt: a.prompt || a.objective || a.task || a.description });
    case 'activate_skill': return T('Skill', { skill: a.name || a.skill_name });
    case 'ask_user': return T('AskUserQuestion', { questions: a.questions || [{ question: a.question }] });
  }
  const mcp = /^(.+) \((.+) MCP Server\)$/.exec(tc.displayName || '');
  return mcp ? other(at, id, mcp[2], mcp[1].replace(/_/g, ' '), a) : other(at, id, tc.displayName || name, '', a);
}

export function geminiConversation(text, cwd = null) {
  const out = [];
  let board = false;
  for (const m of geminiMessages(text)) {
    const ts = Date.parse(m.timestamp) || null;
    if (m.type === 'user') { const t = geminiPrompt(m.content); if (t) board = userTurn(out, ts, t) || board; continue; }
    if (m.type === 'error' || m.type === 'info' || m.type === 'warning') { const t = one(textOf(m.content)); if (t && m.type === 'error') out.push({ k: 'note', ts, text: redact(t.slice(0, 600)) }); continue; }
    if (m.type !== 'gemini') continue;
    const thought = (Array.isArray(m.thoughts) ? m.thoughts : []).map(t => [t.subject, t.description].filter(Boolean).join('\n')).join('\n\n').trim();
    if (thought) out.push({ k: 'think', ts, text: clip(thought, 6000), ms: null });
    const said = textOf(m.content).trim();
    if (said) out.push({ k: 'text', ts, text: redact(said) });
    for (const tc of Array.isArray(m.toolCalls) ? m.toolCalls : []) {
      const t = geminiTool(tc, ts, cwd);
      if (GEMINI_DONE.has(tc.status)) answer(t, geminiResult(tc), tc.status !== 'success');
      if (/^cancell?ed$/.test(tc.status)) t.end = 'stopped';
      out.push(t);
    }
  }
  return finishTurns(out, board);
}
