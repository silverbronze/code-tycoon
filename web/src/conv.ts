// A conversation drawn the way Claude Code's VS Code panel draws it (its new look): your prompt
// in a box cut to three lines with "Show more", pinned while its turn scrolls; Claude's words as
// Markdown; the work between them as one line ("Read 2 files, ran a command", convfold.ts) that
// unfolds to the calls: the command and its output, the diff, the lines read.
// - ConvList: the nodes and what is open; the session page (chat.ts) morphs them into its list.
// - ConvBox: a conversation that loads and follows itself, for an open task on the board.
//   With `term` (a task's page while it works) nothing is folded: each call with its output (term.css).
// Both are one column of text with a dot per step, joined by a thin line (the rail, conv.css).
// Both pages use ConvBox, the session's (chat.ts: `own`) and the task's (board.ts), so what was started
// in VS Code or a terminal reads exactly as what was started here.
// No three.js here: the phone uses this too.
import './conv.css';
import './term.css';
import './docpage.css';
import { fileIn, fileLink, linkFiles } from './filelink';
import { api, type Conversation, type ConvMsg, type Kin } from './api';
import { chatHash } from './phonelist';
import { taskHash } from './routes';
import { arrow, h, morph, every, heldBy, keepPlace, shortTime, scrollerOf, skeleton } from './util';
import { md } from './md';
import { glide, settle } from './motion';
import { thinking } from './thinking';
import { Follow, opensAtEnd, isBack } from './follow';
import { Place } from './place';
import type { Term } from './taskstate';
import { keepConv, keptConv } from './convcache';
import { keepRead, endOf, endWords, foldTurns, finished, keyOf, thoughtWords, callArg, cutRows, resultWords, elapsed, type Ended, type Fold, type Item, type Step, type ToolMsg } from './convfold';

type Opts = { from: number; live: boolean; pid: string | null; sid?: string | null; term?: boolean; kin?: Kin | null };
type Child = Node | string | null | false;

const plural = (n: number, one: string) => `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`;
// a drag that selected text is not a click
const selecting = () => !!getSelection()?.toString();

export class ConvList {
  private open = new Set<string>();
  // boxes cut short by CSS: which ones really are (measured after a draw)
  private cut = new Set<string>();
  private ro: ResizeObserver;
  private width = 0;

  constructor(private list: HTMLElement, private redraw: () => void) {
    this.ro = new ResizeObserver(() => { if (this.list.clientWidth !== this.width) { this.width = this.list.clientWidth; this.measure(); } });
    this.ro.observe(list);
  }
  // what the reader opened, for place.ts
  get opened() { return [...this.open]; }
  reopen(keys: unknown) { if (Array.isArray(keys)) for (const k of keys) this.open.add(k); }
  reset() { this.open.clear(); this.cut.clear(); }
  dispose() { this.ro.disconnect(); }
  // the place is kept by toggle() itself: the browser's own anchoring did it a second time, on a page
  // near its end, and everything under the fold jumped
  private held = 0;
  private hold() {
    const sc = scrollerOf(this.list) as HTMLElement;
    sc.style.setProperty('overflow-anchor', 'none');
    clearTimeout(this.held);
    this.held = window.setTimeout(() => sc.style.removeProperty('overflow-anchor'), 600);
  }
  private toggle(key: string) {
    const k = CSS.escape(key), line = () => this.list.querySelector<HTMLElement>(`[data-key="${k}"], [data-cut="${k}"]`) || this.list.querySelector<HTMLElement>(`[data-key="${CSS.escape(key.replace(/:[a-z]+$/, ''))}"]`);
    settle(this.list);
    const was = line()?.getBoundingClientRect().top;
    this.hold();
    if (this.open.has(key)) this.open.delete(key); else this.open.add(key);
    this.redraw();
    const el = line();
    if (!el || was == null) return;
    // The line pressed stays where it is. Closed from its far end ("Collapse") it was out of sight:
    // it comes back under the prompt pinned over it, not behind it
    const sc = scrollerOf(this.list), top = sc.getBoundingClientRect().top;
    let item: Element | null = el.closest('.cv-user') ? null : el;
    while (item && !item.classList.contains('cv-user')) item = item.previousElementSibling || (item.parentElement === this.list ? null : item.parentElement);
    const pin = item && getComputedStyle(item).position === 'sticky' ? item.getBoundingClientRect().height : 8;
    const want = this.open.has(key) || el.closest('.cv-user') ? was : Math.max(was, top + pin), off = el.getBoundingClientRect().top - want;
    if (Math.abs(off) >= 1) sc.scrollTop += off;
  }

  // after each draw: a box that holds more than it shows says so ("Show more", a pointer)
  measure() {
    for (const el of this.list.querySelectorAll<HTMLElement>('[data-cut]')) {
      const k = el.dataset.cut!;
      if (this.open.has(k) || !el.clientHeight) continue;
      const more = [el, ...el.children].some(x => x.scrollHeight > x.clientHeight + 2);
      if (more) this.cut.add(k); else this.cut.delete(k);
      el.classList.toggle('more', more);
    }
  }

  nodes(msgs: ConvMsg[], o: Opts): Child[] {
    if (o.term) return msgs.map((m, i) => this.line(m, o.from + i, o));
    return finished(foldTurns(msgs, o.live, o.from), o.live).flatMap(it => this.item(it, o));
  }
  private item(it: Item, o: Opts): Child[] {
    return it.kind === 'fold' ? this.fold(it.fold, o) : it.kind === 'work' ? this.work(it, o) : [this.msg(it.m, it.i, o, it.reply)];
  }

  // a finished turn's work, one line until opened; open, it shows the turn as it went
  private work(w: Extract<Item, { kind: 'work' }>, o: Opts): Child[] {
    const f = w.fold, on = this.open.has(w.key), flip = () => this.toggle(w.key);
    const said = w.said ? plural(w.said, 'message') : '';
    const line = h('button', { class: `cv-fold cv-step cv-did-line ${f.dot}` + (on ? ' open' : ''), 'data-key': w.key, 'aria-expanded': String(on), onclick: flip },
      h('span', {}, f.tools.length ? f.words : 'Worked'),
      said ? h('span', { class: 'cv-q' }, ' · ' + said) : null,
      f.add ? h('span', { class: 'cv-add' }, ` +${f.add.toLocaleString('en-US')}`) : null,
      f.del ? h('span', { class: 'cv-del' }, ` −${f.del.toLocaleString('en-US')}`) : null,
      ...f.ends.map(e => h('span', { class: 'cv-end ' + e[1] }, ' · ', h('i', {}, endWords(f, e)))),
      arrow(on));
    if (!on) return [line];
    return [line, h('div', { class: 'cv-kids cv-did', 'data-key': w.key + ':in', 'data-fold': w.key, 'data-flow': '' },
      ...w.items.flatMap(it => this.item(it, o)),
      h('button', { class: 'cv-fold cv-step cv-close none', 'data-key': w.key + ':end', onclick: flip }, 'Collapse', arrow('up')))];
  }

  private msg(m: ConvMsg, i: number, o: Opts, reply = false): Child {
    const key = keyOf(m, i);
    if (m.k === 'user') return this.prompt(key, m.text, m.ts, !!m.queued);
    if (m.k === 'text') return h('div', { class: 'cv-text' + (reply ? ' cv-reply' : '') + (m.summed ? ' summed' : ''), 'data-key': key }, ...linkFiles(md(m.text), o.sid));
    if (m.k === 'handoff') {
      const on = this.open.has(key), to = o.kin && kinHash(o.kin, o.pid) || m.from && o.pid && chatHash(o.pid, m.from);
      return h('div', { class: 'cv-hand', 'data-key': key },
        h('button', { class: 'cv-hline' + (on ? ' open' : ''), 'aria-expanded': String(on), onclick: () => this.toggle(key) },
          'Fresh session with a brief of ', to ? h('a', { href: to, onclick: (e: Event) => e.stopPropagation() }, '“' + (m.title || 'the earlier session') + '”') : '“' + (m.title || 'an earlier session') + '”', arrow(on)),
        on ? h('div', { class: 'cv-brief' }, ...md(m.brief || '(the brief is still being written)')) : null,
        this.prompt(key + ':p', m.text, m.ts, false));
    }
    return h('div', { class: 'cv-note', 'data-key': key }, 'text' in m ? m.text : '');
  }

  // your words as you typed them (no Markdown, as in VS Code), three lines until opened
  prompt(key: string, text: string, ts: number | null, queued = false) {
    const on = this.open.has(key);
    return h('div', { class: 'cv-user', 'data-key': key },
      h('div', { class: 'cv-prompt' + (on ? ' open' : '') + (!on && this.cut.has(key) ? ' more' : ''), 'data-cut': key, title: ts ? (queued ? 'Queued ' : 'Sent ') + shortTime(ts) : null },
        h('div', { class: 'cv-words', dir: 'auto' }, text),
        h('button', { class: 'cv-more', 'aria-expanded': String(on), onclick: () => this.toggle(key) }, on ? 'Show less' : 'Show more', arrow(on))));
  }

  // ---------------------------------------------------------------- while it works: nothing folded
  // the first lines of a text, the rest behind "… +12 lines"
  private cutTo(key: string, text: string, max: number, draw: (s: string) => Node = pre): Child[] {
    const c = cutRows(text, max), on = this.open.has(key);
    return [draw(on ? text : c.text), c.more ? h('button', { class: 'tm-more', 'aria-expanded': String(on), onclick: () => this.toggle(key) }, on ? 'Show less' : `… +${plural(c.more, 'line')}`, arrow(on)) : null];
  }
  you(key: string, text: string) { return h('div', { class: 'tm-you', 'data-key': key, dir: 'auto' }, text); }
  private line(m: ConvMsg, i: number, o: Opts): Child {
    const key = keyOf(m, i);
    if (m.k === 'user') return this.you(key, m.text);
    if (m.k === 'text') return h('div', { class: 'cv-text', 'data-key': key }, ...linkFiles(md(m.text), o.sid));
    if (m.k === 'note') return h('div', { class: 'cv-step tm-quiet none', 'data-key': key }, m.text);
    if (m.k === 'think') return h('div', { class: 'cv-step tm-quiet none', 'data-key': key }, thoughtWords(m.ms), m.text ? h('div', { class: 'cv-thought' }, ...md(m.text)) : null);
    if (m.k !== 'tool') return this.msg(m, i, o);
    const end = endOf(m, o.live), words = resultWords(m), edit = m.lang === 'diff' || m.tool === 'Write';
    const arg = cutRows(callArg(m), 4), on = this.open.has(key);
    const out = (cls: string, ...kids: Child[]) => h('div', { class: 'tm-out' + cls }, ...kids);
    return h('div', { class: 'cv-step ' + (end === 'live' ? 'live' : end === 'failed' ? 'bad' : end ? 'warn' : 'ok'), 'data-key': key },
      h('div', { class: 'tm-cmd' }, h('b', {}, m.name), arg.text ? h('span', { class: m.tool === 'Agent' ? 'cv-plain' : 'cv-mono' }, named(m, o.sid) || (on ? callArg(m) : arg.text + (arg.more ? '…' : ''))) : null),
      m.tool === 'TodoWrite' ? out('', pre(m.input.replace(/^\[x\]/gm, '☒').replace(/^\[[~ ]\]/gm, '☐')))
        : end === 'live' ? out('', 'Running…')
        : end === 'stopped' && !m.out ? out('', 'Stopped')
        : words ? out('', words, edit && m.input ? this.cutTo(key, m.input, 14, m.lang === 'diff' ? diff : pre) as any : null)
        : m.out ? out(m.err ? ' err' : '', ...this.cutTo(key, m.out, m.err ? 10 : 5)) : null);
  }

  // ---------------------------------------------------------------- the work between the words
  private fold(f: Fold, o: Opts): Child[] {
    // a thought kept without its words: how long it took, nothing to open
    if (!f.tools.length && !f.steps.some(s => s.k === 'think' && s.text)) return [h('div', { class: 'cv-step cv-still none', 'data-key': f.key }, f.words)];
    const on = this.open.has(f.key), flip = () => this.toggle(f.key);
    const line = h('button', { class: `cv-fold cv-step ${f.dot}` + (on ? ' open' : ''), 'data-key': f.key, 'aria-expanded': String(on), onclick: flip },
      f.live ? h('span', { class: 'cv-live' }, f.live) : null, f.live && f.words ? ' ' : null,
      f.words ? h('span', { class: f.live ? 'cv-q' : '' }, f.words) : null,
      f.add ? h('span', { class: 'cv-add' }, ` +${f.add.toLocaleString('en-US')}`) : null,
      f.del ? h('span', { class: 'cv-del' }, ` −${f.del.toLocaleString('en-US')}`) : null,
      ...f.ends.map(e => h('span', { class: 'cv-end ' + e[1] }, ' · ', h('i', {}, endWords(f, e)))),
      arrow(on));
    if (!on) return [line];
    // what is under the line is one drawer (motion.ts): it opens and closes in place
    const kids = (...c: Child[]) => h('div', { class: 'cv-kids', 'data-key': f.key + ':in', 'data-fold': f.key, 'data-flow': '' }, ...c);
    // a lone thought opens to its words, with no row in between
    if (!f.tools.length) return [line, kids(h('div', { class: 'cv-thought cv-in', 'data-key': f.key + ':w' }, ...f.steps.flatMap(s => s.k === 'think' ? md(s.text) : [])))];
    return [line, kids(...f.steps.map((s, i) => this.step(s, f.key + ':' + i, o)),
      h('button', { class: 'cv-fold cv-step cv-close none', 'data-key': f.key + ':end', onclick: flip }, 'Collapse', arrow('up')))];
  }

  private step(s: Step, at: string, o: Opts): Child {
    if (s.k === 'think') {
      if (!s.text) return h('div', { class: 'cv-step cv-in cv-still none', 'data-key': at }, thoughtWords(s.ms));
      const on = this.open.has(at);
      return h('div', { class: 'cv-step cv-in none', 'data-key': at },
        h('button', { class: 'cv-think' + (on ? ' open' : ''), 'aria-expanded': String(on), onclick: () => this.toggle(at) }, thoughtWords(s.ms), arrow(on)),
        on ? h('div', { class: 'cv-thought' }, ...md(s.text)) : null);
    }
    const key = s.id ? 't:' + s.id : at, end = endOf(s, o.live);
    const dot = end === 'live' ? 'live' : end === 'failed' ? 'bad' : end ? 'warn' : 'ok';
    const shell = s.tool === 'Bash' || s.tool === 'PowerShell';
    // a command with no description is only in its box, not twice
    const title = shell && s.input.replace(/\s+/g, ' ').trim().startsWith(s.title) ? '' : s.title;
    return h('div', { class: 'cv-step cv-in ' + dot, 'data-key': key },
      h('div', { class: 'cv-head' }, h('b', {}, s.name), title ? h('span', { class: shell || s.tool === 'Agent' ? 'cv-plain' : 'cv-mono' }, named(s, o.sid) || title) : null,
        s.add ? h('span', { class: 'cv-add' }, '+' + s.add) : null, s.del ? h('span', { class: 'cv-del' }, '−' + s.del) : null),
      ...this.body(s, key, end));
  }

  private body(s: ToolMsg, key: string, end: Ended | 'live' | null): Child[] {
    const out = s.out || '', rows = s.rows ?? (out.trim() ? out.split('\n').length : 0);
    const error = s.err ? h('div', { class: 'cv-well' }, this.row(key + ':err', '', pre(out || 'No output'), 'err')) : null;
    const stopped = end === 'stopped' ? h('div', { class: 'cv-second' }, 'Stopped') : null;
    switch (s.tool) {
      case 'Bash': case 'PowerShell':
        return [h('div', { class: 'cv-well' }, this.row(key + ':in', s.tool === 'Bash' ? '$' : '>', pre(s.input)),
          out.trim() ? this.row(key + ':out', '', pre(out), s.err ? 'err' : '') : null), stopped];
      case 'Read': case 'Grep': case 'Glob': {
        if (s.err) return [error];
        if (s.out == null) return [stopped];
        // the count; a click shows what came back (VS Code opens it in an editor tab)
        const on = this.open.has(key + ':all');
        const words = out.trim() === '[image]' ? 'Image' : !rows || /^No (matches|files) found/.test(out) ? s.tool === 'Glob' ? 'No files found' : s.tool === 'Grep' ? 'No matches found' : 'Empty file' : plural(rows, s.tool === 'Glob' ? 'file' : 'line');
        return [out.trim() && words !== 'Image' ? h('button', { class: 'cv-second link', 'aria-expanded': String(on), onclick: () => this.toggle(key + ':all') }, words, arrow(on)) : h('div', { class: 'cv-second' }, words),
          on ? h('div', { class: 'cv-well' }, h('div', { class: 'cv-row' }, h('div', { class: 'cv-io open all' }, pre(out)))) : null];
      }
      case 'Edit': case 'MultiEdit': case 'Write': case 'NotebookEdit': {
        const said = s.err ? 'Edit failed' : s.out == null ? null : s.tool === 'Write' ? s.add ? plural(s.add, 'line') : null
          : s.add && s.del ? `Added ${plural(s.add, 'line')}, removed ${plural(s.del, 'line')}` : s.add ? `Added ${plural(s.add, 'line')}` : s.del ? `Removed ${plural(s.del, 'line')}` : 'Modified';
        return [said ? h('div', { class: 'cv-second' }, said) : stopped, error,
          s.input ? h('div', { class: 'cv-well cv-diff' }, this.row(key + ':in', null, s.lang === 'diff' ? diff(s.input) : pre(s.input), 'tall')) : null];
      }
      case 'TodoWrite':
        return [h('ul', { class: 'cv-todo' }, ...s.input.split('\n').filter(Boolean).map(l => h('li', { class: l.startsWith('[x]') ? 'done' : l.startsWith('[~]') ? 'now' : '' }, l.slice(4))))];
    }
    if (!s.input && !out.trim()) return [stopped];
    return [h('div', { class: 'cv-well' }, s.input ? this.row(key + ':in', 'IN', pre(s.input)) : null, out.trim() ? this.row(key + ':out', 'OUT', pre(out), s.err ? 'err' : '') : null), stopped];
  }

  // one part of a call's box, a few lines of it until clicked
  private row(key: string, label: string | null, body: Node, cls = '') {
    const on = this.open.has(key);
    return h('div', { class: 'cv-row' }, label ? h('span', { class: 'cv-lbl' }, label) : null,
      h('div', { class: `cv-io ${cls}` + (on ? ' open' : this.cut.has(key) ? ' more' : ''), 'data-cut': key,
        onclick: () => { if (!selecting() && (on || this.cut.has(key))) this.toggle(key); } }, body));
  }
}

// the file a call read or wrote, as a link to its page
const FILES = new Set(['Read', 'Write', 'Edit', 'MultiEdit']);
function named(t: ToolMsg, sid?: string | null) {
  const f = sid && FILES.has(t.tool) ? fileIn(t.title.replace(/ \((from line|lines) [^)]*\)$/, '')) : null;
  return f ? fileLink(sid!, f, t.title) : null;
}
// under a conversation that rests: what it wrote to be read, one card each
export function docCards(sid: string | null, docs: Conversation['docs']): Child {
  return !sid || !docs?.length ? null : h('div', { class: 'cv-docs', 'data-key': 'docs' }, ...docs.map(d => {
    const a = fileLink(sid, d.path, h('span', {}, h('b', {}, d.title), d.title === d.path ? null : h('small', {}, d.path)), 'cv-doc');
    a.append(h('i', { 'aria-hidden': 'true' }, 'Open'));
    return a;
  }));
}

const kinHash = (k: Kin, pid: string | null) => k.task ? taskHash(k.task) : k.sid && pid ? chatHash(pid, k.sid) : null;
// and what went on from it in a fresh session
function nextLinks(next: Kin[] | undefined, pid: string | null): Child[] {
  return (next || []).map(k => h('div', { class: 'cv-step cv-next none', 'data-key': 'next:' + (k.task || k.sid) }, 'Went on in a fresh session: ', h('a', { href: kinHash(k, pid) }, '“' + (k.title || 'Session') + '”')));
}

// Each prompt and what came of it stand in a box of their own (.cv-turn): the pinned prompt ends with
// its turn, so the next one pushes it up and out. In one flat list every prompt stayed pinned at the
// top, and a long one stuck out under the short one that had taken its place. The box is there for
// CSS only: morph() redraws what is in it piece by piece (data-turn) and motion.ts looks through it.
export function turns(...items: Child[]): Child[] {
  const out: Child[] = [];
  let turn: HTMLElement | null = null;
  for (const n of items) {
    if (n == null || n === false) continue;
    if (n instanceof HTMLElement && n.matches('.cv-user, .tm-you, .cv-hand')) out.push(turn = h('div', { class: 'cv-turn', 'data-turn': n.dataset.key }));
    if (turn) turn.append(n); else out.push(n);
  }
  return out;
}

const pre = (s: string) => h('pre', {}, s);
const diff = (s: string) => h('pre', {}, ...s.split('\n').map(l => h('span', { class: l.startsWith('+ ') || l === '+' ? 'add' : l.startsWith('- ') || l === '-' ? 'del' : l === '…' ? 'gap' : '' }, l + '\n')));

// An open task's conversation on the board. The board redraws its rows whole on every message, so
// this element lives outside that: the row only holds an empty slot, and mount() puts it back
// there with its scroll position after a redraw (data-side: morph() never looks at it).
export type BoxTask = { sid: string | null; pid: string | null; text: string; live: boolean; stage: string | null; fresh?: boolean; term?: Term | null;
  end?: { dot: string; text: string } | null; // where it stands now that it does not work: the last line
  // a session's own page: nothing tells when it goes on in its own window, so it is asked at rest
  // too, and what went wrong is said here
  own?: boolean };
// "Failed · why": the state stands out from its reason
const endLine = (s: string) => { const i = s.indexOf(' · '); return i < 0 ? [h('b', {}, s)] : [h('b', {}, s.slice(0, i)), s.slice(i)]; };

export class ConvBox {
  private list = h('div', { class: 'cv-list', 'data-flow': '' });
  private conv = new ConvList(this.list, () => {
    // opened or closed by the reader: they look at that now, not at the last line
    // (not through keepPlace(): the pressed line is held by toggle() itself, and both at once jumped on a short page)
    // looked at once toggle() is over: what closed leaves a short page at its very end for a moment, and
    // following from there pulled the pressed line away
    this.follow.on = false; this.fill(); queueMicrotask(() => this.scrolled());
  });
  el = h('div', { class: 'cv-box', 'data-side': '', tabindex: '0', role: 'log', 'aria-label': 'The conversation' }, this.list);
  private t: BoxTask;
  private data: Conversation | null = null;
  // opened on a conversation that is still on its way: nothing is shown as if it were all there is
  // (the prompt alone, then everything, looked like a page that loads twice)
  loading: boolean;
  private gone = false; // its transcript is not indexed: only the prompt shows
  private busy = false;
  // a phone (often on a slow line through the relay) gets the last 80 messages first
  private limit = matchMedia('(max-width: 760px)').matches ? 80 : 400;
  private failed: string | null = null; // a session's page: why there is nothing
  private slow = false;
  private slowT = 0;
  private top = 0;
  private follow = new Follow();
  private ro: ResizeObserver;
  private stop: () => void;
  private tock: () => void;

  // onFollow: it started or stopped following the last line (the task's page shows its ↓ button)
  private place: Place;
  // id: its task, for its place after a reload
  constructor(id: string, t: BoxTask, private onFollow: (on: boolean) => void = () => {}, private onReady: () => void = () => {}, private onData: (d: Conversation) => void = () => {}) {
    this.t = t;
    if (t.own) this.slowT = window.setTimeout(() => { if (this.loading) { this.slow = true; this.draw(); } }, 8000);
    this.el.addEventListener('scroll', () => this.scrolled(), { passive: true });
    // a taller prompt box or a picture that loaded: the last line stays in view
    this.ro = new ResizeObserver(() => {
      if (!this.el.isConnected) return;
      this.follow.sized(this.el.scrollHeight, this.el.clientHeight);
      if (this.follow.on) this.el.scrollTop = this.bottom();
    });
    this.ro.observe(this.el); this.ro.observe(this.list);
    this.place = new Place('conv:' + id, this.el, { end: () => this.follow.on, state: () => ({ limit: this.limit, open: this.conv.opened }) });
    // a working one opens at its latest line, unless its place was kept a moment ago (follow.ts)
    if (this.place.was && !this.place.was.end && opensAtEnd(this.place.was, !!t.live, Date.now(), isBack(location.hash))) this.place.drop();
    const was = this.place.was?.s;
    if (was) { this.conv.reopen(was.open); this.limit = Math.max(this.limit, Number(was.limit) || 0); }
    // a run that has just begun has its prompt and nothing else yet: no wait to show
    this.data = keptConv(t.sid, this.limit); this.loading = !!t.sid && !this.data && !t.fresh;
    if (this.place.was && !this.place.was.end) this.follow.on = false; // it was being read further up
    this.stop = every(1500, () => { if ((this.t.live || this.t.own || this.lost) && (this.t.term || (this.beat = !this.beat))) this.load(); });
    // the terminal's clock, by itself: no redraw a second
    this.tock = every(1000, () => { const m = this.t.term && this.list.querySelector('.tm-meta'); if (m) m.textContent = this.meta(); });
    this.draw(); this.load();
    if (this.data) queueMicrotask(() => { if (this.data) this.onData(this.data); });
  }
  private lost = false; // the first answer did not come (a dead line, a busy server): asked again
  private beat = false; // folded, it asks every other time
  private meta() {
    const m = this.t.term;
    return m ? [m.since ? elapsed(Date.now() - m.since) : '', m.note, this.t.stage].filter(Boolean).join(' · ') : '';
  }
  private scrolled() {
    if (!this.el.isConnected) return;
    this.top = this.el.scrollTop;
    if (this.place.coming) return; // on its way back to where it was: not the reader's scroll
    this.follow.scrolled(this.top, this.el.scrollHeight, this.el.clientHeight);
    this.onFollow(this.follow.on);
  }
  // the scroll position of the last line. Not scrollHeight: lines on their way up (a fold that closes)
  // still count in it, and the page went past its end for as long as they moved
  private bottom() {
    const r = this.list.getBoundingClientRect();
    return r.bottom - this.el.getBoundingClientRect().top + this.el.scrollTop + (parseFloat(getComputedStyle(this.el).paddingBottom) || 0) - this.el.clientHeight;
  }
  // to the last line, and follow it from there
  toEnd() { this.follow.on = true; this.onFollow(true); this.el.scrollTo({ top: this.el.scrollHeight, behavior: glide() }); }
  get conversation() { return this.data; }
  get missing() { return this.gone || !this.t.sid; }
  set(t: BoxTask) {
    const was = this.t;
    this.t = t;
    if (was.sid !== t.sid) { this.data = null; this.gone = false; this.conv.reset(); }
    if (was.sid === t.sid && was.live === t.live && was.stage === t.stage && was.text === t.text && was.term?.since === t.term?.since && was.term?.note === t.term?.note && was.end?.dot === t.end?.dot && was.end?.text === t.end?.text) return;
    this.draw(); this.load(); // also once more when it ends: its last words
  }
  mount(slot: Element) {
    if (this.el.parentElement === slot) return;
    const top = this.top, end = this.follow.on;
    slot.append(this.el);
    this.conv.measure();
    this.el.scrollTop = end ? this.el.scrollHeight : top;
    this.place.back();
  }
  dispose() { clearTimeout(this.slowT); this.place.dispose(); this.stop(); this.tock(); this.ro.disconnect(); this.conv.dispose(); this.el.remove(); }

  private async load() {
    const sid = this.t.sid;
    if (!sid || this.busy) return;
    this.busy = true;
    try {
      const r = await api.conversation(sid, this.limit, this.data?.ver || '');
      if (sid !== this.t.sid) return;
      this.gone = false; this.failed = null; this.lost = false;
      const first = this.loading; this.loading = false;
      // reading further up: what is on screen stays, though the server sends a later stretch
      if (!('same' in r)) { this.data = this.follow.on || !this.data ? r : keepRead(this.data, r); keepConv(sid, this.data, this.limit); this.onData(this.data); this.draw(); }
      if (first) this.onReady();
    } catch (e: any) {
      if (sid !== this.t.sid || this.data) return;
      this.lost = e.status !== 404;
      const first = this.loading; this.loading = false;
      if (this.t.own && this.t.fresh && e.status === 404) return; // it has only just been started
      if (e.status === 404) this.gone = true;
      if (this.t.own) this.failed = e.status === 404 ? 'This session is not in Code Tycoon’s index.' : 'Could not load the conversation: ' + e.message;
      if (first || this.gone || this.failed) this.draw();
      if (first) this.onReady();
    }
    finally { this.busy = false; if (sid !== this.t.sid) this.load(); }
  }

  private draw() {
    if (heldBy(this.el, () => this.draw())) return;
    // read further up: the line on screen stays, whatever comes or grows above it
    if (this.follow.on || this.place.coming || !this.el.isConnected) this.fill(); else keepPlace(this.list, () => this.fill());
    this.place.back();
  }
  private again() { return h('button', { class: 'chip cv-again', onclick: () => { this.failed = null; this.slow = false; this.loading = true; this.busy = false; this.draw(); this.load(); } }, 'Try again'); }
  private fill() {
    const d = this.data, more = d ? d.total - d.messages.length : 0, end = this.follow.on, term = !!this.t.term;
    this.el.classList.toggle('term', term);
    if (this.loading) { morph(this.list, h('div', { class: 'cv-wait', 'data-key': 'wait' }, skeleton(5, 'Loading the conversation')),
      this.slow ? h('div', { class: 'cv-none', 'data-key': 'slow' }, 'This is taking a while: the line to your PC is slow, or the session is long.', h('br', {}), this.again()) : null); return; }
    if (this.failed && !d) { morph(this.list, h('div', { class: 'cv-none', 'data-key': 'failed' }, this.failed, this.gone ? null : h('br', {}), this.gone ? null : this.again())); return; }
    morph(this.list,
      more > 0 ? h('button', { class: 'chip cv-earlier', 'data-key': 'more', onclick: () => {
        this.limit += 1000; if (this.data) this.data.ver = ''; const keep = this.el.scrollHeight - this.el.scrollTop;
        this.load().then(() => { this.el.scrollTop = this.el.scrollHeight - keep; });
      } }, `Show earlier messages (${more})`) : null,
      d?.session.source === 'index' ? h('div', { class: 'cv-none', 'data-key': 'src' }, 'This session’s file is gone, deleted before Code Tycoon could keep a copy: only your prompts and its tool calls are left.') : null,
      ...turns(...(d?.messages.length ? this.conv.nodes(d.messages, { from: more, live: this.t.live, pid: this.t.pid, sid: this.t.sid, term, kin: d.from })
        : !this.t.text ? [h('div', { class: 'cv-none', 'data-key': 'none' }, 'Nothing in this session yet.')] : [term ? this.conv.you('first', this.t.text) : this.conv.prompt('first', this.t.text, null)]),
      this.t.live ? null : docCards(this.t.sid, d?.docs),
      ...nextLinks(d?.next, this.t.pid),
      term ? h('div', { class: 'cv-work', 'data-key': 'working' }, thinking(this.t.sid || this.t.text.slice(0, 40), this.t.stage || 'Claude is working on it'), h('span', { class: 'tm-meta' }, this.meta())) :
      this.t.live ? h('div', { class: 'cv-work', 'data-key': 'working' }, thinking(this.t.sid || this.t.text.slice(0, 40), this.t.stage || 'Claude is working on it'), this.t.stage ? h('span', { class: 'cv-stage' }, this.t.stage) : null) :
      this.t.end ? h('div', { class: 'cv-step cv-state ' + this.t.end.dot, 'data-key': 'state' }, ...endLine(this.t.end.text)) : null));
    this.conv.measure();
    if (end && this.el.isConnected) this.el.scrollTop = this.el.scrollHeight;
  }
}
