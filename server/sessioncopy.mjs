// Code Tycoon's own copy of session files, for the ones their CLI may delete: Gemini drops chats
// after 30 days, `codex delete` removes one for good, and Claude Code cleans up after
// cleanupPeriodDays (installing our hooks sets that to ten years, so such a folder needs no copy).
// The database keeps prompts and tool calls only; what was said is read from the file, so without
// a copy it goes with the file. Copies are gzip, in ~/.codetycoon/sessions, and never deleted.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { DATA_DIR, TRANSCRIPT_DIRS, CLAUDE_DIR, claudeDirOf, isTempPath } from './paths.mjs';
import { isCodexFile } from './codex.mjs';
import { isGeminiFile, GEMINI_DIR } from './gemini.mjs';

export const COPIES = path.join(DATA_DIR, 'sessions');
const OPENED = path.join(COPIES, '.opened'); // copies unpacked to be read, emptied at the start
const QUIET = 10 * 60e3;       // a session still being written is copied once it rests
const LONG = 3650;             // days: as good as never
const MIN_FREE = 2 * 1024 ** 3;

const inside = (base, f) => { const r = path.relative(base, f); return r && !r.startsWith('..') && !path.isAbsolute(r) ? r : null; };

// where a session file's copy goes, or null for a file that is no session of ours
export function copyOf(file) {
  // by name alone: `codex archive` moves the file to another folder
  if (isCodexFile(file)) return path.join(COPIES, 'codex', path.basename(file) + '.gz');
  if (isGeminiFile(file)) return path.join(COPIES, 'gemini', path.relative(GEMINI_DIR, path.resolve(file)) + '.gz');
  for (const base of TRANSCRIPT_DIRS) {
    const r = inside(base, file);
    if (!r) continue;
    const own = path.resolve(base) === path.join(CLAUDE_DIR, 'projects');
    return path.join(COPIES, own ? 'claude' : 'claude-' + crypto.createHash('sha256').update(path.resolve(base)).digest('hex').slice(0, 8), r + '.gz');
  }
  return null;
}

// Will the CLI delete this one some day?
function keptByClaude(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).cleanupPeriodDays >= LONG; } catch { return false; }
}
export function atRisk(file, memo = new Map()) {
  if (isCodexFile(file) || isGeminiFile(file)) return true;
  const c = claudeDirOf(file);
  if (!c) return false; // transcripts copied in from elsewhere: no CLI cleans those
  if (!memo.has(c.dir)) memo.set(c.dir, !keptByClaude(c.dir));
  return memo.get(c.dir);
}

// Copies one file when it changed since its last copy (the copy carries the file's own time).
export async function keepCopy(file, now = Date.now()) {
  const to = copyOf(file);
  if (!to) return false;
  let st; try { st = fs.statSync(file); } catch { return false; }
  if (!st.size || now - st.mtimeMs < QUIET) return false;
  let was = null; try { was = fs.statSync(to); } catch {}
  if (was && Math.abs(was.mtimeMs - st.mtimeMs) < 2000) return false;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const tmp = to + '.tmp';
  try {
    await pipeline(fs.createReadStream(file), zlib.createGzip(), fs.createWriteStream(tmp));
    // shorter than what the copy holds: written anew with something left out, so both are kept
    if (was && st.size < unpackedSize(to)) fs.renameSync(to, to.replace(/\.gz$/, `.${Math.round(was.mtimeMs)}.gz`));
    fs.utimesSync(tmp, st.atime, st.mtime);
    fs.renameSync(tmp, to);
  } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; }
  return true;
}
// the last four bytes of a gzip file: how long its content is (modulo 4 GB)
function unpackedSize(gz) {
  const fd = fs.openSync(gz, 'r');
  try { const b = Buffer.alloc(4); fs.readSync(fd, b, 0, 4, fs.fstatSync(fd).size - 4); return b.readUInt32LE(0); } finally { fs.closeSync(fd); }
}

// A path the session can be read from: the CLI's own file, else our copy unpacked, else null.
export function readable(file) {
  if (!file) return null;
  if (fs.existsSync(file)) return file;
  const gz = copyOf(file);
  let st; try { st = fs.statSync(gz); } catch { return null; }
  const to = path.join(OPENED, path.relative(COPIES, gz).replace(/\.gz$/, ''));
  try { if (Math.abs(fs.statSync(to).mtimeMs - st.mtimeMs) < 2000) return to; } catch {}
  try {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, zlib.gunzipSync(fs.readFileSync(gz)));
    fs.utimesSync(to, st.atime, st.mtime);
    return to;
  } catch (e) { console.warn('[sessions]', gz, e.message); return null; }
}

// Every session file at risk, tracked project or not; sessions run in temp folders are left out.
export async function keepCopies(discovered, now = Date.now()) {
  const memo = new Map();
  let n = 0;
  for (const p of discovered.values()) {
    if (!p.root || isTempPath(p.root)) continue;
    for (const { file } of p.files) {
      if (!atRisk(file, memo)) continue;
      try { if (await keepCopy(file, now)) n++; } catch (e) {
        console.warn('[sessions]', file, e.message);
        if (e.code === 'ENOSPC') return n;
      }
    }
  }
  return n;
}

// list: what discover() found last. CODETYCOON_KEEP_SESSIONS=0 turns the copies off.
export function startCopies(list) {
  try { fs.rmSync(OPENED, { recursive: true, force: true }); } catch {}
  if (process.env.CODETYCOON_KEEP_SESSIONS === '0') return;
  let busy = false, full = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const s = fs.statfsSync(DATA_DIR), low = s.bavail * s.bsize < MIN_FREE;
      if (low && !full) console.warn('[sessions] less than 2 GB free: session files are not copied for now');
      full = low;
      const n = low ? 0 : await keepCopies(list());
      if (n) console.log(`[sessions] kept a copy of ${n} session file${n > 1 ? 's' : ''}`);
    } catch (e) { console.warn('[sessions]', e.message); }
    busy = false;
  };
  setTimeout(tick, 2 * 60e3).unref(); // not during the startup backfill
  setInterval(tick, 10 * 60e3).unref();
}
