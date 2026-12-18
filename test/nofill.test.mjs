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

test('the phone folds the foot box until it is used, and keeps the keyboard button corner clear', () => {
  const css = readFileSync(new URL('../web/src/taskpage.css', import.meta.url), 'utf8');
  assert.match(css, /\.tp-bar:not\(\.tp-open\) \.tp-opts/);
  assert.match(css, /\.kb-open \.tp-bar\.tp-open \.tp-row \{ padding-right/);
  const foot = readFileSync(new URL('../web/src/foot.ts', import.meta.url), 'utf8');
  assert.match(foot, /folding\(bar, box, p\.text\)/);
});
