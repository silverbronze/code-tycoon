// The column over the city and its maps: the search on top, then a list of rows. A row with `wide` opens
// a window beside the column, over the map, with the whole of its room; its cross gives the map back (the
// user, 2026-12-26). The others are about what stands on the map (the picked place, the followed session):
// they come when there is something, and open under their own heading so that the map stays in sight.
import './citypanel.css';
import { h, arrow } from './util';
import { showEl } from './motion';

// quiet: no row in the list, the owner opens it (the search's results)
export type Section = { id: string; label: string; title: string; body: HTMLElement; off?: boolean; wide?: boolean; quiet?: boolean };
type Row = { box: HTMLElement; head: HTMLButtonElement; note: HTMLElement; mark: HTMLElement; body: HTMLElement; wide: boolean; label: string };

export class CityPanel {
  el: HTMLElement;
  win: HTMLElement;                 // the window; it stands beside the column in the page
  open: string | null = null;       // the row open in the column
  shown: string | null = null;      // the section in the window
  private list = h('div', { class: 'cside-list' });
  private name = h('h2', { id: 'cwin-name' });
  private rows = new Map<string, Row>();

  // press: a heading was pressed (the owner decides what opens); close: the window's cross; top stands over the rows
  constructor(top: Node[], sections: Section[], press: (id: string) => void, close: () => void) {
    const bodies = h('div', { class: 'cwin-in' });
    for (const s of sections) {
      const wide = !!s.wide, id = (wide ? 'cwin-' : 'cside-') + s.id;
      const note = h('span', { class: 'cside-note' }), mark = h('span', { class: 'cside-mark' }, arrow(wide ? 'right' : 'down'));
      const head = h('button', { type: 'button', class: 'cside-h', title: s.title, 'aria-expanded': 'false', 'aria-controls': id, 'data-opens': wide ? 'right' : null, onclick: () => press(s.id) },
        h('span', { class: 'cside-l' }, s.label), note, mark) as HTMLButtonElement;
      const body = h('div', { class: wide ? 'cwin-b' : 'cside-b', id, 'data-sec': wide ? s.id : null, role: 'region', 'aria-label': s.label, style: { display: 'none' } }, s.body);
      const box = h('section', { class: 'cside-s', 'data-sec': s.id, style: s.off || s.quiet ? { display: 'none' } : {} }, head, wide ? null : body);
      if (wide) bodies.append(body);
      this.rows.set(s.id, { box, head, note, mark, body, wide, label: s.label });
      if (!s.quiet) this.list.append(box);
    }
    this.el = h('aside', { class: 'cside glass', 'aria-label': 'Project' }, ...top, this.list);
    this.win = h('section', { class: 'cwin', role: 'region', 'aria-labelledby': 'cwin-name', style: { display: 'none' } },
      h('header', { class: 'cwin-top' }, this.name, h('button', { type: 'button', class: 'cwin-x', title: 'Back to the map (Esc)', 'aria-label': 'Close and go back to the map', onclick: close }, '×')), bodies);
  }
  show(id: string | null) { this.open = id; this.mark(false, id); }
  // what the window shows; null: the map has its room back
  showWide(id: string | null) {
    const was = this.shown;
    if (id === was) return;
    this.shown = id;
    if (id) this.name.textContent = this.rows.get(id)!.label;
    if (!id) showEl(this.win, false); // first the window: it leaves with what it shows
    this.mark(true, id);
    if (!was) showEl(this.win, true);
  }
  private mark(wide: boolean, id: string | null) {
    for (const [k, r] of this.rows) {
      const on = k === id;
      if (r.wide !== wide || (r.head.getAttribute('aria-expanded') === 'true') === on) continue;
      r.head.setAttribute('aria-expanded', String(on));
      r.box.classList.toggle('open', on);
      if (!wide) r.mark.replaceChildren(arrow(on));
      showEl(r.body, on);
    }
  }
  // a section that is there only at times (what was picked on the map)
  offer(id: string, on: boolean) { const r = this.rows.get(id)!; if ((r.box.style.display !== 'none') !== on) showEl(r.box, on); }
  // what a heading says at its right end; red: something in it waits for the user
  note(id: string, text: string, red = false, title = '') {
    const n = this.rows.get(id)!.note;
    if (n.textContent !== text) n.textContent = text;
    n.classList.toggle('red', red && !!text);
    n.title = title;
  }
}
