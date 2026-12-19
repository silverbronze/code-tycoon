// The Stop button of a task: an icon, a square in a circle as chat apps draw it (the user, 2026-12-19:
// no word beside it; its name is the tooltip and for screen readers) and the question it asks
// first: one stray click must not end an hour of work. The question sits on <body>, so a redraw of
// the page under it leaves it open.
import { h } from './util';
import './stopask.css';

let open: { key: string; title: string; close: () => void } | null = null;

export const stopButton = (label: string, disabled: boolean, onclick: (b: HTMLElement) => void) =>
  h('button', { type: 'button', class: 'stop-btn', disabled, title: label, 'aria-label': label, 'aria-haspopup': 'dialog',
    onclick: (e: Event) => { e.stopPropagation(); onclick(e.currentTarget as HTMLElement); } }, h('i', { 'aria-hidden': 'true' }));

// Stop's question is red and Enter keeps the work going; any other (unread.ts) is plain and Enter says yes.
export const askStop = (anchor: HTMLElement, key: string, q: { title: string; text: string }, yes: () => void) =>
  askFirst(anchor, key, { ...q, yes: 'Stop', no: 'Keep going', red: true }, yes);

// key: what it would stop. A second press on the same button takes the question back.
export function askFirst(anchor: HTMLElement, key: string, q: { title: string; text?: string; yes: string; no: string; red?: boolean }, yes: () => void) {
  const again = open?.key === key;
  open?.close();
  if (again) return;
  const keep = h('button', { type: 'button', class: 'chip', onclick: () => { close(); back(); } }, q.no);
  const go = h('button', { type: 'button', class: 'chip ' + (q.red ? 'stop-yes' : 'go'), onclick: () => { close(); yes(); } }, q.yes);
  // data-key: the click feedback (busy.ts) must not look for this button elsewhere once it is gone
  const el = h('div', { class: 'stop-ask', role: 'alertdialog', 'aria-label': q.title, 'data-key': 'stop-ask' },
    h('b', {}, q.title), q.text ? h('p', {}, q.text) : null,
    h('div', { class: 'stop-acts' }, keep, go));
  const back = () => { if (anchor.isConnected) anchor.focus({ preventScroll: true }); };
  const place = () => {
    if (!anchor.isConnected) return; // redrawn under it: it stays where it was
    const r = anchor.getBoundingClientRect(), w = Math.min(300, innerWidth - 16), up = r.top > innerHeight - r.bottom;
    Object.assign(el.style, { width: w + 'px', left: Math.max(8, Math.min(r.right - w, innerWidth - w - 8)) + 'px',
      top: up ? 'auto' : r.bottom + 8 + 'px', bottom: up ? innerHeight - r.top + 8 + 'px' : 'auto' });
  };
  const away = (e: Event) => { const t = e.target as Node; if (!el.contains(t) && !anchor.contains(t)) close(); };
  const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); back(); } };
  const close = () => {
    if (open?.close !== close) return;
    open = null; el.remove();
    removeEventListener('pointerdown', away, true); removeEventListener('keydown', esc, true); removeEventListener('scroll', place, true);
    removeEventListener('resize', place); removeEventListener('hashchange', close);
  };
  addEventListener('pointerdown', away, true); addEventListener('keydown', esc, true); addEventListener('scroll', place, true);
  addEventListener('resize', place); addEventListener('hashchange', close);
  document.body.append(el);
  open = { key, title: q.title, close };
  place();
  (q.red ? keep : go).focus({ preventScroll: true }); // Enter by habit keeps it going
}
// The work it asks about ended, or went on to something else (a run that now ships): the question
// goes, or its Stop would end what nobody asked about. now: the question that key would ask now.
export function recheckStop(now: (key: string) => string | null | undefined) {
  if (!open) return;
  const t = now(open.key);
  if (t !== undefined && t !== open.title) open.close();
}
