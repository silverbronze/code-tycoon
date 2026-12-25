// A project's folder was renamed or moved: everything kept about it goes along.
//
// A project's id is its folder path, so after a rename its history, tasks, tracking, ship
// recipe and git sync hung on a folder that no longer exists. `code-tycoon move <old> <new>`
// queues the move (kv moves-pending) and the server applies it when it starts, before any
// module reads the database (moves-apply.mjs): first every stored path in one transaction,
// then what lives on disk (git worktrees and their links, the backup list).
// Transcripts are Claude Code's own and stay where they are; they name the old folder for
// good, so the pair is kept (kv moves) and norm() reads an old path as the new one.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { db, tx, kvGet, kvSet } from './db.mjs';
import { DATA_DIR, isWin, norm, baseName, setMoves } from './paths.mjs';
import { plugs } from './plugs.mjs';

const PENDING = 'moves-pending', DONE = 'moves';
const fold = s => isWin ? s.toLowerCase() : s;
const isLink = p => { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } };
const isDir = p => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
export const within = (root, p) => fold(p) === fold(root) || fold(p).startsWith(fold(root) + '/');

// A path at or under `from`, moved to `to`, in the spelling it came in (slashes, and the
// lowercase of a project id); anything else comes back as it is.
export function movePath(s, from, to) {
  if (typeof s !== 'string' || s.length < from.length || /[\r\n]/.test(s)) return s;
  const f = s.replace(/\\/g, '/');
  if (!within(from, f)) return s;
  let head = to;
  if (isWin && s === s.toLowerCase()) head = head.toLowerCase();
  if (s.includes('\\')) head = head.replace(/\//g, '\\');
  return head + s.slice(from.length);
}

// what people and models wrote stays as they wrote it
const WORDS = new Set(['text', 'prompt', 'question', 'answer', 'why', 'summary', 'error', 'tldr', 'title']);
export function moveDeep(v, from, to, k = null) {
  if (typeof v === 'string') return WORDS.has(k) ? v : movePath(v, from, to);
  if (Array.isArray(v)) return v.map(x => moveDeep(x, from, to, k));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([n, x]) => [movePath(n, from, to), moveDeep(x, from, to, n)]));
  return v;
}

// why a move can't be made, or null
export function checkMove(from, to) {
  if (!from || !to) return 'two folders are needed: the old one and the new one';
  if (fold(from) === fold(to)) return 'the old and the new folder are the same';
  if (within(from, to) || within(to, from)) return 'one folder is inside the other';
  if (!isDir(to)) return `${to} is not a folder`;
  if (isDir(from) && !isLink(from)) return `${from} still exists; rename or move the folder first`;
  if (!db.prepare('SELECT id FROM projects').all().some(r => within(from, r.id))) return `no project is known at ${from}`;
  return null;
}

export function queueMove(oldDir, newDir) {
  const from = norm(oldDir), to = norm(newDir), why = checkMove(from, to);
  if (why) return { error: why };
  kvSet(PENDING, [...(kvGet(PENDING) || []).filter(m => fold(m.from) !== fold(from)), { from, to }]);
  return { from, to };
}

export const hasBoard = () => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='board'").get();
export function moveRows(from, to) {
  const mv = s => movePath(s, from, to);
  db.function('moved', { deterministic: true }, mv);
  for (const old of db.prepare('SELECT * FROM projects').all()) {
    const id = mv(old.id);
    if (id === old.id) continue;
    // sessions already started in the new folder made a project of their own: the old one takes its place
    const now = db.prepare('SELECT tracked FROM projects WHERE id=?').get(id);
    db.prepare('DELETE FROM projects WHERE id=?').run(id);
    const root = mv(old.root);
    db.prepare('UPDATE projects SET id=?, root=?, name=?, tracked=? WHERE id=?')
      .run(id, root, old.root && old.name === baseName(old.root) ? baseName(root) : old.name, old.tracked || now?.tracked ? 1 : 0, old.id);
  }
  for (const [t, c] of [['transcripts', 'project_id'], ['sessions', 'project_id'], ['sessions', 'cwd'], ['tasks', 'project_id'], ['events', 'project_id'],
    ['events', 'path'], ['alerts', 'project_id'], ['alerts', 'path'], ['usage', 'project_id'], ['compactions', 'project_id']])
    db.exec(`UPDATE ${t} SET ${c}=moved(${c}) WHERE ${c} IS NOT NULL AND moved(${c})<>${c}`);
  for (const { k, v } of db.prepare('SELECT k, v FROM kv').all()) {
    if (k === PENDING || k === DONE) continue;
    const i = k.indexOf(':') + 1, nk = i ? k.slice(0, i) + mv(k.slice(i)) : k;
    let o; try { o = JSON.parse(v); } catch { continue; }
    let nv = JSON.stringify(moveDeep(o, from, to));
    if (k === 'tracked') nv = JSON.stringify([...new Set(JSON.parse(nv))]);
    if (nk === k && nv === JSON.stringify(o)) continue;
    db.prepare('DELETE FROM kv WHERE k=?').run(k);
    db.prepare('INSERT INTO kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(nk, nv);
  }
  // a board's tasks move along in every version, also one without a board: they are the user's
  if (hasBoard()) {
    for (const { id, v } of db.prepare('SELECT id, v FROM board').all()) {
      const nv = JSON.stringify(moveDeep(JSON.parse(v), from, to));
      if (nv !== v) db.prepare('UPDATE board SET v=? WHERE id=?').run(nv, id);
    }
  }
  // folders moved before that ended up here move on with it; a folder moved back is itself again
  const done = (kvGet(DONE) || []).map(m => ({ from: m.from, to: mv(m.to) })).filter(m => fold(m.from) !== fold(to) && fold(m.from) !== fold(from));
  kvSet(DONE, [...done, { from, to }]);
}

export const git = (cwd, args) => { try { return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, timeout: 60e3, stdio: ['ignore', 'pipe', 'pipe'] }).trim(); } catch { return null; } };

// Worktrees and the main folder name each other by full path: all of them still said the old
// folder. The links in a board task's worktree are boardmoves.mjs's (plugs.afterMove).
function fixWorktrees(from, to) {
  const admin = path.join(to, '.git', 'worktrees');
  const dirs = [];
  let names = []; try { names = fs.readdirSync(admin); } catch {}
  for (const n of names) {
    try {
      const dir = path.dirname(movePath(fs.readFileSync(path.join(admin, n, 'gitdir'), 'utf8').trim(), from, to));
      if (fs.existsSync(dir)) dirs.push(dir);
    } catch {}
  }
  if (names.length) git(to, ['worktree', 'repair', ...dirs]);
}

function fixProtect(from, to) {
  const f = path.join(DATA_DIR, 'protect.json');
  let s; try { s = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return; }
  const projects = {};
  // the moved record goes in last: it knows what was pushed, one made in the new folder doesn't
  const moved = Object.entries(s.projects || {}).sort((a, b) => Number(within(from, a[0])) - Number(within(from, b[0])));
  for (const [k, r] of moved) projects[movePath(k, from, to)] = moveDeep(r, from, to);
  fs.writeFileSync(f, JSON.stringify({ ...s, projects }, null, 2));
}

// the queued moves; one that can no longer be made is dropped with a line in the log
export function applyMoves() {
  const out = [];
  for (const { from, to } of kvGet(PENDING) || []) {
    const why = checkMove(from, to);
    if (why) { console.warn(`[move] ${from} -> ${to}: not moved, ${why}`); out.push({ from, to, error: why }); continue; }
    tx(() => moveRows(from, to));
    setMoves(kvGet(DONE));
    for (const fix of [fixWorktrees, plugs.afterMove, fixProtect].filter(Boolean)) try { fix(from, to); } catch (e) { console.warn(`[move] ${to}: ${e.message}`); }
    console.log(`[move] ${from} -> ${to}`);
    out.push({ from, to });
  }
  if (out.length) kvSet(PENDING, []);
  return out;
}

// ids a project had before (the browser keeps some things per id)
export const formerIds = pid => (kvGet(DONE) || []).filter(m => fold(m.to) === pid).map(m => fold(m.from));
