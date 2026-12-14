// First run: "Finish setting up" (live updates + start at login) in one box, until both are on
// or put off with "Not now". It sits on the desktop home, the one page every new user lands on.
import { api, type Setup } from './api';
import { h, morph } from './util';
import { settings } from './settings';

export class SetupBanner {
  el = h('div', { class: 'ov-slot setup-slot' });
  private setup: Setup | null = null;
  private busy = false;
  private error = '';

  constructor() {
    api.setup().then(s => { this.setup = s; this.render(); }).catch(() => {});
    settings.onSetupChange.push(this.onSetup);
  }

  // a switch flipped in Settings: the box follows at once
  private onSetup = (s: Setup) => { this.setup = s; this.render(); };

  private async change(c: Partial<Record<'hooks' | 'autostart', boolean>>) {
    this.busy = true; this.error = ''; this.render();
    try { this.setup = await api.setSetup(c); } catch (e) { this.error = (e as Error).message; }
    this.busy = false; this.render();
  }

  render() { morph(this.el, this.box()); }

  private box() {
    const s = this.setup;
    let later = false;
    try { later = localStorage.getItem('vz-setup-later') === '1'; } catch {}
    if (!s || (s.hooks && s.autostart !== false) || (later && !this.error)) return null;
    const missing = { hooks: !s.hooks, autostart: s.autostart === false };
    return h('section', { class: 'setup', 'data-key': 'setup' },
      h('div', { class: 'setup-text' },
        h('b', {}, 'Finish setting up'),
        h('ul', {},
          missing.hooks ? h('li', {}, h('em', {}, 'Live updates'), ': see each session read, write and run commands the moment it happens.') : null,
          missing.autostart ? h('li', {}, h('em', {}, 'Start at login'), ': keep Code Tycoon running in the background, so this page is always ready.') : null),
        this.error ? h('p', { class: 'setup-err' }, 'Could not finish: ', this.error) : null),
      h('div', { class: 'setup-acts' },
        h('button', { class: 'chip go', disabled: this.busy, onclick: () => this.change({ ...(missing.hooks ? { hooks: true } : {}), ...(missing.autostart ? { autostart: true } : {}) }) },
          this.busy ? 'Setting up…' : 'Turn on'),
        h('button', { class: 'chip', onclick: () => { try { localStorage.setItem('vz-setup-later', '1'); } catch {} this.error = ''; this.render(); } }, 'Not now')));
  }

  dispose() { settings.onSetupChange = settings.onSetupChange.filter(f => f !== this.onSetup); this.el.remove(); }
}
