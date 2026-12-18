// The task box's project picker (board.ts): "Projects" (the board finds the project), the list,
// then "Add a project…" (a folder browser) and "Remove a project…" (a list, each removal confirmed
// in a dialog). Removing only takes a project off this list (server/projlist.mjs): its sessions,
// history and tracking stay.
import { api } from './api';
import { h, put, skeleton } from './util';
import { swap } from './motion';
import './settings.css';
import './projpick.css';
import { pickItems } from './pickitems';

export { ADD, REMOVE, pickSig } from './pickitems';
type Proj = { id: string; name: string; root?: string };

export const pickOptions = (projects: Proj[]) => pickItems(projects).map(o => h('option', { value: o.value, title: o.title || '', disabled: !!o.disabled }, o.label));

// A modal on <body>: a veil, a box with a title and a body; Escape or a press on the veil closes it.
function modal(title: string, label: string) {
  const last = document.activeElement as HTMLElement | null;
  const body = h('div', { class: 'pp-body' });
  const closeBtn = h('button', { type: 'button', class: 'chip icon', 'aria-label': 'Close' }, '×');
  const box = h('div', { class: 'st-box pp-box', role: 'dialog', 'aria-modal': 'true', 'aria-label': label },
    h('div', { class: 'st-head' }, h('h2', {}, title), closeBtn), body);
  const back = h('div', { class: 'st-back pp-back' }, box);
  const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
  const close = () => {
    if (!back.isConnected) return;
    back.remove(); removeEventListener('keydown', esc, true);
    last?.focus?.({ preventScroll: true });
  };
  back.addEventListener('mousedown', e => { if (e.target === back) close(); });
  closeBtn.onclick = close;
  addEventListener('keydown', esc, true);
  document.body.append(back);
  return { body, box, close, title: box.querySelector('h2') as HTMLElement };
}

// Browse the PC's folders and put one on the list. done(pid) gets the new project's id.
export function browseProject(done: (pid: string) => void) {
  const m = modal('Add a project', 'Add a project');
  let at: string | null = null, err = '';
  const show = (dir: string | null) => {
    api.browse(dir).then(d => {
      at = d.dir; err = '';
      swap(m.body, () => fill(d));
    }).catch((e: Error & { body?: { error?: string } }) => { err = e.body?.error || e.message; swap(m.body, () => fill(null)); });
  };
  let last: Awaited<ReturnType<typeof api.browse>> | null = null;
  const fill = (d: typeof last) => {
    if (d) last = d;
    const v = last;
    const canAdd = !!v && !!v.dir && v.dir !== v.home && v.parent !== '' && v.parent !== null; // not a drive, not home
    const add = h('button', { type: 'button', class: 'chip go', disabled: !canAdd, onclick: async () => {
      if (!at) return;
      add.disabled = true;
      try { const r = await api.addProject(at); m.close(); done(r.project.id); }
      catch (e) { err = (e as Error).message; add.disabled = false; swap(m.body, () => fill(null)); }
    } }, 'Add this folder');
    m.body.replaceChildren(); put(m.body,
      h('p', { class: 'pp-help' }, 'Open the project’s folder, then press “Add this folder”. It shows in the list of every task box.'),
      h('div', { class: 'pp-path' },
        v?.parent != null ? h('button', { type: 'button', class: 'chip', onclick: () => show(v.parent) }, 'Up one folder') : null,
        v && v.dir !== v.home ? h('button', { type: 'button', class: 'chip', onclick: () => show(null) }, 'Home') : null,
        h('code', {}, v?.dir || 'This PC')),
      h('div', { class: 'pp-list', role: 'list' },
        ...(v?.dirs || []).map(f => h('button', { type: 'button', class: 'pp-row', role: 'listitem', 'data-key': f.path, onclick: () => show(f.path) }, f.name)),
        v && !v.dirs.length ? h('p', { class: 'pp-empty' }, 'No folders in here.') : null),
      err ? h('p', { class: 'st-err' }, err) : null,
      h('div', { class: 'pp-acts' }, h('button', { type: 'button', class: 'chip', onclick: m.close }, 'Cancel'), add));
  };
  m.body.append(skeleton(4, 'Opening your folders'));
  show(null);
}

// The list with a Remove button per project; each removal is confirmed first. done(pid) after one.
export function removeProjects(projects: Proj[], done: (pid: string) => void) {
  const m = modal('Remove a project', 'Remove a project');
  let err = '';
  const list = () => {
    m.title.textContent = 'Remove a project';
    m.body.replaceChildren(); put(m.body,
      h('p', { class: 'pp-help' }, 'Takes a project off the list of the task boxes. Its sessions and history stay; add it again any time.'),
      h('div', { class: 'pp-list', role: 'list' }, ...projects.map(p => h('div', { class: 'pp-item', role: 'listitem', 'data-key': p.id },
        h('span', { class: 'pp-name' }, h('b', {}, p.name), p.root ? h('small', {}, p.root) : null),
        h('button', { type: 'button', class: 'chip', onclick: () => swap(m.body, () => sure(p)) }, 'Remove')))),
      h('div', { class: 'pp-acts' }, h('button', { type: 'button', class: 'chip', onclick: m.close }, 'Close')));
  };
  const sure = (p: Proj) => {
    m.title.textContent = 'Remove this project?';
    const keep = h('button', { type: 'button', class: 'chip', onclick: () => { err = ''; swap(m.body, list); } }, 'Keep it');
    const yes = h('button', { type: 'button', class: 'chip pp-yes', onclick: async () => {
      yes.disabled = true;
      try { await api.removeProject(p.id); m.close(); done(p.id); }
      catch (e) { err = (e as Error).message; yes.disabled = false; swap(m.body, () => sure(p)); }
    } }, 'Remove');
    m.body.replaceChildren(); put(m.body,
      h('p', { class: 'pp-sure' }, 'Remove ', h('b', {}, p.name), ' from the project list?'),
      h('p', { class: 'pp-help' }, 'Nothing is deleted: its folder, sessions and history stay. You can add it again with “Add a project…”.'),
      err ? h('p', { class: 'st-err' }, err) : null,
      h('div', { class: 'pp-acts' }, keep, yes));
    keep.focus({ preventScroll: true });
  };
  list();
}
