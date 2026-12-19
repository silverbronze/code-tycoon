// Prompt boxes are contenteditable divs (promptbox.ts); their words come from the div's pieces (prompttext.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { textOf, piecesFor, clean, keyHints } from '../web/src/prompttext.ts';

test('the words of a prompt box, from what the browser put in it', () => {
  assert.equal(textOf([]), '');
  assert.equal(textOf([{ br: true }]), '', 'an emptied box keeps a <br>');
  assert.equal(textOf([{ text: 'a' }, { br: true }]), 'a', 'a last <br> is no line');
  assert.equal(textOf([{ text: 'a\n' }, { br: true }]), 'a\n', 'a typed line break at the end stays');
  assert.equal(textOf([{ text: 'a' }, { br: true }, { text: 'b' }]), 'a\nb');
  assert.equal(textOf([{ text: 'a' }, { block: true }, { text: 'b' }]), 'a\nb', 'lines as <div>s');
  assert.equal(textOf([{ text: 'a' }, { block: true }, { br: true }, { block: true }, { text: 'b' }]), 'a\n\nb', 'an empty <div><br></div> line');
  assert.equal(textOf([{ text: 'a\u00a0 b\r\nc' }]), 'a  b\nc');
  // regression: Chrome keeps a filler line break at the end of the text after Enter, and the box read one line too many
  assert.equal(textOf([{ text: 'hello\nworld\n\n' }]), 'hello\nworld\n');
  assert.equal(textOf([{ text: '\n' }]), '', 'a box emptied by keys');
});

test('a value goes back into the box so it reads the same', () => {
  for (const v of ['', 'a', 'a\nb', 'a\n', 'a\n\n', '\n']) {
    assert.equal(textOf(piecesFor(v)), v, JSON.stringify(v));
  }
  assert.equal(clean('x\r\ny\rz'), 'x\ny\nz');
});

// regression: iPhones lay the passwords / cards / addresses bar over the keyboard for any textarea
test('every prompt box is a promptBox, not a textarea', () => {
  const dir = new URL('../web/src/', import.meta.url);
  // code and lists, not prompts: the ship steps, an edited command, the domain map's box
  const allowed = /'Ship steps'|class: 'pm-code'|class: 'dm-ta'/;
  for (const f of readdirSync(dir).filter(f => f.endsWith('.ts'))) {
    const src = readFileSync(new URL(f, dir), 'utf8');
    for (const part of src.split("h('textarea'").slice(1)) assert.ok(allowed.test(part.slice(0, 400)), `${f}: a prompt box made as a textarea: ${part.slice(0, 100)}`);
  }
  const css = readFileSync(new URL('board.css', dir), 'utf8') + readFileSync(new URL('phone.css', dir), 'utf8') + readFileSync(new URL('styles.css', dir), 'utf8');
  assert.doesNotMatch(css, /textarea:(not\()?:?placeholder-shown|\.bd-ans:not\(:placeholder-shown\)/, 'empty-box rules must read [data-empty]');
});

// regression: on a phone the keyboard's suggestion bar (iOS 26: key / card / location; Gboard: passwords,
// cards) stayed over every prompt box; it lives in the word-suggestion bar, which shows only while the
// box asks for corrections, so on touch a prompt box asks for none
test('on touch a prompt box asks the keyboard for no suggestion bar', () => {
  const touch = keyHints(true), desk = keyHints(false);
  assert.equal(touch.autocorrect, 'off');
  assert.equal(touch.spellcheck, 'false');
  assert.equal(touch.autocomplete, 'off');
  assert.equal(desk.spellcheck, 'true', 'the desktop keeps its spelling marks');
});
