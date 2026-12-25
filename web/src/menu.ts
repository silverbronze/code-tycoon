// The menu every button of the app opens: a list under (or over) it, on a phone a sheet from the foot.
import './menu.css';
import { h, skeleton } from './util';
import { showEl, swap } from './motion';

let closeMenu: (() => void) | null = null;
// is this the button the open menu belongs to? (a redraw may have replaced it: then the one on the same card)
let opener: ((sw: Element | null) => boolean) | null = null;
const cardOf = (el: Element) => el.closest('[data-key]')?.getAttribute('data-key') ?? null;
export type MenuItem = [id: string, label: string, what: string, off?: boolean];
// cur: the item picked, or every item that is on (a list: each is a check, not one of a kind)
// find: a box over a long list that keeps only the items with its words; sheet: on a phone, from the foot
// side: a small button beside an item (the project picker's bin), foot: a button under the list (its Add)
// wait: the list is still on its way: what is being loaded, said to a screen reader over the placeholder lines
export type MenuOpts = { wait?: string; find?: string; sheet?: boolean; cls?: string; side?: (id: string, close: () => void) => HTMLElement | null; foot?: (close: () => void) => HTMLElement };
// a phone: every menu of a new-task box is a sheet from the foot, the same for each of them; a box at
// a page's foot (a task's, a session's) keeps its menus rising out of their button
// A menu opened on a touch screen while the words of a prompt box have focus leaves the caret
// there: a menu that took focus dropped the phone's keyboard, the page jumped under the menu,
// and on closing the foot box folded and the page jumped again (the user, 2026-12-19). Presses in
// the menu then keep the focus too, and Escape (which goes to the words, not the menu) still
// closes it, the caret left where it was. Returns whether it does (the menu must not focus an item).
export function keepsWords(menu: HTMLElement, close?: () => void) {
  const touch = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  if (!touch || !document.activeElement?.closest('[data-prompt]')) return false;
  menu.addEventListener('mousedown', e => { if (!(e.target as Element).closest('input, textarea, [contenteditable]')) e.preventDefault(); });
  const esc = (e: KeyboardEvent) => {
    if (!menu.isConnected) return removeEventListener('keydown', esc, true);
    if (e.key !== 'Escape' || menu.contains(e.target as Node)) return;
    e.preventDefault(); e.stopPropagation(); removeEventListener('keydown', esc, true); close?.();
  };
  if (close) addEventListener('keydown', esc, true);
  return true;
}
// The part of the page that shows, in the coordinates `position: fixed` uses: on a phone with its
// keyboard up that is the visual viewport, often scrolled down the page and far shorter than
// innerHeight (a menu placed against innerHeight opened under the address bar; the user, 2026-12-19)
export type Seen = { top: number; left: number; width: number; height: number };
export function seen(): Seen {
  const v = typeof visualViewport !== 'undefined' ? visualViewport : null;
  return v ? { top: v.offsetTop, left: v.offsetLeft, width: v.width, height: v.height } : { top: 0, left: 0, width: innerWidth, height: innerHeight };
}
// Where a menu of height b.height goes beside its button r: under it, or over it when `up` (a box at a
// page's foot) or when only there it fits; always inside what shows, cut to a scrolling height if
// neither side holds it whole (max = that height, 0 = no cut)
export function menuPlace(r: { top: number; bottom: number; left: number }, b: { width: number; height: number }, up: boolean, s: Seen) {
  const top = s.top + 8, bottom = s.top + s.height - 8;
  const above = r.top - 4 - top, below = bottom - r.bottom - 4;
  const goUp = up ? b.height <= above || above >= below : b.height > below && above > below;
  const room = Math.max(80, goUp ? above : below), h = Math.min(b.height, room);
  const left = Math.max(s.left + 8, Math.min(r.left, s.left + s.width - b.width - 8));
  return { left, top: Math.max(top, goUp ? r.top - 4 - h : r.bottom + 4), max: b.height > room ? Math.floor(room) : 0 };
}
export const sheetHere =(by?: Element | null) => typeof matchMedia === 'function' && matchMedia('(pointer: coarse) and (max-width: 600px)').matches && !by?.closest('.ch-compose, .tp-bar, .at-foot');
// Returns fill(): the list that arrived while the menu is open (nothing once it is shut).
export function openMenu(by: HTMLElement, list: MenuItem[], cur: string | string[], name: string, scope: string, pick: (m: string) => void, o: MenuOpts = {}) {
  closeMenu?.();
  const sheet = o.sheet ?? sheetHere(by);
  const many = Array.isArray(cur), isOn = (m: string) => Array.isArray(cur) ? cur.includes(m) : m === cur;
  const itemsOf = () => list.map(([m, l, t, off]) => h('button', { type: 'button', role: many ? 'menuitemcheckbox' : 'menuitemradio', disabled: !!off, 'aria-checked': String(isOn(m)), onclick: () => { close(); pick(m); } }, l, t ? h('span', {}, t) : null) as HTMLButtonElement);
  // an item with a button beside it stands in a row with it
  const rowsOf = () => items.map((x, i) => { const s = o.side?.(list[i][0], () => close()); return s ? h('div', { class: 'pm-row' }, x, s) : x; });
  let items = itemsOf(), rows: HTMLElement[] = rowsOf();
  const shown = () => items.filter((x, i) => !x.disabled && rows[i].style.display !== 'none');
  const sift = () => { const w = find?.value.trim().toLowerCase(); rows.forEach((x, i) => showEl(x, !w || (list[i][1] + ' ' + list[i][2]).toLowerCase().includes(w), x === items[i] ? 'block' : 'flex')); };
  const findBox = (label: string) => h('input', { type: 'text', class: 'pm-find', placeholder: label, 'aria-label': label, autocomplete: 'off', spellcheck: 'false',
    oninput: sift,
    onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); shown()[0]?.click(); } } }) as HTMLInputElement;
  let find = o.find ? findBox(o.find) : null, wait = o.wait ? skeleton(4, o.wait) : null;
  const el = h('div', { class: 'perm-menu' + (sheet ? ' sheet' : '') + (o.cls ? ' ' + o.cls : ''), role: 'menu', 'aria-label': name, onkeydown: (e: KeyboardEvent) => {
    const on = shown(), i = on.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') { e.stopPropagation(); close(); by.focus({ preventScroll: true }); }
    else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && on.length) { e.preventDefault(); on[(i + (e.key === 'ArrowDown' ? 1 : -1) + on.length) % on.length].focus(); }
  } }, find, ...rows, wait, o.foot?.(() => close()) ?? null, scope ? h('p', {}, scope[0].toUpperCase() + scope.slice(1) + '.') : null);
  const card = cardOf(by);
  const mine = (sw: Element | null) => !!sw && (sw === by || (!by.isConnected && cardOf(sw) === card));
  // a press on the menu's own button is left to its click: closing here made that click open it again
  const away = (e: Event) => { const t = e.target as Element; if (!el.contains(t) && !mine(t.closest?.('[aria-haspopup="menu"]') ?? null)) close(); };
  const close = () => { el.remove(); removeEventListener('pointerdown', away, true); removeEventListener('resize', close); closeMenu = opener = null; by.setAttribute('aria-expanded', 'false'); };
  closeMenu = close; opener = mine;
  by.setAttribute('aria-expanded', 'true');
  document.body.appendChild(el);
  const words = !sheet && keepsWords(el, close);
  let r = by.getBoundingClientRect(); // where the button stands, or stood before a redraw replaced it
  const place = () => {
    if (by.isConnected) r = by.getBoundingClientRect();
    el.style.maxHeight = '';
    const at = menuPlace(r, el.getBoundingClientRect(), !!by.closest('.ch-compose, .tp-bar, .at-foot'), seen());
    el.style.left = at.left + 'px'; el.style.top = at.top + 'px';
    if (at.max) { el.style.maxHeight = at.max + 'px'; el.style.overflowY = 'auto'; el.style.overscrollBehavior = 'contain'; }
  };
  const fill = (next: MenuItem[], now: string | string[], label?: string) => {
    if (closeMenu !== close) return;
    const on = list[items.indexOf(document.activeElement as HTMLButtonElement)]?.[0];
    swap(el, () => {
      const old = rows, end = wait || old[old.length - 1]?.nextSibling || null;
      list = next; cur = now; items = itemsOf(); rows = rowsOf();
      for (const x of rows) el.insertBefore(x, end);
      for (const x of old) x.remove();
      wait?.remove(); wait = null;
      if (label && !find) el.insertBefore(find = findBox(label), rows[0] || null);
      if (find?.value) sift();
      if (!sheet) place();
    });
    // the keyboard goes on from the item it was on
    if (on != null) items[Math.max(0, list.findIndex(x => x[0] === on))]?.focus({ preventScroll: true });
  };
  if (sheet) { addEventListener('pointerdown', away, true); addEventListener('resize', close); items[Math.max(0, list.findIndex(x => isOn(x[0])))]?.focus({ preventScroll: true }); return fill; } // not the find box: a phone's keyboard would cover the sheet
  place();
  addEventListener('pointerdown', away, true); addEventListener('resize', close);
  if (!words) (find || items[Math.max(0, list.findIndex(x => isOn(x[0])))])?.focus({ preventScroll: true });
  return fill;
}
// is a menu of this button open? (a second press closes it)
export const menuOf = (b: Element) => !!opener?.(b);
export const shutMenu = () => closeMenu?.();
