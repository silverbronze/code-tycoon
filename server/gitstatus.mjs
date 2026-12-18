// Where a session's or a task's folder stands in git, for the line on its page (web/src/gitchip.ts):
// the branch, what is not committed, what is not pushed or not pulled, and for a worktree what its
// branch has that the main folder's branch does not. Read only: no fetch (so "to pull" is as of the
// last one), and no optional locks, or it would get in the way of a session that commits right now.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const FILES = 60; // listed by name; the count is of all
const FRESH = 2000;
const AFFECTED = 300, TREES = 20; // the same for the popup's file tree, and how many worktrees it reads

function git(cwd, args) {
  return new Promise(res => execFile('git', ['--no-optional-locks', '-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, timeout: 15e3, maxBuffer: 32 << 20, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
    (e, out, err) => res({ ok: !e, out: String(out || ''), err: String(err || '') })));
}

// git status --porcelain=v2 --branch -z
export function parseStatus(out, max = FILES) {
  const r = { branch: null, born: true, upstream: null, ahead: 0, behind: 0, changed: 0, conflicts: 0, files: [] };
  const rec = out.split('\0');
  for (let i = 0; i < rec.length; i++) {
    const l = rec[i];
    if (l.startsWith('# branch.oid ')) r.born = l.slice(13) !== '(initial)';
    else if (l.startsWith('# branch.head ')) r.branch = l.slice(14) === '(detached)' ? null : l.slice(14);
    else if (l.startsWith('# branch.upstream ')) r.upstream = l.slice(18);
    else if (l.startsWith('# branch.ab ')) { const m = /\+(\d+) -(\d+)/.exec(l); if (m) { r.ahead = +m[1]; r.behind = +m[2]; } }
    else {
      // a path may hold spaces: it is what stands after the fixed number of fields
      const at = { 1: 8, 2: 9, u: 10, '?': 1 }[l[0]];
      if (!at || l[1] !== ' ') continue;
      const p = l.split(' '), file = p.slice(at).join(' ');
      if (l[0] === '2') i++; // a rename's old path is the next record
      const how = l[0] === '?' ? 'new' : l[0] === 'u' ? 'conflict' : l[0] === '2' ? 'renamed' : /D/.test(p[1]) ? 'deleted' : p[1][0] === 'A' ? 'new' : 'changed';
      r.changed++;
      if (how === 'conflict') r.conflicts++;
      if (r.files.length < max) r.files.push({ how, path: file });
    }
  }
  return r;
}

async function read(dir) {
  const [st, where, rem] = await Promise.all([
    git(dir, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all']),
    git(dir, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir', '--show-toplevel']),
    git(dir, ['remote']),
  ]);
  if (!st.ok || !where.ok) return { repo: false, dir, why: /not a git repository/i.test(st.err + where.err) ? 'Not a git repository' : 'git did not answer' };
  const s = parseStatus(st.out), [gitDir, common, top] = where.out.split('\n').map(l => l.trim());
  const has = f => fs.existsSync(path.join(gitDir, f));
  const r = { repo: true, dir, top, ...s, remotes: rem.ok ? rem.out.split('\n').map(l => l.trim()).filter(Boolean) : [], base: null, ahead2: 0, behind2: 0, last: null,
    doing: has('rebase-merge') || has('rebase-apply') ? 'rebase' : has('MERGE_HEAD') ? 'merge' : has('CHERRY_PICK_HEAD') ? 'cherry-pick' : null };
  if (!s.born) return r;
  const log = await git(dir, ['log', '-1', '--format=%h%x00%ct%x00%s']);
  if (log.ok) { const [sha, at, subject] = log.out.trim().split('\0'); r.last = { sha, at: at * 1000, subject }; }
  // a linked worktree: against the branch the main folder is on
  if (path.resolve(gitDir) !== path.resolve(common)) {
    const head = /^ref: refs\/heads\/(.+)/.exec((() => { try { return fs.readFileSync(path.join(common, 'HEAD'), 'utf8'); } catch { return ''; } })())?.[1]?.trim();
    const n = head && head !== s.branch ? await git(dir, ['rev-list', '--left-right', '--count', `HEAD...refs/heads/${head}`]) : null;
    if (n?.ok) { const [a, b] = n.out.trim().split(/\s+/).map(Number); Object.assign(r, { base: head, ahead2: a, behind2: b }); }
  }
  return r;
}

// git diff --name-status -z
export function parseNames(out) {
  const rec = out.split('\0'), files = [];
  for (let i = 0; i + 1 < rec.length; i++) {
    const c = rec[i][0], moved = c === 'R' || c === 'C';
    if (moved) i++; // the old path comes first
    files.push({ how: c === 'A' || c === 'C' ? 'new' : c === 'D' ? 'deleted' : c === 'R' ? 'renamed' : 'changed', path: rec[++i] });
  }
  return files;
}
// git worktree list --porcelain, the main folder first
export function parseTrees(out) {
  return out.split(/\r?\n\r?\n/).map(b => {
    const f = k => new RegExp('^' + k + ' (.+)$', 'm').exec(b)?.[1].trim() || null;
    return { dir: f('worktree'), branch: f('branch')?.replace(/^refs\/heads\//, '') || null, gone: /^prunable/m.test(b), bare: /^bare/m.test(b) };
  }).filter(t => t.dir && !t.gone && !t.bare);
}
// every file a folder's work touches: not committed yet, and for a worktree also what its branch
// committed since it left the main folder's branch. open: not committed
async function affected(dir, base) {
  const [st, diff] = await Promise.all([
    git(dir, ['status', '--porcelain=v2', '-z', '--untracked-files=all']),
    base ? git(dir, ['diff', '--name-status', '-M', '-z', `refs/heads/${base}...HEAD`]) : null,
  ]);
  if (!st.ok) return null;
  const s = parseStatus(st.out, Infinity), by = new Map();
  if (diff?.ok) for (const f of parseNames(diff.out)) by.set(f.path, { ...f, open: false });
  for (const f of s.files) by.set(f.path, { ...f, how: f.how === 'changed' && by.get(f.path)?.how === 'new' ? 'new' : f.how, open: true });
  return { changed: s.changed, files: [...by.values()].sort((a, b) => a.path < b.path ? -1 : 1) };
}
const same = (a, b) => { const n = p => path.resolve(p).replace(/\\/g, '/'); return process.platform === 'win32' ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b); };
// for the popup: the status, the files this folder's work touches, and all worktrees of the repo.
// name(dir): what a worktree is for (the board knows its tasks)
async function readTrees(dir, name) {
  const g = await gitStatus(dir);
  if (!g.repo) return g;
  const l = await git(dir, ['worktree', 'list', '--porcelain']), all = l.ok ? parseTrees(l.out) : [];
  const main = all[0]?.branch || null, i = all.findIndex(t => same(t.dir, g.top));
  // the one on screen is always among those read
  const list = i >= TREES ? [...all.slice(0, TREES - 1), all[i]] : all.slice(0, TREES);
  const read = new Map();
  const todo = [...list];
  await Promise.all(Array.from({ length: 4 }, async () => { for (let t; (t = todo.shift());) read.set(t, await affected(t.dir, t !== all[0] && t.branch !== main ? main : null)); }));
  const here = list.find(t => same(t.dir, g.top)), mine = here ? read.get(here) : await affected(dir, null);
  return { ...g, affected: mine ? { n: mine.files.length, files: mine.files.slice(0, AFFECTED) } : null, more: all.length - list.length,
    trees: list.map(t => ({ dir: t.dir, branch: t.branch, main: t === all[0], here: t === here, changed: read.get(t)?.changed ?? null, files: read.get(t)?.files.length ?? null, ...name?.(t.dir) })) };
}
const askedTrees = new Map();
export async function gitTreesOf(dirs, name) {
  const dir = dirs.find(d => d && fs.existsSync(d));
  if (!dir) return gitStatusOf(dirs);
  return fresh(askedTrees, path.resolve(dir), d => readTrees(d, name));
}

// several pages on one folder ask once
const asked = new Map(); // dir -> { at, v }
function fresh(asked, dir, read) {
  const hit = asked.get(dir);
  if (hit && Date.now() - hit.at < FRESH) return hit.v;
  const v = read(dir);
  asked.set(dir, { at: Date.now(), v });
  if (asked.size > 100) asked.delete(asked.keys().next().value);
  return v;
}
export const gitStatus = dir => fresh(asked, dir, read);
// after a commit, merge or push (gitact.mjs): the next look reads git again
export function forgetGit() { asked.clear(); askedTrees.clear(); }
// the first of these folders that is still there (a merged task's worktree is gone: then the project's own)
export async function gitStatusOf(dirs) {
  const dir = dirs.find(d => d && fs.existsSync(d));
  return dir ? gitStatus(path.resolve(dir)) : { repo: false, dir: null, why: 'Its folder is not on this machine' };
}
