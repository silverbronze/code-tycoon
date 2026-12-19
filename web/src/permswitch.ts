// The permissions mode on every prompt box that starts or continues a Claude Code run: the mode
// menu of Claude Code in VS Code (same names and order; Shift+Tab in the box goes to the next).
// Bypass permissions is the default. New-task boxes remember the last choice per browser.
import './permcard.css';
import './pickicons.css';
import { PERM_ICON } from './pickicons';
import { arrow, h } from './util';
import { showEl } from './motion';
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
export type MenuItem = [id: string, label: string, what: string, off?: boolean];
// cur: the item picked, or every item that is on (a list: each is a check, not one of a kind)
// find: a box over a long list that keeps only the items with its words; sheet: on a phone, from the foot
// side: a small button beside an item (the project picker's bin), foot: a button under the list (its Add)
export type MenuOpts = { find?: string; sheet?: boolean; cls?: string; side?: (id: string, close: () => void) => HTMLElement | null; foot?: (close: () => void) => HTMLElement };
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
export const sheetHere = (by?: Element | null) => typeof matchMedia === 'function' && matchMedia('(pointer: coarse) and (max-width: 600px)').matches && !by?.closest('.ch-compose, .tp-bar');
export function openMenu(by: HTMLElement, list: MenuItem[], cur: string | string[], name: string, scope: string, pick: (m: string) => void, o: MenuOpts = {}) {
  closeMenu?.();
  const sheet = o.sheet ?? sheetHere(by);
  const many = Array.isArray(cur), isOn = (m: string) => many ? cur.includes(m) : m === cur;
  const items = list.map(([m, l, t, off]) => h('button', { type: 'button', role: many ? 'menuitemcheckbox' : 'menuitemradio', disabled: !!off, 'aria-checked': String(isOn(m)), onclick: () => { close(); pick(m); } }, l, t ? h('span', {}, t) : null) as HTMLButtonElement);
  // an item with a button beside it stands in a row with it
  const rows = items.map((x, i) => { const s = o.side?.(list[i][0], () => close()); return s ? h('div', { class: 'pm-row' }, x, s) : x; });
  const shown = () => items.filter((x, i) => !x.disabled && rows[i].style.display !== 'none');
  const find = o.find ? h('input', { type: 'text', class: 'pm-find', placeholder: o.find, 'aria-label': o.find, autocomplete: 'off', spellcheck: 'false',
    oninput: () => { const w = find!.value.trim().toLowerCase(); rows.forEach((x, i) => showEl(x, !w || (list[i][1] + ' ' + list[i][2]).toLowerCase().includes(w), x === items[i] ? 'block' : 'flex')); },
    onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); shown()[0]?.click(); } } }) as HTMLInputElement : null;
  const el = h('div', { class: 'perm-menu' + (sheet ? ' sheet' : '') + (o.cls ? ' ' + o.cls : ''), role: 'menu', 'aria-label': name, onkeydown: (e: KeyboardEvent) => {
    const on = shown(), i = on.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') { e.stopPropagation(); close(); by.focus({ preventScroll: true }); }
    else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && on.length) { e.preventDefault(); on[(i + (e.key === 'ArrowDown' ? 1 : -1) + on.length) % on.length].focus(); }
  } }, find, ...rows, o.foot?.(() => close()) ?? null, scope ? h('p', {}, scope[0].toUpperCase() + scope.slice(1) + '.') : null);
  const card = cardOf(by);
  const mine = (sw: Element | null) => !!sw && (sw === by || (!by.isConnected && cardOf(sw) === card));
  // a press on the menu's own button is left to its click: closing here made that click open it again
  const away = (e: Event) => { const t = e.target as Element; if (!el.contains(t) && !mine(t.closest?.('[aria-haspopup="menu"]') ?? null)) close(); };
  const close = () => { el.remove(); removeEventListener('pointerdown', away, true); removeEventListener('resize', close); closeMenu = opener = null; by.setAttribute('aria-expanded', 'false'); };
  closeMenu = close; opener = mine;
  by.setAttribute('aria-expanded', 'true');
  document.body.appendChild(el);
  const words = !sheet && keepsWords(el, close);
  if (sheet) { addEventListener('pointerdown', away, true); addEventListener('resize', close); items[Math.max(0, list.findIndex(x => isOn(x[0])))]?.focus({ preventScroll: true }); return; } // not the find box: a phone's keyboard would cover the sheet
  const r = by.getBoundingClientRect(), b = el.getBoundingClientRect();
  el.style.left = Math.max(8, Math.min(r.left, innerWidth - b.width - 8)) + 'px';
  el.style.top = Math.max(8, r.bottom + 4 + b.height > innerHeight || by.closest('.ch-compose, .tp-bar') && r.top > b.height + 12 ? r.top - b.height - 4 : r.bottom + 4) + 'px';
  addEventListener('pointerdown', away, true); addEventListener('resize', close);
  if (!words) (find || items[Math.max(0, list.findIndex(x => isOn(x[0])))])?.focus({ preventScroll: true });
}
// is a menu of this button open? (a second press closes it)
export const menuOf = (b: Element) => !!opener?.(b);
export const shutMenu = () => closeMenu?.();

const icoOf = (svg: string) => { const s = h('span', { class: 'pk-ico', 'aria-hidden': 'true' }); s.innerHTML = svg; return s; };

// the same button and menu for another short choice in a message box (nextmode.ts)
export function menuButton(list: MenuItem[], cur: string, o: { label: string; disabled?: boolean; pick: (id: string) => void; icon?: (id: string) => string }) {
  const m = list.find(x => x[0] === cur) || list[0];
  const b = h('button', { type: 'button', class: 'perm-sw', 'aria-haspopup': 'menu', 'aria-expanded': 'false', disabled: !!o.disabled, title: `${o.label}: ${m[1]}. ${m[2]}`,
    onclick: (e: Event) => { e.preventDefault(); if (opener?.(b)) closeMenu?.(); else openMenu(b, list, m[0], o.label, '', id => { if (id !== m[0]) o.pick(id); }); } },
    o.icon ? icoOf(o.icon(m[0])) : null, h('span', { class: 'perm-lbl' }, m[1]), arrow('down')) as HTMLButtonElement;
  b.setAttribute('aria-label', o.label + ': ' + m[1]);
  return b;
}

// `onChange` gets the new mode. A `local` switch (a new-task box) repaints itself; a switch
// whose state lives on the server (a task, a reply) repaints on the redraw that follows.
// `box`: the prompt box whose Shift+Tab cycles the modes.
export function permSwitch(mode: PermMode, onChange: (m: PermMode) => void,
  o: { disabled?: boolean; scope?: string; local?: boolean; box?: HTMLElement } = {}) {
  let cur = MODES[at(mode)][0];
  const lbl = h('span', { class: 'perm-lbl' }), ico = h('span', { class: 'pk-ico', 'aria-hidden': 'true' });
  const b = h('button', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', disabled: !!o.disabled,
    onclick: (e: Event) => { e.preventDefault(); if (opener?.(b)) closeMenu?.(); else openMenu(b, MODES, cur, 'Permissions mode', o.scope || '', m => pick(m as PermMode)); } },
    h('span', { class: 'perm-dot', 'aria-hidden': 'true' }), ico, lbl, arrow('down')) as HTMLButtonElement;
  const paint = () => {
    const m = MODES[at(cur)];
    b.className = 'perm-sw perm-' + cur;
    b.title = m[1] + ': ' + m[2] + (o.scope ? ' (' + o.scope + ')' : '');
    lbl.textContent = m[1];
    ico.innerHTML = PERM_ICON[cur] || '';
    b.setAttribute('aria-label', 'Permissions: ' + m[1]);
  };
  const pick = (m: PermMode) => { if (m === cur) return; if (o.local) { cur = m; paint(); } onChange(m); };
  o.box?.addEventListener('keydown', e => { if (e.key === 'Tab' && e.shiftKey) { e.preventDefault(); pick(nextPerm(cur)); } });
  paint();
  return b;
}
