// What the UX audit of 2026-12 fixed and a later change could quietly undo (docs/ux-audit-2026-12.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const { planShown, STATE } = await import('../web/src/taskstate.ts');

const dir = fileURLToPath(new URL('../web/src/', import.meta.url));
const read = f => fs.readFileSync(dir + f, 'utf8');

// regression: table headings, state labels and chart ticks were 10.5-11.5 px
test('no words under 12 px', () => {
  const small = [];
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.css')))
    read(f).split(/\r?\n/).forEach((l, i) => {
      if (/content: '[!✓✕]/.test(l) || l.startsWith('.vz-busy-badge')) return; // a sign in a dot, not words
      if (/font(-size)?:[^;{}]*(?<![\d.])([0-9]|1[01])(\.\d+)?px/.test(l)) small.push(`${f}:${i + 1} ${l.trim().slice(0, 80)}`);
    });
  assert.deepEqual(small, []);
});

// regression: these boxes had only a placeholder, which is gone once something is typed
test('boxes a screen reader could not name have a name', () => {
  for (const [f, cls] of [['chat.ts', 'ch-input'], ['phone.ts', 'ph-text'], ['cityview.ts', 'search']]) {
    const box = read(f).split(`class: '${cls}'`)[1]?.slice(0, 260);
    assert.match(box || '', /'aria-label': '/, `${f} .${cls}`);
  }
});

test('a task shows its plan while it has several steps to go', () => {
  const steps = [{ n: 1 }, { n: 2 }];
  assert.equal(planShown({ steps, state: 'running' }), true);
  assert.equal(planShown({ steps, state: 'failed' }), true);
  assert.equal(planShown({ steps, state: 'done' }), false);
  assert.equal(planShown({ steps: [{ n: 1 }], state: 'running' }), false);
  assert.equal(planShown({ state: 'running' }), false);
});

// regression: the same work read "Running" on a task and "Working" on its session and in the sidebar
test('work under way has one word', () => assert.equal(STATE.running, 'Working'));

// regression: what waits on the user was a card with a thick red edge; the user, 2026-12-17: no
// red outlines on cards, their label says it
test('no card has a red edge', () => {
  const bad = [];
  for (const f of ['board.css', 'phone.css', 'styles.css', 'permcard.css', 'taskpage.css'])
    for (const m of read(f).matchAll(/([^{}]+)\{([^{}]*)\}/g))
      if (/\.(bd-item|ph-card|ph-task|task\.live|toast\.needs-you)(?![\w-])[^ ]*\s*(,|$)/.test(m[1].trim()) && /(border[\w-]*|box-shadow):[^;]*--red/.test(m[2])) bad.push(f + ' ' + m[1].trim());
  assert.deepEqual(bad, []);
});
