// Images in a session: screenshots a tool took, pictures Claude read. The conversation (convparse.mjs)
// keeps only a reference to each, { n, type, w, h }, n being its place among the images of that
// tool result; the page asks for the picture by the call's id and n, and it is read from the
// session file here, line by line and beside the server (a session file is tens of MB).
import fs from 'node:fs';
import readline from 'node:readline';

// what a page may show as an <img>: never SVG (it can carry script)
export const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const HEAD = 87384; // base64 characters decoded to read the size: 64 KB, enough for a JPEG's header

// [width, height] from the first bytes of a PNG, GIF, WebP or JPEG; null when not one of them
export function sizeOf(b) {
  try {
    if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47) return [b.readUInt32BE(16), b.readUInt32BE(20)];
    if (b.length >= 10 && b.toString('latin1', 0, 3) === 'GIF') return [b.readUInt16LE(6), b.readUInt16LE(8)];
    if (b.length >= 30 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
      const c = b.toString('latin1', 12, 16);
      if (c === 'VP8X') return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
      if (c === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
      if (c === 'VP8L') { const v = b.readUInt32LE(21); return [(v & 0x3fff) + 1, ((v >> 14) & 0x3fff) + 1]; }
    }
    if (b[0] === 0xff && b[1] === 0xd8) {
      for (let i = 2; i + 8 < b.length;) {
        if (b[i] !== 0xff) { i++; continue; }
        const m = b[i + 1];
        if (m === 0xff) { i++; continue; }
        if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
        i += 2 + b.readUInt16BE(i + 2);
      }
    }
  } catch {}
  return null;
}

const pictures = c => Array.isArray(c) ? c.filter(b => b?.type === 'image') : [];
const showable = b => b.source?.type === 'base64' && IMAGE_TYPES.has(b.source.media_type) && typeof b.source.data === 'string';

// the images of a tool result's content, as the conversation keeps them
export function imagesOf(content) {
  const out = [];
  pictures(content).forEach((b, n) => {
    if (!showable(b)) return;
    const wh = sizeOf(Buffer.from(b.source.data.slice(0, HEAD), 'base64'));
    if (wh && wh[0] > 0 && wh[1] > 0) out.push({ n, type: b.source.media_type, w: wh[0], h: wh[1] });
  });
  return out;
}

// { type, bytes } of image n in the result of call `ref`, or null. Only lines that name the call are parsed.
export async function findImage(file, ref, n) {
  if (!ref || !/^[\w-]{1,200}$/.test(ref) || !Number.isInteger(n) || n < 0) return null;
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      if (!line.includes(ref)) continue;
      let o; try { o = JSON.parse(line); } catch { continue; }
      if (o.type !== 'user' || !Array.isArray(o.message?.content)) continue;
      const r = o.message.content.find(b => b?.type === 'tool_result' && b.tool_use_id === ref);
      if (!r) continue;
      const b = pictures(r.content)[n];
      return b && showable(b) ? { type: b.source.media_type, bytes: Buffer.from(b.source.data, 'base64') } : null;
    }
  } finally { rl.close(); }
  return null;
}
