// The filters of the chat search: read from the address (searchfilter.mjs), from what sessions did
// (searchevents.mjs), and applied by the index (searchindex.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { filtersOf, narrows, likeOf, STATUS } from '../server/searchfilter.mjs';
import { eventKeys } from '../server/searchevents.mjs';
import { SearchIndex } from '../server/searchindex.mjs';
import { scratch } from './helpers.mjs';

const DAY = 864e5, NOW = Date.UTC(2026, 11, 18);
const P = s => new URLSearchParams(s);

test('filters are read from the address, and unknown values are no filter', () => {
  assert.deepEqual(filtersOf(P('pid=/a&since=7d&who=user&where=task&cli=codex&state=unread&file=web\\src\\x.ts&ran=npm%20publish&docs=1&sort=new'), NOW),
    { pid: '/a', since: NOW - 7 * DAY, who: 'user', where: 'task', cli: 'codex', state: 'unread', file: 'web/src/x.ts', ran: 'npm publish', docs: true, sort: 'new' });
  assert.deepEqual(filtersOf(P('since=week&who=me&cli=vim&state=x&file=a&docs=yes&sort=old'), NOW), {}, 'one letter of a file is too little');
  assert.equal(narrows({ sort: 'new' }), false, 'an order alone picks nothing');
  assert.equal(narrows({ file: 'ab' }), true);
  assert.equal(likeOf('50%_a\\b'), '%50\\%\\_a\\\\b%');
});

function events(rows) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE events (id INTEGER PRIMARY KEY, project_id TEXT, session_id TEXT, ts INTEGER, kind TEXT, tool TEXT, path TEXT, detail TEXT)');
  const ins = db.prepare('INSERT INTO events(project_id, session_id, ts, kind, tool, path, detail) VALUES(?,?,?,?,?,?,?)');
  rows.forEach((r, i) => ins.run(r.pid || '/p', r.s, r.ts || i, r.kind, r.tool || null, r.path || null, r.detail || null));
  return db;
}

test('file:, ran: and documents pick sessions by what they did, each with why', () => {
  const db = events([
    { s: 'a', kind: 'read', tool: 'Read', path: '/p/web/src/board.ts' },
    { s: 'a', kind: 'write', tool: 'Edit', path: '/p/web/src/board.ts' },
    { s: 'b', kind: 'read', tool: 'Read', path: '/q/server/Board.mjs', pid: '/q' },
    { s: 'b', kind: 'cmd', tool: 'Bash', detail: 'npm   publish --access public' },
    { s: 'c', kind: 'write', tool: 'Write', path: '/p/docs/plan.md' },
    { s: 'c', kind: 'write', tool: 'Write', path: '/p/src/x.ts' },
    { s: 'e', kind: 'write', tool: 'Edit', path: 'C:/p/.claude/worktrees/task-1/web/Board2.ts', pid: 'c:/p' },
    { s: 'd', kind: 'read', tool: 'Read', path: 'C:/elsewhere/deep/a/b/board.txt', pid: 'c:/p' },
  ]);
  assert.equal(eventKeys(db, {}), null, 'no such filter: no list');
  const f = eventKeys(db, { file: 'board' });
  assert.deepEqual(Object.fromEntries(f), { a: ['edited web/src/board.ts'], b: ['read server/Board.mjs'], d: ['read a/b/board.txt'], e: ['edited web/Board2.ts'] }, 'an edit hides the read of the same file; case is ignored');
  assert.deepEqual([...eventKeys(db, { file: 'board', pid: '/q' }).keys()], ['b']);
  assert.deepEqual([...eventKeys(db, { ran: 'npm publish' }).keys()], [], 'a command is matched as written');
  assert.deepEqual([...eventKeys(db, { ran: 'publish' })], [['b', ['ran npm publish --access public']]]);
  assert.deepEqual([...eventKeys(db, { docs: true })], [['c', ['wrote docs/plan.md']]]);
  assert.deepEqual([...eventKeys(db, { file: 'board', ran: 'publish' }).keys()], ['b'], 'every filter must hold');
  assert.deepEqual([...eventKeys(db, { file: '100%' }).keys()], [], '% is a letter, not any text');
});

const L = o => JSON.stringify(o);
const you = (text, ts) => L({ type: 'user', timestamp: new Date(ts).toISOString(), message: { role: 'user', content: text } });
const claude = (text, id, ts) => L({ type: 'assistant', timestamp: new Date(ts).toISOString(), message: { id, content: [{ type: 'text', text }] } });
let n = 0;
function index(chats, extra = []) {
  const dir = scratch('searchf'), src = [];
  for (const [key, c] of Object.entries(chats)) {
    const file = path.join(dir, key + '.jsonl');
    fs.writeFileSync(file, c.lines.map(l => l + '\n').join(''));
    const { lines, agent = 'claude', ...rest } = c;
    src.push({ key, group: null, pid: 'p', ts: Date.now(), title: null, files: [{ file, agent }], ...rest });
  }
  const ix = new SearchIndex(path.join(dir, `f${++n}.db`));
  ix.setSources([...src, ...extra]);
  ix.catchUp();
  return { ix, find: (q, o) => ix.search(q, o).rows.map(r => r.group) };
}

test('the index keeps to the filters: who said it, since when, task or session, which CLI', () => {
  const now = Date.now(), old = now - 40 * DAY;
  const { ix, find } = index({
    a: { lines: [you('the comet is late', old), claude('nothing about it', 'm1', old)], ts: old },
    b: { lines: [you('look at this', now), claude('the comet came back', 'm2', now)], ts: now, pid: 'q' },
    c: { lines: [you('a comet in a task', now)], group: 'task:t' },
    d: { lines: [you('no such word', now)], agent: 'codex' },
  }, [{ key: 'task:t', group: 'task:t', pid: 'p', ts: now, title: 'Codex task', files: [] }]);
  assert.deepEqual(find('comet').sort(), ['a', 'b', 'task:t']);
  assert.deepEqual(find('comet', { who: 'user' }).sort(), ['a', 'task:t'], 'only your prompts');
  assert.deepEqual(find('comet', { who: 'text' }), ['b'], 'only the replies');
  assert.deepEqual(find('comet', { since: now - 7 * DAY }).sort(), ['b', 'task:t']);
  assert.deepEqual(find('comet', { where: 'task' }), ['task:t']);
  assert.deepEqual(find('comet', { where: 'session' }).sort(), ['a', 'b']);
  assert.deepEqual(find('comet', { cli: 'claude' }).sort(), ['a', 'b', 'task:t'], 'a task is picked by its sessions');
  assert.deepEqual(find('comet', { cli: 'codex' }), []);
  assert.deepEqual(ix.search('', { browse: true, cli: 'codex' }).rows.map(x => x.group), ['d']);
  assert.deepEqual(find('comet', { keys: [new Set(['c'])] }), ['task:t'], 'a session in the list brings its task');
  assert.deepEqual(find('comet', { skip: new Set(['task:t', 'a']) }), ['b']);
  assert.deepEqual(find('comet', { sort: 'new' })[2], 'a', 'newest first');
  const r = ix.search('comet', { pid: 'p' });
  assert.deepEqual(r.rows.map(x => x.group).sort(), ['a', 'task:t']);
  assert.deepEqual(r.projects, [{ pid: 'p', n: 2 }, { pid: 'q', n: 1 }], 'the counts per project see past the project picked');
  assert.equal(r.all, 3);
});

test('with no words a filter lists its chats, the newest first, with why each was picked', () => {
  const now = Date.now();
  const { ix } = index({ a: { lines: [you('one', now)], ts: now - DAY }, b: { lines: [you('two', now)], ts: now } });
  assert.deepEqual(ix.search('', {}).rows, [], 'nothing typed and no filter: nothing');
  const r = ix.search('', { browse: true, keys: [new Set(['a', 'b'])], notes: new Map([['a', ['edited x.ts']]]) });
  assert.deepEqual(r.rows.map(x => [x.group, x.why, x.hits]), [['b', [], 0], ['a', ['edited x.ts'], 0]]);
  assert.equal(r.total, 2);
  assert.deepEqual(ix.search('', { browse: true, since: now - 3600e3 }).rows.map(x => x.group), ['b']);
});

// Status in place of When (the user, 2026-12-22): live, done, failed and stopped beside needs/working/unread
test('each status keeps the tasks and own sessions it names', () => {
  const NOW = 1_800_000_000_000, P = s => new URLSearchParams(s);
  for (const s of ['needs', 'working', 'unread', 'done', 'live', 'failed', 'stopped', 'finished']) assert.equal(filtersOf(P('state=' + s), NOW).state, s);
  const T = { done: { state: 'done' }, shipped: { state: 'done', live: true }, failed: { state: 'failed' }, stopped: { state: 'stopped' }, run: { state: 'running' }, ask: { state: 'needs-you' } };
  const kept = st => Object.keys(T).filter(k => STATUS[st].not ? !STATUS[st].task(T[k]) : STATUS[st].task(T[k]));
  assert.deepEqual(kept('done'), ['done', 'shipped']);
  assert.deepEqual(kept('live'), ['shipped']);
  assert.deepEqual(kept('failed'), ['failed']);
  assert.deepEqual(kept('stopped'), ['stopped']);
  assert.deepEqual(kept('finished'), ['done', 'shipped', 'failed', 'stopped']);
  assert.deepEqual(kept('working'), ['run']);
  assert.deepEqual(kept('needs'), ['ask']);
  // a session of the user's own at rest is done; live, failed and stopped are only known of board tasks
  assert.equal(STATUS.done.live({ state: 'ended' }), false); // not skipped
  assert.equal(STATUS.done.live({ state: 'working' }), true); // skipped
  for (const s of ['live', 'failed', 'stopped']) assert.equal(STATUS[s].live, undefined);
});
