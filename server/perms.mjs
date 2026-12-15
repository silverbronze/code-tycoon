// Live permission requests: the prompts Claude Code shows in VS Code or the terminal ("Allow this
// bash command?", "Make this edit to a.ts?", "Accept this plan?", a question with choices), with
// the same answers (Yes / Yes, allow … for … / No / Tell Claude what to do instead), answered
// from Code Tycoon. A request reaches us in up to two ways at once and is one card:
//   - the PermissionRequest hook (hooks-install.mjs): fires in the user's own sessions and in
//     runs we start; brings the session id and Claude Code's suggested rules. Its HTTP request
//     is held open until the answer
//   - the prompt tool of a run we started (permrun.mjs, /mcp/<key> below): the same request as
//     a tool call that may wait for hours, kept alive. The hook's copy ends earlier; the card stays
// How long a card waits:
//   - with the prompt tool, up to TOOL_WAIT; the hook alone (a run started without it): RUN_WAIT.
//     No answer by then = denied, and it comes back as the after-run Allow / Deny card
//   - the user's own session: VS Code shows its own dialog next to ours and whichever is answered
//     first counts, so the card stays (VSCODE_WAIT); elsewhere OWN_WAIT, since the docs don't say
//     the terminal's dialog shows while the hook runs. An answer there settles ours (dropFor)
// Pending requests are kept in memory only: a restart drops the held connections too.
//
// Runs through the Agent SDK (claudesdk.mjs, CODETYCOON_CLAUDE_SDK=1) ask through canUseTool
// instead (askLive). Their hook request gets no decision, so Claude Code goes on to canUseTool.
import crypto from 'node:crypto';
import { db } from './db.mjs';
import { runningTaskFor, grantLive, onBoard } from './board.mjs';
import { followRunning, grantFollow, onReplies } from './replies.mjs';
import { sdkSession, setPermissionAsker } from './claudesdk.mjs';
import { modeAllows, toMode } from './permmodes.mjs';
import { permView, cleanSuggestions, rulesIn, savedTo, saveLocalRules } from './permview.mjs';
import { runOf, runBySid, setWaiting, onRunClosed } from './permrun.mjs';

const secs = (v, min, dflt) => Math.max(min, Number(v) || dflt) * 1000;
const RUN_WAIT = secs(process.env.CODETYCOON_PERM_WAIT_RUN, 30, 540);
const OWN_WAIT = secs(process.env.CODETYCOON_PERM_WAIT, 10, 45);
const VSCODE_WAIT = secs(process.env.CODETYCOON_PERM_WAIT, 10, 540);
const TOOL_WAIT = secs(process.env.CODETYCOON_PERM_WAIT_TOOL, 30, 12 * 3600);

// What Claude Code itself tells the model when the user says no
const REFUSED = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). ";
const STOP = REFUSED + 'STOP what you are doing and wait for the user to tell you how to proceed.';
const BECAUSE = REFUSED + 'The user provided the following reason for the rejection: ';
const KEEP_PLANNING = 'User chose to stay in plan mode and continue planning';
// a board run ends its turn to "wait": the question goes in its report
const TASK_STOP = ' End your turn now with your JSON report: status "needs-you", and one ask for how the user wants to go on.';
const NOBODY = 'Nobody answered this permission request in time.';

const pending = new Map(); // id -> request; r.outs: who waits for the answer ({ via, send })
const allowAllSessions = new Set(); // own sessions answered "Bypass permissions"
const listeners = [];
export function onPerms(fn) { listeners.push(fn); }
const changed = () => { for (const l of listeners) l({ type: 'perms' }); };

const projectName = pid => (pid && db.prepare('SELECT name FROM projects WHERE id=?').get(pid)?.name) || null;
const sessionOf = sid => (sid && db.prepare('SELECT project_id pid, title, entrypoint FROM sessions WHERE id=?').get(sid)) || null;

const view = r => ({ id: r.id, sid: r.sid, pid: r.pid, project: r.project, owner: r.owner, title: r.title, tool: r.tool, why: r.why,
  at: r.at, until: r.until, suggestions: r.suggestions, canBypass: r.tool !== 'AskUserQuestion', ...r.view });
export function listPerms() { return { perms: [...pending.values()].sort((a, b) => a.at - b.at).map(view) }; }

// who asks: a running board task, a running reply follow-up, a session started from the app
// (handoff.mjs), or the user's own session
function ownerOf({ sid, cwd, run }) {
  const o = run?.owner;
  const task = !o || o.kind === 'task' ? runningTaskFor(o ? { id: o.id } : { sid, cwd }) : null;
  if (task) return { owner: { kind: 'task', id: task.id }, pid: task.pid, project: task.project, title: task.title, mode: task.mode, root: task.root };
  sid = o?.sid || sid;
  const follow = sid && o?.kind !== 'session' ? followRunning(sid) : null;
  if (follow) return { owner: { kind: 'reply', sid }, pid: follow.pid, title: follow.title, mode: follow.mode };
  run ||= runBySid(sid);
  return { owner: { kind: 'session', sid }, title: run?.title || null, mode: run ? run.mode : allowAllSessions.has(sid) ? 'full' : null };
}
const sameOwner = (a, b) => a.kind === b.kind && (a.id || a.sid) === (b.id || b.sid);
const inputKey = (tool, input) => tool === 'ExitPlanMode' ? tool : JSON.stringify(input);

const approvePlan = (r, mode) => ({ behavior: 'allow', updatedInput: r.input, updatedPermissions: [{ type: 'setMode', mode, destination: 'session' }] });
const byMode = r => r.tool === 'ExitPlanMode' ? approvePlan(r, 'acceptEdits') : { behavior: 'allow' };

// h: the hook payload (or the same fields from the prompt tool / the SDK).
// send(decision | null) answers the one who asks: { behavior, updatedInput?, updatedPermissions?,
// message?, interrupt? }, null = no decision. Returns a handle for dropRequest().
function ask(h, send, { via, run = null, wait = null }) {
  const tool = String(h.tool_name || 'a tool'), input = h.tool_input || {};
  const who = ownerOf({ sid: h.session_id || null, cwd: h.cwd, run });
  const out = { via, send }, suggestions = cleanSuggestions(h.permission_suggestions);
  const twin = [...pending.values()].find(r => r.tool === tool && sameOwner(r.owner, who.owner) && !r.outs.some(o => o.via === via) && inputKey(tool, r.input) === inputKey(tool, input));
  if (twin) {
    twin.outs.push(out);
    twin.sid ||= h.session_id || null;
    if (!twin.suggestions.length) twin.suggestions = suggestions;
    if (via === 'tool') { twin.key = run.key; setWaiting(run.key, true); setUntil(twin, Date.now() + TOOL_WAIT); }
    changed();
    return { r: twin, out };
  }
  // the mode was switched after the run started: answer for it
  if (modeAllows(who.mode, tool)) { send(byMode({ tool, input })); return null; }
  const s = sessionOf(h.session_id || who.owner.sid);
  const pid = who.pid ?? s?.pid ?? null;
  const r = {
    id: crypto.randomBytes(5).toString('hex'), sid: h.session_id || who.owner.sid || null, pid, project: who.project || projectName(pid) || null,
    owner: who.owner, title: who.title || s?.title || null, root: who.root || null, key: run?.key || null,
    tool, input, suggestions, view: permView(tool, input, h.cwd || run?.cwd), why: String(input.description || '').slice(0, 300),
    at: Date.now(), until: 0, outs: [out], timer: null,
  };
  pending.set(r.id, r);
  if (r.key) setWaiting(r.key, true);
  const own = who.owner.kind === 'session' && !run && !runBySid(r.sid);
  setUntil(r, r.at + (wait ?? (via === 'tool' ? TOOL_WAIT : !own ? RUN_WAIT : s?.entrypoint === 'claude-vscode' ? VSCODE_WAIT : OWN_WAIT)));
  changed();
  return { r, out };
}
function setUntil(r, until) {
  clearTimeout(r.timer);
  r.until = until;
  r.timer = setTimeout(() => settle(r, null), until - Date.now());
}
function settle(r, decision) {
  if (!pending.delete(r.id)) return;
  clearTimeout(r.timer);
  if (r.key && ![...pending.values()].some(x => x.key === r.key)) setWaiting(r.key, false);
  for (const o of r.outs) try { o.send(decision); } catch {}
  changed();
}
// one of the two connections was closed by Claude Code (session ended, hook timed out, the
// other one answered): the card goes with the last one
export function dropRequest(handle) {
  if (!handle || !pending.has(handle.r.id)) return;
  handle.r.outs = handle.r.outs.filter(o => o !== handle.out);
  try { handle.out.send(null); } catch {}
  if (!handle.r.outs.length) settle(handle.r, null);
}
onRunClosed(key => { for (const r of [...pending.values()]) if (r.key === key) settle(r, null); });

// the permissions switch moved while requests wait: the ones the new mode answers go through
function sweep() {
  for (const r of [...pending.values()]) {
    const mode = r.owner.kind === 'task' ? runningTaskFor({ id: r.owner.id })?.mode : r.owner.kind === 'reply' ? followRunning(r.owner.sid)?.mode : runBySid(r.sid)?.mode;
    if (mode && modeAllows(mode, r.tool)) settle(r, byMode(r));
  }
}
onBoard(() => { if (pending.size) sweep(); });
onReplies(() => { if (pending.size) sweep(); });

// ------------------------------------------------------------------ the three ways in
// the hook: respond(body | null) answers the held HTTP request
export function onPermissionRequest(h, respond) {
  // a session the SDK drives: no decision here, its canUseTool asks (askLive)
  if (sdkSession(h.session_id)) { respond(null); return null; }
  return ask(h, d => respond(d && { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: d } }), { via: 'hook' });
}

// the SDK (canUseTool): resolves to the decision, null when nobody answered or the run ended
const SDK_WAIT = Number(process.env.CODETYCOON_TASK_MINUTES || 60) * 60e3;
export function askLive(h, signal, wait = SDK_WAIT) {
  return new Promise(resolve => {
    const handle = ask(h, resolve, { via: 'sdk', wait });
    if (handle && signal) signal.addEventListener('abort', () => dropRequest(handle), { once: true });
  });
}
setPermissionAsker(askLive);

// the prompt tool: a minimal MCP server (streamable HTTP) with one tool. A waiting call is an
// event stream with a progress note every few seconds: without one Claude Code gives the call up after 5 minutes.
const PING_MS = 15e3;
export function onPermTool(key, body, req, res) {
  const run = runOf(key);
  if (!run) return res.writeHead(404).end();
  if (req.method !== 'POST') return res.writeHead(405).end();
  let m; try { m = JSON.parse(body); } catch { return res.writeHead(400).end(); }
  if (m?.id === undefined) return res.writeHead(202).end(); // a notification
  const json = o => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, ...o }));
  if (m.method === 'initialize') return json({ result: { protocolVersion: m.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'codetycoon', version: '1' } } });
  if (m.method === 'ping') return json({ result: {} });
  if (m.method === 'tools/list') return json({ result: { tools: [{ name: 'approve', description: 'Used by Claude Code itself to show the user a permission prompt. Never call it.',
    inputSchema: { type: 'object', properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } }, required: ['tool_name', 'input'] } }] } });
  if (m.method !== 'tools/call') return json({ error: { code: -32601, message: 'method not found' } });
  const a = m.params?.arguments || {}, input = a.input || {};
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  res.write(': waiting for the user\n\n');
  const progressToken = m.params?._meta?.progressToken;
  let beats = 0;
  const ping = setInterval(() => res.write(progressToken === undefined ? ': still waiting\n\n'
    : `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken, progress: ++beats } })}\n\n`), PING_MS);
  const handle = ask({ tool_name: a.tool_name, tool_input: input, cwd: run.cwd }, d => {
    clearInterval(ping);
    d = !d ? { behavior: 'deny', message: NOBODY } : d.behavior === 'allow' ? { ...d, updatedInput: d.updatedInput || input } : d;
    res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: JSON.stringify(d) }] } })}\n\n`);
  }, { via: 'tool', run });
  res.on('close', () => { clearInterval(ping); dropRequest(handle); });
}

// the session went on without us (answered in the terminal, the turn ended). `post`: a
// PostToolUse payload, which settles only the request for that same call (another tool may
// finish alongside while a request waits)
export function dropFor(sid, post = null) {
  const i = post?.tool_input || {};
  for (const r of [...pending.values()]) {
    if (r.sid !== sid) continue;
    if (post && (post.tool_name !== r.tool || ['command', 'file_path'].some(k => r.input[k] && i[k] !== r.input[k]))) continue;
    settle(r, null);
  }
}

// ------------------------------------------------------------------ the answer
// b: { choice, dest?, text?, command?, answers? }
//   yes      once. A plan: approved, edits accepted from here on. A question: `answers`
//            { question: the picked label(s) or the user's own words }. `command`: edited first
//   always   Claude Code's suggestion, saved to `dest`. A plan: approved, edits asked one by one
//   no       with `text`: what to do instead; without: stop and wait for the user
//   bypass   yes, and nothing more is asked in this task / session
// A bare string is an answer from a page loaded before this: Allow | Allow all | Deny.
export function answerPerm(id, b) {
  const r = pending.get(id);
  if (!r) return { error: 'already answered, or the session moved on' };
  if (typeof b === 'string') b = { choice: /^allow all/i.test(b) ? 'bypass' : /^allow/i.test(b) ? 'yes' : /^deny/i.test(b) ? 'no' : b };
  const { choice } = b || {}, plan = r.tool === 'ExitPlanMode', question = r.tool === 'AskUserQuestion';
  if (!['yes', 'always', 'no', 'bypass'].includes(choice)) return { error: 'answer yes, always, no or bypass' };
  const words = String(b.text || '').trim().slice(0, 8000);
  const own = r.owner.kind === 'session' && !runBySid(r.sid);

  if (choice === 'no') {
    const message = plan ? (words ? `${KEEP_PLANNING}. The user said: ${words}` : KEEP_PLANNING + (r.owner.kind === 'task' ? '.' + TASK_STOP : ''))
      : words ? BECAUSE + words : STOP + (r.owner.kind === 'task' ? TASK_STOP : '');
    // a plain No stops the turn, as in VS Code; a `-p` run would end in an error, so it is told to stop
    settle(r, { behavior: 'deny', message, ...(own && !words && !plan ? { interrupt: true } : {}) });
    grant(r, { denied: true });
    return { ok: true };
  }

  if (question) {
    const given = b.answers && typeof b.answers === 'object' ? b.answers : {}, answers = {};
    for (const q of r.view.questions) {
      const a = String(given[q.question] ?? '').trim().slice(0, 4000);
      if (!a) return { error: 'answer every question first' };
      answers[q.question] = a;
    }
    settle(r, { behavior: 'allow', updatedInput: { ...r.input, answers } });
    return { ok: true };
  }

  if (plan) {
    const manual = choice === 'always';
    settle(r, approvePlan(r, manual ? 'default' : 'acceptEdits'));
    grant(r, { mode: choice === 'bypass' ? 'full' : manual ? 'manual' : 'ask' });
    return { ok: true };
  }

  // the card is settled before grant(): that saves the new mode, and sweep() would answer this one too
  const d = { behavior: 'allow' };
  let then = null;
  if (r.view.cmd && typeof b.command === 'string' && b.command.trim() && b.command !== r.input.command) d.updatedInput = { ...r.input, command: b.command };
  let note = null;
  if (choice === 'always') {
    if (!r.suggestions.length) return { error: 'nothing to save for this one' };
    let up = savedTo(r.suggestions, b.dest);
    const rules = rulesIn(up);
    if (r.root && rules.length && up.some(u => u.type === 'addRules' && u.destination === 'localSettings')) {
      try { saveLocalRules(r.root, rules); } catch (e) { note = 'Allowed for this task only: .claude/settings.local.json could not be written (' + e.message + ')'; }
      up = up.map(u => u.destination === 'localSettings' ? { ...u, destination: 'session' } : u);
    }
    d.updatedPermissions = up;
    then = { rules, ...(up.some(u => u.type === 'setMode' && u.mode === 'acceptEdits') ? { mode: 'ask' } : {}) };
  }
  if (choice === 'bypass') then = { mode: 'full' };
  settle(r, d);
  if (then) grant(r, then);
  // the rest of the same session may be covered now (several edits waiting at once)
  if (choice === 'bypass') for (const x of [...pending.values()]) if (sameOwner(x.owner, r.owner) && modeAllows('full', x.tool)) settle(x, byMode(x));
  sweep();
  return note ? { ok: true, note } : { ok: true };
}

// what an answer changes for the rest of the run and its later ones
function grant(r, { mode = null, rules = [], denied = false }) {
  const refused = denied ? (r.view.cmd ? [`${r.tool}(${r.input.command})`] : [r.tool]) : [];
  if (r.owner.kind === 'task') return grantLive(r.owner.id, { mode, rules, refused });
  if (r.owner.kind === 'reply') return grantFollow(r.owner.sid, { mode, rules, refused });
  const run = runBySid(r.sid);
  if (run) { if (mode) run.mode = toMode(mode); } else if (mode === 'full') allowAllSessions.add(r.sid);
}
