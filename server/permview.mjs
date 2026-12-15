// What an approval card shows for a tool call: the same header and body as Claude Code's own
// prompt in VS Code ("Allow this bash command?", "Make this edit to a.ts?" with the diff,
// "Accept this plan?" ...). Pure, except that a Write reads the file it would replace.
import fs from 'node:fs';
import path from 'node:path';
import { isEdit } from './permmodes.mjs';

const MAX_LINES = 400, MAX_FILE = 512 * 1024, CTX = 3;
const lines = s => { const a = String(s ?? '').replace(/\r\n/g, '\n').split('\n'); if (a.length && a.at(-1) === '') a.pop(); return a; };

// One changed block, with the lines both sides share at its edges cut to a few of context.
// Every line is prefixed with '+ ', '- ' or two spaces (the session page's diff format).
export function diffOf(before, after) {
  const a = lines(before), b = lines(after);
  let s = 0, e = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const out = [
    ...a.slice(Math.max(0, s - CTX), s).map(l => '  ' + l),
    ...a.slice(s, a.length - e).map(l => '- ' + l),
    ...b.slice(s, b.length - e).map(l => '+ ' + l),
    ...a.slice(a.length - e, a.length - e + CTX).map(l => '  ' + l),
  ];
  return out.length > MAX_LINES ? [...out.slice(0, MAX_LINES), `  … ${out.length - MAX_LINES} more lines`].join('\n') : out.join('\n');
}

function fileNow(p, cwd) {
  try {
    const abs = path.isAbsolute(p) ? p : path.join(cwd || '', p);
    const st = fs.statSync(abs);
    return st.isFile() && st.size <= MAX_FILE ? fs.readFileSync(abs, 'utf8') : '';
  } catch { return ''; }
}
function editDiff(tool, input, cwd) {
  if (tool === 'Write') return diffOf(fileNow(input.file_path || '', cwd), input.content);
  if (tool === 'NotebookEdit') return input.edit_mode === 'delete' ? '- (this cell is deleted)' : diffOf('', input.new_source);
  const edits = Array.isArray(input.edits) ? input.edits : [input];
  return edits.map(x => diffOf(x.old_string, x.new_string)).join('\n  …\n');
}

const str = v => typeof v === 'string' ? v : '';
const nameOf = p => str(p).replace(/\\/g, '/').split('/').filter(Boolean).pop() || str(p);

function questionsOf(input) {
  return (Array.isArray(input.questions) ? input.questions : []).filter(q => q && str(q.question)).slice(0, 8).map(q => ({
    question: q.question, header: str(q.header), multi: !!q.multiSelect,
    options: (Array.isArray(q.options) ? q.options : []).filter(o => o && str(o.label)).map(o => ({ label: o.label, description: str(o.description), preview: str(o.preview) || null })) }));
}

// { kind, head: [before, strong, after], path, cmd, diff, text, plan, questions }
export function permView(tool, input = {}, cwd = null) {
  const v = { kind: 'tool', head: ['Do you want to proceed with ', tool, '?'], path: null, cmd: null, diff: null, text: null, plan: null, questions: null };
  if (/^(Bash|PowerShell)$/.test(tool) && str(input.command)) return { ...v, kind: 'command', cmd: input.command,
    head: [input.dangerouslyDisableSandbox === true ? 'Run outside sandbox?' : `Allow this ${tool === 'Bash' ? 'bash' : 'PowerShell'} command?`, '', ''] };
  if (isEdit(tool)) {
    const p = str(input.file_path) || str(input.notebook_path);
    return { ...v, kind: 'edit', path: p || null, diff: editDiff(tool, input, cwd), head: [tool === 'Write' ? 'Allow write to ' : 'Make this edit to ', nameOf(p), '?'] };
  }
  if (tool === 'ExitPlanMode') return { ...v, kind: 'plan', plan: str(input.plan) || null, head: [str(input.plan) ? 'Accept this plan?' : 'Exit plan mode?', '', ''] };
  if (tool === 'AskUserQuestion') return { ...v, kind: 'question', questions: questionsOf(input), head: ['Claude has a question', '', ''] };
  if (tool === 'Read') return { ...v, path: str(input.file_path) || null, text: str(input.file_path) || null, head: ['Allow reading from ', nameOf(input.file_path), '?'] };
  if (tool === 'Grep' || tool === 'Glob') return { ...v, text: ['pattern: ' + str(input.pattern), input.path ? 'path: ' + str(input.path) : ''].filter(Boolean).join('\n'),
    head: input.path ? [`Allow ${tool === 'Grep' ? 'grep' : 'glob search'} in `, str(input.path), '?'] : [`Allow this ${tool.toLowerCase()} command?`, '', ''] };
  if (tool === 'WebFetch') return { ...v, text: str(input.url), head: ['Allow fetching this URL?', '', ''] };
  if (tool === 'WebSearch') return { ...v, text: str(input.query), head: ['Allow this web search?', '', ''] };
  if (tool === 'Skill') return { ...v, head: ['Use skill ', '/' + (str(input.skill) || str(input.command)), '?'], text: str(input.args) || null };
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
  const json = Object.keys(input).length ? JSON.stringify(input, null, 2).slice(0, 6000) : null;
  return { ...v, text: json, head: mcp ? ['Do you want to proceed with ', `${mcp[2]} (${mcp[1]})`, '?'] : v.head };
}

// ------------------------------------------------------------------ saved rules
export const DESTINATIONS = ['localSettings', 'userSettings', 'projectSettings', 'session'];
// Claude Code's permission_suggestions, reduced to what a card may hand back: allow rules,
// folders and a mode. Never one that would switch the checks off.
export function cleanSuggestions(list) {
  const out = [];
  for (const s of Array.isArray(list) ? list : []) {
    if (s?.type === 'addRules' && s.behavior === 'allow' && Array.isArray(s.rules)) {
      const rules = s.rules.filter(r => r && str(r.toolName)).map(r => ({ toolName: r.toolName, ...(str(r.ruleContent) ? { ruleContent: r.ruleContent } : {}) }));
      if (rules.length) out.push({ type: 'addRules', rules, behavior: 'allow', destination: s.destination || 'localSettings' });
    } else if (s?.type === 'addDirectories' && Array.isArray(s.directories)) {
      const directories = s.directories.filter(str);
      if (directories.length) out.push({ type: 'addDirectories', directories, destination: s.destination || 'session' });
    } else if (s?.type === 'setMode' && (s.mode === 'acceptEdits' || s.mode === 'default')) out.push({ type: 'setMode', mode: s.mode, destination: 'session' });
  }
  return out;
}
export const ruleText = r => r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName;
export const rulesIn = sugs => sugs.filter(s => s.type === 'addRules').flatMap(s => s.rules.map(ruleText));
// the same updates, saved where the user picked (a mode change is always the session's)
export const savedTo = (sugs, dest) => sugs.map(s => s.type === 'setMode' ? s : { ...s, destination: DESTINATIONS.includes(dest) ? dest : s.destination });

// "This project (just you)" for a run in a worktree: the worktree's own settings file goes
// when the task is merged, so the rules are written to the project's main folder. In place, not
// by rename: the worktree's copy is a hard link to it, and the running session sees it too.
export function saveLocalRules(root, rules) {
  const dir = path.join(root, '.claude'), file = path.join(dir, 'settings.local.json');
  let s = {};
  if (fs.existsSync(file)) s = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '') || '{}');
  const p = s.permissions ||= {};
  const had = Array.isArray(p.allow) ? p.allow : [];
  const allow = [...new Set([...had, ...rules])];
  if (allow.length === had.length) return false;
  p.allow = allow;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(s, null, 2) + '\n');
  return true;
}
