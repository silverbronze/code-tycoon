// The analytics side's pages: Analytics itself and a project's city with its maps. Both are desktop
// views, loaded on demand: the city brings three.js (most of the JavaScript), and a phone never
// downloads it.
import { analyticsHash, cityToOpen, keptCity } from './analytics';
import { cityHash, projectRoute } from './routes';
import { goInstead } from './nav';
import type { Page } from './shell';

export const loadCity = () => import('./cityview').then(m => m.CityView);
const loadOverview = () => import('./overview').then(m => m.Overview);

// #/analytics: the last project's city, or all the projects while none is tracked
async function openLast(mine: () => boolean) {
  const kept = keptCity();
  const pid = await import('./core').then(m => m.core.projects()).then(r => cityToOpen(r.projects, kept), () => kept); // out of reach: the city says so itself
  if (mine()) goInstead(pid ? cityHash(pid) : '#/analytics/projects');
}
// #/analytics/<tab>: every project, and the numbers of all of them (overview.ts). first: loaded before it (what
// the harness puts into the page); phones: shown on a phone too
export const analyticsPage = (o: { first?: () => Promise<unknown>; phones?: boolean } = {}): Page => (hash, phone) => {
  const at = analyticsHash(hash);
  if (!at || phone && !o.phones) return null;
  if (at === 'last' && !phone) return { go: openLast };
  const tab = at === 'last' ? 'projects' : at; // a phone has no city
  return { key: 'analytics', depth: 1, load: () => Promise.all([loadOverview(), o.first?.()]).then(r => r[0]),
    make: (el, Overview) => new Overview(el, tab), again: v => v.showTab?.(tab) };
};
// #/p/<pid>/city and #/p/<pid>/s/<sid>
export const cityPage: Page = (hash, phone) => {
  const r = projectRoute(hash);
  return !r || phone || r.page !== 'city' ? null : { key: 'city', id: r.pid, depth: 2, load: loadCity,
    make: (el, CityView) => new CityView(el, r.pid, r.sid), again: v => { if (r.sid) v.focusWhenReady?.(r.sid); } };
};
