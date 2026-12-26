// Analytics' addresses. #/analytics opens a project: its city, the last one looked at (the user,
// 2026-12-26: a project first, not the numbers of them all). What is about every project is one step
// from there, in the menu of the project's name: #/analytics/projects and #/analytics/usage
// (overview.ts). Pure but for the browser's note of the last city: tested in test/.
export const TABS = [
  ['projects', 'All projects', 'Open one to see its city and maps.'],
  ['usage', 'Usage', 'Every project together: plan limits, where the usage went, how sessions run and how they use context.'],
] as const;
export type Tab = typeof TABS[number][0];

// What a hash asks for: 'last' = the last project's city, null when it is not an Analytics address.
// Sessions and LLM workings were pages of their own until 2026-12-26: their numbers are in Usage.
export function analyticsHash(hash: string): Tab | 'last' | null {
  const m = /^#\/analytics(?:\/([\w-]*))?\/?$/.exec(hash);
  return !m ? null : !m[1] ? 'last' : ['usage', 'sessions', 'llm'].includes(m[1]) ? 'usage' : 'projects';
}

type Proj = { id: string; tracked?: unknown; last_ts?: number | null };
// the tracked projects, the one worked on last first
export const byRecent = <P extends Proj>(ps: P[]) => ps.filter(p => p.tracked).sort((a, b) => (b.last_ts || 0) - (a.last_ts || 0));
// the project Analytics opens: the last one looked at while it is still tracked, else the one worked on last
export const cityToOpen = (ps: Proj[], kept: string | null) => (ps.find(p => p.tracked && p.id === kept) || byRecent(ps)[0])?.id ?? null;

const KEPT = 'vz-city-last';
export const keptCity = () => { try { return localStorage.getItem(KEPT); } catch { return null; } };
export const keepCity = (pid: string) => { try { localStorage.setItem(KEPT, pid); } catch { /* blocked: the one worked on last opens */ } };
