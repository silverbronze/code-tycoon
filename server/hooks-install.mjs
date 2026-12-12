// npm run hooks:install / hooks:uninstall, or the setup buttons on the overview
// Adds Code Tycoon's hook to the settings.json of every Claude config folder (~/.claude and
// any other found, see CLAUDE_DIRS: one per subscription is common), backup first, and keeps
// transcripts from being auto-deleted after 30 days. The hook is an HTTP hook:
// Claude Code posts the payload itself (about 10 ms, silent when Code Tycoon is
// down) instead of starting a node process per event. CODETYCOON_HOOK=command
// installs the old command hook instead.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { CLAUDE_DIR, CLAUDE_DIRS, DATA_DIR, PORT, OWN_DIR_RE, findClaudeCli } from './paths.mjs';
import { GEMINI_HOME } from './gemini.mjs';

const SETTINGS = path.join(CLAUDE_DIR, 'settings.json');
const settingsOf = c => path.join(c.dir, 'settings.json');
// folders Claude Code has used (the default one always counts: it is where a fresh install goes)
const inUse = () => CLAUDE_DIRS.filter(c => c.isDefault || fs.existsSync(c.projects) || fs.existsSync(settingsOf(c)));
const HOOK = path.join(DATA_DIR, 'hook.mjs');
const TOKEN_FILE = path.join(DATA_DIR, 'token');
const URL = `http://127.0.0.1:${PORT}/hook`;
const EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PermissionRequest', 'Notification', 'Stop', 'SubagentStop', 'SessionEnd'];
const TOOL_EVENTS = new Set(['PreToolUse', 'PostToolUse', 'PermissionRequest']);
// PermissionRequest is held open until the user answers in Code Tycoon (perms.mjs: at most
// 9 min for a board run, 45 s for your own session), so its timeout is long
const TIMEOUT = { PermissionRequest: 600 };

// ours under either name (Visualizer before the rename), so a reinstall replaces old entries
export const isOurs = h => (typeof h?.command === 'string' && OWN_DIR_RE.test(h.command) && h.command.includes('hook.mjs'))
  || (h?.type === 'http' && typeof h.url === 'string' && /^http:\/\/127\.0\.0\.1:\d+\/hook$/.test(h.url)
    && !!(h.headers?.['x-codetycoon-token'] || h.headers?.['x-visualizer-token']));

function readSettings(file = SETTINGS) {
  const raw = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '{}';
  return { raw, settings: JSON.parse(raw) };
}

const installedIn = file => {
  try {
    const s = readSettings(file).settings;
    return EVENTS.every(ev => (s.hooks?.[ev] || []).some(g => (g.hooks || []).some(isOurs)));
  } catch { return false; }
};
export function hooksInstalled() { return inUse().every(c => installedIn(settingsOf(c))); }

export function setHooks(mode) {
  if (mode !== 'install' && mode !== 'uninstall') throw new Error('usage: hooks-install.mjs install|uninstall');
  return inUse().map(c => setHooksIn(c, mode)).join('\n');
}

function setHooksIn(c, mode) {
  const SETTINGS = settingsOf(c);
  if (mode === 'uninstall' && !fs.existsSync(SETTINGS)) return 'no Claude Code settings in ' + c.dir;
  const { raw, settings } = readSettings(SETTINGS);
  const tag = c.isDefault ? '' : '-' + c.label.replace(/[^\w.-]/g, '_');
  const backup = path.join(DATA_DIR, `settings${tag}.backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(backup, raw);

  let token = '';
  try { token = fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch {}
  if (!token && mode === 'install') { token = crypto.randomBytes(24).toString('hex'); fs.writeFileSync(TOKEN_FILE, token); }

  const useCommand = process.env.CODETYCOON_HOOK === 'command';
  settings.hooks ||= {};
  for (const ev of EVENTS) {
    const groups = (settings.hooks[ev] || []).map(g => ({ ...g, hooks: (g.hooks || []).filter(h => !isOurs(h)) })).filter(g => g.hooks.length);
    if (mode === 'install') {
      const entry = useCommand ? { type: 'command', command: `node "${HOOK}"`, timeout: TIMEOUT[ev] || 5 }
        : { type: 'http', url: URL, timeout: TIMEOUT[ev] || 2, headers: { 'x-codetycoon-token': token } };
      groups.push(TOOL_EVENTS.has(ev) ? { matcher: '*', hooks: [entry] } : { hooks: [entry] });
    }
    if (groups.length) settings.hooks[ev] = groups; else delete settings.hooks[ev];
  }
  if (!Object.keys(settings.hooks).length) delete settings.hooks;

  if (mode === 'install') {
    fs.copyFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'hook.mjs'), HOOK);
    if (!(settings.cleanupPeriodDays >= 3650)) settings.cleanupPeriodDays = 3650;
  }
  fs.mkdirSync(c.dir, { recursive: true });
  fs.writeFileSync(SETTINGS, JSON.stringify(settings, null, 2) + '\n');
  return `${mode}ed Code Tycoon hooks (${useCommand ? 'command' : 'http'}) in ${SETTINGS}\nbackup: ${backup}${mode === 'install' ? '\ncleanupPeriodDays: ' + settings.cleanupPeriodDays : ''}`;
}

// Gemini CLI (~/.gemini/settings.json): command hooks only, each one a new shell (PowerShell on
// Windows, about half a second), and tool hooks block the tool. So only what its session file
// cannot tell is hooked: the approval prompt (Notification) and the session's end.
const GEMINI_SETTINGS = path.join(GEMINI_HOME, 'settings.json');
const GEMINI_EVENTS = ['Notification', 'SessionEnd'];
const geminiCommand = () => process.platform === 'win32' ? `& "${process.execPath}" "${HOOK}"` : `"${process.execPath}" "${HOOK}"`;
export function geminiHooksInstalled() {
  try {
    const s = JSON.parse(fs.readFileSync(GEMINI_SETTINGS, 'utf8'));
    return GEMINI_EVENTS.every(ev => (s.hooks?.[ev] || []).some(g => (g.hooks || []).some(isOurs)));
  } catch { return false; }
}
export function setGeminiHooks(mode) {
  if (mode !== 'install' && mode !== 'uninstall') throw new Error('usage: install|uninstall');
  const raw = fs.existsSync(GEMINI_SETTINGS) ? fs.readFileSync(GEMINI_SETTINGS, 'utf8') : null;
  if (raw == null && mode === 'uninstall') return 'no Gemini CLI settings';
  const settings = raw ? JSON.parse(raw) : {};
  let backup = null;
  if (raw != null) { backup = path.join(DATA_DIR, `gemini-settings.backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`); fs.writeFileSync(backup, raw); }
  if (mode === 'install') {
    let token = ''; try { token = fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch {}
    if (!token) fs.writeFileSync(TOKEN_FILE, crypto.randomBytes(24).toString('hex'));
    fs.copyFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'hook.mjs'), HOOK);
  }
  settings.hooks ||= {};
  for (const ev of GEMINI_EVENTS) {
    const groups = (settings.hooks[ev] || []).map(g => ({ ...g, hooks: (g.hooks || []).filter(h => !isOurs(h)) })).filter(g => g.hooks.length);
    if (mode === 'install') groups.push({ hooks: [{ name: 'code-tycoon', type: 'command', command: geminiCommand(), timeout: 5000 }] });
    if (groups.length) settings.hooks[ev] = groups; else delete settings.hooks[ev];
  }
  if (!Object.keys(settings.hooks).length) delete settings.hooks;
  fs.mkdirSync(GEMINI_HOME, { recursive: true });
  fs.writeFileSync(GEMINI_SETTINGS, JSON.stringify(settings, null, 2) + '\n');
  return `${mode}ed Code Tycoon hooks in ${GEMINI_SETTINGS}${backup ? '\nbackup: ' + backup : ''}`;
}

// The hooks this machine's agents take: Claude Code's when it is here, Gemini CLI's when it is.
// Codex is read from its files alone (its hooks are still an experimental feature flag).
const claudeHere = () => CLAUDE_DIRS.some(c => fs.existsSync(c.projects)) || fs.existsSync(SETTINGS) || findClaudeCli() !== 'claude';
const geminiHere = () => fs.existsSync(GEMINI_HOME);
export function allHooksInstalled() {
  return (!claudeHere() || hooksInstalled()) && (!geminiHere() || geminiHooksInstalled());
}
export function setAllHooks(mode) {
  const out = [];
  if (claudeHere()) out.push(setHooks(mode));
  if (geminiHere()) out.push(setGeminiHooks(mode));
  return out.join('\n') || 'no agent here takes hooks';
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(process.argv[3] === 'gemini' ? setGeminiHooks(process.argv[2]) : setHooks(process.argv[2])); } catch (e) { console.log(e.message); process.exit(1); }
}
