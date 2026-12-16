// What a folder's git status reads like (pure: tested in test/gitstatus.test.mjs; drawn by gitchip.ts).
// upstream: what it was compared with, as of the last fetch; base: the main folder's branch, for a
// worktree (ahead2 / behind2: commits only this branch has, and only the main one).
export type GitStatus = { repo: false; dir: string | null; why: string } | {
  repo: true; dir: string; top: string; branch: string | null; born: boolean; upstream: string | null; ahead: number; behind: number;
  changed: number; conflicts: number; files: { how: 'new' | 'changed' | 'deleted' | 'renamed' | 'conflict'; path: string }[];
  base: string | null; ahead2: number; behind2: number; last: { sha: string; at: number; subject: string } | null; doing: 'merge' | 'rebase' | 'cherry-pick' | null };

const n = (k: number, one: string) => `${k} ${one}${k === 1 ? '' : 's'}`;
// the line on the page: the branch, then only what is not settled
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
