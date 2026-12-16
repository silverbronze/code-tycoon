// The thread the chat search runs in (started by search.mjs): it owns search.db, reads new
// transcript lines in small pieces and answers searches between two pieces.
import { parentPort, workerData } from 'node:worker_threads';
import { SearchIndex } from './searchindex.mjs';

const index = new SearchIndex(workerData.file);
let reading = false;

async function read() {
  if (reading) return;
  reading = true;
  try {
    index.scan();
    // the pause lets a waiting search in, and keeps the first build from taking the disk for itself
    while (index.queue.length) { index.step(); await new Promise(r => setTimeout(r, 4)); }
  } catch (e) { console.warn('[search]', e.message); } // tried again at the next search or tick
  reading = false;
}

parentPort.on('message', m => {
  try {
    if (m.sources) index.setSources(m.sources);
    if (m.q == null) return;
    if (!reading) index.catchUp(150); // what was said a moment ago is found too
    parentPort.postMessage({ id: m.id, r: { ...index.search(m.q, m.opts), index: { ...index.progress(), ready: !index.queue.length } } });
  } catch (e) {
    if (m.id) parentPort.postMessage({ id: m.id, error: e.message });
    else console.warn('[search]', e.message);
  } finally { read(); }
});
