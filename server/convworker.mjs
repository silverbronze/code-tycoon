// The thread that reads a whole session file for convcache.mjs (loadMessages): a long session took
// up to a second to parse, and on the server's own thread every page waited for it.
import { parentPort } from 'node:worker_threads';
import { readWhole } from './convcache.mjs';

parentPort.on('message', ({ id, ref, cwd }) => {
  let r = null, error = null;
  try { r = readWhole(ref, cwd); } catch (e) { error = e?.message || String(e); }
  parentPort.postMessage({ id, r, error });
});
