// What moves after a redraw (pure: tested in test/motion.test.mjs; motion.ts plays it).
// before/after: the boxes on the page, by id, as they stood before the redraw and as they stand
// now. What is new comes in, what is gone goes out, and what was pushed slides from its old place
// to its new one, so nothing on the screen jumps.
// swapped (after): the redraw put a new element in its place (a row opened or closed)
export interface Box { up: string | null; x: number; y: number; w: number; h: number; swapped?: boolean }
export interface View { top: number; bottom: number; left: number; right: number }
export type Move =
  | { id: string; kind: 'in'; delay: number }
  | { id: string; kind: 'out'; delay: number }
  // dx, dy: from where it starts; grow: how much taller it got (its new part is uncovered), or
  // shorter (its old self is folded away)
  | { id: string; kind: 'move'; dx: number; dy: number; grow: number; delay: number };

// Long enough to see what happened, short enough not to wait for. What leaves goes first, then the
// gap closes, then what is new comes in: one thing to follow at a time.
export const OUT_MS = 360, MOVE_MS = 460, IN_MS = 520, STEP_MS = 40;
const AFTER_OUT = 280, AFTER_MOVE = 120, STEPS = 8;

const seen = (b: Box, v: View) => b.y + b.h > v.top && b.y < v.bottom && b.x + b.w > v.left && b.x < v.right;

export function plan(before: Map<string, Box>, after: Map<string, Box>, v: View): Move[] {
  const out: Move[] = [], moves: Move[] = [], ins: string[] = [];
  // an item inside one that itself comes or goes travels with it, and what an opened row shows
  // unfolds with the row
  const folds = (u: string) => !!after.get(u)?.swapped && Math.abs(after.get(u)!.h - (before.get(u)?.h ?? 0)) >= 4;
  const within = (b: Box, own: Map<string, Box>, other: Map<string, Box>) => {
    for (let u = b.up; u; u = own.get(u)?.up ?? null) if (!other.has(u) || folds(u)) return true;
    return false;
  };
  for (const [id, b] of before) if (!after.has(id) && !within(b, before, after) && seen(b, v)) out.push({ id, kind: 'out', delay: 0 });

  const shift = new Map<string, [number, number]>(), grown = new Set<string>(); // what each carries its children by
  for (const [id, b] of after) { // page order: a container comes before what is in it
    const o = before.get(id), [px, py] = (b.up && shift.get(b.up)) || [0, 0], inGrown = !!b.up && grown.has(b.up);
    shift.set(id, [px, py]);
    if (inGrown) grown.add(id);
    if (!o) { if (!within(b, after, before) && seen(b, v)) ins.push(id); continue; }
    if (!seen(o, v) && !seen(b, v)) continue;
    let dx = o.x - b.x - px, dy = o.y - b.y - py;
    if (Math.abs(dx) < 1) dx = 0;
    if (Math.abs(dy) < 1) dy = 0;
    // further than a screen it would only streak past
    if (Math.abs(dy) > v.bottom - v.top || Math.abs(dx) > v.right - v.left) dx = dy = 0;
    // only a row drawn anew unfolds; a list is taller because of what came into it, and that slides
    const grow = inGrown || !b.swapped || Math.abs(b.h - o.h) < 4 ? 0 : b.h - o.h;
    if (grow) grown.add(id);
    if (!dx && !dy && !grow) continue;
    shift.set(id, [px + dx, py + dy]);
    moves.push({ id, kind: 'move', dx, dy, grow, delay: 0 });
  }
  if (out.length) for (const m of moves) m.delay = AFTER_OUT;
  const first = (out.length ? AFTER_OUT : 0) + (moves.some(m => m.kind === 'move' && (m.dx || m.dy)) ? AFTER_MOVE : 0);
  ins.sort((a, b) => after.get(a)!.y - after.get(b)!.y);
  return [...out, ...moves, ...ins.map((id, i): Move => ({ id, kind: 'in', delay: first + Math.min(i, STEPS) * STEP_MS }))];
}
