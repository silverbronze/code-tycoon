import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { norm, key, rel, slugFor, baseName, isTempPath, isWin, OWN_DIR_RE } from '../server/paths.mjs';

test('norm folds every Windows spelling of a path to one', () => {
  for (const p of ['c:\\Users\\a\\proj', 'C:/Users/a/proj', '/c/Users/a/proj', 'C:\\Users\\a\\proj\\', '"C:\\Users\\a\\proj"', 'C://Users//a/proj'])
    assert.equal(norm(p), 'C:/Users/a/proj', p);
});

test('norm keeps a drive root and posix paths', () => {
  assert.equal(norm('C:/'), 'C:/');
  assert.equal(norm('/home/x/proj/'), '/home/x/proj');
  assert.equal(norm(''), null);
  assert.equal(norm(null), null);
});

// /c/x is an msys spelling of C:/x, so posix examples use /home
// regression: a session in a board worktree must land in the project's own city
test('norm folds .claude/worktrees/<name> into the project', () => {
  assert.equal(norm('C:\\r\\proj\\.claude\\worktrees\\task-12\\server\\a.mjs'), 'C:/r/proj/server/a.mjs');
  assert.equal(norm('/home/x/proj/.claude/worktrees/task-12'), '/home/x/proj');
});

test('key compares case-insensitively only on Windows', () => {
  assert.equal(key('C:/Users/A/Proj'), isWin ? 'c:/users/a/proj' : 'C:/Users/A/Proj');
});

test('rel gives the path inside a root, or null outside it', () => {
  assert.equal(rel('C:/r/proj', 'c:\\r\\proj\\server\\x.mjs'), 'server/x.mjs');
  assert.equal(rel('C:/r/proj', 'C:/r/proj'), '');
  assert.equal(rel('C:/r/proj', 'C:/r/project2/x'), null, 'a sibling with the same prefix is outside');
});

// the drive letter's case follows the cwd Claude Code was given; Windows folders ignore case
test('slugFor matches Claude Code transcript folder names', () => {
  assert.equal(slugFor('c:\\Users\\me\\Downloads\\Visualizer').toLowerCase(), 'c--users-me-downloads-visualizer');
  assert.equal(slugFor('/home/x/my.proj'), '-home-x-my-proj');
});

test('baseName and temp paths', () => {
  assert.equal(baseName('C:/a/b/c/'), 'c');
  assert.ok(isTempPath(path.join(os.tmpdir(), 'x')));
  assert.ok(!isTempPath(isWin ? 'D:/code/x' : '/srv/code/x'));
  assert.ok(OWN_DIR_RE.test('C:\\Users\\a\\.codetycoon\\summarizer'));
  assert.ok(OWN_DIR_RE.test('/home/a/.visualizer/summarizer'), 'the old folder name still counts');
});
