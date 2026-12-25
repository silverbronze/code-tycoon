// The indexer: transcripts on disk -> projects, sessions, tasks, events, usage in the database.
// Transcripts are written to this file's own folders (CODETYCOON_TRANSCRIPT_DIRS, CODEX_HOME),
// so test files running side by side never see each other's sessions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scratch } from './helpers.mjs';

const TDIR = scratch('transcripts'), CODEX = scratch('codex');
process.env.CODETYCOON_TRANSCRIPT_DIRS = TDIR;
process.env.CODEX_HOME = CODEX;
const { discover, indexFile, indexProject, catchUp, setTracked, trackedSet, listProjects, setProjectName } = await import('../server/indexer.mjs');
const { db } = await import('../server/db.mjs');
const { slugFor, projectId, norm } = await import('../server/paths.mjs');

// ---------------------------------------------------------------- transcript records
const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const iso = min => new Date(T0 + min * 60e3).toISOString();
const line = o => JSON.stringify(o) + '\n';
const base = (cwd, sid, min) => ({ cwd, sessionId: sid, timestamp: iso(min), version: '2.5.0', gitBranch: 'main', entrypoint: 'cli' });
const prompt = (cwd, sid, min, text, uuid) => line({ ...base(cwd, sid, min), type: 'user', uuid, origin: { kind: 'human' }, message: { role: 'user', content: text } });
const call = (cwd, sid, min, msgId, tools, usage = { input_tokens: 10, output_tokens: 5 }) => line({ ...base(cwd, sid, min), type: 'assistant',
  message: { id: msgId, model: 'claude-opus-5-5', stop_reason: 'tool_use', usage, content: tools.map(([id, name, input]) => ({ type: 'tool_use', id, name, input })) } });
const result = (cwd, sid, min, tuid, content, err = false) => line({ type: 'user', message: { role: 'user', content: [{ tool_use_id: tuid, type: 'tool_result', content, ...(err ? { is_error: true } : {}) }] }, ...base(cwd, sid, min) });

let n = 0;
// a project folder and its transcript folder, as Claude Code lays them out
function project(under = null) {
  const root = norm(under ? fs.mkdtempSync(path.join(under, 'proj-')) : scratch('proj'));
  const dir = path.join(TDIR, slugFor(root));
  fs.mkdirSync(dir, { recursive: true });
  const sid = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
  return { root, pid: projectId(root), dir, sid, file: path.join(dir, sid + '.jsonl'), slug: slugFor(root) };
}
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);

test('discover maps a transcript folder to its project by the cwd inside', () => {
  const p = project();
  fs.writeFileSync(p.file, prompt(p.root, p.sid, 0, 'hello', 'u1'));
  const d = discover();
  assert.ok(d.has(p.pid));
  assert.equal(d.get(p.pid).files[0].slug, p.slug);
  const row = one('SELECT * FROM projects WHERE id=?', p.pid);
  assert.equal(row.root, p.root);
  assert.equal(row.bytes, fs.statSync(p.file).size);
});

test('a session becomes tasks, events with outcomes, usage and a session row', () => {
  const p = project();
  const R = p.root;
  fs.writeFileSync(p.file,
    prompt(R, p.sid, 0, 'add a login page', 'u1') +
    call(R, p.sid, 1, 'm1', [['t1', 'Read', { file_path: R + '/a.ts' }], ['t2', 'Write', { file_path: R + '/login.ts' }]]) +
    call(R, p.sid, 1, 'm1', [['t3', 'Bash', { command: 'npm test' }]], { input_tokens: 10, output_tokens: 40 }) + // same message, more output
    result(R, p.sid, 2, 't3', 'FAIL 1 test failed', true) +
    line({ type: 'ai-title', sessionId: p.sid, aiTitle: 'Login page' }) +
    prompt(R, p.sid, 5, 'now style it', 'u2') +
    call(R, p.sid, 6, 'm2', [['t4', 'Edit', { file_path: R + '/login.css' }]]) +
    line({ ...base(R, p.sid, 7), type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'auto', preTokens: 900, postTokens: 90 } }));
  const fresh = indexFile(p.pid, p.file, p.slug);
  assert.ok(fresh.some(i => i.kind === 'prompt') && fresh.some(i => i.kind === 'result'));

  const tasks = q('SELECT * FROM tasks WHERE session_id=? ORDER BY ts', p.sid);
  assert.deepEqual(tasks.map(t => t.prompt), ['add a login page', 'now style it']);
  assert.deepEqual([tasks[0].n_read, tasks[0].n_write, tasks[0].n_cmd], [1, 1, 1]);
  assert.equal(tasks[1].n_write, 1);

  const cmd = one("SELECT * FROM events WHERE tuid='t3'");
  assert.equal(cmd.chk, 'test');
  assert.equal(cmd.ok, 0);
  assert.match(cmd.res, /1 test failed/);
  assert.equal(cmd.task_id, tasks[0].id);

  const s = one('SELECT * FROM sessions WHERE id=?', p.sid);
  assert.equal(s.title, 'Login page');
  assert.equal(s.model, 'claude-opus-5-5');
  assert.equal(s.prompts, 2);
  assert.equal(s.last_prompt, 'now style it');
  assert.equal(s.first_ts, T0);
  assert.equal(s.cwd, R);

  const u = one("SELECT * FROM usage WHERE msg_id='m1'");
  assert.equal(u.tout, 40, 'a message repeated on several records keeps its largest counts');
  assert.equal(u.task_id, tasks[0].id);
  assert.equal(q('SELECT * FROM compactions WHERE session_id=?', p.sid).length, 1);
});

test('indexing is incremental and never reads half a line', () => {
  const p = project();
  fs.writeFileSync(p.file, prompt(p.root, p.sid, 0, 'first', 'u1'));
  assert.equal(indexFile(p.pid, p.file, p.slug).length, 1);
  assert.deepEqual(indexFile(p.pid, p.file, p.slug), [], 'nothing new, nothing returned');

  const next = prompt(p.root, p.sid, 1, 'second', 'u2');
  fs.appendFileSync(p.file, next.slice(0, 40)); // the writer is mid-line
  assert.deepEqual(indexFile(p.pid, p.file, p.slug), []);
  fs.appendFileSync(p.file, next.slice(40));
  const fresh = indexFile(p.pid, p.file, p.slug);
  assert.deepEqual(fresh.map(i => i.text), ['second']);
  assert.equal(one('SELECT offset FROM transcripts WHERE file=?', p.file).offset, fs.statSync(p.file).size);
  assert.equal(one('SELECT prompts FROM sessions WHERE id=?', p.sid).prompts, 2);
});

// regression: a transcript indexed before its project row existed made discover() throw for every project
test('discover recovers a project whose row is missing', () => {
  const p = project();
  fs.writeFileSync(p.file, prompt(p.root, p.sid, 0, 'orphan', 'u1'));
  indexFile(p.pid, p.file, p.slug);
  assert.equal(one('SELECT id FROM projects WHERE id=?', p.pid), undefined);
  assert.ok(discover().has(p.pid));
  assert.equal(one('SELECT root FROM projects WHERE id=?', p.pid).root, p.root);
});

// regression: MIN(first_ts, NULL) is NULL; a chunk without a timestamp wiped first_ts
test('a chunk without timestamps keeps the session\'s first time', () => {
  const p = project();
  fs.writeFileSync(p.file, prompt(p.root, p.sid, 0, 'go', 'u1'));
  indexFile(p.pid, p.file, p.slug);
  fs.appendFileSync(p.file, line({ type: 'ai-title', sessionId: p.sid, aiTitle: 'Go' }));
  indexFile(p.pid, p.file, p.slug);
  const s = one('SELECT first_ts, title FROM sessions WHERE id=?', p.sid);
  assert.equal(s.first_ts, T0);
  assert.equal(s.title, 'Go');
});

test('a queued prompt and its delivered copy count once; scripted prompts not at all', () => {
  const p = project();
  fs.writeFileSync(p.file,
    prompt(p.root, p.sid, 0, 'start', 'u1') +
    line({ ...base(p.root, p.sid, 1), type: 'attachment', uuid: 'a1', attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'human' }, prompt: 'then this', source_uuid: 'q1' } }) +
    prompt(p.root, p.sid, 2, 'then this', 'u2') +
    line({ ...base(p.root, p.sid, 3), type: 'user', turnOrigin: 'sdk', message: { content: 'from a script' } }));
  indexFile(p.pid, p.file, p.slug);
  assert.deepEqual(q('SELECT prompt FROM tasks WHERE session_id=? ORDER BY ts', p.sid).map(t => t.prompt), ['start', 'then this']);
});

test('a subagent\'s work lands on its parent\'s task, under its own agent', () => {
  const p = project();
  fs.writeFileSync(p.file, prompt(p.root, p.sid, 0, 'research it', 'u1') + call(p.root, p.sid, 1, 'm1', [['s1', 'Agent', { description: 'look around', subagent_type: 'Explore' }]]));
  const sub = path.join(p.dir, p.sid, 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, 'agent-abc.meta.json'), JSON.stringify({ description: 'look around', agentType: 'Explore', toolUseId: 's1' }));
  fs.writeFileSync(path.join(sub, 'agent-abc.jsonl'),
    line({ ...base(p.root, p.sid, 2), type: 'user', isSidechain: true, origin: { kind: 'human' }, message: { content: 'sub prompt' } }) +
    call(p.root, p.sid, 3, 'm9', [['x1', 'Grep', { pattern: 'login', path: p.root }]]));
  const r = indexProject(p.pid, discover());
  assert.equal(r.files, 2);
  const task = one('SELECT * FROM tasks WHERE session_id=?', p.sid);
  const ev = one("SELECT * FROM events WHERE tuid='x1'");
  assert.equal(ev.agent_id, 'abc');
  assert.equal(ev.task_id, task.id);
  assert.equal(q('SELECT * FROM tasks WHERE session_id=?', p.sid).length, 1, 'the subagent\'s prompt is not a task');
  const a = one("SELECT * FROM agents WHERE id='abc'");
  assert.equal(a.description, 'look around');
  assert.equal(a.type, 'Explore');
  const proj = one('SELECT * FROM projects WHERE id=?', p.pid);
  assert.equal(proj.sessions, 1);
  assert.equal(proj.prompts, 1);
});

test('a Codex rollout indexes into the same project as Claude sessions', () => {
  const p = project();
  fs.writeFileSync(p.file, prompt(p.root, p.sid, 0, 'claude task', 'u1'));
  const dir = path.join(CODEX, 'sessions', '2026', '12', '01');
  fs.mkdirSync(dir, { recursive: true });
  const cid = '11111111-2222-4333-8444-555555555555';
  const at = iso(10);
  fs.writeFileSync(path.join(dir, `rollout-2026-12-01T10-10-00-${cid}.jsonl`), [
    { type: 'session_meta', timestamp: at, payload: { cwd: p.root, cli_version: '0.166' } },
    { type: 'turn_context', timestamp: at, payload: { model: 'gpt-5' } },
    { type: 'event_msg', timestamp: at, payload: { type: 'item_completed', item: { id: 'cu1', type: 'UserMessage', content: [{ type: 'text', text: 'codex task' }] } } },
    { type: 'event_msg', timestamp: iso(11), payload: { type: 'item_completed', item: { id: 'cc1', type: 'CommandExecution', command: ['bash', '-lc', 'npm test'], status: 'completed', exit_code: 0, aggregated_output: 'ok' } } },
  ].map(line).join(''));
  indexProject(p.pid, discover());
  const s = one('SELECT * FROM sessions WHERE id=?', cid);
  assert.equal(s.project_id, p.pid);
  assert.equal(s.entrypoint, 'codex');
  assert.equal(s.model, 'gpt-5');
  assert.equal(one("SELECT ok FROM events WHERE tuid='cc1' AND kind='cmd'").ok, 1);
  assert.equal(one('SELECT prompts FROM projects WHERE id=?', p.pid).prompts, 2);
});

// regression: restore set only the column, so nothing indexed projects that looked tracked
test('setTracked keeps the kv list and the projects column in step', () => {
  const p = project();
  fs.writeFileSync(p.file, prompt(p.root, p.sid, 0, 'x', 'u1'));
  discover();
  setTracked(p.pid, true);
  assert.ok(trackedSet().has(p.pid));
  assert.equal(one('SELECT tracked FROM projects WHERE id=?', p.pid).tracked, 1);
  setTracked(p.pid, false);
  assert.ok(!trackedSet().has(p.pid));
  assert.equal(one('SELECT tracked FROM projects WHERE id=?', p.pid).tracked, 0);
});

test('a project can go by its address, and keeps it when it is discovered again', () => {
  const p = project();
  fs.writeFileSync(p.file, prompt(p.root, p.sid, 0, 'x', 'u1'));
  discover();
  const name = () => db.prepare('SELECT name, root FROM projects WHERE id=?').get(p.pid);
  const folder = name().name;
  assert.deepEqual(setProjectName(p.pid, ' https://codetycoon.dev/ '), { name: 'codetycoon.dev' });
  discover();
  assert.equal(name().name, 'codetycoon.dev');
  assert.equal(setProjectName(p.pid, '').name, folder);
  assert.match(setProjectName(p.pid, 'x'.repeat(81)).error, /too long/);
  assert.equal(setProjectName('no/such', 'x').error, 'unknown project');
});

test('listProjects hides temp folders unless asked for everything', () => {
  db.prepare('INSERT OR REPLACE INTO projects(id, root, name, prompts, indexed_bytes) VALUES(?,?,?,?,?)').run('d:/code/real', 'D:/code/real', 'real', 3, 100);
  const p = project(os.tmpdir());
  fs.writeFileSync(p.file, prompt(p.root, p.sid, 0, 'x', 'u1'));
  indexProject(p.pid, discover());
  const shown = listProjects().map(r => r.id);
  assert.ok(shown.includes('d:/code/real'));
  assert.ok(!shown.includes(p.pid));
  assert.ok(listProjects(true).some(r => r.id === p.pid));
});

// regression: the catch-up after every restart indexed every project in one go and pages answered in 6-10 s for a minute
test('catchUp reads only grown files, and lets the server answer between files', async () => {
  const p = project();
  fs.writeFileSync(p.file, prompt(p.root, p.sid, 0, 'first', 'c1'));
  const other = path.join(p.dir, '00000000-0000-4000-8000-0000000000aa.jsonl');
  fs.writeFileSync(other, prompt(p.root, '00000000-0000-4000-8000-0000000000aa', 0, 'other', 'c2'));
  const d = discover();
  indexProject(p.pid, d);
  fs.appendFileSync(p.file, prompt(p.root, p.sid, 1, 'second', 'c3'));
  let seen = 0, turns = 0;
  const imm = setImmediate(() => turns++);
  const r = await catchUp(p.pid, d, () => seen++, { slice: -1 });
  clearImmediate(imm);
  assert.equal(r.files, 1, 'only the file that grew');
  assert.equal(seen, 1);
  assert.ok(one('SELECT 1 FROM tasks WHERE session_id=? AND prompt=?', p.sid, 'second'));
  assert.equal((await catchUp(p.pid, d)).files, 0, 'nothing grew since');
  assert.equal(turns, 1, 'the event loop turned during the catch-up');
});

// regression: catchUp paused only between files, so one transcript that grew a lot while the server was down froze every page
test('indexFile stops at a deadline and goes on where it stopped; catchUp pauses inside a big file', async () => {
  const p = project();
  let body = '';
  for (let i = 0; i < 40; i++) body += prompt(p.root, p.sid, i, 'prompt ' + i + ' ' + 'x'.repeat(200), 'b' + i);
  fs.writeFileSync(p.file, body);
  const first = indexFile(p.pid, p.file, p.slug, { chunk: 1024, until: 0 });
  assert.equal(first.more, true, 'stopped after its first chunk');
  const part = one('SELECT COUNT(*) n FROM tasks WHERE session_id=?', p.sid).n;
  assert.ok(part > 0 && part < 40, 'part of the file is in, the rest is not: ' + part);
  let rest; do rest = indexFile(p.pid, p.file, p.slug, { chunk: 1024, until: 0 }); while (rest.more);
  assert.equal(one('SELECT COUNT(*) n FROM tasks WHERE session_id=?', p.sid).n, 40, 'every prompt once, none twice');
  assert.equal(one('SELECT prompts FROM sessions WHERE id=?', p.sid).prompts, 40);
  assert.ok(!indexFile(p.pid, p.file, p.slug).more);

  const d = discover();
  for (let i = 40; i < 80; i++) fs.appendFileSync(p.file, prompt(p.root, p.sid, i, 'prompt ' + i + ' ' + 'y'.repeat(200), 'b' + i));
  let turns = 0;
  const tick = () => { turns++; imm = setImmediate(tick); };
  let imm = setImmediate(tick);
  const r = await catchUp(p.pid, d, null, { slice: -1, chunk: 1024 });
  clearImmediate(imm);
  assert.equal(r.files, 1);
  assert.ok(turns > 3, 'the event loop turned inside the one file: ' + turns);
  assert.equal(one('SELECT COUNT(*) n FROM tasks WHERE session_id=?', p.sid).n, 80);
});
