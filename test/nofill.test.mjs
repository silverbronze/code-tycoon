// Prompt boxes never invite the browser's passwords / cards / addresses bar (util.ts h(), NO_FILL),
// and the phone's message box folds to one line until used (foot.ts, taskpage.css).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
globalThis.addEventListener = () => {};
globalThis.document = {
  createElement: tag => ({ tag, attrs: {}, style: {}, setAttribute(k, v) { this.attrs[k] = v; }, addEventListener() {}, appendChild() {} }),
  createTextNode: s => s,
};
const { h } = await import('../web/src/util.ts');

// regression: Chrome and Safari on phones put their key / card / address bar over a session's prompt box
test('every textarea and input made with h() turns autofill off', () => {
  for (const tag of ['textarea', 'input']) {
    const el = h(tag, { class: 'x' });
    assert.equal(el.attrs.autocomplete, 'off', tag);
    assert.equal(el.attrs['data-1p-ignore'], 'true', tag);
    assert.equal(el.attrs['data-lpignore'], 'true', tag);
  }
  assert.equal(h('div', {}).attrs.autocomplete, undefined);
  assert.equal(h('input', { type: 'email', autocomplete: 'email' }).attrs.autocomplete, 'email');
});

// regression: Chrome on Android still showed its key / card / location bar on text inputs (it ignores
// autocomplete=off there and holds the bar back only on search fields)
test('text inputs are search fields, so the phone keyboard gets no autofill bar', () => {
  assert.equal(h('input', { class: 'x' }).attrs.type, 'search');
  assert.equal(h('input', { type: 'text' }).attrs.type, 'search');
  assert.equal(h('input', { type: 'text', autocomplete: 'off' }).attrs.type, 'search');
  assert.equal(h('input', { type: 'text', autocomplete: 'off' }).attrs['data-1p-ignore'], 'true');
  assert.equal(h('input', { type: 'checkbox' }).attrs.type, 'checkbox');
  assert.equal(h('input', { type: 'password', autocomplete: 'off' }).attrs.type, 'password');
  assert.equal(h('input', { type: 'text', autocomplete: 'email' }).attrs.type, 'text');
  assert.equal(h('textarea', {}).attrs.type, undefined);
  const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /input\[type=search\]::-webkit-search-cancel-button/);
});

test('the phone folds the foot box until it is used, and keeps the keyboard button corner clear', () => {
  const css = readFileSync(new URL('../web/src/taskpage.css', import.meta.url), 'utf8');
  assert.match(css, /\.tp-bar:not\(\.tp-open\) \.tp-opts/);
  // Go! stands in the middle of its own line (the user, 2026-12-19): it never reaches the corner
  assert.match(css, /\.kb-open \.tp-bar\.tp-open \.tp-row > \.chip\.go \{ max-width: calc\(100% - 92px\)/);
  const foot = readFileSync(new URL('../web/src/foot.ts', import.meta.url), 'utf8');
  assert.match(foot, /folding\(bar, box, p\.text\)/);
});
