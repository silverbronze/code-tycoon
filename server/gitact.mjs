// Commit, Merge and Push from the git popup of a session's or a task's page (web/src/gitchip.ts).
// Which of them a folder allows, and why not, is gitActs() in web/src/gitwords.ts; this checks
// again against git as it is now, since the page's look may be seconds old.
//  commit: every change in the folder (git add -A), with the message typed in the popup
//  merge:  a worktree's branch into the branch of the main folder (worktree.mjs mergeIntoBase, which
//          waits rather than touch the user's uncommitted files); the main folder: its upstream,
//          after a fetch, only when nothing is uncommitted. A board task's worktree is the board's
//          to merge (mergeNow), so its rules hold: done first, then merged and shipped.
//  push:   to the upstream, or the first time to origin (or the only remote) with -u
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { gitStatusOf, forgetGit, parseTrees } from './gitstatus.mjs';
import { mergeIntoBase } from './worktree.mjs';

const ACTS = ['commit', 'merge', 'push'];
const busy = new Set(); // repo tops: one action at a time

function git(cwd, args, timeout = 60e3) {
  return new Promise(res => execFile('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 32 << 20, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
    (e, out, err) => res({ ok: !e, out: String(out || '').trim(), err: String(err || '').trim() })));
}
const why = r => (r.err || r.out).split('\n').map(l => l.trim()).filter(l => l && !/^hint:/.test(l)).slice(-3).join(' ').slice(0, 300) || 'git failed';
const n = (k, one) => `${k} ${one}${k === 1 ? '' : 's'}`;

// dirs: as for gitStatusOf. task(dir): the board task whose worktree a folder is, or null.
// mergeTask(id): the board's own merge. -> { ok: true, done } | { error }
export async function gitAct(dirs, act, { message = '', task = () => null, mergeTask = null } = {}) {
  if (!ACTS.includes(act)) return { error: 'unknown action' };
  forgetGit();
  const g = await gitStatusOf(dirs);
  if (!g.repo) return { error: g.why };
  if (busy.has(g.top)) return { error: 'Another git action is running in this folder' };
  if (g.doing) return { error: `A ${g.doing} is in progress here: finish it first` };
  if (g.conflicts) return { error: `${n(g.conflicts, 'file')} with conflicts: resolve them first` };
  busy.add(g.top);
  try {
    if (act === 'commit') return await commit(g, message);
    if (act === 'push') return await push(g);
    return await merge(g, task, mergeTask);
  } catch (e) {
    return { error: e.message };
  } finally {
    busy.delete(g.top); forgetGit();
  }
}

async function commit(g, message) {
  if (!g.changed) return { error: 'Nothing to commit' };
  const msg = String(message || '').trim();
  if (!msg) return { error: 'Write a commit message first' };
  const add = await git(g.top, ['add', '-A']);
  if (!add.ok) return { error: 'git add failed: ' + why(add) };
  const c = await git(g.top, ['commit', '-m', msg.slice(0, 5000)], 120e3);
  if (!c.ok) return { error: 'Commit failed: ' + why(c) };
  const sha = (await git(g.top, ['rev-parse', '--short', 'HEAD'])).out;
  return { ok: true, done: `Committed ${n(g.changed, 'file')} on ${g.branch || 'a detached HEAD'} as ${sha}` };
}

async function push(g) {
  if (!g.born) return { error: 'Nothing is committed yet' };
  if (!g.branch) return { error: 'No branch is checked out' };
  if (g.upstream) {
    if (!g.ahead) return { error: `Nothing to push: ${g.upstream} has every commit of ${g.branch}` };
    const p = await git(g.top, ['push'], 180e3);
    return p.ok ? { ok: true, done: `Pushed ${n(g.ahead, 'commit')} to ${g.upstream}` } : { error: 'Push failed: ' + why(p) };
  }
  const remote = g.remotes.includes('origin') ? 'origin' : g.remotes.length === 1 ? g.remotes[0] : null;
  if (!remote) return { error: g.remotes.length ? 'Several remotes and none is called origin: push from a terminal' : 'This repository has no remote to push to' };
  const p = await git(g.top, ['push', '-u', remote, g.branch], 180e3);
  return p.ok ? { ok: true, done: `Pushed ${g.branch} to ${remote}, which it now follows` } : { error: 'Push failed: ' + why(p) };
}

async function merge(g, task, mergeTask) {
  if (g.base) {
    // a worktree: its branch into the main folder's
    const t = task(g.top);
    if (t?.task && mergeTask) {
      const r = mergeTask(t.task);
      return r.error ? { error: r.error === 'the task is not done yet' ? 'The board merges this task when it is done' : r.error } : { ok: true, done: `The board is merging ${g.branch} into ${g.base}` };
    }
    if (g.changed) return { error: `${n(g.changed, 'file')} not committed: commit first` };
    if (!g.ahead2) return { error: `Nothing to merge: ${g.base} has every commit of ${g.branch}` };
    const l = await git(g.top, ['worktree', 'list', '--porcelain']), main = l.ok ? parseTrees(l.out)[0] : null;
    if (!main || !fs.existsSync(main.dir)) return { error: 'The main folder of this repository was not found' };
    const r = await mergeIntoBase({ dir: g.top, top: path.resolve(main.dir), branch: g.branch, base: g.base, links: [] }, `Merge ${g.branch} into ${g.base}`);
    if (!r.ok) return { error: `Could not merge into ${g.base}: ${r.why}${r.files?.length ? ' (' + r.files.slice(0, 5).join(', ') + ')' : ''}` };
    return { ok: true, done: `Merged ${n(g.ahead2, 'commit')} of ${g.branch} into ${g.base} as ${r.sha}` };
  }
  // the main folder (or a plain clone): what its upstream has
  if (!g.upstream) return { error: 'This branch follows no remote branch, so there is nothing to merge' };
  if (g.changed) return { error: `${n(g.changed, 'file')} not committed: commit first` };
  const f = await git(g.top, ['fetch', '--quiet'], 180e3);
  if (!f.ok) return { error: 'Fetch failed: ' + why(f) };
  const behind = Number((await git(g.top, ['rev-list', '--count', 'HEAD..@{u}'])).out) || 0;
  if (!behind) return { error: `Nothing to merge: ${g.branch} has every commit of ${g.upstream}` };
  const m = await git(g.top, ['merge', '--no-edit', '@{u}'], 120e3);
  if (!m.ok) {
    // never left halfway: a merge that stops on conflicts is undone, the user's tree as it was
    await git(g.top, ['merge', '--abort']);
    return { error: `Could not merge ${g.upstream}: ${/CONFLICT/.test(m.out) ? 'it conflicts with this branch, so nothing was changed' : why(m)}` };
  }
  return { ok: true, done: `Merged ${n(behind, 'commit')} from ${g.upstream} into ${g.branch}` };
}
