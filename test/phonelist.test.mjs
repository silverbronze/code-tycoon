// Phone lists show each session once (web/src/phonelist.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { phoneSessions, chatHash, foldReply, plainPreview, replyBar, needsAnswer, phoneReply, limitWarning, phoneTab, homeTab, tabHash, rowPicker } = await import('../web/src/phonelist.ts');

const s = (id, state, since = 1) => ({ id, state, since });

// regression: on the phone home the same session showed as a reply card in the to-do and as an open session card below it
test('a session shown elsewhere on the page is left out of the list', () => {
  const r = phoneSessions([s('a', 'waiting'), s('b', 'working')], new Set(['a']));
  assert.deepEqual(r.map(x => x.id), ['b']);
});

// regression: the phone listed idle and finished ("your turn") sessions; it now shows only what waits on you or runs
test('only sessions that need you or are working show', () => {
  const r = phoneSessions([s('a', 'ended'), s('b', 'idle'), s('c', 'waiting'), s('d', 'needs-you'), s('e', 'working')]);
  assert.deepEqual(r.map(x => x.id), ['d', 'e']);
});

// regression: a board task showed twice while it ran: its row, and an unnamed session card
test('the session of a running board task is left to the task\'s own row', () => {
  const r = phoneSessions([{ ...s('a', 'working'), task: 'abcdef0123' }, { ...s('b', 'working'), task: null }]);
  assert.deepEqual(r.map(x => x.id), ['b']);
});

test('cards go needs-you first, then newest first within a state', () => {
  const r = phoneSessions([s('old', 'working', 1), s('new', 'working', 5), s('ask', 'needs-you', 0)]);
  assert.deepEqual(r.map(x => x.id), ['ask', 'new', 'old']);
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

// regression: the phone's to-do listed every finished turn ("X has been done"), not only what needs a decision
test('a reply that only reports work done is not a question', () => {
  assert.equal(needsAnswer('The login redirect has been fixed.\n\nAll tests pass.'), false);
  assert.equal(needsAnswer('Done. See `a?b` in the code:\n\n```js\nx ? y : z\n```'), false);
  assert.equal(needsAnswer(null), false);
});

// regression: "Done. Want me to also do X?" sat in the phone's Needs you; an offer to do more is a finished job
test('a reply that only offers more work is not a question', () => {
  assert.equal(needsAnswer('Fixed the parser.\n\nShould I also update the docs?'), false);
  assert.equal(needsAnswer('Deployed.\n\nWant me to merge it?'), false);
  assert.equal(needsAnswer('All done. Let me know if you want the README updated too.'), false);
  assert.equal(needsAnswer('Done. Would you like me to ship it?'), false);
});

test('a reply that asks the user something is a question', () => {
  assert.equal(needsAnswer('Fixed the parser.\n\nWhich port should the server use?'), true);
  assert.equal(needsAnswer('Two ways to go.\n\nLet me know which one you prefer.'), true);
  assert.equal(needsAnswer('Done. Should I keep the old API, or drop it? Your call.'), true);
  assert.equal(needsAnswer('Built it.\n\n## Open questions\n- the port\n\nThat is all.'), true);
});

test('a phone shows a reply card only when it needs a decision', () => {
  const q = { text: 'Done.', asks: 0, running: false, failed: false, draft: false, error: false };
  assert.equal(phoneReply(q), false);
  assert.equal(phoneReply({ ...q, text: 'Want me to merge it?' }), false);
  assert.equal(phoneReply({ ...q, text: 'Which branch should it go to?' }), true);
  for (const k of ['asks', 'running', 'failed', 'draft', 'error']) assert.equal(phoneReply({ ...q, [k]: k === 'asks' ? 1 : true }), true, k);
});

// regression: the phone showed plan usage all the time; it should only warn when a limit nears the end
test('plan limits show only near the end, fullest first', () => {
  assert.deepEqual(limitWarning([{ percent: 40 }, { percent: 89 }]), []);
  assert.deepEqual(limitWarning([{ percent: 91 }, { percent: 97 }, { percent: 10 }]).map(l => l.percent), [97, 91]);
  assert.deepEqual(limitWarning(null), []);
});

test('the phone home opens on Sessions; #/todo opens To-do', () => {
  assert.equal(phoneTab(''), 'sessions');
  assert.equal(phoneTab('#/'), 'sessions');
  assert.equal(phoneTab('#/todo'), 'todo');
  assert.equal(phoneTab('#/p/x'), 'sessions');
  assert.equal(phoneTab(tabHash('todo')), 'todo');
  assert.equal(phoneTab(tabHash('sessions')), 'sessions');
});

// regression: a task the router couldn't place showed "Pick project" on its row with no picker
// there (the picker sat only in the To-do tab), so there was no way to pick from where it showed
test('a task waiting for its project carries the picker on its row', () => {
  assert.equal(rowPicker('unrouted'), 'route');
  assert.equal(rowPicker('targets'), 'targets');
  for (const s of ['routing', 'ready', 'running', 'needs-you', 'done', 'failed']) assert.equal(rowPicker(s), null);
});

// regression: leaving the home for Analytics, the home took the new address as its own and put '#/' back; Analytics' Home button then did nothing
test('the home page only follows its own addresses', () => {
  assert.deepEqual(['', '#', '#/', '#/todo'].map(homeTab), ['sessions', 'sessions', 'sessions', 'todo']);
  for (const x of ['#/analytics', '#/analytics/llm', '#/p/c%3A%2Fx', '#/p/c%3A%2Fx/chat/a']) assert.equal(homeTab(x), null, x);
});
