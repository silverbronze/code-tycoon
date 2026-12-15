// What the board does at startup with ships the last restart cut off.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { repo } from './helpers.mjs';
import { installFakeAgent } from './fake-agent.mjs';

await installFakeAgent();
const { db, kvSet } = await import('../server/db.mjs');
const { projectId, norm } = await import('../server/paths.mjs');
// restartSelf() would end this process: record what the board looked like when it asked for it
const restarts = [];
const real = await import('../server/ship.mjs');
mock.module('../server/ship.mjs', { namedExports: { ...real, restartSelf: () => restarts.push(states()) } });

const root = norm(repo({ 'README.md': '# self\n', 'server/index.mjs': 'export const v = 1;\n' }, 'self')), pid = projectId(root);
db.prepare('INSERT OR REPLACE INTO projects(id, root, name, prompts) VALUES(?,?,?,1)').run(pid, root, 'self');
kvSet('ship:' + pid, { recipe: { check: [], ship: [{ run: '@restart', when: '^server/' }], verify: null, live: null, screenshot: false, notes: null }, confirmed: true, off: false });
const states = () => Object.fromEntries(listBoard().tasks.map(t => [t.id, t.ship?.state]));

// saved by the server that went down: one ship in its checks, a later one waiting for its restart
db.exec('CREATE TABLE IF NOT EXISTS board (id TEXT PRIMARY KEY, created INTEGER, v TEXT)');
const saved = (id, state, created) => db.prepare('INSERT INTO board(id, created, v) VALUES(?,?,?)').run(id, created, JSON.stringify({
  id, created, text: id, title: id, pid, project: 'self', root, state: 'done', seen: true, asks: [], runs: [], allow: [],
  ship: { tries: 0, shas: [], files: ['server/index.mjs'], state, at: created },
}));
saved('aaaaaaaaaa', 'checking', Date.now() - 2000);
saved('bbbbbbbbbb', 'restarting', Date.now() - 1000);

const { listBoard } = await import('../server/board.mjs');

// regression: the first ship waited for the second to finish before restarting, the second waited
// in line behind the first, and every ship of the project stayed queued for good
test('a ship cut off before its restart does not deadlock with one waiting for its verify', async () => {
  const end = Date.now() + 14e3;
  while (!restarts.length && Date.now() < end) await new Promise(r => setTimeout(r, 50));
  assert.equal(restarts.length, 1, 'the restart went ahead: ' + JSON.stringify(states()));
  assert.equal(restarts[0].bbbbbbbbbb, 'live', 'the restarted one was verified first');
  assert.equal(restarts[0].aaaaaaaaaa, 'restarting');
});
