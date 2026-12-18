// The task box's project list (the picker in board.ts): folders the user adds by browsing, and
// projects they take off it. Taking one off only hides it from the picker: its sessions, history
// and tracking stay (sessions are never deleted). kv `pick-added` / `pick-hidden` hold project ids.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { db, kvGet, kvSet } from './db.mjs';
import { norm, projectId, baseName, isWin } from './paths.mjs';
import { setTracked } from './indexer.mjs';

export const pickAdded = () => new Set(kvGet('pick-added') || []);
export const pickHidden = () => new Set(kvGet('pick-hidden') || []);

// The folders inside one folder, for the browse dialog. No dir: the home folder. On Windows the
// drives stand above a drive's root (dir '' = the list of drives).
export function browseDir(dir) {
  const home = norm(os.homedir());
  if (dir === '' && isWin) return { dir: '', parent: null, home, dirs: drives() };
  const at = norm(path.resolve(dir || os.homedir()));
  let st; try { st = fs.statSync(at); } catch { return { error: 'no such folder' }; }
  if (!st.isDirectory()) return { error: 'not a folder' };
  let names = [];
  try {
    names = fs.readdirSync(at, { withFileTypes: true })
      .filter(d => d.isDirectory() && !/^(\$|System Volume Information$|node_modules$)/i.test(d.name))
      .map(d => d.name).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  } catch (e) { return { error: e.code === 'EPERM' || e.code === 'EACCES' ? 'no access to this folder' : e.message }; }
  const up = norm(path.dirname(at));
  const parent = up === at ? (isWin ? '' : null) : up;
  return { dir: at, parent, home, dirs: names.map(n => ({ name: n, path: norm(path.join(at, n)) })) };
}

function drives() {
  const out = [];
  for (let c = 65; c <= 90; c++) {
    const d = String.fromCharCode(c) + ':/';
    try { fs.accessSync(d); out.push({ name: d.slice(0, 2), path: d }); } catch {}
  }
  return out;
}

// Puts a folder on the list: a project row (if no session ran there yet), tracked, shown.
export function addProject(root) {
  const at = norm(path.resolve(String(root || '')));
  if (!root) return { error: 'no folder given' };
  let st; try { st = fs.statSync(at); } catch { return { error: 'no such folder' }; }
  if (!st.isDirectory()) return { error: 'not a folder' };
  if (path.dirname(at) === at || norm(path.dirname(at)) === at) return { error: 'pick a project folder, not a whole drive' };
  if (at.toLowerCase() === norm(os.homedir()).toLowerCase()) return { error: 'pick a project folder, not your home folder' };
  const id = projectId(at);
  db.prepare('INSERT INTO projects(id, root, name, bytes) VALUES(?,?,?,0) ON CONFLICT(id) DO NOTHING').run(id, at, baseName(at));
  setTracked(id, true);
  const added = pickAdded(); added.add(id); kvSet('pick-added', [...added]);
  const hidden = pickHidden(); if (hidden.delete(id)) kvSet('pick-hidden', [...hidden]);
  const p = db.prepare('SELECT id, name, root FROM projects WHERE id=?').get(id);
  return { project: p };
}

// Takes a project off the list (asked for in a dialog first, board.ts). Nothing is deleted.
export function removeProject(pid) {
  if (!db.prepare('SELECT 1 FROM projects WHERE id=?').get(pid)) return { error: 'unknown project' };
  const hidden = pickHidden(); hidden.add(pid); kvSet('pick-hidden', [...hidden]);
  const added = pickAdded(); if (added.delete(pid)) kvSet('pick-added', [...added]);
  return { ok: true };
}
