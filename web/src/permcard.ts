// The approval prompt, as Claude Code shows it in VS Code: the command (editable), the diff, the
// plan or the question, then Yes / Yes, allow … for … / No / "Tell Claude what to do instead".
// Keys: 1 2 3, arrows, Enter, Esc = No. Used by the to-do (board.ts) and above the prompt box of a
// session's page (chat.ts). Built once and kept between redraws, so what is typed in it stays.
import './permcard.css';
import type { PermRequest, PermAnswer } from './api';
import { h } from './util';
import { DEST, alwaysLabel } from './permlabel';

const DEST_KEY = 'vz-perm-dest';
type Kid = Node | string | null;

export class PermCard {
  el: HTMLElement;
  private left = h('span', {});
  private err = h('div', { class: 'pm-err', role: 'alert' });
  private buttons: HTMLButtonElement[] = [];
  private instead!: HTMLTextAreaElement;
  private cmd: HTMLTextAreaElement | null = null;
  private dest = 'localSettings';
  private picks: Set<string>[] = [];
  private others: HTMLInputElement[] = [];
  private sent = false;

  constructor(public p: PermRequest, private send: (b: PermAnswer) => void) {
    try { const d = localStorage.getItem(DEST_KEY); if (DEST.some(x => x[0] === d)) this.dest = d!; } catch {}
    this.el = h('div', { class: 'pm', tabindex: '0', role: 'group', 'aria-label': p.head.join(''), onkeydown: (e: KeyboardEvent) => this.key(e) }) as HTMLElement;
    this.build();
  }
  // the second source of the same request may bring the suggested rule a moment later
  update(p: PermRequest) {
    const more = p.suggestions.length !== this.p.suggestions.length;
    this.p = p;
    if (more && !this.edited() && !this.instead.value) this.build();
    this.tick();
  }
  fail(msg: string) { this.sent = false; this.err.textContent = msg; }
  focus() { this.el.focus({ preventScroll: true }); }

  private edited() { return !!this.cmd && this.cmd.value !== this.p.cmd; }
  private tick() {
    const s = Math.max(0, Math.round((this.p.until - Date.now()) / 1000));
    const t = s > 3600 ? '' : ` · waits ${s >= 90 ? Math.round(s / 60) + ' min' : s + ' s'} more` + (this.p.owner.kind === 'session' ? ', then only the session’s own window asks' : '');
    if (this.left.textContent !== t) this.left.textContent = t;
  }
  private go(b: PermAnswer) { if (this.sent) return; this.sent = true; this.err.textContent = ''; this.send(b); }
  private yes(choice: 'yes' | 'always' | 'bypass') {
    this.go({ choice, ...(choice === 'always' ? { dest: this.dest } : {}), ...(this.edited() ? { command: this.cmd!.value } : {}) });
  }
  private no() { const text = this.instead.value.trim(); this.go({ choice: 'no', ...(text ? { text } : {}) }); }

  private button(cls: string, act: () => void, ...label: Kid[]) {
    const b = h('button', { class: 'pm-b ' + cls, onclick: act }, h('span', { class: 'pm-n', 'aria-hidden': 'true' }, String(this.buttons.length + 1)), h('span', {}, ...label)) as HTMLButtonElement;
    this.buttons.push(b);
    return b;
  }
  private build() {
    const p = this.p, plan = p.kind === 'plan', q = p.questions;
    this.buttons = []; this.cmd = null;
    const body = this.body();
    if (q) this.button('go', () => this.answer(), q.length > 1 ? 'Submit answers' : 'Submit answer');
    else this.button('go', () => this.yes('yes'), plan ? 'Yes, and auto-accept edits' : 'Yes');
    if (plan) this.button('', () => this.yes('always'), 'Yes, and manually approve edits');
    else if (!q && p.suggestions.length) this.always();
    this.button('', () => this.no(), plan ? 'No, keep planning' : 'No');
    this.instead = h('textarea', { class: 'pm-in', rows: 1, placeholder: 'Tell Claude what to do instead', 'aria-label': 'Tell Claude what to do instead',
      onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); e.stopPropagation(); this.no(); } } }) as HTMLTextAreaElement;
    this.el.replaceChildren(h('div', { class: 'pm-h' }, p.head[0], p.head[1] ? h('span', { class: 'pm-path', title: p.path || '' }, p.head[1]) : null, p.head[2]),
      p.why ? h('div', { class: 'pm-why' }, p.why) : '', ...body, h('div', { class: 'pm-acts' }, ...this.buttons, this.instead), this.err,
      h('div', { class: 'pm-foot' }, 'Esc to cancel', this.left, p.canBypass ? h('button', { class: 'pm-link', title: 'Yes, and nothing more is asked here: switches to Bypass permissions', onclick: () => this.yes('bypass') }, 'Bypass permissions from here on') : null));
    this.check(); this.tick();
  }
  // "Yes, allow npm test * for this project (just you)": a click on the place changes it
  private always() {
    const l = alwaysLabel(this.p.suggestions);
    if (!l.place) { this.button('', () => this.yes('always'), l.before); return; }
    const place = h('span', { class: 'pm-dest' });
    const show = () => { const d = DEST.find(x => x[0] === this.dest)!; place.textContent = d[1]; place.title = d[2] + '. Click to change (or ← →)'; };
    const turn = (n: number) => { this.dest = DEST[(DEST.findIndex(x => x[0] === this.dest) + n + DEST.length) % DEST.length][0]; try { localStorage.setItem(DEST_KEY, this.dest); } catch {} show(); };
    place.addEventListener('click', (e: Event) => { e.stopPropagation(); turn(1); });
    show();
    this.button('', () => this.yes('always'), l.before, place, l.after).addEventListener('keydown', e => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); turn(e.key === 'ArrowRight' ? 1 : -1); } });
  }
  private body(): Node[] {
    const p = this.p;
    if (p.cmd) {
      this.cmd = h('textarea', { class: 'pm-code', rows: Math.min(10, p.cmd.split('\n').reduce((n, l) => n + 1 + Math.floor(l.length / 90), 0)), 'aria-label': 'The command', title: 'You can edit it before allowing it' }) as HTMLTextAreaElement;
      this.cmd.value = p.cmd; this.cmd.spellcheck = false;
      return [this.cmd];
    }
    if (p.kind === 'edit') return [h('div', { class: 'pm-why' }, p.path || ''), h('pre', { class: 'pm-code pm-diff' }, ...(p.diff || '').split('\n').map(l => h('span', { class: l.startsWith('+ ') ? 'add' : l.startsWith('- ') ? 'del' : '' }, l + '\n')))];
    if (p.plan) {
      const box = h('div', { class: 'pm-plan' }, p.plan);
      // chat.ts has the Markdown renderer; loaded on demand, so the home page stays light
      import('./chat').then(m => { box.replaceChildren(...m.md(p.plan!)); box.classList.add('md'); }).catch(() => {});
      return [box];
    }
    return p.questions ? p.questions.map((q, i) => this.question(q, i)) : p.text ? [h('pre', { class: 'pm-code' }, p.text)] : [];
  }
  private question(q: NonNullable<PermRequest['questions']>[number], i: number) {
    const picked = this.picks[i] ||= new Set<string>();
    const other = h('input', { class: 'pm-in', type: 'text', placeholder: 'Other: type your own answer', 'aria-label': 'Your own answer',
      oninput: () => { if (!q.multi && other.value.trim()) { picked.clear(); paint(); } this.check(); },
      onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); this.answer(); } } }) as HTMLInputElement;
    other.value = this.others[i]?.value || '';
    this.others[i] = other;
    const opts = q.options.map(o => h('button', { class: 'pm-opt', role: q.multi ? 'checkbox' : 'radio', onclick: () => {
      if (q.multi) { if (!picked.delete(o.label)) picked.add(o.label); } else { picked.clear(); picked.add(o.label); other.value = ''; }
      paint(); this.check();
    } }, h('b', {}, o.label), o.description ? h('span', {}, o.description) : null, o.preview ? h('pre', { class: 'pm-code' }, o.preview) : null));
    const paint = () => opts.forEach((b, k) => b.setAttribute('aria-checked', String(picked.has(q.options[k].label))));
    paint();
    return h('div', { class: 'pm-q', role: q.multi ? 'group' : 'radiogroup', 'aria-label': q.question }, h('div', { class: 'pm-qt' }, q.header ? h('span', { class: 'pm-qh' }, q.header) : null, q.question), ...opts, other);
  }
  private answers() {
    return Object.fromEntries(this.p.questions!.map((q, i) => [q.question, [...q.options.map(o => o.label).filter(l => this.picks[i].has(l)), this.others[i].value.trim()].filter(Boolean).join(', ')]));
  }
  private check() { if (this.p.questions) this.buttons[0].disabled = Object.values(this.answers()).some(a => !a); }
  private answer() { if (!this.buttons[0].disabled) this.go({ choice: 'yes', answers: this.answers() }); }

  private key(e: KeyboardEvent) {
    if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Escape') { e.preventDefault(); if (e.target === this.cmd) this.focus(); else this.no(); return; }
    if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) return;
    const opts = [...this.el.querySelectorAll<HTMLElement>('.pm-opt')], n = Number(e.key);
    if (n >= 1 && n <= 9) {
      const list: HTMLElement[] = opts.length ? opts : [...this.buttons, this.instead], b = list[n - 1];
      if (b) { e.preventDefault(); if (b === this.instead) b.focus(); else b.click(); }
    } else if (e.key === 'Enter' && e.target === this.el) { e.preventDefault(); this.buttons[0].click(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const all: HTMLElement[] = [...opts, ...this.buttons, this.instead], i = all.indexOf(e.target as HTMLElement);
      all[(i + (e.key === 'ArrowDown' ? 1 : i < 0 ? 0 : -1) + all.length) % all.length].focus();
    }
  }
}
