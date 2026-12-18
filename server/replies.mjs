// Replies: the last message of every prompt you asked in a Claude Code session, in your to-do.
//
// When a turn of a session in a tracked project ends, its final reply (the summary Claude
// leaves) shows as one card until you deal with it:
//   - OK: seen, nothing to do (the card comes back when the session finishes another turn)
//   - Merge: commit what the session changed and bring it into the main folder's branch.
//     A session in a git worktree (`claude --worktree`, .claude/worktrees/x, or any linked
//     worktree): commit everything in it, then merge its branch into the branch the main
//     folder is on. A session in the main folder: commit only the files that session wrote
//     (other sessions edit the same folder), on the branch the folder is on.
//   - a follow-up: one more turn of the same session (`claude -p --resume <sid>`), run in
//     the background in the session's folder; when it ends, its reply is the new card.
//     Nobody can answer a permission prompt there, so a command it was not allowed to run
//     comes back on the card as Allow / Allow all / Deny (like a board task's). Once all are
//     answered, the session is resumed with the allowed ones (kv `reply-perm:<sid>` keeps
//     them for that session's later follow-ups) and told to run them now.
// Board tasks have their own card (board.mjs) and are left out here.
import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { db, kvGet, kvSet } from './db.mjs';
import { norm } from './paths.mjs';
import { isGeminiFile, geminiCwd } from './gemini.mjs';
import { runAgent, provider, isModelFor, isPickable, providerOf } from './llm.mjs';
import { commitAll, ahead, mergeIntoBase, changedFiles } from './worktree.mjs';
import { boardSids, denialAsks } from './board.mjs';
import { toMode } from './permmodes.mjs';
import { fromOf } from './lineage.mjs';

const WINDOW = 24 * 3600e3; // turns older than this drop off
const TAIL = 2 * 1024 * 1024; // bytes read from the end of a transcript for the last reply
const FOLLOW_USD = process.env.CODETYCOON_TASK_USD || '10';
const FOLLOW_MS = Number(process.env.CODETYCOON_TASK_MINUTES || 60) * 60e3;

const listeners = [];
export function onReplies(fn) { listeners.push(fn); }
const changed = () => { for (const l of listeners) l({ type: 'replies' }); };

// the first time: the last two hours' turns, not a day of backlog at once
let since = kvGet('replies-since');
if (!since) { since = Date.now() - 2 * 3600e3; kvSet('replies-since', since); }

function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}
function tryGit(cwd, args) {
  try { return { ok: true, out: git(cwd, args).trim() }; }
  catch (e) { return { ok: false, out: (String(e.stdout || '') + '\n' + String(e.stderr || '')).trim() }; }
}

// ------------------------------------------------------------------ the last reply
// From the end of the transcript: the last assistant message with text (its blocks come one
// per line, sharing message.id), and the folder and branch the session was last in (the
// sessions table keeps the cwd with worktrees folded out). Cached per file size.
const tails = new Map(); // file -> { size, v }
function readTail(file) {
  let st; try { st = fs.statSync(file); } catch { return null; }
  const hit = tails.get(file);
  if (hit && hit.size === st.size) return hit.v;
  const start = Math.max(0, st.size - TAIL), len = st.size - start;
  const buf = Buffer.alloc(len);
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, buf, 0, len, start); } finally { fs.closeSync(fd); }
  const lines = buf.toString('utf8').split('\n');
  if (start > 0) lines.shift(); // cut mid-line
  let parts = [], msg = null, cwd = isGeminiFile(file) ? geminiCwd(file) : null, branch = null;
  for (const line of lines) {
    if (!line.trim()) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.isSidechain) continue;
    // Codex rollout: the turn's last AgentMessage is its answer
    if (o.type === 'session_meta' || o.type === 'turn_context') { if (o.payload?.cwd) cwd = o.payload.cwd; if (o.payload?.git?.branch) branch = o.payload.git.branch; continue; }
    if (o.type === 'event_msg') {
      const it = o.payload?.type === 'item_completed' ? o.payload.item : null;
      if (o.payload?.type === 'user_message') parts = []; // rollouts from before item_completed
      else if (o.payload?.type === 'agent_message' && o.payload.message?.trim()) parts = [o.payload.message.trim()];
      if (it?.type === 'UserMessage') parts = [];
      else if (it?.type === 'AgentMessage') {
        const t = (it.content || []).map(c => c?.text || '').join('').trim();
        if (t) parts = [t];
      }
      continue;
    }
    // Gemini: a typed prompt starts a turn; the last reply with text is the answer (records repeat by id)
    if (o.type === 'gemini' || (o.type === 'user' && !o.message)) {
      if (o.type === 'user') { if ((o.content || []).some?.(p => typeof p?.text === 'string' && p.text.trim() && !/^\s*</.test(p.text))) parts = []; continue; }
      const t = typeof o.content === 'string' ? o.content.trim() : '';
      if (t) parts = [t];
      continue;
    }
    if (o.cwd) cwd = o.cwd;
    if (o.gitBranch) branch = o.gitBranch;
    if (o.type === 'user' && !(Array.isArray(o.message?.content) && o.message.content.every(b => b?.type === 'tool_result'))) { parts = []; msg = null; continue; }
    const c = o.message?.content;
    if (o.type !== 'assistant' || !Array.isArray(c)) continue;
    const texts = c.filter(b => b.type === 'text' && b.text?.trim()).map(b => b.text.trim());
    if (!texts.length) continue;
    if (o.message.id !== msg) { parts = []; msg = o.message.id; }
    parts.push(...texts);
  }
  const v = { text: parts.join('\n\n').slice(0, 20000) || null, cwd, branch };
  tails.set(file, { size: st.size, v });
  if (tails.size > 300) tails.delete(tails.keys().next().value);
  return v;
}

// the folders a session works in, the likeliest first: where it was last, its project's (gitstatus.mjs)
export function sessionFolders(sid) {
  const file = db.prepare('SELECT file FROM transcripts WHERE session_id=? AND agent_id IS NULL LIMIT 1').get(sid)?.file;
  const s = db.prepare('SELECT s.cwd, p.root FROM sessions s LEFT JOIN projects p ON p.id = s.project_id WHERE s.id=?').get(sid);
  return s || file ? [file && readTail(file)?.cwd, s?.cwd, s?.root].filter(Boolean) : null;
}

// ------------------------------------------------------------------ what Merge would do
// { kind: 'worktree', dir, top, branch, base, dirty, ahead } | { kind: 'main', top, branch, files } | { kind: 'none', why }
async function statusFiles(top) {
  // without the index lock: a session may be committing there right now
  const st = await gitBeside(top, ['--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=all']);
  if (!st) return [];
  // "XY path" entries, not trimmed (X may be a space); a rename's old path is its own entry
  return st.split('\0').filter(Boolean).map(s => /^.. /.test(s) ? s.slice(3) : s);
}
const lower = p => (norm(p) || '').toLowerCase();
// the files this session wrote that are still uncommitted, as paths relative to the repo top
const wroteBy = sid => new Set(db.prepare("SELECT DISTINCT path FROM events WHERE session_id=? AND kind='write' AND path IS NOT NULL").all(sid).map(r => lower(r.path)));
// whether git holds a file this session wrote (with none left uncommitted: its work is committed)
async function holdsWork(sid, top) {
  const at = lower(top) + '/', mine = [...wroteBy(sid)].filter(f => f.startsWith(at)).slice(0, 40).map(f => ':(icase,literal,top)' + f.slice(at.length));
  return !!mine.length && !!(await gitBeside(top, ['ls-files', '--', ...mine]))?.trim();
}
async function sessionFiles(sid, top) {
  const wrote = wroteBy(sid);
  if (!wrote.size) return [];
  return (await statusFiles(top)).filter(f => wrote.has(lower(path.join(top, f))));
}
// Git runs beside the server here, not in its way: each call costs a process, ~50 ms on Windows,
// and every page asks for the list as it opens.
const gitBeside = (cwd, args) => new Promise(done => execFile('git', ['-C', cwd, ...args],
  { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (e, out) => done(e ? null : out)));
// { top, branch, main }: as repoOf (worktree.mjs), and the main folder of a worktree, in one call
async function repoBeside(cwd) {
  const out = await gitBeside(cwd, ['rev-parse', '--show-toplevel', '--symbolic-full-name', 'HEAD', '--absolute-git-dir', '--git-common-dir']);
  const [top, ref, own, common] = (out || '').trim().split(/\r?\n/);
  if (!common || !ref.startsWith('refs/heads/')) return null; // not a repo, no commit yet, a detached HEAD
  let main = path.resolve(top);
  if (lower(path.resolve(own)) !== lower(path.resolve(cwd, common))) {
    const l = await gitBeside(top, ['worktree', 'list', '--porcelain']);
    const m = /^worktree (.+)$/m.exec(l || '');
    if (m) main = path.resolve(m[1]);
  }
  return { top: path.resolve(top), branch: ref.slice(11), main };
}
const plans = new Map(); // sid -> { at, key, v, job }
// The plan of this turn. One that is a little old is given at once and looked at again beside it.
async function mergePlan(sid, cwd, key) {
  const hit = plans.get(sid);
  if (!hit || hit.key !== key || !hit.v && !hit.job) return makePlan(sid, cwd, key);
  if (hit.v && Date.now() - hit.at >= 20e3 && !hit.job) {
    const was = JSON.stringify(hit.v);
    makePlan(sid, cwd, key, hit.v).then(v => { if (JSON.stringify(v) !== was) changed(); }, () => {});
  }
  return hit.v || hit.job;
}
function makePlan(sid, cwd, key, old = null) {
  const p = { at: Date.now(), key, v: old, job: null };
  p.job = lookPlan(sid, cwd).then(v => { p.v = v; p.at = Date.now(); return v; }).finally(() => { p.job = null; });
  plans.set(sid, p);
  return p.job;
}
async function lookPlan(sid, cwd) {
  let v;
  if (!cwd || !fs.existsSync(cwd)) v = { kind: 'none', why: 'The session’s folder is not on this machine' };
  else {
    const r = await repoBeside(cwd);
    if (!r) v = { kind: 'none', why: 'Not a git repository (or no commit yet)' };
    else {
      const main = r.main;
      if (main.toLowerCase() !== r.top.toLowerCase()) {
        const base = (await repoBeside(main))?.branch;
        if (!base) return { kind: 'none', why: 'The main folder is not on a branch' };
        const [dirty, n] = await Promise.all([statusFiles(r.top), gitBeside(main, ['rev-list', '--count', `${base}..${r.branch}`])]);
        v = { kind: 'worktree', dir: r.top, top: main, branch: r.branch, base, dirty: dirty.length, ahead: Number(n) || 0 };
        if (!v.dirty && !v.ahead) v.landed = await holdsWork(sid, main);
      } else {
        v = { kind: 'main', top: r.top, branch: r.branch, files: await sessionFiles(sid, r.top) };
        if (!v.files.length) v.landed = await holdsWork(sid, r.top);
      }
    }
  }
  return v;
}

// ------------------------------------------------------------------ list
const follows = new Map(); // sid -> { prompt, at, state: 'running'|'done'|'failed', error, reply }
const busy = new Set(); // sids being merged

// follow-ups and merges a restart would cut off (restart.mjs)
export const repliesRunning = () => [...follows.values()].filter(f => f.state === 'running').length + busy.size;

export async function listReplies() {
  const cut = Math.max(since, Date.now() - WINDOW);
  const skip = boardSids();
  const rows = db.prepare(`SELECT s.id, s.project_id pid, p.name project, s.title, s.last_ts, s.last_kind, s.last_stop, s.model, s.entrypoint
    FROM sessions s JOIN projects p ON p.id = s.project_id
    WHERE p.tracked = 1 AND s.last_ts > ? ORDER BY s.last_ts DESC LIMIT 60`).all(cut);
  const out = await Promise.all(rows.map(async s => {
    if (skip.has(s.id)) return;
    const f = follows.get(s.id) || restore(s.id);
    const done = s.last_kind === 'assistant' && s.last_stop === 'end_turn';
    // a follow-up sent from here shows until OK, whatever the session did since
    const seen = kvGet('reply-ok:' + s.id) || 0;
    if (!f && (!done || seen >= s.last_ts)) return;
    // one started here from another session has its prompt from us: it is not one the indexer counts
    const from = fromOf(s.id);
    const task = db.prepare('SELECT id, prompt, ts FROM tasks WHERE session_id=? ORDER BY ts DESC LIMIT 1').get(s.id) || (from && { prompt: from.prompt, ts: from.at });
    if (!task) return; // a headless session (summarizer, scripts): no prompt of yours
    const file = db.prepare('SELECT file FROM transcripts WHERE session_id=? AND agent_id IS NULL LIMIT 1').get(s.id)?.file;
    const tail = file ? readTail(file) : null;
    // the follow-up's own reply, until the transcript has it (or if the CLI forked the session)
    const text = f?.reply && s.last_ts < f.at ? f.reply : tail?.text || f?.reply || null;
    if (!text && f?.state !== 'running') return;
    // a follow-up sent from here is not a prompt the indexer counts (it is not typed by a human)
    const fu = kvGet('reply-follow:' + s.id);
    const prompt = fu && fu.at > task.ts ? fu.prompt : task.prompt;
    const codex = /[\\/]\.(codex|gemini)[\\/]/.test(file || ''); // not resumable from here
    const plan = await mergePlan(s.id, tail?.cwd || null, s.last_ts);
    return { sid: s.id, pid: s.pid, project: s.project, title: s.title || from?.prompt?.slice(0, 120) || null, ...(from ? { from: { task: null, sid: from.sid, title: from.title } } : null), prompt: String(prompt || '').slice(0, 1000), at: s.last_ts,
      text, cwd: tail?.cwd || null, branch: tail?.branch || null,
      merge: planView(plan), merging: busy.has(s.id),
      follow: f ? { state: f.state, prompt: f.prompt, at: f.at, error: f.error || null,
        asks: (f.asks || []).filter(a => a.answer == null).map(a => ({ id: a.id, tool: a.tool, cmd: a.cmd, detail: a.detail, why: a.why })) } : null,
      perm: permMode(permOf(s.id)),
      // false: unread, the user has not opened it since this turn ended
      seen: Math.max(kvGet('reply-seen:' + s.id) || 0, kvGet('unread-since') || 0) >= Math.max(s.last_ts, f?.at || 0),
      canFollow: !codex && provider() === 'claude' && !!tail?.cwd && fs.existsSync(tail.cwd) };
  }));
  return { replies: out.filter(Boolean) };
}
function planView(p) {
  if (p.kind === 'worktree') return { kind: 'worktree', branch: p.branch, base: p.base, dirty: p.dirty, ahead: p.ahead, can: p.dirty > 0 || p.ahead > 0, ...(p.landed ? { landed: true } : null) };
  if (p.kind === 'main') return { kind: 'main', branch: p.branch, files: p.files.slice(0, 30), count: p.files.length, can: p.files.length > 0, ...(p.landed ? { landed: true } : null) };
  return { kind: 'none', why: p.why, can: false };
}

// ------------------------------------------------------------------ actions
function sessionRow(sid) { return db.prepare('SELECT id, project_id pid, title, last_ts, model FROM sessions WHERE id=?').get(sid); }

// seen: its unanswered commands go too (Deny), or they come back after a restart
function drop(sid, f) {
  follows.delete(sid);
  if (f.asks?.length) keep(sid, { prompt: f.prompt, at: f.at });
}

export function ok(sid) {
  const s = sessionRow(sid);
  if (!s) return { error: 'unknown session' };
  kvSet('reply-ok:' + sid, s.last_ts || Date.now());
  const f = follows.get(sid);
  if (f && f.state !== 'running') drop(sid, f);
  changed();
  return { ok: true };
}
// The user has looked at these: not unread any more, but still listed (OK takes them off)
export function seeReplies(sids) {
  for (const sid of sids) kvSet('reply-seen:' + sid, Date.now());
}
// "OK" on every card at once
export async function okAll() {
  for (const r of (await listReplies()).replies) if (r.follow?.state !== 'running') kvSet('reply-ok:' + r.sid, Math.max(r.at, Date.now()));
  for (const [sid, f] of follows) if (f.state !== 'running') drop(sid, f);
  changed();
  return { ok: true };
}

const subject = (s, prompt) => (s.title || String(prompt || '').replace(/\s+/g, ' ') || 'Claude Code session').slice(0, 72);

export async function merge(sid) {
  const s = sessionRow(sid);
  if (!s) return { error: 'unknown session' };
  if (busy.has(sid)) return { error: 'merging already' };
  if (follows.get(sid)?.state === 'running') return { error: 'a follow-up is still running' };
  const file = db.prepare('SELECT file FROM transcripts WHERE session_id=? AND agent_id IS NULL LIMIT 1').get(sid)?.file;
  const tail = file ? readTail(file) : null;
  const prompt = db.prepare('SELECT prompt FROM tasks WHERE session_id=? ORDER BY ts DESC LIMIT 1').get(sid)?.prompt;
  const msg = `${subject(s, prompt)}\n\nFrom Claude Code session ${sid}, committed from Code Tycoon.`;
  busy.add(sid); changed();
  try {
    const p = await lookPlan(sid, tail?.cwd || null); // as it is now, not as the card said
    if (p.kind === 'none') return { error: p.why };
    if (p.kind === 'main') {
      if (!p.files.length) return { error: 'Nothing of this session’s is left uncommitted' };
      const add = tryGit(p.top, ['add', '--', ...p.files]);
      if (!add.ok) return { error: 'git add failed: ' + add.out.slice(0, 300) };
      // only these paths, whatever else is staged
      const c = tryGit(p.top, ['commit', '--no-verify', '-m', msg, '--', ...p.files]);
      if (!c.ok) return { error: 'commit failed: ' + c.out.slice(0, 300) };
      const sha = tryGit(p.top, ['rev-parse', '--short', 'HEAD']).out;
      kvSet('reply-ok:' + sid, s.last_ts);
      return { ok: true, done: `Committed ${p.files.length} file${p.files.length === 1 ? '' : 's'} on ${p.branch} as ${sha}` };
    }
    const w = { dir: p.dir, top: p.top, branch: p.branch, base: p.base, links: [] };
    const committed = commitAll(w, msg);
    if (!ahead(w)) return committed ? { error: 'Committed, but the branch has nothing the main folder lacks' } : { error: 'Nothing to merge' };
    const files = changedFiles(w).length;
    const r = mergeIntoBase(w, `Merge ${p.branch}: ${subject(s, prompt)}`);
    if (!r.ok) return { error: `Committed on ${p.branch}, but could not merge into ${p.base}: ${r.why}${r.files?.length ? ' (' + r.files.slice(0, 5).join(', ') + ')' : ''}` };
    kvSet('reply-ok:' + sid, s.last_ts);
    return { ok: true, done: `Merged ${p.branch} into ${p.base} as ${r.sha} (${files} file${files === 1 ? '' : 's'})` };
  } catch (e) {
    return { error: e.message };
  } finally {
    plans.delete(sid); busy.delete(sid); changed();
  }
}

// ------------------------------------------------------------------ follow-ups
// What this session's follow-ups may run without asking: { allow: [rules], full, mode }. mode is
// the switch on the card (permmodes.mjs, 'full' = bypass permissions, the default); full = the user
// answered "Allow all" to a blocked command.
const permOf = sid => ({ allow: [], full: false, mode: 'full', ...(kvGet('reply-perm:' + sid) || {}) });
const permMode = p => p.full ? 'full' : toMode(p.mode);
export const followMode = sid => permMode(permOf(sid));
// After a restart: a follow-up whose blocked commands still wait for an answer
function restore(sid) {
  const fu = kvGet('reply-follow:' + sid);
  if (!fu?.asks?.some(a => a.answer == null)) return null;
  const f = { prompt: fu.prompt, at: fu.at, state: 'done', reply: null, error: null, asks: fu.asks };
  follows.set(sid, f);
  return f;
}
const keep = (sid, f) => kvSet('reply-follow:' + sid, { prompt: f.prompt, at: f.at, ...(f.asks?.length ? { asks: f.asks } : {}) });

// the runs of the user's own sessions started from here (a follow-up, a fresh session: handoff.mjs), for Stop
const procs = new Map(); // sid -> the process
export const holdRun = (sid, p) => { procs.set(sid, p); return p; };
export const endRun = sid => procs.delete(sid);
export const canStop = sid => procs.has(sid);
export function stopRun(sid) {
  const p = procs.get(sid);
  if (!p) return { error: 'it was not started from here: stop it in its own window' };
  p.stopped = true; p.kill();
  return { ok: true };
}

// one more turn of the same session, in the background. `shown` is what the card shows as the
// prompt (the user's words), `prompt` what the session gets.
function runFollow(sid, s, cwd, shown, prompt) {
  const at = Date.now(), p = permOf(sid);
  const f = { prompt: shown, at, state: 'running' };
  follows.set(sid, f);
  keep(sid, f);
  changed();
  const own = kvGet('session-model:' + sid), m = own?.model && isPickable(own.model) ? own.model : null; // picked on its page (handoff.mjs)
  runAgent({ want: m || (isModelFor(s.model) ? s.model : null), effort: own?.effort || null, ...(m ? { prov: providerOf(m) } : null), tools: 'task', perm: permMode(p), asker: { kind: 'reply', sid }, allow: p.allow, resume: sid, persist: true,
    budgetUsd: FOLLOW_USD, cwd, prompt, timeoutMs: FOLLOW_MS, onSpawn: p => holdRun(sid, p) })
    .then(({ text, denials }) => {
      // every command it was not allowed to run becomes a question on the card
      const said = new Set(f.liveDenied || []); // denied live (perms.mjs): answered already
      const asks = denialAsks(denials, 0).filter(a => !a.rules.some(r => said.has(r))).map(a => ({ ...a, options: ['Allow', 'Allow all commands for this session', 'Deny'] }));
      const n = (denials || []).length;
      Object.assign(f, { state: 'done', reply: String(text || '').trim().slice(0, 20000) || null, asks,
        error: n && !asks.length ? `${n} command${n === 1 ? ' was' : 's were'} blocked (not allowed without asking). Open the session to run ${n === 1 ? 'it' : 'them'}.` : null });
      keep(sid, f);
    })
    .catch(e => Object.assign(f, e.message === 'stopped' ? { state: 'done', error: null } : { state: 'failed', error: e.message }))
    // the transcript is indexed a moment later: the new reply shows once it is
    .finally(() => { endRun(sid); plans.delete(sid); changed(); setTimeout(changed, 3000); });
  return { ok: true };
}

function followCwd(sid) {
  const file = db.prepare('SELECT file FROM transcripts WHERE session_id=? AND agent_id IS NULL LIMIT 1').get(sid)?.file;
  const cwd = file ? readTail(file)?.cwd : null;
  return cwd && fs.existsSync(cwd) ? cwd : null;
}

export function followUp(sid, note) {
  const s = sessionRow(sid);
  if (!s) return { error: 'unknown session' };
  note = String(note || '').trim().slice(0, 8000);
  if (!note) return { error: 'write the follow-up first' };
  if (follows.get(sid)?.state === 'running') return { error: 'busy' };
  if (provider() !== 'claude') return { error: 'follow-ups need Claude Code (Codex and Gemini sessions can’t be resumed from here)' };
  const cwd = followCwd(sid);
  if (!cwd) return { error: 'The session’s folder is not on this machine' };
  return runFollow(sid, s, cwd, note, note);
}

// An answer to a command a follow-up was not allowed to run: { ask, answer: Allow | Allow all… | Deny }.
// When the last one is answered and any was allowed, the session goes on with them allowed.
export function allow(sid, b) {
  const s = sessionRow(sid);
  if (!s) return { error: 'unknown session' };
  const f = follows.get(sid) || restore(sid);
  if (!f || f.state === 'running') return { error: f ? 'busy' : 'nothing to answer' };
  const a = (f.asks || []).find(x => x.id === b.ask && x.answer == null);
  if (!a) return { error: 'already answered' };
  const ans = String(b.answer || '');
  if (!/^(allow|deny)/i.test(ans)) return { error: 'answer Allow or Deny' };
  a.answer = ans;
  const p = permOf(sid);
  if (/^allow all/i.test(ans)) p.full = true;
  else if (/^allow/i.test(ans)) p.allow = [...new Set([...p.allow, ...(a.rules || [])])];
  kvSet('reply-perm:' + sid, p);
  keep(sid, f);
  if (f.asks.some(x => x.answer == null)) { changed(); return { ok: true }; }
  const what = x => x.cmd || x.tool;
  const yes = f.asks.filter(x => /^allow/i.test(x.answer)), no = f.asks.filter(x => !/^allow/i.test(x.answer));
  if (!yes.length) { changed(); return { ok: true, done: 'Denied: the session was not resumed' }; }
  if (provider() !== 'claude') { changed(); return { error: 'follow-ups need Claude Code' }; }
  const cwd = followCwd(sid);
  if (!cwd) { changed(); return { error: 'The session’s folder is not on this machine' }; }
  const prompt = `The user allowed ${p.full ? 'every command for this session' : 'these commands'}, which were blocked in your last turn:\n`
    + yes.map(x => '- ' + what(x)).join('\n')
    + (no.length ? `\nThe user denied these; do without them:\n${no.map(x => '- ' + what(x)).join('\n')}` : '')
    + `\n\nRun them now and finish what was asked:\n${f.prompt}`;
  runFollow(sid, s, cwd, f.prompt, prompt);
  return { ok: true, done: `Allowed: the session goes on` };
}

// the card's permissions switch, for this session's later follow-ups
export function setPerm(sid, mode) {
  if (!sessionRow(sid)) return { error: 'unknown session' };
  const p = permOf(sid);
  p.mode = toMode(mode);
  if (p.mode !== 'full') p.full = false; // "Allow all" given earlier ends when the user asks to be asked
  kvSet('reply-perm:' + sid, p);
  changed();
  return { ok: true };
}

// Live permission requests (perms.mjs): a follow-up running now for this session, and what a
// live answer lets its later follow-ups do
export function followRunning(sid) {
  if (follows.get(sid)?.state !== 'running') return null;
  const s = sessionRow(sid);
  return { sid, pid: s?.pid || null, title: follows.get(sid).prompt.replace(/\s+/g, ' ').slice(0, 140), mode: permMode(permOf(sid)) };
}
export function grantFollow(sid, { mode = null, rules = [], refused = [] }) {
  const p = permOf(sid);
  if (mode) { p.mode = toMode(mode); p.full = false; }
  p.allow = [...new Set([...p.allow, ...rules])];
  const f = follows.get(sid);
  if (f && refused.length) f.liveDenied = [...(f.liveDenied || []), ...refused];
  kvSet('reply-perm:' + sid, p);
  if (mode) changed();
}

// What suggest.mjs reads to propose the next follow-up: the prompt shown on the card and the
// session's last reply, stamped with the turn (a new turn = a new suggestion)
export function replyContext(sid) {
  const s = db.prepare('SELECT s.id, s.last_ts, p.name project FROM sessions s JOIN projects p ON p.id = s.project_id WHERE s.id=?').get(sid);
  if (!s) return null;
  const f = follows.get(sid);
  if (f?.state === 'running') return null;
  const from = fromOf(sid), task = db.prepare('SELECT prompt, ts FROM tasks WHERE session_id=? ORDER BY ts DESC LIMIT 1').get(sid) || (from && { prompt: from.prompt, ts: from.at });
  const fu = kvGet('reply-follow:' + sid);
  const prompt = fu && fu.at > (task?.ts || 0) ? fu.prompt : task?.prompt;
  const file = db.prepare('SELECT file FROM transcripts WHERE session_id=? AND agent_id IS NULL LIMIT 1').get(sid)?.file;
  const tail = file ? readTail(file) : null;
  const text = f?.reply && s.last_ts < f.at ? f.reply : tail?.text || f?.reply || null;
  return { key: 'reply:' + sid, stamp: String(s.last_ts) + ':' + (f?.at || 0), project: s.project, prompt: prompt || '', text };
}

export function repliesAction(sid, action, b = {}) {
  if (action === 'ok') return ok(sid);
  if (action === 'merge') return merge(sid);
  if (action === 'stop') return stopRun(sid);
  if (action === 'follow') return followUp(sid, b.note);
  if (action === 'allow') return allow(sid, b);
  if (action === 'perm') return setPerm(sid, b.mode);
  return { error: 'unknown action' };
}
