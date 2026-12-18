// Several questions of one task are answered together (pure: tested in test/askpick.test.mjs).
// A press on an option only picks it: another press changes it, the same one takes it back, and
// nothing reaches the session until "Send answers" (the user, 2026-12-18: a mis-click must be
// fixable). A lone question still goes at the first press. "Other" is always offered next to the
// options: the answer is then written in a box.

// key → the picked answer, per question shown
export type Picks = Map<string, string>;

// does a press only pick? n: the open questions of the task shown together
export const holds = (n: number) => n > 1;

// toggle: a press on an option (the same one again takes it back); a written answer just replaces
export function pickOf(picks: Picks, key: string, v: string, toggle: boolean): Picks {
  const out = new Map(picks);
  v = v.trim();
  if (!v || toggle && out.get(key) === v) out.delete(key); else out.set(key, v);
  return out;
}

// the picked answer, when it is none of the options: the user's own words ("Other")
export const ownOf = (options: string[], v: string | undefined) => v != null && v !== '' && !options.includes(v) ? v : null;

// the Send answers button: ready once every question has an answer, and what stands beside it
export function sendOf(keys: string[], picks: Picks) {
  const done = keys.filter(k => picks.get(k)).length, n = keys.length;
  return {
    ready: n > 0 && done === n,
    label: `Send ${n} answers`,
    line: done === n ? 'Nothing is sent yet: you can still change any answer' : `${done} of ${n} answered`,
  };
}
