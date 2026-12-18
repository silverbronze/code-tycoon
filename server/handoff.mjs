// The next prompt from a session's page: continue the same session, or start a fresh one that
// gets a handoff brief instead of the whole context.
//
//   continue  one more turn of the same session (replies.mjs followUp, `--resume`): keeps every
//             detail, re-reads the whole context on each call
//   fresh     a new session in the same folder, opened with a brief of the old one (goal, done,
//             decisions, state, open threads) plus the path of the old transcript, which it greps
//             when the brief lacks a detail. Starts small and sharp.
//   auto      decideRule(): cheap signals first (the prompt points back into the conversation,
//             context size, compactions, an expired cache); when none is clear, one small model
//             call reads the brief and the prompt. Unsure in the end = fresh (the user's pick).
//
// The session of a board task has the same choice (on its own page, web/src/board.ts, and here):
// continue is the task's next turn, fresh a task of its own that goes on from it (board.mjs
// createFrom), with a worktree, a merge and a ship like any other. A task that is not finished and
// merged can only continue: a fresh one would start without its work.
//
// Which session came from which is kept (lineage.mjs, a task's `from`), so the lists nest them.
//
// The brief is written once per turn of the old session (kv `handoff-brief:<sid>`, keyed on the
// session's last_ts) on the map model, from a digest of the conversation; with no model answer it
// falls back to one built from the facts alone.
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { db, kvGet, kvSet } from './db.mjs';
import { runAgent, provider, isModelFor, isPickable, providerOf, onClaude } from './llm.mjs';
import { isEffort } from './models.mjs';
import { readable } from './sessioncopy.mjs';
import { conversation, MARK } from './conversation.mjs';
import { toMode } from './permmodes.mjs';
import { taskTurn, tellTask, createFrom } from './board.mjs';
import { cameFrom } from './lineage.mjs';
import { holdRun, endRun } from './replies.mjs';

const BIG = 150e3;         // context worth leaving behind
const SMALL = 30e3;        // context cheap to keep
const DIGEST = 60e3;       // chars of conversation the brief writer reads
const TASK_USD = process.env.CODETYCOON_TASK_USD || '10';
const TASK_MS = Number(process.env.CODETYCOON_TASK_MINUTES || 60) * 60e3;

const clip = (s, n) => { s = String(s || '').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const k = n => n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(n);
const span = ms => ms >= 86400e3 ? Math.round(ms / 86400e3) + 'd' : ms >= 3600e3 ? Math.round(ms / 3600e3) + 'h' : Math.max(1, Math.round(ms / 60e3)) + 'm';

// ------------------------------------------------------------------ deciding
// A prompt that only makes sense with the conversation behind it: "do it", "why did you…",
// "the second option", "that error again".
const BACK = /\b(you (just |already )?(said|did|found|wrote|mentioned|made|suggested|tried|proposed|changed|added|built)|as (before|above|you said|discussed)|(the|that|this) (same|previous|last|other) (one|fix|approach|change|error|file|step|idea|option|plan)|that (bug|fix|error|change|file|approach|idea|one|plan|test|output)|why did you|keep going|go on|go ahead|carry on|continue|again|undo (it|that|this)|revert (it|that|this)|option \d|(first|second|third|last) (one|option|suggestion)|your (plan|suggestion|proposal|answer|last))\b/i;
export function refersBack(prompt) {
  const p = String(prompt || '').trim();
  if (!p) return false;
  if (p.length <= 25 && !p.includes('\n')) return true; // "yes", "do it", "2", "ship it"
  return BACK.test(p);
}

// { mode: 'continue' | 'fresh', why, sure }. sure = false: no signal settled it.
export function decideRule({ prompt, ctx = 0, gapMs = 0, ttl = 300e3, compactions = 0, canResume = true }) {
  if (!canResume) return { mode: 'fresh', why: 'this session can’t be resumed from here', sure: true };
  if (refersBack(prompt)) return { mode: 'continue', why: 'your prompt points back into this conversation', sure: true };
  if (ctx >= BIG) return { mode: 'fresh', why: `the context is ${k(ctx)} tokens: a brief keeps the new work sharp and cheap`, sure: true };
  if (compactions > 0) return { mode: 'fresh', why: 'this session was already compacted, so its details are summarized anyway', sure: true };
  if (gapMs > ttl && ctx > SMALL) return { mode: 'fresh', why: `the cache expired ${span(gapMs - ttl)} ago: continuing re-reads ${k(ctx)} tokens at full price`, sure: true };
  if (ctx && ctx < SMALL) return { mode: 'continue', why: `the context is small (${k(ctx)} tokens): continuing costs little and keeps everything`, sure: true };
  return { mode: 'fresh', why: 'no strong signal either way', sure: false };
}

// what the decision reads about a session: its last context size, cache lifetime, compactions
const q = {
  session: db.prepare('SELECT s.*, p.name project FROM sessions s LEFT JOIN projects p ON p.id = s.project_id WHERE s.id=?'),
  last: db.prepare('SELECT ts, tin, tcr, tcw FROM usage WHERE session_id=? AND agent IS NULL ORDER BY ts DESC LIMIT 1'),
  long: db.prepare('SELECT 1 FROM usage WHERE session_id=? AND tcw1h > 0 LIMIT 1'),
  compacts: db.prepare('SELECT COUNT(*) n FROM compactions WHERE session_id=?'),
  writes: db.prepare(`SELECT path, MAX(ts) t FROM events WHERE session_id=? AND agent_id IS NULL AND kind='write' AND path IS NOT NULL
    AND inferred=0 GROUP BY lower(path) ORDER BY t DESC LIMIT 40`),
  files: db.prepare('SELECT file FROM transcripts WHERE session_id=? AND agent_id IS NULL'),
  foreign: db.prepare("SELECT 1 FROM transcripts WHERE session_id=? AND (slug LIKE 'codex:%' OR slug LIKE 'gemini:%') LIMIT 1"),
};

export function signals(sid, now = Date.now()) {
  const s = q.session.get(sid);
  if (!s) return null;
  const u = q.last.get(sid);
  return {
    ctx: u ? u.tin + u.tcr + u.tcw : 0,
    gapMs: now - (u?.ts || s.last_ts || now),
    ttl: q.long.get(sid) ? 3600e3 : 300e3,
    compactions: q.compacts.get(sid).n,
    canResume: provider() === 'claude' && !q.foreign.get(sid), // Claude Code can't go on with another CLI's session
  };
}

// ------------------------------------------------------------------ the brief
// The conversation as plain lines, newest kept when it is too long (the first prompt always stays)
export function digest(messages, max = DIGEST) {
  const lines = messages.filter(m => m.k !== 'think').map(m => m.k === 'user' ? `\nUSER: ${clip(m.text, 1500)}`
    : m.k === 'text' ? `CLAUDE: ${clip(m.text, m.mid ? 400 : 3000)}`
    : m.k === 'tool' ? `  · ${m.name} ${clip(m.title, 120)}${m.err ? ' (failed)' : ''}`
    : m.k === 'handoff' ? `\n(started from a handoff brief)\nUSER: ${clip(m.text, 1500)}`
    : `-- ${m.text} --`);
  let out = lines.join('\n');
  if (out.length <= max) return out;
  const first = lines.find(l => l.startsWith('\nUSER:')) || '';
  return first + '\n\n… earlier part left out …\n' + out.slice(out.length - (max - first.length - 40));
}

// git status runs beside the server (a busy disk held every page for up to 5 s here)
const dirtyOf = cwd => new Promise(done => execFile('git', ['--no-optional-locks', '-C', cwd, 'status', '--porcelain'], { encoding: 'utf8', windowsHide: true, timeout: 5000 },
  (e, out) => done(e ? null : String(out).split('\n').filter(Boolean).slice(0, 30))).stdin?.end());
async function facts(s, cwd) {
  const rel = p => { const a = p.replace(/\\/g, '/'), c = (cwd || '').replace(/\\/g, '/').replace(/\/$/, ''); return c && a.toLowerCase().startsWith(c.toLowerCase() + '/') ? a.slice(c.length + 1) : a; };
  let dirty = null;
  if (cwd && fs.existsSync(cwd)) {
    dirty = await dirtyOf(cwd);
  }
  return {
    title: s.title || clip(s.last_prompt, 80) || s.id.slice(0, 8), project: s.project, cwd, branch: s.branch,
    written: q.writes.all(s.id).map(r => rel(r.path)),
    dirty,
    transcripts: q.files.all(s.id).map(r => readable(r.file)).filter(Boolean),
  };
}

// a brief from the facts alone: the prompts, the last answer, what was written
export function fallbackBrief(messages, f) {
  const prompts = messages.filter(m => m.k === 'user' || m.k === 'handoff').map(m => '- ' + clip(m.text.replace(/\s+/g, ' '), 200));
  const last = [...messages].reverse().find(m => m.k === 'text' && !m.mid);
  return [
    '## What was asked', ...(prompts.length > 12 ? [...prompts.slice(0, 3), '- …', ...prompts.slice(-8)] : prompts),
    last ? '\n## Its last answer\n' + clip(last.text, 4000) : '',
    f.written?.length ? '\n## Files it wrote\n' + f.written.map(p => '- ' + p).join('\n') : '',
  ].filter(Boolean).join('\n');
}

function factsBlock(f) {
  return [`Project: ${f.project || '?'} · folder ${f.cwd || '?'}${f.branch ? ' · branch ' + f.branch : ''}`,
    f.dirty ? (f.dirty.length ? 'Uncommitted now:\n' + f.dirty.map(l => '  ' + l).join('\n') : 'Nothing uncommitted now.') : ''].filter(Boolean).join('\n');
}

const building = new Map(); // sid -> Promise<brief>
// { brief, facts }: cached per turn of the old session
export async function briefFor(sid) {
  const s = q.session.get(sid);
  if (!s) throw new Error('unknown session');
  const f = await facts(s, s.cwd);
  const hit = kvGet('handoff-brief:' + sid);
  if (hit && hit.last === s.last_ts && hit.brief) return { brief: hit.brief, facts: f };
  if (building.has(sid)) return { brief: await building.get(sid), facts: f };
  const msgs = conversation(sid, { limit: 100000 })?.messages || [];
  const job = (async () => {
    let brief = '';
    try {
      const { text } = await runAgent({ want: 'map', tools: 'none', timeoutMs: 180e3, prompt:
        'Write a handoff brief for a fresh Claude Code session that will continue the work below without its context.\n'
        + 'Markdown, these sections: ## Goal, ## Done so far, ## Decisions (each with its reason), ## Current state (what works, what is uncommitted or untested), ## Open threads, ## Gotchas learned.\n'
        + 'Be concrete: file paths, function names, commands, exact errors. Leave out what no longer matters. At most 600 words. Reply with the brief only.\n\n'
        + `Session: "${f.title}"\n${factsBlock(f)}\n${f.written.length ? 'Files it wrote: ' + f.written.join(', ') : ''}\n\n<conversation>\n${digest(msgs)}\n</conversation>` });
      brief = String(text || '').trim();
    } catch {}
    if (brief.length < 80) brief = fallbackBrief(msgs, f);
    kvSet('handoff-brief:' + sid, { last: s.last_ts, brief, at: Date.now() });
    return brief;
  })().finally(() => building.delete(sid));
  building.set(sid, job);
  return { brief: await job, facts: f };
}

// what the fresh session gets; parseConversation shows it as a folded brief plus the prompt
export function handoffPrompt({ sid, title, brief, facts: f, prompt }) {
  const t = f?.transcripts?.[0];
  return `${MARK}${sid}: "${String(title || '').replace(/"/g, '\'')}"]\n`
    + 'You are picking up work from an earlier Claude Code session. Its brief is below.'
    + (t ? ` The full transcript of that session is at:\n${t}\nIt is JSONL. Search it (grep, don't read it whole) when you need a detail the brief doesn't give: an exact error, why something was decided, code that was discussed.` : '')
    + `\n\n<brief>\n${f ? factsBlock(f) + '\n\n' : ''}${String(brief || '').trim()}\n</brief>\n\n[New request]\n${prompt}`;
}

// ------------------------------------------------------------------ asking the model when unsure
async function askModel(brief, prompt) {
  try {
    const { res } = await runAgent({ want: 'small', tools: 'none', timeoutMs: 60e3, prompt:
      'A user wrote a new prompt after a Claude Code session. Decide: can a fresh session do it well from the brief below (plus a transcript it can search), or does it need the full earlier conversation?\n'
      + 'Answer "continue" only when the prompt depends on details a brief would lose (exact back-and-forth, many small specifics, an unfinished line of reasoning). Otherwise "fresh".\n'
      + 'Reply with JSON only: {"mode":"fresh"|"continue","why":"<one short sentence>"}\n\n'
      + `<brief>\n${clip(brief, 8000)}\n</brief>\n\n<prompt>\n${clip(prompt, 4000)}\n</prompt>` });
    if (res?.mode === 'continue' || res?.mode === 'fresh') return { mode: res.mode, why: clip(res.why || '', 160) || 'the model’s call', sure: true };
  } catch {}
  return null;
}

// ------------------------------------------------------------------ running
const runs = new Map();   // old sid -> { mode, state, newSid, prompt, at, error }
const byNew = new Map();  // new sid -> old sid (the page opens the new session before it exists)

// the session of a board task goes on as the task itself (its steps, its branch, its state)
const TASK_TURN = { mode: 'continue', why: 'this task is not finished and merged yet, so it goes on where it is', sure: true };
// what this session's next prompts run on, when the user picked something else than its own model
export const sessionModel = sid => { const m = kvGet('session-model:' + sid); return { model: m?.model && isPickable(m.model) ? m.model : null, effort: m?.effort || null }; };
function keepModel(sid, { model, effort }) {
  if (model === undefined && effort === undefined) return;
  kvSet('session-model:' + sid, { model: model && isPickable(model) && onClaude(providerOf(model)) ? model : null, effort: isEffort(effort) ? effort : null });
}

export function preview(sid, prompt) {
  const sg = signals(sid);
  if (!sg) return { error: 'unknown session' };
  const task = sg.canResume && taskTurn(sid);
  if (task) return { ...(task.fresh ? decideRule({ prompt, ...sg }) : TASK_TURN), canFresh: task.fresh, ctx: sg.ctx, canResume: true, run: null, perm: task.mode, model: task.model, effort: task.effort };
  const d = decideRule({ prompt, ...sg });
  return { ...d, canFresh: true, ctx: sg.ctx, canResume: sg.canResume, ...sessionModel(sid), run: runs.get(sid) || null, perm: kvGet('reply-perm:' + sid)?.full ? 'full' : toMode(kvGet('reply-perm:' + sid)?.mode) };
}

// start building the brief while the user types, when fresh looks likely
export function warm(sid, prompt) {
  const p = preview(sid, prompt);
  if (p.mode === 'fresh' && !p.error) briefFor(sid).catch(() => {});
  return p;
}

// perm: the box's permissions mode (permmodes.mjs), kept for this session's next prompts too
// model, effort: what it runs on from now on (null: the session's own); left out, it stays as it was
export async function send(sid, { prompt, mode = 'auto', perm = null, model, effort } = {}) {
  prompt = String(prompt || '').trim().slice(0, 8000);
  if (!prompt) return { error: 'write the prompt first' };
  const s = q.session.get(sid);
  if (!s) return { error: 'unknown session' };
  if (runs.get(sid)?.state === 'running') return { error: 'busy' };
  const sg = signals(sid);
  const task = taskTurn(sid);
  if (task && !task.fresh && mode === 'fresh') return { error: 'this task is not finished and merged yet: a fresh session would start without its work' };
  let d;
  if (task && !task.fresh) d = TASK_TURN;
  else if (mode === 'continue' || mode === 'fresh') d = { mode, why: 'your pick', sure: true };
  else {
    d = decideRule({ prompt, ...sg });
    if (!d.sure) d = (await askModel((await briefFor(sid)).brief, prompt)) || d;
  }
  if (task && (sg.canResume || d.mode === 'fresh')) {
    if (d.mode === 'continue') {
      const r = tellTask(task.id, prompt, perm);
      return r.error ? r : { ok: true, mode: 'continue', why: d.why, sid, task: task.id };
    }
    const r = createFrom({ task: task.id, sid, title: clip(task.text.replace(/\s+/g, ' '), 140) },
      { text: prompt, pid: task.pid, mode: toMode(perm || task.mode), autoRun: true, model: task.model, effort: task.effort });
    return r.error ? r : { ok: true, mode: 'fresh', why: d.why, sid: null, task: r.task.id };
  }
  keepModel(sid, { model, effort });
  if (d.mode === 'continue') {
    if (!sg.canResume) return { error: 'this session can’t be resumed from here: start a fresh one' };
    const { followUp, setPerm, followMode } = await import('./replies.mjs');
    if (perm && toMode(perm) !== followMode(sid)) setPerm(sid, perm);
    const r = followUp(sid, prompt);
    return r.error ? r : { ok: true, mode: 'continue', why: d.why, sid };
  }
  return startFresh(s, prompt, d.why, toMode(perm));
}

async function startFresh(s, prompt, why, perm) {
  const cwd = s.cwd && fs.existsSync(s.cwd) ? s.cwd : null;
  if (!cwd) return { error: 'The session’s folder is not on this machine' };
  const run = { mode: 'fresh', state: 'running', newSid: null, prompt, at: Date.now(), error: null, from: s.id, title: s.title };
  runs.set(s.id, run);
  let brief, f;
  try { ({ brief, facts: f } = await briefFor(s.id)); }
  catch (e) { Object.assign(run, { state: 'failed', error: e.message }); return { error: e.message }; }
  // our own id, so the page can open the new session right away (Claude Code only)
  const newSid = provider() === 'claude' ? randomUUID() : null;
  run.newSid = newSid;
  if (newSid) { byNew.set(newSid, s.id); cameFrom(newSid, { sid: s.id, title: s.title || f.title, prompt }); if (perm !== 'full') kvSet('reply-perm:' + newSid, { allow: [], mode: perm }); }
  const own = sessionModel(s.id);
  if (newSid && (own.model || own.effort)) kvSet('session-model:' + newSid, own);
  runAgent({ want: own.model || (isModelFor(s.model) ? s.model : null), effort: own.effort, ...(own.model ? { prov: providerOf(own.model) } : null), tools: 'task', perm, asker: newSid ? { kind: 'session', sid: newSid } : null, persist: true, sessionId: newSid,
    name: clip(prompt.replace(/\s+/g, ' '), 60), budgetUsd: TASK_USD, cwd, timeoutMs: TASK_MS, onSpawn: p => { if (newSid) holdRun(newSid, p); },
    prompt: handoffPrompt({ sid: s.id, title: s.title || f.title, brief, facts: f, prompt }) })
    .then(r => Object.assign(run, { state: 'done', newSid: r.sid || newSid }))
    .catch(e => Object.assign(run, { state: 'failed', error: e.message }))
    .finally(() => endRun(newSid));
  return { ok: true, mode: 'fresh', why, sid: newSid };
}

// A page opened on a fresh session that has not reached the index yet: a stand-in to show
export const handoffsRunning = () => [...runs.values()].filter(r => r.mode === 'fresh' && r.state === 'running').length; // a Continue counts in replies.mjs

export function pendingConversation(newSid) {
  const old = byNew.get(newSid), run = old && runs.get(old);
  if (!run || run.newSid !== newSid) return null;
  const s = q.session.get(old);
  return {
    session: { id: newSid, pid: s?.project_id || null, project: s?.project || null, title: clip(run.prompt.replace(/\s+/g, ' '), 80), cwd: s?.cwd || null,
      branch: s?.branch || null, model: s?.model || null, entrypoint: null, first: run.at, last: run.at, source: 'transcript' },
    total: 2, ver: 'pending:' + run.state,
    messages: [
      { k: 'handoff', ts: run.at, from: old, title: run.title || '', brief: kvGet('handoff-brief:' + old)?.brief || '', text: run.prompt },
      ...(run.error ? [{ k: 'note', ts: Date.now(), text: 'Could not start: ' + run.error }] : []),
    ],
    state: run.state === 'running' ? 'working' : null,
  };
}
