// The project page on a phone: no city, no maps. A phone is for checking in and quick
// actions, so this is one scrolling list: what needs you, the open sessions, the board's
// tasks for this project, a task box, and what happened in the last day.
// main.ts picks it instead of CityView when isPhone() matches.
import './phone.css';
import { api, live, type LiveSession, type Alert, type BoardTask, type Project, type Digest, type Changes } from './api';
import { h, morph, heldBy, ago, dur, tail, money } from './util';

// phones in portrait, and phones on their side (short and touch-only); tablets keep the maps
export const PHONE_MQ = '(max-width: 760px), (pointer: coarse) and (max-height: 500px)';
export const isPhone = () => matchMedia(PHONE_MQ).matches;

const VERB: Record<string, string> = { write: 'Editing', read: 'Reading', search: 'Searching', touch: 'Touching', cmd: 'Running', remote: 'Calling', skill: 'Using skill', spawn: 'Spawning agent', ask: 'Asking you', other: 'Using' };
const STATE: Record<LiveSession['state'], string> = { 'needs-you': 'Needs you', working: 'Working', waiting: 'Your turn', idle: 'Idle', ended: 'Ended' };
const ORDER: LiveSession['state'][] = ['needs-you', 'working', 'waiting', 'idle'];
const TASK: Partial<Record<BoardTask['state'], string>> = { 'needs-you': 'Needs you', running: 'Running', queued: 'Queued', ready: 'Ready', paused: 'Paused', routing: 'Routing', targets: 'Pick projects', unrouted: 'No project', failed: 'Failed', stopped: 'Stopped', done: 'Done' };
const ACTIVE = new Set<BoardTask['state']>(['needs-you', 'running', 'queued', 'ready', 'paused', 'routing', 'targets', 'unrouted']);
const DAY = 24 * 3600e3;
const URGENT = new Set<Alert['kind']>(['collision', 'overlap', 'needs-you', 'loop', 'failing', 'red-stop']);

export class PhoneProject {
  root: HTMLDivElement;
  private body: HTMLDivElement;
  private text!: HTMLTextAreaElement;
  private addBtn!: HTMLButtonElement;
  private addMsg!: HTMLDivElement;
  private timer = 0;
  private soon = 0;
  private off: (() => void) | null = null;
  private open = new Set<string>();      // session cards opened to show their prompt
  private slow: { at: number; digest: Digest | null; changes: Changes | null } = { at: 0, digest: null, changes: null };
  private scrolled = false;
  private allAlerts = false;

  constructor(parent: HTMLElement, private pid: string, private sid: string | null) {
    this.root = h('div', { class: 'phone', role: 'main' });
    if (sid) this.open.add(sid);
    const back = h('button', { class: 'ph-back', 'aria-label': 'All projects', onclick: () => { location.hash = '#/'; } }, '←');
    this.body = h('div', { class: 'ph-body' });
    this.root.append(h('header', { class: 'ph-top' }, back, h('h1', { class: 'ph-name' }, tail(pid, 1))), this.taskBox(), this.body,
      h('p', { class: 'ph-foot' }, 'The city and domain maps are on the desktop.'));
    parent.appendChild(this.root);
    this.render();
    this.timer = window.setInterval(() => this.render(), 5000);
    live.subscribe(pid);
    this.off = live.on(() => { if (!this.soon) this.soon = window.setTimeout(() => { this.soon = 0; this.render(); }, 500); });
  }

  focusWhenReady(sid: string) { this.sid = sid; this.open.add(sid); this.scrolled = false; this.render(); }

  // the task box is built once, so typing survives every refresh
  private taskBox() {
    this.text = h('textarea', { class: 'ph-text', rows: 2, placeholder: 'A task for this project' }) as HTMLTextAreaElement;
    this.addBtn = h('button', { class: 'chip go', onclick: () => this.add() }, 'Add task') as HTMLButtonElement;
    this.addMsg = h('div', { class: 'ph-msg' }) as HTMLDivElement;
    return h('section', { class: 'ph-add' }, this.text, this.addBtn, this.addMsg);
  }

  private async add() {
    const text = this.text.value.trim(); if (!text) { this.text.focus(); return; }
    this.addBtn.disabled = true; this.addMsg.textContent = '';
    try {
      await api.addTask({ text, pid: this.pid, mode: 'full', autoRun: true, pause: false, model: null });
      this.text.value = ''; this.addMsg.textContent = 'Added. It runs on its own; questions land in your to-do.';
      this.render();
    } catch (e) { this.addMsg.textContent = (e as Error).message; }
    this.addBtn.disabled = false;
  }

  async render() {
    if (Date.now() - this.slow.at > 60e3) {
      this.slow.at = Date.now();
      Promise.all([api.digest(this.pid, Date.now() - DAY, Date.now()).catch(() => null), api.changes(this.pid).catch(() => null)])
        .then(([digest, changes]) => { this.slow = { at: this.slow.at, digest, changes }; this.render(); });
    }
    let res: [{ projects: Project[] }, { sessions: LiveSession[] }, { alerts: Alert[] }, { tasks: BoardTask[] }];
    try { res = await Promise.all([api.projects(), api.live(this.pid), api.alerts(this.pid), api.board()]); } catch { return; }
    if (heldBy(this.root, () => this.render())) return;
    const [ps, lv, al, bd] = res;
    const p = ps.projects.find(x => x.id === this.pid);
    const name = this.root.querySelector('.ph-name'); if (name && p) name.textContent = p.name;
    const sessions = lv.sessions.filter(s => s.state !== 'ended').sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || b.since - a.since);
    // only what asks for action; the coaching notes (cache expired, compacted, big context, cost) are desktop reading
    // and only recent ones: a collision from days ago is history, not something to act on
    const alerts = al.alerts.filter(a => !a.resolved && URGENT.has(a.kind)).sort((a, b) => b.ts - a.ts);
    const recent = alerts.filter(a => a.ts > Date.now() - DAY);
    const shown = this.allAlerts ? alerts : recent.slice(0, 5);
    const tasks = bd.tasks.filter(t => t.pid === this.pid);
    const active = tasks.filter(t => ACTIVE.has(t.state)).sort((a, b) => b.updated - a.updated);
    const done = tasks.filter(t => !ACTIVE.has(t.state) && t.updated > Date.now() - DAY).sort((a, b) => b.updated - a.updated).slice(0, 5);
    morph(this.body,
      p ? this.status(p, sessions) : null,
      alerts.length ? this.sect('Needs a look', shown.length,
        shown.length ? h('div', { class: 'ph-list' }, ...shown.map(a => this.alert(a))) : null,
        h('div', { class: 'ph-btns', 'data-key': 'alert-btns' },
          alerts.length > shown.length ? h('button', { class: 'chip ph-all', onclick: () => { this.allAlerts = true; this.render(); } },
            recent.length > shown.length ? `Show all ${alerts.length}` : `${alerts.length - shown.length} older`) : null,
          alerts.length > 1 ? h('button', { class: 'chip ph-all', onclick: () => this.dismiss(alerts.map(a => a.id)) }, 'Dismiss all') : null)) : null,
      this.sect('Open sessions', sessions.length, sessions.length ? h('div', { class: 'ph-list' }, ...sessions.map(s => this.session(s))) : h('p', { class: 'ph-none' }, 'Nothing running right now.')),
      active.length || done.length ? this.sect('Tasks', active.length, h('div', { class: 'ph-list' }, ...active.map(t => this.task(t)), ...done.map(t => this.task(t)))) : null,
      this.lastDay(),
      this.uncommitted());
    if (this.sid && !this.scrolled) {
      const card = this.body.querySelector(`[data-key="s:${CSS.escape(this.sid)}"]`);
      if (card) { card.scrollIntoView({ block: 'center' }); this.scrolled = true; }
    }
  }

  private status(p: Project, sessions: LiveSession[]) {
    const s = p.sync;
    const sync = s && (s.pull || s.push) ? s.state === 'synced' ? 'Git: up to date' : `Git: ${s.msg || s.state}` : null;
    return h('div', { class: 'ph-status', 'data-key': 'status' },
      sessions.length ? h('span', { class: 'pill live' }, h('i'), `${sessions.length} open`) : null,
      p.needs ? h('span', { class: 'pill alarm' }, `${p.needs} waiting on you`) : null,
      h('span', {}, 'last activity ', ago(p.last_ts)),
      p.cost14 ? h('span', {}, money(p.cost14), ' / 14 days') : null,
      sync ? h('span', { class: s!.state === 'synced' ? '' : 'bad' }, sync) : null);
  }

  private sect(title: string, n: number, ...kids: any[]) {
    return h('section', { class: 'ph-sect', 'data-key': 'sect:' + title }, h('h2', { class: 'ph-h' }, title, n ? h('span', {}, n) : null), ...kids);
  }

  private alert(a: Alert) {
    return h('div', { class: 'ph-alert ' + a.kind, 'data-key': 'a:' + a.id },
      h('div', { class: 'ph-a-text' }, a.text, h('span', { class: 'ph-age' }, ago(a.ts))),
      h('button', { class: 'ph-x', 'aria-label': 'Dismiss', onclick: () => this.dismiss([a.id]) }, '×'));
  }

  private async dismiss(ids: number[] | null) { try { await api.dismiss(ids, this.pid); } catch {} this.render(); }

  private session(s: LiveSession) {
    const act = s.action ? `${VERB[s.action.kind] || 'Using'} ${s.action.path ? tail(s.action.path, 2) : s.action.target || s.action.detail || s.action.tool}` : '';
    const opened = this.open.has(s.id);
    const fails = Object.entries(s.health?.checks || {}).filter(([, c]) => c && !c.ok).map(([k]) => k);
    const toggle = () => { if (opened) this.open.delete(s.id); else this.open.add(s.id); this.render(); };
    return h('div', { class: 'ph-card ' + s.state + (s.id === this.sid ? ' focus' : ''), 'data-key': 's:' + s.id, onclick: toggle },
      h('div', { class: 'ph-row' }, h('span', { class: 'state ' + s.state }, STATE[s.state]), h('span', { class: 'ph-age' }, dur(Date.now() - s.since))),
      h('div', { class: 'ph-title' }, s.where ? h('span', { class: 'where' }, s.where) : null, s.title || s.prompt?.slice(0, 80) || s.id.slice(0, 8)),
      s.needs?.msg ? h('div', { class: 'ph-needs' }, s.needs.msg) : act ? h('div', { class: 'ph-act' }, act) : null,
      fails.length || s.health?.loop || s.agents.length || s.health?.cost ? h('div', { class: 'ph-facts' },
        fails.length ? h('span', { class: 'bad' }, 'failing: ', fails.join(', ')) : null,
        s.health?.loop ? h('span', { class: 'bad' }, `going in circles on ${tail(s.health.loop.path, 1)}`) : null,
        s.agents.length ? h('span', {}, `${s.agents.length} agent${s.agents.length > 1 ? 's' : ''}`) : null,
        s.health?.cost ? h('span', {}, money(s.health.cost), ' this task') : null) : null,
      opened && s.prompt ? h('div', { class: 'ph-prompt' }, '“', s.prompt.slice(0, 600), s.prompt.length > 600 ? '…' : '', '”') : null);
  }

  private task(t: BoardTask) {
    const asks = t.asks.filter(a => a.answer == null).length;
    const line = t.state === 'needs-you' ? `${asks || 'A'} question${asks === 1 || !asks ? '' : 's'} in your to-do, tap to answer`
      : t.tldr || t.summary || t.error || '';
    return h('div', { class: 'ph-task ' + t.state, 'data-key': 't:' + t.id, onclick: t.state === 'needs-you' ? () => { location.hash = '#/'; } : null },
      h('div', { class: 'ph-row' }, h('span', { class: 'ph-tstate ' + t.state }, TASK[t.state] || t.state), h('span', { class: 'ph-age' }, ago(t.updated))),
      h('div', { class: 'ph-title' }, t.text.split('\n')[0].slice(0, 140)),
      line ? h('div', { class: 'ph-act' }, line) : null);
  }

  private lastDay() {
    const d = this.slow.digest;
    if (!d || (!d.tasks.length && !d.commits.length)) return null;
    return this.sect('Last 24 hours', 0,
      h('div', { class: 'ph-facts' }, h('span', {}, h('b', {}, d.tasks.length), ' tasks'), h('span', {}, h('b', {}, d.commits.length), ' commits'), d.cost ? h('span', {}, h('b', {}, money(d.cost)), ' API-equiv.') : null),
      d.commits.length ? h('div', { class: 'ph-list ph-lines' }, ...d.commits.slice(0, 8).map(c => h('div', { class: 'ph-line', 'data-key': 'c:' + c.h }, h('span', { class: 'ph-hash' }, c.h.slice(0, 7)), h('span', { class: 'ph-ltext' }, c.s), h('span', { class: 'ph-age' }, ago(c.ts))))) : null,
      d.tasks.length ? h('details', { class: 'ph-more', 'data-key': 'tasks24' }, h('summary', {}, `Prompts (${d.tasks.length})`),
        ...d.tasks.slice(0, 20).map(t => h('div', { class: 'ph-line' }, h('span', { class: 'ph-ltext' }, t.title || t.prompt.slice(0, 120)), h('span', { class: 'ph-age' }, ago(t.ts))))) : null);
  }

  private uncommitted() {
    const c = this.slow.changes;
    if (!c?.isGit || !c.files.length) return null;
    return this.sect('Uncommitted', c.files.length,
      h('details', { class: 'ph-more', 'data-key': 'changes' }, h('summary', {}, `${c.files.length} file${c.files.length > 1 ? 's' : ''} changed`),
        ...c.files.slice(0, 40).map(f => h('div', { class: 'ph-line' }, h('span', { class: 'ph-hash' }, f.st.trim()), h('span', { class: 'ph-ltext mono' }, f.p)))));
  }

  dispose() { clearInterval(this.timer); clearTimeout(this.soon); this.off?.(); this.root.remove(); }
}
