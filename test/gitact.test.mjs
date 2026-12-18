// Commit, Merge and Push from the git popup (server/gitact.mjs; buttons: gitActs() in web/src/gitwords.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { repo, scratch, git, write, commit } from './helpers.mjs';
import { gitAct } from '../server/gitact.mjs';
import { gitStatusOf, forgetGit } from '../server/gitstatus.mjs';
const { gitActs } = await import('../web/src/gitwords.ts');

const look = async d => { forgetGit(); return gitStatusOf([d]); };
const can = async (d, task = false) => Object.fromEntries(gitActs(await look(d), task).map(a => [a.act, a.can]));
// a bare remote and a clone of it (no autocrlf, or every file reads as changed)
function cloned() {
  const src = repo(), bare = path.join(scratch(), 'remote.git'), d = path.join(scratch(), 'clone');
  git(src, 'clone', '-q', '--bare', src, bare);
  git(scratch(), 'clone', '-q', '-c', 'core.autocrlf=false', bare, d);
  git(d, 'config', 'user.email', 't@t'); git(d, 'config', 'user.name', 't');
  return { bare, d };
}

test('commit takes every change with the typed message, and only with one', async () => {
  const d = repo();
  assert.deepEqual(await can(d), { commit: false, merge: false, push: false });
  write(d, { 'a.txt': 'a\n', 'sub/b.txt': 'b\n' });
  assert.equal((await can(d)).commit, true);
  assert.match((await gitAct([d], 'commit', { message: '  ' })).error, /commit message/);
  const r = await gitAct([d], 'commit', { message: 'Add a and b' });
  assert.equal(r.ok, true, r.error);
  assert.match(r.done, /Committed 2 files on main/);
  assert.equal(git(d, 'log', '-1', '--format=%s'), 'Add a and b');
  assert.equal((await look(d)).changed, 0);
  assert.match((await gitAct([d], 'commit', { message: 'again' })).error, /Nothing to commit/);
});

test('push: the first time to origin with -u, then what is ahead; nothing without a remote', async () => {
  assert.match((await gitAct([repo()], 'push')).error, /no remote/);
  const { bare, d } = cloned();
  git(d, 'checkout', '-q', '-b', 'feature');
  commit(d, { 'f.txt': '1' });
  assert.equal((await can(d)).push, true);
  const r = await gitAct([d], 'push');
  assert.equal(r.ok, true, r.error);
  assert.equal(git(bare, 'rev-parse', 'feature'), git(d, 'rev-parse', 'HEAD'));
  assert.equal((await look(d)).upstream, 'origin/feature');
  assert.equal((await can(d)).push, false);
  commit(d, { 'f.txt': '2' });
  assert.match((await gitAct([d], 'push')).done, /Pushed 1 commit to origin\/feature/);
  assert.equal(git(bare, 'rev-parse', 'feature'), git(d, 'rev-parse', 'HEAD'));
});

test('merge in the main folder brings in the upstream, never over uncommitted work or halfway', async () => {
  const { bare, d } = cloned(), other = path.join(scratch(), 'other');
  git(scratch(), 'clone', '-q', '-c', 'core.autocrlf=false', bare, other);
  git(other, 'config', 'user.email', 't@t'); git(other, 'config', 'user.name', 't');
  // regression: Merge was on (and answered with an error) when the upstream had nothing new
  assert.deepEqual(await can(d), { commit: false, merge: false, push: false });
  commit(other, { 'x.txt': 'theirs\n' }); git(other, 'push', '-q');
  git(d, 'fetch', '-q');
  assert.equal((await can(d)).merge, true, 'one commit to bring in');
  write(d, { 'mine.txt': 'wip\n' });
  assert.equal((await can(d)).merge, false);
  assert.match((await gitAct([d], 'merge')).error, /commit first/);
  fs.rmSync(path.join(d, 'mine.txt'));
  const r = await gitAct([d], 'merge');
  assert.equal(r.ok, true, r.error);
  assert.equal(fs.readFileSync(path.join(d, 'x.txt'), 'utf8'), 'theirs\n');
  // a conflict: undone, the folder as it was
  commit(other, { 'x.txt': 'theirs 2\n' }); git(other, 'push', '-q');
  commit(d, { 'x.txt': 'mine\n' });
  const head = git(d, 'rev-parse', 'HEAD');
  assert.match((await gitAct([d], 'merge')).error, /conflicts/);
  assert.equal(git(d, 'rev-parse', 'HEAD'), head);
  assert.equal(git(d, 'status', '--porcelain'), '');
});

test('merge in a worktree puts its branch into the main folder\'s branch', async () => {
  const d = repo(), w = path.join(scratch(), 'wt');
  git(d, 'worktree', 'add', '-q', '-b', 'feat', w);
  write(w, { 'n.txt': 'new\n' });
  assert.deepEqual(await can(w), { commit: true, merge: false, push: false });
  assert.equal(gitActs(await look(w)).find(a => a.act === 'merge').label, 'Merge into main');
  assert.equal((await gitAct([w], 'commit', { message: 'n' })).ok, true);
  assert.equal((await can(w)).merge, true);
  const r = await gitAct([w], 'merge');
  assert.equal(r.ok, true, r.error);
  assert.match(r.done, /Merged 1 commit of feat into main/);
  assert.equal(fs.readFileSync(path.join(d, 'n.txt'), 'utf8'), 'new\n');
  assert.equal((await can(w)).merge, false);
  // a board task's worktree goes to the board's own merge
  write(w, { 'm.txt': '1\n' }); await gitAct([w], 'commit', { message: 'm' });
  let asked = null;
  const t = await gitAct([w], 'merge', { task: () => ({ task: 'abc' }), mergeTask: id => { asked = id; return { error: 'the task is not done yet' }; } });
  assert.equal(asked, 'abc');
  assert.match(t.error, /board merges this task when it is done/);
  assert.equal(fs.existsSync(path.join(d, 'm.txt')), false);
});

test('nothing runs during a merge with conflicts', async () => {
  const d = repo({ 'a.txt': 'a\n' });
  git(d, 'checkout', '-q', '-b', 'other'); commit(d, { 'a.txt': 'b\n' });
  git(d, 'checkout', '-q', 'main'); commit(d, { 'a.txt': 'c\n' });
  assert.throws(() => git(d, 'merge', 'other'));
  assert.deepEqual(await can(d), { commit: false, merge: false, push: false });
  assert.match((await gitAct([d], 'commit', { message: 'x' })).error, /in progress/);
  assert.match((await gitAct([d], 'rm')).error, /unknown action/);
});
