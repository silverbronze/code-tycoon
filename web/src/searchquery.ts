// The filters of the chat search as the page holds them (pure: tested in test/searchquery.test.mjs):
// what the menus pick, what typed words like `file:board.ts` turn into, the chips that show them and
// the address the server reads them from (server/searchfilter.mjs, same names).
export type Filters = {
  pid?: string; since?: string; who?: 'user' | 'text'; where?: 'task' | 'session'; cli?: 'claude' | 'codex' | 'gemini' | 'opencode' | 'antigravity';
  state?: Status; file?: string; ran?: string; docs?: '1'; sort?: 'new';
};
export type Status = 'needs' | 'working' | 'unread' | 'done' | 'live' | 'failed' | 'stopped' | 'finished';
export type FilterKey = keyof Filters;
export type Proj = { pid: string; name: string; at?: number | null };

// typed since:today|week|month only now: the panel's second button is Status (the user, 2026-12-22)
export const WHEN: [string, string][] = [['', 'Any time'], ['1d', 'Today'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days']];
// the Status menu: [value, label, what it means] (server/searchfilter.mjs STATUS reads them)
export const STATUSES: [Status, string, string][] = [
  ['needs', 'Needs you', 'Waiting on your answer'],
  ['working', 'Working', 'Running now'],
  ['unread', 'Unread', 'Finished, not opened yet'],
  ['done', 'Done', 'Finished well, or a session of yours at rest'],
  ['live', 'Live', 'Done and shipped from here'],
  ['failed', 'Failed', 'Its last run went wrong'],
  ['stopped', 'Stopped', 'Stopped before it finished'],
];
const FINISHED_ANY: [Status, string, string] = ['finished', 'Finished', 'Done, failed or stopped']; // typed is:finished
// the choices of More, by what they set: [key, value, label, what it does]
export const MORE: [FilterKey, string, string, string][] = [
  ['who', 'user', 'My prompts', 'Only what you wrote'],
  ['who', 'text', 'Replies', 'Only what the agent answered'],
  ['where', 'task', 'Board tasks', 'Tasks started from this app'],
  ['where', 'session', 'My sessions', 'Sessions you started yourself'],
  ['cli', 'claude', 'Claude Code', 'Sessions of Claude Code'],
  ['cli', 'codex', 'Codex', 'Sessions of Codex CLI'],
  ['cli', 'gemini', 'Gemini CLI', 'Sessions of Gemini CLI'],
  ['cli', 'opencode', 'OpenCode', 'Sessions of OpenCode'],
  ['cli', 'antigravity', 'Antigravity', 'Sessions of Antigravity CLI'],
  ['docs', '1', 'Wrote a document', 'Left a report, a plan or notes (.md, .html, …)'],
  ['sort', 'new', 'Newest first', 'Instead of the best match'],
];
// typed words that set a filter: prefix -> the key, and what may follow
const WORDS: Record<string, [FilterKey, Record<string, string> | null]> = {
  'project:': ['pid', null], 'file:': ['file', null], 'ran:': ['ran', null],
  'in:': ['who', { prompts: 'user', prompt: 'user', mine: 'user', replies: 'text', reply: 'text', answers: 'text' }],
  'since:': ['since', { today: '1d', '1d': '1d', week: '7d', '7d': '7d', month: '30d', '30d': '30d' }],
  'cli:': ['cli', { claude: 'claude', codex: 'codex', gemini: 'gemini', opencode: 'opencode', antigravity: 'antigravity', agy: 'antigravity' }],
  'sort:': ['sort', { new: 'new', newest: 'new' }],
  'is:': ['where', null], // is:task, is:unread, is:doc …: picked by IS below
};
const IS: Record<string, [FilterKey, string]> = {
  task: ['where', 'task'], tasks: ['where', 'task'], session: ['where', 'session'], sessions: ['where', 'session'],
  needs: ['state', 'needs'], working: ['state', 'working'], finished: ['state', 'finished'], unread: ['state', 'unread'],
  done: ['state', 'done'], live: ['state', 'live'], failed: ['state', 'failed'], stopped: ['state', 'stopped'],
  doc: ['docs', '1'], docs: ['docs', '1'],
};
const sameName = (a: string, b: string) => a.toLowerCase().replace(/[\s_-]+/g, '') === b.toLowerCase().replace(/[\s_-]+/g, '');
export function projectNamed(name: string, projects: Proj[]): Proj | null {
  const n = name.trim();
  if (!n) return null;
  return projects.find(p => sameName(p.name, n)) || projects.find(p => p.pid.toLowerCase() === n.toLowerCase())
    || projects.find(p => p.name.toLowerCase().startsWith(n.toLowerCase())) || null;
}

// The filter one typed word sets, or null: `file:board.ts`, `ran:"npm publish"`, `is:unread`, `project:auctions`
export function wordFilter(word: string, projects: Proj[]): [FilterKey, string] | null {
  const m = /^([a-z]+:)(.*)$/i.exec(word);
  if (!m) return null;
  const pre = m[1].toLowerCase(), rest = m[2].replace(/^"(.*)"$/, '$1').trim();
  const w = WORDS[pre];
  if (!w || !rest) return null;
  if (pre === 'is:') return IS[rest.toLowerCase()] || null;
  if (w[0] === 'pid') { const p = projectNamed(rest, projects); return p ? ['pid', p.pid] : null; }
  if (w[1]) { const v = w[1][rest.toLowerCase()]; return v ? [w[0], v] : null; }
  return rest.length >= 2 ? [w[0], rest] : null;
}

// The words of the box cut into filters and what is left to look for. done: only words already
// followed by a space (while typing, the last word may still grow); else every one.
export function takeWords(text: string, projects: Proj[], done = true): { text: string; f: Filters } {
  const f: Filters = {};
  const out = text.replace(/(^|\s)([a-z]+:(?:"[^"]*"|\S+))(?=(\s)|$)/gi, (all, lead: string, word: string, space?: string) => {
    if (!done && !space) return all;
    const x = wordFilter(word, projects);
    if (!x) return all;
    (f as Record<string, string>)[x[0]] = x[1];
    return lead;
  });
  return { text: out.replace(/\s{2,}/g, ' ').replace(/^\s+/, ''), f };
}
// `@na` at the end of the box: the start of a project's name
export const atWord = (text: string): string | null => { const m = /(?:^|\s)@([^\s@]*)$/.exec(text); return m ? m[1] : null; };
export const dropAt = (text: string) => text.replace(/(^|\s)@[^\s@]*$/, '$1').replace(/\s+$/, '');
export function projectsLike(start: string, projects: Proj[], max = 6): Proj[] {
  const s = start.toLowerCase();
  const a = projects.filter(p => p.name.toLowerCase().startsWith(s)), b = projects.filter(p => !a.includes(p) && p.name.toLowerCase().includes(s));
  return [...a, ...b].slice(0, max);
}

// the word a filter is typed as (shown in each chip's tooltip)
export function wordOf(k: FilterKey, v: string, projects: Proj[] = []): string {
  const q = (s: string) => /\s/.test(s) ? `"${s}"` : s;
  switch (k) {
    case 'pid': return 'project:' + q(projects.find(p => p.pid === v)?.name || v);
    case 'who': return v === 'user' ? 'in:prompts' : 'in:replies';
    case 'since': return 'since:' + (({ '1d': 'today', '7d': 'week', '30d': 'month' } as Record<string, string>)[v] || v);
    case 'where': return 'is:' + v;
    case 'state': return 'is:' + v;
    case 'docs': return 'is:doc';
    case 'sort': return 'sort:new';
    default: return k + ':' + q(v);
  }
}
const KEYS: FilterKey[] = ['pid', 'since', 'who', 'where', 'cli', 'state', 'file', 'ran', 'docs', 'sort'];
export type Chip = { k: FilterKey; label: string; word: string };
export function chipsOf(f: Filters, projects: Proj[] = []): Chip[] {
  const out: Chip[] = [];
  for (const k of KEYS) {
    const v = f[k];
    if (!v) continue;
    const label = k === 'pid' ? projects.find(p => p.pid === v)?.name || v.split('/').pop() || v
      : k === 'since' ? WHEN.find(w => w[0] === v)?.[1] || v
      : k === 'state' ? [...STATUSES, FINISHED_ANY].find(x => x[0] === v)?.[1] || v
      : k === 'file' ? 'File: ' + v : k === 'ran' ? 'Ran: ' + v
      : MORE.find(m => m[0] === k && m[1] === v)?.[2] || v;
    out.push({ k, label, word: wordOf(k, v, projects) });
  }
  return out;
}
// a filter that picks chats by itself: the words may then be left out (sort alone picks nothing)
export const narrows = (f: Filters) => KEYS.some(k => k !== 'sort' && !!f[k]);
export const isEmpty = (f: Filters) => !KEYS.some(k => !!f[k]);
export function paramsOf(f: Filters): string {
  return KEYS.filter(k => f[k]).map(k => k + '=' + encodeURIComponent(String(f[k]))).join('&');
}
// a filter value from the address or a saved search: only known keys, as strings
export function cleanFilters(o: unknown): Filters {
  const f: Filters = {};
  if (o && typeof o === 'object') for (const k of KEYS) { const v = (o as Record<string, unknown>)[k]; if (typeof v === 'string' && v) (f as Record<string, string>)[k] = v.slice(0, 500); }
  return f;
}
// a saved search, in one line: its words and its chips
export const searchLine = (q: string, f: Filters, projects: Proj[] = []) => [q, ...chipsOf(f, projects).map(c => c.label)].filter(Boolean).join(' · ');
// the project of the page on screen (#/p/<pid>/…), where the search starts
export function pidOfHash(hash: string | null | undefined): string | null {
  const m = /^#\/p\/([^/?]+)/.exec(hash || '');
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch { return null; }
}
// the pages Ctrl+K also goes to, by name
export const PAGES: [string, string][] = [['Home', '#/'], ['Analytics', '#/analytics'], ['All projects', '#/analytics/projects'], ['Usage', '#/analytics/usage'], ['Backup', '#/analytics/backup'], ['Terminal', '#/term']];
export function goTo(q: string, projects: Proj[], max = 3): { label: string; href: string; what: string }[] {
  const s = q.trim().toLowerCase();
  if (s.length < 2 || /\s/.test(s) && s.length < 4) return [];
  const pages = PAGES.filter(([n]) => n.toLowerCase().startsWith(s)).map(([n, href]) => ({ label: n, href, what: 'Page' }));
  const projs = projectsLike(s, projects, max).filter(p => p.name.toLowerCase().startsWith(s) || s.length >= 3)
    .map(p => ({ label: p.name, href: '#/p/' + encodeURIComponent(p.pid), what: 'Project' }));
  return [...projs, ...pages].slice(0, max);
}
// the task or session a page shows, for the search's "Lately opened" (main.ts tells the server)
export function openedOf(hash: string): { task: string } | { s: string } | null {
  const dec = (x: string) => { try { return decodeURIComponent(x); } catch { return null; } };
  const t = /^#\/task\/([^/?]+)\/?$/.exec(hash), c = /^#\/p\/[^/]+\/chat\/([^/?]+)/.exec(hash);
  const id = t ? dec(t[1]) : c ? dec(c[1]) : null;
  return !id ? null : t ? { task: id } : { s: id };
}
