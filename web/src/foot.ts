// The message box at the foot of a page: a task's (board.ts) and a session's (chat.ts) are this one,
// so both look and work the same. Its parts are made once by the page and redrawn in place.
import { h } from './util';
import { sendTip } from './enter';

export type Foot = {
  aim: HTMLElement; // which question the box answers (permcard.ts)
  merge: HTMLElement; // its work is not in the main folder, and why
  text: HTMLTextAreaElement;
  sug: HTMLElement; // the button that takes the suggestion
  opts: HTMLElement; // permissions, where it goes, model
  icons: HTMLElement; // mic, Attach, git
  acts: HTMLElement; // what can be done with it now
  send: HTMLElement;
  hint: HTMLElement; // what a send does, in words
  err: HTMLElement;
};
export function fillFoot(bar: HTMLElement, p: Foot) {
  p.text.rows = 1;
  p.hint.className = 'tp-hint';
  bar.append(p.aim, h('div', { class: 'tp-box' }, p.merge, p.text, p.sug, h('div', { class: 'tp-row' }, p.opts, p.icons, h('div', { class: 'tp-acts' }, p.acts), p.send)),
    h('div', { class: 'tp-under' }, p.hint, sendTip()), p.err);
}
