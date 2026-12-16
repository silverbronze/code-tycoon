// Which to-do cards get a suggested follow-up fetched by themselves, without a focus or a tap,
// and how a box shows it.
// Cards that need no answer from you (a finished reply or task, nothing blocked, nothing
// running) propose the natural next step; a task's question (a decision, a fact, an approval)
// proposes your likely answer. Not Allow/Deny cards, secrets or things only you can do.
// Each suggestion is one small-model call (cached per finished turn on the server), so at most
// `max` cards are fetched at a time, newest first, and a card is tried once per turn.

export type SugCand = { key: string; stamp: string; quiet: boolean };
export type SugState = { stamp: string; state: 'loading' | 'ok' | 'err' };

// What an empty box shows of its suggestion: ghost = the words stand in it as its placeholder, so
// they are never sent or kept as a draft until they are taken. Without one it keeps its own hint.
export function sugBox(s: { state: SugState['state']; text: string } | null, hint: string) {
  if (s?.state === 'ok') return { ghost: true, placeholder: 'Suggestion: ' + s.text, note: '' };
  return { ghost: false, placeholder: hint, note: s?.state === 'loading' ? 'Writing a suggestion…' : '' };
}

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
