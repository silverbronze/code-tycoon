import './fonts';
import './styles.css';
import './notify';
import { api, live } from './api';
import { openedOf } from './searchquery';
import { guardFetch, loadedOr } from './line';
import { installBusy, busyWhile } from './busy';
import { installBeat } from './beat';
import { Voice } from './voice';
import { PhoneHome, PhoneProject, PHONE_MQ, isPhone } from './phone';
import { markEntry } from './nav';
import { cameBack } from './follow';
import { analyticsHash } from './analytics';
import { TaskSidebar } from './sidebar';
import { Tabs } from './tabs';
import { TaskPage } from './taskpage';
import { docRoute, historyRoute, projectRoute, taskRoute, termRoute, termHash } from './routes';
import { installMotion, turnPage } from './motion';
import { installScrollHold } from './util';
import { lastPage, notePage } from './place';
import { watchKeyboard } from './keyboard';

window.fetch = guardFetch(window.fetch.bind(window)); // no request waits for good on a dead line (line.ts); before busy.ts wraps it
installBusy(); // press ripple + working sweep + ✓/✕ on any clicked control (busy.ts)
installBeat(); // the fade of running labels survives redraws (beat.ts)
installScrollHold(); // no redraw while the reader scrolls (util.ts)
watchKeyboard(); // html.kb-open while a phone keyboard shows (keyboard.ts)
installMotion(); // popups slide in and out, as the lists do (motion.ts)
const app = document.getElementById('app')!;
type View = { dispose(): void; focusWhenReady?(sid: string): void };
let view: View | null = null;
let viewPid: string | null = null;
let viewKind: unknown = null;
// desktop: the tasks and sessions, and the open tabs, around the home, a project's page, a task's and a session's
let side: TaskSidebar | null = null;
let tabs: Tabs | null = null;
let shownAt = ''; // the address of the page on screen
let seq = 0;

// The desktop views are loaded on demand: the city brings three.js and the maps (most of the
// JavaScript), and a phone never shows them, so it never downloads them.
const desktopOverview = () => import('./overview').then(m => m.Overview);
const desktopCity = () => import('./cityview').then(m => m.CityView);
// one session as a conversation: plain DOM, so phones get it too
const chatView = () => import('./chat').then(m => m.ChatView);
const docPage = () => import('./docpage').then(m => m.DocPage);
// a terminal on the PC: xterm.js only loads when one is opened
const termPage = () => import('./termpage').then(m => m.TermPage);
// every finished task and session, with the search (historypage.ts)
const historyPage = () => import('./historypage').then(m => m.HistoryPage);

// the code of a page; gone with an older version of the app: the app is loaded anew (line.ts)
// (no line at all: the page is opened once there is one)
let missed = false;
const code = <T>(p: Promise<T>) => busyWhile(loadedOr(p, () => location.reload(), { there: api.version }).catch(e => { missed = true; throw e; }));
live.on(m => { if (m.type === 'connected' && missed) { missed = false; route(); } });

// The addresses: routes.ts (projects) and analytics.ts. The city and the maps are desktop views.
async function route() {
  // #/analytics[/<tab>]: every number, project and city (overview.ts); a phone stays on its home
  const tab = analyticsHash(location.hash);
  if (tab && !isPhone()) {
    if (viewKind === 'analytics' && view) { (view as any).showTab?.(tab); return; }
    const my = ++seq;
    const Kind: any = await code(desktopOverview());
    if (my !== seq) return;
    show(() => new Kind(app, tab), null, 'analytics');
    return;
  }
  // #/task/<id>: one board task, followed as it works (taskpage.ts)
  const task = taskRoute(location.hash);
  if (task) {
    if (viewPid === 'task:' + task && viewKind === TaskPage && view) return;
    ++seq;
    show(() => new TaskPage(app, task), 'task:' + task, TaskPage);
    return;
  }
  // #/history: what has finished, and the search over every session (historypage.ts)
  if (historyRoute(location.hash)) {
    if (viewKind === 'history' && view) return;
    const my = ++seq;
    const Kind = await code(historyPage());
    if (my === seq) show(() => new Kind(app), 'history', 'history');
    return;
  }
  // #/doc/<sid>/<path>: a file a session wrote or named (docpage.ts)
  const doc = docRoute(location.hash);
  if (doc) {
    const id = 'doc:' + doc.sid + ':' + doc.path;
    if (viewPid === id && viewKind === 'doc' && view) return;
    const my = ++seq;
    const Kind = await code(docPage());
    if (my === seq) show(() => new Kind(app, doc.sid, doc.path), id, 'doc');
    return;
  }
  // #/term[/<id>]: a shell on the PC (termpage.ts)
  const term = termRoute(location.hash);
  if (term === 'new') {
    // #/term: a new shell in the home folder, then its own address (no page in between)
    const my = ++seq;
    busyWhile(api.openTerm()).then(t => { if (my === seq) location.replace(termHash(t.id)); }, e => { console.warn('[term]', e.message); if (my === seq) location.replace('#/'); });
    return;
  }
  if (term) {
    const id = 'term:' + term;
    if (viewPid === id && viewKind === 'term' && view) return;
    const my = ++seq;
    const Kind = await code(termPage());
    if (my === seq) show(() => new Kind(app, term), id, 'term');
    return;
  }
  const r = projectRoute(location.hash);
  const pid = r?.pid ?? null, sid = r?.sid ?? null;
  const phone = isPhone();
  // the home and the project page are the same plain pages on every screen (phone.ts); the
  // numbers are in Analytics, and a project's city and maps have their own address (routes.ts)
  const key = r?.page === 'chat' ? 'chat' : r?.page === 'city' && !phone ? 'city' : pid ? PhoneProject : PhoneHome;
  // each session has a page of its own
  const id = key === 'chat' ? pid + '\n' + sid : pid;
  if (id && id === viewPid && key === viewKind) { if (sid) view?.focusWhenReady?.(sid); return; }
  if (!pid && viewPid === null && key === viewKind && view) return;
  const my = ++seq;
  const Kind: any = key === 'chat' ? await code(chatView()) : key === 'city' ? await code(desktopCity()) : key;
  if (my !== seq) return; // another route started while this one loaded
  show(() => pid ? new Kind(app, pid, sid) : new Kind(app), id, key);
}
// how deep a page sits: going to a shallower one slides back
const depth = (key: unknown) => key === PhoneHome ? 0 : key === 'doc' ? 3 : key === 'chat' || key === 'term' || key === 'city' ? 2 : 1; // history: 1
function show(make: () => View, pid: string | null, key: unknown) {
  const first = !view, at = location.hash;
  const beside = !isPhone() && (key === PhoneHome || key === PhoneProject || key === TaskPage || key === 'chat' || key === 'doc' || key === 'term' || key === 'history');
  let back = depth(key) < depth(viewKind);
  if (beside) {
    tabs ||= new Tabs(app);
    const from = tabs.index(shownAt);
    tabs.open(at, shownAt);
    const to = tabs.index(at);
    if (from >= 0 && to >= 0) back = to < from;
  }
  // straight from a file to a conversation (its tab closed, Back): that is where it was opened, and
  // the conversation comes back where it was read, however long the file was (follow.ts)
  if (viewKind === 'doc' && key !== 'doc') cameBack(at);
  shownAt = at;
  viewPid = pid; viewKind = key;
  const swap = () => {
    if (viewPid !== pid || viewKind !== key) return; // another page was asked for meanwhile
    const old = view;
    if (beside) side ||= new TaskSidebar(app, info => tabs!.names(info));
    side?.show(beside, at); tabs?.show(beside, at);
    old?.dispose(); // first: the next page may take back the words this one kept (drafts.ts)
    view = make();
    // the first page fades in (opacity only: a transform here would become the containing block
    // of every position:fixed panel inside the page); the next ones slide (motion.ts)
    if (first) app.classList.add('vz-enter');
    (window as any).__view = view; // handy for debugging from the console
    dispatchEvent(new Event('vz-view')); // the mic docks into the new page's header (voice.ts)
    if (location.hash !== at) route(); // the address moved on while the old page was leaving
  };
  if (first) swap(); else turnPage(swap, back);
}
// what was opened, for the search's "Lately opened" (searchquery.ts openedOf)
let lastOpened = '';
const noteOpened = () => { const h = location.hash, o = h !== lastOpened && openedOf(h); lastOpened = h; if (o) api.rememberOpened(o); };
window.addEventListener('hashchange', () => { markEntry(); notePage(); route(); noteOpened(); }); // back buttons return here (nav.ts)
// turning a phone, or resizing a desktop window past the line, swaps the view
// (the keyboard of a tablet makes the window short too: not while something is being typed)
let phoneNow = isPhone();
const turned = () => {
  const a = document.activeElement;
  if (matchMedia('(pointer: coarse)').matches && a && (/^(TEXTAREA|INPUT)$/.test(a.tagName) || a.hasAttribute('data-prompt'))) { a.addEventListener('blur', () => setTimeout(turned, 400), { once: true }); return; }
  if (isPhone() === phoneNow) return;
  phoneNow = isPhone(); viewKind = null; route();
};
matchMedia(PHONE_MQ).addEventListener('change', turned);
// the phone had closed the app behind another one: it opens where it was, not on its first page
const was = lastPage();
if (was) history.replaceState(history.state, '', was);
notePage();
route();
noteOpened();
new Voice(() => view);

// on the desktop, fetch the city's code while the home sits idle, so opening a project stays quick
if (!isPhone()) {
  const warm = () => { desktopCity().catch(() => {}); };
  if ('requestIdleCallback' in window) requestIdleCallback(warm, { timeout: 4000 }); else setTimeout(warm, 2000);
}
