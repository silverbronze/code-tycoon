// The git status of the folder a session or a task works in, on its page: the branch and what is
// not committed, merged or pushed. A click opens the rest: the files, the last commit, the folder.
// It asks again every 10 s while the page is on screen (server/gitstatus.mjs), and when told to (load()).
import './gitchip.css';
import { h, ago, every } from './util';
import { gitFacts, gitLine, type GitStatus } from './gitwords';
import { showEl } from './motion';

export class GitChip {
  private name = h('b', {});
  private state = h('span', {});
  el = h('button', { class: 'chip git-chip', type: 'button', hidden: true, 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: () => this.pop ? this.close() : this.open() }, this.name, this.state);
  private g: GitStatus | null = null;
  private pop: HTMLElement | null = null;
  private stop: () => void;
  private gone = false;
  private seq = 0;

  constructor(private ask: () => Promise<GitStatus>) { this.stop = every(10e3, () => this.load()); this.load(); }

  async load() {
    const n = ++this.seq;
    let g: GitStatus;
    try { g = await this.ask(); } catch { return; } // the next one tries again
    if (this.gone || n !== this.seq) return;
    this.g = g;
    const l = gitLine(g);
    this.name.textContent = l.branch; this.state.textContent = l.state;
    this.el.classList.toggle('warn', l.warn);
    this.el.title = 'Git: ' + gitFacts(g).join(' ');
    showEl(this.el, true);
    if (this.pop) this.fill();
  }
  // another session on the same page
  reset() { this.close(); this.seq++; this.g = null; showEl(this.el, false); this.load(); }
  dispose() { this.gone = true; this.stop(); this.close(); }

  private fill() {
    const g = this.g!, top = this.pop!.querySelector('.git-files')?.scrollTop || 0;
    this.pop!.replaceChildren(h('div', { class: 'git-h' }, g.repo ? g.branch || 'No branch' : 'No git'),
      ...gitFacts(g).map(x => h('p', {}, x)),
      g.repo && g.files.length ? h('ul', { class: 'git-files' }, ...g.files.map(f => h('li', {}, h('span', {}, f.how), f.path)), g.changed > g.files.length ? h('li', {}, `and ${g.changed - g.files.length} more`) : null) : '',
      g.repo && g.last ? h('p', { class: 'git-dim' }, `Last commit ${g.last.sha}, ${ago(g.last.at)}: ${g.last.subject}`) : '',
      g.dir ? h('p', { class: 'git-dim' }, g.dir) : '');
    const f = this.pop!.querySelector('.git-files'); if (f) f.scrollTop = top;
  }
  private open() {
    if (!this.g) return;
    this.pop = h('div', { class: 'git-pop', role: 'dialog', 'aria-label': 'Git status' });
    this.fill();
    const r = this.el.getBoundingClientRect(), w = Math.min(420, innerWidth - 16), up = r.top > innerHeight - r.bottom;
    Object.assign(this.pop.style, { width: w + 'px', left: Math.max(8, Math.min(r.left, innerWidth - w - 8)) + 'px', top: up ? 'auto' : r.bottom + 6 + 'px', bottom: up ? innerHeight - r.top + 6 + 'px' : 'auto',
      maxHeight: Math.min(480, (up ? r.top : innerHeight - r.bottom) - 14) + 'px' });
    document.body.append(this.pop); // motion.ts slides it in and out
    this.el.setAttribute('aria-expanded', 'true');
    addEventListener('pointerdown', this.away, true); addEventListener('keydown', this.key, true); addEventListener('resize', this.close);
    this.load();
  }
  private away = (e: Event) => { const t = e.target as Node; if (!this.pop?.contains(t) && !this.el.contains(t)) this.close(); };
  private key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); this.close(); this.el.focus({ preventScroll: true }); } };
  private close = () => {
    if (!this.pop) return;
    this.pop.remove(); this.pop = null;
    this.el.setAttribute('aria-expanded', 'false');
    removeEventListener('pointerdown', this.away, true); removeEventListener('keydown', this.key, true); removeEventListener('resize', this.close);
  };
}
