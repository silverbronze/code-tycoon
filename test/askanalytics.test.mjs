// The Analytics page's question box (server/askanalytics.mjs): a digest of the page's numbers,
// one tool-less model call, and a prompt that refuses to do work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../server/db.mjs';
import { digest, promptFor, askAnalytics, MAX_Q } from '../server/askanalytics.mjs';

const MIN = 60e3, DAY = 864e5;
const now = new Date(2026, 11, 14, 15, 0).getTime();
const pid = 'ask-proj';
db.prepare('INSERT OR REPLACE INTO projects(id, root, name, tracked) VALUES(?,?,?,1)').run(pid, '/home/x/ask', 'Asky');
const use = (id, s, ts, cost) => db.prepare('INSERT OR REPLACE INTO usage(msg_id, project_id, session_id, ts, model, tin, tout, tcr, tcw, cost) VALUES(?,?,?,?,?,?,?,?,?,?)')
  .run(id, pid, s, ts, 'claude-opus-5-5', 10, 100, 80, 10, cost);
use('a1', 'as1', now - 10 * MIN, 2);
use('a2', 'as1', now - 5 * MIN, 1.5);
use('a3', 'as2', now - 20 * DAY, 4); // in the 30 days, not the 7
db.prepare('INSERT OR REPLACE INTO sessions(id, project_id, title, first_ts, last_ts, prompts) VALUES(?,?,?,?,?,?)').run('as1', pid, 'Fix login', now - 10 * MIN, now - 5 * MIN, 3);

const plan = { mode: 'plan', plan: 'max', percent: 40, perDollar: 0.5, resets: now + DAY, session: { percent: 12 } };

test('digest: per-project spend over 7 and 30 days, the plan, no session ids', () => {
  const d = digest({ now, plan });
  const p7 = d.projectsLast7Days.find(p => p.project === 'Asky'), p30 = d.projectsLast30Days.find(p => p.project === 'Asky');
  assert.equal(p7.cost, 3.5);
  assert.equal(p30.cost, 7.5);
  assert.equal(p30.sessions, 2);
  assert.equal(d.plan.percentOfWeekPerDollar, 0.5);
  assert.equal(d.plan.weekUsedPercent, 40);
  assert.ok(!JSON.stringify(d).includes('"as1"'), 'no session ids reach the model');
  assert.equal(digest({ now, plan: { mode: 'unknown' } }).plan, null);
});

test('prompt: answers from the data only, turns down work, plan share when the page shows it', () => {
  const d = digest({ now, plan });
  const p = promptFor('which project cost the most?', d, 'plan');
  assert.match(p, /only answers questions about the analytics/);
  assert.match(p, /task box on the home page/);
  assert.match(p, /0\.5% of the week/);
  assert.match(p, /which project cost the most\?/);
  assert.doesNotMatch(promptFor('x', d, 'api'), /% of the week/);
});

test('ask: one tool-less call, the answer back; empty and long questions refused without a call', async () => {
  const calls = [];
  const run = async o => { calls.push(o); return { res: { answer: 'Asky, at 3.5.' }, text: '' }; };
  assert.deepEqual(await askAnalytics({ q: 'top project?' }, { run, now, plan }), { answer: 'Asky, at 3.5.' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tools, 'none');
  assert.ok((await askAnalytics({ q: '  ' }, { run, now, plan })).error);
  assert.ok((await askAnalytics({ q: 'x'.repeat(MAX_Q + 1) }, { run, now, plan })).error);
  assert.equal(calls.length, 1);
  const failing = async () => { throw new Error('timed out'); };
  assert.deepEqual(await askAnalytics({ q: 'top?' }, { run: failing, now, plan }), { error: 'timed out' });
});
