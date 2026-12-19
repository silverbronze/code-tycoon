// #/p/<project>/chat/<session>: one session of the user's own, from VS Code, a terminal or started here.
// It is built from the same parts as a task's page (taskpage.ts, board.ts), so both read and work the
// same (the user, 2026-12-17): the conversation (ConvBox), what Claude asks under it, and the message
// box at the foot (foot.ts) with permissions, where the prompt goes (nextmode.ts), the model, the
// suggestion, git and Stop. Change those parts, not this page. What is said per state: ownpage.ts.
// No three.js here: the phone uses this page too.
import { termButton } from './termopen';
import './phone.css';
import './board.css';
import './taskpage.css';
import { PermCard, aimLine } from './permcard';
import { aimOf, permBar, wantAfter } from './answer';
import { permSwitch, nextPerm, type PermMode } from './permswitch';
import { api, live, type Reply, type Conversation } from './api';
import { h, morph, every, autoGrow } from './util';
import { enterSends, sendArrow, SEND_KEY } from './enter';
import { looking, markRead } from './unread';
import { titleTab } from './tabs';
import { keepDraft, stash, unstash } from './drafts';
import { trackUnsent, unsentOf } from './unsent';
import { opening, showEl } from './motion';
import { GitChip } from './gitchip';
import { ConvBox, type BoxTask } from './conv';
import { goBack } from './nav';
import { isPhone } from './phonemq';
import { fitKeyboard } from './keyboard';
import { thinking } from './thinking';
import { attachable, attachButton, clearFiles, notReady, promptOf } from './attach';
import { NextPick } from './nextmode';
import { fillFoot } from './foot';
import { sugBox, type SugState } from './autosug';
import { taskModelPick } from './modelpick';
import type { ModelChoice, ModelData } from './modelchoice';
import { askStop, stopButton } from './stopask';
import { chatHash, replyBar } from './phonelist';
import { taskHash } from './routes';
import { asksOf, atWork, endOfOwn, ownBox, ownNeeds, sinceOf } from './ownpage';
import { promptBox, type PromptBox } from './promptbox';

// a fresh session just started from here: its page shows the prompt until the new transcript is there
let freshSent: { sid: string; at: number; text: string } | null = null;
const takeFresh = (sid: string) => { const f = freshSent; if (f?.sid !== sid) return null; freshSent = null; return f; };
const APP = 'Code Tycoon';

export class ChatView {
  root: HTMLElement;
  phone = isPhone(); // main.ts makes the page anew when that changes
  private ttl = h('div', { class: 'tp-ttl' });
  private convEl = h('div', { class: 'bd-conv' });
  private jumpBtn = h('button', { class: 'tp-jump', hidden: true, title: 'To the latest line, and follow it', 'aria-label': 'To the latest line', onclick: () => this.box.toEnd() }, '↓');
  private todoEl = h('div', { class: 'bd-todo' }); // what Claude asks
  private barEl = h('div', { class: 'tp-bar' });
  private aimEl = h('div', {});
  private mergeEl = h('div', {});
  private sugEl = h('div', { class: 'tp-sug' });
  private opts = h('div', { class: 'tp-opts' });
  private acts = h('div', { class: 'tp-stop' });
  private halt = h('div', { class: 'tp-halt' }); // Stop, beside Go!
  private hintEl = h('div', {});
  private errEl = h('div', { class: 'bd-err' });
  private text: PromptBox;
  private sendBtn: HTMLButtonElement;
  private fit: () => void;
  private git: GitChip;
  private box: ConvBox;
  private next: NextPick;
  private data: Conversation | null = null;
  private reply: Reply | null = null;
  private perm: PermMode | null = null; // of what is sent from here; the server keeps it per session
  private models: ModelData | null = null;
  private choice: ModelChoice = { model: null, effort: null };
  private sug: (SugState & { text: string; fill: boolean }) | null = null;
  private card: PermCard | null = null;
  private cardEl: HTMLElement | null = null;
  private want: string | null = null; // what the words in the box were written for (answer.ts)
  private aim: string | null = null;
  private sending = false;
  private acting = false;
  private error = '';
  private said = ''; // what a button did ("Committed 3 files…")
  // a prompt sent from here, until the session shows as working (the transcript lags a little)
  private sent: { at: number; text: string } | null;
  private disposed = false;
  private seen = false;
  private off: () => void;

  constructor(parent: HTMLElement, public pid: string, public sid: string) {
    this.sent = takeFresh(sid);
    this.text = promptBox({ class: 'bd-text', 'data-k': this.key, 'aria-label': 'Message to the session', placeholder: '', ...enterSends(() => this.send()) }) as PromptBox;
    this.sendBtn = h('button', { class: 'chip go', title: SEND_KEY, onclick: () => this.send() }, 'Send') as HTMLButtonElement;
    this.git = new GitChip(trees => api.git({ sid }, trees), (a, m) => api.gitAct({ sid }, a, m));
    const mic = h('span', { class: 'vc-slot' }); // voice.ts looks for it
    fillFoot(this.barEl, { aim: this.aimEl, merge: this.mergeEl, text: this.text, sug: this.sugEl, opts: this.opts, acts: this.acts, stop: this.halt, send: this.sendBtn, hint: this.hintEl, err: this.errEl,
      icons: h('div', { class: 'box-icons' }, mic, attachButton(() => this.text), this.git.el, termButton(() => ({ sid }))) });
    this.root = h('div', { class: 'phone desk taskpage chatpage', role: 'main' },
      this.phone ? h('header', { class: 'ph-top' }, h('a', { class: 'ph-back', href: '#/p/' + encodeURIComponent(pid), title: 'Back', 'aria-label': 'Back', onclick: goBack }, '←'), this.ttl) : null,
      h('section', { class: 'board phone-board one-task' }, this.convEl, this.todoEl, this.barEl));
    const ready = opening(this.root);
    attachable(this.root);
    this.fit = autoGrow(this.text);
    this.next = new NextPick(() => this.sid, () => this.text.value, () => this.draw(), p => {
      this.perm ||= p.perm || null;
      if (!this.picked) this.choice = { model: p.model || null, effort: p.effort || null };
    });
    this.text.addEventListener('input', () => { this.said = ''; this.want = wantAfter(this.aim, this.want, this.words); this.draw(); if (!this.aim) this.next.typed(); });
    this.text.addEventListener('keydown', e => {
      if (e.key !== 'Tab') return;
      if (e.shiftKey) { e.preventDefault(); this.setPerm(nextPerm(this.perm || 'full')); return; }
      if (e.ctrlKey || e.altKey || e.metaKey || this.text.value.trim() || !this.sug) return;
      e.preventDefault(); this.takeSug();
    });
    this.text.value = unstash(this.key) || unsentOf(this.key); // left unsent another day: back in the box
    this.want = unstash('aim:' + this.key) || null;
    trackUnsent(this.text, () => this.key, () => ({ title: this.data?.session.title || '', href: chatHash(this.pid, this.sid) }));
    const offDraft = keepDraft(() => { stash(this.key, this.sending ? '' : this.text.value); stash('aim:' + this.key, !this.sending && this.text.value.trim() && this.want || ''); });
    parent.appendChild(this.root);
    const onReady = () => ready(this.convEl);
    this.box = new ConvBox('chat:' + sid, this.view(), on => showEl(this.jumpBtn, !on), onReady, d => this.came(d));
    this.box.mount(this.convEl); this.convEl.append(this.jumpBtn);
    if (!this.box.loading) onReady();
    this.draw();
    this.loadReply(); this.loadPerms(); this.next.load();
    api.sessionModels(pid, sid).then(m => { this.models = m; this.draw(); }, () => {});
    const onModels = () => api.sessionModels(pid, sid).then(m => { this.models = m; this.draw(); }, () => {});
    addEventListener('vz-models', onModels); // a maker was connected in the picker
    const tick = every(3000, () => { if (this.card || this.busy) this.loadPerms(); if (this.sent && Date.now() - this.sent.at > 90e3) { this.sent = null; this.draw(); } });
    const off = live.on(m => {
      if (m.type === 'perms' || m.type === 'connected') this.loadPerms();
      if (m.type === 'replies' || m.type === 'connected') this.loadReply();
    });
    live.subscribe(null, true);
    const offKeys = fitKeyboard(this.root);
    this.off = () => { offKeys(); tick(); off(); offDraft(); removeEventListener('vz-models', onModels); };
  }
  private get key() { return 'chat:' + this.sid; }
  private get words() { return !!(promptOf(this.text) || notReady(this.text)); }
  private get busy() { return !!this.sent || atWork(this.data?.state) || this.reply?.follow?.state === 'running'; }

  // what the conversation shows around the messages, in a task's terms
  private view(): BoxTask {
    const d = this.data, works = this.busy;
    return { own: true, sid: this.sid, pid: this.pid, text: this.sent && !d ? this.sent.text : '', live: works, fresh: !!this.sent && !d, stage: this.sent && !d ? 'Starting the new session' : null,
      term: works ? { since: this.sent?.at ?? sinceOf(d?.messages), note: '' } : null, end: d ? endOfOwn(d, this.reply, this.said) : null };
  }
  private came(d: Conversation) {
    if (this.disposed) return;
    const was = this.data?.state;
    this.data = d;
    if (atWork(d.state) || this.sent && Date.now() - this.sent.at > 90e3) this.sent = null;
    if (was !== undefined && was !== d.state) { this.git.load(); this.next.load(); this.loadReply(); }
    // read once it is on screen and has finished (unread.ts); the desktop's sidebar does it there
    if (atWork(d.state)) this.seen = false;
    else if (this.phone && !this.seen && looking()) { this.seen = true; markRead([], [this.sid]); }
    const name = d.session.title;
    if (name) { titleTab(chatHash(this.pid, this.sid), name); document.title = name.slice(0, 60) + ' · ' + APP; }
    morph(this.ttl, h('h1', { class: 'ph-name', title: name || '' }, name || 'Session'));
    this.draw();
  }

  // ---------------------------------------------------------------- the message box
  private draw() {
    if (this.disposed || !this.box) return;
    this.box.set(this.view());
    const d = this.data, asking = this.card, own = asksOf(this.reply);
    this.aim = aimOf(asking ? [asking.p.id] : [], this.want, this.words);
    const ans = this.aim ? permBar(asking!.p, asking!.asking) : null;
    const line = this.next.line(this.busy), b = ownBox({ busy: this.busy, to: this.next.to, ans, line });
    morph(this.aimEl, aimLine(ans ? asking!.asking || asking!.p.questions?.[0]?.question || asking!.p.cmd || asking!.p.head.join('') : null, asking ? 1 : 0, 'Write a prompt instead',
      answer => { this.want = answer ? asking!.p.id : 'task'; this.draw(); this.text.focus({ preventScroll: true }); }));
    // the suggested next step, in the empty box by itself
    const stamp = this.reply && !this.busy && this.reply.text && this.reply.canFollow && !own.length ? this.reply.at + ':' + (this.reply.follow?.at || 0) : null;
    if (!stamp) this.sug = null; else if (this.sug?.stamp !== stamp) this.askSug(stamp);
    const s = sugBox(ans ? null : this.sug, b.hint), was = this.text.placeholder;
    this.text.placeholder = s.placeholder; this.text.classList.toggle('has-sug', s.ghost);
    if (was !== s.placeholder) this.fit();
    morph(this.sugEl, this.words ? null : s.ghost ? h('button', { class: 'chip bd-sug', 'data-key': 'sug', title: 'Puts the suggested words in the box, to edit or send. Nothing is sent yet.', onclick: () => this.takeSug() }, 'Use this suggestion', h('kbd', {}, 'Tab')) : s.note ? h('span', { class: 'bd-sug-wait', 'data-key': 'sug' }, s.note) : null);
    morph(this.opts,
      permSwitch(this.perm || 'full', m => this.setPerm(m), { scope: 'for the prompts you send from here' }),
      this.next.button(!!ans),
      this.models ? taskModelPick(this.models, this.choice, c => { this.choice = c; this.picked = true; this.draw(); }, { scope: 'for the prompts you send from here' }) : null);
    const r = this.reply, bar = r && !this.busy ? replyBar(r.merge) : null;
    const btn = (label: string, go: () => unknown, cls = 'chip', title?: string) => h('button', { class: cls, disabled: this.acting, title, onclick: go }, label);
    morph(this.halt, this.busy && d?.stop ? stopButton('Stop', this.acting, b => askStop(b, this.sid, { title: 'Stop this session?', text: 'Claude stops where it is. You can continue it later.' }, () => this.act('stop'))) : null);
    morph(this.acts,
      bar?.merge ? btn(r!.merging ? 'Merging…' : bar.merge, () => this.act('merge'), 'chip go', bar.line) : null,
      r && !this.busy && ownNeeds(r) ? btn('Mark done', () => this.act('ok'), 'chip', 'Take it off Needs you') : null);
    sendArrow(this.sendBtn, this.sending ? 'Sending' : b.send); // Go! as in the new-task box (the user, 2026-12-19)
    this.sendBtn.disabled = this.sending || !this.words || !ans && line.stop;
    if (this.sending) morph(this.hintEl, thinking('send:' + this.sid, this.next.to === 'continue' ? 'Sending your prompt' : 'Reading what this session knows'));
    else morph(this.hintEl, h('span', {}, ans ? '' : line.text));
    this.errEl.textContent = this.error;
    if (!asking) morph(this.todoEl, ...own.map(a => h('div', { class: 'bd-item', 'data-key': 'ask:' + a.id },
      h('div', { class: 'bd-q' }, a.cmd ? 'Allow this command?' : `Allow ${a.tool}?`), a.why ? h('div', { class: 'bd-why' }, a.why) : null,
      a.cmd || a.detail ? h('pre', { class: 'bd-cmd' }, a.cmd || a.detail) : null,
      h('div', { class: 'bd-opts' }, ...[['Allow', 'Allow'], ['Allow all for this session', 'Allow all commands for this session'], ['Deny', 'Deny']].map(([l, v]) => btn(l, () => this.act('allow', { ask: a.id, answer: v })))))));
  }
  private picked = false;
  private setPerm(m: PermMode) { this.perm = m; this.draw(); }
  private put(v: string) { this.text.value = v; this.text.dispatchEvent(new Event('input')); }
  private askSug(stamp: string) {
    const n = this.sug = { stamp, state: 'loading' as SugState['state'], text: '', fill: false };
    api.suggest('reply', this.sid).then(r => { n.state = 'ok'; n.text = r.text; }, () => { n.state = 'err'; })
      .then(() => { if (this.sug !== n) return; this.draw(); if (n.fill && n.text) this.takeSug(); });
  }
  private takeSug() {
    if (!this.sug || this.text.value.trim()) return;
    if (this.sug.state !== 'ok') { this.sug.fill = true; return; }
    this.put(this.sug.text);
    // touch: no focus, the keyboard would cover the send button
    if (!matchMedia('(pointer: coarse)').matches) this.text.focus({ preventScroll: true });
  }

  private async act(action: 'ok' | 'merge' | 'allow' | 'stop', b: Record<string, unknown> = {}) {
    if (this.acting) return;
    this.acting = true; this.error = '';
    const r = this.reply;
    // an answer leaves at once; it comes back with the error if the server says no
    if (action === 'ok') this.reply = null;
    if (action === 'allow' && r?.follow) this.reply = { ...r, follow: { ...r.follow, asks: r.follow.asks.filter(a => a.id !== b.ask) } };
    this.draw();
    try { const res = await api.replyAction(this.sid, action, b); if (action === 'merge') { this.said = res.done || ''; this.git.load(); } }
    catch (e) { this.reply = r; this.error = 'Not done: ' + (e as Error).message; }
    this.acting = false; this.draw(); this.loadReply();
  }

  private async send() {
    if (this.sending || this.sendBtn.disabled) return;
    const hold = notReady(this.text);
    if (hold) { this.error = hold; this.draw(); return; }
    const prompt = promptOf(this.text), typed = this.text.value;
    if (!prompt) return;
    this.error = ''; this.said = '';
    if (this.aim && this.card) {
      const card = this.card;
      this.text.value = ''; clearFiles(this.text); this.want = null; this.fit();
      card.tell(prompt); this.draw();
      return;
    }
    this.sending = true; this.draw(); this.box.toEnd();
    try {
      const r = await api.sendNext(this.sid, prompt, this.next.mode, this.perm || 'full', this.picked ? this.choice : {});
      this.text.value = this.text.value === typed ? '' : this.text.value.startsWith(typed) ? this.text.value.slice(typed.length).trimStart() : this.text.value;
      clearFiles(this.text);
      if (this.disposed) return; // another tab is on screen: the sidebar shows what started
      this.fit();
      if (r.mode === 'fresh' && (r.task || r.sid)) {
        if (!r.task) freshSent = { sid: r.sid!, at: Date.now(), text: prompt };
        location.hash = r.task ? taskHash(r.task) : chatHash(this.pid, r.sid!);
        return;
      }
      if (r.mode === 'continue') this.sent = { at: Date.now(), text: prompt };
      else this.said = 'Started a fresh session: it shows in the project when it has run.';
    } catch (e: any) {
      this.error = 'Not sent: ' + e.message;
      if (this.disposed) stash(this.key, typed);
    } finally {
      this.sending = false;
      if (!this.disposed) { this.draw(); this.next.load(); }
    }
  }

  // ---------------------------------------------------------------- what waits on this session
  // what Claude asks right now, above the box as in VS Code; the oldest first. It is answered in the box
  private async loadPerms() {
    let p;
    try { p = (await api.perms()).perms.find(x => x.sid === this.sid); } catch { return; }
    if (this.disposed) return;
    if (!p) { if (this.card) { this.card = null; this.cardEl = null; this.todoEl.replaceChildren(); this.draw(); } return; }
    if (this.card?.p.id === p.id) { this.card.update(p); return; }
    const id = p.id;
    const card: PermCard = new PermCard(p, b => {
      const el = this.cardEl;
      this.card = null; this.cardEl = null; this.todoEl.replaceChildren(); this.draw();
      api.answerPerm(id, b).then(() => this.loadPerms(), e => {
        if (this.card || this.disposed) return;
        this.card = card; this.cardEl = el; this.todoEl.replaceChildren(el!); card.fail(e.message);
        if (b.text) { this.want = id; this.put([b.text, this.text.value.trim()].filter(Boolean).join('\n\n')); }
        this.draw();
      });
    }, { changed: () => this.draw(), aim: text => { if (text && !this.text.value.trim()) this.put(text); this.want = id; this.draw(); this.text.focus({ preventScroll: true }); } });
    this.card = card;
    this.cardEl = h('div', { class: 'bd-item perm-live', 'data-key': 'perm:' + id }, card.el);
    this.todoEl.replaceChildren(this.cardEl); this.draw();
    // the number keys answer it, unless the user is typing something
    const a = document.activeElement as PromptBox | null;
    if ((!a || a === document.body || this.root.contains(a) && !a.value) && !matchMedia('(pointer: coarse)').matches) card.focus();
  }
  // its last finished turn: what is left to commit, and what it still needs
  private async loadReply() {
    try { this.reply = (await api.replies()).replies.find(r => r.sid === this.sid) || null; } catch { return; }
    this.draw();
  }

  dispose() { this.off(); this.disposed = true; this.next.dispose(); this.box.dispose(); this.git.dispose(); this.root.remove(); document.title = APP; }
}
