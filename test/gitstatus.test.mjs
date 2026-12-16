// The git line on a session's and a task's page (server/gitstatus.mjs, web/src/gitwords.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { repo, scratch, git, write, commit } from './helpers.mjs';
import { gitStatusOf, parseStatus } from '../server/gitstatus.mjs';
const { db } = await import('../server/db.mjs');
const { sessionFolders } = await import('../server/replies.mjs');
const { gitLine, gitFacts } = await import('../web/src/gitwords.ts');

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
