// The desktop's left sidebar: every task, the ones running now and the ones that are done, each
// new one on top. It stands beside the pages (main.ts), not in them, so it keeps its place and its
// scroll while they change. A phone never makes one: its home lists what runs.
// It loads the light list (no runs, no conversations) once and then follows the live messages.
import './board.css';
import './sidebar.css';
import { api, live, type BoardTask } from './api';
import { h, morph, heldBy, keepBelow, ago, every, skeleton } from './util';
import { chipOf, newestFirst, titleOf } from './taskstate';
import { withPending, onSent } from './sending';
import { taskHash } from './routes';
import { Place } from './place';

const PAGE = 100; // rows at first, and how many "Show older" adds

export class TaskSidebar {
  private list = h('div', { class: 'sd-list' });
  el = h('nav', { class: 'side', 'aria-label': 'Tasks' },
    h('div', { class: 'sd-head' }, h('b', {}, 'Tasks'),
      h('a', { class: 'chip', href: '#/', title: 'Write a new task', onclick: (e: Event) => this.compose(e) }, 'New task')),
    this.list);
  private tasks: BoardTask[] | null = null;
  private pending = new Map<string, BoardTask>(); // sent, not confirmed by the server yet
  private shown = PAGE;
  private current: string | null = null;
  // a task opens in a new tab, with a sidebar of its own: it starts where this one stands
  private place: Place;

  // host: the element the pages are put in
  constructor(private host: HTMLElement) {
    host.prepend(this.el);
    this.list.append(skeleton(6));
    this.place = new Place('side', this.list, { shared: true, state: () => ({ shown: this.shown }) });
    this.shown = Math.max(PAGE, Number(this.place.was?.s?.shown) || 0);
    live.on(m => {
      if (m.type === 'connected') this.load();
      if (m.type === 'board') { this.put(m.task as BoardTask); this.draw(); }
      if (m.type === 'board-removed' && this.tasks) { this.tasks = this.tasks.filter(t => t.id !== m.id); this.draw(); }
    });
    // a prompt shows here the moment it is sent, as in the page's own list
    onSent(e => {
      if ('sent' in e) { this.pending.set(e.sent.id, e.sent); this.list.scrollTop = 0; }
      else { this.pending.delete(e.settled); if (e.task) this.put(e.task); }
      this.draw();
    });
    every(60e3, () => this.draw()); // "5m ago"
    this.load();
  }

  // which pages have it: the home, a project's page and a task's; the city, the maps and Analytics use the whole width
  // current: the task whose page is open
  show(on: boolean, current: string | null = null) {
    const back = on && !this.host.classList.contains('with-side');
    this.host.classList.toggle('with-side', on);
    if (back && !this.list.scrollTop) this.place.again(); // hidden, a box forgets its scroll
    if (this.current !== current) { this.current = current; this.draw(); }
  }

  // on the home already: the link goes nowhere, so the cursor goes to the task box
  private compose(e: Event) {
    const box = this.host.querySelector<HTMLTextAreaElement>('.phone.home textarea[data-k="new"]');
    if (!box) return;
    e.preventDefault();
    box.focus();
  }

  private put(t: BoardTask) {
    if (!this.tasks) return; // the load under way brings it
    const i = this.tasks.findIndex(x => x.id === t.id);
    if (i >= 0) { if (t.updated >= this.tasks[i].updated) this.tasks[i] = t; } else this.tasks.push(t);
  }
  private async load() {
    try { this.tasks = (await api.boardLite()).tasks; } catch { return; }
    this.draw();
  }

  private draw() {
    if (!this.tasks && !this.pending.size) return;
    if (heldBy(this.el, () => this.draw())) return;
    const all = newestFirst(withPending(this.tasks || [], this.pending.values()));
    const more = all.length - this.shown;
    keepBelow(this.list, () => morph(this.list, ...all.slice(0, this.shown).map(t => this.row(t)),
      more > 0 ? h('button', { class: 'chip sd-more', 'data-key': 'more', onclick: () => { this.shown += PAGE; this.draw(); } }, `Show older (${more})`) : null,
      all.length ? null : h('p', { class: 'sd-none', 'data-key': 'none' }, 'No tasks yet.')));
    this.place.back();
  }
  // a plain link: it opens in a tab of its own, and Ctrl+click, copy address and the like work
  private row(t: BoardTask) {
    const [cls, label] = chipOf(t);
    return h('a', { class: 'sd-row ' + cls, 'data-key': 't:' + t.id, href: taskHash(t.id), target: '_blank', rel: 'noopener', 'aria-current': t.id === this.current ? 'page' : null, title: t.text.slice(0, 300) },
      h('span', { class: 'sd-top' }, h('span', { class: 'bd-state ' + cls }, label), h('span', { class: 'sd-proj' }, t.project || ''), h('span', { class: 'sd-age' }, ago(t.created))),
      h('span', { class: 'sd-title' }, titleOf(t)));
  }
}
