// Attachments: screenshots and files pasted, dropped or picked into prompt boxes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { safeName, saveAttachment, mentionsAttachment, ATTACH_DIR } from '../server/attach.mjs';
import { refText, withRefs, filesToTake, holdWhy, ringShare } from '../web/src/attach.ts';

test('safeName keeps the extension and strips path and reserved characters', () => {
  assert.equal(safeName('C:\\Users\\x\\My shot.png'), 'My shot.png');
  assert.equal(safeName('../../etc/passwd'), 'passwd');
  assert.equal(safeName('a<b>:c?.txt'), 'a_b__c_.txt');
  assert.equal(safeName('', 'image/png'), 'pasted.png');
  assert.equal(safeName('con.txt'), '_con.txt');
  assert.equal(safeName('x'.repeat(300) + '.jpeg').length, 100);
  assert.ok(safeName('x'.repeat(300) + '.jpeg').endsWith('.jpeg'));
});

test('saveAttachment writes under the attachments folder, never outside', () => {
  const r = saveAttachment({ name: '../../outside.png', type: 'image/png', bytes: Buffer.from('png') });
  assert.ok(r.path.startsWith(ATTACH_DIR + path.sep), r.path);
  assert.equal(fs.readFileSync(r.path, 'utf8'), 'png');
  assert.equal(r.image, true);
  const doc = saveAttachment({ name: 'notes.pdf', type: 'application/pdf', bytes: Buffer.from('%PDF') });
  assert.equal(doc.image, false);
  assert.notEqual(doc.path, r.path);
  assert.throws(() => saveAttachment({ name: 'x', bytes: Buffer.alloc(0) }), /empty/);
});

test('a prompt naming an attachment is recognised, whatever the slashes and case', () => {
  const r = saveAttachment({ name: 'a.png', type: 'image/png', bytes: Buffer.from('1') });
  assert.ok(mentionsAttachment('look at ' + refText(r)));
  assert.ok(mentionsAttachment('see ' + r.path.replace(/\\/g, '/').toUpperCase()));
  assert.ok(!mentionsAttachment('fix the login page'));
  assert.ok(!mentionsAttachment(null));
});

test('refText says image or file', () => {
  assert.equal(refText({ path: 'C:\\x\\a.png', image: true }), '[Attached image: C:\\x\\a.png]');
  assert.equal(refText({ path: '/x/a.pdf', image: false }), '[Attached file: /x/a.pdf]');
});

test('the box keeps only the words; the sent prompt adds one line per saved file', () => {
  const img = { path: '/x/a.png', image: true }, doc = { path: '/x/b.pdf', image: false };
  assert.equal(withRefs('  fix this  ', []), 'fix this');
  assert.equal(withRefs('fix this', [img]), 'fix this\n\n[Attached image: /x/a.png]');
  assert.equal(withRefs('', [img, doc]), '[Attached image: /x/a.png]\n[Attached file: /x/b.pdf]');
  assert.equal(withRefs('   ', []), '');
});

// regression: a screenshot whose upload failed was left out and the prompt went without it
test('a box with a failed or unfinished upload is held, and says why', () => {
  const ok = { name: 'a.png', state: 'ok' }, up = { name: 'b.png', state: 'up' }, err = { name: 'c.png', state: 'err' };
  assert.equal(holdWhy([]), '');
  assert.equal(holdWhy([ok]), '');
  assert.match(holdWhy([ok, up]), /still uploading/);
  assert.match(holdWhy([ok, err]), /^Not sent: c\.png did not upload/);
  assert.match(holdWhy([up, err, err]), /2 files did not upload/); // waiting would not help
});

test('the upload ring is never empty and never overflows', () => {
  assert.equal(ringShare(0), 0.2);
  assert.equal(ringShare(1), 1);
  assert.ok(Math.abs(ringShare(0.5) - 0.6) < 1e-9);
  assert.equal(ringShare(2), 1);
  assert.equal(ringShare(NaN), 0.2);
});

test('a paste with text is a text paste, even when the clipboard also holds a picture', () => {
  const f = [{ name: 'image.png' }];
  assert.deepEqual(filesToTake('', f), f);
  assert.deepEqual(filesToTake('A1\tB1', f), []); // cells copied from a spreadsheet
  assert.deepEqual(filesToTake('', []), []);
  assert.deepEqual(filesToTake('', null), []);
});
