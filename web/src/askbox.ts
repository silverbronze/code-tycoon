import { h } from './util';
import { BoardPanel } from './board';
import { showEl } from './motion';

// Analytics' question box: the home page's task box and list (board.ts), showing only what was
// asked here. A question or a task runs as a board task under the project name "Analytics", in a
// session that has this page's numbers (server/board.mjs setAnalytics, askanalytics.mjs), so it
// keeps running when the page is left, takes follow-ups and is listed on the home page too. Built
// once and kept across tab switches and redraws, so what is typed stays put.
const EXAMPLES = ['Which project used the most this week?', 'Why was yesterday so expensive?', 'How is my cache hit rate?'];

export class AskBox {
  el: HTMLElement;
  private hints = h('div', { class: 'an-ask-hints' }, h('span', {}, 'Try:'),
    ...EXAMPLES.map(x => h('button', { class: 'chip an-ask-hint', type: 'button', onclick: () => this.board.add(x) }, x)));
  board = new BoardPanel({ phone: true, analytics: true, onChange: () => { showEl(this.hints, !this.board.count, 'flex'); } });

  constructor() {
    const open = () => this.el.classList.remove('fold');
    this.el = h('section', { class: 'an-ask fold', onfocusin: open, ondrop: open }, this.board.el, this.hints);
  }
  dispose() { this.board.dispose(); }
}
