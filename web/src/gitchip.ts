// The git status of the folder a session or a task works in, on its page: the git icon and how many
// files are not committed. A click opens the rest: where the branch stands, the repo's worktrees
// with how many files each one touches, and this one's files as a tree.
// It asks again every 10 s while the page is on screen (server/gitstatus.mjs), and when told to (load()).
import './gitchip.css';
import { h, ago, every } from './util';
import { fileRows, gitChip, gitFacts, gitLine, treeWords, type GitStatus } from './gitwords';
import { showEl, swap } from './motion';
import { taskHash } from './routes';

// git's own mark: a tilted square with a branch in it
const GIT = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2.2" transform="rotate(45 12 12)" fill="currentColor"/><g stroke="var(--panel-solid)" stroke-width="1.6" fill="none" stroke-linecap="round"><path d="M8.6 4.9 12 8.3V16M12 9l3.6 3.4"/></g><g fill="var(--panel-solid)"><circle cx="12" cy="8.4" r="1.75"/><circle cx="12" cy="16" r="1.75"/><circle cx="15.8" cy="12.5" r="1.75"/></g></svg>';
const icon = () => { const s = h('i', { class: 'git-i', 'aria-hidden': 'true' }); s.innerHTML = GIT; return s; };

export class GitChip {
  private count = h('b', {});
  el = h('button', { class: 'chip git-chip', type: 'button', hidden: true, 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: () => this.pop ? this.close() : this.open() }, icon(), this.count);
  private g: GitStatus | null = null;
  private pop: HTMLElement | null = null;
  private stop: () => void;
  private gone = false;
  private seq = 0;

  // trees: the long answer, for the popup
  constructor(private ask: (trees: boolean) => Promise<GitStatus>) { this.stop = every(10e3, () => this.load()); this.load(); }

  async load() {
    const n = ++this.seq;
    let g: GitStatus;
    try { g = await this.ask(!!this.pop); } catch { return; } // the next one tries again
    if (this.gone || n !== this.seq) return;
    const first = !!this.pop && !(this.g?.repo && this.g.trees);
    this.g = g;
    const c = gitChip(g), l = gitLine(g);
    this.count.textContent = c.count;
    this.el.classList.toggle('warn', c.warn);
    this.el.title = `Git: ${[l.branch, l.state].filter(Boolean).join(' · ')}`;
    this.el.setAttribute('aria-label', g.repo ? `Git: ${g.changed} not committed, on ${l.branch}` : 'No git');
    showEl(this.el, true);
    if (this.pop) { if (first) swap(this.pop, () => this.fill()); else this.fill(); }
  }
  // another session on the same page
  reset() { this.close(); this.seq++; this.g = null; showEl(this.el, false); this.load(); }
  dispose() { this.gone = true; this.stop(); this.close(); }

  private sig = '';
  private fill() {
    const g = this.g!, pop = this.pop!, sig = JSON.stringify(g);
    if (sig === this.sig && pop.childElementCount) return; // nothing new: a selection and focus stay
    this.sig = sig;
    const top = pop.scrollTop;
    pop.replaceChildren(h('div', { class: 'git-h' }, icon(), g.repo ? g.branch || 'No branch' : 'No git'),
      ...gitFacts(g).map(x => h('p', {}, x)),
      ...(g.repo ? [this.trees(g), this.files(g)] : []),
      g.repo && g.last ? h('p', { class: 'git-dim' }, `Last commit ${g.last.sha}, ${ago(g.last.at)}: ${g.last.subject}`) : '',
      g.dir ? h('p', { class: 'git-dim' }, g.dir) : '');
    pop.scrollTop = top;
  }
  private files(g: GitStatus & { repo: true }) {
    // until the long answer is here: what is not committed, which the short one has
    const a = g.affected || { n: g.changed, files: g.files.map(f => ({ ...f, open: true })) };
    if (!a.n) return '';
    const mixed = a.files.some(f => !f.open);
    return h('section', {}, h('h3', {}, `${a.n} file${a.n === 1 ? '' : 's'} affected`),
      h('ul', { class: 'git-files' }, ...fileRows(a.files).map(r => h('li', { class: r.file ? '' : 'dir', style: `--d:${r.depth}` },
        h('span', { class: 'git-n' }, r.name + (r.file ? '' : '/')),
        h('span', { class: 'git-how' + (r.file?.how === 'conflict' ? ' bad' : '') }, r.file ? r.file.how + (mixed && r.file.open ? ', not committed' : '') : String(r.n)))),
        a.n > a.files.length ? h('li', {}, `and ${a.n - a.files.length} more`) : null));
  }
  private trees(g: GitStatus & { repo: true }) {
    if (!g.trees?.length) return '';
    const n = g.trees.length + (g.more || 0);
    return h('section', {}, h('h3', {}, n === 1 ? 'Worktree' : `${n} worktrees`),
      h('ul', { class: 'git-trees' }, ...g.trees.map(t => {
        const body = [h('b', {}, t.branch || 'No branch'), t.here ? h('em', {}, 'this one') : t.main ? h('em', {}, 'main folder') : null,
          t.title ? h('span', { class: 'git-t' }, t.title) : null, h('span', { class: 'git-dim' }, treeWords(t))];
        return h('li', { class: (t.main ? 'main' : '') + (t.here ? ' here' : ''), title: t.dir },
          t.task && !t.here ? h('a', { href: taskHash(t.task), onclick: () => this.close() }, ...body) : h('div', {}, ...body));
      }), g.more ? h('li', { class: 'git-dim' }, `and ${g.more} more`) : null));
  }
  private open() {
    if (!this.g) return;
    this.pop = h('div', { class: 'git-pop', role: 'dialog', 'aria-label': 'Git status', tabindex: '-1' });
    this.fill();
    const r = this.el.getBoundingClientRect(), w = Math.min(460, innerWidth - 16), up = r.top > innerHeight - r.bottom;
    Object.assign(this.pop.style, { width: w + 'px', left: Math.max(8, Math.min(r.left, innerWidth - w - 8)) + 'px', top: up ? 'auto' : r.bottom + 6 + 'px', bottom: up ? innerHeight - r.top + 6 + 'px' : 'auto',
      maxHeight: Math.min(620, (up ? r.top : innerHeight - r.bottom) - 14) + 'px' });
    document.body.append(this.pop); // motion.ts slides it in and out
    this.el.setAttribute('aria-expanded', 'true');
    addEventListener('pointerdown', this.away, true); addEventListener('keydown', this.key, true); addEventListener('resize', this.close);
    this.load();
  }
  private away = (e: Event) => { const t = e.target as Node; if (!this.pop?.contains(t) && !this.el.contains(t)) this.close(); };
  private key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); this.close(); this.el.focus({ preventScroll: true }); } };
  private close = () => {
    if (!this.pop) return;
    this.pop.remove(); this.pop = null; this.sig = '';
    this.el.setAttribute('aria-expanded', 'false');
    removeEventListener('pointerdown', this.away, true); removeEventListener('keydown', this.key, true); removeEventListener('resize', this.close);
  };
}
