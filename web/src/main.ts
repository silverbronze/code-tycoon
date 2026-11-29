import './styles.css';
import './notify';
import { Overview } from './overview';
import { CityView } from './cityview';
import { Voice } from './voice';
import { PhoneProject, PHONE_MQ, isPhone } from './phone';

const app = document.getElementById('app')!;
let view: { dispose(): void } | null = null;
let viewPid: string | null = null;

// #/p/<project>[/s/<session to follow>]
// On a phone a project opens as a plain list (phone.ts): the city and the maps are desktop views.
function route() {
  const m = /^#\/p\/([^/]+)(?:\/s\/(.+))?$/.exec(location.hash);
  const pid = m ? decodeURIComponent(m[1]) : null, sid = m?.[2] ? decodeURIComponent(m[2]) : null;
  const Kind = isPhone() ? PhoneProject : CityView;
  if (pid && pid === viewPid && view instanceof Kind) { if (sid) view.focusWhenReady(sid); return; }
  view?.dispose();
  viewPid = pid;
  view = pid ? new Kind(app, pid, sid) : new Overview(app);
  (window as any).__view = view; // handy for debugging from the console
}
window.addEventListener('hashchange', route);
// turning a phone, or resizing a desktop window past the line, swaps the project view
matchMedia(PHONE_MQ).addEventListener('change', () => { if (viewPid) route(); });
route();
new Voice(() => view);
