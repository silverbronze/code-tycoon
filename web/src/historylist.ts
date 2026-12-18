// What the History page lists (pure: tested in test/historylist.test.mjs; drawn by historypage.ts):
// the finished rows of the sidebar's list (sidelist.ts), newest first, under one heading per day.
export type Dated = { at: number };
export type Day<R extends Dated> = { key: string; label: string; rows: R[] };

const start = (ts: number) => { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); };

export function dayLabel(ts: number, now = Date.now()): string {
  const days = Math.round((start(now) - start(ts)) / 864e5);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  const d = new Date(ts);
  return d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', ...(d.getFullYear() !== new Date(now).getFullYear() ? { year: 'numeric' } : null) });
}

// rows already sorted newest first stay in their order; at most `limit` rows, whole days or not
export function byDay<R extends Dated>(rows: R[], limit = Infinity, now = Date.now()): { days: Day<R>[]; more: number } {
  const days: Day<R>[] = [];
  const shown = [...rows].sort((a, b) => b.at - a.at).slice(0, limit);
  for (const r of shown) {
    const key = 'd:' + start(r.at);
    let d = days.at(-1);
    if (!d || d.key !== key) days.push(d = { key, label: dayLabel(r.at, now), rows: [] });
    d.rows.push(r);
  }
  return { days, more: Math.max(0, rows.length - shown.length) };
}
