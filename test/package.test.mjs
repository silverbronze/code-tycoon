// What `npx code-tycoon` and the install scripts download.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// regression: the opt-in Agent SDK was a normal dependency, so every install and daily update
// would have fetched over 300 MB for a 1 MB app. "Start at login" under npx copies ws alone too
// (copyApp() in autostart.mjs): a new runtime dependency has to be added there as well.
test('the published package depends on ws alone', () => {
  const p = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(p.dependencies), ['ws']);
});
