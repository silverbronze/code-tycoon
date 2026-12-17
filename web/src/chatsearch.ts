// The search bar over the tasks: type, and the list under it becomes the sessions that hold the words,
// each with the places it found them in, the words marked. One for the desktop's sidebar, one for the
// phone's home; the owner hides its own lists while a search is on (onToggle). The search itself is
// the server's (GET /api/search, server/search.mjs).
import './chatsearch.css';
import { api, live, type SearchResult } from './api';
import { h, morph, heldBy, ago, skeleton } from './util';
import { showEl } from './motion';
import { statePill } from './landmark';
import { keepSearch, takeSearch } from './nav';
import { foundHead, foundRow, stillReading, type Known } from './searchrow';

const PAGE = 30, MAX = 100;
const TYPING = 160;     // after the last key
const AGAIN = 10e3;     // chats go on while the results are read: at most this often
const BUILDING = 2500;  // while the index is being built

// onCancel: the phone's. A Cancel button beside the box ends the search from anywhere in the results
// (the bar is pinned while they show), and the words are kept for Back only, not for every visit
type Opts = { name: string; onCancel?: () => void; onToggle: (on: boolean) => void; onDraw?: () => void; known?: (key: string) => Known | undefined; current?: () => string | null };

export class ChatSearch {
  private clearBtn = h('button', { class: 'cs-x', title: 'Clear (Esc)', 'aria-label': 'Clear the search', style: { display: 'none' }, onclick: () => { this.clear(); this.input.focus({ preventScroll: true }); } }, '×');
  input = h('input', { type: 'text', class: 'cs-in', role: 'searchbox', placeholder: 'Search all sessions', 'aria-label': 'Search all sessions', title: 'Every message of every task and session. "Quotes" find an exact phrase (Ctrl+K)',
    enterkeyhint: 'search', autocomplete: 'off', spellcheck: 'false', oninput: () => this.typed(), onkeydown: (e: KeyboardEvent) => this.key(e), onfocus: () => this.edge(), onblur: () => this.edge() }) as HTMLInputElement;
  // mousedown: the box keeps its focus, or the button would leave before the click
  private cancelBtn = h('button', { class: 'cs-cancel', style: { display: 'none' }, onmousedown: (e: Event) => e.preventDefault(), onclick: () => this.cancel() }, 'Cancel');
  bar = h('div', { class: 'cs-bar', role: 'search' }, h('div', { class: 'cs-box' }, this.input, this.clearBtn), this.cancelBtn);
  list = h('div', { class: 'cs-list', style: { display: 'none' }, 'aria-live': 'polite' });
  on = false;
  resumed: boolean; // it starts with the results that were left for a found session
  result: SearchResult | null = null;
  private failed = false;
  private limit = PAGE;
  private seq = 0;
  private wait = 0;
  private again = 0;
  private off: () => void;

  constructor(private o: Opts) {
    let q = '';
    if (o.onCancel) {
      q = takeSearch();
      this.list.addEventListener('click', e => { if ((e.target as Element).closest('a.cs-row')) keepSearch(this.q); });
    } else try { q = sessionStorage.getItem('vz-search:' + o.name) || ''; } catch { /* blocked: it starts empty */ }
    this.resumed = !!q;
    this.off = live.on(m => { if (this.on && ['board', 'board-removed', 'indexed', 'replies', 'connected'].includes(m.type)) this.later(AGAIN); });
    // after the owner's constructor: its lists are there to be hidden
    if (q) queueMicrotask(() => { this.input.value = q; this.typed(0); });
  }

  private get q() { return this.input.value.trim(); }
  private typed(ms = TYPING) {
    const q = this.q;
    showEl(this.clearBtn, !!this.input.value, 'block');
    this.edge();
    if (!this.o.onCancel) try { if (q) sessionStorage.setItem('vz-search:' + this.o.name, q); else sessionStorage.removeItem('vz-search:' + this.o.name); } catch { /* only forgotten on a reload */ }
    clearTimeout(this.wait);
    this.limit = PAGE;
    // one letter says nothing yet: the server asks for two
    if (q.length < 2) { this.seq++; this.toggle(false); return; }
    if (!this.on) { this.result = null; this.failed = false; this.toggle(true); this.draw(); }
    this.wait = window.setTimeout(() => this.run(), ms);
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
  clear() { this.input.value = ''; this.typed(); }
  private edge() { if (this.o.onCancel) showEl(this.cancelBtn, !!this.input.value || document.activeElement === this.input, 'block'); }
  private cancel() { this.input.blur(); this.clear(); this.o.onCancel?.(); }
  private key(e: KeyboardEvent) {
    if (e.isComposing) return;
    if (e.key === 'Escape' && this.input.value) { e.preventDefault(); e.stopPropagation(); this.clear(); }
    // the phone keyboard's Search key: the results are here already, it only makes room for them
    if (e.key === 'Enter' && this.o.onCancel) { e.preventDefault(); this.input.blur(); return; }
    if (e.key === 'ArrowDown' || e.key === 'Enter') {
      const first = this.list.querySelector<HTMLAnchorElement>('a.cs-row');
      if (!this.on || !first) return;
      e.preventDefault();
      if (e.key === 'Enter') first.click(); else first.focus();
    }
  }
  private later(ms: number) { if (!this.again) this.again = window.setTimeout(() => { this.again = 0; if (this.on && document.visibilityState === 'visible') this.run(); }, ms); }

  private async run() {
    const my = ++this.seq;
    let r: SearchResult | null = null;
    try { r = await api.search(this.q, this.limit); } catch { /* said below */ }
    if (my !== this.seq || !this.on) return;
    this.failed = !r;
    if (r) this.result = r;
    this.draw();
    if (!r || !r.index.ready) this.later(BUILDING);
  }

  // also called by the owner when a state changed
  draw() {
    if (!this.on || heldBy(this.list, () => this.draw())) return;
    const r = this.result, cur = this.o.current?.();
    if (!r) { morph(this.list, this.failed ? h('p', { class: 'cs-note', 'data-key': 'failed' }, 'The search did not answer. Trying again.') : skeleton(6)); return; }
    const note = stillReading(r.index), more = Math.min(r.total, MAX) - r.rows.length;
    morph(this.list, h('p', { class: 'cs-note', 'data-key': 'head' }, foundHead(r), note ? h('span', {}, note) : null),
      ...r.rows.map(x => {
        const f = foundRow(x, this.o.known);
        return h(f.href ? 'a' : 'div', { class: 'cs-row', 'data-key': 'f:' + f.key, href: f.href, title: f.name, 'aria-current': cur && cur === f.href ? 'page' : null },
          h('span', { class: 'cs-top' }, statePill([f.cls, f.label], f.land), h('span', { class: 'cs-proj' }, f.project), h('span', { class: 'cs-age' }, f.at ? ago(f.at) : '')),
          h('span', { class: 'cs-title' }, marked(f.title)),
          ...f.previews.map(p => h('span', { class: 'cs-p' }, h('b', {}, p.who), ' ', marked(p.text))),
          f.more ? h('span', { class: 'cs-n' }, `${f.more} more ${f.more === 1 ? 'message' : 'messages'}`) : null);
      }),
      more > 0 ? h('button', { class: 'chip cs-more', 'data-key': 'more', onclick: () => { this.limit = MAX; this.run(); } }, `Show more (${more})`) : null);
    this.o.onDraw?.();
  }
  dispose() { clearTimeout(this.wait); clearTimeout(this.again); this.seq++; this.off(); }
}
const marked = (p: [string, boolean][]) => p.map(([s, hit]) => hit ? h('mark', {}, s) : s);
