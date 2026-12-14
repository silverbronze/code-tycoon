// Which to-do cards get a suggested follow-up fetched by themselves, without a focus or a tap.
// Only cards that need no answer from you (a finished reply or task, nothing blocked, nothing
// running): those ask for nothing, so the card proposes the natural next step instead.
// Each suggestion is one small-model call (cached per finished turn on the server), so at most
// `max` cards are fetched at a time, newest first, and a card is tried once per turn.

export type SugCand = { key: string; stamp: string; quiet: boolean };
export type SugState = { stamp: string; state: 'loading' | 'ok' | 'err' };

export function pickAuto<T extends SugCand>(cands: T[], sugs: Map<string, SugState>, tried: Set<string>, max = 3): T[] {
  let loading = 0;
  for (const s of sugs.values()) if (s.state === 'loading') loading++;
  const out: T[] = [];
  for (const c of cands) {
    if (loading + out.length >= max) break;
    if (!c.quiet || tried.has(c.key + '@' + c.stamp)) continue;
    const s = sugs.get(c.key);
    if (s && s.stamp === c.stamp) continue; // already fetched, failed or on its way
    out.push(c);
  }
  return out;
}
