// Analytics alone, the public version (it becomes its main.ts): the numbers, the city and its maps,
// the search and a page to read what it found. The harness fills none of plugs.ts here.
import { installShell, startShell, warm, type Page } from './shell'; // first: its styles come before every page's
import { isPhone } from './phonemq';
import { projectRoute, searchRoute } from './routes';
import { PAGES } from './searchquery';
import { analyticsPage, cityPage, loadCity } from './mappages';

installShell();
// the search offers only the pages that are here
PAGES.splice(0, PAGES.length, ...PAGES.filter(([, href]) => /^#\/analytics\/(projects|usage|sessions)$/.test(href)));

const analytics = analyticsPage({ phones: true });
const findPage: Page = hash => searchRoute(hash) ? { key: 'find', depth: 2, load: () => import('./findpage').then(m => m.FindPage), make: (el, Kind) => new Kind(el) } : null;
const readPage: Page = hash => {
  const r = projectRoute(hash);
  return r?.page === 'chat' ? { key: 'read', id: r.pid + '\n' + r.sid, depth: 3, load: () => import('./reader').then(m => m.ReaderPage), make: (el, Kind) => new Kind(el, r.pid, r.sid) } : null;
};
// a project's own address opens its city: there is no page of tasks
const projectPage: Page = (hash, phone) => { const r = projectRoute(hash); return r?.page === 'project' ? cityPage(hash.replace(/\/?$/, '/city'), phone) : null; };
// anything else, a phone's project too: Analytics
const home: Page = (hash, phone) => analytics('#/analytics/' + (projectRoute(hash) ? 'projects' : 'usage'), phone);

startShell(document.getElementById('app')!, [analytics, findPage, readPage, cityPage, projectPage, home]);
if (!isPhone()) warm(loadCity);
