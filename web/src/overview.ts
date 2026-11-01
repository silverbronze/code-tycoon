import { api, live, type Project } from './api';
import { h, put, ago, bytes } from './util';

export class Overview {
  root: HTMLDivElement;
  private timer = 0;
  private off: (() => void) | null = null;
  private showAll = false;

  constructor(parent: HTMLElement) {
    this.root = h('div', { class: 'overview' });
    parent.appendChild(this.root);
    this.render();
    this.timer = window.setInterval(() => this.render(), 5000);
    live.subscribe(null);
    this.off = live.on(m => { if (m.type === 'session' || m.type === 'indexed') this.render(); });
  }

  async render() {
    let res;
    try { res = await api.projects(this.showAll); } catch { return; }
    const ps = res.projects as (Project & { spark: number[] | null })[];
    const tracked = ps.filter(p => p.tracked), other = ps.filter(p => !p.tracked);
    const openTotal = ps.reduce((s, p) => s + p.open, 0);
    const needs = ps.reduce((s, p) => s + p.needs, 0);
    const sum = res.summarizer;
    this.root.innerHTML = '';
    put(this.root, 
      h('div', { class: 'ov-hero' },
        h('div', { class: 'brand' }, h('div', { class: 'logo' }, svgLogo()), h('div', {}, h('h1', {}, 'Visualizer'), h('p', {}, 'Your projects as living cities. Every Claude Code session is a light moving through them.'))),
        h('div', { class: 'ov-stats' },
          h('div', { class: 'big' + (openTotal ? ' on' : '') }, h('b', {}, openTotal), h('span', {}, 'sessions open')),
          h('div', { class: 'big' + (needs ? ' alarm' : '') }, h('b', {}, needs), h('span', {}, 'need you')),
          h('div', { class: 'big' }, h('b', {}, tracked.length), h('span', {}, 'tracked projects')),
          sum.total ? h('div', { class: 'big' }, h('b', {}, `${Math.round(sum.done / Math.max(1, sum.total) * 100)}%`), h('span', {}, sum.enabled ? `tasks titled${sum.running ? ' (working)' : ''}` : 'titling off')) : null)),
      tracked.length ? h('h2', { class: 'ov-h' }, 'Tracked') : null,
      h('div', { class: 'grid' }, ...tracked.map(p => this.card(p))),
      h('div', { class: 'ov-h2row' }, h('h2', { class: 'ov-h' }, 'Other projects with Claude Code history'),
        h('label', { class: 'showall' }, h('input', { type: 'checkbox', checked: this.showAll, onchange: (e: Event) => { this.showAll = (e.target as HTMLInputElement).checked; this.render(); } }), 'include temp & headless folders')),
      h('div', { class: 'grid small' }, ...other.map(p => this.card(p))),
    );
  }

  private card(p: Project & { spark: number[] | null }) {
    const go = () => { location.hash = '#/p/' + encodeURIComponent(p.id); };
    const indexing = p.indexing;
    return h('div', { class: 'pcard' + (p.tracked ? ' tracked' : '') + (p.open ? ' live' : ''), onclick: p.tracked ? go : null },
      h('div', { class: 'row' },
        h('h3', {}, p.name),
        p.open ? h('span', { class: 'pill live' }, h('i'), `${p.open} open`) : null,
        p.needs ? h('span', { class: 'pill alarm' }, `${p.needs} need you`) : null),
      h('div', { class: 'path' }, p.root),
      p.tracked ? h('div', { class: 'nums' },
        h('span', {}, h('b', {}, p.sessions), ' sessions'), h('span', {}, h('b', {}, p.prompts), ' tasks'), h('span', {}, 'last ', ago(p.last_ts))) :
        h('div', { class: 'nums' }, h('span', {}, bytes(p.bytes), ' of transcripts')),
      p.spark ? spark(p.spark) : null,
      !p.tracked ? h('button', { class: 'chip', disabled: !!indexing, onclick: async (e: Event) => { e.stopPropagation(); (e.target as HTMLButtonElement).textContent = 'Indexing…'; await api.track(p.id); go(); } }, indexing ? `Indexing ${indexing.done}/${indexing.total}` : 'Track & open') : null);
  }

  dispose() { clearInterval(this.timer); this.off?.(); this.root.remove(); }
}

function spark(v: number[]) {
  const max = Math.max(1, ...v), W = 140, H = 28;
  const pts = v.map((n, i) => `${(i / (v.length - 1)) * W},${H - (n / max) * (H - 3) - 1}`).join(' ');
  const el = h('div', { class: 'spark', title: 'tasks per day, last 14 days' });
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><polyline points="0,${H} ${pts} ${W},${H}" fill="rgba(124,240,255,0.12)" stroke="none"/><polyline points="${pts}" fill="none" stroke="#7cf0ff" stroke-width="1.5"/></svg>`;
  return el;
}

function svgLogo() {
  const el = h('div');
  el.innerHTML = `<svg viewBox="0 0 48 48" width="44" height="44"><defs><linearGradient id="lg" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#7cf0ff"/><stop offset="1" stop-color="#a37bff"/></linearGradient></defs>
    <path d="M24 4 L44 15 L24 26 L4 15 Z" fill="none" stroke="url(#lg)" stroke-width="2"/>
    <path d="M10 18v12l6 3.4V21.4M20 23.6V40l4 2 4-2V23.6M32 21.4v12L38 30V18" fill="none" stroke="url(#lg)" stroke-width="2" stroke-linejoin="round"/>
    <circle cx="35" cy="9" r="2.6" fill="#ffab4a"/></svg>`;
  return el.firstElementChild!;
}
