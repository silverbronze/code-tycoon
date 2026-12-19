// The desktop's left sidebar: every board task and every session of the user's own, each once
// (sidelist.ts says where). What needs the user stands on top, in a box of its own that stays there
// while the list under it scrolls; then what works, then what has finished, the newest on top.
// It stands beside the pages (main.ts), not in them, so it keeps its place and its scroll while they
// change. A click opens a tab on the right (tabs.ts). A phone never makes one: its home lists what runs.
// It loads the light list (no runs, no conversations) once and then follows the live messages.
import './board.css';
import './sidebar.css';
import { api, live, type BoardTask, type OpenSession, type PermRequest, type Reply } from './api';
import { arrow, h, morph, heldBy, keepBelow, ago, every, skeleton } from './util';
import { withPending, onSent } from './sending';
import { foldOf, sideList, threads, type SideRow } from './sidelist';
import type { Nested } from './nest';
import { tabKey } from './tablist';
import { chatHash } from './phonelist';
import { historyHash, taskHash } from './routes';
import { allUnsent, onDrafts, rowDraft } from './unsent';
import { draftNote } from './listrow';
import type { TabInfo } from './tabs';
import { notify } from './notify';
import { Place } from './place';
import { ChatSearch } from './chatsearch';
import { showEl } from './motion';
import { statePill } from './landmark';
import { looking, markRead, readAllButton, unreadDot } from './unread';

const PAGE = 100; // finished rows at first, and how many "Show older" adds

// past the sidebar with the keyboard; not a link: the address is the page (routes.ts)
const toPage = () => { const el = document.querySelector<HTMLElement>('[role="main"]'); if (el) { el.tabIndex = -1; el.focus({ preventScroll: true }); } };

export class TaskSidebar {
  private needEl = h('section', { class: 'sd-need', 'aria-label': 'Needs you' });
  private list = h('div', { class: 'sd-list' });
  private rows = new Map<string, SideRow>(); // as last drawn: the search shows the same states
  // while it is on, what it finds stands in place of the lists
  private search = new ChatSearch({ name: 'side', known: k => this.rows.get(k), current: () => this.hash, onDraw: () => this.name(),
    onToggle: on => { showEl(this.needEl, !on); showEl(this.list, !on); if (!on) this.place.again(); } });
  el = h('nav', { class: 'side', 'aria-label': 'Tasks and sessions' },
    h('button', { class: 'skip', type: 'button', onclick: toPage }, 'Skip to the page'),
    h('div', { class: 'sd-head' }, h('b', {}, 'Tasks'),
      h('a', { class: 'chip ghost sd-new', href: '#/', title: 'Write a new task' }, h('span', { class: 'sd-plus', 'aria-hidden': 'true' }, '+'), 'New task')),
    this.search.bar, this.search.list, this.needEl, this.list);
  private tasks: BoardTask[] | null = null;
  private sessions: OpenSession[] = [];
  private replies: Reply[] = [];
  private perms: PermRequest[] = [];
  private pending = new Map<string, BoardTask>(); // sent, not confirmed by the server yet
  private shown = PAGE;
  private picked = new Map<string, boolean>(); // threads the user opened or folded (root key -> open)
  private current: string | null = null; // tabKey of the page on screen
  private hash = '';
  private info: TabInfo = new Map();
  private needed: Set<string> | null = null; // what needed the user at the last draw
  private soon = new Map<string, number>();
  private read = new Map<string, number>(); // marked from here (row key -> its time), whatever a load already under way says
  // a new browser tab has a sidebar of its own: it starts where this one stands
  private place: Place;

  // host: the element the pages are put in. onRows: what it knows about each page, for the tabs
  constructor(private host: HTMLElement, private onRows: (info: TabInfo) => void) {
    host.prepend(this.el);
    notify.side = true;
    this.list.append(skeleton(6));
    this.place = new Place('side', this.list, { shared: true, state: () => ({ shown: this.shown, picked: [...this.picked] }) });
    this.shown = Math.max(PAGE, Number(this.place.was?.s?.shown) || 0);
    const was = this.place.was?.s?.picked;
    if (Array.isArray(was)) for (const [k, v] of was) if (typeof k === 'string') this.picked.set(k, !!v);
    onDrafts(() => this.draw()); // a draft came or went, here or in another tab (unsent.ts)
    live.on(m => {
      if (m.type === 'connected') { this.read.clear(); this.load(); }
      if (m.type === 'seen') { // on another screen, or here
        const ids = new Set(m.tasks as string[]), sids = new Set(m.sids as string[]);
        this.tasks = this.tasks && this.tasks.map(t => ids.has(t.id) ? { ...t, seen: true } : t);
        this.replies = this.replies.map(r => sids.has(r.sid) ? { ...r, seen: true } : r);
        this.draw();
      }
      if (m.type === 'board') { this.read.delete('t:' + (m.task as BoardTask).id); this.put(m.task as BoardTask); this.draw(); }
      if (m.type === 'board-removed' && this.tasks) { this.tasks = this.tasks.filter(t => t.id !== m.id); this.draw(); }
      if (m.type === 'replies') this.later('replies', 300, () => this.loadReplies());
      if (m.type === 'perms') this.later('perms', 100, () => this.loadPerms());
      // busy sessions send one every few seconds
      if (m.type === 'session' || m.type === 'indexed') this.later('sessions', 2000, () => this.loadSessions());
    });
    // a prompt shows here the moment it is sent, as in the page's own list
    onSent(e => {
      if ('sent' in e) { this.pending.set(e.sent.id, e.sent); this.list.scrollTop = 0; }
      else { this.pending.delete(e.settled); if (e.task) this.put(e.task); }
      this.draw();
    });
    addEventListener('keydown', e => {
      if (e.key.toLowerCase() !== 'k' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || !this.host.classList.contains('with-side')) return;
      e.preventDefault(); this.search.input.focus(); this.search.input.select();
    });
    // what finished on the open page while nobody looked is read once the user is back
    const back = () => { if (looking()) this.draw(); };
    addEventListener('focus', back); document.addEventListener('visibilitychange', back);
    // "5m ago", and what the live messages missed
    every(60e3, () => { this.loadReplies(); this.loadPerms(); this.loadSessions(); this.draw(); });
    this.load();
  }

  // which pages have it: the home, a project's page, a task's and a session's; the city, the maps and Analytics use the whole width
  // hash: the address of the page on screen
  show(on: boolean, hash: string) {
    const back = on && !this.host.classList.contains('with-side');
    this.host.classList.toggle('with-side', on);
    if (back && !this.list.scrollTop) this.place.again(); // hidden, a box forgets its scroll
    const current = tabKey(hash);
    this.hash = hash;
    if (this.current !== current) { this.current = current; this.draw(); this.search.draw(); }
  }

  private put(t: BoardTask) {
    if (!this.tasks) return; // the load under way brings it
    const i = this.tasks.findIndex(x => x.id === t.id);
    if (i >= 0) { if (t.updated >= this.tasks[i].updated) this.tasks[i] = t; } else this.tasks.push(t);
  }
  private later(what: string, ms: number, run: () => void) {
    if (!this.soon.has(what)) this.soon.set(what, window.setTimeout(() => { this.soon.delete(what); run(); }, ms));
  }
  private async load() {
    this.loadReplies(); this.loadPerms(); this.loadSessions();
    try { this.tasks = (await api.boardLite()).tasks; } catch { return; }
    this.draw();
  }
  private async loadReplies() { try { this.replies = (await api.replies()).replies; } catch { return; } this.draw(); }
  private async loadPerms() { try { this.perms = (await api.perms()).perms; } catch { return; } this.draw(); }
  private async loadSessions() { try { this.sessions = (await api.projects(false, true)).sessions; } catch { return; } this.draw(); }

  private draw() {
    if (!this.tasks && !this.pending.size) return;
    if (heldBy(this.el, () => this.draw())) return;
    const l = sideList(withPending(this.tasks || [], this.pending.values()), this.sessions, this.replies, this.perms);
    for (const r of l.finished) if (this.read.get(r.key) === r.at) r.unread = false;
    // the page on screen is read
    if (looking()) this.markRows(l.finished.filter(r => r.unread && r.href && tabKey(r.href) === this.current));
    const unread = l.finished.filter(r => r.unread).length;
    // whole threads only: one never ends at "Show older"
    const th = threads(l), fin: Nested<SideRow>[][] = [];
    let count = 0;
    for (const t of th.finished) { if (count >= this.shown) break; fin.push(t); count += t.length; }
    const more = th.finished.reduce((n, t) => n + t.length, 0) - count;
    morph(this.needEl, l.needs.length ? [this.head('Needs you', l.needs.length), h('div', { class: 'sd-needs', 'data-key': 'needs' }, ...l.needs.map(r => this.row(r, true)))] : null);
    // words left unsent in a session's or a task's box: back to each in one press; not the page on screen
    const drafts = allUnsent().filter(u => u.href && tabKey(u.href) !== this.current);
    keepBelow(this.list, () => morph(this.list,
      drafts.length ? [this.head('Drafts', drafts.length), ...drafts.map(u => h('a', { class: 'sd-row sd-unsent', 'data-key': 'd:' + u.key, href: u.href, title: u.text.slice(0, 300) },
        h('span', { class: 'sd-top' }, h('span', { class: 'sd-proj' }, u.key.startsWith('task:') ? 'Task' : 'Session'), h('span', { class: 'sd-age' }, ago(u.at))),
        h('span', { class: 'sd-title' }, u.title || 'Untitled'), draftNote(u.text, 'sd-draft')))] : null,
      l.working.length ? [this.head('Working', l.working.length), ...th.working.flatMap(t => this.thread(t, true))] : null,
      l.finished.length ? [this.head(h('a', { class: 'sd-hl', href: historyHash, title: 'All finished tasks and sessions, by day, with search', 'aria-current': this.current === 'history' ? 'page' : null }, 'Finished'), l.finished.length, unread ? readAllButton(unread, () => this.readAll(), 'sd-all') : null), ...fin.flatMap(t => this.thread(t, false))] : null,
      more > 0 ? h('button', { class: 'chip sd-more', 'data-key': 'more', onclick: () => { this.shown += PAGE; this.draw(); } }, `Show older (${more})`) : null,
      l.needs.length + l.working.length + l.finished.length ? null : h('p', { class: 'sd-none', 'data-key': 'none' }, 'No tasks yet.')));
    this.place.back();
    this.tell(l.needs);
    this.rows = new Map([...l.needs, ...l.working, ...l.finished].map(r => [r.key, r]));
    const info: TabInfo = this.info = new Map();
    for (const part of ['needs', 'working', 'finished'] as const) for (const r of l[part]) if (r.href) info.set(tabKey(r.href)!, { title: r.title, need: part === 'needs', works: part === 'working' });
    if (this.search.on) this.search.draw(); else this.name();
  }
  // the names of the pages that can be open in a tab; a chat the search found may be in no list
  private name() {
    const info: TabInfo = new Map(this.info);
    for (const r of this.search.result?.rows || []) {
      const k = r.title && tabKey(r.task ? taskHash(r.task) : chatHash(r.pid || '', r.s || ''));
      if (k && !info.has(k)) info.set(k, { title: r.title!, need: false, works: false });
    }
    this.onRows(info);
  }
  private markRows(rows: SideRow[]) {
    if (!rows.length) return;
    for (const r of rows) { r.unread = false; this.read.set(r.key, r.at); }
    const of = (p: string) => rows.filter(r => r.key.startsWith(p)).map(r => r.key.slice(2));
    markRead(of('t:'), of('s:'));
  }
  // older ones that "Show older" still hides too
  private readAll() { this.markRows([...this.rows.values()].filter(r => r.unread)); this.draw(); }
  private head(title: string | HTMLElement, n: number, act: HTMLElement | null = null) { return h('h2', { class: 'sd-h', 'data-key': 'h:' + (typeof title === 'string' ? title : title.textContent) }, title, h('span', {}, n), act); }
  // a thread: its first row, then the line that folds the ones that went on from it (foldOf)
  private thread(t: Nested<SideRow>[], works: boolean) {
    const f = foldOf(t, works, this.picked, r => !!r.href && tabKey(r.href) === this.current);
    if (!f) return t.map(n => this.row(n.row, false, n));
    const k = 'fold:' + f.key, n = f.n === 1 ? '1 follow-up session' : f.n + ' follow-up sessions';
    return [this.row(t[0].row, false, t[0]),
      h('button', { class: 'sd-fold' + (f.open ? ' open' : ''), type: 'button', 'data-key': k, 'aria-expanded': String(f.open),
        title: f.open ? 'Fold the sessions that went on from this one' : 'Show the sessions that went on from this one',
        onclick: () => { this.picked.set(f.key, !f.open); this.draw(); } },
        h('span', { class: 'sd-fn' }, n), f.open ? null : h('span', { class: 'sd-age' }, ago(f.at)), !f.open && f.unread ? unreadDot() : null, arrow(f.open)),
      f.open ? h('div', { class: 'sd-kids', 'data-key': k + ':in', 'data-fold': k }, ...t.slice(1).map(x => this.row(x.row, false, x))) : null];
  }
  // a plain link: Ctrl+click, copy address and the like work
  // n: its place in a thread; one whose parent is not right above it names it
  private row(r: SideRow, need = false, n: Nested<SideRow> | null = null) {
    const depth = n?.depth || 0;
    return h(r.href ? 'a' : 'div', { class: 'sd-row ' + r.cls + (need ? ' need' : '') + (r.unread ? ' unread' : '') + (depth ? ' nest' + (n!.more ? ' more' : '') : ''), style: depth ? `--nest: ${depth}` : null, 'data-key': r.key, href: r.href, 'aria-current': r.href && tabKey(r.href) === this.current ? 'page' : null,
      title: r.href ? r.full : r.full + '\nIts project is not tracked: answer it in its own window' },
      h('span', { class: 'sd-top' }, statePill([r.cls, r.label], r.land), h('span', { class: 'sd-proj' }, r.project), h('span', { class: 'sd-age' }, ago(r.at)), r.unread ? unreadDot() : null),
      h('span', { class: 'sd-title' }, r.title),
      draftNote(rowDraft(r.key), 'sd-draft'),
      r.up && !depth ? h('span', { class: 'sd-from' }, 'Fresh session from “' + (r.from || 'an earlier one') + '”') : null);
  }

  // a desktop notification for what has just come to need the user, whatever page is open (a session
  // that waits in its own window sends an alert instead: notify.ts)
  private tell(needs: SideRow[]) {
    const had = this.needed;
    if (!this.tasks) return;
    this.needed = new Set(needs.map(r => r.key));
    if (!had || !notify.on || (document.visibilityState === 'visible' && document.hasFocus())) return;
    for (const r of needs) {
      const task = r.key.startsWith('t:');
      if (had.has(r.key) || !r.href || !task && !r.asks) continue;
      const n = new Notification(r.asks ? 'Claude waits for your answer' : 'A task needs you' + (r.label === 'Needs you' ? '' : ': ' + r.label.toLowerCase()),
        { body: (r.project ? r.project + ': ' : '') + r.title.slice(0, 120), tag: 'vz-need-' + r.key, requireInteraction: !!r.asks });
      n.onclick = () => { window.focus(); location.hash = r.href!; n.close(); };
    }
  }
}
