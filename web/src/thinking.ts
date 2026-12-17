// "Still working" indicator for prompts you sent: a tiny animated city glyph and a word that
// changes every few seconds ("Laying bricks...", "Surveying..."), like Claude's own spinner words.
// Used only where a prompt waits for its answer: the session page after Send, a board task while
// it is found a project / runs, a reply follow-up, the phone's Add task.
//
// All CSS (styles.css, .th-*), no timers: the five words sit stacked in one grid cell and take
// turns through animation delays. Panels redraw through morph(), which replaces a keyed card
// whole when anything in it changes (a running task changes on every tool call), so every
// animation is pinned to the page clock (startTime = 0): a fresh copy carries on exactly where
// the old one was instead of restarting at the first word.
// No DOM or CSS at import: the picking is tested in node.

export const SLOTS = 5; // the keyframes in styles.css (.th-slot) are written for five
export const STEP_S = 2.4;

// icons: 16×16, stroked in currentColor; the class names drive the CSS animations
const ICONS = {
  crane: '<path d="M4 15V2.5M2.5 15h4M4 3h10M4 6l3-3"/><g class="th-swing"><path d="M12 3v5"/><rect x="10.5" y="8" width="3" height="2.5" rx=".4"/></g>',
  bricks: '<g class="th-stack"><rect x="2" y="11" width="12" height="3" rx=".5"/><rect x="3.5" y="7" width="9" height="3" rx=".5"/><rect x="5" y="3" width="6" height="3" rx=".5"/></g>',
  gear: '<g class="th-spin"><circle cx="8" cy="8" r="2.6"/><path d="M8 1.5v2.4M8 12.1v2.4M1.5 8h2.4M12.1 8h2.4M3.4 3.4l1.7 1.7M10.9 10.9l1.7 1.7M3.4 12.6l1.7-1.7M10.9 5.1l1.7-1.7"/></g>',
  plan: '<path class="th-draw" pathLength="1" d="M2 14V7.5L8 2.5l6 5V14zM6.5 14v-3.5h3V14"/>',
  lights: '<rect x="5" y="1.5" width="6" height="13" rx="2"/><g class="th-lamps"><circle cx="8" cy="4.5" r="1.2"/><circle cx="8" cy="8" r="1.2"/><circle cx="8" cy="11.5" r="1.2"/></g>',
  road: '<path d="M3 1v14M13 1v14"/><path class="th-road" d="M8 -2v20" stroke-dasharray="2.2 2.2"/>',
  scan: '<path d="M1.5 14.5h13" opacity=".5"/><g class="th-scan"><circle cx="7" cy="6.5" r="3.5"/><path d="M9.6 9.1l3 3"/></g>',
  tower: '<path d="M4 15V2h8v13M2.5 15h11"/><g class="th-win"><rect x="5.6" y="4" width="1.6" height="1.6"/><rect x="8.8" y="4" width="1.6" height="1.6"/><rect x="5.6" y="7.5" width="1.6" height="1.6"/><rect x="8.8" y="7.5" width="1.6" height="1.6"/><rect x="5.6" y="11" width="1.6" height="1.6"/><rect x="8.8" y="11" width="1.6" height="1.6"/></g>',
} as const;
export type Icon = keyof typeof ICONS;

// each word goes with the glyph that acts it out
export const WORDS: [Icon, string][] = [
  ['crane', 'Hoisting'], ['crane', 'Lifting beams'],
  ['bricks', 'Laying bricks'], ['bricks', 'Stacking floors'],
  ['gear', 'Tinkering'], ['gear', 'Tightening bolts'],
  ['plan', 'Sketching'], ['plan', 'Drafting blueprints'],
  ['lights', 'Routing'], ['lights', 'Directing traffic'],
  ['road', 'Paving'], ['road', 'Laying roads'],
  ['scan', 'Surveying'], ['scan', 'Inspecting'],
  ['tower', 'Raising towers'], ['tower', 'Lighting windows'],
];

function hash(s: string) {
  let x = 2166136261;
  for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 16777619); }
  return x >>> 0;
}

// Five words, each with a different glyph, the same ones for the same seed (a task id, a
// session id): an unchanged card keeps an identical outerHTML, so morph() leaves it alone.
export function pick(seed: string): [Icon, string][] {
  let x = hash(seed) || 1;
  const rnd = () => { x ^= x << 13; x >>>= 0; x ^= x >> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
  const out: [Icon, string][] = [], used = new Set<Icon>();
  const pool = WORDS.slice();
  while (out.length < SLOTS && pool.length) {
    const [w] = pool.splice(Math.floor(rnd() * pool.length), 1);
    if (used.has(w[0])) continue;
    used.add(w[0]); out.push(w);
  }
  return out;
}

const NS = 'http://www.w3.org/2000/svg';
const attr = (el: Element, a: Record<string, string>) => { for (const k in a) el.setAttribute(k, a[k]); return el; };

// <span class="th"> with the rotating glyph + word + three dots, as wide as the longest of its words
export function thinking(seed: string, title = 'Working on it'): HTMLElement {
  const root = document.createElement('span');
  attr(root, { class: 'th', role: 'status', title, 'aria-label': title });
  const deck = document.createElement('span');
  deck.className = 'th-deck';
  pick(seed).forEach(([icon, word], i) => {
    const slot = document.createElement('span');
    attr(slot, { class: 'th-slot', style: `--i:${i}`, 'aria-hidden': 'true' });
    const svg = attr(document.createElementNS(NS, 'svg'), { class: 'th-ico', viewBox: '0 0 16 16', width: '14', height: '14' });
    svg.innerHTML = ICONS[icon];
    const dots = document.createElement('span');
    dots.className = 'th-dots';
    dots.innerHTML = '<i>.</i><i>.</i><i>.</i>';
    slot.append(svg, document.createTextNode(word), dots);
    deck.appendChild(slot);
  });
  root.append(deck);
  // once the caller has put it on the page: same phase as every other copy (see the top)
  queueMicrotask(() => sync(root));
  return root;
}

function sync(el: Element) {
  if (!el.isConnected || typeof el.getAnimations !== 'function') return;
  for (const a of el.getAnimations({ subtree: true })) a.startTime = 0;
}
