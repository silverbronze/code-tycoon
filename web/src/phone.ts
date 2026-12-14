// Code Tycoon on a phone: give a task, see that it runs, answer what waits on you. Nothing else:
// no city, no maps, no stats, no costs, no finished work (all of that stays on the desktop).
// main.ts picks these instead of Overview/CityView when isPhone().
// - PhoneHome: the task box, "Needs you" (the board's to-do, only what asks for a decision),
//   then what runs right now. Plan limits show only when one nears the end.
// - PhoneProject: the same for one project (reached from a notification or voice).
// Both are built for a slow line (often through the relay): they subscribe `quiet` (no map
// events), refresh on live messages with a slow fallback timer that rests while the page is
// hidden, and fetch the slim variants of the API (one project, a lite board).
import './phone.css';
import { api, live, type LiveSession, type OpenSession, type BoardTask, type PlanLimit } from './api';
import { h, morph, heldBy, ago, dur, tail, every } from './util';
import { thinking } from './thinking';
import { BoardPanel } from './board';
import { withoutSessions } from './sessiontasks';
import { resetsAt } from './pulse';
import { settingsButton } from './settings';
import { permSwitch, permDefault, rememberPerm, type PermMode } from './permswitch';
import { phoneSessions, chatHash, limitWarning } from './phonelist';

// phones in portrait, and phones on their side (short and touch-only); tablets keep the maps
export const PHONE_MQ = '(max-width: 760px), (pointer: coarse) and (max-height: 500px)';
export const isPhone = () => matchMedia(PHONE_MQ).matches;

const VERB: Record<string, string> = { write: 'Editing', read: 'Reading', search: 'Searching', touch: 'Touching', cmd: 'Running', remote: 'Calling', skill: 'Using skill', spawn: 'Spawning agent', ask: 'Asking you', other: 'Using' };
const STATE: Record<LiveSession['state'], string> = { 'needs-you': 'Needs you', working: 'Working', waiting: 'Your turn', idle: 'Idle', ended: 'Ended' };
const TASK: Partial<Record<BoardTask['state'], string>> = { 'needs-you': 'Needs you', running: 'Running', queued: 'Queued', ready: 'Ready', paused: 'Paused', routing: 'Routing', targets: 'Pick projects', unrouted: 'No project', failed: 'Failed' };
const DAY = 24 * 3600e3;
const FALLBACK = 30e3; // live messages do the refreshing; this only catches what they missed

const actLine = (s: LiveSession) => s.action ? `${VERB[s.action.kind] || 'Using'} ${s.action.path ? tail(s.action.path, 2) : s.action.target || s.action.detail || s.action.tool}` : '';
const sect = (title: string, n: number, ...kids: any[]) =>
  h('section', { class: 'ph-sect', 'data-key': 'sect:' + title }, h('h2', { class: 'ph-h' }, title, n ? h('span', {}, n) : null), ...kids);
// the conversation page's code, fetched while the list sits idle, so a tap opens it at once
const warmChat = () => { const go = () => { import('./chat').catch(() => {}); }; if ('requestIdleCallback' in window) requestIdleCallback(go, { timeout: 3000 }); else setTimeout(go, 1500); };

// Refresh on live messages, at most once per `gap`, plus the fallback timer.
function refresher(run: () => void, gap: number) {
  let soon = 0;
  const stop = every(FALLBACK, run);
  return {
    poke() { if (!soon) soon = window.setTimeout(() => { soon = 0; run(); }, gap); },
    stop() { stop(); clearTimeout(soon); },
  };
}

// A session card: what it is, and what it does or asks right now. A tap opens the conversation.
function sessionCard(s: LiveSession & { project?: string | null; tracked?: boolean }, pid: string | null, focus = false) {
  const act = actLine(s);
  const go = s.tracked !== false ? () => { location.hash = chatHash(s.pid || pid!, s.id); } : null;
  return h('div', { class: 'ph-card ' + s.state + (go ? ' link' : '') + (focus ? ' focus' : ''), 'data-key': 's:' + s.id, onclick: go },
    h('div', { class: 'ph-row' }, h('span', { class: 'state ' + s.state }, STATE[s.state]),
      !pid ? h('span', { class: 'ph-proj' }, s.project || '—') : null, h('span', { class: 'ph-age' }, dur(Date.now() - s.since))),
    h('div', { class: 'ph-title' }, s.title || s.prompt?.slice(0, 80) || s.id.slice(0, 8)),
    s.needs?.msg ? h('div', { class: 'ph-needs' }, s.needs.msg) : act ? h('div', { class: 'ph-act' }, act) : null);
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
  private board = new BoardPanel({ phone: true, onChange: () => this.draw() });
  private sessions: OpenSession[] | null = null;
  private limits: PlanLimit[] | null = null;
  private limitEl = h('div', { class: 'ph-slot' });
  private runEl = h('div', { class: 'ph-slot' });
  private off: () => void;
  private tick: ReturnType<typeof refresher>;
  private stopLimits: () => void;

  constructor(parent: HTMLElement) {
    const logo = h('img', { class: 'ph-logo', src: '/logo-light.svg', alt: 'Code Tycoon' });
    this.root = h('div', { class: 'phone home', role: 'main' },
      h('header', { class: 'ph-top' }, logo, h('span', { class: 'ph-grow' }), h('span', { class: 'vc-slot' }), settingsButton(false)),
      this.limitEl, this.board.el, this.runEl);
    parent.appendChild(this.root);
    live.subscribe(null, true);
    // busy sessions send a message every few seconds: the list only needs to follow at this pace
    this.tick = refresher(() => this.render(), 2000);
    this.off = live.on(m => { if (m.type === 'session' || m.type === 'indexed' || m.type === 'sync' || m.type === 'connected') this.tick.poke(); });
    this.stopLimits = every(60e3, () => this.loadLimits());
    this.render(); this.loadLimits();
    warmChat();
  }

  async render() {
    try { this.sessions = (await api.projects(false, true)).sessions; } catch { return; }
    this.draw();
  }
  private async loadLimits() {
    try { this.limits = (await api.pulse()).limits?.limits || null; } catch { return; }
    morph(this.limitEl, limitBanner(this.limits));
  }

  private draw() {
    const all = this.sessions;
    if (!all || !this.board) return;
    if (heldBy(this.root, () => this.draw())) return;
    // a session with a reply card in "Needs you" shows there only; a running task is listed
    // once, as its session (the board's task list leaves those out)
    const cards = phoneSessions(all, this.board.sids());
    this.board.showSessions(cards.map(s => s.id));
    const quiet = !cards.length && !this.board.el.querySelector('.bd-item, .bd-task-row');
    morph(this.runEl, cards.length ? sect('Running', cards.length, h('div', { class: 'ph-list' }, ...cards.map(s => sessionCard(s, null))))
      : quiet ? h('p', { class: 'ph-none ph-quiet', 'data-key': 'quiet' }, 'Nothing runs and nothing waits on you.') : null);
  }

  dispose() { this.tick.stop(); this.stopLimits(); this.off(); this.board.dispose(); this.root.remove(); }
}

// ------------------------------------------------------------------ one project
export class PhoneProject {
  root: HTMLDivElement;
  private body: HTMLDivElement;
  private text!: HTMLTextAreaElement;
  private perm: PermMode = permDefault();
  private addBtn!: HTMLButtonElement;
  private addMsg!: HTMLDivElement;
  private off: (() => void) | null = null;
  private tick: ReturnType<typeof refresher>;
  private sessions: LiveSession[] | null = null;
  private tasks: BoardTask[] | null = null;
  private scrolled = false;

  constructor(parent: HTMLElement, private pid: string, private sid: string | null) {
    this.root = h('div', { class: 'phone', role: 'main' });
    const back = h('button', { class: 'ph-back', 'aria-label': 'Home', onclick: () => { location.hash = '#/'; } }, '←');
    this.body = h('div', { class: 'ph-body' });
    this.root.append(h('header', { class: 'ph-top' }, back, h('h1', { class: 'ph-name' }, tail(pid, 1)), h('span', { class: 'ph-grow' }), h('span', { class: 'vc-slot' })),
      this.taskBox(), this.body);
    parent.appendChild(this.root);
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

  // the task box is built once, so typing survives every refresh
  private taskBox() {
    this.text = h('textarea', { class: 'ph-text', rows: 2, placeholder: 'A task for this project', enterkeyhint: 'send' }) as HTMLTextAreaElement;
    this.addBtn = h('button', { class: 'chip go', onclick: () => this.add() }, 'Add task') as HTMLButtonElement;
    this.addMsg = h('div', { class: 'ph-msg' }) as HTMLDivElement;
    const sw = permSwitch(this.perm, m => { this.perm = m; rememberPerm(m); }, { local: true, scope: 'for the tasks you add here' });
    return h('section', { class: 'ph-add' }, this.text, h('div', { class: 'ph-addrow' }, sw, this.addBtn), this.addMsg);
  }

  private async add() {
    const text = this.text.value.trim(); if (!text) { this.text.focus(); return; }
    this.addBtn.disabled = true; this.addBtn.textContent = 'Adding…'; this.addMsg.replaceChildren(thinking('add:' + text.length, 'Sending your task'));
    try {
      const r = await api.addTask({ text, pid: this.pid, mode: this.perm, autoRun: true, pause: false, model: null });
      this.text.value = ''; this.text.blur(); this.addMsg.textContent = 'Added. It runs on its own; questions land in Needs you.';
      // show it at once; the board's live messages keep it current from here
      if (this.tasks && r.task && !this.tasks.some(t => t.id === r.task.id)) { this.tasks.unshift(r.task); this.draw(); }
    } catch (e) { this.addMsg.textContent = (e as Error).message; }
    this.addBtn.disabled = false; this.addBtn.textContent = 'Add task';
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
    const all = this.sessions;
    if (!all) return;
    if (heldBy(this.root, () => this.draw())) return;
    const sessions = phoneSessions(all);
    // a running task is also an open session: list it once, as the session; the tasks shown are
    // the ones with no session (being routed, queued, waiting on you, failed lately)
    const tasks = withoutSessions(this.tasks || [], all.filter(s => s.state !== 'ended').map(s => s.id))
      .filter(t => t.state !== 'failed' || t.updated > Date.now() - DAY).sort((a, b) => b.updated - a.updated);
    morph(this.body,
      sessions.length || tasks.length
        ? sect('Running', sessions.length + tasks.length, h('div', { class: 'ph-list' }, ...tasks.map(t => this.task(t)), ...sessions.map(s => sessionCard(s, this.pid, s.id === this.sid))))
        : h('p', { class: 'ph-none ph-quiet', 'data-key': 'quiet' }, 'Nothing runs here right now.'));
    if (this.sid && !this.scrolled) {
      const card = this.body.querySelector(`[data-key="s:${CSS.escape(this.sid)}"]`);
      if (card) { card.scrollIntoView({ block: 'center' }); this.scrolled = true; }
    }
  }

  private task(t: BoardTask) {
    const asks = t.open ?? t.asks.filter(a => a.answer == null).length;
    const line = t.state === 'needs-you' ? `${asks || 'A'} question${asks === 1 || !asks ? '' : 's'} waiting, tap to answer` : t.error || '';
    return h('div', { class: 'ph-task ' + t.state + (t.sid ? ' link' : ''), 'data-key': 't:' + t.id, onclick: t.state === 'needs-you' ? () => { location.hash = '#/'; } : t.sid ? () => { location.hash = chatHash(this.pid, t.sid!); } : null },
      h('div', { class: 'ph-row' }, h('span', { class: 'ph-tstate ' + t.state }, TASK[t.state] || t.state), h('span', { class: 'ph-age' }, ago(t.updated))),
      h('div', { class: 'ph-title' }, t.text.split('\n')[0].slice(0, 140)),
      t.state === 'routing' || t.state === 'running' ? h('div', { class: 'ph-act' }, thinking(t.id, 'Claude is working on it'))
        : line ? h('div', { class: 'ph-act' }, line) : null);
  }

  dispose() { this.tick.stop(); this.off?.(); this.root.remove(); }
}
