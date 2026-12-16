import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// regression: the home page's task box stayed frozen under the header while the page scrolled
test('the task box scrolls away with the page', () => {
  for (const f of ['board', 'phone', 'styles']) {
    const css = readFileSync(new URL(`../web/src/${f}.css`, import.meta.url), 'utf8');
    for (const [, sel, body] of css.matchAll(/([^{}]*)\{([^{}]*)\}/g))
      if (/\.bd-compose\s*(,|$)/.test(sel.trim())) assert.doesNotMatch(body, /position:\s*(sticky|fixed)/, `${f}.css: ${sel.trim()}`);
  }
});
