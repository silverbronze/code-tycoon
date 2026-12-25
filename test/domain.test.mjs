// Which commits start a domain-map update (paid model calls): only those that can change it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { repo, commit, git } from './helpers.mjs';
import { _internals } from '../server/domain.mjs';

const { domainChange } = _internals;
const base = { 'src/order.ts': 'export class Order {\n  total() { return 1; }\n}\n', 'README.md': 'x\n' };

test('an edit inside a body does not update the map', () => {
  const r = repo(base);
  const from = git(r, 'rev-parse', 'HEAD');
  const to = commit(r, { 'src/order.ts': base['src/order.ts'].replace('return 1', 'return 2') });
  assert.equal(domainChange(r, from, to), null);
});

test('docs and tests never update the map', () => {
  const r = repo(base);
  const from = git(r, 'rev-parse', 'HEAD');
  const to = commit(r, { 'README.md': 'class Nope {}\n', 'test/order.test.ts': 'export class Fake {}\n', 'src/order.spec.ts': 'class Spec {}\n' });
  assert.equal(domainChange(r, from, to), null);
});

test('adding, deleting or renaming a code file does', () => {
  const r = repo(base);
  let from = git(r, 'rev-parse', 'HEAD');
  let to = commit(r, { 'src/cart.ts': 'export const x = 1;\n' });
  assert.equal(domainChange(r, from, to), 'added src/cart.ts');
  from = to;
  git(r, 'mv', 'src/cart.ts', 'src/basket.ts');
  git(r, 'commit', '-q', '-m', 'mv');
  to = git(r, 'rev-parse', 'HEAD');
  assert.equal(domainChange(r, from, to), 'renamed src/cart.ts to src/basket.ts');
  from = to;
  fs.rmSync(path.join(r, 'src/basket.ts'));
  to = commit(r, {});
  assert.equal(domainChange(r, from, to), 'deleted src/basket.ts');
});

test('a changed declaration line does', () => {
  const r = repo(base);
  const from = git(r, 'rev-parse', 'HEAD');
  const to = commit(r, { 'src/order.ts': base['src/order.ts'] + 'export interface Refund { id: string }\n' });
  assert.match(domainChange(r, from, to), /^declares "export interface Refund/);
  const sqlFrom = to;
  const sqlTo = commit(r, { 'src/order.ts': base['src/order.ts'] + 'export interface Refund { id: string }\nconst q = `ALTER TABLE orders ADD COLUMN refunded int`;\n' });
  assert.match(domainChange(r, sqlFrom, sqlTo), /declares/);
});
