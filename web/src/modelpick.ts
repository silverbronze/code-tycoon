// The model and effort picker on the prompt boxes: the CLIs' own /model and /effort in one popup.
// A button names the model a task runs on, its effort level drawn as a small bar; the popup lists
// every installed CLI's models and a bar to set the level: click, drag or arrow keys. It sits on <body> (position: fixed), so a redraw of
// the page under it leaves it open.
import { h } from './util';
import { slideIn } from './motion';
import { keepsWords } from './permswitch';
import { api } from './api';
import { buttonName, choiceLabel, choiceModel, noEffortNote, effortBar, effortLabel, parseRemembered, projectLabel, stepAt, stepKey, type ModelChoice, type ModelData, type ModelOption } from './modelchoice';
import './modelpick.css';
import { MAKER_ICON, makerOf } from './pickicons';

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
function popup(anchor: HTMLElement, given: () => ModelData | null, start: ModelChoice, onChange: (c: ModelChoice) => void, effortFor?: (model: string | null) => string | null) {
  openPop?.close();
  let cur = { ...start };
  // the lists again after a maker was connected here; the page's own copy catches up on its next load
  let fresh: ModelData | null = null;
  const data = () => fresh ? { ...fresh, project: given()?.project ?? fresh.project } : given();
  let connecting = false, connectMsg = '';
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
    const group = (g: { id: string; label: string; cli: string; note?: string }) => {
      const mine = d.models.filter(m => (m.prov || d.groups[0]?.id) === g.id), old = mine.filter(m => m.more);
      const show = older.has(g.id) || old.some(m => m.id === cur.model), opt = (m: ModelOption) => row(m.id, m.label, m.desc);
      const via = g.cli && g.id !== 'claude' && g.cli === 'Claude Code' ? `${g.label} · via Claude Code` : `${g.label} · ${g.cli}`;
      return [h('div', { class: 'mp-h' }, via), !mine.length && g.note ? h('div', { class: 'mp-note' }, g.note) : null, ...mine.filter(m => !m.more).map(opt), ...(show ? old.map(opt) : []),
        old.length && !show ? h('button', { type: 'button', class: 'mp-more', 'data-f': 'old:' + g.id, onclick: () => {
          const had = new Set([...el.querySelectorAll<HTMLElement>('.mp-row')].map(r => r.dataset.f));
          older.add(g.id); draw();
          [...el.querySelectorAll<HTMLElement>('.mp-row')].filter(r => !had.has(r.dataset.f)).forEach((r, i) => slideIn(r, Math.min(i, 8) * 40));
        } }, `${old.length} ${g.id === 'openrouter' ? 'more' : 'older'} models`) : null];
    };
    // OpenRouter: one key, pasted here, and every model it serves is in the list
    const offer = () => (d.offer || []).includes('openrouter') ? [h('div', { class: 'mp-h' }, 'OpenRouter · via Claude Code'), connecting ? connectForm() : h('button', { type: 'button', class: 'mp-more', 'data-f': 'connect',
      onclick: () => { connecting = true; draw(); el.querySelector<HTMLInputElement>('.mp-key')?.focus(); } }, 'Add an OpenRouter key')] : [];
    const connectForm = () => {
      const input = h('input', { class: 'mp-key', type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: 'sk-or-…', 'aria-label': 'OpenRouter key',
        onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); save(); } } }) as HTMLInputElement;
      const save = async () => {
        const key = input.value.trim();
        if (!key) return input.focus();
        connectMsg = '';
        try { fresh = await api.connectOpenRouter(key, null); connecting = false; dispatchEvent(new Event('vz-models')); }
        catch (e) { connectMsg = (e as Error).message; }
        draw();
      };
      return h('div', { class: 'mp-connect' }, h('div', { class: 'mp-desc' }, 'Paste a key from openrouter.ai/keys. It stays on this computer; tasks on these models run in Claude Code against OpenRouter and are billed there.'),
        h('div', { class: 'mp-keyrow' }, input, h('button', { type: 'button', class: 'mp-save', 'data-f': 'save', onclick: save }, 'Connect')),
        connectMsg ? h('div', { class: 'mp-desc mp-err' }, connectMsg) : null);
    };
    const m = choiceModel(d, cur), cli = d.groups.find(g => g.id === m.prov)?.cli;
    el.replaceChildren(
      // a phone: the popup stays open while a model and its level are picked, and fills most of the
      // screen, so it says how to shut it (the user, 2026-12-19); a mouse clicks beside it
      h('div', { class: 'mp-top' }, h('span', {}, 'Model and effort'), h('button', { type: 'button', class: 'mp-close', 'data-f': 'close', onclick: () => close() }, 'Done')),
      h('div', { class: 'mp-list' }, row(null, projectLabel(d.project), 'What the project’s latest session ran on'), ...d.groups.flatMap(group), ...offer()),
      h('div', { class: 'mp-foot' },
        m.efforts.length ? effort(d, cli || 'the CLI') : h('div', { class: 'mp-desc' }, noEffortNote(m.prov, m.label))));
    el.querySelector('.mp-list')!.scrollTop = top;
    if (focus != null) el.querySelector<HTMLElement>(`[data-f="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
    place();
  };
  // The effort bar: one step per level the model takes, filled up to the chosen one; a dot marks
  // the CLI's own setting. It paints itself, so a drag is never cut by a redraw.
  const effort = (d: ModelData, cli: string) => {
    const { levels, def } = effortBar(d, cur), steps = levels.map((_, i) => h('i', { style: `--k:${levels.length > 1 ? i / (levels.length - 1) : 1}` }));
    const bar = h('div', { class: 'mp-bar', role: 'slider', tabindex: '0', 'data-f': 'effort', 'aria-label': 'Effort', 'aria-valuemin': '1', 'aria-valuemax': String(levels.length) }, ...steps);
    const reset = h('button', { type: 'button', class: 'mp-reset', 'data-f': 'reset', title: `Back to the level ${cli} is set to`, onclick: () => { set(null); bar.focus({ preventScroll: true }); } }, 'Reset');
    if (def) steps[def - 1].classList.add('def');
    let n = 0;
    const paint = () => {
      n = effortBar(d, cur).n;
      steps.forEach((s, i) => s.classList.toggle('on', i < n));
      const name = n ? effortLabel(levels[n - 1].id) : 'Default';
      if (n) bar.setAttribute('aria-valuenow', String(n)); else bar.removeAttribute('aria-valuenow');
      bar.setAttribute('aria-valuetext', name);
      bar.title = [name, levels[n - 1]?.desc].filter(Boolean).join(': ') + (cur.effort ? '' : ` (what ${cli} is set to)`);
      bar.classList.toggle('own', !!cur.effort);
      reset.style.visibility = cur.effort ? 'visible' : 'hidden';
    };
    const set = (k: number | null) => {
      const id = k == null ? null : levels[k - 1].id;
      if (id === cur.effort) return;
      cur = { ...cur, effort: id }; paint();
      if (!dragging) onChange(cur);
    };
    let dragging = false, from: string | null = null;
    const at = (e: PointerEvent) => { const r = bar.getBoundingClientRect(); set(stepAt((e.clientX - r.left) / r.width, levels.length)); };
    bar.addEventListener('pointerdown', e => { if (e.button) return; from = cur.effort; dragging = true; bar.setPointerCapture(e.pointerId); at(e); });
    bar.addEventListener('pointermove', e => { if (dragging) at(e); });
    const up = () => { if (!dragging) return; dragging = false; if (cur.effort !== from) onChange(cur); }; // one save per drag
    bar.addEventListener('pointerup', up); bar.addEventListener('pointercancel', up);
    bar.addEventListener('keydown', e => {
      const k = stepKey(e.key, n, levels.length);
      if (k != null) { e.preventDefault(); e.stopPropagation(); set(k); }
    });
    paint();
    return [h('div', { class: 'mp-h' }, 'Effort', reset), bar, h('div', { class: 'mp-ends', 'aria-hidden': 'true' }, h('span', {}, 'Faster'), h('span', {}, 'Smarter'))];
  };
  // under the button, or above it when there is more room there
  const place = () => {
    if (!anchor.isConnected) return; // redrawn under the popup: it stays where it was
    // a phone: a sheet from the foot, as the project and permissions menus (permswitch.ts sheetHere)
    const sheet = typeof matchMedia === 'function' && matchMedia('(pointer: coarse) and (max-width: 600px)').matches && !anchor.closest('.ch-compose, .tp-bar');
    el.classList.toggle('sheet', sheet);
    if (sheet) { Object.assign(el.style, { width: '', left: '', top: '', bottom: '', maxHeight: '' }); return; }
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
  if (el.classList.contains('sheet') || !keepsWords(el, close)) el.querySelector<HTMLElement>('.mp-row.on')?.focus({ preventScroll: true });
}

const label = (b: HTMLElement, d: ModelData | null, c: ModelChoice) => {
  const text = d ? buttonName(d, c) : 'Model: default', s = b.firstElementChild as HTMLElement;
  if (s.textContent !== text) s.textContent = text;
  // on a phone: the logo of the company that makes the model (pickicons.css)
  const who = !d ? 'other' : c.model ? makerOf(c.model, choiceModel(d, c).prov, choiceModel(d, c).label) : makerOf(d.project?.id, d.project?.prov, d.project?.label);
  const ico = b.querySelector<HTMLElement>('.pk-ico')!;
  if (ico.dataset.who !== who) { ico.dataset.who = who; ico.innerHTML = MAKER_ICON[who]; }
  const { levels, n } = d ? effortBar(d, c) : { levels: [], n: 0 }, bar = b.querySelector('.mp-mini') as HTMLElement;
  const html = n ? levels.map((_, i) => `<b${i < n ? ' class="on"' : ''}></b>`).join('') : '';
  if (bar.innerHTML !== html) bar.innerHTML = html;
  const says = `${d ? choiceLabel(d, c) : text}\n${b.dataset.tip}`;
  if (b.title !== says) { b.title = says; b.setAttribute('aria-label', 'Model and effort: ' + (d ? choiceLabel(d, c) : text)); }
};
const button = (scope: string) => h('button', { type: 'button', class: 'mp-btn', 'data-tip': 'The model and effort level it runs on' + (scope ? ` (${scope})` : ''), 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }, h('span', {}, 'Model: default'), h('i', { class: 'mp-mini', 'aria-hidden': 'true' }), h('span', { class: 'pk-ico', 'aria-hidden': 'true' })) as HTMLButtonElement;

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
