// The words of a prompt box (promptbox.ts) as plain text, from the pieces of its contenteditable
// div (pure: tested in test/prompttext.test.mjs). A browser writes a typed line break as "\n" in
// a text node or as a <br>, and keeps a last <br> only so an empty last line shows: that one is
// no part of the words. The old contenteditable="true" (no plaintext-only) puts lines in <div>s.
export type Piece = { text: string } | { br: true } | { block: true };

export function textOf(pieces: Piece[]): string {
  let s = '';
  pieces.forEach((p, i) => {
    if ('text' in p) s += p.text;
    else if ('br' in p) { if (i < pieces.length - 1) s += '\n'; }
    else if (s && !s.endsWith('\n')) s += '\n';
  });
  // a line break at the very end of the text shows no line (Chrome adds one there so the caret can
  // stand on the new empty line): it is not part of the words
  const last = pieces[pieces.length - 1];
  if (last && 'text' in last && s.endsWith('\n')) s = s.slice(0, -1);
  return clean(s);
}

// \r\n from a paste, no-break spaces a browser puts in for runs of spaces
export const clean = (s: string) => s.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');

// What to put in the div for a value: the text, plus a <br> when it ends in a line break (or that
// empty last line would not show, and the caret could not stand on it).
export const piecesFor = (v: string): Piece[] => {
  v = clean(v);
  if (!v) return [];
  return v.endsWith('\n') ? [{ text: v }, { br: true }] : [{ text: v }];
};
