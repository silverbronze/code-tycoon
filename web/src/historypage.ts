// #/history: everything that has finished, board tasks and the user's own sessions alike, newest
// first under one heading per day, with the search over every session on top (chatsearch.ts).
// Reached from the "Finished" heading (the desktop's sidebar, the phone's home). On the desktop it
// is a tab beside the sidebar (tablist.ts); on a phone a page with a way back.
import './phone.css';
import './sidebar.css';
import { api, live, type BoardTask, type OpenSession, type PermRequest, type Reply } from './api';
import { h, morph, heldBy, keepBelow, ago, every, skeleton } from './util';
import { isPhone } from './phone';
import { goBack } from './nav';
import { opening, showEl } from './motion';
import { Place } from './place';
import { ChatSearch } from './chatsearch';
import { sideList, type SideRow } from './sidelist';
import { byDay } from './historylist';
import { lineRow } from './listrow';
import { markRead, readAllButton } from './unread';

const PAGE = 100;
const APP = 'Code Tycoon';

export class HistoryPage {
  root: HTMLElement;
  private list = h('div', { class: 'hs-list' });
  private search: ChatSearch;
  private place: Place;
  private tasks: BoardTask[] | null = null;
  private sessions: OpenSession[] = [];
  private replies: Reply[] = [];
  private perms: PermRequest[] = [];
  private rows = new Map<string, SideRow>();
  private shown = PAGE;
  private ready: () => void;
  private soon = 0;
  private off: () => void;
  private stop: () => void;

  constructor(parent: HTMLElement) {
    const phone = isPhone();
    this.search = new ChatSearch({ name: 'history', known: k => this.rows.get(k), onDraw: () => this.place?.back(),
      onToggle: on => { showEl(this.list, !on); if (!on) this.place?.again(); } });
    this.root = h('div', { class: 'phone hist-page' + (phone ? '' : ' desk'), role: 'main' },
      h('header', { class: 'ph-top' },
        phone ? h('a', { class: 'ph-back', href: '#/', title: 'Back', 'aria-label': 'Back', onclick: goBack }, '←') : null,
        h('h1', { class: 'ph-name' }, 'History')),
      h('p', { class: 'hs-intro' }, 'Every finished task and session, newest first. The search finds words in any of them, finished or not.'),
      this.search.bar, this.search.list, this.list);
    this.list.append(skeleton(6));
    document.title = 'History · ' + APP;
    const ready = opening(this.root);
    this.ready = () => { ready(); this.ready = () => {}; };
    parent.appendChild(this.root);
    this.place = new Place('history', this.root, { state: () => ({ shown: this.shown }) });
    this.shown = Math.max(PAGE, Number(this.place.was?.s?.shown) || 0);
    live.subscribe(null, true);
    this.off = live.on(m => {
      if (m.type === 'connected') { this.load(); return; }
      if (m.type === 'board' && this.tasks) {
        const t = m.task as BoardTask, i = this.tasks.findIndex(x => x.id === t.id);
        if (i >= 0) this.tasks[i] = t; else this.tasks.push(t);
        this.draw(); return;
      }
      if (m.type === 'board-removed' && this.tasks) { this.tasks = this.tasks.filter(t => t.id !== m.id); this.draw(); return; }
      if (m.type === 'seen') {
        const ids = new Set(m.tasks as string[]), sids = new Set(m.sids as string[]);
        this.tasks = this.tasks && this.tasks.map(t => ids.has(t.id) ? { ...t, seen: true } : t);
        this.replies = this.replies.map(r => sids.has(r.sid) ? { ...r, seen: true } : r);
        this.draw(); return;
      }
      if (m.type === 'replies' || m.type === 'perms' || m.type === 'session' || m.type === 'indexed') this.later();
    });
    this.stop = every(60e3, () => this.load()); // "5m ago", and what the live messages missed
    this.load();
  }

  private later() { if (!this.soon) this.soon = window.setTimeout(() => { this.soon = 0; this.loadSide(); }, 2000); }
  private async loadSide() {
    const [r, p, s] = await Promise.allSettled([api.replies(), api.perms(), api.projects(false, true)]);
    if (r.status === 'fulfilled') this.replies = r.value.replies;
    if (p.status === 'fulfilled') this.perms = p.value.perms;
    if (s.status === 'fulfilled') this.sessions = s.value.sessions;
  }
  private async load() {
    const side = this.loadSide();
    try { this.tasks = (await api.boardLite()).tasks; } catch { await side; return; }
    await side;
    this.draw();
  }

  private draw() {
    if (!this.tasks) return;
    if (heldBy(this.root, () => this.draw())) return;
    const fin = sideList(this.tasks, this.sessions, this.replies, this.perms).finished;
    this.rows = new Map(fin.map(r => [r.key, r]));
    const unread = fin.filter(r => r.unread);
    const { days, more } = byDay(fin, this.shown);
    keepBelow(this.root, () => morph(this.list,
      unread.length ? h('div', { class: 'ph-fin-all', 'data-key': 'all' }, readAllButton(unread.length, () => this.readAll(unread))) : null,
      ...days.map(d => h('section', { class: 'hs-day', 'data-key': d.key },
        h('h2', { class: 'ph-h' }, d.label, h('span', {}, d.rows.length)),
        h('div', { class: 'ls' }, ...d.rows.map(r => {
          const el = lineRow({ title: r.title, full: r.full, state: [r.cls, r.label], land: r.land, project: r.project, when: ago(r.at), unread: r.unread, href: r.href });
          el.dataset.key = r.key;
          return el;
        })))),
      more ? h('button', { class: 'chip sd-more', 'data-key': 'more', onclick: () => { this.shown += PAGE; this.draw(); } }, `Show older (${more})`) : null,
      fin.length ? null : h('p', { class: 'ph-none ph-quiet', 'data-key': 'none' }, 'Nothing has finished yet.')));
    this.place.back();
    this.ready();
  }

  private readAll(rows: SideRow[]) {
    const of = (p: string) => rows.filter(r => r.key.startsWith(p)).map(r => r.key.slice(2));
    markRead(of('t:'), of('s:'));
  }

  dispose() { clearTimeout(this.soon); this.stop(); this.off(); this.place.dispose(); this.search.dispose(); this.root.remove(); }
}
