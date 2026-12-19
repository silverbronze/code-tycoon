// The task board: tasks for any project, written in one place.
//
// A task is routed to the project it belongs to (named in the text, or a small model
// reads every project's name, README and recent work), then run by a real, visible
// Claude Code session in that project's folder, so it walks the city like any session.
// A run is unattended: whatever it cannot do alone comes back as asks, the user's to-do:
//   - questions it leaves in its report (a decision, a secret to put somewhere, a manual
//     step, approval for something irreversible)
//   - commands and tools it was not allowed to use (Claude Code's permission denials)
// Answering the last open ask of a task resumes the same session with the answers.
// In a git project every task works in a worktree of its own (worktree.mjs), so any number
// run side by side; when a task is done its branch is committed and merged into the branch
// the main folder is on (conflicts go back to the session to resolve first). A project that
// is not a git repo (or a task that started in the main folder before worktrees) has one
// run in the main folder at a time; the rest wait in a queue.
//
// A task with distinct stages runs in steps: the first run writes a plan (steps, and which
// earlier steps each one needs) and does step 1; every later step is one more run of the
// same session (or, without resume, a fresh run handed the plan and the step reports).
// A step that waits for the user does not hold up the steps that don't need it.
//
// One change meant for several projects ("in all my projects", "every site that...") is a
// fan-out: the router lists the projects it fits, the task waits ('targets') for the user to
// confirm them, then becomes one task per project (group.fan), all started at once. Their
// asks are shared: one already answered in a sibling project is answered the same way, and
// open ones that match are answered once for all (shareAsks).
//
// A question about the projects themselves ("which projects have no git repo", "which
// sites still use Stripe v2") is neither: it needs one answer that looks at all of them.
// It runs as ONE session in a folder of its own (ACROSS_CWD) that can read every project
// folder (--add-dir) and is told not to change anything (t.across).
//
// A task written on the Analytics page (create({ scope: 'analytics' }), t.analytics) is an across
// task under the project name "Analytics": the same session, follow-ups, questions and list as any
// other, with the page's numbers in its prompt (askanalytics.mjs) and allowed to do what it asks.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { db, kvGet, kvSet } from './db.mjs';
import { redact } from './transcript.mjs';
import { digest, analyticsNote } from './askanalytics.mjs';
import { SUMMARIZER_CWD, OWN_DIR_RE, findTranscript, DATA_DIR } from './paths.mjs';
import { readable } from './sessioncopy.mjs';
import { listProjects } from './indexer.mjs';
import { pickAdded, pickHidden } from './projlist.mjs';
import { runAgent, provider, codexBlocked, modelGroups, isPickable, providerOf, effectiveModel, modelFor, effortFor, refreshCatalogs, onClaude } from './llm.mjs';
import { isEffort } from './models.mjs';
import { toMode, isPrompt } from './permmodes.mjs';
import { GOES_ON } from './boardprompt.mjs';
import { projectModel } from './optimize.mjs';
import { syncSoon } from './gitsync.mjs';
import { repoFiles, makeWorktree, dropWorktree, commitAll, ahead, followBase, mergedAlready, changedFiles, predict, mergeIntoBase, mergeBaseIn, unresolved, finishMerge, abortMerge, revertMerges } from './worktree.mjs';
import { shipInfo, setShip, detect, onShip, stepsFor, runCmd, killTree, verifyLive, screenshot, restartSelf, devWatch, headSha, failLines, contains } from './ship.mjs';

db.exec('CREATE TABLE IF NOT EXISTS board (id TEXT PRIMARY KEY, created INTEGER, v TEXT)');

const RUN_USD = process.env.CODETYCOON_TASK_USD || '10';
const RUN_MS = Number(process.env.CODETYCOON_TASK_MINUTES || 60) * 60e3;
const SURE = 0.7; // below this the user picks the project
// where a question across all projects runs: inside the data folder, so OWN_DIR_RE keeps
// it out of the project list and the city
const ACROSS_CWD = path.join(DATA_DIR, 'across');
const ALL = 'All projects';
const ANALYTICS_CWD = path.join(DATA_DIR, 'analytics');
const ASK_KINDS = new Set(['decision', 'secret', 'action', 'info', 'approval']);

const listeners = [];
export function onBoard(fn) { listeners.push(fn); }
const tasks = new Map();
const procs = new Map(); // task id -> child process
const planning = new Set(); // task ids whose plan is being made
const making = new Set(); // task ids whose worktree is being made
const newId = () => crypto.randomBytes(5).toString('hex');

const openAsks = t => t.asks.filter(a => a.answer == null);
const view = t => { const w = blockedBy(t); return { ...t, open: openAsks(t).length, wait: w ? { id: w.id, text: w.text.slice(0, 100), project: w.project } : null, ...(t.ship?.state === 'queued' ? { ship: { ...t.ship, ahead: shipAhead(t) } } : null), live: activity.get(t.id) || null }; };
// What a running task is doing right now (Agent SDK runs only, claudesdk.mjs): the last few
// tool calls and lines it wrote, plus what the user sent it. Memory only, never saved; pushed
// to the UI at most once a second.
const activity = new Map(); // task id -> { at, log: [{ at, kind, label }], say }
const LIVE_LOG = 12;
const livePush = new Map(); // task id -> timer
function onActivity(t, ev) {
  const a = activity.get(t.id) || { at: 0, log: [], say: null, send: true };
  a.at = Date.now();
  if (ev.kind === 'say') a.say = ev.label;
  else { a.log.push({ at: a.at, kind: ev.kind, label: ev.label }); if (a.log.length > LIVE_LOG) a.log.splice(0, a.log.length - LIVE_LOG); }
  activity.set(t.id, a);
  if (livePush.has(t.id)) return;
  livePush.set(t.id, setTimeout(() => {
    livePush.delete(t.id);
    if (tasks.has(t.id)) for (const l of listeners) l({ type: 'board', task: view(t) });
  }, 1000));
}
function endActivity(id) { activity.delete(id); clearTimeout(livePush.get(id)); livePush.delete(id); }
const store = t => db.prepare('INSERT INTO board(id, created, v) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET v=excluded.v').run(t.id, t.created, JSON.stringify(t));
function save(t, pub = true) {
  t.updated = Date.now();
  store(t);
  if (pub) for (const l of listeners) l({ type: 'board', task: view(t) });
}

// lite (the project page; the desktop's sidebar, all projects): tasks as one-liners, without runs,
// steps or questions, of the worktree and the ship only their state, and without the picker lists; the whole board was ~330 KB a refresh
const liteView = t => ({ id: t.id, pid: t.pid, project: t.project, state: t.state, text: t.text.slice(0, 300), tldr: t.tldr || null,
  summary: t.summary ? t.summary.slice(0, 300) : null, error: t.error ? String(t.error).slice(0, 300) : null,
  created: t.created, updated: t.updated, open: openAsks(t).length, asks: [], runs: [], steps: [], wt: t.wt?.merge ? { merge: { state: t.wt.merge.state } } : null, ship: t.ship ? { state: t.ship.state, shas: (t.ship.shas || []).slice(-1), ...(t.ship.back?.ok ? { back: { ok: true } } : null), ...(t.ship.proof ? { proof: { at: t.ship.proof.at } } : null), ...(t.ship.wait ? { wait: t.ship.wait } : null) } : null,
  group: t.group ? { id: t.group.id, i: t.group.i, n: t.group.n, fan: t.group.fan } : null, from: t.from ? { task: t.from.task, sid: t.from.sid, title: t.from.title } : null, ran: t.runs.length > 0, seen: t.seen, ended: t.runs.at(-1)?.ended || null });
// The user has looked at these finished tasks (or at these sessions of theirs): they are not unread any
// more, on any screen. Not a change of the task, so `updated` (the order of the lists) stays.
// Returns the ids that were unread; the caller tells the pages in one message.
export function seeTasks(ids = [], sids = []) {
  const want = new Set(ids), of = new Set(sids), out = [];
  for (const t of tasks.values()) {
    if (t.seen !== false || !(want.has(t.id) || t.sid && of.has(t.sid) || of.has(t.runs.at(-1)?.sid))) continue;
    t.seen = true; store(t); out.push(t.id);
  }
  return out;
}
// the sessions the board ran: their finished turns are on the board already, not in replies.mjs
export function boardSids() {
  const s = new Set();
  for (const t of tasks.values()) { if (t.sid) s.add(t.sid); for (const r of t.runs) if (r.sid) s.add(r.sid); }
  return s;
}
// What the chat search (search.mjs) reads of the board: each task's words, what it asked and was
// answered, and its result, with the sessions it ran in. brief: only what names a found task.
export function searchTasks(brief = false) {
  return [...tasks.values()].map(t => {
    const sids = [...new Set([...t.runs.map(r => r.sid), t.sid].filter(Boolean))];
    const b = { id: t.id, pid: t.pid, project: t.project, state: t.state, seen: t.seen, sids, from: t.from ? { task: t.from.task || null, sid: t.from.sid, title: t.from.title } : null,
      title: redact((t.tldr || t.text).replace(/\s+/g, ' ').slice(0, 140)), updated: t.updated };
    if (brief) return b;
    const docs = [{ role: 'user', ts: t.created, text: t.text }];
    for (const s of t.steps) docs.push({ role: 'text', ts: t.updated, text: [s.title, s.summary].filter(Boolean).join(': ') });
    for (const a of t.asks) {
      if (a.board) continue; // the board's own notes to the session
      docs.push({ role: 'text', ts: t.updated, text: a.question });
      if (a.answer) docs.push({ role: 'user', ts: a.answeredAt || t.updated, text: String(a.answer) });
    }
    for (const x of [t.summary, t.answer]) if (x) docs.push({ role: 'text', ts: t.updated, text: x });
    return { ...b, docs: docs.filter(d => d.text).map(d => ({ ...d, text: redact(String(d.text)) })) };
  });
}
// The models and effort levels a task can be started on, grouped by maker (groups), one group per
// installed CLI and each as that CLI's own picker lists them (models.mjs). project: what a task in
// `pid` runs on when none is picked (its latest session's model).
// sid: one session of the user's own: what it runs on, and only what can go on with it (Claude Code)
export function taskModels(pid = null, sid = null) {
  refreshCatalogs();
  if (sid) {
    const all = taskModels(pid), groups = all.groups.filter(g => onClaude(g.id)), m = db.prepare('SELECT model FROM sessions WHERE id=?').get(sid)?.model;
    return { ...all, groups, models: all.models.filter(x => onClaude(x.prov || all.groups[0]?.id)), project: { ...effectiveModel(m && isPickable(m) ? m : projectModel(pid)), session: true } };
  }
  return { ...modelGroups(db.prepare('SELECT model FROM sessions WHERE model IS NOT NULL GROUP BY model ORDER BY MAX(last_ts) DESC LIMIT 20').all().map(r => r.model)),
    project: pid ? effectiveModel(projectModel(pid)) : null };
}
// id: one task for its own page, with the other projects of its fan-out; the whole board is ~900 KB
export function listBoard({ pid = null, lite = false, id = null } = {}) {
  const fan = id && tasks.get(id)?.group?.fan ? tasks.get(id).group.id : null;
  const list = [...tasks.values()].filter(t => (!pid || t.pid === pid) && (!id || t.id === id || !!fan && t.group?.fan && t.group.id === fan));
  if (lite) return { tasks: list.sort((a, b) => b.created - a.created).map(liteView), projects: [], ships: {} };
  const { models, groups } = taskModels();
  return { tasks: list.sort((a, b) => b.created - a.created).map(view),
    // model: what a task here runs on when no model is picked (the project's latest session's)
    projects: profiles().map(p => ({ id: p.id, name: p.name, root: p.root, tracked: p.tracked, model: effectiveModel(projectModel(p.id)) })),
    models, groups,
    // how each project with tasks goes live (ship.mjs)
    ships: Object.fromEntries([...new Set(list.map(t => t.pid).filter(Boolean))].map(pid => [pid, shipInfo(pid)])) };
}

// ------------------------------------------------------------------ routing
let profCache = null;
// The name a project goes by when it is not its folder's: the package name ("code-tycoon" in a
// folder called Visualizer). Two words at least, and not a template's: "my-app" is also plain text.
const PLAIN = /^(my|the|new|web|app|site|website|api|server|client|frontend|backend|react|next|nextjs|vue|vite|node|express|typescript|ts|js|project|starter|template|demo|test|example|monorepo|root|landing|page|admin|dashboard|mobile|ui)$/;
function alias(root) {
  let n; try { n = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).name; } catch { return null; }
  const w = String(n || '').toLowerCase().replace(/^@[^/]*\//, '').split(/[-_.\s]+/).filter(Boolean);
  return w.length >= 2 && !w.every(x => PLAIN.test(x)) ? w : null;
}
// A project named after its address ("codetycoon.dev") is also called by the part before the dot,
// and still by its folder's name.
function callNames(p) {
  const bare = p.name.replace(/(\.(co|com|org|net))?\.[a-z]{2,}$/i, '');
  return [...new Set([p.name, path.basename(p.root), ...(bare !== p.name && !PLAIN.test(bare.toLowerCase()) ? [bare] : [])])].filter(n => n.length >= 3);
}
const names = (p, text) => callNames(p).some(n => new RegExp(`(^|[^\\w-])${esc(n)}([^\\w-]|$)`, 'i').test(text))
  || !!p.alias && new RegExp(`(^|[^\\w-])${p.alias.map(esc).join('[\\s_-]*')}([^\\w-]|$)`, 'i').test(text);
function about(root) {
  let out = '';
  try { const pj = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); if (pj.description) out = String(pj.description) + '. '; } catch {}
  for (const f of ['README.md', 'readme.md', 'README', 'CLAUDE.md']) {
    let s; try { s = fs.readFileSync(path.join(root, f), 'utf8').slice(0, 3000); } catch { continue; }
    s = s.replace(/```[\s\S]*?```/g, ' ').replace(/<[^>]+>/g, ' ').replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/^\s*https?:\/\/\S+\s*$/gm, ' ').replace(/[#>*_`|]/g, ' ').replace(/\s+/g, ' ').trim();
    out += s;
    break;
  }
  return out.slice(0, 280);
}
// Every project with Claude Code history whose folder still exists, with what it is about.
function profiles() {
  if (profCache && Date.now() - profCache.at < 10 * 60e3) return profCache.list;
  const qT = db.prepare("SELECT title FROM tasks WHERE project_id=? AND title IS NOT NULL AND title!='—' ORDER BY ts DESC LIMIT 6");
  const qS = db.prepare('SELECT title FROM sessions WHERE project_id=? AND title IS NOT NULL ORDER BY last_ts DESC LIMIT 4');
  // the user's own list (projlist.mjs): what they took off never shows, what they added always does
  const hidden = pickHidden(), added = pickAdded();
  const all = listProjects(false).filter(p => p.root && p.kind === 'project' && !hidden.has(p.id) && !OWN_DIR_RE.test(p.root + '/') && fs.existsSync(p.root));
  const list = [...all.slice(0, 40), ...all.slice(40).filter(p => added.has(p.id))].map(p => ({
    id: p.id, name: p.name, root: p.root, tracked: !!p.tracked, about: about(p.root), alias: alias(p.root),
    recent: [...new Set([...qS.all(p.id), ...qT.all(p.id)].map(r => String(r.title).slice(0, 70)))].slice(0, 8) }));
  profCache = { at: Date.now(), list };
  return list;
}
// Tasks carry their project's name: after a rename they show the new one.
export function refreshProjectNames() {
  profCache = null;
  const now = new Map(db.prepare('SELECT id, name FROM projects').all().map(r => [r.id, r.name]));
  for (const t of tasks.values()) {
    const n = t.pid && now.get(t.pid);
    if (n && n !== t.project) { t.project = n; save(t); }
  }
}
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function setProject(t, p, route) {
  Object.assign(t, { pid: p.id, project: p.name, root: p.root, route, state: 'ready', fan: null, across: false });
}
// the projects a question across all of them can read: the router's list, folders that exist
const acrossList = () => profiles().filter(p => fs.existsSync(p.root));
// a question across all projects: no project of its own, it runs in ACROSS_CWD
function setAcross(t, route) {
  fs.mkdirSync(ACROSS_CWD, { recursive: true });
  Object.assign(t, { pid: null, project: ALL, root: ACROSS_CWD, route, state: 'ready', fan: null, across: true });
}

// a task from the Analytics page: nothing to route, it reads the page's numbers
function setAnalytics(t, unit) {
  fs.mkdirSync(ANALYTICS_CWD, { recursive: true });
  Object.assign(t, { pid: null, project: 'Analytics', root: ANALYTICS_CWD, route: { how: 'you', why: 'Written on the Analytics page', conf: 1, picks: [] },
    state: 'ready', fan: null, across: true, analytics: unit === 'api' ? 'api' : 'plan',
    planned: true }); // mostly questions: no planning call first (the session can still report a plan)
}
// the page's numbers as they are now, also left in the task's folder for follow-ups
function analyticsData() {
  const data = digest(), file = path.join(ANALYTICS_CWD, 'analytics.json');
  fs.mkdirSync(ANALYTICS_CWD, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 1));
  return { data, file };
}

// several lines, or a list: may hold tasks for several projects
const isList = s => /(^|\n)\s*(\d+[.)]|[-*•])\s/.test(s) || s.split(/\n+/).filter(l => l.trim()).length > 1;

// One model call splits the text into separate tasks and routes each one. A single task
// keeps the user's text as is; pieces become tasks of their own (t is the first), run
// side by side in their projects, and one that needs another finished first waits for it.
async function route(t) {
  t.state = 'routing'; save(t);
  const ps = profiles();
  if (!ps.length) { Object.assign(t, { state: 'unrouted', route: { how: 'none', why: 'No projects found', picks: [] } }); return save(t); }
  // one request that names one project needs no model
  const named = ps.filter(p => names(p, t.text));
  if (named.length === 1 && (t.noSplit || !isList(t.text))) {
    setProject(t, named[0], { how: 'named', why: `The task names ${named[0].name}`, conf: 1, picks: [] });
    save(t);
    if (t.autoRun) start(t.id);
    return;
  }
  const list = ps.map((p, i) => `p${i + 1}: ${p.name} (${p.root})${p.about ? `\n  about: ${p.about}` : ''}${p.recent.length ? `\n  recent work: ${p.recent.join('; ')}` : ''}`).join('\n');
  const prompt = `${t.noSplit ? 'Route the user\'s text, as one task,' : 'Split the user\'s text into separate tasks and route each one'} to the software project it belongs to.

Projects:
${list}

Text: """${t.text.slice(0, 6000)}"""
${t.noSplit ? '' : `
Splitting rules:
- Split only where parts of the text belong to DIFFERENT projects. Everything for one project is one task, however many items, ideas or steps it lists. Most texts are one task.
- Each task's text keeps the user's own words, plus any context or instruction from the text that applies to it (such as "don't commit", a link, a deadline).
- "after": the number (1-based) of an earlier task in your list that must be finished first, because this one depends on its result; otherwise null.
`}
One change meant for several projects ("in all my projects", "every site", "each repo that uses Stripe", or one change for several named projects) is ONE task with "projects": every project it applies to, judged from what you know of each one (include a project only when the change plausibly fits it), and "project": null. Leave "projects" out otherwise.
A question or check about the projects themselves, whose answer needs a look across several or all of them ("which projects have no git repo", "list the sites that use Stripe", "compare how my apps do auth", "which repos have uncommitted work") and changes nothing, is ONE task with "scope": "all" and "project": null: a single session that can read every project answers it. Not a fan-out: that is for a change made in each project. Leave "scope" out otherwise.
Return ONLY JSON: {"tasks": [{"text": "the task", "project": "p<n> or null", "projects": ["p<n>"], "scope": "all", "confidence": 0.0-1.0, "why": "one short sentence", "others": [{"project": "p<n>", "why": "one short sentence"}], "after": null}]}
A project the text names, even misspelled or inside a phrase ("the content factory" → Factory), is strong evidence for it.
confidence is how sure you are that this is the right project; use null when none fits. "others": up to 3 other likely projects.${t.noSplit ? ' Return exactly one task.' : ' At most 10 tasks.'}`;
  let pieces;
  try {
    const { res, cost } = await runAgent({ want: 'route', tools: 'none', cwd: SUMMARIZER_CWD, prompt, timeoutMs: 180e3 });
    t.cost += cost || 0;
    pieces = (Array.isArray(res.tasks) ? res.tasks : [res]).filter(x => x && typeof x === 'object').slice(0, 10);
  } catch (e) {
    Object.assign(t, { state: 'unrouted', route: { how: 'error', why: 'Could not route: ' + e.message, picks: [] } });
    return save(t);
  }
  pieces = pieces.filter(x => String(x.text || '').trim());
  // the text names the project the model picked: trust it ("voice" may name a project and
  // also just be a word, so a named project alone is not proof); with one named project,
  // it also takes every piece the model is not sure about
  const idx = x => Number(String(x.project || '').replace(/\D/g, '')) - 1;
  // one change for several projects: a fan-out, whose projects the user confirms
  for (const x of pieces) {
    const fan = [...new Set((Array.isArray(x.projects) ? x.projects : []).map(v => ps[Number(String(v).replace(/\D/g, '')) - 1]).filter(Boolean))];
    x.across = x.scope === 'all';
    x.fan = !x.across && fan.length >= 2 ? fan : null;
  }
  const namedIdx = new Set(named.map(p => ps.indexOf(p)));
  for (const x of pieces) {
    if (x.fan || x.across) continue;
    const conf = Number(x.confidence) || 0;
    if (namedIdx.has(idx(x))) x.confidence = Math.max(conf, 0.9);
    else if (conf < SURE && named.length === 1) Object.assign(x, { project: 'p' + (ps.indexOf(named[0]) + 1), confidence: SURE, why: `The text names ${named[0].name}` });
  }
  // a split is only worth it across projects: pieces for one project are one task again
  const byProject = new Map();
  for (const [i, x] of pieces.entries()) {
    const k = x.fan ? 'fan:' + i : x.across ? 'across' : ps[idx(x)] ? idx(x) : 'none:' + i;
    const g = byProject.get(k);
    if (g) { g.text += '\n\n' + x.text; g.confidence = Math.min(Number(g.confidence) || 0, Number(x.confidence) || 0); g.merged.push(i); }
    else byProject.set(k, { ...x, merged: [i] });
  }
  if (byProject.size > 1 && byProject.size < pieces.length) {
    const at = new Map(); [...byProject.values()].forEach((g, j) => g.merged.forEach(i => at.set(i + 1, j + 1)));
    pieces = [...byProject.values()].map((g, j) => { const a = at.get(Number(g.after)); return { ...g, after: a && a < j + 1 ? a : null }; });
  }
  if (pieces.length <= 1 || byProject.size <= 1 || t.noSplit) {
    if (pieces[0]?.fan) toTargets(t, pieces[0]);
    else if (pieces[0]?.across) setAcross(t, { how: 'model', why: String(pieces[0].why || '').slice(0, 300), conf: 1, picks: [] });
    else placeOn(t, pieces[0] || {}, ps);
    save(t);
    if (t.state === 'ready' && t.autoRun) start(t.id);
    return;
  }
  const group = t.id, source = t.text, all = [];
  pieces.forEach((x, i) => {
    const u = i === 0 ? t : { ...blank(), mode: t.mode, model: t.model, effort: t.effort, autoRun: t.autoRun, created: t.created + i };
    Object.assign(u, { text: String(x.text).trim().slice(0, 8000), group: { id: group, i, n: pieces.length, source } });
    if (x.fan) toTargets(u, x);
    else if (x.across) setAcross(u, { how: 'model', why: String(x.why || '').slice(0, 300), conf: 1, picks: [] });
    else placeOn(u, x, ps);
    tasks.set(u.id, u);
    all.push(u);
  });
  // a fan-out neither waits for a task nor is waited for: it turns into several tasks
  pieces.forEach((x, i) => { const a = Number(x.after); if (a >= 1 && a - 1 < i && !x.fan && !pieces[a - 1].fan) all[i].after = all[a - 1].id; });
  for (const u of all) save(u);
  for (const u of all) if (u.state === 'ready' && u.autoRun) start(u.id);
}

// a routing answer for one task: its project when sure, otherwise the user picks
function placeOn(t, x, ps) {
  const at = v => ps[Number(String(v || '').replace(/\D/g, '')) - 1] || null;
  const p = at(x.project), conf = Math.max(0, Math.min(1, Number(x.confidence) || 0));
  const picks = [p && { pid: p.id, name: p.name, why: String(x.why || '') },
    ...(Array.isArray(x.others) ? x.others : []).map(o => { const q = at(o?.project); return q && { pid: q.id, name: q.name, why: String(o.why || '') }; })]
    .filter((y, i, a) => y && a.findIndex(z => z?.pid === y.pid) === i).slice(0, 4);
  const r = { how: 'model', why: String(x.why || '').slice(0, 300), conf, picks };
  if (p && conf >= SURE) setProject(t, p, r);
  else Object.assign(t, { state: 'unrouted', route: r });
}
// one change for several projects: waits for the user to confirm which ones (fanOut)
function toTargets(t, x) {
  Object.assign(t, { state: 'targets', route: { how: 'model', why: String(x.why || '').slice(0, 300), picks: [] },
    fan: { picks: x.fan.map(p => ({ pid: p.id, name: p.name })) } });
}

// ------------------------------------------------------------------ running
// the task this one waited for, done in another project: where it is and what it did
function depOf(t) {
  const d = t.after && tasks.get(t.after);
  return d && d.root && d.root !== t.root ? d : null;
}
// Bypass permissions: nobody is asked anything while it runs. Every other mode works like a
// session in VS Code: prompts, questions and plans reach the user live (perms.mjs).
const attended = t => t.mode !== 'full' && onClaude(taskProv(t));
function runNote(t) {
  if (!attended(t)) return 'You run unattended: nobody answers questions or approves anything while you work, so never stop midway to ask.';
  return 'The user answers while you work: a permission prompt, a question you ask with the AskUserQuestion tool and a plan you present with ExitPlanMode all reach them live, and you wait for the answer. Use AskUserQuestion for a choice that changes the result; leave in your report\'s "asks" only what they must do outside this session, or what nobody answered in time.'
    + (t.mode === 'plan' ? ' You start in plan mode: look around first, then present your plan with ExitPlanMode. Once the user approves it, carry it out in this same turn.' : '');
}
function analyticsPart(t) {
  const { data, file } = analyticsData();
  return analyticsNote(data, { unit: t.analytics, file });
}
// Only what the board can't work without (the user, 2026-12-17): the session answers as it would in
// VS Code, and its words are the answer. Steps are planFor()'s job, so they are not asked for here.
function firstPrompt(t) {
  const d = depOf(t);
  return `You are working on a task from the user's task board. ${runNote(t)}

Task:
${t.text}
${t.analytics ? `
${analyticsPart(t)}
The user's projects (name: folder), which you can read:
${acrossList().map(p => `- ${p.name}: ${p.root}`).join('\n')}
` : t.across ? `
This is a question about the user's projects as a whole, so you are not in any one of them: you run in a scratch folder and can read every project folder below. Look at each project the question is about (files, git state, configs; read-only commands such as \`git -C <folder> status\` are fine), then answer the question itself in your reply: the list, the names, the comparison, with the project names the user knows. Change nothing: do not edit, create or delete files in any project, and do not commit, install or push. A project whose folder can't be read: say so, don't guess.
The user's projects (name: folder):
${acrossList().map(p => `- ${p.name}: ${p.root}`).join('\n')}
` : ''}${t.group?.fan ? `
The user asked for this same change in ${t.group.n} projects (${t.group.names.join(', ')}); each gets a session of its own, and you do it in this one, ${t.project}. Fit the change to this project. The user's whole message, for context:
"""
${t.group.source.slice(0, 6000)}
"""
` : t.group ? `
This task is one part of a longer message; the other parts went to other projects. Do only your part, but read the whole message for context (links, names, "the first video"...):
"""
${t.group.source.slice(0, 6000)}
"""
` : ''}${d ? `
This task builds on another task, done first in the project ${d.project} at ${d.root} (you can read that folder):
- that task: ${d.text}
- its report: ${d.summary || '(none)'}
` : ''}${t.from?.brief ? fromPart(t.from) : ''}
Answer as you would in any session with the user: your reply is what they read, so put the whole result in it, the point first, and keep it short (they ask when they want more). What the board needs besides:
- Leave for the user only a choice that changes the result, something only they have (a login, a key, a fact), a step outside this machine, and anything irreversible or outward-facing (${ships(t) ? '' : 'deploying, publishing, pushing, '}sending messages, deleting data, spending money). Do the rest first. A blocked command is shown to them by itself: don't work around it.
- ${t.wt ? `You are in a git worktree of your own (branch ${t.wt.branch}, from ${t.wt.base}). The board commits and merges it when you finish: don't commit, switch branches or merge. Files git ignores are linked from ${t.wt.top} and shared with it.` : 'Do not commit unless the task says so.'}
- Never write secrets into files tracked by git, and never ask for one to be pasted: ask the user to put it in a file or variable.
- They may read on a phone: a document meant for them goes into the project as Markdown, named in your reply by its path in backticks.
- Nothing wakes you up after this turn: wait for every subagent and background command before you end it.${shipNote(t)}

After your reply, as the very last thing, add this JSON for the board (the user does not see it, so nothing may stand only there):
{"status": "done" | "needs-you" | "failed", "tldr": "the result in 12 words at most", "summary": "what you did and what is left, 2 sentences at most", "answer": true if the task asked a question and this reply answers it, else false, "asks": [{"kind": "decision" | "secret" | "action" | "info" | "approval", "question": "one clear question", "why": "what it blocks", "options": ["short choice"], "cmd": "only for an action they must do at a console (a login, a 2FA code, a prompt): the command, run for them in a terminal of the app"}]}
"asks" is what you leave for the user, [] when nothing; with any, the status is "needs-you".`;
}

// A task that goes on from a finished one in a fresh session (handoff.mjs): what that one knew, short.
// boardprompt.mjs takes it apart again for the conversation, so change the two together
const fromPart = f => `
${GOES_ON} "${String(f.title || '').replace(/"/g, "'")}" (${f.sid}). Its brief is below; its work is in the files already.${f.file ? ` The full transcript of that session is at:
${f.file}
It is JSONL. Search it (grep, don't read it whole) when you need a detail the brief doesn't give.` : ''}
<brief>
${f.brief}
</brief>
`;

// ------------------------------------------------------------------ steps
const STEP_WORD = { todo: 'not started', running: 'in progress', done: 'done', 'needs-you': 'waits for the user', failed: 'failed', stopped: 'stopped' };
function toSteps(plan, old = []) {
  const list = plan.filter(x => x && (x.title || typeof x === 'string')).slice(0, 8);
  return list.map((x, i) => {
    const n = i + 1, title = String(x.title || x).replace(/\s+/g, ' ').trim().slice(0, 200);
    const after = Array.isArray(x.after) ? [...new Set(x.after.map(Number).filter(a => a >= 1 && a < n))] : n > 1 ? [n - 1] : [];
    const was = old.find(s => s.n === n && s.state !== 'todo');
    return was ? { ...was, title, after } : { n, title, after, state: 'todo', summary: null, cost: 0, runs: [] };
  });
}
const planText = t => t.steps.map(s => `${s.n}. ${s.title}${s.after.length ? ` (needs ${s.after.join(', ')})` : ''}: ${STEP_WORD[s.state] || s.state}${s.summary && s.state !== 'todo' ? '. ' + s.summary : ''}`).join('\n');
const stepWaits = (t, n) => t.asks.some(a => a.step === n && a.answer == null);
// the step to run next: one whose questions are all answered, then (when the user asked
// to go again) one that failed or was stopped, then the first one whose needs are done
function pickStep(t, retry = false) {
  const st = t.steps;
  if (!st.length) return null;
  const done = new Set(st.filter(s => s.state === 'done').map(s => s.n));
  return st.find(s => s.state === 'needs-you' && !stepWaits(t, s.n))
    || (retry && st.find(s => s.state === 'failed' || s.state === 'stopped' || s.state === 'running'))
    || st.find(s => s.state === 'todo' && s.after.every(d => done.has(d)))
    || null;
}
// Before the first run, a small model decides from the text alone whether the task is one
// piece of work or stages: the same answer whichever model or provider then does the work.
async function planFor(t) {
  const prompt = `A coding agent is about to work on this task in the project ${t.project}. Decide whether it should run as a plan of steps, one session turn per step, with the user able to check each step's result.

Task: """${(t.group ? t.group.source : t.text).slice(0, 6000)}"""${t.group ? `\n(The agent does only this part of it: """${t.text.slice(0, 2000)}""")` : ''}

Use steps only when the task has distinct stages, where a later stage builds on what an earlier one produces (gather material, then design options, then build), or separate deliverables worth checking one at a time. A fix, a small feature, one document, one question: no steps. Most tasks need none.
Steps: 2 to 6, in order, each a short imperative title naming its result. "after" lists the earlier steps whose result a step needs ([] if none), so independent steps can go ahead while another waits for the user.
Return ONLY JSON: {"steps": []} or {"steps": [{"title": "...", "after": []}, {"title": "...", "after": [1]}]}`;
  const { res, cost } = await runAgent({ want: 'small', tools: 'none', cwd: SUMMARIZER_CWD, prompt, timeoutMs: 90e3 });
  t.cost += cost || 0;
  const plan = Array.isArray(res?.steps) ? res.steps : [];
  return plan.length >= 2 ? toSteps(plan) : [];
}
function stepPrompt(t, s, resume) {
  if (!t.runs.length) return `${firstPrompt(t)}\n\nThe board planned this task in steps (if the plan does not fit what you find, change it):\n${planText(t)}\n\nNow do step 1: ${s.title}\nDo only this step, then stop and end with the JSON report, with "step": 1 (in an ask, "step" is the step it blocks); you will be told to go on with the next step in this same session. Add "plan" to the report only if the plan has to change; then give the whole plan, in order, as [{"title": "...", "after": [n]}].`;
  const a = answers(t);
  const waiting = t.steps.filter(x => x !== s && x.state === 'needs-you').map(x => x.n);
  const lead = !s.runs.length ? `Now do step ${s.n}: ${s.title}`
    : s.state === 'needs-you' ? `Now finish step ${s.n}: ${s.title}`
    : `Step ${s.n} was cut short${t.error ? ` (${t.error})` : ''}. Finish it: ${s.title}`;
  const body = `${a ? `The user answered what you left for them:\n${a}\n\n` : ''}The plan so far:\n${planText(t)}\n\n${lead}
Do only this step${waiting.length ? ` (step ${waiting.join(', ')} still waits for the user; leave it alone)` : ''}, then stop and end with the JSON report, with "step": ${s.n}. Add "plan" to the report only if the plan has to change; then give the whole plan again, done steps included, in the same order.`;
  return resume ? body : `${firstPrompt(t)}\n\nThis task was started in an earlier session; the files already hold that work, so check them first.\n${body}`;
}
// what the task is now, after a step's run: done, waiting, or (null) on to the next step
function afterStep(t) {
  const st = t.steps;
  if (st.every(s => s.state === 'done')) return 'done';
  if (st.some(s => s.state === 'failed')) return 'failed';
  if (pickStep(t)) return null;
  if (openAsks(t).length) return 'needs-you';
  t.error = 'the plan is stuck: no step can run';
  return 'failed';
}

// the answers the session has not been given yet (each is sent once)
// what the user wrote along with a no ("Deny: use the local copy", from the box of the task's page)
const denyWords = v => { const w = v.replace(/^deny[:.,]?\s*/i, ''); return w ? ' The user said: ' + w : ''; };
function answers(t) {
  const xs = t.asks.filter(a => a.answer != null && !a.sent && a.answer !== '(closed)');
  for (const a of xs) a.sent = true;
  return xs.map(a => a.board ? `- From the board: ${a.answer}` : a.kind === 'permission'
    ? `- ${a.cmd ? `Command \`${a.cmd}\`` : `Tool ${a.tool}`}: ${/^deny/i.test(a.answer) ? 'denied. Do not use it; do without it or say what is left.' + denyWords(a.answer) : 'allowed. It will run if you try again.'}`
    : `- You asked (${a.kind}): ${a.question}\n  The user answered${a.auto ? ` (to the same question from the session doing this in ${a.auto})` : ''}: ${a.answer}`).join('\n');
}
// how often a run that ended without its JSON report is resumed before the task counts as failed
const CUT_SHORT_TRIES = 2;
function cutShortPrompt(cut) {
  return `Your last turn ended without the JSON report, so the task is not finished${cut.said ? ` (your last words: "${cut.said.replace(/\s+/g, ' ').trim()}")` : ''}. Nothing wakes you up between turns: subagents or background commands you were waiting for have either finished or been dropped. Collect their results now (read their output; redo any missing part yourself, in the foreground), finish the task, and end with the JSON report. Do not end this turn waiting for anything.`;
}

function followUp(t) {
  const a = answers(t);
  return `${a ? `The user answered what you left for them:\n${a}\n\n` : `You were cut short${t.error ? ` (${t.error})` : ''}.\n\n`}Carry on with the task from where you stopped. End with the same JSON report as before.`;
}

// The last {"status": ...} object in the reply (the reply may contain code with braces).
// the one line the to-do shows for a finished task: the report's tldr, else the summary's first sentence
function tldrOf(tl, summary) {
  const one = s => String(s || '').replace(/\s+/g, ' ').trim();
  let s = one(tl) || (one(summary).match(/^.+?[.!?](?=\s|$)/)?.[0] ?? one(summary));
  return s.length > 140 ? s.slice(0, 139) + '…' : s || null;
}

// The full final reply of a task's session, read from the transcript Code Tycoon already
// indexed (the session profile), not by asking the CLI again: every assistant text after the
// last prompt, with the JSON report cut off.
export function taskOutput(id) {
  const t = tasks.get(id);
  if (!t) return { error: 'unknown task' };
  if (!t.sid) return { error: 'no session yet' };
  let file = db.prepare('SELECT file FROM transcripts WHERE session_id=? AND agent_id IS NULL LIMIT 1').get(t.sid)?.file;
  // untracked project: its transcript is not indexed, but it sits in a Claude config folder's projects
  file = readable(file) || findTranscript(t.sid);
  const base = { sid: t.sid, pid: t.pid, project: t.project, tldr: t.tldr || tldrOf(null, t.summary), summary: t.summary, answer: t.answer || null };
  if (!file || !fs.existsSync(file)) return { ...base, text: null };
  // the last assistant message with text (its blocks come one per line, sharing message.id)
  let parts = [], msg = null;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.includes('"assistant"')) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    const c = o.message?.content;
    if (o.type !== 'assistant' || !Array.isArray(c)) continue;
    const texts = c.filter(b => b.type === 'text' && b.text?.trim()).map(b => b.text.trim());
    if (!texts.length) continue;
    if (o.message.id !== msg) { parts = []; msg = o.message.id; }
    parts.push(...texts);
  }
  const { prose } = report(parts.join('\n\n'));
  return { ...base, text: prose || null };
}

// What suggest.mjs reads to propose a follow-up for a finished task, stamped with its last run
export function taskContext(id) {
  const t = tasks.get(id);
  if (!t || !t.sid || t.state === 'running') return null;
  const o = taskOutput(id);
  const last = t.runs.at(-1);
  const text = [o.text, !o.text && (t.answer || t.summary), t.error && `(The run ended with: ${t.error})`].filter(Boolean).join('\n\n');
  return { key: 'task:' + id, stamp: `${t.runs.length}:${last?.ended || 0}:${t.state}`, project: t.project, prompt: t.text, text: text || null };
}

// What suggest.mjs reads to propose your answer to a question a task asked you (a decision,
// a fact, an approval): the task, what its session said, and the question with its options.
// Secrets and manual actions are yours alone, and permissions have their own buttons.
export const SUGGESTABLE_ASK = new Set(['decision', 'info', 'approval']);
export function askContext(id, askId) {
  const t = tasks.get(id);
  const a = t?.asks.find(x => x.id === askId);
  if (!t || !a || a.answer != null || !SUGGESTABLE_ASK.has(a.kind) || t.state === 'running') return null;
  const o = t.sid ? taskOutput(id) : {};
  return { key: 'ask:' + id + ':' + askId, stamp: `${a.id}:${t.runs.length}`, project: t.project, prompt: t.text,
    text: o.text || t.summary || a.question, question: { kind: a.kind, question: a.question, why: a.why || '', options: a.options || [] } };
}

function report(text) {
  const s = String(text || '');
  for (let k = s.lastIndexOf('"status"'); k >= 0; k = s.lastIndexOf('"status"', k - 1)) {
    const a = s.lastIndexOf('{', k);
    if (a < 0) break;
    for (let b = s.lastIndexOf('}'); b > k; b = s.lastIndexOf('}', b - 1)) {
      try { const j = JSON.parse(s.slice(a, b + 1)); if (j && typeof j === 'object') return { j, prose: s.slice(0, a).replace(/```(json)?\s*$/, '').trim() }; } catch {}
    }
  }
  return { j: null, prose: s.trim() };
}

// A look around (cd, ls, cat, git status...) that was blocked only because it is a compound
// command: the session gets by with its read tools, so it is not worth a to-do.
const LOOK = /^(cd|ls|dir|pwd|cat|head|tail|wc|echo|find|grep|rg|type|which|where|file|stat|tree|git (status|log|diff|show|branch|remote|rev-parse|ls-files)|Get-ChildItem|Get-Content|Get-Location|Select-String|Test-Path|Resolve-Path|Write-Output|gci|gc|sls)\b/i;
function lookAround(cmd) {
  if (/>|\$\(|`/.test(cmd.replace(/2>\s*\/dev\/null|2>&1|2>\$null/g, ''))) return false;
  return cmd.split(/&&|\|\||;|\||\(|\)/).map(s => s.trim()).filter(Boolean).every(s => LOOK.test(s));
}

export function denialAsks(denials, run) {
  const out = [], seen = new Set();
  for (const d of denials || []) {
    if (isPrompt(d.tool_name)) continue; // a question or a plan is not something to allow
    const cmd = typeof d.tool_input?.command === 'string' ? d.tool_input.command : null;
    const shell = /^(Bash|PowerShell)$/.test(d.tool_name);
    const key = shell && cmd ? 'cmd:' + cmd : 'tool:' + d.tool_name;
    if (seen.has(key) || (shell && cmd && lookAround(cmd))) continue;
    seen.add(key);
    const input = cmd ? null : JSON.stringify(d.tool_input || {}).slice(0, 300);
    out.push({ id: newId(), run, kind: 'permission', tool: d.tool_name, cmd: shell ? cmd : null, detail: input,
      question: shell ? 'Allow this command?' : `Allow ${d.tool_name}?`, why: String(d.tool_input?.description || '').slice(0, 300),
      options: ['Allow', 'Allow all commands for this task', 'Deny'],
      rules: shell && cmd ? [`Bash(${cmd})`, `PowerShell(${cmd})`] : [d.tool_name], answer: null });
  }
  return out;
}

// who answers the run's prompts while it works (permrun.mjs); nobody when it bypasses them
const askerOf = t => attended(t) ? { kind: 'task', id: t.id } : null;

function run(t, retry = true) {
  if (t.tree == null) t.tree = treeFor(t);
  // a fresh session in place of an earlier one's next turn: first the brief of that one
  if (t.from && t.from.brief == null && !t.runs.length) {
    Object.assign(t, { state: 'running', error: null });
    save(t);
    planning.add(t.id);
    import('./handoff.mjs').then(m => m.briefFor(t.from.sid)).then(b => Object.assign(t.from, { brief: b.brief.slice(0, 20e3), file: b.facts.transcripts[0] || null }),
      e => { console.error('[board] brief:', e.message); t.from.brief = ''; })
      .finally(() => {
        if (!planning.delete(t.id)) return; // stopped meanwhile
        if (tasks.has(t.id)) run(t, retry);
      });
    return;
  }
  if (!t.runs.length && !t.steps.length && !t.planned && t.mode !== 'plan') {
    Object.assign(t, { state: 'running', error: null, planned: true });
    save(t);
    planning.add(t.id);
    planFor(t).then(st => { if (planning.has(t.id)) t.steps = st; }, e => console.error('[board] plan:', e.message))
      .finally(() => {
        if (!planning.delete(t.id)) return; // stopped while planning
        if (tasks.has(t.id)) run(t, retry);
      });
    return;
  }
  // its own worktree (made again for a follow-up after the last one was merged)
  if (t.tree && !(t.wt && fs.existsSync(t.wt.dir))) {
    // made beside the server (git on a busy disk takes seconds), then the run starts
    if (making.has(t.id)) return;
    making.add(t.id);
    Object.assign(t, { state: 'running', error: null });
    save(t);
    makeWorktree(t.id, t.root).then(wt => { t.wt = wt; t.tree = !!wt; }, e => { t.wtError = e.message; })
      .finally(() => {
        making.delete(t.id);
        if (!tasks.has(t.id) || t.state !== 'running') return; // stopped meanwhile
        if (t.wtError) { Object.assign(t, { state: 'failed', error: t.wtError }); delete t.wtError; save(t); return; }
        run(t, retry);
      });
    return;
  }
  if (t.wt) t.wt.merge = { state: 'working' };
  const prov = taskProv(t);
  const last = t.runs.length - 1;
  const resume = onClaude(prov) && t.provider === prov && t.sid ? t.sid : null;
  // a run that ended without its report goes on in the same session, on the same step
  const cut = resume && t.cutShort;
  t.cutShort = null;
  if (t.analytics && last >= 0) { try { analyticsData(); } catch (e) { console.error('[board] analytics:', e.message); } } // today's numbers for a follow-up
  const step = cut ? t.steps.find(s => s.n === cut.step) || null : pickStep(t, retry);
  const prompt = cut ? cutShortPrompt(cut)
    : step ? stepPrompt(t, step, resume) : last < 0 ? firstPrompt(t) : resume ? followUp(t)
    : `${firstPrompt(t)}\n\nThis task was started before; the files already hold that work, so check them first.\nLast report: ${t.summary || '(none)'}\n${answers(t)}`;
  // Claude Code takes the session's id from us, so "Open session" works from the first second
  const sessionId = onClaude(prov) && !resume ? crypto.randomUUID() : null;
  const rec = { n: last + 1, step: step?.n ?? null, model: modelFor(taskModel(t), prov), effort: taskEffort(t), started: Date.now(), ended: null, sid: resume || sessionId, cost: 0, status: 'running', summary: null, error: null };
  t.runs.push(rec);
  if (step) { step.state = 'running'; step.runs.push(rec.n); }
  Object.assign(t, { state: 'running', error: null, provider: prov });
  save(t);
  let goOn = false, autoAnswered = false;
  const dep = depOf(t);
  const dirs = t.across ? acrossList().map(p => p.root) : dep && fs.existsSync(dep.root) ? [dep.root] : [];
  // Agent SDK runs (claudesdk.mjs): done = the JSON report is in; costBase = the session's
  // running total so far (its first result carries the earlier turns too)
  const costBase = resume ? (t.sdkTotal?.sid === resume ? t.sdkTotal.v : t.cost) : 0;
  runAgent({ want: taskModel(t), effort: t.effort, prov, tools: 'task', perm: t.mode, asker: askerOf(t), allow: t.allow, resume, sessionId, persist: true, dirs, name: 'Task: ' + t.text.replace(/\s+/g, ' ').slice(0, 50),
    budgetUsd: RUN_USD, cwd: t.wt ? t.wt.cwd : t.root, prompt, timeoutMs: RUN_MS, onSpawn: p => procs.set(t.id, p),
    isDone: text => !!report(text).j, onEvent: ev => onActivity(t, ev), costBase })
    .then(({ text, cost, sid, denials, total }) => {
      if (total != null && sid) t.sdkTotal = { sid, v: total };
      const { j, prose } = report(text);
      // No JSON report: the turn ended mid-work ("I'm waiting for group A" with its agents still
      // out; nothing wakes a finished session up). That is never "done": resume the session and
      // tell it to finish, then give up as failed, so the user doesn't get a progress line as the result.
      if (!j) {
        let tries = 0;
        for (let i = t.runs.length - 2; i >= 0 && t.runs[i].status === 'cut-short'; i--) tries++;
        Object.assign(rec, { sid, cost, summary: prose.slice(-700) || null, status: 'cut-short' });
        Object.assign(t, { sid: sid || t.sid, cost: t.cost + (cost || 0) });
        if (tries < CUT_SHORT_TRIES && onClaude(prov) && t.sid) { t.cutShort = { step: rec.step, said: prose.slice(-300) }; goOn = true; return; }
        Object.assign(t, { state: 'failed', error: 'The session stopped without finishing its work (no report). Its last words: ' + (prose.slice(-300) || '(none)') });
        const s = rec.step != null && t.steps.find(x => x.n === rec.step);
        if (s) s.state = 'failed';
        return;
      }
      // the plan: written by the first run, or rewritten later (done steps keep their state)
      const plan = Array.isArray(j?.plan) ? j.plan : null;
      if (plan && (plan.length >= 2 || t.steps.length)) t.steps = toSteps(plan, t.steps);
      const has = n => t.steps.some(s => s.n === n);
      // the step this run did: the one it was given, or step 1 of the plan it just wrote;
      // a run may report having done more than one ("step": [1, 2])
      const mine = rec.step ?? (t.steps.length ? 1 : null);
      rec.step = mine;
      const did = mine == null ? [] : [...new Set([mine, ...[].concat(j?.step ?? []).map(Number)])].filter(has);
      const stepOf = x => did.includes(Number(x?.step)) ? Number(x.step) : has(Number(x?.step)) && t.steps.find(s => s.n === Number(x.step)).state !== 'done' ? Number(x.step) : mine;
      const asks = (Array.isArray(j?.asks) ? j.asks : []).filter(a => a && a.question).slice(0, 8).map(a => ({
        id: newId(), run: rec.n, step: stepOf(a), kind: ASK_KINDS.has(a.kind) ? a.kind : 'info', question: String(a.question).slice(0, 600), why: String(a.why || '').slice(0, 400),
        options: (Array.isArray(a.options) ? a.options : []).map(o => String(o).slice(0, 80)).filter(Boolean).slice(0, 5), answer: null,
        // an action at a console: its card opens a terminal with the command typed in (termopen.ts)
        ...(a.kind === 'action' && typeof a.cmd === 'string' && a.cmd.trim() ? { cmd: a.cmd.trim().slice(0, 500) } : {}) }));
      // a command the user denied live (perms.mjs) is answered already: not a question again
      const said = new Set(t.liveDenied || []);
      t.liveDenied = [];
      asks.push(...denialAsks(denials, rec.n).filter(a => !a.rules.some(r => said.has(r))).map(a => ({ ...a, step: mine })));
      autoAnswered = shareAsks(t, asks);
      t.asks.push(...asks);
      const summary = String(j?.summary || prose.slice(-700) || '').slice(0, 1200);
      const status = asks.length ? 'needs-you' : j?.status === 'failed' ? 'failed' : 'done';
      // after a failed ship the session also says where the cause is and whether to ship again
      if (t.ship?.state === 'fixing') Object.assign(t.ship, { next: ['live', 'hold'].includes(j?.ship) ? j.ship : 'again', cause: j?.cause === 'outside' ? 'outside' : 'change', finding: summary.slice(0, 400) });
      // the answer to a question the task asked: kept across later runs (an approval or a fix
      // must not replace it), replaced only by a new one
      // true: the reply itself is the answer; sessions from before 2026-12-17 write it into the report
      const ans = (j.answer === true ? prose : typeof j.answer === 'string' ? j.answer.trim() : '').slice(0, 8000) || null;
      // an answered question keeps its one-liner too, unless this run gave a new answer
      const tldr = t.answer && !ans && t.tldr && !t.steps.length ? t.tldr : tldrOf(j?.tldr, summary);
      Object.assign(rec, { sid, cost, summary, tldr, status, answer: ans });
      Object.assign(t, { sid: sid || t.sid, cost: t.cost + (cost || 0), summary, tldr, answer: ans || t.answer || null });
      if (!t.steps.length) { t.state = status; return; }
      for (const n of did) {
        const s = t.steps.find(x => x.n === n);
        s.state = stepWaits(t, n) ? 'needs-you' : n === mine && j?.status === 'failed' ? 'failed' : 'done';
        if (n === mine) { s.summary = summary; s.cost += cost || 0; if (!s.runs.includes(rec.n)) s.runs.push(rec.n); }
        else s.summary = s.summary || 'Done together with step ' + mine;
      }
      // an ask about a later step holds that step back too
      for (const a of asks) { const s = a.answer == null && t.steps.find(x => x.n === a.step); if (s && s.state === 'todo') s.state = 'needs-you'; }
      const st = afterStep(t);
      if (st) t.state = st; else goOn = true;
    })
    .catch(e => {
      const stopped = e.message === 'stopped';
      Object.assign(rec, { status: stopped ? 'stopped' : 'failed', error: e.message });
      Object.assign(t, { state: stopped ? 'stopped' : 'failed', error: e.message });
      const s = rec.step != null && t.steps.find(x => x.n === rec.step);
      if (s) s.state = stopped ? 'stopped' : 'failed';
    })
    .finally(() => {
      rec.ended = Date.now();
      procs.delete(t.id);
      endActivity(t.id);
      // on to the next step, in the same session, keeping the project
      if (goOn && tasks.has(t.id)) { save(t, false); return run(t, false); }
      // finished: unread until the user has looked at it (a stop is the user's own doing)
      t.seen = t.state !== 'done' && t.state !== 'failed';
      save(t);
      next(t.pid);
      if (t.state === 'done') {
        if (t.wt) integrate(t).finally(() => settled(t));
        else { settled(t); queueShip(t); } // no branch to merge: ship the main folder as it is
      }
      if (!t.wt) retryMerges(t.pid); // the main folder is free again
      // every question was already answered in a sibling project: carry on with those answers
      if (autoAnswered && t.state === 'needs-you' && tasks.has(t.id) && (t.steps.length ? pickStep(t) : !openAsks(t).length)) start(t.id);
    });
}

// ------------------------------------------------------------------ fan-out asks
// The projects of one fan-out mostly ask the same things. A new ask that matches one the
// user already answered in a sibling project takes that answer (not secrets, manual steps
// or approvals: those are per project); one that matches an open ask is its twin, shown
// once in the to-do and answered for all of them at once (answer(..., all)).
const NO_AUTO = new Set(['secret', 'action', 'approval']);
function askWords(s, drop) {
  const out = new Set(String(s || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(w => w.length > 2 && !drop.has(w)));
  return out;
}
function sameAsk(a, b, drop) {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'permission') return a.cmd || b.cmd ? a.cmd === b.cmd : a.tool === b.tool;
  const x = askWords(a.question, drop), y = askWords(b.question, drop);
  let n = 0; for (const w of x) if (y.has(w)) n++;
  return n / Math.max(1, x.size + y.size - n) >= 0.6;
}
function siblings(t) {
  return t.group?.fan ? [...tasks.values()].filter(u => u !== t && u.group?.fan && u.group.id === t.group.id) : [];
}
// returns true when it answered any of the new asks
function shareAsks(t, asks) {
  const sibs = siblings(t);
  if (!sibs.length) return false;
  // project names are not what a question is about ("Which GA id for Blog?")
  const drop = new Set(t.group.names.flatMap(n => n.toLowerCase().split(/[^\p{L}\p{N}]+/u)));
  let any = false;
  for (const a of asks) {
    const others = sibs.flatMap(u => u.asks.map(b => ({ u, b }))).filter(({ b }) => b.answer !== '(closed)' && sameAsk(a, b, drop));
    const done = !NO_AUTO.has(a.kind) && others.find(({ b }) => b.answer != null);
    if (done) {
      Object.assign(a, { answer: done.b.answer, answeredAt: Date.now(), auto: done.u.project });
      grant(t, a);
      any = true;
      continue;
    }
    const open = others.find(({ b }) => b.answer == null);
    if (open) a.twin = open.b.twin || open.b.id;
  }
  return any;
}
// what an answer to a permission ask lets the task do from now on
function grant(t, a) {
  if (a.kind !== 'permission') return;
  if (/^allow all/i.test(a.answer)) t.mode = 'full';
  else if (/^allow/i.test(a.answer)) t.allow = [...new Set([...t.allow, ...(a.rules || [])])];
}

// ------------------------------------------------------------------ merging
// A finished task's branch goes into the base branch of the main folder: commit what the
// session left, have the session resolve conflicts with work merged meanwhile, then merge.
// A merge that git refuses (the user's uncommitted changes in the same files, the main
// folder on another branch) waits and is tried again every few minutes.
const MERGED = new Set(['merged', 'nothing']);
const merging = new Set();
const RESOLVE_TRIES = 3;
// the base moved on during the last round; the session itself never failed to resolve it
const outrun = t => t.wt?.merge?.state === 'conflict' && /^Still conflicts with /.test(t.wt.merge.why || '');
const taskTitle = t => (t.tldr || t.text).replace(/\s+/g, ' ').trim().slice(0, 72);
async function integrate(t) {
  const w = t.wt;
  if (!w || merging.has(t.id) || MERGED.has(w.merge?.state) || t.state !== 'done') return;
  merging.add(t.id);
  const setM = m => { w.merge = { ...m, at: Date.now() }; save(t); };
  try {
    const here = fs.existsSync(w.dir);
    if (here) await commitAll(w, `${taskTitle(t)}\n\nTask ${t.id} from the Code Tycoon board:\n${t.text.slice(0, 2000)}`);
    await followBase(w); // the main folder is on another branch now: merge into that one
    if (await mergedAlready(w)) {
      await dropWorktree(w, { deleteBranch: true });
      setM({ state: 'merged', into: w.base, why: 'Already in ' + w.base });
      queueShip(t); // in the base already (merged by hand): it still has to go live
      return;
    }
    if (!(await ahead(w))) {
      await dropWorktree(w, { deleteBranch: true });
      setM({ state: 'nothing', why: 'The task changed no tracked files' });
      // a fix after a failed ship may change nothing in git (a setting, a login): ship again
      if (t.ship?.state === 'fixing') queueShip(t); else if (t.ship) setShipState(t, { state: 'nothing' });
      return;
    }
    if (rootBusy(t.pid)) return setM({ state: 'waiting', why: 'Another task is working in the main folder' });
    let p = await predict(w);
    // other tasks merge while the session resolves, which can conflict again: go another round
    for (let i = 0; !p.clean; i++) {
      if (!here) return setM({ state: 'conflict', files: p.files, why: `Conflicts with ${w.base}, and the worktree folder is gone` });
      if (i === RESOLVE_TRIES) return setM({ state: 'conflict', files: p.files, why: `Still conflicts with ${w.base}` });
      setM({ state: 'resolving', files: p.files });
      if (!await resolve(t, w)) return;
      p = await predict(w);
    }
    const files = await changedFiles(w);
    const r = await mergeIntoBase(w, `Merge task: ${taskTitle(t)}`);
    if (!r.ok) return setM({ state: 'waiting', why: r.why, files: r.files });
    await dropWorktree(w, { deleteBranch: true });
    setM({ state: 'merged', sha: r.sha, files: files.slice(0, 50), into: w.base, many: files.length > 50 });
    syncSoon(t.pid, 1000); // pushed right away where git sync is on
    queueShip(t, { sha: r.sha, files: files.length > 50 ? null : files });
  } catch (e) {
    setM({ state: 'failed', why: e.message });
  } finally { merging.delete(t.id); }
}

// git merged the base into the task branch with conflicts: the task's session resolves them
async function resolve(t, w) {
  const setM = m => { w.merge = { ...m, at: Date.now() }; save(t); };
  const m = await mergeBaseIn(w);
  if (m.clean) return true;
  const prompt = `The board is merging your task branch ${w.branch} into ${w.base}. ${w.base} moved on while you worked (other work was merged), and git left conflicts in:
${m.files.map(f => '- ' + f).join('\n')}

Resolve every conflict so the result keeps both sides' intent: your task's change and the other change. Check that it still works (a build or a quick test if the project has one). Do not commit and do not abort the merge.
End with this JSON report as the very last thing: {"status": "done" | "failed", "summary": "what you kept from each side, 2 sentences at most"}`;
  const prov = taskProv(t), resume = onClaude(prov) && t.provider === prov && t.sid ? t.sid : null;
  try {
    const { text, cost, sid, total } = await runAgent({ want: taskModel(t), effort: t.effort, prov, tools: 'task', perm: t.mode === 'plan' ? 'ask' : t.mode, asker: askerOf(t), allow: t.allow, resume, persist: true, name: 'Merge: ' + taskTitle(t).slice(0, 50),
      budgetUsd: RUN_USD, cwd: w.cwd, prompt, timeoutMs: 30 * 60e3, onSpawn: p => procs.set(t.id, p),
      isDone: text => !!report(text).j, costBase: resume ? (t.sdkTotal?.sid === resume ? t.sdkTotal.v : t.cost) : 0 });
    t.cost += cost || 0; t.sid = sid || t.sid;
    if (total != null && sid) t.sdkTotal = { sid, v: total };
    const { j } = report(text);
    const left = unresolved(w, m.files);
    if (j?.status === 'failed' || left.length) {
      await abortMerge(w);
      setM({ state: 'conflict', files: left.length ? left : m.files, why: String(j?.summary || 'The session could not resolve the conflicts').slice(0, 400) });
      return false;
    }
    await finishMerge(w);
    return true;
  } catch (e) {
    await abortMerge(w).catch(() => {});
    setM({ state: 'conflict', files: m.files, why: 'Resolving stopped: ' + e.message });
    return false;
  } finally { procs.delete(t.id); }
}
function retryMerges(pid) {
  for (const t of tasks.values()) if ((!pid || t.pid === pid) && t.state === 'done' && t.wt && t.wt.merge?.state === 'waiting') integrate(t).finally(() => settled(t));
}
setInterval(() => retryMerges(null), 3 * 60e3).unref();

// ------------------------------------------------------------------ shipping
// Merged is not done: the user can't see the output, so a task is done when it is live and
// checked. After the merge the board runs the project's ship recipe (ship.mjs) in the main
// folder, one task per project at a time: check, ship, verify, a screenshot for the card.
// A failure goes back to the same session with the output, FIX_TRIES times; after that the
// task's merges are reverted (and shipped again, when anything went out) and it needs the user.
// The session can also answer that its change is already live (only the live check runs) or that
// shipping again is pointless now (the board stops). A cause outside the change never reverts it.
// When a later ship of the project goes live with the stuck task's commits, that closes it too.
// Shipping is opt-in per project ("Ship after merge", ship.mjs `on`): without it a merged task
// is done ('off'), nothing is detected and nothing is asked. Switched on, a project whose recipe
// the user has not confirmed yet ships nothing: the task waits ('unconfirmed') and the to-do
// asks once how that project goes live.
const FIX_TRIES = 2;
const SHIP_BUSY = new Set(['queued', 'checking', 'shipping', 'restarting', 'verifying']);
const shipChain = new Map(); // pid -> the ship running there (one at a time per project)
// checking, going out or being verified right now (not in line, and not just waiting for a restart)
const shipAtWork = t => SHIP_BUSY.has(t.ship?.state) && !['queued', 'restarting'].includes(t.ship.state);
// what a queued ship waits for
function shipAhead(t) {
  const a = [...tasks.values()].find(x => x !== t && x.pid === t.pid && (shipAtWork(x) || waitsRestart(x) && x.ship.now));
  return a ? { id: a.id, text: a.text.slice(0, 100), state: a.ship.state } : null;
}
const shipProcs = new Map(); // task id -> the command it runs
const ships = t => { const s = t.pid && shipInfo(t.pid); return !!(s && s.recipe && s.confirmed && s.on); };
function shipNote(t) {
  if (!ships(t)) return '';
  const r = shipInfo(t.pid).recipe, list = xs => xs.map(s => '`' + s.run + '`' + (s.when ? ` (when a changed file matches ${s.when})` : '')).join(', ');
  return `\n- When you finish, the board ships your work by itself: ${r.check.length ? `it runs the checks ${list(r.check)}, then ` : ''}${r.ship.length ? `the ship steps ${list(r.ship)}` : 'nothing goes out (this project only gets checked)'}${r.verify?.url ? `, then checks ${r.verify.url}` : ''}. So do not deploy, publish, push or restart anything yourself, and do not ask about it: the user approved this once for the project. Make sure the checks would pass (run the quick ones in your folder). If shipping fails, you get its output back to fix.`;
}
function setShipState(t, m) {
  t.ship = { tries: 0, shas: [], files: [], ...(t.ship || {}), ...m, at: Date.now() };
  save(t);
}

// a task finished and merged (sha, files: what the merge brought in; files null = too many to list)
function queueShip(t, { sha = null, files = null } = {}) {
  if (!t.pid) return; // a question across all projects changes nothing, so nothing ships
  const info = shipInfo(t.pid);
  // a new round (not a fix of the last one) starts its counts afresh
  const fresh = !t.ship || !['fixing', 'unconfirmed'].includes(t.ship.state);
  const prev = fresh ? { tries: 0, shas: [], files: [] } : t.ship;
  const shas = sha ? [...prev.shas, sha] : prev.shas;
  const all = prev.files === null || (sha && files === null) ? null : [...new Set([...(prev.files || []), ...(files || [])])];
  if (fresh) t.ship = null;
  if (!info.on) return setShipState(t, { state: 'off', shas, files: all, proof: null }); // the default: merged is done
  if (!info.recipe || !info.confirmed) {
    setShipState(t, { state: 'unconfirmed', shas, files: all, proof: null });
    if (!info.recipe && t.root) detect(t.pid, t.root).catch(() => {});
    return;
  }
  if (prev.next === 'hold') {
    setShipState(t, { shas, files: all, next: null });
    shipGaveUp(t, { held: true }).catch(e => { console.error('[board] ship:', e); setShipState(t, { state: 'failed', why: e.message }); });
    return;
  }
  setShipState(t, { state: 'queued', shas, files: all, why: null, log: null, proof: null, back: null, stopped: false, wait: 0, queued: Date.now() });
  lineUp(t.pid);
}
// One more turn in the project's line. Whoever is first when the turn comes takes it: a task the
// user said "Ship now" to, else the one that has waited longest.
function lineUp(pid) {
  const p = (shipChain.get(pid) || Promise.resolve()).then(async () => {
    if (shipNowWaits() || goingDown()) return; // about to restart: the line goes on after it (startup, below)
    const t = [...tasks.values()].filter(x => x.pid === pid && x.ship?.state === 'queued')
      .sort((a, b) => (a.ship.now || Infinity) - (b.ship.now || Infinity) || (a.ship.queued || 0) - (b.ship.queued || 0))[0];
    if (!t) return; // stopped or deleted meanwhile
    try { await shipTask(t); } catch (e) { console.error('[board] ship:', e); setShipState(t, { state: 'failed', why: e.message }); }
  }).finally(() => { if (shipChain.get(pid) === p) shipChain.delete(pid); });
  shipChain.set(pid, p);
}
// a restart that was called off: the turns skipped for it
const lineUpAll = () => { if (!shipNowWaits() && !goingDown()) for (const x of tasks.values()) if (x.ship?.state === 'queued') lineUp(x.pid); };

const shipTop = t => t.wt?.top || repoFiles(t.root)?.top || t.root;
async function shipTask(t) {
  const r = shipInfo(t.pid).recipe, top = shipTop(t), changed = t.ship.files;
  const already = t.ship.next === 'live';
  Object.assign(t.ship, { next: null, already });
  if (already) { // it went out with another release: look, don't ship
    setShipState(t, { sha: t.ship.shas.at(-1) || await headSha(top), started: Date.now(), stage: null, restarted: stepsFor(r.ship, changed).some(s => s.run === '@restart') });
    return verifyTask(t);
  }
  setShipState(t, { state: 'checking', sha: await headSha(top), started: Date.now(), restarted: false, stage: null, step: null });
  const steps = async (list, stage) => {
    for (const s of stepsFor(list, changed)) {
      if (s.run === '@restart') {
        if (devWatch()) continue; // npm run dev restarts the server itself when its files change
        setShipState(t, { state: 'restarting', step: s.run, restarted: true, why: null });
        askForRestart(t); // the server comes back and goes on with verify (startup, below)
        return 'restart';
      }
      setShipState(t, { step: s.run });
      const x = await runCmd(s.run, top, { onSpawn: p => shipProcs.set(t.id, p) });
      shipProcs.delete(t.id);
      if (t.ship.stopped) return 'stopped';
      if (!x.ok) { await shipFailed(t, stage, s.run, x.out || `exited with code ${x.code}`); return 'failed'; }
    }
    return 'ok';
  };
  const stopped = () => setShipState(t, { state: 'stopped', step: null, why: 'Stopped by you' });
  let k = await steps(r.check, 'check');
  if (k === 'stopped') return stopped();
  if (k !== 'ok') return;
  setShipState(t, { state: 'shipping', step: null });
  k = await steps(r.ship, 'ship');
  if (k === 'stopped') return stopped();
  if (k !== 'ok') return;
  return verifyTask(t);
}

// work a restart of this server would cut off (restart.mjs asks before it does)
export const cutByRestart = () => [...tasks.values()].filter(x => x.state === 'running' || merging.has(x.id) || shipAtWork(x)).length;

// Restarting this server for a ship cuts the running sessions off, so it waits for them. The line
// goes on meanwhile: the ships behind it run their own checks and steps, and one restart takes them
// all live. "Ship now" (ship.now) stops waiting for sessions: they are paused, and go on by
// themselves after the restart. A merge or a ship's command is never cut: those take minutes.
const restartWait = new Set(); // ids of the tasks whose ship waits for the restart
// (a follow-up sent meanwhile starts a new ship of its own; the restart is still owed for the old one)
const waitsRestart = t => restartWait.has(t.id) && t.ship?.state === 'restarting';
const shipNowWaits = () => [...restartWait].some(id => { const t = tasks.get(id); return t && waitsRestart(t) && t.ship.now; });
let restartLoop = null, wakeRestart = () => {}, downAt = 0;
const goingDown = () => Date.now() - downAt < 5e3;
function askForRestart(t) {
  restartWait.add(t.id);
  if (restartLoop) return wakeRestart();
  restartLoop = quietThenRestart().catch(e => {
    console.error('[board] restart:', e);
    for (const id of restartWait) if (tasks.has(id) && waitsRestart(tasks.get(id))) setShipState(tasks.get(id), { state: 'failed', stage: 'ship', wait: 0, why: e.message });
  }).finally(() => { restartLoop = null; restartWait.clear(); lineUpAll(); });
}
async function quietThenRestart() {
  while (restartWait.size) {
    const all = [...tasks.values()], now = shipNowWaits();
    const sessions = now ? 0 : all.filter(x => x.state === 'running').length;
    const short = all.filter(x => merging.has(x.id) || shipAtWork(x) || !now && x.ship?.state === 'queued').length;
    if (!sessions && !short) {
      downAt = Date.now();
      pauseRunning();
      restartSelf();
      return;
    }
    const why = sessions ? `Waits for ${sessions} running task${sessions > 1 ? 's' : ''} before restarting Code Tycoon` : 'Waits for another merge or ship to finish before restarting Code Tycoon';
    for (const id of restartWait) { const t = tasks.get(id); if (t && waitsRestart(t) && (t.ship.why !== why || t.ship.wait !== sessions)) setShipState(t, { why, wait: sessions }); }
    await new Promise(r => { const timer = setTimeout(r, 3e3); wakeRestart = () => { clearTimeout(timer); r(); }; });
  }
}
// the sessions a "Ship now" cuts off: stopped here, resumed at startup
function pauseRunning() {
  for (const t of tasks.values()) {
    if (t.state !== 'running') continue;
    t.resumeAfterRestart = true;
    save(t, false);
    const p = procs.get(t.id);
    if (p) { p.stopped = true; p.kill(); }
  }
}
function resumePaused() {
  for (const t of tasks.values()) {
    if (!t.resumeAfterRestart) continue;
    delete t.resumeAfterRestart;
    save(t, false);
    if (t.state !== 'stopped') continue; // it finished after all, or the user was faster
    if (t.runs.length) t.asks.push({ id: newId(), run: t.runs.length - 1, step: pickStep(t, true)?.n ?? null, kind: 'info', board: true, question: 'Paused for a restart', why: '', options: [], answeredAt: Date.now(),
      answer: 'Code Tycoon restarted to ship another task and cut your turn off. Go on where you stopped; a command that was running then did not finish.' });
    start(t.id);
  }
}

async function verifyTask(t) {
  const r = shipInfo(t.pid).recipe;
  setShipState(t, { state: 'verifying', step: r.verify?.url || null, why: null, wait: 0, now: null });
  // already live with another release: the page may show that one's commit, not this task's
  const how = t.ship.already && r.verify?.expect === 'sha' ? { ...r.verify, expect: 'ok' } : r.verify;
  const v = await verifyLive(how, { sha: t.ship.sha, since: t.ship.started, restarted: t.ship.restarted });
  if (t.ship.stopped) return setShipState(t, { state: 'stopped', step: null, why: 'Stopped by you' });
  if (!v.ok) return shipFailed(t, 'verify', r.verify?.url || 'the live check', v.why);
  const url = r.live || r.verify?.url || null;
  const shot = r.screenshot && url ? await screenshot(url, t.id) : null;
  setShipState(t, { state: 'live', step: null, why: null, log: null, tries: 0, proof: { why: t.ship.already ? `its session found it already live; ${v.why}` : v.why, url, sha: t.ship.sha, shot: !!shot, checked: !!r.verify, at: Date.now() } });
  t.seen = false; // its one line, now with the proof, waits in the to-do
  save(t);
  if (!t.ship.already) await closeShippedWith(t, r, url);
}

// This ship took everything on the main branch live, so also the tasks whose own ship had failed
// and whose commits are in it: they are live, and their "What now?" is answered.
async function closeShippedWith(t, r, url) {
  const ran = new Set(stepsFor(r.ship, t.ship.files).map(s => s.run)), top = shipTop(t);
  for (const u of tasks.values()) {
    const s = u.ship;
    if (u === t || u.pid !== t.pid || !['failed', 'stopped'].includes(s?.state) || !['done', 'needs-you'].includes(u.state)) continue;
    if (!s.shas?.length || s.back?.ok || !stepsFor(r.ship, s.files).every(x => ran.has(x.run))) continue;
    let all = true;
    for (const sha of s.shas) if (!(await contains(t.ship.sha, sha, top))) { all = false; break; }
    if (!all) continue;
    for (const a of openAsks(u)) if (a.shipAsk) Object.assign(a, { answer: '(closed)', answeredAt: Date.now(), sent: true });
    if (u.state === 'needs-you' && !openAsks(u).length) u.state = 'done';
    setShipState(u, { state: 'live', step: null, why: null, log: null, tries: 0, back: null,
      proof: { why: `went out with a later task's release, commit ${t.ship.sha}`, url, sha: t.ship.sha, shot: false, checked: !!r.verify, at: Date.now() } });
    settled(u);
  }
}

// a step failed: back to the session with the output, or (after FIX_TRIES) undo and ask the user
async function shipFailed(t, stage, step, out) {
  const tries = (t.ship.tries || 0) + 1, log = String(out).slice(-3000);
  if (tries <= FIX_TRIES && t.runs.length) {
    setShipState(t, { state: 'fixing', stage, step, log, tries, why: `${stage} failed`, next: null, cause: null, finding: null });
    const note = `Shipping your work failed at the ${stage} step \`${step}\` (attempt ${tries} of ${FIX_TRIES}). Its output ends with:\n\`\`\`\n${log.slice(-2500)}\n\`\`\`\nFind the cause and fix it in the code (or, if it is outside the code, say exactly what the user must do in asks). The step ran in the main folder ${shipTop(t)}, which may hold other people's work in progress: if the failure comes from files your task did not change, do not edit them; leave an ask that says so.\n\n${SHIP_REPORT}`;
    const r = addFollowUp(t, 'Fix: shipping failed at ' + stage, note);
    if (!r.error) return;
  }
  setShipState(t, { stage, step, log, tries });
  return shipGaveUp(t);
}

// what the session adds to its report after a failed ship
const SHIP_REPORT = `When you finish, the board runs every check and ship step again, on the live servers, unless you say otherwise. Add two fields to the JSON report:
"cause": "change" (something this task changed) or "outside" (a slow or busy server, another release, someone else's code, the network). The board takes your change back out of the main branch when shipping keeps failing, but not when the cause is outside it.
"ship": "again" (you fixed it, or the outside cause has passed), "live" (you checked that your change is already live, for example with another task's release, and nothing since needs to go out: the board only checks the live address), or "hold" (shipping again now would fail the same way: the board stops and shows the user your summary, so say there what is wrong and what it needs).`;

// Give up: take the task's change out of the main branch (and ship that, if anything went out),
// unless the cause is outside the change; then ask the user. held: the session said to stop.
async function shipGaveUp(t, { held = false } = {}) {
  const { stage, step, tries } = t.ship, log = t.ship.log || '';
  let back = null;
  if (t.ship.shas.length && t.ship.cause === 'outside') back = { ok: false, kept: true, why: 'the cause is outside the change' };
  else if (t.wt && t.ship.shas.length) {
    const top = shipTop(t);
    const rv = await revertMerges(top, t.ship.shas);
    back = rv.ok ? { ok: true, sha: rv.sha } : { ok: false, why: rv.why };
    if (rv.ok && stage !== 'check') {
      const r = shipInfo(t.pid).recipe;
      for (const s of stepsFor(r.ship, t.ship.files)) {
        if (s.run === '@restart') { if (!devWatch()) { setTimeout(restartSelf, 2000); } continue; }
        const x = await runCmd(s.run, top);
        if (!x.ok) { back.reship = `\`${s.run}\` failed too`; break; }
      }
    }
  }
  setShipState(t, { state: 'failed', why: `${stage} failed`, back });
  const undo = back?.ok ? ` Your change was taken back out of the main branch (revert ${back.sha}${stage !== 'check' ? ', and the previous version shipped again' : ''}); \`git revert ${back.sha}\` brings it back.`
    : back ? ` Your change is still in the main branch${back.kept ? '' : ` (git could not undo it: ${back.why}; this says nothing about the live site)`}. If you leave it, it goes out with this project's next release.` : '';
  const found = t.ship.finding ? ` What the session found: ${t.ship.finding.replace(/([^.!?…])$/, '$1.')}` : '';
  t.asks.push({ id: newId(), run: t.runs.length - 1, step: null, kind: 'decision', shipAsk: true,
    question: `Shipping failed ${tries > 1 ? tries + ' times ' : ''}at the ${stage} step \`${step}\`${held ? ', and trying again now would fail the same way' : ''}.${found}${undo} What now?`,
    why: failLines(log),
    options: ['Try again', 'Leave it'], answer: null });
  t.state = 'needs-you';
  save(t);
}

// one more run of the same session, with a note from the board (a step of its own in a plan)
function addFollowUp(t, title, note) {
  if (t.state === 'running') return { error: 'busy' };
  let step = null;
  if (t.steps.length) {
    step = t.steps.length + 1;
    t.steps.push({ n: step, title: title.slice(0, 160), after: [], state: 'todo', summary: null, cost: 0, runs: [] });
  }
  t.asks.push({ id: newId(), run: t.runs.length - 1, step, kind: 'info', board: true, question: title, why: '', options: [], answer: note, answeredAt: Date.now() });
  t.state = 'ready';
  return start(t.id);
}

// The user's answer to "Shipping failed. What now?" other than leaving it. A plain "Try again"
// ships again as it is, without a session; words of their own, or a change that was taken out of
// the main branch and has to come back first, go to the session.
function retryShip(t, v) {
  const s = t.ship, undone = s?.back?.ok ? s.back.sha : null;
  if (!undone && /^try again[.!]?$/i.test(v)) return shipNow(t.id);
  Object.assign(s, { state: 'fixing', tries: 0, next: null, cause: null, finding: null, back: null, shas: undone ? [] : s.shas });
  return addFollowUp(t, 'Ship again', `Shipping your work had failed at the ${s.stage} step \`${s.step}\`, and the user now says: ${v}\n${undone ? `The board had taken your change back out of the main branch with the commit ${undone}. Bring it back in your worktree with \`git revert --no-commit ${undone}\` (the board commits it), with whatever fix it needs.\n` : ''}\n${SHIP_REPORT}`);
}

// ship a finished task again by hand (after fixing something outside the code, or confirming the recipe)
export function shipNow(id) {
  const t = get(id);
  if (!t) return { error: 'unknown task' };
  if (t.state === 'running') return { error: 'busy' };
  // it waits (in line, or for the running tasks before a restart): "Ship now" ends the wait
  if (t.ship?.state === 'queued' || waitsRestart(t)) {
    setShipState(t, { now: t.ship.now || Date.now() });
    wakeRestart();
    return { task: view(t) };
  }
  if (SHIP_BUSY.has(t.ship?.state)) return { error: 'shipping already' };
  if (t.wt && !MERGED.has(t.wt.merge?.state)) return { error: 'merge it first' };
  for (const a of openAsks(t)) if (a.shipAsk) Object.assign(a, { answer: '(closed)', answeredAt: Date.now(), sent: true });
  if (t.state === 'needs-you' && !openAsks(t).length) t.state = 'done';
  if (t.state !== 'done') return { error: 'the task is not done yet' };
  if (t.ship?.back?.ok) { const r = retryShip(t, 'Try again'); return r.error ? r : { task: view(t) }; } // its change is out of main: shipping main would not ship it
  if (t.ship) Object.assign(t.ship, { state: 'unconfirmed', tries: 0, next: null, cause: null, finding: null, now: null }); // keeps its merges and files
  queueShip(t);
  return { task: view(t) };
}

// the ship recipe of a project: read, edit/confirm, work out again
export function getShip(pid) { return shipInfo(pid); }
export function putShip(pid, b) {
  const p = profiles().find(x => x.id === pid);
  if (!p) return { error: 'unknown project' };
  const info = setShip(pid, b);
  // switched on with no recipe yet: work one out now, for the user to confirm
  if (info.on && !info.recipe && !info.detecting) detect(pid, p.root).catch(() => {});
  return shipInfo(pid);
}
export function detectShip(pid) {
  const p = profiles().find(x => x.id === pid);
  if (!p) return { error: 'unknown project' };
  detect(pid, p.root, { force: true }).catch(() => {});
  return shipInfo(pid);
}
onShip((pid, info) => {
  for (const l of listeners) l({ type: 'ship', pid, info });
  // confirmed: the tasks that waited for it ship now; switched off: they are done as they are
  for (const t of tasks.values()) {
    if (t.pid !== pid || t.ship?.state !== 'unconfirmed' || t.state !== 'done') continue;
    if (!info.on) setShipState(t, { state: 'off' });
    else if (info.confirmed && info.recipe) queueShip(t);
  }
});
// tasks that waited for a recipe before shipping became opt-in: in a project not switched on they are done
setImmediate(() => {
  for (const t of tasks.values()) if (t.pid && t.state === 'done' && t.ship?.state === 'unconfirmed' && !shipInfo(t.pid).on) setShipState(t, { state: 'off' });
});

// the task this one waits for (it needs that one's result), while it is not done and merged
function blockedBy(t) {
  const d = t.after && tasks.get(t.after);
  return d && (d.state !== 'done' || (d.wt && !MERGED.has(d.wt.merge?.state))) ? d : null;
}
// a task works in a worktree when its project is a git repo; one that already ran in the
// main folder stays there
const TREES = process.env.CODETYCOON_TASK_WORKTREE !== '0';
function treeFor(t) {
  if (t.tree != null) return t.tree;
  if (t.runs.length) return false;
  return TREES && !!t.root && !!repoFiles(t.root);
}
// a run in the main folder (no worktree): one per project at a time
// (a task without a project runs in a scratch folder: any number side by side)
const rootBusy = pid => !!pid && [...tasks.values()].some(x => x.pid === pid && x.state === 'running' && !x.tree);
function next(pid) {
  if (goingDown()) return; // they start after the restart
  let free = !rootBusy(pid);
  const qs = [...tasks.values()].filter(x => x.pid === pid && x.state === 'queued' && !blockedBy(x)).sort((a, b) => a.created - b.created);
  for (const q of qs) {
    if (treeFor(q)) run(q);
    else if (free) { run(q); free = !pid; }
  }
}
// a task finished: whatever waited for it may start now
function settled(t) {
  for (const pid of new Set([...tasks.values()].filter(x => x.after === t.id && x.state === 'queued').map(x => x.pid))) next(pid);
}

// ------------------------------------------------------------------ actions
const get = id => tasks.get(id);
// group: the split it came from ({ id, i, n, source }); after: a task that must be done first
function blank() {
  return { id: newId(), text: '', created: Date.now(), updated: Date.now(), pid: null, project: null, root: null, route: null,
    mode: 'full', autoRun: false, state: 'routing', runs: [], sid: null, provider: null,
    cost: 0, asks: [], allow: [], summary: null, error: null, group: null, after: null, noSplit: false, steps: [], fan: null, model: null, effort: null, answer: null, across: false };
}
// the model picked for the task, else the one the project's sessions use now
const taskModel = t => t.model && isPickable(t.model) ? t.model : projectModel(t.pid);
// the CLI it runs on: the picked model's maker (Anthropic → Claude Code, OpenAI → Codex), else the default
const taskProv = t => t.model && isPickable(t.model) ? providerOf(t.model) : provider();

// the level the run really gets: the picked one, lowered to what its model takes (null = the CLI's own)
const taskEffort = t => { const prov = taskProv(t); return effortFor(t.effort, modelFor(taskModel(t), prov), prov); };

// id: picked by the page, which already shows the task under it (web/src/sending.ts)
// scope 'analytics': written on the Analytics page; unit: how that page shows amounts
// The same prompt sent twice: from a page reloaded while the first one was on its way, another
// device or an old page, so under another id. Same words for the same place, sent minutes ago and
// not finished yet, is the task already here; a finished one can be given again on purpose.
const TWICE_MS = 10 * 60e3, OVER = new Set(['done', 'failed', 'stopped']);
function sentAlready({ text, pid, autoRun, scope, from }) {
  return [...tasks.values()].find(t => (t.group?.source ?? t.text) === text && !t.group?.i && (t.from?.sid || null) === (from?.sid || null)
    && !OVER.has(t.state) && Date.now() - t.created < TWICE_MS && !!t.autoRun === !!autoRun
    && !!t.analytics === (scope === 'analytics')
    // a project picked by hand is the same place only when the first one went there; no pick = wherever it went
    && (scope === 'analytics' || !pid || (pid === '*' ? t.across : t.pid === pid)));
}

// from: { task, sid, title }, the finished task this one goes on from (only handoff.mjs gives it: createFrom)
export const createFrom = (from, o) => make({ ...o, from });
export const create = ({ from, ...o } = {}) => make(o);
function make({ id, text, pid, mode, autoRun, model, effort, scope, unit, from = null }) {
  text = String(text || '').trim();
  if (!text) return { error: 'write a task first' };
  if (text.length > 8000) return { error: 'task is too long (8000 characters at most)' };
  // the page sends again when the answer got lost on the way (sending.ts): still the one task
  const sent = tasks.get(id);
  if (sent && sent.text === text) return { task: view(sent) };
  const twin = sentAlready({ text, pid, autoRun, scope, from });
  if (twin) return { task: view(twin) };
  // tasks bypass permissions unless the user picks "ask me"
  const t = { ...blank(), text, mode: toMode(mode), autoRun: !!autoRun, model: isPickable(model) ? model : null, effort: isEffort(effort) ? effort : null, ...(from ? { from } : null) };
  if (/^[0-9a-f]{10}$/.test(id || '') && !tasks.has(id)) t.id = id;
  tasks.set(t.id, t);
  if (scope === 'analytics') {
    setAnalytics(t, unit);
    save(t);
    if (t.autoRun) start(t.id);
    return { task: view(t) };
  }
  const p = pid && pid !== '*' && profiles().find(x => x.id === pid);
  if (pid && pid !== '*' && !p) { tasks.delete(t.id); return { error: 'unknown project' }; }
  if (pid === '*') {
    setAcross(t, { how: 'you', why: 'Picked by you', conf: 1, picks: [] });
    save(t);
    if (t.autoRun) start(t.id);
  } else if (p) {
    setProject(t, p, { how: 'you', why: 'Picked by you', conf: 1, picks: [] });
    save(t);
    if (t.autoRun) start(t.id);
  } else route(t);
  return { task: view(t) };
}

export function setRoute(id, pid) {
  const t = get(id);
  if (!t) return { error: 'unknown task' };
  if (t.state === 'running') return { error: 'busy' };
  if (t.runs.length) return { error: 'this task already ran in ' + t.project };
  if (pid === '*') {
    setAcross(t, { ...(t.route || {}), how: 'you', why: 'Picked by you', conf: 1 });
    save(t);
    return t.autoRun ? start(id) : { task: view(t) };
  }
  const p = profiles().find(x => x.id === pid);
  if (!p) return { error: 'unknown project' };
  setProject(t, p, { ...(t.route || {}), how: 'you', why: 'Picked by you', conf: 1 });
  save(t);
  if (t.autoRun) return start(id);
  return { task: view(t) };
}

// a fan-out: the same task in every project the user ticked, one task per project, all
// started at once (each in a worktree of its own, so nothing waits but non-git folders)
export function fanOut(id, pids, go = true) {
  const t = get(id);
  if (!t) return { error: 'unknown task' };
  if (t.state !== 'targets') return { error: 'this task is not waiting for its projects' };
  const ps = profiles();
  const targets = [...new Set(Array.isArray(pids) ? pids : [])].map(pid => ps.find(p => p.id === pid)).filter(Boolean);
  if (!targets.length) return { error: 'pick at least one project' };
  const route = { how: 'you', why: 'Picked by you', conf: 1, picks: [] };
  if (targets.length === 1) {
    setProject(t, targets[0], route);
    t.fan = null;
    save(t);
    return go ? start(id) : { task: view(t) };
  }
  const group = { id: t.id, n: targets.length, source: t.group?.source || t.text, fan: true, names: targets.map(p => p.name) };
  const all = targets.map((p, i) => {
    const u = i === 0 ? t : { ...blank(), text: t.text, mode: t.mode, model: t.model, effort: t.effort, autoRun: t.autoRun, created: t.created + i };
    Object.assign(u, { group: { ...group, i }, after: null, fan: null });
    setProject(u, p, route);
    tasks.set(u.id, u);
    return u;
  });
  for (const u of all) save(u);
  if (go) for (const u of all) start(u.id);
  return { task: view(t) };
}

export function start(id) {
  const t = get(id);
  if (!t) return { error: 'unknown task' };
  if (t.state === 'running' || t.state === 'queued') return { task: view(t) };
  if (!(t.pid || t.across) || !t.root) return { error: 'pick a project first' };
  if (t.across) fs.mkdirSync(t.root, { recursive: true });
  if (!fs.existsSync(t.root)) return { error: 'folder not found: ' + t.root };
  const blocked = codexBlocked('task');
  if (blocked) return { error: blocked };
  if (blockedBy(t) || (!treeFor(t) && rootBusy(t.pid))) { t.state = 'queued'; save(t); return { task: view(t) }; }
  run(t);
  return { task: view(t) };
}

// all: the same answer goes to the open twins of this ask in the other projects of its fan-out
export function answer(id, askId, value, all = false) {
  const t = get(id);
  const a = t?.asks.find(x => x.id === askId);
  if (!a) return { error: 'unknown question' };
  if (a.answer != null) return { error: 'already answered' };
  const v = String(value ?? '').trim().slice(0, 4000);
  if (!v) return { error: 'empty answer' };
  const key = a.twin || a.id;
  const r = answerOne(t, a, v);
  if (all) for (const u of siblings(t)) for (const b of openAsks(u)) if ((b.twin || b.id) === key) answerOne(u, b, v);
  return r;
}
function answerOne(t, a, v) {
  Object.assign(a, { answer: v, answeredAt: Date.now() });
  grant(t, a);
  // shipping gave up and the user leaves it so: done, without another session
  if (a.shipAsk && /^leave/i.test(v)) {
    a.sent = true;
    if (t.state === 'needs-you' && !openAsks(t).length) t.state = 'done';
    save(t);
    return { task: view(t) };
  }
  if (a.shipAsk && t.state === 'needs-you' && !openAsks(t).length) {
    a.sent = true;
    const r = retryShip(t, v);
    if (r.error) save(t);
    return r.error ? r : { task: view(t) };
  }
  save(t);
  // the last answer sends them all back to the session; in a plan, the last answer a
  // step waits for sends that step back (other steps may still wait for the user)
  if (t.state === 'needs-you' && (t.steps.length ? pickStep(t) : !openAsks(t).length)) {
    const r = start(t.id);
    if (!r.error) return r;
    // nothing is left to answer, so it can't stay under Needs you: say why it did not go on
    // (Continue starts it, with the answer)
    Object.assign(t, { state: 'failed', error: 'Your answer is saved, but the session could not go on: ' + r.error });
    save(t);
  }
  return { task: view(t) };
}

// A prompt written on the page of a task's session (handoff.mjs) is the task's next turn, not a
// run beside it: otherwise the task kept saying "Needs you" while its session worked. What it had
// asked is closed, and the session is told so. null: no task's current session.
// fresh: it can also go on in a new session, as a task of its own. Only once its work is in the main
// folder: a new one starts from there and would not have it.
export function taskTurn(sid) {
  const t = taskWith(sid);
  return t && t.sid === sid && !t.across ? { id: t.id, mode: t.mode, pid: t.pid, text: t.text, model: t.model, effort: t.effort,
    fresh: t.state === 'done' && !!t.pid && (!t.wt?.merge || MERGED.has(t.wt.merge.state)) } : null;
}
// the tasks that went on from this session in a fresh one
export const tasksFrom = sid => [...tasks.values()].filter(t => t.from?.sid === sid).map(t => ({ task: t.id, sid: null, title: t.text.replace(/\s+/g, ' ').slice(0, 140), at: t.created }));
// what a session's task came from, for its page
export const taskFrom = sid => { const f = taskWith(sid)?.from; return f ? { task: f.task, sid: f.sid, title: f.title } : null; };
export function tellTask(id, text, mode = null) {
  const t = get(id);
  if (!t) return { error: 'unknown task' };
  text = String(text || '').trim().slice(0, 8000);
  if (!text) return { error: 'write the prompt first' };
  if (mode && toMode(mode) !== t.mode) setMode(id, mode);
  if (t.state === 'running') return procs.get(id)?.send ? say(id, text) : { error: 'busy' };
  if (!['done', 'failed', 'stopped', 'needs-you'].includes(t.state)) return { error: 'the task has not started yet' };
  const open = openAsks(t);
  if (open.length === 1 && open[0].shipAsk) return answerOne(t, open[0], text);
  const had = t.asks.length;
  for (const a of open) Object.assign(a, { answer: '(closed)', answeredAt: Date.now() });
  if (open.length) t.asks.push({ id: newId(), run: t.runs.length - 1, step: null, kind: 'info', board: true, question: 'Questions left open', why: '', options: [], answeredAt: Date.now(),
    answer: `The user wrote the message below instead of answering these one by one. Ask again only what you still need:\n${open.map(a => '  * ' + a.question).join('\n')}` });
  const r = again(id, text);
  if (r.error) { t.asks.length = had; for (const a of open) Object.assign(a, { answer: null, answeredAt: undefined }); save(t); }
  return r;
}

// run again after a failure or a stop (resumes the session), or once more after "done"
// (in a plan, a follow-up after "done" is one more step)
export function again(id, note) {
  const t = get(id);
  if (!t) return { error: 'unknown task' };
  if (t.state === 'running') return { error: 'busy' };
  note = String(note || '').trim().slice(0, 8000);
  if (t.steps.length && t.state === 'done') {
    if (!note) return { error: 'write the follow-up first' };
    const n = t.steps.length + 1;
    t.steps.push({ n, title: 'Follow-up: ' + note.replace(/\s+/g, ' ').slice(0, 160), after: [], state: 'todo', summary: null, cost: 0, runs: [] });
    t.asks.push({ id: newId(), run: t.runs.length - 1, step: n, kind: 'info', question: 'A follow-up from the user', why: '', options: [], answer: note, answeredAt: Date.now() });
    return start(id);
  }
  if (t.steps.length ? !pickStep(t, true) : openAsks(t).length) return { error: 'answer the open questions first' };
  if (note) t.asks.push({ id: newId(), run: t.runs.length - 1, step: pickStep(t, true)?.n ?? null, kind: 'info', question: 'Anything else?', why: '', options: [], answer: note, answeredAt: Date.now() });
  return start(id);
}

export function stop(id) {
  const t = get(id);
  if (t?.state === 'queued') { t.state = 'ready'; save(t); return { task: view(t) }; }
  // shipping: stop the command it runs (or the wait before it)
  if (t && SHIP_BUSY.has(t.ship?.state) && !procs.get(id)) {
    if (t.ship.state === 'queued') return setShipState(t, { state: 'stopped', why: 'Stopped by you' }), { task: view(t) };
    if (waitsRestart(t)) { restartWait.delete(id); setShipState(t, { state: 'stopped', step: null, wait: 0, now: null, why: 'Stopped by you' }); wakeRestart(); lineUpAll(); return { task: view(t) }; }
    t.ship.stopped = true;
    const sp = shipProcs.get(id);
    if (sp) killTree(sp);
    return { ok: true };
  }
  const p = procs.get(id);
  if (!p && (planning.delete(id) || making.has(id))) { t.state = 'stopped'; save(t); next(t.pid); return { task: view(t) }; } // still planning, or making its worktree
  if (!p) return { error: 'not running' };
  p.stopped = true; p.kill();
  return { ok: true };
}

export function setMode(id, mode) {
  const t = get(id);
  if (!t) return { error: 'unknown task' };
  t.mode = toMode(mode);
  save(t);
  procs.get(id)?.setMode?.(t.mode); // an Agent SDK run switches at once
  return { task: view(t) };
}

// another model or effort level for a task, from its next run on (like /model and /effort in a
// session). A model from another maker starts a new session there with the task's history.
export function setModel(id, { model, effort }) {
  const t = get(id);
  if (!t) return { error: 'unknown task' };
  if (model && !isPickable(model)) return { error: 'that model is not available here' };
  if (effort && !isEffort(effort)) return { error: 'unknown effort level' };
  t.model = model || null;
  t.effort = effort || null;
  save(t);
  return { task: view(t) };
}

// a message into the running session (Agent SDK runs only): it reads it at its next step;
// kept with the task's answers so a later run's history has it too
export function say(id, text) {
  const t = get(id);
  if (!t) return { error: 'unknown task' };
  text = String(text || '').trim().slice(0, 4000);
  if (!text) return { error: 'empty message' };
  const p = procs.get(id);
  if (t.state !== 'running' || !p?.send) return { error: 'only a running task started with the Agent SDK takes messages' };
  if (!p.send(text)) return { error: 'the run is finishing' };
  t.asks.push({ id: newId(), run: t.runs.length - 1, step: t.runs.at(-1)?.step ?? null, kind: 'info', question: 'Sent while it ran', why: '', options: [], answer: text, answeredAt: Date.now(), sent: true });
  save(t);
  return { task: view(t) };
}

// Live permission requests (perms.mjs): the running task a request comes from, matched on
// its session id or on the folder its run works in (the task's worktree, the across folder)
// (not norm(): it folds a worktree into its project, which would match every task of the project)
const plain = p => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const under = (cwd, dir) => { const c = plain(cwd), d = plain(dir); return !!d && (c === d || c.startsWith(d + '/')); };
// The running task an open session belongs to, or null. Codex and Gemini tell a run's session id
// only when it ends, so there a first run is matched by its worktree folder; a task without one
// (not a git repo) shares its folder with the user's own sessions and is matched by id only.
export function taskOfSession(sid, cwd = null) {
  const live = [...tasks.values()].filter(t => t.state === 'running' && t.runs.length);
  if (!live.length) return null;
  const own = live.find(t => t.sid === sid || t.runs.at(-1).sid === sid) || (cwd && live.find(t => t.wt && under(cwd, t.wt.cwd)));
  if (own) return own.id;
  // no hook told its folder: the transcript's folder name does (sessions.cwd holds the project's)
  const slug = db.prepare('SELECT slug FROM transcripts WHERE session_id=? AND agent_id IS NULL').get(sid)?.slug?.toLowerCase();
  return (slug && live.find(t => t.wt && slug === plain(t.wt.cwd).replace(/[^a-z0-9]/g, '-')))?.id || null;
}
// the folders a task works in, the likeliest first: its worktree (gone once merged), its project (gitstatus.mjs)
export const taskFolders = id => { const t = tasks.get(id); return t ? [t.wt?.cwd, t.root].filter(Boolean) : null; };
// the task whose worktree a folder is, for the list of worktrees
export function taskOfFolder(dir) {
  const id = /[\\/]task-([\w-]+)$/.exec(dir)?.[1], t = id && tasks.get(id);
  return t ? { task: t.id, title: t.text.replace(/\s+/g, ' ').slice(0, 120) } : null;
}
export const foldersOfSession = sid => { const t = taskWith(sid); return t ? taskFolders(t.id) : null; };
// A session of a board task, as conversation.mjs describes one, or null. The newest task wins.
const taskWith = sid => sid ? [...tasks.values()].reverse().find(x => x.sid === sid || x.runs.some(r => r.sid === sid)) : null;
// an open session as the lists show it: one the board runs is known by its task's own words, its
// first prompt opens with the board's instructions
export const asListed = s => { const t = taskWith(s.id), words = t?.text.replace(/\s+/g, ' ').trim().slice(0, 120); return words ? { ...s, title: words, prompt: words } : s; };
export const sessionRuns = sid => { const t = taskWith(sid); return !!t && t.state === 'running' && t.runs.at(-1)?.sid === sid; };
export function taskSession(sid) {
  const t = taskWith(sid);
  if (!t) return null;
  const runs = t.runs.filter(r => r.sid === sid), last = runs.at(-1);
  return { id: sid, pid: t.pid, project: t.project, title: t.text.replace(/\s+/g, ' ').slice(0, 80), cwd: t.wt?.cwd || t.root || null, branch: t.wt?.branch || null,
    model: last?.model || null, entrypoint: null, first: runs[0]?.started || t.created, last: last?.ended || last?.started || t.updated, source: 'transcript' };
}
// what its report says in words: it may name a document the conversation leaves out with the report
export const taskSaid = sid => { const t = taskWith(sid); return t ? [t.summary, t.answer].filter(Boolean).join(' ') : ''; };
// The page of a run's session that has no transcript yet (it just started, or failed before it
// wrote one): the task's words, never "not found"
export function pendingTask(sid) {
  const session = taskSession(sid);
  if (!session) return null;
  const t = taskWith(sid), on = sessionRuns(sid), run = t.runs.findLast(r => r.sid === sid);
  return { session: { ...session, unindexed: true }, total: on ? 1 : 2, ver: 'pending-task:' + on, state: on ? 'working' : null,
    messages: [{ k: 'user', ts: session.first, text: t.text }, ...(on ? [] : [{ k: 'note', ts: session.last, text: run?.error ? 'No transcript of this session. The run ended with: ' + run.error : 'The transcript of this session is no longer on this machine' }])] };
}
// root: the main folder, when the run works in a worktree of it
export function runningTaskFor({ id, sid, cwd }) {
  const live = [...tasks.values()].filter(t => procs.has(t.id));
  const t = id ? live.find(x => x.id === id) : live.find(x => sid && x.sid === sid) || live.find(x => under(cwd, x.wt ? x.wt.cwd : x.root));
  return t ? { id: t.id, pid: t.pid, project: t.project, title: t.text.replace(/\s+/g, ' ').slice(0, 140), mode: t.mode, root: t.wt ? t.root : null } : null;
}
// what an answer given live changes for the task and its later runs: a new mode, rules to keep,
// or what was refused (so the run's report doesn't ask for it again)
export function grantLive(id, { mode = null, rules = [], refused = [] }) {
  const t = get(id);
  if (!t) return;
  if (mode) { t.mode = toMode(mode); if (t.mode === 'full') procs.get(id)?.setMode?.('full'); }
  if (rules.length) t.allow = [...new Set([...t.allow, ...rules])];
  if (refused.length) t.liveDenied = [...new Set([...(t.liveDenied || []), ...refused])];
  save(t);
}

export function close(id) {
  const t = get(id);
  if (!t) return { error: 'unknown task' };
  if (t.state === 'running') return { error: 'stop it first' };
  for (const a of openAsks(t)) Object.assign(a, { answer: '(closed)', answeredAt: Date.now() });
  Object.assign(t, { state: 'done', seen: true }); // the user has just dealt with it
  save(t);
  if (t.wt) integrate(t).finally(() => settled(t));
  else settled(t);
  return { task: view(t) };
}

// merge a finished task's branch now (after a wait or a conflict the user sorted out)
export function mergeNow(id) {
  const t = get(id);
  if (!t) return { error: 'unknown task' };
  if (!t.wt) return { error: 'this task has no branch of its own' };
  if (t.state !== 'done') return { error: 'the task is not done yet' };
  if (MERGED.has(t.wt.merge?.state)) return { error: 'already merged' };
  if (merging.has(id)) return { error: 'merging already' };
  t.wt.merge = { ...t.wt.merge, state: 'waiting' };
  integrate(t).finally(() => settled(t));
  return { task: view(t) };
}

// undo a split: the pieces go, the first one takes the original text and is routed as one task
export function join(id) {
  const t = get(id);
  if (!t?.group) return { error: 'not part of a split' };
  if (t.group.fan) return { error: 'this task runs in several projects; delete the ones you don\'t want instead' };
  const all = [...tasks.values()].filter(x => x.group?.id === t.group.id);
  if (all.some(x => x.runs.length || x.state === 'running')) return { error: 'some of these tasks already ran, so they stay separate' };
  const first = all.find(x => x.group.i === 0) || t;
  for (const x of all) if (x !== first) remove(x.id);
  Object.assign(first, { text: first.group.source, group: null, after: null, noSplit: true, pid: null, project: null, root: null, route: null });
  route(first);
  return { task: view(first) };
}

// Only a task that never ran can go: once it has a session it is history, which the app keeps
// (the user, 2026-12-16). The page's rule is canDelete() in taskstate.ts.
export function remove(id) {
  const t = get(id);
  if (!t) return { error: 'unknown task' };
  if (t.runs.length || t.sid) return { error: 'this task has a session, and sessions are kept' };
  if (t.state === 'running' || merging.has(id) || SHIP_BUSY.has(t.ship?.state)) return { error: 'stop it first' };
  // its worktree folder goes; an unmerged branch stays, so the work can still be found
  if (t.wt && fs.existsSync(t.wt.dir)) { const wt = t.wt; commitAll(wt, `${taskTitle(t)} (task deleted from the board)`).catch(() => {}).then(() => dropWorktree(wt)).catch(e => console.warn('[board] drop worktree:', e.message)); }
  tasks.delete(id);
  db.prepare('DELETE FROM board WHERE id=?').run(id);
  for (const l of listeners) l({ type: 'board-removed', id });
  // whatever waited for it waits no more
  const waiting = [...tasks.values()].filter(x => x.after === id);
  for (const x of waiting) { x.after = null; save(x); }
  for (const pid of new Set(waiting.filter(x => x.state === 'queued').map(x => x.pid))) next(pid);
  return { ok: true };
}

export function boardAction(id, action, b = {}) {
  switch (action) {
    case 'route': return setRoute(id, String(b.pid || ''));
    case 'fan': return fanOut(id, b.pids, b.run !== false);
    case 'run': {
      // force: start without waiting for the task it depends on
      const t = get(id);
      if (t && b.force && t.after) { t.after = null; if (t.state === 'queued') { t.state = 'ready'; save(t, false); } }
      return start(id);
    }
    case 'again': return again(id, b.note);
    case 'answer': return answer(id, String(b.ask || ''), b.answer, !!b.all);
    case 'stop': return stop(id);
    case 'mode': return setMode(id, b.mode);
    case 'model': return setModel(id, b);
    case 'say': return say(id, b.text);
    case 'close': return close(id);
    case 'merge': return mergeNow(id);
    case 'ship': return shipNow(id);
    case 'join': return join(id);
    case 'seen': { const t = get(id); if (!t) return { error: 'unknown task' }; t.seen = true; store(t); for (const l of listeners) l({ type: 'board', task: view(t) }); return { task: view(t) }; }
    case 'delete': return remove(id);
    default: return { error: 'unknown action' };
  }
}

// ------------------------------------------------------------------ startup
for (const r of db.prepare('SELECT v FROM board ORDER BY created').all()) {
  try { const t = JSON.parse(r.v); tasks.set(t.id, t); } catch {}
}
refreshProjectNames();
// tasks saved before steps: answers of earlier runs were already sent (runs used to pick
// the answers to send by run number)
for (const t of tasks.values()) {
  t.steps ||= [];
  // "Pause after each step" was removed (2026-12-16): a task it left waiting goes on with Continue
  delete t.pause;
  if (t.state === 'paused') { Object.assign(t, { state: 'stopped', error: 'It was paused between steps: Continue goes on with the next one' }); save(t, false); }
  // "allow all" became the default (2026-11-16): tasks saved before then switch once
  if (!t.fullDefault) { t.mode = 'full'; t.fullDefault = true; save(t, false); }
  for (const a of t.asks) if (a.sent == null) a.sent = a.answer != null && a.run < t.runs.length - 1;
}
for (const t of tasks.values()) {
  if (t.state !== 'running') continue;
  const rec = t.runs.at(-1);
  if (rec && !rec.ended) Object.assign(rec, { ended: Date.now(), status: 'stopped', error: 'interrupted by a restart' });
  Object.assign(t, { state: 'stopped', error: 'interrupted by a restart' });
  for (const s of t.steps) if (s.state === 'running') s.state = 'stopped';
  if (!t.runs.length) t.planned = false; // cut off while planning: plan again
  save(t, false);
}
// unread tasks came on 2026-12-17: what had finished before then counts as read (replies.mjs reads the same date)
if (!kvGet('unread-since')) {
  for (const t of tasks.values()) if (t.seen === false && !t.analytics) { t.seen = true; store(t); }
  kvSet('unread-since', Date.now());
}
// every question answered, yet still under Needs you: the answer had not reached the session
for (const t of tasks.values()) if (t.state === 'needs-you' && !openAsks(t).length) {
  Object.assign(t, { state: 'stopped', error: 'Your answer is saved but did not reach the session: Continue sends it' });
  save(t, false);
}
// a merge cut off by a restart: undo the half-done merge in the worktree and try again
for (const t of tasks.values()) {
  if (t.wt?.merge?.state !== 'resolving') continue;
  if (fs.existsSync(t.wt.dir)) abortMerge(t.wt).catch(() => {});
  t.wt.merge = { state: 'waiting', why: 'interrupted by a restart', at: Date.now() };
  save(t, false);
}
setTimeout(() => {
  for (const t of tasks.values()) if (t.state === 'done' && t.wt && !MERGED.has(t.wt.merge?.state) && (t.wt.merge?.state !== 'conflict' || outrun(t))) integrate(t).finally(() => settled(t));
  // shipping cut off by a restart: a restart it asked for goes on with verify; anything else ships again
  // (verifies first: behind another ship they would hold up, and be held up by, its restart)
  const cut = [...tasks.values()].filter(t => SHIP_BUSY.has(t.ship?.state));
  const restarted = t => t.ship.state === 'restarting' && !t.ship.stopped;
  for (const t of [...cut.filter(restarted), ...cut.filter(t => !restarted(t))]) {
    if (restarted(t)) {
      const p = (shipChain.get(t.pid) || Promise.resolve()).then(() => verifyTask(t)).catch(e => setShipState(t, { state: 'failed', why: e.message }));
      shipChain.set(t.pid, p);
    } else if (t.state === 'done') { t.ship.state = 'unconfirmed'; queueShip(t); }
    else setShipState(t, { state: 'stopped', why: 'interrupted by a restart' });
  }
  resumePaused();
}, 5000).unref();
setImmediate(() => {
  for (const t of tasks.values()) if (t.state === 'routing') route(t);
  for (const pid of new Set([...tasks.values()].filter(t => t.state === 'queued').map(t => t.pid))) next(pid);
});
