// OpenCode's database, watched in a thread of its own (opencode.mjs): the first look at a year of sessions
// reads hundreds of MB, and the server must not wait for it. What it writes, the server sees as files.
import { parentPort } from 'node:worker_threads';
import { OpencodeSync } from './opencode.mjs';

const EVERY = 1500;
const sync = new OpencodeSync();
let first = true;
(function look() {
  try { const n = sync.tick(); if (n || first) parentPort?.postMessage({ lines: n }); } catch (e) { console.warn('[opencode]', e.message); }
  first = false;
  setTimeout(look, EVERY);
})();
