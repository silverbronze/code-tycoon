// Live permission requests. Claude Code posts a PermissionRequest hook (installed with the
// others by hooks-install.mjs) whenever it would ask before running a tool: in the user's own
// sessions and in `claude -p` runs alike (board tasks and reply follow-ups set to "Ask me
// first"). The HTTP request is held open until the user answers in Code Tycoon (Allow, Allow
// all, Deny), and the answer goes back as the hook's decision.
//   - a board task or reply follow-up waits up to RUN_WAIT: nobody is at a terminal for it;
//     no answer by then = no decision, so `-p` denies it and it comes back as the after-run
//     Allow / Deny card (denialAsks)
//   - one of the user's own sessions waits up to OWN_WAIT (short: the docs don't say whether
//     the terminal dialog waits for the hook), then Claude Code's own dialog decides as usual;
//     an answer in the terminal first settles it too (PostToolUse / Stop drop it)
// Pending requests are kept in memory only: a restart drops the held HTTP requests too.
//
// Runs through the Agent SDK (claudesdk.mjs, CODETYCOON_CLAUDE_SDK=1) ask through canUseTool
// instead (askLive): the same card, but it waits as long as the run may last. Their hook
// request gets no decision at once, so Claude Code goes on to canUseTool.
import crypto from 'node:crypto';
import { db } from './db.mjs';
import { runningTaskFor, grantLive } from './board.mjs';
import { followRunning, grantFollow } from './replies.mjs';
import { sdkSession, setPermissionAsker } from './claudesdk.mjs';

const RUN_WAIT = Math.max(30, Number(process.env.CODETYCOON_PERM_WAIT_RUN) || 540) * 1000;
const OWN_WAIT = Math.max(10, Number(process.env.CODETYCOON_PERM_WAIT) || 45) * 1000;
// the hook's own timeout (hooks-install.mjs) must stay above both
export const HOOK_TIMEOUT_S = 600;

const pending = new Map(); // id -> request (+ respond, timer)
const allowAllSessions = new Set(); // own sessions answered "Allow all for this session"
const listeners = [];
export function onPerms(fn) { listeners.push(fn); }
const changed = () => { for (const l of listeners) l({ type: 'perms' }); };

const shellOf = tool => /^(Bash|PowerShell)$/.test(tool);
const projectName = pid => (pid && db.prepare('SELECT name FROM projects WHERE id=?').get(pid)?.name) || null;
const sessionOf = sid => (sid && db.prepare('SELECT project_id pid, title FROM sessions WHERE id=?').get(sid)) || null;

const view = r => ({ id: r.id, sid: r.sid, pid: r.pid, project: r.project, owner: r.owner, title: r.title, tool: r.tool, cmd: r.cmd,
  detail: r.detail, why: r.why, at: r.at, until: r.until });
export function listPerms() { return { perms: [...pending.values()].sort((a, b) => a.at - b.at).map(view) }; }

const decision = (behavior, message) => ({ hookSpecificOutput: { hookEventName: 'PermissionRequest',
  decision: behavior === 'allow' ? { behavior } : { behavior, message: message || 'The user denied this in Code Tycoon.' } } });

// An SDK run's request (canUseTool): the card waits up to `wait` ms (the run's own limit), or
// until the run ends (signal). Resolves 'allow' | 'allow-all' | 'deny' | null (no answer).
const SDK_WAIT = Number(process.env.CODETYCOON_TASK_MINUTES || 60) * 60e3;
export function askLive(h, signal, wait = SDK_WAIT) {
  return new Promise(resolve => {
    const r = onPermissionRequest(h, (body, ans) => {
      const b = body?.hookSpecificOutput?.decision?.behavior;
      resolve(b === 'allow' ? (/^allow all/i.test(ans || '') ? 'allow-all' : 'allow') : b === 'deny' ? 'deny' : null);
    }, { wait, sdk: true });
    if (r && signal) signal.addEventListener('abort', () => r.respond(null), { once: true });
  });
}
setPermissionAsker(askLive);

// h: the hook payload; respond(body | null, answer) answers the held HTTP request (null = no decision)
export function onPermissionRequest(h, respond, { wait = null, sdk = false } = {}) {
  const sid = h.session_id || null, tool = String(h.tool_name || 'a tool');
  // the hook of a session the SDK drives: no decision here, its canUseTool asks (askLive)
  if (!sdk && sdkSession(sid)) return respond(null);
  const input = h.tool_input || {};
  const task = runningTaskFor({ sid, cwd: h.cwd });
  const follow = !task && sid ? followRunning(sid) : null;
  // switched to "Bypass permissions" (or "Allow all") after the run started: allow at once
  if ((task || follow)?.mode === 'full' || allowAllSessions.has(sid)) return respond(decision('allow'));
  const s = sessionOf(sid);
  const pid = task?.pid ?? follow?.pid ?? s?.pid ?? null;
  const cmd = shellOf(tool) && typeof input.command === 'string' ? input.command : null;
  const r = {
    id: crypto.randomBytes(5).toString('hex'), sid, pid, project: task?.project || projectName(pid) || null,
    owner: task ? { kind: 'task', id: task.id } : follow ? { kind: 'reply', sid } : { kind: 'session', sid },
    title: task?.title || follow?.title || s?.title || null,
    tool, cmd, detail: cmd ? null : JSON.stringify(input).slice(0, 600), why: String(input.description || '').slice(0, 300),
    rules: cmd ? [`${tool}(${cmd})`] : [tool],
    at: Date.now(), until: Date.now() + (wait ?? (task || follow ? RUN_WAIT : OWN_WAIT)), respond: null, timer: null,
  };
  r.respond = (body, ans) => {
    if (!pending.has(r.id)) return;
    pending.delete(r.id); clearTimeout(r.timer);
    try { respond(body, ans); } catch {}
    changed();
  };
  r.timer = setTimeout(() => r.respond(null), r.until - r.at);
  pending.set(r.id, r);
  changed();
  return r;
}

// the session went on without us (answered in the terminal, the turn ended). `post`: a
// PostToolUse payload, which settles only the request for that same call (another tool may
// finish alongside while a request waits)
export function dropFor(sid, post = null) {
  for (const r of [...pending.values()]) {
    if (r.sid !== sid) continue;
    if (post && (post.tool_name !== r.tool || (r.cmd && post.tool_input?.command !== r.cmd))) continue;
    r.respond(null);
  }
}
// the held HTTP request was closed by Claude Code (session ended, hook timed out)
export function dropRequest(r) { if (r && pending.has(r.id)) r.respond(null); }

// answer: Allow | Allow all | Deny
export function answerPerm(id, answer) {
  const r = pending.get(id);
  if (!r) return { error: 'already answered, or the session moved on' };
  answer = String(answer || '');
  if (!/^(allow|deny)/i.test(answer)) return { error: 'answer Allow or Deny' };
  const yes = /^allow/i.test(answer), all = /^allow all/i.test(answer);
  if (r.owner.kind === 'task') grantLive(r.owner.id, answer, r.rules);
  else if (r.owner.kind === 'reply') grantFollow(r.owner.sid, answer, r.rules);
  else if (all && r.sid) allowAllSessions.add(r.sid);
  r.respond(decision(yes ? 'allow' : 'deny'), answer);
  // "Allow all" answers the rest of the same task / session at once
  if (all) for (const x of [...pending.values()]) if (x.sid === r.sid || (r.owner.kind === 'task' && x.owner.kind === 'task' && x.owner.id === r.owner.id)) x.respond(decision('allow'), answer);
  return { ok: true };
}
