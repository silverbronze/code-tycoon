// The desktop's tabs (web/src/tablist.ts, tabs.ts) and the words kept in them (drafts.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const store = new Map();
globalThis.sessionStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) };
globalThis.addEventListener ||= () => {};
const { tabKey, openTab, closeTab, swapTab, nameTab, readTabs } = await import('../web/src/tablist.ts');
const { stash, unstash, keepDraft } = await import('../web/src/drafts.ts');
const tab = id => ({ hash: '#/task/' + id, title: id });
const abc = [tab('a'), tab('b'), tab('c')];

test('a task, a session and a project each have a tab; the home, a city and Analytics do not', () => {
  assert.deepEqual(['#/task/a', '#/p/x/chat/s1', '#/p/x', '#/p/x/city', '#/p/x/s/s1', '#/', '', '#/analytics'].map(tabKey), ['task:a', 'chat:s1', 'project:x', null, null, null, null, null]);
});
test('a page opens as the last tab, once', () => {
  assert.deepEqual(openTab(abc, '#/task/d').map(t => t.hash).at(-1), '#/task/d');
  assert.equal(openTab(abc, '#/task/b'), abc);
  assert.equal(openTab(abc, '#/'), abc);
});
test('closing the tab on screen goes to its neighbour, closing another one goes nowhere', () => {
  assert.equal(closeTab(abc, '#/task/b', '#/task/b').go, '#/task/c');
  assert.equal(closeTab(abc, '#/task/c', '#/task/c').go, '#/task/b');
  assert.equal(closeTab([tab('a')], '#/task/a', '#/task/a').go, '#/');
  const r = closeTab(abc, '#/task/a', '#/task/b');
  assert.deepEqual([r.go, r.tabs.length], [null, 2]);
});
// regression: closing a file's tab went to the next tab, not back to the session it was opened from
test('closing a file goes back to the page it was opened from', () => {
  const chat = '#/p/x/chat/s1', doc = '#/doc/s1/a.md';
  const t = openTab([...abc, { hash: chat, title: 's' }], doc, '', chat);
  assert.equal(t.at(-1).from, chat);
  assert.equal(closeTab(t, doc, doc).go, chat);
  assert.equal(closeTab(openTab(abc, doc, '', '#/task/a'), doc, doc).go, '#/task/a');
  assert.equal(closeTab(openTab(t, '#/task/d'), doc, doc).go, chat); // its opener, not the neighbour
  assert.equal(closeTab(t, doc, chat).go, null); // not on screen: nowhere
  assert.equal(openTab(abc, '#/task/d', '', chat).at(-1).from, undefined); // only a file's tab keeps it
  assert.equal(readTabs(JSON.stringify(t)).at(-1).from, chat); // kept through a reload
});
test('the task the server made instead takes over the tab, or the one it has already', () => {
  assert.deepEqual(swapTab(abc, '#/task/b', '#/task/z').map(t => t.hash), ['#/task/a', '#/task/z', '#/task/c']);
  assert.deepEqual(swapTab(abc, '#/task/b', '#/task/a').map(t => t.hash), ['#/task/a', '#/task/c']);
});
// regression: the tab of a session too old for the sidebar read "Session"
test('a page names its own tab', () => {
  const at = '#/p/x/chat/s1', tabs = openTab(openTab([], '#/task/a', 'A'), at);
  const named = nameTab(tabs, at, 'Fix the gate');
  assert.deepEqual(named.map(t => t.title), ['A', 'Fix the gate']);
  assert.equal(nameTab(named, at, 'Fix the gate'), named); // nothing new: nothing to draw
  assert.equal(nameTab(named, at, ''), named);
  assert.equal(nameTab(named, '#/p/x/chat/other', 'No tab'), named);
});

test('kept tabs that make no sense are dropped', () => {
  assert.deepEqual(readTabs(JSON.stringify([tab('a'), { hash: '#/' }, null, 4])), [tab('a')]);
  for (const x of [null, '{', '{}']) assert.deepEqual(readTabs(x), []);
});
test('words typed in a tab come back once, also when the page is dropped', () => {
  stash('k', 'half a thou'); assert.equal(unstash('k'), 'half a thou'); assert.equal(unstash('k'), '');
  let v = 'x'; const end = keepDraft(() => stash('k', v)); v = 'xy'; end(); end();
  assert.equal(unstash('k'), 'xy');
  stash('k', 'a'); stash('k', ' '); assert.equal(unstash('k'), '');
});
// regression: a click in the sidebar opened a browser tab instead of one on the right
test('the sidebar opens in the page', () => {
  assert.doesNotMatch(readFileSync(new URL('../web/src/sidebar.ts', import.meta.url), 'utf8'), /_blank/);
});

test('an open terminal has a tab; the address that makes a new one does not', () => {
  assert.deepEqual(['#/term/ab12', '#/term'].map(tabKey), ['term:ab12', null]);
});

// regression: the bar's bottom border ran under the open tab, cutting it off from its page
test('the open tab runs into its page, no line between them', () => {
  const css = readFileSync(new URL('../web/src/tabs.css', import.meta.url), 'utf8');
  const bar = css.match(/^\.tabs \{[^}]*\}/m)[0];
  assert.doesNotMatch(bar, /border-bottom/);
});

test('the History page opens as a tab of its own, once', () => {
  assert.equal(tabKey('#/history'), 'history');
  const t = openTab([], '#/history');
  assert.equal(openTab(t, '#/history/'), t);
});
