// Web addresses in a session's words become links (web/src/urls.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { splitUrls, trimUrl, ownRoute } = await import('../web/src/urls.ts');

test('bare addresses are cut out of the words', () => {
  assert.deepEqual(splitUrls('see https://example.com/a?b=1 now'), ['see ', { url: 'https://example.com/a?b=1' }, ' now']);
  assert.deepEqual(splitUrls('two: http://a.io and https://b.io/x'), ['two: ', { url: 'http://a.io' }, ' and ', { url: 'https://b.io/x' }]);
  assert.deepEqual(splitUrls('no address here'), ['no address here']);
  assert.deepEqual(splitUrls('https:// alone'), ['https:// alone']);
});

test('a sentence end or an outer bracket is not part of the address', () => {
  assert.equal(trimUrl('https://a.io/x.'), 'https://a.io/x');
  assert.equal(trimUrl('https://a.io/x),'), 'https://a.io/x');
  assert.equal(trimUrl('https://en.wikipedia.org/wiki/Foo_(bar)'), 'https://en.wikipedia.org/wiki/Foo_(bar)');
  assert.deepEqual(splitUrls('(at https://a.io/p).'), ['(at ', { url: 'https://a.io/p' }, ').']);
  assert.deepEqual(splitUrls('"https://a.io"'), ['"', { url: 'https://a.io' }, '"']);
});

test('an address of this app opens in place, any other does not', () => {
  assert.equal(ownRoute('http://127.0.0.1:4400/#/task/abc', 'http://127.0.0.1:4400'), '#/task/abc');
  assert.equal(ownRoute('http://127.0.0.1:4400/', 'http://127.0.0.1:4400'), null);
  assert.equal(ownRoute('https://example.com/#/task/abc', 'http://127.0.0.1:4400'), null);
  assert.equal(ownRoute('https://example.com/', null), null);
});
