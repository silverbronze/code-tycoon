// What the board does at startup with ships the last restart cut off.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { repo } from './helpers.mjs';
import { agent, installFakeAgent } from './fake-agent.mjs';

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

// cut off by a "Ship now" restart while its session worked
db.prepare('INSERT INTO board(id, created, v) VALUES(?,?,?)').run('cccccccccc', 3, JSON.stringify({ id: 'cccccccccc', created: 3, text: '[t-paused] go', title: 'c', pid: null, across: true, project: 'All projects', root, state: 'running', mode: 'full', planned: true,
  resumeAfterRestart: true, sid: 'sid-paused', provider: 'claude', cost: 0, asks: [], allow: [], steps: [], runs: [{ n: 0, step: null, started: 1, ended: null, sid: 'sid-paused', cost: 0, status: 'running' }] }));
agent.task(null, { // a resumed session's prompt carries no token
  summary: 'Went on.' });

const { listBoard, create, boardAction } = await import('../server/board.mjs');
const task = id => listBoard().tasks.find(t => t.id === id);
async function until(what, fn, ms = 20e3) {
  const end = Date.now() + ms;
  for (let v; ;) { if ((v = fn())) return v; if (Date.now() > end) throw new Error('timed out: ' + what + ' ' + JSON.stringify(states())); await new Promise(r => setTimeout(r, 25)); }
}

// regression: the first ship waited for the second to finish before restarting, the second waited
// in line behind the first, and every ship of the project stayed queued for good
test('a ship cut off before its restart does not deadlock with one waiting for its verify', async () => {
  const end = Date.now() + 14e3;
  while (!restarts.length && Date.now() < end) await new Promise(r => setTimeout(r, 50));
  assert.equal(restarts.length, 1, 'the restart went ahead: ' + JSON.stringify(states()));
  assert.equal(restarts[0].bbbbbbbbbb, 'live', 'the restarted one was verified first');
  assert.equal(restarts[0].aaaaaaaaaa, 'restarting');
});

test('a session paused for "Ship now" goes on by itself after the restart', async () => {
  const c = await until('the paused session', () => task('cccccccccc').state === 'done' && task('cccccccccc'));
  assert.equal(c.runs.length, 2);
  assert.match(agent.runs(null).at(-1).prompt, /Go on where you stopped/);
});

// regression: a ship waiting for running tasks held the whole line ("Waits to ship" for hours),
// and nothing on the task could end the wait
test('a waiting restart does not hold the line, and "Ship now" restarts without the running tasks', async () => {
  await new Promise(r => setTimeout(r, 5100)); // the pretended restart of the first test is over
  const before = restarts.length;
  let finish;
  agent.task('[t-long]', { run: () => new Promise(r => { finish = r; }) });
  const long = create({ text: '[t-long] work for hours', pid, autoRun: true }).task.id;
  await until('the long task', () => finish);
  const ids = [];
  for (const n of ['one', 'two']) {
    agent.task('[t-' + n + ']', { write: { ['server/' + n + '.mjs']: 'export {};\n' } });
    ids.push(create({ text: '[t-' + n + '] add it', pid, autoRun: true }).task.id);
  }
  for (const id of ids) await until('both at the restart', () => task(id).ship?.state === 'restarting' && task(id).ship.wait === 1);
  assert.equal(restarts.length, before, 'it waits for the running task');
  assert.equal(listBoard({ lite: true }).tasks.find(t => t.id === ids[0]).ship.wait, 1);

  assert.equal(boardAction(ids[0], 'stop').task.ship.state, 'stopped'); // one called off leaves the other waiting
  const r = boardAction(ids[1], 'ship');
  assert.ok(r.task?.ship.now, JSON.stringify(r));
  await until('the restart', () => restarts.length === before + 1);
  assert.equal(task(long).resumeAfterRestart, true, 'the running one is resumed afterwards');
  finish();
});
