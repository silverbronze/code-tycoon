// What a task from the Analytics page reads (server/askanalytics.mjs): a digest of the page's numbers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db, DB_FILE } from '../server/db.mjs';
import { digest, analyticsNote } from '../server/askanalytics.mjs';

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

test('the note a task gets: the numbers, the unit the page shows, and where to read more', () => {
  const d = digest({ now, plan });
  const p = analyticsNote(d, { unit: 'plan', file: 'X:/a/analytics.json' });
  assert.ok(p.includes(JSON.stringify(d)));
  assert.ok(p.includes('X:/a/analytics.json') && p.includes(DB_FILE));
  assert.match(p, /0\.5% of the week/);
  assert.doesNotMatch(analyticsNote(d, { unit: 'api' }), /% of the week/);
});
