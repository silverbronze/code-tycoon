// Screenshots and files in any prompt box: paste (Ctrl+V of a screenshot), drop, or the Attach
// button. Each file is uploaded to /api/attach (server/attach.mjs saves it under
// ~/.codetycoon/attachments) and its path goes into the text, so the prompt carries it on every
// route (new task, follow-up, answer, chat) and the session opens it with its own Read tool.
// No util.ts import: node tests load this module as is.

export interface Saved { path: string; name: string; size: number; image: boolean }

// the line a saved file becomes in the prompt
export function refText(f: Pick<Saved, 'path' | 'image'>) {
  return `[Attached ${f.image ? 'image' : 'file'}: ${f.path}]`;
}

// put `piece` at the caret (or over the selection) on a line of its own
export function insertAt(value: string, start: number, end: number, piece: string) {
  const before = value.slice(0, start), after = value.slice(end);
  const lead = before && !before.endsWith('\n') ? (before.endsWith(' ') ? '' : ' ') : '';
  const tail = after && !after.startsWith('\n') && !after.startsWith(' ') ? ' ' : '';
  const text = before + lead + piece + tail + after;
  return { text, caret: (before + lead + piece).length };
}

// a paste brings files only when it has no text: copying cells from Excel or text from Word puts
// a picture of them on the clipboard too, and that paste is meant as text
export function filesToTake(text: string, files: ArrayLike<File> | null | undefined): File[] {
  if (!files || !files.length || text.trim()) return [];
  return Array.from(files);
}

// a file is still uploading into this text: sending now would send its placeholder
export const pending = (s: string) => /\[Uploading [^\]\n]*… #\d+\]/.test(s);

let n = 0;
export async function upload(file: File): Promise<Saved> {
  const name = file.name && file.name !== 'image.png' ? file.name : `screenshot-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}${extOf(file)}`;
  const r = await fetch('/api/attach?name=' + encodeURIComponent(name), { method: 'POST', headers: { 'content-type': file.type || 'application/octet-stream' }, body: file });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.path) throw new Error(d.error || `upload failed (${r.status})`);
  return d as Saved;
}
const extOf = (f: File) => /\.\w+$/.exec(f.name)?.[0] || ({ 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp' } as Record<string, string>)[f.type] || '';

// the box may have been redrawn (morph replaced it) while a file was uploading: find it again
function live(ta: HTMLTextAreaElement, root: ParentNode | null) {
  if (ta.isConnected || !root || !ta.dataset.k) return ta;
  return root.querySelector<HTMLTextAreaElement>(`textarea[data-k="${CSS.escape(ta.dataset.k)}"]`) || ta;
}

function put(ta: HTMLTextAreaElement, value: string, caret: number) {
  ta.value = value;
  try { ta.setSelectionRange(caret, caret); } catch {}
  // drafts, autoGrow and Send buttons follow the input event
  ta.dispatchEvent(new Event('input', { bubbles: true }));
}

// upload files into a box: a placeholder at the caret at once, swapped for the path when saved
export async function attachFiles(ta: HTMLTextAreaElement, files: File[], root: ParentNode | null = null) {
  for (const file of files) {
    const mark = `[Uploading ${file.name || 'screenshot'}… #${++n}]`;
    const at = insertAt(ta.value, ta.selectionStart ?? ta.value.length, ta.selectionEnd ?? ta.value.length, mark);
    put(ta, at.text, at.caret);
    let piece: string;
    try { piece = refText(await upload(file)); } catch (e) { piece = `[Could not attach ${file.name || 'the file'}: ${(e as Error).message}]`; }
    const box = live(ta, root), i = box.value.indexOf(mark);
    if (i < 0) continue; // the user deleted the placeholder: they don't want it
    const v = box.value.slice(0, i) + piece + box.value.slice(i + mark.length);
    // the user may have typed on while it uploaded: their caret moves with the text before it
    const c = box.selectionStart ?? 0;
    put(box, v, document.activeElement !== box ? i + piece.length : c > i ? c + piece.length - mark.length : c);
    ta = box;
  }
}

// paste and drop on every textarea inside root (boxes redrawn by morph included)
export function attachable(root: HTMLElement) {
  const box = (e: Event) => (e.target as Element | null)?.closest?.('textarea') as HTMLTextAreaElement | null;
  root.addEventListener('paste', (e: ClipboardEvent) => {
    const ta = box(e); if (!ta || !e.clipboardData) return;
    const files = filesToTake(e.clipboardData.getData('text/plain'), e.clipboardData.files);
    if (!files.length) return;
    e.preventDefault();
    attachFiles(ta, files, root);
  });
  const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
  root.addEventListener('dragover', (e: DragEvent) => {
    const ta = box(e); if (!ta || !hasFiles(e)) return;
    e.preventDefault(); e.dataTransfer!.dropEffect = 'copy'; ta.classList.add('drop-on');
  });
  root.addEventListener('dragleave', (e: DragEvent) => { box(e)?.classList.remove('drop-on'); });
  root.addEventListener('drop', (e: DragEvent) => {
    const ta = box(e); if (!ta) return;
    ta.classList.remove('drop-on');
    const files = Array.from(e.dataTransfer?.files || []);
    if (!files.length) return;
    e.preventDefault(); ta.focus();
    attachFiles(ta, files, root);
  });
}

// the Attach button next to a box: a file picker (on phones: photos, camera, files)
export function attachButton(ta: () => HTMLTextAreaElement, cls = 'chip') {
  const input = document.createElement('input');
  input.type = 'file'; input.multiple = true; input.hidden = true;
  input.addEventListener('change', () => {
    const files = Array.from(input.files || []); input.value = '';
    if (files.length) { const t = ta(); t.focus({ preventScroll: true }); attachFiles(t, files, t.closest('section') || document); }
  });
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = cls + ' attach-btn'; btn.textContent = 'Attach';
  btn.title = 'Add screenshots or files. You can also paste a screenshot (Ctrl+V) or drop files on the box.';
  btn.setAttribute('aria-label', 'Attach screenshots or files');
  btn.addEventListener('click', () => input.click());
  const wrap = document.createElement('span');
  wrap.className = 'attach'; wrap.append(btn, input);
  return wrap;
}
