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
