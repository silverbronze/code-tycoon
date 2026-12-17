// The git line on a session's and a task's page (server/gitstatus.mjs, web/src/gitwords.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { repo, scratch, git, write, commit } from './helpers.mjs';
import { gitStatusOf, gitTreesOf, parseStatus } from '../server/gitstatus.mjs';
const { db } = await import('../server/db.mjs');
const { sessionFolders } = await import('../server/replies.mjs');
const { gitLine, gitFacts, gitChip, fileRows, treeWords } = await import('../web/src/gitwords.ts');

const line = async dir => { const l = gitLine(await gitStatusOf([dir])); return l.branch + ' · ' + l.state; };

test('a clean folder, then one with new, changed, deleted and renamed files', async () => {
  const d = repo({ 'a.txt': 'a\n', 'b c.txt': 'b\n', 'old name.txt': 'a longer text to be found again\n' });
  assert.equal(await line(d), 'main · clean');
  write(d, { 'a.txt': 'changed\n', 'new file.txt': 'n\n' });
  fs.rmSync(path.join(d, 'b c.txt'));
  git(d, 'mv', 'old name.txt', 'new name.txt');
  const s = parseStatus(execFileSync('git', ['-C', d, 'status', '--porcelain=v2', '--branch', '-z'], { encoding: 'utf8' }));
  assert.equal(s.changed, 4);
  assert.deepEqual(Object.fromEntries(s.files.map(f => [f.path, f.how])), { 'a.txt': 'changed', 'b c.txt': 'deleted', 'new name.txt': 'renamed', 'new file.txt': 'new' });
});

test('commits to push and to pull are counted against the upstream', async () => {
  const up = repo(), d = path.join(scratch(), 'clone');
  git(up, 'clone', '-q', up, d);
  commit(d, { 'x.txt': '1' }); commit(d, { 'x.txt': '2' });
  commit(up, { 'y.txt': '1' });
  git(d, 'fetch', '-q');
  assert.equal(await line(d), 'main · 2 to push · 1 to pull');
});

test('a worktree is compared with the branch of the main folder', async () => {
  const d = repo(), w = path.join(scratch(), 'wt');
  git(d, 'worktree', 'add', '-q', '-b', 'task/1', w);
  commit(w, { 'x.txt': '1' });
  commit(d, { 'y.txt': '1' });
  write(w, { 'z.txt': '1' });
  const g = await gitStatusOf([w]);
  assert.deepEqual([g.branch, g.base, g.ahead2, g.behind2, g.changed], ['task/1', 'main', 1, 1, 1]);
  assert.equal(gitLine(g).state, '1 uncommitted · 1 to merge');
  assert.match(gitFacts(g).join(' '), /1 commit not in main yet; main has 1 newer/);
  // merged, its folder gone: the project's own folder stands in
  assert.equal((await gitStatusOf([path.join(w, 'gone'), d])).branch, 'main');
});

test('a conflict is named, and a folder without git says so', async () => {
  const d = repo({ 'a.txt': 'a\n' });
  git(d, 'checkout', '-q', '-b', 'other'); commit(d, { 'a.txt': 'b\n' });
  git(d, 'checkout', '-q', 'main'); commit(d, { 'a.txt': 'c\n' });
  assert.throws(() => git(d, 'merge', 'other'));
  const l = gitLine(await gitStatusOf([d]));
  assert.deepEqual(l, { branch: 'main', state: 'merge in progress · 1 conflict', warn: true });
  // (a scratch folder sits in no repo)
  assert.deepEqual(gitLine(await gitStatusOf([scratch()])), { branch: 'No git', state: '', warn: false });
  assert.equal((await gitStatusOf([null, path.join(scratch(), 'nope')])).repo, false);
});

test('a repo with no commit yet answers too', async () => {
  const d = scratch(); git(d, 'init', '-q', '-b', 'main'); write(d, { a: '1' });
  assert.equal(await line(d), 'main · 1 uncommitted');
});

test('a session is looked up where it last worked: its worktree, then its project', async () => {
  const d = repo(), w = path.join(scratch(), 'wt'), file = path.join(scratch(), 's1.jsonl');
  git(d, 'worktree', 'add', '-q', '-b', 'feature', w);
  fs.writeFileSync(file, JSON.stringify({ type: 'user', cwd: w, message: { role: 'user', content: 'hi' } }) + '\n');
  db.prepare("INSERT INTO projects (id, root, name) VALUES ('p1', ?, 'p1')").run(d);
  db.prepare("INSERT INTO sessions (id, project_id, cwd) VALUES ('s1', 'p1', ?)").run(d);
  db.prepare("INSERT INTO transcripts (file, session_id, project_id) VALUES (?, 's1', 'p1')").run(file);
  assert.equal((await gitStatusOf(sessionFolders('s1'))).branch, 'feature');
  git(d, 'worktree', 'remove', '--force', w);
  assert.equal((await gitStatusOf(sessionFolders('s1'))).branch, 'main');
  assert.equal(sessionFolders('nope'), null);
});

test('the chip shows how many files are not committed', async () => {
  const d = repo();
  assert.deepEqual(gitChip(await gitStatusOf([d])), { count: '0', warn: false });
  const e = repo(); write(e, { 'x.txt': '1', 'y.txt': '1' });
  assert.deepEqual(gitChip(await gitStatusOf([e])), { count: '2', warn: false });
  assert.deepEqual(gitChip(await gitStatusOf([scratch()])), { count: 'No git', warn: false });
});

test('the popup lists the worktrees with the files each one touches, committed or not', async () => {
  const d = repo({ 'a.txt': 'a\n', 'b.txt': 'b\n' }), w = path.join(scratch(), 'task-7');
  git(d, 'worktree', 'add', '-q', '-b', 'task/7', w);
  commit(w, { 'src/new.txt': '1', 'a.txt': 'x\n' });
  commit(d, { 'only-main.txt': '1' }); // not the worktree's work
  write(w, { 'src/new.txt': '2', 'src/z.txt': '1' });
  write(d, { 'b.txt': 'y\n' });
  const g = await gitTreesOf([w], dir => /task-7$/.test(dir) ? { task: '7', title: 'seven' } : null);
  assert.deepEqual(g.affected, { n: 3, files: [{ how: 'changed', path: 'a.txt', open: false }, { how: 'new', path: 'src/new.txt', open: true }, { how: 'new', path: 'src/z.txt', open: true }] });
  assert.deepEqual(g.trees.map(t => [t.branch, t.main, t.here, t.files, t.changed, t.title]), [['main', true, false, 1, 1, undefined], ['task/7', false, true, 3, 2, 'seven']]);
  assert.deepEqual(g.trees.map(treeWords), ['1 file affected, not committed', '3 files affected, 2 not committed']);
  // a worktree whose folder is gone is not listed
  fs.rmSync(w, { recursive: true, force: true });
  assert.deepEqual((await gitTreesOf([d])).trees.map(t => [t.branch, t.here]), [['main', true]]);
});

test('affected files read as a tree: folders first, single ones joined', () => {
  const f = p => ({ how: 'changed', path: p });
  assert.deepEqual(fileRows([f('z.md'), f('web/src/a.ts'), f('web/src/city/b.ts'), f('server/x.mjs')]).map(r => '  '.repeat(r.depth) + r.name + (r.file ? '' : '/ ' + r.n)),
    ['server/ 1', '  x.mjs', 'web/src/ 2', '  city/ 1', '    b.ts', '  a.ts', 'z.md']);
});
