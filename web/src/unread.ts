// Finished and not looked at yet: a light grey row with a dot, as unread mail. The server keeps it
// (board.mjs `seen`, replies.mjs `reply-seen:`), so what was read on the phone is read on the desktop.
// Opening a task or session reads it; "Read all" reads the lot, after a question.
// Who marks: the desktop's sidebar, for the page on screen; a phone has none, so its home and its
// pages do it themselves.
import { api, type BoardTask, type Reply } from './api';
import { h } from './util';
import { isFinished } from './taskstate';
import { askFirst } from './stopask';

export const taskUnread = (t: BoardTask) => t.seen === false && !t.pending && isFinished(t);
export const replyUnread = (r: Pick<Reply, 'seen'>) => r.seen === false;

// the page is in front of the user: one that finishes on a screen nobody looks at stays unread.
// A touch screen shows one app at a time, so there being visible is enough
export const looking = () => document.visibilityState === 'visible' && (matchMedia('(pointer: coarse)').matches || document.hasFocus());

export const unreadDot = () => h('i', { class: 'un-dot', role: 'img', 'aria-label': 'Not opened yet', title: 'Not opened yet' });

export const readAllTitle = (n: number) => n === 1 ? 'Mark 1 as read?' : `Mark all ${n} as read?`;
// n: how many are unread; yes: marks them
export const readAllButton = (n: number, yes: () => void, cls = 'chip') =>
  h('button', { type: 'button', class: cls + ' un-all', 'aria-haspopup': 'dialog', title: 'Mark every finished task and session as read',
    onclick: (e: Event) => { e.stopPropagation(); askFirst(e.currentTarget as HTMLElement, 'read-all', { title: readAllTitle(n), yes: 'Mark as read', no: 'Cancel' }, yes); } }, 'Read all');

// behind what the page has already drawn; a failed one comes back unread with the next load
export const markRead = (tasks: string[], sids: string[]) => { api.markSeen({ tasks, sids }).catch(() => {}); };
