// What a folder's git status reads like (pure: tested in test/gitstatus.test.mjs; drawn by gitchip.ts).
// upstream: what it was compared with, as of the last fetch; base: the main folder's branch, for a
// worktree (ahead2 / behind2: commits only this branch has, and only the main one).
export type GitFile = { how: 'new' | 'changed' | 'deleted' | 'renamed' | 'conflict'; path: string; open?: boolean };
// a worktree of the repo: files = what its work touches, changed = of those not committed (null: git did not answer)
export type GitTree = { dir: string; branch: string | null; main: boolean; here: boolean; changed: number | null; files: number | null; task?: string; title?: string };
export type GitStatus = { repo: false; dir: string | null; why: string } | {
  repo: true; dir: string; top: string; branch: string | null; born: boolean; upstream: string | null; ahead: number; behind: number;
  changed: number; conflicts: number; files: GitFile[];
  base: string | null; ahead2: number; behind2: number; last: { sha: string; at: number; subject: string } | null; doing: 'merge' | 'rebase' | 'cherry-pick' | null;
  // only in the popup's answer (?trees=1): all files its work touches, open = not committed; more: worktrees left out
  affected?: { n: number; files: GitFile[] } | null; trees?: GitTree[]; more?: number };

const n = (k: number, one: string) => `${k} ${one}${k === 1 ? '' : 's'}`;
// the chip on the page: the git icon and how many files are not committed
export const gitChip = (g: GitStatus): { count: string; warn: boolean } => g.repo ? { count: String(g.changed), warn: !!(g.conflicts || g.doing) } : { count: 'No git', warn: false };
// the line for its tooltip and for screen readers: the branch, then only what is not settled
export function gitLine(g: GitStatus): { branch: string; state: string; warn: boolean } {
  if (!g.repo) return { branch: 'No git', state: '', warn: false };
  const l = [
    g.doing ? `${g.doing} in progress` : '',
    g.conflicts ? n(g.conflicts, 'conflict') : '',
    g.changed - g.conflicts ? `${g.changed - g.conflicts} uncommitted` : '',
    g.base && g.ahead2 ? `${g.ahead2} to merge` : '',
    g.ahead ? `${g.ahead} to push` : '',
    g.behind ? `${g.behind} to pull` : '',
  ].filter(Boolean);
  return { branch: g.branch || 'No branch', state: l.join(' · ') || 'clean', warn: !!(g.conflicts || g.doing) };
}
// the same in full sentences, for the popup
export function gitFacts(g: GitStatus): string[] {
  if (!g.repo) return [g.why + '.'];
  return [
    g.changed ? `${n(g.changed, 'file')} not committed.` : 'Everything is committed.',
    g.base ? (g.ahead2 ? `${n(g.ahead2, 'commit')} not in ${g.base} yet` : `Nothing that ${g.base} does not have`) + (g.behind2 ? `; ${g.base} has ${g.behind2} newer.` : '.') : '',
    g.upstream ? (g.ahead || g.behind ? [g.ahead ? `${n(g.ahead, 'commit')} not pushed to ${g.upstream}` : '', g.behind ? `${n(g.behind, 'commit')} to pull from ${g.upstream}` : ''].filter(Boolean).join(', ') + '.' : `Level with ${g.upstream}, as of the last fetch.`)
      : g.base ? '' : g.branch ? 'This branch is not linked to a remote one, so nothing of it is pushed.' : 'No branch is checked out.',
  ].filter(Boolean);
}
// what a worktree's row says after its name
export function treeWords(t: GitTree): string {
  if (t.files == null) return 'git did not answer';
  if (!t.files) return 'no files affected';
  return `${n(t.files, 'file')} affected` + (t.changed ? `, ${t.changed === t.files ? t.files === 1 ? 'not' : 'none' : t.changed + ' not'} committed` : ', all committed');
}
// Paths as a tree of rows: folders first, a folder that only holds one folder joined with it (as
// editors do). n: how many of the files lie in a folder
export type TreeRow = { depth: number; name: string; file?: GitFile; n?: number };
export function fileRows(files: GitFile[]): TreeRow[] {
  type Dir = { dirs: Map<string, Dir>; files: [string, GitFile][]; n: number };
  const dir = (): Dir => ({ dirs: new Map(), files: [], n: 0 }), root = dir(), rows: TreeRow[] = [];
  for (const f of files) {
    const p = f.path.split('/'), name = p.pop()!;
    let d = root;
    for (const s of p) { if (!d.dirs.has(s)) d.dirs.set(s, dir()); d = d.dirs.get(s)!; d.n++; }
    d.files.push([name, f]);
  }
  const walk = (d: Dir, depth: number) => {
    for (let [name, c] of [...d.dirs].sort((a, b) => a[0].localeCompare(b[0]))) {
      while (!c.files.length && c.dirs.size === 1) { const [k, v] = [...c.dirs][0]; name += '/' + k; c = v; }
      rows.push({ depth, name, n: c.n });
      walk(c, depth + 1);
    }
    for (const [name, file] of d.files.sort((a, b) => a[0].localeCompare(b[0]))) rows.push({ depth, name, file });
  };
  walk(root, 0);
  return rows;
}
