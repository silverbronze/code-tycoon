// The approval prompt, as Claude Code shows it in VS Code: the command (editable), the diff, the
// plan or the question, then Yes / Yes, allow … for … / No / "Tell Claude what to do instead".
// Keys: 1 2 3, arrows, Enter, Esc = No. Used by the to-do (board.ts) and above the prompt box of a
// session's page (chat.ts). On a page with a message box of its own (`bar`) the card has no text
// boxes: "do this instead" and an answer in your own words come from that box, through tell().
// Built once and kept between redraws, so what is typed in it stays.
import './permcard.css';
import './conv.css';
import type { PermRequest, PermAnswer } from './api';
import { h } from './util';
import { isSend } from './enter';
import { md } from './md';
import { DEST, alwaysLabel } from './permlabel';
import { promptBox, isWritable, type PromptBox } from './promptbox';

const DEST_KEY = 'vz-perm-dest';
type Kid = Node | string | null;
// aim: the user wants to write the answer (text: the one he gave, to edit); changed: the box's hint may be another
export type CardBar = { aim: (text: string) => void; changed: () => void };

// Over the message box, when it isn't plain what it answers: which question, and the way to
// write to the session instead (other: null = nothing else can be sent now), and back.
export function aimLine(q: string | null, n: number, other: string | null, to: (answer: boolean) => void) {
  if (!n || q != null && n < 2 && !other) return null;
  return h('div', { class: 'pm-aim', 'data-key': 'aim' }, q != null ? [h('b', {}, 'Answering'), h('span', { title: q }, q)] : h('span', {}, 'What you write here is not an answer to what Claude asks above'),
    q == null ? h('button', { class: 'pm-link', onclick: () => to(true) }, 'Answer it here') : other ? h('button', { class: 'pm-link', onclick: () => to(false) }, other) : null);
}

export class PermCard {
  el: HTMLElement;
  private left = h('span', {});
  private err = h('div', { class: 'pm-err', role: 'alert' });
  private buttons: HTMLButtonElement[] = [];
  private instead: PromptBox | null = null;
  private cmd: HTMLTextAreaElement | null = null;
  private dest = 'localSettings';
  private picks: Set<string>[] = [];
  private others: HTMLInputElement[] = [];
  private sent = false;
  // with a bar: the answers in the user's own words, and the question the box answers
  private own: string[] = [];
  private paints: (() => void)[] = [];
  private atQ: number | null = null;
  private lastQ = 0;

  constructor(public p: PermRequest, private send: (b: PermAnswer) => void, private bar: CardBar | null = null) {
    try { const d = localStorage.getItem(DEST_KEY); if (DEST.some(x => x[0] === d)) this.dest = d!; } catch {}
    this.el = h('div', { class: 'pm', tabindex: '0', role: 'group', 'aria-label': p.head.join(''), onkeydown: (e: KeyboardEvent) => this.key(e) }) as HTMLElement;
    this.build();
  }
  // the second source of the same request may bring the suggested rule a moment later
  update(p: PermRequest) {
    const more = p.suggestions.length !== this.p.suggestions.length;
    this.p = p;
    if (more && !this.edited() && !this.instead?.value) this.build();
    this.tick();
  }
  fail(msg: string) { this.sent = false; this.err.textContent = msg; }
  focus() { this.el.focus({ preventScroll: true }); }
  // the question the message box answers now, named when there are several
  get asking() { const q = this.p.questions; return q && q.length > 1 ? q[this.at].question : ''; }
  private get at() {
    if (this.atQ != null) return this.atQ;
    const i = Object.values(this.answers()).findIndex(a => !a);
    return i < 0 ? this.lastQ : i;
  }
  // the message box was sent: the answer to its question, or what to do instead
  tell(text: string) {
    const q = this.p.questions;
    if (!q) { this.go({ choice: 'no', text }); return; }
    const i = this.at;
    this.own[i] = text; if (!q[i].multi) this.picks[i].clear();
    this.atQ = null; this.lastQ = i;
    this.paints[i](); this.check(); this.answer(); // sent once every question has its answer
  }

  private edited() { return !!this.cmd && this.cmd.value !== this.p.cmd; }
  private tick() {
    const s = Math.max(0, Math.round((this.p.until - Date.now()) / 1000));
    const t = s > 3600 ? '' : `waits ${s >= 90 ? Math.round(s / 60) + ' min' : s + ' s'} more` + (this.p.owner.kind === 'session' ? ', then only the session’s own window asks' : '');
    if (this.left.textContent !== t) this.left.textContent = t;
  }
  private go(b: PermAnswer) { if (this.sent) return; this.sent = true; this.err.textContent = ''; this.send(b); }
  private yes(choice: 'yes' | 'always' | 'bypass') {
    this.go({ choice, ...(choice === 'always' ? { dest: this.dest } : {}), ...(this.edited() ? { command: this.cmd!.value } : {}) });
  }
  private no() { const text = this.instead?.value.trim(); this.go({ choice: 'no', ...(text ? { text } : {}) }); }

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
    this.instead = this.bar ? null : promptBox({ class: 'pm-in', placeholder: 'Tell Claude what to do instead', 'aria-label': 'Tell Claude what to do instead',
      onkeydown: (e: KeyboardEvent) => { if (isSend(e)) { e.preventDefault(); e.stopPropagation(); this.no(); } } });
    this.el.replaceChildren(h('div', { class: 'pm-h' }, p.head[0], p.head[1] ? h('span', { class: 'pm-path', title: p.path || '' }, p.head[1]) : null, p.head[2]),
      p.why ? h('div', { class: 'pm-why' }, p.why) : '', ...body, h('div', { class: 'pm-acts' }, ...this.buttons, this.instead || ''), this.err,
      h('div', { class: 'pm-foot' }, h('span', { class: 'pm-esc' }, 'Esc to cancel'), this.left, p.canBypass ? h('button', { class: 'pm-link', title: 'Yes, and nothing more is asked here: switches to Bypass permissions', onclick: () => this.yes('bypass') }, 'Bypass permissions from here on') : null));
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
      box.replaceChildren(...md(p.plan)); box.classList.add('md');
      return [box];
    }
    return p.questions ? p.questions.map((q, i) => this.question(q, i)) : p.text ? [h('pre', { class: 'pm-code' }, p.text)] : [];
  }
  private question(q: NonNullable<PermRequest['questions']>[number], i: number) {
    const picked = this.picks[i] ||= new Set<string>();
    const other = this.bar ? null : h('input', { class: 'pm-in', type: 'text', placeholder: 'Other: type your own answer', 'aria-label': 'Your own answer',
      oninput: () => { if (!q.multi && other!.value.trim()) { picked.clear(); paint(); } this.check(); },
      onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); this.answer(); } } }) as HTMLInputElement;
    if (other) { other.value = this.others[i]?.value || ''; this.others[i] = other; }
    // the row that stands for the message box: a click writes there, or takes a given answer back to edit
    const mine = !this.bar ? null : h('button', { class: 'pm-opt pm-mine', role: q.multi ? 'checkbox' : 'radio', onclick: () => {
      const had = this.own[i] || ''; this.own[i] = ''; this.atQ = this.lastQ = i; paint(); this.check(); this.bar!.aim(had);
    } });
    const opts = q.options.map(o => h('button', { class: 'pm-opt', role: q.multi ? 'checkbox' : 'radio', onclick: () => {
      if (q.multi) { if (!picked.delete(o.label)) picked.add(o.label); } else { picked.clear(); picked.add(o.label); if (other) other.value = ''; this.own[i] = ''; }
      this.atQ = null; this.lastQ = i;
      paint(); this.check(); this.bar?.changed();
    } }, h('b', {}, o.label), o.description ? h('span', {}, o.description) : null, o.preview ? h('pre', { class: 'pm-code' }, o.preview) : null));
    const paint = () => {
      opts.forEach((b, k) => b.setAttribute('aria-checked', String(picked.has(q.options[k].label))));
      const own = this.own[i];
      mine?.setAttribute('aria-checked', String(!!own));
      mine?.replaceChildren(h('b', {}, own ? 'Your answer' : 'Other'), h('span', {}, own || 'Write it in the box below'));
    };
    this.paints[i] = paint;
    paint();
    return h('div', { class: 'pm-q', role: q.multi ? 'group' : 'radiogroup', 'aria-label': q.question }, h('div', { class: 'pm-qt' }, q.header ? h('span', { class: 'pm-qh' }, q.header) : null, q.question), ...opts, other || mine!);
  }
  private answers() {
    return Object.fromEntries(this.p.questions!.map((q, i) => [q.question, [...q.options.map(o => o.label).filter(l => this.picks[i].has(l)), this.others[i]?.value.trim() || this.own[i] || ''].filter(Boolean).join(', ')]));
  }
  private check() { if (this.p.questions) this.buttons[0].disabled = Object.values(this.answers()).some(a => !a); }
  private answer() { if (!this.buttons[0].disabled) this.go({ choice: 'yes', answers: this.answers() }); }

  private key(e: KeyboardEvent) {
    if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Escape') { e.preventDefault(); if (e.target === this.cmd) this.focus(); else this.no(); return; }
    if (isWritable(e.target) || e.target instanceof HTMLInputElement) return;
    const opts = [...this.el.querySelectorAll<HTMLElement>('.pm-opt')], n = Number(e.key);
    if (n >= 1 && n <= 9) {
      const list: HTMLElement[] = opts.length ? opts : [...this.buttons, ...(this.instead ? [this.instead] : [])], b = list[n - 1];
      if (b) { e.preventDefault(); if (b === this.instead) b.focus(); else b.click(); }
    } else if (e.key === 'Enter' && e.target === this.el) { e.preventDefault(); this.buttons[0].click(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const all: HTMLElement[] = [...opts, ...this.buttons, ...(this.instead ? [this.instead] : [])], i = all.indexOf(e.target as HTMLElement);
      all[(i + (e.key === 'ArrowDown' ? 1 : i < 0 ? 0 : -1) + all.length) % all.length].focus();
    }
  }
}
