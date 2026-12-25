// The messages of a session file, kept between two looks at it. An open page asks every second or
// two while the session works, and a long session is tens of MB: reading all of it each time took
// up to a second, in which the server answered nobody. A Claude Code transcript only grows, so it
// is read on from where the last look ended; Codex and Gemini files are read whole when they change.
// The first look at one (or one after a long pause) is made in a thread (convworker.mjs) through
// loadMessages(): read here, a 40-90 MB session stopped every page for a second, at each open.
import fs from 'node:fs';
import { Worker } from 'node:worker_threads';
import { conversationParser } from './convparse.mjs';
import { codexConversation, geminiConversation } from './foreignconv.mjs';

const MAX = 10;            // sessions kept, the ones looked at last
const REST = 15 * 60e3;    // and not for longer than this after the last look
const CHUNK = 8 << 20, MARK = 64;
const kept = new Map();    // file -> { agent, cwd, size, mtime, msgs, at, parser, off, mark }

setInterval(() => { for (const [f, k] of kept) if (Date.now() - k.at > REST) kept.delete(f); }, 60e3).unref();

// The messages so far. The array is the cache's own: take a slice of it, don't change it.
export function readMessages({ file, agent }, cwd) {
  const st = fs.statSync(file);
  let k = kept.get(file);
  if (k && (k.agent !== agent || k.cwd !== cwd)) k = null;
  if (!k || k.size !== st.size || k.mtime !== st.mtimeMs) {
    k = agent === 'claude' ? readOn(file, st, k, cwd) : { msgs: foreign(file, agent, cwd) };
    Object.assign(k, { agent, cwd, size: st.size, mtime: st.mtimeMs });
  }
  keep(file, k);
  return k.msgs;
}
function keep(file, k) {
  k.at = Date.now();
  kept.delete(file); kept.set(file, k);
  if (kept.size > MAX) kept.delete(kept.keys().next().value);
}
function foreign(file, agent, cwd) {
  const text = fs.readFileSync(file, 'utf8');
  return agent === 'gemini' ? geminiConversation(text, cwd) : codexConversation(text.split('\n'), cwd);
}

// The same messages, with a long read made in a thread: the first look at a session, or one with
// over BIG bytes written since the last. What was written while the thread read is read on here.
const BIG = 1 << 20;
const loading = new Map(); // file + agent + cwd -> Promise, so two pages opening it share one read
export async function loadMessages(ref, cwd) {
  const { file, agent } = ref, k = kept.get(file);
  let st; try { st = fs.statSync(file); } catch { return readMessages(ref, cwd); }
  const near = k && k.agent === agent && k.cwd === cwd
    && (agent === 'claude' ? st.size >= k.off && st.size - k.off < BIG : k.size === st.size && k.mtime === st.mtimeMs);
  if (!near && st.size >= BIG) {
    const key = [file, agent, cwd].join('\0');
    let p = loading.get(key);
    if (!p) {
      p = inThread(ref, cwd).then(r => keep(file, r.state
        // size -1: readMessages reads on from off, whatever came after the thread's look
        ? { agent, cwd, size: -1, mtime: -1, parser: conversationParser(cwd, r.state), off: r.off, mark: Buffer.from(r.mark) }
        : { agent, cwd, size: r.size, mtime: r.mtime, msgs: r.msgs }))
        .catch(() => {}) // no thread to be had: read here, as before
        .finally(() => loading.delete(key));
      loading.set(key, p);
    }
    await p;
  }
  return readMessages(ref, cwd);
}

// The whole file read as readMessages reads it, in a form a thread can hand back (convworker.mjs).
export function readWhole({ file, agent }, cwd) {
  const st = fs.statSync(file);
  if (agent !== 'claude') return { size: st.size, mtime: st.mtimeMs, msgs: foreign(file, agent, cwd) };
  const k = readOn(file, st, null, cwd, false);
  return { state: k.parser.state(), off: k.off, mark: k.mark };
}

let worker = null, seq = 0;
const jobs = new Map(); // id -> { ok, no }
function thread() {
  if (worker) return worker;
  const w = worker = new Worker(new URL('./convworker.mjs', import.meta.url));
  const gone = e => {
    if (worker === w) worker = null;
    for (const j of jobs.values()) j.no(e instanceof Error ? e : new Error('the reading thread stopped'));
    jobs.clear();
  };
  w.on('message', ({ id, r, error }) => {
    const j = jobs.get(id); jobs.delete(id);
    if (!jobs.size) w.unref();
    if (error) j?.no(new Error(error)); else j?.ok(r);
  });
  w.on('error', gone);
  w.on('exit', gone);
  w.unref(); // held only while it has work (a test or a CLI must be able to end)
  return w;
}
function inThread(ref, cwd) {
  return new Promise((ok, no) => {
    const id = ++seq, w = thread();
    jobs.set(id, { ok, no });
    w.ref();
    w.postMessage({ id, ref: { file: ref.file, agent: ref.agent }, cwd });
  });
}

const at = (fd, pos, n) => { const b = Buffer.alloc(n); return b.subarray(0, fs.readSync(fd, b, 0, n, pos)); };

function readOn(file, st, k, cwd, msgs = true) {
  const fd = fs.openSync(file, 'r');
  try {
    // shorter, or other bytes before the place we stopped at: written anew, so read anew
    if (!k || st.size < k.off || !at(fd, k.off - k.mark.length, k.mark.length).equals(k.mark)) k = { parser: conversationParser(cwd), off: 0, mark: Buffer.alloc(0) };
    let rest = null;
    while (k.off + (rest?.length || 0) < st.size) {
      const from = k.off + (rest?.length || 0), got = at(fd, from, Math.min(CHUNK, st.size - from));
      if (!got.length) break;
      const buf = rest ? Buffer.concat([rest, got]) : got, cut = buf.lastIndexOf(10) + 1;
      if (cut) took(k, buf.subarray(0, cut));
      rest = buf.subarray(cut);
    }
    // a last line with no line end: whole, or still being written (then it waits for the next look)
    if (rest?.length) { let whole = true; try { JSON.parse(rest.toString('utf8')); } catch { whole = false; } if (whole) took(k, rest); }
  } finally { fs.closeSync(fd); }
  if (msgs) k.msgs = k.parser.messages();
  return k;
}
function took(k, buf) {
  k.parser.add(buf.toString('utf8').split('\n'));
  k.off += buf.length;
  k.mark = Buffer.from(buf.subarray(-MARK));
}
