// Which session stands under which (web/src/nest.ts, sidelist.ts) and what the message box of a
// session's page says (ownpage.ts, nextmode.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.addEventListener ||= () => {};
globalThis.location ||= { protocol: 'http:', host: 'x', hash: '' };
globalThis.document ||= { addEventListener() {}, visibilityState: 'visible' };
globalThis.WebSocket = class { close() {} };
globalThis.localStorage ||= { getItem: () => null, setItem() {} };
const { kinKey, nestUnder } = await import('../web/src/nest.ts');
const { threads, foldOf } = await import('../web/src/sidelist.ts');
const { resolved, nextLine } = await import('../web/src/nextmode.ts');
const { atWork, endOfOwn, ownBox, sinceOf } = await import('../web/src/ownpage.ts');

const nest = (list, ups) => nestUnder(list, x => x, x => ups[x] || null).map(t => t.map(n => n.row + n.depth + (n.more ? '+' : '')).join(' '));

test('a row is known by its task, else by its session', () => {
  assert.equal(kinKey({ task: 'a', sid: 'b' }), 't:a');
  assert.equal(kinKey({ task: null, sid: 'b' }), 's:b');
  assert.equal(kinKey(null), null);
});

test('a fresh session stands under the one it came from, older ones first', () => {
  assert.deepEqual(nest(['c2', 'x', 'c1', 'p'], { c1: 'p', c2: 'p' }), ['p0 c11+ c21', 'x0']);
  assert.deepEqual(nest(['b', 'a'], { b: 'gone' }), ['b0', 'a0']); // what it came from is not in the list
});

test('a long thread stops moving in, and two that name each other are not lost', () => {
  assert.deepEqual(nest(['e', 'd', 'c', 'b', 'a'], { b: 'a', c: 'b', d: 'c', e: 'd' }), ['a0 b1 c2 d3 e3']);
  assert.equal(nest(['a', 'b'], { a: 'b', b: 'a' }).join(' ').split(' ').length, 2);
});

test('the sidebar: a thread is under Working while one of it works, and what needs you stays in its box', () => {
  const row = (key, up = null) => ({ key, up });
  const t = threads({ needs: [row('n', 'p')], working: [row('w', 'p')], finished: [row('p'), row('k', 'n'), row('z')] });
  const keys = l => l.map(x => x.map(n => n.row.key + n.depth).join(' '));
  assert.deepEqual(keys(t.working), ['p0 k1 w1']);
  assert.deepEqual(keys(t.finished), ['z0']);
});

const pv = o => ({ mode: 'fresh', sure: true, why: 'a new piece of work', canResume: true, canFresh: true, ctx: 50000, ...o });
test('where the next prompt goes', () => {
  assert.equal(resolved('auto', pv()), 'fresh');
  assert.equal(resolved('auto', null), null);
  assert.equal(resolved('continue', pv({ canResume: false })), null);
  assert.equal(resolved('fresh', pv({ canFresh: false })), 'continue'); // a task that has not ended
});
test('the line under the box says it, and why', () => {
  assert.match(nextLine('auto', pv(), false, true).text, /Auto → Fresh \+ brief: a new piece of work/);
  assert.match(nextLine('continue', pv(), false, true).text, /50k tokens/);
  assert.equal(nextLine('continue', pv(), true, true).stop, true); // it works: a second turn has to wait
  assert.equal(nextLine('fresh', pv(), true, true).stop, false); // a new session does not
  assert.equal(nextLine('continue', pv({ canResume: false }), false, true).stop, true);
});

test('a session of the user’s own is said in the words of a task', () => {
  assert.equal(atWork('working'), true);
  assert.equal(atWork('idle'), false);
  const said = [{ k: 'user', text: 'x', ts: 5 }, { k: 'text', text: 'Done.', ts: 6 }];
  assert.equal(sinceOf(said), 5);
  assert.deepEqual(endOfOwn({ messages: said }, null), { dot: 'ok', text: 'Finished' });
  assert.equal(endOfOwn({ messages: said.slice(0, 1) }, null).dot, 'warn');
  assert.equal(endOfOwn({ messages: [] }, null), null);
  assert.match(endOfOwn({ messages: said }, { merge: { kind: 'none' }, follow: { error: 'no network' } }).text, /Failed · no network/);
  assert.equal(ownBox({ busy: false, to: 'fresh', ans: null, line: { stop: false } }).send, 'Send to a new session'); // regression: the button read "Start fresh" (its words now only for screen readers, it shows Go!)
  assert.equal(ownBox({ busy: false, to: 'continue', ans: null, line: { stop: false } }).send, 'Send follow-up');
});

// the user, 2026-12-18: the threads in the sidebar fold, the history folded by default
test('a thread folds under its first row', () => {
  const r = (key, at, unread) => ({ key, at, unread, href: '#/x/' + key });
  const t = [{ row: r('p', 1), depth: 0 }, { row: r('a', 5, true), depth: 1 }, { row: r('b', 3), depth: 1 }];
  const none = new Map(), no = () => false;
  assert.equal(foldOf(t.slice(0, 1), false, none, no), null); // alone: nothing to fold
  assert.deepEqual(foldOf(t, false, none, no), { key: 'p', n: 2, at: 5, unread: true, open: false }); // history: folded
  assert.equal(foldOf(t, true, none, no).open, true); // at work: open
  assert.equal(foldOf(t, false, none, x => x.key === 'b').open, true); // its page is on screen
  assert.equal(foldOf(t, true, new Map([['p', false]]), no).open, false); // the user's pick wins
});
