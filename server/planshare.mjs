// How much of the subscription's weekly limit each project used: the numbers people on a plan
// care about, instead of API list prices they never pay.
//
// The usage endpoint (limits.mjs) gives one figure for the whole account: "49% of this week".
// Plan limits weigh model and tokens much as list prices do, so the week's API-equivalent cost of
// every Claude Code call on that login is the denominator, and a project's share of it times the
// percentage is its share of the week. `perDollar` (percent of the week per API-equivalent dollar)
// turns any other dollar figure on the page (coaching, $ per landed task) into the same unit.
//
// Only the config folder the limits are read from counts (its login is that account). Tracked
// projects come from the usage table; untracked folders are read from their transcripts in the
// background, so the shares add up to the real percentage. Use on claude.ai outside Claude Code
// also fills the limit but has no transcript, so the shares are upper bounds.
import fs from 'node:fs';
import path from 'node:path';
import { db } from './db.mjs';
import { CLAUDE_DIRS, slugFor, formerSlugs, key } from './paths.mjs';
import { accountLimits } from './limits.mjs';
import { costOf } from './prices.mjs';

const isWin = process.platform === 'win32';
const WEEK = 7 * 86400e3;
const EVERY = 60e3;

let result = null, at = 0, running = null;
const files = new Map(); // transcript file -> { off }
const msgs = new Map();  // message id -> { ts, cost, pid } (untracked folders only)

function limitDir() {
  const want = key(process.env.CLAUDE_CONFIG_DIR || CLAUDE_DIRS.find(c => c.isDefault)?.dir || '');
  return CLAUDE_DIRS.find(c => key(c.dir) === want) || CLAUDE_DIRS[0] || null;
}

// The week's calls of untracked folders, read where each transcript file left off.
async function scanUntracked(dir, start, tracked) {
  const slugPid = new Map(db.prepare('SELECT id, root FROM projects WHERE root IS NOT NULL').all().flatMap(r => [slugFor(r.root).toLowerCase(), ...formerSlugs(r.root)].map(s => [s, r.id])));
  let folders = [];
  try { folders = fs.readdirSync(dir.projects, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name); } catch { return; }
  for (const name of folders) {
    const pid = slugPid.get(name.toLowerCase()) || 'folder:' + name;
    if (tracked.has(pid)) continue;
    const base = path.join(dir.projects, name), list = [];
    try {
      for (const e of fs.readdirSync(base, { withFileTypes: true })) {
        if (e.isFile() && e.name.endsWith('.jsonl')) list.push(path.join(base, e.name));
        else if (e.isDirectory()) try { for (const s of fs.readdirSync(path.join(base, e.name, 'subagents'))) if (s.endsWith('.jsonl')) list.push(path.join(base, e.name, 'subagents', s)); } catch {}
      }
    } catch { continue; }
    for (const f of list) {
      let st; try { st = fs.statSync(f); } catch { continue; }
      if (st.mtimeMs < start) continue;
      const seen = files.get(f) || { off: 0 };
      if (st.size < seen.off) seen.off = 0;
      if (st.size === seen.off) continue;
      await readFrom(f, seen, st.size, pid, start);
      files.set(f, seen);
    }
  }
}

async function readFrom(file, seen, size, pid, start) {
  let fh;
  try {
    fh = await fs.promises.open(file, 'r');
    const CH = 4 << 20;
    let rest = '';
    while (seen.off + Buffer.byteLength(rest) < size) {
      const pos = seen.off + Buffer.byteLength(rest);
      const buf = Buffer.alloc(Math.min(CH, size - pos));
      const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
      if (!bytesRead) break;
      const text = rest + buf.toString('utf8', 0, bytesRead);
      const cut = text.lastIndexOf('\n');
      if (cut < 0) { rest = text; continue; }
      for (const line of text.slice(0, cut).split('\n')) {
        if (!line.includes('"usage"')) continue;
        let o; try { o = JSON.parse(line); } catch { continue; }
        const m = o.message;
        if (o.type !== 'assistant' || !m?.usage || !/^claude/.test(m.model || '')) continue;
        const ts = Date.parse(o.timestamp);
        if (!(ts >= start)) continue;
        const id = m.id || o.uuid, cost = costOf(m.model, m.usage);
        const was = msgs.get(id);
        if (!was || was.cost < cost) msgs.set(id, { ts, cost, pid });
      }
      seen.off += Buffer.byteLength(text.slice(0, cut + 1));
      rest = text.slice(cut + 1);
      await new Promise(r => setImmediate(r)); // a first read can be hundreds of MB: let requests through
    }
  } catch {} finally { await fh?.close().catch(() => {}); }
}

async function refresh() {
  const lim = accountLimits();
  const week = lim?.limits?.find(l => l.kind === 'weekly_all');
  if (!week || !week.resets) {
    // no plan login (an API key): dollars are the honest unit. Not answered yet: ask again soon.
    const noLogin = !lim?.limits?.length && /no Claude login/.test(lim?.error || '');
    if (!noLogin) at = Date.now() - EVERY + 5e3;
    if (!result || result.mode !== 'plan') result = { mode: noLogin ? 'api' : 'unknown', error: lim?.error || null };
    return;
  }
  const dir = limitDir();
  const start = week.resets - WEEK;
  const tracked = new Set(db.prepare('SELECT id FROM projects WHERE tracked=1').all().map(r => r.id));
  const by = {};
  if (dir) {
    const prefix = dir.projects + path.sep;
    const rows = db.prepare(`SELECT u.project_id pid, SUM(u.cost) c FROM usage u
      JOIN (SELECT DISTINCT session_id FROM transcripts WHERE agent_id IS NULL AND ${isWin ? 'lower(substr(file, 1, $n))' : 'substr(file, 1, $n)'} = $prefix) t ON t.session_id = u.session_id
      WHERE u.ts >= $start AND u.model LIKE 'claude%' GROUP BY u.project_id`).all({ n: prefix.length, prefix: isWin ? prefix.toLowerCase() : prefix, start });
    for (const r of rows) if (tracked.has(r.pid)) by[r.pid] = r.c;
    await scanUntracked(dir, start, tracked);
  }
  for (const [id, m] of msgs) {
    if (m.ts < start) { msgs.delete(id); continue; }
    if (!tracked.has(m.pid)) by[m.pid] = (by[m.pid] || 0) + m.cost;
  }
  const cost = Object.values(by).reduce((a, b) => a + b, 0);
  const perDollar = cost >= 0.5 ? week.percent / cost : null;
  const projects = {};
  for (const [pid, c] of Object.entries(by)) if (!pid.startsWith('folder:')) projects[pid] = { cost: c, pct: perDollar ? c * perDollar : null };
  const others = Object.entries(by).filter(([pid]) => pid.startsWith('folder:') || !tracked.has(pid)).reduce((a, [, c]) => a + c, 0);
  result = { mode: 'plan', plan: lim.plan || null, percent: week.percent, start, resets: week.resets, cost, perDollar,
    session: lim.limits.find(l => l.kind === 'session') || null, untrackedPct: perDollar ? others * perDollar : null,
    stale: !!lim.stale, projects };
}

// Never waits: the last answer, refreshed in the background once a minute.
export function planUsage() {
  if (!running && Date.now() - at > EVERY) {
    at = Date.now();
    running = refresh().catch(e => { console.warn('[planshare]', e.message); }).finally(() => { running = null; });
  }
  return result;
}

// for a page that has nothing yet
export async function planUsageNow() {
  planUsage();
  if (running && (!result || result.mode === 'unknown')) await Promise.race([running, new Promise(r => setTimeout(r, 8e3))]);
  return result;
}
