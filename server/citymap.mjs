// Builds the city for a project: districts, module blocks, file lots, warehouses
// for untracked data, outskirts for files outside the repo, and the harbor of
// external systems. Lots are persisted so the city does not reshuffle.
import path from 'node:path';
import fs from 'node:fs';
import { db, kvGet, kvSet } from './db.mjs';
import { scanProject, countFiles } from './codescan.mjs';
import { key, rel, norm, HOME, isTempPath, CLAUDE_DIR, baseName } from './paths.mjs';

const MAX_MODULES = 90;
const scans = new Map(); // pid -> scan (memory cache)

export function getScan(pid, root, maxAgeMs = 5 * 60e3) {
  let s = scans.get(pid);
  if (!s || Date.now() - s.scannedAt > maxAgeMs) { s = scanProject(root); scans.set(pid, s); }
  return s;
}
export function invalidateScan(pid) { const s = scans.get(pid); if (s) s.scannedAt = 0; }

const dirOf = p => { const i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i); };
const trunc = (d, D) => d ? d.split('/').slice(0, D).join('/') : '';
const districtOf = m => m ? m.split('/')[0] : '(root)';

function pickDepth(files) {
  let best = 1;
  for (let D = 1; D <= 6; D++) {
    const n = new Set(files.map(f => trunc(dirOf(f.p), D))).size;
    if (n <= MAX_MODULES) best = D; else break;
  }
  return best;
}

// Where a local path outside the repo goes: one outskirt per area.
function outskirtOf(abs) {
  const k = key(abs);
  if (k.startsWith(key(CLAUDE_DIR) + '/')) {
    const r = rel(CLAUDE_DIR, abs).split('/');
    return { id: 'claude/' + r[0], label: '~/.claude/' + r[0] };
  }
  if (isTempPath(abs)) return { id: 'scratch', label: 'Scratch & temp' };
  const r = rel(HOME, abs);
  if (r != null) {
    const seg = r.split('/');
    const area = seg.length > 2 ? seg.slice(0, 2).join('/') : seg[0];
    return { id: 'home/' + area.toLowerCase(), label: '~/' + area };
  }
  const seg = norm(abs).split('/');
  return { id: 'disk/' + seg.slice(0, 2).join('/').toLowerCase(), label: seg.slice(0, 2).join('/') };
}

function shelfPack(items, gap, targetW) {
  const sorted = [...items].sort((a, b) => b.h - a.h || b.w - a.w || a.name.localeCompare(b.name));
  let x = 0, z = 0, rowH = 0, W = 0;
  for (const it of sorted) {
    if (x > 0 && x + it.w > targetW) { x = 0; z += rowH + gap; rowH = 0; }
    it.x = x; it.z = z; x += it.w + gap; rowH = Math.max(rowH, it.h); W = Math.max(W, x - gap);
  }
  return { w: W, h: z + rowH };
}

function blockFor(n, warehouse) {
  if (warehouse) { const s = Math.round(2.5 + Math.log10(Math.max(1, n)) * 1.6); return { cols: s, rows: s }; }
  const cap = n + Math.max(1, Math.ceil(n * 0.2));
  const cols = Math.max(1, Math.ceil(Math.sqrt(cap)));
  return { cols, rows: Math.ceil(cap / cols) };
}
const PAD = 0.5;

function layoutCity(modules) {
  // modules: [{key, district, n, warehouse, files:[rel]}]
  const byDistrict = new Map();
  for (const m of modules) {
    const b = blockFor(m.n, m.warehouse);
    Object.assign(m, b, { w: b.cols + PAD * 2, h: b.rows + PAD * 2, name: m.key });
    if (!byDistrict.has(m.district)) byDistrict.set(m.district, []);
    byDistrict.get(m.district).push(m);
  }
  const districts = [];
  for (const [name, mods] of byDistrict) {
    const area = mods.reduce((s, m) => s + (m.w + 1.2) * (m.h + 1.2), 0);
    const size = shelfPack(mods, 1.2, Math.max(Math.sqrt(area) * 1.25, Math.max(...mods.map(m => m.w))));
    districts.push({ name, w: size.w + 2, h: size.h + 2, mods });
  }
  const total = districts.reduce((s, d) => s + (d.w + 3) * (d.h + 3), 0);
  const city = shelfPack(districts, 3, Math.max(Math.sqrt(total) * 1.2, Math.max(...districts.map(d => d.w))));
  const out = { districts: {}, modules: {}, w: city.w, h: city.h };
  for (const d of districts) {
    out.districts[d.name] = { x: d.x - city.w / 2, z: d.z - city.h / 2, w: d.w, h: d.h };
    for (const m of d.mods) {
      out.modules[m.key] = {
        x: d.x + 1 + m.x - city.w / 2, z: d.z + 1 + m.z - city.h / 2, w: m.w, h: m.h,
        cols: m.cols, rows: m.rows, district: d.name, warehouse: !!m.warehouse,
        lots: m.warehouse ? {} : Object.fromEntries(m.files.map((f, i) => [f, i])),
      };
    }
  }
  return out;
}

// Reuse the saved layout when every module still fits; otherwise lay out anew.
function stableLayout(pid, D, modules) {
  const saved = kvGet('layout:' + pid);
  if (saved && saved.D === D) {
    const keys = new Set(modules.map(m => m.key));
    const same = Object.keys(saved.modules).length === keys.size && [...keys].every(k => saved.modules[k]);
    const fits = same && modules.every(m => m.warehouse || m.n <= saved.modules[m.key].cols * saved.modules[m.key].rows);
    if (fits) {
      let changed = false;
      for (const m of modules) {
        if (m.warehouse) continue;
        const sm = saved.modules[m.key];
        const want = new Set(m.files);
        for (const f of Object.keys(sm.lots)) if (!want.has(f)) { delete sm.lots[f]; changed = true; }
        const used = new Set(Object.values(sm.lots));
        let free = 0;
        for (const f of m.files) if (!(f in sm.lots)) { while (used.has(free)) free++; sm.lots[f] = free; used.add(free); changed = true; }
      }
      if (changed) kvSet('layout:' + pid, saved);
      return saved;
    }
  }
  const lay = { D, ...layoutCity(modules) };
  kvSet('layout:' + pid, lay);
  return lay;
}

const KINDS = ['prompt', 'read', 'write', 'search', 'cmd', 'touch', 'remote', 'spawn', 'skill', 'ask', 'other'];
export const KIND_INDEX = Object.fromEntries(KINDS.map((k, i) => [k, i]));

const HUES = [205, 160, 32, 280, 340, 50, 190, 120, 255, 15, 300, 90, 230, 175, 0, 140];

export function buildCity(pid) {
  const proj = db.prepare('SELECT * FROM projects WHERE id=?').get(pid);
  if (!proj) return null;
  const root = proj.root;
  const scan = getScan(pid, root);
  const inv = scan.files;
  const invByKey = new Map(inv.map(f => [f.p.toLowerCase(), f]));
  const trackedDirs = new Set();
  for (const f of inv) { let d = dirOf(f.p); while (d) { trackedDirs.add(d.toLowerCase()); d = dirOf(d); } }
  const D = pickDepth(inv);

  // classify every event path once
  const pathRows = db.prepare(`SELECT path, COUNT(*) n, SUM(kind='write') w, SUM(kind IN ('read','search','touch')) r, MAX(ts) last
    FROM events WHERE project_id=? AND path IS NOT NULL GROUP BY path`).all(pid);
  const pathTarget = new Map(); // event path -> {type, id}
  const warehouses = new Map(); // relKey -> {n, label}
  const outskirts = new Map();
  const fileStats = new Map();
  for (const r of pathRows) {
    const rp = rel(root, r.path);
    if (rp === null) {
      const o = outskirtOf(r.path);
      const cur = outskirts.get(o.id) || { ...o, n: 0, paths: new Set() };
      cur.n += r.n; cur.paths.add(key(r.path)); outskirts.set(o.id, cur);
      pathTarget.set(r.path, { type: 'x', id: 'local:' + o.id });
      continue;
    }
    const lk = rp.toLowerCase();
    const f = invByKey.get(lk);
    if (f) {
      const s = fileStats.get(f.p) || { w: 0, r: 0, last: 0 };
      s.w += r.w; s.r += r.r; s.last = Math.max(s.last, r.last); fileStats.set(f.p, s);
      pathTarget.set(r.path, { type: 'f', id: f.p });
      continue;
    }
    if (lk === '' ) { pathTarget.set(r.path, { type: 'root' }); continue; }
    if (trackedDirs.has(lk)) { pathTarget.set(r.path, { type: 'dir', id: rp }); continue; }
    // untracked: the first path prefix that is not a tracked directory is the warehouse
    const seg = rp.split('/');
    const dep = seg.findIndex(s => s === 'node_modules' || s === '.git' || s === '__pycache__' || s === '.venv');
    if (dep >= 0) { pathTarget.set(r.path, { type: 'dir', id: seg.slice(0, dep).join('/') }); continue; }
    let i = 0; while (i < seg.length - 1 && trackedDirs.has(seg.slice(0, i + 1).join('/').toLowerCase())) i++;
    const wk = seg.slice(0, i + 1).join('/');
    const isFileLeaf = i === seg.length - 1 && /\.[^/]+$/.test(wk);
    const whKey = isFileLeaf ? (dirOf(wk) || '(root)') + '/*' : wk;
    const cur = warehouses.get(whKey.toLowerCase()) || { key: whKey, n: 0, paths: new Set() };
    cur.n += r.n; cur.paths.add(lk); warehouses.set(whKey.toLowerCase(), cur);
    pathTarget.set(r.path, { type: 'm', id: '#wh:' + whKey });
  }

  // modules: code modules + warehouses (only those with real traffic)
  const modMap = new Map();
  for (const f of inv) {
    const mk = trunc(dirOf(f.p), D);
    if (!modMap.has(mk)) modMap.set(mk, { key: mk, district: districtOf(mk), files: [], warehouse: false });
    modMap.get(mk).files.push(f.p);
  }
  const whCounts = kvGet('whcount:' + pid) || {};
  const whList = [...warehouses.values()].filter(w => w.n >= 3).sort((a, b) => b.n - a.n).slice(0, 24);
  for (const w of whList) {
    const mk = '#wh:' + w.key;
    const dirKey = w.key.endsWith('/*') ? null : w.key;
    if (dirKey && whCounts[dirKey] == null) {
      const c = countFiles(path.join(root, dirKey));
      whCounts[dirKey] = c.n + (c.partial ? '+' : '');
    }
    const files = dirKey ? parseInt(whCounts[dirKey], 10) || w.paths.size : w.paths.size;
    modMap.set(mk, { key: mk, district: districtOf(w.key.split('/')[0] === '(root)' ? '' : w.key), files: [], n: files,
      warehouse: true, label: (w.key.split('/').pop() === '*' ? dirOf(w.key) + ' (loose files)' : w.key), onDisk: dirKey ? whCounts[dirKey] : null });
  }
  kvSet('whcount:' + pid, whCounts);
  // warehouse paths dropped from the top list fall back to their district
  for (const [p, t] of pathTarget) if (t.type === 'm' && !modMap.has(t.id)) pathTarget.set(p, { type: 'dir', id: districtOf(t.id.slice(4)) });

  const modules = [...modMap.values()].map(m => ({ ...m, n: m.warehouse ? m.n : m.files.length, files: m.files.sort() }));
  const lay = stableLayout(pid, D, modules);

  // assemble arrays with indices
  const districtNames = Object.keys(lay.districts).sort();
  const districts = districtNames.map((name, i) => ({ id: name, name, hue: HUES[i % HUES.length], ...lay.districts[name] }));
  const dIdx = new Map(districtNames.map((n, i) => [n, i]));
  const subsys = kvGet('subsys:' + pid) || {};
  const modKeys = Object.keys(lay.modules).sort();
  const mIdx = new Map(modKeys.map((k, i) => [k, i]));
  const modulesOut = modKeys.map(k => {
    const m = lay.modules[k], src = modMap.get(k);
    return { id: k, district: dIdx.get(m.district), x: m.x, z: m.z, w: m.w, h: m.h, cols: m.cols, rows: m.rows,
      warehouse: m.warehouse, label: src?.label || k || '(root)', files: src ? (src.warehouse ? src.n : src.files.length) : 0, onDisk: src?.onDisk ?? null,
      desc: subsys[k]?.desc || null, title: subsys[k]?.name || null };
  });
  const files = [];
  const fIdx = new Map();
  for (const k of modKeys) {
    const m = lay.modules[k]; if (m.warehouse) continue;
    for (const [p, lot] of Object.entries(m.lots)) {
      const f = invByKey.get(p.toLowerCase()); if (!f) continue;
      const s = fileStats.get(f.p) || { w: 0, r: 0, last: 0 };
      fIdx.set(f.p, files.length);
      files.push({ p: f.p, m: mIdx.get(k), lot, x: m.x + PAD + (lot % m.cols) + 0.5, z: m.z + PAD + Math.floor(lot / m.cols) + 0.5,
        kind: f.kind, size: f.size, born: f.born, churn: f.churn, w: s.w, r: s.r, last: s.last || null });
    }
  }

  // harbor: remote systems + local outskirts
  const remoteRows = db.prepare(`SELECT target, COUNT(*) n, SUM(inferred) inf, MIN(ts) first, MAX(ts) last FROM events
    WHERE project_id=? AND kind IN ('remote','skill') AND target IS NOT NULL GROUP BY target ORDER BY n DESC`).all(pid);
  const ext = [];
  const remoteTop = remoteRows.slice(0, 26);
  for (const r of remoteTop) ext.push({ id: 'remote:' + r.target, label: r.target, type: /^\d|\./.test(r.target) && r.target !== 'web search' ? 'host' : 'service', n: r.n, first: r.first, last: r.last });
  if (remoteRows.length > remoteTop.length) ext.push({ id: 'remote:*', label: `${remoteRows.length - remoteTop.length} more systems`, type: 'service', n: remoteRows.slice(26).reduce((s, r) => s + r.n, 0) });
  const localTop = [...outskirts.values()].sort((a, b) => b.n - a.n).slice(0, 10);
  for (const o of localTop) ext.push({ id: 'local:' + o.id, label: o.label, type: 'local', n: o.n });
  // ring placement around the city: remote along the back edges, local along the right edge
  const minX = -lay.w / 2, minZ = -lay.h / 2, maxX = lay.w / 2, maxZ = lay.h / 2;
  const remote = ext.filter(e => e.type !== 'local'), local = ext.filter(e => e.type === 'local');
  const backLen = (maxX - minX) + (maxZ - minZ);
  remote.forEach((e, i) => {
    const t = (i + 0.5) / Math.max(remote.length, 1) * backLen;
    if (t < maxX - minX) { e.x = minX + t; e.z = minZ - 7; } else { e.x = minX - 7; e.z = minZ + (t - (maxX - minX)); }
  });
  local.forEach((e, i) => { e.x = maxX + 7; e.z = minZ + (i + 0.5) / Math.max(local.length, 1) * (maxZ - minZ); });
  const xIdx = new Map(ext.map((e, i) => [e.id, i]));

  // module-level dependency roads
  const fileEdges = [];
  const modEdge = new Map();
  for (const [a, b] of scan.edges) {
    const i = fIdx.get(a), j = fIdx.get(b);
    if (i == null || j == null) continue;
    fileEdges.push([i, j]);
    const ma = files[i].m, mb = files[j].m;
    if (ma !== mb) { const k = ma < mb ? ma + ',' + mb : mb + ',' + ma; modEdge.set(k, (modEdge.get(k) || 0) + 1); }
  }

  // A path first seen after this city was built (live events): nearest known place.
  const classifyNew = (p) => {
    const rp = rel(root, p);
    if (rp === null) { const o = outskirtOf(p); return { type: 'x', id: 'local:' + o.id }; }
    const f = invByKey.get(rp.toLowerCase());
    if (f) return { type: 'f', id: f.p };
    let d = rp; while (d && !trackedDirs.has(d.toLowerCase())) d = dirOf(d);
    return { type: 'dir', id: d };
  };

  const resolveTarget = (row) => {
    // returns [type, index]: 0 file, 1 module, 2 district, 3 external, -1 none
    if (row.kind === 'remote' || row.kind === 'skill') {
      const i = xIdx.get('remote:' + row.target) ?? xIdx.get('remote:*');
      return i == null ? [-1, -1] : [3, i];
    }
    if (!row.path) return [-1, -1];
    let t = pathTarget.get(row.path);
    if (!t) { t = classifyNew(row.path); pathTarget.set(row.path, t); }
    if (t.type === 'f') return fIdx.has(t.id) ? [0, fIdx.get(t.id)] : [-1, -1];
    if (t.type === 'm') return mIdx.has(t.id) ? [1, mIdx.get(t.id)] : [-1, -1];
    if (t.type === 'x') return xIdx.has(t.id) ? [3, xIdx.get(t.id)] : [-1, -1];
    if (t.type === 'dir') {
      const mk = trunc(t.id, D);
      if (mIdx.has(mk)) return [1, mIdx.get(mk)];
      const d = dIdx.get(districtOf(t.id)); return d == null ? [-1, -1] : [2, d];
    }
    return [-1, -1];
  };

  return {
    project: { id: pid, name: proj.name, root, isGit: scan.isGit, depth: D, w: lay.w, h: lay.h },
    districts, modules: modulesOut, files, externals: ext,
    modEdges: [...modEdge].map(([k, w]) => [...k.split(',').map(Number), w]),
    fileEdges, commits: scan.commits, resolveTarget,
  };
}

export { KINDS };
