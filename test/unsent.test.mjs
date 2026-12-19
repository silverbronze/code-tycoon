// Words left unsent in a session's or task's box (web/src/unsent.ts)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keepUnsent, unsentOf, allUnsent, rowDraft, draftKeyOf, draftLine } from '../web/src/unsent.ts';

const mem = () => { const m = new Map(); return { getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), key: i => [...m.keys()][i] ?? null, get length() { return m.size; } }; };

// regression: words typed in a finished session's box were lost once the tab was gone, and no list said where they were
test('a draft is kept with where it was typed, and listed latest first', () => {
  const s = mem();
  assert.equal(keepUnsent('chat:abc', 'fix the footer', { title: 'Footer jumps', href: '#/p/x/chat/abc' }, s, 1000), true);
  assert.equal(keepUnsent('task:t1', 'and the header', { title: 'Header', href: '#/task/t1' }, s, 2000), true);
  assert.equal(keepUnsent('chat:abc', 'fix the footer too', {}, s, 3000), false); // still a draft: no new mark
  assert.equal(unsentOf('chat:abc', s), 'fix the footer too');
  const all = allUnsent(s);
  assert.deepEqual(all.map(u => u.key), ['chat:abc', 'task:t1']);
  assert.equal(all[0].title, 'Footer jumps'); // kept from before
  assert.equal(all[0].href, '#/p/x/chat/abc');
  assert.equal(rowDraft('s:abc', s), 'fix the footer too');
  assert.equal(rowDraft('t:t1', s), 'and the header');
});

test('sent or wiped, it is no draft any more', () => {
  const s = mem();
  keepUnsent('chat:abc', 'words', {}, s);
  assert.equal(keepUnsent('chat:abc', '   ', {}, s), true);
  assert.equal(unsentOf('chat:abc', s), '');
  assert.deepEqual(allUnsent(s), []);
  assert.equal(keepUnsent('chat:abc', '', {}, s), false);
});

test('row keys and the one line a list shows', () => {
  assert.equal(draftKeyOf('t:1'), 'task:1');
  assert.equal(draftKeyOf('s:2'), 'chat:2');
  assert.equal(draftKeyOf('fold:x'), null);
  assert.equal(draftLine('a\n  b'), 'a b');
  assert.equal(draftLine('x'.repeat(100), 10).length, 10);
});
