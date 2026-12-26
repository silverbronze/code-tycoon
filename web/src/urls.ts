// Web addresses in what a session says, as links (the user, 2026-12-21): bare https://… in its
// words, its prompts and a call's output. One to this app (same host, a #/ route) opens here, in
// the tab on screen; so does one that only opens on the PC (localhost), for someone at another
// device (plugs.pc); any other opens in a new browser tab.
import { plugs } from './plugs';

export type Part = string | { url: string };

const URL_RE = /\bhttps?:\/\/[^\s<>"'`\]]+/gi;

// "https://a.b/c)." -> "https://a.b/c": a sentence's full stop or a closing bracket that opened
// before the address is not part of it
export function trimUrl(u: string): string {
  for (;;) {
    const last = u.slice(-1);
    if (/[.,;:!?*_~]/.test(last)) { u = u.slice(0, -1); continue; }
    if (last === ')' && (u.match(/\(/g) || []).length < (u.match(/\)/g) || []).length) { u = u.slice(0, -1); continue; }
    return u;
  }
}

// text in pieces: words, and each address on its own
export function splitUrls(text: string): Part[] {
  const out: Part[] = [];
  let at = 0;
  for (const m of text.matchAll(URL_RE)) {
    const url = trimUrl(m[0]);
    if (!/^https?:\/\/[^/?#]+/i.test(url) || /^https?:\/\/[/?#]?$/i.test(url)) continue;
    if (m.index! > at) out.push(text.slice(at, m.index));
    out.push({ url });
    at = m.index! + url.length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

// an address of this app with a route: the route alone, so it opens in place; null: somewhere else
export function ownRoute(url: string, origin: string | null): string | null {
  if (!origin) return null;
  try {
    const u = new URL(url), o = new URL(origin);
    return u.host === o.host && u.hash.startsWith('#/') ? u.hash : null;
  } catch { return null; }
}

const here = () => (typeof location === 'object' && location?.origin) || null;

export function urlLink(url: string, body: Node | string = url): HTMLAnchorElement {
  const a = document.createElement('a');
  const own = ownRoute(url, here()) || plugs.pc?.(url);
  a.href = own || url;
  if (!own) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
  a.className = 'url-link';
  a.title = url;
  a.append(body);
  return a;
}

// a text as nodes, its addresses and the board tasks it names as links. before: see splitTasks()
export function linkUrls(text: string, before = ''): Node[] {
  return splitUrls(text).flatMap((p, i) => typeof p !== 'string' ? [urlLink(p.url)]
    : (plugs.tasks?.split(p, i ? '' : before) || [p]).map(t => typeof t === 'string' ? document.createTextNode(t) : plugs.tasks!.link(t.id, t.words)));
}
