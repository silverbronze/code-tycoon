// Terminals: a real shell on this PC (PowerShell on Windows, the login shell elsewhere), typed
// into from any page of the app, through the tunnel too (it carries every WebSocket path). For
// what needs a person at a console: logins, 2FA codes, prompts, `npm publish`.
//
// A terminal outlives the page that opened it: a phone that sleeps or a tab that is closed comes
// back to the same shell, its recent output replayed. It ends when its shell exits or is closed.
//
// The real console (so prompts, colours and full-screen tools work) is node-pty's ConPTY/forkpty.
// It is not a dependency of the published package (`ws` is the only one): a dev checkout has it in
// devDependencies, any other install fetches it once into ~/.codetycoon/pty on first use. Until
// then, or when that fails, the shell runs on plain pipes (no prompts that need a console).
//
// WebSocket /term?id=<id>   page → PC {t:'in', d} | {t:'size', cols, rows}
//                           PC → page {t:'out', d} | {t:'info', term} | {t:'exit', code}
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { DATA_DIR } from './paths.mjs';

const PTY_PKG = '@lydell/node-pty';
const PTY_DIR = path.join(DATA_DIR, 'pty');
const KEEP = 256 * 1024; // output kept for a page that comes back
const terms = new Map(); // id -> term

let ptyMod; // undefined: not looked for yet, null: none
let installing = null;
const fromDir = dir => { try { return createRequire(path.join(dir, 'package.json'))(PTY_PKG); } catch { return null; } };
async function loadPty() {
  if (ptyMod !== undefined) return ptyMod;
  if (process.env.CODETYCOON_PTY === 'pipe') return (ptyMod = null);
  try { const m = await import(PTY_PKG); return (ptyMod = m.default || m); } catch {}
  if ((ptyMod = fromDir(PTY_DIR))) return ptyMod;
  installing ||= new Promise(done => {
    fs.mkdirSync(PTY_DIR, { recursive: true });
    if (!fs.existsSync(path.join(PTY_DIR, 'package.json'))) fs.writeFileSync(path.join(PTY_DIR, 'package.json'), '{"name":"codetycoon-pty","private":true}\n');
    // npm is a .cmd on Windows: it needs a shell there
    const p = spawn('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error', PTY_PKG], { cwd: PTY_DIR, shell: process.platform === 'win32', windowsHide: true, stdio: 'ignore' });
    p.on('error', () => done(null));
    p.on('exit', () => done(fromDir(PTY_DIR)));
  });
  return (ptyMod = await installing);
}

function shellOf() {
  if (process.env.CODETYCOON_SHELL) return { file: process.env.CODETYCOON_SHELL, args: [] };
  if (process.platform === 'win32') {
    const pwsh = (process.env.PATH || '').split(';').map(d => path.join(d, 'pwsh.exe')).find(f => { try { return fs.statSync(f).isFile(); } catch { return false; } });
    return { file: pwsh || 'powershell.exe', args: ['-NoLogo'] };
  }
  return { file: process.env.SHELL || '/bin/bash', args: ['-l'] };
}

const isDir = d => { try { return !!d && fs.statSync(d).isDirectory(); } catch { return false; } };
const view = t => ({ id: t.id, cwd: t.cwd, shell: path.basename(t.shell), started: t.started, pty: t.pty, exited: t.exited, title: t.title });

export const listTerms = () => [...terms.values()].map(view).sort((a, b) => a.started - b.started);
export const termOf = id => { const t = terms.get(id); return t ? view(t) : null; };

// a new shell in cwd (the home when it is not a folder)
// type: a command put on its first line, not run: the user reads it and presses Enter
export async function openTerm({ cwd, title, type, cols = 100, rows = 30 } = {}) {
  const dir = isDir(cwd) ? path.resolve(cwd) : os.homedir();
  const sh = shellOf();
  const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' };
  delete env.CODETYCOON_PORT; // a `code-tycoon` typed in it is the user's, not this server's settings
  const t = { id: crypto.randomBytes(6).toString('hex'), cwd: dir, shell: sh.file, title: title || path.basename(dir) || dir, started: Date.now(), out: '', exited: null, pages: new Set() };
  const pty = await loadPty();
  const put = d => {
    t.out += d; if (t.out.length > KEEP) t.out = t.out.slice(-KEEP);
    for (const p of t.pages) tell(p, { t: 'out', d });
  };
  const ended = code => {
    if (t.exited) return;
    t.exited = { code: code ?? null, at: Date.now() };
    for (const p of t.pages) tell(p, { t: 'exit', code: t.exited.code });
    // a finished terminal stays readable for a while, then goes
    setTimeout(() => { if (terms.get(t.id) === t) terms.delete(t.id); }, 10 * 60e3).unref();
  };
  if (pty) {
    t.pty = true;
    const p = pty.spawn(sh.file, sh.args, { name: 'xterm-256color', cols, rows, cwd: dir, env, useConpty: true });
    p.onData(put);
    p.onExit(e => ended(e.exitCode));
    t.write = d => p.write(d);
    t.resize = (c, r) => { try { p.resize(c, r); } catch {} };
    t.kill = () => { try { p.kill(); } catch {} };
  } else {
    t.pty = false;
    const p = spawn(sh.file, process.platform === 'win32' ? ['-NoLogo', '-NoProfile', '-Command', '-'] : ['-i'], { cwd: dir, env, windowsHide: true });
    p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8');
    p.stdout.on('data', put); p.stderr.on('data', put);
    p.on('error', e => { put('\r\n' + e.message + '\r\n'); ended(1); });
    p.on('exit', ended);
    // no console: show what is typed, and send whole lines
    let line = '';
    t.write = d => {
      for (const ch of d) {
        if (ch === '\r' || ch === '\n') { put('\r\n'); p.stdin.write(line + '\n'); line = ''; }
        else if (ch === '\x7f' || ch === '\b') { if (line) { line = line.slice(0, -1); put('\b \b'); } }
        else if (ch === '\x03') { line = ''; put('^C\r\n'); }
        else if (ch >= ' ') { line += ch; put(ch); }
      }
    };
    t.resize = () => {};
    t.kill = () => { try { p.kill(); } catch {} };
    put('(no console here: prompts that need one will not work)\r\nPS ' + dir + '> ');
  }
  if (typeof type === 'string' && type.trim()) {
    // once the shell has drawn its prompt (its first output, then a quiet moment)
    const line = type.replace(/[\r\n]+/g, ' ').trim();
    let timer = null;
    const go = () => { if (!t.exited && !t.typed) { t.typed = true; t.write(line); } };
    const was = t.out.length;
    const watch = setInterval(() => { if (t.out.length > was) { clearInterval(watch); clearTimeout(timer); timer = setTimeout(go, 400); } }, 100);
    setTimeout(() => { clearInterval(watch); go(); }, 4000).unref();
  }
  terms.set(t.id, t);
  return view(t);
}

export function closeTerm(id) {
  const t = terms.get(id);
  if (!t) return false;
  terms.delete(id);
  t.kill();
  for (const p of t.pages) { tell(p, { t: 'exit', code: t.exited?.code ?? null }); try { p.close(); } catch {} }
  return true;
}

const tell = (ws, o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };

// a page on /term?id=: gets what was written so far, then everything new
export function attachTerm(ws, id) {
  const t = terms.get(id);
  if (!t) { tell(ws, { t: 'gone' }); ws.close(); return; }
  t.pages.add(ws);
  tell(ws, { t: 'info', term: view(t) });
  if (t.out) tell(ws, { t: 'out', d: t.out });
  if (t.exited) tell(ws, { t: 'exit', code: t.exited.code });
  ws.on('message', m => {
    let f; try { f = JSON.parse(String(m)); } catch { return; }
    if (t.exited) return;
    if (f.t === 'in' && typeof f.d === 'string') t.write(f.d);
    else if (f.t === 'size' && f.cols > 1 && f.rows > 1) t.resize(Math.min(500, f.cols | 0), Math.min(200, f.rows | 0));
  });
  ws.on('close', () => t.pages.delete(ws));
  ws.on('error', () => {});
}

export function closeAllTerms() { for (const id of [...terms.keys()]) closeTerm(id); }
