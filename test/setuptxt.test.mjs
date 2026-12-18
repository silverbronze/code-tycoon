// setup.txt and the install scripts' headers are what people and agents read before they trust the
// installer: they must name everything it changes outside ~/.codetycoon.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { WATCHDOG_TASK } from '../server/autostart.mjs';

const read = f => fs.readFileSync(new URL('../site/' + f, import.meta.url), 'utf8');

// regression: setup.txt said "Nothing else" but left out the scheduled task, cleanupPeriodDays and
// the config folders beside ~/.claude
test('setup.txt names everything the installer changes', () => {
  const [, touches, undo] = /WHAT IT TOUCHES([\s\S]*?)WHAT GOES OVER[\s\S]*?HOW TO UNDO IT([\s\S]*)/.exec(read('setup.txt'));
  for (const s of [WATCHDOG_TASK, 'cleanupPeriodDays', 'every Claude Code config folder', '.gemini/settings.json', 'login item'])
    assert.ok(touches.includes(s), 'WHAT IT TOUCHES leaves out: ' + s);
  assert.ok(undo.includes('cleanupPeriodDays'), 'uninstall leaves this setting, so the undo part must say so');
});

test('the install scripts name it too', () => {
  for (const f of ['install.ps1', 'install.sh']) {
    const head = read(f).split('\n').filter(l => l.startsWith('#')).join('\n');
    assert.match(head, /cleanupPeriodDays/, f);
    assert.match(head, /every Claude/, f);
  }
  assert.ok(read('install.ps1').includes(WATCHDOG_TASK));
});
