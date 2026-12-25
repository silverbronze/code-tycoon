// Screenshots and images a session read or took (server/convimage.mjs): the conversation keeps a
// reference and the size of each, and the picture itself is read from the session file on request.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseConversation } from '../server/conversation.mjs';
import { imagesOf, findImage, sizeOf } from '../server/convimage.mjs';

// a real 3x2 PNG header (IHDR), enough for the size
const png = (w, h) => { const b = Buffer.alloc(40); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b); b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'latin1'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b; };
const jpeg = (w, h) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 0, 0, 0]);
const img = (buf, type = 'image/png') => ({ type: 'image', source: { type: 'base64', media_type: type, data: buf.toString('base64') } });
const L = o => JSON.stringify(o);
const lines = [
  L({ type: 'user', timestamp: '2026-12-01T10:00:01Z', message: { role: 'user', content: 'Look at the page' } }),
  L({ type: 'assistant', timestamp: '2026-12-01T10:00:02Z', message: { id: 'm1', content: [{ type: 'tool_use', id: 'tuR', name: 'Read', input: { file_path: '/home/x/p/shot.png' } }] } }),
  L({ type: 'user', timestamp: '2026-12-01T10:00:03Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tuR', content: [img(png(1280, 800))] }] } }),
  L({ type: 'assistant', timestamp: '2026-12-01T10:00:04Z', message: { id: 'm2', content: [{ type: 'tool_use', id: 'tuS', name: 'mcp__browser__screenshot', input: {} }] } }),
  L({ type: 'user', timestamp: '2026-12-01T10:00:05Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tuS', content: [{ type: 'text', text: 'Took it' }, img(jpeg(390, 844), 'image/jpeg'), img(Buffer.from('<svg/>'), 'image/svg+xml')] }] } }),
];

test('sizeOf reads PNG and JPEG headers', () => {
  assert.deepEqual(sizeOf(png(3, 2)), [3, 2]);
  assert.deepEqual(sizeOf(jpeg(390, 844)), [390, 844]);
  assert.equal(sizeOf(Buffer.from('nope')), null);
});

test('imagesOf keeps only base64 pictures of a kind a page may show, with their size', () => {
  assert.deepEqual(imagesOf([{ type: 'text', text: 'x' }, img(png(10, 20)), img(Buffer.from('<svg/>'), 'image/svg+xml')]), [{ n: 0, type: 'image/png', w: 10, h: 20 }]);
  assert.deepEqual(imagesOf('plain text'), []);
});

// regression: every image in a tool result became the text "[image]" and the picture was lost
test('a tool result with images carries a reference to each, and keeps its text for search', () => {
  const m = parseConversation(lines).filter(x => x.k === 'tool');
  assert.deepEqual(m[0].imgs, [{ n: 0, type: 'image/png', w: 1280, h: 800 }]);
  assert.equal(m[0].out, '[image]');
  assert.deepEqual(m[1].imgs, [{ n: 0, type: 'image/jpeg', w: 390, h: 844 }]);
  assert.ok(!JSON.stringify(m).includes(png(1280, 800).toString('base64')), 'no picture data in the messages');
});

test('findImage reads the picture back from the session file by call id and place', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convimg-')), file = path.join(dir, 's.jsonl');
  fs.writeFileSync(file, lines.join('\n') + '\n');
  const a = await findImage(file, 'tuR', 0);
  assert.equal(a.type, 'image/png');
  assert.ok(a.bytes.equals(png(1280, 800)));
  const b = await findImage(file, 'tuS', 0);
  assert.equal(b.type, 'image/jpeg');
  assert.equal(await findImage(file, 'tuS', 1), null, 'an svg is never served');
  assert.equal(await findImage(file, 'tuR', 5), null);
  assert.equal(await findImage(file, 'nope', 0), null);
  fs.rmSync(dir, { recursive: true, force: true });
});
