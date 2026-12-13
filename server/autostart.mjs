// npm run autostart:install / autostart:uninstall, or the setup buttons on the overview
// Starts the server at login, logging to ~/.codetycoon/server.log:
//   Windows: a hidden launcher in the user's Startup folder
//   macOS:   a LaunchAgent in ~/Library/LaunchAgents
//   Linux:   a systemd user service in ~/.config/systemd/user
// Run through npx, the package sits in npm's cache, which npm may clear, so the
// app is copied to ~/.codetycoon/app and the launcher points there.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { DATA_DIR } from './paths.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = os.homedir();
const APP = path.join(DATA_DIR, 'app');
const log = path.join(DATA_DIR, 'server.log');
// launchd and systemd start with a bare PATH, so node is named by its full path
const node = process.execPath;
const fromNpx = /[\\/]_npx[\\/]/.test(ROOT);

const xml = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// systemd: quote each argument, escape \ " and %
const unitArg = s => '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%') + '"';
// cmd /c strips the outer pair of quotes, VBScript doubles every quote
const vbs = s => '"' + s.replace(/"/g, '""') + '"';

const targets = {
  win32: {
    file: path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'CodeTycoon.vbs'),
    // window style 0 = hidden; False = do not wait
    body: root => [
      'Set sh = CreateObject("WScript.Shell")',
      `sh.CurrentDirectory = "${root}"`,
      `sh.Run ${vbs(`cmd /c ""${node}" --no-warnings server\\index.mjs >> "${log}" 2>&1"`)}, 0, False`,
      '',
    ].join('\r\n'),
  },
  darwin: {
    file: path.join(home, 'Library', 'LaunchAgents', 'dev.codetycoon.server.plist'),
    body: root => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>dev.codetycoon.server</string>
  <key>ProgramArguments</key>
  <array><string>${xml(node)}</string><string>--no-warnings</string><string>server/index.mjs</string></array>
  <key>WorkingDirectory</key><string>${xml(root)}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`,
  },
  linux: {
    file: path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'systemd', 'user', 'codetycoon.service'),
    body: root => `[Unit]
Description=Code Tycoon server

[Service]
WorkingDirectory=${unitArg(root)}
ExecStart=${unitArg(node)} --no-warnings server/index.mjs
StandardOutput=append:${log}
StandardError=append:${log}
Restart=on-failure

[Install]
WantedBy=default.target
`,
    after: on => systemctl(on ? ['enable', 'codetycoon.service'] : ['disable', 'codetycoon.service']),
  },
};

// Launchers written before the rename (Visualizer). Removed on install and
// uninstall, or the old one would start a second server at login.
const legacy = {
  win32: () => fs.rmSync(path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Visualizer.vbs'), { force: true }),
  darwin: () => fs.rmSync(path.join(home, 'Library', 'LaunchAgents', 'dev.visualizer.server.plist'), { force: true }),
  linux: () => {
    const f = path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'systemd', 'user', 'visualizer.service');
    if (!fs.existsSync(f)) return;
    try { execFileSync('systemctl', ['--user', 'disable', 'visualizer.service'], { stdio: 'ignore' }); } catch {}
    fs.rmSync(f, { force: true });
  },
};

function systemctl(args) {
  try { execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' }); execFileSync('systemctl', ['--user', ...args], { stdio: 'ignore' }); }
  catch { throw new Error(`could not run \`systemctl --user ${args.join(' ')}\`; this needs a systemd user session`); }
}

// the parts of the package the server needs, plus its one dependency
function copyApp() {
  const ws = path.dirname(createRequire(import.meta.url).resolve('ws'));
  fs.rmSync(APP, { recursive: true, force: true });
  for (const d of ['bin', 'server', 'dist', 'package.json']) fs.cpSync(path.join(ROOT, d), path.join(APP, d), { recursive: true });
  fs.cpSync(ws, path.join(APP, 'node_modules', 'ws'), { recursive: true });
}

// Windows: a Startup-folder launcher starts the server once per login and never again, so a
// scheduled task (every 2 minutes while the user is logged on) runs watchdog.vbs, which runs
// the launcher again when the port refuses connections twice, 20 s apart. Only "refused"
// counts: during its startup backfill the server answers slowly but is up. The second look
// lets an @restart finish (old process gone, new one still loading); a second server would
// load every module (board re-routing, resumed restarts) before finding the port taken.
// Installed and removed together with the launcher (setAutostart).
export const WATCHDOG_TASK = 'CodeTycoon watchdog';
const WATCHDOG = path.join(DATA_DIR, 'watchdog.vbs');
let schtasks = args => execFileSync('schtasks', args, { stdio: 'pipe', windowsHide: true });
export function _setSchtasks(fn) { schtasks = fn; }

export const watchdogScript = launcher => [
  `' Code Tycoon watchdog, run every 2 minutes by the scheduled task "${WATCHDOG_TASK}".`,
  `' Starts the server with the login launcher when nothing listens on its port.`,
  `' Remove both with: code-tycoon autostart uninstall (or the start-at-login switch).`,
  'Option Explicit',
  'Dim sh, fso, port, launcher',
  'Set sh = CreateObject("WScript.Shell")',
  'Set fso = CreateObject("Scripting.FileSystemObject")',
  `launcher = "${launcher.replace(/"/g, '""')}"`,
  'port = sh.ExpandEnvironmentStrings("%CODETYCOON_PORT%")',
  'If port = "%CODETYCOON_PORT%" Or port = "" Then port = "4400"',
  '',
  "' 80072EFD = could not connect; a timeout or any answer means the server is there",
  'Function Refused()',
  '  Dim x',
  '  Refused = False',
  '  On Error Resume Next',
  '  Set x = CreateObject("MSXML2.ServerXMLHTTP.6.0")',
  '  x.setTimeouts 5000, 5000, 15000, 15000',
  '  x.open "GET", "http://127.0.0.1:" & port & "/api/version", False',
  '  x.send',
  '  If Err.Number = &H80072EFD Then Refused = True',
  'End Function',
  '',
  'If Not Refused() Then WScript.Quit',
  'WScript.Sleep 20000',
  'If Not Refused() Then WScript.Quit',
  'If Not fso.FileExists(launcher) Then WScript.Quit',
  'sh.Run "wscript.exe //B //Nologo """ & launcher & """", 0, False',
  '',
].join('\r\n');

// XML rather than `schtasks /sc minute`, whose tasks skip runs on battery power.
// A start boundary in the past repeats from now on; /sc onlogon would need admin rights.
export const watchdogTaskXml = script => `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Starts Code Tycoon again when its server is down. Remove with: code-tycoon autostart uninstall</Description></RegistrationInfo>
  <Triggers>
    <TimeTrigger>
      <StartBoundary>2020-01-01T00:00:00</StartBoundary>
      <Repetition><Interval>PT2M</Interval><StopAtDurationEnd>false</StopAtDurationEnd></Repetition>
      <Enabled>true</Enabled>
    </TimeTrigger>
  </Triggers>
  <Principals><Principal id="Author"><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT2M</ExecutionTimeLimit>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author">
    <Exec><Command>wscript.exe</Command><Arguments>//B //Nologo "${xml(script)}"</Arguments></Exec>
  </Actions>
</Task>
`;

export function setWatchdog(mode, launcher) {
  if (mode === 'uninstall') {
    // schtasks' messages are localized: ask whether the task exists, then delete it
    let exists = true, gone = true;
    try { schtasks(['/query', '/tn', WATCHDOG_TASK]); } catch { exists = false; }
    if (exists) try { schtasks(['/delete', '/tn', WATCHDOG_TASK, '/f']); } catch { gone = false; }
    fs.rmSync(WATCHDOG, { force: true });
    return gone ? 'watchdog removed' : 'watchdog script removed; delete the task "' + WATCHDOG_TASK + '" in Task Scheduler';
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(WATCHDOG, watchdogScript(launcher));
  const def = path.join(DATA_DIR, 'watchdog-task.xml');
  // schtasks reads task XML reliably only as UTF-16 with a BOM
  fs.writeFileSync(def, Buffer.from('﻿' + watchdogTaskXml(WATCHDOG), 'utf16le'));
  try { schtasks(['/create', '/tn', WATCHDOG_TASK, '/xml', def, '/f']); return 'watchdog every 2 minutes'; }
  catch (e) { return 'no watchdog (' + String(e.stderr || e.message).trim() + ')'; }
  finally { fs.rmSync(def, { force: true }); }
}

const target = () => targets[process.platform];
// the copy the launcher starts (and `code-tycoon setup` starts right away)
export const launchRoot = () => (fromNpx ? APP : ROOT);
// in a container the entrypoint starts the server; "start at login" means nothing there
export const autostartSupported = () => !!target() && !process.env.CODETYCOON_CONTAINER;
export const autostartInstalled = () => !!target() && fs.existsSync(target().file);

export function setAutostart(mode) {
  if (mode !== 'install' && mode !== 'uninstall') throw new Error('usage: autostart.mjs install|uninstall');
  const t = target();
  if (!t) throw new Error(`autostart is not set up for ${process.platform}`);
  legacy[process.platform]?.();
  const win = process.platform === 'win32';
  if (mode === 'uninstall') {
    if (fs.existsSync(t.file)) t.after?.(false);
    fs.rmSync(t.file, { force: true });
    return 'removed ' + t.file + (win ? '; ' + setWatchdog('uninstall') : '');
  }
  if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) throw new Error('run `npm run build` first');
  if (fromNpx) copyApp();
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.mkdirSync(path.dirname(t.file), { recursive: true });
  fs.writeFileSync(t.file, t.body(fromNpx ? APP : ROOT));
  t.after?.(true);
  return 'installed ' + t.file + (win ? '; ' + setWatchdog('install', t.file) : '');
}

// A newer `npx code-tycoon` refreshes the copy the launcher starts next login.
export function refreshAutostart() {
  if (!fromNpx || !autostartInstalled()) return;
  const version = f => { try { return JSON.parse(fs.readFileSync(path.join(f, 'package.json'), 'utf8')).version; } catch { return null; } };
  if (version(APP) !== version(ROOT)) try { copyApp(); } catch {}
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(setAutostart(process.argv[2])); } catch (e) { console.log(e.message); process.exit(1); }
}
