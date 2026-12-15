// The model and effort picker on the prompt boxes: the CLIs' own /model and /effort in one popup.
// A button names what the task runs on ("Opus 5.5 · High"); the popup lists every installed CLI's
// models and the levels the chosen one takes. It sits on <body> (position: fixed), so a redraw of
// the page under it leaves it open.
import { h } from './util';
import { choiceLabel, choiceModel, effortLabel, parseRemembered, projectLabel, runsAt, type ModelChoice, type ModelData, type ModelOption } from './modelchoice';
import './modelpick.css';

const lsGet = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch {} };
const MODEL_KEY = 'vz-board-model', EFFORT_KEY = 'vz-board-efforts';
const remembered = () => parseRemembered(lsGet(MODEL_KEY), lsGet(EFFORT_KEY));
// the new-task boxes' choice (voice tasks use it too)
export function rememberedChoice(): ModelChoice {
  const r = remembered();
  return { model: r.model || null, effort: r.efforts[r.model] || null };
}
function remember(c: ModelChoice) {
  const r = remembered(), k = c.model || '';
  if (c.effort) r.efforts[k] = c.effort; else delete r.efforts[k];
  lsSet(MODEL_KEY, k); lsSet(EFFORT_KEY, JSON.stringify(r.efforts));
}

let openPop: { el: HTMLElement; close: () => void } | null = null;

// The popup. onChange runs on every pick; it stays open, so a model and its level go in one visit.
function popup(anchor: HTMLElement, data: () => ModelData | null, start: ModelChoice, onChange: (c: ModelChoice) => void, effortFor?: (model: string | null) => string | null) {
  openPop?.close();
  let cur = { ...start };
  const older = new Set<string>();
  const el = h('div', { class: 'mp-pop', role: 'dialog', 'aria-label': 'Model and effort' });
  const pick = (c: ModelChoice) => { cur = c; onChange(cur); draw(); };
  const draw = () => {
    const d = data();
    if (!d) return;
    // the redraw replaces the button just pressed: keep the keyboard where it was
    const focus = (document.activeElement as HTMLElement | null)?.closest?.('.mp-pop') ? (document.activeElement as HTMLElement).dataset.f : null;
    const top = el.querySelector('.mp-list')?.scrollTop || 0;
    const row = (id: string | null, label: string, desc?: string | null) => {
      const on = cur.model === id;
      return h('button', { type: 'button', class: 'mp-row' + (on ? ' on' : ''), 'aria-pressed': String(on), 'data-f': 'm:' + (id || ''),
        // a level picked earlier for that model comes back with it
        onclick: () => pick({ model: id, effort: effortFor ? effortFor(id) : cur.effort }) },
        h('span', { class: 'mp-name' }, label), desc ? h('span', { class: 'mp-desc' }, desc) : null);
    };
    const group = (g: { id: string; label: string; cli: string }) => {
      const mine = d.models.filter(m => (m.prov || d.groups[0]?.id) === g.id), old = mine.filter(m => m.more);
      const show = older.has(g.id) || old.some(m => m.id === cur.model), opt = (m: ModelOption) => row(m.id, m.label, m.desc);
      return [h('div', { class: 'mp-h' }, `${g.label} · ${g.cli}`), ...mine.filter(m => !m.more).map(opt), ...(show ? old.map(opt) : []),
        old.length && !show ? h('button', { type: 'button', class: 'mp-more', 'data-f': 'old:' + g.id, onclick: () => { older.add(g.id); draw(); } }, `${old.length} older models`) : null];
    };
    const m = choiceModel(d, cur), at = runsAt(d, cur);
    const chip = (id: string | null, label: string, on: boolean) => h('button', { type: 'button', class: 'mp-eff' + (on ? ' on' : ''), 'aria-pressed': String(on), 'data-f': 'e:' + (id || ''),
      onclick: () => pick({ ...cur, effort: id }) }, label);
    const cli = d.groups.find(g => g.id === m.prov)?.cli;
    const says = cur.effort ? m.efforts.find(e => e.id === at)?.desc : `The level ${cli || 'the CLI'} is set to${m.effort ? ' for this model' : ''}`;
    el.replaceChildren(
      h('div', { class: 'mp-list' }, row(null, projectLabel(d.project), 'What the project’s latest session ran on'), ...d.groups.flatMap(group)),
      h('div', { class: 'mp-foot' }, h('div', { class: 'mp-h' }, 'Effort'),
        m.efforts.length ? [h('div', { class: 'mp-effs', role: 'group', 'aria-label': 'Effort' },
          chip(null, m.effort ? `Default (${effortLabel(m.effort).toLowerCase()})` : 'Default', !cur.effort),
          ...m.efforts.map(e => chip(e.id, effortLabel(e.id), !!cur.effort && e.id === at))),
          h('div', { class: 'mp-desc' }, says || '')]
          : h('div', { class: 'mp-desc' }, m.prov === 'gemini' ? 'Gemini CLI has no effort setting.' : `${m.label || 'This model'} has no effort setting.`)));
    el.querySelector('.mp-list')!.scrollTop = top;
    if (focus != null) el.querySelector<HTMLElement>(`[data-f="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
    place();
  };
  // under the button, or above it when there is more room there
  const place = () => {
    if (!anchor.isConnected) return; // redrawn under the popup: it stays where it was
    const r = anchor.getBoundingClientRect(), w = Math.min(400, innerWidth - 16), up = innerHeight - r.bottom < 380 && r.top > innerHeight - r.bottom;
    Object.assign(el.style, { width: w + 'px', left: Math.max(8, Math.min(r.left, innerWidth - w - 8)) + 'px',
      top: up ? 'auto' : r.bottom + 6 + 'px', bottom: up ? innerHeight - r.top + 6 + 'px' : 'auto',
      maxHeight: Math.max(200, Math.min(560, (up ? r.top : innerHeight - r.bottom) - 14)) + 'px' });
  };
  const away = (e: Event) => { const t = e.target as Node; if (!el.contains(t) && !anchor.contains(t)) close(); };
  const key = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); if (anchor.isConnected) anchor.focus({ preventScroll: true }); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const all = [...el.querySelectorAll<HTMLElement>('button')], i = all.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    e.preventDefault();
    all[Math.max(0, Math.min(all.length - 1, i + (e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1)))].focus();
  };
  // the page moved under it: follow the button (a timed redraw may scroll by itself), and close
  // once the button is off screen
  const gone = (e: Event) => {
    if (el.contains(e.target as Node) || !anchor.isConnected) return;
    const r = anchor.getBoundingClientRect();
    if (r.bottom < 0 || r.top > innerHeight) close(); else place();
  };
  const close = () => {
    if (openPop?.el !== el) return;
    openPop = null; el.remove();
    removeEventListener('pointerdown', away, true); removeEventListener('scroll', gone, true);
    removeEventListener('resize', close); removeEventListener('hashchange', close);
    anchor.setAttribute('aria-expanded', 'false');
  };
  el.addEventListener('keydown', key);
  addEventListener('pointerdown', away, true); addEventListener('scroll', gone, true);
  addEventListener('resize', close); addEventListener('hashchange', close);
  document.body.append(el);
  openPop = { el, close };
  anchor.setAttribute('aria-expanded', 'true');
  draw();
  el.querySelector<HTMLElement>('.mp-row.on')?.focus({ preventScroll: true });
}

const label = (b: HTMLElement, d: ModelData | null, c: ModelChoice) => {
  const text = d ? choiceLabel(d, c) : 'Project’s model';
  const s = b.firstElementChild as HTMLElement;
  if (s.textContent !== text) s.textContent = text;
};
const button = (scope: string) => h('button', { type: 'button', class: 'mp-btn', title: 'The model and effort level it runs on' + (scope ? `\n(${scope})` : ''), 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }, h('span', {}, 'Project’s model')) as HTMLButtonElement;

// A new-task box's picker, kept per browser. data() is read on every draw: call paint() when it changed.
export function modelPick(data: () => ModelData | null) {
  const el = button('for the tasks you add here');
  // a remembered model whose CLI is gone (or no longer offers it) is not used
  const value = (): ModelChoice => {
    const c = rememberedChoice(), d = data();
    return c.model && d && !d.models.some(m => m.id === c.model) ? { model: null, effort: remembered().efforts[''] || null } : c;
  };
  const paint = () => label(el, data(), value());
  el.onclick = () => {
    if (openPop && el.getAttribute('aria-expanded') === 'true') return openPop.close();
    if (data()) popup(el, data, value(), c => { remember(c); paint(); }, m => remembered().efforts[m || ''] || null);
  };
  paint();
  return { el, value, paint };
}

// A task's own picker: the choice lives on the server, each pick is sent by onChange.
export function taskModelPick(d: ModelData, c: ModelChoice, onChange: (c: ModelChoice) => void, o: { disabled?: boolean; scope?: string } = {}) {
  const el = button(o.scope || '');
  el.disabled = !!o.disabled;
  label(el, d, c);
  el.onclick = () => { if (openPop && el.getAttribute('aria-expanded') === 'true') openPop.close(); else popup(el, () => d, c, onChange); };
  return el;
}
