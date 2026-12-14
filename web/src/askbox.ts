import { api } from './api';
import { h, skeleton } from './util';
import { view } from './view';

// Analytics' question box: ask about usage, sessions, models, tokens or tools in plain words, and
// a model answers from the page's numbers (server/askanalytics.mjs). It only answers: work goes
// in the task box on the home page. Built once and kept across tab switches and redraws, so the
// typed question and the answers stay put.
type Turn = { q: string; a?: string; err?: string };
const EXAMPLES = ['Which project used the most this week?', 'Why was yesterday so expensive?', 'How is my cache hit rate?'];

export class AskBox {
  el: HTMLElement;
  private input: HTMLInputElement;
  private btn: HTMLButtonElement;
  private list: HTMLElement;
  private turns: Turn[] = [];
  private busy = false;

  constructor() {
    this.input = h('input', { class: 'an-ask-in', type: 'text', maxlength: '1000', autocomplete: 'off',
      placeholder: 'Ask about your usage, sessions, models, tokens or tools…', 'aria-label': 'Ask about the analytics' });
    this.btn = h('button', { class: 'an-ask-go', type: 'submit' }, 'Ask');
    this.list = h('div', { class: 'an-ask-list', 'aria-live': 'polite' });
    const form = h('form', { class: 'an-ask-bar', onsubmit: (e: Event) => { e.preventDefault(); this.ask(this.input.value); } }, this.input, this.btn);
    this.el = h('section', { class: 'an-ask' }, form, this.list);
    this.draw();
  }

  private async ask(raw: string) {
    const q = raw.trim();
    if (!q || this.busy) return;
    this.busy = true;
    const t: Turn = { q };
    this.turns.unshift(t);
    this.turns.length = Math.min(this.turns.length, 5);
    this.input.value = '';
    this.draw();
    try { t.a = await api.askAnalytics(q, view.mode()); } catch (e: any) { t.err = e?.message || 'failed'; }
    this.busy = false;
    this.draw();
    this.input.focus({ preventScroll: true });
  }

  private draw() {
    this.btn.disabled = this.busy;
    this.list.replaceChildren();
    if (!this.turns.length) {
      this.list.append(h('div', { class: 'an-ask-hints' }, h('span', {}, 'Try:'),
        ...EXAMPLES.map(x => h('button', { class: 'chip an-ask-hint', type: 'button', onclick: () => this.ask(x) }, x))));
      return;
    }
    for (const t of this.turns) {
      this.list.append(h('div', { class: 'an-ask-turn' },
        h('p', { class: 'an-ask-q' }, t.q),
        t.a ? h('p', { class: 'an-ask-a' }, t.a)
          : t.err ? h('p', { class: 'an-ask-a err' }, 'Couldn’t answer: ' + t.err)
          : skeleton(2, 'Reading the numbers')));
    }
  }
}
