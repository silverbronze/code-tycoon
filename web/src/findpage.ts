// #/search: the search over every session as a page of its own. The full app has it in its sidebar and
// on the phone's home; analytics alone has neither.
import './reader.css';
import { live } from './core';
import { h } from './util';
import { goBack } from './nav';
import { isPhone } from './phonemq';
import { Place } from './place';
import { ChatSearch } from './chatsearch';

export class FindPage {
  root: HTMLElement;
  private place: Place;
  private search = new ChatSearch({ name: 'page', onToggle: () => {}, onDraw: () => this.place?.back() });
  constructor(parent: HTMLElement) {
    this.root = h('div', { class: 'reader', role: 'main' },
      h('header', { class: 'rd-top' }, h('a', { class: 'chip back', href: '#/analytics', onclick: goBack }, '← Back'), h('h1', {}, 'Search'),
        h('p', {}, 'Every message of every session on this machine.')),
      this.search.bar, this.search.list);
    parent.appendChild(this.root);
    this.place = new Place('find', this.root);
    document.title = 'Search · Code Tycoon';
    live.subscribe(null, true);
    if (!isPhone()) this.search.input.focus({ preventScroll: true });
  }
  dispose() { this.search.dispose(); this.place.dispose(); this.root.remove(); }
}
