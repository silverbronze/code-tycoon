// The conversations opened last, kept in memory: going back to a tab shows its conversation at once,
// and what has changed since comes a moment later, instead of a placeholder at every switch.
import type { Conversation } from './api';

const MAX = 12;
const kept = new Map<string, { data: Conversation; limit: number }>();

export function keepConv(sid: string, data: Conversation, limit: number) {
  kept.delete(sid); kept.set(sid, { data, limit });
  if (kept.size > MAX) kept.delete(kept.keys().next().value!);
}
// limit: how many messages the page wants; one kept with fewer would jump when the rest came
export function keptConv(sid: string | null, limit: number): Conversation | null {
  const k = sid ? kept.get(sid) : null;
  return k && k.limit >= limit ? { ...k.data } : null;
}
