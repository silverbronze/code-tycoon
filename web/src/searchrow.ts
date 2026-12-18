// What the chat search shows of a found chat (pure: tested in test/searchrow.test.mjs; drawn by
// chatsearch.ts). The server finds the chats and says where the words stand (server/search.mjs).
import type { FoundChat, SearchResult } from './api';
import { chatHash } from './phonelist';
import { taskHash } from './routes';
import { STATE, type Land } from './taskstate';

// a text cut at its marks: [piece, is it one of the typed words]
export function pieces(text: string, hits: [number, number][]): [string, boolean][] {
  const out: [string, boolean][] = [];
  let at = 0;
  for (const [a, b] of hits) {
    if (a < at || b > text.length || b <= a) continue;
    if (a > at) out.push([text.slice(at, a), false]);
    out.push([text.slice(a, b), true]);
    at = b;
  }
  if (at < text.length) out.push([text.slice(at), false]);
  return out;
}

// the row a list on the same page has for it (sidelist.ts): its state is the fresher one
export type Known = { cls: string; label: string; land?: Land | null };
// why: what the session did that a filter picked it by; thread: where it came from, and what went on from it
export type FoundRow = { key: string; href: string | null; cls: string; label: string; land: Land | null; project: string; title: [string, boolean][]; name: string; at: number | null; more: number;
  why: string[]; thread: string | null;
  previews: { who: string; mine: boolean; text: [string, boolean][] }[] };
export function foundRow(r: FoundChat, known?: (key: string) => Known | undefined, max = 2): FoundRow {
  const key = r.task ? 't:' + r.task : 's:' + r.s, k = known?.(key);
  const name = r.title || 'Session ' + String(r.s || '').slice(0, 8), shown = r.previews.slice(0, max);
  return { key, href: r.task ? taskHash(r.task) : r.pid && r.s ? chatHash(r.pid, r.s) : null,
    cls: k?.cls || r.state || 'done', label: k?.label || (r.state ? STATE[r.state] : 'Finished'), land: k?.land || null, project: r.project || '', name, title: r.title ? pieces(r.title, r.titleHits) : [[name, false]], at: r.ts,
    more: Math.max(0, r.hits - shown.length), why: (r.why || []).map(w => w[0].toUpperCase() + w.slice(1)), thread: threadLine(r),
    previews: shown.map(p => ({ who: p.role === 'user' ? 'You' : 'Reply', mine: p.role === 'user', text: pieces(p.text, p.hits) })) };
}

const short = (s: string) => s.length > 60 ? s.slice(0, 59) + '…' : s;
export function threadLine(r: FoundChat): string | null {
  const from = r.from ? `Continued from “${short(r.from.title || 'Session ' + r.from.sid.slice(0, 8))}”` : null;
  const next = r.next ? `continued in ${r.next} ${r.next === 1 ? 'session' : 'sessions'}` : null;
  return from && next ? `${from}, ${next}` : from || (next ? next[0].toUpperCase() + next.slice(1) : null);
}

// the line over the results. browse: filters only, no words
export function foundHead(r: SearchResult, browse = false): string {
  if (browse) return r.total ? `${r.total.toLocaleString('en-US')} ${r.total === 1 ? 'session' : 'sessions'}` : 'No session matches these filters';
  const fixed = Object.values(r.fixed);
  // of how many: a common word is in hundreds of them, which looks wrong beside the short list of tasks
  const of = r.all ? ` of ${r.all.toLocaleString('en-US')}` : '';
  const n = r.total ? `${r.total.toLocaleString('en-US')}${of} ${(r.all || r.total) === 1 ? 'session' : 'sessions'}` : 'No session has ' + (r.q.trim().includes(' ') ? 'all these words' : 'this word');
  return n + (fixed.length && r.total ? ` with “${fixed.join('”, “')}”` : '');
}
// the first build of the index takes a minute: say that older sessions are still missing
export const stillReading = (i: SearchResult['index']) => i.ready || i.total - i.done < 5 ? null : `Still reading older sessions: ${Math.floor(i.done / Math.max(1, i.total) * 100)}%`;
