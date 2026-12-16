// Where a session's or a task's folder stands in git, for the line on its page (web/src/gitchip.ts):
// the branch, what is not committed, what is not pushed or not pulled, and for a worktree what its
// branch has that the main folder's branch does not. Read only: no fetch (so "to pull" is as of the
// last one), and no optional locks, or it would get in the way of a session that commits right now.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const FILES = 60; // listed by name; the count is of all
const FRESH = 2000;

function git(cwd, args) {
  return new Promise(res => execFile('git', ['--no-optional-locks', '-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, timeout: 15e3, maxBuffer: 32 << 20, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
    (e, out, err) => res({ ok: !e, out: String(out || ''), err: String(err || '') })));
}

// git status --porcelain=v2 --branch -z
export function parseStatus(out) {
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
      if (r.files.length < FILES) r.files.push({ how, path: file });
    }
  }
  return r;
}

async function read(dir) {
  const [st, where] = await Promise.all([
    git(dir, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all']),
    git(dir, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir', '--show-toplevel']),
  ]);
  if (!st.ok || !where.ok) return { repo: false, dir, why: /not a git repository/i.test(st.err + where.err) ? 'Not a git repository' : 'git did not answer' };
  const s = parseStatus(st.out), [gitDir, common, top] = where.out.split('\n').map(l => l.trim());
  const has = f => fs.existsSync(path.join(gitDir, f));
  const r = { repo: true, dir, top, ...s, base: null, ahead2: 0, behind2: 0, last: null,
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

// several pages on one folder ask once
const asked = new Map(); // dir -> { at, v }
export function gitStatus(dir) {
  const hit = asked.get(dir);
  if (hit && Date.now() - hit.at < FRESH) return hit.v;
  const v = read(dir);
  asked.set(dir, { at: Date.now(), v });
  if (asked.size > 100) asked.delete(asked.keys().next().value);
  return v;
}
// the first of these folders that is still there (a merged task's worktree is gone: then the project's own)
export async function gitStatusOf(dirs) {
  const dir = dirs.find(d => d && fs.existsSync(d));
  return dir ? gitStatus(path.resolve(dir)) : { repo: false, dir: null, why: 'Its folder is not on this machine' };
}
