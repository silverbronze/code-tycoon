// Ship recipes: what runs before and after a board task is merged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { cleanRecipe, stepsFor, runCmd, failLines, SELF_RECIPE, shipOn, shipInfo, setShip } from '../server/ship.mjs';
import { REPO } from './helpers.mjs';

test('cleanRecipe keeps valid steps and drops the rest', () => {
  const r = cleanRecipe({
    check: ['npm test', { run: 'npm run lint', when: '^src/' }, { run: '' }, { run: 'x', when: '([' }],
    ship: [{ run: 'wrangler deploy' }],
    verify: { url: 'https://example.com/health', within: 99999 },
    live: 'javascript:alert(1)',
    screenshot: 1,
  });
  assert.deepEqual(r.check, [{ run: 'npm test', when: null }, { run: 'npm run lint', when: '^src/' }, { run: 'x', when: null }]);
  assert.deepEqual(r.verify, { url: 'https://example.com/health', expect: 'ok', within: 1800 });
  assert.equal(r.live, 'https://example.com/health', 'a non-http live address falls back to the verify url');
  assert.equal(r.screenshot, true);
  assert.equal(cleanRecipe(null), null);
  assert.equal(cleanRecipe({ verify: { url: 'ftp://x' } }).verify, null);
  assert.deepEqual(cleanRecipe({ verify: { self: true } }).verify, { self: true });
  assert.equal(cleanRecipe({ check: Array(20).fill('a') }).check.length, 8);
});

test('"Ship after merge" is off by default; a recipe confirmed before the switch existed keeps shipping', () => {
  assert.equal(shipOn(null), false, 'no recipe: off');
  assert.equal(shipOn({ recipe: {}, confirmed: false, off: false }), false, 'a guessed, unconfirmed recipe: off');
  assert.equal(shipOn({ recipe: {}, confirmed: true, off: false }), true, 'a recipe the user confirmed earlier: on');
  assert.equal(shipOn({ recipe: {}, confirmed: true, off: true }), false, '"never ship" stays off');
  assert.equal(shipOn({ on: true, confirmed: false }), true);
  assert.equal(shipOn({ on: false, confirmed: true }), false);
  const pid = 'c:/x/shipswitch';
  assert.equal(shipInfo(pid).on, false);
  assert.equal(setShip(pid, { on: true }).on, true);
  assert.equal(setShip(pid, { off: true }).on, false, 'older pages send off');
  assert.equal(setShip(pid, { recipe: { check: ['npm test'] }, confirmed: true }).on, true, 'confirming a recipe switches it on');
});

test('stepsFor runs a step only when a changed file matches its when', () => {
  const steps = [{ run: 'gate', when: null }, { run: 'build', when: '^web/' }, { run: '@restart', when: '^server/' }];
  assert.deepEqual(stepsFor(steps, ['web/src/a.ts']).map(s => s.run), ['gate', 'build']);
  assert.deepEqual(stepsFor(steps, ['server\\index.mjs']).map(s => s.run), ['gate', '@restart'], 'Windows separators are folded');
  assert.deepEqual(stepsFor(steps, ['README.md']).map(s => s.run), ['gate']);
  assert.deepEqual(stepsFor(steps, null).map(s => s.run), ['gate', 'build', '@restart'], 'unknown changes run everything');
});

// the gate: Code Tycoon itself never ships without its tests passing
test('Code Tycoon\'s own recipe runs the full gate before anything ships', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));
  assert.ok(pkg.scripts.gate, 'package.json has a gate script');
  assert.deepEqual(SELF_RECIPE.check, [{ run: 'npm run gate', when: null }]);
  assert.match(pkg.scripts.prepublishOnly, /npm run gate/, 'npm publish runs the gate too');
});

test('runCmd reports exit codes and output', async () => {
  const ok = await runCmd('node -e "console.log(42)"', REPO);
  assert.equal(ok.ok, true);
  assert.match(ok.out, /42/);
  const bad = await runCmd('node -e "process.exit(3)"', REPO);
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 3);
});

// regression: the card showed the last four lines, a banner and advice, and not what had failed
test('failLines picks the lines that say what went wrong', () => {
  const out = failLines([
    '[hc] --- smoke: 26 pass, 2 warn, 0 fail (40s)',
    '[hc]   FAIL [flows] shopper: page.goto: Timeout 20000ms exceeded.',
    '[hc] [17:12:25] ABORT: rolled back', '',
    '!!!!!!!!!!!!!!!!!!!!',
    '!! PROMOTE FAILED ON hc - release.sh rolled hc back to its previous release.',
    '!! ALREADY LIVE with 17d58e31: main  -> the boxes now run DIFFERENT commits.',
    '!! Fix and re-run:  bash release.sh', '!!!!!!!!!!!!!!!!!!!!'].join('\n')).split('\n');
  assert.equal(out.length, 4);
  assert.match(out[0], /Timeout 20000ms/);
  assert.match(out[2], /^PROMOTE FAILED ON hc/);
  assert.match(out[3], /^ALREADY LIVE/);
  assert.equal(failLines('one\ntwo\n!!!!'), 'one\ntwo', 'nothing recognised: the last lines');
});
