#!/usr/bin/env node
// Unit and regression tests: node's own test runner, no test framework to install.
//
//   npm test                    every test/**/*.test.mjs
//   npm test -- worktree paths  only files whose name contains one of the words
//
// Every run gets a throwaway home folder: HOME/USERPROFILE/APPDATA point into it, the
// database is a fresh file per test process, git reads a gitconfig made here (no system
// or user config, so core.autocrlf and hooks on this machine can't change results), and
// every CODETYCOON_*/CLAUDE_*/GEMINI_*/CODEX_* setting of the caller is dropped. A test
// can never touch the real ~/.codetycoon, ~/.claude or a real project.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const TEST_DIR = path.join(ROOT, 'test');
const filters = process.argv.slice(2).filter(a => !a.startsWith('-'));
const passThrough = process.argv.slice(2).filter(a => a.startsWith('-'));

function find(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory() && e.name !== 'fixtures') out.push(...find(p));
    else if (e.isFile() && e.name.endsWith('.test.mjs')) out.push(p);
  }
  return out.sort();
}
const files = find(TEST_DIR).filter(f => !filters.length || filters.some(w => path.basename(f).includes(w)));
if (!files.length) { console.error('no test files match ' + filters.join(' ')); process.exit(1); }

// realpath: on GitHub's Windows runner TEMP is an 8.3 short name (RUNNER~1) while git reports
// the long one (runneradmin), so path comparisons in tests failed only in CI
const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ct-test-')));
for (const d of ['AppData/Roaming', 'AppData/Local', '.claude/projects', 'tmp']) fs.mkdirSync(path.join(home, d), { recursive: true });
const gitconfig = path.join(home, '.gitconfig');
fs.writeFileSync(gitconfig, '[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n[core]\n\tautocrlf = false\n[commit]\n\tgpgsign = false\n');

const env = {};
for (const [k, v] of Object.entries(process.env)) if (!/^(CODETYCOON_|VISUALIZER_|CLAUDE_|GEMINI_|CODEX_|OPENCODE|XDG_|GIT_|NODE_OPTIONS$)/i.test(k)) env[k] = v;
// regression: tests passed here only because claude is on this PATH, and failed on GitHub, which has no
// CLI (0.5.3 did not publish). A test that needs one sets CODETYCOON_CLAUDE/_CODEX/_GEMINI/_OPENCODE/_ANTIGRAVITY itself.
const has = (dir, names) => names.some(n => ['', '.exe', '.cmd'].some(x => fs.existsSync(path.join(dir, n + x))));
for (const k of Object.keys(env)) if (/^path$/i.test(k)) {
  env[k] = env[k].split(path.delimiter).filter(d => !d || !has(d, ['claude', 'codex', 'gemini', 'opencode', 'agy']) || has(d, ['node', 'git'])).join(path.delimiter);
}
Object.assign(env, {
  HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
  CT_TEST_HOME: home, CT_REPO: ROOT,
  GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
  CODETYCOON_AUTOUPDATE: '0',
  // never ask the CLIs installed here for their model lists (server/models.mjs)
  CODETYCOON_MODEL_LIST: '0',
  // temp lives inside the home, so the home itself is not a temp folder: projects made there
  // count as projects (isTempPath hides anything under os.tmpdir())
  TEMP: path.join(home, 'tmp'), TMP: path.join(home, 'tmp'), TMPDIR: path.join(home, 'tmp'),
});

const args = ['--no-warnings', '--experimental-transform-types', '--import', pathToFileURL(path.join(TEST_DIR, 'setup.mjs')).href,
  '--experimental-test-module-mocks', '--test', '--test-reporter=spec', '--test-force-exit', '--test-concurrency=4', ...passThrough, ...files];
const r = spawnSync(process.execPath, args, { cwd: home, env, stdio: 'inherit' });
try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 }); } catch {}
process.exit(r.status ?? 1);
