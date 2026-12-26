// The filters of the chat search (GET /api/search?…), read from the address and checked here, so
// the rest only sees known values. Pure: tested in test/searchfilter.test.mjs.
//   pid      one project
//   since    1d | 7d | 30d (or any <n>d): messages from then on
//   who      user (your prompts) | text (the replies)
//   where    task (board tasks) | session (sessions of your own)
//   cli      claude | codex | gemini | opencode | antigravity
//   state    needs | working | unread | done | live | failed | stopped | finished (done, failed or stopped)
//   file     a part of a path the session read or edited
//   ran      a part of a command it ran
//   docs     1: it wrote a document (.md, .html, …)
//   sort     new (newest first; else the best match)
const DAY = 86400e3;
const ONE = {
  who: ['user', 'text'], where: ['task', 'session'], cli: ['claude', 'codex', 'gemini', 'opencode', 'antigravity'],
  state: ['needs', 'working', 'unread', 'done', 'live', 'failed', 'stopped', 'finished'], sort: ['new'],
};

// What each status (filter `state`, the Status menu) keeps, unread aside (it reads what was opened):
// task: a board task (searchTasks(true)), live: a session of the user's own as live.mjs knows it now.
// not: the status keeps every chat but those these pick (a session of the user's own that is not
// working or waiting is done, whatever it did: nothing says it failed)
const WORKING = new Set(['running', 'queued', 'routing', 'ready', 'targets', 'unrouted']);
const FINISHED = new Set(['done', 'failed', 'stopped']);
const busy = s => s.state === 'working' || s.state === 'needs-you';
export const STATUS = {
  needs: { task: t => t.state === 'needs-you', live: s => s.state === 'needs-you' },
  working: { task: t => WORKING.has(t.state), live: s => s.state === 'working' },
  finished: { not: true, task: t => !FINISHED.has(t.state), live: busy },
  done: { not: true, task: t => t.state !== 'done', live: busy },
  live: { task: t => t.state === 'done' && !!t.live },
  failed: { task: t => t.state === 'failed' },
  stopped: { task: t => t.state === 'stopped' },
};
export const isFinished = t => FINISHED.has(t.state);
// a status set by hand (statusmark.mjs) stands for the chat's own: the marks each status filter keeps
export const MARK_FOR = { needs: ['needs'], done: ['done', 'live'], live: ['live'], failed: ['failed'], stopped: ['stopped'], finished: ['done', 'live', 'failed', 'stopped'], working: [] };
const AS = { needs: 'needs-you', done: 'done', live: 'done', failed: 'failed', stopped: 'stopped' };
// a board task as its mark says it stands
export const asMarked = t => t.mark && AS[t.mark] ? { ...t, state: AS[t.mark], live: t.mark === 'live' || t.mark === 'done' && !!t.live } : t;

export function filtersOf(params, now = Date.now()) {
  const get = k => { const v = params.get(k); return v == null ? '' : String(v).trim(); };
  const f = {};
  if (get('pid')) f.pid = get('pid').slice(0, 500);
  const d = /^(\d{1,4})d$/.exec(get('since'));
  if (d && +d[1] > 0) f.since = now - +d[1] * DAY;
  for (const [k, ok] of Object.entries(ONE)) if (ok.includes(get(k))) f[k] = get(k);
  for (const k of ['file', 'ran']) { const v = get(k).replace(/\\/g, '/').slice(0, 200); if (v.length >= 2) f[k] = v; }
  if (get('docs') === '1') f.docs = true;
  return f;
}
// a filter that picks chats by itself, so the words may be left out
export const narrows = f => !!(f.pid || f.since || f.who || f.where || f.cli || f.state || f.file || f.ran || f.docs);
// the filters read from the session's actions (the events table), not from its words
export const byEvents = f => !!(f.file || f.ran || f.docs);

// what LIKE needs: % and _ taken literally (ESCAPE '\')
export const likeOf = s => '%' + String(s).toLowerCase().replace(/[\\%_]/g, c => '\\' + c) + '%';
