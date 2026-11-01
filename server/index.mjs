import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { db } from './db.mjs';
import { PORT, PROJECTS_DIR, rel } from './paths.mjs';
import { discover, indexFile, indexProject, listProjects, setTracked, trackedSet, refreshProjectAgg } from './indexer.mjs';
import { buildCity, invalidateScan, KIND_INDEX, KINDS } from './citymap.mjs';
import { onHook, onTranscriptItems, onLive, openSessions, trackPlace, syncFromDb, sessions } from './live.mjs';
import { pump, describeModules, onSummaries, summarizerStatus } from './summarize.mjs';

const DIST = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
let discovered = discover();
const cities = new Map(); // pid -> city (with resolveTarget)
const indexing = new Map(); // pid -> progress

function city(pid, fresh = false) {
  if (fresh || !cities.has(pid)) {
    const c = buildCity(pid);
    if (c) {
      cities.set(pid, c);
      const sample = new Map();
      for (const f of c.files) { const a = sample.get(f.m) || []; if (a.length < 8) a.push(f.p.split('/').pop()); sample.set(f.m, a); }
      describeModules(pid, c.modules.map((m, i) => ({ id: m.id, files: m.files, warehouse: m.warehouse, sample: sample.get(i) || [] })));
    }
  }
  return cities.get(pid);
}

// --- websocket fan-out ----------------------------------------------------
const clients = new Set();
function broadcast(msg, pid) {
  const s = JSON.stringify(msg);
  for (const c of clients) if (c.readyState === 1 && (!pid || !c.pid || c.pid === pid)) c.send(s);
}
onLive(msg => broadcast(msg, msg.session?.pid || msg.alert?.pid));
onSummaries(msg => {
  if (msg.type === 'subsys') { cities.delete(msg.pid); broadcast({ type: 'city-changed', pid: msg.pid }, msg.pid); }
  else broadcast(msg, msg.pid);
});

// Live items -> city places -> clients
function fanOut(pid, items) {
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
function scheduleRebuild(pid) {
  clearTimeout(rebuildTimers.get(pid));
  rebuildTimers.set(pid, setTimeout(() => {
    invalidateScan(pid);
    city(pid, true);
    broadcast({ type: 'city-changed', pid }, pid);
  }, 4000));
}

// --- transcript watching ---------------------------------------------------
const pending = new Map();
function onTranscriptChange(file) {
  clearTimeout(pending.get(file));
  pending.set(file, setTimeout(() => {
    pending.delete(file);
    const slug = path.relative(PROJECTS_DIR, file).split(path.sep)[0];
    let pid = db.prepare('SELECT project_id FROM transcripts WHERE slug=? LIMIT 1').get(slug)?.project_id;
    if (!pid) { discovered = discover(); pid = [...discovered].find(([, p]) => p.slugs.has(slug))?.[0]; }
    if (!pid || !trackedSet().has(pid) || indexing.has(pid)) return;
    const items = indexFile(pid, file, slug);
    if (!items.length) return;
    refreshProjectAgg(pid);
    const live = onTranscriptItems(pid, items);
    const sids = new Set(items.map(i => i.sessionId));
    for (const sid of sids) syncFromDb(sid);
    for (const it of items.filter(i => i.kind === 'prompt')) {
      const t = db.prepare('SELECT * FROM tasks WHERE id=?').get(it.taskId);
      if (t) broadcast({ type: 'task', pid, task: taskOut(t) }, pid);
    }
    fanOut(pid, live);
    schedulePump();
  }, 250));
}
try {
  fs.watch(PROJECTS_DIR, { recursive: true }, (_, f) => { if (f && f.endsWith('.jsonl')) onTranscriptChange(path.join(PROJECTS_DIR, f)); });
} catch (e) { console.warn('fs.watch unavailable, polling only:', e.message); }
// fs.watch on Windows can miss appends to files held open by another process
let polls = 0;
setInterval(() => {
  for (const pid of trackedSet()) {
    for (const r of db.prepare('SELECT file, offset FROM transcripts WHERE project_id=?').all(pid)) {
      try { if (fs.statSync(r.file).size > r.offset) onTranscriptChange(r.file); } catch {}
    }
  }
  // new transcript files (a full rescan of ~/.claude/projects, so less often)
  if (polls++ % 6) return;
  const before = new Set(db.prepare('SELECT file FROM transcripts').all().map(r => r.file));
  discovered = discover();
  for (const pid of trackedSet()) for (const f of discovered.get(pid)?.files || []) if (!before.has(f.file)) onTranscriptChange(f.file);
}, 5000).unref();

let pumpTimer = null;
function schedulePump() { clearTimeout(pumpTimer); pumpTimer = setTimeout(() => pump([...trackedSet()]), 5000); }

// --- API -------------------------------------------------------------------
function taskOut(t) {
  return { id: t.id, s: t.session_id, ts: t.ts, end: t.end_ts, title: t.title && t.title !== '—' ? t.title : null,
    prompt: t.prompt.slice(0, 400), n: [t.n_read, t.n_write, t.n_cmd, t.n_remote, t.n_agent] };
}

function timeline(pid) {
  const c = city(pid);
  const ss = db.prepare('SELECT * FROM sessions WHERE project_id=? AND first_ts IS NOT NULL ORDER BY first_ts').all(pid);
  const sIdx = new Map(ss.map((s, i) => [s.id, i]));
  const ags = db.prepare('SELECT a.* FROM agents a JOIN sessions s ON s.id=a.session_id WHERE s.project_id=? ORDER BY a.first_ts').all(pid);
  const aIdx = new Map(ags.map((a, i) => [a.id, i]));
  const ts = db.prepare('SELECT * FROM tasks WHERE project_id=? ORDER BY ts').all(pid);
  const tIdx = new Map(ts.map((t, i) => [t.id, i]));
  const ev = { ts: [], s: [], a: [], k: [], tt: [], ti: [], task: [] };
  for (const e of db.prepare('SELECT session_id, agent_id, task_id, ts, kind, path, target FROM events WHERE project_id=? ORDER BY ts').iterate(pid)) {
    const si = sIdx.get(e.session_id); if (si == null) continue;
    const [tt, ti] = c.resolveTarget(e);
    ev.ts.push(e.ts); ev.s.push(si); ev.a.push(e.agent_id ? aIdx.get(e.agent_id) ?? -1 : -1);
    ev.k.push(KIND_INDEX[e.kind] ?? KIND_INDEX.other); ev.tt.push(tt); ev.ti.push(ti); ev.task.push(e.task_id ? tIdx.get(e.task_id) ?? -1 : -1);
  }
  return {
    kinds: KINDS,
    sessions: ss.map(s => ({ id: s.id, title: s.title || s.last_prompt?.slice(0, 60) || s.id.slice(0, 8), first: s.first_ts, last: s.last_ts,
      prompts: s.prompts, branch: s.branch, entry: s.entrypoint, model: s.model })),
    agents: ags.map(a => ({ id: a.id, s: sIdx.get(a.session_id) ?? -1, desc: a.description, type: a.type, first: a.first_ts, last: a.last_ts })),
    tasks: ts.map(taskOut),
    events: ev,
  };
}

function taskDetail(id) {
  const t = db.prepare('SELECT * FROM tasks WHERE id=?').get(id);
  if (!t) return null;
  const evs = db.prepare('SELECT ts, kind, tool, path, target, detail, agent_id, inferred FROM events WHERE task_id=? ORDER BY ts LIMIT 2000').all(id);
  return { ...taskOut(t), prompt: t.prompt, events: evs };
}

function send(res, code, body, req) {
  const json = typeof body === 'string' ? body : JSON.stringify(body);
  const gz = json.length > 4096 && /gzip/.test(req.headers['accept-encoding'] || '');
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...(gz ? { 'content-encoding': 'gzip' } : {}) });
  res.end(gz ? zlib.gzipSync(json, { level: 4 }) : json);
}

function readBody(req) {
  return new Promise(r => { let b = ''; req.on('data', d => { b += d; if (b.length > 5e6) req.destroy(); }); req.on('end', () => r(b)); });
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' };

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  try {
    if (req.method === 'POST' && u.pathname === '/hook') {
      const body = await readBody(req);
      res.writeHead(204).end();
      let h; try { h = JSON.parse(body); } catch { return; }
      if (h.cwd && /[\\/]\.visualizer[\\/]summarizer/i.test(h.cwd)) return;
      const items = onHook(h);
      const pid = sessions.get(h.session_id)?.pid;
      if (pid && items.length && trackedSet().has(pid)) { city(pid); fanOut(pid, items); }
      return;
    }
    if (parts[0] === 'api') {
      if (parts[1] === 'projects' && parts.length === 2) {
        const all = u.searchParams.get('all') === '1';
        const open = openSessions();
        const day0 = Date.now() - 14 * 86400e3;
        const sparkQ = db.prepare('SELECT CAST((ts - ?) / 86400000 AS INTEGER) d, COUNT(*) n FROM tasks WHERE project_id=? AND ts > ? GROUP BY d');
        const rows = listProjects(all).map(p => {
          let spark = null;
          if (p.tracked) { spark = new Array(14).fill(0); for (const r of sparkQ.all(day0, p.id, day0)) if (r.d >= 0 && r.d < 14) spark[r.d] = r.n; }
          return { ...p, spark, open: open.filter(s => s.pid === p.id).length,
            needs: open.filter(s => s.pid === p.id && s.state === 'needs-you').length, indexing: indexing.get(p.id) || null };
        });
        return send(res, 200, { projects: rows, summarizer: summarizerStatus() }, req);
      }
      const pid = parts[2];
      if (parts[1] === 'projects' && pid) {
        const proj = db.prepare('SELECT * FROM projects WHERE id=?').get(pid);
        if (!proj) return send(res, 404, { error: 'unknown project' }, req);
        if (parts[3] === 'track' && req.method === 'POST') {
          setTracked(pid, true);
          if (!indexing.has(pid)) {
            indexing.set(pid, { done: 0, total: 1 });
            setImmediate(() => {
              try { indexProject(pid, discover(), (d, n) => indexing.set(pid, { done: d, total: n })); }
              finally { indexing.delete(pid); cities.delete(pid); broadcast({ type: 'indexed', pid }); schedulePump(); }
            });
          }
          return send(res, 202, { ok: true }, req);
        }
        if (indexing.has(pid)) return send(res, 409, { indexing: indexing.get(pid) }, req);
        if (!proj.tracked) return send(res, 409, { untracked: true }, req);
        if (parts[3] === 'city') {
          const c = city(pid, u.searchParams.get('fresh') === '1');
          const { resolveTarget, ...rest } = c;
          return send(res, 200, rest, req);
        }
        if (parts[3] === 'timeline') return send(res, 200, timeline(pid), req);
        if (parts[3] === 'live') return send(res, 200, { sessions: openSessions(pid) }, req);
        if (parts[3] === 'task') return send(res, 200, taskDetail(parts[4]) || { error: 'not found' }, req);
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
    let f = path.join(DIST, u.pathname === '/' ? 'index.html' : u.pathname);
    if (!f.startsWith(DIST) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(DIST, 'index.html');
    if (!fs.existsSync(f)) { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('Run `npm run build` first, or use `npm run dev`.'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, { error: e.message }, req);
  }
});

const wss = new WebSocketServer({ server, path: '/ws' });
wss.on('error', () => {}); // ws re-emits the http server's errors; handled on `server` below
wss.on('connection', ws => {
  clients.add(ws);
  ws.on('message', m => { try { const j = JSON.parse(m); if (j.type === 'subscribe') ws.pid = j.pid || null; } catch {} });
  ws.on('close', () => clients.delete(ws));
});

server.on('error', e => {
  if (e.code === 'EADDRINUSE') { console.log(`Visualizer is already running on port ${PORT}`); process.exit(0); }
  throw e;
});
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Visualizer on http://127.0.0.1:${PORT}`);
  // catch up tracked projects that changed while we were down
  setImmediate(() => {
    for (const pid of trackedSet()) {
      indexing.set(pid, { done: 0, total: 1 });
      try { indexProject(pid, discovered, (d, n) => indexing.set(pid, { done: d, total: n })); } finally { indexing.delete(pid); }
    }
    schedulePump();
  });
});
