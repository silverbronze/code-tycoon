// Sessions that go on from one another, as a thread (pure: tested in test/nest.test.mjs). A fresh
// session started from another one stands under it, indented (server/lineage.mjs and a task's `from`
// say which came from which): in the desktop's sidebar (sidelist.ts) and in the phone's lists (board.ts).
import type { Kin } from './api';

export const kinKey = (k: Kin | null | undefined) => !k ? null : k.task ? 't:' + k.task : k.sid ? 's:' + k.sid : null;
const DEEP = 3; // further in there is no room for words

// list: in the order it is shown. A thread stands where its first one in that order stands, so one
// that works or has just ended brings the ones it came from along; inside it the older ones come
// first. up: what a row came from (null, or not in the list: it starts a thread).
// more: another one of the same parent follows
export type Nested<T> = { row: T; depth: number; more: boolean };
export function nestUnder<T>(list: T[], key: (x: T) => string, up: (x: T) => string | null): Nested<T>[][] {
  const at = new Map(list.map((x, i) => [key(x), i])), kids = new Map<string, T[]>();
  const over = (x: T) => { const k = up(x); return k != null && k !== key(x) && at.has(k) ? k : null; };
  const root = (x: T) => { const seen = new Set<string>(); for (let k = over(x); k && !seen.has(k); k = over(x)) { seen.add(k); x = list[at.get(k)!]; } return x; };
  for (const x of list) { const k = over(x); if (k) kids.set(k, [x, ...(kids.get(k) || [])]); } // newest first, so turned round
  const done = new Set<T>(), out: Nested<T>[][] = [];
  for (const x of list) {
    if (done.has(x)) continue;
    const thread: Nested<T>[] = [];
    const add = (row: T, depth: number, more: boolean) => {
      if (done.has(row)) return;
      done.add(row); thread.push({ row, depth: Math.min(depth, DEEP), more });
      const k = kids.get(key(row)) || [];
      k.forEach((y, i) => add(y, depth + 1, i < k.length - 1));
    };
    add(root(x), 0, false);
    if (!done.has(x)) add(x, 0, false); // two that name each other: never lost
    out.push(thread);
  }
  return out;
}
