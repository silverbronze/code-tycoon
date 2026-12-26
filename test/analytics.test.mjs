// Analytics' addresses (web/src/analytics.ts): a project first, what is about all of them a step away.
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { TABS, analyticsHash, byRecent, cityToOpen } = await import('../web/src/analytics.ts');

// the user, 2026-12-26: Analytics opened on Usage, with the projects fourth of five tabs
test('Analytics opens a project; all projects and their usage have their own address', () => {
  assert.equal(analyticsHash('#/analytics'), 'last');
  assert.equal(analyticsHash('#/analytics/'), 'last');
  assert.deepEqual(TABS.map(t => t[0]), ['projects', 'usage']);
  for (const [t] of TABS) assert.equal(analyticsHash('#/analytics/' + t), t);
  assert.equal(analyticsHash('#/analytics/projects/'), 'projects');
});

test('the old tabs lead to where their numbers went', () => {
  assert.equal(analyticsHash('#/analytics/sessions'), 'usage');
  assert.equal(analyticsHash('#/analytics/llm'), 'usage');
  assert.equal(analyticsHash('#/analytics/nope'), 'projects');
});

test('other pages are not Analytics', () => {
  for (const h of ['', '#/', '#/p/analytics', '#/p/c%3A%2Fx/chat/abc', '#/analyticsx']) assert.equal(analyticsHash(h), null, h);
});

test('the last project looked at opens, else the one worked on last, never one that is not tracked', () => {
  const ps = [{ id: 'a', tracked: 1, last_ts: 1 }, { id: 'b', tracked: 1, last_ts: 5 }, { id: 'c', tracked: 0, last_ts: 9 }, { id: 'd', tracked: 1, last_ts: null }];
  assert.equal(cityToOpen(ps, 'a'), 'a');
  assert.equal(cityToOpen(ps, 'c'), 'b', 'untracked since: opening it would track it again');
  assert.equal(cityToOpen(ps, null), 'b');
  assert.equal(cityToOpen([ps[2]], 'c'), null);
  assert.deepEqual(byRecent(ps).map(p => p.id), ['b', 'a', 'd']);
});
