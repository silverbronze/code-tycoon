// The desktop's tabs, over the right part of the screen: a row of the sidebar (or a new task) opens
// as one, and the ones open before stay a click away. The address is still what is on screen, so
// Back, a reload and a copied link work as ever; the page of a tab is built when it is shown, and
// what was typed or read in it comes back (drafts.ts, place.ts). Kept per browser tab.
import './tabs.css';
import { h, morph, tail } from './util';
import { onSent } from './sending';
import { docRoute, projectRoute, taskHash } from './routes';
import { settingsButton } from './settings';
import { closeTab, openTab, readTabs, swapTab, nameTab, tabAt, tabKey, type Tab } from './tablist';

const KEPT = 'vz-tabs';
// what the sidebar knows about the page of a tab (tabKey -> its title and state)
export type TabInfo = Map<string, { title: string; need: boolean; works: boolean }>;

const TITLE = 'vz-title';
export const titleTab = (hash: string, title: string) => window.dispatchEvent(new CustomEvent(TITLE, { detail: { hash, title } }));
// a page that ends its own thing (a terminal) closes its tab, and the page goes where closing it would
const SHUT = 'vz-shut';
export const shutTab = (hash: string) => window.dispatchEvent(new CustomEvent(SHUT, { detail: { hash } }));

export class Tabs {
  el = h('nav', { class: 'tabs', 'aria-label': 'Open tabs' });
  private list = h('div', { class: 'tb-list' }); // the open tabs: scrolls when they don't fit
  private tabs: Tab[];
  private info: TabInfo = new Map();
  private at = '';
  private on = false;

  constructor(private host: HTMLElement) {
    let kept: string | null = null;
    try { kept = sessionStorage.getItem(KEPT); } catch { /* blocked: they last until a reload */ }
    this.tabs = readTabs(kept);
    // the strip is the desktop's only bar: the logo and a + (both the home: a new task) before the tabs,
    // Analytics and Settings after them. No Home tab: the logo and the + are the way there (the user, 2026-12-18)
    this.el.append(h('a', { class: 'tb-logo', href: '#/', title: 'Home', 'aria-label': 'Code Tycoon: home' }, h('img', { src: '/logo-light.svg', alt: '' })),
      h('a', { class: 'tb-new', href: '#/', title: 'New task', 'aria-label': 'New task' }, '+'), this.list,
      h('div', { class: 'tb-end' }, h('a', { class: 'tb-link', href: '#/analytics', title: 'Usage, sessions, how the models work, projects and their cities' }, 'Analytics'), settingsButton(false)));
    host.prepend(this.el);
    window.addEventListener(TITLE, e => { const { hash, title } = (e as CustomEvent).detail; this.set(nameTab(this.tabs, hash, title)); });
    window.addEventListener(SHUT, e => { const t = this.tabs[tabAt(this.tabs, (e as CustomEvent).detail.hash)]; if (t) this.close(t); });
    onSent(e => {
      if (!('settled' in e)) return;
      const was = taskHash(e.settled);
      if (e.lost) this.set(closeTab(this.tabs, was, '').tabs); // not sent: the page goes back to the home by itself
      else if (e.task && e.task.id !== e.settled) this.set(swapTab(this.tabs, was, taskHash(e.task.id)));
    });
  }

  // before the page turns, so the slide goes the way of the tabs
  // from: the page on screen before it, kept by a file's tab to go back to when it closes
  open(hash: string, from = '') { this.set(openTab(this.tabs, hash, '', from)); }
  index(hash: string) { return tabAt(this.tabs, hash); }
  show(on: boolean, hash: string) { this.on = on; this.at = hash; this.draw(); if (on) this.list.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
  names(info: TabInfo) { this.info = info; this.draw(); }

  private set(tabs: Tab[]) {
    if (tabs === this.tabs) return;
    this.tabs = tabs; this.keep(); this.draw();
  }
  private keep() { try { sessionStorage.setItem(KEPT, JSON.stringify(this.tabs)); } catch { /* full or blocked */ } }
  private close(t: Tab) {
    const r = closeTab(this.tabs, t.hash, location.hash);
    this.set(r.tabs);
    if (r.go) location.hash = r.go;
  }

  private draw() {
    // always there beside the pages: it holds the logo, Analytics and Settings too
    const on = this.on;
    this.host.classList.toggle('with-tabs', on);
    if (!on) return;
    let named = false;
    const cur = tabKey(this.at);
    morph(this.list, ...this.tabs.map(t => {
      const k = tabKey(t.hash)!, i = this.info.get(k), r = projectRoute(t.hash);
      const title = i?.title || t.title || (k === 'history' ? 'History' : k.startsWith('task:') ? 'Task' : k.startsWith('term:') ? 'Terminal' : k.startsWith('doc:') ? tail(docRoute(t.hash)!.path.replace(/\\/g, '/'), 1) : r?.page === 'chat' ? 'Session' : tail(r!.pid, 1));
      if (title !== t.title) { t.title = title; named = true; }
      return h('div', { class: 'tb' + (i?.need ? ' need' : i?.works ? ' works' : ''), 'data-key': 'tab:' + k, 'aria-current': k === cur ? 'page' : null },
        h('a', { href: t.hash, title: title + (i?.need ? '\nNeeds you' : ''), onauxclick: (e: MouseEvent) => { if (e.button === 1) { e.preventDefault(); this.close(t); } } }, title),
        h('button', { class: 'tb-x', title: 'Close this tab', 'aria-label': 'Close ' + title, onclick: () => this.close(t) }, '×'));
    }));
    if (named) this.keep();
  }
}
