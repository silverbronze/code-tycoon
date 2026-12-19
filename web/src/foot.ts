// The message box at the foot of a page: a task's (board.ts) and a session's (chat.ts) are this one,
// so both look and work the same. Its parts are made once by the page and redrawn in place.
import { h } from './util';
import { sendTip } from './enter';
import type { PromptBox } from './promptbox';

export type Foot = {
  aim: HTMLElement; // which question the box answers (permcard.ts)
  merge: HTMLElement; // its work is not in the main folder, and why
  text: PromptBox;
  sug: HTMLElement; // the button that takes the suggestion
  opts: HTMLElement; // permissions, where it goes, model
  icons: HTMLElement; // mic, Attach, git
  acts: HTMLElement; // what can be done with it now
  stop?: HTMLElement; // Stop, an icon right before the send button
  send: HTMLElement;
  hint: HTMLElement; // what a send does, in words
  err: HTMLElement;
};
export function fillFoot(bar: HTMLElement, p: Foot) {
  p.hint.className = 'tp-hint';
  const box = h('div', { class: 'tp-box' }, p.merge, p.text, p.sug, h('div', { class: 'tp-row' }, p.opts, p.icons, h('div', { class: 'tp-acts' }, p.acts), p.stop || null, p.send));
  bar.append(p.aim, box, h('div', { class: 'tp-under' }, p.hint, sendTip()), p.err);
  if (bar.classList.contains('tp-bar')) folding(bar, box, p.text);
}

// On a phone the box at the foot of a session's or task's page is one line (words, Go)
// until it is used: pressed or focused it opens whole (pickers, hint), and it folds back once
// the words lose focus (the user, 2026-12-18: it took too much of the screen). CSS: taskpage.css
// `.tp-bar:not(.tp-open)`. A press inside the box (Go, a picker) never folds it under the finger;
// a picker's open menu keeps it open.
function folding(bar: HTMLElement, box: HTMLElement, text: PromptBox) {
  let pressed = 0;
  const keep = () => document.activeElement === text || Date.now() - pressed < 500 || !!box.querySelector('[aria-expanded="true"]');
  const shut = () => { if (bar.isConnected && !keep()) bar.classList.remove('tp-open'); };
  // It opens when the words get focus, never on the press itself: opening on pointerdown moved
  // everything before the finger was lifted, the tap then landed beside the words, they never got
  // focus and the box folded again at once (the user, 2026-12-19, iPhone). A tap on the folded box
  // beside the words (its edge, the hint) puts the caret in them.
  box.addEventListener('pointerdown', () => { pressed = Date.now(); if (bar.classList.contains('tp-open')) setTimeout(shut, 700); });
  box.addEventListener('click', e => {
    const t = e.target as Element | null;
    if (bar.classList.contains('tp-open') || text.contains(t) || t?.closest('button, a, input, select, textarea, [role="button"]')) return;
    text.focus();
    const n = text.value.length; text.setSelectionRange(n, n);
  });
  // a press on a button in the open box (a picker, Attach, Go) leaves the caret in the words: taking
  // the focus dropped the phone's keyboard, so the page and the picker's menu jumped, and the box folded
  // once the menu closed (the user, 2026-12-19). The menu itself does the same (permswitch keepsWords).
  box.addEventListener('mousedown', e => {
    const t = e.target as Element | null;
    if (document.activeElement === text && !text.contains(t) && t?.closest('button, [role="button"]')) e.preventDefault();
  });
  text.addEventListener('focus', () => bar.classList.add('tp-open'));
  text.addEventListener('blur', () => setTimeout(shut, 0));
  // a press elsewhere on the page (not in a menu on <body>) after a picker's menu closed
  const outside = (e: PointerEvent) => {
    if (!bar.isConnected) return document.removeEventListener('pointerdown', outside, true);
    const t = e.target as Element | null;
    if (t && !bar.contains(t) && t.closest('#app')) setTimeout(shut, 0);
  };
  document.addEventListener('pointerdown', outside, true);
}
