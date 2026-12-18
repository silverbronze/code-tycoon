// The git status of the folder a session or a task works in, on its page: the git icon and how many
// files are not committed. A click opens the rest: where the branch stands, the repo's worktrees
// with how many files each one touches, and this one's files as a tree.
// Commit, Merge and Push are buttons in it (server/gitact.mjs; which can run: gitActs()).
// It asks again every 10 s while the page is on screen (server/gitstatus.mjs), and when told to (load()).
import './gitchip.css';
import { h, ago, every } from './util';
import { fileRows, gitActs, gitChip, gitFacts, gitLine, treeWords, type GitActName, type GitStatus } from './gitwords';
import { showEl, swap } from './motion';
import { taskHash } from './routes';

// a branch leaving its trunk and coming back to it: thin lines and open dots, as the mic and the other icons
const GIT = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6.5" cy="5" r="2.6"/><circle cx="6.5" cy="19" r="2.6"/><circle cx="17.5" cy="7.5" r="2.6"/><path d="M6.5 7.6v8.8M17.5 10.1c0 3.6-2.6 4.4-5.5 4.7-2.6.3-4.6.7-5.3 1.7"/></svg>';
const icon = () => { const s = h('i', { class: 'git-i', 'aria-hidden': 'true' }); s.innerHTML = GIT; return s; };

export class GitChip {
  private count = h('b', {});
  el = h('button', { class: 'icon-btn git-chip', type: 'button', hidden: true, 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: () => this.pop ? this.close() : this.open() }, icon(), this.count);
  private g: GitStatus | null = null;
  private pop: HTMLElement | null = null;
  private stop: () => void;
  private gone = false;
  private seq = 0;

  // trees: the long answer, for the popup
  // act: does one of the popup's buttons; task: this is a board task's folder
  constructor(private ask: (trees: boolean) => Promise<GitStatus>, private act?: (a: GitActName, message: string) => Promise<{ ok?: boolean; done?: string; error?: string }>, private task = false) { this.stop = every(10e3, () => this.load()); this.load(); }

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
    if (!this.bar) { this.head = h('div', { class: 'git-part' }); this.bar = this.makeBar(); this.rest = h('div', { class: 'git-part' }); pop.replaceChildren(this.head, this.bar, this.rest); }
    this.head!.replaceChildren(h('div', { class: 'git-h' }, icon(), g.repo ? g.branch || 'No branch' : 'No git'), ...gitFacts(g).map(x => h('p', {}, x)));
    this.setBar(g);
    this.rest!.replaceChildren(...(g.repo ? [this.trees(g), this.files(g)] : []),
      g.repo && g.last ? h('p', { class: 'git-dim' }, `Last commit ${g.last.sha}, ${ago(g.last.at)}: ${g.last.subject}`) : '',
      g.dir ? h('p', { class: 'git-dim' }, g.dir) : '');
    pop.scrollTop = top;
  }
  // Commit, Merge, Push: made once per popup, so a message being typed survives every refresh
  private head: HTMLElement | null = null;
  private rest: HTMLElement | null = null;
  private bar: HTMLElement | null = null;
  private msg = h('input', { class: 'git-in', type: 'text', placeholder: 'Commit message', 'aria-label': 'Commit message', maxlength: '5000',
    oninput: () => { if (this.g && this.bar) this.setBar(this.g); },
    onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); this.run('commit'); } } }) as HTMLInputElement;
  private said = h('p', { class: 'git-said', role: 'status', hidden: true });
  private btns = new Map<GitActName, HTMLButtonElement>();
  private running = false;
  private makeBar() {
    const row = h('div', { class: 'git-btns' });
    for (const a of ['commit', 'merge', 'push'] as GitActName[]) {
      const b = h('button', { type: 'button', class: 'git-b', onclick: () => this.run(a) }) as HTMLButtonElement;
      this.btns.set(a, b); row.append(b);
    }
    return h('section', { class: 'git-acts' }, this.msg, row, this.said);
  }
  private isTask() { return this.task || !!(this.g?.repo && this.g.trees?.find(t => t.here)?.task); }
  private setBar(g: GitStatus) {
    const acts = this.act ? gitActs(g, this.isTask()) : [];
    showEl(this.bar!, !!acts.length);
    for (const a of acts) {
      const b = this.btns.get(a.act)!;
      b.textContent = a.label; b.title = a.tip; b.setAttribute('aria-label', `${a.label}: ${a.tip}`);
      b.disabled = this.running || !a.can;
      b.classList.toggle('go', a.act === 'commit' ? a.can && !!this.msg.value.trim() : a.can);
    }
    const c = acts.find(a => a.act === 'commit');
    this.msg.disabled = this.running || !c?.can;
  }
  private tell(text: string, bad: boolean) {
    this.said.textContent = text; this.said.classList.toggle('bad', bad);
    showEl(this.said, !!text);
  }
  private async run(a: GitActName) {
    if (this.running || !this.act || !this.g) return;
    const can = gitActs(this.g, this.isTask()).find(x => x.act === a);
    if (!can?.can) return;
    const message = this.msg.value.trim();
    if (a === 'commit' && !message) { this.tell('Write a commit message first.', true); this.msg.focus({ preventScroll: true }); return; }
    this.running = true; this.tell('', false); this.setBar(this.g);
    let r: { ok?: boolean; done?: string; error?: string };
    try { r = await this.act(a, message); } catch (e) { r = { error: (e as Error).message || 'The server did not answer' }; }
    this.running = false;
    if (this.gone) return;
    if (r.ok && a === 'commit') this.msg.value = '';
    this.tell(r.ok ? (r.done || 'Done') + '.' : r.error || 'git failed', !r.ok);
    if (this.g && this.bar) this.setBar(this.g);
    this.sig = ''; this.load();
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
    this.pop.remove(); this.pop = null; this.sig = ''; this.head = this.rest = this.bar = null; this.btns.clear(); this.tell('', false);
    this.el.setAttribute('aria-expanded', 'false');
    removeEventListener('pointerdown', this.away, true); removeEventListener('keydown', this.key, true); removeEventListener('resize', this.close);
  };
}
