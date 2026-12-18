// Board task worktrees against real git repos: making them, merging back into the user's
// main folder (with the user's uncommitted work in it), and undoing a merge.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { repo, commit, git, write, read } from './helpers.mjs';
import { repoOf, makeWorktree, dropWorktree, commitAll, ahead, changedFiles, predict, mergeIntoBase, followBase, revertMerges, worktreeDir, mergeBaseIn, abortMerge, inRepo, repoFiles } from '../server/worktree.mjs';

const NOTES = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n';

// a task that edits `files` in its worktree and commits them
async function task(root, id, files) {
  const w = (await makeWorktree(id, root));
  write(w.dir, files);
  assert.ok((await commitAll(w, 'task ' + id)));
  return w;
}

test('repoOf reads the top folder, prefix and branch', async () => {
  const r = repo({ 'app/a.js': 'x\n' });
  const info = (await repoOf(path.join(r, 'app')));
  assert.equal(path.resolve(info.top).toLowerCase(), path.resolve(r).toLowerCase());
  assert.equal(info.prefix, 'app');
  assert.equal(info.branch, 'main');
  assert.equal((await repoOf(path.dirname(r))), null, 'not a repo');
});

test('a task worktree gets its own branch and merges back cleanly', async () => {
  const r = repo({ 'a.js': 'a\n' });
  const w = (await task(r, 't1', { 'b.js': 'b\n' }));
  assert.equal(w.dir, worktreeDir(w.top, 't1'));
  assert.equal(w.branch, 'task/t1');
  assert.equal((await ahead(w)), 1);
  assert.deepEqual((await changedFiles(w)), ['b.js']);
  assert.deepEqual((await predict(w)), { clean: true, files: [] });
  assert.equal(git(r, 'status', '--porcelain'), '', 'worktrees stay out of the main folder\'s status');
  const m = (await mergeIntoBase(w, 'merge t1'));
  assert.ok(m.ok, m.why);
  assert.equal(read(r, 'b.js'), 'b\n');
  (await dropWorktree(w, { deleteBranch: true }));
  assert.ok(!fs.existsSync(w.dir));
});

test('predict reports conflicting files without touching anything', async () => {
  const r = repo({ 'a.js': 'a\n' });
  const w = (await task(r, 't2', { 'a.js': 'task\n' }));
  commit(r, { 'a.js': 'main\n' });
  const p = (await predict(w));
  assert.equal(p.clean, false);
  assert.deepEqual(p.files, ['a.js']);
  assert.equal(read(r, 'a.js'), 'main\n');
});

// regression: shared notes files edited by every session blocked task merges for days
test('uncommitted edits to other lines of the same file ride across the merge', async () => {
  const r = repo({ 'NOTES.md': NOTES });
  const w = (await task(r, 't3', { 'NOTES.md': NOTES.replace('seven', 'SEVEN (task)') }));
  fs.writeFileSync(path.join(r, 'NOTES.md'), NOTES.replace('one', 'ONE (user, uncommitted)'));
  const m = (await mergeIntoBase(w, 'merge t3'));
  assert.ok(m.ok, m.why);
  assert.deepEqual(m.carried, ['NOTES.md']);
  const now = read(r, 'NOTES.md');
  assert.match(now, /ONE \(user, uncommitted\)/);
  assert.match(now, /SEVEN \(task\)/);
  assert.equal(git(r, 'diff', '--name-only'), 'NOTES.md', 'the user\'s edit is still uncommitted');
  assert.equal(git(r, 'diff', '--cached', '--name-only'), '', 'and not staged');
  assert.doesNotMatch(git(r, 'show', 'HEAD:NOTES.md'), /user, uncommitted/, 'and was not committed by the merge');
});

test('uncommitted edits on the same lines stop the merge and stay untouched', async () => {
  const r = repo({ 'NOTES.md': NOTES });
  const w = (await task(r, 't4', { 'NOTES.md': NOTES.replace('two', 'TWO (task)') }));
  const mine = NOTES.replace('two', 'TWO (user)');
  fs.writeFileSync(path.join(r, 'NOTES.md'), mine);
  const head = git(r, 'rev-parse', 'HEAD');
  const m = (await mergeIntoBase(w, 'merge t4'));
  assert.equal(m.ok, false);
  assert.deepEqual(m.files, ['NOTES.md']);
  assert.equal(read(r, 'NOTES.md'), mine, 'byte for byte');
  assert.equal(git(r, 'rev-parse', 'HEAD'), head);
});

// regression: a history log where the task and the user's uncommitted notes both appended a
// section at the end conflicted in git merge-file, so the task sat on "Not merged" for a day
test('uncommitted lines added at the same place as the task\'s are both kept', async () => {
  const r = repo({ 'NOTES.md': NOTES });
  const w = (await task(r, 't8', { 'NOTES.md': NOTES + '\n## task section\ntask line\n' }));
  fs.writeFileSync(path.join(r, 'NOTES.md'), NOTES + '\n## user section\nuser line\n');
  const m = (await mergeIntoBase(w, 'merge t8'));
  assert.ok(m.ok, m.why);
  assert.deepEqual(m.carried, ['NOTES.md']);
  assert.equal(read(r, 'NOTES.md'), NOTES + '\n## user section\nuser line\n\n## task section\ntask line\n');
  assert.doesNotMatch(git(r, 'show', 'HEAD:NOTES.md'), /user line/, 'the user\'s section stays uncommitted');
  assert.match(git(r, 'show', 'HEAD:NOTES.md'), /task line/);
});

// regression: two tasks each added a line at the end of CLAUDE.md, and the second sat on "Not merged"
test('notes two tasks added at the same spot merge by themselves, code and real conflicts do not', async () => {
  const r = repo({ 'NOTES.md': NOTES, 'a.js': NOTES });
  const w = (await task(r, 'n1', { 'NOTES.md': NOTES + '- task\n' }));
  commit(r, { 'NOTES.md': NOTES + '- other\n' });
  assert.equal((await predict(w)).clean, false);
  assert.deepEqual((await mergeBaseIn(w)), { clean: true, files: [] });
  assert.equal(git(w.dir, 'status', '--porcelain'), '', 'the merge is committed');
  assert.ok((await predict(w)).clean);
  assert.ok((await mergeIntoBase(w, 'merge n1')).ok);
  assert.equal(read(r, 'NOTES.md').replace(/\r/g, ''), NOTES + '- other\n- task\n');

  const c = (await task(r, 'n2', { 'a.js': NOTES + 'task\n', 'NOTES.md': read(r, 'NOTES.md') + '- two\n' }));
  commit(r, { 'a.js': NOTES + 'other\n', 'NOTES.md': read(r, 'NOTES.md') + '- three\n' });
  assert.deepEqual((await mergeBaseIn(c)), { clean: false, files: ['a.js'] }, 'code goes to the session');
  (await abortMerge(c));

  const d = (await task(r, 'n3', { 'NOTES.md': read(r, 'NOTES.md').replace('two', 'TWO (task)') }));
  commit(r, { 'NOTES.md': read(r, 'NOTES.md').replace('two', 'TWO (other)') });
  assert.deepEqual((await mergeBaseIn(d)), { clean: false, files: ['NOTES.md'] });
  (await abortMerge(d));
});

test('in code, an insert next to a changed line still stops the merge', async () => {
  const r = repo({ 'a.js': NOTES });
  const w = (await task(r, 't9', { 'a.js': NOTES.replace('eight\n', 'EIGHT (task)\n') }));
  const mine = NOTES + 'nine (user)\n';
  fs.writeFileSync(path.join(r, 'a.js'), mine);
  const m = (await mergeIntoBase(w, 'merge t9'));
  assert.equal(m.ok, false);
  assert.equal(read(r, 'a.js'), mine);
});

// regression: a task reworded a heading of a history log and added a line at its end, while the
// user's uncommitted notes put a section right above that heading and another at the end: git
// called it a conflict, and the task sat on "Not merged" (Needs you) though it changed only a note
test('in notes, lines added next to a changed line ride across the merge', async () => {
  const r = repo({ 'NOTES.md': NOTES });
  const w = (await task(r, 't10', { 'NOTES.md': NOTES.replace('five\n', 'FIVE (task)\n') + '- task\n' }));
  const mine = NOTES.replace('five\n', '## user section\nuser line\n\nfive\n') + '## user end\n';
  fs.writeFileSync(path.join(r, 'NOTES.md'), mine);
  const m = (await mergeIntoBase(w, 'merge t10'));
  assert.ok(m.ok, m.why);
  assert.deepEqual(m.carried, ['NOTES.md']);
  assert.equal(read(r, 'NOTES.md'), NOTES.replace('five\n', '## user section\nuser line\n\nFIVE (task)\n') + '## user end\n- task\n');
  assert.equal(git(r, 'show', 'HEAD:NOTES.md').replace(/\r/g, ''), (NOTES.replace('five\n', 'FIVE (task)\n') + '- task\n').trimEnd(), 'only the task\'s lines are committed');
  // after the change, the same: lines added under a line the other side changed
  const x = (await task(r, 't11', { 'NOTES.md': git(r, 'show', 'HEAD:NOTES.md').replace(/\r/g, '').replace('two', 'TWO (task)') + '\n' }));
  const mine2 = read(r, 'NOTES.md').replace('two\n', 'two\n- under two (user)\n');
  fs.writeFileSync(path.join(r, 'NOTES.md'), mine2);
  const m2 = (await mergeIntoBase(x, 'merge t11'));
  assert.ok(m2.ok, m2.why);
  assert.match(read(r, 'NOTES.md'), /TWO \(task\)\n- under two \(user\)\nthree/);
});

// regression: a "commit everything" task copied the main folder's untracked work and then waited on itself
test('an untracked file the merge writes identically is carried', async () => {
  const r = repo({ 'a.js': 'a\n' });
  const w = (await task(r, 't5', { 'new.js': 'same\n' }));
  fs.writeFileSync(path.join(r, 'new.js'), 'same\n');
  const m = (await mergeIntoBase(w, 'merge t5'));
  assert.ok(m.ok, m.why);
  assert.equal(read(r, 'new.js'), 'same\n');
});

test('an untracked file the merge would overwrite with other content stops it', async () => {
  const r = repo({ 'a.js': 'a\n' });
  const w = (await task(r, 't6', { 'new.js': 'task\n' }));
  fs.writeFileSync(path.join(r, 'new.js'), 'user\n');
  const m = (await mergeIntoBase(w, 'merge t6'));
  assert.equal(m.ok, false);
  assert.equal(read(r, 'new.js'), 'user\n');
});

// regression: under core.autocrlf=true even a merge git refuses rewrote the user's dirty files to CRLF
test('with autocrlf on, a refused merge leaves the user\'s LF file alone', async () => {
  const r = repo({ 'NOTES.md': NOTES });
  git(r, 'config', 'core.autocrlf', 'true');
  const w = (await task(r, 't7', { 'NOTES.md': NOTES.replace('two', 'TWO (task)') }));
  const mine = Buffer.from(NOTES.replace('two', 'TWO (user)'));
  fs.writeFileSync(path.join(r, 'NOTES.md'), mine);
  assert.equal((await mergeIntoBase(w, 'merge t7')).ok, false);
  assert.ok(fs.readFileSync(path.join(r, 'NOTES.md')).equals(mine));
});

test('the merge waits while the main folder is on another branch, then follows it', async () => {
  const r = repo({ 'a.js': 'a\n' });
  const w = (await task(r, 't8', { 'b.js': 'b\n' }));
  git(r, 'checkout', '-q', '-b', 'feature');
  const m = (await mergeIntoBase(w, 'merge t8'));
  assert.equal(m.ok, false);
  assert.match(m.why, /feature/);
  assert.equal((await followBase(w)), 'main');
  assert.equal(w.base, 'feature');
  assert.ok((await mergeIntoBase(w, 'merge t8')).ok);
  assert.equal(git(r, 'rev-parse', '--abbrev-ref', 'HEAD'), 'feature');
  assert.ok(fs.existsSync(path.join(r, 'b.js')));
});

test('revertMerges undoes a task merge with a new commit', async () => {
  const r = repo({ 'a.js': 'a\n' });
  const w = (await task(r, 't9', { 'a.js': 'task\n' }));
  const m = (await mergeIntoBase(w, 'merge t9'));
  assert.ok(m.ok);
  const v = (await revertMerges(r, [git(r, 'rev-parse', 'HEAD')]));
  assert.ok(v.ok, v.why);
  assert.equal(read(r, 'a.js'), 'a\n');
});

test('revertMerges refuses when uncommitted work touches the merged files', async () => {
  const r = repo({ 'a.js': 'a\n' });
  const w = (await task(r, 't10', { 'a.js': 'task\n' }));
  assert.ok((await mergeIntoBase(w, 'merge t10')).ok);
  const sha = git(r, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(r, 'a.js'), 'user\n');
  const v = (await revertMerges(r, [sha]));
  assert.equal(v.ok, false);
  assert.equal(read(r, 'a.js'), 'user\n');
});

// regression: undoing two merges stopped halfway, so one was out of main and the card said neither was
test('revertMerges undoes all merges or none, and keeps uncommitted work', async () => {
  const r = repo({ 'a.js': 'a\n', 'b.js': 'b\n', 'mine.js': 'm\n' });
  const shas = [];
  for (const [id, f] of [['t20', { 'a.js': 'task\n' }], ['t21', { 'b.js': 'task\n' }]]) {
    assert.ok((await mergeIntoBase(await task(r, id, f), 'merge ' + id)).ok);
    shas.push(git(r, 'rev-parse', 'HEAD'));
  }
  commit(r, { 'a.js': 'changed since\n' }); // the first merge can no longer be reverted
  const head = git(r, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(r, 'mine.js'), 'user\n');
  assert.equal((await revertMerges(r, shas)).ok, false);
  assert.equal(git(r, 'rev-parse', 'HEAD'), head);
  assert.equal(read(r, 'b.js'), 'task\n');
  assert.equal(read(r, 'mine.js'), 'user\n');
});

// regression: a recursive delete through a junction would empty the main folder's node_modules
test('ignored folders are linked in, and dropping the worktree never deletes through the link', async () => {
  const r = repo({ '.gitignore': 'node_modules/\n.env\n', 'a.js': 'a\n' });
  write(r, { 'node_modules/pkg/index.js': 'module.exports = 1\n', '.env': 'KEY=1\n' });
  const w = (await makeWorktree('t11', r));
  assert.ok(w.links.includes('node_modules'));
  assert.equal(read(w.dir, 'node_modules/pkg/index.js'), 'module.exports = 1\n');
  assert.equal(read(w.dir, '.env'), 'KEY=1\n');
  (await dropWorktree(w));
  assert.ok(!fs.existsSync(w.dir));
  assert.equal(read(r, 'node_modules/pkg/index.js'), 'module.exports = 1\n');
  assert.equal(read(r, '.env'), 'KEY=1\n');
});

// regression: with nothing else in .claude, git lists the folder as a whole, so the worktree got a
// link to the folder it sits in (on Linux an untracked ".claude" in its git status)
test('a worktree never links the .claude folder that holds the worktrees', async () => {
  const bare = (await makeWorktree('t12', repo({ 'a.js': 'a\n' })));
  assert.deepEqual(bare.links, []);
  assert.ok(!fs.existsSync(path.join(bare.dir, '.claude')));
  assert.equal(git(bare.dir, 'status', '--porcelain'), '');

  const r = repo({ '.gitignore': '.claude/\n', 'a.js': 'a\n' });
  write(r, { '.claude/settings.local.json': '{}\n', '.claude/skills/x/SKILL.md': 'x\n' });
  const w = (await makeWorktree('t13', r));
  assert.deepEqual(w.links, ['.claude/skills']);
  assert.equal(read(w.dir, '.claude/settings.local.json'), '{}\n');
  assert.equal(read(w.dir, '.claude/skills/x/SKILL.md'), 'x\n');
  assert.ok(!fs.existsSync(path.join(w.dir, '.claude/worktrees')));
  assert.equal(git(w.dir, 'status', '--porcelain'), '');
  (await dropWorktree(w));
  assert.equal(read(r, '.claude/skills/x/SKILL.md'), 'x\n');
});

// regression: worktree git ran synchronously, and a merge on a busy disk froze every page of the server
test('git for worktrees runs beside the server, one change per repo at a time', async () => {
  const r = repo({ 'a.js': 'a\n' });
  const w = await task(r, 't30', { 'b.js': 'b\n' });
  let ticks = 0;
  const iv = setInterval(() => ticks++, 1);
  try { assert.ok((await mergeIntoBase(w, 'merge t30')).ok); } finally { clearInterval(iv); }
  assert.ok(ticks > 0, 'timers ran while git merged');
  const order = [];
  const slow = inRepo(r, async () => { await new Promise(res => setTimeout(res, 50)); order.push('first'); });
  const fast = inRepo(r, async () => { order.push('second'); });
  await Promise.all([slow, fast]);
  assert.deepEqual(order, ['first', 'second']);
  const info = repoFiles(path.join(r, 'x'));
  assert.equal(path.resolve(info.top).toLowerCase(), path.resolve(r).toLowerCase());
  assert.equal(info.branch, 'main');
  assert.equal(repoFiles(w.dir).branch, 'task/t30', 'a worktree reads its own branch');
  assert.equal(repoFiles(path.dirname(r)), null, 'not a repo');
});
