// Board task runs (and reply follow-ups) through the Claude Agent SDK instead of one
// `claude -p` per turn. Opt-in: CODETYCOON_CLAUDE_SDK=1. Everything else keeps `claude -p`.
//
// What the open session buys over `-p`:
//   - permission requests reach Code Tycoon through canUseTool and wait for the user as long as
//     the run may last (the HTTP hook path gives up after ~9 minutes, then -p denies)
//   - a turn that ends while background agents or commands are still out is not over: the
//     session stays open and Claude Code starts the next turn when they report back
//   - Stop interrupts the turn (the transcript stays whole) before the process goes
//   - the user can send a message into the running session (send), and switch its mode
//   - what it is doing right now streams out as events (onEvent), for the task card
//
// The same claude executable runs underneath (findClaudeCli), with the user's own settings,
// so transcripts, hooks and the city see the session exactly like a -p run.
//
// Anthropic's terms: "Unless previously approved, Anthropic does not allow third party
// developers to offer claude.ai login or rate limits for their products, including agents
// built on the Claude Agent SDK." That is why this stays off unless the user turns it on.
import { findClaudeCli } from './paths.mjs';

export const sdkOn = () => process.env.CODETYCOON_CLAUDE_SDK === '1';

let queryFn = null;
// tests swap the SDK's query() for a scripted one
export function _setSdkQuery(fn) { queryFn = fn; }
async function getQuery() {
  if (queryFn) return queryFn;
  const m = await import('@anthropic-ai/claude-agent-sdk');
  return m.query;
}

// sessions driven from here: their PermissionRequest hook must not be held (perms.mjs), or it
// would answer before canUseTool is ever asked
const live = new Set();
export const sdkSession = sid => !!sid && live.has(sid);

// perms.mjs registers the function that shows an 'Allow?' card and waits for the answer:
// asker({ session_id, tool_name, tool_input, cwd }, signal) -> 'allow' | 'allow-all' | 'deny' | null
let asker = null;
export function setPermissionAsker(fn) { asker = fn; }

// how long a finished turn waits, once its background tasks are all back, for the turn Claude
// Code starts with their results before the run counts as over
const BG_GRACE_MS = Number(process.env.CODETYCOON_SDK_BG_GRACE_MS) || 120e3;
// a Stop gives the interrupted turn this long to end on its own before the process is closed
const STOP_GRACE_MS = 5e3;

const ruleOf = (tool, input) => typeof input?.command === 'string' && /^(Bash|PowerShell)$/.test(tool)
  ? { toolName: tool, ruleContent: input.command } : { toolName: tool };

// One line for the task card: "Edit web/src/board.ts", "Bash npm test"
export function toolLabel(name, input = {}) {
  const short = s => { s = String(s).replace(/\s+/g, ' ').trim(); return s.length > 90 ? s.slice(0, 89) + '…' : s; };
  const file = p => String(p || '').replace(/\\/g, '/').split('/').slice(-3).join('/');
  if (input.file_path || input.notebook_path) return `${name} ${file(input.file_path || input.notebook_path)}`;
  if (typeof input.command === 'string') return `${name} ${short(input.command)}`;
  if (input.pattern) return `${name} ${short(input.pattern)}`;
  if (input.description) return `${name} ${short(input.description)}`;
  if (input.url) return `${name} ${short(input.url)}`;
  if (input.query) return `${name} ${short(input.query)}`;
  return name;
}

// o: the runAgent options of a task run, plus
//   isDone(text) -> true when the reply holds what the caller waits for (the board's JSON report)
//   onEvent({ kind: 'tool'|'say'|'wait'|'you', label }) -> live activity
//   costBase: the session's running total before this run (a resumed session's first result
//             already carries the earlier turns)
// resolves like runClaude: { res, text, cost, total, sid, model, denials }
export async function runClaudeSdk(o, model) {
  const query = await getQuery();
  const full = o.perm === 'full';
  // the input stream: the prompt, then whatever the user sends while it runs
  const queue = [];
  let wake = null, ended = false;
  const push = text => { queue.push({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null }); wake?.(); };
  async function* input() {
    while (!ended) {
      while (queue.length) yield queue.shift();
      if (ended) return;
      await new Promise(r => { wake = r; });
      wake = null;
    }
  }
  push(o.prompt);

  let sid = o.resume || null;
  const ask = async (tool, inp, { signal } = {}) => {
    // questions go in the JSON report (the board's to-do), where the user answers them
    if (tool === 'AskUserQuestion') return { behavior: 'deny', message: 'Nobody watches this session live. Put the question in your JSON report under "asks" and end the turn; the user answers it on the board.' };
    if (!asker) return { behavior: 'deny', message: 'Nobody can answer permission requests here.' };
    const d = await asker({ session_id: sid, tool_name: tool, tool_input: inp, cwd: o.cwd }, signal);
    if (d === 'allow' || d === 'allow-all') {
      // "Allow all": the rest of this run goes without asking (board.mjs sets the task to full too)
      if (d === 'allow-all') handle.setMode('full');
      return { behavior: 'allow', updatedInput: inp, updatedPermissions: [{ type: 'addRules', rules: [ruleOf(tool, inp)], behavior: 'allow', destination: 'session' }] };
    }
    return { behavior: 'deny', message: d === 'deny' ? 'The user denied this in Code Tycoon. Do not use it; do without it or say what is left.' : 'Nobody answered this permission request in time.' };
  };

  const exe = findClaudeCli();
  const q = query({
    prompt: input(),
    options: {
      cwd: o.cwd,
      ...(model ? { model } : {}),
      ...(o.effort ? { effort: o.effort } : {}),
      ...(exe ? { pathToClaudeCodeExecutable: exe } : {}),
      permissionMode: full ? 'bypassPermissions' : 'acceptEdits',
      // lets a running task switch to "Bypass permissions" (Allow all, the mode switch)
      allowDangerouslySkipPermissions: true,
      ...(!full && o.allow?.length ? { allowedTools: o.allow } : {}),
      ...(o.dirs?.length ? { additionalDirectories: o.dirs } : {}),
      ...(o.resume ? { resume: o.resume } : o.name ? { title: o.name } : {}),
      // a fresh session whose id the caller picked (handoff.mjs opens it before the run ends)
      ...(!o.resume && o.sessionId ? { extraArgs: { 'session-id': o.sessionId } } : {}),
      ...(o.budgetUsd ? { maxBudgetUsd: Number(o.budgetUsd) } : {}),
      env: { ...process.env, CODETYCOON_INTERNAL: '', VISUALIZER_INTERNAL: '', ...o.env },
      canUseTool: ask,
    },
  });

  let stopping = false, timedOut = false, closed = false, graceTimer = null, stopTimer = null;
  const close = () => {
    if (closed) return;
    closed = true; ended = true; wake?.();
    clearTimeout(graceTimer); clearTimeout(stopTimer);
    try { q.close(); } catch {}
  };
  // what board.mjs / replies.mjs keep in procs: Stop sets .stopped and calls kill(), like a child process
  const handle = {
    stopped: false, sdk: true,
    send(text) { if (ended) return false; push(String(text)); o.onEvent?.({ kind: 'you', label: String(text).replace(/\s+/g, ' ').slice(0, 200) }); return true; },
    setMode(perm) { if (!ended) q.setPermissionMode(perm === 'full' ? 'bypassPermissions' : 'acceptEdits').catch(() => {}); },
    kill() {
      if (stopping || closed) return;
      stopping = true;
      q.interrupt().catch(() => {});
      stopTimer = setTimeout(close, STOP_GRACE_MS);
    },
  };
  o.onSpawn?.(handle);
  const timer = setTimeout(() => { timedOut = true; handle.kill(); }, o.timeoutMs || 60 * 60e3);

  let text = '', total = 0, last = null, err = null;
  const denials = [];
  let bg = 0;
  const over = () => stopping || (o.isDone ? o.isDone(text) : true);
  try {
    for await (const m of q) {
      if (m.session_id && m.session_id !== sid) { live.delete(sid); sid = m.session_id; }
      if (sid) live.add(sid);
      if (m.type === 'system' && m.subtype === 'background_tasks_changed') {
        bg = Array.isArray(m.tasks) ? m.tasks.length : 0;
        // the last one came back and no turn started for it: the run is over after a grace period
        if (!bg && last && !over()) { clearTimeout(graceTimer); graceTimer = setTimeout(close, BG_GRACE_MS); }
        if (bg) o.onEvent?.({ kind: 'wait', label: `${bg} in the background` });
      } else if (m.type === 'assistant' && !m.parent_tool_use_id) {
        clearTimeout(graceTimer);
        for (const b of m.message?.content || []) {
          if (b.type === 'tool_use') o.onEvent?.({ kind: 'tool', label: toolLabel(b.name, b.input) });
          else if (b.type === 'text' && b.text?.trim()) o.onEvent?.({ kind: 'say', label: b.text.replace(/\s+/g, ' ').trim().slice(0, 300) });
        }
      } else if (m.type === 'result') {
        last = m;
        total = Math.max(total, Number(m.total_cost_usd) || 0);
        denials.push(...(m.permission_denials || []));
        if (m.subtype === 'success') text = String(m.result ?? text);
        else err = (Array.isArray(m.errors) && m.errors.join('; ')) || m.subtype;
        // done, stopped, or nothing left to wait for: close. Background work still out: the
        // session stays open, Claude Code starts the next turn when it reports back
        if (over() || !bg) break;
        o.onEvent?.({ kind: 'wait', label: `Waiting for ${bg} background task${bg > 1 ? 's' : ''}` });
      }
    }
  } catch (e) {
    if (!stopping && !closed) err = e.code === 'ENOENT' ? 'Claude Code CLI not found (set CODETYCOON_CLAUDE)' : e.message;
  } finally {
    clearTimeout(timer);
    close();
    live.delete(sid);
  }
  if (handle.stopped) throw new Error('stopped');
  if (timedOut) throw new Error('timed out');
  if (!last && err) throw new Error(String(err).slice(0, 300));
  if (!last) throw new Error('the session ended without a result');
  if (err && !text) throw new Error(String(err).slice(0, 300));
  return { text, cost: Math.max(0, total - (Number(o.costBase) || 0)), total, sid, model, denials };
}
