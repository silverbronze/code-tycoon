// The permissions switch on every prompt box that starts or continues a Claude Code run:
// on = bypass permissions (the run may use any tool and command without asking, the default),
// off = ask me (edits are accepted, anything else Claude wants to run comes to Code Tycoon
// for Allow / Deny). The new-task boxes remember the last choice per browser.
import { h } from './util';

export type PermMode = 'full' | 'ask';
const KEY = 'vz-perm';

export function permDefault(): PermMode {
  try { return localStorage.getItem(KEY) === 'ask' ? 'ask' : 'full'; } catch { return 'full'; }
}
export function rememberPerm(m: PermMode) { try { localStorage.setItem(KEY, m); } catch {} }

const LABEL: Record<PermMode, string> = { full: 'Bypass permissions', ask: 'Ask me first' };
const TIP: Record<PermMode, string> = {
  full: 'On: Claude may run any command and tool without asking. Click to have it ask you first.',
  ask: 'Off: Claude asks you in Code Tycoon before running commands or tools (edits are accepted). Click to bypass permissions.',
};

function paint(b: HTMLButtonElement, m: PermMode, scope: string) {
  b.className = 'perm-sw' + (m === 'full' ? ' on' : '');
  b.setAttribute('aria-checked', String(m === 'full'));
  b.title = TIP[m] + (scope ? `\n(${scope})` : '');
  b.querySelector('.perm-lbl')!.textContent = LABEL[m];
}

// `onChange` gets the new mode. A `local` switch (a new-task box) repaints itself; a switch
// whose state lives on the server (a task, a reply) repaints on the redraw that follows.
export function permSwitch(mode: PermMode, onChange: (m: PermMode) => void,
  o: { disabled?: boolean; scope?: string; local?: boolean } = {}) {
  let cur = mode;
  const b = h('button', { type: 'button', role: 'switch', disabled: !!o.disabled,
    onclick: (e: Event) => {
      e.preventDefault();
      const next: PermMode = cur === 'full' ? 'ask' : 'full';
      if (o.local) { cur = next; paint(b, cur, o.scope || ''); }
      onChange(next);
    } },
    h('span', { class: 'perm-knob', 'aria-hidden': 'true' }), h('span', { class: 'perm-lbl' })) as HTMLButtonElement;
  paint(b, cur, o.scope || '');
  return b;
}
