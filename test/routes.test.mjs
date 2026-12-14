// A project's addresses (web/src/routes.ts): the project page is plain, the city has its own address.
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { projectRoute, projectHash, cityHash } = await import('../web/src/routes.ts');

const pid = 'c:/users/x/my app';

test('the plain project page, the city, a followed session and a conversation', () => {
  assert.deepEqual(projectRoute(projectHash(pid)), { pid, sid: null, page: 'project' });
  assert.deepEqual(projectRoute(cityHash(pid)), { pid, sid: null, page: 'city' });
  assert.deepEqual(projectRoute(cityHash(pid) + '/'), { pid, sid: null, page: 'city' });
  assert.deepEqual(projectRoute(cityHash(pid, 'a/b')), { pid, sid: 'a/b', page: 'city' });
  assert.deepEqual(projectRoute(projectHash(pid) + '/chat/' + encodeURIComponent('s1')), { pid, sid: 's1', page: 'chat' });
});

test('other addresses are not project pages', () => {
  for (const h of ['', '#/', '#/analytics/projects', '#/p/', '#/p/x/other', '#/p/%E0%A4%A']) assert.equal(projectRoute(h), null, h);
});
