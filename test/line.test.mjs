// A phone that slept holds dead connections: nothing may wait for them for good (web/src/line.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { guardFetch, cut, Pulse, loadedOr } from '../web/src/line.ts';

const wait = ms => new Promise(r => setTimeout(r, ms));
// a request on a dead connection: it ends only when it is aborted
const silent = (_u, o) => new Promise((_, no) => o.signal.addEventListener('abort', () => no(o.signal.reason)));

// regression: after a phone slept, a poll that was on its way never ended and the page stood still until a reload
test('a request on a dead line ends when the line is cut', async () => {
  const get = guardFetch(silent)('/a'), post = guardFetch(silent)('/b', { method: 'POST' });
  let posted = false; post.catch(() => { posted = true; });
  cut(Date.now());
  await assert.rejects(get, /connection was lost/);
  await wait(5);
  assert.equal(posted, false, 'a change is not cut with the reads: it may have gone through');
  cut(Date.now(), true);
  await assert.rejects(post, /Check if it went through/);
});
test('one asked after the line was found dead is left alone', async () => {
  const before = Date.now() - 10, p = guardFetch(silent)('/a');
  let ended = false; p.catch(() => { ended = true; });
  cut(before); await wait(5);
  assert.equal(ended, false);
  cut(Date.now()); await assert.rejects(p);
});
test('every request has a limit, its body too', async () => {
  await assert.rejects(guardFetch(silent, 10)('/a'), /lost/);
  const r = await guardFetch(async (_u, o) => new Response(new ReadableStream({ start(c) { o.signal.addEventListener('abort', () => c.error(o.signal.reason)); } })), 50, 10)('/a');
  await assert.rejects(r.json(), /lost/);
});
test('an answer comes through, and the caller can still abort', async () => {
  assert.deepEqual(await (await guardFetch(async () => Response.json({ a: 1 }))('/a')).json(), { a: 1 });
  const c = new AbortController(), p = guardFetch(silent)('/a', { signal: c.signal });
  c.abort(new Error('mine')); await assert.rejects(p, /mine/);
});

// regression: a socket that died in the phone's sleep still said it was open, and no live message ever came again
test('a socket that no longer answers is found out', async () => {
  let asked = 0, dead = 0;
  const p = new Pulse(() => asked++, () => dead++);
  p.ask(10); await wait(25);
  assert.equal(dead, 0, 'a server that never answered may be an older one');
  p.heard(true);
  p.ask(10); p.heard(); await wait(25);
  assert.equal(dead, 0);
  p.ask(10); await wait(25);
  assert.deepEqual([asked, dead], [3, 1]);
  p.ask(10); p.stop(); await wait(25);
  assert.equal(dead, 1);
});

// regression: after a release the files of the open app are gone, and a tap on a session did nothing
test('a page whose code is gone loads the app anew, once', async () => {
  const m = new Map(), store = { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
  let n = 0, at = 1e6; const o = { store, now: () => at, wait: 10 }, go = () => n++;
  assert.equal(await loadedOr(Promise.resolve(7), go, o), 7);
  await assert.rejects(loadedOr(Promise.reject(new Error('404')), go, o));
  assert.equal(n, 1);
  at += 5e3; await assert.rejects(loadedOr(new Promise(() => {}), go, o), /did not come/);
  assert.equal(n, 1, 'not in a circle');
  at += 100e3; await assert.rejects(loadedOr(new Promise(() => {}), go, o));
  assert.equal(n, 2);
  at += 100e3; await assert.rejects(loadedOr(Promise.reject(new Error('offline')), go, { ...o, there: () => Promise.reject(new Error('no line')) }), /offline/);
  assert.equal(n, 2, 'no line: the app stays on screen');
});

// a reload onto a new build (fresh.ts) waits for a change on its way, not for a body nobody reads
test('a change counts as on its way until it is answered', async () => {
  const { guardFetch, writing } = await import('../web/src/line.ts');
  let answer; const f = guardFetch(() => new Promise(r => { answer = r; }));
  const p = f('/api/seen', { method: 'POST' });
  assert.equal(writing(), true);
  answer(new Response('{}')); const r = await p;
  assert.equal(writing(), false);
  await r.text();
});
