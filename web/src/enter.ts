// The one Enter rule of every prompt box (pure: tested in test/): Enter sends, Shift+Enter adds a
// line, Ctrl/Cmd+Enter sends too. Boxes used to differ (some sent on Enter, some only on
// Ctrl+Enter, some never), so the same key sent a prompt once and broke the line the next time.
// Boxes that hold one item per line (ship steps, an edited command) don't use it.
type Key = Pick<KeyboardEvent, 'key' | 'shiftKey' | 'isComposing' | 'keyCode'>;

// Enter that picks a word in an input method (Japanese, Chinese…) is not a send; Safari marks it
// only by keyCode 229
export const isSend = (e: Key) => e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229;

// attributes for h('textarea', …): the key, and a touch keyboard's Enter labelled "send".
// A held-down key sends once.
export const enterSends = (send: () => unknown) => ({
  enterkeyhint: 'send',
  onkeydown: (e: KeyboardEvent) => { if (isSend(e)) { e.preventDefault(); if (!e.repeat) send(); } },
});
