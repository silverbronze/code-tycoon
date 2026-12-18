// The one send key of every prompt box (pure: tested in test/): Ctrl+Enter sends (Cmd+Enter on a
// Mac), Enter alone adds a line, so a prompt is never sent half written. On a touch keyboard, with
// no Ctrl, the button sends. Every box follows it: when boxes differed, the same key sent a prompt
// once and broke the line the next time.
// Boxes that hold one item per line (ship steps, an edited command) don't use it.
type Key = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'isComposing' | 'keyCode'>;

// Enter that picks a word in an input method (Japanese, Chinese…) is not a send; Safari marks it
// only by keyCode 229
export const isSend = (e: Key) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing && e.keyCode !== 229;

// how the key is written in hints
const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');
export const SEND_KEY = mac ? '⌘ Enter' : 'Ctrl+Enter';

// how to send, as a small light grey note at the corner of the box, out of the way of the words and
// the controls (styles.css .send-tip; not on a touch screen)
export function sendTip() {
  const el = document.createElement('span');
  el.className = 'send-tip'; el.textContent = `${SEND_KEY} to send`;
  return el;
}

// the send button of a new-task box: a short "Go!" (the user, 2026-12-18), its longer words only for screen readers and the
// tooltip (styles.css .send-go), so the box reads as a box to write in, not a row of buttons
export function sendArrow(btn: HTMLElement, label: string) {
  btn.classList.add('send-go');
  btn.setAttribute('aria-label', label);
  btn.title = `${label} (${SEND_KEY})`;
  btn.textContent = 'Go!';
  return btn;
}

// attributes for promptBox({…}) (promptbox.ts). A held-down key sends once.
export const enterSends = (send: () => unknown) => ({
  onkeydown: (e: KeyboardEvent) => { if (isSend(e)) { e.preventDefault(); if (!e.repeat) send(); } },
});
