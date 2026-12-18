// What the task box's project picker lists (pure; drawn by projpick.ts): "Projects" (the board
// finds the project), all projects, the list, then adding and removing one (the user, 2026-12-18).
export const ADD = '+add', REMOVE = '+remove';
type Proj = { id: string; name: string; root?: string };
export type PickItem = { value: string; label: string; title?: string; disabled?: boolean };

export const pickSig = (projects: Proj[]) => projects.map(p => p.id + '\u0001' + p.name).join('\u0002');

export function pickItems(projects: Proj[]): PickItem[] {
  return [
    { value: '', label: 'Projects', title: 'Code Tycoon finds the project from what you write' },
    { value: '*', label: 'All projects (a question)', title: 'A question about all your projects, answered by one session that reads them all' },
    ...projects.map(p => ({ value: p.id, label: p.name, title: p.root })),
    { value: '', label: '──────────', disabled: true },
    { value: ADD, label: '+ Add a project…', title: 'Pick a folder on this PC' },
    ...(projects.length ? [{ value: REMOVE, label: 'Remove a project…', title: 'Take a project off this list (nothing is deleted)' }] : []),
  ];
}
