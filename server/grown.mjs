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
