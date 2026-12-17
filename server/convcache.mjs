// The messages of a session file, kept between two looks at it. An open page asks every second or
// two while the session works, and a long session is tens of MB: reading all of it each time took
// up to a second, in which the server answered nobody. A Claude Code transcript only grows, so it
// is read on from where the last look ended; Codex and Gemini files are read whole when they change.
import fs from 'node:fs';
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
    if (agent === 'claude') k = readOn(file, st, k, cwd);
    else {
      const text = fs.readFileSync(file, 'utf8');
      k = { msgs: agent === 'gemini' ? geminiConversation(text, cwd) : codexConversation(text.split('\n'), cwd) };
    }
    Object.assign(k, { agent, cwd, size: st.size, mtime: st.mtimeMs });
  }
  k.at = Date.now();
  kept.delete(file); kept.set(file, k);
  if (kept.size > MAX) kept.delete(kept.keys().next().value);
  return k.msgs;
}

const at = (fd, pos, n) => { const b = Buffer.alloc(n); return b.subarray(0, fs.readSync(fd, b, 0, n, pos)); };

function readOn(file, st, k, cwd) {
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
  k.msgs = k.parser.messages();
  return k;
}
function took(k, buf) {
  k.parser.add(buf.toString('utf8').split('\n'));
  k.off += buf.length;
  k.mark = Buffer.from(buf.subarray(-MARK));
}
