// The ways into a terminal on the PC (termpage.ts): an icon in the message box of a task's or a
// session's page (opens in the folder it works in), and a chip on the home and a project's page.
// Small on purpose: these pages must not pull xterm.js in; the page itself is loaded on demand.
import { api } from './api';
import { termHash } from './routes';

const ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 8 4 4-4 4"/><path d="M12 17h7"/></svg>';

// type: a command written on its first line, not run
export type TermAt = { task?: string; sid?: string; pid?: string; title?: string; type?: string };

export async function openTermAt(at: TermAt) {
  const t = await api.openTerm(at);
  location.hash = termHash(t.id);
}

// an action a task left for the user at a console: the command, typed into a terminal in the task's folder
export function runInTerm(task: string, cmd: string) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'chip go';
  b.textContent = 'Run in terminal';
  b.title = 'Opens a terminal on the PC in the task\'s folder with this command typed in: check it, press Enter, then Done';
  b.addEventListener('click', () => { openTermAt({ task, type: cmd }).catch(e => { b.title = 'Could not open a terminal: ' + e.message; }); });
  return b;
}

// a bare icon, as the mic, Attach and git beside it (.box-icons)
export function termButton(at: () => TermAt) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'icon-btn term-btn'; b.innerHTML = ICON;
  b.title = 'Open a terminal on the PC in this folder: for logins, 2FA codes, prompts, publishing';
  b.setAttribute('aria-label', 'Open a terminal in this folder');
  b.addEventListener('click', () => { openTermAt(at()).catch(e => { b.title = 'Could not open a terminal: ' + e.message; }); });
  return b;
}
