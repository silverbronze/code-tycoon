// Where the Codex, Gemini, OpenCode and Antigravity CLIs are on this machine (Claude Code: findClaudeCli() in paths.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isWin, HOME } from './paths.mjs';

// kept for a minute: asking takes ~50 ms and stops the server for that long
const seen = new Map(); // name -> { at, path, v }
export function which(name) {
  const had = seen.get(name);
  if (had && had.path === process.env.PATH && Date.now() - had.at < 60e3) return had.v;
  const v = lookUp(name);
  seen.set(name, { at: Date.now(), path: process.env.PATH, v });
  return v;
}
function lookUp(name) {
  try { return execFileSync(isWin ? 'where' : 'which', [name], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).split(/\r?\n/).filter(Boolean); }
  catch { return []; }
}
// Both ship as npm packages; on Windows the launcher is a .cmd that Node will not spawn without a
// shell, so run the package's own .js with this Node instead. [command, ...leading args] or null.
function findNpmCli(name, pinned, file) {
  const viaNode = p => /\.[cm]?js$/i.test(p) ? [process.execPath, p] : [p];
  if (pinned) return viaNode(pinned);
  const pkg = dir => path.join(dir, 'node_modules', ...file);
  const tries = process.env.APPDATA ? [pkg(path.join(process.env.APPDATA, 'npm'))] : [];
  for (const p of which(name)) {
    if (!isWin) return [p];
    if (/\.exe$/i.test(p)) return [p];
    tries.push(pkg(path.dirname(p)));
  }
  for (const t of tries) if (fs.existsSync(t)) return [process.execPath, t];
  return null;
}
export const findCodexCli = () => findNpmCli('codex', process.env.CODETYCOON_CODEX, ['@openai', 'codex', 'bin', 'codex.js']);
// OpenCode is one executable, inside the npm package (@opencode/cli is 2.x, opencode-ai 1.x), where its
// install script puts it, or in its desktop app, which brings its own: the app alone is enough.
export const OPENCODE_PKGS = ['@opencode/cli', 'opencode-ai'];
export function findOpencodeCli(env = process.env) {
  const pinned = env.CODETYCOON_OPENCODE, bin = isWin ? 'opencode.exe' : 'opencode';
  if (pinned) return !fs.existsSync(pinned) ? null : /\.[cm]?js$/i.test(pinned) ? [process.execPath, pinned] : [pinned];
  const tries = [];
  for (const p of which('opencode')) {
    if (!isWin || /\.exe$/i.test(p)) return [p];
    // npm's launcher names the package it starts (both may be there, one owns the command)
    let sh = ''; try { sh = fs.readFileSync(p, 'utf8').replace(/\\/g, '/'); } catch {}
    for (const k of OPENCODE_PKGS) if (sh.includes('/' + k + '/')) tries.push(path.join(path.dirname(p), 'node_modules', k, 'bin', bin));
  }
  if (env.APPDATA) for (const k of OPENCODE_PKGS) tries.push(path.join(env.APPDATA, 'npm', 'node_modules', k, 'bin', bin));
  tries.push(path.join(HOME, '.opencode', 'bin', bin));
  if (isWin && env.LOCALAPPDATA) tries.push(path.join(env.LOCALAPPDATA, 'Programs', 'ai.opencode.desktop', 'resources', 'opencode-cli.exe'));
  if (process.platform === 'darwin') tries.push('/Applications/OpenCode.app/Contents/Resources/opencode-cli');
  const at = tries.find(t => fs.existsSync(t));
  return at ? [at] : null;
}
// Antigravity CLI is one executable, `agy`, put there by Google's install script; it updates itself
export function findAntigravityCli(env = process.env) {
  const pinned = env.CODETYCOON_ANTIGRAVITY, bin = isWin ? 'agy.exe' : 'agy';
  if (pinned) return !fs.existsSync(pinned) ? null : /\.[cm]?js$/i.test(pinned) ? [process.execPath, pinned] : [pinned];
  const at = [...which('agy').filter(p => !isWin || /\.exe$/i.test(p)), ...(isWin && env.LOCALAPPDATA ? [path.join(env.LOCALAPPDATA, 'agy', 'bin', bin)] : []), path.join(HOME, '.local', 'bin', bin)].find(f => fs.existsSync(f));
  return at ? [at] : null;
}
export const findGeminiCli = () => findNpmCli('gemini', process.env.CODETYCOON_GEMINI, ['@google', 'gemini-cli', 'bundle', 'gemini.js']);
