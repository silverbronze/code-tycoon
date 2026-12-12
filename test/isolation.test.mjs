// The guard every other test relies on: nothing a test does can reach the real home or database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';

test('tests run in a throwaway home with their own database', async () => {
  const home = process.env.CT_TEST_HOME;
  assert.ok(home && os.homedir() === home, 'os.homedir() is the test home');
  const { DATA_DIR } = await import('../server/paths.mjs');
  assert.equal(DATA_DIR, path.join(home, '.codetycoon'));
  assert.ok(process.env.CODETYCOON_DB.startsWith(home));
  const { db } = await import('../server/db.mjs');
  assert.equal(path.resolve(db.prepare('PRAGMA database_list').get().file), path.resolve(process.env.CODETYCOON_DB));
});

test('no setting of the caller leaks in', () => {
  for (const k of Object.keys(process.env)) assert.ok(!/^(VISUALIZER_|CLAUDE_|GEMINI_|CODEX_)/.test(k), k + ' is set');
  assert.equal(process.env.CODETYCOON_PORT, undefined);
});
