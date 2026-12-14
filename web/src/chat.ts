// #/p/<project>/chat/<session>: one session read like Claude Code shows it (the VS Code panel,
// the terminal): your prompts in boxes, Claude's replies as Markdown, and each tool call as one
// line ("● Bash  npm test") that unfolds into what went in and what came back.
// No three.js here: the phone uses this page too.
// Below the conversation, a box for the next prompt (Composer): continue this session, or start a
// fresh one with a handoff brief (server/handoff.mjs); Auto picks, and says why before you send.
import './chat.css';
import { api, type Conversation, type ConvMsg, type NextMode, type NextPreview } from './api';
import { h, morph, every, ago, shortTime, autoGrow } from './util';
import { goBack } from './nav';
import { thinking } from './thinking';

type Child = Node | string | null | false;
// a fresh session just started from a Composer: its page shows the wait until the new transcript is indexed
let freshSent: { sid: string; at: number } | null = null;
const takeFresh = (sid: string) => { const f = freshSent; if (f?.sid !== sid) return 0; freshSent = null; return f.at; };

export class ChatView {
  root: HTMLElement;
  private head = h('div', { class: 'ch-head' });
  private list = h('div', { class: 'ch-list' });
  private scroller: HTMLElement;
  private data: Conversation | null = null;
  private limit = 400;
  private openTools = new Set<string>();
  private stop: () => void;
  private busy = false;
  private disposed = false;
  private composer: Composer;
  // a prompt sent from here, until the session shows as working (the transcript lags a little)
  private sentAt = 0;

  constructor(parent: HTMLElement, public pid: string, public sid: string) {
    this.sentAt = takeFresh(sid);
    this.scroller = h('div', { class: 'ch-scroll' }, h('div', { class: 'ch-col' }, this.list));
    this.composer = new Composer(this);
    this.root = h('div', { class: 'chat', role: 'main' }, this.head, this.scroller, this.composer.el);
    parent.appendChild(this.root);
    morph(this.list, this.sentAt ? h('div', { class: 'ch-working' }, thinking(sid, 'Starting the new session')) : h('div', { class: 'ch-empty' }, 'Loading the conversation…'));
    this.load(true);
    this.stop = every(3000, () => this.load(false));
  }

  focusWhenReady(sid: string) {
    if (sid === this.sid) return;
    this.sid = sid; this.sentAt = takeFresh(sid); this.data = null; this.limit = 400; this.openTools.clear(); this.composer.reset();
    this.load(true);
  }

  dispose() { this.disposed = true; this.stop(); this.composer.dispose(); this.root.remove(); }
  get state() { return this.data?.state || null; }
  sent() { this.sentAt = Date.now(); if (this.data) this.render(); this.scroller.scrollTop = this.scroller.scrollHeight; }

  private async load(first: boolean) {
    if (this.busy || this.disposed) return;
    this.busy = true;
    const sid = this.sid;
    try {
      const r = await api.conversation(sid, this.limit, first || !this.data ? '' : this.data.ver);
      if (this.disposed || sid !== this.sid) return;
      if ('same' in r) { if (this.sentAt && Date.now() - this.sentAt > 90e3) { this.sentAt = 0; this.render(); } return; }
      const atEnd = first || this.scroller.scrollHeight - this.scroller.scrollTop - this.scroller.clientHeight < 80;
      this.data = r;
      if (r.state === 'working' || Date.now() - this.sentAt > 90e3) this.sentAt = 0;
      this.render();
      this.composer.sync();
      if (atEnd) this.scroller.scrollTop = this.scroller.scrollHeight;
    } catch (e: any) {
      if (!this.data && this.sentAt && e.status === 404 && Date.now() - this.sentAt < 120e3) morph(this.list, h('div', { class: 'ch-working', 'data-key': 'working' }, thinking(sid, 'Starting the new session')));
      else if (!this.data) morph(this.list, h('div', { class: 'ch-empty' }, e.status === 404 ? 'This session is not in Code Tycoon’s index.' : 'Could not load the conversation: ' + e.message));
    } finally { this.busy = false; }
  }

  private render() {
    const d = this.data!, s = d.session;
    const state = d.state === 'needs-you' ? 'Needs you' : d.state === 'working' ? 'Working' : d.state === 'waiting' ? 'Your turn' : d.state === 'idle' ? 'Idle' : null;
    morph(this.head,
      h('a', { class: 'back', href: '#/p/' + encodeURIComponent(this.pid), title: 'Back', onclick: goBack }, '←'),
      h('div', { class: 'ch-ttl' },
        h('h1', { title: s.title || '' }, s.title || 'Session'),
        h('div', { class: 'ch-sub' }, [s.project, s.branch, s.model?.replace(/^claude-/, ''), s.last ? 'last active ' + ago(s.last) : null].filter(Boolean).join(' · '))),
      state ? h('span', { class: 'chip' + (d.state === 'needs-you' ? ' alarm' : '') }, state) : null,
      h('a', { class: 'chip', href: '#/p/' + encodeURIComponent(this.pid) + '/s/' + encodeURIComponent(s.id), title: 'Follow this session on the project’s city map' }, 'Show in the city'));
    const more = d.total - d.messages.length;
    morph(this.list,
      more > 0 ? h('button', { class: 'chip ch-more', 'data-key': 'more', onclick: () => { this.limit += 1000; const keep = this.scroller.scrollHeight - this.scroller.scrollTop; this.load(true).then(() => { this.scroller.scrollTop = this.scroller.scrollHeight - keep; }); } },
        `Show ${Math.min(more, 1000)} earlier messages (${more} not shown)`) : null,
      s.source === 'index' ? h('div', { class: 'ch-note', 'data-key': 'src' }, 'This session’s transcript is not in Claude Code’s format: only your prompts and its tool calls are shown.') : null,
      !d.messages.length ? h('div', { class: 'ch-empty' }, 'Nothing in this session yet.') : null,
      ...d.messages.map((m, i) => this.msg(m, d.total - d.messages.length + i)),
      d.state === 'working' || this.sentAt ? h('div', { class: 'ch-working', 'data-key': 'working' }, thinking(this.sid, 'Claude is working on it')) : null);
  }

  private msg(m: ConvMsg, i: number): HTMLElement {
    const key = m.k === 'tool' && m.id ? 't:' + m.id : `${m.k}:${i}:${m.ts || 0}`;
    if (m.k === 'user') return h('div', { class: 'ch-user', 'data-key': key },
      h('div', { class: 'ch-bubble' }, ...md(m.text)),
      m.ts ? h('div', { class: 'ch-time' }, (m.queued ? 'queued · ' : '') + shortTime(m.ts)) : null);
    if (m.k === 'note') return h('div', { class: 'ch-note', 'data-key': key }, m.text);
    if (m.k === 'handoff') {
      const open = this.openTools.has(key);
      return h('div', { class: 'ch-user ch-handoff', 'data-key': key },
        h('button', { class: 'ch-hline', 'aria-expanded': String(open), onclick: () => { if (open) this.openTools.delete(key); else this.openTools.add(key); this.render(); } },
          open ? '▾ ' : '▸ ', 'Fresh session with a handoff brief from ', m.from ? h('a', { href: '#/p/' + encodeURIComponent(this.pid) + '/chat/' + encodeURIComponent(m.from), onclick: (e: Event) => e.stopPropagation() }, '“' + (m.title || 'the earlier session') + '”') : '“' + (m.title || 'an earlier session') + '”'),
        open ? h('div', { class: 'ch-brief' }, ...md(m.brief || '(the brief is still being written)')) : null,
        h('div', { class: 'ch-bubble' }, ...md(m.text)),
        m.ts ? h('div', { class: 'ch-time' }, shortTime(m.ts)) : null);
    }
    if (m.k === 'text') return h('div', { class: 'ch-text' + (m.mid ? ' mid' : ' final'), 'data-key': key }, ...md(m.text));
    const open = this.openTools.has(key);
    const pending = m.out == null && !!m.id;
    const toggle = () => { if (this.openTools.has(key)) this.openTools.delete(key); else this.openTools.add(key); this.render(); };
    const has = !!(m.input || m.out);
    return h('div', { class: 'ch-tool' + (m.err ? ' err' : '') + (open ? ' open' : ''), 'data-key': key },
      h('button', { class: 'ch-tline', disabled: !has, 'aria-expanded': has ? String(open) : null, onclick: toggle },
        h('span', { class: 'ch-dot' + (m.err ? ' err' : pending ? ' live' : '') }),
        h('b', {}, m.name), h('span', { class: 'ch-ttxt' }, m.title),
        has ? h('span', { class: 'ch-caret' }, open ? '▾' : '▸') : null),
      !open && m.out && !m.err ? h('div', { class: 'ch-tsum' }, '⎿ ' + summary(m)) : null,
      !open && m.err && m.out ? h('div', { class: 'ch-tsum err' }, '⎿ ' + firstLine(m.out)) : null,
      open ? h('div', { class: 'ch-tbody' },
        m.input ? h('div', { class: 'ch-io' }, h('span', { class: 'ch-lbl' }, 'IN'), code(m.input, m.lang)) : null,
        m.out ? h('div', { class: 'ch-io' }, h('span', { class: 'ch-lbl' }, 'OUT'), code(m.out)) : null) : null);
  }
}

// The box for the next prompt. Built once (never morphed), so typed text survives the 3 s refresh.
const MODE_KEY = 'vz-next-mode';
const MODES: [NextMode, string, string][] = [
  ['auto', 'Auto', 'Code Tycoon picks: continue when your prompt needs this conversation, fresh with a brief otherwise'],
  ['continue', 'Continue', 'One more turn of this same session: keeps every detail, re-reads the whole context'],
  ['fresh', 'Fresh + brief', 'A new session that gets a brief of this one and can search its transcript: small, sharp context'],
];
const label = (m: 'continue' | 'fresh') => m === 'continue' ? 'Continue' : 'Fresh + brief';

class Composer {
  el: HTMLElement;
  private ta: HTMLTextAreaElement;
  private sendBtn: HTMLButtonElement;
  private modes: HTMLElement;
  private hint: HTMLElement;
  private mode: NextMode = (localStorage.getItem(MODE_KEY) as NextMode) || 'auto';
  private pv: NextPreview | null = null;
  private status = '';
  private sending = false;
  private tPreview = 0;
  private tWarm = 0;
  private warmed = '';
  private seq = 0;

  constructor(private view: ChatView) {
    this.ta = h('textarea', { class: 'ch-input', rows: 1, placeholder: 'Next prompt…  (Enter sends, Shift+Enter for a new line)' }) as HTMLTextAreaElement;
    this.sendBtn = h('button', { class: 'ch-send', onclick: () => this.send(), title: 'Send' }, 'Send') as HTMLButtonElement;
    this.modes = h('div', { class: 'ch-modes', role: 'radiogroup', 'aria-label': 'How to send it' });
    this.hint = h('div', { class: 'ch-hint' });
    this.el = h('div', { class: 'ch-compose' }, h('div', { class: 'ch-ccol' },
      h('div', { class: 'ch-cbox' }, this.ta, this.sendBtn),
      h('div', { class: 'ch-cmeta' }, this.modes, this.hint)));
    autoGrow(this.ta);
    this.ta.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !matchMedia('(pointer: coarse)').matches) { e.preventDefault(); this.send(); }
    });
    this.ta.addEventListener('input', () => this.typed());
    this.draw();
    this.preview();
  }

  reset() { this.ta.value = ''; this.pv = null; this.status = ''; this.warmed = ''; this.draw(); this.preview(); }
  dispose() { clearTimeout(this.tPreview); clearTimeout(this.tWarm); }
  // the conversation reloaded: the session may have started or stopped working
  sync() { this.draw(); }

  private typed() {
    this.status = '';
    clearTimeout(this.tPreview); clearTimeout(this.tWarm);
    this.tPreview = window.setTimeout(() => this.preview(), 500);
    // fresh looks likely: have the brief written while the user is still typing
    const v = this.ta.value.trim();
    if (this.mode !== 'continue' && v.length >= 12) this.tWarm = window.setTimeout(() => { if (this.warmed !== this.view.sid) { this.warmed = this.view.sid; this.preview(true); } }, 1500);
    this.draw();
  }

  private async preview(warm = false) {
    const n = ++this.seq, sid = this.view.sid;
    try {
      const p = await api.nextPreview(sid, this.ta.value, warm);
      if (n === this.seq && sid === this.view.sid) { this.pv = p.error ? null : p; this.draw(); }
    } catch { /* a session that isn't indexed yet: no hint */ }
  }

  private setMode(m: NextMode) { this.mode = m; localStorage.setItem(MODE_KEY, m); this.draw(); }

  // what pressing Send would do now
  private resolved(): 'continue' | 'fresh' | null {
    if (this.mode !== 'auto') return this.mode;
    return this.pv ? this.pv.mode : null;
  }

  private draw() {
    const pv = this.pv, r = this.resolved(), working = this.view.state === 'working' || this.view.state === 'needs-you';
    const running = pv?.run?.state === 'running' && pv.run.mode === 'continue';
    const noResume = pv && !pv.canResume;
    morph(this.modes, ...MODES.map(([m, l, t]) => h('button', {
      class: 'ch-mode' + (this.mode === m ? ' on' : ''), role: 'radio', 'aria-checked': String(this.mode === m), title: t,
      disabled: m === 'continue' && !!noResume, onclick: () => this.setMode(m),
    }, l)));
    const blockContinue = r === 'continue' && (working || running);
    let hint: string;
    if (this.status) hint = this.status;
    else if (noResume && this.mode === 'continue') hint = 'This session can’t be resumed from here: send it as a fresh session.';
    else if (blockContinue) hint = 'The session is busy right now: wait for it, or send this as Fresh + brief.';
    else if (this.mode === 'auto') hint = pv ? `Auto → ${label(pv.mode)}: ${pv.why}${pv.sure || !this.ta.value.trim() ? '' : ' (a quick model check decides when you send)'}` : 'Auto picks Continue or Fresh + brief when you send.';
    else if (this.mode === 'fresh') hint = 'A new session gets a brief of this one and the path of its transcript.';
    else hint = 'One more turn of this session' + (pv?.ctx ? `, with ${Math.round(pv.ctx / 1000)}k tokens of context.` : '.');
    // sending: the POST can take a while on a slow line (and Fresh writes a brief first)
    if (this.sending) morph(this.hint, thinking('send:' + this.view.sid, 'Sending your prompt'), this.status ? h('span', { class: 'ch-hint-after' }, ' ' + this.status) : null);
    else this.hint.textContent = hint;
    this.hint.classList.toggle('warn', !!(blockContinue || (noResume && this.mode === 'continue')));
    this.sendBtn.disabled = this.sending || !this.ta.value.trim() || blockContinue || !!(noResume && this.mode === 'continue');
    this.sendBtn.textContent = this.sending ? 'Sending…' : r ? (r === 'continue' ? 'Continue' : 'Start fresh') : 'Send';
  }

  private async send() {
    const prompt = this.ta.value.trim();
    if (!prompt || this.sending || this.sendBtn.disabled) return;
    this.sending = true; this.status = this.mode === 'continue' ? '' : 'Writing the handoff brief and starting the new session…'; this.draw();
    try {
      const r = await api.sendNext(this.view.sid, prompt, this.mode);
      this.ta.value = ''; this.ta.dispatchEvent(new Event('input'));
      if (r.mode === 'fresh' && r.sid) { freshSent = { sid: r.sid, at: Date.now() }; location.hash = '#/p/' + encodeURIComponent(this.view.pid) + '/chat/' + encodeURIComponent(r.sid); return; }
      if (r.mode === 'continue') this.view.sent();
      this.status = r.mode === 'continue' ? `Sent to this session (${r.why}).` : 'Started a fresh session with a brief: it shows in the project when it has run.';
    } catch (e: any) {
      this.status = 'Not sent: ' + e.message;
    } finally {
      this.sending = false; this.draw();
      this.preview();
    }
  }
}

const firstLine = (s: string) => { const l = s.split('\n').find(x => x.trim()) || ''; return l.length > 140 ? l.slice(0, 140) + '…' : l; };
function summary(m: Extract<ConvMsg, { k: 'tool' }>) {
  const out = m.out || '', n = out.split('\n').length;
  if (m.name === 'Read') return `Read ${n} line${n === 1 ? '' : 's'}`;
  if (m.name === 'Edit' || m.name === 'MultiEdit' || m.name === 'Write') return firstLine(out) || 'Done';
  if (m.name === 'Grep' || m.name === 'Glob') return n > 1 ? `${n} lines` : firstLine(out);
  return n > 1 ? `${firstLine(out)}  (+${n - 1} lines)` : firstLine(out);
}

function code(s: string, lang?: string) {
  if (lang === 'diff') return h('pre', { class: 'ch-pre diff' }, ...s.split('\n').map(l => h('span', { class: l.startsWith('+ ') ? 'add' : l.startsWith('- ') ? 'del' : '' }, l + '\n')));
  return h('pre', { class: 'ch-pre' }, s);
}

// Markdown as DOM, never as HTML: fenced code, headings, lists, quotes, tables, paragraphs,
// and inline **bold**, *italic*, `code` and [links](url).
export function md(src: string): Node[] {
  const out: Node[] = [], lines = src.replace(/\r\n/g, '\n').split('\n');
  const isTable = (l: string) => /^\s*\|.*\|\s*$/.test(l);
  const isList = (l: string) => /^\s*([-*+]|\d+[.)])\s+/.test(l);
  for (let i = 0; i < lines.length;) {
    const l = lines[i];
    const fence = /^\s*(```+|~~~+)\s*(\S*)/.exec(l);
    if (fence) {
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) body.push(lines[i]);
      i++;
      out.push(h('pre', { class: 'ch-pre' + (fence[2] === 'diff' ? ' diff' : '') }, ...(fence[2] === 'diff'
        ? body.map(b => h('span', { class: b.startsWith('+') ? 'add' : b.startsWith('-') ? 'del' : '' }, b + '\n')) : [body.join('\n')])));
      continue;
    }
    if (!l.trim()) { i++; continue; }
    const hd = /^(#{1,6})\s+(.*)$/.exec(l);
    if (hd) { out.push(h(hd[1].length <= 2 ? 'h3' : 'h4', {}, ...inline(hd[2]))); i++; continue; }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(l)) { out.push(h('hr', {})); i++; continue; }
    if (isTable(l)) {
      const rows: string[][] = [];
      for (; i < lines.length && isTable(lines[i]); i++) if (!/^\s*\|[\s:|-]+\|\s*$/.test(lines[i])) rows.push(lines[i].trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim()));
      out.push(h('div', { class: 'ch-tblw' }, h('table', {}, ...rows.map((r, k) => h('tr', {}, ...r.map(c => h(k ? 'td' : 'th', {}, ...inline(c))))))));
      continue;
    }
    if (/^\s*>/.test(l)) {
      const q: string[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) q.push(lines[i].replace(/^\s*>\s?/, ''));
      out.push(h('blockquote', {}, ...md(q.join('\n'))));
      continue;
    }
    if (isList(l)) {
      // items at this indent; deeper lines (a nested list, a continuation) belong to the item above
      const ordered = /^\s*\d/.test(l), base = l.search(/\S/);
      const items: { text: string; sub: string[] }[] = [];
      for (; i < lines.length; i++) {
        const x = lines[i], ind = x.search(/\S/);
        if (ind < 0) { if (i + 1 < lines.length && lines[i + 1].search(/\S/) > base && items.length) { items[items.length - 1].sub.push(''); continue; } break; }
        if (ind <= base && isList(x)) items.push({ text: x.replace(/^\s*([-*+]|\d+[.)])\s+/, ''), sub: [] });
        else if (ind > base && items.length) {
          const it = items[items.length - 1];
          if (!it.sub.length && !isList(x)) it.text += ' ' + x.trim(); else it.sub.push(x.slice(Math.min(ind, base + 2)));
        } else break;
      }
      const start = ordered ? parseInt(l.trim(), 10) : 1;
      out.push(h(ordered ? 'ol' : 'ul', start > 1 ? { start } : {}, ...items.map(t => h('li', {}, ...inline(t.text), ...(t.sub.length ? md(t.sub.join('\n')) : [])))));
      continue;
    }
    const para: string[] = [];
    for (; i < lines.length && lines[i].trim() && !/^\s*(```|~~~|#{1,6}\s|>)/.test(lines[i]) && !isTable(lines[i]) && !isList(lines[i]); i++) para.push(lines[i]);
    const p = h('p', {});
    para.forEach((t, k) => { if (k) p.appendChild(h('br', {})); inline(t).forEach(n => { if (n) p.append(n); }); });
    out.push(p);
  }
  return out;
}

function inline(s: string): Child[] {
  return s.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^)\s]+\)|(?<![\w*])\*[^*\n]+\*(?![\w*]))/).map(p => {
    if (!p) return null;
    if (p.length > 2 && p.startsWith('`') && p.endsWith('`')) return h('code', {}, p.slice(1, -1));
    if (p.length > 4 && p.startsWith('**') && p.endsWith('**')) return h('b', {}, p.slice(2, -2));
    const a = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(p);
    if (a) return /^https?:\/\//.test(a[2]) ? h('a', { href: a[2], target: '_blank', rel: 'noopener' }, a[1]) : h('span', { class: 'ch-link', title: a[2] }, a[1]);
    if (p.length > 2 && p.startsWith('*') && p.endsWith('*')) return h('i', {}, p.slice(1, -1));
    return document.createTextNode(p);
  });
}
