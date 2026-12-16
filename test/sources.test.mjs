// Sessions of every CLI, wherever it keeps them (docs/session-sources.md): archived and old Codex
// rollouts, old Gemini files, Claude workflow agents, all read as full conversations, and our own
// copy of the ones their CLI deletes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { scratch } from './helpers.mjs';

const TDIR = scratch('transcripts'), CODEX = scratch('codex'), GEMINI = scratch('gemini'), CLAUDE = scratch('claude-dir');
process.env.CODETYCOON_TRANSCRIPT_DIRS = TDIR;
process.env.CODEX_HOME = CODEX;
process.env.GEMINI_CLI_HOME = GEMINI;
process.env.CLAUDE_CONFIG_DIR = CLAUDE;
const { discover, indexProject } = await import('../server/indexer.mjs');
const { db } = await import('../server/db.mjs');
const { slugFor, projectId, norm } = await import('../server/paths.mjs');
const { conversation } = await import('../server/conversation.mjs');
const { codexConversation, geminiConversation } = await import('../server/foreignconv.mjs');
const { patchFiles, codexPrompt } = await import('../server/codex.mjs');
const { keepCopy, atRisk, copyOf, readable } = await import('../server/sessioncopy.mjs');
const { SearchIndex, messagesIn } = await import('../server/searchindex.mjs');

const T0 = Date.parse('2026-12-01T10:00:00.000Z'), iso = min => new Date(T0 + min * 60e3).toISOString();
const J = list => list.map(o => JSON.stringify(o) + '\n').join('');
const one = (sql, ...a) => db.prepare(sql).get(...a);
const write = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); return f; };
const project = () => { const root = norm(scratch('proj')); return { root, pid: projectId(root) }; };
const rest = f => { const t = new Date(Date.now() - 3600e3); fs.utimesSync(f, t, t); }; // nobody writes it now
let n = 0;
const uuid = () => `22222222-2222-4222-8222-${String(++n).padStart(12, '0')}`;

const ev = (min, payload) => ({ timestamp: iso(min), type: 'event_msg', payload });
const item = (min, it) => ev(min, { type: 'item_completed', item: it });
const paged = (root, sid) => [
  { timestamp: iso(0), type: 'session_meta', payload: { id: sid, cwd: root, cli_version: '0.177.4', history_mode: 'paginated' } },
  { timestamp: iso(0), type: 'turn_context', payload: { cwd: root, model: 'gpt-6.1' } },
  item(1, { type: 'UserMessage', id: 'u-' + sid, content: [{ type: 'text', text: 'add subtract' }] }),
  item(2, { type: 'AgentMessage', id: 'a1', content: [{ type: 'Text', text: 'I will read the file.' }] }),
  { timestamp: iso(2), type: 'response_item', payload: { type: 'custom_tool_call', name: 'apply_patch', call_id: 'zz', input: '*** Begin Patch\n*** Add File: no.js\n+x\n*** End Patch' } },
  item(3, { type: 'CommandExecution', id: 'c-' + sid, command: ['bash', '-lc', 'npm test'], status: 'failed', exit_code: 1, aggregated_output: '1 failing\n' }),
  item(4, { type: 'FileChange', id: 'f1', status: 'completed', changes: { [root + '/math.js']: { type: 'update', unified_diff: '@@ -1 +1,2 @@\n a\n-b\n+c\n+d\n', move_path: null }, [root + '/new.js']: { type: 'add', content: 'x\ny\n' } } }),
  item(5, { type: 'AgentMessage', id: 'a2', content: [{ type: 'Text', text: 'Done.' }] }),
];
const rollout = (sid, dir = path.join(CODEX, 'sessions', '2026', '12', '01')) => path.join(dir, `rollout-2026-12-01T10-00-00-${sid}.jsonl`);

// regression: a Codex session opened as prompts and tool names only, without a word of Codex's
test('a Codex session reads as a conversation: replies, commands with output, diffs', () => {
  const p = project(), sid = uuid();
  write(rollout(sid), J(paged(p.root, sid)));
  indexProject(p.pid, discover());
  const c = conversation(sid);
  assert.equal(c.session.source, 'transcript');
  assert.deepEqual(c.messages.map(m => m.k), ['user', 'text', 'tool', 'tool', 'tool', 'text']);
  const [, first, cmd, edit, add, last] = c.messages;
  assert.equal(first.mid, true);
  assert.deepEqual([cmd.tool, cmd.input, cmd.out, cmd.err], ['Bash', 'npm test', '1 failing', true]);
  assert.deepEqual([edit.tool, edit.title, edit.add, edit.del, edit.input], ['Edit', 'math.js', 2, 1, '  a\n- b\n+ c\n+ d']);
  assert.deepEqual([add.tool, add.title, add.created, add.add], ['Write', 'new.js', true, 2]);
  assert.equal(last.text, 'Done.');
});

// regression: `codex archive` moves the file where nothing looked, and the session lost its words
test('an archived Codex session is found, and one archived later is not counted twice', () => {
  const p = project(), old = uuid(), sid = uuid(), gone = path.join(CODEX, 'archived_sessions');
  write(rollout(old, gone), J(paged(p.root, old)));
  const f = write(rollout(sid), J(paged(p.root, sid)));
  indexProject(p.pid, discover());
  assert.equal(conversation(old).messages.at(-1).text, 'Done.');
  const events = () => one('SELECT COUNT(*) n FROM events WHERE session_id=?', sid).n, before = events();
  fs.renameSync(f, rollout(sid, gone));
  indexProject(p.pid, discover());
  assert.equal(events(), before);
  assert.equal(one('SELECT COUNT(*) n FROM transcripts WHERE session_id=?', sid).n, 1);
  assert.equal(one('SELECT prompts FROM sessions WHERE id=?', sid).prompts, 1);
  assert.equal(conversation(sid).messages.length, 6);
});

const legacy = (root, sid) => [
  { timestamp: iso(0), type: 'session_meta', payload: { id: sid, cwd: root, cli_version: '0.60.0' } },
  { timestamp: iso(0), type: 'turn_context', payload: { cwd: root, model: 'gpt-5' } },
  { timestamp: iso(1), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'fix it' }] } },
  ev(1, { type: 'user_message', message: 'fix it' }),
  { timestamp: iso(2), type: 'response_item', payload: { type: 'function_call', name: 'shell', call_id: 'l1-' + sid, arguments: JSON.stringify({ command: ['bash', '-lc', 'npm test'], workdir: root }) } },
  { timestamp: iso(2), type: 'response_item', payload: { type: 'function_call_output', call_id: 'l1-' + sid, output: JSON.stringify({ output: '2 failing', metadata: { exit_code: 1 } }) } },
  { timestamp: iso(3), type: 'response_item', payload: { type: 'custom_tool_call', name: 'apply_patch', call_id: 'l2-' + sid, input: '*** Begin Patch\n*** Update File: src/a.js\n@@\n-old\n+new\n*** End Patch' } },
  { timestamp: iso(3), type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'l2-' + sid, output: 'Exit code: 0\nWall time: 0 seconds\nOutput:\nSuccess' } },
  ev(4, { type: 'agent_message', message: 'Fixed.' }),
  ev(4, { type: 'token_count', info: { total_token_usage: { total_tokens: 130 }, last_token_usage: { input_tokens: 100, cached_input_tokens: 60, output_tokens: 30 } } }),
  ev(5, { type: 'token_count', info: { total_token_usage: { total_tokens: 130 }, last_token_usage: { input_tokens: 100, cached_input_tokens: 60, output_tokens: 30 } } }),
];
test('a Codex session from before item_completed is read too: prompts, tools with outcomes, usage, words', () => {
  const p = project(), sid = uuid();
  write(rollout(sid), J(legacy(p.root, sid)));
  indexProject(p.pid, discover());
  assert.equal(one('SELECT prompt FROM tasks WHERE session_id=?', sid).prompt, 'fix it');
  assert.equal(one("SELECT ok FROM events WHERE session_id=? AND kind='cmd'", sid).ok, 0);
  assert.equal(one("SELECT path FROM events WHERE session_id=? AND kind='write'", sid).path, p.root + '/src/a.js');
  const u = db.prepare('SELECT tin, tcr, tout FROM usage WHERE session_id=?').all(sid);
  assert.deepEqual(u.map(x => [x.tin, x.tcr, x.tout]), [[40, 60, 30]], 'a repeated count is one call');
  const m = conversation(sid).messages;
  assert.deepEqual(m.map(x => x.k), ['user', 'tool', 'tool', 'text']);
  assert.deepEqual([m[1].out, m[1].err, m[2].title, m[2].input], ['2 failing', true, 'src/a.js', '- old\n+ new']);
  assert.deepEqual(messagesIn(J(legacy(p.root, sid)).split('\n'), 'codex').map(x => [x.role, x.text]), [['user', 'fix it'], ['text', 'Fixed.']]);
});

test('Codex: the patch text names its files, and the editor\'s context is not part of the prompt', () => {
  assert.deepEqual(patchFiles('*** Begin Patch\n*** Delete File: a\n*** Update File: b\n*** Move to: c\n@@\n+x\n*** End Patch').map(f => [f.type, f.path, f.move_path]),
    [['delete', 'a', undefined], ['update', 'b', 'c']]);
  assert.equal(codexPrompt('# Context from my IDE setup:\n\n## Open tabs:\n- a.ts\n\n## My request for Codex:\nrename it'), 'rename it');
  assert.equal(codexPrompt('## My request for Codex: is a heading'), '## My request for Codex: is a heading');
});

const gem = (sid) => ({ sessionId: sid, projectHash: 'h', startTime: iso(0), lastUpdated: iso(9) });
const gmsgs = sid => [
  { id: 'g1' + sid, timestamp: iso(1), type: 'user', content: [{ text: 'what is here?' }] },
  { id: 'g2' + sid, timestamp: iso(2), type: 'gemini', model: 'gemini-3', content: 'Let me look.', thoughts: [{ subject: 'Plan', description: 'list it' }],
    toolCalls: [{ id: 't1' + sid, name: 'run_shell_command', args: { command: 'ls' }, status: 'success', timestamp: iso(2), result: [{ functionResponse: { response: { output: 'a.js\nb.js' } } }] }] },
  { id: 'g3' + sid, timestamp: iso(3), type: 'gemini', model: 'gemini-3', content: 'Two files.' },
];
const gdir = (p, name = 'proj' + (++n)) => { write(path.join(GEMINI, '.gemini', 'tmp', name, '.project_root'), p.root); return path.join(GEMINI, '.gemini', 'tmp', name, 'chats'); };

test('a Gemini session reads as a conversation, the last copy of each message, without what was rewound', () => {
  const s = 'x', [u, g, end] = gmsgs(s);
  const early = { ...g, content: '', toolCalls: [{ ...g.toolCalls[0], status: 'scheduled', result: undefined }] };
  const m = geminiConversation(J([gem(s), u, early, g, { $set: { lastUpdated: iso(3) } }, end, { id: 'w', timestamp: iso(4), type: 'user', content: 'wrong turn' }, { id: 'w2', type: 'gemini', content: 'oops' }, { $rewindTo: 'w' }]));
  assert.deepEqual(m.map(x => x.k), ['user', 'think', 'text', 'tool', 'text']);
  assert.deepEqual([m[3].tool, m[3].input, m[3].out, m[3].rows], ['Bash', 'ls', 'a.js\nb.js', 2]);
  assert.equal(m[4].text, 'Two files.');
});

// regression: Gemini sessions from before the JSONL log were never found
test('an old Gemini session (one JSON object) is read, and gone on as a log it still counts once', () => {
  const p = project(), sid = uuid(), dir = gdir(p), f = path.join(dir, 'session-2026-01-01T10-00-22222222.json');
  write(f, JSON.stringify({ ...gem(sid), messages: gmsgs(sid) }, null, 2));
  const count = () => [one('SELECT prompts FROM sessions WHERE id=?', sid).prompts, one('SELECT COUNT(*) n FROM events WHERE session_id=?', sid).n];
  indexProject(p.pid, discover());
  const was = count();
  assert.equal(was[0], 1);
  assert.equal(one('SELECT entrypoint FROM sessions WHERE id=?', sid).entrypoint, 'gemini');
  assert.equal(conversation(sid).messages.at(-1).text, 'Two files.');
  write(f + 'l', J([gem(sid), ...gmsgs(sid), { id: 'g4' + sid, timestamp: iso(8), type: 'user', content: 'and now?' }]));
  indexProject(p.pid, discover());
  assert.deepEqual(count(), [2, was[1]]);
  assert.deepEqual(conversation(sid).messages.filter(m => m.k === 'user').map(m => m.text), ['what is here?', 'and now?']);
});

test('a Gemini folder named by the hash of a known project belongs to it', () => {
  const p = project(), sid = uuid();
  write(path.join(TDIR, slugFor(p.root), uuid() + '.jsonl'), J([{ type: 'user', cwd: p.root, timestamp: iso(0), message: { role: 'user', content: 'hi' } }]));
  const native = /^[A-Za-z]:/.test(p.root) ? p.root.replace(/\//g, '\\') : p.root;
  const hash = crypto.createHash('sha256').update(native).digest('hex');
  write(path.join(GEMINI, '.gemini', 'tmp', hash, 'chats', 'session-2025-11-01T10-00-hashed00.json'), JSON.stringify({ ...gem(sid), messages: gmsgs(sid) }));
  indexProject(p.pid, discover());
  assert.equal(one('SELECT project_id FROM sessions WHERE id=?', sid).project_id, p.pid);
});

// regression: agents of a workflow sit one folder deeper and were not read
test('a Claude workflow\'s agents count as agents of their session', () => {
  const p = project(), sid = uuid(), dir = path.join(TDIR, slugFor(p.root)), L = { cwd: p.root, sessionId: sid };
  write(path.join(dir, sid + '.jsonl'), J([{ ...L, type: 'user', uuid: 'w1', timestamp: iso(0), origin: { kind: 'human' }, message: { role: 'user', content: 'run the workflow' } }]));
  write(path.join(dir, sid, 'subagents', 'workflows', 'wf_1', 'agent-abc.jsonl'), J([{ ...L, type: 'assistant', timestamp: iso(1), message: { id: 'wm', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'wt1', name: 'Read', input: { file_path: p.root + '/a.js' } }] } }]));
  write(path.join(dir, sid, 'subagents', 'workflows', 'wf_1', 'journal.jsonl'), J([{ x: 1 }]));
  indexProject(p.pid, discover());
  assert.equal(one("SELECT agent_id FROM events WHERE tuid='wt1'").agent_id, 'abc');
  assert.equal(one("SELECT session_id FROM transcripts WHERE agent_id='abc'").session_id, sid);
  assert.equal(one("SELECT COUNT(*) n FROM transcripts WHERE file LIKE '%journal%'").n, 0);
});

// regression: a session its CLI had deleted was gone from the app too
test('a session deleted by its CLI is still read whole, from our copy', async () => {
  const p = project(), sid = uuid(), f = write(path.join(gdir(p), 'session-2026-12-01T10-00-deleted0.jsonl'), J([gem(sid), ...gmsgs(sid)]));
  indexProject(p.pid, discover());
  assert.equal(await keepCopy(f), false, 'not while it is being written');
  rest(f);
  assert.equal(await keepCopy(f), true);
  assert.equal(await keepCopy(f), false, 'nothing new in it');
  const whole = conversation(sid).messages;
  fs.rmSync(f);
  const c = conversation(sid);
  assert.equal(c.session.source, 'transcript');
  assert.deepEqual(c.messages, whole);
  // the search, built anew after that, finds it too
  const ix = new SearchIndex(path.join(scratch('search'), 's.db'));
  ix.setSources([{ key: sid, group: null, pid: p.pid, ts: T0, title: null, files: [{ file: f, agent: 'gemini' }] }]);
  ix.catchUp();
  assert.equal(ix.search('two files').rows.length, 1);
  ix.close();
  fs.rmSync(copyOf(f)); fs.rmSync(readableDir(), { recursive: true, force: true });
  assert.equal(conversation(sid).session.source, 'index', 'without a copy: prompts and tool calls');
});
const readableDir = () => path.join(path.dirname(path.dirname(copyOf(rollout('x')))), '.opened');

test('a copy never loses what a shorter file left out', async () => {
  const f = write(rollout(uuid()), J(paged('/home/x/p', 'long')));
  rest(f); await keepCopy(f);
  fs.writeFileSync(f, 'short\n'); fs.utimesSync(f, new Date(), new Date(Date.now() - 1800e3));
  await keepCopy(f);
  const base = path.basename(f);
  assert.equal(fs.readdirSync(path.dirname(copyOf(f))).filter(x => x.startsWith(base)).length, 2);
  fs.rmSync(f);
  assert.equal(fs.readFileSync(readable(f), 'utf8'), 'short\n');
});

test('Claude sessions are copied only while Claude Code would delete them', () => {
  const f = path.join(CLAUDE, 'projects', 'p', 's.jsonl');
  assert.equal(atRisk(f), true, '30 days by default');
  write(path.join(CLAUDE, 'settings.json'), JSON.stringify({ cleanupPeriodDays: 3650 }));
  assert.equal(atRisk(f), false);
  assert.equal(atRisk(path.join(TDIR, 'p', 's.jsonl')), false);
  assert.equal(atRisk(rollout(uuid())), true);
});

test('search: an archived Codex session is found once', () => {
  const dir = scratch('search'), sid = uuid(), f = write(rollout(sid), J(paged('/home/x/p', sid)));
  const ix = new SearchIndex(path.join(dir, 's.db')), src = file => [{ key: sid, group: null, pid: 'p', ts: T0, title: null, files: [{ file, agent: 'codex' }] }];
  ix.setSources(src(f)); ix.catchUp();
  const to = rollout(sid, path.join(CODEX, 'archived_sessions'));
  fs.renameSync(f, to);
  ix.setSources(src(to)); ix.catchUp();
  assert.equal(ix.db.prepare("SELECT COUNT(*) n FROM msgs WHERE text='Done.'").get().n, 1);
  ix.close();
});

test('codexConversation: an interruption is a note, a board prompt shows your words', () => {
  const m = codexConversation(J([item(1, { type: 'UserMessage', id: 'u', content: [{ type: 'text', text: 'go' }] }), ev(2, { type: 'turn_aborted' })]).split('\n'));
  assert.deepEqual(m.map(x => [x.k, x.text]), [['user', 'go'], ['note', 'Interrupted by you']]);
});
