// #/term/<id>: a terminal on the PC (server/terminal.mjs), from any screen, through the tunnel too:
// for what needs a person at a console (logins, 2FA codes, prompts, publishing). The shell stays
// when the page goes: coming back (a phone that slept, another tab) shows it with its output.
// #/term makes a new one in the home folder and takes its address (main.ts).
// Desktop: a tab, the terminal and a line of facts at its foot. Phone: a header with the way back,
// and a row of the keys a phone's keyboard lacks (Esc, Tab, Ctrl, arrows).
import '@xterm/xterm/css/xterm.css';
import './termpage.css';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { api, type Term } from './api';
import { h } from './util';
import { opening } from './motion';
import { goBack } from './nav';
import { isPhone } from './phonemq';
import { titleTab, shutTab } from './tabs';
import { askFirst } from './stopask';
import { fitKeyboard } from './keyboard';

// light, as the rest of the app; the bright yellows and whites of a dark console made readable on white
const THEME = {
  background: '#ffffff', foreground: '#111111', cursor: '#111111', cursorAccent: '#ffffff', selectionBackground: '#cfd8e6',
  black: '#111111', red: '#b3261e', green: '#1d7a33', yellow: '#8a6400', blue: '#1f5fbf', magenta: '#8a3ab9', cyan: '#0f7584', white: '#6b6b6b',
  brightBlack: '#555555', brightRed: '#d0342c', brightGreen: '#23903d', brightYellow: '#9c6f00', brightBlue: '#2b6fd6', brightMagenta: '#9b4cc9', brightCyan: '#13879a', brightWhite: '#333333',
};
// what the phone's key row sends
const KEYS: [string, string, string][] = [
  ['Esc', '\x1b', 'Escape'], ['Tab', '\t', 'Tab'], ['Ctrl', '', 'Hold Ctrl for the next key'], ['^C', '\x03', 'Stop the running command (Ctrl+C)'],
  ['↑', '\x1b[A', 'Up: the command before'], ['↓', '\x1b[B', 'Down'], ['←', '\x1b[D', 'Left'], ['→', '\x1b[C', 'Right'],
];

export class TermPage {
  root: HTMLElement;
  private term = new Terminal({ fontSize: 14, fontFamily: "'JetBrains Mono Variable', 'JetBrains Mono', Consolas, monospace", theme: THEME, cursorBlink: true, scrollback: 5000, allowProposedApi: false });
  private fit = new FitAddon();
  private screen = h('div', { class: 'tm-screen' });
  private facts = h('span', { class: 'tm-facts' });
  private name = h('h1', { class: 'ph-name' }, 'Terminal');
  private endBtn: HTMLButtonElement;
  private ws: WebSocket | null = null;
  private info: Term | null = null;
  private exited = false;
  private gone = false;
  private ctrl = false;
  private ctrlBtn: HTMLButtonElement | null = null;
  private ready: (content?: HTMLElement) => void;
  private ends: (() => void)[] = [];

  constructor(parent: HTMLElement, public id: string) {
    const phone = isPhone();
    this.endBtn = h('button', { type: 'button', class: 'chip', title: 'End this shell and what runs in it', onclick: () => this.end() }, 'End');
    const keys = matchMedia('(pointer: coarse)').matches ? h('div', { class: 'tm-keys', role: 'toolbar', 'aria-label': 'Keys' },
      ...KEYS.map(([label, seq, tip]) => {
        const b = h('button', { type: 'button', class: 'tm-key', title: tip, 'aria-label': tip,
          onclick: () => { if (!seq) { this.ctrl = !this.ctrl; b.setAttribute('aria-pressed', String(this.ctrl)); } else this.type(seq); this.term.focus(); } }, label);
        if (!seq) { this.ctrlBtn = b; b.setAttribute('aria-pressed', 'false'); }
        return b;
      })) : null;
    this.root = h('div', { class: 'termpage', role: 'main' },
      phone ? h('header', { class: 'ph-top' }, h('a', { class: 'ph-back', href: '#/', title: 'Back', 'aria-label': 'Back', onclick: goBack }, '←'), this.name) : null,
      h('div', { class: 'tm-wrap' }, this.screen),
      keys,
      h('div', { class: 'tm-foot' }, this.facts, h('span', { class: 'vc-slot' }), this.endBtn));
    this.ready = opening(this.root);
    parent.appendChild(this.root);
    this.term.loadAddon(this.fit);
    this.term.open(this.screen);
    this.term.onData(d => this.type(d));
    const resize = () => { if (this.gone || !this.screen.clientWidth) return; try { this.fit.fit(); } catch {} this.tell({ t: 'size', cols: this.term.cols, rows: this.term.rows }); };
    const ro = new ResizeObserver(() => requestAnimationFrame(resize));
    ro.observe(this.screen);
    // a phone back from sleep: its socket may be dead without saying so
    const woke = () => { if (document.visibilityState === 'visible' && !this.exited) this.connect(); };
    document.addEventListener('visibilitychange', woke);
    this.ends.push(() => ro.disconnect(), () => document.removeEventListener('visibilitychange', woke), fitKeyboard(this.root));
    this.connect();
  }

  private connect() {
    if (this.gone) return;
    const old = this.ws; this.ws = null;
    if (old) { old.onclose = null; try { old.close(); } catch {} }
    const ws = new WebSocket(location.origin.replace(/^http/, 'ws') + '/term?id=' + encodeURIComponent(this.id));
    this.ws = ws;
    ws.onmessage = e => {
      let f: any; try { f = JSON.parse(e.data); } catch { return; }
      if (f.t === 'info') { this.term.reset(); this.info = f.term; this.exited = false; this.show(); this.ready(this.screen); if (!isPhone() || !matchMedia('(pointer: coarse)').matches) this.term.focus(); }
      else if (f.t === 'out') this.term.write(f.d);
      else if (f.t === 'exit') { this.exited = true; this.term.write('\r\n\x1b[90m[the shell ended' + (f.code != null ? ', code ' + f.code : '') + ']\x1b[0m\r\n'); this.show(); }
      else if (f.t === 'gone') { this.exited = true; this.ready(this.screen); this.say('This terminal is closed (the shell ended, or Code Tycoon restarted).'); this.show(); }
    };
    ws.onopen = () => this.tell({ t: 'size', cols: this.term.cols, rows: this.term.rows });
    // a dropped line (the tunnel, a restart): try again while the page is open
    ws.onclose = () => { if (this.ws === ws && !this.exited && !this.gone) setTimeout(() => { if (this.ws === ws) this.connect(); }, 1500); };
  }

  private type(d: string) {
    if (this.ctrl && d.length === 1) {
      const c = d.toUpperCase().charCodeAt(0);
      if (c >= 64 && c <= 95) d = String.fromCharCode(c - 64);
      this.ctrl = false; this.ctrlBtn?.setAttribute('aria-pressed', 'false');
    }
    this.tell({ t: 'in', d });
  }
  private tell(o: unknown) { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(o)); }
  private say(s: string) { this.term.write('\r\n\x1b[90m' + s + '\x1b[0m\r\n'); }

  private show() {
    const t = this.info;
    const title = t ? t.title + ' · ' + t.shell.replace(/\.exe$/i, '') : 'Terminal';
    this.name.textContent = title;
    document.title = title + ' · Code Tycoon';
    titleTab(location.hash, t ? 'Terminal · ' + t.title : 'Terminal');
    this.facts.textContent = t ? t.cwd + (t.pty ? '' : ' · without a console: prompts that need one will not work') + (this.exited ? ' · ended' : '') : '';
    this.endBtn.textContent = this.exited ? 'Close' : 'End';
  }

  private end() {
    const close = () => { api.closeTerm(this.id).catch(() => {}); this.exited = true; if (isPhone()) location.hash = '#/'; else shutTab(location.hash); };
    if (this.exited) return close();
    askFirst(this.endBtn, 'term-end:' + this.id, { title: 'End this terminal?', text: 'The shell closes, and whatever runs in it stops.', yes: 'End it', no: 'Keep it', red: true }, close);
  }

  dispose() {
    this.gone = true;
    const ws = this.ws; this.ws = null;
    if (ws) { ws.onclose = null; try { ws.close(); } catch {} }
    for (const f of this.ends) f();
    this.term.dispose();
    this.root.remove();
    document.title = 'Code Tycoon';
  }
}
