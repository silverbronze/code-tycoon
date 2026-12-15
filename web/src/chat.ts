// #/p/<project>/chat/<session>: one session read like Claude Code shows it (the VS Code panel,
// the terminal): your prompts in boxes, Claude's replies as Markdown, and each tool call as one
// line ("● Bash  npm test") that unfolds into what went in and what came back.
// No three.js here: the phone uses this page too.
// Below the conversation, a box for the next prompt (Composer): continue this session, or start a
// fresh one with a handoff brief (server/handoff.mjs); Auto picks, and says why before you send.
import './chat.css';
import { replyBar } from './phonelist';
import { PermCard } from './permcard';
import { permSwitch, nextPerm, type PermMode } from './permswitch';
import { api, live, type Reply, type Conversation, type ConvMsg, type NextMode, type NextPreview } from './api';
import { h, morph, every, ago, shortTime, autoGrow } from './util';
import { goBack } from './nav';
import { thinking } from './thinking';
import { attachable, attachButton, clearFiles, promptOf, uploading } from './attach';

type Child = Node | string | null | false;
// a fresh session just started from a Composer: its page shows the wait until the new transcript is indexed
let freshSent: { sid: string; at: number } | null = null;
const takeFresh = (sid: string) => { const f = freshSent; if (f?.sid !== sid) return 0; freshSent = null; return f.at; };

export class ChatView {
  root: HTMLElement;
  // the header's content is redrawn; the mic's spot (voice.ts docks it there) sits outside it,
  // or each redraw would take the mic out and it would blink back a second later
  private head = h('div', { class: 'ch-hmain' });
  // a finished turn's reply, with the to-do card's OK and Commit / Merge (replies.mjs)
  private replyEl = h('div', { class: 'ch-reply' });
  private reply: Reply | null = null;
  private replyMsg = '';
  private replyBusy = false;
  private replyAt = 0;
  private list = h('div', { class: 'ch-list' });
  private scroller: HTMLElement;
  private data: Conversation | null = null;
  // a phone (often on a slow line through the relay) gets the last 80 messages first; "Show
  // earlier" brings the rest
  private first = matchMedia('(max-width: 760px)').matches ? 80 : 400;
  private limit = this.first;
  private slowTimer = 0;
  private offViewport = () => {};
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
    this.root = h('div', { class: 'chat', role: 'main' }, h('div', { class: 'ch-head' }, this.head, h('span', { class: 'vc-slot' })), this.scroller, this.replyEl, this.permEl, this.composer.el);
    parent.appendChild(this.root);
    this.waiting();
    this.load(true);
    this.offViewport = fitKeyboard(this.root);
    this.loadReply();
    const tick = every(3000, () => { this.load(false); if (this.perm || this.sentAt || this.state === 'working' || this.state === 'needs-you') this.loadPerms(); });
    const off = live.on(m => { if (m.type === 'perms') this.loadPerms(); });
    this.stop = () => { tick(); off(); };
    this.loadPerms();
  }

  focusWhenReady(sid: string) {
    if (sid === this.sid) return;
    this.sid = sid; this.sentAt = takeFresh(sid); this.data = null; this.limit = this.first; this.openTools.clear(); this.composer.reset();
    this.waiting();
    this.load(true);
    this.reply = null; this.replyMsg = ''; this.drawReply(); this.loadReply();
    this.perm = null; this.permEl.replaceChildren(); this.loadPerms();
  }

  dispose() { this.disposed = true; this.stop(); clearTimeout(this.slowTimer); this.offViewport(); this.composer.dispose(); this.root.remove(); }

  // Until the conversation arrives: the header with its back button and a moving "loading" line,
  // never a blank page. A slow answer says so after a while and offers to try again.
  private waiting() {
    clearTimeout(this.slowTimer);
    morph(this.head, this.back(), h('div', { class: 'ch-ttl' }, h('h1', {}, 'Session'), h('div', { class: 'ch-sub' }, 'Loading…')));
    morph(this.list, h('div', { class: 'ch-working ch-loading', 'data-key': 'working' }, thinking(this.sid, this.sentAt ? 'Starting the new session' : 'Loading the conversation')));
    this.slowTimer = window.setTimeout(() => {
      if (this.data || this.disposed || this.sentAt) return;
      morph(this.list, h('div', { class: 'ch-working ch-loading', 'data-key': 'working' }, thinking(this.sid, 'Loading the conversation')),
        h('div', { class: 'ch-empty', 'data-key': 'slow' }, 'This is taking a while: the line to your PC is slow, or the session is long.', h('br', {}), this.retry()));
    }, 8000);
  }
  private retry() { return h('button', { class: 'chip ch-retry', onclick: () => { this.busy = false; this.waiting(); this.load(true); } }, 'Try again'); }
  private back() { return h('a', { class: 'back', href: '#/p/' + encodeURIComponent(this.pid), title: 'Back', 'aria-label': 'Back', onclick: goBack }, '←'); }
  get state() { return this.data?.state || null; }
  sent() { this.sentAt = Date.now(); if (this.data) this.render(); this.scroller.scrollTop = this.scroller.scrollHeight; }

  private async load(first: boolean) {
    if (this.busy || this.disposed) return;
    this.busy = true;
    const sid = this.sid;
    try {
      const r = await api.conversation(sid, this.limit, first || !this.data ? '' : this.data.ver);
      if (this.disposed || sid !== this.sid) return;
      clearTimeout(this.slowTimer);
      if ('same' in r) { if (this.sentAt && Date.now() - this.sentAt > 90e3) { this.sentAt = 0; this.render(); } return; }
      const atEnd = first || this.scroller.scrollHeight - this.scroller.scrollTop - this.scroller.clientHeight < 80;
      this.data = r;
      if (r.state === 'working' || Date.now() - this.sentAt > 90e3) this.sentAt = 0;
      this.render();
      this.composer.sync();
      if (r.state !== 'working' && r.state !== 'needs-you') this.loadReply();
      if (atEnd) this.scroller.scrollTop = this.scroller.scrollHeight;
    } catch (e: any) {
      if (!this.data && this.sentAt && e.status === 404 && Date.now() - this.sentAt < 120e3) morph(this.list, h('div', { class: 'ch-working', 'data-key': 'working' }, thinking(sid, 'Starting the new session')));
      else if (!this.data) { clearTimeout(this.slowTimer); morph(this.list, h('div', { class: 'ch-empty' }, e.status === 404 ? 'This session is not in Code Tycoon’s index.' : 'Could not load the conversation: ' + e.message, e.status === 404 ? null : h('br', {}), e.status === 404 ? null : this.retry())); }
    } finally { this.busy = false; }
  }

  // what Claude asks in this session right now, above the prompt box as in VS Code; one at a time,
  // the oldest first
  private permEl = h('div', { class: 'ch-perm', 'aria-live': 'polite' });
  private perm: PermCard | null = null;
  private async loadPerms() {
    const sid = this.sid;
    let p;
    try { p = (await api.perms()).perms.find(x => x.sid === sid); } catch { return; }
    if (this.disposed || sid !== this.sid) return;
    if (!p) { this.perm = null; this.permEl.replaceChildren(); return; }
    if (this.perm?.p.id === p.id) { this.perm.update(p); return; }
    const id = p.id;
    const card: PermCard = new PermCard(p, b => {
      this.permEl.replaceChildren();
      api.answerPerm(id, b).then(() => this.loadPerms(), e => { if (this.perm === card) { this.permEl.replaceChildren(card.el); card.fail(e.message); } });
    });
    this.perm = card;
    this.permEl.replaceChildren(card.el);
    // the number keys answer it, unless the user is typing something
    const a = document.activeElement as HTMLTextAreaElement | null;
    if ((!a || a === document.body || (this.root.contains(a) && !a.value)) && !matchMedia('(pointer: coarse)').matches) card.focus();
  }

  // the reply waiting on this session, if any (the conversation changed: it may have just finished)
  private async loadReply() {
    if (Date.now() - this.replyAt < 2000) return;
    this.replyAt = Date.now();
    const sid = this.sid;
    try {
      const list = (await api.replies()).replies;
      if (this.disposed || sid !== this.sid) return;
      this.reply = list.find(r => r.sid === sid) || null;
    } catch { return; }
    this.drawReply();
  }
  private drawReply() {
    const r = this.reply;
    if (!r) { morph(this.replyEl, this.replyMsg ? h('div', { class: 'ch-rline' }, this.replyMsg) : null); return; }
    const bar = replyBar(r.merge);
    const act = async (action: 'ok' | 'merge') => {
      if (this.replyBusy) return;
      this.replyBusy = true; this.replyMsg = action === 'merge' ? 'Merging…' : '';
      // OK answers at once; the bar comes back with the error if the server says no
      if (action === 'ok') { this.reply = null; this.replyMsg = 'Marked as seen.'; }
      this.drawReply();
      try {
        const res = await api.replyAction(r.sid, action);
        if (action !== 'ok') this.replyMsg = res.done || 'Done.';
      } catch (e) { if (action === 'ok') this.reply = r; this.replyMsg = 'Not done: ' + (e as Error).message; }
      this.replyBusy = false; this.replyAt = 0;
      this.drawReply(); this.loadReply();
    };
    morph(this.replyEl, h('div', { class: 'ch-rcol' },
      h('span', { class: 'ch-rline', title: bar.line }, this.replyMsg || 'Finished · ' + bar.line),
      bar.merge ? h('button', { class: 'chip', disabled: this.replyBusy || r.merging, onclick: () => act('merge') }, r.merging ? 'Merging…' : bar.merge) : null,
      h('button', { class: 'chip go', disabled: this.replyBusy, title: 'Seen: take it off your to-do', onclick: () => act('ok') }, 'OK')));
  }

  private render() {
    const d = this.data!, s = d.session;
    const state = d.state === 'needs-you' ? 'Needs you' : d.state === 'working' ? 'Working' : d.state === 'waiting' ? 'Your turn' : d.state === 'idle' ? 'Idle' : null;
    morph(this.head,
      this.back(),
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
  // phone: the three modes hide behind one button that names the current one
  private modeBtn: HTMLButtonElement;
  private modesOpen = false;
  private meta: HTMLElement;
  private hint: HTMLElement;
  // the permissions mode of what is sent from here; the server keeps it per session
  private perm: PermMode | null = null;
  private permBox = h('span', { class: 'ch-permbox' });
  private mode: NextMode = (localStorage.getItem(MODE_KEY) as NextMode) || 'auto';
  private pv: NextPreview | null = null;
  private status = '';
  private sending = false;
  private tPreview = 0;
  private tWarm = 0;
  private warmed = '';
  private seq = 0;

  constructor(private view: ChatView) {
    this.ta = h('textarea', { class: 'ch-input', rows: 1, enterkeyhint: 'send', placeholder: matchMedia('(pointer: coarse)').matches ? 'Next prompt…' : 'Next prompt…  (Enter sends, Shift+Enter for a new line)' }) as HTMLTextAreaElement;
    this.sendBtn = h('button', { class: 'ch-send', onclick: () => this.send(), title: 'Send' }, 'Send') as HTMLButtonElement;
    this.modes = h('div', { class: 'ch-modes', role: 'radiogroup', 'aria-label': 'How to send it' });
    this.hint = h('div', { class: 'ch-hint' });
    this.modeBtn = h('button', { class: 'ch-modebtn', 'aria-haspopup': 'true', 'aria-expanded': 'false', title: 'How to send it', onclick: () => { this.modesOpen = !this.modesOpen; this.draw(); } }) as HTMLButtonElement;
    this.meta = h('div', { class: 'ch-cmeta' }, this.permBox, this.modeBtn, this.modes, this.hint);
    this.ta.addEventListener('keydown', e => { if (e.key === 'Tab' && e.shiftKey) { e.preventDefault(); this.setPerm(nextPerm(this.perm || 'full')); } });
    this.setPerm(null);
    this.el = h('div', { class: 'ch-compose' }, h('div', { class: 'ch-ccol' },
      h('div', { class: 'ch-cbox' }, this.ta, attachButton(() => this.ta, 'ch-attach'), this.sendBtn), this.meta));
    attachable(this.el);
    autoGrow(this.ta);
    this.ta.addEventListener('keydown', e => {
      // touch keyboards too: their Enter key says "send" (enterkeyhint), so it must not add a line
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); this.send(); }
    });
    this.ta.addEventListener('input', () => this.typed());
    this.draw();
    this.preview();
  }

  private setPerm(m: PermMode | null) { this.perm = m; this.permBox.replaceChildren(permSwitch(m || 'full', x => this.setPerm(x), { scope: 'for the prompts you send from here' })); }
  reset() { this.setPerm(null); this.ta.value = ''; clearFiles(this.ta); this.pv = null; this.status = ''; this.warmed = ''; this.draw(); this.preview(); }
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
      if (n === this.seq && sid === this.view.sid) { this.pv = p.error ? null : p; if (!this.perm && p.perm) this.setPerm(p.perm); this.draw(); }
    } catch { /* a session that isn't indexed yet: no hint */ }
  }

  private setMode(m: NextMode) { this.mode = m; this.modesOpen = false; localStorage.setItem(MODE_KEY, m); this.draw(); }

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
    this.modeBtn.textContent = (MODES.find(([m]) => m === this.mode)?.[1] || 'Auto') + (this.modesOpen ? ' ▴' : ' ▾');
    this.modeBtn.setAttribute('aria-expanded', String(this.modesOpen));
    this.meta.classList.toggle('open', this.modesOpen);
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
    this.sendBtn.disabled = this.sending || !promptOf(this.ta) || blockContinue || !!(noResume && this.mode === 'continue');
    this.sendBtn.textContent = this.sending ? 'Sending…' : r ? (r === 'continue' ? 'Continue' : 'Start fresh') : 'Send';
  }

  private async send() {
    const prompt = promptOf(this.ta);
    if (!prompt || this.sending || this.sendBtn.disabled) return;
    if (uploading(this.ta)) { this.status = 'Wait a moment: a file is still uploading.'; this.draw(); return; }
    this.sending = true; this.status = this.mode === 'continue' ? '' : 'Writing the handoff brief and starting the new session…'; this.draw();
    try {
      const r = await api.sendNext(this.view.sid, prompt, this.mode, this.perm || 'full');
      this.ta.value = ''; clearFiles(this.ta); this.ta.dispatchEvent(new Event('input'));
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

// Phones: when the keyboard opens, iOS keeps the layout the same height and scrolls the whole
// page up under it (the header goes off screen, the page jumps). Size the page to what is
// visible instead, so the prompt box sits right above the keyboard and nothing else moves.
function fitKeyboard(root: HTMLElement) {
  const vv = window.visualViewport;
  if (!vv || !matchMedia('(pointer: coarse)').matches) return () => {};
  const fit = () => {
    const kb = innerHeight - vv.height > 80; // a keyboard, not just the address bar
    root.style.height = kb ? vv.height + 'px' : '';
    root.style.bottom = kb ? 'auto' : '';
    root.style.transform = kb && vv.offsetTop ? `translateY(${vv.offsetTop}px)` : '';
  };
  vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit);
  return () => { vv.removeEventListener('resize', fit); vv.removeEventListener('scroll', fit); };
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
