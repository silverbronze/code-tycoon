import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ftsQuery } from '../server/history.mjs';
import { db, kvGet, kvSet } from '../server/db.mjs';

test('ftsQuery turns typed words into a safe FTS5 query', () => {
  assert.equal(ftsQuery('fix login'), '"fix"* "login"*');
  assert.equal(ftsQuery('"exact phrase" more'), '"exact phrase" "more"*');
  assert.equal(ftsQuery('drop table; --'), '"drop"* "table"*', 'punctuation never reaches FTS5');
  assert.equal(ftsQuery('логин'), '"логин"*');
  assert.equal(ftsQuery('  '), null);
});

test('the schema builds on an empty database and kv round-trips', () => {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
  for (const t of ['projects', 'sessions', 'transcripts', 'agents', 'kv']) assert.ok(tables.includes(t), t);
  kvSet('test:x', { a: [1, 2] });
  assert.deepEqual(kvGet('test:x'), { a: [1, 2] });
});

// regression: node:sqlite can't bind ?1 twice ("column index out of range"); named params work
test('named parameters bind more than once', () => {
  const r = db.prepare('SELECT $a + $a AS v').get({ $a: 2 });
  assert.equal(r.v, 4);
});
