// Attachments: screenshots and files pasted, dropped or picked into any prompt box. Each is
// saved under ~/.codetycoon/attachments/<day>/ and the box gets its path as text, so every
// prompt route (board tasks, follow-ups, answers, the chat composer) carries it unchanged and
// the session opens the file with its own Read tool (images included). runAgent() adds the
// folder to the session's readable dirs whenever a prompt names it.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './paths.mjs';

export const ATTACH_DIR = path.join(DATA_DIR, 'attachments');
export const ATTACH_MAX = 25e6;

const IMAGE_RE = /\.(png|jpe?g|gif|webp|bmp|svg|heic|avif)$/i;
const EXT_OF = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/bmp': '.bmp', 'image/svg+xml': '.svg', 'application/pdf': '.pdf', 'text/plain': '.txt' };

// a file name that is safe on every OS, keeps its extension, and is never empty
export function safeName(name, type = '') {
  let n = path.basename(String(name || '').replace(/\\/g, '/')).normalize('NFC')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').replace(/^[.\s]+|[.\s]+$/g, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n)) n = '_' + n;
  if (!n) n = 'pasted';
  if (!path.extname(n) && EXT_OF[type]) n += EXT_OF[type];
  if (n.length > 100) { const ext = path.extname(n).slice(0, 12); n = n.slice(0, 100 - ext.length) + ext; }
  return n;
}

export function saveAttachment({ name, type = '', bytes }) {
  if (!bytes?.length) throw new Error('empty file');
  if (bytes.length > ATTACH_MAX) throw new Error('file too large (25 MB at most)');
  const file = safeName(name, type);
  const day = new Date().toISOString().slice(0, 10);
  const dir = path.join(ATTACH_DIR, day);
  fs.mkdirSync(dir, { recursive: true });
  const full = path.join(dir, crypto.randomBytes(3).toString('hex') + '-' + file);
  fs.writeFileSync(full, bytes);
  return { path: full, name: file, size: bytes.length, image: /^image\//.test(type) || IMAGE_RE.test(file) };
}

// does this prompt point at an attachment? (case-insensitive: Windows paths, either slash)
const norm = s => String(s || '').replace(/\\/g, '/').toLowerCase();
export function mentionsAttachment(prompt) {
  return !!prompt && norm(prompt).includes(norm(ATTACH_DIR) + '/');
}
