// The search bar over the tasks: type, and the list under it becomes the sessions that hold the words,
// each with the places it found them in, the words marked. One for the desktop's sidebar, one for the
// phone's home; the owner hides its own lists while a search is on (onToggle). The search itself is
// the server's (GET /api/search, server/search.mjs).
// A press in the box opens its panel: Project, Status and More (filters, searchquery.ts), the chips of
// what is picked, and before anything is typed the last searches and the chats opened lately.
// Typed words like `file:board.ts` or `is:unread` become chips; `@na` offers projects by name; a
// project's or a page's name is offered as a way to go there (Ctrl+K).
import './chatsearch.css';
import { core as api, live, type SearchResult, type SearchStart, type FoundChat } from './core';
import { h, morph, heldBy, ago, skeleton, arrow } from './util';
import { showEl } from './motion';
import { statePill } from './landmark';
import { plugs } from './plugs';
import { keepSearch, takeSearch } from './nav';
import { foundHead, foundRow, stillReading, type Known } from './searchrow';
import { openMenu, menuOf, shutMenu, type MenuItem } from './menu';
import { type Filters, type FilterKey, type Proj, STATUSES, MORE, takeWords, atWord, dropAt, projectsLike, chipsOf, narrows, isEmpty, paramsOf, cleanFilters,
  searchLine, pidOfHash, goTo } from './searchquery';

const PAGE = 30, MAX = 100;
const TYPING = 160;     // after the last key
const AGAIN = 10e3;     // chats go on while the results are read: at most this often
const BUILDING = 2500;  // while the index is being built
// a task's state and where it ran only say something with a board (plugs.tasks)
const hint = () => `Filters: project:, file:, ran:, in:prompts, since:week, ${plugs.tasks ? 'is:unread, is:live, ' : ''}sort:new. @ picks a project.`;

// A button beside the box ends the search, words, filters and all, while the panel is open: Close on the
// desktop (Esc does the same), Cancel on the phone. onCancel: the phone's (the bar is pinned while the
// results show), and the words are kept for Back only, not for every visit
type Opts = { name: string; onCancel?: () => void; onToggle: (on: boolean) => void; onDraw?: () => void; known?: (key: string) => Known | undefined; current?: () => string | null;
  // home: the project it stands in, searched first, after a reload too; fresh: what was left in the box is dropped
  home?: string; fresh?: boolean };
type Kept = { q: string; f: Filters };
function readKept(s: string | null): Kept {
  if (!s) return { q: '', f: {} };
  try { const o = JSON.parse(s); if (o && typeof o === 'object' && typeof o.q === 'string') return { q: o.q, f: cleanFilters(o.f) }; } catch { /* the words alone, as kept before filters */ }
  return { q: s, f: {} };
}

export class ChatSearch {
  private clearBtn = h('button', { class: 'cs-x', title: 'Clear the words and filters', 'aria-label': 'Clear the search', style: { display: 'none' }, onclick: () => { this.clear(); this.input.focus({ preventScroll: true }); } }, '×');
  input = h('input', { type: 'text', class: 'cs-in', role: 'searchbox', placeholder: 'Search all sessions', 'aria-label': 'Search all sessions', title: 'Every message of every task and session. "Quotes" find an exact phrase (Ctrl+K). ' + hint(),
    enterkeyhint: 'search', autocomplete: 'off', spellcheck: 'false', oninput: () => this.typed(), onkeydown: (e: KeyboardEvent) => this.key(e), onfocus: () => { this.edge(); this.opened(); }, onblur: () => this.edge() }) as HTMLInputElement;
  // mousedown: the box keeps its focus, or the button would leave before the click
  private cancelBtn = h('button', { class: 'cs-cancel', style: { display: 'none' }, onmousedown: (e: Event) => e.preventDefault(), onclick: () => this.cancel() });
  // the filters' buttons and chips, under the box while the panel is open
  private tools = h('div', { class: 'cs-tools', style: { display: 'none' } });
  bar = h('div', { class: 'cs-bar', role: 'search' }, h('div', { class: 'cs-line' }, h('div', { class: 'cs-box' }, this.input, this.clearBtn), this.cancelBtn), this.tools);
  list = h('div', { class: 'cs-list', style: { display: 'none' }, 'aria-live': 'polite' });
  on = false;
  resumed: boolean; // it starts with the results that were left for a found session
  result: SearchResult | null = null;
  private f: Filters = {};
  private soft = false;   // the project was picked by the page on screen, not by the user
  private panel = false;  // the panel is open (the box was pressed)
  private start: SearchStart | null = null;
  private failed = false;
  private limit = PAGE;
  private seq = 0;
  private wait = 0;
  private again = 0;
  private off: () => void;
  private away = (e: Event) => {
    const t = e.target as Element;
    if (!this.panel || this.bar.contains(t) || this.list.contains(t) || t.closest?.('.perm-menu')) return;
    if (!this.q && !this.hard()) this.shut();
  };

  constructor(private o: Opts) {
    this.cancelBtn.textContent = o.onCancel ? 'Cancel' : 'Close';
    if (!o.onCancel) this.cancelBtn.title = 'Close the search (Esc)';
    // Esc on a filter or a result closes it too (a menu that is open takes the key for itself)
    for (const el of [this.tools, this.list]) el.addEventListener('keydown', e => { if (e.key === 'Escape' && !document.querySelector('.perm-menu')) { e.preventDefault(); e.stopPropagation(); this.cancel(); } });
    let k: Kept = { q: '', f: {} };
    if (o.onCancel) {
      k = readKept(takeSearch());
      this.list.addEventListener('click', e => { if ((e.target as Element).closest('a.cs-row:not(.cs-go)')) keepSearch(JSON.stringify({ q: this.q, f: this.f })); });
    } else try { if (o.fresh) sessionStorage.removeItem('vz-search:' + o.name); k = readKept(sessionStorage.getItem('vz-search:' + o.name)); } catch { /* blocked: it starts empty */ }
    // a result opened: the search was worth keeping (the last few are offered when the box opens)
    this.list.addEventListener('click', e => { if ((e.target as Element).closest('a.cs-row:not(.cs-go)')) this.remember(); });
    this.resumed = !!(k.q || !isEmpty(k.f));
    this.off = live.on(m => { if (this.on && ['board', 'board-removed', 'indexed', 'replies', 'connected'].includes(m.type)) this.later(AGAIN); });
    addEventListener('pointerdown', this.away, true);
    // after the owner's constructor: its lists are there to be hidden
    if (this.resumed) queueMicrotask(() => { this.input.value = k.q; this.f = k.f; if (o.home && isEmpty(k.f)) { this.f = { pid: o.home }; this.soft = true; } this.panel = true; this.typed(0); });
  }

  private get q() { return this.input.value.trim(); }
  private get projects(): Proj[] { return this.start?.projects || []; }
  // the filters the user picked (the page's own project aside)
  private hard() { const f = { ...this.f }; if (this.soft) delete f.pid; return narrows(f); }
  // the words to look for, typed filters taken out
  private words() { return takeWords(this.q, this.projects, true); }

  private opened() {
    if (!this.start) this.loadStart();
    if (this.panel) return;
    this.panel = true;
    // where the search starts: the project of the page on screen (a chip, one press takes it away)
    const pid = pidOfHash(this.o.current?.() ?? location.hash);
    if (!this.q && isEmpty(this.f) && pid) { this.f = { pid }; this.soft = true; }
    this.typed(0);
  }
  private starting: Promise<void> | null = null;
  private loadStart() { return this.starting ||= this.askStart().finally(() => { this.starting = null; }); }
  private async askStart() {
    try { this.start = await api.searchStart(); } catch { return; }
    // the words typed meanwhile may hold a project's name
    if (this.panel) { this.paintTools(); this.draw(); }
  }
  private shut() {
    this.panel = false; this.soft = false; this.f = {};
    shutMenu();
    this.typed();
  }

  private typed(ms = TYPING) {
    // finished filter words become chips (the last one waits for a space: it may still grow)
    const t = takeWords(this.input.value, this.projects, false);
    if (Object.keys(t.f).length) { this.setF({ ...this.f, ...t.f }, false); this.input.value = t.text; }
    const q = this.q;
    showEl(this.clearBtn, !!this.input.value || this.hard(), 'block');
    this.edge();
    if (!this.o.onCancel) try { if (q || !isEmpty(this.f)) sessionStorage.setItem('vz-search:' + this.o.name, JSON.stringify({ q, f: this.soft ? {} : this.f })); else sessionStorage.removeItem('vz-search:' + this.o.name); } catch { /* only forgotten on a reload */ }
    clearTimeout(this.wait);
    this.limit = PAGE;
    this.paintTools();
    const w = this.words().text;
    // one letter says nothing yet: the server asks for two
    const asks = w.length >= 2 || this.hard() || (this.soft && w.length >= 2);
    if (!this.panel && !asks) { this.seq++; this.toggle(false); return; }
    if (!this.on) { this.result = null; this.failed = false; this.toggle(true); }
    if (!asks || atWord(this.input.value) != null) { this.seq++; this.result = null; this.draw(); return; }
    if (!this.result) this.draw();
    this.wait = window.setTimeout(() => this.run(), ms);
  }
  private setF(f: Filters, run = true) {
    this.f = f; this.soft = false;
    if (run) { this.result = null; this.typed(0); }
  }
  private pick(k: FilterKey, v: string | null) {
    const f = { ...this.f } as Record<string, string>;
    if (v == null || f[k] === v) delete f[k]; else f[k] = v;
    this.setF(f as Filters);
  }
  private toggle(on: boolean) {
    if (this.on === on) return;
    this.on = on;
    this.bar.classList.toggle('on', on);
    clearTimeout(this.again); this.again = 0;
    if (on) this.o.onToggle(true);
    showEl(this.list, on, 'flex');
    if (!on) { this.result = null; this.o.onToggle(false); }
  }
  clear() { this.input.value = ''; this.f = {}; this.soft = false; this.typed(); }
  private edge() { showEl(this.cancelBtn, !!this.input.value || document.activeElement === this.input || this.panel, 'block'); }
  // the search ends, its words and filters with it (cityview: a pick on the map shows its card instead)
  cancel() { this.input.blur(); this.input.value = ''; this.shut(); this.o.onCancel?.(); }
  private remember() {
    const f = { ...this.f }; if (this.soft) delete f.pid;
    const q = this.words().text;
    if (q.length >= 2 || narrows(f)) api.rememberSearch(q, f as Record<string, string>);
  }
  private key(e: KeyboardEvent) {
    if (e.isComposing) return;
    if (e.key === 'Escape' && (this.input.value || this.panel)) {
      e.preventDefault(); e.stopPropagation();
      this.cancel();
      return;
    }
    // Backspace in an empty box takes the last chip away
    if (e.key === 'Backspace' && !this.input.value && !isEmpty(this.f)) {
      const c = chipsOf(this.f, this.projects).pop();
      if (c) { e.preventDefault(); this.pick(c.k, null); }
      return;
    }
    const at = atWord(this.input.value);
    if (at != null && (e.key === 'Enter' || e.key === 'Tab')) {
      const p = projectsLike(at, this.projects)[0];
      if (p) { e.preventDefault(); this.takeAt(p); }
      return;
    }
    // the phone keyboard's Search key: the results are here already, it only makes room for them
    if (e.key === 'Enter' && this.o.onCancel) { e.preventDefault(); this.input.blur(); this.remember(); return; }
    if (e.key === 'ArrowDown' || e.key === 'Enter') {
      const first = this.list.querySelector<HTMLElement>(e.key === 'Enter' ? 'a.cs-row:not(.cs-go)' : 'a.cs-row, button.cs-recent');
      if (!this.on || !first) return;
      e.preventDefault();
      if (e.key === 'Enter') first.click(); else first.focus();
    }
  }
  private takeAt(p: Proj) {
    this.input.value = dropAt(this.input.value) + (this.input.value.trim() === '@' + (atWord(this.input.value) || '') ? '' : ' ');
    if (!this.input.value.trim()) this.input.value = '';
    this.setF({ ...this.f, pid: p.pid });
    this.input.focus({ preventScroll: true });
  }
  private later(ms: number) { if (!this.again) this.again = window.setTimeout(() => { this.again = 0; if (this.on && document.visibilityState === 'visible') this.run(); }, ms); }

  private async run() {
    const my = ++this.seq;
    const w = this.words(), f = { ...this.f, ...w.f };
    if (w.text.length < 2 && !narrows(f)) return;
    let r: SearchResult | null = null;
    try { r = await api.search(w.text, this.limit, paramsOf(f)); } catch { /* said below */ }
    if (my !== this.seq || !this.on) return;
    this.failed = !r;
    if (r) this.result = r;
    this.draw();
    if (!r || !r.index.ready) this.later(BUILDING);
  }

  // the panel's buttons and the chips of what is picked
  private paintTools() {
    showEl(this.tools, this.panel, 'flex');
    if (!this.panel) return;
    const sheet = !!this.o.onCancel;
    const btn = (key: string, label: string, title: string, open: (b: HTMLElement) => void) => {
      const b: HTMLElement = h('button', { type: 'button', class: 'cs-fb', 'data-key': key, 'aria-haspopup': 'menu', 'aria-expanded': 'false', title,
        onclick: (e: Event) => { e.preventDefault(); if (menuOf(b)) shutMenu(); else open(b); } }, h('span', {}, label), arrow('down'));
      return b;
    };
    const proj = btn('b:project', 'Project', 'Search in one project', b => {
      // read at the press, never when the button was drawn: morph() keeps an unchanged button with the
      // listener it had, and one drawn before the projects were here listed none for good (2026-12-23)
      const list = () => [['', 'All projects', ''], ...this.projects.map(p => [p.pid, p.name, p.at ? 'Active ' + ago(p.at) : ''])] as MenuItem[];
      const find = () => this.projects.length > 8 ? 'Find a project' : undefined;
      const fill = openMenu(b, list(), this.f.pid || '', 'Project', '', id => this.pick('pid', id || null), { find: find(), wait: this.start ? undefined : 'Loading your projects', sheet, cls: 'cs-menu' });
      if (!this.start) this.loadStart().then(() => { if (this.start) fill(list(), this.f.pid || '', find()); });
    });
    // Status in place of When (the user, 2026-12-22); since:week etc. can still be typed
    const status = btn('b:status', 'Status', 'Sessions and tasks by where they stand', b =>
      openMenu(b, [['', 'Any status', ''] as MenuItem, ...STATUSES.map(([v, l, t]) => [v, l, t] as MenuItem)], this.f.state || '', 'Status', '', id => this.pick('state', id || null), { sheet, cls: 'cs-menu' }));
    const more = btn('b:more', 'More', 'Who said it, where it ran, what it did', b => {
      const list: MenuItem[] = [...MORE.filter(([k]) => plugs.tasks || k !== 'where').map(([k, v, l, t]) => [k + '=' + v, l, t] as MenuItem),
        ['file', 'Touched a file…', 'Sessions that read or edited it: type its name'], ['ran', 'Ran a command…', 'Sessions that ran it: type a part of it']];
      const on = MORE.filter(([k, v]) => (this.f as Record<string, string>)[k] === v).map(([k, v]) => k + '=' + v);
      openMenu(b, list, on, 'More filters', '', id => {
        if (id === 'file' || id === 'ran') { this.input.value = (this.input.value.trim() + ' ' + id + ':').trimStart(); this.input.focus({ preventScroll: true }); this.typed(); return; }
        const [k, v] = id.split('=') as [FilterKey, string];
        this.pick(k, v);
      }, { sheet, cls: 'cs-menu' });
    });
    const chips = chipsOf(this.f, this.projects).map(c => h('button', { type: 'button', class: 'chip cs-chip' + (this.soft && c.k === 'pid' ? ' soft' : ''), 'data-key': 'c:' + c.k,
      title: `${c.word} — press to take it away`, 'aria-label': `Remove the filter ${c.label}`, onclick: () => { this.pick(c.k, null); this.input.focus({ preventScroll: true }); } }, c.label, h('span', { class: 'cs-cx', 'aria-hidden': 'true' }, '×')));
    morph(this.tools, proj, plugs.tasks ? status : null, more, ...chips);
  }

  // also called by the owner when a state changed
  draw() {
    if (!this.on || heldBy(this.list, () => this.draw())) return;
    this.paintTools();
    const at = atWord(this.input.value);
    // @ and the start of a project's name: the projects to pick
    if (at != null) {
      const l = projectsLike(at, this.projects);
      morph(this.list, h('p', { class: 'cs-note', 'data-key': 'head' }, l.length ? 'Search in a project (Enter picks the first)' : this.start ? 'No project has that name' : 'Loading the projects…'),
        ...l.map(p => h('button', { type: 'button', class: 'cs-recent', 'data-key': 'at:' + p.pid, onclick: () => this.takeAt(p) }, h('b', {}, p.name), p.at ? h('span', {}, ago(p.at)) : null)));
      this.o.onDraw?.();
      return;
    }
    const w = this.words();
    if (w.text.length < 2 && !this.hard()) return this.drawStart();
    const r = this.result, cur = this.o.current?.();
    const go = isEmpty(w.f) && (this.soft || isEmpty(this.f)) ? goTo(w.text, this.projects) : [];
    const goRows = go.map(g => h('a', { class: 'cs-row cs-go', 'data-key': 'go:' + g.href, href: g.href }, h('span', { class: 'cs-gw' }, g.what), h('span', { class: 'cs-title' }, 'Go to ', g.label), arrow('right')));
    if (!r) { morph(this.list, ...goRows, this.failed ? h('p', { class: 'cs-note', 'data-key': 'failed' }, 'The search did not answer. Trying again.') : skeleton(6)); return; }
    const note = stillReading(r.index), more = Math.min(r.total, MAX) - r.rows.length;
    const counts = !this.f.pid || this.soft ? (r.projects || []).filter(p => p.pid) : [];
    morph(this.list, ...goRows,
      h('p', { class: 'cs-note', 'data-key': 'head' }, foundHead(r, w.text.length < 2), note ? h('span', {}, note) : null),
      counts.length > 1 ? h('div', { class: 'cs-counts', 'data-key': 'counts' }, ...counts.slice(0, 6).map(p => h('button', { type: 'button', class: 'chip cs-count', title: 'Only in ' + (p.name || p.pid),
        onclick: () => this.pick('pid', p.pid) }, p.name || String(p.pid).split('/').pop(), h('span', {}, String(p.n)))),
        counts.length > 6 ? h('span', { class: 'cs-cn' }, `${counts.length - 6} more`) : null) : null,
      ...r.rows.map(x => this.row(x, cur)),
      more > 0 ? h('button', { class: 'chip cs-more', 'data-key': 'more', onclick: () => { this.limit = MAX; this.run(); } }, `Show more (${more})`) : null);
    this.o.onDraw?.();
  }
  private row(x: FoundChat, cur?: string | null) {
    const f = foundRow(x, this.o.known);
    return h(f.href ? 'a' : 'div', { class: 'cs-row', 'data-key': 'f:' + f.key, href: f.href, title: f.name, 'aria-current': cur && cur === f.href ? 'page' : null },
      h('span', { class: 'cs-top' }, statePill([f.cls, f.label], f.land), h('span', { class: 'cs-proj' }, f.project), h('span', { class: 'cs-age' }, f.at ? ago(f.at) : '')),
      h('span', { class: 'cs-title' }, marked(f.title)),
      ...f.why.map(w => h('span', { class: 'cs-why' }, w)),
      ...f.previews.map(p => h('span', { class: 'cs-p' }, h('b', {}, p.who), ' ', marked(p.text))),
      f.more ? h('span', { class: 'cs-n' }, `${f.more} more ${f.more === 1 ? 'message' : 'messages'}`) : null,
      f.thread ? h('span', { class: 'cs-n' }, f.thread) : null);
  }
  // nothing typed: the last searches and the chats opened lately
  private drawStart() {
    const s = this.start;
    if (!s) { morph(this.list, skeleton(4)); return; }
    const recent = s.searches.slice(0, 5), opened = s.opened.slice(0, 5), cur = this.o.current?.();
    morph(this.list,
      recent.length ? h('p', { class: 'cs-note cs-sh', 'data-key': 'h:recent' }, 'Recent searches',
        h('button', { type: 'button', class: 'cs-link', onclick: async () => { await api.forgetSearches(); if (this.start) this.start.searches = []; this.draw(); } }, 'Clear')) : null,
      ...recent.map(x => h('button', { type: 'button', class: 'cs-recent', 'data-key': 'r:' + x.q + JSON.stringify(x.f), title: 'Search again',
        onclick: () => { this.input.value = x.q; this.setF(cleanFilters(x.f)); this.input.focus({ preventScroll: true }); } },
        h('b', {}, searchLine(x.q, {}, this.projects) || 'Filters only'), h('span', {}, chipsOf(cleanFilters(x.f), this.projects).map(c => c.label).join(' · ') || ago(x.at)))),
      opened.length ? h('p', { class: 'cs-note cs-sh', 'data-key': 'h:opened' }, 'Lately opened') : null,
      ...opened.map(o => this.row({ ...o, titleHits: [], hits: 0, previews: [] }, cur)),
      h('p', { class: 'cs-note cs-hint', 'data-key': 'hint' }, hint()));
    this.o.onDraw?.();
  }
  dispose() { clearTimeout(this.wait); clearTimeout(this.again); this.seq++; this.off(); removeEventListener('pointerdown', this.away, true); shutMenu(); }
}
const marked = (p: [string, boolean][]) => p.map(([s, hit]) => hit ? h('mark', {}, s) : s);
