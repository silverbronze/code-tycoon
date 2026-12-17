// #/p/<project>/chat/<session>: one session read like Claude Code's VS Code panel shows it
// (conv.ts draws the messages, the board's open tasks use the same).
// No three.js here: the phone uses this page too.
// Below the conversation, a box for the next prompt (Composer): continue this session, or start a
// fresh one with a handoff brief (server/handoff.mjs); Auto picks, and says why before you send.
import './chat.css';
import { replyBar } from './phonelist';
import { PermCard, aimLine } from './permcard';
import { aimOf, permBar, wantAfter } from './answer';
import { permSwitch, nextPerm, type PermMode } from './permswitch';
import { api, live, type Reply, type Conversation, type NextMode, type NextPreview } from './api';
import { arrow, h, morph, every, ago, autoGrow, keepPlace, heldBy } from './util';
import { keepRead } from './convfold';
import { keepConv, keptConv } from './convcache';
import { looking, markRead } from './unread';
import { isSend, sendTip, SEND_KEY } from './enter';
import { titleTab } from './tabs';
import { keepDraft, stash, unstash } from './drafts';
import { moving, opening, showEl } from './motion';
import { GitChip } from './gitchip';
import { ConvList, docCards, turns } from './conv';
import { Place } from './place';
import { goBack } from './nav';
import { isPhone } from './phonemq';
import { thinking } from './thinking';
import { attachable, attachButton, clearFiles, notReady, promptOf } from './attach';

// a fresh session just started from a Composer: its page shows the wait until the new transcript is indexed
let freshSent: { sid: string; at: number } | null = null;
const takeFresh = (sid: string) => { const f = freshSent; if (f?.sid !== sid) return 0; freshSent = null; return f.at; };

export class ChatView {
  root: HTMLElement;
  // Only a phone has a header, its way back. On the desktop the conversation starts at the top of
  // the tab (the user asked: no bars above a session); what the header said is at the foot.
  phone = isPhone(); // main.ts makes the page anew when that changes
  // the header's content is redrawn; the mic's spot (voice.ts docks it there) sits outside it,
  // or each redraw would take the mic out and it would blink back a second later
  private head = h('div', { class: 'ch-hmain' });
  // a finished turn's reply, with the home card's OK and Commit / Merge (replies.mjs)
  private replyEl = h('div', { class: 'ch-reply' });
  private reply: Reply | null = null;
  private replyMsg = '';
  private replyBusy = false;
  private replyAt = 0;
  private list = h('div', { class: 'ch-list', 'data-flow': '' });
  private scroller: HTMLElement;
  private data: Conversation | null = null;
  // a phone (often on a slow line through the relay) gets the last 80 messages first; "Show
  // earlier" brings the rest
  private first = matchMedia('(max-width: 760px)').matches ? 80 : 400;
  private limit = this.first;
  private slowTimer = 0;
  private offViewport = () => {};
  // at the latest message: new ones, the keyboard or a growing prompt box keep it in view
  private atEnd = true;
  private fit: ResizeObserver;
  private upBtn = h('button', { hidden: true, title: 'To the start', 'aria-label': 'To the start of the conversation', onclick: () => this.scroller.scrollTo({ top: 0 }) }, '↑');
  private downBtn = h('button', { hidden: true, title: 'To the latest', 'aria-label': 'To the latest message', onclick: () => this.toEnd() }, '↓');
  private conv = new ConvList(this.list, () => { this.render(); this.scrolled(); });
  private place: Place;
  private stop: () => void;
  private busy = false;
  private disposed = false;
  private composer: Composer;
  // its folder's git status: at the foot on the desktop, under the header on a phone
  git: GitChip;
  private ready: (content?: HTMLElement) => void;
  private replyCame: Promise<void> = Promise.resolve();
  // a prompt sent from here, until the session shows as working (the transcript lags a little)
  private sentAt = 0;

  constructor(parent: HTMLElement, public pid: string, public sid: string) {
    this.sentAt = takeFresh(sid);
    this.scroller = h('div', { class: 'ch-scroll' }, h('div', { class: 'ch-col' }, this.list));
    this.scroller.addEventListener('scroll', () => this.scrolled(), { passive: true });
    this.fit = new ResizeObserver(() => { if (this.atEnd) this.toEnd(); else this.scrolled(); });
    this.fit.observe(this.scroller);
    this.place = this.kept();
    this.git = new GitChip(trees => api.git({ sid: this.sid }, trees));
    this.composer = new Composer(this);
    this.root = h('div', { class: 'chat', role: 'main' }, this.phone ? h('div', { class: 'ch-head' }, this.head, h('span', { class: 'vc-slot' }), h('div', { class: 'ch-git' }, this.git.el)) : null, this.scroller, h('div', { class: 'ch-jump' }, h('div', {}, this.upBtn, this.downBtn)), this.replyEl, this.permEl, this.composer.el);
    this.ready = opening(this.root);
    parent.appendChild(this.root);
    this.waiting();
    this.load(true); // asked first, so nothing else is ahead of it
    this.replyCame = this.loadReply();
    this.offViewport = fitKeyboard(this.root);
    const tick = every(3000, () => { this.load(false); if (this.perm || this.sentAt || this.state === 'working' || this.state === 'needs-you') this.loadPerms(); });
    const off = live.on(m => {
      if (m.type === 'perms') this.loadPerms();
      if (m.type === 'replies') { this.replyAt = 0; this.loadReply(); }
    });
    this.stop = () => { tick(); off(); };
    this.loadPerms();
  }

  // back on this session: where it was read, with what was open
  private kept() {
    const p = new Place('chat:' + this.sid, this.scroller, { end: () => this.atEnd, state: () => ({ limit: this.limit, open: this.conv.opened }) });
    if (p.was?.s) { this.conv.reopen(p.was.s.open); this.limit = Math.max(this.limit, Number(p.was.s.limit) || 0); }
    if (p.coming) this.atEnd = false;
    return p;
  }

  focusWhenReady(sid: string) {
    if (sid === this.sid) return;
    this.ready(); this.ready = opening(this.root); // first: what is emptied below must not fly out over the next one
    this.place.dispose();
    this.sid = sid; this.sentAt = takeFresh(sid); this.data = null; this.limit = this.first; this.conv.reset(); this.composer.reset(); this.atEnd = true;
    this.place = this.kept();
    this.waiting();
    this.reply = null; this.replyMsg = ''; this.replyAt = 0; this.drawReply();
    this.busy = false; this.load(true); this.replyCame = this.loadReply(); this.git.reset();
    this.perm = null; this.permEl.replaceChildren(); this.loadPerms();
  }

  dispose() { this.disposed = true; this.place.dispose(); this.stop(); clearTimeout(this.slowTimer); this.fit.disconnect(); this.offViewport(); this.conv.dispose(); this.composer.dispose(); this.git.dispose(); this.root.remove(); }

  private toEnd() { this.scroller.scrollTop = this.scroller.scrollHeight; this.atEnd = true; this.scrolled(); }
  private scrolled() {
    if (this.place?.coming) return; // not there yet: what is on screen now is not what is read
    const s = this.scroller, below = s.scrollHeight - s.scrollTop - s.clientHeight;
    this.atEnd = below < 80;
    showEl(this.upBtn, s.scrollTop >= s.clientHeight);
    showEl(this.downBtn, below >= s.clientHeight / 2);
  }

  // Until the conversation arrives: the header with its back button and a moving "loading" line,
  // never a blank page. A slow answer says so after a while and offers to try again.
  // One that was open a moment ago is here at once, as it was; load() brings what is new.
  private waiting() {
    clearTimeout(this.slowTimer);
    const kept = this.sentAt ? null : keptConv(this.sid, this.limit);
    if (kept) {
      this.data = kept; this.render(); this.composer.sync();
      if (this.atEnd) this.toEnd(); else { this.place.back(); this.scrolled(); }
      this.ready(this.list);
      return;
    }
    morph(this.head, this.back(), h('div', { class: 'ch-ttl' }, h('h1', {}, 'Session'), h('div', { class: 'ch-sub' }, '\u00a0')));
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
  city() { return h('a', { class: 'chip', href: '#/p/' + encodeURIComponent(this.pid) + '/s/' + encodeURIComponent(this.sid), title: 'Follow this session on the project’s city map' }, 'Show in the city'); }
  sent() { this.sentAt = Date.now(); if (this.data) this.render(); this.toEnd(); }

  // Read once it is on screen and has finished (unread.ts). The desktop's sidebar does it there.
  private seenAt = '';
  private see(state: string | null) {
    if (state === 'working' || state === 'needs-you') { this.seenAt = ''; return; }
    if (!this.phone || this.seenAt === this.sid || !looking()) return;
    this.seenAt = this.sid; markRead([], [this.sid]);
  }

  private async load(first: boolean) {
    if (this.busy || this.disposed) return;
    this.busy = true;
    const sid = this.sid;
    try {
      const r = await api.conversation(sid, this.limit, !this.data ? '' : this.data.ver);
      if (this.disposed || sid !== this.sid) return;
      clearTimeout(this.slowTimer);
      this.see('same' in r ? this.data!.state : r.state);
      if ('same' in r) { if (this.sentAt && Date.now() - this.sentAt > 90e3) { this.sentAt = 0; this.render(); } return; }
      // what stands under the conversation comes with it, or its arrival pushes the last lines up
      if (!this.data) { await Promise.race([this.replyCame, new Promise(res => setTimeout(res, 120))]); if (this.disposed || sid !== this.sid) return; }
      if (!first && heldBy(this.root, () => this.load(false))) return; // being scrolled: asked again once it rests
      const atEnd = !this.place.coming && (first || this.atEnd);
      // reading further up: what is on screen stays, though the server now sends a later stretch
      const was = this.data?.state;
      this.data = atEnd || !this.data ? r : keepRead(this.data, r);
      keepConv(sid, this.data, this.limit);
      if (was && was !== r.state) this.git.load();
      if (r.state === 'working' || Date.now() - this.sentAt > 90e3) this.sentAt = 0;
      if (atEnd) this.render(); else keepPlace(this.list, () => this.render());
      this.composer.sync();
      if (r.state !== 'working' && r.state !== 'needs-you') this.loadReply();
      if (atEnd) this.toEnd(); else { this.place.back(); this.scrolled(); }
      this.ready(this.list);
    } catch (e: any) {
      if (!this.data && this.sentAt && e.status === 404 && Date.now() - this.sentAt < 120e3) morph(this.list, h('div', { class: 'ch-working', 'data-key': 'working' }, thinking(sid, 'Starting the new session')));
      else if (!this.data) { clearTimeout(this.slowTimer); morph(this.list, h('div', { class: 'ch-empty' }, e.status === 404 ? 'This session is not in Code Tycoon’s index.' : 'Could not load the conversation: ' + e.message, e.status === 404 ? null : h('br', {}), e.status === 404 ? null : this.retry())); this.ready(this.list); }
    } finally { if (sid === this.sid) this.busy = false; }
  }

  // what Claude asks in this session right now, above the prompt box as in VS Code; one at a time,
  // the oldest first. It is answered in the prompt box (Composer.asks), which the card has none of
  private permEl = h('div', { class: 'ch-perm', 'aria-live': 'polite' });
  private perm: PermCard | null = null;
  private async loadPerms() {
    const sid = this.sid;
    let p;
    try { p = (await api.perms()).perms.find(x => x.sid === sid); } catch { return; }
    if (this.disposed || sid !== this.sid) return;
    if (!p) { this.perm = null; this.permEl.replaceChildren(); this.composer.asks(null); return; }
    if (this.perm?.p.id === p.id) { this.perm.update(p); return; }
    const id = p.id;
    const card: PermCard = new PermCard(p, b => {
      this.permEl.replaceChildren(); this.composer.asks(null);
      api.answerPerm(id, b).then(() => this.loadPerms(), e => { if (this.perm === card) { this.permEl.replaceChildren(card.el); this.composer.asks(card); card.fail(e.message); if (b.text) this.composer.giveBack(b.text); } });
    }, { changed: () => this.composer.sync(), aim: text => this.composer.take(text) });
    this.perm = card; this.composer.asks(card);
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
    const asks = r.follow?.state === 'running' ? [] : r.follow?.asks || [];
    const act = async (action: 'ok' | 'merge' | 'allow', b: Record<string, unknown> = {}) => {
      if (this.replyBusy) return;
      this.replyBusy = true; this.replyMsg = action === 'merge' ? 'Merging…' : '';
      // OK answers at once; the bar comes back with the error if the server says no
      if (action === 'ok') { this.reply = null; this.replyMsg = 'Marked as seen.'; }
      this.drawReply();
      try {
        const res = await api.replyAction(r.sid, action, b);
        if (action === 'allow') r.follow = { ...r.follow!, asks: asks.filter(a => a.id !== b.ask) };
        else if (action !== 'ok') this.replyMsg = res.done || 'Done.';
      } catch (e) { if (action === 'ok') this.reply = r; this.replyMsg = 'Not done: ' + (e as Error).message; }
      this.replyBusy = false; this.replyAt = 0;
      this.drawReply(); this.loadReply();
    };
    // commands a follow-up was not allowed to run: the session goes on once each is answered
    morph(this.replyEl, ...asks.map(a => {
      const btn = (label: string, answer: string, cls = 'chip') => h('button', { class: cls, disabled: this.replyBusy, onclick: () => act('allow', { ask: a.id, answer }) }, label);
      return h('div', { class: 'ch-ask', 'data-key': 'ask:' + a.id }, h('div', {}, a.cmd ? 'Blocked: allow this command?' : `Blocked: allow ${a.tool}?`, a.why ? h('span', { class: 'ch-why' }, ' ' + a.why) : null),
        a.cmd || a.detail ? h('pre', {}, a.cmd || a.detail) : null,
        h('div', { class: 'ch-abtns' }, btn('Allow', 'Allow', 'chip go'), btn('Allow all for this session', 'Allow all commands for this session'), btn('Deny', 'Deny')));
    }), r.follow?.error ? h('div', { class: 'ch-ask ch-why', 'data-key': 'err' }, 'The last follow-up failed: ' + r.follow.error) : null, h('div', { class: 'ch-rcol', 'data-key': 'bar' },
      h('span', { class: 'ch-rline', title: bar.line }, this.replyMsg || 'Finished · ' + bar.line),
      bar.merge ? h('button', { class: 'chip', disabled: this.replyBusy || r.merging, onclick: () => act('merge') }, r.merging ? 'Merging…' : bar.merge) : null,
      h('button', { class: 'chip go', disabled: this.replyBusy, title: 'Seen: take it off your list', onclick: () => act('ok') }, 'OK')));
  }

  private render() {
    const d = this.data!, s = d.session;
    const facts = [s.project, s.model?.replace(/^claude-/, ''), s.last ? 'last active ' + ago(s.last) : null].filter(Boolean).join(' · ');
    const state = d.state === 'needs-you' ? 'Needs you' : d.state === 'working' ? 'Working' : d.state === 'waiting' ? 'Your turn' : d.state === 'idle' ? 'Idle' : null;
    morph(this.head,
      this.back(),
      h('div', { class: 'ch-ttl' },
        h('h1', { title: s.title || '' }, s.title || 'Session'),
        h('div', { class: 'ch-sub' }, facts)),
      state ? h('span', { class: 'chip' + (d.state === 'needs-you' ? ' alarm' : d.state === 'working' ? ' working' : '') }, state) : null,
      s.unindexed ? null : this.city());
    if (s.title) titleTab('#/p/' + encodeURIComponent(this.pid) + '/chat/' + encodeURIComponent(this.sid), s.title);
    this.composer.about([s.title, facts].filter(Boolean).join('\n'));
    // a task's session in an untracked project: the board goes on with it, this page can't
    showEl(this.composer.el, !s.unindexed);
    const more = d.total - d.messages.length;
    morph(this.list,
      more > 0 ? h('button', { class: 'chip ch-more', 'data-key': 'more', onclick: () => { this.limit += 1000; if (this.data) this.data.ver = ''; const keep = this.scroller.scrollHeight - this.scroller.scrollTop; this.load(true).then(() => { this.scroller.scrollTop = this.scroller.scrollHeight - keep; }); } },
        `Show ${Math.min(more, 1000)} earlier messages (${more} not shown)`) : null,
      s.source === 'index' ? h('div', { class: 'ch-note', 'data-key': 'src' }, 'This session’s file is gone, deleted before Code Tycoon could keep a copy: only your prompts and its tool calls are left.') : null,
      !d.messages.length ? h('div', { class: 'ch-empty' }, 'Nothing in this session yet.') : null,
      ...turns(...this.conv.nodes(d.messages, { from: more, live: d.state === 'working' || d.state === 'needs-you', pid: this.pid, sid: this.sid }),
      docCards(this.sid, d.docs),
      d.state === 'working' || this.sentAt ? h('div', { class: 'ch-working', 'data-key': 'working' }, thinking(this.sid, 'Claude is working on it')) : null));
    this.conv.measure();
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
  private modeName = h('span', {});
  private modesOpen = false;
  private showModes(on: boolean) { if (on === this.modesOpen) return; moving(this.meta); this.modesOpen = on; this.draw(); }
  private meta: HTMLElement;
  private hint: HTMLElement;
  // the permissions mode of what is sent from here; the server keeps it per session
  private perm: PermMode | null = null;
  private permBox = h('span', { class: 'ch-permbox' });
  // desktop: the link to the city, with the session's project, branch and model on hover
  private cityBox = h('span', { class: 'ch-city' });
  about(facts: string) {
    if (this.view.phone) return;
    const a = this.view.city(); a.title += '\n' + facts; morph(this.cityBox, a);
  }
  private mode: NextMode = (localStorage.getItem(MODE_KEY) as NextMode) || 'auto';
  private pv: NextPreview | null = null;
  private status = '';
  private sending = false;
  private tPreview = 0;
  private tWarm = 0;
  private warmed = '';
  private seq = 0;
  // what Claude asks above: answered here, unless the words in the box were meant for something else (answer.ts)
  private card: PermCard | null = null;
  private want: string | null = null;
  private aim: string | null = null;
  private aimEl = h('div', {});
  asks(card: PermCard | null) { if (this.card === card) return; this.card = card; this.draw(); }
  take(text = '') { if (text && !this.ta.value.trim()) this.putText(text); this.want = this.card?.p.id || null; this.draw(); this.ta.focus({ preventScroll: true }); }
  // an answer that did not get through comes back into the box
  giveBack(text: string) { this.putText([text, this.ta.value.trim()].filter(Boolean).join('\n\n')); this.want = this.card?.p.id || null; this.draw(); }
  private putText(v: string) { this.ta.value = v; this.ta.dispatchEvent(new Event('input')); }
  private get words() { return !!(promptOf(this.ta) || notReady(this.ta)); }

  constructor(private view: ChatView) {
    this.ta = h('textarea', { class: 'ch-input', rows: 1, 'data-k': this.key, placeholder: 'Next prompt…', 'aria-label': 'Next prompt' }) as HTMLTextAreaElement;
    this.sendBtn = h('button', { class: 'ch-send', onclick: () => this.send(), title: `Send (${SEND_KEY})` }, 'Send') as HTMLButtonElement;
    this.modes = h('div', { class: 'ch-modes', role: 'radiogroup', 'aria-label': 'How to send it' });
    this.hint = h('div', { class: 'ch-hint' });
    this.modeBtn = h('button', { class: 'ch-modebtn', 'aria-haspopup': 'true', 'aria-expanded': 'false', title: 'How to send it', onclick: () => this.showModes(!this.modesOpen) }, this.modeName, arrow('up')) as HTMLButtonElement; // they open above it
    this.meta = h('div', { class: 'ch-cmeta' }, this.permBox, this.modeBtn, this.modes, this.hint, this.cityBox, sendTip());
    this.ta.addEventListener('keydown', e => { if (e.key === 'Tab' && e.shiftKey) { e.preventDefault(); this.setPerm(nextPerm(this.perm || 'full')); } });
    this.setPerm(null);
    this.el = h('div', { class: 'ch-compose' }, h('div', { class: 'ch-ccol' }, this.aimEl,
      h('div', { class: 'ch-cbox' }, this.ta, h('div', { class: 'box-icons' }, view.phone ? null : h('span', { class: 'vc-slot' }), attachButton(() => this.ta), view.phone ? null : view.git.el), this.sendBtn), this.meta));
    attachable(this.el);
    autoGrow(this.ta);
    this.ta.addEventListener('keydown', e => {
      if (isSend(e)) { e.preventDefault(); if (!e.repeat) this.send(); }
    });
    this.ta.addEventListener('input', () => this.typed());
    this.ta.value = unstash(this.key);
    this.want = unstash('aim:' + this.key) || null;
    this.offDraft = keepDraft(() => { stash(this.key, this.sending ? '' : this.ta.value); stash('aim:' + this.key, !this.sending && this.ta.value.trim() && this.want || ''); });
    this.draw();
    this.preview();
  }
  private get key() { return 'chat:' + this.view.sid; }
  private offDraft = () => {};
  private gone = false;

  private setPerm(m: PermMode | null) { this.perm = m; this.permBox.replaceChildren(permSwitch(m || 'full', x => this.setPerm(x), { scope: 'for the prompts you send from here' })); }
  reset() { this.card = null; this.want = null; this.ta.dataset.k = this.key; this.setPerm(null); this.ta.value = ''; clearFiles(this.ta); this.pv = null; this.status = ''; this.warmed = ''; this.draw(); this.preview(); }
  dispose() { this.gone = true; this.offDraft(); clearTimeout(this.tPreview); clearTimeout(this.tWarm); }
  // the conversation reloaded: the session may have started or stopped working
  sync() { this.draw(); }

  private typed() {
    this.status = '';
    clearTimeout(this.tPreview); clearTimeout(this.tWarm);
    this.want = wantAfter(this.aim, this.want, this.words);
    this.draw();
    if (this.aim) return; // an answer, not a prompt: no brief to prepare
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

  private setMode(m: NextMode) { this.mode = m; this.showModes(false); localStorage.setItem(MODE_KEY, m); this.draw(); }

  // what pressing Send would do now
  private resolved(): 'continue' | 'fresh' | null {
    if (this.mode !== 'auto') return this.mode;
    return this.pv ? this.pv.mode : null;
  }

  private draw() {
    const pv = this.pv, r = this.resolved(), working = this.view.state === 'working' || this.view.state === 'needs-you';
    const running = pv?.run?.state === 'running' && pv.run.mode === 'continue';
    const noResume = pv && !pv.canResume;
    this.aim = aimOf(this.card ? [this.card.p.id] : [], this.want, this.words);
    const ans = this.aim ? permBar(this.card!.p, this.card!.asking) : null;
    morph(this.aimEl, aimLine(ans ? this.card!.asking || this.card!.p.questions?.[0]?.question || this.card!.p.cmd || this.card!.p.head.join('') : null, this.card ? 1 : 0, 'Write a prompt instead',
      answer => { if (answer) this.take(); else { this.want = 'task'; this.draw(); this.ta.focus({ preventScroll: true }); } }));
    this.ta.placeholder = ans ? ans.hint : 'Next prompt…';
    this.modeBtn.disabled = !!ans;
    morph(this.modes, ...MODES.map(([m, l, t]) => h('button', {
      class: 'ch-mode' + (this.mode === m ? ' on' : ''), role: 'radio', 'aria-checked': String(this.mode === m), title: t,
      disabled: !!ans || m === 'continue' && !!noResume, onclick: () => this.setMode(m),
    }, l)));
    this.modeName.textContent = MODES.find(([m]) => m === this.mode)?.[1] || 'Auto';
    this.modeBtn.setAttribute('aria-expanded', String(this.modesOpen));
    this.meta.classList.toggle('open', this.modesOpen);
    const blockContinue = r === 'continue' && (working || running);
    let hint: string;
    if (ans) {
      this.hint.textContent = this.status || 'Goes to what Claude asks above.'; this.hint.classList.remove('warn');
      this.sendBtn.disabled = !this.words; this.sendBtn.textContent = ans.send;
      return;
    }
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
    this.sendBtn.disabled = this.sending || !(promptOf(this.ta) || notReady(this.ta)) || blockContinue || !!(noResume && this.mode === 'continue');
    this.sendBtn.textContent = this.sending ? 'Sending…' : r === 'fresh' ? 'Start fresh' : 'Send';
  }

  private async send() {
    if (this.sending || this.sendBtn.disabled) return;
    const hold = notReady(this.ta);
    if (hold) { this.status = hold; this.draw(); return; }
    const prompt = promptOf(this.ta), typed = this.ta.value;
    if (!prompt) return;
    if (this.aim && this.card) {
      const card = this.card;
      this.ta.value = ''; clearFiles(this.ta); this.want = null; this.ta.dispatchEvent(new Event('input'));
      card.tell(prompt); this.draw();
      return;
    }
    this.sending = true; this.status = this.mode === 'continue' ? '' : 'Writing the handoff brief and starting the new session…'; this.draw();
    try {
      const r = await api.sendNext(this.view.sid, prompt, this.mode, this.perm || 'full');
      this.ta.value = ''; clearFiles(this.ta); this.ta.dispatchEvent(new Event('input'));
      if (this.gone) return; // another tab is on screen: the sidebar shows what started
      if (r.mode === 'fresh' && r.sid) { freshSent = { sid: r.sid, at: Date.now() }; location.hash = '#/p/' + encodeURIComponent(this.view.pid) + '/chat/' + encodeURIComponent(r.sid); return; }
      if (r.mode === 'continue') this.view.sent();
      this.status = r.mode === 'continue' ? `Sent to this session (${r.why}).` : 'Started a fresh session with a brief: it shows in the project when it has run.';
    } catch (e: any) {
      this.status = 'Not sent: ' + e.message;
      if (this.gone) stash(this.key, typed);
    } finally {
      this.sending = false;
      if (this.gone) return;
      this.draw();
      this.preview();
    }
  }
}

// Phones: when the keyboard opens, iOS keeps the layout the same height and scrolls the whole
// page up under it (the header goes off screen, the page jumps). Size the page to what is
// visible instead, so the prompt box sits right above the keyboard and nothing else moves.
export function fitKeyboard(root: HTMLElement) {
  const vv = window.visualViewport;
  if (!vv || !matchMedia('(pointer: coarse)').matches) return () => {};
  const fit = () => {
    const kb = innerHeight - vv.height > 80; // a keyboard, not just the address bar
    root.style.height = kb ? vv.height + 'px' : '';
    root.style.bottom = kb ? 'auto' : '';
    root.style.transform = kb && vv.offsetTop ? `translateY(${vv.offsetTop}px)` : '';
    // iOS can leave the page scrolled when the keyboard closes, with the header and Back off screen
    if (!kb && scrollY) scrollTo(0, 0);
  };
  vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit);
  return () => { vv.removeEventListener('resize', fit); vv.removeEventListener('scroll', fit); };
}
