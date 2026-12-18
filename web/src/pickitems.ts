// What the task box's project picker lists (pure; drawn by projpick.ts): "Projects" (the board
// finds the project), all projects, then the list, each project with a bin that takes it off the
// list; "+ Add a project…" is a button of its own under them (the user, 2026-12-18).
type Proj = { id: string; name: string; root?: string };
export type PickItem = { value: string; label: string; title?: string; remove?: boolean };

export const pickSig = (projects: Proj[]) => projects.map(p => p.id + '\u0001' + p.name).join('\u0002');

export function pickItems(projects: Proj[]): PickItem[] {
  return [
    { value: '', label: 'Projects', title: 'Code Tycoon finds the project from what you write' },
    { value: '*', label: 'All projects (a question)', title: 'A question about all your projects, answered by one session that reads them all' },
    ...projects.map(p => ({ value: p.id, label: p.name, title: p.root, remove: true })),
  ];
}
// what the picker's button reads for a value
export const pickLabel = (projects: Proj[], value: string) => pickItems(projects).find(o => o.value === value)?.label || 'Projects';

// The folder being browsed as a trail of folders to press (in place of "Up one folder"): each one
// goes to that folder. Windows paths start at "This PC" (the drives, dir ''); others at '/'.
export type Crumb = { name: string; dir: string | null };
export function crumbs(dir: string | null | undefined, win: boolean): Crumb[] {
  if (dir == null) return [];
  const out: Crumb[] = win ? [{ name: 'This PC', dir: '' }] : [];
  if (!dir) return out;
  const parts = dir.replace(/\\/g, '/').split('/').filter(Boolean);
  let at = win ? '' : '/';
  if (!win) out.push({ name: '/', dir: '/' });
  parts.forEach((p, i) => {
    at = win ? (i ? at.replace(/\/$/, '') + '/' + p : p + '/') : at.replace(/\/$/, '') + '/' + p;
    out.push({ name: win && !i ? p.toUpperCase() : p, dir: at });
  });
  return out;
}

// Browse opens the PC's own folder picker, on the PC: offered only to a page opened on this PC
// (through the tunnel nobody sits at it)
export const onThisPc = (hostname: string) => /^(localhost|127(\.\d+){3}|\[::1\]|::1)$/i.test(hostname);
