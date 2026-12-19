// Code Tycoon on a phone: give a task, see that it runs, answer what waits on you. Nothing else:
// no city, no maps, no stats, no costs. A line of a list (listrow.ts) is a link to its page.
// main.ts picks these instead of Overview/CityView when isPhone().
// - PhoneHome: one page. The task box (at the top, scrolls away with the page), "Needs you" (every session and
//   task that waits on the user, as cards), "Working" (what runs right now: tasks, then
//   sessions), "Finished" (folded until tapped). Plan limits show only when one nears the end.
// - PhoneProject: the same for one project (reached from a notification or voice).
// Both are built for a slow line (often through the relay): they subscribe `quiet` (no map
// events), refresh on live messages with a slow fallback timer that rests while the page is
// hidden, and fetch the slim variants of the API (one project, a lite board).
import { termButton } from './termopen';
import './phone.css';
import { PHONE_MQ, isPhone } from './phonemq';
import { api, live, type LiveSession, type OpenSession, type BoardTask, type PlanLimit } from './api';
import { ago, h, morph, heldBy, keepBelow, tail, every } from './util';
import { thinking } from './thinking';
import { BoardPanel } from './board';
import { modelPick } from './modelpick';
import type { ModelData } from './modelchoice';
import { withoutSessions } from './sessiontasks';
import { resetsAt } from './pulse';
import { settingsButton } from './settings';
import { permSwitch, permDefault, rememberPerm, type PermMode } from './permswitch';
import { phoneSessions, chatHash, limitWarning } from './phonelist';
import { lineRow } from './listrow';
import { endOf } from './sidelist';
import { chipOf, isFinished, landOf, titleOf } from './taskstate';
import { SetupBanner } from './setupbanner';
import { answered } from './busy';
import { pendingTask, startStage, withPending, idFor, sendTask, tellSent, twinNote, type Unsent } from './sending';
import { attachable, attachButton, clearFiles, notReady, promptOf } from './attach';
import { enterSends, sendTip, sendArrow, SEND_KEY } from './enter';
import { keepDraft, stash, unstash } from './drafts';
import { allUnsent, onDrafts, rowDraft } from './unsent';
import { arrived, notSent, openTask } from './opentask';
import { taskHash } from './routes';
import { openHistory } from './history';
import { pullToReload } from './pull';
import { Place, readSpot, writeSpot } from './place';
import { ChatSearch } from './chatsearch';
import { showEl } from './motion';
import { promptBox, type PromptBox } from './promptbox';

// phones in portrait, and phones on their side (short and touch-only); tablets keep the maps
export { PHONE_MQ, isPhone };

const STATE: Record<LiveSession['state'], string> = { 'needs-you': 'Needs you', working: 'Working', waiting: 'Your turn', idle: 'Idle', ended: 'Ended' };
const SAYS: Record<LiveSession['state'], string> = { 'needs-you': 'needs-you', working: 'running', waiting: 'done', idle: 'done', ended: 'done' }; // the state pill's look
const DAY = 24 * 3600e3;
const FALLBACK = 30e3; // live messages do the refreshing; this only catches what they missed

const sect = (title: string, n: number, ...kids: any[]) =>
  h('section', { class: 'ph-sect', 'data-key': 'sect:' + title }, h('h2', { class: 'ph-h' }, title, n ? h('span', {}, n) : null), ...kids);
// the conversation page's code, fetched while the list sits idle, so a tap opens it at once
const warmChat = () => { const go = () => { import('./chat').catch(() => {}); }; if ('requestIdleCallback' in window) requestIdleCallback(go, { timeout: 3000 }); else setTimeout(go, 1500); };

// running board task -> the session it works in
const taskSids = (all: LiveSession[]) => new Map(all.filter(s => s.task).map(s => [s.task!, s.id]));

// Refresh on live messages, at most once per `gap`, plus the fallback timer.
function refresher(run: () => void, gap: number) {
  let soon = 0;
  const stop = every(FALLBACK, run);
  return {
    poke() { if (!soon) soon = window.setTimeout(() => { soon = 0; run(); }, gap); },
    stop() { stop(); clearTimeout(soon); },
  };
}

// A session as a line of its list. A press opens the conversation, where the rest is.
function sessionRow(s: LiveSession & { project?: string | null; tracked?: boolean }, pid: string | null, focus = false) {
  const to = s.pid || pid;
  return h('div', { class: 'ls-one' + (focus ? ' focus' : ''), 'data-key': 's:' + s.id },
    lineRow({ title: titleOf({ text: s.title || s.prompt || 'Session ' + s.id.slice(0, 8) }), state: [SAYS[s.state], STATE[s.state]], project: pid ? null : s.project || '—', when: ago(s.since), draft: rowDraft('s:' + s.id),
      href: s.tracked !== false && to ? chatHash(to, s.id) : null, full: s.tracked === false ? 'Its project is not tracked: answer it in its own window' : undefined }));
}

// Plan limits: silent until one is nearly used up.
const LIMIT_AT = 90;
function limitBanner(limits: PlanLimit[] | null) {
  const near = limitWarning(limits, LIMIT_AT);
  if (!near.length) return null;
  return h('div', { class: 'ph-limit', 'data-key': 'limit', role: 'status' },
    ...near.map(l => h('div', {}, h('b', {}, `${l.percent}%`), ` of ${l.short || l.label} used`, l.resets ? ` · resets ${resetsAt(l.resets)}` : '')));
}

// ------------------------------------------------------------------ home
export class PhoneHome {
  root: HTMLDivElement;
  private desk = !isPhone();
  // on the desktop the tasks stand in the sidebar, and a new one opens on its own page
  private board = new BoardPanel({ phone: true, side: this.desk, onAdded: this.desk ? openTask : undefined, onChange: () => this.draw() });
  private sessions: OpenSession[] | null = null;
  private limits: PlanLimit[] | null = null;
  private limitEl = h('div', { class: 'ph-slot' });
  private runEl = h('div', { class: 'ph-slot ph-run' });
  private workHead = h('div', { class: 'ph-slot ph-work-h' });
  private draftEl = h('div', { class: 'ph-slot ph-drafts' }); // words left unsent in a session's or task's box (unsent.ts)
  private offDrafts = () => {};
  private off: () => void;
  private tick: ReturnType<typeof refresher>;
  private stopLimits: () => void;
  private ro: ResizeObserver;

  private setup: SetupBanner | null = null;
  private search: ChatSearch | null = null; // the desktop's is in its sidebar
  private place: Place;
  private offPull: (() => void) | null = null;

  // The desktop home is this same page in a centred column (the user wanted the desktop as plain
  // as the phone), plus the first-run setup box and a link to Analytics, where every number,
  // project card and the cities live (overview.ts).
  constructor(parent: HTMLElement) {
    const desk = this.desk;
    const logo = h('img', { class: 'ph-logo', src: '/logo-light.svg', alt: 'Code Tycoon' });
    if (desk) this.setup = new SetupBanner();
    this.root = h('div', { class: 'phone home' + (desk ? ' desk' : ''), role: 'main' },
      // the desktop has no header: the logo, Analytics and Settings are in the tab strip (tabs.ts),
      // the mic and Terminal are icons in the task box, as in a task's and a session's box (board.ts)
      desk ? null : h('header', { class: 'ph-top ph-head' }, h('div', { class: 'ph-bar' }, logo, h('span', { class: 'ph-grow' }), settingsButton(false))),
      this.setup?.el, this.limitEl, this.board.el);
    // between the board's own boxes (task box, Needs you, task list, finished): phone.css orders them
    this.board.el.append(this.workHead, this.runEl);
    if (!desk) { this.board.el.append(this.draftEl); this.offDrafts = onDrafts(() => this.drawDrafts()); this.drawDrafts(); }
    if (!desk) {
      // under the task box, over the tasks; what it finds takes their place
      const lists = [...this.board.el.children].slice(1) as HTMLElement[];
      this.search = new ChatSearch({ name: 'home', onDraw: () => this.place?.back(), onToggle: on => lists.forEach(l => showEl(l, !on)),
        onCancel: () => { this.root.scrollTop = 0; } });
      this.board.el.append(this.search.bar, this.search.list);
    }
    parent.appendChild(this.root);
    // back here from a task or after a reload: the same rows open, at the same place
    // (left while its results were on screen: only Back from one of them returns there)
    const left = desk ? null : readSpot('home');
    if (left?.s?.search && !this.search?.resumed) writeSpot('home', { ...left, top: 0, key: null });
    this.place = new Place('home', this.root, { state: () => ({ ...this.board.kept(), search: !!this.search?.on }) });
    this.board.keep(this.place.was?.s);
    // the task box pins right under the header: follow the header's height (notch, wrapping)
    const head = this.root.querySelector('.ph-head') as HTMLElement | null;
    this.ro = new ResizeObserver(() => this.root.style.setProperty('--ph-head', (head?.offsetHeight || 0) + 'px'));
    if (head) this.ro.observe(head); else this.root.style.setProperty('--ph-head', '0px');
    if (head) this.offPull = pullToReload(this.root, head);
    live.subscribe(null, true);
    // busy sessions send a message every few seconds: the list only needs to follow at this pace
    // the desktop's sidebar lists them
    this.tick = refresher(() => { if (!desk) this.render(); }, 2000);
    this.off = live.on(m => { if (m.type === 'session' || m.type === 'indexed' || m.type === 'sync' || m.type === 'connected') this.tick.poke(); });
    this.stopLimits = every(60e3, () => this.loadLimits());
    if (!desk) this.render();
    this.loadLimits();
    warmChat();
    if (desk) { this.board.focusBox(); document.addEventListener('click', this.toBox); }
  }

  // Home or New task pressed while the home is already open: the link goes nowhere, the cursor goes to the box
  private toBox = (e: MouseEvent) => {
    if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || !(e.target as Element).closest?.('a[href="#/"]')) return;
    this.board.focusBox();
  };

  async render() {
    try { this.sessions = (await api.projects(false, true)).sessions; } catch { return; }
    this.draw();
  }
  private async loadLimits() {
    try { this.limits = (await api.pulse()).limits?.limits || null; } catch { return; }
    keepBelow(this.root, () => morph(this.limitEl, limitBanner(this.limits)));
  }

  private draw() {
    const all = this.sessions;
    if (!all || !this.board) { this.place?.back(); return; }
    if (heldBy(this.root, () => this.draw())) return;
    // a session with a reply card under "Needs you" shows there only; a running task is listed
    // once, as its own row in the board's list: the same row from the send until it is done
    const open = phoneSessions(all, this.board.sids());
    const cards = open.filter(s => s.state !== 'needs-you');
    this.board.showSessions(open.map(s => s.id), taskSids(all), open.filter(s => s.state === 'needs-you')
      .map(s => ({ id: s.id, sig: s.title || '', card: () => sessionRow(s, null) })));
    // the tasks stand first, in the board's list; its own sessions follow
    const n = cards.length + this.board.el.querySelectorAll('.bd-list > :is(.bd-task-row, .bd-item)').length;
    keepBelow(this.root, () => {
    morph(this.workHead, n ? h('h2', { class: 'ph-h', 'data-key': 'working' }, 'Working', h('span', {}, n)) : null);
    morph(this.runEl, cards.length ? h('div', { class: 'ls', 'data-key': 'sessions' }, ...cards.map(s => sessionRow(s, null)))
      : !n && !this.board.needN ? h('p', { class: 'ph-none ph-quiet', 'data-key': 'quiet' }, 'Nothing runs right now. Write a task above to start one.') : null);
    });
    this.place.back();
  }

  // Drafts: back to each session or task with words left in its box, in one press
  private drawDrafts() {
    const l = allUnsent().filter(u => u.href);
    keepBelow(this.root, () => morph(this.draftEl, l.length ? [h('h2', { class: 'ph-h', 'data-key': 'drafts' }, 'Drafts', h('span', {}, l.length)),
      h('div', { class: 'ls', 'data-key': 'draft-list' }, ...l.map(u => h('div', { class: 'ls-one', 'data-key': 'd:' + u.key },
        lineRow({ title: u.title || 'Untitled', project: u.key.startsWith('task:') ? 'Task' : 'Session', when: ago(u.at), href: u.href, draft: u.text }))))] : null));
  }

  dispose() { this.offDrafts(); document.removeEventListener('click', this.toBox); this.place.dispose(); this.search?.dispose(); this.offPull?.(); this.tick.stop(); this.stopLimits(); this.off(); this.ro.disconnect(); this.board.dispose(); this.setup?.dispose(); this.root.remove(); }
}

// ------------------------------------------------------------------ one project
export class PhoneProject {
  root: HTMLDivElement;
  private body: HTMLDivElement;
  private text!: PromptBox;
  private perm: PermMode = permDefault();
  private addBtn!: HTMLButtonElement;
  private addMsg!: HTMLDivElement;
  private off: (() => void) | null = null;
  private tick: ReturnType<typeof refresher>;
  private sessions: LiveSession[] | null = null;
  private tasks: BoardTask[] | null = null;
  private pending = new Map<string, BoardTask>(); // sent, not confirmed by the server yet (sending.ts)
  private unsent: Unsent = null; // the prompt put back in the box after a failed send
  private scrolled = false;
  private place: Place;
  private offPull: (() => void) | null = null;

  constructor(parent: HTMLElement, private pid: string, private sid: string | null) {
    // on a desktop this is the project page too (as plain as the phone's); its city and maps
    // live in Analytics (Projects & cities tab), with every number, one click away
    const desk = !isPhone();
    this.root = h('div', { class: 'phone' + (desk ? ' desk' : ''), role: 'main' });
    const back = h('button', { class: 'ph-back', 'aria-label': 'Home', onclick: () => { location.hash = '#/'; } }, '←');
    this.body = h('div', { class: 'ph-body' });
    this.root.append(h('header', { class: 'ph-top' }, back, h('h1', { class: 'ph-name' }, tail(pid, 1)), h('span', { class: 'ph-grow' }),
      h('button', { class: 'chip ph-analytics', title: 'Every prompt this project ever had, from every session, account, agent and machine: search, open the conversation, export', onclick: () => openHistory(pid, tail(pid, 1)) }, 'History'),
),
      this.taskBox(), this.body);
    parent.appendChild(this.root);
    this.place = new Place('project:' + pid, this.root);
    if (this.place.coming) this.scrolled = true; // a session to show: only the first time
    if (!desk) this.offPull = pullToReload(this.root, this.root.querySelector('.ph-top') as HTMLElement);
    live.subscribe(pid, true);
    this.tick = refresher(() => this.refresh(), 1500);
    this.off = live.on(m => {
      if (m.type === 'connected') { this.tick.poke(); this.loadTasks(); return; }
      // a board message carries the whole task: patch the list in place, no fetch
      if (m.type === 'board' && this.tasks && (m.task as BoardTask).pid === this.pid) {
        const t = m.task as BoardTask, i = this.tasks.findIndex(x => x.id === t.id);
        if (i >= 0) this.tasks[i] = t; else this.tasks.unshift(t);
        this.draw(); return;
      }
      if (m.type === 'board-removed' && this.tasks) { this.tasks = this.tasks.filter(x => x.id !== m.id); this.draw(); return; }
      if (m.type === 'session' && m.session?.pid !== this.pid) return;
      if (m.type === 'session') this.tick.poke();
    });
    this.loadTasks(); this.refresh();
    warmChat();
  }

  focusWhenReady(sid: string) { this.sid = sid; this.scrolled = false; this.draw(); }

  private offDraft = () => {};
  // the model and effort picker in the task box, filled once its lists are here
  private models: ModelData | null = null;
  private model!: ReturnType<typeof modelPick>;
  // the task box is built once, so typing survives every refresh
  private taskBox() {
    this.text = promptBox({ class: 'ph-text', 'data-k': 'project:' + this.pid, placeholder: 'A task for this project', 'aria-label': 'A task for this project',
      ...enterSends(() => this.add()) }) as PromptBox;
    this.addBtn = sendArrow(h('button', { class: 'chip go', onclick: () => this.add() }), 'Go: add the task') as HTMLButtonElement;
    this.addMsg = h('div', { class: 'ph-msg' }) as HTMLDivElement;
    const sw = permSwitch(this.perm, m => { this.perm = m; rememberPerm(m); }, { local: true, box: this.text });
    this.model = modelPick(() => this.models);
    const models = () => api.taskModels(this.pid).then(d => { this.models = d; this.model.paint(); }, () => {});
    models();
    addEventListener('vz-models', models); // a maker connected in the picker
    const box = h('section', { class: 'ph-add' }, this.text, h('div', { class: 'ph-addrow' }, this.model.el, sw,
      // the mic, Attach and a terminal in this folder: bare icons in the box, as on every prompt box
      h('div', { class: 'box-icons' }, h('span', { class: 'vc-slot' }), attachButton(() => this.text), termButton(() => ({ pid: this.pid }))), this.addBtn), sendTip(), this.addMsg);
    this.text.value = unstash('project:' + this.pid);
    const offDraft = keepDraft(() => stash('project:' + this.pid, this.text.value));
    this.offDraft = () => { removeEventListener('vz-models', models); offDraft(); };
    attachable(box);
    return box;
  }

  private async add() {
    const hold = notReady(this.text);
    if (hold) { this.addMsg.textContent = hold; return; }
    const text = promptOf(this.text); if (!text) { this.text.focus(); return; }
    // in the list at once, the box free for the next one; live messages keep it current from here
    const id = idFor(text, this.unsent);
    const b = { id, text, pid: this.pid, mode: this.perm, autoRun: true, ...this.model.value() };
    this.pending.set(id, pendingTask({ id, text, pid: this.pid, project: null, mode: this.perm }));
    tellSent({ sent: this.pending.get(id)! });
    this.text.value = ''; clearFiles(this.text); this.addMsg.textContent = '';
    if (matchMedia('(pointer: coarse)').matches) this.text.blur();
    this.draw();
    answered();
    const desk = !isPhone();
    if (desk) openTask(id);
    try {
      const task = await sendTask(() => api.addTask(b), () => !!this.tasks?.some(t => t.id === id));
      this.tasks ||= [];
      if (task && !this.tasks.some(t => t.id === task.id)) this.tasks.unshift(task);
      const note = twinNote(id, task);
      if (note) this.addMsg.textContent = note;
      arrived(id, task);
    } catch (e) {
      const here = this.tasks?.some(t => t.id === id), error = (e as Error).message;
      if (here || !desk) tellSent({ settled: id, task: null });
      else notSent({ id, text, pid: this.pid, error }); // its page is open: the words go to the home's box
      if (!here && !desk) {
        this.text.value = [text, this.text.value.trim()].filter(Boolean).join('\n\n');
        this.unsent = { id, text };
        this.addMsg.textContent = 'Not sent: ' + error;
      }
    }
    this.pending.delete(id);
    this.draw();
  }

  private async loadTasks() {
    try { this.tasks = (await api.boardLite(this.pid)).tasks; } catch { return; }
    this.draw();
  }

  async refresh() {
    try { this.sessions = (await api.live(this.pid)).sessions; } catch { return; }
    this.draw();
  }

  // draws from what is already here: a tap answers at once, no fetch
  private draw() {
    // it had arrived after all: take its words out of the box again
    if (this.unsent && this.tasks?.some(t => t.id === this.unsent!.id)) {
      if (promptOf(this.text) === this.unsent.text) this.text.value = '';
      this.unsent = null; this.addMsg.textContent = '';
    }
    const all = this.sessions || (this.pending.size ? [] : null);
    if (!all) return;
    if (heldBy(this.root, () => this.draw())) return;
    const sessions = phoneSessions(all);
    // a running task is also an open session: list it once, as the task (phoneSessions)
    const tasks = withoutSessions(withPending(this.tasks || [], this.pending.values()), all.filter(s => s.state !== 'ended' && !s.task).map(s => s.id))
      .filter(t => t.state !== 'failed' || t.updated > Date.now() - DAY).sort((a, b) => b.updated - a.updated);
    keepBelow(this.root, () => morph(this.body,
      sessions.length || tasks.length
        ? sect('Open now', sessions.length + tasks.length, h('div', { class: 'ls' }, ...tasks.map(t => this.task(t)), ...sessions.map(s => sessionRow(s, this.pid, s.id === this.sid))))
        : h('p', { class: 'ph-none ph-quiet', 'data-key': 'quiet' }, 'Nothing runs here right now.')));
    this.place.back();
    if (this.sid && !this.scrolled) {
      const card = this.body.querySelector(`[data-key="s:${CSS.escape(this.sid)}"]`);
      if (card) { card.scrollIntoView({ block: 'center' }); this.scrolled = true; }
    }
  }

  // a press opens its own page, with its questions
  private task(t: BoardTask) {
    const stage = startStage(t);
    return h('div', { class: t.pending ? 'sending' : '', 'data-key': 't:' + t.id },
      lineRow({ title: titleOf(t), full: t.text.slice(0, 300), state: chipOf(t), land: landOf(t), when: t.pending ? '' : ago(isFinished(t) ? endOf(t) : t.created), href: t.pending ? null : taskHash(t.id), draft: rowDraft('t:' + t.id),
        more: [stage ? h('div', { class: 'bd-line bd-going' }, thinking(t.id, stage), h('span', {}, stage)) : null] }));
  }

  dispose() { this.offDraft(); this.place.dispose(); this.offPull?.(); this.tick.stop(); this.off?.(); this.root.remove(); }
}
