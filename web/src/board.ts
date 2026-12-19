// The task board on the overview: write a task for any project, Code Tycoon finds the
// project and runs it in a real Claude Code session there. What the session cannot do
// alone (questions, secrets, manual steps, commands it was not allowed to run) shows up
// under "Needs you"; answering the last one sends the answers back and the session carries on.
import { termButton, runInTerm } from './termopen';
import { api, live, type PermRequest, type Reply, type Board, type BoardTask, type BoardAsk, type BoardStep, type BoardLive, type ShipInfo, type ShipRecipe, type ShipStep } from './api';
import { Optimist } from './optimistic';
import { arrow, h, skeleton, morph, heldBy, ago, dur, autoGrow, every, keepPlace, refit, scrollerOf } from './util';
import { cost as spend, view } from './view';
import { notify } from './notify';
import { thinking } from './thinking';
import { PermCard, aimLine } from './permcard';
import { aimOf, askBar, askValue, permBar, wantAfter } from './answer';
import { holds, ownOf, pickOf, sendOf, type Picks } from './askpick';
import { permSwitch, permHint, permDefault, rememberPerm, type PermMode } from './permswitch';
import { modelPick, taskModelPick } from './modelpick';
import { effortLabel, usualModel, type ModelData } from './modelchoice';
import { chatHash, sessionOf, foldReply, phoneReply, showsAsWorking } from './phonelist';
import { NextPick } from './nextmode';
import { fillFoot } from './foot';
import { promptBox, type PromptBox } from './promptbox';
import { kinKey, nestUnder } from './nest';
import { titleOf, barOf, nextOf, termOf, isOf, ofTask, STATE, canMerge, chipOf, dotOf, queuedLine, canDelete, canClose, shipBusy, shipNowTip, stuck, unmerged, waits, stopAsk, hasDetails, planShown, LAND, landOf, landOfAll, landOfReply } from './taskstate';
import { askStop, recheckStop, stopButton } from './stopask';
import { withoutSessions } from './sessiontasks';
import { pickAuto, sugBox, type SugCand } from './autosug';
import { enterSends, sendTip, sendArrow, SEND_KEY } from './enter';
import { keepDraft, stash, unstash } from './drafts';
import { rowDraft, trackUnsent, unsentOf } from './unsent';
import { endOf, homeless } from './sidelist';
import { lineRow } from './listrow';
import './board.css';
import { cityHash, historyHash, taskHash } from './routes';
import { arrived, notSent } from './opentask';
import { ConvBox } from './conv';
import { md } from './md';
import { GitChip } from './gitchip';
import { finishedCount, needsAnswer } from './phonelist';
import { isFinished } from './taskstate';
import { landIcon, statePill } from './landmark';
import { looking, markRead, readAllButton, replyUnread, taskUnread, unreadDot } from './unread';
import { isPhone } from './phonemq';
import { glide, showEl, swap } from './motion';
import { answered } from './busy';
import { linkFiles } from './filelink';
import { guess, pendingTask, startStage, withPending, idFor, sendTask, onSent, outbox, takeLost, tellSent, twinNote, type Unsent } from './sending';
import { attachable, attachButton, clearFiles, notReady, promptOf } from './attach';
import { ProjectPick, pickSig } from './projpick';

const FOLLOW_HINT = 'Ask for a change or the next step';
const KIND: Record<BoardAsk['kind'], string> = { decision: 'Decide', secret: 'Secret', action: 'Do this', info: 'Tell it', approval: 'Approve', permission: 'Allow?' };
const MARK: Record<BoardStep['state'], string> = { todo: '○', running: '●', done: '✓', 'needs-you': '!', failed: '✕', stopped: '■' };
const short = (s: string, n: number) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
// One line of a running task's work log: a verb, then what it acted on, muted ("Ran  npm test")
const VERB: Record<string, string> = { Bash: 'Ran', PowerShell: 'Ran', Grep: 'Searched', Glob: 'Listed', Read: 'Read', Edit: 'Edited', MultiEdit: 'Edited', Write: 'Wrote',
  NotebookEdit: 'Edited', WebFetch: 'Fetched', WebSearch: 'Searched the web', Task: 'Agent', Agent: 'Agent', TodoWrite: 'Updated the plan' };
function workRow(e: BoardLive['log'][number]) {
  const sp = e.label.indexOf(' ');
  const name = sp < 0 ? e.label : e.label.slice(0, sp), rest = sp < 0 ? '' : e.label.slice(sp + 1);
  const [mark, verb, what] = e.kind === 'you' ? ['→', 'You', e.label] : e.kind === 'wait' ? ['◌', '', e.label] : ['›', VERB[name] || name, rest];
  return h('div', { class: 'bd-wk ' + e.kind }, h('span', { class: 'bd-wk-i', 'aria-hidden': 'true' }, mark),
    verb ? h('span', { class: 'bd-wk-v' }, verb) : null, what ? h('span', { class: 'bd-wk-t', title: what }, what) : null);
}

// something on a task's page that the box at its foot answers
type ToAnswer = { key: string; q: string; p?: PermRequest; a?: BoardAsk; all: { t: BoardTask; a: BoardAsk }[] };
type AskOf = { key: string; t: BoardTask; a: BoardAsk; all: { t: BoardTask; a: BoardAsk }[] };
// an open session that needs the user: its id, what its card shows, and the card
export type WaitingSession = { id: string; sig: string; card: () => HTMLElement };

export class BoardPanel {
  el: HTMLElement;
  private data: Board | null = null;
  private drafts = new Map<string, string>();
  private errors = new Map<string, string>();
  private busy = new Set<string>();
  // cards a click took away (OK, an answered request, a deleted task) leave at once, not after the round trip
  private opt = new Optimist(() => this.render());
  // prompts just sent, drawn before the server has them, and what a click just started (sending.ts)
  private pending = new Map<string, BoardTask>();
  private over = new Map<string, Partial<BoardTask>>();
  private unsent: Unsent = null; // the prompt put back in the box after a failed send
  private open = new Set<string>();
  private ticks = new Map<string, Set<string>>(); // fan-out: the projects ticked so far, per task
  private moreOpen = new Set<string>();
  // the conversation of each open task (conv.ts), kept outside the rows' redraws
  private convs = new Map<string, ConvBox>();
  private infoOpen = new Set<string>(); // open tasks with their Details unfolded
  private apart = new Set<string>(); // fan-out questions the user answers per project
  private showDone = false;
  private text: PromptBox;
  private fitText: () => void;
  private pick: ProjectPick;
  // the model and effort the new tasks run on (modelpick.ts, kept per browser)
  private model: ReturnType<typeof modelPick>;
  // the new-task box's permissions switch (kept per browser)
  private perm: PermMode = permDefault();
  private addBtn: HTMLButtonElement;
  private addErr: HTMLElement;
  private todoEl: HTMLElement;
  private listEl: HTMLElement;
  private finEl = h('div', { class: 'bd-fin' }); // phone: "Finished", at the foot of the page
  // phone: the open sessions listed beside the board; a task running in one is not listed again
  private openSids: string[] | null = null;
  private off: () => void;
  private stopTick = () => {}; // every(): rests while the page is hidden

  private loadedAt = 0;
  // the last reply of each finished turn of your own sessions (server/replies.mjs)
  private repliesList: Reply[] = [];
  // Claude's permission requests waiting for an answer right now (server/perms.mjs)
  private permsList: PermRequest[] = [];
  private permsSoon = 0;
  private repliesSoon = 0;
  private flash: { text: string; until: number } | null = null;
  // suggested next follow-ups (server/suggest.mjs), per follow-up box: shown in the empty box as
  // grey words, which are not its text until Tab or the button under them takes them
  private sugs = new Map<string, { stamp: string; state: 'loading' | 'ok' | 'err'; text: string; fill: boolean }>();
  // to-do cards that need no answer (a finished reply or task) propose their follow-up by
  // themselves: candidates collected during a render, fetched after it (autosug.ts)
  private autoCands: (SugCand & { kind: 'reply' | 'task' | 'ask'; id: string })[] = [];
  private autoTried = new Set<string>();

  // a redraw that waited for the user to finish typing (touch screens: see render())
  private held = false;
  // phone: reply cards opened from their folded two-line form
  private unfolded = new Set<string>();
  private touch: boolean;
  // how many cards "Needs you" holds
  needN = 0;
  // how many tasks it lists (the Analytics page shows its examples while there are none)
  count = 0;

  private disposed = false;
  private offSent = () => {};
  // task: the one this panel is about, as last drawn (null: not loaded yet, or gone)
  task: BoardTask | null = null;
  get loaded() { return !!this.data; }

  // the phone's home: a line is a link to the task's or session's own page, nothing opens in the list but a fan-out
  private get pages() { return !!this.opts.phone && !this.opts.analytics; }

  // what is open here, for the page to bring back after a reload or on Back (place.ts)
  kept() { return { done: this.showDone, open: [...this.open], info: [...this.infoOpen], unfolded: [...this.unfolded] }; }
  keep(s: { done?: boolean; open?: string[]; info?: string[]; unfolded?: string[] } | null | undefined) {
    if (!s) return;
    this.showDone = !!s.done;
    for (const k of s.open || []) if (!this.pages || k.startsWith('fan:')) this.open.add(k);
    for (const k of s.info || []) this.infoOpen.add(k);
    for (const k of s.unfolded || []) this.unfolded.add(k);
  }

  // a task's page: its conversation fills the middle and the message box stays at the foot. Both
  // are made once and never redrawn, so reading, selecting and typing go on through every update
  private convEl = h('div', { class: 'bd-conv', hidden: true });
  private jumpBtn = h('button', { class: 'tp-jump', hidden: true, title: 'To the latest line, and follow it', 'aria-label': 'To the latest line', onclick: () => this.convs.get(this.opts.task!)?.toEnd() }, '↓');
  private lowEl = h('div', { class: 'tp-low' });
  private barEl = h('div', { class: 'tp-bar', hidden: true });
  private barTop = h('div', { class: 'tp-sug' });
  private barOpts = h('div', { class: 'tp-opts' });
  private barStop = h('div', { class: 'tp-stop' });
  private barHalt = h('div', { class: 'tp-halt' });
  private barHint = h('div', {});
  private next: NextPick | null = null;
  private nextAt = ''; // the turn `next` looked at
  // finished and merged: only then can a fresh session go on from it (handoff.mjs)
  private get goesOn() { const t = this.task; return !!t && t.state === 'done' && !!t.sid && !!t.pid && !unmerged(t) && !t.pending; }
  private barMerge = h('div', {}); // its work is not in the main folder, and why
  private icons = h('div', { class: 'box-icons' }); // mic, Attach, git: in one run, before the buttons
  private git: GitChip | null = null; // where its folder stands in git
  private gitAt = '';
  mic = h('span', {}); // where the page puts the mic: it has no header on the desktop (taskpage.ts)
  private barSug: (() => void) | null = null;
  // what Claude asks here is answered in that box too: what waits, which of it the box answers now,
  // and what the words in it were written for (answer.ts)
  private barAim = h('div', {});
  private asksHere: ToAnswer[] = [];
  // several questions of one task: what is picked for each, not sent yet (askpick.ts)
  private picks: Picks = new Map();
  private groups = new Map<string, AskOf[]>();
  private heldAsk(key: string) { return holds(this.groups.get(key)?.length || 0); }
  private pickAsk(key: string, v: string, toggle: boolean) { this.picks = pickOf(this.picks, key, v, toggle); this.render(); }
  // Send answers: one after the other; the last sends the task back to work (board.mjs answerOne)
  private async sendPicks(group: AskOf[]) {
    if (!sendOf(group.map(g => g.key), this.picks).ready) return;
    for (const g of group) {
      const v = this.picks.get(g.key)!;
      await this.answerAsk(g.t, g.a, g.all, v);
      if (this.errors.has(g.key)) return;
      this.picks = pickOf(this.picks, g.key, '', false);
    }
  }
  private aim: string | null = null;
  private want: string | null = null;
  private takeAim() { this.aim = aimOf(this.asksHere.map(x => x.key), this.want, !!(promptOf(this.text) || notReady(this.text))); }
  private aimAt(key: string | null) { this.want = key || 'task'; this.render(); this.text.focus({ preventScroll: true }); }
  private aimBtn(key: string) {
    return this.asksHere.length > 1 && this.aim !== key ? h('button', { class: 'chip ghost bd-aim', title: 'Write the answer to this one in the box below', onclick: () => this.aimAt(key) }, 'Answer this one') : null;
  }
  // an answer that did not get through comes back into the box
  private giveBack(key: string, text: string) {
    if (this.disposed) { stash(this.draftKey, text); stash('aim:' + this.opts.task, key); return; }
    this.text.value = [text, this.text.value.trim()].filter(Boolean).join('\n\n'); this.want = key;
    this.fitText(); this.render();
  }

  // task: only this one, always open (its own page, taskpage.ts).
  // side: the desktop's home, where the tasks, the sessions and what needs the user stand in the
  // sidebar (sidebar.ts) and open in tabs: here only the task box. onAdded: a prompt went out
  // onReady: the task's page has its content (motion.ts opening())
  // analytics: the Analytics page's box (askbox.ts): the same board, only the tasks written there
  constructor(private opts: { phone?: boolean; analytics?: boolean; task?: string; side?: boolean; onAdded?: (id: string) => void; onReady?: (content?: HTMLElement) => void; onChange?: () => void } = {}) {
    this.touch = !!opts.phone || matchMedia('(pointer: coarse)').matches;
    // Ctrl+Enter sends (enter.ts)
    this.text = promptBox({ class: 'bd-text', rows: 2, 'data-k': opts.task ? opts.task + ':note' : 'new', 'aria-label': opts.task ? 'Message to the task' : opts.analytics ? 'Ask about the analytics' : 'New task', placeholder: opts.analytics ? 'Ask about your usage, sessions, models, tokens or tools, or give a task about them' : opts.phone ? 'A task for any project, or a list of them' : 'Describe a task, or paste a list. Each runs in its project.',
      ...enterSends(() => { if (opts.task) this.tell(); else this.add(); }) });
    this.fitText = autoGrow(this.text);
    this.offView = view.on(() => this.render()); // amounts follow the unit (share of the week or dollars)
    this.pick = new ProjectPick(() => this.model.paint(), (pid, removed) => this.listChanged(pid, removed));
    this.model = modelPick(() => this.modelData(this.pick.value || null));
    this.addBtn = h('button', { class: 'chip go', title: SEND_KEY, onclick: () => opts.task ? this.tell(true) : this.add() }, opts.task ? 'Send' : opts.analytics ? 'Ask' : 'Go!');
    if (!opts.analytics) sendArrow(this.addBtn, opts.task ? 'Send' : 'Go: add the task');
    this.addErr = h('div', { class: 'bd-err' });
    this.todoEl = h('div', { class: 'bd-todo' });
    this.listEl = h('div', { class: 'bd-list' });
    // the desktop's home: the same box as at the foot of a task's or a session's page (foot.ts), the
    // pickers on the left, then the mic, Attach and Terminal, then Go!; the project picked too
    const home = opts.side ? h('div', { class: 'home-box' }) : null;
    if (home) fillFoot(home, { aim: h('div', {}), merge: h('div', {}), text: this.text, sug: h('div', {}),
      opts: h('div', { class: 'tp-opts' }, this.pick.el, permSwitch(this.perm, m => { this.perm = m; rememberPerm(m); }, { local: true, box: this.text }), this.model.el),
      icons: h('div', { class: 'box-icons' }, h('span', { class: 'vc-slot' }), attachButton(() => this.text), termButton(() => ({ pid: this.pick.value || undefined }))),
      acts: h('div', {}), send: this.addBtn, hint: h('div', {}), err: this.addErr });
    const compose = opts.task ? null : home || h('div', { class: 'bd-compose' }, this.text,
      h('div', { class: 'bd-row' }, opts.analytics ? null : this.pick.el, this.model.el,
        permSwitch(this.perm, m => { this.perm = m; rememberPerm(m); }, { local: true, box: this.text }),
        // the mic, Attach and a terminal: bare icons in the box (Analytics has its mic in its header)
        opts.analytics ? attachButton(() => this.text) : h('div', { class: 'box-icons' }, h('span', { class: 'vc-slot' }), attachButton(() => this.text), termButton(() => ({ pid: this.pick.value || undefined }))),
        opts.phone ? null : h('span', { class: 'bd-hint', title: `${SEND_KEY} sends, Enter adds a line` }, SEND_KEY), this.addBtn),
      opts.phone ? sendTip() : null, this.addErr);
    this.el = opts.task ? h('section', { class: 'board phone-board one-task' }, this.convEl, this.lowEl, this.todoEl, this.barEl)
      : opts.phone
      ? h('section', { class: 'board phone-board' + (opts.analytics ? ' an-board' : '') }, compose, this.todoEl, this.listEl, this.finEl)
      : h('section', { class: 'board' }, h('h2', { class: 'ov-h' }, 'Tasks, all projects'), compose, this.todoEl, this.listEl);
    if (opts.task) {
      this.convEl.dataset.conv = opts.task;
      this.convEl.append(this.jumpBtn);
      fillFoot(this.barEl, { aim: this.barAim, merge: this.barMerge, text: this.text, sug: this.barTop, opts: this.barOpts, icons: this.icons, acts: this.barStop, stop: this.barHalt, send: this.addBtn, hint: this.barHint, err: this.addErr });
      // where its next turn goes: on in its session, or a fresh one as a task of its own
      this.next = new NextPick(() => this.task?.sid || null, () => this.text.value, () => this.drawBar());
      this.text.addEventListener('input', () => { if (this.goesOn) this.next!.typed(); });
      // Tab in the empty box takes the suggested follow-up
      this.text.addEventListener('keydown', e => {
        if (e.key !== 'Tab' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || this.text.value.trim() || !this.barSug) return;
        e.preventDefault(); this.barSug();
      });
      this.text.addEventListener('input', () => {
        const was = this.aim;
        this.want = wantAfter(was, this.want, !!(promptOf(this.text) || notReady(this.text))); this.takeAim();
        if (this.aim === was) this.drawBar(); else this.render();
      });
    }
    // screenshots and files pasted or dropped on any box here (new task, follow-ups, answers)
    attachable(this.el);
    // touch: the held redraw runs once focus leaves the boxes; a tap on a button (Send, OK)
    // first closes the keyboard, so what the tap changed shows at once
    this.el.addEventListener('focusout', (e: FocusEvent) => {
      if (this.held && !this.typingIn(e.relatedTarget as Element | null)) setTimeout(() => { if (this.held && !this.typing()) this.render(); }, 0);
    });
    this.el.addEventListener('click', e => {
      if (this.touch && (e.target as Element).closest?.('button') && this.typing()) (document.activeElement as HTMLElement).blur();
    }, true);
    this.text.value = unstash(this.draftKey) || (opts.task ? unsentOf(this.draftKey) : ''); // left unsent another day: back in the box
    if (opts.task) {
      trackUnsent(this.text, () => this.draftKey, () => ({ title: this.task ? titleOf(this.task) : '', href: taskHash(opts.task!) }));
      this.want = unstash('aim:' + opts.task) || null;
      this.git = new GitChip(trees => api.git({ task: opts.task! }, trees), (a, m) => api.gitAct({ task: opts.task! }, a, m), true);
      this.icons.append(this.mic, attachButton(() => this.text), this.git.el, termButton(() => ({ task: opts.task! })));
    }
    this.offDraft = keepDraft(() => this.keepWords());
    this.load();
    if (opts.task) {
      const p = outbox.get(opts.task);
      if (p) { this.pending.set(p.id, p); this.render(); }
      this.offSent = onSent(e => {
        if (!('settled' in e) || e.settled !== opts.task) return;
        this.pending.delete(e.settled);
        if (e.task && this.data && !this.data.tasks.some(t => t.id === e.task!.id)) this.data.tasks.push(e.task);
        if (e.task && !this.data) this.load(); // the load under way may have left before it was made
        this.render();
      });
    }
    if (opts.side) { this.putBack(); this.offSent = onSent(e => { if ('settled' in e && e.lost && /^(#\/?)?$/.test(location.hash)) this.putBack(); }); }
    // live board messages keep it current; the full reload (~70 KB) only catches what they missed
    this.stopTick = every(5 * 60e3, () => this.load());
    const stopReplies = every(60e3, () => this.loadReplies());
    // the time left on a waiting request ticks down; a request answered elsewhere drops off
    const stopPerms = every(10e3, () => { if (this.permsList.length) this.render(); });
    const stopBoard = this.stopTick;
    this.stopTick = () => { stopBoard(); stopReplies(); stopPerms(); };
    this.off = live.on(m => {
      if (m.type === 'connected' && Date.now() - this.loadedAt > 3000) this.load(); // not twice on the first connect
      if (m.type === 'perms' && !this.permsSoon) this.permsSoon = window.setTimeout(() => { this.permsSoon = 0; this.loadPerms(); }, 100);
      if (m.type === 'replies' && !this.repliesSoon) this.repliesSoon = window.setTimeout(() => { this.repliesSoon = 0; this.loadReplies(); }, 300);
      if (m.type === 'seen') this.setRead(m.tasks as string[], m.sids as string[]);
      if (m.type === 'board') this.over.delete((m.task as BoardTask).id);
      if (m.type === 'board' && this.data && (!opts.task || isOf(m.task as BoardTask, opts.task, this.task))) {
        const t = m.task as BoardTask, i = this.data.tasks.findIndex(x => x.id === t.id);
        const was = i >= 0 ? this.data.tasks[i] : null;
        if (i >= 0) this.data.tasks[i] = t; else this.data.tasks.unshift(t);
        if ((t.state === 'needs-you' || t.state === 'unrouted' || t.state === 'targets') && was?.state !== t.state) this.alert(t);
        this.render();
      }
      if (m.type === 'ship' && this.data) { this.data.ships = { ...this.data.ships, [m.pid]: m.info as ShipInfo }; this.render(); }
      if (m.type === 'board-removed' && this.data) { this.data.tasks = this.data.tasks.filter(x => x.id !== m.id); this.render(); }
    });
  }

  // Finished and not looked at yet (unread.ts). The desktop's sidebar shows and marks them; without
  // one (a phone) it is done here: for the rows that are open, and for the task whose page this is.
  private get marks() { return isPhone() && !this.opts.analytics; }
  private setRead(tasks: string[], sids: string[]) {
    const ids = new Set(tasks), of = new Set(sids);
    if (this.data) this.data.tasks = this.data.tasks.map(t => t.seen === false && ids.has(t.id) ? { ...t, seen: true } : t);
    this.repliesList = this.repliesList.map(r => of.has(r.sid) ? { ...r, seen: true } : r);
    this.render();
  }
  private see(tasks: BoardTask[], replies: Reply[]) {
    const ids = tasks.filter(taskUnread).map(t => t.id), sids = replies.filter(replyUnread).map(r => r.sid);
    if (!ids.length && !sids.length) return;
    markRead(ids, sids); this.setRead(ids, sids);
  }
  private seeOpen() {
    if (!this.marks || !this.data || !looking()) return;
    const t = this.task;
    if (this.opts.task) { if (t) this.see([t], []); return; }
    this.see(this.data.tasks.filter(t => this.open.has(t.id)), this.repliesList.filter(r => this.unfolded.has('reply:' + r.sid)));
  }

  // a maker connected in the model picker (modelpick.ts): its models are in the next lists
  private onModels = () => { if (!this.disposed) this.load(); };
  private async load() {
    if (!this.loadedAt) addEventListener('vz-models', this.onModels);
    this.loadedAt = Date.now();
    this.loadReplies();
    this.loadPerms();
    try { this.data = await api.board(this.opts.task); } catch { return; }
    this.render();
  }
  private async loadPerms() {
    const had = new Set(this.permsList.map(p => p.id));
    try { this.permsList = (await api.perms()).perms; } catch { return; }
    const fresh = this.permsList.filter(p => !had.has(p.id));
    for (const id of [...this.permCards.keys()]) if (!this.permsList.some(p => p.id === id)) this.permCards.delete(id);
    if (fresh.length && (!notify.side || homeless(fresh[0])) && notify.on && !(document.visibilityState === 'visible' && document.hasFocus())) {
      const p = fresh[0];
      const n = new Notification(p.kind === 'question' ? 'Claude has a question' : p.kind === 'plan' ? 'Claude has a plan to accept' : 'Claude asks for permission', { body: (p.project ? p.project + ': ' : '') + (p.cmd || p.questions?.[0]?.question || p.head.join('')), tag: 'perm-' + p.id, requireInteraction: true });
      n.onclick = () => { window.focus(); n.close(); };
    }
    this.render();
  }
  private async loadReplies() {
    if (this.opts.side || this.opts.task) return; // the sidebar lists them; a task's page shows none
    try { this.repliesList = (await api.replies()).replies; } catch { return; }
    this.render();
  }

  // a desktop notification while the tab is in the background
  private alert(t: BoardTask) {
    if (notify.side || !notify.on || (document.visibilityState === 'visible' && document.hasFocus())) return;
    const n = new Notification(t.state === 'unrouted' ? 'Which project is this task for?' : t.state === 'targets' ? 'Which projects should this task run in?' : 'A task needs you', { body: short(t.text, 120), tag: 'vz-board-' + t.id });
    n.onclick = () => { window.focus(); if (!this.opts.task) { location.hash = '#/'; scrollerOf(this.el).scrollTop = 0; } n.close(); };
  }

  // the desktop's home opens ready to type (not on touch: the keyboard would cover half the page)
  focusBox() {
    if (matchMedia('(pointer: coarse)').matches || this.opts.task) return;
    this.text.focus({ preventScroll: true });
    this.text.setSelectionRange(this.text.value.length, this.text.value.length);
  }

  // The overview rebuilds the page around this panel; keep the caret where it was.
  saveFocus() {
    const a = document.activeElement as PromptBox | null;
    if (!a || !this.el.contains(a) || !a.dataset?.k) return null;
    return { k: a.dataset.k, s: a.selectionStart, e: a.selectionEnd };
  }
  restoreFocus(f: { k: string; s: number | null; e: number | null } | null) {
    if (!f) return;
    const el = this.el.querySelector<PromptBox>(`[data-k="${CSS.escape(f.k)}"]`);
    if (!el || el === document.activeElement) return; // still focused: leave the caret (and an input method) alone
    // preventScroll: the box keeps focus while the user scrolls the page with the wheel, and a
    // plain focus() on every 5 s refresh scrolled the overview back up to it
    el.focus({ preventScroll: true });
    try { if (f.s != null) el.setSelectionRange(f.s, f.e ?? f.s); } catch {}
  }

  // the parts of a task's page that stay: the conversation, and the box that messages it
  private drawTask() {
    const t = this.task;
    showEl(this.convEl, !!t); showEl(this.barEl, !!t);
    // nothing stands above the conversation, whatever the state: where it stands is its last line,
    // the buttons are at the foot. No Details there (the user, 2026-12-17)
    if (!t) { morph(this.lowEl); return; }
    const conv = this.conv(t), at = [t.state, t.runs.length, t.wt?.merge?.state, t.ship?.state].join();
    if (at !== this.gitAt) { if (this.gitAt) this.git!.load(); this.gitAt = at; } // a run ended, a branch merged
    // a task without a project (Analytics, All projects) has no indexed conversation: its work
    // and its answer show here
    morph(this.lowEl, planShown(t) ? h('ol', { class: 'tp-plan', 'data-key': 'plan', 'aria-label': 'The plan' },
      ...t.steps.map(s => h('li', { class: s.state, 'data-key': 'plan:' + s.n }, h('i', { role: 'img', 'aria-label': s.state === 'todo' ? 'To do' : STATE[s.state] }, MARK[s.state]), h('span', {}, s.title)))) : null,
      t.state === 'done' && (!t.pid || conv.missing) ? this.answerBox(t) : null,
      t.state === 'running' && t.live && conv.missing ? this.work(t, false, true) : null);
    this.drawBar();
  }
  private drawBar() {
    const t = this.task;
    if (!t) return;
    const to = this.asksHere.find(x => x.key === this.aim), b = this.bar(t), key = t.id + ':note', busy = this.busy.has(key), set = this.busy.has(t.id);
    const pick = b.kind === 'follow' && this.goesOn && this.next?.pv?.canFresh ? this.next : null;
    if (this.goesOn && this.next && this.nextAt !== `${t.sid}:${t.runs.length}`) { this.nextAt = `${t.sid}:${t.runs.length}`; this.next.load(); }
    // Go! as in the new-task box (the user, 2026-12-19); what it does is its tooltip and the hint under it
    sendArrow(this.addBtn, this.sendingNext ? 'Sending' : pick?.to === 'fresh' ? 'Send to a new session' : b.sendText && promptOf(this.text) ? b.sendText : b.send);
    if (this.sendingNext) morph(this.barHint, thinking('send:' + t.id, pick?.to === 'continue' ? 'Sending your prompt' : 'Deciding where it goes'));
    else morph(this.barHint, h('span', {}, pick ? pick.line(false).text : ''));
    // a stopped task goes on without a word too; everything else needs one
    this.addBtn.disabled = busy || b.kind === 'wait' || !(b.bare || b.kind === 'follow' && t.state !== 'done') && !promptOf(this.text) && !notReady(this.text);
    this.addErr.textContent = this.errors.get(key) || this.errors.get(t.id) || '';
    morph(this.barMerge, stuck(t) ? h('div', { class: 'tp-merge', 'data-key': 'merge' }, statePill(chipOf(t)), h('span', {}, mergeLine(t))) : null);
    morph(this.barStop, ...this.actsOf(t, set, true));
    const ask = stopAsk(t);
    morph(this.barHalt, ask ? this.stopOf(t, ask, set) : null);
    morph(this.barAim, aimLine(to ? to.p && this.permCards.get(to.p.id)?.card.asking || to.q : null, this.asksHere.length, barOf(t).kind === 'say' ? 'Message the task instead' : null, answer => this.aimAt(answer ? this.asksHere[0].key : null)));
    // the next step, or the likely answer to a question (not for a secret or a thing only the user
    // can do), in the empty box by itself
    const a = to?.a && ['decision', 'info', 'approval'].includes(to.a.kind) && t.state !== 'running' ? to.a : null;
    const sug = !!a || b.kind === 'follow' && !!t.sid, kind = a ? 'ask' : 'task', of = a ? t.id + '/' + a.id : t.id;
    const stamp = a ? `${a.id}:${t.runs.length}` : `${t.runs.length}:${t.runs.at(-1)?.ended || 0}:${t.state}`;
    // each question has its own, so going from one to the other and back loses none
    const sk = a ? key + '#' + a.id : key;
    this.barSug = sug ? () => this.wantSug(sk, kind, of, stamp, true) : null;
    const was = this.text.placeholder, take = sug ? this.showSug(this.text, sk, kind, of, stamp, b.hint, true) : null;
    if (!sug) { this.text.placeholder = b.hint; this.text.classList.remove('has-sug'); }
    if (this.text.placeholder !== was) this.fitText();
    morph(this.barTop, promptOf(this.text) ? null : take);
    morph(this.barOpts, t.pending ? null : [
      permSwitch(t.mode, m => this.act(t, 'mode', { mode: m }), { disabled: set, scope: t.state === 'running' ? (t.live ? 'for this task, from now on' : 'for this task, from its next run') : 'for this task and its follow-ups' }),
      pick ? pick.button(set || busy) : null,
      this.taskModel(t, set)]);
  }
  private bar(t: BoardTask) {
    const to = this.asksHere.find(x => x.key === this.aim);
    return barOf(t, !to ? null : to.p ? permBar(to.p, this.permCards.get(to.p.id)?.card.asking) : askBar(to.a!, to.all.length, this.heldAsk(to.key)));
  }
  // sends the box: the answer to what Claude asks, a message into the running session, or its next turn. bare: the button, which
  // also goes on with an empty box
  private async tell(bare = false) {
    const t = this.task, b = t && this.bar(t);
    if (!t || !b || b.kind === 'wait') return;
    const key = t.id + ':note', empty = !promptOf(this.text) && !notReady(this.text);
    if (empty && !(bare && (b.bare || b.kind === 'follow' && t.state !== 'done'))) { this.text.focus(); return; }
    const text = empty ? '' : this.said(this.text, key);
    if (text == null) return;
    const typed = this.text.value;
    this.convs.get(t.id)?.toEnd();
    const to = this.asksHere.find(x => x.key === this.aim);
    if (to) {
      // the question leaves at once, and its words with it; the next one finds an empty box
      this.text.value = ''; clearFiles(this.text); this.want = null; this.fitText();
      if (to.p) { this.permCards.get(to.p.id)?.card.tell(text); this.render(); return; }
      // one of several: the words become its answer, sent with the others ("Send answers")
      if (this.heldAsk(to.key)) {
        this.picks = pickOf(this.picks, to.key, askValue(to.a!.kind, text), false);
        this.want = this.groups.get(to.key)!.find(g => !this.picks.has(g.key))?.key || null;
        this.render(); return;
      }
      await this.answerAsk(t, to.a!, to.all, askValue(to.a!.kind, text));
      if (text && this.errors.has(to.key)) this.giveBack(to.key, text);
      return;
    }
    // Auto, or a fresh session: the server decides and says where it went
    const pick = b.kind === 'follow' && this.goesOn && this.next?.pv?.canFresh ? this.next : null;
    if (pick && !(pick.sure && pick.to === 'continue')) { await this.sendNext(t, pick, text, typed, key); return; }
    if (b.kind === 'say') await this.act(t, 'say', { text }, key); else await this.act(t, 'again', { note: text }, key);
    if (this.errors.has(key)) { if (this.disposed) stash(this.draftKey, typed); return; } // its tab was left meanwhile
    // what was typed while it was on its way stays
    this.text.value = this.text.value === typed ? '' : this.text.value.startsWith(typed) ? this.text.value.slice(typed.length).trimStart() : this.text.value;
    clearFiles(this.text); this.fitText(); this.drawBar();
  }

  private sendingNext = false;
  private async sendNext(t: BoardTask, pick: NextPick, text: string, typed: string, key: string) {
    this.busy.add(key); this.errors.delete(key); this.sendingNext = true; this.drawBar();
    let to: string | null = null;
    try {
      const r = await api.sendNext(t.sid!, text, pick.mode, t.mode);
      if (r.mode === 'fresh' && r.task) to = r.task;
    } catch (e) { this.errors.set(key, (e as Error).message); }
    this.busy.delete(key); this.sendingNext = false;
    if (this.errors.has(key)) { if (this.disposed) stash(this.draftKey, typed); else this.drawBar(); return; }
    this.text.value = this.text.value === typed ? '' : this.text.value.startsWith(typed) ? this.text.value.slice(typed.length).trimStart() : this.text.value;
    clearFiles(this.text);
    if (this.disposed) return; // its tab was left meanwhile: the sidebar shows what started
    this.fitText(); this.drawBar();
    if (to) location.hash = taskHash(to);
  }

  // what is typed and not sent, for when this page is built again (drafts.ts); never what is on its way
  private offDraft = () => {};
  private get draftKey() { return this.opts.task ? 'task:' + this.opts.task : this.opts.analytics ? 'analytics' : 'home'; }
  private keepWords() {
    const id = this.opts.task;
    stash(this.draftKey, id && this.busy.has(id + ':note') ? '' : this.text.value);
    if (id) stash('aim:' + id, this.text.value.trim() && this.want || '');
  }

  // a prompt that did not go out comes back into the box, with why; its page is gone (opentask.ts)
  private wantPid: string | null = null;
  // the project picker (projpick.ts): the list it was drawn from
  private pickedSig: string | null = null;
  // a project added (pid: picked) or taken off the list: the list comes again with the change
  private listChanged(pid: string | null, removed?: string) {
    if (pid) { this.wantPid = pid; this.pick.value = pid; }
    if (removed && this.pick.value === removed) this.pick.value = '';
    this.pickedSig = null; this.model.paint(); this.load();
  }
  private putBack() {
    const l = takeLost();
    if (!l) return;
    this.text.value = [l.text, this.text.value.trim()].filter(Boolean).join('\n\n'); this.fitText();
    this.unsent = { id: l.id, text: l.text };
    this.wantPid = l.pid; // the picker's list may not be here yet
    this.addErr.textContent = 'Not sent: ' + l.error;
  }

  // given: a ready-made text (an example on the Analytics page); what is typed in the box stays
  async add(given?: string) {
    const hold = given == null ? notReady(this.text) : '';
    if (hold) { this.addErr.textContent = hold; return; }
    const text = given ?? promptOf(this.text);
    if (!text) { this.text.focus(); return; }
    this.addErr.textContent = '';
    // the task is in the list and the box is free for the next one before the server answers
    const id = idFor(text, this.unsent), pid = this.pick.value || null;
    const unit = this.opts.analytics ? view.mode() : null;
    const b = { id, text, pid, mode: this.perm, autoRun: true, ...this.model.value(), ...(unit ? { scope: 'analytics' as const, unit } : {}) };
    this.pending.set(id, pendingTask({ id, text, pid, project: unit ? 'Analytics' : pid === '*' ? 'All projects' : this.nameOf(pid), mode: this.perm, analytics: unit }));
    tellSent({ sent: this.pending.get(id)! });
    if (given == null) { this.text.value = ''; clearFiles(this.text); this.fitText(); } this.pick.value = ''; this.model.paint();
    if (matchMedia('(pointer: coarse)').matches) this.text.blur(); // the keyboard would cover the new row
    this.render();
    this.listEl.querySelector(`[data-key="row:${id}"]`)?.scrollIntoView({ block: 'nearest', behavior: glide() });
    answered();
    this.opts.onAdded?.(id);
    try {
      const task = await sendTask(() => api.addTask(b), () => !!this.data?.tasks.some(t => t.id === id));
      if (task && this.data && !this.data.tasks.some(t => t.id === task.id)) this.data.tasks.unshift(task);
      const note = twinNote(id, task);
      if (note) this.addErr.textContent = note;
      arrived(id, task);
    } catch (e) {
      const here = this.data?.tasks.some(t => t.id === id), error = (e as Error).message;
      if (here || !this.opts.onAdded) tellSent({ settled: id, task: null });
      else notSent({ id, text, pid, error });
      // not sent: the words go back in the box, in front of whatever was typed since
      if (!here && !this.opts.onAdded) {
        this.text.value = [text, this.text.value.trim()].filter(Boolean).join('\n\n'); this.fitText();
        this.unsent = { id, text };
        if (pid && !this.pick.value) this.pick.value = pid;
        this.addErr.textContent = 'Not sent: ' + error;
      }
    }
    this.pending.delete(id);
    this.render();
  }
  private nameOf(pid: string | null) { return this.data?.projects.find(p => p.id === pid)?.name ?? null; }

  // gone: the Needs you items this action answers; they leave at once (OK, Delete, an answer) and
  // come back with the error if the server says no
  private async act(t: BoardTask, action: Parameters<typeof api.taskAction>[1], b: Record<string, unknown> = {}, key = t.id, gone: string[] = []) {
    if (this.busy.has(key)) return;
    if (action === 'seen') gone = [t.id + ':seen'];
    if (action === 'delete') gone = ['del:' + t.id];
    if (gone.length) {
      this.busy.add(key); this.errors.delete(key);
      // the last answer sends its task (and the fan-out's others) back to work: it reads so at once
      const sentOn: string[] = [];
      if (action === 'answer') for (const g of gone) {
        const at = g.indexOf(':'), u = this.data?.tasks.find(x => x.id === g.slice(0, at));
        const now = u && guess(u, 'answer', { ask: g.slice(at + 1) }, () => null);
        if (now) { this.over.set(u!.id, now); sentOn.push(u!.id); }
      }
      await this.opt.run(gone, () => api.taskAction(t.id, action, b).finally(() => { for (const id of sentOn) this.over.delete(id); }), {
        ok: r => { if (!this.data) return;
          if (action === 'delete') { this.data.tasks = this.data.tasks.filter(x => x.id !== t.id); return; }
          const i = this.data.tasks.findIndex(x => x.id === t.id);
          if (i >= 0 && r.task) this.data.tasks[i] = r.task;
          else if (i >= 0 && action === 'seen') this.data.tasks[i] = { ...this.data.tasks[i], seen: true };
          if (action === 'answer') {
            this.drafts.delete(key);
            // until a live message brings the task back with it, keep the answer here (no flash back)
            // (gone holds "<task>:<ask>" of every fan-out twin answered together)
            for (const g of gone) {
              const at = g.indexOf(':'), tk = this.data.tasks.find(x => x.id === g.slice(0, at));
              const ask = tk?.asks.find(x => x.id === g.slice(at + 1));
              if (ask && ask.answer == null) ask.answer = String(b.answer);
            }
          } },
        err: e => this.errors.set(key, e.message) });
      this.busy.delete(key); this.render();
      return;
    }
    // what it starts reads as running at once, not after the round trip
    const g = guess(t, action, b, pid => this.nameOf(pid));
    if (g) this.over.set(t.id, g);
    this.busy.add(key); this.errors.delete(key); this.render();
    try {
      const r = await api.taskAction(t.id, action, b);
      if (r.task && this.data) { const i = this.data.tasks.findIndex(x => x.id === t.id); if (i >= 0) this.data.tasks[i] = r.task; }
      if (action === 'answer' || action === 'again') this.drafts.delete(key);
    } catch (e) { this.errors.set(key, (e as Error).message); }
    this.over.delete(t.id);
    this.busy.delete(key); this.render();
  }

  // what a box sends: its words plus its attached files; null = nothing to send yet, or a file
  // is still uploading or failed to (the card says so)
  private said(box: PromptBox, errKey: string) {
    if (this.busy.has(errKey)) return null; // the last one is still on its way: keep what is typed
    const hold = notReady(box);
    if (hold) { this.errors.set(errKey, hold); this.render(); return null; }
    const v = promptOf(box);
    if (!v) { box.focus(); return null; }
    return v;
  }
  // sent: the box's files go too, unless the send came back with an error
  private sent(box: PromptBox, errKey: string) { if (!this.errors.has(errKey)) clearFiles(box); }

  private render() {
    if (this.disposed) return;
    // a prompt sent before the board has loaded shows too
    const base = this.data || (this.pending.size ? { tasks: [], projects: [], ships: {} } as Board : null);
    if (!base) return;
    const all = withPending(base.tasks, this.pending.values(), this.over);
    const d: Board = { ...base, tasks: this.opts.task ? ofTask(all, this.opts.task) : this.opts.analytics ? all.filter(t => t.analytics) : all };
    if (this.opts.task) this.task = d.tasks.find(t => t.id === this.opts.task && !this.opt.hides('del:' + t.id)) || null;
    this.count = d.tasks.length;
    // it had arrived after all: take its words out of the box again
    if (this.unsent && base.tasks.some(t => t.id === this.unsent!.id)) {
      if (promptOf(this.text) === this.unsent.text) { this.text.value = ''; this.fitText(); }
      this.unsent = null; this.addErr.textContent = '';
    }
    recheckStop(id => { const t = all.find(x => x.id === id); return t ? stopAsk(t)?.title ?? null : undefined; });
    if (heldBy(this.el, () => this.render())) return; // a click in progress
    // On a touch screen nothing moves while a box has focus: a redraw there replaced the card
    // being typed in (its "2m ago" ticked), the keyboard closed and reopened and the page
    // jumped. The redraw waits for the box to lose focus (focusout above).
    if (this.typing()) { this.held = true; return; }
    this.held = false;
    const focus = this.saveFocus();
    // project picker: keep the choice across refreshes
    const want = this.pick.value;
    if (this.data && this.pickedSig !== pickSig(d.projects)) {
      this.pickedSig = pickSig(d.projects);
      this.pick.setProjects(d.projects);
      this.pick.value = want;
      if (this.wantPid && !want) this.pick.value = this.wantPid;
      this.wantPid = null;
    }
    this.model.paint();
    // morph(): unchanged items stay put, with their typed text, open menus and hover (util.ts);
    // keepPlace(): what is on screen (the box being typed in) stays where it was
    this.autoCands = [];
    keepPlace(this.el, () => {
      morph(this.todoEl, ...this.todo(d));
      const { rows, fin } = this.list(d);
      morph(this.listEl, ...rows);
      morph(this.finEl, fin);
      if (this.opts.task) this.drawTask();
      this.mountConvs();
      refit(this.el);
      this.restoreFocus(focus);
    });
    this.autoSug();
    this.seeOpen();
    // a task's page: all of it is here, unless its conversation is still on its way
    if (this.opts.task && this.data && !this.convs.get(this.opts.task)?.loading) this.opts.onReady?.();
    this.opts.onChange?.();
  }
  private typingIn(a: Element | null) { return !!a && this.el.contains(a) && (a.tagName === 'TEXTAREA' || a.tagName === 'INPUT' || a.hasAttribute('data-prompt')); }
  // the new-task box is never redrawn, so it holds nothing back: it keeps focus after a send, and
  // the sent task (and everything after it) stayed invisible until the user clicked elsewhere
  private typing() { const a = document.activeElement; return this.touch && a !== this.text && this.typingIn(a); }

  // sessions this panel shows as a reply card: the phone's session list leaves them out (a
  // running task goes the other way: listed as its session, left out here via showSessions)
  sids() { return new Set<string>([...this.shownReplies(), ...this.goingReplies()].map(r => r.sid)); }
  // sessions working on a follow-up sent from here: under Working, never under Needs you
  private goingReplies() { return this.opts.analytics || this.opts.task ? [] : this.repliesList.filter(r => r.follow?.state === 'running' && !this.opt.hides('reply:' + r.sid)); }
  // phone: only the replies that ask for a decision; "X is done" stays on the desktop
  private shownReplies() {
    if (this.opts.analytics || this.opts.task) return [];
    const list = this.repliesList.filter(r => r.follow?.state !== 'running' && !this.opt.hides('reply:' + r.sid));
    if (!this.opts.phone) return list;
    return list.filter(r => {
      const key = 'reply:' + r.sid;
      return phoneReply({ text: r.text, asks: r.follow?.asks?.length || 0, running: false, failed: !!r.follow?.error,
        draft: !!this.drafts.get(key)?.trim(), error: this.errors.has(key) });
    });
  }

  // What the model picker offers for the picked project. No model picked = the project's latest
  // session's, or (project still to be found) the one most tracked projects use.
  private modelData(pid: string | null): ModelData | null {
    const d = this.data;
    if (!d) return null;
    return { models: d.models || [], groups: d.groups || [], project: d.projects.find(x => x.id === pid)?.model || usualModel(d.projects) };
  }

  // ---------------------------------------------------------------- needs you
  private todo(d: Board) {
    // the desktop's home: the sidebar has them all, and each is answered in its own tab. Only a request
    // with no page to open keeps its card here
    if (this.opts.side) {
      const l = this.permsList.filter(p => p.until > Date.now() && homeless(p) && !this.opt.hides('perm:' + p.id));
      this.needN = l.length;
      return l.length ? [h('div', { class: 'bd-todo-h' }, h('b', {}, 'Needs you'), h('span', {}, l.length)), ...l.map(p => this.permItem(p))] : [];
    }
    const items: HTMLElement[] = [], finished: HTMLElement[] = [];
    this.asksHere = [];
    this.groups = new Map();
    const sorted = d.tasks.filter(t => !this.opt.hides('del:' + t.id)).sort((a, b) => a.updated - b.updated);
    // the same open question from several projects of one fan-out: one item, one answer for all
    const twins = new Map<string, { t: BoardTask; a: BoardAsk }[]>();
    const twinKey = (t: BoardTask, a: BoardAsk) => t.group?.fan && !this.apart.has(t.group.id + ':' + (a.twin || a.id)) ? t.group.id + ':' + (a.twin || a.id) : null;
    for (const t of sorted) for (const a of t.asks) {
      const k = a.answer == null && twinKey(t, a);
      if (k) twins.set(k, [...(twins.get(k) || []), { t, a }]);
    }
    // a task's own page: its questions only, though one may be asked for its other projects too
    const own = this.opts.task ? sorted.filter(t => t.id === this.opts.task) : sorted;
    const perms = this.permsList.filter(p => p.until > Date.now() && (!this.opts.analytics && !this.opts.task || p.owner.kind === 'task' && own.some(t => t.id === (p.owner as { id: string }).id)) && !this.opt.hides('perm:' + p.id));
    if (this.opts.task) {
      for (const p of perms) this.asksHere.push({ key: 'perm:' + p.id, q: p.questions?.[0]?.question || p.cmd || p.head.join(''), p, all: [] });
      for (const t of own) for (const a of t.asks) {
        if (a.answer != null || this.opt.hides(t.id + ':' + a.id)) continue;
        const k = twinKey(t, a), all = k ? twins.get(k)! : [];
        this.asksHere.push({ key: t.id + ':' + a.id, q: a.question, a, all: all.length > 1 ? all : [] });
      }
      this.takeAim();
    }
    for (const t of own) {
      if (t.state === 'unrouted') items.push(this.routeItem(t, d));
      if (t.state === 'targets') items.push(this.targetsItem(t, d));
      let first = true; // a task's answer shows once, with its first open question
      const shown: { a: BoardAsk; all: { t: BoardTask; a: BoardAsk }[]; withAnswer: boolean }[] = [];
      for (const a of t.asks) {
        if (a.answer != null || this.opt.hides(t.id + ':' + a.id)) continue; // answered, or being answered
        const k = twinKey(t, a), all = k ? twins.get(k)! : [];
        if (all.length > 1) { if (this.opts.task || all[0].a === a) shown.push({ a, all, withAnswer: false }); }
        else { shown.push({ a, all: [], withAnswer: first }); first = false; }
      }
      // several questions of one task are picked first and sent together (askpick.ts)
      const group = shown.map(x => ({ key: t.id + ':' + x.a.id, t, a: x.a, all: x.all }));
      for (const g of group) this.groups.set(g.key, group);
      for (const x of shown) items.push(this.askItem(t, x.a, x.all, x.withAnswer));
      // finished, but its work never reached the main folder: that needs the user, it is not done
      // (on its own page the message box says it, beside its Merge button: drawBar)
      if (stuck(t)) { if (!this.opts.task) items.push(this.mergeItem(t)); }
      else if (t.state === 'done' && t.seen === false && !shipPending(t) && (!this.opts.phone || this.opts.analytics) && !this.opt.hides(t.id + ':seen')) finished.push(this.doneItem(t));
    }
    // projects whose finished tasks wait for the user to confirm, once, how the project goes live
    const waiting = new Map<string, BoardTask[]>();
    for (const t of own) if (t.pid && t.state === 'done' && t.ship?.state === 'unconfirmed') waiting.set(t.pid, [...(waiting.get(t.pid) || []), t]);
    for (const [pid, ts] of waiting) items.unshift(this.recipeItem(pid, ts));
    // the last reply of each prompt you asked in a session of your own, newest first
    const reps = this.shownReplies().map(r => this.replyItem(r));
    // requests Claude is waiting on right now come first: the session is paused until answered.
    // Then the open sessions that wait in their own window (one with a request card shows only that)
    const asked = new Set(perms.map(p => p.sid));
    items.unshift(...perms.map(p => this.permItem(p)), ...this.waiting.filter(w => !asked.has(w.id)).map(w => w.card()));
    const fl = this.flash && this.flash.until > Date.now() ? h('div', { class: 'bd-flash', 'data-key': 'flash' }, this.flash.text) : null;
    const n = this.needN = items.length + reps.length;
    if (!items.length && !finished.length && !reps.length) return fl ? [fl] : [];
    // a task's page with one thing to answer: the last line of its conversation already says "Needs you"
    if (this.opts.task && n === 1) return [fl, ...items, ...finished];
    return [h('div', { class: 'bd-todo-h' }, h('b', {}, this.opts.analytics && !n ? 'Answers' : 'Needs you'), n ? h('span', {}, n) : null,
      h('em', {}, items.length ? 'What the sessions can’t do without you. Answering a task’s last question sends the answers back and the session carries on.'
        : reps.length ? 'What your sessions said when they finished. OK, merge their work, or send a follow-up to the same session.' : 'Finished tasks, in one line each.'),
      reps.length > 1 ? h('button', { class: 'chip ghost', 'data-key': 'okall', title: 'Mark every reply as seen', onclick: () => this.replyOkAll() }, 'OK all') : null),
      fl, ...items, ...reps, ...finished.reverse()];
  }

  // A finished turn of one of your own sessions: what you asked, its last message, and
  // OK (seen) / Merge (commit, and merge a worktree's branch) / a follow-up to the same session.
  // page: as a line of a list that links to its session
  private replyItem(r: Reply, page = false) {
    const key = 'reply:' + r.sid, busy = this.busy.has(key) || r.merging;
    const running = r.follow?.state === 'running';
    const asks = running ? [] : r.follow?.asks || [];
    const m = r.merge;
    const n = (k: number, w: string) => `${k} ${w}${k === 1 ? '' : 's'}`;
    const mergeLine = m.kind === 'worktree' ? `On its own branch ${m.branch}: ${m.dirty ? n(m.dirty, 'uncommitted file') : 'nothing uncommitted'}, ${n(m.ahead, 'commit')} not in ${m.base}`
      : m.kind === 'main' ? (m.count ? `${n(m.count, 'file')} this session changed ${m.count === 1 ? 'is' : 'are'} not committed on ${m.branch}` : `Nothing of this session’s is left uncommitted on ${m.branch}`)
      : m.why;
    const mergeTip = m.kind === 'worktree' ? `Commit everything in the worktree, then merge ${m.branch} into ${m.base} in the main folder`
      : m.kind === 'main' ? `Commit only the files this session wrote, on ${m.branch}:\n${m.files.join('\n')}` : '';
    const note = promptBox({ class: 'bd-ans', 'data-k': key, 'aria-label': 'Follow-up', placeholder: FOLLOW_HINT,
      ...enterSends(() => send()),
      oninput: () => this.drafts.set(key, note.value) });
    note.value = this.drafts.get(key) || ''; autoGrow(note);
    const sug = r.canFollow && !running && r.text ? this.suggestable(note, key, 'reply', r.sid, `${r.at}:${r.follow?.at || 0}`, FOLLOW_HINT, !asks.length) : null;
    const send = async () => { const v = this.said(note, 'reply:' + r.sid); if (v == null) return; await this.replyAct(r, 'follow', { note: v }); this.sent(note, 'reply:' + r.sid); };
    const open = () => { location.hash = '#/p/' + encodeURIComponent(r.pid) + '/chat/' + encodeURIComponent(r.sid); };
    const land = needsAnswer(r.text) ? null : landOfReply(r);
    // phone: what it is about and where it stands; a press opens its page, or (Needs you) the reply and its buttons
    const phone = !!this.opts.phone;
    if (phone && foldReply({ asks: asks.length, running, failed: !!r.follow?.error, draft: !!this.drafts.get(key)?.trim(), error: this.errors.has(key) }, !page && this.unfolded.has(key))) {
      const unread = this.marks && !running && replyUnread(r);
      return h('div', { class: (page ? 'bd-task-row lean' : 'bd-item reply folded') + (unread ? ' unread' : ''), 'data-key': key },
        lineRow({ title: titleOf({ text: r.title || r.prompt }), full: r.prompt.slice(0, 300), state: page ? ['done', land ? LAND[land.at] : 'Finished'] : ['needs-you', 'Needs you'], land: page ? land : null, project: r.project, when: ago(r.at), unread, draft: rowDraft('s:' + r.sid),
          ...(page ? { href: chatHash(r.pid, r.sid) } : { press: () => { this.unfolded.add(key); this.render(); } }) }),
        this.err(key));
    }
    return h('div', { class: 'bd-item reply' + (running ? ' running' : ''), 'data-key': key },
      h('div', { class: 'bd-ihead' }, h('span', { class: 'bd-tag' + (asks.length ? ' alarm' : '') }, running ? 'Working' : asks.length ? 'Allow?' : 'Reply'), h('span', { class: 'bd-proj' }, r.project),
        h('span', { class: 'bd-task', title: r.prompt }, short(r.prompt, 140)), h('span', { class: 'bd-part', title: new Date(r.at).toLocaleString() }, ago(r.at))),
      running ? h('div', { class: 'bd-why bd-going' }, thinking('reply:' + r.sid + r.follow!.at, 'The session is working on your follow-up'), h('span', {}, `following up in the same session for ${dur(Date.now() - r.follow!.at)}`)) : null,
      r.text ? h('div', { class: 'bd-reply' }, ...linkFiles(md(r.text), r.sid)) : null,
      r.follow?.error ? h('div', { class: 'bd-err' }, r.follow.error) : null,
      ...asks.map(a => h('div', { class: 'bd-perm', 'data-key': key + ':' + a.id },
        h('div', { class: 'bd-q' }, a.cmd ? 'Blocked: allow this command?' : `Blocked: allow ${a.tool}?`, a.why ? h('span', { class: 'bd-why' }, ' ', a.why) : null),
        a.cmd ? h('pre', { class: 'bd-cmd' }, a.cmd) : a.detail ? h('pre', { class: 'bd-cmd' }, a.detail) : null,
        h('div', { class: 'bd-opts' },
          h('button', { class: 'chip go', disabled: busy, title: asks.length > 1 ? 'The session goes on once every blocked command is answered' : 'Resume the session with this command allowed', onclick: () => this.replyAct(r, 'allow', { ask: a.id, answer: 'Allow' }) }, 'Allow'),
          h('button', { class: 'chip', disabled: busy, title: 'Follow-ups of this session may run any command, without asking again', onclick: () => this.replyAct(r, 'allow', { ask: a.id, answer: 'Allow all commands for this session' }) }, 'Allow all for this session'),
          h('button', { class: 'chip', disabled: busy, onclick: () => this.replyAct(r, 'allow', { ask: a.id, answer: 'Deny' }) }, 'Deny')))),
      !running ? h('div', { class: 'bd-why', title: mergeTip }, mergeLine) : null,
      h('div', { class: 'bd-opts' },
        h('button', { class: 'chip go', disabled: busy || running, title: 'Seen: take it off the list', onclick: () => this.replyAct(r, 'ok') }, 'OK'),
        m.can ? h('button', { class: 'chip', disabled: busy || running, title: mergeTip, onclick: () => this.replyAct(r, 'merge') },
          r.merging || this.busy.has(key + ':merge') ? 'Merging…' : m.kind === 'main' ? 'Commit' : 'Merge') : null,
        h('button', { class: 'chip ghost', title: 'Read the whole session: prompts, replies and tool calls', onclick: open }, 'Open session'),
        phone && this.unfolded.has(key) ? h('button', { class: 'chip ghost bd-less', onclick: () => { this.unfolded.delete(key); this.render(); } }, 'Less') : null),
      r.canFollow && !running ? this.composer(note, { sug,
        runs: [permSwitch(r.perm, m => this.replyAct(r, 'perm', { mode: m }), { disabled: busy, scope: 'for follow-ups of this session' })],
        acts: [h('button', { class: 'chip bd-send', disabled: busy, title: 'One more turn of the same session, run in the background in its folder (' + SEND_KEY + ')', onclick: send }, 'Send follow-up')] }) : null,
      this.err(key));
  }
  // a live permission request: Claude waits on it right now (server/perms.mjs). Built once, then
  // reused on every redraw: the card holds what is typed and picked in it (permcard.ts)
  private permCards = new Map<string, { el: HTMLElement; card: PermCard; aim: HTMLElement }>();
  private permItem(p: PermRequest) {
    const had = this.permCards.get(p.id);
    const key = 'perm:' + p.id;
    const aimed = (el: HTMLElement, aim: HTMLElement) => { el.classList.toggle('aimed', this.asksHere.length > 1 && this.aim === key); morph(aim, this.aimBtn(key)); return el; };
    if (had) { had.card.update(p); return aimed(had.el, had.aim); }
    const whose = p.owner.kind === 'task' ? 'Task' : p.owner.kind === 'reply' ? 'Follow-up' : 'Session';
    // it leaves at once, and comes back with the error if the answer did not get through
    const card = new PermCard(p, b => {
      this.opt.run([key], () => api.answerPerm(p.id, b), {
        ok: () => { this.permsList = this.permsList.filter(x => x.id !== p.id); this.permCards.delete(p.id); },
        err: e => { card.fail(e.message); if (this.opts.task && b.text) this.giveBack(key, b.text); this.loadPerms(); } });
    }, !this.opts.task ? null : { changed: () => this.drawBar(), aim: text => {
      if (text && !promptOf(this.text)) { this.text.value = text; this.fitText(); }
      this.aimAt(key);
    } });
    const aim = h('span', { class: 'bd-aim' });
    const el = h('div', { class: 'bd-item perm-live', 'data-key': key },
      h('div', { class: 'bd-ihead' }, h('span', { class: 'bd-tag alarm' }, p.kind === 'question' ? 'Question' : p.kind === 'plan' ? 'Plan' : 'Allow?'), p.project ? h('span', { class: 'bd-proj' }, p.project) : null,
        p.title ? h('span', { class: 'bd-task', title: p.title }, whose + ': ' + short(p.title, 120)) : null, aim), card.el);
    this.permCards.set(p.id, { el, card, aim });
    return aimed(el, aim);
  }
  private async replyAct(r: Reply, action: 'ok' | 'merge' | 'follow' | 'allow' | 'perm', b: Record<string, unknown> = {}) {
    const key = 'reply:' + r.sid;
    if (this.busy.has(key)) return;
    // OK: the card leaves at once and the server catches up behind it
    if (action === 'ok') {
      this.busy.add(key); this.errors.delete(key);
      await this.opt.run([key], () => api.replyAction(r.sid, 'ok'), {
        ok: () => { this.repliesList = this.repliesList.filter(x => x.sid !== r.sid); },
        err: e => this.errors.set(key, e.message) });
      this.busy.delete(key);
      return;
    }
    this.busy.add(key); if (action === 'merge') this.busy.add(key + ':merge');
    this.errors.delete(key);
    // a sent follow-up shows as working at once, an answered blocked command leaves at once;
    // both are put back if the server says no
    const follow = r.follow, draft = this.drafts.get(key);
    if (action === 'follow') { r.follow = { state: 'running', prompt: String(b.note || ''), at: Date.now(), error: null, asks: [] }; this.drafts.delete(key); }
    if (action === 'allow' && follow) r.follow = { ...follow, asks: follow.asks.filter(a => a.id !== b.ask) };
    this.render();
    try {
      const res = await api.replyAction(r.sid, action, b);
      if (res.done) { this.flash = { text: `${r.project}: ${res.done}`, until: Date.now() + 12e3 }; setTimeout(() => this.render(), 12.5e3); }
    } catch (e) {
      this.errors.set(key, (e as Error).message);
      r.follow = follow;
      if (action === 'follow' && draft && !this.drafts.get(key)) this.drafts.set(key, draft);
    }
    this.busy.delete(key); this.busy.delete(key + ':merge');
    await this.loadReplies();
  }
  // ---------------------------------------------------------------- suggested follow-ups
  // Hooks a follow-up box up to its suggestion: grey words in the empty box, taken with Tab or
  // the button under them. Returns that button.
  // auto: fetched by itself (autoSug); else once the box gets focus
  private suggestable(note: PromptBox, key: string, kind: 'reply' | 'task' | 'ask', id: string, stamp: string, base: string, auto = false) {
    // not on touch: a fetch on focus redrew the card while the keyboard opened
    if (!matchMedia('(pointer: coarse)').matches) note.addEventListener('focus', () => this.wantSug(key, kind, id, stamp, false));
    note.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || note.value.trim()) return;
      e.preventDefault();
      this.wantSug(key, kind, id, stamp, true);
    });
    return this.showSug(note, key, kind, id, stamp, base, auto);
  }
  private showSug(note: PromptBox, key: string, kind: 'reply' | 'task' | 'ask', id: string, stamp: string, base: string, auto: boolean) {
    if (auto) this.autoCands.push({ key, stamp, quiet: true, kind, id });
    const s = this.sugs.get(key), b = sugBox(s && s.stamp === stamp ? s : null, base);
    note.placeholder = b.placeholder;
    // placeholders clear on focus (styles.css); a suggestion must stay readable until you type
    note.classList.toggle('has-sug', b.ghost);
    if (!b.ghost) return b.note ? h('span', { class: 'bd-sug-wait', 'data-key': key + ':sug' }, b.note) : null;
    return h('button', { class: 'chip bd-sug', 'data-key': key + ':sug', title: 'Puts the suggested words in the box, to edit or send. Nothing is sent yet.',
      onclick: () => this.wantSug(key, kind, id, stamp, true) }, 'Use this suggestion', h('kbd', {}, 'Tab'));
  }
  // Every box that messages a session (a follow-up, an answer, a note before it continues): the
  // words across the full width, the button that takes the suggestion while the box is empty, then what it
  // runs with and the send button, always in the same corner. The button turns black once there is
  // something to send (ready: it goes on without a word too). All of that is CSS on the box's own
  // state (board.css), so typing needs no redraw.
  private composer(note: PromptBox, o: { acts: (HTMLElement | null)[]; sug?: HTMLElement | null; runs?: (HTMLElement | null | undefined)[]; title?: string; why?: string; ready?: boolean }) {
    return h('div', { class: 'bd-next' + (o.ready ? ' ready' : '') },
      o.title ? h('div', { class: 'bd-next-h' }, h('b', {}, o.title), h('span', { class: 'bd-why' }, o.why)) : null,
      note,
      o.sug ? h('div', { class: 'bd-sugs' }, h('div', {}, o.sug)) : null,
      h('div', { class: 'bd-next-row' }, o.runs ? h('div', { class: 'bd-runs-with' }, ...o.runs) : null, h('div', { class: 'bd-next-go' }, ...o.acts)));
  }
  // after a render: fetch the suggestions of the to-do cards that need no answer, a few at a
  // time (the next ones start as these come back and redraw)
  private autoSug() {
    const picks = pickAuto(this.autoCands, this.sugs, this.autoTried);
    if (!picks.length) return;
    for (const c of picks) this.autoTried.add(c.key + '@' + c.stamp);
    setTimeout(() => { for (const c of picks) this.wantSug(c.key, c.kind, c.id, c.stamp, false); }, 0);
  }
  private wantSug(key: string, kind: 'reply' | 'task' | 'ask', id: string, stamp: string, fill: boolean) {
    const s = this.sugs.get(key);
    if (s && s.stamp === stamp && s.state === 'ok') { if (fill) this.fillSug(key, s.text); return; }
    if (s && s.stamp === stamp && s.state === 'loading') { s.fill ||= fill; return; }
    const n = { stamp, state: 'loading' as const, text: '', fill };
    this.sugs.set(key, n); this.render();
    api.suggest(kind, id).then(r => {
      if (this.sugs.get(key) !== n) return;
      this.sugs.set(key, { stamp, state: 'ok', text: r.text, fill: false });
      this.render();
      if (n.fill) this.fillSug(key, r.text);
    }, (e: Error) => {
      if (this.sugs.get(key) !== n) return;
      this.sugs.set(key, { stamp, state: 'err', text: e.message, fill: false });
      this.render();
    });
  }
  // only into an empty box: a suggestion never overwrites what you typed
  private fillSug(sugKey: string, text: string) {
    const key = sugKey.split('#')[0];
    const ta = this.el.querySelector<PromptBox>(`[data-prompt][data-k="${CSS.escape(key)}"]`);
    if (!ta || ta.value.trim()) return;
    ta.value = text; this.drafts.set(key, text);
    ta.dispatchEvent(new Event('input'));
    // touch: no focus, the keyboard would cover the send button; that button comes into view instead
    if (matchMedia('(pointer: coarse)').matches) { ta.closest('.bd-next')?.querySelector('.bd-send')?.scrollIntoView({ block: 'nearest', behavior: glide() }); return; }
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(text.length, text.length);
  }

  private async replyOkAll() {
    // every card leaves at once; on a failure they come back
    const keys = this.repliesList.filter(x => x.follow?.state !== 'running').map(x => 'reply:' + x.sid);
    await this.opt.run(keys, () => api.repliesOkAll(), { ok: () => { this.repliesList = this.repliesList.filter(x => x.follow?.state === 'running'); } });
  }

  // a finished task: one line on what was done, the full reply one click away
  private doneItem(t: BoardTask) {
    const key = t.id + ':seen', busy = this.busy.has(key);
    const line = t.tldr || (t.summary ? short(t.summary.split(/(?<=[.!?])\s/)[0], 140) : 'Done.');
    const s = t.ship, live = s?.state === 'live';
    return h('div', { class: 'bd-item done', 'data-key': key },
      this.head(t, live ? 'Live' : 'Done'),
      h('div', { class: 'bd-q' }, line),
      this.answerBox(t),
      s ? h('div', { class: 'bd-why' }, live && s.proof?.url ? [h('a', { href: s.proof.url, target: '_blank', rel: 'noopener' }, s.proof.url), ' · '] : null, shipLine(t)) : null,
      live && s.proof?.shot ? shotImg(t) : null,
      h('div', { class: 'bd-opts' },
        t.sid ? h('button', { class: 'chip', onclick: () => showOutput(t, this.data?.projects.find(p => p.id === t.pid)?.tracked ?? false) }, 'Full output') : null,
        this.openBtn(t),
        h('button', { class: 'chip go', disabled: busy, title: 'Take it off the list', onclick: () => this.act(t, 'seen', {}, key) }, 'OK')),
      t.sid ? this.followBox(t) : null,
      this.err(key));
  }

  // a finished task's follow-up box on its card, with the next step it proposes by itself
  private followBox(t: BoardTask) {
    const key = t.id + ':fu', busy = this.busy.has(t.id);
    const send = async () => { const v = this.said(note, t.id); if (v == null) return; this.drafts.delete(key); await this.act(t, 'again', { note: v }, t.id); if (this.errors.has(t.id)) { this.drafts.set(key, v); this.render(); } this.sent(note, t.id); };
    const note = promptBox({ class: 'bd-ans', 'data-k': key, 'aria-label': 'Follow-up', placeholder: FOLLOW_HINT,
      ...enterSends(() => send()),
      oninput: () => this.drafts.set(key, note.value) });
    note.value = this.drafts.get(key) || ''; autoGrow(note);
    const sug = this.suggestable(note, key, 'task', t.id, `${t.runs.length}:${t.runs.at(-1)?.ended || 0}:${t.state}`, FOLLOW_HINT, true);
    return this.composer(note, { sug,
      acts: [h('button', { class: 'chip bd-send', disabled: busy, title: 'One more turn of the same session (' + SEND_KEY + ')', onclick: send }, 'Send follow-up')] });
  }

  // a finished task whose branch did not merge: until it does, its work is only on that branch
  // (a deploy from the main folder would undo anything it put live)
  private mergeItem(t: BoardTask) {
    const key = t.id + ':merge', busy = this.busy.has(key);
    return h('div', { class: 'bd-item' },
      this.head(t, 'Not merged', 'alarm'),
      h('div', { class: 'bd-q' }, `The session finished, but its work is only on ${t.wt!.branch}, not in ${t.wt!.base}.`),
      h('div', { class: 'bd-why' }, mergeLine(t)),
      t.tldr ? h('div', { class: 'bd-why' }, 'The session said: ' + t.tldr) : null,
      h('div', { class: 'bd-opts' },
        h('button', { class: 'chip go', disabled: busy, title: `Merge ${t.wt!.branch} into the branch the main folder is on now`, onclick: () => this.act(t, 'merge', {}, key) }, busy ? 'Merging…' : 'Merge'),
        t.sid ? h('button', { class: 'chip', onclick: () => showOutput(t, this.data?.projects.find(p => p.id === t.pid)?.tracked ?? false) }, 'Full output') : null,
        this.openBtn(t)),
      this.err(key));
  }

  // The answer, when the task asked a question. Tasks from before the report had an "answer"
  // (or a session that left it out) show the session's final reply when the task reads as a question.
  private replies = new Map<string, string | null>();
  private answerBox(t: BoardTask) {
    let text = t.answer || null;
    if (!text && t.sid && isQuestion(t.text)) {
      if (!this.replies.has(t.id)) {
        this.replies.set(t.id, null);
        api.taskOutput(t.id).then(r => { this.replies.set(t.id, r.answer || r.text || null); if (r.answer || r.text) this.render(); }).catch(() => {});
      }
      text = this.replies.get(t.id) || null;
    }
    return text ? h('div', { class: 'bd-reply' }, ...linkFiles(md(text), t.sid)) : null;
  }

  private head(t: BoardTask, tag: string, cls = '', step?: number | null, proj?: string) {
    const st = step != null ? t.steps.find(x => x.n === step) : null;
    const here = this.opts.task === t.id; // its own page already says which task this is
    return h('div', { class: 'bd-ihead' }, h('span', { class: 'bd-tag ' + cls }, tag), here && !proj ? null : h('span', { class: 'bd-proj', title: proj }, proj ? short(proj, 60) : t.project || 'No project yet'),
      st ? h('span', { class: 'bd-part', title: st.title }, `Step ${st.n}/${t.steps.length}`) : null,
      here ? null : h('span', { class: 'bd-task', title: t.text }, short(t.text, 140)));
  }

  private routeItem(t: BoardTask, d: Board) {
    const key = t.id + ':route';
    return h('div', { class: 'bd-item', 'data-key': key },
      this.head(t, 'Project?', 'alarm'),
      h('div', { class: 'bd-q' }, 'Which project is this task for?'),
      ...this.routeOpts(t, d, key));
  }

  // the project picker of a task the router couldn't place: its guesses, "All projects", any
  // project from the list, or drop it.
  private routeOpts(t: BoardTask, d: Board, key: string) {
    const busy = this.busy.has(key);
    const sel = h('select', { class: 'bd-sel', 'aria-label': 'Another project' }, h('option', { value: '' }, 'Another project…'), ...d.projects.map(p => h('option', { value: p.id }, p.name)));
    const picks = t.route?.picks || [];
    return [
      t.route?.why ? h('div', { class: 'bd-why' }, t.route.why, t.route.conf ? ` (${Math.round(t.route.conf * 100)}% sure)` : '') : null,
      h('div', { class: 'bd-opts' },
        ...picks.map(p => h('button', { class: 'chip', disabled: busy, title: p.why, onclick: () => this.act(t, 'route', { pid: p.pid }, key) }, p.name)),
        h('button', { class: 'chip', disabled: busy, title: 'A question about all your projects: one session reads them all and answers', onclick: () => this.act(t, 'route', { pid: '*' }, key) }, 'All projects'),
        sel, h('button', { class: 'chip', disabled: busy, onclick: () => { if (sel.value) this.act(t, 'route', { pid: sel.value }, key); } }, 'Use'),
        h('button', { class: 'chip ghost', disabled: busy, onclick: () => this.act(t, 'delete', {}, key) }, 'Drop task')),
      this.err(key)];
  }

  // one change for several projects: the user ticks the projects it runs in
  private targetsItem(t: BoardTask, d: Board) {
    const key = t.id + ':fan';
    return h('div', { class: 'bd-item', 'data-key': key },
      this.head(t, 'Projects?', 'alarm'),
      ...this.targetsOpts(t, d, key));
  }

  private targetsOpts(t: BoardTask, d: Board, key: string) {
    const busy = this.busy.has(key);
    const picks = t.fan?.picks || [];
    let on = this.ticks.get(t.id);
    if (!on) { on = new Set(picks.map(p => p.pid)); this.ticks.set(t.id, on); }
    const ticked = on;
    const box = (pid: string, name: string) => h('label', { class: 'bd-tick' + (ticked.has(pid) ? ' on' : '') },
      h('input', { type: 'checkbox', checked: ticked.has(pid), disabled: busy, onchange: (e: Event) => {
        if ((e.target as HTMLInputElement).checked) ticked.add(pid); else ticked.delete(pid);
        this.render(); } }), name);
    const rest = d.projects.filter(p => !picks.some(x => x.pid === p.id));
    const n = ticked.size;
    return [
      h('div', { class: 'bd-q' }, `The same change for ${picks.length} projects. Which should it run in?`),
      t.route?.why ? h('div', { class: 'bd-why' }, t.route.why) : null,
      h('div', { class: 'bd-ticks' }, ...picks.map(p => box(p.pid, p.name))),
      rest.length ? h('details', { class: 'bd-more-p', open: this.moreOpen.has(t.id), ontoggle: (e: Event) => { if ((e.target as HTMLDetailsElement).open) this.moreOpen.add(t.id); else this.moreOpen.delete(t.id); } },
        h('summary', {}, `Other projects (${rest.length})`), h('div', { class: 'bd-ticks' }, ...rest.map(p => box(p.id, p.name)))) : null,
      h('div', { class: 'bd-opts' },
        h('button', { class: 'chip go', disabled: busy || !n, title: 'One session per project, all at once', onclick: () => this.act(t, 'fan', { pids: [...ticked] }, key) },
          n === 1 ? 'Run in 1 project' : `Run in ${n} projects`),
        h('button', { class: 'chip ghost', disabled: busy, onclick: () => this.act(t, 'delete', {}, key) }, 'Drop task')),
      this.err(key)];
  }

  private answerAsk(t: BoardTask, a: BoardAsk, all: { t: BoardTask; a: BoardAsk }[], v: string) {
    const key = t.id + ':' + a.id, many = all.length > 1;
    return this.act(t, 'answer', { ask: a.id, answer: v, all: many }, key, many ? all.map(x => x.t.id + ':' + x.a.id) : [key]);
  }
  // all: the same question from other projects of a fan-out, answered together. On a task's own page
  // the box at the foot answers it (tell()); only a list, with no such box, has one on the card
  private askItem(t: BoardTask, a: BoardAsk, all: { t: BoardTask; a: BoardAsk }[] = [], withAnswer = false) {
    // on its own page the answer is the conversation's last message: repeated at the foot it took
    // the page, and what was done above could hardly be scrolled. Only shown when there is no conversation
    const reply = withAnswer && !(this.opts.task === t.id && t.pid && !this.conv(t).missing) ? this.answerBox(t) : null;
    const key = t.id + ':' + a.id, many = all.length > 1;
    // one of several questions: a press picks (and can be changed), Send answers sends them all
    const group = this.groups.get(key) || [], held = holds(group.length), picked = held ? this.picks.get(key) : undefined;
    const sending = held && group.some(g => this.busy.has(g.key)), busy = this.busy.has(key) || sending;
    const send = (v: string) => this.answerAsk(t, a, all, v);
    const choose = (v: string) => held ? this.pickAsk(key, v, true) : send(v);
    const chip = (v: string, label: string, cls = 'chip', title?: string) => h('button', { class: held ? 'chip' : cls, disabled: busy, title, 'aria-pressed': held ? String(picked === v) : null, onclick: () => choose(v) }, label);
    const own = ownOf(a.kind === 'permission' ? ['Allow', 'Allow all commands for this task', 'Deny'] : a.options, picked);
    const ownLine = own ? h('div', { class: 'bd-why bd-own' }, h('b', {}, 'Your answer: '), own) : null;
    // the last question of the group carries the button that sends them all
    const st = held && group.at(-1)!.a === a ? sendOf(group.map(g => g.key), this.picks) : null;
    const sendAll = st ? h('div', { class: 'bd-opts bd-sendall' },
      h('button', { class: 'chip go', disabled: sending || !st.ready, onclick: () => this.sendPicks(group) }, st.label),
      h('span', { class: 'bd-why' }, st.line)) : null;
    const page = !!this.opts.task, cls = 'bd-item' + (page && this.asksHere.length > 1 && this.aim === key ? ' aimed' : ''), aim = page ? this.aimBtn(key) : null;
    const clearBox = () => { this.drafts.delete(key); box.value = ''; clearFiles(box); };
    const sendBox = async () => {
      const v = this.said(box, key); if (v == null) return;
      if (held) { clearBox(); this.pickAsk(key, v, false); return; }
      await send(v); this.sent(box, key);
    };
    const proj = many ? all.map(x => x.t.project).join(', ') : undefined;
    const tag = (k: string) => many ? `${k} ×${all.length}` : k;
    const apart = many ? h('button', { class: 'chip ghost', disabled: busy, title: 'Show this question once per project, to answer each one differently',
      onclick: () => { this.apart.add(t.group!.id + ':' + (a.twin || a.id)); this.render(); } }, 'Answer each separately') : null;
    if (a.kind === 'permission') {
      return h('div', { class: cls, 'data-key': key },
        this.head(t, tag(KIND.permission), 'alarm', a.step, proj),
        reply,
        h('div', { class: 'bd-q' }, a.question, a.why ? h('span', { class: 'bd-why' }, ' ', a.why) : null),
        a.cmd ? h('pre', { class: 'bd-cmd' }, a.cmd) : a.detail ? h('pre', { class: 'bd-cmd' }, a.detail) : null,
        h('div', { class: 'bd-opts' },
          chip('Allow', 'Allow', 'chip go'),
          chip('Allow all commands for this task', 'Allow all for this task', 'chip', 'The session may run any command for this task, without asking again'),
          chip('Deny', 'Deny'), apart, aim),
        ownLine, this.err(key), sendAll);
    }
    const alarm = a.kind === 'approval' || a.kind === 'secret';
    // the task's own page: a lone plain question needs no label over it
    const tag1 = page && !alarm && !many && a.step == null && this.asksHere.length < 2 ? null : this.head(t, tag(KIND[a.kind]), alarm ? 'alarm' : '', a.step, proj);
    // Other: the answer in the user's own words, written in a box (the page's foot box, or the card's)
    const write = () => {
      if (page) { if (own && !promptOf(this.text)) { this.text.value = own; this.fitText(); } this.aimAt(key); return; }
      if (own && !box.value) { box.value = own; this.drafts.set(key, own); }
      box.focus();
    };
    const options = a.options.length ? [...a.options.map(o => chip(o, o)),
      h('button', { class: 'chip ghost bd-other', disabled: busy, title: 'Write your own answer', 'aria-pressed': held ? String(!!own) : null, onclick: write }, 'Other…')] : [];
    // an action at a console: its command, and a terminal that has it typed in
    const cmd = a.kind === 'action' && a.cmd ? h('pre', { class: 'bd-cmd' }, a.cmd) : null;
    const run = a.kind === 'action' && a.cmd ? runInTerm(t.id, a.cmd) : null;
    if (page) return h('div', { class: cls, 'data-key': key }, tag1, reply, h('div', { class: 'bd-q' }, a.question), a.why ? h('div', { class: 'bd-why' }, a.why) : null, cmd,
      options.length || apart || aim || run ? h('div', { class: 'bd-opts' }, run, ...options, apart, options.length ? null : aim) : null, ownLine, this.err(key), sendAll);
    const box = promptBox({ class: 'bd-ans', 'data-k': key, 'aria-label': a.question ? 'Answer: ' + a.question : 'Your answer', placeholder: a.kind === 'secret' ? 'Never paste the secret here. Put it where asked, then press Done.' : 'Your answer',
      oninput: () => this.drafts.set(key, box.value),
      ...enterSends(() => sendBox()) });
    box.value = this.drafts.get(key) || ''; autoGrow(box);
    const manual = a.kind === 'secret' || a.kind === 'action';
    // a decision, a fact or an approval: the card proposes your likely answer by itself (never
    // for secrets or things only you can do); Tab or a tap on the chip puts it in the box
    const sug = !manual && t.state !== 'running' ? this.suggestable(box, key, 'ask', t.id + '/' + a.id, `${a.id}:${t.runs.length}`, 'Your answer', true) : null;
    return h('div', { class: 'bd-item', 'data-key': key },
      tag1,
      reply,
      h('div', { class: 'bd-q' }, a.question),
      a.why ? h('div', { class: 'bd-why' }, a.why) : null,
      cmd,
      options.length || run ? h('div', { class: 'bd-opts' }, run, ...options) : null,
      this.composer(box, { sug, acts: [
        manual ? h('button', { class: 'chip go', disabled: busy, title: 'You did it yourself', 'aria-pressed': held ? String(!!picked?.startsWith('Done')) : null, onclick: () => {
          if (notReady(box)) { this.said(box, key); return; }
          const v = promptOf(box), done = v ? 'Done. ' + v : 'Done';
          if (held) { clearBox(); this.pickAsk(key, done, !v); return; }
          send(done).then(() => this.sent(box, key)); } }, 'Done') : null,
        h('button', { class: 'chip' + (manual ? '' : ' bd-send'), disabled: busy, onclick: sendBox }, held ? 'Use as answer' : many ? `Send to all ${all.length}` : 'Send')] }),
      apart ? h('div', { class: 'bd-opts' }, apart) : null,
      ownLine, this.err(key), sendAll);
  }

  private err(key: string) { const e = this.errors.get(key); return e ? h('div', { class: 'bd-err' }, e) : null; }

  // ---------------------------------------------------------------- shipping
  // A project's ship recipe, asked once: after the user confirms it, every finished task there
  // is checked, shipped and verified by the board on its own.
  private recipeItem(pid: string, ts: BoardTask[]) {
    const info = this.data?.ships[pid], name = ts[0].project || pid;
    return h('div', { class: 'bd-item', 'data-key': 'ship:' + pid },
      h('div', { class: 'bd-ihead' }, h('span', { class: 'bd-tag alarm' }, 'Ship?'), h('span', { class: 'bd-proj' }, name),
        h('span', { class: 'bd-task' }, `${ts.length} finished task${ts.length > 1 ? 's' : ''} wait${ts.length > 1 ? '' : 's'} to go live`)),
      h('div', { class: 'bd-q' }, `How does ${name} go live? Confirm it once: from then on every finished task there is checked, shipped and verified without asking you.`),
      this.recipeEditor(pid, info, true));
  }

  private recipeDrafts = new Map<string, { check: string; ship: string; url: string; expect: string; live: string; shot: boolean; base: ShipRecipe | null }>();
  private recipeOpen = new Set<string>();
  private recipeEditor(pid: string, info: ShipInfo | undefined, asking: boolean) {
    const key = 'ship:' + pid, busy = this.busy.has(key);
    if (info?.detecting && !info.recipe) return h('div', { class: 'bd-why' }, 'Reading the project to work out how it is checked and shipped…');
    const r = info?.recipe || null;
    let d = this.recipeDrafts.get(pid);
    if (!d || (d.base !== r && !this.dirty.has(pid))) {
      d = { check: stepsText(r?.check), ship: stepsText(r?.ship), url: r?.verify?.url || '', expect: r?.verify?.expect || 'ok', live: r?.live || '', shot: !!r?.screenshot, base: r };
      this.recipeDrafts.set(pid, d);
    }
    const dd = d;
    const edit = (k: 'check' | 'ship' | 'url' | 'expect' | 'live') => (e: Event) => { dd[k] = (e.target as HTMLInputElement).value; this.dirty.add(pid); };
    const area = (k: 'check' | 'ship', ph: string) => {
      const a = h('textarea', { class: 'bd-ans', rows: 2, 'data-k': key + ':' + k, 'aria-label': k === 'check' ? 'Check steps' : 'Ship steps', placeholder: ph, oninput: edit(k) });
      a.value = dd[k]; autoGrow(a); return a;
    };
    const field = (k: 'url' | 'expect' | 'live', ph: string) => h('input', { class: 'bd-ans bd-in', 'data-k': key + ':' + k, 'aria-label': ({ url: 'Check URL', expect: 'Expected response', live: 'Live URL' } as const)[k], placeholder: ph, value: dd[k], oninput: edit(k) });
    const recipe = (): ShipRecipe => ({
      check: parseSteps(dd.check), ship: parseSteps(dd.ship),
      verify: dd.url.trim() ? { url: dd.url.trim(), expect: dd.expect.trim() || 'ok', within: r?.verify?.within || 180 } : r?.verify?.self ? { self: true } : null,
      live: dd.live.trim() || null, screenshot: dd.shot, notes: r?.notes || null });
    const save = (b: { confirmed?: boolean; on?: boolean; recipe?: ShipRecipe }) => this.shipAct(pid, () => api.setShip(pid, b));
    return h('div', { class: 'bd-recipe' },
      info?.why || r?.notes ? h('div', { class: 'bd-why' }, [r?.notes, info?.why].filter(Boolean).join(' ')) : null,
      h('label', { class: 'bd-rl' }, 'Checks that must pass first, one command per line'), area('check', 'npm test'),
      h('label', { class: 'bd-rl' }, 'Ship steps, in order (empty: nothing to deploy, check only). Add “when: <regex>” to run a step only when a changed file matches'),
      area('ship', 'npm run deploy'),
      r?.verify?.self ? h('div', { class: 'bd-why' }, 'Live check: Code Tycoon answers on the new commit after the restart.') :
        h('div', { class: 'bd-rrow' }, h('label', { class: 'bd-rl' }, 'Check that it is live at'), field('url', 'https://… (empty: no live check)'),
          h('label', { class: 'bd-rl' }, 'expect'), field('expect', 'ok, sha, or text the page must show')),
      h('div', { class: 'bd-rrow' }, h('label', { class: 'bd-rl' }, 'Where you open it'), field('live', 'https://…'),
        h('label', { class: 'bd-auto' }, h('input', { type: 'checkbox', checked: dd.shot, onchange: (e: Event) => { dd.shot = (e.target as HTMLInputElement).checked; this.dirty.add(pid); } }), 'Screenshot it for the card')),
      h('div', { class: 'bd-opts' },
        h('button', { class: 'chip go', disabled: busy, onclick: () => save({ recipe: recipe(), confirmed: true, on: true }) }, asking ? 'Confirm and ship' : info?.confirmed ? 'Save' : 'Confirm'),
        h('button', { class: 'chip', disabled: busy || info?.detecting, title: 'Read the project again and propose a recipe', onclick: () => { this.dirty.delete(pid); this.shipAct(pid, () => api.detectShip(pid)); } }, info?.detecting ? 'Working it out…' : 'Work it out again'),
        info?.on === false ? null
          : h('button', { class: 'chip ghost', disabled: busy, title: 'Finished tasks here are done once merged, and are never deployed', onclick: () => save({ on: false }) }, 'Don’t ship this project')),
      this.err(key));
  }
  // in a task's details: how its project ships, one click from editing
  private recipeBox(t: BoardTask) {
    const pid = t.pid!, info = this.data?.ships[pid], r = info?.recipe;
    const isOpen = this.recipeOpen.has(pid);
    const what = !info?.on ? 'off for this project' : info.detecting && !r ? 'working out how it goes live' : !r ? 'not set up yet' : `${info?.confirmed ? '' : 'not confirmed yet: '}${r.check.length ? r.check.map(s => s.run).join(', ') : 'no checks'} → ${r.ship.length ? r.ship.map(s => s.run).join(', ') : 'nothing to deploy'}${r.verify?.url ? ' → ' + r.verify.url : r.verify?.self ? ' → the app answers' : ''}`;
    return h('div', { class: 'bd-shipbox' },
      h('div', { class: 'bd-why' }, `Shipping ${t.project || ''}: ${what} `,
        h('button', { class: 'ov-switch mini' + (info?.on ? ' on' : ''), role: 'switch', 'aria-checked': String(!!info?.on), disabled: this.busy.has('ship:' + pid),
          title: info?.on ? 'Stop shipping: finished tasks here are done once merged' : 'After a task here is merged, run the project’s checks and deploy, then check it is live. You confirm how once.',
          onclick: () => this.shipAct(pid, () => api.setShip(pid, { on: !info?.on })) }, h('i', {}), 'Ship after merge'),
        info?.on ? h('button', { class: 'chip', onclick: () => { if (isOpen) this.recipeOpen.delete(pid); else this.recipeOpen.add(pid); this.render(); } }, isOpen ? 'Close' : 'Edit') : null),
      isOpen && info?.on ? this.recipeEditor(pid, info, false) : null);
  }

  private dirty = new Set<string>(); // recipes the user is editing: a server update doesn't overwrite them
  private async shipAct(pid: string, fn: () => Promise<ShipInfo>) {
    const key = 'ship:' + pid;
    if (this.busy.has(key)) return;
    this.busy.add(key); this.errors.delete(key); this.render();
    try {
      const info = await fn();
      if (this.data) this.data.ships = { ...this.data.ships, [pid]: info };
      this.dirty.delete(pid); this.recipeDrafts.delete(pid); this.recipeOpen.delete(pid);
    } catch (e) { this.errors.set(key, (e as Error).message); }
    this.busy.delete(key); this.render();
  }

  // ---------------------------------------------------------------- the tasks
  // sids: the sessions listed beside the board; ofTask: the session each running task works in;
  // waiting: the open sessions that need the user, drawn as cards under Needs you (sig: what the
  // card shows, so a changed title or state redraws it)
  private waiting: WaitingSession[] = [];
  private taskSid = new Map<string, string>();
  showSessions(sids: string[], ofTask = new Map<string, string>(), waiting: WaitingSession[] = []) {
    const sig = (l: WaitingSession[]) => l.map(w => w.id + w.sig).join();
    if (this.openSids && this.openSids.join() === sids.join() && sig(waiting) === sig(this.waiting) && [...ofTask].join() === [...this.taskSid].join()) return;
    this.openSids = sids; this.taskSid = ofTask; this.waiting = waiting;
    if (this.data) this.render();
  }

  private list(board: Board): { rows: HTMLElement[]; fin: HTMLElement | null } {
    if (this.opts.side || this.opts.task) return { rows: [], fin: null };
    const live = board.tasks.filter(t => !this.opt.hides('del:' + t.id)); // a deleted task leaves at once
    const d = { ...board, tasks: this.openSids ? withoutSessions(live, this.openSids, true) : live };
    const going = this.goingReplies().map(r => this.replyItem(r));
    if (!d.tasks.length && !going.length && !this.opts.phone) return { fin: null, rows: [h('div', { class: 'bd-empty' }, 'No tasks yet. Write one above: the session runs on its own and lists here whatever it needs from you.')] };
    // newest first, with the pieces of one split together and in their order
    const firstOf = new Map<string, number>();
    for (const t of d.tasks) if (t.group) firstOf.set(t.group.id, Math.min(firstOf.get(t.group.id) ?? Infinity, t.created));
    const sorted = [...d.tasks].sort((a, b) => ((b.group ? firstOf.get(b.group.id)! : b.created) - (a.group ? firstOf.get(a.group.id)! : a.created))
      || ((a.group?.i ?? 0) - (b.group?.i ?? 0)));
    // a done task stays up top until its branch is merged and shipped; on the phone's home the
    // sidebar's rule holds, so both say the same number
    const home = !!this.opts.phone && !this.opts.analytics;
    const finished = (t: BoardTask) => home ? isFinished(t) : t.state === 'done' && !shipPending(t);
    // the tasks of one fan-out are one entry, done when all of them are
    const entries: BoardTask[][] = [], fans = new Map<string, BoardTask[]>();
    for (const t of sorted) {
      if (!t.group?.fan) { entries.push([t]); continue; }
      const g = fans.get(t.group.id);
      if (g) g.push(t); else { const e = [t]; fans.set(t.group.id, e); entries.push(e); }
    }
    const show = (e: BoardTask[]) => e[0].group?.fan ? this.fanCard(e) : this.row(e[0]);
    const active = entries.filter(e => !e.every(finished)), done = entries.filter(e => e.every(finished));
    // a phone: what runs or waits, then "Finished", folded until tapped: the done tasks and
    // the finished turns of your own sessions that ask nothing (Needs you leaves those out)
    if (this.opts.phone) {
      const shown = this.sids(), reps = this.opts.analytics ? [] : this.repliesList.filter(r => !shown.has(r.sid)).sort((a, b) => b.at - a.at);
      // one change in several projects is one card here, but each of its tasks counts, as in the sidebar
      const n = finishedCount(done, reps.length);
      const unread = this.marks ? done.flat().filter(taskUnread) : [], newReps = this.marks ? reps.filter(replyUnread) : [];
      // the home lists a task that waits on you under Needs you only
      const rows = this.opts.analytics ? active : active.filter(e => showsAsWorking(e.map(t => ({ waits: waits(t), finished: finished(t) }))));
      // a fresh session's task under the one it went on from
      const nested = (l: BoardTask[][]) => nestUnder(l, e => 't:' + e[0].id, e => kinKey(e[0].from)).flat().map(n => {
        const el = show(n.row);
        if (n.depth) { el.classList.add('nest'); if (n.more) el.classList.add('more'); el.style.setProperty('--nest', String(n.depth)); }
        return el;
      });
      return { rows: [...going, ...nested(rows)], fin: n ? h('div', { class: 'ph-fin' + (this.showDone ? ' open' : ''), 'data-key': 'finished' },
        h('button', { class: 'ph-fin-h', 'data-key': 'fin-h', 'aria-expanded': String(this.showDone), onclick: () => { this.showDone = !this.showDone; this.render(); } },
          'Finished', unread.length + newReps.length ? unreadDot() : null, h('span', { class: 'ph-fin-n' }, n), arrow(this.showDone)),
        // the whole history, by day, with the search (historypage.ts)
        home || this.showDone && unread.length + newReps.length ? h('div', { class: 'ph-fin-all' }, home ? h('a', { class: 'ph-hist', href: historyHash, title: 'All finished tasks and sessions, by day, with search' }, 'All history and search') : null,
          this.showDone && unread.length + newReps.length ? readAllButton(unread.length + newReps.length, () => this.see(unread, newReps)) : null) : null,
        this.showDone ? h('div', { class: 'ls', 'data-key': 'fin-in', 'data-fold': 'fin-h' }, ...reps.map(r => this.replyItem(r, true)), ...nested(done)) : null) : null };
    }
    return { fin: null, rows: [
      ...going,
      ...active.map(show),
      done.length ? h('button', { class: 'bd-more', onclick: () => { this.showDone = !this.showDone; this.render(); } }, `${this.showDone ? 'Hide' : 'Show'} done (${done.length})`, arrow(this.showDone)) : null,
      ...(this.showDone ? done.map(show) : []),
    ].filter(Boolean) as HTMLElement[] };
  }

  // the buttons for all the tasks of a fan-out
  private fanActs(ts: BoardTask[], key: string, busy: boolean) {
    const pick = (f: (t: BoardTask) => boolean) => ts.filter(f);
    const ready = pick(t => t.state === 'ready'), stuck = pick(t => t.state === 'failed' || t.state === 'stopped');
    const running = pick(t => t.state === 'running' || t.state === 'queued'), merge = pick(canMerge);
    const btn = (label: string, list: BoardTask[], action: (t: BoardTask) => Parameters<typeof api.taskAction>[1], cls = 'chip', title?: string) =>
      list.length ? h('button', { class: cls, disabled: busy, title, onclick: (e: Event) => { e.stopPropagation(); this.actAll(key, list, action); } }, list.length === ts.length || list.length === 1 && ts.length === 1 ? label : `${label} (${list.length})`) : null;
    return [
      btn('Run all', ready, () => 'run', 'chip go'),
      btn('Continue', stuck, t => t.runs.length ? 'again' : 'run', 'chip go', 'Resume the ones that failed or were stopped'),
      running.some(stopAsk) ? h('button', { class: 'chip', disabled: busy, 'aria-haspopup': 'dialog', onclick: (e: Event) => { e.stopPropagation();
        askStop(e.currentTarget as HTMLElement, key, { title: `Stop ${running.length === 1 ? 'this task' : `all ${running.length} tasks`}?`, text: 'Each stops where it is. You can continue them later.' }, () => this.actAll(key, running, () => 'stop')); } },
        running.length === ts.length ? 'Stop all' : `Stop all (${running.length})`) : null,
      btn('Merge', merge, () => 'merge', 'chip go', 'Merge every branch that waits'),
    ];
  }
  // a task's page: the same change in its other projects, each a link to its own page
  // one change in several projects: one card, a chip per project, actions for all of them
  private fanCard(ts: BoardTask[]) {
    const g = ts[0].group!, key = 'fan:' + g.id, busy = this.busy.has(key), isOpen = this.open.has(key);
    const ORDER: BoardTask['state'][] = ['needs-you', 'running', 'queued', 'failed', 'stopped', 'ready', 'routing', 'done'];
    // on the home its questions are cards under Needs you: the card says what the others do
    const going = this.opts.phone && !this.opts.analytics ? ts.filter(t => !waits(t)) : ts;
    const st = ORDER.find(s => going.some(t => t.state === s)) || ts[0].state;
    const counts = ORDER.map(s => [s, ts.filter(t => t.state === s).length] as const).filter(([, n]) => n);
    const merged = ts.filter(t => t.wt?.merge?.state === 'merged').length, land = landOfAll(ts);
    const line = counts.map(([s, n]) => `${n} ${STATE[s].toLowerCase()}`).join(' · ') + (merged ? ` · ${merged} merged` : '');
    const cost = ts.reduce((a, t) => a + (t.cost || 0), 0);
    const acts = this.fanActs(ts, key, busy), fresh = this.marks && ts.every(isFinished) && ts.some(taskUnread);
    const strip = h('div', { class: 'bd-fan-strip' }, ...ts.map(t => h('span', { class: 'bd-fan-p ' + t.state,
      title: `${t.project}: ${STATE[t.state]}${t.tldr ? '. ' + t.tldr : t.error ? '. ' + t.error : ''}` }, landIcon(landOf(t)), t.project || '?')));
    const state: [string, string] = [st, st === 'done' && land && land.at !== 'none' ? LAND[land.at] : STATE[st]];
    const toggle = () => { if (isOpen) this.open.delete(key); else this.open.add(key); this.render(); };
    if (this.opts.phone) return h('div', { class: 'bd-task-row bd-fan lean ' + st + (isOpen ? ' open' : '') + (fresh ? ' unread' : ''), 'data-key': key },
      lineRow({ title: titleOf(ts[0]), state, land, project: `${ts.length} projects`, when: ago(Math.max(...ts.map(endOf))), unread: fresh, open: isOpen, press: toggle,
        more: [counts.length > 1 ? h('span', { class: 'ls-meta' }, line) : null] }),
      isOpen ? h('div', { class: 'bd-fan-in', 'data-key': key + ':in', 'data-fold': key },
        acts.some(Boolean) ? h('div', { class: 'bd-acts' }, ...acts) : null, ...ts.map(t => this.row(t, t.project || '?'))) : null,
      this.err(key));
    return h('div', { class: 'bd-task-row bd-fan ' + st + (isOpen ? ' open' : '') + (fresh ? ' unread' : ''), 'data-key': key },
      h('div', { class: 'bd-main', onclick: toggle },
        statePill(state, land),
        h('span', { class: 'bd-proj' }, `${ts.length} projects`, fresh ? unreadDot() : null),
        h('div', { class: 'bd-body' }, h('div', { class: 'bd-text-1' }, short(ts[0].text, 160)), h('div', { class: 'bd-line' }, line), strip),
        h('span', { class: 'bd-meta' }, cost ? spend(cost) : '', h('i', {}, ago(Math.max(...ts.map(t => t.updated))))),
        h('div', { class: 'bd-acts' }, ...acts)),
      isOpen ? h('div', { class: 'bd-fan-rows' },
        ...ts.map(t => this.row(t)),
        ts.every(canDelete) ? h('div', { class: 'bd-opts' },
          h('button', { class: 'chip ghost', disabled: busy, onclick: () => this.actAll(key, ts, () => 'delete') }, `Delete all ${ts.length}`)) : null) : null,
      this.err(key));
  }

  private async actAll(key: string, list: BoardTask[], action: (t: BoardTask) => Parameters<typeof api.taskAction>[1]) {
    if (this.busy.has(key)) return;
    this.busy.add(key); this.errors.delete(key); this.render();
    const errs: string[] = [];
    await Promise.all(list.map(async t => {
      const a = action(t);
      // deleted tasks leave the list at once (back on a failure)
      if (a === 'delete') return this.opt.run(['del:' + t.id], () => api.taskAction(t.id, a), {
        ok: () => { if (this.data) this.data.tasks = this.data.tasks.filter(x => x.id !== t.id); },
        err: e => errs.push(`${t.project}: ${e.message}`) });
      try {
        const r = await api.taskAction(t.id, a);
        if (r.task && this.data) { const i = this.data.tasks.findIndex(x => x.id === t.id); if (i >= 0) this.data.tasks[i] = r.task; }
      } catch (e) { errs.push(`${t.project}: ${(e as Error).message}`); }
    }));
    if (errs.length) this.errors.set(key, errs.join('; '));
    this.busy.delete(key); this.render();
  }

  // the task's whole session as a page of its own (chat.ts), while it runs and after; Back returns here
  private openBtn(t: BoardTask, cls = 'chip') {
    const sid = sessionOf(t, this.taskSid.get(t.id));
    if (!sid || !t.pid) return null;
    return h('button', { class: cls, title: 'The whole session on its own page: prompts, replies and tool calls', onclick: (e: Event) => {
      e.stopPropagation(); location.hash = chatHash(t.pid!, sid); } }, 'Open session');
  }

  private watchBtn(t: BoardTask) {
    const tracked = !!(t.pid && this.data?.projects.find(p => p.id === t.pid)?.tracked);
    return tracked && (t.state === 'running' || t.sid) ? h('button', { class: 'chip', title: 'Open the project and follow the session', onclick: (e: Event) => {
      e.stopPropagation(); location.hash = cityHash(t.pid!, t.sid); } }, 'Watch') : null;
  }
  // what can be done with it in its state. page: at the foot of its own page, where the message
  // box goes on with a stopped one
  private stopOf(t: BoardTask, ask: NonNullable<ReturnType<typeof stopAsk>>, busy: boolean) {
    return stopButton('Stop', busy, b => askStop(b, t.id, ask, () => this.act(t, 'stop')));
  }
  private actsOf(t: BoardTask, busy: boolean, page = false) {
    const ask = stopAsk(t);
    const btn = (label: string, action: Parameters<typeof api.taskAction>[1], cls = 'chip', title?: string) =>
      h('button', { class: cls, disabled: busy, title, onclick: (e: Event) => { e.stopPropagation(); this.act(t, action); } }, label);
    return [
      t.state === 'ready' ? btn('Run', 'run', 'chip go') : null,
      (t.state === 'failed' || t.state === 'stopped') && !(page && t.runs.length) ? btn(t.runs.length ? 'Continue' : 'Run', t.runs.length ? 'again' : 'run', 'chip go', 'Resume the session where it stopped') : null,
      shipNowTip(t) && t.state === 'done' ? btn('Ship now', 'ship', 'chip go', shipNowTip(t)!) : null,
      ask && !page ? this.stopOf(t, ask, busy) : null, // on its page Stop stands beside Go! (drawBar)
      canShip(t) ? btn('Ship again', 'ship', 'chip go', 'Run the ship recipe again (after fixing something outside the code)') : null,
      t.state === 'queued' && t.wait ? h('button', { class: 'chip', disabled: busy, title: 'Start now without waiting for the task it depends on',
        onclick: (e: Event) => { e.stopPropagation(); this.act(t, 'run', { force: true }); } }, 'Start anyway') : null,
      t.state === 'queued' ? btn('Unqueue', 'stop', 'chip', t.wait ? 'Take it out of the queue' : 'Waits for another task in the same project') : null,
      canMerge(t) ? btn('Merge', 'merge', 'chip go', `Merge ${t.wt!.branch} into ${t.wt!.base} now`) : null,
      // in a list these stand in the open row
      page && canClose(t) ? btn('Mark done', 'close', 'chip', 'Mark as done and drop its open questions') : null,
      page && t.group && !t.group.fan && canDelete(t) ? btn('Undo split', 'join', 'chip', 'One task with your original text, routed to one project') : null,
      page && canDelete(t) ? btn('Delete', 'delete', 'chip ghost') : null,
    ];
  }
  // where it stands, in words
  private lineOf(t: BoardTask): string {
    const N = t.steps.length, last = t.runs.at(-1), cur = last?.step != null ? t.steps.find(s => s.n === last.step) : null;
    const doneN = t.steps.filter(s => s.state === 'done').length;
    return t.state === 'running' && last && cur ? `Step ${cur.n}/${N}: ${cur.title}. Working for ${dur(Date.now() - last.started)}`
      : t.state === 'running' && !last ? 'Planning: one piece of work, or steps?'
      : t.state === 'running' && last ? `Working for ${dur(Date.now() - last.started)}${t.runs.length > 1 ? `, run ${t.runs.length}` : ''}`
      : t.state === 'needs-you' && N ? `${t.open} thing${t.open === 1 ? '' : 's'} under Needs you. ${doneN} of ${N} steps done`
      : t.state === 'routing' ? (t.pid ? 'Starting it in its project' : 'Reading your projects to find where this belongs…')
      : t.state === 'unrouted' ? 'Not sure which project this is for: pick it under Needs you'
      : t.state === 'targets' ? 'Tick the projects it should run in under Needs you'
      : t.state === 'queued' && t.wait ? `Waits for “${short(t.wait.text, 70)}”${t.wait.project ? ` in ${t.wait.project}` : ''} to be done`
      : t.state === 'queued' ? `Waits for the task running in this project${t.tree ? '' : ': it is not a git repo, so its tasks share one folder'}`
      : t.state === 'done' && unmerged(t) ? mergeLine(t)!
      : t.state === 'done' && t.ship && t.ship.state !== 'nothing' && t.ship.state !== 'off' ? shipLine(t)!
      : t.state === 'needs-you' && t.ship?.state === 'failed' ? shipLine(t)!
      : t.state === 'needs-you' ? `${t.open} thing${t.open === 1 ? '' : 's'} under Needs you${t.summary ? '. ' + t.summary : ''}`
      : t.state === 'done' && t.tldr ? t.tldr
      : t.error ? t.error : t.summary || (t.state === 'ready' ? 'Press Run to start a session' : '');
  }

  // name: what the line says instead of the task's words (a fan-out's lines differ only by project)
  private row(t: BoardTask, name?: string) {
    const busy = this.busy.has(t.id), isOpen = !this.pages && this.open.has(t.id);
    const acts = [this.openBtn(t, t.state === 'running' ? 'chip go' : 'chip'), ...this.actsOf(t, busy), this.watchBtn(t)];
    const N = t.steps.length, line = this.lineOf(t);
    const stage = startStage(t), fresh = t.pending ? ' sending' : '', unread = this.marks && taskUnread(t);
    const toggle = t.pending ? null : () => { if (isOpen) this.open.delete(t.id); else this.open.add(t.id); this.render(); };
    // phone: what it is about and where it stands; a press opens its own page (on Analytics: the rest, under it)
    if (this.opts.phone && !isOpen) return h('div', { class: 'bd-task-row lean ' + t.state + fresh + (unread ? ' unread' : ''), 'data-key': 'row:' + t.id },
      lineRow({ title: name || titleOf(t), full: t.text.slice(0, 300), state: chipOf(t), land: landOf(t), project: name ? null : t.project || '—', unread, draft: rowDraft('t:' + t.id),
        when: t.pending ? '' : ago(isFinished(t) ? endOf(t) : t.created), ...(this.pages ? { href: t.pending ? null : taskHash(t.id) } : { press: toggle }),
        // until its session starts: what is happening to it right now
        more: [stage ? h('div', { class: 'bd-line bd-going' }, thinking(t.id, stage), h('span', {}, stage)) : null] }),
      this.err(t.id));
    // phone: an open task is taller than the screen, so its way back stays pinned under the header
    const shut = () => {
      toggle!();
      const row = this.el.querySelector(`[data-key="row:${CSS.escape(t.id)}"]`), head = document.querySelector('.ph-head');
      if (!row) return;
      const up = row.getBoundingClientRect().top - (head?.getBoundingClientRect().bottom || 0);
      if (up < 0) scrollerOf(row).scrollTop += up - 12;
    };
    return h('div', { class: 'bd-task-row ' + t.state + fresh + (isOpen ? ' open' : ''), 'data-key': 'row:' + t.id },
      this.opts.phone && isOpen && toggle ? h('button', { class: 'bd-shut', onclick: shut }, 'Close', arrow('up')) : null,
      h('div', { class: 'bd-main', onclick: toggle },
        statePill(chipOf(t), landOf(t), stuck(t) ? mergeLine(t) : null),
        h('span', { class: 'bd-proj' }, t.project || '—'),
        h('div', { class: 'bd-body' }, h('div', { class: 'bd-text-1' },
          t.group && !t.group.fan ? h('span', { class: 'bd-part', title: 'Split from: ' + short(t.group.source, 300) }, `${t.group.i + 1}/${t.group.n}`) : null, short(t.text, 160)), working(t) ? h('div', { class: 'bd-line bd-going' }, thinking(t.id + ':' + t.runs.length, t.state === 'routing' ? 'Finding the project' : 'Claude is working on it'), line ? h('span', {}, short(line, 220)) : null)
            : line ? h('div', { class: 'bd-line' }, short(line, 240)) : null,
          t.state === 'running' && t.live?.log.length && !isOpen ? h('div', { class: 'bd-now' }, workRow(t.live.log.at(-1)!)) : null),
        h('span', { class: 'bd-meta' }, N ? h('span', { class: 'bd-dots', title: t.steps.map(s => `${MARK[s.state]} ${s.n}. ${s.title}`).join('\n') }, t.steps.map(s => MARK[s.state]).join('')) : null,
          t.cost ? spend(t.cost) : '', h('i', {}, ago(t.updated))),
        h('div', { class: 'bd-acts' }, ...acts)),
      isOpen ? this.detail(t, busy) : null,
      this.err(t.id));
  }

  // each open row has an empty slot (detail()); its conversation goes back in after a redraw
  private mountConvs() {
    const seen = new Set<string>();
    for (const slot of this.el.querySelectorAll<HTMLElement>('[data-conv]')) {
      const id = slot.dataset.conv!; seen.add(id);
      this.convs.get(id)?.mount(slot);
    }
    for (const [id, c] of this.convs) if (!seen.has(id)) { c.dispose(); this.convs.delete(id); }
  }
  private conv(t: BoardTask) {
    const run = t.runs.at(-1);
    const b = { sid: sessionOf(t, this.taskSid.get(t.id)), pid: t.pid, text: t.text, live: working(t), fresh: t.state === 'running' && t.runs.length === 1 && Date.now() - run!.started < 60e3, stage: startStage(t), term: this.opts.task === t.id ? termOf(t) : null,
      end: this.opts.task === t.id && !working(t) ? { dot: dotOf(t), text: [chipOf(t)[1], stuck(t) ? `The work is only on ${t.wt!.branch}, not in ${t.wt!.base} yet` : this.lineOf(t)].filter(Boolean).join(' · ') } : null };
    const c = this.convs.get(t.id);
    if (c) { c.set(b); return c; }
    const made = new ConvBox(t.id, b, t.id === this.opts.task ? on => showEl(this.jumpBtn, !on) : undefined, () => { if (t.id === this.opts.task) this.opts.onReady?.(this.convEl); });
    this.convs.set(t.id, made);
    return made;
  }

  // an open task: its conversation as VS Code shows it, what you can do with it, and everything
  // the board knows about it (project, branch, shipping, runs) folded under Details once it has stopped working
  private detail(t: BoardTask, busy: boolean) {
    const key = t.id + ':note', next = nextOf(t);
    const note = promptBox({ class: 'bd-ans', 'data-k': key, 'aria-label': t.state === 'done' ? 'Follow-up' : 'Note before it continues', placeholder: next.hint,
      ...enterSends(() => { if (canFollow && this.said(note, t.id) != null) again(); }),
      oninput: () => this.drafts.set(key, note.value) });
    note.value = this.drafts.get(key) || ''; autoGrow(note);
    // the button also goes on with an empty box; Ctrl+Enter needs words
    const again = async () => { if (notReady(note)) { this.said(note, t.id); return; } await this.act(t, 'again', { note: promptOf(note) }, t.id); if (!this.errors.has(t.id)) this.drafts.delete(key); this.sent(note, t.id); };
    const answered = t.asks.filter(a => a.answer != null && a.answer !== '(closed)');
    const canFollow = t.runs.length && !t.open && (t.state === 'done' || t.state === 'failed' || t.state === 'stopped');
    const sug = canFollow && t.sid ? this.suggestable(note, key, 'task', t.id, `${t.runs.length}:${t.runs.at(-1)?.ended || 0}:${t.state}`, next.hint, true) : null;
    const conv = this.conv(t);
    const runs = () => [permSwitch(t.mode, m => this.act(t, 'mode', { mode: m }), { disabled: busy, scope: t.state === 'running' ? (t.live ? 'for this task, from now on' : 'for this task, from its next run') : 'for this task and its follow-ups' }),
      this.taskModel(t, busy), h('span', { class: 'bd-why bd-mode' }, permHint(t.mode) + '.')];
    return h('div', { class: 'bd-detail' },
      h('div', { class: 'bd-conv', 'data-conv': t.id }),
      // a task without a project (Analytics, All projects) has no indexed conversation: its answer shows here
      t.state === 'done' && (!t.pid || conv.missing) ? this.answerBox(t) : null,
      t.state === 'running' && t.live ? this.work(t, busy, conv.missing) : null,
      t.steps.length ? h('div', { class: 'bd-steps' }, h('span', { class: 'bd-why' }, 'The plan:'), ...this.stepRows(t)) : null,
      t.pending ? null : canFollow ? this.composer(note, { sug, title: next.title, why: next.why, runs: runs(), ready: t.state !== 'done',
        acts: [h('button', { class: 'chip bd-send', disabled: busy, onclick: again }, h('span', { class: 'bd-if0' }, next.send), h('span', { class: 'bd-if1' }, next.sendText))] })
        : h('div', { class: 'bd-opts bd-runs-with' }, ...runs()),
      t.pending || t.state === 'running' || t.state === 'done' && !canDelete(t) ? null : h('div', { class: 'bd-opts' },
        t.state !== 'done' ? h('button', { class: 'chip', disabled: busy, title: 'Mark as done and drop its open questions', onclick: () => this.act(t, 'close') }, 'Mark done') : null,
        canDelete(t) ? h('button', { class: 'chip ghost', disabled: busy, onclick: () => this.act(t, 'delete') }, 'Delete') : null),
      hasDetails(t) ? this.fold(t.id, 'Details', ...this.facts(t, busy, answered)) : null);
  }
  private stepRows(t: BoardTask) {
    return t.steps.map(s => h('div', { class: 'bd-step ' + s.state },
        h('span', { class: 'bd-mark', title: s.state }, MARK[s.state]),
        h('div', {}, h('b', {}, `${s.n}. ${s.title}`), s.after.length ? h('span', { class: 'bd-why' }, ` after ${s.after.join(', ')}`) : null,
          s.cost ? h('span', { class: 'bd-why' }, ' · ' + spend(s.cost)) : null,
          s.summary && s.state !== 'todo' ? h('div', { class: 'bd-sum' }, s.summary) : null)));
  }
  private fold(key: string, title: string, ...kids: any[]) {
    return h('details', { class: 'bd-info', open: this.infoOpen.has(key), ontoggle: (e: Event) => { if ((e.target as HTMLDetailsElement).open) this.infoOpen.add(key); else this.infoOpen.delete(key); } },
      h('summary', {}, title), ...kids);
  }
  // everything the board knows about a task: project, branch, shipping, runs, answers
  private facts(t: BoardTask, busy: boolean, answered: BoardAsk[]) {
    return [
        t.route && t.project ? h('div', { class: 'bd-why' }, `Project: ${t.project}. ${t.route.why}`) : null,
        t.wt ? h('div', { class: 'bd-why' }, mergeLine(t)) : null,
        t.ship ? h('div', { class: 'bd-why' }, t.ship.proof?.url ? [h('a', { href: t.ship.proof.url, target: '_blank', rel: 'noopener' }, t.ship.proof.url), ' · '] : null, shipLine(t)) : null,
        t.ship?.log && t.ship.state !== 'live' ? h('pre', { class: 'bd-cmd' }, t.ship.log.slice(-1500)) : null,
        t.ship?.proof?.shot ? shotImg(t) : null,
        t.pid ? this.recipeBox(t) : null,
        t.group?.fan ? h('div', { class: 'bd-why' }, `The same change in ${t.group.n} projects: ${(t.group.names || []).join(', ')}`) : null,
        t.group && !t.group.fan ? h('div', { class: 'bd-split' }, h('span', { class: 'bd-why' }, `Part ${t.group.i + 1} of ${t.group.n}, split from what you wrote:`),
          h('div', { class: 'bd-src' }, t.group.source),
          h('button', { class: 'chip', disabled: busy, title: 'Undo the split: one task with your original text, routed to one project', onclick: () => this.act(t, 'join') }, 'Join back into one task')) : null,
        t.runs.length ? h('div', { class: 'bd-runs' }, ...t.runs.map(r => h('div', { class: 'bd-run' },
          h('b', {}, `Run ${r.n + 1}${r.step != null ? ` · step ${r.step}` : ''}`), h('span', {}, r.status), r.model ? h('span', {}, this.modelName(r.model) + (r.effort ? ' · ' + effortLabel(r.effort) : '')) : null, h('span', {}, r.ended ? dur(r.ended - r.started) : 'running'), r.cost ? h('span', {}, spend(r.cost)) : null,
          r.summary || r.error ? h('div', { class: 'bd-sum' }, r.summary || r.error) : null))) : null,
        answered.length ? h('div', { class: 'bd-qa' }, ...answered.map(a => h('div', {}, h('span', { class: 'bd-why' }, a.cmd ? `Command ${a.cmd}` : a.question), ' → ', h('b', {}, a.answer), a.auto ? h('span', { class: 'bd-why' }, ` (your answer in ${a.auto})`) : null))) : null];
  }

  // like /model and /effort in a session: what this task runs on from its next run
  private taskModel(t: BoardTask, busy: boolean) {
    const d = this.modelData(t.pid);
    return d && taskModelPick(d, { model: t.model || null, effort: t.effort || null }, c => this.act(t, 'model', { ...c }),
      { disabled: busy, scope: t.state === 'running' ? 'for this task, from its next run' : 'for this task and its follow-ups' });
  }
  private modelName(id: string) { return this.data?.models?.find(m => m.id === id)?.label || id.replace(/^claude-/, ''); }

  // A running Agent SDK task: what it did last (newest at the bottom), what it last said, and
  // a box to message it while it works (Ctrl+Enter sends, Enter is a new line)
  // (log: only when the session's transcript can't be read; else the conversation shows it all)
  private work(t: BoardTask, busy: boolean, log: boolean) {
    const live = t.live!, key = t.id + ':say';
    const box = promptBox({ class: 'bd-ans', 'data-k': key, 'aria-label': 'Message the running task', placeholder: 'Message it while it works: a correction, a detail it missed',
      oninput: () => this.drafts.set(key, box.value),
      ...enterSends(() => send()) });
    box.value = this.drafts.get(key) || ''; autoGrow(box);
    const send = async () => {
      const text = this.said(box, key);
      if (text == null) return;
      await this.act(t, 'say', { text }, key);
      if (!this.errors.has(key)) { this.drafts.delete(key); clearFiles(box); this.render(); }
    };
    const tell = this.opts.task ? null : this.composer(box, { acts: [h('button', { class: 'chip bd-send', disabled: busy, onclick: send }, 'Send')] });
    return h('div', { class: log ? 'bd-work' : 'bd-work bare', 'data-key': 'work:' + t.id },
      log && h('div', { class: 'bd-work-head' }, h('span', { class: 'bd-pulse' }), 'Working', live.log.length ? h('span', { class: 'bd-why' }, ` · last step ${ago(live.at)}`) : null),
      log && (live.log.length ? h('div', { class: 'bd-wk-list' }, ...live.log.map(workRow)) : h('div', { class: 'bd-why' }, 'Starting the session…')),
      log && live.say ? h('div', { class: 'bd-say' }, short(live.say, 300)) : null,
      tell,
      this.err(key));
  }

  private offView: () => void;
  dispose() { this.next?.dispose(); removeEventListener('vz-models', this.onModels); this.git?.dispose(); this.offDraft(); this.disposed = true; this.offSent(); this.off(); this.offView(); this.stopTick(); for (const c of this.convs.values()) c.dispose(); this.convs.clear(); this.el.remove(); }
}

function mergeLine(t: BoardTask) {
  const w = t.wt, m = w?.merge;
  if (!w || !m) return null;
  const fs = m.files?.length ? ` (${m.files.slice(0, 4).join(', ')}${m.files.length > 4 ? ` and ${m.files.length - 4} more` : ''})` : '';
  switch (m.state) {
    case 'working': return `Works on its own branch ${w.branch}, merged into ${w.base} when done`;
    case 'merged': return `Merged into ${m.into || w.base}${m.sha ? ` as ${m.sha}` : ''}${fs}`;
    case 'nothing': return 'Changed no tracked files, so there was nothing to merge';
    case 'resolving': return `Resolving conflicts with ${w.base}${fs}`;
    case 'waiting': return `Waits to merge into ${w.base}: ${m.why || 'not yet'}${fs}. Tried again every 3 minutes`;
    case 'conflict': return `Can't merge into ${w.base}: ${m.why || 'conflicts'}${fs}. ${/folder is gone/.test(m.why || '') ? `Merge ${w.branch} by hand, then press Merge` : 'Press Merge and its session sorts it out'}`;
    case 'failed': return `Merge failed: ${m.why || 'unknown error'}`;
  }
}

// ---------------------------------------------------------------- shipping (server/ship.mjs)
// not finished yet: still merging, shipping, being fixed, or waiting for its project's recipe
const shipPending = (t: BoardTask) => unmerged(t) || shipBusy(t) || t.ship?.state === 'fixing' || t.ship?.state === 'unconfirmed';
// a prompt of yours waiting for its answer: being routed, or a session running on it
const working = (t: BoardTask) => t.state === 'routing' || t.state === 'running';
const canShip = (t: BoardTask) => !!t.ship && ['failed', 'stopped'].includes(t.ship.state) && t.state !== 'running';
function shipLine(t: BoardTask) {
  const s = t.ship;
  if (!s) return null;
  const at = s.step ? `: ${s.step}` : '';
  switch (s.state) {
    case 'queued': return queuedLine(t);
    case 'checking': return 'Checking before shipping' + at;
    case 'shipping': return 'Shipping' + at;
    case 'restarting': return s.why || 'Restarting Code Tycoon on the new code';
    case 'verifying': return 'Checking that it is live' + at;
    case 'live': return s.proof ? `${s.proof.checked ? 'Live and checked' : 'Shipped (no live address to check)'}: ${s.proof.why}${s.proof.sha && !s.proof.why.includes(s.proof.sha) ? ` · commit ${s.proof.sha}` : ''}` : 'Live';
    case 'fixing': return `Shipping failed at ${s.stage}${at}; ${t.state === 'needs-you' ? 'the session needs your answer to fix it' : `the session is fixing it${s.tries ? ` (try ${s.tries} of 2)` : ''}`}`;
    case 'failed': return `Shipping failed at ${s.stage}${at}${s.back?.ok ? `. Rolled back (revert ${s.back.sha})` : s.back ? `. The change is still in the main branch: ${s.back.why}` : ''}`;
    case 'unconfirmed': return 'Not shipped yet: confirm once how this project goes live (under Needs you)';
    case 'off': return 'Merged. Ship after merge is off for this project';
    case 'nothing': return 'Changed nothing, so there was nothing to ship';
    case 'stopped': return 'Shipping stopped' + (s.why ? ': ' + s.why : '');
  }
}
const shotImg = (t: BoardTask) => { const src = `/api/board/${encodeURIComponent(t.id)}/shot?t=${t.ship?.proof?.at || 0}`;
  return h('a', { class: 'bd-shot', href: src, target: '_blank', rel: 'noopener', title: 'The live page after shipping' }, h('img', { src, alt: 'Screenshot of the live page', loading: 'lazy' })); };
const stepsText = (xs?: ShipStep[]) => (xs || []).map(s => s.when ? `${s.run}   when: ${s.when}` : s.run).join('\n');
const parseSteps = (txt: string): ShipStep[] => txt.split('\n').map(l => l.trim()).filter(Boolean).map(l => {
  const m = l.match(/^(.*?)\s+when:\s*(.+)$/);
  return m ? { run: m[1].trim(), when: m[2].trim() } : { run: l, when: null };
});

// a task that asks something rather than orders a change ("What is the status…?", "how much…")
const isQuestion = (s: string) => /\?\s*$/.test(s.trim()) || /^\s*(what|how|why|which|who|where|when|is|are|does|do|can|could|should|tell me|explain|check|list|show me)\b/i.test(s);

// **bold** and `code` of a reply as DOM nodes (text only, never HTML); the rest stays as written
function inlineMd(s: string) {
  return s.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/).map(p =>
    p.startsWith('**') && p.endsWith('**') && p.length > 4 ? h('b', {}, p.slice(2, -2))
      : p.startsWith('`') && p.endsWith('`') && p.length > 2 ? h('code', {}, p.slice(1, -1))
      : document.createTextNode(p));
}

// The session's final reply, read by the server from the transcript it already indexed.
// On <body>, fixed, so nothing on the overview draws over it.
function showOutput(t: BoardTask, tracked: boolean) {
  document.querySelector('.bd-out-wrap')?.remove();
  const body = h('div', { class: 'bd-out-text' }, skeleton(4, 'Reading the reply'));
  const close = () => { wrap.remove(); removeEventListener('keydown', esc); };
  const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
  const wrap = h('div', { class: 'bd-out-wrap', onclick: (e: Event) => { if (e.target === wrap) close(); } },
    h('div', { class: 'bd-out' },
      h('div', { class: 'bd-ihead' }, h('span', { class: 'bd-tag' }, 'Output'), h('span', { class: 'bd-proj' }, t.project || ''),
        h('span', { class: 'bd-task', title: t.text }, short(t.text, 120))),
      t.tldr ? h('div', { class: 'bd-q' }, t.tldr) : null,
      t.answer ? h('div', { class: 'bd-reply' }, ...linkFiles(md(t.answer), t.sid)) : null,
      body,
      h('div', { class: 'bd-opts' },
        tracked && t.pid && t.sid ? h('button', { class: 'chip', onclick: () => { close(); location.hash = '#/p/' + encodeURIComponent(t.pid!) + '/chat/' + encodeURIComponent(t.sid!); } }, 'Open the session') : null,
        h('button', { class: 'chip go', onclick: close }, 'Close'))));
  addEventListener('keydown', esc);
  document.body.append(wrap);
  api.taskOutput(t.id).then(r => swap(body, () => body.replaceChildren(...inlineMd(r.text || r.summary || 'The session left no reply.'))))
    .catch(() => { body.textContent = t.summary || 'Could not read the session.'; });
}
