// A phone's keyboard, owned in one place for the whole app (main.ts calls watchKeyboard once).
//
// iOS Safari keeps the page as tall as before when its keyboard opens (it ignores the viewport tag's
// interactive-widget) and pans the layout under it, so only the visual viewport says what shows.
// Every page used to size itself to it (fitKeyboard, per page): a page changed with the keyboard up
// took its fit with it, the next page stood where iOS had panned the old one, and its taps landed
// beside its buttons (the iPhone "froze", four reports, 2026-12-21). Now <html> carries what shows:
//   html.kb-open     while a keyboard is up
//   --vvh, --vvtop   the visible height and where it starts; #app is placed on them (styles.css),
//                    so whatever page is in it fits, whenever it was made
//   --vh             1% of that height, for sizes that must shrink with the keyboard (`calc(N * var(--vh))`)
// and when the keyboard goes down the page panned by iOS comes back to the top, once.
// Chrome on Android resizes the whole page with the keyboard (interactive-widget), so "up" compares the
// visible height with the tallest one seen, not with innerHeight.
// iOS 26 floats its key / card / location strip and a hide-keyboard button over the page above the
// keyboard, and the visible height leaves them in: on iOS (`html.ios`) the open foot box stands above
// them (taskpage.css). The user agent is the only way to tell (an iPad says Macintosh).
import { scrollerOf } from './motion';
import { onWake } from './wake';

export const isIOS = (ua: string, touchPoints = 0) => /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);

const UP = 150; // a keyboard, not an address bar or a toolbar coming and going

// One reading of the viewport and what the app does with it. Pure, for the tests.
// typing: something has the caret (a keyboard never shows without it); left out = not known
export type Seen = { inner: number; wide: number; h: number; top: number; scale: number; scrolled: number; typing?: boolean };
// down: it has just gone, and the caret stayed in the words (iOS and Android both do that)
export type Fit = { up: boolean; vvh: number | null; top: number; toTop: boolean; down: boolean };
export const KB_DOWN = 'vz-kb-down'; // on window: foot.ts folds its box on it
export class Keyboard {
  private tall = 0;
  private wide = -1;
  private was = false;
  read(s: Seen): Fit {
    const turned = s.wide !== this.wide;
    if (turned) { this.wide = s.wide; this.tall = 0; } // turned: start again
    this.tall = Math.max(this.tall, s.inner, s.h);
    const up = s.typing !== false && this.tall - s.h > UP;
    // pinched in, the visible part is small for another reason: the page keeps its size
    const fit = up && Math.abs(s.scale - 1) < 0.01;
    // iOS can leave the page panned once the keyboard is down, its header and Back out of sight. Only
    // then: Safari's toolbar shrinking and growing while the reader scrolls fires the same events, and
    // sending the page to the top on each one made it jump under the finger (2026-12-21)
    const toTop = this.was && !up && s.scrolled > 0;
    const down = this.was && !up && !turned && s.typing !== false;
    this.was = up;
    return { up, down, vvh: fit ? Math.round(s.h) : null, top: fit ? Math.round(s.top) : 0, toTop };
  }
}

// How far a page scrolls so that what is typed in (top..bottom) stands in what shows of it (from..to).
// Taller than that: only until it fills it, never back and forth between its two ends. Pure.
export function nudge(top: number, bottom: number, from: number, to: number) {
  const tall = bottom - top > to - from;
  if (bottom > to) return tall && top <= from ? 0 : tall ? Math.min(bottom - to, top - from) : bottom - to;
  if (top < from) return tall ? Math.max(top - from, bottom - to) : top - from;
  return 0;
}
const STRIP = 60; // iOS's floating strip over the keyboard (above; phone.css leaves the page the same room at its end)

// The box with the caret, its Go! included, into what the keyboard leaves of the page. The app gets shorter
// under a page that keeps its scroll, so a box low on the screen (a card's answer on the home) went under the
// keyboard, and only the question over it showed (the user, 2026-12-26). The foot box of a task's or a
// session's page is not in what scrolls: it has its own rules (taskpage.css).
export function showCaret() {
  const a = document.activeElement as HTMLElement | null, html = document.documentElement;
  if (!html.classList.contains('kb-open') || !a?.parentElement || !a.closest('#app') || !typing() || a.closest('.tp-bar')) return;
  const sc = scrollerOf(a.parentElement);
  if (!sc.closest('#app')) return;
  const box = (a.closest('.bd-next') || a).getBoundingClientRect(), view = sc.getBoundingClientRect(), app = document.getElementById('app')!.getBoundingClientRect();
  const head = sc.querySelector('.ph-top')?.getBoundingClientRect().bottom ?? 0;
  const by = nudge(box.top, box.bottom, Math.max(view.top, head) + 6, Math.min(view.bottom, app.bottom - (html.classList.contains('ios') ? STRIP : 0)) - 6);
  if (by) sc.scrollTop += by;
}

let unfit = () => {}; // drops the fit at once (letGo)
const typing = () => {
  const a = document.activeElement as HTMLElement | null;
  return !!a && a !== document.body && (a.isContentEditable || a.matches('input:not([type=button], [type=submit], [type=checkbox], [type=radio]), textarea, select'));
};
export function watchKeyboard() {
  const vv = window.visualViewport;
  if (!vv || !matchMedia('(pointer: coarse)').matches) return;
  const html = document.documentElement;
  html.classList.toggle('ios', isIOS(navigator.userAgent, navigator.maxTouchPoints));
  const kb = new Keyboard();
  let shows: number | null = null; // the height the page was last fitted to
  const clear = () => { for (const k of ['--vvh', '--vvtop', '--vh']) html.style.removeProperty(k); };
  unfit = () => { html.classList.remove('kb-open'); clear(); };
  const fit = () => {
    const f = kb.read({ inner: innerHeight, wide: innerWidth, h: vv.height, top: vv.offsetTop, scale: vv.scale, scrolled: scrollY || document.scrollingElement?.scrollTop || 0, typing: typing() });
    html.classList.toggle('kb-open', f.up);
    if (f.vvh == null) clear();
    else {
      html.style.setProperty('--vvh', f.vvh + 'px');
      html.style.setProperty('--vvtop', f.top + 'px');
      html.style.setProperty('--vh', f.vvh / 100 + 'px');
    }
    if (f.toTop) scrollTo(0, 0);
    // only when the room changed: with the keyboard up the reader may scroll away from the box to read
    const room = f.up ? f.vvh : null;
    if (room !== shows) { shows = room; if (room != null) showCaret(); }
    if (f.down) dispatchEvent(new Event(KB_DOWN));
  };
  vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit); addEventListener('resize', fit); fit();
  // a longer answer pushes Go! down as it grows
  addEventListener('input', showCaret);
  // the caret leaving takes the keyboard with it, and the resize that tells may come late or never
  addEventListener('focusout', () => setTimeout(fit, 0), true);
  // back from another tab: the keyboard went down while the page was frozen, and no resize came
  // (kb-open stuck with the whole height showing, phone-taps.log 2026-12-22)
  onWake(() => setTimeout(fit, 0)); // after deadtap.ts has logged the state it woke in
}

// Before a page goes: whatever has the caret lets go of it, so the keyboard closes first (main.ts).
// The next page is made at the app's full height: iOS lowers the keyboard only after the page has
// changed, and a page made in the short app put its place back in it and stood scrolled under its
// header once the app grew (the gate's task-kb-back). A box that takes the caret on the next page
// brings the keyboard, and the fit, back with the next viewport event.
export function letGo(a: Element | null) {
  if (a && a !== document.body && typeof (a as HTMLElement).blur === 'function') (a as HTMLElement).blur();
  unfit();
}
