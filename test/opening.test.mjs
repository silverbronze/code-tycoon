// Opening a session is quick, and nothing the server does on the side holds it up
// (convcache.mjs, scan.mjs, the git calls of replies.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { readMessages } from '../server/convcache.mjs';
import { parseConversation } from '../server/convparse.mjs';
import { norm, transcriptFolders } from '../server/paths.mjs';
import { scanFolders } from '../server/scan.mjs';
import { discover } from '../server/indexer.mjs';
import { db } from '../server/db.mjs';
import { listReplies, repliesAction } from '../server/replies.mjs';
import { repo, commit } from './helpers.mjs';

const L = o => JSON.stringify(o) + '\n';
const user = (i, text) => L({ type: 'user', timestamp: new Date(1.79e12 + i * 1000).toISOString(), cwd: '/home/x/proj', message: { role: 'user', content: text } });
const says = (i, id, text) => L({ type: 'assistant', timestamp: new Date(1.79e12 + i * 1000).toISOString(), message: { id, content: [{ type: 'text', text }] } });
const call = (i, id) => L({ type: 'assistant', timestamp: new Date(1.79e12 + i * 1000).toISOString(), message: { id: 'c' + id, content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'ls' } }] } });
const result = (i, id, out) => L({ type: 'user', timestamp: new Date(1.79e12 + i * 1000).toISOString(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: out }] } });
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'open-')), 's.jsonl');
const whole = f => parseConversation(fs.readFileSync(f, 'utf8').split('\n'));
const read = f => readMessages({ file: f, agent: 'claude' }, null);

// regression: every look at an open session read and parsed its whole file again (up to a second)
test('a session that grows is read on from where it was, with the same messages as a whole read', t => {
  const f = tmp(), steps = [user(1, 'Fix it, ünïcode ✓'), says(2, 'm1', 'Looking.'), call(3, 't1'), result(4, 't1', 'a\nb'), says(5, 'm2', 'Part one.'), says(5, 'm2', 'Part two.'), user(6, 'Thanks')];
  let bytes = 0;
  const real = fs.readSync;
  t.mock.method(fs, 'readSync', (...a) => { const n = real(...a); bytes += n; return n; });
  fs.writeFileSync(f, 'x'.repeat(3e5) + '\n'); // a long beginning
  read(f);
  for (const s of steps) {
    fs.appendFileSync(f, s); bytes = 0;
    assert.deepEqual(read(f), whole(f));
    assert.ok(bytes < 2000, `read ${bytes} bytes for a line of ${s.length}`);
  }
  assert.equal(read(f)[1].mid, true); // what follows changed what it is
  assert.equal(read(f), read(f), 'nothing new: nothing done');
});

test('a line still being written waits, one without a line end counts, a file written anew is read anew', () => {
  const f = tmp(), b = Buffer.from(says(2, 'm1', 'Grüße ✓'));
  fs.writeFileSync(f, user(1, 'Hi'));
  assert.equal(read(f).length, 1);
  fs.appendFileSync(f, b.subarray(0, b.indexOf('ü') + 1)); // cut inside a letter
  assert.equal(read(f).length, 1);
  fs.appendFileSync(f, b.subarray(b.indexOf('ü') + 1, -1)); // whole, but no \n yet
  assert.deepEqual(read(f), whole(f));
  fs.appendFileSync(f, '\n' + user(3, 'More'));
  assert.deepEqual(read(f).map(m => m.text), ['Hi', 'Grüße ✓', 'More']);
  fs.writeFileSync(f, user(1, 'Another start, longer than the file was before, so only its bytes tell') + user(2, 'x'.repeat(900)));
  assert.deepEqual(read(f), whole(f));
  fs.writeFileSync(f, user(1, 'Short'));
  assert.deepEqual(read(f).map(m => m.text), ['Short']);
});

// regression: listing the session folders stopped the server for 2-5 s, every 30 s
test('the session files are listed in a thread, the same as here, and discover() takes that list', async () => {
  const dir = path.join(os.homedir(), '.claude', 'projects', '-home-x-scan'), sub = path.join(dir, 's1', 'subagents');
  fs.mkdirSync(path.join(sub, 'workflows', 'wf_1'), { recursive: true });
  const files = [path.join(dir, 's1.jsonl'), path.join(sub, 'agent-a.jsonl'), path.join(sub, 'workflows', 'wf_1', 'agent-b.jsonl')];
  for (const f of files) fs.writeFileSync(f, L({ type: 'user', cwd: '/home/x/scan', message: { role: 'user', content: 'x' } }));
  const a = scanFolders(), again = scanFolders();
  assert.equal(a, again, 'asked twice, made once');
  const l = await a;
  assert.deepEqual(l, transcriptFolders());
  assert.deepEqual(l.find(d => d.dir === dir).files.map(f => f.file).sort(), files.sort());
  assert.equal(await scanFolders(60e3), l, 'a fresh list is used again');
  const p = [...discover(l).values()].find(p => p.root === '/home/x/scan');
  assert.deepEqual(p.files.map(f => f.size), files.map(f => fs.statSync(f).size));
});

// regression: the list of replies waited for a row of git calls, and every page asks for it as it opens
test('the replies say what Merge would do, in the main folder and in a worktree', async () => {
  const top = repo(), wt = path.join(path.dirname(top), path.basename(top) + '-wt'), g = (d, ...a) => execFileSync('git', ['-C', d, ...a], { encoding: 'utf8' }).trim();
  commit(top, { 'a.txt': 'a\n' });
  const base = g(top, 'symbolic-ref', '--short', 'HEAD');
  g(top, 'worktree', 'add', '-q', '-b', 'side', wt);
  commit(wt, { 'b.txt': 'b\n' }); fs.writeFileSync(path.join(wt, 'c.txt'), 'c');
  db.prepare('INSERT INTO projects(id, root, name, tracked) VALUES(?,?,?,1)').run('p-open', top, 'open');
  const add = (sid, cwd) => {
    const f = path.join(path.dirname(top), sid + '.jsonl'), now = Date.now();
    fs.writeFileSync(f, JSON.stringify({ type: 'user', cwd, message: { role: 'user', content: 'go' } }) + '\n' + says(1, 'm', 'Done.'));
    db.prepare("INSERT INTO sessions(id, project_id, first_ts, last_ts, last_kind, last_stop) VALUES(?,?,?,?,'assistant','end_turn')").run(sid, 'p-open', now, now);
    db.prepare('INSERT INTO tasks(id, session_id, project_id, ts, prompt) VALUES(?,?,?,?,?)').run('t-' + sid, sid, 'p-open', now, 'go');
    db.prepare('INSERT INTO transcripts(file, slug, project_id, session_id, offset, size) VALUES(?,?,?,?,0,0)').run(f, 'open', 'p-open', sid);
  };
  add('s-main', top); add('s-side', wt);
  const by = Object.fromEntries((await listReplies()).replies.map(r => [r.sid, r]));
  assert.deepEqual(by['s-main'].merge, { kind: 'main', branch: base, files: [], count: 0, can: false });
  assert.deepEqual(by['s-side'].merge, { kind: 'worktree', branch: 'side', base, dirty: 1, ahead: 1, can: true });
  assert.equal(by['s-side'].text, 'Done.');
  // what it wrote is in git, with nothing of it left open: its work is committed
  commit(top, { 'Src/Done.ts': 'x\n' });
  add('s-landed', top); add('s-outside', top);
  const wrote = (sid, file) => db.prepare("INSERT INTO events(session_id, project_id, ts, kind, path) VALUES(?,?,?,'write',?)").run(sid, 'p-open', Date.now(), norm(file));
  wrote('s-landed', path.join(top, 'Src', 'Done.ts')); wrote('s-outside', path.join(path.dirname(top), 'notes.md'));
  const now = Object.fromEntries((await listReplies()).replies.map(r => [r.sid, r.merge]));
  assert.equal(now['s-landed'].landed, true);
  assert.equal(now['s-outside'].landed, undefined);
  const r = await repliesAction('s-side', 'merge');
  assert.match(r.done || r.error, /^Merged side into /);
  assert.ok(fs.existsSync(path.join(top, 'b.txt')) && fs.existsSync(path.join(top, 'c.txt')));
});
