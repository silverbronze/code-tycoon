// The thread the chat search runs in (started by search.mjs): it owns search.db, reads new
// transcript lines in small pieces and answers searches between two pieces.
import { parentPort, workerData } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import { SearchIndex } from './searchindex.mjs';
import { eventKeys } from './searchevents.mjs';

const index = new SearchIndex(workerData.file);
let reading = false, main = null;
const seen = new Map(); // what the filters on events found lately: [file, ran, docs, pid] -> { at, notes }
// the main database, read only, for the filters on what sessions did (file:, ran:, documents)
const mainDb = () => main ||= new DatabaseSync(workerData.main, { readOnly: true });
function optsOf(o) {
  if (!(o.file || o.ran || o.docs)) return o;
  // a LIKE over every event takes a second or two: kept a while, the words typed after it don't run it again
  const k = JSON.stringify([o.file, o.ran, o.docs, o.pid]), c = seen.get(k);
  const notes = c && Date.now() - c.at < 30e3 ? c.notes : eventKeys(mainDb(), o);
  if (!c || c.notes !== notes) { seen.set(k, { at: Date.now(), notes }); if (seen.size > 20) seen.delete(seen.keys().next().value); }
  return { ...o, notes, keys: [...(o.keys || []), new Set(notes.keys())] };
}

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
    parentPort.postMessage({ id: m.id, r: { ...index.search(m.q, optsOf(m.opts)), index: { ...index.progress(), ready: !index.queue.length } } });
  } catch (e) {
    if (m.id) parentPort.postMessage({ id: m.id, error: e.message });
    else console.warn('[search]', e.message);
  } finally { read(); }
});
