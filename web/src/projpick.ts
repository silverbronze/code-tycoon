// The task box's project picker (board.ts): a button that opens a menu: "Projects" (the board
// finds the project), all projects, the list with a bin on each project, and "+ Add a project…" as
// a button under it (a folder browser). The bin asks first, then only takes the project off this
// list (server/projlist.mjs): its sessions, history and tracking stay. (the user, 2026-12-18)
import { api } from './api';
import { arrow, h, put, skeleton } from './util';
import { swap } from './motion';
import { openMenu, menuOf, shutMenu, type MenuItem } from './permswitch';
import './settings.css';
import './projpick.css';
import { crumbs, onThisPc, pickItems, pickLabel } from './pickitems';

export { pickSig } from './pickitems';
type Proj = { id: string; name: string; root?: string };

const BIN = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9.5 7V4.8c0-.4.4-.8.8-.8h3.4c.4 0 .8.4.8.8V7M6.5 7l.9 12.2c.1.9.8 1.6 1.7 1.6h5.8c.9 0 1.6-.7 1.7-1.6L17.5 7M10 11v6M14 11v6"/></svg>';
const icon = (svg: string) => { const s = h('i', { class: 'pp-i', 'aria-hidden': 'true' }); s.innerHTML = svg; return s; };

// What board.ts used to read from a <select>: value, has(), the list; onChange after a pick.
// changed(pid): the list changed on the server (a project added: its id, to pick it)
export class ProjectPick {
  private lbl = h('span', { class: 'pp-lbl' }, 'Projects');
  el = h('button', { type: 'button', class: 'bd-sel pp-sel', title: 'Which project the task is for', 'aria-label': 'Project: Projects', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
    onclick: (e: Event) => { e.preventDefault(); if (menuOf(this.el)) shutMenu(); else this.open(); } }, this.lbl, arrow('down')) as HTMLButtonElement;
  private list: Proj[] = [];
  private v = '';
  constructor(private onChange: () => void, private changed: (pid: string | null, removed?: string) => void) {}

  get value() { return this.v; }
  set value(v: string) { this.v = v && this.has(v) ? v : ''; this.paint(); }
  has(v: string) { return pickItems(this.list).some(o => o.value === v); }
  setProjects(list: Proj[]) { this.list = list; if (!this.has(this.v)) this.v = ''; this.paint(); }
  private paint() {
    const l = pickLabel(this.list, this.v);
    this.lbl.textContent = l;
    this.el.setAttribute('aria-label', 'Project: ' + l);
    this.el.title = this.v ? 'The task is for ' + l : 'Which project the task is for';
  }
  private open() {
    const items = pickItems(this.list);
    const sheet = matchMedia('(pointer: coarse) and (max-width: 600px)').matches;
    openMenu(this.el, items.map(o => [o.value, o.label, ''] as MenuItem), this.v, 'Project', '', v => { if (v !== this.v) { this.v = v; this.paint(); this.onChange(); } }, {
      sheet, cls: 'pp-menu', find: this.list.length > 8 ? 'Find a project' : undefined,
      side: (id, close) => {
        const p = this.list.find(x => x.id === id);
        if (!p) return null;
        const b = h('button', { type: 'button', class: 'pp-bin', title: `Remove ${p.name} from this list (nothing is deleted)`, 'aria-label': `Remove ${p.name} from the list`,
          onclick: (e: Event) => { e.stopPropagation(); close(); removeProject(p, () => { if (this.v === p.id) { this.v = ''; this.paint(); this.onChange(); } this.changed(null, p.id); }); } });
        b.append(icon(BIN));
        return b;
      },
      foot: close => h('button', { type: 'button', class: 'pp-add', title: 'Pick a folder on this PC', onclick: () => { close(); browseProject(pid => this.changed(pid)); } },
        h('span', { class: 'pp-plus', 'aria-hidden': 'true' }, '+'), 'Add a project…'),
    });
  }
}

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
    for (const el of stilled) el.inert = false;
    last?.focus?.({ preventScroll: true });
  };
  back.addEventListener('mousedown', e => { if (e.target === back) close(); });
  closeBtn.onclick = close;
  addEventListener('keydown', esc, true);
  // the page under it can't be reached until it closes
  const stilled = [...document.body.children].filter((el): el is HTMLElement => el instanceof HTMLElement && !el.inert);
  for (const el of stilled) el.inert = true;
  document.body.append(back);
  return { body, box, close, title: box.querySelector('h2') as HTMLElement };
}

// Find a folder on the PC and put it on the list. done(pid) gets the new project's id.
// Three ways to it: Browse… (the PC's own folder picker, only on this PC), a path typed or pasted,
// and the folders of the one shown, with the way up as a trail of folders to press.
export function browseProject(done: (pid: string) => void) {
  const m = modal('Add a project', 'Add a project');
  type Dir = Awaited<ReturnType<typeof api.browse>>;
  let v: Dir | null = null, err = '', picking = false;
  const local = onThisPc(location.hostname);
  const show = (dir: string | null) => {
    api.browse(dir).then(d => { v = d; err = ''; path.value = d.dir; swap(m.body, fill); })
      .catch((e: Error & { body?: { error?: string } }) => { err = e.body?.error || e.message; swap(m.body, fill); });
  };
  // made once: what is typed survives a redraw
  const path = h('input', { type: 'text', class: 'pp-in', placeholder: 'A folder’s full path', 'aria-label': 'Folder path', autocomplete: 'off', spellcheck: 'false',
    onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); const p = path.value.trim().replace(/^"(.*)"$/, '$1'); if (p) show(p); } } }) as HTMLInputElement;
  const browse = h('button', { type: 'button', class: 'chip pp-browse', title: 'Open this PC’s folder picker', onclick: async () => {
    if (picking) return;
    picking = true; browse.disabled = true; err = '';
    try { const r = await api.pickFolder(v?.dir || null); if (r.dir) show(r.dir); }
    catch (e) { err = (e as Error).message; swap(m.body, fill); }
    finally { picking = false; browse.disabled = false; }
  } }, 'Browse…') as HTMLButtonElement;
  const fill = () => {
    const canAdd = !!v && !!v.dir && v.dir !== v.home && v.parent !== '' && v.parent !== null; // not a drive, not home
    const add = h('button', { type: 'button', class: 'chip go', disabled: !canAdd, onclick: async () => {
      if (!v?.dir) return;
      add.disabled = true;
      try { const r = await api.addProject(v.dir); m.close(); done(r.project.id); }
      catch (e) { err = (e as Error).message; add.disabled = false; swap(m.body, fill); }
    } }, 'Add this folder');
    const trail = crumbs(v?.dir, !!v && (v.dir === '' || /^[a-z]:/i.test(v.dir)));
    m.body.replaceChildren(); put(m.body,
      h('p', { class: 'pp-help' }, local ? 'Press “Browse…” to pick the project’s folder, or find it below, then press “Add this folder”.' : 'Find the project’s folder below, or paste its path, then press “Add this folder”.'),
      h('div', { class: 'pp-find' }, path, local ? browse : null),
      h('nav', { class: 'pp-trail', 'aria-label': 'Folder' },
        v && v.dir !== v.home ? h('button', { type: 'button', class: 'pp-crumb', title: v.home, onclick: () => show(null) }, 'Home') : null,
        v && v.dir !== v.home ? h('span', { class: 'pp-div', 'aria-hidden': 'true' }) : null,
        ...trail.flatMap((c, i) => [i ? h('span', { class: 'pp-sep', 'aria-hidden': 'true' }, '›') : null,
          i === trail.length - 1 ? h('b', { class: 'pp-here', 'aria-current': 'location' }, c.name) : h('button', { type: 'button', class: 'pp-crumb', title: c.dir || 'This PC', onclick: () => show(c.dir) }, c.name)])),
      h('div', { class: 'pp-list', role: 'list' },
        ...(v?.dirs || []).map(f => h('button', { type: 'button', class: 'pp-row', role: 'listitem', 'data-key': f.path, onclick: () => show(f.path) }, f.name)),
        v && !v.dirs.length ? h('p', { class: 'pp-empty' }, 'No folders in here.') : null),
      err ? h('p', { class: 'st-err' }, err) : null,
      h('div', { class: 'pp-acts' }, h('button', { type: 'button', class: 'chip', onclick: m.close }, 'Cancel'), add));
  };
  m.body.append(skeleton(4, 'Opening your folders'));
  show(null);
}

// The bin of one project: asks first, then takes it off the list. done() after.
export function removeProject(p: Proj, done: () => void) {
  const m = modal('Remove this project?', 'Remove a project');
  let err = '';
  const sure = () => {
    const keep = h('button', { type: 'button', class: 'chip', onclick: m.close }, 'Keep it');
    const yes = h('button', { type: 'button', class: 'chip pp-yes', onclick: async () => {
      yes.disabled = true;
      try { await api.removeProject(p.id); m.close(); done(); }
      catch (e) { err = (e as Error).message; yes.disabled = false; swap(m.body, sure); }
    } }, 'Remove');
    m.body.replaceChildren(); put(m.body,
      h('p', { class: 'pp-sure' }, 'Remove ', h('b', {}, p.name), ' from the project list?'),
      h('p', { class: 'pp-help' }, 'Nothing is deleted: its folder, sessions and history stay. You can add it again with “Add a project…”.'),
      err ? h('p', { class: 'st-err' }, err) : null,
      h('div', { class: 'pp-acts' }, keep, yes));
    keep.focus({ preventScroll: true });
  };
  sure();
}
