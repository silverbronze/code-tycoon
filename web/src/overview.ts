import { api, live, type Project, type Weekly, type SyncStatus, type OpenSession, type Trends } from './api';
import { arrow, h, put, morph, heldBy, ago, bytes, dur, money, every, keepPlace, skeleton } from './util';
import { Pulse } from './pulse';
import { CoachPanel } from './coach';
import { SetupAuditPanel } from './setupaudit';
import { settingsButton } from './settings';
import { view, cost, pctOfWeek, customizeButton, unitNote } from './view';
import { TABS, tabOf, type Tab } from './analytics';
import { cityHash } from './routes';
import { AskBox } from './askbox';
import { showEl } from './motion';
import { Place, forgetPlace } from './place';
import { barsSvg, dayTicks, tickPos, shares, compact, mins } from './charts';

// Analytics (#/analytics/<tab>): every number and every project, so the home page can stay as
// plain as the phone's (the task box, what needs you, what runs: phone.ts PhoneHome). One tab
// shows at a time; the panels with their own state (pulse, coaching, backup) are built once and
// only hidden, so an open menu or a picked range survives a tab switch.
const STATE: Record<OpenSession['state'], string> = { 'needs-you': 'Needs you', working: 'Working', waiting: 'Your turn', idle: 'Idle', ended: 'Ended' };
const STATE_ORDER: OpenSession['state'][] = ['needs-you', 'working', 'waiting', 'idle', 'ended'];

export class Overview {
  root: HTMLDivElement;
  private stopTick = () => {}; // every(): rests while the page is hidden
  private soon = 0;
  private off: (() => void) | null = null;
  private offView: (() => void) | null = null;
  private showAll = false;
  private foldersOpen = false;
  private confirmUntrack: string | null = null;
  private renaming: string | null = null; // the project card whose name is being edited
  private opening = new Set<string>();
  private pulse = new Pulse('big', false);
  private coach = new CoachPanel(true);
  private setupAudit = new SetupAuditPanel();
  private ask = new AskBox();
  private tab: Tab;
  private place: Place;

  constructor(parent: HTMLElement, tab?: string | null) {
    this.tab = tabOf(tab);
    this.root = h('div', { class: 'overview analytics', role: 'main' });
    parent.appendChild(this.root);
    // back from a city, or after a reload: the same tab where it was read
    this.place = this.kept();
    this.ask.board.keep(this.place.was?.s?.ask);
    this.render();
    this.stopTick = every(5000, () => this.render());
    live.subscribe(null, true); // no map events here
    // live messages come in bursts while sessions work: one rebuild per burst
    this.off = live.on(m => { if ((m.type === 'session' || m.type === 'indexed' || m.type === 'sync') && !this.soon) this.soon = window.setTimeout(() => { this.soon = 0; this.render(); }, 400); });
    view.load();
    this.offView = view.on(() => this.draw());
  }

  private kept() { return new Place('analytics:' + this.tab, this.root, { state: () => ({ ask: this.ask.board.kept() }) }); }

  // main.ts: #/analytics/<tab> changed while this page is open
  showTab(tab: string | null) {
    const t = tabOf(tab);
    if (t === this.tab) return;
    this.place.dispose(); forgetPlace('analytics:' + t);
    this.tab = t; this.root.scrollTop = 0; this.place = this.kept(); this.draw();
  }

  // fetch, then draw; a tab switch or a week's numbers arriving only draw again from what is here
  // (the full project list can take a while on a busy machine)
  private data: { ps: (Project & { spark: number[] | null })[]; sessions: OpenSession[] } | null = null;
  async render() {
    let res;
    try { res = await api.projects(this.showAll); } catch { return; }
    view.setPlan(res.plan);
    this.data = { ps: res.projects as (Project & { spark: number[] | null })[], sessions: res.sessions || [] };
    this.draw();
  }

  private draw() {
    if (!this.data) return;
    if (heldBy(this.root, () => this.draw())) return; // a click in progress
    if (this.renaming && document.activeElement?.classList.contains('pc-name')) return; // a name being typed
    const { ps, sessions } = this.data;
    if (!this.slots) {
      const slot = () => h('div', { class: 'ov-slot' });
      this.slots = { head: slot(), usage: slot(), sessions: slot(), llm: slot(), projects: slot() };
      put(this.root, h('span', { class: 'vc-slot' }), this.slots.head, this.ask.el, this.pulse.el, this.slots.usage, this.slots.sessions, this.slots.llm, this.coach.el, this.slots.projects, this.setupAudit.el);
      dispatchEvent(new Event('vz-view')); // the mic's slot is here only now: until it docked it lay over the page (voice.ts)
      // the header goes in before keepPlace: filled inside it, it pushed what was on screen down
      // and the page opened scrolled past the header (and its Home button)
      morph(this.slots.head, this.head());
    }
    // morph(): unchanged cards and rows stay the same elements (util.ts), so a refresh doesn't
    // reset hover, focus or an open menu; keepPlace(): what is on screen stays where it was
    const s = this.slots, tab = this.tab;
    keepPlace(this.root, () => {
      morph(s.head, this.head());
      // only the open tab is built: the Sessions tab fetches each project's week, the others needn't
      if (tab === 'usage' || tab === 'sessions' || tab === 'llm') this.loadTrends();
      morph(s.usage, tab === 'usage' ? [this.usageTrends(), this.usage(ps)] : null);
      morph(s.sessions, tab === 'sessions' ? [this.sessions(ps, sessions), this.sessionTrends()] : null);
      morph(s.llm, tab === 'llm' ? this.llmTrends() : null);
      morph(s.projects, tab === 'projects' ? this.projects(ps) : null);
      showEl(this.pulse.el, tab === 'usage');
      showEl(this.coach.el, tab === 'llm');
      showEl(this.setupAudit.el, tab === 'backup');
    });
    this.place.back();
  }
  private slots: Record<'head' | 'usage' | 'sessions' | 'llm' | 'projects', HTMLElement> | null = null;

  private head() {
    const about = TABS.find(t => t[0] === this.tab)![2];
    return h('div', { class: 'an-head', 'data-key': 'an-head' },
      h('div', { class: 'an-top' },
        h('a', { class: 'chip an-home', href: '#/', title: 'Back to the main page: the task box and what runs' }, '← Home'),
        h('h1', { class: 'an-title' }, 'Analytics'),
        h('span', { class: 'an-grow' }),
        h('div', { class: 'ov-switches' }, customizeButton(), settingsButton(true))),
      h('nav', { class: 'an-tabs', role: 'tablist' },
        ...TABS.map(([id, label, tip]) => h('a', { class: 'an-tab' + (id === this.tab ? ' on' : ''), role: 'tab', 'aria-selected': String(id === this.tab),
          href: '#/analytics/' + id, title: tip, 'data-key': 'tab:' + id }, label))),
      h('p', { class: 'an-about' }, about));
  }

  // ---------------------------------------------------------------- Usage
  // Below the pulse meters: where this week's usage went, project by project.
  private usage(ps: (Project & { spark: number[] | null })[]) {
    const plan = view.mode() === 'plan';
    const share = (p: Project) => plan ? view.plan?.projects?.[p.id]?.pct || 0 : p.cost14 || 0;
    const rows = ps.filter(p => p.tracked || share(p) > 0).sort((a, b) => share(b) - share(a) || (b.last_ts || 0) - (a.last_ts || 0));
    if (!rows.length) return h('p', { class: 'an-none', 'data-key': 'u-none' }, 'No usage yet.');
    const top = Math.max(1e-9, ...rows.map(share));
    const total = rows.reduce((n, p) => n + share(p), 0);
    return [
      h('h2', { class: 'ov-h', 'data-key': 'u-h' }, plan ? 'This week, by project' : 'Last 14 days, by project',
        h('span', { class: 'an-sum' }, plan ? `≈${pctOfWeek(total)} of the week` : money(total))),
      h('div', { class: 'an-table', 'data-key': 'u-table' },
        h('div', { class: 'an-tr an-th' }, h('span', {}, 'Project'), h('span', {}, plan ? 'Share of week' : 'API dollars'), h('span', { title: 'Prompts per day over the last 14 days' }, 'Prompts / day'), h('span', {}, 'Conversations'), h('span', {}, 'Prompts')),
        ...rows.map(p => h('a', { class: 'an-tr', href: cityHash(p.id), 'data-key': 'u:' + p.id, title: 'Open its city' },
          h('span', { class: 'an-name' }, p.name),
          h('span', { class: 'an-barcell' }, h('i', { class: 'an-bar', style: `width:${Math.round(share(p) / top * 100)}%` }),
            h('b', {}, plan ? (share(p) ? '≈' + pctOfWeek(share(p)) : '0%') : money(share(p)))),
          h('span', {}, p.spark ? spark(p.spark) : '–'),
          h('span', { class: 'num' }, p.tracked ? String(p.sessions) : '–'),
          h('span', { class: 'num' }, p.tracked ? String(p.prompts) : '–')))),
      h('p', { class: 'an-note', 'data-key': 'u-note' }, unitNote()),
    ];
  }

  // ---------------------------------------------------------------- Sessions
  private sessions(ps: Project[], open: OpenSession[]) {
    const by = new Map<string, number>();
    for (const s of open) by.set(s.state, (by.get(s.state) || 0) + 1);
    const list = [...open].sort((a, b) => STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state) || b.since - a.since);
    const tracked = ps.filter(p => p.tracked);
    return [
      h('div', { class: 'an-stats', 'data-key': 's-stats' },
        stat(String(open.length), 'open sessions'),
        ...STATE_ORDER.filter(k => by.get(k)).map(k => stat(String(by.get(k)), STATE[k].toLowerCase(), k === 'needs-you' ? 'alarm' : ''))),
      h('h2', { class: 'ov-h', 'data-key': 's-open-h' }, 'Open now'),
      list.length ? h('div', { class: 'an-table an-sess', 'data-key': 's-open' },
        h('div', { class: 'an-tr an-th' }, h('span', {}, 'State'), h('span', {}, 'Project'), h('span', {}, 'Session'), h('span', {}, 'Since')),
        ...list.map(s => {
          const href = s.tracked !== false && s.pid ? '#/p/' + encodeURIComponent(s.pid) + '/chat/' + encodeURIComponent(s.id) : null;
          return h('a', { class: 'an-tr', href, 'data-key': 'os:' + s.id, title: href ? 'Open the conversation' : null },
            h('span', {}, h('span', { class: 'an-state ' + s.state }, STATE[s.state])),
            h('span', { class: 'an-name' }, s.project || '—'),
            h('span', { class: 'an-ttl' }, s.title || s.prompt?.slice(0, 120) || s.id.slice(0, 8)),
            h('span', { class: 'num' }, ago(s.since)));
        })) : h('p', { class: 'an-none', 'data-key': 's-none' }, 'No session is open.'),
      tracked.length ? h('h2', { class: 'ov-h', 'data-key': 's-week-h' }, 'This week vs last, by project') : null,
      tracked.length ? h('div', { class: 'an-weeks', 'data-key': 's-weeks' },
        ...tracked.map(p => h('div', { class: 'an-week', 'data-key': 'w:' + p.id }, h('span', { class: 'an-name' }, p.name), this.weekRow(p.id) || h('span', { class: 'an-dim' }, '…')))) : null,
    ];
  }

  // ---------------------------------------------------------------- trends (server/trends.mjs)
  // One fetch serves the Usage, Sessions and LLM workings tabs; kept 5 minutes, or until the range changes.
  private trend: Trends | null = null;
  private trendDays = 30;
  private trendAt = 0;
  private trendBusy = false;
  private trendTried = { days: 0, at: 0 };
  private loadTrends(force = false) {
    if (this.trendBusy) return;
    if (!force && this.trend && this.trend.days === this.trendDays && Date.now() - this.trendAt < 5 * 60e3) return;
    // a failed fetch is tried again after 30 s, not on every redraw
    if (!force && this.trendTried.days === this.trendDays && Date.now() - this.trendTried.at < 30e3) return;
    this.trendTried = { days: this.trendDays, at: Date.now() };
    this.trendBusy = true;
    api.trends(this.trendDays).then(t => { this.trend = t; this.trendAt = Date.now(); })
      .catch(() => {}).finally(() => { this.trendBusy = false; this.draw(); });
  }
  private range(key: string) {
    return h('span', { class: 'an-range', 'data-key': 'range:' + key + ':' + this.trendDays },
      ...[7, 30, 90].map(d => h('button', { class: d === this.trendDays ? 'on' : '', 'aria-pressed': String(d === this.trendDays),
        onclick: () => { if (d === this.trendDays) return; this.trendDays = d; this.loadTrends(true); this.draw(); } }, `${d} days`)));
  }
  // the trend sections stay as a skeleton until the numbers are here (or for the range just picked)
  private trendOr(key: string, build: (t: Trends) => any) {
    const t = this.trend;
    if (!t) return h('div', { class: 'an-sec', 'data-key': key + ':wait' }, skeleton(4, 'Loading the charts'));
    return build(t);
  }
  private chart(key: string, svg: string, ticks?: (string | null)[]) {
    const plot = h('div', { class: 'an-plot' }); plot.innerHTML = svg;
    return h('div', { class: 'an-chart', 'data-key': key + ':' + svg.length }, plot,
      ticks ? h('div', { class: 'an-ticks' }, ...tickPos(ticks).map(t => h('span', { style: `left:${t.left.toFixed(2)}%` }, t.text))) : null);
  }

  // Usage: every day of the range, and which models it went to
  private usageTrends() {
    return this.trendOr('ut', t => {
      const busiest = t.daily.reduce((a, d) => d.cost > a.cost ? d : a, t.daily[0]);
      const active = t.daily.filter(d => d.calls > 0).length;
      const topModel = Math.max(1e-9, ...t.models.map(m => m.cost));
      return h('section', { class: 'an-sec', 'data-key': 'ut' },
        h('div', { class: 'an-sech' }, h('h2', { class: 'ov-h' }, 'Every day'), this.range('u')),
        h('div', { class: 'an-stats' },
          stat(cost(t.total.cost), `in ${t.days} days`),
          stat(active ? cost(t.total.cost / active) : '–', 'per active day'),
          stat(String(active), `active days of ${t.days}`),
          busiest && busiest.cost > 0 ? stat(cost(busiest.cost), 'busiest day, ' + niceDay(busiest.day)) : null),
        this.chart('u-daily', barsSvg({ values: t.daily.map(d => d.cost), labels: t.daily.map(d => niceDay(d.day)),
          tip: (v, i) => `${cost(v)} · ${t.daily[i].calls} calls · ${t.daily[i].prompts} prompts · ${t.daily[i].sessions} sessions` }), dayTicks(t.daily.map(d => d.day))),
        t.models.length ? h('h2', { class: 'ov-h' }, 'By model') : null,
        t.models.length ? h('div', { class: 'an-table an-models' },
          h('div', { class: 'an-tr an-th' }, h('span', {}, 'Model'), h('span', {}, 'Share'), h('span', {}, 'Calls'), h('span', {}, 'Output tokens')),
          ...t.models.map(m => h('div', { class: 'an-tr', 'data-key': 'm:' + m.model },
            h('span', { class: 'an-name' }, m.model),
            h('span', { class: 'an-barcell' }, h('i', { class: 'an-bar', style: `width:${Math.round(m.cost / topModel * 100)}%` }), h('b', {}, cost(m.cost))),
            h('span', { class: 'num' }, compact(m.calls)),
            h('span', { class: 'num' }, compact(m.tout))))) : null);
    });
  }

  // Sessions: how long and how costly they are, when you work, and the priciest ones
  private sessionTrends() {
    return this.trendOr('st', t => {
      const s = t.sessions;
      const WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
      return h('section', { class: 'an-sec', 'data-key': 'st' },
        h('div', { class: 'an-sech' }, h('h2', { class: 'ov-h' }, `Sessions in ${t.days} days`), this.range('s')),
        h('div', { class: 'an-stats' },
          stat(String(s.n), 'sessions with work'),
          stat(mins(s.medianMins), 'typical active time', '', `Median time spent working (model calls less than 15 minutes apart). 1 in 10 runs longer than ${mins(s.p90Mins)}.`),
          stat(s.medianCost == null ? '–' : cost(s.medianCost), 'typical session', '', s.p90Cost == null ? '' : `Median cost. 1 in 10 costs more than ${cost(s.p90Cost)}.`),
          stat(s.promptsPer == null ? '–' : String(s.promptsPer), 'prompts per session')),
        h('div', { class: 'an-two' },
          h('div', {}, h('h3', { class: 'an-h3' }, 'How long they run'),
            this.chart('s-len', barsSvg({ values: s.buckets.map(b => b.n), labels: s.buckets.map(b => b.label), w: 360, h: 130, tip: v => `${v} sessions` }), s.buckets.map(b => b.label))),
          h('div', {}, h('h3', { class: 'an-h3' }, 'When you prompt'),
            this.chart('s-hours', barsSvg({ values: t.hours, labels: t.hours.map((_, i) => `${i}:00–${i + 1}:00`), w: 360, h: 130, tip: v => `${v} prompts` }), t.hours.map((_, i) => i % 6 === 0 ? `${i}:00` : null)),
            this.chart('s-wd', barsSvg({ values: t.weekdays, labels: WD, w: 360, h: 90, tip: v => `${v} prompts` }), WD))),
        s.priciest.length ? h('h2', { class: 'ov-h' }, 'Priciest sessions') : null,
        s.priciest.length ? h('div', { class: 'an-table an-pricey' },
          h('div', { class: 'an-tr an-th' }, h('span', {}, 'Session'), h('span', {}, 'Project'), h('span', {}, 'Cost'), h('span', {}, 'Active'), h('span', {}, 'Prompts')),
          ...s.priciest.map(x => h('a', { class: 'an-tr', href: '#/p/' + encodeURIComponent(x.pid) + '/chat/' + encodeURIComponent(x.id), 'data-key': 'px:' + x.id, title: 'Open the conversation' },
            h('span', { class: 'an-ttl' }, x.title || x.id.slice(0, 8)),
            h('span', { class: 'an-name' }, x.project || '—'),
            h('span', { class: 'num' }, cost(x.cost)),
            h('span', { class: 'num' }, mins(x.mins)),
            h('span', { class: 'num' }, String(x.prompts))))) : null);
    });
  }

  // LLM workings: where the tokens go, how much the cache saves re-reading, and the tools models use
  private llmTrends() {
    return this.trendOr('lt', t => {
      const k = t.tokens;
      const parts: [string, number, string][] = [
        ['Cache reads', k.tcr, 'Context the model re-read from the prompt cache (about a tenth of the price)'],
        ['Cache writes', k.tcw, 'Context written to the cache, to be re-read on the next turns'],
        ['Fresh input', k.tin, 'Input read at full price'],
        ['Output', k.tout, 'What the models wrote: replies, code, tool calls']];
      const pct = shares(parts.map(p => p[1]));
      const topTool = Math.max(1, ...t.tools.map(x => x.n));
      const failRate = t.toolCalls ? t.toolFails / t.toolCalls : null;
      return h('section', { class: 'an-sec', 'data-key': 'lt' },
        h('div', { class: 'an-sech' }, h('h2', { class: 'ov-h' }, `Tokens and tools in ${t.days} days`), this.range('l')),
        h('div', { class: 'an-stats' },
          stat(k.cacheHit == null ? '–' : `${Math.round(k.cacheHit * 100)}%`, 'of input from cache', '', 'Share of everything the models read that came from the prompt cache. Higher is cheaper.'),
          stat(compact(k.tout), 'output tokens'),
          stat(compact(t.total.calls), 'model calls'),
          stat(compact(t.toolCalls), 'tool calls'),
          stat(failRate == null ? '–' : `${(failRate * 100).toFixed(1)}%`, 'tool calls failed', failRate != null && failRate > 0.05 ? 'alarm' : '')),
        h('h3', { class: 'an-h3' }, 'Where the tokens go'),
        h('div', { class: 'an-mix', role: 'img', 'aria-label': parts.map((p, i) => `${p[0]} ${pct[i]}%`).join(', ') },
          ...parts.map((p, i) => pct[i] ? h('i', { class: 'mx' + i, style: `width:${pct[i]}%`, title: `${p[0]}: ${compact(p[1])} tokens (${pct[i]}%). ${p[2]}` }) : null)),
        h('div', { class: 'an-mixkey' }, ...parts.map((p, i) => h('span', { title: p[2] }, h('i', { class: 'mx' + i }), `${p[0]} `, h('b', {}, `${pct[i]}%`), ` · ${compact(p[1])}`))),
        t.tools.length ? h('h3', { class: 'an-h3' }, 'Tools the models used') : null,
        t.tools.length ? h('div', { class: 'an-table an-tools' },
          h('div', { class: 'an-tr an-th' }, h('span', {}, 'Tool'), h('span', {}, 'Calls'), h('span', {}, 'Failed')),
          ...t.tools.map(x => {
            const f = x.n ? x.fail / x.n : 0;
            return h('div', { class: 'an-tr', 'data-key': 'tl:' + x.tool },
              h('span', { class: 'an-name' }, x.tool),
              h('span', { class: 'an-barcell' }, h('i', { class: 'an-bar', style: `width:${Math.round(x.n / topTool * 100)}%` }), h('b', {}, compact(x.n))),
              h('span', { class: 'num' + (f > 0.05 ? ' bad' : ''), title: `${x.fail} of ${x.n} calls returned an error` }, x.fail ? `${(f * 100).toFixed(1)}%` : '–'));
          })) : null);
    });
  }

  // ---------------------------------------------------------------- Projects & cities
  private projects(ps: (Project & { spark: number[] | null })[]) {
    const tracked = ps.filter(p => p.tracked);
    // untracked: real projects (projectkind.mjs) apart from folders some session merely ran in
    const other = ps.filter(p => !p.tracked && p.kind !== 'folder'), folders = ps.filter(p => !p.tracked && p.kind === 'folder');
    const sec = view.prefs.sections;
    const folderBox = sec.folders && (folders.length || this.showAll) ? h('section', { class: 'ov-folders', 'data-key': 'folders' },
      h('div', { class: 'ov-h2row' },
        h('button', { class: 'ov-fold', 'aria-expanded': String(this.foldersOpen), onclick: () => { this.foldersOpen = !this.foldersOpen; this.draw(); } },
          h('b', {}, `Other folders (${folders.length})`, arrow(this.foldersOpen)),
          h('span', {}, 'Sessions ran here, but they don’t look like projects: scripted runs, folders inside a project, your home folder…')),
        this.foldersOpen ? h('label', { class: 'showall' }, h('input', { type: 'checkbox', checked: this.showAll, onchange: (e: Event) => { this.showAll = (e.target as HTMLInputElement).checked; this.render(); } }), 'include temp folders') : null),
      this.foldersOpen ? h('div', { class: 'grid small' }, ...folders.map(p => this.card(p))) : null) : null;
    return [
      tracked.length ? h('h2', { class: 'ov-h', 'data-key': 'tracked-h' }, 'Tracked · click one to open its city') : null,
      tracked.length ? h('div', { class: 'grid', 'data-key': 'tracked' }, ...tracked.map(p => this.card(p))) : null,
      other.length ? h('h2', { class: 'ov-h', 'data-key': 'others-h' }, 'Other projects with Claude Code history') : null,
      other.length ? h('div', { class: 'grid small', 'data-key': 'others' }, ...other.map(p => this.card(p))) : null,
      folderBox,
    ];
  }

  // The name's box: Enter or leaving it saves, Escape keeps the old name, empty = the folder's name.
  private nameBox(p: Project) {
    let done = false;
    const end = async (save: boolean) => {
      if (done) return;
      done = true;
      this.renaming = null;
      const name = box.value.trim();
      box.blur();
      if (save && name !== p.name) { try { await api.rename(p.id, name); } catch {} await this.render(); }
      this.draw();
    };
    const box = h('input', { class: 'pc-name', value: p.name, maxlength: 80, 'aria-label': 'Project name', placeholder: 'Folder name',
      onclick: (e: Event) => e.stopPropagation(),
      onblur: () => end(true),
      onkeydown: (e: KeyboardEvent) => { if (e.isComposing) return; if (e.key === 'Enter') end(true); else if (e.key === 'Escape') { e.stopPropagation(); end(false); } } }) as HTMLInputElement;
    return box;
  }

  private card(p: Project & { spark: number[] | null }) {
    const go = () => { location.hash = cityHash(p.id); };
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
        this.renaming === p.id ? this.nameBox(p) : h('h3', {}, p.name),
        p.tracked && this.renaming !== p.id ? h('button', { class: 'untrack', title: 'Rename, for example to its address (the folder stays as it is)', 'aria-label': `Rename ${p.name}`,
          onclick: (e: Event) => {
            e.stopPropagation();
            this.renaming = p.id; this.draw();
            const b = this.root.querySelector<HTMLInputElement>('.pc-name'); b?.focus({ preventScroll: true }); b?.select();
          } }, '✎') : null,
        p.open ? h('span', { class: 'pill live' }, h('i'), `${p.open} open`) : null,
        p.needs ? h('span', { class: 'pill alarm' }, `${p.needs} waiting on you`) : null,
        p.tracked ? h('button', { class: 'untrack' + (confirming ? ' confirm' : ''), title: 'Stop tracking (history stays in the database)',
          onclick: async (e: Event) => {
            e.stopPropagation();
            if (!confirming) { this.confirmUntrack = p.id; this.draw(); setTimeout(() => { if (this.confirmUntrack === p.id) { this.confirmUntrack = null; this.draw(); } }, 4000); return; }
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
      p.tracked && p.ship ? this.shipRow(p.id, p.ship) : null,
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

  // "Ship after merge" (server/ship.mjs): off by default, a finished task is then done once merged.
  // On, the board works out how the project goes live and asks once to confirm it.
  private shipBusy = new Set<string>();
  private shipRow(pid: string, s: NonNullable<Project['ship']>) {
    const busy = this.shipBusy.has(pid);
    const sw = h('button', { class: 'ov-switch mini' + (s.on ? ' on' : ''), role: 'switch', 'aria-checked': String(s.on), disabled: busy,
      title: s.on ? 'Stop shipping: finished tasks here are done once merged' : 'After a board task is merged, run this project’s checks and deploy, then check it is live. You confirm how once.',
      onclick: async (e: Event) => {
        e.stopPropagation();
        this.shipBusy.add(pid); this.draw();
        try { await api.setShip(pid, { on: !s.on }); } catch { /* the switch shows the server's state after the redraw */ }
        this.shipBusy.delete(pid); this.render();
      } }, h('i', {}), 'Ship after merge');
    const text = !s.on ? null : s.detecting ? 'Working out how it goes live…' : s.confirmed ? null : 'Confirm how it goes live under Needs you, on the next finished task';
    return h('div', { class: 'psync', onclick: (e: Event) => e.stopPropagation() }, sw, text ? h('span', { class: 'ps-text', title: text }, text) : null);
  }

  // Git sync (server/gitsync.mjs): one switch for pull + push, then what it last did or why it waits.
  private syncBusy = new Set<string>();
  private syncErr = new Map<string, string>();
  private syncRow(pid: string, s: SyncStatus) {
    const on = s.pull || s.push, busy = this.syncBusy.has(pid) || s.running;
    const act = (fn: () => Promise<unknown>) => async (e: Event) => {
      e.stopPropagation();
      this.syncBusy.add(pid); this.syncErr.delete(pid); this.draw();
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
      api.weekly(pid).then(d => { this.weeks.set(pid, { at: Date.now(), d }); this.draw(); }).catch(() => {});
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

  dispose() { this.place.dispose(); this.stopTick(); clearTimeout(this.soon); this.off?.(); this.offView?.(); this.ask.dispose(); this.pulse.dispose(); this.coach.dispose(); this.setupAudit.dispose(); this.root.remove(); }
}

const stat = (n: string, label: string, cls = '', tip = '') => h('div', { class: 'an-stat ' + cls, title: tip || null }, h('b', {}, n), h('span', {}, label));
// 2026-12-14 → Dec 14
const niceDay = (d: string) => { const [y, m, dd] = d.split('-').map(Number); return new Date(y, m - 1, dd).toLocaleDateString(undefined, { month: 'short', day: 'numeric', weekday: 'short' }); };

const badSync = (s: SyncStatus) => ['diverged', 'error', 'no-repo', 'no-upstream', 'detached'].includes(s.state);

function spark(v: number[]) {
  const max = Math.max(1, ...v), W = 140, H = 28;
  const pts = v.map((n, i) => `${(i / (v.length - 1)) * W},${H - (n / max) * (H - 3) - 1}`).join(' ');
  const el = h('div', { class: 'spark', title: 'tasks per day, last 14 days' });
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><polyline points="0,${H} ${pts} ${W},${H}" fill="rgba(0,0,0,0.06)" stroke="none"/><polyline points="${pts}" fill="none" stroke="#111111" stroke-width="1.5"/></svg>`;
  return el;
}
