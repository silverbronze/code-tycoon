// Phone lists show each session once (web/src/phonelist.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { phoneSessions, chatHash, foldReply, plainPreview, replyBar, pickTab, tabBadge } = await import('../web/src/phonelist.ts');

const s = (id, state, since = 1) => ({ id, state, since });

// regression: on the phone home the same session showed as a reply card in the to-do and as an open session card below it
test('a session shown elsewhere on the page is left out of the list', () => {
  const r = phoneSessions([s('a', 'waiting'), s('b', 'working')], new Set(['a']));
  assert.deepEqual(r.cards.map(x => x.id), ['b']);
});

test('ended sessions never show, idle ones fold apart from the cards', () => {
  const r = phoneSessions([s('a', 'ended'), s('b', 'idle'), s('c', 'waiting'), s('d', 'needs-you')]);
  assert.deepEqual(r.cards.map(x => x.id), ['d', 'c']);
  assert.deepEqual(r.idle.map(x => x.id), ['b']);
});

test('cards go needs-you first, then newest first within a state', () => {
  const r = phoneSessions([s('old', 'working', 1), s('new', 'working', 5), s('ask', 'needs-you', 0)]);
  assert.deepEqual(r.cards.map(x => x.id), ['ask', 'new', 'old']);
});

// regression: tapping a session on the phone opened the project's list, not the conversation
test('a session opens as its conversation', () => {
  assert.equal(chatHash('c:/x/y', 'abc'), '#/p/c%3A%2Fx%2Fy/chat/abc');
});

const quiet = { asks: 0, running: false, failed: false, draft: false, error: false };

// regression: one reply card (full text, merge line, five controls) filled a whole phone screen
test('a reply card starts folded on a phone, and opens on a tap', () => {
  assert.equal(foldReply(quiet, false), true);
  assert.equal(foldReply(quiet, true), false);
});

test('a reply that needs you, or holds your draft, never folds', () => {
  for (const k of ['asks', 'running', 'failed', 'draft', 'error']) assert.equal(foldReply({ ...quiet, [k]: k === 'asks' ? 1 : true }, false), false, k);
});

test('the folded preview is the reply as plain text', () => {
  assert.equal(plainPreview('## Done\n\n**2 slots:** runs with `--workers 2`.\n- one\n- [link](http://x)'), 'Done 2 slots: runs with --workers 2. one link');
  assert.equal(plainPreview('a\n```js\ncode()\n```\nb'), 'a b');
  assert.equal(plainPreview('x'.repeat(300)).length, 240);
});

// regression: on the phone a session's reply could only be OK'd or committed from its to-do card, so the session lived in two places
test('the session page offers the reply card\'s Commit or Merge', () => {
  assert.deepEqual(replyBar({ kind: 'main', branch: 'main', count: 2, can: true }), { line: '2 files not committed on main', merge: 'Commit' });
  assert.deepEqual(replyBar({ kind: 'main', branch: 'main', count: 0, can: true }), { line: 'Nothing left uncommitted', merge: null });
  assert.equal(replyBar({ kind: 'worktree', branch: 'task/x', base: 'main', dirty: 1, ahead: 0, can: true }).merge, 'Merge');
  assert.deepEqual(replyBar({ kind: 'none', why: 'not a git repo', can: false }), { line: 'not a git repo', merge: null });
});

// regression: the phone home was one long page (to-do, task box, tasks, sessions, projects, this PC) to scroll through
test('the phone home opens on the saved tab, To-do by default', () => {
  assert.equal(pickTab(null), 'todo');
  assert.equal(pickTab('sessions'), 'sessions');
  assert.equal(pickTab('city'), 'todo');
});

test('tab badges count what waits and what runs', () => {
  assert.equal(tabBadge('todo', { todo: 3, sessions: 2 }), 3);
  assert.equal(tabBadge('sessions', { todo: 3, sessions: 2 }), 2);
  assert.equal(tabBadge('projects', { todo: 3, sessions: 2 }), 0);
});
