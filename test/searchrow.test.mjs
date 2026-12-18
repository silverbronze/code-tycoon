// What the chat search shows of a found chat (web/src/searchrow.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { pieces, foundRow, foundHead, stillReading } = await import('../web/src/searchrow.ts');

const chat = (o = {}) => ({ task: null, s: 'abcdefgh-1', pid: 'c:/x', project: 'x', state: null, ts: 5, title: 'Dark mode', titleHits: [[0, 4]], hits: 4,
  previews: [{ role: 'user', ts: 1, s: 'abcdefgh-1', text: 'make it dark', hits: [[8, 12]] }, { role: 'text', ts: 2, s: 'abcdefgh-1', text: 'dark now', hits: [[0, 4]] }, { role: 'text', ts: 3, s: null, text: 'dark', hits: [[0, 4]] }], ...o });
const result = (o = {}) => ({ q: 'dark', rows: [], total: 3, fixed: {}, index: { done: 10, total: 10, ready: true }, ...o });

test('a text is cut at the typed words, and nothing of it is lost', () => {
  assert.deepEqual(pieces('make it dark now', [[8, 12]]), [['make it ', false], ['dark', true], [' now', false]]);
  assert.deepEqual(pieces('dark', [[0, 4]]), [['dark', true]]);
  assert.deepEqual(pieces('plain', []), [['plain', false]]);
  assert.deepEqual(pieces('short', [[0, 2], [1, 3], [4, 99]]), [['sh', true], ['ort', false]], 'marks that make no sense are left out');
});

test('a found task opens its page, a session its conversation', () => {
  assert.equal(foundRow(chat({ task: 't1', s: null, state: 'running' })).href, '#/task/t1');
  assert.equal(foundRow(chat()).href, '#/p/c%3A%2Fx/chat/abcdefgh-1');
  assert.equal(foundRow(chat({ pid: null })).href, null);
});

test('its state is the one the list beside it shows, else the server\'s', () => {
  const t = chat({ task: 't1', s: null, state: 'done' });
  assert.equal(foundRow(t).label, 'Done');
  assert.equal(foundRow(t, k => k === 't:t1' ? { cls: 'done', label: 'Live' } : undefined).label, 'Live');
  assert.equal(foundRow(chat()).label, 'Finished');
});

test('two previews, with who said it and how many more there are', () => {
  const r = foundRow(chat());
  assert.deepEqual(r.previews.map(p => p.who), ['You', 'Reply']);
  assert.equal(r.more, 2);
  assert.deepEqual(r.title, [['Dark', true], [' mode', false]]);
  assert.deepEqual(foundRow(chat({ title: null, titleHits: [] })).title, [['Session abcdefgh', false]]);
});

test('the line over the results counts, names a corrected word, and says when sessions are missing', () => {
  assert.equal(foundHead(result()), '3 sessions');
  assert.equal(foundHead(result({ total: 440, all: 1057 })), '440 of 1,057 sessions');
  assert.equal(foundHead(result({ total: 1, all: 20 })), '1 of 20 sessions');
  assert.equal(foundHead(result({ total: 1, fixed: { drak: 'dark' } })), '1 session with “dark”');
  assert.equal(foundHead(result({ total: 0 })), 'No session has this word');
  assert.equal(foundHead(result({ total: 0, q: 'a b' })), 'No session has all these words');
  assert.equal(stillReading({ done: 10, total: 10, ready: true }), null);
  assert.equal(stillReading({ done: 40, total: 100, ready: false }), 'Still reading older sessions: 40%');
});

test('a row says why a filter picked it, and the thread it belongs to', () => {
  const r = foundRow(chat({ why: ['edited web/src/board.ts'], from: { task: null, sid: 'ffffffff-1', title: 'Make the sidebar fold' }, next: 2 }));
  assert.deepEqual(r.why, ['Edited web/src/board.ts']);
  assert.equal(r.thread, 'Continued from “Make the sidebar fold”, continued in 2 sessions');
  assert.equal(foundRow(chat({ next: 1 })).thread, 'Continued in 1 session');
  assert.equal(foundRow(chat()).thread, null);
  assert.deepEqual(foundRow(chat()).why, []);
  assert.equal(foundHead(result({ total: 4 }), true), '4 sessions', 'filters only: no words to name');
  assert.equal(foundHead(result({ total: 0 }), true), 'No session matches these filters');
});
