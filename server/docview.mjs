// A file a session wrote or named, for the app's own page (web/src/docpage.ts): the reader may be on
// a phone, with no editor and no file manager. Read only, and narrow on purpose, since the app is
// reachable from outside through the tunnel: files inside the session's project (or its worktree)
// that git does not ignore, plus documents this very session wrote elsewhere (a scratch folder),
// whose words its conversation shows anyway. Never anything that looks like a key or a login.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, HOME, key, norm, rel } from './paths.mjs';

const TEXT_MAX = 1.5e6, RAW_MAX = 25e6;
const SECRET = /^(\.env(\.(?!(example|sample|template)$).+)?|\.git|\.ssh|\.aws|\.gnupg|\.npmrc|\.netrc|\.pypirc|\.git-credentials|id_(rsa|dsa|ecdsa|ed25519)|(credentials?|secrets?|tokens?)(\.(json|ya?ml|toml|ini|txt|env))?|service-account.*\.json|.*\.(pem|key|p12|pfx|jks|keystore|kdbx))$/i;
const TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml',
  pdf: 'application/pdf', html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8' };
const ext = p => path.extname(p).slice(1).toLowerCase();
const slash = p => p.replace(/\\/g, '/');
const whole = p => /^([a-z]:)?[\\/]/i.test(p);
const under = (root, p) => rel(root, p) != null;
// the same without folding worktrees into their project: what is really on the disk
const inside = (root, p) => { const d = path.relative(root, p); return !d || !/^\.\.([\\/]|$)/.test(d) && !path.isAbsolute(d); };
const real = p => { try { return fs.realpathSync.native(p); } catch { return null; } };
export const secretPath = p => slash(p).split('/').some(s => SECRET.test(s));

const git = (cwd, args) => new Promise(res => execFile('git', ['--no-optional-locks', '-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, timeout: 10e3, maxBuffer: 32 << 20 },
  (e, out) => res({ code: e ? e.code : 0, out: String(out || '') })));

const no = (why, more = {}) => ({ error: why, ...more });
const KEYS = no('This file can hold keys or passwords, so it is not shown here.');
// the project's own folder is the last of these; a home, a drive or our data folder is no project
function rootOf(dirs) {
  const r = dirs?.at(-1) && path.resolve(dirs.at(-1));
  return r && !inside(r, HOME) && !inside(DATA_DIR, r) ? r : null;
}

// dirs: where the session works, its project's folder last (taskFolders, sessionFolders).
// wrote: () => whole paths this session wrote. -> { file, path } | { error, maybe? }
export async function findDoc(dirs, ask, wrote = () => []) {
  const want = slash(String(ask || '')).trim();
  if (!want || want.includes('\0')) return no('No file was named.');
  if (secretPath(want)) return KEYS;
  const root = rootOf(dirs), abs = whole(want);
  // kept to the project: a session that went into another folder does not open that one
  const places = root ? [...new Set(dirs.filter(d => under(root, d)).map(d => path.resolve(d)))] : [];
  const r = !root ? null : abs ? rel(root, want) : path.posix.normalize(want);
  const tries = [];
  if (abs && r != null) tries.push(path.resolve(want)); // as written, while its worktree is still there
  if (r != null && !r.startsWith('..')) for (const d of places) tries.push(path.join(d, r));
  const roots = places.map(real).filter(Boolean);
  let refused = null;
  for (const t of tries) {
    const f = real(t);
    if (!f || !fs.statSync(f).isFile()) continue;
    const home = roots.find(d => inside(d, f));
    if (!home || inside(DATA_DIR, f)) { refused ||= no('This file is outside the project, so it is not shown here.'); continue; }
    if (secretPath(path.relative(home, f))) return KEYS;
    // 0: ignored, 1: not, 128: no repository
    if (![1, 128].includes((await git(path.dirname(f), ['check-ignore', '-q', '--', f])).code)) { refused ||= no('Git ignores this file, so it is not shown here.'); continue; }
    return { file: f, path: rel(root, f) ?? slash(f) };
  }
  const own = await fromSession(want, abs, places, wrote);
  if (own) return own;
  if (refused) return refused;
  // only its name, or the end of its path: the one file of the project that ends so
  if (root && !abs && !r.startsWith('..')) {
    const end = '/' + r.toLowerCase();
    for (const d of places) {
      if (!fs.existsSync(d)) continue;
      const l = await git(d, ['ls-files', '-co', '--exclude-standard', '-z']);
      const hits = [...new Set(l.out.split('\0'))].filter(p => p && ('/' + p.toLowerCase()).endsWith(end) && !secretPath(p) && fs.existsSync(path.join(d, p)));
      const f = hits.length === 1 && real(path.join(d, hits[0]));
      if (f && inside(real(d), f)) return { file: f, path: rel(root, f) ?? hits[0] };
      if (hits.length > 1) return no('Several files have this name.', { maybe: hits.slice(0, 20) });
    }
  }
  return no(root || abs ? 'This file is not there any more, or not on this machine.' : 'The folder of this session is not known.');
}

// a document the session wrote outside its project, or in a folder git ignores
const READABLE = /\.(md|markdown|txt|html?|csv)$/i;
async function fromSession(want, abs, places, wrote) {
  if (!READABLE.test(want)) return null;
  const list = new Set((await wrote()).map(p => key(p)));
  for (const p of abs ? [norm(want)] : places.map(d => path.join(d, want))) {
    const f = list.has(key(p)) ? real(p) : null;
    // a link would lead to what the session did not write
    if (f && fs.statSync(f).isFile() && !fs.lstatSync(p).isSymbolicLink() && !secretPath(f) && !inside(DATA_DIR, f)) return { file: f, path: slash(f) };
  }
  return null;
}

// -> { path, name, kind: md | text | html | pdf | image | other, size, mtime, text?, cut? }
export function readDoc({ file, path: p }) {
  const st = fs.statSync(file), e = ext(file), type = TYPES[e];
  const r = { path: p, name: path.basename(file), size: st.size, mtime: Math.floor(st.mtimeMs) };
  if (type) return { ...r, kind: type.startsWith('image/') ? 'image' : e === 'pdf' ? 'pdf' : 'html' };
  const fd = fs.openSync(file, 'r');
  try {
    const b = Buffer.alloc(Math.min(st.size, TEXT_MAX)), s = b.subarray(0, fs.readSync(fd, b, 0, b.length, 0));
    // UTF-16, as PowerShell 5 writes it, is full of zeros but is text
    const wide = s[0] === 0xff && s[1] === 0xfe;
    if (!wide && s.subarray(0, 8000).includes(0)) return { ...r, kind: 'other' };
    return { ...r, kind: /^(md|mdx|markdown)$/.test(e) ? 'md' : 'text', text: s.toString(wide ? 'utf16le' : 'utf8').replace(/^﻿/, ''), cut: st.size > TEXT_MAX };
  } finally { fs.closeSync(fd); }
}

// The bytes, for a picture, a PDF, an HTML report's frame or a download. A report is shut in: its
// scripts don't run and it is no page of this server, or opening one could start tasks.
export function rawDoc({ file }, download = false) {
  if (fs.statSync(file).size > RAW_MAX) return null;
  const type = TYPES[ext(file)];
  const headers = { 'content-type': type || 'application/octet-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
  if (type !== TYPES.pdf) headers['content-security-policy'] = "sandbox; default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'";
  if (download || !type) headers['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(file)).replace(/'/g, '%27')}`;
  return { headers, body: fs.readFileSync(file) };
}

// ---------------------------------------------------------------- what a session wrote to be read
const NOTES = /(^|\/)(CLAUDE(\.local)?|AGENTS|GEMINI|MEMORY|SKILL)\.md$/i;
const DOC = /\.(md|markdown|pdf)$/i, PAGE = /\.html?$/i, REPORTS = /(^|\/)(docs?|reports?|audits?)\//i;
const NAMED = /`([^`\n*<>|?]+\.(?:md|markdown|pdf|html?))`/gi;
const writes = msgs => msgs.filter(m => m.k === 'tool' && m.tool === 'Write' && !m.err && m.title);
export const wroteIn = (msgs, root) => writes(msgs).map(m => whole(m.title) || !root ? m.title : path.join(root, m.title));

// [{ path, title }], the newest last: documents it wrote, and those its last words name (one made by
// a command; said: more of them, a task's report). Code that happens to be HTML and the agents' own notes are not for reading.
export function docsIn(msgs, root, said = '') {
  const by = new Map();
  const add = (p, title) => {
    const raw = slash(p), r = root ? rel(root, whole(raw) ? raw : slash(root) + '/' + raw) : null, at = r ?? raw;
    if (NOTES.test(at) || /(^|\/)\.claude\//.test(at) || secretPath(at)) return;
    if (!DOC.test(at) && !(PAGE.test(at) && (r == null || REPORTS.test(at)))) return;
    const k = at.toLowerCase(), was = by.get(k);
    by.delete(k); by.set(k, { path: at, title: title || was?.title || at.split('/').pop() });
  };
  for (const m of writes(msgs)) add(m.title, /\.(md|markdown)$/i.test(m.title) ? /^#\s+(.+)$/m.exec(m.input || '')?.[1].replace(/[*`]/g, '').trim().slice(0, 120) : null);
  const last = msgs.findLast(m => m.k === 'text');
  for (const m of `${last?.text || ''} ${said}`.matchAll(NAMED)) add(m[1]);
  return [...by.values()];
}
// those of them that open, the last six
export async function docsOf(msgs, dirs, said) {
  const root = dirs?.at(-1), list = docsIn(msgs, root, said).slice(-12);
  const ok = await Promise.all(list.map(d => findDoc(dirs, d.path, () => wroteIn(msgs, root)).then(f => f.file ? { ...d, path: f.path } : null, () => null)));
  return [...new Map(ok.filter(Boolean).map(d => [d.path, d])).values()].slice(-6);
}
