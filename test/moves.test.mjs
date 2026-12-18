// A renamed project folder: everything kept about the project moves to the new path.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { scratch, repo, git, write, read } from './helpers.mjs';

const TDIR = scratch('transcripts');
process.env.CODETYCOON_TRANSCRIPT_DIRS = TDIR;
const { db, kvGet, kvSet } = await import('../server/db.mjs');
const { norm, key, slugFor, projectId, setMoves, DATA_DIR, isWin } = await import('../server/paths.mjs');
const { discover, indexProject, setTracked, trackedSet } = await import('../server/indexer.mjs');
const { movePath, moveDeep, queueMove, applyMoves, formerIds } = await import('../server/moves.mjs');
const { makeWorktree } = await import('../server/worktree.mjs');
db.exec('CREATE TABLE IF NOT EXISTS board (id TEXT PRIMARY KEY, created INTEGER, v TEXT)');

const line = o => JSON.stringify(o) + '\n';
const iso = m => new Date(Date.parse('2026-12-01T10:00:00Z') + m * 60e3).toISOString();
const rec = (cwd, sid, m, more) => line({ cwd, sessionId: sid, timestamp: iso(m), ...more });
const talk = (cwd, sid, m) => rec(cwd, sid, m, { type: 'user', uuid: sid + m, origin: { kind: 'human' }, message: { role: 'user', content: 'do ' + m } })
  + rec(cwd, sid, m + 1, { type: 'assistant', message: { id: 'm' + sid + m, model: 'claude-opus-5-5', usage: { input_tokens: 1, output_tokens: 1 },
    content: [{ type: 'tool_use', id: 't' + sid + m, name: 'Read', input: { file_path: path.join(cwd, 'a.js') } }] } });
const count = (t, pid) => db.prepare(`SELECT COUNT(*) c FROM ${t} WHERE project_id=?`).get(pid).c;
let n = 0;
function project() {
  const dir = repo({ 'a.js': 'x\n', '.gitignore': 'node_modules/\n' }, 'old'), sid = 'mv-' + ++n;
  const tdir = path.join(TDIR, slugFor(dir)), pid = projectId(dir);
  fs.mkdirSync(tdir, { recursive: true });
  fs.writeFileSync(path.join(tdir, sid + '.jsonl'), talk(dir, sid, 0));
  setTracked(pid, true); indexProject(pid, discover()); setTracked(pid, true);
  return { dir, pid, sid, file: path.join(tdir, sid + '.jsonl'), to: path.join(path.dirname(dir), 'new-' + path.basename(dir)) };
}

test('movePath keeps the spelling and leaves neighbours alone', () => {
  const f = '/home/x/old', t = '/home/x/New';
  assert.equal(movePath('/home/x/old', f, t), isWin ? '/home/x/new' : t);
  assert.equal(movePath('/home/x/old/A.js', f, t), '/home/x/New/A.js');
  assert.equal(movePath('/home/x/old-two/a.js', f, t), '/home/x/old-two/a.js');
  if (isWin) {
    assert.equal(movePath('C:\\W\\Old\\a.js', 'C:/w/old', 'C:/w/New'), 'C:\\w\\New\\a.js');
    assert.equal(movePath('c:/w/old', 'C:/W/Old', 'C:/W/New'), 'c:/w/new');
  }
  assert.deepEqual(moveDeep({ text: '/home/x/old/A', root: '/home/x/old/A', n: 1 }, f, t), { text: '/home/x/old/A', root: '/home/x/New/A', n: 1 });
});

// regression: after a folder rename the history stayed under a folder that was gone
test('history, tracking and settings move, and the old transcripts still count', () => {
  const p = project(), to = projectId(p.to);
  kvSet('ship:' + p.pid, { recipe: 'old' }); kvSet('ship:' + to, { recipe: 'found again' });
  kvSet('gitsync:' + p.pid, { pull: true });
  db.prepare('INSERT INTO board(id, created, v) VALUES(?,1,?)').run('mv1', JSON.stringify({ id: 'mv1', pid: p.pid, root: norm(p.dir), text: p.dir }));
  fs.writeFileSync(path.join(DATA_DIR, 'protect.json'), JSON.stringify({ provider: 'x', projects: { [p.pid]: { root: norm(p.dir), wip: 'abc' } } }));
  assert.match(queueMove(p.dir, p.to).error, /not a folder/);
  fs.renameSync(p.dir, p.to);
  db.prepare('INSERT INTO projects(id, root, name) VALUES(?,?,?)').run(to, norm(p.to), 'fresh'); // a session started there already
  assert.equal(queueMove(p.dir, p.to).error, undefined);
  const before = count('events', p.pid);
  assert.ok(before > 0);
  assert.deepEqual(applyMoves().map(m => m.error), [undefined]);

  for (const t of ['events', 'tasks', 'sessions', 'usage', 'transcripts']) { assert.equal(count(t, p.pid), 0, t); assert.ok(count(t, to) > 0, t); }
  assert.equal(db.prepare('SELECT path FROM events WHERE project_id=? AND path IS NOT NULL').get(to).path, norm(p.to) + '/a.js');
  const row = db.prepare('SELECT * FROM projects WHERE id=?').get(to);
  assert.equal(row.root, norm(p.to)); assert.equal(row.name, path.basename(p.to)); assert.equal(row.tracked, 1);
  assert.equal(db.prepare('SELECT 1 FROM projects WHERE id=?').get(p.pid), undefined);
  assert.ok(trackedSet().has(to) && !trackedSet().has(p.pid));
  assert.equal(kvGet('ship:' + to).recipe, 'old', 'the confirmed recipe wins');
  assert.equal(kvGet('gitsync:' + to).pull, true);
  const t = JSON.parse(db.prepare("SELECT v FROM board WHERE id='mv1'").get().v);
  assert.equal(t.pid, to); assert.equal(t.root, norm(p.to)); assert.equal(t.text, p.dir);
  assert.equal(JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'protect.json'), 'utf8')).projects[to].wip, 'abc');
  assert.deepEqual(formerIds(to), [p.pid]);

  // an old session goes on, and a transcript never seen before still names the old folder
  fs.appendFileSync(p.file, talk(p.dir, p.sid, 10));
  fs.writeFileSync(path.join(path.dirname(p.file), p.sid + '-b.jsonl'), talk(p.dir, p.sid + '-b', 20));
  indexProject(to, discover());
  assert.equal(count('sessions', to), 2);
  assert.equal(db.prepare('SELECT COUNT(DISTINCT path) c FROM events WHERE project_id=? AND path IS NOT NULL').get(to).c, 1);
  assert.equal(db.prepare('SELECT 1 FROM projects WHERE id=?').get(p.pid), undefined, 'the old project does not come back');
});

test('worktrees work again, also one git had already forgotten', async () => {
  const p = project();
  write(p.dir, { 'node_modules/m.js': 'm\n' });
  const a = await makeWorktree('a' + n, p.dir), b = await makeWorktree('b' + n, p.dir);
  write(a.dir, { 'a.js': 'work a\n' }); write(b.dir, { 'a.js': 'work b\n' });
  for (const [id, wt] of [['wa', a], ['wb', b]]) db.prepare('INSERT INTO board(id, created, v) VALUES(?,1,?)').run(id, JSON.stringify({ id, pid: p.pid, wt }));
  fs.renameSync(p.dir, p.to);
  fs.rmSync(path.join(p.to, '.git', 'worktrees', path.basename(b.dir)), { recursive: true }); // what prune does
  queueMove(p.dir, p.to); applyMoves();
  for (const [id, text] of [['wa', 'work a\n'], ['wb', 'work b\n']]) {
    const { wt } = JSON.parse(db.prepare('SELECT v FROM board WHERE id=?').get(id).v);
    assert.equal(git(wt.dir, 'symbolic-ref', '--short', 'HEAD'), wt.branch);
    assert.equal(git(wt.dir, 'status', '--porcelain', '--', 'a.js'), 'M a.js');
    assert.equal(read(wt.dir, 'a.js'), text);
    assert.equal(read(wt.dir, 'node_modules/m.js'), 'm\n', 'the link leads to the new folder');
  }
  assert.ok(!/prunable/.test(git(p.to, 'worktree', 'list')));
});

test('a move is refused while the old folder is there, and can be undone', () => {
  const p = project();
  fs.mkdirSync(p.to);
  assert.match(queueMove(p.dir, p.to).error, /still exists/);
  fs.rmdirSync(p.to); fs.renameSync(p.dir, p.to);
  queueMove(p.dir, p.to); applyMoves();
  assert.equal(key(p.dir), projectId(p.to));
  fs.renameSync(p.to, p.dir);
  setMoves(kvGet('moves')); // as a restart does: a real folder at the old path is itself again
  assert.equal(queueMove(p.to, p.dir).error, undefined); applyMoves();
  assert.equal(key(p.dir), p.pid);
  assert.equal(key(p.to), p.pid);
  assert.ok(count('events', p.pid) > 0);
});
