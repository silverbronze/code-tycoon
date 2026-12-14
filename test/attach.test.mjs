// Attachments: screenshots and files pasted, dropped or picked into prompt boxes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { safeName, saveAttachment, mentionsAttachment, ATTACH_DIR } from '../server/attach.mjs';
import { refText, insertAt, filesToTake, pending } from '../web/src/attach.ts';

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

test('insertAt puts the reference on its own spot at the caret', () => {
  assert.deepEqual(insertAt('', 0, 0, '[A]'), { text: '[A]', caret: 3 });
  assert.equal(insertAt('fix this', 8, 8, '[A]').text, 'fix this [A]');
  assert.equal(insertAt('fix this ', 9, 9, '[A]').text, 'fix this [A]');
  assert.equal(insertAt('line\n', 5, 5, '[A]').text, 'line\n[A]');
  assert.equal(insertAt('ab', 1, 1, '[A]').text, 'a [A] b');
  // a selection is replaced
  assert.equal(insertAt('one two three', 4, 7, '[A]').text, 'one [A] three');
});

test('refText says image or file, and pending sees an upload placeholder', () => {
  assert.equal(refText({ path: 'C:\\x\\a.png', image: true }), '[Attached image: C:\\x\\a.png]');
  assert.equal(refText({ path: '/x/a.pdf', image: false }), '[Attached file: /x/a.pdf]');
  assert.ok(pending('fix [Uploading shot.png… #3] now'));
  assert.ok(!pending('fix [Attached image: C:\\x\\a.png]'));
});

test('a paste with text is a text paste, even when the clipboard also holds a picture', () => {
  const f = [{ name: 'image.png' }];
  assert.deepEqual(filesToTake('', f), f);
  assert.deepEqual(filesToTake('A1\tB1', f), []); // cells copied from a spreadsheet
  assert.deepEqual(filesToTake('', []), []);
  assert.deepEqual(filesToTake('', null), []);
});
