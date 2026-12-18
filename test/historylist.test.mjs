// The History page's list (web/src/historylist.ts): finished rows by day, newest first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { byDay, dayLabel } = await import('../web/src/historylist.ts');

const now = new Date(2026, 11, 18, 15, 0).getTime();
const at = (d, h) => new Date(2026, 11, d, h).getTime();

test('today, yesterday, then the date', () => {
  assert.equal(dayLabel(at(18, 1), now), 'Today');
  assert.equal(dayLabel(at(17, 23), now), 'Yesterday');
  assert.notEqual(dayLabel(at(10, 12), now), 'Yesterday');
  assert.match(dayLabel(at(10, 12), now), /10/);
});

test('rows go under their day, newest first, and the limit says how many are left', () => {
  const rows = [{ k: 'a', at: at(17, 9) }, { k: 'b', at: at(18, 10) }, { k: 'c', at: at(18, 12) }, { k: 'd', at: at(12, 8) }];
  const { days, more } = byDay(rows, Infinity, now);
  assert.deepEqual(days.map(d => [d.label === 'Today' || d.label === 'Yesterday' ? d.label : 'old', d.rows.map(r => r.k)]), [['Today', ['c', 'b']], ['Yesterday', ['a']], ['old', ['d']]]);
  assert.equal(more, 0);
  const cut = byDay(rows, 2, now);
  assert.deepEqual(cut.days.flatMap(d => d.rows.map(r => r.k)), ['c', 'b']);
  assert.equal(cut.more, 2);
  assert.equal(new Set(days.map(d => d.key)).size, days.length);
});
