// The Analytics page's tabs (overview.ts) and its address, #/analytics[/<tab>]. Pure: tested in test/.
export const TABS = [
  ['usage', 'Usage', 'Plan limits, this machine, and where this week’s usage went'],
  ['sessions', 'Sessions', 'What is open now, and how each project’s work turned out this week'],
  ['llm', 'LLM workings', 'How sessions use context and cache, and what other habits would save'],
  ['projects', 'Projects & cities', 'Every project; open one to see its city and maps'],
  ['backup', 'Backup', 'What would be lost if this disk died'],
] as const;
export type Tab = typeof TABS[number][0];
export const tabOf = (s: string | null | undefined): Tab => (TABS.find(t => t[0] === s)?.[0] || 'usage');

// The tab a hash asks for: null when the hash is not an Analytics address. An unknown or missing
// tab opens the first one.
export function analyticsHash(hash: string): Tab | null {
  const m = /^#\/analytics(?:\/([\w-]*))?\/?$/.exec(hash);
  return m ? tabOf(m[1]) : null;
}
