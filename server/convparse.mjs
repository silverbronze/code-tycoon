// Claude Code transcript lines, read as the messages of a conversation. No database here: the
// session page (conversation.mjs) and the search index's worker (searchindex.mjs) both use it.
import { cleanPrompt, redact, noiseLine } from './transcript.mjs';
import { boardTurn, withoutReport } from './boardprompt.mjs';
import { imagesOf } from './convimage.mjs';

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
export function clip(s, n = CLIP) {
  s = String(s ?? '').replace(/\x1b\[[0-9;]*m/g, '').replace(/\r\n/g, '\n').replace(/^\n+|\s+$/g, '');
  return redact(s.length > n ? s.slice(0, n) + `\n… ${s.length - n} more characters` : s);
}
export const one = s => String(s ?? '').replace(/\s+/g, ' ').trim();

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
  if (/requested permissions? to|has been denied|a rule which prevents you|permission .*denied/i.test(out.slice(0, 300))) return 'blocked';
  if (/^\[Request interrupted/.test(out)) return 'stopped';
  return 'failed';
}

// Claude Code transcript lines -> messages, in order.
//   { k: 'user', text }  { k: 'text', text, summed? }  { k: 'note', text }  { k: 'think', text, ms }
//   { k: 'tool', id, tool, name, title, input, out, err, end?, add?, del?, created?, rows? }
export function parseConversation(lines, cwd = null) {
  const p = conversationParser(cwd);
  p.add(lines);
  return p.messages();
}
// The same, for a file that is read on from where it was (convcache.mjs): add() takes the lines
// that came since, messages() gives all so far, as copies: what it makes of them changes with
// what follows (finishTurns), so the parser's own stay as they were read.
// saved: what state() gave, read on from there (a read made in a thread, convcache.mjs).
export function conversationParser(cwd = null, saved = null) {
  const out = saved?.out || [], tools = new Map();
  let lastMsg = saved && saved.last >= 0 ? out[saved.last] : null, board = !!saved?.board;
  cwd = saved ? saved.cwd : cwd;
  for (const m of out) if (m.k === 'tool' && m.id) tools.set(m.id, m);
  const add = lines => { for (const line of lines) {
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
          // the pictures stay in the file: a reference each (convimage.mjs), served on request
          const imgs = imagesOf(b.content);
          if (imgs.length) t.imgs = imgs; else delete t.imgs;
        }
      }
      if (o.isMeta || (Array.isArray(c) && c.every(b => b?.type === 'tool_result'))) continue;
      const text = cleanPrompt(c);
      if (!text) continue;
      lastMsg = null;
      // a background command or agent ended: Claude Code tells the session in a user turn of tags
      if (o.origin?.kind === 'task-notification' || /^<task-notification>/.test(text)) {
        const say = (text.match(/<summary>([\s\S]*?)<\/summary>/)?.[1] || 'A background task ended').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&quot;/g, '"').replace(/&amp;/g, '&').trim();
        out.push({ k: 'note', ts, text: say });
        continue;
      }
      if (/^This session is being continued from a previous conversation/.test(text)) { out.push({ k: 'note', ts, text: 'Continued from an earlier conversation (summary sent to Claude)' }); continue; }
      if (/^\[Request interrupted by user/.test(text)) { out.push({ k: 'note', ts, text: 'Interrupted by you' }); continue; }
      board = userTurn(out, ts, text) || board;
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
  } };
  return { add, messages: () => finishTurns(out.map(m => ({ ...m })), board),
    state: () => ({ out, board, cwd, last: lastMsg ? out.lastIndexOf(lastMsg) : -1 }) };
}

// What was typed, onto the messages: a handoff's brief and the board's own words are taken apart.
// true: it came from the task board. Codex and Gemini sessions use it too (foreignconv.mjs).
export function userTurn(out, ts, text) {
  const ho = parseHandoff(text);
  if (ho) { out.push({ k: 'handoff', ts, ...ho }); return false; }
  const bt = boardTurn(text);
  if (!bt) { out.push({ k: 'user', ts, text }); return false; }
  if (bt.from) out.push({ k: 'handoff', ts, ...bt.from, text: bt.text || '' });
  else if (bt.text) out.push({ k: 'user', ts, text: bt.text });
  for (const n of bt.notes) out.push({ k: 'note', ts, text: n });
  return true;
}

export function finishTurns(out, board) {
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
