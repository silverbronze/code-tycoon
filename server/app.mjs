// The server of the analytics side: pages, the API of sessions, cities, maps, numbers and search, the live
// feed, and the watching of transcripts. It runs alone (alone.mjs) or with the harness on top
// (index.mjs, harnessapi.mjs), which it knows only through plugs.mjs.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { db, kvGet, kvSet } from './db.mjs';
import { planUsage, planUsageNow } from './planshare.mjs';
import { Worker } from 'node:worker_threads';
import { PORT, TRANSCRIPT_DIRS, OPENCODE_DIR, ANTIGRAVITY_DIR, transcriptSlug, rel } from './paths.mjs';
import { CODEX_DIRS, isCodexFile, codexCwd, codexSlug } from './codex.mjs';
import { startCopies } from './sessioncopy.mjs';
import { GEMINI_DIR, isGeminiFile, geminiCwd, geminiSlug } from './gemini.mjs';
import crypto from 'node:crypto';
import { discover, indexFile, catchUp, listProjects, setTracked, setProjectName, trackedSet, refreshProjectAgg, backfillUsage, backfillResults, backfillCoach, repriceUsage } from './indexer.mjs';
import { buildCity, invalidateScan, KIND_INDEX, KINDS } from './citymap.mjs';
import { onTranscriptItems, onLive, openSessions, trackPlace, syncFromDb, listAlerts, dismissAlerts, alertOnce, decorateSessions, touchSession } from './live.mjs';
import { sessionHealth, checkSession, review, insights, look, cosmetics, setCosmetic, taskFlags, weekly, fileHistory } from './analytics.mjs';
import { pump, describeModules, onSummaries, summarizerStatus, summarizeDay } from './summarize.mjs';
import { changes, commitDetail, digest, saveDigestSummary } from './insights.mjs';
import { health } from './health.mjs';
import { systemLoad, processBreakdown } from './system.mjs';
import { scanIdle, idleSummary, stopIdle, sessionOfPid } from './idle.mjs';
import { coach, sessionCoach, checkCoach, resetCoach } from './coach.mjs';
import { trends } from './trends.mjs';
import { onOptimize, getJob, projectModel, survey, apply, stop as stopOptimize, undo as undoOptimize, solveDrift, driftPrompt } from './optimize.mjs';
import { modelFor, providersChanged } from './llm.mjs';
import { setDefault, setFor, onModelDefault } from './modeldefaults.mjs';
import { setOpenRouterKey } from './gateways.mjs';
import { onDomain, domainView, domainModel, build as buildDomain, stop as stopDomain, brief, dropBrief, settleInterrupted, watchCommits, checkCommits, setAuto } from './domain.mjs';
import { accountLimits, accountLimitsNow } from './limits.mjs';
import { startAccountWatch } from './accounts.mjs';
import { history, exportHistory } from './history.mjs';
import { search, startSearch, searchStart, rememberSearch, rememberOpened, forgetSearches } from './search.mjs';
import { filtersOf } from './searchfilter.mjs';
import { conversation, conversationVersion, sessionImage, warmConversation } from './conversation.mjs';
import { grownFiles, Heat } from './grown.mjs';
import { scanFolders } from './scan.mjs';
import { plugs } from './plugs.mjs';
import { taskModels } from './taskmodels.mjs';

// Only this machine's own pages may talk to the server: a foreign Host header is
// DNS rebinding, a foreign Origin is another site in the browser.
const LOCAL_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;
const LOCAL_ORIGIN = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;
function allowed(req) {
  if (!LOCAL_HOST.test(req.headers.host || '')) return false;
  const o = req.headers.origin;
  return !o || LOCAL_ORIGIN.test(o);
}

// sha: the commit this server runs, when the harness says it
export const VERSION = { sha: null, started: Date.now() };
// CODETYCOON_DIST: another build (the UI gate's own, scripts/ui.mjs)
const DIST = process.env.CODETYCOON_DIST ? path.resolve(process.env.CODETYCOON_DIST) : path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
// the build of the page being served: a phone that kept an older one loads this one (web/src/fresh.ts)
const uiBuild = () => { try { return fs.readFileSync(path.join(DIST, 'index.html'), 'utf8').match(/\/assets\/(index-[\w-]+)\.js/)?.[1] ?? null; } catch { return null; } };
// filled by the first scan, on a thread (scan.mjs): a synchronous discover() of ~6,000 folders
// held the start for seconds
let discovered = new Map();
// look again for session files, without holding up the pages (the listing is made in a thread)
let rescanning = null;
const rescan = () => rescanning ||= scanFolders().then(l => { discovered = discover(l); }).catch(e => console.warn('[scan]', e.message)).finally(() => { rescanning = null; });
const pidOfSlug = slug => [...discovered].find(([, p]) => p.slugs.has(slug))?.[0];
const cities = new Map(); // pid -> city (with resolveTarget)
const indexing = new Map(); // pid -> progress
export function city(pid, fresh = false) {
  if (fresh || !cities.has(pid)) {
    const c = buildCity(pid);
    if (c) {
      cities.set(pid, c);
      describeModules(pid, c.describe);
    }
  }
  return cities.get(pid);
}

// --- websocket fan-out ----------------------------------------------------
const clients = new Set();
// Pages without a map (the overview, both phone views) subscribe `quiet`: they get what changes
// a list (sessions, alerts; the harness adds its own) but not the stream of map events (one message
// per tool call in every project), which on a phone through the relay was most of the traffic.
export const QUIET_OK = new Set(['session', 'alert', 'alert-resolved', 'alerts-dismissed', 'indexed', 'prefs', 'model-default']);
export function broadcast(msg, pid) {
  const s = JSON.stringify(msg);
  let app; // what a phone app gets of it (plugs.appMessage), made once and only when one listens
  for (const c of clients) {
    if (c.readyState !== 1 || pid && c.pid && c.pid !== pid) continue;
    if (c.app) { if (app === undefined) { const m = plugs.appMessage(msg); app = m && JSON.stringify(m); } if (app) c.send(app); }
    else if (!c.quiet || QUIET_OK.has(msg.type)) c.send(s);
  }
}
// alerts go to every page (desktop notifications work from any view); pages filter by pid
// cards show how the session's current task is going
decorateSessions(s => { try { return sessionHealth(s.id); } catch { return null; } });
const lastState = new Map(); // sid -> state, to see a turn end
onLive(msg => {
  if (msg.type === 'session') {
    const s = msg.session, was = lastState.get(s.id);
    lastState.set(s.id, s.state);
    if (was === 'working' && s.state === 'waiting' && s.pid) setImmediate(() => {
      try { checkSession(s.id, s.pid, alertOnce, true); } catch (e) { console.warn('[analytics]', e.message); }
      try { checkCoach(s.id, s.pid, alertOnce); } catch (e) { console.warn('[coach]', e.message); }
      // backstop for the commit watcher: a turn that ended may have committed
      checkCommits(s.pid);
      plugs.turnEnded(s);
    });
  }
  if (msg.type === 'alert' || msg.type === 'alert-resolved' || msg.type === 'alerts-dismissed') broadcast({ ...msg, pid: msg.pid ?? msg.alert?.pid ?? null });
  else broadcast(msg, msg.session?.pid);
});
onSummaries(msg => {
  if (msg.type === 'subsys') { cities.delete(msg.pid); broadcast({ type: 'city-changed', pid: msg.pid }, msg.pid); }
  else broadcast(msg, msg.pid);
});
onOptimize(msg => broadcast(msg, msg.pid));
settleInterrupted();
onDomain(msg => broadcast(msg, msg.pid));
export const projectNames = () => new Map(db.prepare('SELECT id, name FROM projects').all().map(r => [r.id, r.name]));
export const named = (open, names) => open.map(s => ({ ...plugs.listed(s), project: names.get(s.pid) || null, tracked: trackedSet().has(s.pid) }));
onModelDefault(msg => broadcast(msg)); // the default model changed: every open picker shows it
// Live items -> city places -> clients
export function fanOut(pid, items) {
  const c = cities.get(pid);
  const out = [];
  let unknownWrite = false;
  for (const it of items) {
    let tt = -1, ti = -1;
    if (c && it.kind !== 'prompt') {
      [tt, ti] = c.resolveTarget({ kind: it.kind, path: it.path, target: it.target });
      if (it.kind === 'write' && tt !== 0 && it.path && rel(c.project.root, it.path) != null) unknownWrite = true;
      const modKey = tt === 0 ? c.modules[c.files[ti].m].id : tt === 1 ? c.modules[ti].id : null;
      trackPlace(pid, it.sessionId, it.kind, tt === 0 ? c.files[ti].p : null, modKey, tt === 0 ? c.files[ti].p : modKey);
    }
    out.push({ ts: it.ts, s: it.sessionId, a: it.agentId || null, k: KIND_INDEX[it.kind] ?? KIND_INDEX.other, tt, ti,
      task: it.taskId || null, tuid: it.tuid || null, d: it.detail || it.text?.slice(0, 200) || null, tool: it.tool || null, via: it.live });
  }
  if (out.length) broadcast({ type: 'events', pid, events: out }, pid);
  if (unknownWrite) scheduleRebuild(pid);
}

const rebuildTimers = new Map();
export function scheduleRebuild(pid) {
  clearTimeout(rebuildTimers.get(pid));
  rebuildTimers.set(pid, setTimeout(() => {
    invalidateScan(pid);
    city(pid, true);
    broadcast({ type: 'city-changed', pid }, pid);
  }, 4000));
}

function startOpencode() {
  const w = new Worker(new URL('./opencodeworker.mjs', import.meta.url));
  w.on('error', e => console.warn('[opencode, antigravity] sessions are not read:', e.message));
  w.unref();
}

// --- transcript watching ---------------------------------------------------
const pending = new Map();
const heat = new Heat(); // transcripts that changed lately: polled every tick, the rest once a minute
function onTranscriptChange(file) {
  heat.touch(file);
  clearTimeout(pending.get(file));
  pending.set(file, setTimeout(() => {
    pending.delete(file);
    const slug = isCodexFile(file) ? codexCwd(file) && codexSlug(codexCwd(file))
      : isGeminiFile(file) ? geminiCwd(file) && geminiSlug(geminiCwd(file)) : transcriptSlug(file);
    if (!slug) return;
    let pid = db.prepare('SELECT project_id FROM transcripts WHERE slug=? LIMIT 1').get(slug)?.project_id;
    if (!pid) pid = pidOfSlug(slug);
    if (!pid) { rescan().then(() => { if (pidOfSlug(slug)) onTranscriptChange(file); }); return; } // a new folder
    if (!pid || !trackedSet().has(pid) || indexing.has(pid)) return;
    const all = indexFile(pid, file, slug);
    // a turn can end on a line with no items (a Gemini reply without tool calls): the state still changes
    const own = db.prepare('SELECT session_id FROM transcripts WHERE file=?').get(file)?.session_id;
    if (own) syncFromDb(own);
    if (!all.length) return;
    refreshProjectAgg(pid);
    // outcomes of tool calls update the session's health, not the city
    const items = all.filter(i => i.kind !== 'result');
    const recent = new Set(all.filter(i => Date.now() - i.ts < 10 * 60e3 && (i.kind === 'result' || i.kind === 'write')).map(i => i.sessionId));
    for (const sid of recent) {
      try { checkSession(sid, pid, alertOnce); } catch (e) { console.warn('[analytics]', e.message); }
      touchSession(sid);
    }
    if (!items.length) return;
    const live = onTranscriptItems(pid, items);
    const sids = new Set(items.map(i => i.sessionId));
    for (const sid of sids) syncFromDb(sid);
    for (const it of items.filter(i => i.kind === 'prompt')) {
      const t = db.prepare('SELECT * FROM tasks WHERE id=?').get(it.taskId);
      if (t) broadcast({ type: 'task', pid, task: taskOut(t) }, pid);
    }
    fanOut(pid, live);
    schedulePump();
    // the domain maps follow their projects' commits
    watchCommits(pid => city(pid));
  }, 250));
}
for (const d of [OPENCODE_DIR, ANTIGRAVITY_DIR]) fs.mkdirSync(d, { recursive: true });
for (const dir of TRANSCRIPT_DIRS) {
  if (!fs.existsSync(dir)) continue; // a config folder with no sessions yet: the rescan finds them later
  try {
    fs.watch(dir, { recursive: true }, (_, f) => { if (f && f.endsWith('.jsonl')) onTranscriptChange(path.join(dir, f)); });
  } catch (e) { console.warn('fs.watch unavailable on ' + dir + ', polling only:', e.message); }
}
// OpenCode keeps its sessions in a database, Antigravity CLI in logs of its own: a thread writes them out as files (opencode.mjs, antigravity.mjs), which the
// watch above sees (their folder is made here, so it is there to be watched)
startOpencode();
// Codex sessions, archived ones too; if a folder appears later, the periodic rescan below finds its files
try {
  for (const dir of CODEX_DIRS) if (fs.existsSync(dir)) fs.watch(dir, { recursive: true }, (_, f) => { if (f && f.endsWith('.jsonl')) onTranscriptChange(path.join(dir, f)); });
} catch (e) { console.warn('fs.watch on Codex sessions unavailable, polling only:', e.message); }
// Gemini CLI sessions (~/.gemini/tmp/<project>/chats); a folder made later is found by the rescan too
try {
  if (fs.existsSync(GEMINI_DIR)) fs.watch(GEMINI_DIR, { recursive: true }, (_, f) => { if (f && /[\\/]chats[\\/].*\.jsonl?$/.test(f) && isGeminiFile(path.join(GEMINI_DIR, f))) onTranscriptChange(path.join(GEMINI_DIR, f)); });
} catch (e) { console.warn('fs.watch on Gemini sessions unavailable, polling only:', e.message); }
// fs.watch on Windows can miss appends to files held open by another process
let polls = 0, polling = false;
setInterval(async () => {
  if (polling) return; // the last round's stats are still out (a busy disk)
  polling = true;
  try {
    const round = heat.next(), rows = [];
    if (round.full) for (const pid of trackedSet()) rows.push(...db.prepare('SELECT file, offset FROM transcripts WHERE project_id=?').all(pid));
    else { const q = db.prepare('SELECT file, offset FROM transcripts WHERE file=?'); for (const f of round.files) { const r = q.get(f); if (r) rows.push(r); } }
    for (const f of await grownFiles(rows)) onTranscriptChange(f);
  } catch {} finally { polling = false; }
  // new transcript files (a full rescan of ~/.claude/projects, once a minute: the watchers see new files first)
  if (polls++ % 12) return;
  rescan().then(() => {
    const have = new Set(db.prepare('SELECT file FROM transcripts').all().map(r => r.file));
    for (const pid of trackedSet()) for (const f of discovered.get(pid)?.files || []) if (!have.has(f.file)) onTranscriptChange(f.file);
  });
}, 5000).unref();

let pumpTimer = null;
function schedulePump() { clearTimeout(pumpTimer); pumpTimer = setTimeout(() => pump([...trackedSet()]), 5000); }

// --- API -------------------------------------------------------------------
function taskOut(t, cost = 0) {
  return { id: t.id, s: t.session_id, ts: t.ts, end: t.end_ts, title: t.title && t.title !== '—' ? t.title : null,
    prompt: t.prompt.slice(0, 400), n: [t.n_read, t.n_write, t.n_cmd, t.n_remote, t.n_agent], cost: +cost.toFixed(4) };
}
const costBy = (col, pid) => new Map(db.prepare(`SELECT ${col} k, SUM(cost) c FROM usage WHERE project_id=? GROUP BY ${col}`).all(pid).map(r => [r.k, r.c]));

// Full session/task lists, and the events from `since` on (older ones load on demand).
function timeline(pid, since = 0) {
  const c = city(pid);
  const ss = db.prepare('SELECT * FROM sessions WHERE project_id=? AND first_ts IS NOT NULL ORDER BY first_ts').all(pid);
  const sIdx = new Map(ss.map((s, i) => [s.id, i]));
  const ags = db.prepare('SELECT a.* FROM agents a JOIN sessions s ON s.id=a.session_id WHERE s.project_id=? ORDER BY a.first_ts').all(pid);
  const aIdx = new Map(ags.map((a, i) => [a.id, i]));
  const ts = db.prepare('SELECT * FROM tasks WHERE project_id=? ORDER BY ts').all(pid);
  const tIdx = new Map(ts.map((t, i) => [t.id, i]));
  const ev = { ts: [], s: [], a: [], k: [], tt: [], ti: [], task: [] };
  const taskCost = costBy('task_id', pid), sessCost = costBy('session_id', pid);
  const older = since ? db.prepare('SELECT COUNT(*) n FROM events WHERE project_id=? AND ts < ?').get(pid, since).n : 0;
  for (const e of db.prepare('SELECT session_id, agent_id, task_id, ts, kind, path, target FROM events WHERE project_id=? AND ts >= ? ORDER BY ts').iterate(pid, since)) {
    const si = sIdx.get(e.session_id); if (si == null) continue;
    const [tt, ti] = c.resolveTarget(e);
    ev.ts.push(e.ts); ev.s.push(si); ev.a.push(e.agent_id ? aIdx.get(e.agent_id) ?? -1 : -1);
    ev.k.push(KIND_INDEX[e.kind] ?? KIND_INDEX.other); ev.tt.push(tt); ev.ti.push(ti); ev.task.push(e.task_id ? tIdx.get(e.task_id) ?? -1 : -1);
  }
  // a session the board started has no title of its own: its task's name stands for it
  const named = new Map(plugs.searchTasks(true).filter(t => t.pid === pid).flatMap(t => t.sids.map(sid => [sid, t.title])));
  return {
    kinds: KINDS,
    sessions: ss.map(s => ({ id: s.id, title: s.title || named.get(s.id) || s.last_prompt?.slice(0, 60) || s.id.slice(0, 8), first: s.first_ts, last: s.last_ts,
      prompts: s.prompts, branch: s.branch, entry: s.entrypoint, model: s.model, cost: +(sessCost.get(s.id) || 0).toFixed(4) })),
    agents: ags.map(a => ({ id: a.id, s: sIdx.get(a.session_id) ?? -1, desc: a.description, type: a.type, first: a.first_ts, last: a.last_ts })),
    tasks: ts.map(t => taskOut(t, taskCost.get(t.id))),
    events: ev, since, older,
  };
}

// Events before `before`, keyed by ids (the client's indexes may differ from ours).
function olderEvents(pid, before) {
  const c = city(pid);
  const ids = { s: [], a: [], task: [] }, idx = { s: new Map(), a: new Map(), task: new Map() };
  const at = (k, id) => { if (id == null) return -1; let i = idx[k].get(id); if (i == null) { i = ids[k].length; ids[k].push(id); idx[k].set(id, i); } return i; };
  const ev = { ts: [], s: [], a: [], k: [], tt: [], ti: [], task: [] };
  for (const e of db.prepare('SELECT session_id, agent_id, task_id, ts, kind, path, target FROM events WHERE project_id=? AND ts < ? ORDER BY ts').iterate(pid, before)) {
    const [tt, ti] = c.resolveTarget(e);
    ev.ts.push(e.ts); ev.s.push(at('s', e.session_id)); ev.a.push(at('a', e.agent_id)); ev.k.push(KIND_INDEX[e.kind] ?? KIND_INDEX.other);
    ev.tt.push(tt); ev.ti.push(ti); ev.task.push(at('task', e.task_id));
  }
  return { ids, events: ev };
}

const titlesOf = pid => Object.fromEntries(db.prepare('SELECT id, title, last_prompt FROM sessions WHERE project_id=?').all(pid).map(r => [r.id, r.title || (r.last_prompt || '').slice(0, 50)]));
const summarizing = new Set();

function taskDetail(id) {
  const t = db.prepare('SELECT * FROM tasks WHERE id=?').get(id);
  if (!t) return null;
  const evs = db.prepare('SELECT ts, kind, tool, path, target, detail, agent_id, inferred FROM events WHERE task_id=? ORDER BY ts LIMIT 2000').all(id);
  const cost = db.prepare('SELECT COALESCE(SUM(cost),0) c, COALESCE(SUM(tout),0) o, COALESCE(SUM(tin+tcr+tcw),0) i FROM usage WHERE task_id=?').get(id);
  return { ...taskOut(t, cost.c), prompt: t.prompt, events: evs, tokens: { in: cost.i, out: cost.o } };
}

// alert kinds that ask for action; the coaching notes (cache expired, compacted, cost) are desktop reading
const URGENT_ALERTS = new Set(['collision', 'overlap', 'needs-you', 'loop', 'failing', 'red-stop']);

// a project card's numbers: open sessions, what waits on you, git sync, 14 days of cost (and tasks per day)
function projectRow(p, open, withSpark = true) {
  const day0 = Date.now() - 14 * 86400e3;
  let spark = null;
  if (p.tracked && withSpark) {
    spark = new Array(14).fill(0);
    for (const r of db.prepare('SELECT CAST((ts - ?) / 86400000 AS INTEGER) d, COUNT(*) n FROM tasks WHERE project_id=? AND ts > ? GROUP BY d').all(day0, p.id, day0)) if (r.d >= 0 && r.d < 14) spark[r.d] = r.n;
  }
  return { ...p, spark, open: open.filter(s => s.pid === p.id).length,
    needs: open.filter(s => s.pid === p.id && s.state === 'needs-you').length, indexing: indexing.get(p.id) || null, sync: null, ship: null, ...(p.tracked ? plugs.projectRow(p.id) : null), model: p.tracked ? setFor(p.id) : null,
    cost14: p.tracked ? db.prepare('SELECT COALESCE(SUM(cost),0) c FROM usage WHERE project_id=? AND ts > ?').get(p.id, day0).c : null };
}

export function send(res, code, body, req) {
  const json = typeof body === 'string' ? body : JSON.stringify(body);
  const gz = json.length > 4096 && /gzip/.test(req.headers['accept-encoding'] || '');
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...(gz ? { 'content-encoding': 'gzip' } : {}) });
  res.end(gz ? zlib.gzipSync(json, { level: 4 }) : json);
}

export function readBody(req) {
  return new Promise(r => { let b = ''; req.on('data', d => { b += d; if (b.length > 5e6) req.destroy(); }); req.on('end', () => r(b)); });
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

// Static files (dist/), read per request so a new build shows without a restart. A phone on a
// slow line, or one coming in through the relay, paid the full 1.2 MB of JavaScript on every
// visit: text files are now compressed once per build (brotli, or gzip) and kept in memory,
// Vite's hashed /assets/ files are cached by the browser for good (their name changes with
// their content), and everything else is revalidated with an ETag.
const TEXT = new Set(['.html', '.js', '.css', '.svg', '.json', '.webmanifest']);
const packed = new Map(); // file -> { key, etag, raw, br, gz }
function serveStatic(req, res, f) {
  const st = fs.statSync(f), ext = path.extname(f);
  const key = st.size + ':' + st.mtimeMs;
  let p = packed.get(f);
  if (!p || p.key !== key) {
    const raw = fs.readFileSync(f);
    p = { key, raw, etag: '"' + crypto.createHash('sha1').update(raw).digest('base64url').slice(0, 16) + '"', br: null, gz: null };
    if (TEXT.has(ext) && raw.length > 1024) {
      p.br = zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } });
      p.gz = zlib.gzipSync(raw, { level: 9 });
    }
    packed.set(f, p);
  }
  const immutable = f.startsWith(path.join(DIST, 'assets') + path.sep);
  const head = { 'content-type': MIME[ext] || 'application/octet-stream', etag: p.etag, vary: 'accept-encoding',
    'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache' };
  if (req.headers['if-none-match'] === p.etag) { res.writeHead(304, head); return res.end(); }
  const ae = req.headers['accept-encoding'] || '';
  const [body, enc] = p.br && /\bbr\b/.test(ae) ? [p.br, 'br'] : p.gz && /gzip/.test(ae) ? [p.gz, 'gzip'] : [p.raw, null];
  res.writeHead(200, { ...head, 'content-length': body.length, ...(enc ? { 'content-encoding': enc } : {}) });
  res.end(req.method === 'HEAD' ? undefined : body);
}

const server = http.createServer(async (req, res) => {
  if (!allowed(req)) { res.writeHead(403).end(); return; }
  const u = new URL(req.url, 'http://x');
  const parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  try {
    if (await plugs.handle(req, res, u, parts) !== false) return;
    // the hooks of a full Code Tycoon that ran here before: heard, and nothing done with them
    if (req.method === 'POST' && u.pathname === '/hook') { req.resume(); res.writeHead(204).end(); return; }
    if (parts[0] === 'api') {
      if (parts[1] === 'projects' && parts.length === 2) {
        const all = u.searchParams.get('all') === '1';
        const open = openSessions();
        // ?lite=1 (the phone's home): no sparklines, they are desktop reading
        const rows = listProjects(all).map(p => projectRow(p, open, u.searchParams.get('lite') !== '1'));
        const names = new Map(db.prepare('SELECT id, name FROM projects').all().map(r => [r.id, r.name]));
        return send(res, 200, { projects: rows, summarizer: summarizerStatus(), plan: planUsage(),
          sessions: named(open, names) }, req);
      }
      // the same top-line numbers on every page, plus how hard the machine is working
      // what one of those numbers is made of
      if (parts[1] === 'pulse' && parts[2]) {
        const k = parts[2];
        if (k === 'sessions' || k === 'needs') {
          const names = new Map(db.prepare('SELECT id, name FROM projects').all().map(r => [r.id, r.name]));
          const open = openSessions().filter(s => k === 'sessions' || s.state === 'needs-you');
          return send(res, 200, { kind: k, sessions: open.map(s => ({ ...s, project: names.get(s.pid) || null, tracked: trackedSet().has(s.pid) })) }, req);
        }
        if (k === 'tracked') {
          const open = openSessions(), t = trackedSet();
          return send(res, 200, { kind: k, projects: listProjects(true).filter(p => t.has(p.id)).map(p => ({ id: p.id, name: p.name, root: p.root,
            sessions: p.sessions, prompts: p.prompts, last_ts: p.last_ts, open: open.filter(s => s.pid === p.id).length })) }, req);
        }
        if (k === 'node' || k === 'claude') {
          const [d, idle] = await Promise.all([processBreakdown(k), scanIdle()]);
          // name the session each process belongs to: a CLI by its own pid, a helper by the CLI that started it
          for (const g of d.groups) for (const i of g.items) i.session = sessionOfPid(i.pid) || (i.owner && sessionOfPid(i.owner)) || null;
          return send(res, 200, { ...d, idle }, req);
        }
        if (k === 'cpu' || k === 'ram') return send(res, 200, await processBreakdown(k), req);
        if (k === 'limits') return send(res, 200, { kind: k, ...(await accountLimitsNow() || { limits: [] }) }, req);
        return send(res, 404, { error: 'unknown' }, req);
      }
      if (parts[1] === 'pulse') {
        const open = openSessions();
        return send(res, 200, { open: open.length, needs: open.filter(s => s.state === 'needs-you').length,
          tracked: trackedSet().size, summarizer: summarizerStatus(), system: systemLoad(), idle: idleSummary(), limits: accountLimits() }, req);
      }
      // stop idle Claude Code processes; JSON only, so a plain form from another page cannot reach it
      if (parts[1] === 'procs' && parts[2] === 'stop' && req.method === 'POST') {
        if (!/^application\/json/.test(req.headers['content-type'] || '')) return send(res, 415, { error: 'json only' }, req);
        const b = JSON.parse(await readBody(req) || '{}');
        if (!Array.isArray(b.pids) || !b.pids.length) return send(res, 400, { error: 'pids' }, req);
        return send(res, 200, await stopIdle(b.pids), req);
      }
      // one session to read (prompts, replies, tool calls); ?ver= answers { same: true } while nothing changed
      if (parts[1] === 'session' && parts[2] && parts[3] === 'conversation' && req.method === 'GET') {
        const sid = parts[2], ver = u.searchParams.get('ver');
        if (ver && ver === conversationVersion(sid)) return send(res, 200, { same: true }, req);
        await warmConversation(sid); // a long first read goes to a thread, not this one
        const c = conversation(sid, { limit: Math.min(5000, Math.max(50, Number(u.searchParams.get('limit')) || 400)) });
        if (!c) return send(res, 404, { error: 'not found' }, req);
        c.state = openSessions(c.session.pid).find(s => s.id === sid)?.state || null;
        return send(res, 200, c, req);
      }
      // a picture a tool of the session read or took (convimage.mjs): ?ref=<the call's id>&n=<its place among the result's images>
      if (parts[1] === 'session' && parts[2] && parts[3] === 'image' && req.method === 'GET') {
        const im = await sessionImage(decodeURIComponent(parts[2]), u.searchParams.get('ref') || '', Number(u.searchParams.get('n') || 0));
        if (!im) return send(res, 404, { error: 'not found' }, req);
        // a call's result never changes: kept by the browser, never run as a page
        res.writeHead(200, { 'content-type': im.type, 'content-length': im.bytes.length, 'cache-control': 'private, max-age=31536000, immutable',
          'x-content-type-options': 'nosniff', 'content-security-policy': "sandbox; default-src 'none'" });
        return res.end(im.bytes);
      }
      // the search's own lists (searchStart): GET /api/search/start; POST .../recent {q, f} | {clear: true}, .../opened {task} | {s}
      if (parts[1] === 'search' && parts[2]) {
        if (parts[2] === 'start' && req.method === 'GET') return send(res, 200, searchStart(), req);
        if (req.method !== 'POST') return send(res, 405, { error: 'POST only' }, req);
        if (!/^application\/json/.test(req.headers['content-type'] || '')) return send(res, 415, { error: 'json only' }, req);
        const b = JSON.parse(await readBody(req) || '{}');
        if (parts[2] === 'recent') { if (b.clear) forgetSearches(); else rememberSearch(b.q, b.f); return send(res, 200, { ok: true }, req); }
        if (parts[2] === 'opened') { rememberOpened(b); return send(res, 200, { ok: true }, req); }
        return send(res, 404, { error: 'not found' }, req);
      }
      // ?q= the words, and the filters of searchfilter.mjs (pid, since, who, where, cli, state, file, ran, docs, sort)
      if (parts[1] === 'search' && req.method === 'GET') {
        const q = (u.searchParams.get('q') || '').slice(0, 500);
        try { return send(res, 200, await search(q, filtersOf(u.searchParams), u.searchParams.get('limit')), req); }
        catch (e) { return send(res, 503, { error: e.message }, req); }
      }
      // the Analytics page's charts over the last ?days= (trends.mjs)
      if (parts[1] === 'trends') return send(res, 200, trends({ days: Number(u.searchParams.get('days')) || 30 }), req);
      // how sessions use context and cache, machine-wide or for one project (?pid=)
      if (parts[1] === 'coach') {
        if (parts[2] === 'session' && parts[3]) return send(res, 200, sessionCoach(parts[3]) || { error: 'not found' }, req);
        const days = Math.min(90, Math.max(1, Number(u.searchParams.get('days')) || 7));
        return send(res, 200, coach({ pid: u.searchParams.get('pid') || null, days }), req);
      }
      if (parts[1] === 'version') return send(res, 200, { ...VERSION, ui: uiBuild() }, req);
      // share of the plan's weekly limit per project, and percent per API-equivalent dollar (planshare.mjs)
      if (parts[1] === 'plan') return send(res, 200, await planUsageNow() || { mode: 'unknown' }, req);
      // what the overview shows (Customize): kept on the server so every device sees the same page
      if (parts[1] === 'prefs') {
        if (req.method === 'POST') {
          const b = JSON.parse(await readBody(req) || '{}');
          if (!b || typeof b !== 'object' || Array.isArray(b) || JSON.stringify(b).length > 4000) return send(res, 400, { error: 'bad prefs' }, req);
          kvSet('view-prefs', b);
          broadcast({ type: 'prefs', prefs: b });
          return send(res, 200, b, req);
        }
        return send(res, 200, kvGet('view-prefs') || {}, req);
      }
      // the model and effort picker, and the default model, which the maps run on too (taskmodels.mjs)
      if (parts[1] === 'board' && parts[2] === 'models') {
        // the model and effort picker (GET .../models?pid=)
        if (req.method !== 'POST') return send(res, 200, taskModels(u.searchParams.get('pid'), u.searchParams.get('sid')), req);
        // the default model (modeldefaults.mjs): POST .../models/default { pid, model, effort }; pid null = all
        // projects, model null = none any more; answers the lists as they are then
        if (req.method === 'POST' && parts[3] === 'default') {
          if (!/^application\/json/.test(req.headers['content-type'] || '')) return send(res, 415, { error: 'json only' }, req);
          const b = JSON.parse(await readBody(req) || '{}') || {};
          if (b.pid != null && !db.prepare('SELECT 1 FROM projects WHERE id=?').get(String(b.pid))) return send(res, 404, { error: 'unknown project' }, req);
          const r = setDefault(b.pid || null, { model: b.model, effort: b.effort });
          return send(res, r.error ? 400 : 200, r.error ? r : taskModels(b.pid || null), req);
        }
        // the OpenRouter key from the picker (gateways.mjs): POST .../models/openrouter { key } ('' forgets it); never sent back
        if (req.method === 'POST' && parts[3] === 'openrouter') {
          if (!/^application\/json/.test(req.headers['content-type'] || '')) return send(res, 415, { error: 'json only' }, req);
          const b = JSON.parse(await readBody(req) || '{}');
          const r = await setOpenRouterKey(typeof b.key === 'string' ? b.key : '');
          providersChanged();
          return send(res, r.error ? 400 : 200, r.error ? r : { ...r, ...taskModels(u.searchParams.get('pid')) }, req);
        }
      }
      if (parts[1] === 'alerts') {
        if (req.method === 'POST' && parts[2] === 'dismiss') {
          const b = JSON.parse(await readBody(req) || '{}');
          dismissAlerts(Array.isArray(b.ids) ? b.ids.map(Number) : null, b.pid ?? null);
          return send(res, 200, { ok: true }, req);
        }
        // ?urgent=1 (phone): only the open ones that ask for action, the newest 30 and how many there are
        if (u.searchParams.get('urgent') === '1') {
          const all = listAlerts(u.searchParams.get('pid'), 500).filter(a => !a.resolved && URGENT_ALERTS.has(a.kind));
          return send(res, 200, { alerts: all.slice(0, 30), total: all.length }, req);
        }
        return send(res, 200, { alerts: listAlerts(u.searchParams.get('pid')) }, req);
      }
      const pid = parts[2];
      if (parts[1] === 'projects' && pid) {
        const proj = db.prepare('SELECT * FROM projects WHERE id=?').get(pid);
        if (!proj) return send(res, 404, { error: 'unknown project' }, req);
        // one project's card (the phone's project page), instead of the whole list every refresh
        if (parts.length === 3 && req.method === 'GET') return send(res, 200, { project: projectRow(proj, openSessions(), false) }, req);
        if (parts[3] === 'track' && req.method === 'POST') {
          setTracked(pid, true);
          if (!indexing.has(pid)) {
            indexing.set(pid, { done: 0, total: 1 });
            // the folder list on a thread, then the catch-up a slice at a time: indexing a whole
            // project in one go (discover() + indexProject) froze every page for as long as it took
            (async () => {
              try {
                await rescan();
                await catchUp(pid, discovered, (d, n) => indexing.set(pid, { done: d, total: n }));
                backfillUsage(pid, discovered).catch(e => console.warn('[usage]', e.message));
                backfillResults(pid, discovered).then(() => backfillCoach(pid, discovered)).then(resetCoach).catch(e => console.warn('[results]', e.message));
              } catch (e) { console.warn('[index]', e.message); }
              finally { indexing.delete(pid); cities.delete(pid); broadcast({ type: 'indexed', pid }); schedulePump(); }
            })();
          }
          return send(res, 202, { ok: true }, req);
        }
        if (parts[3] === 'untrack' && req.method === 'POST') {
          setTracked(pid, false); cities.delete(pid);
          return send(res, 200, { ok: true }, req);
        }
        // {name}: what the project is called everywhere; empty = its folder's name
        if (parts[3] === 'name' && req.method === 'POST') {
          if (!/^application\/json/.test(req.headers['content-type'] || '')) return send(res, 415, { error: 'json only' }, req);
          const r = setProjectName(pid, JSON.parse(await readBody(req) || '{}').name);
          if (!r.error) { cities.delete(pid); plugs.projectRenamed(); }
          return send(res, r.error ? 400 : 200, r, req);
        }
        if (indexing.has(pid)) return send(res, 409, { indexing: indexing.get(pid) }, req);
        if (!proj.tracked) return send(res, 409, { untracked: true }, req);
        if (parts[3] === 'city') {
          const c = city(pid, u.searchParams.get('fresh') === '1');
          const { resolveTarget, describe, ...rest } = c;
          return send(res, 200, rest, req);
        }
        if (parts[3] === 'timeline') {
          const before = Number(u.searchParams.get('before'));
          if (before) return send(res, 200, olderEvents(pid, before), req);
          return send(res, 200, timeline(pid, Number(u.searchParams.get('since')) || 0), req);
        }
        if (parts[3] === 'changes') return send(res, 200, changes(pid, proj.root), req);
        if (parts[3] === 'health') {
          const hl = health(pid, proj.root);
          return send(res, 200, { ...hl, look: look(pid, proj.root, hl, city(pid)), cosmetics: cosmetics(pid, hl) }, req);
        }
        if (parts[3] === 'cosmetics' && req.method === 'POST') {
          const b = JSON.parse(await readBody(req) || '{}');
          setCosmetic(pid, String(b.key), !!b.on);
          return send(res, 200, { ok: true }, req);
        }
        if (parts[3] === 'review') return send(res, 200, review(pid, proj.root, city(pid)), req);
        if (parts[3] === 'insights') return send(res, 200, insights(pid, proj.root, city(pid)), req);
        if (parts[3] === 'taskflags') return send(res, 200, taskFlags(pid, proj.root, city(pid)), req);
        if (parts[3] === 'week') return send(res, 200, weekly(pid, proj.root), req);
        if (parts[3] === 'filehist') return send(res, 200, fileHistory(pid, proj.root, String(u.searchParams.get('p') || '')), req);
        if (parts[3] === 'commit') return send(res, 200, commitDetail(pid, proj.root, parts[4]) || { error: 'not found' }, req);
        if (parts[3] === 'digest') {
          const from = Number(u.searchParams.get('from')), to = Number(u.searchParams.get('to'));
          if (!from || !to) return send(res, 400, { error: 'from and to are required' }, req);
          const d = digest(pid, city(pid), from, to);
          // the written recap arrives later over the websocket
          const k = pid + ':' + from + ':' + d.tasks.length;
          if (!d.summary && d.tasks.length && u.searchParams.get('summarize') === '1') {
            d.summarizing = true;
            if (!summarizing.has(k)) {
              summarizing.add(k);
              summarizeDay(d, titlesOf(pid)).then(text => { saveDigestSummary(pid, d, text); broadcast({ type: 'digest', pid, from, text }, pid); })
                .catch(e => broadcast({ type: 'digest', pid, from, error: e.message }, pid)).finally(() => summarizing.delete(k));
            }
          }
          return send(res, 200, d, req);
        }
        // optimize a block (key m:<module key>) or district (d:<id>) with the project's model;
        // a drift item of the domain map (key a:<assumption id>) is solved in one step
        if (parts[3] === 'optimize') {
          if (req.method !== 'POST') {
            const key = String(u.searchParams.get('key') || '');
            const a = key.startsWith('a:') ? domainModel(pid)?.assumptions.find(x => x.id === key.slice(2)) : null;
            return send(res, 200, { model: modelFor(projectModel(pid)), job: getJob(pid, key), prompt: a ? driftPrompt(domainModel(pid), a, false) : undefined }, req);
          }
          if (!/^application\/json/.test(req.headers['content-type'] || '')) return send(res, 415, { error: 'json only' }, req);
          const b = JSON.parse(await readBody(req) || '{}'), key = String(b.key || '');
          getJob(pid, key); // loads a saved plan, so it can be applied after a restart
          const r = parts[4] === 'solve' ? (key.startsWith('a:') ? solveDrift(pid, city(pid), domainModel(pid), key.slice(2), !!b.force) : { error: 'not a drift item' })
            : parts[4] === 'survey' ? survey(pid, city(pid), key)
            : parts[4] === 'apply' ? apply(pid, city(pid), key, Array.isArray(b.items) ? b.items.map(String) : [], !!b.force)
            : parts[4] === 'stop' ? stopOptimize(pid, key)
            : parts[4] === 'undo' ? undoOptimize(pid, city(pid), key) : { error: 'unknown step' };
          return send(res, r.busy ? 409 : r.error ? 400 : 200, r, req);
        }
        // the domain map (server/domain.mjs): GET the map, POST build|update|stop, POST brief {task}, POST brief/drop {id}
        if (parts[3] === 'domain' || parts[3] === 'brief') {
          if (req.method !== 'POST') return send(res, 200, domainView(pid, city(pid)), req);
          if (!/^application\/json/.test(req.headers['content-type'] || '')) return send(res, 415, { error: 'json only' }, req);
          const b = JSON.parse(await readBody(req) || '{}');
          const r = parts[3] === 'brief' ? (parts[4] === 'drop' ? dropBrief(pid, String(b.id || '')) : brief(pid, city(pid), b.task))
            : parts[4] === 'stop' ? stopDomain(pid) : parts[4] === 'auto' ? setAuto(pid, b.on !== false)
            : buildDomain(pid, city(pid), { update: parts[4] === 'update' });
          return send(res, r.error === 'busy' ? 409 : r.error ? 400 : 200, r, req);
        }
        if (parts[3] === 'live') return send(res, 200, { sessions: openSessions(pid).map(s => plugs.listed(s)) }, req);
        if (parts[3] === 'task') return send(res, 200, taskDetail(parts[4]) || { error: 'not found' }, req);
        // every prompt of the project, any account / agent / machine (history.mjs); ?format=csv|md downloads it
        if (parts[3] === 'history') {
          const o = Object.fromEntries(u.searchParams), fmt = o.format;
          if (fmt === 'csv' || fmt === 'md') {
            const r = exportHistory(pid, o, fmt);
            if (r.error) return send(res, 400, r, req);
            const name = String(proj.name || 'project').replace(/[^\w.-]+/g, '_');
            res.writeHead(200, { 'content-type': r.type + '; charset=utf-8', 'cache-control': 'no-store', 'content-disposition': `attachment; filename="${name}-prompts.${r.ext}"` });
            return res.end(r.body);
          }
          const r = history(pid, o);
          return send(res, r.error ? 400 : 200, r, req);
        }
        if (parts[3] === 'file') {
          const p = u.searchParams.get('p');
          const root = proj.root;
          const full = (root + '/' + p);
          const rows = db.prepare(`SELECT e.task_id, e.session_id, MIN(e.ts) ts, GROUP_CONCAT(DISTINCT e.kind) kinds, t.title, t.prompt
            FROM events e LEFT JOIN tasks t ON t.id=e.task_id WHERE e.project_id=? AND lower(e.path)=lower(?)
            GROUP BY e.task_id ORDER BY ts DESC LIMIT 200`).all(pid, full);
          return send(res, 200, { path: p, tasks: rows.map(r => ({ id: r.task_id, s: r.session_id, ts: r.ts, kinds: r.kinds,
            title: r.title && r.title !== '—' ? r.title : null, prompt: (r.prompt || '').slice(0, 200) })) }, req);
        }
      }
      return send(res, 404, { error: 'not found' }, req);
    }
    // static (production build)
    // code of an older build: gone, not the page in its place (the app then loads anew, web/src/line.ts)
    if (parts[0] === 'assets' && !fs.existsSync(path.join(DIST, ...parts))) { res.writeHead(404, { 'content-type': 'text/plain', 'cache-control': 'no-store' }); return res.end('not found'); }
    let f = path.join(DIST, u.pathname === '/' ? 'index.html' : u.pathname);
    if (!f.startsWith(DIST) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(DIST, 'index.html');
    if (!fs.existsSync(f)) { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('Run `npm run build` first, or use `npm run dev`.'); }
    serveStatic(req, res, f);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, { error: e.message }, req);
  }
});

// the live feed (/ws); the harness has a WebSocket address of its own (plugs.upgrade). Each server is
// told only its own upgrades, or one would refuse the other's
const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  const p = (req.url || '').split('?')[0];
  if (allowed(req) && p !== '/ws' && plugs.upgrade(p, req, socket, head)) return;
  if (!allowed(req) || p !== '/ws') { socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); return socket.destroy(); }
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
});
wss.on('connection', ws => {
  clients.add(ws);
  ws.on('message', m => { try { const j = JSON.parse(m); if (j.type === 'subscribe') { ws.pid = j.pid || null; ws.quiet = !!j.quiet; ws.app = !!j.app; } else if (j.type === 'ping') ws.send('{"type":"pong"}'); else plugs.pageSaid(j); } catch {} });
  ws.on('close', () => clients.delete(ws));
});

// Node closes an idle socket after 5 s, while browsers reuse one for longer: a POST sent on a socket
// closed under it failed on iPhones ("rewinding of the data stream failed"). Outlast the browsers.
server.keepAliveTimeout = 65e3;
server.headersTimeout = 66e3;
server.on('error', e => {
  if (e.code === 'EADDRINUSE') { console.log(`Code Tycoon is already running on port ${PORT}`); process.exit(0); }
  throw e;
});
// Everything above is wired as this file loads; the entry (index.mjs, alone.mjs) starts it once the
// harness has plugged in.
// CODETYCOON_HOST=0.0.0.0 inside a container, so a published port reaches it; requests must
// still carry a localhost Host header (a reverse proxy in front sets it)
export const start = () => server.listen(PORT, process.env.CODETYCOON_HOST || '127.0.0.1', () => {
  console.log(`Code Tycoon on http://127.0.0.1:${PORT}`);
  plugs.started();
  startSearch(); // the index of all chats, built on a thread of its own
  startCopies(() => discovered); // session files their CLI may delete (sessioncopy.mjs)
  // catch up tracked projects that changed while we were down: after the first scan (a thread),
  // only the files that grew, a slice at a time, so pages answer meanwhile
  rescan().then(async () => {
    for (const pid of trackedSet()) {
      indexing.set(pid, { done: 0, total: 1 });
      try { await catchUp(pid, discovered, (d, n) => indexing.set(pid, { done: d, total: n })); }
      catch (e) { console.warn('[index]', e.message); }
      finally { indexing.delete(pid); }
    }
    schedulePump();
    startAccountWatch(); // which subscription each new prompt ran on (accounts.mjs)
    try { const n = repriceUsage(); if (n) { console.log('[usage] priced ' + n + ' Codex API calls'); resetCoach(); } } catch (e) { console.warn('[usage]', e.message); }
    (async () => {
      for (const pid of trackedSet()) await backfillUsage(pid, discovered).catch(e => console.warn('[usage]', e.message));
      for (const pid of trackedSet()) await backfillResults(pid, discovered).catch(e => console.warn('[results]', e.message));
      for (const pid of trackedSet()) await backfillCoach(pid, discovered).catch(e => console.warn('[coach]', e.message));
      resetCoach();
    })();
  });
});
