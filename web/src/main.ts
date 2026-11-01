import './styles.css';
import { Overview } from './overview';
import { CityView } from './cityview';

const app = document.getElementById('app')!;
let view: { dispose(): void } | null = null;

function route() {
  view?.dispose();
  const m = /^#\/p\/(.+)$/.exec(location.hash);
  view = m ? new CityView(app, decodeURIComponent(m[1])) : new Overview(app);
  (window as any).__view = view; // handy for debugging from the console
}
window.addEventListener('hashchange', route);
route();
