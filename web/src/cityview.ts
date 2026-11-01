import * as THREE from 'three';
import { api, live, type City, type Timeline, type LiveSession, type LiveEvent, type Alert, type TaskT } from './api';
import { Stage } from './city/scene';
import { World } from './city/world';
import { Actors, sessionColor, colorCss } from './city/actors';
import { TimelineView, KIND_COLORS } from './ui/timeline';
import { h, put, ago, dur, clock, shortTime, bytes, tail } from './util';

const SPEEDS = [1, 10, 60, 300, 1800, 7200];
const ACTIVE_WINDOW = 15 * 60e3;   // replay: a session with no event for this long goes home
const WARM_TAU = 20 * 60e3;
const VERB: Record<string, string> = { write: 'Editing', read: 'Reading', search: 'Searching', touch: 'Touching', cmd: 'Running', remote: 'Calling', skill: 'Using skill', spawn: 'Spawning agent', ask: 'Asking you', prompt: 'Prompted', other: 'Using' };

export class CityView {
  root: HTMLDivElement;
  stage!: Stage; world!: World; actors!: Actors; tl!: TimelineView;
  city!: City; data!: Timeline;
  colors: THREE.Color[] = []; colorStr: string[] = [];
  sIndex = new Map<string, number>(); taskIndex = new Map<string, number>(); agentIndex = new Map<string, number>();
  mode: 'live' | 'replay' = 'live';
  t = Date.now(); playing = false; speed = 60; cursor = 0;
  lastSim = new Map<string, number>();   // session idx -> last event ts (replay)
  lastPlace = new Map<string, [number, number]>();
  liveSessions = new Map<string, LiveSession>();
  selected: { tt: number; ti: number } | null = null;
  focusSession: string | null = null;
  logQuery = '';
  private offLive: (() => void) | null = null;
  private els: Record<string, HTMLElement> = {};
  private fxBudget = 0;
  private uiTick = 0;
  private gapNote = 0;

  constructor(parent: HTMLElement, public pid: string) {
    this.root = h('div', { class: 'cityview' });
    parent.appendChild(this.root);
    this.load();
  }

  private async load() {
    this.root.appendChild(h('div', { class: 'loading' }, h('div', { class: 'spinner' }), 'Building the city…'));
    let city: City, data: Timeline, liveRes: { sessions: LiveSession[] };
    try {
      [city, data, liveRes] = await Promise.all([api.city(this.pid), api.timeline(this.pid), api.live(this.pid)]);
    } catch (e: any) {
      if (e.status === 409) { // still indexing or untracked
        this.root.innerHTML = '';
        this.root.appendChild(h('div', { class: 'loading' }, h('div', { class: 'spinner' }), e.body?.indexing ? `Indexing transcripts… ${e.body.indexing.done}/${e.body.indexing.total}` : 'Starting to track this project…'));
        if (e.body?.untracked) await api.track(this.pid);
        setTimeout(() => { this.root.innerHTML = ''; this.load(); }, 1500);
        return;
      }
      this.root.innerHTML = ''; this.root.appendChild(h('div', { class: 'loading' }, 'Could not load: ' + e.message)); return;
    }
    this.root.innerHTML = '';
    this.city = city; this.data = data;
    data.sessions.forEach((s, i) => { this.sIndex.set(s.id, i); this.colors.push(sessionColor(i)); this.colorStr.push(colorCss(sessionColor(i))); });
    data.tasks.forEach((t, i) => this.taskIndex.set(t.id, i));
    data.agents.forEach((a, i) => this.agentIndex.set(a.id, i));
    this.buildDom();
    this.stage = new Stage(this.els.stage);
    this.world = new World(this.stage, city, this.els.overlay);
    this.actors = new Actors(this.stage, this.world);
    this.applyBirths();
    const span = city.project.w + city.project.h;
    this.stage.viewSize = span * 0.55;
    this.stage.updateCamera();
    this.stage.onZoom = z => { this.world.setLod(z); this.els.lod.textContent = this.world.lod === 'files' ? 'Files' : 'Modules'; };
    this.stage.onZoom(this.stage.viewSize);
    this.stage.onFrame(this.frame);
    this.stage.renderer.domElement.addEventListener('stage-click', (e: any) => this.onClick(e.detail.x, e.detail.y));
    this.stage.renderer.domElement.addEventListener('pointermove', this.onHoverCity);

    this.tl = new TimelineView(this.els.tl, {
      data, city, colors: this.colorStr,
      onSeek: (t, final) => { this.setMode('replay'); this.seek(t); if (final) this.renderLog(); },
      onHover: (info, x, y) => this.timelineTip(info, x, y),
      onPickSession: s => this.focusOn(data.sessions[s].id),
    });

    for (const s of liveRes.sessions) this.liveSessions.set(s.id, s);
    this.seek(Date.now());
    this.renderSessions(); this.renderLog();
    this.offLive = live.on(m => this.onMessage(m));
    live.subscribe(this.pid);
    // intro: drop in from above
    this.stage.viewSize = span * 0.9; this.stage.updateCamera();
    this.stage.flyTo(0, 0, span * 0.55, 1.8);
  }

  // ---------------------------------------------------------------- DOM
  private buildDom() {
    const c = this.city;
    const e = this.els;
    e.stage = h('div', { class: 'stage' });
    e.overlay = h('div', { class: 'overlay' });
    e.tags = h('div', { class: 'tags' });
    e.tip = h('div', { class: 'tip' });
    e.toasts = h('div', { class: 'toasts' });
    e.lod = h('span', {}, 'Files');
    e.deps = h('button', { class: 'chip toggle', title: 'Show module dependencies', onclick: () => { const on = !e.deps.classList.contains('on'); e.deps.classList.toggle('on', on); this.world.showDeps(on); } }, 'Dependencies');
    e.modeBadge = h('span', { class: 'mode live' }, 'LIVE');
    const header = h('header', { class: 'topbar glass' },
      h('a', { class: 'back', href: '#/' }, '←'),
      h('div', { class: 'ttl' }, h('h1', {}, c.project.name), h('div', { class: 'path' }, c.project.root)),
      h('div', { class: 'chips' },
        h('span', { class: 'chip' }, h('b', {}, this.data.sessions.length), ' sessions'),
        h('span', { class: 'chip' }, h('b', {}, this.data.tasks.length), ' tasks'),
        h('span', { class: 'chip' }, h('b', {}, c.files.length), ' files'),
        c.project.isGit ? h('span', { class: 'chip' }, h('b', {}, c.commits.length), ' commits') : null),
      h('div', { class: 'spacer' }),
      e.modeBadge,
      e.deps,
      h('span', { class: 'chip ghost', title: 'Zoom out for modules, in for files' }, 'Level: ', e.lod),
      h('button', { class: 'chip icon', title: 'Rotate left (Q)', onclick: () => this.stage.rotate(-1) }, '⟲'),
      h('button', { class: 'chip icon', title: 'Rotate right (E)', onclick: () => this.stage.rotate(1) }, '⟳'),
      h('button', { class: 'chip icon', title: 'Fit city', onclick: () => this.stage.flyTo(0, 0, (c.project.w + c.project.h) * 0.55) }, '⤢'));

    e.sessions = h('div', { class: 'list' });
    e.sessHead = h('div', { class: 'panel-h' });
    const left = h('aside', { class: 'panel left glass' }, e.sessHead, e.sessions);

    e.log = h('div', { class: 'list' });
    e.inspect = h('div', { class: 'list' });
    e.search = h('input', { class: 'search', placeholder: 'Search tasks, prompts…', oninput: (ev: Event) => { this.logQuery = (ev.target as HTMLInputElement).value.toLowerCase(); this.renderLog(); } }) as HTMLInputElement;
    e.tabLog = h('button', { class: 'tab on', onclick: () => this.tab('log') }, 'Task log');
    e.tabInspect = h('button', { class: 'tab', onclick: () => this.tab('inspect') }, 'Inspect');
    e.filterChip = h('div', { class: 'filter' });
    const right = h('aside', { class: 'panel right glass' },
      h('div', { class: 'tabs' }, e.tabLog, e.tabInspect),
      h('div', { class: 'logwrap' }, e.search, e.filterChip, e.log), e.inspect);
    e.inspect.style.display = 'none';

    e.play = h('button', { class: 'ctl play', title: 'Play / pause (space)', onclick: () => this.togglePlay() }, '▶');
    e.speed = h('select', { class: 'ctl', title: 'Playback speed', onchange: (ev: Event) => { this.speed = Number((ev.target as HTMLSelectElement).value); } },
      ...SPEEDS.map(s => h('option', { value: s, selected: s === this.speed }, s === 1 ? 'Real time' : `${s}×`)));
    e.clock = h('div', { class: 'clock' });
    e.goLive = h('button', { class: 'ctl golive', onclick: () => this.goLive() }, '● Live');
    e.gap = h('div', { class: 'gapnote' });
    const legend = h('div', { class: 'legend' }, ...['write', 'read', 'cmd', 'remote'].map(k => h('span', {}, h('i', { style: { background: KIND_COLORS[k] } }), k === 'cmd' ? 'command' : k)),
      h('span', {}, h('i', { class: 'diamond' }), 'commit'));
    e.tl = h('div', { class: 'tlhost' });
    const bottom = h('footer', { class: 'bottombar glass' },
      h('div', { class: 'controls' },
        h('button', { class: 'ctl', title: 'Replay from the first session', onclick: () => { this.setMode('replay'); this.seek(this.tl.t0); this.speed = Math.max(this.speed, 1800); (e.speed as HTMLSelectElement).value = String(this.speed); this.play(true); } }, '⏮'),
        e.play, e.speed, e.clock, e.gap, h('div', { class: 'spacer' }), legend, e.goLive),
      e.tl);

    this.root.append(e.stage, e.overlay, e.tags, header, left, right, bottom, e.tip, e.toasts);
    window.addEventListener('keydown', this.onKey);
  }

  private onKey = (ev: KeyboardEvent) => {
    if ((ev.target as HTMLElement)?.closest('input,textarea,select')) return;
    if (ev.code === 'Space') { ev.preventDefault(); this.togglePlay(); }
    if (ev.key === 'Escape') { this.select(null); this.focusOn(null); }
    if (ev.key === 'l' || ev.key === 'L') this.goLive();
  };

  private tab(which: 'log' | 'inspect') {
    this.els.tabLog.classList.toggle('on', which === 'log');
    this.els.tabInspect.classList.toggle('on', which === 'inspect');
    (this.els.log.parentElement as HTMLElement).style.display = which === 'log' ? '' : 'none';
    this.els.inspect.style.display = which === 'inspect' ? '' : 'none';
  }

  // ---------------------------------------------------------------- time
  setMode(m: 'live' | 'replay') {
    if (this.mode === m) return;
    this.mode = m;
    this.els.modeBadge.textContent = m === 'live' ? 'LIVE' : 'REPLAY';
    this.els.modeBadge.className = 'mode ' + m;
    this.els.goLive.classList.toggle('show', m === 'replay');
    if (m === 'live') this.play(false);
    this.renderSessions();
  }
  goLive() { this.setMode('live'); this.seek(Date.now()); this.renderLog(); }
  togglePlay() { this.play(!this.playing); }
  play(on: boolean) {
    if (on && this.mode === 'live') { this.setMode('replay'); this.seek(Math.max(this.tl.t0, this.t - 3600e3)); }
    this.playing = on;
    this.els.play.textContent = on ? '❚❚' : '▶';
  }

  // Jump to a moment: rebuild heat, buildings and drone positions from history.
  seek(t: number) {
    const ev = this.data.events;
    this.t = t;
    let lo = 0, hi = ev.ts.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (ev.ts[m] <= t) lo = m + 1; else hi = m; }
    this.cursor = lo;
    this.world.clearHeat();
    // born = git birth, or the first time a session touched it
    this.world.setTime(t, false);
    const warm = new Map<string, { w: number; c: THREE.Color }>();
    const W: Record<string, number> = { write: 0.5, read: 0.15, search: 0.1, touch: 0.06, remote: 0.3, skill: 0.2 };
    this.actors.clear(); this.lastSim.clear(); this.lastPlace.clear();
    const from = t - 90 * 60e3;
    for (let i = lo - 1; i >= 0 && ev.ts[i] >= from; i--) {
      const k = this.data.kinds[ev.k[i]];
      const sid = this.data.sessions[ev.s[i]].id;
      if (!this.lastSim.has(sid)) this.lastSim.set(sid, ev.ts[i]);
      if (ev.tt[i] < 0) continue;
      if (!this.lastPlace.has(sid)) this.lastPlace.set(sid, [ev.tt[i], ev.ti[i]]);
      const wk = W[k]; if (!wk) continue;
      const key = ev.tt[i] + ':' + ev.ti[i];
      const cur = warm.get(key);
      const add = wk * Math.exp(-(t - ev.ts[i]) / WARM_TAU);
      if (cur) cur.w += add; else warm.set(key, { w: add, c: this.colors[ev.s[i]] });
    }
    for (const [key, v] of warm) { const [tt, ti] = key.split(':').map(Number); this.world.setWarmth(tt, ti, v.w, v.c); }
    // drones: sessions active around t (replay) or open sessions (live)
    const show = new Set<string>();
    if (this.mode === 'live') for (const s of this.liveSessions.values()) if (s.state !== 'ended') show.add(s.id);
    for (const [sid, ts] of this.lastSim) if (t - ts < ACTIVE_WINDOW) show.add(sid);
    for (const sid of show) {
      const si = this.sIndex.get(sid); if (si == null) continue;
      let place = this.lastPlace.get(sid);
      if (!place) for (let i = lo - 1; i >= 0; i--) if (ev.s[i] === si && ev.tt[i] >= 0) { place = [ev.tt[i], ev.ti[i]]; break; }
      if (place) this.actors.place(sid, this.colors[si], place[0], place[1]);
      else this.actors.drone(sid, this.colors[si]);
      const ls = this.liveSessions.get(sid);
      if (this.mode === 'live' && ls?.state === 'needs-you') this.actors.setNeeds(sid, true);
    }
    this.tl?.setCursor(t);
    this.updateClock();
  }

  private frame = (dt: number) => {
    this.fxBudget = 24;
    let simDt: number;
    if (this.mode === 'live') {
      const now = Date.now(); simDt = now - this.t; this.t = now;
      this.tl.extend(now); this.tl.setCursor(now);
    } else if (this.playing) {
      simDt = dt * 1000 * this.speed;
      const ev = this.data.events;
      const next = ev.ts[this.cursor];
      // compress quiet stretches: never wait more than ~1.5s of real time
      if (next != null && next - this.t > simDt + Math.max(1500 * this.speed, 10 * 60e3)) {
        const skip = next - this.t - 800 * this.speed;
        if (skip > 0) { this.t += skip; this.gapNote = performance.now(); this.els.gap.textContent = `skipped ${dur(skip)} of quiet`; }
      }
      this.t += simDt;
      if (next == null && this.t >= this.tl.liveEdge) { this.goLive(); return; }
      this.dispatchHistory();
      this.tl.setCursor(this.t);
      // drones of sessions that went quiet fly home
      for (const [sid, ts] of this.lastSim) if (this.t - ts > ACTIVE_WINDOW) { this.actors.retire(sid); this.lastSim.delete(sid); }
    } else simDt = 0;
    if (simDt > 0) this.world.decayWarm(Math.exp(-simDt / WARM_TAU));
    if (performance.now() - this.gapNote > 2500 && this.els.gap.textContent) this.els.gap.textContent = '';
    if ((this.uiTick++ % 15) === 0) { this.updateClock(); this.placeTags(); if (this.mode === 'replay' && this.playing && this.uiTick % 60 === 1) { this.renderSessions(); this.renderLog(); } }
    else this.placeTags();
  };

  private dispatchHistory() {
    const ev = this.data.events;
    const quick = this.speed >= 300;
    while (this.cursor < ev.ts.length && ev.ts[this.cursor] <= this.t) {
      const i = this.cursor++;
      const sid = this.data.sessions[ev.s[i]].id;
      this.lastSim.set(sid, ev.ts[i]);
      const agent = ev.a[i] >= 0 ? this.data.agents[ev.a[i]].id : null;
      const kind = this.data.kinds[ev.k[i]];
      const fx = this.fxBudget-- > 0;
      this.actors.act(sid, this.colors[ev.s[i]], agent, kind, ev.tt[i], ev.ti[i], quick, fx);
      if (kind === 'write' && ev.tt[i] === 0 && this.world.born[ev.ti[i]] > ev.ts[i]) this.world.born[ev.ti[i]] = ev.ts[i];
    }
    this.world.setTime(this.t, true);
  }

  // ---------------------------------------------------------------- live
  private ensureSession(sid: string, ts: number, title?: string | null) {
    let si = this.sIndex.get(sid);
    if (si == null) {
      si = this.data.sessions.length;
      this.data.sessions.push({ id: sid, title: title || sid.slice(0, 8), first: ts, last: ts, prompts: 0, branch: null, entry: null, model: null });
      this.sIndex.set(sid, si); this.colors.push(sessionColor(si)); this.colorStr.push(colorCss(sessionColor(si)));
      this.tl.packLanes();
    }
    const s = this.data.sessions[si];
    s.last = Math.max(s.last, ts);
    return si;
  }

  private onMessage(m: any) {
    if (m.pid && m.pid !== this.pid) return;
    switch (m.type) {
      case 'events': {
        for (const e of m.events as LiveEvent[]) this.liveEvent(e);
        this.tl.invalidate();
        break;
      }
      case 'session': {
        const s = m.session as LiveSession;
        if (s.pid !== this.pid) return;
        this.liveSessions.set(s.id, s);
        if (s.title) { const si = this.sIndex.get(s.id); if (si != null) this.data.sessions[si].title = s.title; }
        if (this.mode === 'live') {
          const si = this.ensureSession(s.id, Date.now(), s.title);
          if (s.state === 'ended') this.actors.retire(s.id);
          else { this.actors.drone(s.id, this.colors[si]); this.actors.setNeeds(s.id, s.state === 'needs-you'); }
        }
        this.renderSessions();
        break;
      }
      case 'task': {
        const t = m.task as TaskT;
        if (!this.taskIndex.has(t.id)) { this.taskIndex.set(t.id, this.data.tasks.length); this.data.tasks.push(t); this.ensureSession(t.s, t.ts); }
        this.renderLog();
        break;
      }
      case 'titles': {
        for (const x of m.titles) { const i = this.taskIndex.get(x.id); if (i != null && x.title) this.data.tasks[i].title = x.title; }
        this.renderLog();
        break;
      }
      case 'alert': this.toast(m.alert as Alert); break;
      case 'city-changed': this.reloadCity(); break;
    }
  }

  private liveEvent(e: LiveEvent) {
    const si = this.ensureSession(e.s, e.ts);
    const kind = this.data.kinds[e.k];
    if (e.a && !this.agentIndex.has(e.a)) { this.agentIndex.set(e.a, this.data.agents.length); this.data.agents.push({ id: e.a, s: si, desc: null, type: null, first: e.ts, last: e.ts }); }
    if (kind !== 'prompt') {
      // keep history complete so replay and the histogram include live activity
      const ev = this.data.events;
      ev.ts.push(e.ts); ev.s.push(si); ev.a.push(e.a ? this.agentIndex.get(e.a)! : -1); ev.k.push(e.k); ev.tt.push(e.tt); ev.ti.push(e.ti);
      ev.task.push(e.task ? this.taskIndex.get(e.task) ?? -1 : -1);
      if (this.mode === 'replay') return; // will be played when the cursor gets there
      this.cursor = ev.ts.length;
    }
    if (this.mode !== 'live') return;
    this.actors.act(e.s, this.colors[si], e.a, kind, e.tt, e.ti, false, true);
    if (kind === 'write' && e.tt === 0 && this.world.born[e.ti] > e.ts) this.world.born[e.ti] = e.ts;
  }

  // A file is born at its first git commit or its first AI write, whichever is earlier.
  private applyBirths() {
    const ev = this.data.events, born = this.world.born, w = this.data.kinds.indexOf('write');
    for (let i = 0; i < ev.ts.length; i++) if (ev.k[i] === w && ev.tt[i] === 0 && born[ev.ti[i]] > ev.ts[i]) born[ev.ti[i]] = ev.ts[i];
  }

  private async reloadCity() {
    // new files appeared: rebuild the world in place, keep the camera
    const city = await api.city(this.pid);
    this.world.dispose();
    this.city = city; this.tl.o.city = city;
    this.world = new World(this.stage, city, this.els.overlay);
    this.actors.world = this.world;
    this.applyBirths();
    this.world.setLod(this.stage.viewSize);
    this.seek(this.mode === 'live' ? Date.now() : this.t);
  }

  // ---------------------------------------------------------------- panels
  private sessionsAt(): { id: string; si: number; live?: LiveSession; lastTs: number }[] {
    if (this.mode === 'live') {
      return [...this.liveSessions.values()].filter(s => s.state !== 'ended')
        .map(s => ({ id: s.id, si: this.sIndex.get(s.id) ?? -1, live: s, lastTs: s.lastSeen }))
        .sort((a, b) => rank(a.live!.state) - rank(b.live!.state) || b.lastTs - a.lastTs);
    }
    return [...this.lastSim].map(([id, ts]) => ({ id, si: this.sIndex.get(id)!, lastTs: ts })).sort((a, b) => b.lastTs - a.lastTs);
  }

  renderSessions() {
    const list = this.sessionsAt();
    const e = this.els;
    e.sessHead.innerHTML = '';
    e.sessHead.append(h('span', {}, this.mode === 'live' ? 'Working now' : 'At this moment'), h('span', { class: 'count' }, list.length));
    e.sessions.innerHTML = '';
    if (!list.length) e.sessions.appendChild(h('div', { class: 'empty' }, this.mode === 'live' ? 'No open sessions in this project. Start Claude Code here and it will appear.' : 'No session active at this moment.'));
    for (const s of list) {
      const meta = s.si >= 0 ? this.data.sessions[s.si] : null;
      const color = s.si >= 0 ? this.colorStr[s.si] : '#888';
      const L = s.live;
      const state = L ? L.state : 'replay';
      let actionText = '';
      let promptText = L?.prompt || '';
      if (L?.action) actionText = `${VERB[L.action.kind] || 'Using'} ${L.action.path ? tail(L.action.path, 2) : L.action.target || L.action.detail || L.action.tool}`;
      if (!L) {
        const task = this.currentTask(s.id);
        if (task) promptText = task.title || task.prompt;
        const last = this.lastEventOf(s.si);
        if (last) actionText = last.label ? `${VERB[last.kind] || last.kind} ${last.label}` : last.kind === 'cmd' ? 'Running a command' : VERB[last.kind] || last.kind;
      }
      const card = h('div', { class: 'scard' + (this.focusSession === s.id ? ' focus' : ''), style: { '--c': color }, onclick: () => this.focusOn(this.focusSession === s.id ? null : s.id) },
        h('div', { class: 'row' }, h('span', { class: 'dot' }), h('span', { class: 'stitle' }, meta?.title || L?.title || s.id.slice(0, 8)),
          L ? h('span', { class: 'state ' + state }, stateLabel(state)) : null),
        actionText ? h('div', { class: 'action' }, actionText) : null,
        promptText ? h('div', { class: 'prompt' }, promptText) : null,
        h('div', { class: 'meta' },
          L ? h('span', {}, stateLabel(state) + ' for ' + dur(Date.now() - L.since)) : h('span', {}, 'last action ' + dur(this.t - s.lastTs) + ' before'),
          L && L.agents.length ? h('span', { class: 'agents' }, `+${L.agents.length} subagent${L.agents.length > 1 ? 's' : ''}`) : null,
          L && !L.hooks ? h('span', { class: 'nohooks', title: 'State inferred from the transcript; install hooks for instant updates' }, 'transcript') : null));
      e.sessions.appendChild(card);
    }
  }

  private lastEventOf(si: number) {
    const ev = this.data.events;
    for (let i = this.cursor - 1; i >= 0 && ev.ts[i] > this.t - ACTIVE_WINDOW; i--) {
      if (ev.s[i] !== si) continue;
      return { kind: this.data.kinds[ev.k[i]], label: this.placeLabel(ev.tt[i], ev.ti[i]) };
    }
    return null;
  }
  private currentTask(sid: string) {
    let best: TaskT | null = null;
    for (const t of this.data.tasks) if (t.s === sid && t.ts <= this.t && (!best || t.ts > best.ts)) best = t;
    return best;
  }
  placeLabel(tt: number, ti: number) {
    const c = this.city;
    if (tt === 0) return tail(c.files[ti]?.p || '', 2);
    if (tt === 1) return c.modules[ti]?.label || '';
    if (tt === 2) return c.districts[ti]?.name || '';
    if (tt === 3) return c.externals[ti]?.id === 'remote:*' ? 'a less-used site' : c.externals[ti]?.label || '';
    return '';
  }

  renderLog() {
    const e = this.els;
    const q = this.logQuery;
    const tasks = this.data.tasks;
    const out: HTMLElement[] = [];
    e.filterChip.innerHTML = '';
    if (this.focusSession) {
      const si = this.sIndex.get(this.focusSession)!;
      e.filterChip.append(h('span', { class: 'fchip', style: { '--c': this.colorStr[si] } }, 'Session: ' + (this.data.sessions[si]?.title || ''), h('button', { onclick: () => this.focusOn(null) }, '×')));
    }
    const limitT = this.mode === 'live' ? Infinity : this.t;
    for (let i = tasks.length - 1; i >= 0 && out.length < 250; i--) {
      const t = tasks[i];
      if (t.ts > limitT) continue;
      if (this.focusSession && t.s !== this.focusSession) continue;
      if (q && !((t.title || '') + ' ' + t.prompt).toLowerCase().includes(q)) continue;
      const si = this.sIndex.get(t.s) ?? -1;
      const active = t.ts <= this.t && this.t <= (t.end || t.ts) + 60e3;
      const [r, w, c, x, a] = t.n;
      out.push(h('div', { class: 'task' + (active ? ' active' : ''), style: { '--c': si >= 0 ? this.colorStr[si] : '#888' }, onclick: () => this.openTask(t) },
        h('div', { class: 'row' }, h('span', { class: 'dot' }), h('span', { class: 'when' }, shortTime(t.ts)), h('span', { class: 'len' }, dur((t.end || t.ts) - t.ts))),
        h('div', { class: t.title ? 'ttitle' : 'ttitle pending' }, t.title || t.prompt.slice(0, 120)),
        h('div', { class: 'counts' }, w ? h('span', { class: 'w' }, `✎ ${w}`) : null, r ? h('span', { class: 'r' }, `◉ ${r}`) : null,
          c ? h('span', { class: 'c' }, `⌘ ${c}`) : null, x ? h('span', { class: 'x' }, `⇡ ${x}`) : null, a ? h('span', { class: 'a' }, `⧉ ${a}`) : null)));
    }
    e.log.innerHTML = '';
    if (!out.length) e.log.appendChild(h('div', { class: 'empty' }, q ? 'No task matches.' : 'No tasks yet.'));
    e.log.append(...out);
  }

  private async openTask(t: TaskT) {
    this.tab('inspect');
    const e = this.els.inspect;
    const si = this.sIndex.get(t.s) ?? -1;
    e.innerHTML = '';
    e.appendChild(h('div', { class: 'loading-sm' }, 'Loading task…'));
    const d = await api.task(this.pid, t.id);
    const root = this.city.project.root.toLowerCase() + '/';
    const relp = (p: string) => p.toLowerCase().startsWith(root) ? p.slice(root.length) : p;
    const byKind = (k: string[]) => { const m = new Map<string, number>(); for (const x of d.events) if (k.includes(x.kind) && (x.path || x.target)) { const key = x.path ? relp(x.path) : x.target!; m.set(key, (m.get(key) || 0) + 1); } return [...m].sort((a, b) => b[1] - a[1]); };
    const fileLink = (p: string, n: number) => {
      const fi = this.city.files.findIndex(f => f.p.toLowerCase() === p.toLowerCase());
      return h('div', { class: 'frow' + (fi >= 0 ? ' link' : ''), onclick: fi >= 0 ? () => this.select({ tt: 0, ti: fi }, true) : null }, h('span', { class: 'fp' }, p), n > 1 ? h('span', { class: 'n' }, '×' + n) : null);
    };
    const writes = byKind(['write']), reads = byKind(['read', 'search']), remotes = byKind(['remote', 'skill']);
    const cmds = d.events.filter(x => x.kind === 'cmd');
    e.innerHTML = '';
    put(e, 
      h('div', { class: 'ihead', style: { '--c': si >= 0 ? this.colorStr[si] : '#888' } },
        h('div', { class: 'kicker' }, h('span', { class: 'dot' }), this.data.sessions[si]?.title || 'Session', ' · ', clock(d.ts)),
        h('h2', {}, d.title || 'Untitled task'),
        h('div', { class: 'sub' }, `${dur((d.end || d.ts) - d.ts)} · ${d.events.length} actions`),
        h('div', { class: 'btns' },
          h('button', { class: 'chip', onclick: () => { this.setMode('replay'); this.seek(d.ts - 5e3); this.tl.zoomTo(d.ts, d.end || d.ts); this.speed = Math.max(10, Math.min(300, Math.round(((d.end || d.ts) - d.ts) / 20e3))); (this.els.speed as HTMLSelectElement).value = String(SPEEDS.reduce((a, b) => Math.abs(b - this.speed) < Math.abs(a - this.speed) ? b : a)); this.speed = Number((this.els.speed as HTMLSelectElement).value); this.play(true); } }, '▶ Replay task'),
          h('button', { class: 'chip', onclick: () => this.focusOn(t.s) }, 'Follow session'))),
      h('div', { class: 'sect' }, h('h3', {}, 'Prompt'), h('div', { class: 'ptext' }, d.prompt)),
      writes.length ? h('div', { class: 'sect' }, h('h3', {}, `Changed (${writes.length})`), ...writes.slice(0, 60).map(([p, n]) => fileLink(p, n))) : null,
      reads.length ? h('div', { class: 'sect' }, h('h3', {}, `Read (${reads.length})`), ...reads.slice(0, 40).map(([p, n]) => fileLink(p, n))) : null,
      remotes.length ? h('div', { class: 'sect' }, h('h3', {}, `Outside systems (${remotes.length})`), ...remotes.slice(0, 30).map(([p, n]) => h('div', { class: 'frow' }, h('span', { class: 'fp' }, p), n > 1 ? h('span', { class: 'n' }, '×' + n) : null))) : null,
      cmds.length ? h('div', { class: 'sect' }, h('h3', {}, `Commands (${cmds.length})`), ...cmds.slice(0, 40).map(x => h('div', { class: 'crow' }, x.detail || x.tool))) : null,
    );
  }

  private async select(s: { tt: number; ti: number } | null, fly = false) {
    this.selected = s;
    this.world.showFileDeps(s && s.tt === 0 ? s.ti : null);
    if (!s) return;
    this.tab('inspect');
    const e = this.els.inspect;
    e.innerHTML = '';
    const c = this.city;
    const pos = this.world.position(s.tt, s.ti);
    if (fly && pos) this.stage.flyTo(pos.x, pos.z, Math.min(this.stage.viewSize, 40));
    if (s.tt === 0) {
      const f = c.files[s.ti]; const m = c.modules[f.m];
      const imports = c.fileEdges.filter(([a]) => a === s.ti).length, importedBy = c.fileEdges.filter(([, b]) => b === s.ti).length;
      put(e, h('div', { class: 'ihead' }, h('div', { class: 'kicker' }, m.title ? `${m.title} · ${m.id}` : m.id || '(root)'), h('h2', { class: 'mono' }, f.p.split('/').pop()!), h('div', { class: 'sub mono' }, f.p)),
        h('div', { class: 'stats' },
          stat('Size', bytes(f.size)), stat('Kind', f.kind), stat('Commits', f.churn || '—'), stat('Born', f.born ? new Date(f.born).toLocaleDateString() : '—'),
          stat('AI edits', f.w), stat('AI reads', f.r), stat('Imports', imports), stat('Imported by', importedBy)),
        m.desc ? h('div', { class: 'sect' }, h('h3', {}, 'Module'), h('div', { class: 'ptext' }, m.desc)) : null,
        h('div', { class: 'legend-sm' }, h('i', { style: { background: '#ffb547' } }), 'imports', h('i', { style: { background: '#5ee6ff' } }), 'imported by'));
      const box = h('div', { class: 'sect' }, h('h3', {}, 'Tasks that touched it'), h('div', { class: 'loading-sm' }, '…'));
      e.append(box);
      const r = await api.file(this.pid, f.p);
      box.lastChild!.remove();
      if (!r.tasks.length) box.append(h('div', { class: 'empty' }, 'No session has touched this file.'));
      for (const t of r.tasks) {
        const si = this.sIndex.get(t.s) ?? -1;
        const ti = t.id ? this.taskIndex.get(t.id) : undefined;
        box.append(h('div', { class: 'task mini', style: { '--c': si >= 0 ? this.colorStr[si] : '#888' }, onclick: ti != null ? () => this.openTask(this.data.tasks[ti]) : null },
          h('div', { class: 'row' }, h('span', { class: 'dot' }), h('span', { class: 'when' }, shortTime(t.ts)), h('span', { class: 'len' }, t.kinds)),
          h('div', { class: 'ttitle' }, t.title || t.prompt || '(no prompt)')));
      }
    } else if (s.tt === 1) {
      const m = c.modules[s.ti];
      const files = c.files.filter(f => f.m === s.ti);
      const top = [...files].sort((a, b) => (b.w + b.r) - (a.w + a.r)).slice(0, 12);
      put(e, h('div', { class: 'ihead' }, h('div', { class: 'kicker' }, m.warehouse ? 'Data warehouse (untracked)' : 'Module'), h('h2', {}, m.title || m.label), h('div', { class: 'sub mono' }, m.id.replace('#wh:', ''))),
        m.desc ? h('div', { class: 'sect' }, h('div', { class: 'ptext' }, m.desc)) : null,
        h('div', { class: 'stats' }, stat('Files', m.warehouse ? (m.onDisk || m.files) : files.length), stat('AI edits', files.reduce((s, f) => s + f.w, 0)), stat('AI reads', files.reduce((s, f) => s + f.r, 0))),
        top.length ? h('div', { class: 'sect' }, h('h3', {}, 'Busiest files'), ...top.map(f => h('div', { class: 'frow link', onclick: () => this.select({ tt: 0, ti: c.files.indexOf(f) }, true) }, h('span', { class: 'fp' }, f.p.slice((m.id ? m.id.length + 1 : 0))), h('span', { class: 'n' }, `✎${f.w} ◉${f.r}`)))) : null);
    } else if (s.tt === 3) {
      const x = c.externals[s.ti];
      e.append(h('div', { class: 'ihead' }, h('div', { class: 'kicker' }, x.type === 'local' ? 'Outside the repo, on this machine' : 'Outside system'), h('h2', {}, x.label)),
        h('div', { class: 'stats' }, stat('Calls', x.n), x.first ? stat('First', new Date(x.first).toLocaleDateString()) : null, x.last ? stat('Last', ago(x.last)) : null));
    }
  }

  focusOn(sid: string | null) {
    this.focusSession = sid;
    this.tl.focusSession = sid ? this.sIndex.get(sid) ?? null : null;
    this.tl.invalidate();
    if (sid) {
      const p = this.actors.focusPos(sid);
      if (p) this.stage.flyTo(p.x, p.z, Math.min(this.stage.viewSize, 60));
      const s = this.data.sessions[this.sIndex.get(sid)!];
      if (s && this.mode === 'replay') this.tl.zoomTo(s.first, s.last);
    }
    this.renderSessions(); this.renderLog(); this.tab('log');
  }

  private onClick(x: number, y: number) {
    const hit = this.world.pick(x, y);
    this.select(hit);
    if (!hit) this.tab('log');
  }

  private hoverT = 0;
  private onHoverCity = (ev: PointerEvent) => {
    if (ev.buttons) { this.els.tip.style.opacity = '0'; return; }
    const now = performance.now(); if (now - this.hoverT < 60) return; this.hoverT = now;
    const hit = this.world.pick(ev.clientX, ev.clientY);
    const tip = this.els.tip;
    if (!hit) { tip.style.opacity = '0'; return; }
    const c = this.city;
    let html = '';
    if (hit.tt === 0) { const f = c.files[hit.ti]; html = `<b class="mono">${esc(f.p)}</b><span>${bytes(f.size)} · ${f.churn} commits · ✎${f.w} ◉${f.r}</span>`; }
    else if (hit.tt === 1) { const m = c.modules[hit.ti]; html = `<b>${esc(m.title || m.label)}</b><span class="mono">${esc(m.id.replace('#wh:', ''))}</span><span>${m.warehouse ? (m.onDisk || m.files) + ' data files' : m.files + ' files'}</span>`; }
    else if (hit.tt === 3) { const x = c.externals[hit.ti]; html = `<b>${esc(x.label)}</b><span>${x.n} calls</span>`; }
    tip.innerHTML = html;
    tip.style.opacity = '1';
    tip.style.transform = `translate(${ev.clientX + 14}px, ${ev.clientY + 14}px)`;
  };

  private timelineTip(info: { session: number; task: number | null } | null, x: number, y: number) {
    const tip = this.els.tip;
    if (!info) { tip.style.opacity = '0'; return; }
    const s = this.data.sessions[info.session];
    const t = info.task != null ? this.data.tasks[info.task] : null;
    tip.innerHTML = `<b style="color:${this.colorStr[info.session]}">${esc(s.title)}</b><span>${shortTime(s.first)} → ${shortTime(s.last)} · ${s.prompts} prompts</span>${t ? `<span class="tt">${esc(t.title || t.prompt.slice(0, 100))}</span>` : ''}<span class="hint">double-click to follow</span>`;
    tip.style.opacity = '1';
    tip.style.transform = `translate(${Math.min(x + 14, innerWidth - 300)}px, ${y - 90}px)`;
  }

  private toast(a: Alert) {
    const names = a.sessions.map(sid => { const si = this.sIndex.get(sid); return si != null ? h('span', { class: 'who', style: { '--c': this.colorStr[si] } }, this.data.sessions[si].title) : null; });
    const el = h('div', { class: 'toast ' + a.kind, onclick: () => { if (a.sessions[0]) this.focusOn(a.sessions[0]); el.remove(); } },
      h('div', { class: 'tk' }, a.kind === 'collision' ? 'Same file' : a.kind === 'overlap' ? 'Same area' : 'Needs you'),
      h('div', { class: 'tx' }, a.text), h('div', { class: 'whos' }, ...names));
    this.els.toasts.prepend(el);
    setTimeout(() => el.classList.add('out'), a.kind === 'needs-you' ? 30000 : 12000);
    setTimeout(() => el.remove(), a.kind === 'needs-you' ? 30600 : 12600);
  }

  private tagEls = new Map<string, HTMLElement>();
  private placeTags() {
    const show = this.stage.viewSize < 170;
    const seen = new Set<string>();
    if (show) for (const p of this.actors.screenPositions()) {
      if (p.id.includes('/')) continue;
      const si = this.sIndex.get(p.id); if (si == null) continue;
      seen.add(p.id);
      let el = this.tagEls.get(p.id);
      if (!el) { el = h('div', { class: 'tag', style: { '--c': this.colorStr[si] } }); this.els.tags.appendChild(el); this.tagEls.set(p.id, el); }
      const L = this.liveSessions.get(p.id);
      const txt = (this.data.sessions[si].title || '').slice(0, 28) + (this.mode === 'live' && L?.state === 'needs-you' ? ' · needs you' : '');
      if (el.textContent !== txt) el.textContent = txt;
      el.classList.toggle('needs', this.mode === 'live' && L?.state === 'needs-you');
      el.style.display = p.visible ? '' : 'none';
      el.style.transform = `translate(${p.x.toFixed(0)}px, ${(p.y - 22).toFixed(0)}px) translate(-50%, -100%)`;
    }
    for (const [id, el] of this.tagEls) if (!seen.has(id)) { el.remove(); this.tagEls.delete(id); }
  }

  private updateClock() {
    this.els.clock.textContent = clock(this.mode === 'live' ? Date.now() : this.t);
  }

  dispose() {
    window.removeEventListener('keydown', this.onKey);
    this.offLive?.();
    this.stage?.dispose();
    this.root.remove();
  }
}

function rank(s: string) { return s === 'needs-you' ? 0 : s === 'working' ? 1 : s === 'waiting' ? 2 : 3; }
function stateLabel(s: string) { return s === 'needs-you' ? 'Needs you' : s === 'working' ? 'Working' : s === 'waiting' ? 'Your turn' : s === 'idle' ? 'Idle' : s; }
function stat(k: string, v: any) { return h('div', { class: 'stat' }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, String(v))); }
function esc(s: string) { return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!)); }
