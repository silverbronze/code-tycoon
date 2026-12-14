// Code Tycoon on a phone: no city, no maps. A phone is for checking in and quick actions, so both
// pages are one scrolling list. main.ts picks these instead of Overview/CityView when isPhone().
// - PhoneHome: what waits on you (the board's to-do), a task box, every open session, the projects.
// - PhoneProject: one project's alerts, sessions, tasks, a task box and its last day.
// Both are built for a slow line (often through the relay): they subscribe `quiet` (no map
// events), refresh on live messages with a slow fallback timer that rests while the page is
// hidden, and fetch the slim variants of the API (one project, urgent alerts, a lite board).
import './phone.css';
import { api, live, type LiveSession, type OpenSession, type Alert, type BoardTask, type Project, type Digest, type Changes } from './api';
import { h, morph, heldBy, ago, dur, tail, money, every } from './util';
import { thinking } from './thinking';
import { BoardPanel } from './board';
import { Pulse } from './pulse';
import { settingsButton } from './settings';
import { view, pctOfWeek } from './view';
import { permSwitch, permDefault, rememberPerm, type PermMode } from './permswitch';
import { phoneSessions, chatHash, pickTab, tabBadge, TABS, TAB_KEY, type Tab } from './phonelist';

// phones in portrait, and phones on their side (short and touch-only); tablets keep the maps
export const PHONE_MQ = '(max-width: 760px), (pointer: coarse) and (max-height: 500px)';
export const isPhone = () => matchMedia(PHONE_MQ).matches;

const VERB: Record<string, string> = { write: 'Editing', read: 'Reading', search: 'Searching', touch: 'Touching', cmd: 'Running', remote: 'Calling', skill: 'Using skill', spawn: 'Spawning agent', ask: 'Asking you', other: 'Using' };
const STATE: Record<LiveSession['state'], string> = { 'needs-you': 'Needs you', working: 'Working', waiting: 'Your turn', idle: 'Idle', ended: 'Ended' };
const TASK: Partial<Record<BoardTask['state'], string>> = { 'needs-you': 'Needs you', running: 'Running', queued: 'Queued', ready: 'Ready', paused: 'Paused', routing: 'Routing', targets: 'Pick projects', unrouted: 'No project', failed: 'Failed', stopped: 'Stopped', done: 'Done' };
const ACTIVE = new Set<BoardTask['state']>(['needs-you', 'running', 'queued', 'ready', 'paused', 'routing', 'targets', 'unrouted']);
const DAY = 24 * 3600e3;
const FALLBACK = 30e3; // live messages do the refreshing; this only catches what they missed

const actLine = (s: LiveSession) => s.action ? `${VERB[s.action.kind] || 'Using'} ${s.action.path ? tail(s.action.path, 2) : s.action.target || s.action.detail || s.action.tool}` : '';
const sect = (title: string, n: number, ...kids: any[]) =>
  h('section', { class: 'ph-sect', 'data-key': 'sect:' + title }, h('h2', { class: 'ph-h' }, title, n ? h('span', {}, n) : null), ...kids);
// idle sessions: one quiet line that unfolds, not a card each
const idleLine = (idle: { title?: string | null; prompt?: string | null; id: string; pid?: string; project?: string | null }[], pid: string | null) => idle.length
  ? h('details', { class: 'ph-more', 'data-key': 'idle' }, h('summary', {}, `${idle.length} idle session${idle.length > 1 ? 's' : ''}`),
    ...idle.map(s => h('a', { class: 'ph-line ph-idle', href: chatHash(s.pid || pid!, s.id), 'data-key': 'i:' + s.id },
      h('span', { class: 'ph-ltext' }, (s.project && !pid ? s.project + ' · ' : '') + (s.title || s.prompt?.slice(0, 80) || s.id.slice(0, 8))))))
  : null;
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

// ------------------------------------------------------------------ home
export class PhoneHome {
  root: HTMLDivElement;
  // the to-do's reply cards and tasks are sessions too: the list below leaves those out
  private board = new BoardPanel({ phone: true, onChange: () => this.draw() });
  private res: Awaited<ReturnType<typeof api.projects>> | null = null;
  private pulse = new Pulse('big');
  private sessionsEl = h('div', { class: 'ph-slot' });
  private projectsEl = h('div', { class: 'ph-slot' });
  // three tabs instead of one long page; each keeps its own scroll position
  private tab: Tab = pickTab(sessionStorage.getItem(TAB_KEY));
  private panes: Record<Tab, HTMLElement>;
  private tabsEl = h('nav', { class: 'ph-tabs', 'aria-label': 'Sections' });
  private scrollOf: Partial<Record<Tab, number>> = {};
  private counts = { todo: 0, sessions: 0, needs: false };
  private off: () => void;
  private tick: ReturnType<typeof refresher>;

  constructor(parent: HTMLElement) {
    const logo = h('img', { class: 'ph-logo', src: '/logo-light.svg', alt: 'Code Tycoon' });
    this.panes = {
      todo: h('div', { class: 'ph-pane' }, this.board.el),
      sessions: h('div', { class: 'ph-pane' }, this.sessionsEl),
      // this PC's load is a glance, not a section of its own: under the projects
      projects: h('div', { class: 'ph-pane' }, this.projectsEl,
        h('section', { class: 'ph-sect ph-pc' }, h('h2', { class: 'ph-h' }, 'This PC'), this.pulse.el),
        h('p', { class: 'ph-foot' }, 'The city and domain maps are on the desktop.')),
    };
    this.root = h('div', { class: 'phone home tabbed', role: 'main' },
      h('header', { class: 'ph-top' }, logo, h('span', { class: 'ph-grow' }), h('span', { class: 'vc-slot' }), settingsButton(false)),
      ...TABS.map(t => this.panes[t]), this.tabsEl);
    this.show(this.tab);
    parent.appendChild(this.root);
    live.subscribe(null, true);
    // busy sessions send a message every few seconds: the list only needs to follow at this pace
    this.tick = refresher(() => this.render(), 2000);
    this.off = live.on(m => { if (m.type === 'session' || m.type === 'indexed' || m.type === 'sync' || m.type === 'connected') this.tick.poke(); });
    this.render();
    warmChat();
  }

  private show(t: Tab) {
    if (t !== this.tab) { this.scrollOf[this.tab] = this.root.scrollTop; sessionStorage.setItem(TAB_KEY, t); }
    this.tab = t;
    for (const k of TABS) this.panes[k].hidden = k !== t;
    this.root.scrollTop = this.scrollOf[t] || 0;
    this.drawTabs();
  }
  private drawTabs() {
    const LABEL: Record<Tab, string> = { todo: 'To-do', sessions: 'Sessions', projects: 'Projects' };
    morph(this.tabsEl, ...TABS.map(t => {
      const n = tabBadge(t, this.counts);
      const alarm = t === 'todo' || (t === 'sessions' && this.counts.needs);
      return h('button', { class: 'ph-tab' + (t === this.tab ? ' on' : ''), 'data-key': 'tab:' + t, 'aria-current': t === this.tab ? 'page' : null,
        onclick: () => { if (t === this.tab) this.root.scrollTo({ top: 0, behavior: 'smooth' }); else this.show(t); } },
        LABEL[t], n ? h('span', { class: 'ph-badge' + (alarm ? ' alarm' : '') }, n) : null);
    }));
  }

  async render() {
    try { this.res = await api.projects(false, true); } catch { return; }
    this.draw();
  }

  private draw() {
    const res = this.res;
    if (!res || !this.board) return;
    if (heldBy(this.root, () => this.draw())) return;
    // only below the to-do, so nothing above a box being typed in moves
    const { cards, idle } = phoneSessions(res.sessions, this.board.sids());
    this.counts = { todo: Number(this.board.el.querySelector('.bd-todo-h > span')?.textContent) || 0, sessions: cards.length, needs: cards.some(c => c.state === 'needs-you') };
    this.drawTabs();
    morph(this.sessionsEl, sect('Open sessions', cards.length,
      cards.length ? h('div', { class: 'ph-list' }, ...cards.map(s => this.session(s))) : idle.length ? null : h('p', { class: 'ph-none' }, 'Nothing running right now. Finished turns wait in your to-do.'),
      idleLine(idle.filter(s => s.tracked), null)));
    const tracked = res.projects.filter(p => p.tracked);
    morph(this.projectsEl, tracked.length ? sect('Projects', 0, h('div', { class: 'ph-list ph-rows' }, ...tracked.map(p => this.project(p)))) : null);
  }

  private session(s: OpenSession) {
    const go = s.tracked ? () => { location.hash = chatHash(s.pid, s.id); } : null;
    return h('div', { class: 'ph-card ' + s.state + (go ? ' link' : ''), 'data-key': 's:' + s.id, onclick: go },
      h('div', { class: 'ph-row' }, h('span', { class: 'state ' + s.state }, STATE[s.state]),
        h('span', { class: 'ph-proj' }, s.project || '—'), h('span', { class: 'ph-age' }, dur(Date.now() - s.since))),
      h('div', { class: 'ph-title' }, s.where ? h('span', { class: 'where' }, s.where) : null, s.title || s.prompt?.slice(0, 80) || s.id.slice(0, 8)),
      s.needs?.msg ? h('div', { class: 'ph-needs' }, s.needs.msg) : actLine(s) ? h('div', { class: 'ph-act' }, actLine(s)) : null);
  }

  private project(p: Project) {
    return h('button', { class: 'ph-prow', 'data-key': 'p:' + p.id, onclick: () => { location.hash = '#/p/' + encodeURIComponent(p.id); } },
      h('span', { class: 'ph-pname' }, p.name),
      p.needs ? h('span', { class: 'pill alarm' }, `${p.needs} waiting`) : p.open ? h('span', { class: 'pill live' }, h('i'), `${p.open} open`) : null,
      h('span', { class: 'ph-age' }, ago(p.last_ts)),
      h('span', { class: 'ph-chev', 'aria-hidden': 'true' }, '›'));
  }

  dispose() { this.tick.stop(); this.off(); this.board.dispose(); this.pulse.dispose(); this.root.remove(); }
}

// ------------------------------------------------------------------ one project
type Snap = { p: Project | null; sessions: LiveSession[]; alerts: Alert[]; alertTotal: number };

export class PhoneProject {
  root: HTMLDivElement;
  private body: HTMLDivElement;
  private text!: HTMLTextAreaElement;
  private perm: PermMode = permDefault();
  private addBtn!: HTMLButtonElement;
  private addMsg!: HTMLDivElement;
  private off: (() => void) | null = null;
  private tick: ReturnType<typeof refresher>;
  private stopSlow: () => void;
  private snap: Snap | null = null;
  private tasks: BoardTask[] | null = null;
  private slow: { digest: Digest | null; changes: Changes | null } = { digest: null, changes: null };
  private scrolled = false;
  private allAlerts = false;
  private gone = new Set<number>();      // alerts dismissed here, hidden before the server confirms

  constructor(parent: HTMLElement, private pid: string, private sid: string | null) {
    this.root = h('div', { class: 'phone', role: 'main' });
    const back = h('button', { class: 'ph-back', 'aria-label': 'All projects', onclick: () => { location.hash = '#/'; } }, '←');
    this.body = h('div', { class: 'ph-body' });
    this.root.append(h('header', { class: 'ph-top' }, back, h('h1', { class: 'ph-name' }, tail(pid, 1)), h('span', { class: 'ph-grow' }), h('span', { class: 'vc-slot' })),
      this.taskBox(), this.body,
      h('p', { class: 'ph-foot' }, 'The city and domain maps are on the desktop.'));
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
      if ((m.type === 'alert' || m.type === 'alert-resolved' || m.type === 'alerts-dismissed' || m.type === 'sync') && m.pid && m.pid !== this.pid) return;
      if (m.type === 'session' || m.type.startsWith('alert') || m.type === 'sync') this.tick.poke();
    });
    // the last day and the uncommitted files change slowly: once a minute is plenty
    this.stopSlow = every(60e3, () => this.loadSlow());
    this.loadSlow(); this.loadTasks(); this.refresh();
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
      this.text.value = ''; this.text.blur(); this.addMsg.textContent = 'Added. It runs on its own; questions land in your to-do.';
      // show it at once; the board's live messages keep it current from here
      if (this.tasks && r.task && !this.tasks.some(t => t.id === r.task.id)) { this.tasks.unshift(r.task); this.draw(); }
    } catch (e) { this.addMsg.textContent = (e as Error).message; }
    this.addBtn.disabled = false; this.addBtn.textContent = 'Add task';
  }

  private loadSlow() {
    Promise.all([api.digest(this.pid, Date.now() - DAY, Date.now()).catch(() => null), api.changes(this.pid).catch(() => null)])
      .then(([digest, changes]) => { this.slow = { digest, changes }; this.draw(); });
  }
  private async loadTasks() {
    try { this.tasks = (await api.boardLite(this.pid)).tasks; } catch { return; }
    this.draw();
  }

  async refresh() {
    try {
      const [p, lv, al] = await Promise.all([api.project(this.pid).catch(() => null), api.live(this.pid), api.urgentAlerts(this.pid)]);
      this.snap = { p: p?.project ?? null, sessions: lv.sessions, alerts: al.alerts, alertTotal: al.total };
    } catch { return; }
    this.draw();
  }

  // draws from what is already here: a tap (dismiss, open a card) answers at once, no fetch
  private draw() {
    const d = this.snap;
    if (!d) return;
    if (heldBy(this.root, () => this.draw())) return;
    const p = d.p;
    const name = this.root.querySelector('.ph-name'); if (name && p) name.textContent = p.name;
    const tasks = this.tasks || [];
    // a board task's session shows once: as the task
    const { cards: sessions, idle } = phoneSessions(d.sessions, new Set(tasks.flatMap(t => [t.sid, ...(t.runs || []).map(r => r.sid)]).filter((x): x is string => !!x)));
    const alerts = d.alerts.filter(a => !this.gone.has(a.id));
    const total = d.alertTotal - (d.alerts.length - alerts.length);
    const active = tasks.filter(t => ACTIVE.has(t.state)).sort((a, b) => b.updated - a.updated);
    const done = tasks.filter(t => !ACTIVE.has(t.state) && t.updated > Date.now() - DAY).sort((a, b) => b.updated - a.updated).slice(0, 5);
    morph(this.body,
      p ? this.status(p, sessions) : null,
      this.alertsSect(alerts, total),
      sect('Open sessions', sessions.length, sessions.length ? h('div', { class: 'ph-list' }, ...sessions.map(s => this.session(s))) : idle.length ? null : h('p', { class: 'ph-none' }, 'Nothing running right now.'), idleLine(idle, this.pid)),
      active.length || done.length ? sect('Tasks', active.length, h('div', { class: 'ph-list' }, ...active.map(t => this.task(t)), ...done.map(t => this.task(t)))) : null,
      this.lastDay(),
      this.uncommitted());
    if (this.sid && !this.scrolled) {
      const card = this.body.querySelector(`[data-key="s:${CSS.escape(this.sid)}"]`);
      if (card) { card.scrollIntoView({ block: 'center' }); this.scrolled = true; }
    }
  }

  // Recent alerts (the last day, five at most) in full; older ones behind one quiet button, so
  // a project with only old alerts shows a single line instead of an empty section with buttons.
  private alertsSect(alerts: Alert[], total: number) {
    if (!alerts.length) return null;
    const recent = alerts.filter(a => a.ts > Date.now() - DAY);
    const shown = this.allAlerts ? alerts : recent.slice(0, 5);
    const more = total - shown.length;
    const showAll = () => { this.allAlerts = true; this.draw(); };
    if (!shown.length) return h('div', { class: 'ph-quiet', 'data-key': 'alerts-old' },
      h('button', { class: 'ph-link', onclick: showAll }, `${total} older alert${total === 1 ? '' : 's'}`), h('span', {}, 'nothing new today'));
    return sect('Needs a look', shown.length,
      h('div', { class: 'ph-list' }, ...shown.map(a => this.alert(a))),
      h('div', { class: 'ph-btns', 'data-key': 'alert-btns' },
        more > 0 ? h('button', { class: 'chip ph-all', onclick: showAll }, recent.length > shown.length ? `Show all ${total}` : `${more} older`) : null,
        shown.length > 1 ? h('button', { class: 'chip ph-all', onclick: () => this.dismiss(shown.map(a => a.id)) }, more > 0 ? 'Dismiss these' : 'Dismiss all') : null));
  }

  private status(p: Project, sessions: LiveSession[]) {
    const s = p.sync;
    const sync = s && (s.pull || s.push) ? s.state === 'synced' ? 'Git: up to date' : `Git: ${s.msg || s.state}` : null;
    return h('div', { class: 'ph-status', 'data-key': 'status' },
      sessions.length ? h('span', { class: 'pill live' }, h('i'), `${sessions.length} open`) : null,
      p.needs ? h('span', { class: 'pill alarm' }, `${p.needs} waiting on you`) : null,
      h('span', {}, 'last activity ', ago(p.last_ts)),
      // share of the plan's week (view.ts), or dollars on an API key
      (() => { view.load(); const u = view.plan?.projects?.[p.id]; return view.mode() === 'plan' ? (u?.pct ? h('span', {}, '≈', pctOfWeek(u.pct), ' of week') : null) : p.cost14 ? h('span', {}, money(p.cost14), ' / 14 days') : null; })(),
      sync ? h('span', { class: s!.state === 'synced' ? '' : 'bad' }, sync) : null);
  }

  private alert(a: Alert) {
    return h('div', { class: 'ph-alert ' + a.kind, 'data-key': 'a:' + a.id },
      h('div', { class: 'ph-a-text' }, a.text, h('span', { class: 'ph-age' }, ago(a.ts))),
      h('button', { class: 'ph-x', 'aria-label': 'Dismiss', onclick: () => this.dismiss([a.id]) }, '×'));
  }

  // gone from the screen at once; the server catches up behind it (undone if it refuses)
  // (by id: "all" on the server would also take the coaching notes the phone never shows)
  private async dismiss(ids: number[]) {
    ids.forEach(id => this.gone.add(id));
    this.draw();
    try { const r = await api.dismiss(ids, this.pid); if (!r.ok) throw new Error(); }
    catch { ids.forEach(id => this.gone.delete(id)); }
    this.refresh();
  }

  private session(s: LiveSession) {
    const act = actLine(s);
    const fails = Object.entries(s.health?.checks || {}).filter(([, c]) => c && !c.ok).map(([k]) => k);
    // a tap opens the conversation, as everywhere else a session is listed
    const go = () => { location.hash = chatHash(this.pid, s.id); };
    return h('div', { class: 'ph-card link ' + s.state + (s.id === this.sid ? ' focus' : ''), 'data-key': 's:' + s.id, onclick: go },
      h('div', { class: 'ph-row' }, h('span', { class: 'state ' + s.state }, STATE[s.state]), h('span', { class: 'ph-age' }, dur(Date.now() - s.since))),
      h('div', { class: 'ph-title' }, s.where ? h('span', { class: 'where' }, s.where) : null, s.title || s.prompt?.slice(0, 80) || s.id.slice(0, 8)),
      s.needs?.msg ? h('div', { class: 'ph-needs' }, s.needs.msg) : act ? h('div', { class: 'ph-act' }, act) : null,
      fails.length || s.health?.loop || s.agents.length || s.health?.cost ? h('div', { class: 'ph-facts' },
        fails.length ? h('span', { class: 'bad' }, 'failing: ', fails.join(', ')) : null,
        s.health?.loop ? h('span', { class: 'bad' }, `going in circles on ${tail(s.health.loop.path, 1)}`) : null,
        s.agents.length ? h('span', {}, `${s.agents.length} agent${s.agents.length > 1 ? 's' : ''}`) : null,
        s.health?.cost ? h('span', {}, money(s.health.cost), ' this task') : null) : null);
  }

  private task(t: BoardTask) {
    const asks = t.open ?? t.asks.filter(a => a.answer == null).length;
    const line = t.state === 'needs-you' ? `${asks || 'A'} question${asks === 1 || !asks ? '' : 's'} in your to-do, tap to answer`
      : t.tldr || t.summary || t.error || '';
    return h('div', { class: 'ph-task ' + t.state + (t.sid ? ' link' : ''), 'data-key': 't:' + t.id, onclick: t.state === 'needs-you' ? () => { sessionStorage.setItem(TAB_KEY, 'todo'); location.hash = '#/'; } : t.sid ? () => { location.hash = chatHash(this.pid, t.sid!); } : null },
      h('div', { class: 'ph-row' }, h('span', { class: 'ph-tstate ' + t.state }, TASK[t.state] || t.state), h('span', { class: 'ph-age' }, ago(t.updated))),
      h('div', { class: 'ph-title' }, t.text.split('\n')[0].slice(0, 140)),
      t.state === 'routing' || t.state === 'running' ? h('div', { class: 'ph-act' }, thinking(t.id, 'Claude is working on it'))
        : line ? h('div', { class: 'ph-act' }, line) : null);
  }

  private lastDay() {
    const d = this.slow.digest;
    if (!d || (!d.tasks.length && !d.commits.length)) return null;
    return sect('Last 24 hours', 0,
      h('div', { class: 'ph-facts' }, h('span', {}, h('b', {}, d.tasks.length), ' tasks'), h('span', {}, h('b', {}, d.commits.length), ' commits'), d.cost ? h('span', {}, h('b', {}, money(d.cost)), ' API-equiv.') : null),
      d.commits.length ? h('div', { class: 'ph-list ph-lines' }, ...d.commits.slice(0, 8).map(c => h('div', { class: 'ph-line', 'data-key': 'c:' + c.h }, h('span', { class: 'ph-hash' }, c.h.slice(0, 7)), h('span', { class: 'ph-ltext' }, c.s), h('span', { class: 'ph-age' }, ago(c.ts))))) : null,
      d.tasks.length ? h('details', { class: 'ph-more', 'data-key': 'tasks24' }, h('summary', {}, `Prompts (${d.tasks.length})`),
        ...d.tasks.slice(0, 20).map(t => h('div', { class: 'ph-line' }, h('span', { class: 'ph-ltext' }, t.title || t.prompt.slice(0, 120)), h('span', { class: 'ph-age' }, ago(t.ts))))) : null);
  }

  private uncommitted() {
    const c = this.slow.changes;
    if (!c?.isGit || !c.files.length) return null;
    return sect('Uncommitted', c.files.length,
      h('details', { class: 'ph-more', 'data-key': 'changes' }, h('summary', {}, `${c.files.length} file${c.files.length > 1 ? 's' : ''} changed`),
        ...c.files.slice(0, 40).map(f => h('div', { class: 'ph-line' }, h('span', { class: 'ph-hash' }, f.st.trim()), h('span', { class: 'ph-ltext mono' }, f.p)))));
  }

  dispose() { this.tick.stop(); this.stopSlow(); this.off?.(); this.root.remove(); }
}
