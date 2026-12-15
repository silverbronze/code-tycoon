// A pressed OK takes its card away at once, before the server answers (web/src/optimistic.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { Optimist } = await import('../web/src/optimistic.ts');

test('the item is hidden from the moment of the press until the server answers', async () => {
  const seen = [];
  const o = new Optimist(() => seen.push(o.hides('a')));
  let answer;
  const p = o.run(['a'], () => new Promise(r => { answer = r; }));
  assert.equal(o.hides('a'), true);
  assert.deepEqual(seen, [true]); // redrawn at once, without the card
  answer({ ok: true });
  assert.equal(await p, true);
  assert.equal(o.hides('a'), false);
});

test('on success ok() runs before the key is released, so the card never flashes back', async () => {
  const list = ['a', 'b'];
  let shownAtRelease = null;
  const o = new Optimist(() => { if (!o.hides('a')) shownAtRelease = list.includes('a'); });
  await o.run(['a'], async () => 1, { ok: () => list.splice(list.indexOf('a'), 1) });
  assert.equal(shownAtRelease, false);
});

test('a failed request brings the item back and reports the error', async () => {
  let err = null;
  const o = new Optimist(() => {});
  const ok = await o.run(['a', 'b'], async () => { throw new Error('server down'); }, { err: e => { err = e.message; } });
  assert.equal(ok, false);
  assert.equal(err, 'server down');
  assert.equal(o.hides('a') || o.hides('b'), false);
});

test('two pending requests on one item: it stays hidden until both are answered', async () => {
  const o = new Optimist(() => {});
  let one, two;
  const p1 = o.run(['a'], () => new Promise(r => { one = r; }));
  const p2 = o.run(['a'], () => new Promise(r => { two = r; }));
  one(); await p1;
  assert.equal(o.hides('a'), true);
  two(); await p2;
  assert.equal(o.hides('a'), false);
});
