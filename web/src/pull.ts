// A long pull at the top of a phone page reloads the server, drawn as iOS draws pull to
// refresh: the page follows the finger, the wheel fills in spoke by spoke, letting go past the
// mark sets it turning, and a tick closes it. The page reloads with the new server, so a new
// build shows too; the tick is then drawn by the fresh page.
import './pull.css';
import { h } from './util';
import { api } from './api';
import { ARM, SPOKES, armed, cameBack, follow, progress, runningText, spoke } from './pullmath';

const DONE_KEY = 'vz-reloaded';
const TICK = '<svg viewBox="0 0 28 28" aria-hidden="true"><circle cx="14" cy="14" r="12.5"/><path d="M8.5 14.5l3.8 3.8 7.4-8"/></svg>';

export function pullToReload(root: HTMLElement, after: HTMLElement) {
  const spokes = Array.from({ length: SPOKES }, (_, i) => { const s = h('i', {}) as HTMLElement; s.style.setProperty('--i', String(i)); return s; });
  const wheel = h('div', { class: 'pl-wheel', 'aria-hidden': 'true' }, ...spokes) as HTMLElement;
  const tick = h('div', { class: 'pl-tick' }) as HTMLElement; tick.innerHTML = TICK;
  const text = h('div', { class: 'pl-text', role: 'status' }) as HTMLElement;
  const acts = h('div', { class: 'pl-acts' }) as HTMLElement;
  const inner = h('div', { class: 'pl-in' }, wheel, tick, text, acts) as HTMLElement;
  const el = h('div', { class: 'pl' }, inner) as HTMLElement;
  after.after(el);

  let x0 = 0, y0 = 0, dy = 0, state: 'idle' | 'watch' | 'pull' | 'work' = 'idle';
  let gone = false, timer = 0;

  const say = (cls: string, words: string, ...buttons: HTMLElement[]) => {
    clearTimeout(timer);
    el.className = 'pl ' + cls;
    if (text.textContent !== words) text.textContent = words;
    acts.replaceChildren(...buttons);
  };
  const open = () => { el.style.height = inner.offsetHeight + 'px'; };
  const close = () => { clearTimeout(timer); el.classList.remove('drag'); el.style.height = '0px'; acts.replaceChildren(); state = 'idle'; };
  const closeIn = (ms: number) => { timer = window.setTimeout(close, ms); };
  const button = (label: string, go: () => void) => h('button', { class: 'pl-btn', onclick: go }, label) as HTMLElement;

  const failed = (why: string) => { say('bad', why, button('OK', close)); open(); };
  const done = () => { say('done', 'Server reloaded'); open(); closeIn(1600); };
  // a reload of the page would lose a half-written prompt or an attached file
  const unsent = () => [...document.querySelectorAll<HTMLElement & { value?: string }>('textarea, [data-prompt]')].some(t => (t.value ?? '').trim()) || !!document.querySelector('.att-chip');

  async function reload(force = false) {
    state = 'work';
    say('work', 'Reloading the server…'); open();
    let r: Awaited<ReturnType<typeof api.restart>>;
    try { r = await api.restart(force); } catch { if (!gone) failed('The server can’t be reached.'); return; }
    if (gone) return;
    if (r.error === 'busy') {
      say('ask', runningText(r.running || 1), button('Not now', close), button('Reload anyway', () => reload(true)));
      open(); return;
    }
    if (r.error || !r.started) { failed('Not reloaded: ' + (r.error || 'the server runs an older version') + '.'); return; }
    const back = await cameBack(r.started, api.version, { stop: () => gone });
    if (gone) return;
    if (!back) { failed('The server has not come back yet. Check the computer it runs on.'); return; }
    if (unsent()) { done(); return; }
    try { sessionStorage.setItem(DONE_KEY, '1'); } catch {}
    location.reload();
  }

  // only a pull that starts with everything under the finger scrolled to its top
  const atTop = (t: EventTarget | null) => {
    for (let n = t as Element | null; n; n = n.parentElement) { if (n.scrollTop > 0) return false; if (n === root) return true; }
    return false;
  };
  const start = (e: TouchEvent) => {
    if (state === 'work') return;
    if (e.touches.length !== 1) { if (state === 'pull') close(); state = 'idle'; return; }
    if (!atTop(e.target)) return;
    x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; dy = 0; state = 'watch';
  };
  const move = (e: TouchEvent) => {
    if (state !== 'watch' && state !== 'pull') return;
    dy = e.touches[0].clientY - y0;
    if (state === 'watch') {
      if (Math.abs(dy) < 4 && Math.abs(e.touches[0].clientX - x0) < 4) return;
      if (dy <= Math.abs(e.touches[0].clientX - x0) || !e.cancelable) { state = 'idle'; return; } // a scroll or a sideways swipe
      state = 'pull';
    }
    if (e.cancelable) e.preventDefault();
    const was = el.classList.contains('armed'), now = armed(dy), p = progress(dy);
    say('drag' + (now ? ' armed' : ''), now ? 'Release to reload the server' : 'Keep pulling to reload the server');
    if (now && !was) navigator.vibrate?.(10);
    el.style.height = follow(dy) + 'px';
    text.style.opacity = String(Math.max(0, Math.min(1, (p - 0.3) / 0.3)));
    spokes.forEach((s, i) => { s.style.opacity = String(spoke(i, p)); });
  };
  const end = (e: TouchEvent) => {
    if (state !== 'pull') { if (state === 'watch') state = 'idle'; return; }
    text.style.opacity = '';
    if (e.type === 'touchend' && dy >= ARM) reload(); else close();
  };
  root.addEventListener('touchstart', start, { passive: true });
  root.addEventListener('touchmove', move, { passive: false });
  root.addEventListener('touchend', end);
  root.addEventListener('touchcancel', end);

  try { if (sessionStorage.getItem(DONE_KEY)) { sessionStorage.removeItem(DONE_KEY); done(); } } catch {}
  return () => { gone = true; clearTimeout(timer); }; // the listeners go with the page
}
