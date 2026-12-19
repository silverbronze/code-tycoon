// Screenshots and files in any prompt box: paste (Ctrl+V of a screenshot), drop, or the Attach
// button. Gemini style: each file shows at once as a small thumbnail above the box, with a ring
// that fills while it uploads to /api/attach (server/attach.mjs saves it under
// ~/.codetycoon/attachments) and an × to take it off. The box keeps only the user's words; when
// the prompt is sent, promptOf() adds one `[Attached image: <path>]` line per saved file, so the
// prompt carries the path on every route (new task, follow-up, answer, chat) and the session
// opens it with its own Read tool.
// Files belong to a box by its data-k (given one if it has none), so a box that morph() redraws
// keeps them; the tray is put back in front of the redrawn box, and morph leaves it alone
// (data-side, see util.ts).
// No util.ts import: node tests load this module as is.

import { moving, showEl, slideIn } from './motion';
export interface Saved { path: string; name: string; size: number; image: boolean }
// a box the user writes in: a prompt box (promptbox.ts, a div with value) or a textarea
type Writable = HTMLElement & { value: string };

// the line a saved file becomes in the prompt
export function refText(f: Pick<Saved, 'path' | 'image'>) {
  return `[Attached ${f.image ? 'image' : 'file'}: ${f.path}]`;
}

// the prompt a box sends: the user's words, then one line per attached file
export function withRefs(text: string, files: Pick<Saved, 'path' | 'image'>[]) {
  const t = text.trim(), refs = files.map(refText).join('\n');
  return t && refs ? t + '\n\n' + refs : t || refs;
}

// a paste brings files only when it has no text: copying cells from Excel or text from Word puts
// a picture of them on the clipboard too, and that paste is meant as text
export function filesToTake(text: string, files: ArrayLike<File> | null | undefined): File[] {
  if (!files || !files.length || text.trim()) return [];
  return Array.from(files);
}

// the share of the ring drawn for an upload at `pct` (0..1): never empty, so it reads as working
export const ringShare = (pct: number) => 0.2 + 0.8 * Math.min(1, Math.max(0, pct || 0));

interface Item { id: number; name: string; image: boolean; url: string | null; state: 'up' | 'ok' | 'err'; pct: number; saved?: Saved; err?: string; xhr?: XMLHttpRequest }
const store = new Map<string, Item[]>();
const trays = new Map<string, HTMLElement>();
const boxes = new Map<string, { ta: Writable; root: ParentNode | null }>();
let n = 0;

const keyOf = (ta: Writable) => ta.dataset.k || (ta.dataset.k = 'att-' + ++n);
const itemsOf = (ta: Writable) => store.get(ta.dataset.k || '') || [];

// why a box can't be sent yet ('' = it can): a file still uploading, or one that failed, would
// be left out of the prompt without a word
export function holdWhy(files: Pick<Item, 'name' | 'state'>[]) {
  const bad = files.filter(i => i.state === 'err');
  if (bad.length) {
    const one = bad.length === 1;
    return `Not sent: ${one ? bad[0].name : bad.length + ' files'} did not upload. Remove ${one ? 'it' : 'them'} (×) to send without, or attach again.`;
  }
  return files.some(i => i.state === 'up') ? 'Wait a moment: a file is still uploading.' : '';
}
// every send path asks this first and shows the answer
export const notReady = (ta: Writable) => holdWhy(itemsOf(ta));
// what the box sends: its text plus the saved files ('' = nothing to send)
export const promptOf = (ta: Writable, text = ta.value) => withRefs(text, itemsOf(ta).filter(i => i.state === 'ok').map(i => i.saved!));
// the prompt went out: the box starts empty again
export function clearFiles(ta: Writable) {
  const k = ta.dataset.k; if (!k || !store.has(k)) return;
  for (const i of store.get(k)!) drop(i);
  store.delete(k); draw(k);
}
function drop(i: Item) {
  try { i.xhr?.abort(); } catch {}
  if (i.url) URL.revokeObjectURL(i.url);
}

// a pasted screenshot comes as 'image.png' (or nameless): it gets a dated name
const nameOf = (file: File) => file.name && file.name !== 'image.png' ? file.name : `screenshot-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}${extOf(file)}`;

export function upload(file: File, onPct?: (p: number) => void, hold?: (x: XMLHttpRequest) => void): Promise<Saved> {
  const name = nameOf(file);
  // XHR, not fetch: only it reports upload progress, which fills the ring
  return new Promise((ok, fail) => {
    const x = new XMLHttpRequest();
    x.open('POST', '/api/attach?name=' + encodeURIComponent(name));
    x.setRequestHeader('content-type', file.type || 'application/octet-stream');
    x.upload.onprogress = e => { if (e.lengthComputable && e.total) onPct?.(e.loaded / e.total); };
    x.onload = () => {
      let d: any = {}; try { d = JSON.parse(x.responseText); } catch {}
      if (x.status >= 200 && x.status < 300 && d.path) ok(d as Saved); else fail(new Error(d.error || `upload failed (${x.status})`));
    };
    x.onerror = () => fail(new Error('the upload did not go through'));
    x.onabort = () => fail(new Error('cancelled'));
    hold?.(x);
    x.send(file);
  });
}
const extOf = (f: File) => /\.\w+$/.exec(f.name)?.[0] || ({ 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp' } as Record<string, string>)[f.type] || '';

// the box may have been redrawn (morph replaced it): find it again by its key
function liveBox(k: string) {
  const b = boxes.get(k); if (!b) return null;
  if (b.ta.isConnected) return b.ta;
  // its page was built anew (another tab was shown meanwhile): look outside the old one
  const found = ((b.root as Node | null)?.isConnected ? b.root! : document).querySelector<Writable>(`:is(textarea, [data-prompt])[data-k="${CSS.escape(k)}"]`);
  if (found) b.ta = found;
  return found;
}
// Send buttons, drafts and autoGrow follow the input event
function changed(k: string) { liveBox(k)?.dispatchEvent(new Event('input', { bubbles: true })); }

// keep the tray right in front of its box
function place(k: string) {
  const tray = trays.get(k), ta = liveBox(k);
  if (!tray || !ta || !ta.isConnected) return;
  if (ta.previousElementSibling !== tray) ta.before(tray);
}

const SVG = 'http://www.w3.org/2000/svg';
const R = 15, C = 2 * Math.PI * R;
function ring() {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'att-ring'); svg.setAttribute('viewBox', '0 0 36 36'); svg.setAttribute('aria-hidden', 'true');
  for (const cls of ['att-track', 'att-arc']) {
    const c = document.createElementNS(SVG, 'circle');
    c.setAttribute('class', cls); c.setAttribute('cx', '18'); c.setAttribute('cy', '18'); c.setAttribute('r', String(R));
    svg.append(c);
  }
  return svg;
}

function chip(k: string, i: Item, old: HTMLElement | undefined) {
  const el = old || document.createElement('div');
  if (!old) {
    el.dataset.id = String(i.id);
    if (i.url) { const img = document.createElement('img'); img.src = i.url; img.alt = ''; img.draggable = false; el.append(img); }
    else {
      const ext = /\.(\w{1,5})$/.exec(i.name)?.[1] || 'file';
      const f = document.createElement('span'); f.className = 'att-file';
      const e = document.createElement('b'); e.textContent = ext.toUpperCase();
      const nm = document.createElement('span'); nm.className = 'att-name'; nm.textContent = i.name;
      f.append(e, nm); el.append(f);
    }
    el.append(ring());
    const x = document.createElement('button');
    x.type = 'button'; x.className = 'att-x'; x.textContent = '×';
    x.setAttribute('aria-label', 'Remove ' + i.name); x.title = 'Remove';
    x.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); remove(k, i.id); });
    el.append(x);
  }
  el.dataset.key = 'att:' + i.id; // its slide in and out (motion.ts)
  el.className = `att-chip ${i.state}${i.url ? ' img' : ''}`;
  el.title = i.state === 'up' ? `Uploading ${i.name}…` : i.state === 'err' ? `Could not attach ${i.name}: ${i.err}` : i.name;
  el.setAttribute('aria-label', el.title);
  const arc = el.querySelector<SVGCircleElement>('.att-arc');
  if (arc) { arc.style.strokeDasharray = String(C); arc.style.strokeDashoffset = String(C * (1 - ringShare(i.pct))); }
  return el;
}

function draw(k: string, notify = true) {
  const items = store.get(k) || [];
  let tray = trays.get(k);
  if (tray?.isConnected) moving(tray);
  if (!items.length) { if (tray) showEl(tray, false); tray?.remove(); trays.delete(k); changed(k); return; }
  if (!tray) {
    tray = document.createElement('div');
    tray.className = 'att-tray'; tray.dataset.side = ''; tray.dataset.for = k;
    tray.setAttribute('role', 'list'); tray.setAttribute('aria-label', 'Attached files');
    trays.set(k, tray);
  }
  const had = new Map(Array.from(tray.children as HTMLCollectionOf<HTMLElement>, c => [c.dataset.id, c]));
  const next = items.map(i => chip(k, i, had.get(String(i.id))));
  if (next.length !== tray.children.length || next.some((c, j) => tray!.children[j] !== c)) tray.replaceChildren(...next);
  const fresh = !tray.isConnected;
  place(k); if (fresh && tray.isConnected) slideIn(tray);
  if (notify) changed(k);
}

function remove(k: string, id: number) {
  const list = store.get(k); if (!list) return;
  const j = list.findIndex(i => i.id === id); if (j < 0) return;
  drop(list[j]); list.splice(j, 1);
  if (!list.length) store.delete(k);
  draw(k);
  liveBox(k)?.focus({ preventScroll: true });
}

// upload files into a box: a thumbnail at once, its ring filling until the file is saved
export function attachFiles(ta: Writable, files: File[], root: ParentNode | null = null) {
  const k = keyOf(ta);
  boxes.set(k, { ta, root });
  let list = store.get(k);
  if (!list) store.set(k, list = []);
  for (const file of files) {
    const image = /^image\//.test(file.type);
    const it: Item = { id: ++n, name: nameOf(file), image, url: image ? URL.createObjectURL(file) : null, state: 'up', pct: 0 };
    list.push(it);
    upload(file, p => { it.pct = p; if (store.get(k)?.includes(it)) draw(k, false); }, x => { it.xhr = x; })
      .then(s => { it.saved = s; it.state = 'ok'; it.pct = 1; }, e => { it.state = 'err'; it.err = (e as Error).message; })
      .finally(() => { it.xhr = undefined; if (store.get(k)?.includes(it)) draw(k); }); // removed meanwhile: nothing to show
  }
  draw(k);
}

// the box around a prompt box (its words, tray of files, pickers, buttons): a drop anywhere on it counts
const DROP_AREA = '.tp-bar, .tp-box, .bd-compose, .bd-next, .ch-cbox, .ph-add';
// paste and drop on every textarea and prompt box inside root (boxes redrawn by morph included)
export function attachable(root: HTMLElement) {
  const box = (e: Event) => (e.target as Element | null)?.closest?.('textarea, [data-prompt]') as Writable | null;
  root.addEventListener('paste', (e: ClipboardEvent) => {
    const ta = box(e); if (!ta || !e.clipboardData) return;
    const files = filesToTake(e.clipboardData.getData('text/plain'), e.clipboardData.files);
    if (!files.length) return;
    e.preventDefault();
    attachFiles(ta, files, root);
  });
  const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
  // files may be dropped anywhere on the box around the words (its tray of files, pickers and
  // buttons too), not only on the words (the user, 2026-12-19): the box is the area, marked whole
  const target = (e: DragEvent): { ta: Writable; area: HTMLElement } | null => {
    const t = e.target as Element | null;
    const area = t?.closest?.(DROP_AREA) as HTMLElement | null;
    const ta = (t?.closest?.('textarea, [data-prompt]') || area?.querySelector('[data-prompt], textarea')) as Writable | null;
    if (!ta) return null;
    return { ta, area: area && area.contains(ta) && root.contains(area) ? area : ta };
  };
  let on: HTMLElement | null = null;
  const mark = (el: HTMLElement | null) => { if (on === el) return; on?.classList.remove('drop-on'); on = el; on?.classList.add('drop-on'); };
  root.addEventListener('dragover', (e: DragEvent) => {
    const x = target(e); if (!x || !hasFiles(e)) return mark(null);
    e.preventDefault(); e.dataTransfer!.dropEffect = 'copy'; mark(x.area);
  });
  root.addEventListener('dragleave', (e: DragEvent) => {
    const to = e.relatedTarget as Node | null;
    if (on && !(to && on.contains(to))) mark(null);
  });
  root.addEventListener('drop', (e: DragEvent) => {
    const x = target(e); mark(null); if (!x) return;
    const files = Array.from(e.dataTransfer?.files || []);
    if (!files.length) return;
    e.preventDefault(); x.ta.focus();
    attachFiles(x.ta, files, root);
  });
  // a box redrawn with files on it gets its tray back
  new MutationObserver(() => { if (trays.size) for (const k of trays.keys()) place(k); }).observe(root, { childList: true, subtree: true });
}

const CLIP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.9-2.9l8.5-8.5"/></svg>';
// the Attach button (a paperclip) next to a box: a file picker (on phones: photos, camera, files)
export function attachButton(ta: () => Writable) {
  const input = document.createElement('input');
  input.type = 'file'; input.multiple = true; input.hidden = true;
  input.addEventListener('change', () => {
    const files = Array.from(input.files || []); input.value = '';
    if (files.length) { const t = ta(); t.focus({ preventScroll: true }); attachFiles(t, files, t.closest('section') || document); }
  });
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'icon-btn attach-btn'; btn.innerHTML = CLIP;
  btn.title = 'Attach screenshots or files. You can also paste a screenshot (Ctrl+V) or drop files on the box.';
  btn.setAttribute('aria-label', 'Attach screenshots or files');
  btn.addEventListener('click', () => input.click());
  const wrap = document.createElement('span');
  wrap.className = 'attach'; wrap.append(btn, input);
  return wrap;
}
