// The Windows watchdog: a scheduled task that starts the server again when it is down,
// installed and removed with the start-at-login launcher. schtasks is faked: no real task.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../server/paths.mjs';
import { setWatchdog, setAutostart, watchdogScript, watchdogTaskXml, _setSchtasks, WATCHDOG_TASK } from '../server/autostart.mjs';

const VBS = path.join(DATA_DIR, 'watchdog.vbs');

// records every schtasks call; `fail` lists the verbs that should fail ('/query', '/delete', '/create')
function fake(fail = []) {
  const calls = [];
  _setSchtasks(args => {
    const xmlAt = args.indexOf('/xml');
    calls.push({ args, xml: xmlAt >= 0 ? fs.readFileSync(args[xmlAt + 1]) : null });
    if (fail.includes(args[0])) throw Object.assign(new Error('failed'), { stderr: 'ERROR: failed' });
  });
  return calls;
}

test('watchdog install writes the script and registers the task from UTF-16 XML', () => {
  const calls = fake();
  const launcher = 'C:\\Users\\x\\Start "Menu"\\CodeTycoon.vbs';
  assert.equal(setWatchdog('install', launcher), 'watchdog every 2 minutes');
  const vbs = fs.readFileSync(VBS, 'utf8');
  assert.match(vbs, /launcher = "C:\\Users\\x\\Start ""Menu""\\CodeTycoon\.vbs"/);
  assert.match(vbs, /&H80072EFD/, 'only a refused connection counts as down');
  assert.match(vbs, /WScript\.Sleep 20000/, 'looks twice before starting a server');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args.slice(0, 3), ['/create', '/tn', WATCHDOG_TASK]);
  assert.equal(calls[0].xml[0], 0xff, 'BOM');
  assert.equal(calls[0].xml[1], 0xfe, 'UTF-16 LE');
  const xml = calls[0].xml.toString('utf16le');
  assert.match(xml, /<Interval>PT2M<\/Interval>/);
  assert.match(xml, /<DisallowStartIfOnBatteries>false/);
  assert.ok(xml.includes(VBS.replace(/&/g, '&amp;')), 'the task runs the written script');
  assert.equal(fs.existsSync(path.join(DATA_DIR, 'watchdog-task.xml')), false, 'temporary XML is removed');
});

test('watchdog install reports a refused task instead of throwing', () => {
  fake(['/create']);
  assert.match(setWatchdog('install', 'C:\\l.vbs'), /^no watchdog \(ERROR: failed\)/);
  assert.equal(fs.existsSync(path.join(DATA_DIR, 'watchdog-task.xml')), false);
});

test('watchdog uninstall deletes the task and the script', () => {
  setWatchdog('install', 'C:\\l.vbs');
  const calls = fake();
  assert.equal(setWatchdog('uninstall'), 'watchdog removed');
  assert.deepEqual(calls.map(c => c.args[0]), ['/query', '/delete']);
  assert.equal(fs.existsSync(VBS), false);
});

test('watchdog uninstall with no task left is a clean no-op', () => {
  const calls = fake(['/query']);
  assert.equal(setWatchdog('uninstall'), 'watchdog removed');
  assert.deepEqual(calls.map(c => c.args[0]), ['/query'], 'nothing to delete');
});

test('watchdog uninstall names the task when it cannot delete it', () => {
  fake(['/delete']);
  assert.match(setWatchdog('uninstall'), new RegExp(`delete the task "${WATCHDOG_TASK}"`));
});

test('the script and the task XML stand alone', () => {
  assert.match(watchdogScript('C:\\a.vbs'), /\r\n/, 'CRLF for wscript');
  assert.match(watchdogTaskXml('C:\\a&b\\w.vbs'), /"C:\\a&amp;b\\w\.vbs"/);
});

// the real switch, as the overview and `code-tycoon autostart` use it (Windows, after a build)
const canRoundTrip = process.platform === 'win32' && fs.existsSync(path.resolve(import.meta.dirname, '..', 'dist', 'index.html'));
test('start at login installs the watchdog and uninstall removes both', { skip: !canRoundTrip && 'Windows with dist/ only' }, () => {
  const calls = fake();
  assert.match(setAutostart('install'), /watchdog every 2 minutes/);
  const launcher = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'CodeTycoon.vbs');
  assert.ok(fs.existsSync(launcher) && fs.existsSync(VBS));
  assert.ok(fs.readFileSync(VBS, 'utf8').includes(launcher), 'the watchdog runs the login launcher');
  assert.match(setAutostart('uninstall'), /watchdog removed/);
  assert.equal(fs.existsSync(launcher), false);
  assert.equal(fs.existsSync(VBS), false);
  assert.deepEqual(calls.map(c => c.args[0]), ['/create', '/query', '/delete']);
});
