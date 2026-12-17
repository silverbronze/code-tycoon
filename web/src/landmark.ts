// The small icon in a finished row's state label: how far its work got (the rule: landOf() in
// taskstate.ts). A full disc with a tick: live. Git's own commit sign: committed, not live. A
// dashed ring: not in use yet.
import { h } from './util';
import type { Land } from './taskstate';

const svg = (body: string) => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const ICON: Record<Land['at'], string> = {
  live: svg('<circle cx="8" cy="8" r="7.5" fill="currentColor" stroke="none"/><path d="M4.8 8.3l2.2 2.2 4.2-4.6" stroke="#fff"/>'),
  committed: svg('<circle cx="8" cy="8" r="3.3"/><path d="M.9 8h3.8M11.3 8h3.8"/>'),
  none: svg('<circle cx="8" cy="8" r="6.3" stroke-dasharray="2.2 2.75"/>'),
};

export function landIcon(l: Land | null | undefined) {
  if (!l) return null;
  const i = h('i', { class: 'ld-i', role: 'img', 'aria-label': l.tip });
  i.innerHTML = ICON[l.at];
  return i;
}
// the state label of a row, with the icon once it has finished
export const statePill = ([cls, label]: [string, string], l?: Land | null, title: string | null = null) =>
  h('span', { class: `bd-state ${cls}${l ? ' land ' + l.at : ''}`, title: title || l?.tip }, landIcon(l), l ? h('span', { class: 'ld-w' }, label) : label);
