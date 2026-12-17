// What moves after a redraw (pure: tested in test/motion.test.mjs; motion.ts plays it).
// before/after: the boxes on the page, by id, as they stood before the redraw and as they stand
// now. What is new comes in, what is gone goes out, and what was pushed slides from its old place
// to its new one, so nothing on the screen jumps.
// swapped (after): the redraw put a new element in its place (a row opened or closed)
// fold: the id of the line that opens and closes this box (data-fold): it is a drawer under that line
export interface Box { up: string | null; x: number; y: number; w: number; h: number; swapped?: boolean; fold?: string }
export interface View { top: number; bottom: number; left: number; right: number }
export type Move =
  | { id: string; kind: 'in'; delay: number }
  | { id: string; kind: 'out'; delay: number }
  // dx, dy: from where it starts; grow: how much taller it got (its new part is uncovered), or
  // shorter (its old self is folded away)
  // ty: where it ends, off its real place, when that is far outside the view (a tall drawer)
  // cut: how much of its foot is hidden at the start and the end (of its old self, when it got shorter)
  | { id: string; kind: 'move'; dx: number; dy: number; grow: number; delay: number; ty?: number; cut?: [number, number] }
  // a drawer: the part of it that shows, top and bottom edge on the screen, at the start and the end.
  // What is under it moves with its bottom edge, in the same time: no gap, nothing drawn over it
  | { id: string; kind: 'open' | 'shut'; from: [number, number]; to: [number, number]; dy: number; delay: number };

// Long enough to see what happened, short enough not to wait for. What leaves goes first, then the
// gap closes, then what is new comes in: one thing to follow at a time.
export const OUT_MS = 360, MOVE_MS = 460, IN_MS = 520, STEP_MS = 40;
const AFTER_OUT = 280, AFTER_MOVE = 120, STEPS = 8;

const seen = (b: Box, v: View) => b.y + b.h > v.top && b.y < v.bottom && b.x + b.w > v.left && b.x < v.right;

export function plan(before: Map<string, Box>, after: Map<string, Box>, v: View): Move[] {
  const out: Move[] = [], moves: Move[] = [], ins: string[] = [], drawers: Move[] = [];
  const clamp = (y: number, lo = v.top) => Math.min(v.bottom, Math.max(lo, y)), foot = (b: Box) => b.y + b.h;
  const order = [...after];
  // A drawer closes under a line that stays, or opens under one that was here. The page then moves
  // as two blocks, what is above it with its line and what is under it with its bottom edge, each
  // from the edge of the view at the furthest: a tall one would only streak past.
  type Block = { raw: number; dy: number; ty: number };
  const block = (was: number, is: number, h: number): Block => ({ raw: was - is, dy: clamp(was, v.top - h) - is, ty: clamp(is, v.top - h) - is });
  let above = null as Block | null, below = null as Block | null, line = -1;
  const inside = (id: string, b: Box) => { for (let u = b.up; u; u = after.get(u)?.up ?? null) if (u === id) return true; return false; };
  // the first thing under it that was here before, at whatever depth
  const under = (at: number) => order.slice(at + 1).find(([x, y]) => before.has(x) && !inside(order[at][0], y));
  const hold = new Set<string>(); // the boxes around it stand still: their items are moved one by one
  const drawer = (id: string, b: Box, open: boolean) => {
    const o = before.get(b.fold!)!, n = after.get(b.fold!)!, at = order.findIndex(([x]) => x === b.fold);
    const next = under(at);
    const up = block(o.y, n.y, n.h), end = next ? after.get(next[0])!.y : open ? foot(b) : foot(n);
    const down = block(next ? before.get(next[0])!.y : open ? foot(o) : foot(b), end, 0);
    const edge = (y: number, d: number) => clamp(y + d);
    drawers.push({ id, kind: open ? 'open' : 'shut', from: [edge(foot(n), up.dy), edge(end, down.dy)], to: [edge(foot(n), up.ty), edge(end, down.ty)], dy: open ? up.dy : 0, delay: 0 });
    if (above) return; // two at once (rare): the first one leads
    above = up; below = down; line = at;
    for (let u = n.up; u; u = after.get(u)?.up ?? null) hold.add(u);
  };
  const isDrawer = (b: Box, id: string, other: Map<string, Box>) => b.fold != null && !other.has(id) && before.has(b.fold) && after.has(b.fold);
  // an item inside one that itself comes or goes travels with it, and what an opened row shows
  // unfolds with the row
  const folds = (u: string) => !!after.get(u)?.swapped && Math.abs(after.get(u)!.h - (before.get(u)?.h ?? 0)) >= 4;
  const within = (b: Box, own: Map<string, Box>, other: Map<string, Box>) => {
    for (let u = b.up; u; u = own.get(u)?.up ?? null) if (!other.has(u) || folds(u)) return true;
    return false;
  };
  for (const [id, b] of before) if (!after.has(id) && !within(b, before, after) && seen(b, v)) {
    if (isDrawer(b, id, after)) drawer(id, b, false); else out.push({ id, kind: 'out', delay: 0 });
  }
  for (const [id, b] of after) if (isDrawer(b, id, before) && !within(b, after, before) && seen(b, v)) drawer(id, b, true);
  // a row that opens or folds up by itself is the same thing: what is under it goes with its foot
  const row = above ? -1 : order.findIndex(([id, b]) => b.swapped && before.has(id) && Math.abs(b.h - before.get(id)!.h) >= 4 && (seen(b, v) || seen(before.get(id)!, v)));
  let cut: [number, number] | null = null;
  if (row >= 0) {
    const [id, n] = order[row], o = before.get(id)!, next = under(row);
    above = block(o.y, n.y, n.h); line = row;
    for (let u = n.up; u && !after.get(u)?.swapped; u = after.get(u)?.up ?? null) hold.add(u);
    below = next ? block(before.get(next[0])!.y, after.get(next[0])!.y, 0) : block(foot(o), foot(n), 0);
    // its foot is where what is under it is: also half-way, when it was pressed a moment ago
    const gap = next ? after.get(next[0])!.y - foot(n) : 0, start = (next ? clamp(before.get(next[0])!.y) : clamp(foot(o))) - gap;
    cut = n.h > o.h ? [Math.max(0, above.dy - below.dy), Math.max(0, above.ty - below.ty)] : [Math.max(0, foot(o) - start), o.h - n.h];
  }

  const shift = new Map<string, [number, number]>(), grown = new Set<string>(), carried = new Set<string>(); // what each carries its children by
  for (const [i, [id, b]] of order.entries()) { // page order: a container comes before what is in it
    const o = before.get(id), [px, py] = (b.up && shift.get(b.up)) || [0, 0], inGrown = !!b.up && grown.has(b.up);
    shift.set(id, [px, py]);
    if (inGrown) grown.add(id);
    if (!o) { if (!within(b, after, before) && seen(b, v) && !isDrawer(b, id, before)) ins.push(id); continue; }
    if (hold.has(id)) { shift.set(id, [0, 0]); continue; }
    if (b.up && carried.has(b.up)) { carried.add(id); continue; }
    const bl: Block | null = line >= 0 && i !== row && !px && !py ? (i > line ? below : above) : null;
    if (bl && Math.abs(o.y - b.y - bl.raw) < 1 && Math.abs(o.x - b.x) < 1) {
      if (Math.abs(bl.dy - bl.ty) < 1 || !seen({ ...b, y: b.y + bl.dy }, v) && !seen({ ...b, y: b.y + bl.ty }, v)) continue;
      shift.set(id, [0, bl.dy]); carried.add(id);
      moves.push({ id, kind: 'move', dx: 0, dy: bl.dy, grow: 0, delay: 0, ...(bl.ty ? { ty: bl.ty } : {}) });
      continue;
    }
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
    moves.push({ id, kind: 'move', dx, dy, grow, delay: 0, ...(grow && i === row && cut ? { cut } : {}) });
  }
  if (out.length) for (const m of moves) m.delay = AFTER_OUT;
  const first = (out.length ? AFTER_OUT : 0) + (moves.some(m => m.kind === 'move' && (m.dx || m.dy)) ? AFTER_MOVE : 0);
  ins.sort((a, b) => after.get(a)!.y - after.get(b)!.y);
  return [...out, ...drawers, ...moves, ...ins.map((id, i): Move => ({ id, kind: 'in', delay: first + Math.min(i, STEPS) * STEP_MS }))];
}
