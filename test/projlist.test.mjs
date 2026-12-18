// The task box's project list (server/projlist.mjs): add a folder found by browsing, take a
// project off the list (nothing deleted), and the board's picker follows both.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { scratch, write } from './helpers.mjs';
import { installFakeAgent } from './fake-agent.mjs';

await installFakeAgent();
const { db } = await import('../server/db.mjs');
const { norm, projectId } = await import('../server/paths.mjs');
const { trackedSet } = await import('../server/indexer.mjs');
const { browseDir, addProject, removeProject } = await import('../server/projlist.mjs');
const { listBoard, refreshProjectNames } = await import('../server/board.mjs');
const { buttonName } = await import('../web/src/modelchoice.ts');
const { pickItems, pickLabel, crumbs, onThisPc } = await import('../web/src/pickitems.ts');

const names = () => { refreshProjectNames(); return listBoard().projects.map(p => p.id); };

test('browsing lists the folders inside a folder, and its parent', () => {
  const d = scratch('browse');
  fs.mkdirSync(path.join(d, 'beta')); fs.mkdirSync(path.join(d, 'Alpha')); fs.mkdirSync(path.join(d, 'node_modules'));
  fs.writeFileSync(path.join(d, 'file.txt'), 'x');
  const r = browseDir(d);
  assert.equal(r.dir, norm(d));
  assert.deepEqual(r.dirs.map(x => x.name), ['Alpha', 'beta']);
  assert.equal(r.parent, norm(path.dirname(d)));
  assert.ok(browseDir(path.join(d, 'nope')).error);
  assert.ok(browseDir(path.join(d, 'file.txt')).error);
});

test('a folder added by browsing is a tracked project on the list, even with no session yet', () => {
  const d = scratch('fresh-app'); write(d, { 'README.md': '# fresh\n' });
  const r = addProject(d);
  assert.equal(r.project.id, projectId(d));
  assert.ok(trackedSet().has(projectId(d)));
  assert.ok(names().includes(projectId(d)));
  assert.ok(addProject(path.join(d, 'missing')).error);
});

test('removing takes it off the list without deleting anything; adding brings it back', () => {
  const d = scratch('gone-app'); write(d, { 'package.json': '{}' });
  const { project } = addProject(d);
  assert.ok(names().includes(project.id));
  assert.deepEqual(removeProject(project.id), { ok: true });
  assert.ok(!names().includes(project.id));
  assert.ok(db.prepare('SELECT 1 FROM projects WHERE id=?').get(project.id), 'the project row stays');
  assert.ok(fs.existsSync(d), 'the folder stays');
  addProject(d);
  assert.ok(names().includes(project.id));
  assert.ok(removeProject('no/such/project').error);
});

test('the picker reads "Projects", then the list, each project with a bin; no "Remove a project…" line', () => {
  const o = pickItems([{ id: 'a', name: 'A' }]);
  assert.equal(o[0].label, 'Projects');
  assert.ok(!o.some(x => /find the project/i.test(x.label)));
  assert.ok(!o.some(x => /remove/i.test(x.label)), 'removing is the bin on each project');
  assert.deepEqual(o.filter(x => x.remove).map(x => x.value), ['a']);
  assert.equal(pickLabel([{ id: 'a', name: 'A' }], 'a'), 'A');
  assert.equal(pickLabel([], 'gone'), 'Projects');
});

test('the folder being browsed is a trail of folders to press, in place of "Up one folder"', () => {
  assert.deepEqual(crumbs('C:/Users/archi', true), [{ name: 'This PC', dir: '' }, { name: 'C:', dir: 'C:/' }, { name: 'Users', dir: 'C:/Users' }, { name: 'archi', dir: 'C:/Users/archi' }]);
  assert.deepEqual(crumbs('', true), [{ name: 'This PC', dir: '' }]);
  assert.deepEqual(crumbs('C:/', true).map(c => c.dir), ['', 'C:/']);
  assert.deepEqual(crumbs('/home/x', false), [{ name: '/', dir: '/' }, { name: 'home', dir: '/home' }, { name: 'x', dir: '/home/x' }]);
  assert.deepEqual(crumbs(null, false), []);
});

test('Browse (the PC\'s own folder picker) is offered only on this PC, not through the tunnel', () => {
  for (const x of ['localhost', '127.0.0.1', '[::1]']) assert.ok(onThisPc(x), x);
  for (const x of ['relay.codetycoon.dev', '192.168.1.5', 'localhost.evil.com']) assert.ok(!onThisPc(x), x);
});

test('the model button reads "Model: <name>"', () => {
  const d = { groups: [], models: [], project: { label: 'Opus 5.5' } };
  assert.equal(buttonName(d, { model: null, effort: null }), 'Model: Opus 5.5');
  assert.equal(buttonName({ ...d, project: null }, { model: null, effort: null }), 'Model: default');
});
