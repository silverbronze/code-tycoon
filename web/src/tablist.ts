// The desktop's tabs, as a plain list (pure: tested in test/tabs.test.mjs; drawn by tabs.ts).
// A tab is an address: a task's page, a session's conversation or a project's page. The home is
// always there and is not in the list.
import { docRoute, historyRoute, projectRoute, taskRoute, termRoute } from './routes';

// from: a file's tab, the page it was opened from (a session, a task): closing it goes back there
export type Tab = { hash: string; title: string; from?: string };

// what an address shows: two spellings of one page are one tab. null: no page of a tab
export function tabKey(hash: string): string | null {
  const t = taskRoute(hash);
  if (t) return 'task:' + t;
  if (historyRoute(hash)) return 'history';
  const term = termRoute(hash);
  if (term) return term === 'new' ? null : 'term:' + term;
  const d = docRoute(hash);
  if (d) return 'doc:' + d.sid + ':' + d.path;
  const r = projectRoute(hash);
  return !r || r.page === 'city' ? null : r.page === 'chat' ? 'chat:' + r.sid : 'project:' + r.pid;
}
export const tabAt = (tabs: Tab[], hash: string) => { const k = tabKey(hash); return k ? tabs.findIndex(t => tabKey(t.hash) === k) : -1; };

// a new one stands last; one that is open already stays where it is
export function openTab(tabs: Tab[], hash: string, title = '', from = ''): Tab[] {
  if (!tabKey(hash) || tabAt(tabs, hash) >= 0) return tabs;
  const by = docRoute(hash) && from && tabKey(from) !== tabKey(hash) ? from : '';
  return [...tabs, by ? { hash, title, from: by } : { hash, title }];
}

// go: where the page goes when the closed tab was the one on screen: the page a file was opened
// from, else the next tab, else the one before, else the home
export function closeTab(tabs: Tab[], hash: string, current: string): { tabs: Tab[]; go: string | null } {
  const i = tabAt(tabs, hash);
  if (i < 0) return { tabs, go: null };
  const left = tabs.filter((_, j) => j !== i);
  return { tabs: left, go: tabKey(hash) !== tabKey(current) ? null : tabs[i].from || ((left[i] || left[i - 1])?.hash ?? '#/') };
}
// the server made another task of the prompt than the page had opened: its tab takes the place
export const swapTab = (tabs: Tab[], from: string, to: string): Tab[] => {
  const i = tabAt(tabs, from);
  return i < 0 ? tabs : tabAt(tabs, to) >= 0 ? tabs.filter((_, j) => j !== i) : tabs.map((t, j) => j === i ? { ...t, hash: to } : t);
};

// a page that knows its own name tells its tab: the sidebar's list has only the latest sessions
export const nameTab = (tabs: Tab[], hash: string, title: string): Tab[] => {
  const i = tabAt(tabs, hash);
  return i < 0 || !title || tabs[i].title === title ? tabs : tabs.map((t, j) => j === i ? { ...t, title } : t);
};

export function readTabs(json: string | null): Tab[] {
  try {
    const l = JSON.parse(json || '[]');
    return Array.isArray(l) ? l.filter(t => typeof t?.hash === 'string' && tabKey(t.hash)).map(t => typeof t.from === 'string' && t.from ? { hash: t.hash, title: String(t.title || ''), from: t.from } : { hash: t.hash, title: String(t.title || '') }) : [];
  } catch { return []; }
}
