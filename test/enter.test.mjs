// Enter in a prompt box (web/src/enter.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const { isSend, enterSends } = await import('../web/src/enter.ts');

const key = (o = {}) => ({ key: 'Enter', shiftKey: false, ctrlKey: false, metaKey: false, isComposing: false, keyCode: 13, repeat: false, stopped: false, preventDefault() { this.stopped = true; }, ...o });

test('Ctrl+Enter (Cmd+Enter) sends; Enter alone and an input method\'s Enter do not', () => {
  assert.equal(isSend(key({ ctrlKey: true })), true);
  assert.equal(isSend(key({ metaKey: true })), true);
  assert.equal(isSend(key()), false);
  assert.equal(isSend(key({ shiftKey: true })), false);
  assert.equal(isSend(key({ ctrlKey: true, isComposing: true })), false);
  assert.equal(isSend(key({ ctrlKey: true, keyCode: 229 })), false);
  assert.equal(isSend(key({ ctrlKey: true, key: 'a' })), false);
});

test('a held Ctrl+Enter sends once; Enter alone is left to the box, as a new line', () => {
  let n = 0;
  const { onkeydown } = enterSends(() => n++);
  const a = key({ ctrlKey: true }), b = key({ ctrlKey: true, repeat: true }), c = key();
  onkeydown(a); onkeydown(b); onkeydown(c);
  assert.equal(n, 1);
  assert.deepEqual([a.stopped, b.stopped, c.stopped], [true, true, false]);
});

// regression: an open task's box sent on Enter while it ran and added a line once it was done
test('every prompt box uses the shared Enter rule', () => {
  const dir = fileURLToPath(new URL('../web/src/', import.meta.url));
  // boxes with one item per line, where Enter is a line break
  const lines = /class: 'pm-code'|'Ship steps'/;
  const seen = [];
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.ts'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const part of src.split(/h\('textarea'|promptBox\(\{/).slice(1)) {
      const box = part.slice(0, 900).split(/;\r?\n/)[0];
      if (lines.test(box)) continue;
      seen.push(f);
      assert.ok(/enterSends\(|isSend\(/.test(box) || f === 'chat.ts' && /isSend\(e\)/.test(src), `${f}: a textarea without the Enter rule: ${box.slice(0, 120)}`);
    }
  }
  assert.ok(seen.length >= 9, `only ${seen.length} boxes found`);
});

// regression: the message box at the foot of a task's or session's page read "Start fresh",
// "Send follow-up"…, and on a phone's folded box that long button took half the line (the user,
// 2026-12-19): it is Go! as in the new-task box, its meaning in the tooltip and for screen readers
test('the send button of a page foot box is Go!, its Stop an icon', () => {
  const src = f => fs.readFileSync(fileURLToPath(new URL('../web/src/' + f, import.meta.url)), 'utf8');
  assert.match(src('board.ts'), /sendArrow\(this\.addBtn, this\.sendingNext/);
  assert.match(src('chat.ts'), /sendArrow\(this\.sendBtn,/);
  assert.doesNotMatch(src('board.ts') + src('chat.ts'), /textContent = this\.send/);
  // Stop is a square in a circle with no word beside it
  const stop = src('stopask.ts').split('export const stopButton')[1].split(';\n')[0];
  assert.doesNotMatch(stop, /'aria-hidden': 'true' \}\), label\)/);
});
