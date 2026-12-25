// Which transcript files grew past what the indexer has read (rows: [{ file, offset }]).
// The server checks every tracked transcript every 5 s (fs.watch on Windows misses appends);
// with ~1,600 files a statSync loop held the server's one thread ~60 ms a tick, over 1 s when the
// disk was busy, and every page waited. These stats run on libuv's pool, a batch at a time.
import fs from 'node:fs';

export async function grownFiles(rows, batch = 64) {
  const out = [];
  for (let i = 0; i < rows.length; i += batch)
    await Promise.all(rows.slice(i, i + batch).map(r => fs.promises.stat(r.file).then(s => { if (s.size > r.offset) out.push(r.file); }, () => {})));
  return out;
}

// Which files a poll looks at. Checking every transcript every 5 s costs the same whether one
// session works or none, and per user on a shared box that adds up. Files that changed lately
// (a watcher event or growth, within `hotMs`) are checked every tick; the rest only every
// `fullEvery`-th tick, which catches what a watcher missed on a file that woke up.
export class Heat {
  constructor({ hotMs = 10 * 60e3, fullEvery = 12 } = {}) { Object.assign(this, { hotMs, fullEvery, at: new Map(), tick: 0 }); }
  touch(file, now = Date.now()) { this.at.set(file, now); }
  hot(now = Date.now()) {
    for (const [f, t] of this.at) if (now - t > this.hotMs) this.at.delete(f);
    return [...this.at.keys()];
  }
  // -> { full: true } on a full round, else { files: [hot files] }
  next(now = Date.now()) {
    const full = this.tick++ % this.fullEvery === 0;
    return full ? { full: true, files: this.hot(now) } : { full: false, files: this.hot(now) };
  }
}
