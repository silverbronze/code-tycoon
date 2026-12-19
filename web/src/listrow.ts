// One line of a list of tasks and sessions on a phone (the home, a project's page): what it is about
// first, in up to two lines, and right under it, small, where it stands and in which project. A hairline
// parts it from the next one, so it is plain which words belong together. All of it is one press: a
// link to the page of the session (the arrow points right), or what opens the rest under it (down).
import './listrow.css';
import { arrow, h } from './util';
import { statePill } from './landmark';
import { unreadDot } from './unread';
import type { Land } from './taskstate';
import { draftLine } from './unsent';

export interface Line {
  title: string;
  full?: string; // the tooltip
  state?: [string, string] | null; land?: Land | null;
  project?: string | null; when?: string;
  unread?: boolean;
  href?: string | null; // the page it opens
  open?: boolean; press?: (() => void) | null; // or what is under it
  more?: (Node | null)[]; // what else is known, under the rest
  draft?: string; // words typed in its box and not sent (unsent.ts)
}

// 'Draft' and the unsent words, under a row's title (here and in the sidebar)
export const draftNote = (text: string, cls: string) => text ? h('span', { class: cls, title: 'Typed in its box and not sent yet: ' + text.slice(0, 300) }, h('b', {}, 'Draft'), ' ', draftLine(text)) : null;

export function lineRow(l: Line) {
  const a: Record<string, unknown> = l.href ? { href: l.href } : l.press ? { type: 'button', 'aria-expanded': String(!!l.open), onclick: l.press } : {};
  return h(l.href ? 'a' : l.press ? 'button' : 'div', { class: 'ls-row', title: l.full || null, ...a },
    h('span', { class: 'ls-title' }, l.title),
    l.draft ? draftNote(l.draft, 'ls-draft') : null,
    h('span', { class: 'ls-meta' }, l.state ? statePill(l.state, l.land) : null, l.project ? h('span', { class: 'ls-proj' }, l.project) : null,
      l.when ? h('span', { class: 'ls-when' }, l.when) : null, l.unread ? unreadDot() : null),
    ...(l.more || []),
    l.href ? arrow('right', 'ls-go') : l.press ? arrow(!!l.open, 'ls-go') : null);
}
