// Phone lists show each session once (web/src/phonelist.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { phoneSessions, chatHash, foldReply, plainPreview, replyBar, needsAnswer, phoneReply, limitWarning, sessionOf, waitsOnYou, showsAsWorking } = await import('../web/src/phonelist.ts');

const s = (id, state, since = 1) => ({ id, state, since });

// regression: on the phone home the same session showed as a reply card and as an open session card below it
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
  for (const k of ['asks', 'failed', 'draft', 'error']) assert.equal(phoneReply({ ...q, [k]: k === 'asks' ? 1 : true }), true, k);
});

// regression: a session you had answered stayed under "Needs you" while it worked on the follow-up
test('a reply whose follow-up runs does not need you, whatever it asked before', () => {
  assert.equal(phoneReply({ text: 'Which branch should it go to?', asks: 0, running: true, failed: false, draft: false, error: false }), false);
});

// regression: the phone showed plan usage all the time; it should only warn when a limit nears the end
test('plan limits show only near the end, fullest first', () => {
  assert.deepEqual(limitWarning([{ percent: 40 }, { percent: 89 }]), []);
  assert.deepEqual(limitWarning([{ percent: 91 }, { percent: 97 }, { percent: 10 }]).map(l => l.percent), [97, 91]);
  assert.deepEqual(limitWarning(null), []);
});

// regression: with the To-do tab gone, Needs you and Working are on one page: a task that waits on
// the user (a question, its project to pick, a stuck merge) showed in both
test('a task that waits on you is under Needs you, not under Working too', () => {
  for (const x of ['needs-you', 'unrouted', 'targets']) assert.equal(waitsOnYou(x), true, x);
  for (const x of ['routing', 'ready', 'queued', 'running', 'done', 'failed', 'stopped']) assert.equal(waitsOnYou(x), false, x);
  assert.equal(waitsOnYou('done', true), true, 'finished, its branch not merged');
});

test('a change in several projects stays under Working while one of them still runs', () => {
  const run = { waits: false, finished: false }, ask = { waits: true, finished: false }, done = { waits: false, finished: true };
  assert.equal(showsAsWorking([run]), true);
  assert.equal(showsAsWorking([ask]), false);
  assert.equal(showsAsWorking([ask, run]), true);
  assert.equal(showsAsWorking([ask, done]), false);
});

test('a task opens the session it runs in now, else its latest one', () => {
  const t = { sid: 'old', runs: [{ sid: 'old' }, { sid: 'new' }] };
  assert.equal(sessionOf(t, 'live'), 'live');
  assert.equal(sessionOf(t), 'new');
  assert.equal(sessionOf({ sid: 'old', runs: [{ sid: null }] }), 'old');
  assert.equal(sessionOf({ sid: null, runs: [] }), null);
});
