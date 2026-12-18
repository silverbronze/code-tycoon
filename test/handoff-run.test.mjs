// Sending the next prompt from a session's page (server/handoff.mjs) with a scripted agent:
// fresh opens a new session with a brief under an id picked up front; continue resumes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { scratch } from './helpers.mjs';
import { agent, calls, installFakeAgent } from './fake-agent.mjs';

await installFakeAgent();
const { db } = await import('../server/db.mjs');
const { send, pendingConversation } = await import('../server/handoff.mjs');
const { MARK } = await import('../server/conversation.mjs');
const { listReplies, okAll } = await import('../server/replies.mjs');
const { cameFrom, lineage, withFrom } = await import('../server/lineage.mjs');

const L = o => JSON.stringify(o);
function session(sid) {
  const dir = scratch();
  const file = path.join(dir, sid + '.jsonl');
  fs.writeFileSync(file, [
    L({ type: 'user', timestamp: '2026-12-01T10:00:00Z', cwd: dir, sessionId: sid, message: { role: 'user', content: 'Fix the login bug' } }),
    L({ type: 'assistant', timestamp: '2026-12-01T10:00:05Z', cwd: dir, sessionId: sid, message: { id: 'm1', content: [{ type: 'text', text: 'Fixed it in login.ts.' }] } }),
  ].join('\n') + '\n');
  db.prepare('INSERT INTO sessions (id, project_id, title, cwd, last_ts) VALUES (?, ?, ?, ?, ?)').run(sid, 'p', 'Fix login', dir, Date.parse('2026-12-01T10:00:05Z'));
  db.prepare('INSERT INTO transcripts (file, project_id, session_id) VALUES (?, ?, ?)').run(file, 'p', sid);
  return { dir, file };
}
const until = async (f, ms = 3000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timed out'); await new Promise(r => setTimeout(r, 10)); } };

test('fresh: a new session in the same folder, opened with the brief and the old transcript, under an id known up front', async () => {
  const { dir, file } = session('old-1');
  agent.task('[t-fresh]', { text: 'Tests added.' });
  const r = await send('old-1', { prompt: '[t-fresh] Now add tests for it', mode: 'fresh' });
  assert.equal(r.ok, true);
  assert.equal(r.mode, 'fresh');
  assert.ok(r.sid);
  // the page opens the new session at once: a stand-in until the indexer has it
  const p = pendingConversation(r.sid);
  assert.equal(p.messages[0].k, 'handoff');
  assert.equal(p.messages[0].text, '[t-fresh] Now add tests for it');
  await until(() => agent.runs('[t-fresh]').length === 1);
  const run = agent.runs('[t-fresh]')[0];
  assert.equal(run.sessionId, r.sid);
  assert.equal(run.resume, undefined);
  assert.equal(run.cwd, dir);
  assert.equal(run.persist, true);
  assert.ok(run.prompt.startsWith(MARK + 'old-1'));
  assert.ok(run.prompt.includes(file));
  assert.match(run.prompt, /Fixed it in login\.ts/); // the fallback brief: the model gave none
  assert.ok(calls.some(c => c.want === 'map' && /Fix the login bug/.test(c.prompt)), 'the brief writer read the conversation');
});

test('continue: one more turn of the same session', async () => {
  session('old-2');
  agent.task('[t-cont]', { text: 'Done.' });
  const r = await send('old-2', { prompt: '[t-cont] do it', mode: 'auto' }); // short: points back
  assert.equal(r.mode, 'continue');
  await until(() => agent.runs('[t-cont]').length === 1);
  assert.equal(agent.runs('[t-cont]')[0].resume, 'old-2');
});

test('nothing to send, or an unknown session, is refused', async () => {
  assert.ok((await send('old-1', { prompt: '  ' })).error);
  assert.ok((await send('nope', { prompt: 'x' })).error);
});

// regression: nothing kept which session a fresh one came from, so no list could nest it
test('a fresh session and the one it came from know each other', async () => {
  session('old-3');
  agent.task('[t-kin]', { text: 'Done.' });
  const r = await send('old-3', { prompt: '[t-kin] a new piece of work', mode: 'fresh' });
  await until(() => agent.runs('[t-kin]').length === 1);
  assert.equal(lineage(r.sid).from.sid, 'old-3');
  assert.equal(lineage(r.sid).from.title, 'Fix login');
  assert.deepEqual(lineage('old-3').next.map(x => [x.sid, x.title]), [[r.sid, '[t-kin] a new piece of work']]);
  assert.equal(withFrom({ id: r.sid }).from.sid, 'old-3');
  assert.deepEqual(withFrom({ id: 'old-3' }), { id: 'old-3' });
});

// regression: a fresh session has no prompt the indexer counts, so once it ended it was in no list
// ("Read all"/OK on all of them did nothing either: the list was not waited for)
test('a finished fresh session is listed, with what it came from, until it is marked done', async () => {
  const now = Date.now(), dir = scratch(), sid = 'fresh-done', file = path.join(dir, sid + '.jsonl');
  db.prepare('INSERT OR IGNORE INTO projects(id, root, name, prompts, tracked) VALUES(?,?,?,1,1)').run('pl', dir, 'pl');
  fs.writeFileSync(file, L({ type: 'assistant', timestamp: new Date(now).toISOString(), cwd: dir, sessionId: sid, message: { id: 'm9', stop_reason: 'end_turn', content: [{ type: 'text', text: 'The cart is done.' }] } }) + '\n');
  db.prepare("INSERT INTO sessions (id, project_id, cwd, last_ts, last_kind, last_stop) VALUES (?, 'pl', ?, ?, 'assistant', 'end_turn')").run(sid, dir, now);
  db.prepare("INSERT INTO transcripts (file, project_id, session_id) VALUES (?, 'pl', ?)").run(file, sid);
  const mine = async () => (await listReplies()).replies.find(r => r.sid === sid);
  assert.equal(await mine(), undefined); // a script's session: none of the user's
  cameFrom(sid, { sid: 'old-3', title: 'Fix login', prompt: 'now the cart' });
  const r = await mine();
  assert.equal(r.from.sid, 'old-3');
  assert.equal(r.prompt, 'now the cart');
  await okAll();
  assert.equal(await mine(), undefined);
});
