// The Analytics page's charts (server/trends.mjs): usage per day and model, tools, sessions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../server/db.mjs';
import { trends, activeMins, toolName, median, dayKey } from '../server/trends.mjs';

const MIN = 60e3, DAY = 864e5;
const now = new Date(2026, 11, 14, 15, 0).getTime(); // 3 pm local
const pid = 'trends-proj';

db.prepare('INSERT OR REPLACE INTO projects(id, root, name, tracked) VALUES(?,?,?,1)').run(pid, '/home/x/trends', 'Trends');
const use = (id, s, ts, model, cost, tout = 100) => db.prepare('INSERT OR REPLACE INTO usage(msg_id, project_id, session_id, ts, model, tin, tout, tcr, tcw, cost) VALUES(?,?,?,?,?,?,?,?,?,?)')
  .run(id, pid, s, ts, model, 10, tout, 80, 10, cost);
// s1: today, 3 calls 5 min apart then one 2 h later (a break): 10 active minutes
use('m1', 's1', now - 130 * MIN, 'claude-opus-5-5', 1);
use('m2', 's1', now - 125 * MIN, 'claude-opus-5-5', 1);
use('m3', 's1', now - 120 * MIN, 'claude-opus-5-5', 1);
use('m4', 's1', now - 1 * MIN, 'claude-opus-5-5', 1);
// s2: two days ago, on Sonnet
use('m5', 's2', now - 2 * DAY, 'claude-sonnet-5-5', 0.5);
use('m6', 's2', now - 2 * DAY + 20 * MIN, 'claude-sonnet-5-5', 0.5);
// older than the window: never counted
use('m7', 's3', now - 40 * DAY, 'claude-opus-5-5', 99);
const sess = (id, t0, t1, prompts) => db.prepare('INSERT OR REPLACE INTO sessions(id, project_id, title, first_ts, last_ts, prompts) VALUES(?,?,?,?,?,?)').run(id, pid, id + ' title', t0, t1, prompts);
sess('s1', now - 130 * MIN, now - MIN, 2);
sess('s2', now - 2 * DAY, now - 2 * DAY + 20 * MIN, 1);
db.prepare('INSERT INTO tasks(id, session_id, project_id, ts) VALUES(?,?,?,?)').run('tk1', 's1', pid, now - 130 * MIN);
db.prepare('INSERT INTO tasks(id, session_id, project_id, ts) VALUES(?,?,?,?)').run('tk2', 's1', pid, now - MIN);
const ev = (tool, kind, ok) => db.prepare('INSERT INTO events(project_id, session_id, ts, kind, tool, ok) VALUES(?,?,?,?,?,?)').run(pid, 's1', now - 60 * MIN, kind, tool, ok);
ev('Bash', 'cmd', 1); ev('Bash', 'cmd', 0); ev('Edit', 'write', 1); ev('mcp__claude_ai_Gmail__search_threads', 'remote', 1);
ev('Edit', 'touch', 1); // a file touch is not a tool call

test('helpers: active time skips breaks, MCP tools get readable names, median', () => {
  assert.equal(activeMins([0, 5 * MIN, 10 * MIN, 130 * MIN]), 10);
  assert.equal(activeMins([5]), 0);
  assert.equal(toolName('mcp__claude_ai_Gmail__search_threads'), 'Gmail · search_threads');
  assert.equal(toolName('Bash'), 'Bash');
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([]), null);
});

test('usage per day and per model, inside the window only', () => {
  const r = trends({ days: 30, now });
  assert.equal(r.daily.length, 30);
  assert.equal(r.daily.at(-1).day, dayKey(now));
  assert.equal(r.daily.at(-1).cost, 4);
  assert.equal(r.daily.at(-1).prompts, 2);
  assert.equal(r.daily.at(-3).cost, 1);
  assert.equal(r.total.cost, 5, 'the 40-day-old call is outside');
  assert.deepEqual(r.models.map(m => [m.model, m.cost]), [['claude-opus-5-5', 4], ['claude-sonnet-5-5', 1]]);
  assert.ok(Math.abs(r.tokens.cacheHit - 0.8) < 1e-9);
});

test('tools count calls and failures, not file touches', () => {
  const r = trends({ days: 30, now });
  const by = Object.fromEntries(r.tools.map(t => [t.tool, t]));
  assert.equal(by.Bash.n, 2); assert.equal(by.Bash.fail, 1);
  assert.equal(by.Edit.n, 1);
  assert.equal(by['Gmail · search_threads'].n, 1);
  assert.equal(r.toolCalls, 4);
});

test('sessions: active length, cost, and when prompts were typed', () => {
  const r = trends({ days: 30, now });
  assert.equal(r.sessions.n, 2);
  const s1 = r.sessions.priciest.find(s => s.id === 's1');
  assert.equal(s1.cost, 4); assert.equal(s1.mins, 10);
  assert.equal(r.sessions.priciest[0].id, 's1');
  assert.equal(r.hours.reduce((a, b) => a + b, 0), 2);
  assert.equal(r.sessions.buckets.reduce((a, b) => a + b.n, 0), 2);
});
