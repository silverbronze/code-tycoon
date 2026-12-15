// Runs whose permission prompts are answered from Code Tycoon. A plain `claude -p` has no one to
// ask, so it denies what it would prompt for and hides the two tools that are a prompt by nature:
// AskUserQuestion (a question with choices) and ExitPlanMode ("Accept this plan?"). Started with
// --permission-prompt-tool it has them all, as in VS Code. The tool is a tiny MCP endpoint on
// this server (/mcp/<key>, perms.mjs); the key is made per run and dies with it, so nothing
// secret goes on the command line.
// A leaf module: llm.mjs starts runs with it, perms.mjs reads it.
import crypto from 'node:crypto';

const runs = new Map(); // key -> { key, owner, cwd, mode, waited, since }
let base = null;
const closers = [];
// index.mjs calls this once the server listens; without it runs start as before (a missing
// prompt tool is fatal to the CLI)
export function setPermBase(url) { base = url; }
export const permBase = () => base;
export function onRunClosed(fn) { closers.push(fn); }

// owner: { kind: 'task', id } | { kind: 'reply', sid } | { kind: 'session', sid }
export function openRun(owner, cwd, mode = 'full') {
  if (!base || !owner) return null;
  const key = crypto.randomBytes(18).toString('hex');
  runs.set(key, { key, owner, cwd, mode, waited: 0, since: 0 });
  return key;
}
export function closeRun(key) { if (runs.delete(key)) for (const f of closers) f(key); }
export const runOf = key => runs.get(key) || null;
export const runBySid = sid => (sid && [...runs.values()].find(r => r.owner.sid === sid)) || null;

// the flags that go before the last variadic one (--mcp-config is variadic too: a flag must follow)
export const permArgs = key => key ? ['--mcp-config', JSON.stringify({ mcpServers: { codetycoon: { type: 'http', url: `${base}/mcp/${key}`, timeout: 24 * 3600e3 } } }),
  '--permission-prompt-tool', 'mcp__codetycoon__approve'] : [];

// Time spent waiting for the user does not count against the run's own time limit.
export function setWaiting(key, on, now = Date.now()) {
  const r = runs.get(key);
  if (!r || on === !!r.since) return;
  if (on) r.since = now; else { r.waited += now - r.since; r.since = 0; }
}
export function waitedMs(key, now = Date.now()) {
  const r = runs.get(key);
  return r ? r.waited + (r.since ? now - r.since : 0) : 0;
}
