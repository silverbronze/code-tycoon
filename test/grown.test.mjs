import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { grownFiles, Heat } from '../server/grown.mjs';

test('grownFiles lists the files longer than what was read, skips gone ones', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grown-'));
  const a = path.join(dir, 'a.jsonl'), b = path.join(dir, 'b.jsonl');
  fs.writeFileSync(a, 'x'.repeat(10)); fs.writeFileSync(b, 'x'.repeat(5));
  const rows = [{ file: a, offset: 4 }, { file: b, offset: 5 }, { file: path.join(dir, 'gone.jsonl'), offset: 0 }];
  assert.deepEqual(await grownFiles(rows, 2), [a]);
});

// regression: the 5 s transcript poll stat'ed ~1,600 files synchronously and froze the server (pages, session loads) for up to 1.5 s
test('grownFiles never stats on the main thread', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grown-'));
  const a = path.join(dir, 'a.jsonl'); fs.writeFileSync(a, 'xx');
  const sync = fs.statSync;
  fs.statSync = () => { throw new Error('statSync on the main thread'); };
  try { assert.deepEqual(await grownFiles([{ file: a, offset: 0 }]), [a]); }
  finally { fs.statSync = sync; }
});

// regression: every transcript was stat'ed every 5 s whether any session worked or not, a cost per user on a shared box
test('the poll checks lately changed files every tick and the rest once a round', () => {
  const h = new Heat({ hotMs: 1000, fullEvery: 3 });
  assert.deepEqual(h.next(0), { full: true, files: [] }, 'the first round looks at everything');
  h.touch('a', 10); h.touch('b', 10);
  assert.deepEqual(h.next(500), { full: false, files: ['a', 'b'] });
  h.touch('a', 900);
  assert.deepEqual(h.next(1500), { full: false, files: ['a'] }, 'b cooled down');
  assert.equal(h.next(1600).full, true, 'every third round is a full one');
  assert.deepEqual(h.next(5000).files, [], 'nothing hot');
});
