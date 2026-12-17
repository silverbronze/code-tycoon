// Names of files in what a session says, as links to their page (docpage.ts). A name is a link when
// it stands in `code` or is a Markdown link to a file, and ends like a file; whether it is there and
// may be shown is the server's to say (server/docview.mjs).
import { docHash } from './routes';

const EXT = /\.(md|mdx|markdown|txt|log|csv|tsv|json|jsonl|ya?ml|toml|ini|xml|html?|css|scss|less|[cm]?[jt]sx?|vue|svelte|astro|py|rb|php|go|rs|java|kt|swift|cs|c|cc|cpp|h|hpp|sql|sh|bash|ps1|cmd|bat|vbs|pdf|png|jpe?g|gif|webp|avif|svg)$/i;

// "server/board.mjs:120-140" -> "server/board.mjs"; null: not a file
export function fileIn(text: string): string | null {
  const s = text.trim().replace(/#[\w-]*$/, '').replace(/:\d+(:\d+)?(-\d+)?$/, '');
  if (!EXT.test(s) || /[*?"<>|{}$`=;()]|^[-@#]|^[a-z][\w+.-]+:/i.test(s)) return null;
  // a space: only in a whole path, or "node build.mjs" would be one
  if (/\s/.test(s) && !/^([a-z]:)?[\\/]/i.test(s)) return null;
  return /^\.[^./\\]+$/.test(s) ? null : s;
}
// a path in a document is seen from the document's folder: "../a.md" in docs/x/b.md is docs/a.md
export function pathFrom(doc: string, to: string): string {
  if (/^([a-z]:)?[\\/]/i.test(to)) return to;
  const out = doc.replace(/\\/g, '/').split('/').slice(0, -1);
  for (const p of to.replace(/\\/g, '/').split('/')) if (p === '..' && out.length) out.pop(); else if (p && p !== '.') out.push(p);
  return out.join('/');
}
export const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

export function fileLink(sid: string, path: string, body: Node | string, cls = 'doc-link'): HTMLAnchorElement {
  const a = document.createElement('a');
  a.className = cls; a.href = docHash(sid, path); a.title = 'Open ' + path;
  a.append(body);
  return a;
}
// doc: these words are a document, and its Markdown links start from its folder
export function linkFiles<T extends Node>(nodes: T[], sid?: string | null, doc?: string): T[] {
  if (!sid) return nodes;
  for (const n of nodes) {
    if (!(n instanceof Element)) continue;
    for (const el of n.querySelectorAll<HTMLElement>('code, .ch-link')) {
      if (el.closest('pre, a') || doc && el.dataset.img) continue; // a document's page draws its pictures
      const link = el.classList.contains('ch-link'), f = fileIn(link ? decode(el.title) : el.textContent || '');
      if (!f) continue;
      const a = fileLink(sid, link && doc ? pathFrom(doc, f) : f, '');
      el.replaceWith(a); a.append(...(link ? el.childNodes : [el]));
    }
  }
  return nodes;
}
