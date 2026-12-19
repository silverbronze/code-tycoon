// Words left unsent in the box of a session's or a task's page, kept in this browser until they are
// sent or wiped (the user, 2026-12-19: type in a finished session, get distracted, find it again).
// The lists mark that session or task "Draft" with the words, a "Drafts" list leads back to each
// (sidebar, phone home), and its page puts the words back in the box. Saved as they are typed, so a
// tab the phone dropped or a closed browser loses nothing. Keys: 'chat:<sid>', 'task:<id>'.
// Pure but for localStorage, which the functions get handed (tests pass a Map-like store).
export interface Unsent { key: string; text: string; at: number; title: string; href: string }
export interface Store { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void; key(i: number): string | null; readonly length: number }

const PRE = 'vz-unsent:';
export const DRAFTS_EVENT = 'vz-drafts';
const store = (): Store | null => { try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; } };
const parse = (key: string, v: string | null): Unsent | null => {
  if (!v) return null;
  try { const o = JSON.parse(v); return o && typeof o.text === 'string' && o.text.trim() ? { key, text: o.text, at: +o.at || 0, title: String(o.title || ''), href: String(o.href || '') } : null; } catch { return null; }
};

// keep (or, with no words, drop) the draft of a box; true when a mark came or went
export function keepUnsent(key: string, text: string, meta: { title?: string; href?: string } = {}, s = store(), now = Date.now()): boolean {
  if (!s) return false;
  try {
    const had = parse(key, s.getItem(PRE + key));
    if (!text.trim()) { if (had) s.removeItem(PRE + key); return !!had; }
    s.setItem(PRE + key, JSON.stringify({ text, at: now, title: meta.title || had?.title || '', href: meta.href || had?.href || '' }));
    return !had;
  } catch { return false; } // full or blocked: the words are only not kept
}
export const unsentOf = (key: string, s = store()): string => { try { return parse(key, s?.getItem(PRE + key) ?? null)?.text || ''; } catch { return ''; } };
// every draft, the latest first
export function allUnsent(s = store()): Unsent[] {
  const out: Unsent[] = [];
  if (!s) return out;
  try { for (let i = 0; i < s.length; i++) { const k = s.key(i); if (k?.startsWith(PRE)) { const u = parse(k.slice(PRE.length), s.getItem(k)); if (u) out.push(u); } } } catch {}
  return out.sort((a, b) => b.at - a.at);
}
// a list's row key ('t:<id>' a task, 's:<sid>' a session) → its draft key
export const draftKeyOf = (rowKey: string) => rowKey.startsWith('t:') ? 'task:' + rowKey.slice(2) : rowKey.startsWith('s:') ? 'chat:' + rowKey.slice(2) : null;
export const rowDraft = (rowKey: string, s = store()) => { const k = draftKeyOf(rowKey); return k ? unsentOf(k, s) : ''; };
// what a list shows of it: one line
export const draftLine = (text: string, max = 90) => { const t = text.replace(/\s+/g, ' ').trim(); return t.length > max ? t.slice(0, max - 1) + '…' : t; };

// every change of a page's box is kept, typed or set by code (promptbox.ts 'vz-set': emptied after a
// send). Never taken off: a send that ends after its page was left still empties the box, and so the draft
export function trackUnsent(box: HTMLElement & { value: string }, key: () => string, meta: () => { title?: string; href?: string }) {
  const save = () => { if (keepUnsent(key(), box.value, meta())) dispatchEvent(new Event(DRAFTS_EVENT)); };
  box.addEventListener('input', save); box.addEventListener('vz-set', save);
}
// a list redraws when a draft comes or goes, here or in another tab
export function onDrafts(f: () => void) {
  const st = (e: StorageEvent) => { if (!e.key || e.key.startsWith(PRE)) f(); };
  addEventListener(DRAFTS_EVENT, f); addEventListener('storage', st);
  return () => { removeEventListener(DRAFTS_EVENT, f); removeEventListener('storage', st); };
}
