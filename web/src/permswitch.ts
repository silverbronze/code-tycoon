// The permissions mode on every prompt box that starts or continues a Claude Code run: the mode
// menu of Claude Code in VS Code (same names and order; Shift+Tab in the box goes to the next).
// Bypass permissions is the default. New-task boxes remember the last choice per browser.
import './permcard.css';
import { arrow, h } from './util';
import type { PermMode } from './api';
export type { PermMode };
const KEY = 'vz-perm';

const MODES: [PermMode, string, string][] = [
  ['manual', 'Manual', 'Asks before edits and most commands'],
  ['ask', 'Accept edits', 'Edits project files without asking; asks before commands'],
  ['plan', 'Plan', 'Explores and presents a plan before editing'],
  ['auto', 'Auto', 'Runs what it judges lower-risk, blocks the rest, rarely asks'],
  ['full', 'Bypass permissions', 'Runs any command and tool without asking'],
];
const at = (m: PermMode) => Math.max(0, MODES.findIndex(x => x[0] === m));
export const nextPerm = (m: PermMode) => MODES[(at(m) + 1) % MODES.length][0];
// what a mode does, in words
export const permHint = (m: PermMode) => MODES[at(m)][2];
export function permDefault(): PermMode {
  try { const m = localStorage.getItem(KEY); return MODES.find(x => x[0] === m)?.[0] || 'full'; } catch { return 'full'; }
}
export function rememberPerm(m: PermMode) { try { localStorage.setItem(KEY, m); } catch {} }

let closeMenu: (() => void) | null = null;
// is this the button the open menu belongs to? (a redraw may have replaced it: then the one on the same card)
let opener: ((sw: Element | null) => boolean) | null = null;
const cardOf = (el: Element) => el.closest('[data-key]')?.getAttribute('data-key') ?? null;
function openMenu(by: HTMLElement, cur: PermMode, scope: string, pick: (m: PermMode) => void) {
  closeMenu?.();
  const items = MODES.map(([m, l, t]) => h('button', { type: 'button', role: 'menuitemradio', 'aria-checked': String(m === cur), onclick: () => { close(); pick(m); } }, l, h('span', {}, t)) as HTMLButtonElement);
  const el = h('div', { class: 'perm-menu', role: 'menu', 'aria-label': 'Permissions mode', onkeydown: (e: KeyboardEvent) => {
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') { e.stopPropagation(); close(); by.focus(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus(); }
  } }, ...items, scope ? h('p', {}, scope[0].toUpperCase() + scope.slice(1) + '.') : null);
  const card = cardOf(by);
  const mine = (sw: Element | null) => !!sw && (sw === by || (!by.isConnected && cardOf(sw) === card));
  // a press on the menu's own button is left to its click: closing here made that click open it again
  const away = (e: Event) => { const t = e.target as Element; if (!el.contains(t) && !mine(t.closest?.('.perm-sw') ?? null)) close(); };
  const close = () => { el.remove(); removeEventListener('pointerdown', away, true); removeEventListener('resize', close); closeMenu = opener = null; by.setAttribute('aria-expanded', 'false'); };
  closeMenu = close; opener = mine;
  by.setAttribute('aria-expanded', 'true');
  document.body.appendChild(el);
  const r = by.getBoundingClientRect(), b = el.getBoundingClientRect();
  el.style.left = Math.max(8, Math.min(r.left, innerWidth - b.width - 8)) + 'px';
  el.style.top = Math.max(8, r.bottom + 4 + b.height > innerHeight || by.closest('.ch-compose, .tp-bar') && r.top > b.height + 12 ? r.top - b.height - 4 : r.bottom + 4) + 'px';
  addEventListener('pointerdown', away, true); addEventListener('resize', close);
  items[at(cur)].focus();
}

// `onChange` gets the new mode. A `local` switch (a new-task box) repaints itself; a switch
// whose state lives on the server (a task, a reply) repaints on the redraw that follows.
// `box`: the prompt box whose Shift+Tab cycles the modes.
export function permSwitch(mode: PermMode, onChange: (m: PermMode) => void,
  o: { disabled?: boolean; scope?: string; local?: boolean; box?: HTMLElement } = {}) {
  let cur = MODES[at(mode)][0];
  const lbl = h('span', { class: 'perm-lbl' });
  const b = h('button', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', disabled: !!o.disabled,
    onclick: (e: Event) => { e.preventDefault(); if (opener?.(b)) closeMenu?.(); else openMenu(b, cur, o.scope || '', pick); } },
    h('span', { class: 'perm-dot', 'aria-hidden': 'true' }), lbl, arrow('down')) as HTMLButtonElement;
  const paint = () => {
    const m = MODES[at(cur)];
    b.className = 'perm-sw perm-' + cur;
    b.title = m[1] + ': ' + m[2] + (o.scope ? ' (' + o.scope + ')' : '');
    lbl.textContent = m[1];
  };
  const pick = (m: PermMode) => { if (m === cur) return; if (o.local) { cur = m; paint(); } onChange(m); };
  o.box?.addEventListener('keydown', e => { if (e.key === 'Tab' && e.shiftKey) { e.preventDefault(); pick(nextPerm(cur)); } });
  paint();
  return b;
}
