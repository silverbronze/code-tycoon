// What the overview shows (the Customize menu) and the unit usage is shown in.
//
// Preferences live on the server (kv `view-prefs`, /api/prefs) so every device, the phone and
// app.codetycoon.dev included, shows the same page; a change made on one is broadcast to the rest.
//
// Usage: people on a subscription see "% of your week" (server/planshare.mjs), people on an API
// key see dollars. `cost()` turns an API-equivalent dollar amount into whichever applies, so a
// number from the coaching panel and one on a project card are always in the same unit.
import { api, live, type PlanUsage } from './api';
import { h, money } from './util';

export type Prefs = {
  usage: 'auto' | 'plan' | 'api';
  sections: { board: boolean; projects: boolean; folders: boolean; backup: boolean; coach: boolean };
  card: { usage: boolean; spark: boolean; path: boolean; counts: boolean; cost: boolean; quality: boolean; sync: boolean };
};
const DEFAULTS: Prefs = {
  usage: 'auto',
  sections: { board: true, projects: true, folders: true, backup: true, coach: true },
  card: { usage: true, spark: true, path: true, counts: false, cost: false, quality: false, sync: false },
};

function merge(p: any): Prefs {
  const o = p && typeof p === 'object' ? p : {};
  return {
    usage: ['auto', 'plan', 'api'].includes(o.usage) ? o.usage : DEFAULTS.usage,
    sections: { ...DEFAULTS.sections, ...(o.sections || {}) },
    card: { ...DEFAULTS.card, ...(o.card || {}) },
  };
}

class View {
  prefs: Prefs = merge(null);
  plan: PlanUsage | null = null;
  private subs: (() => void)[] = [];
  private loaded = false;

  constructor() {
    live.on(m => { if (m.type === 'prefs') { this.prefs = merge(m.prefs); this.emit(); } });
  }
  load() {
    if (this.loaded) return;
    this.loaded = true;
    api.prefs().then(p => { this.prefs = merge(p); this.emit(); }).catch(() => {});
    // pages other than the overview (which passes it along with the projects) fetch it themselves
    if (!this.plan) api.plan().then(p => this.setPlan(p)).catch(() => {});
  }
  on(f: () => void) { this.subs.push(f); return () => { this.subs = this.subs.filter(x => x !== f); }; }
  private emit() { for (const f of this.subs) f(); }

  async set(change: (p: Prefs) => void) {
    change(this.prefs);
    this.emit();
    try { await api.setPrefs(this.prefs); } catch {}
  }
  setPlan(p: PlanUsage | null | undefined) {
    if (!p) return;
    const before = this.mode() + ':' + (this.plan?.perDollar ?? '');
    this.plan = p;
    if (before !== this.mode() + ':' + (p.perDollar ?? '')) this.emit();
  }
  // 'plan': show shares of the weekly limit; 'api': dollars
  mode(): 'plan' | 'api' {
    if (this.prefs.usage === 'api') return 'api';
    const can = this.plan?.mode === 'plan' && !!this.plan.perDollar;
    return can ? 'plan' : 'api';
  }
}
export const view = new View();

// A share of the week: "12%", "0.4%", "1.3 weeks" (a 30-day figure can pass a whole week)
export function pctOfWeek(p: number) {
  if (p >= 100) return `${(p / 100).toFixed(1)} weeks`;
  return p >= 10 ? `${Math.round(p)}%` : p >= 1 ? `${p.toFixed(1).replace(/\.0$/, '')}%` : p >= 0.05 ? `${p.toFixed(1)}%` : '<0.1%';
}
// An API-equivalent dollar amount in the unit the person uses.
export function cost(dollars: number) {
  view.load(); // pages that never loaded it (project page, history) fetch the plan once
  const pd = view.plan?.perDollar;
  return view.mode() === 'plan' && pd ? pctOfWeek(dollars * pd) : money(dollars);
}
// the label after an amount: "of week" or "API-equiv."
export const costLabel = () => view.mode() === 'plan' ? 'of week' : 'API-equiv.';
// what an amount is, for tooltips
export const costTip = (what: string) => view.mode() === 'plan' ? `Share of your weekly plan limit: ${what}` : `API-equivalent cost: ${what}`;
// in a sentence: "12% of a week’s limit", "1.3 weeks of your plan limit", "$41 at API prices"
export function amount(dollars: number) {
  const pd = view.plan?.perDollar;
  if (view.mode() !== 'plan' || !pd) return `${money(dollars)} at API prices`;
  const p = dollars * pd;
  return p >= 100 ? `${(p / 100).toFixed(1)} weeks of your plan limit` : `${pctOfWeek(p)} of a week’s limit`;
}
export function unitNote() {
  const p = view.plan;
  if (view.mode() === 'plan' && p?.perDollar) {
    return `Shares of your weekly plan limit (${p.percent}% used so far this week), worked out from what each call would cost at API prices: 1% of the week ≈ ${money(1 / p.perDollar)} of calls. Chat on claude.ai also counts toward the limit, so these are upper bounds.`;
  }
  return 'Amounts are API list prices. A subscription is not billed per token, but the same tokens count against its usage limits.';
}

// ------------------------------------------------------------------ Customize menu

const SECTION_LABEL: [keyof Prefs['sections'], string, string][] = [
  ['board', 'Tasks', 'The task box and the to-do of what sessions need from you'],
  ['projects', 'Projects', 'Your tracked projects and other projects with Claude Code history'],
  ['folders', 'Other folders', 'Folders sessions ran in that aren’t projects (scripted runs, folders inside a project, …)'],
  ['backup', 'Backup', 'What would be lost if this disk died'],
  ['coach', 'Working with Claude', 'How sessions use context and cache, and what other habits would save'],
];
const CARD_LABEL: [keyof Prefs['card'], string, string][] = [
  ['usage', 'Usage', 'Share of your weekly limit this week (dollars with an API key)'],
  ['spark', 'Activity', 'Prompts per day over the last 14 days'],
  ['path', 'Folder path', ''],
  ['counts', 'Conversations and prompts', 'How many Claude Code conversations ran here, and how many prompts you typed in them'],
  ['cost', 'API-equivalent dollars', 'What the last 14 days would cost at API list prices'],
  ['quality', 'This week vs last', 'Cost per landed task, share that reached a commit, rework, and how long replies waited for you'],
  ['sync', 'Git sync details', 'The switch, Sync now and the last pull or push (problems always show)'],
];

let menu: HTMLElement | null = null;
function closeMenu() { menu?.remove(); menu = null; document.removeEventListener('mousedown', outside, true); document.removeEventListener('keydown', onKey, true); }
function outside(e: MouseEvent) { if (menu && !menu.contains(e.target as Node) && !(e.target as HTMLElement).closest?.('.vw-open')) closeMenu(); }
function onKey(e: KeyboardEvent) { if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); } }

function renderMenu(anchor: HTMLElement) {
  if (!menu) return;
  const p = view.prefs;
  const check = (on: boolean, label: string, tip: string, flip: (p: Prefs) => void) =>
    h('label', { class: 'vw-row', title: tip }, h('input', { type: 'checkbox', checked: on, onchange: () => { view.set(flip); renderMenu(anchor); } }), h('span', {}, label, tip ? h('small', {}, tip) : null));
  const plan = view.plan?.mode === 'plan';
  menu.replaceChildren(
    h('div', { class: 'vw-h' }, 'Show usage as'),
    h('div', { class: 'vw-seg' }, ...([['auto', plan ? 'Auto (% of plan)' : 'Auto (dollars)'], ['plan', '% of plan'], ['api', 'API dollars']] as [Prefs['usage'], string][])
      .map(([v, l]) => h('button', { class: p.usage === v ? 'on' : '', disabled: v === 'plan' && !plan, title: v === 'plan' && !plan ? 'No subscription login found: Claude Code here runs on an API key' : '',
        onclick: () => { view.set(x => { x.usage = v; }); renderMenu(anchor); } }, l))),
    h('div', { class: 'vw-h' }, 'Sections'),
    ...SECTION_LABEL.map(([k, l, t]) => check(p.sections[k], l, t, x => { x.sections[k] = !x.sections[k]; })),
    h('div', { class: 'vw-h' }, 'On each project card'),
    ...CARD_LABEL.map(([k, l, t]) => check(p.card[k], l, t, x => { x.card[k] = !x.card[k]; })),
    h('p', { class: 'vw-note' }, 'Saved for all your devices.'));
}

export function customizeButton() {
  const b = h('button', { class: 'chip st-open vw-open', 'aria-haspopup': 'true', title: 'Choose what the overview shows',
    onclick: () => {
      if (menu) return closeMenu();
      view.load();
      menu = h('div', { class: 'vw-menu', role: 'dialog', 'aria-label': 'Customize the overview' });
      document.body.appendChild(menu);
      const r = b.getBoundingClientRect();
      menu.style.top = `${Math.max(8, r.bottom + 6)}px`;
      menu.style.right = `${Math.max(8, innerWidth - r.right)}px`;
      renderMenu(b);
      document.addEventListener('mousedown', outside, true);
      document.addEventListener('keydown', onKey, true);
    } }, 'Customize');
  return b;
}
