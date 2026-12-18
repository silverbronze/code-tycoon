import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { grownFiles } from '../server/grown.mjs';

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
