// Which addresses the analytics side answers (web/src/mappages.ts), in the full app and alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { analyticsPage, cityPage } = await import('../web/src/mappages.ts');

test('Analytics is a desktop page in the full app, and on phones too where it is alone', () => {
  const full = analyticsPage(), alone = analyticsPage({ phones: true });
  assert.equal(full('#/analytics/llm', false).key, 'analytics');
  assert.equal(full('#/analytics/llm', true), null, 'a phone goes on to its home');
  assert.equal(alone('#/analytics/llm', true).key, 'analytics');
  assert.equal(typeof full('#/analytics', false).go, 'function', 'it goes on to the last project');
  assert.equal(alone('#/analytics', true).key, 'analytics', 'a phone has no city: all projects');
  for (const h of ['', '#/', '#/task/1', '#/p/x/city']) assert.equal(alone(h, false), null, h);
  let tab = null;
  full('#/analytics/sessions', false).again({ dispose() {}, showTab(t) { tab = t; } });
  assert.equal(tab, 'usage', 'another tab of the open page is shown in it');
});

test('the city opens for a project or one of its sessions, never on a phone', () => {
  assert.equal(cityPage('#/p/c%3A%2Fx/city', false).id, 'c:/x');
  let sid = null;
  cityPage('#/p/c%3A%2Fx/s/s1', false).again({ dispose() {}, focusWhenReady(s) { sid = s; } });
  assert.equal(sid, 's1');
  assert.equal(cityPage('#/p/c%3A%2Fx/city', true), null);
  for (const h of ['#/p/c%3A%2Fx', '#/p/c%3A%2Fx/chat/s1', '#/']) assert.equal(cityPage(h, false), null, h);
});
