// The list of session files (transcriptFolders in paths.mjs), made in a thread of its own. A
// machine with a year of sessions has thousands of folders: listed on the server's thread, every
// 30 seconds, it stopped every page and click for 2 to 5 seconds, an opened session among them.
import { Worker } from 'node:worker_threads';
import { transcriptFolders } from './paths.mjs';

let worker = null, asked = null, last = null, at = 0;

function up() {
  if (worker) return worker;
  const w = worker = new Worker(new URL('./scanworker.mjs', import.meta.url));
  const gone = e => { if (worker === w) worker = null; const a = asked; asked = null; a?.no(e instanceof Error ? e : new Error('the scan stopped')); };
  w.on('message', l => { w.unref(); last = l; at = Date.now(); const a = asked; asked = null; a?.ok(l); });
  w.on('error', gone);
  w.on('exit', gone);
  w.unref(); // after the listeners: adding one holds the process open again (asked for a list, it may)
  return w;
}

// maxAge: a list at most this many ms old will do. Asked again while one is being made: the same one.
export function scanFolders(maxAge = 0) {
  if (last && Date.now() - at < maxAge) return Promise.resolve(last);
  if (!asked) {
    const a = asked = {};
    a.p = new Promise((ok, no) => { a.ok = ok; a.no = no; });
    try { const w = up(); w.ref(); w.postMessage(null); } catch { asked = null; return Promise.resolve(transcriptFolders()); } // no thread to be had
  }
  return asked.p;
}
