// The filters of the chat search as the page holds them (web/src/searchquery.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
const q = await import('../web/src/searchquery.ts');

const P = [{ pid: 'c:/code/codetycoon.dev', name: 'codetycoon.dev', at: 3 }, { pid: 'c:/code/auctions', name: 'Auctions', at: 2 }, { pid: 'c:/code/au-pair', name: 'au pair', at: 1 }];

test('typed filter words become filters, and the rest is what is looked for', () => {
  assert.deepEqual(q.takeWords('merge file:board.ts is:unread conflict', P), { text: 'merge conflict', f: { file: 'board.ts', state: 'unread' } });
  assert.deepEqual(q.takeWords('ran:"npm publish" in:prompts since:week sort:new', P).f, { ran: 'npm publish', who: 'user', since: '7d', sort: 'new' });
  assert.deepEqual(q.takeWords('project:auctions price', P), { text: 'price', f: { pid: 'c:/code/auctions' } });
  assert.deepEqual(q.takeWords('project:"au pair" is:task cli:codex is:doc', P).f, { pid: 'c:/code/au-pair', where: 'task', cli: 'codex', docs: '1' });
  assert.deepEqual(q.takeWords('http://x.y/z note:this project:nowhere', P), { text: 'http://x.y/z note:this project:nowhere', f: {} }, 'unknown words stay words');
  assert.deepEqual(q.takeWords('fix file:boa', P, false), { text: 'fix file:boa', f: {} }, 'while typing, the last word may still grow');
  assert.deepEqual(q.takeWords('fix file:boa ', P, false).f, { file: 'boa' });
});

test('@ and the start of a name offer projects', () => {
  assert.equal(q.atWord('merge @auc'), 'auc');
  assert.equal(q.atWord('@'), '');
  assert.equal(q.atWord('mail me@x'), null, 'an address is not a project');
  assert.equal(q.dropAt('merge @auc'), 'merge');
  assert.deepEqual(q.projectsLike('au', P).map(p => p.name), ['Auctions', 'au pair']);
  assert.deepEqual(q.projectsLike('tycoon', P).map(p => p.name), ['codetycoon.dev'], 'inside the name too, after those it starts with');
});

test('each filter is a chip, with the word it is typed as', () => {
  const f = { pid: 'c:/code/auctions', since: '7d', who: 'user', file: 'board.ts', state: 'unread', sort: 'new' };
  assert.deepEqual(q.chipsOf(f, P).map(c => [c.label, c.word]), [['Auctions', 'project:Auctions'], ['Last 7 days', 'since:week'], ['My prompts', 'in:prompts'],
    ['Unread', 'is:unread'], ['File: board.ts', 'file:board.ts'], ['Newest first', 'sort:new']]);
  assert.deepEqual(q.chipsOf({ pid: 'c:/gone/x' }).map(c => c.label), ['x'], 'a project no longer listed: its folder name');
  for (const c of q.chipsOf(f, P)) assert.deepEqual(q.takeWords(c.word + ' ', P, false).f[c.k], f[c.k], 'a chip typed back is the same filter: ' + c.word);
});

test('the address the server reads, and what may come back from a saved search', () => {
  assert.equal(q.paramsOf({ file: 'a b', pid: 'c:/x' }), 'pid=c%3A%2Fx&file=a%20b');
  assert.equal(q.narrows({ sort: 'new' }), false);
  assert.equal(q.narrows({ docs: '1' }), true);
  assert.deepEqual(q.cleanFilters({ pid: 'x', evil: 'y', since: 3, file: '' }), { pid: 'x' });
  assert.equal(q.searchLine('merge', { state: 'unread' }), 'merge · Unread');
});

test('where the search starts and where it can go', () => {
  assert.equal(q.pidOfHash('#/p/c%3A%2Fcode%2Fauctions/chat/abc'), 'c:/code/auctions');
  assert.equal(q.pidOfHash('#/task/abc'), null);
  assert.deepEqual(q.openedOf('#/task/t%201'), { task: 't 1' });
  assert.deepEqual(q.openedOf('#/p/c%3A%2Fx/chat/s1'), { s: 's1' });
  assert.equal(q.openedOf('#/p/c%3A%2Fx/city'), null);
  assert.deepEqual(q.goTo('auc', P).map(g => [g.label, g.what]), [['Auctions', 'Project']]);
  assert.deepEqual(q.goTo('analy', P).map(g => g.href), ['#/analytics']);
  assert.deepEqual(q.goTo('all pr', P).map(g => g.href), ['#/analytics/projects']);
  assert.deepEqual(q.goTo('a', P), [], 'one letter: nowhere yet');
});

// Status in place of When (the user, 2026-12-22)
test('the Status menu lists where a chat stands, typed is: words and chips agree with it', () => {
  assert.deepEqual(q.STATUSES.map(s => s[1]), ['Needs you', 'Working', 'Unread', 'Done', 'Live', 'Failed', 'Stopped']);
  assert.ok(!q.MORE.some(m => m[0] === 'state'), 'no status left under More');
  for (const [v, label] of q.STATUSES) {
    assert.deepEqual(q.takeWords('x is:' + v, P).f, { state: v });
    assert.equal(q.chipsOf({ state: v })[0].label, label);
    assert.equal(q.wordOf('state', v), 'is:' + v);
  }
  assert.equal(q.chipsOf({ state: 'finished' })[0].label, 'Finished'); // still typed
  assert.equal(q.chipsOf({ since: '7d' })[0].label, 'Last 7 days'); // since: is still typed
});
