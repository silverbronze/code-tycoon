// OpenCode's database and Antigravity CLI's logs, watched in a thread of their own (opencode.mjs,
// antigravity.mjs): the first look at a year of sessions reads hundreds of MB, and the server must not wait
// for it. What it writes, the server sees as files.
import { parentPort } from 'node:worker_threads';
import { OpencodeSync } from './opencode.mjs';
import { AntigravitySync } from './antigravity.mjs';

const EVERY = 1500;
const syncs = { opencode: new OpencodeSync(), antigravity: new AntigravitySync() };
let first = true;
(function look() {
  let n = 0;
  for (const [name, sync] of Object.entries(syncs)) try { n += sync.tick(); } catch (e) { console.warn(`[${name}]`, e.message); }
  if (n || first) parentPort?.postMessage({ lines: n });
  first = false;
  setTimeout(look, EVERY);
})();
