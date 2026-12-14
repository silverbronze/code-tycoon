// The Analytics page's address and tabs (web/src/analytics.ts): the desktop home stays plain,
// every number lives behind #/analytics/<tab>.
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { TABS, tabOf, analyticsHash } = await import('../web/src/analytics.ts');

test('the tabs the user asked for are there, Usage first', () => {
  const ids = TABS.map(t => t[0]);
  assert.equal(ids[0], 'usage');
  for (const id of ['usage', 'sessions', 'llm', 'projects', 'backup']) assert.ok(ids.includes(id), id);
  assert.equal(new Set(ids).size, ids.length);
});

test('a hash names its tab; a missing or unknown tab opens Usage', () => {
  assert.equal(analyticsHash('#/analytics'), 'usage');
  assert.equal(analyticsHash('#/analytics/'), 'usage');
  assert.equal(analyticsHash('#/analytics/llm'), 'llm');
  assert.equal(analyticsHash('#/analytics/projects/'), 'projects');
  assert.equal(analyticsHash('#/analytics/nope'), 'usage');
  assert.equal(tabOf(null), 'usage');
});

test('other pages are not Analytics', () => {
  for (const h of ['', '#/', '#/p/analytics', '#/p/c%3A%2Fx/chat/abc', '#/analyticsx']) assert.equal(analyticsHash(h), null, h);
});
