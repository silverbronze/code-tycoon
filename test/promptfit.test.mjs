// The prompt boxes' hint, the phone's folded foot box and where files may be dropped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = f => readFileSync(new URL('../web/src/' + f, import.meta.url), 'utf8');

// regression: a long suggestion in an empty prompt box scrolled inside a one-line box (the hint had
// height 0), and on the phone's folded box it did not show at all (height 0 + overflow hidden)
test('the hint of an empty prompt box takes its own height', () => {
  const rule = read('styles.css').match(/\[data-prompt\]\[data-empty\]::before \{([^}]*)\}/);
  assert.ok(rule, 'the hint rule is there');
  assert.doesNotMatch(rule[1], /(^|;)\s*height:\s*0/);
  assert.match(rule[1], /margin-right:\s*-100%/);
});

// regression: on an iPhone a tap on the folded foot box opened it on pointerdown, the layout moved
// under the finger, the words never got focus and the box folded again at once
test('the folded foot box opens on focus, not on the press', () => {
  const src = read('foot.ts');
  const down = src.match(/addEventListener\('pointerdown', \(\) => \{([^\n]*)\}\);/);
  assert.ok(down);
  assert.doesNotMatch(down[1], /classList\.add\('tp-open'\)/);
  assert.match(src, /text\.addEventListener\('focus', \(\) => bar\.classList\.add\('tp-open'\)\)/);
});

test('files drop on the whole box around the words', () => {
  const src = read('attach.ts');
  assert.match(src, /DROP_AREA = '[^']*\.tp-box/);
  assert.match(read('styles.css'), /^\.drop-on \{/m);
});
