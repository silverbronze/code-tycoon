// Following the last line of a conversation while it is written (pure: tested in test/follow.test.mjs).
// It follows from the start. Any scroll up by the reader stops it at once, however small, and new
// lines then leave the view alone; back at the very end it goes on. Growth never stops it: the
// view only falls behind then, it does not move up.
export class Follow {
  on = true;
  private top = 0;
  private height = 0;
  private view = 0;
  // after a scroll, whoever made it
  scrolled(top: number, height: number, view: number) {
    if (height - top - view <= 4) this.on = true;
    else if (top < this.top - 1 && height === this.height && view === this.view) this.on = false;
    this.top = top; this.sized(height, view);
  }
  // after a new size (more lines, a resized window): a move that comes with one is the browser's
  // own, not the reader's
  sized(height: number, view: number) { this.height = height; this.view = view; }
}

// Where a conversation opens. A working one opens at its latest line, whatever was read before
// (the user, 2026-12-18: you open it to see what it does now); only a place kept a moment ago,
// a reload or a quick switch of tabs, still comes back. One that is not working opens where it
// was read. Back from a file opened in it (its tab closed, Back on a phone) it opens where the
// file was opened, however long that was read (the user, 2026-12-18).
export const KEEP_LIVE = 60e3;
export function opensAtEnd(was: { end?: boolean; at: number } | null, live: boolean, now = Date.now(), back = false) {
  return !was || !!was.end || !back && live && now - was.at > KEEP_LIVE;
}
// the page that is coming back from a file (main.ts marks it as it turns, the conversation asks)
let returning: { hash: string; until: number } | null = null;
export function cameBack(hash: string, now = Date.now()) { returning = { hash, until: now + 15e3 }; }
export function isBack(hash: string, now = Date.now()) { return !!returning && returning.hash === hash && now < returning.until; }
