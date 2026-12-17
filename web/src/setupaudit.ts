import { api, type SetupAudit, type AuditItem, type ProtectStatus } from './api';
import { arrow, h, morph, ago, bytes } from './util';

// The Setup panel on the overview: what of the AI setup (settings, MCP servers,
// memory, skills, secrets) and the projects would be lost if this disk died.
// The audit takes ~30 s server-side, so it is polled until it lands.
// Snapshots are made from a terminal: they need the vault passphrase, which
// never goes over HTTP.
const LEVELS: Record<string, string> = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low', info: 'Info' };

export class SetupAuditPanel {
  el = h('section', { class: 'sa' });
  private data: SetupAudit | null = null;
  private running = false;
  private error: string | null = null;
  private open = false;
  private timer = 0;

  private prot: ProtectStatus | null = null;
  private protErr = '';
  private folder = '';
  private ptimer = 0;

  constructor() { this.load(); this.loadProtect(); }

  private async loadProtect(p?: Promise<ProtectStatus>) {
    try { this.prot = await (p || api.protect()); this.protErr = ''; } catch (e) { this.protErr = (e as Error).message; }
    this.render();
    clearTimeout(this.ptimer);
    if (this.prot?.run.running || this.prot?.login?.state === 'waiting') this.ptimer = window.setTimeout(() => this.loadProtect(), 2000);
    else if (this.prot?.run.result && !this.running && this.data && this.data.at < Date.now() - 5000) this.load();
  }

  // Put the flagged projects in private repos: GitHub (signed in) or a folder of bare repos.
  private protectBox(d: SetupAudit) {
    const p = this.prot; if (!p) return null;
    const flagged = d.items.filter(i => i.kind === 'project' && (i.level === 'critical' || i.level === 'high') && /no remote|not in git|unpushed/.test(i.title));
    const kept = p.projects.length ? h('p', { class: 'sa-sub' }, `${p.projects.length} project${p.projects.length > 1 ? 's' : ''} protected and kept pushed: `,
      p.projects.map(x => x.name).join(', '), p.projects.some(x => x.checked) ? ` (checked ${ago(Math.max(...p.projects.map(x => x.checked || 0)))})` : '') : null;
    if (p.run.running || p.run.log.length) {
      return h('div', { class: 'sa-protect' }, h('b', {}, p.run.running ? 'Protecting…' : 'Protect finished'),
        h('pre', { class: 'sa-log' }, p.run.log.join('\n')), kept);
    }
    if (!flagged.length) return kept ? h('div', { class: 'sa-protect' }, kept) : null;
    const run = (to?: string) => this.loadProtect(api.runProtect({ to }));
    const gh = p.github;
    const login = p.login;
    return h('div', { class: 'sa-protect' },
      h('b', { title: 'New private repos for projects with no remote, a first commit (data, media and .env left out) for folders not in git, and hidden backup refs for unpushed work. Your branches are never pushed over. Code Tycoon keeps them pushed afterwards.' },
        `Back up ${flagged.length} project${flagged.length === 1 ? '' : 's'} to private repos, and keep them pushed`),
      p.ready?.ok ? h('div', { class: 'sa-acts' }, h('button', { class: 'chip go', onclick: () => run() }, `Protect now → ${p.ready.label}`)) :
        h('div', { class: 'sa-acts' },
          gh.login ? h('button', { class: 'chip go', onclick: () => run('github') }, `Protect to GitHub (${gh.login})`)
            : gh.canLogin ? h('button', { class: 'chip go', disabled: login?.state === 'waiting', onclick: () => this.loadProtect(api.githubLogin()) }, 'Sign in to GitHub') : null,
          h('input', { class: 'sa-input', 'aria-label': 'Backup folder', placeholder: 'or a folder for backups (NAS, USB disk)', value: this.folder, oninput: (e: Event) => { this.folder = (e.target as HTMLInputElement).value; } }),
          h('button', { class: 'chip', onclick: () => { if (this.folder.trim()) run(this.folder.trim()); } }, 'Protect to folder')),
      login?.state === 'waiting' ? h('p', { class: 'sa-code' }, 'Open ', h('a', { href: login.url, target: '_blank', rel: 'noopener' }, login.url), ' and enter ', h('code', {}, login.code)) : null,
      login?.state === 'failed' ? h('p', { class: 'sa-err' }, login.error) : null,
      !gh.login && !gh.canLogin && !p.ready?.ok ? h('p', { class: 'sa-sub' }, 'For GitHub, start Code Tycoon with ', h('code', {}, 'CODETYCOON_GITHUB_TOKEN'), ' set to a token that may create repos.') : null,
      this.protErr ? h('p', { class: 'sa-err' }, this.protErr) : null,
      kept);
  }

  private async load(rerun = false) {
    try {
      const r = rerun ? await api.rerunSetupAudit() : await api.setupAudit();
      this.data = r.result; this.running = r.running; this.error = r.error;
    } catch (e) { this.error = (e as Error).message; this.running = false; }
    this.render();
    clearTimeout(this.timer);
    if (this.running) this.timer = window.setTimeout(() => this.load(), 3000);
  }

  private render() {
    const d = this.data;
    morph(this.el,
      h('div', { class: 'ov-h2row', 'data-key': 'sa-h' },
        h('h2', { class: 'ov-h' }, 'Backup'),
        h('button', { class: 'chip mini', disabled: this.running, onclick: () => { this.running = true; this.render(); this.load(true); } },
          this.running ? 'Checking… (about 30 s)' : 'Check again')),
      this.error ? h('p', { class: 'sa-err' }, 'The audit failed: ', this.error) : null,
      !d ? h('p', { class: 'sa-sub' }, this.running ? 'Looking through your Claude Code, Codex and Gemini setup and every project folder…' : '') : this.body(d));
  }

  // One sentence and the one button by default; the findings, grouped by what is wrong (one line
  // for "4 projects not in git", not four rows), only when asked for.
  private body(d: SetupAudit) {
    const urgent = d.items.filter(i => i.level === 'critical' || i.level === 'high');
    const atRisk = new Set(urgent.filter(i => i.kind === 'project').map(nameOf));
    const critical = d.items.filter(i => i.level === 'critical');
    const groups = groupItems(d.items);
    return h('div', { class: 'sa-box' },
      h('div', { class: 'sa-head' },
        h('div', {},
          h('b', {}, atRisk.size ? `${atRisk.size} of ${d.projects.length} projects have work that exists only on this disk.`
            : urgent.length ? 'Some of your setup exists only on this disk.' : 'Nothing urgent would be lost if this disk died.'),
          critical.length ? h('p', { class: 'sa-crit' }, 'Most urgent: ', critical.map(i => i.title).join(' · ')) : null,
          h('p', { class: 'sa-sub' },
            d.last ? `Last setup snapshot ${ago(d.last.at)}.` : 'No setup snapshot yet.', ` Checked ${ago(d.at)}.`))),
      h('div', { 'data-key': 'sa-protect' }, this.protectBox(d)),
      d.items.length ? h('button', { class: 'sa-more', 'data-key': 'sa-more', 'aria-expanded': String(this.open), onclick: () => { this.open = !this.open; this.render(); } },
        this.open ? 'Hide details' : `Show what and why (${d.items.length} finding${d.items.length === 1 ? '' : 's'})`, arrow(this.open)) : null,
      this.open ? h('div', { 'data-key': 'sa-in', 'data-fold': 'sa-more' }, h('div', { class: 'sa-groups' }, ...groups.map(g => this.group(g))), h('p', { class: 'sa-cmd', 'data-key': 'sa-cmd' },
        `Your AI setup: ${d.setup.files} files (${bytes(d.setup.bytes)}) and ${d.setup.secrets.values} secrets in config. Save settings, MCP servers, memory, skills and an encrypted vault of your secrets from a terminal: `,
        h('code', {}, 'npx code-tycoon snapshot <folder or private git url>'), ' · rebuild it on another machine: ',
        h('code', {}, 'npx code-tycoon restore <same>'))) : null);
  }

  private openGroups = new Set<string>();
  private group(g: Group) {
    const on = this.openGroups.has(g.key);
    const names = g.items.map(nameOf);
    return h('div', { class: 'sa-group ' + g.level, 'data-key': 'sa:' + g.key },
      h('button', { class: 'sa-gh', 'aria-expanded': String(on), onclick: () => { on ? this.openGroups.delete(g.key) : this.openGroups.add(g.key); this.render(); } },
        h('span', { class: 'sa-lvl' }, LEVELS[g.level]),
        h('span', { class: 'sa-gl' }, h('b', {}, g.label, g.items.length > 1 ? ` (${g.items.length})` : ''),
          h('span', { class: 'sa-detail' }, g.single ? g.items[0].detail || '' : names.slice(0, 6).join(', ') + (names.length > 6 ? ` and ${names.length - 6} more` : ''))),
        arrow(on)),
      on ? h('div', { class: 'sa-list' }, g.fix ? h('div', { class: 'sa-gfix' }, 'Fix: ', ...fix(g.fix)) : null, ...g.items.map(i => this.row(i))) : null);
  }

  private row(i: AuditItem) {
    return h('div', { class: 'sa-row ' + i.level },
      h('span', { class: 'sa-lvl' }, LEVELS[i.level]),
      h('div', { class: 'sa-main' },
        h('div', { class: 'sa-title' }, i.title),
        i.detail ? h('div', { class: 'sa-detail' }, i.detail) : null),
      i.fix ? h('div', { class: 'sa-fix' }, ...fix(i.fix)) : h('div'));
  }

  dispose() { clearTimeout(this.timer); clearTimeout(this.ptimer); }
}

// The project a finding is about: "Kisya has no remote", "Auctions: 2 secret files git ignores"
const nameOf = (i: AuditItem) => (/^(.*?)(?=:| has | is )/.exec(i.title)?.[1] || i.title).trim();

type Group = { key: string; label: string; level: AuditItem['level']; fix: string | null; items: AuditItem[]; single: boolean };
const KINDS: [RegExp, string, string | null][] = [
  [/ has no remote$/, 'No remote: every commit is only on this disk', 'create a private repo and `git push -u origin --all`'],
  [/ is not in git$/, 'Not in git', 'git init, commit, and push to a private remote'],
  [/: \d+ unpushed commits?$/, 'Commits not pushed', '`git push`'],
  [/secret files? git ignores$/, 'Secret files git ignores', 'a setup snapshot keeps them in its encrypted vault'],
  [/uncommitted changes?$/, 'Uncommitted changes', 'commit and push'],
  [/unpushed work backed up by Code Tycoon$/, 'Unpushed work Code Tycoon already backs up', null],
  [/of ignored data$/, 'Ignored data (not in git)', null],
  [/ is synced by /, 'Kept by a cloud-synced folder', null],
];
const RANK: AuditItem['level'][] = ['critical', 'high', 'medium', 'low', 'info'];
function groupItems(items: AuditItem[]): Group[] {
  const out = new Map<string, Group>();
  for (const i of items) {
    const k = i.kind === 'project' ? KINDS.find(([re]) => re.test(i.title)) : undefined;
    const key = k ? k[1] : 'one:' + i.title;
    const g = out.get(key) || { key, label: k ? k[1] : i.title, level: i.level, fix: k ? k[2] : i.fix, items: [], single: !k };
    g.items.push(i);
    if (RANK.indexOf(i.level) < RANK.indexOf(g.level)) g.level = i.level;
    out.set(key, g);
  }
  return [...out.values()].sort((a, b) => RANK.indexOf(a.level) - RANK.indexOf(b.level) || b.items.length - a.items.length);
}

// `code` spans in a fix line
function fix(s: string) {
  return s.split(/(`[^`]+`)/).filter(Boolean).map(p => p.startsWith('`') ? h('code', {}, p.slice(1, -1)) : p);
}
