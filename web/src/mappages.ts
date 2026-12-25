// The analytics side's pages: Analytics itself and a project's city with its maps. Both are desktop
// views, loaded on demand: the city brings three.js (most of the JavaScript), and a phone never
// downloads it.
import { analyticsHash } from './analytics';
import { projectRoute } from './routes';
import type { Page } from './shell';

export const loadCity = () => import('./cityview').then(m => m.CityView);
const loadOverview = () => import('./overview').then(m => m.Overview);

// #/analytics[/<tab>]: every number, project and city (overview.ts). first: loaded before it (what
// the harness puts into the page); phones: shown on a phone too
export const analyticsPage = (o: { first?: () => Promise<unknown>; phones?: boolean } = {}): Page => (hash, phone) => {
  const tab = analyticsHash(hash);
  return !tab || phone && !o.phones ? null : { key: 'analytics', depth: 1, load: () => Promise.all([loadOverview(), o.first?.()]).then(r => r[0]),
    make: (el, Overview) => new Overview(el, tab), again: v => v.showTab?.(tab) };
};
// #/p/<pid>/city and #/p/<pid>/s/<sid>
export const cityPage: Page = (hash, phone) => {
  const r = projectRoute(hash);
  return !r || phone || r.page !== 'city' ? null : { key: 'city', id: r.pid, depth: 2, load: loadCity,
    make: (el, CityView) => new CityView(el, r.pid, r.sid), again: v => { if (r.sid) v.focusWhenReady?.(r.sid); } };
};
