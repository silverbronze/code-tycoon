// Every prompt box is a contenteditable div, as on ChatGPT and claude.ai, not a <textarea>.
// A phone's browser treats a textarea as a form field and lays its passwords / cards / addresses
// bar over the keyboard (iPhone Safari has no attribute that turns it off); a contenteditable
// div is no form field, so the bar never comes (the user, 2026-12-18).
// The div answers like a textarea (value, placeholder, selectionStart/End, setSelectionRange,
// select), so the code around a box hardly changed: make one with promptBox(attrs) where
// a textarea was made with h() before. CSS: [data-empty] instead of :placeholder-shown, the placeholder is
// drawn by [data-prompt][data-empty]::before (styles.css). morph() never looks at the words in it
// (util.ts sig()), or every redraw would have replaced the box being typed in.
// Design notes: docs/prompt-box-design.md.
import { h } from './util';
import { textOf, piecesFor, clean, keyHints, type Piece } from './prompttext';
// a phone or tablet: its keyboard brings the suggestion bar with the passwords / cards strip in it
const touchScreen = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

export type PromptBox = HTMLDivElement & {
  value: string;
  placeholder: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  setSelectionRange(start: number, end?: number): void;
  select(): void;
};

export const PROMPT = '[data-prompt]';
// where the user writes: what counts as "typing" for keys, presses and unsent words
export const TYPING = 'textarea, input, select, [data-prompt]';
export const isPromptBox = (x: unknown): x is PromptBox => x instanceof HTMLElement && x.hasAttribute('data-prompt');
// a box the user writes in, old or new kind
export const isWritable = (x: unknown): x is HTMLTextAreaElement | PromptBox => x instanceof HTMLTextAreaElement || isPromptBox(x);

const BLOCK = /^(DIV|P|LI)$/;
// the pieces of the div, each with the node it came from
function walk(box: HTMLElement) {
  const out: { p: Piece; n: Node }[] = [];
  const go = (el: Node) => {
    for (const n of el.childNodes) {
      if (n.nodeType === Node.TEXT_NODE) out.push({ p: { text: n.nodeValue || '' }, n });
      else if (n instanceof HTMLBRElement) out.push({ p: { br: true }, n });
      else if (n instanceof HTMLElement) { if (BLOCK.test(n.tagName)) out.push({ p: { block: true }, n }); go(n); }
    }
  };
  go(box);
  return out;
}
// where a point (node, offset) of the div stands in its value
function offsetOf(box: HTMLElement, node: Node, off: number): number {
  const all = walk(box), pre: Piece[] = [];
  const at = (n: Node) => all.findIndex(x => x.n === n);
  let i: number;
  if (node.nodeType === Node.TEXT_NODE) { i = at(node); if (i < 0) return 0; all.slice(0, i).forEach(x => pre.push(x.p)); pre.push({ text: (node.nodeValue || '').slice(0, off) }); }
  else {
    const kid = node.childNodes[off];
    if (!kid) { // after the last child of node: everything up to node's end
      let last: Node | null = node; while (last && last.lastChild) last = last.lastChild;
      i = last && last !== node ? at(last) : -1;
      if (node === box) all.forEach(x => pre.push(x.p)); else all.slice(0, i + 1).forEach(x => pre.push(x.p));
    } else {
      let first: Node = kid; while (first.firstChild && !BLOCK.test((first as Element).tagName || '')) first = first.firstChild;
      i = at(first); if (i < 0) i = all.length;
      all.slice(0, i).forEach(x => pre.push(x.p));
    }
  }
  // a sentinel after the prefix, so a <br> at its end still counts as the line break it is
  return textOf([...pre, { text: '\u0001' }]).length - 1;
}
// the point of the div at a value offset
function pointAt(box: HTMLElement, want: number): [Node, number] {
  const all = walk(box);
  for (let i = 0; i < all.length; i++) {
    const x = all[i];
    if (!('text' in x.p)) continue;
    const start = textOf([...all.slice(0, i).map(y => y.p), { text: '\u0001' }]).length - 1;
    if (want <= start + x.p.text.length) return [x.n, Math.max(0, Math.min(x.p.text.length, want - start))];
  }
  // past the last text: before a trailing <br>, else at the end
  const last = all[all.length - 1];
  if (last && 'br' in last.p && last.n.parentNode) return [last.n.parentNode, [...last.n.parentNode.childNodes].indexOf(last.n as ChildNode)];
  return [box, box.childNodes.length];
}

const valueOf = (box: HTMLElement) => textOf(walk(box).map(x => x.p));
// An empty box holds one <br>, as ProseMirror's do: it then always has one line, like a one-row
// textarea (with nothing in it, its height depended on how the browser had emptied it, and a redraw
// changed the height of every empty answer box)
const bare = (box: HTMLElement) => box.childNodes.length === 1 && box.firstChild instanceof HTMLBRElement;
function setValue(box: PromptBox, v: string) {
  const pieces = piecesFor(v);
  box.replaceChildren(...(pieces.length ? pieces : [{ br: true } as Piece]).map(p => 'text' in p ? document.createTextNode(p.text) : document.createElement('br')));
  mark(box);
  if (document.activeElement === box) { const n = box.value.length; box.setSelectionRange(n, n); }
}
// data-empty while it holds no words (the placeholder shows, send buttons go grey: CSS)
function mark(box: HTMLElement) {
  const empty = !valueOf(box);
  if (empty !== box.hasAttribute('data-empty')) box.toggleAttribute('data-empty', empty);
}

// Does this browser take contenteditable="plaintext-only" (Chrome, Safari, Firefox 136+)?
let plainOnly: boolean | null = null;
const canPlain = () => {
  if (plainOnly == null) { const d = document.createElement('div'); try { d.contentEditable = 'plaintext-only'; } catch {} plainOnly = d.contentEditable === 'plaintext-only'; }
  return plainOnly;
};

export function promptBox(attrs: Record<string, any> = {}): PromptBox {
  const { placeholder = '', rows, value, ...rest } = attrs;
  void rows;
  const box = h('div', {
    ...rest,
    'data-prompt': '', 'data-empty': '', role: 'textbox', 'aria-multiline': 'true', tabindex: '0',
    contenteditable: canPlain() ? 'plaintext-only' : 'true',
    ...keyHints(touchScreen()), enterkeyhint: 'enter',
  }) as PromptBox;
  Object.defineProperties(box, {
    // a set by code (emptied after a send, an answer given back) is told as 'vz-set' (drafts.ts trackUnsent)
    value: { get: () => valueOf(box), set: (v: string) => { setValue(box, v ?? ''); box.dispatchEvent(new Event('vz-set')); } },
    placeholder: {
      get: () => box.getAttribute('data-placeholder') || '',
      set: (v: string) => {
        if (v) { box.setAttribute('data-placeholder', v); box.setAttribute('aria-placeholder', v); }
        else { box.removeAttribute('data-placeholder'); box.removeAttribute('aria-placeholder'); }
      },
    },
    selectionStart: { get: () => sel(box)[0] },
    selectionEnd: { get: () => sel(box)[1] },
    setSelectionRange: { value: (s: number, e = s) => {
      const r = document.createRange();
      const [a, ao] = pointAt(box, s), [b, bo] = pointAt(box, e);
      try { r.setStart(a, ao); r.setEnd(b, bo); } catch { r.selectNodeContents(box); r.collapse(false); }
      const ss = getSelection(); ss?.removeAllRanges(); ss?.addRange(r);
    } },
    select: { value: () => { const r = document.createRange(); r.selectNodeContents(box); const ss = getSelection(); ss?.removeAllRanges(); ss?.addRange(r); } },
  });
  box.placeholder = placeholder;
  box.value = value || '';
  box.addEventListener('input', () => {
    // a box emptied by keys may keep a stray line break or none: back to the one <br>
    if (!(box as any).composing && !valueOf(box) && !bare(box)) box.replaceChildren(document.createElement('br'));
    mark(box);
  });
  box.addEventListener('compositionstart', () => { (box as any).composing = true; });
  box.addEventListener('compositionend', () => { (box as any).composing = false; mark(box); });
  // words only: a paste from a web page brings no bold, links or pictures; files go to attach.ts
  box.addEventListener('paste', e => {
    const d = e.clipboardData; if (!d || d.files.length) return;
    e.preventDefault();
    insertText(box, clean(d.getData('text/plain')));
  });
  // without plaintext-only Enter would start a <div>: make it a plain line break
  if (!canPlain()) box.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.isComposing && !e.defaultPrevented) { e.preventDefault(); document.execCommand('insertLineBreak'); }
  });
  return box;
}

function sel(box: HTMLElement): [number, number] {
  const s = getSelection();
  if (!s || !s.rangeCount) return [0, 0];
  const r = s.getRangeAt(0);
  if (!box.contains(r.startContainer) || !box.contains(r.endContainer)) { const n = valueOf(box).length; return [n, n]; }
  return [offsetOf(box, r.startContainer, r.startOffset), offsetOf(box, r.endContainer, r.endOffset)];
}

// words typed in at the caret, as if typed (undo works); a box without focus gets them at its end
export function insertText(box: PromptBox, text: string) {
  // line by line: Chrome turns a "\n" in insertText into <div> lines, a line break stays plain text
  if (document.activeElement === box && text.split('\n').every((line, i) => (!i || document.execCommand('insertLineBreak')) && (!line || document.execCommand('insertText', false, line)))) return;
  box.value = box.value + text;
  box.dispatchEvent(new Event('input', { bubbles: true }));
}
