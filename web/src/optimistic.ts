// What a click changes shows at once, before the server answers: an OK'd card leaves the
// to-do the moment it is pressed, not after the round trip (seconds while the server is busy
// indexing). The request runs behind it; if it fails, the card comes back with its error.
//
// hide(keys) takes items off screen now; ok() runs on success (drop them from the local lists,
// so they stay gone), err() on failure; either way the keys are released and the panel redrawn.

export class Optimist {
  private hidden = new Map<string, number>(); // key -> how many pending requests hide it
  constructor(private redraw: () => void) {}

  hides(key: string) { return this.hidden.has(key); }

  async run<T>(keys: string[], req: () => Promise<T>, then: { ok?: (r: T) => void; err?: (e: Error) => void } = {}): Promise<boolean> {
    for (const k of keys) this.hidden.set(k, (this.hidden.get(k) || 0) + 1);
    this.redraw();
    let good = false;
    try { const r = await req(); good = true; then.ok?.(r); }
    catch (e) { then.err?.(e instanceof Error ? e : new Error(String(e))); }
    for (const k of keys) {
      const n = (this.hidden.get(k) || 1) - 1;
      if (n > 0) this.hidden.set(k, n); else this.hidden.delete(k);
    }
    this.redraw();
    return good;
  }
}
