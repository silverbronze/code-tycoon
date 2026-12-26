// One session, to be read: prompts, answers and the work between them (GET /api/session/<sid>/conversation).
// Analytics alone opens it where the full app has its session page (chat.ts): nothing here answers,
// runs or stops anything.
import './reader.css';
import { core as api, live, type Conversation, type ConvMsg } from './core';
import { ago, arrow, h, heldBy, keepPlace, morph, shortTime, skeleton } from './util';
import { md } from './md';
import { linkUrls } from './urls';
import { opening } from './motion';
import { goBack } from './nav';
import { Place } from './place';

const STEP = 400; // messages at a time, the latest first

export class ReaderPage {
  root: HTMLElement;
  private top = h('header', { class: 'rd-top' });
  private list = h('div', { class: 'rd-list' });
  private c: Conversation | null = null;
  private failed = false;
  private limit = STEP;
  private open = new Set<string>();
  private place: Place;
  private ready: (el?: HTMLElement) => void;
  private off: () => void;
  private soon = 0;
  private gone = false;

  constructor(parent: HTMLElement, private pid: string, private sid: string) {
    this.root = h('div', { class: 'reader', role: 'main' }, this.top, this.list);
    this.ready = opening(this.root);
    parent.appendChild(this.root);
    this.place = new Place('read:' + sid, this.root, { state: () => ({ open: [...this.open], limit: this.limit }) });
    const was = this.place.was?.s;
    if (Array.isArray(was?.open)) this.open = new Set(was.open);
    this.limit = Math.max(STEP, Number(was?.limit) || 0);
    this.draw();
    this.load();
    live.subscribe(null, true);
    // it may still be written: asked again when the server has read more of it
    this.off = live.on(m => { if (['connected', 'indexed', 'session'].includes(m.type) && !this.soon) this.soon = window.setTimeout(() => { this.soon = 0; this.load(); }, 1500); });
  }

  private async load(fresh = false) {
    let r;
    try { r = await api.conversation(this.sid, this.limit, fresh ? '' : this.c?.ver || ''); } catch { if (!this.c) { this.failed = true; this.draw(); } return; }
    if (this.gone || 'same' in r) return;
    this.failed = false; this.c = r;
    document.title = (r.session.title || 'Session') + ' · Code Tycoon';
    this.draw();
  }

  private draw() {
    if (this.gone || heldBy(this.root, () => this.draw())) return;
    const c = this.c, s = c?.session;
    morph(this.top,
      h('a', { class: 'chip back', 'data-key': 'back', href: '#/analytics/projects', onclick: goBack }, '← Back'),
      h('h1', { 'data-key': 'title' }, s ? s.title || 'Session ' + this.sid.slice(0, 8) : 'Session'),
      s ? h('p', { 'data-key': 'about' }, [s.project, s.model, s.branch, s.last && 'last active ' + ago(s.last)].filter(Boolean).join(' · ')) : null);
    if (!c) { morph(this.list, this.failed ? h('p', { class: 'rd-note', 'data-key': 'failed' }, 'This session could not be read. Its file may be gone.') : skeleton(8)); if (this.failed) this.ready(this.list); return; }
    const first = c.total - c.messages.length; // a message keeps its key when earlier ones come in
    keepPlace(this.root, () => morph(this.list,
      first > 0 ? h('button', { class: 'chip rd-more', 'data-key': 'more', onclick: () => { this.limit += STEP; this.load(true); } }, `Show earlier (${first.toLocaleString('en-US')})`) : null,
      ...c.messages.flatMap((m, i) => this.message(m, 'm' + (first + i)))));
    this.ready(this.list);
    this.place.back();
  }

  private message(m: ConvMsg, key: string): (Node | null)[] {
    const at = m.ts ? h('span', { class: 'rd-at' }, shortTime(m.ts)) : null;
    if (m.k === 'user' || m.k === 'handoff') return [h('div', { class: 'rd-you', 'data-key': key }, h('b', {}, 'You', at), h('div', {}, ...linkUrls(m.text)))];
    if (m.k === 'text') return [h('div', { class: 'rd-text', 'data-key': key }, ...md(m.text))];
    if (m.k === 'note') return [h('p', { class: 'rd-note', 'data-key': key }, m.text)];
    if (m.k === 'think') return m.text ? this.fold(key, 'Thinking', '', () => [h('div', { class: 'rd-text rd-quiet' }, ...md(m.text))]) : [];
    return this.fold(key, m.name || m.tool, m.title, () => [
      m.input ? h('pre', { class: 'ch-pre' }, m.input) : null,
      m.out ? h('pre', { class: 'ch-pre' + (m.err ? ' rd-err' : '') }, m.out) : null,
      ...(m.id ? (m.imgs || []).map(x => h('img', { src: api.convImage(this.sid, m.id!, x.n), width: x.w || null, height: x.h || null, loading: 'lazy', alt: 'Picture from ' + (m.title || m.name) })) : []),
    ], m.err);
  }
  private fold(key: string, name: string, title: string, inside: () => (Node | null)[], bad = false) {
    const on = this.open.has(key);
    return [
      h('button', { class: 'rd-call' + (bad ? ' bad' : ''), 'data-key': key, 'aria-expanded': String(on), onclick: () => { if (!this.open.delete(key)) this.open.add(key); this.draw(); } },
        h('b', {}, name), h('span', {}, title), bad ? h('i', {}, 'failed') : null, arrow(on)),
      on ? h('div', { class: 'rd-in', 'data-key': key + ':in', 'data-fold': key }, ...inside()) : null,
    ];
  }
  dispose() { this.gone = true; clearTimeout(this.soon); this.off(); this.place.dispose(); this.root.remove(); }
}
