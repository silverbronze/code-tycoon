import './fonts';
import './styles.css';
import './notify';
import { installBusy, busyWhile } from './busy';
import { Voice } from './voice';
import { PhoneHome, PhoneProject, PHONE_MQ, isPhone } from './phone';
import { markEntry } from './nav';

installBusy(); // press ripple + working sweep + ✓/✕ on any clicked control (busy.ts)
const app = document.getElementById('app')!;
type View = { dispose(): void; focusWhenReady?(sid: string): void };
let view: View | null = null;
let viewPid: string | null = null;
let viewKind: unknown = null;
let seq = 0;

// The desktop views are loaded on demand: the city brings three.js and the maps (most of the
// JavaScript), and a phone never shows them, so it never downloads them.
const desktopOverview = () => import('./overview').then(m => m.Overview);
const desktopCity = () => import('./cityview').then(m => m.CityView);
// one session as a conversation: plain DOM, so phones get it too
const chatView = () => import('./chat').then(m => m.ChatView);

// #/p/<project>[/s/<session to follow>] · #/p/<project>/chat/<session> (the session as a conversation)
// On a phone both pages are plain lists (phone.ts): the city and the maps are desktop views.
async function route() {
  const m = /^#\/p\/([^/]+)(?:\/(s|chat)\/(.+))?$/.exec(location.hash);
  const pid = m ? decodeURIComponent(m[1]) : null, sid = m?.[3] ? decodeURIComponent(m[3]) : null;
  const chat = m?.[2] === 'chat' && !!sid;
  const phone = isPhone();
  const key = chat ? 'chat' : pid ? (phone ? PhoneProject : 'city') : (phone ? PhoneHome : 'overview');
  if (pid && pid === viewPid && key === viewKind) { if (sid) view?.focusWhenReady?.(sid); return; }
  if (!pid && viewPid === null && key === viewKind && view) return;
  const my = ++seq;
  const Kind: any = key === 'chat' ? await busyWhile(chatView()) : key === 'city' ? await busyWhile(desktopCity()) : key === 'overview' ? await busyWhile(desktopOverview()) : key;
  if (my !== seq) return; // another route started while this one loaded
  view?.dispose();
  viewPid = pid; viewKind = key;
  view = pid ? new Kind(app, pid, sid) : new Kind(app);
  // the new page fades in rather than popping (opacity only: a transform here would become the
  // containing block of every position:fixed panel inside the page)
  app.classList.remove('vz-enter'); void app.offsetWidth; app.classList.add('vz-enter');
  (window as any).__view = view; // handy for debugging from the console
  dispatchEvent(new Event('vz-view')); // the mic docks into the new page's header (voice.ts)
}
window.addEventListener('hashchange', () => { markEntry(); route(); }); // back buttons return here (nav.ts)
// turning a phone, or resizing a desktop window past the line, swaps the view
matchMedia(PHONE_MQ).addEventListener('change', () => { viewKind = null; route(); });
route();
new Voice(() => view);

// on the desktop, fetch the city's code while the overview sits idle, so opening a project stays quick
if (!isPhone()) {
  const warm = () => { desktopCity().catch(() => {}); };
  if ('requestIdleCallback' in window) requestIdleCallback(warm, { timeout: 4000 }); else setTimeout(warm, 2000);
}
