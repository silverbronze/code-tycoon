#!/usr/bin/env node
// The gate every change passes before it ships: `npm run gate`.
//   1. syntax   node --check on every server/bin/scripts .mjs (server code has no compiler)
//   2. types    tsc --noEmit (Vite builds even with type errors, so this is the only type check)
//   3. tests    unit, regression and server smoke tests (scripts/test.mjs, test/)
//   4. ui       the built app in a real Chrome: every page at rest, every frame of what opens and
//               closes (scripts/ui.mjs). CODETYCOON_UI_GATE=0 leaves it out, and says so
// All of them run, then it exits non-zero if any failed. The board's ship recipe for Code Tycoon
// (SELF_RECIPE in server/ship.mjs), `npm publish` (prepublishOnly) and CI run this same gate.
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const results = [];
function step(name, fn) {
  const t = Date.now();
  process.stdout.write(`\n── ${name}\n`);
  let ok = false;
  try { ok = fn(); } catch (e) { console.error(e.message); }
  results.push({ name, ok, s: ((Date.now() - t) / 1000).toFixed(1) });
}
// a shell only for npx (a .cmd on Windows); node runs directly, its path may hold spaces
const run = (cmd, args, shell = false) => spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', shell }).status === 0;

step('syntax', () => {
  let files;
  try { files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', 'server', 'bin', 'scripts'], { cwd: ROOT, encoding: 'utf8' }).split('\n'); }
  catch { files = []; }
  files = files.filter(f => /\.(mjs|js)$/.test(f));
  let bad = 0;
  for (const f of files) {
    const r = spawnSync(process.execPath, ['--check', f], { cwd: ROOT, encoding: 'utf8' });
    if (r.status !== 0) { bad++; process.stderr.write(r.stderr); }
  }
  console.log(`${files.length - bad}/${files.length} files parse`);
  return files.length > 0 && bad === 0;
});
step('types', () => run('npx', ['tsc', '--noEmit', '-p', '.'], process.platform === 'win32'));
step('tests', () => run(process.execPath, ['scripts/test.mjs']));
const noUi = process.env.CODETYCOON_UI_GATE === '0';
if (!noUi) step('ui', () => run(process.execPath, ['scripts/ui.mjs']));

console.log('\n── gate');
for (const r of results) console.log(`${r.ok ? 'pass' : 'FAIL'}  ${r.name.padEnd(8)} ${r.s}s`);
if (noUi) console.log('SKIP  ui       (CODETYCOON_UI_GATE=0): nobody looked at the pages');
const failed = results.filter(r => !r.ok);
console.log(failed.length ? `\nGate failed: ${failed.map(r => r.name).join(', ')}. Nothing may ship until it passes.` : '\nGate passed.');
process.exit(failed.length ? 1 : 0);
