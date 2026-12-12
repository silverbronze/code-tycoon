import { api, live, type Project, type Weekly, type Setup, type SyncStatus } from './api';
import { h, put, morph, heldBy, ago, bytes, dur, money, every, keepPlace } from './util';
import { Pulse } from './pulse';
import { CoachPanel } from './coach';
import { BoardPanel } from './board';
import { SetupAuditPanel } from './setupaudit';
import { settings, settingsButton } from './settings';
import { view, cost, pctOfWeek, customizeButton } from './view';

// The open sessions of every project are behind "N sessions open" in the pulse strip (pulse.ts),
// so the overview no longer lists them a second time.
export class Overview {
  root: HTMLDivElement;
  private stopTick = () => {}; // every(): rests while the page is hidden
  private soon = 0;
  private off: (() => void) | null = null;
  private offView: (() => void) | null = null;
  private showAll = false;
  private foldersOpen = false;
  private confirmUntrack: string | null = null;
  private opening = new Set<string>();
  private pulse = new Pulse('big');
  private coach = new CoachPanel();
  private board = new BoardPanel();
  private setupAudit = new SetupAuditPanel();
  private setup: Setup | null = null;
  private setupBusy = false;
  private setupError = '';

  constructor(parent: HTMLElement) {
    this.root = h('div', { class: 'overview', role: 'main' });
    parent.appendChild(this.root);
    this.render();
    api.setup().then(s => { this.setup = s; this.render(); }).catch(() => {});
    this.stopTick = every(5000, () => this.render());
    live.subscribe(null, true); // no map events on the overview
    // live messages come in bursts while sessions work: one rebuild per burst
    this.off = live.on(m => { if ((m.type === 'session' || m.type === 'indexed' || m.type === 'sync') && !this.soon) this.soon = window.setTimeout(() => { this.soon = 0; this.render(); }, 400); });
    settings.onSetupChange.push(this.onSetup);
    view.load();
    this.offView = view.on(() => this.render());
  }

  // a switch flipped in Settings: the setup box follows at once
  private onSetup = (s: Setup) => { this.setup = s; this.render(); };

  async render() {
    let res;
    try { res = await api.projects(this.showAll); } catch { return; }
    if (heldBy(this.root, () => this.render())) return; // a click in progress
    view.setPlan(res.plan);
    const sec = view.prefs.sections;
    const ps = res.projects as (Project & { spark: number[] | null })[];
    const tracked = ps.filter(p => p.tracked);
    // untracked: real projects (projectkind.mjs) apart from folders some session merely ran in
    const other = ps.filter(p => !p.tracked && p.kind !== 'folder'), folders = ps.filter(p => !p.tracked && p.kind === 'folder');
    const others = sec.projects && other.length ? [
      h('h2', { class: 'ov-h', 'data-key': 'others-h' }, 'Other projects with Claude Code history'),
      h('div', { class: 'grid small' }, ...other.map(p => this.card(p))),
    ] : [];
    const folderBox = sec.folders && (folders.length || this.showAll) ? h('section', { class: 'ov-folders', 'data-key': 'folders' },
      h('div', { class: 'ov-h2row' },
        h('button', { class: 'ov-fold', 'aria-expanded': String(this.foldersOpen), onclick: () => { this.foldersOpen = !this.foldersOpen; this.render(); } },
          h('i', {}, this.foldersOpen ? '▾' : '▸'), `Other folders (${folders.length})`,
          h('span', {}, 'Sessions ran here, but they don’t look like projects: scripted runs, folders inside a project, your home folder…')),
        this.foldersOpen ? h('label', { class: 'showall' }, h('input', { type: 'checkbox', checked: this.showAll, onchange: (e: Event) => { this.showAll = (e.target as HTMLInputElement).checked; this.render(); } }), 'include temp folders') : null),
      this.foldersOpen ? h('div', { class: 'grid small' }, ...folders.map(p => this.card(p))) : null) : null;
    // The panels with their own state (pulse, board, setup audit, coaching) are built once and
    // never leave the page: taking one out and putting it back closed an open dropdown (the
    // board's model picker) and dropped the caret. Only the slots between them are rebuilt.
    if (!this.slots) {
      const slot = () => h('div', { class: 'ov-slot' });
      this.slots = { hero: slot(), setup: slot(), projects: slot() };
      // Tasks for any project, and the to-do of what their sessions need from you; then the
      // projects, tracked and untracked together, so the ones still to open are on screen
      // without scrolling past backup and coaching.
      put(this.root, this.slots.hero, this.pulse.el, this.slots.setup, this.board.el,
        this.slots.projects, this.setupAudit.el, this.coach.el);
    }
    // morph(): unchanged cards and rows stay the same elements (util.ts), so a refresh
    // doesn't reset hover, focus or an open menu. keepPlace(): what is on screen stays where it
    // was (putting back the raw scrollTop undid the browser's own anchoring every 5 s, and the
    // box being typed in jumped whenever something above it changed height)
    const s = this.slots;
    keepPlace(this.root, () => {
      morph(s.hero, h('div', { class: 'ov-hero', 'data-key': 'hero' },
        h('div', { class: 'brand' }, h('div', {}, h('h1', {}, h('img', { src: '/logo-light.svg', alt: 'Code Tycoon' })), h('p', {}, 'Your projects as living cities. Every Claude Code session is a light moving through them.'))),
        // the account and every switch live in Settings (settings.ts)
        h('div', { class: 'ov-switches' }, customizeButton(), settingsButton(true))));
      morph(s.setup, this.setupBanner());
      morph(s.projects, sec.projects && tracked.length ? [h('h2', { class: 'ov-h', 'data-key': 'tracked-h' }, 'Tracked'), h('div', { class: 'grid' }, ...tracked.map(p => this.card(p)))] : null, others, folderBox);
      // panels with their own state stay in the page; hidden ones are only not displayed
      this.board.el.style.display = sec.board ? '' : 'none';
      this.setupAudit.el.style.display = sec.backup ? '' : 'none';
      this.coach.el.style.display = sec.coach && tracked.length ? '' : 'none';
    });
  }
  private slots: Record<'hero' | 'setup' | 'projects', HTMLElement> | null = null;

  private async changeSetup(change: Partial<Record<'hooks' | 'autostart', boolean>>) {
    this.setupBusy = true; this.setupError = ''; this.render();
    try { this.setup = await api.setSetup(change); } catch (e) { this.setupError = (e as Error).message; }
    this.setupBusy = false; this.render();
  }

  // First run: both switches in one place, until they are on or put off for later.
  private setupBanner() {
    const s = this.setup;
    let later = false;
    try { later = localStorage.getItem('vz-setup-later') === '1'; } catch {}
    if (!s || (s.hooks && s.autostart !== false) || (later && !this.setupError)) return null;
    const missing = { hooks: !s.hooks, autostart: s.autostart === false };
    return h('section', { class: 'setup' },
      h('div', { class: 'setup-text' },
        h('b', {}, 'Finish setting up'),
        h('ul', {},
          missing.hooks ? h('li', {}, h('em', {}, 'Live updates'), ': see each session read, write and run commands the moment it happens.') : null,
          missing.autostart ? h('li', {}, h('em', {}, 'Start at login'), ': keep Code Tycoon running in the background, so this page is always ready.') : null),
        this.setupError ? h('p', { class: 'setup-err' }, 'Could not finish: ', this.setupError) : null),
      h('div', { class: 'setup-acts' },
        h('button', { class: 'chip go', disabled: this.setupBusy, onclick: () => this.changeSetup({ ...(missing.hooks ? { hooks: true } : {}), ...(missing.autostart ? { autostart: true } : {}) }) },
          this.setupBusy ? 'Setting up…' : 'Turn on'),
        h('button', { class: 'chip', onclick: () => { try { localStorage.setItem('vz-setup-later', '1'); } catch {} this.setupError = ''; this.render(); } }, 'Not now')));
  }

  private card(p: Project & { spark: number[] | null }) {
    const go = () => { location.hash = '#/p/' + encodeURIComponent(p.id); };
    const indexing = p.indexing;
    const confirming = this.confirmUntrack === p.id;
    const show = view.prefs.card;
    // Untracked: the whole card is the "Track & open" button.
    const trackOpen = async (e: Event) => {
      e.stopPropagation();
      if (indexing || this.opening.has(p.id)) return;
      this.opening.add(p.id);
      const card = (e.currentTarget as HTMLElement).closest('.pcard');
      const chip = card?.querySelector('.chip');
      if (chip) chip.textContent = 'Indexing…';
      try { await api.track(p.id); go(); } finally { this.opening.delete(p.id); }
    };
    return h('div', { class: 'pcard' + (p.tracked ? ' tracked' : ' openable') + (p.open ? ' live' : ''), 'data-key': 'p:' + p.id, onclick: p.tracked ? go : trackOpen,
      title: p.tracked ? null : 'Track & open' },
      h('div', { class: 'row' },
        h('h3', {}, p.name),
        p.open ? h('span', { class: 'pill live' }, h('i'), `${p.open} open`) : null,
        p.needs ? h('span', { class: 'pill alarm' }, `${p.needs} waiting on you`) : null,
        p.tracked ? h('button', { class: 'untrack' + (confirming ? ' confirm' : ''), title: 'Stop tracking (history stays in the database)',
          onclick: async (e: Event) => {
            e.stopPropagation();
            if (!confirming) { this.confirmUntrack = p.id; this.render(); setTimeout(() => { if (this.confirmUntrack === p.id) { this.confirmUntrack = null; this.render(); } }, 4000); return; }
            this.confirmUntrack = null; await api.untrack(p.id); this.render();
          } }, confirming ? 'Untrack?' : '×') : null),
      show.path ? h('div', { class: 'path' }, p.root) : null,
      p.tracked ? h('div', { class: 'nums' },
        h('span', {}, 'active ', ago(p.last_ts)),
        show.usage ? this.usageCell(p) : null,
        show.cost && view.mode() === 'plan' && p.cost14 ? h('span', { title: 'Last 14 days at API list prices. A subscription is not billed per token.' }, h('b', {}, money(p.cost14)), ' API-equiv.') : null,
        !show.sync && p.sync && (p.sync.pull || p.sync.push) && !badSync(p.sync) ? h('span', { class: 'ps-ok', title: p.sync.upstream ? `Git sync on: kept level with ${p.sync.upstream}` : 'Git sync on' }, '✓ synced') : null) :
        h('div', { class: 'nums' },
          p.kind === 'folder' && p.why ? h('span', { class: 'why' }, p.why) : null,
          h('span', {}, bytes(p.bytes), ' of transcripts'),
          show.usage ? this.usageCell(p) : null),
      p.tracked && show.counts ? h('div', { class: 'nums' },
        h('span', { title: 'Claude Code conversations started in this folder' }, h('b', {}, p.sessions), ' conversations'),
        h('span', { title: 'Prompts you typed in them (scripted runs not counted)' }, h('b', {}, p.prompts), ' prompts')) : null,
      show.spark && p.spark ? spark(p.spark) : null,
      p.tracked && show.quality ? this.weekRow(p.id) : null,
      // git sync: the whole row when asked for, or when something is wrong
      p.tracked && p.sync && (show.sync || badSync(p.sync)) ? this.syncRow(p.id, p.sync) : null,
      !p.tracked ? h('button', { class: 'chip', disabled: !!indexing, onclick: trackOpen }, indexing ? `Indexing ${indexing.done}/${indexing.total}` : 'Track & open') : null);
  }

  // This week's share of the plan's weekly limit (planshare.mjs), or dollars on an API key.
  private usageCell(p: Project) {
    // the plan's numbers are still on their way (just after a restart): no dollars in the meantime
    if ((!view.plan || view.plan.mode === 'unknown') && view.prefs.usage !== 'api') return null;
    if (view.mode() === 'plan') {
      const u = view.plan?.projects?.[p.id];
      if (!u?.pct) return p.tracked ? h('span', { title: 'No Claude Code calls on your plan’s login this week' }, h('b', {}, '0%'), ' of week') : null;
      return h('span', { title: `About ${pctOfWeek(u.pct)} of your weekly plan limit went to this project this week (${money(u.cost)} at API prices). Estimated: the limit is one number for the account, shared out by what each project’s calls would cost.` },
        h('b', {}, '≈' + pctOfWeek(u.pct)), ' of week');
    }
    return p.cost14 ? h('span', { title: 'Last 14 days at API list prices' }, h('b', {}, money(p.cost14)), ' in 14 days') : null;
  }

  // Git sync (server/gitsync.mjs): one switch for pull + push, then what it last did or why it waits.
  private syncBusy = new Set<string>();
  private syncErr = new Map<string, string>();
  private syncRow(pid: string, s: SyncStatus) {
    const on = s.pull || s.push, busy = this.syncBusy.has(pid) || s.running;
    const act = (fn: () => Promise<unknown>) => async (e: Event) => {
      e.stopPropagation();
      this.syncBusy.add(pid); this.syncErr.delete(pid); this.render();
      try { await fn(); } catch (err) { this.syncErr.set(pid, (err as Error).message); }
      this.syncBusy.delete(pid); this.render();
    };
    const sw = h('button', { class: 'ov-switch mini' + (on ? ' on' : ''), role: 'switch', 'aria-checked': String(on), disabled: this.syncBusy.has(pid),
      title: on ? 'Stop syncing this project with its git remote' : 'Keep this folder level with its git remote: pull new commits (fast-forward only, never over your uncommitted work) and push yours. Turn it on for the same project on every machine you work on.',
      onclick: act(() => api.setSync(pid, { pull: !on, push: !on })) }, h('i', {}), 'Git sync');
    if (!on) return h('div', { class: 'psync' }, sw);
    const n = (k: number) => `${k} commit${k === 1 ? '' : 's'}`;
    const last = s.last ? ` · ${s.last.kind} ${s.last.n ? n(s.last.n) + ' ' : ''}${ago(s.last.at)}` : '';
    const text = busy ? 'Syncing…'
      : s.state === 'synced' ? `Up to date with ${s.upstream}${last}`
      : s.state === 'waiting' ? `${n(s.behind || 0)} to pull; waiting: ${s.msg}`
      : s.state === 'unknown' ? 'Not checked yet'
      : s.msg || s.state;
    const bad = badSync(s);
    return h('div', { class: 'psync' + (bad ? ' bad' : ''), onclick: (e: Event) => e.stopPropagation() },
      sw,
      h('span', { class: 'ps-acts' },
        s.state === 'diverged' ? h('button', { class: 'chip', disabled: busy, title: 'Replay your local commits on top of the remote ones (only on a clean folder; undone if there are conflicts)',
          onclick: act(() => api.syncNow(pid, 'rebase')) }, 'Rebase') : null,
        h('button', { class: 'chip', disabled: busy, onclick: act(() => api.syncNow(pid, 'now')) }, 'Sync now')),
      // its own line: the reason is the point, it must not be cut off
      h('span', { class: 'ps-text', title: text }, this.syncErr.get(pid) || text));
  }

  // This week against last on four numbers: cost per landed task, share landed,
  // rework, and how long finished turns waited for you. Fetched every 5 minutes.
  private weeks = new Map<string, { at: number; d: Weekly | null }>();
  private weekRow(pid: string) {
    const hit = this.weeks.get(pid);
    if (!hit || Date.now() - hit.at > 5 * 60e3) {
      this.weeks.set(pid, { at: Date.now(), d: hit?.d ?? null });
      api.weekly(pid).then(d => { this.weeks.set(pid, { at: Date.now(), d }); this.render(); }).catch(() => {});
    }
    const d = hit?.d; if (!d) return null;
    const w = d.week, p = d.prev;
    const land = (s: Weekly['week']) => s.writing ? s.landed / s.writing : null;
    const cell = (k: string, v: string, a: number | null, b: number | null, good: 'up' | 'down', tip: string) => {
      const move = a != null && b != null && b !== 0 && Math.abs(a - b) / Math.abs(b) >= 0.05 ? (a > b) === (good === 'up') ? 'good' : 'bad' : '';
      return h('span', { class: 'wk ' + move, title: tip }, h('b', {}, v), move ? (a! > b! ? ' ▲' : ' ▼') : '', h('i', {}, k));
    };
    const pct = (x: number | null) => x == null ? '–' : `${Math.round(x * 100)}%`;
    return h('div', { class: 'weekrow', title: 'This week; an arrow shows a move of 5% or more from last week (green: better)' },
      cell(view.mode() === 'plan' ? 'per landed task' : '$ / landed', w.perLanded == null ? '–' : cost(w.perLanded), w.perLanded, p.perLanded, 'down',
        view.mode() === 'plan' ? 'Share of your weekly limit per task that reached a commit. Lower is better.' : 'API-equivalent cost per task that reached a commit. Lower is better.'),
      cell('landed', pct(land(w)), land(w), land(p), 'up', w.writing ? `${w.landed} of ${w.writing} tasks that changed files reached a commit. Higher is better.` : 'Not a git repository, or nothing written this week'),
      cell('rework', pct(w.rework), w.rework, p.rework, 'down', 'Share of edits another task rewrote within 3 days. Lower is better: work that sticks.'),
      cell('wait', w.waitMedian ? dur(w.waitMedian) : '–', w.waitMedian, p.waitMedian, 'down', 'Median time a finished reply waited for your next prompt. Shorter means sessions spend less time idle.'));
  }

  dispose() { this.stopTick(); settings.onSetupChange = settings.onSetupChange.filter(f => f !== this.onSetup); this.off?.(); this.offView?.(); this.pulse.dispose(); this.coach.dispose(); this.board.dispose(); this.setupAudit.dispose(); this.root.remove(); }
}

const badSync = (s: SyncStatus) => ['diverged', 'error', 'no-repo', 'no-upstream', 'detached'].includes(s.state);

function spark(v: number[]) {
  const max = Math.max(1, ...v), W = 140, H = 28;
  const pts = v.map((n, i) => `${(i / (v.length - 1)) * W},${H - (n / max) * (H - 3) - 1}`).join(' ');
  const el = h('div', { class: 'spark', title: 'tasks per day, last 14 days' });
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><polyline points="0,${H} ${pts} ${W},${H}" fill="rgba(0,0,0,0.06)" stroke="none"/><polyline points="${pts}" fill="none" stroke="#111111" stroke-width="1.5"/></svg>`;
  return el;
}
