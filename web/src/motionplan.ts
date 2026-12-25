// What moves after a redraw (pure: tested in test/motion.test.mjs; motion.ts plays it).
// before/after: the boxes on the page, by id, as they stood before the redraw and as they stand
// now. What is new comes in, what is gone goes out, and what was pushed slides from its old place
// to its new one, so nothing on the screen jumps.
// swapped (after): the redraw put a new element in its place (a row opened or closed)
// fold: the id of the line that opens and closes this box (data-fold): it is a drawer under that line
// flow: it stands in a column of text that is being written (data-flow), this one. pin: it sticks to
// the top while the rest scrolls under it. part: it was still being uncovered, h is what showed of it
export interface Box { up: string | null; x: number; y: number; w: number; h: number; swapped?: boolean; fold?: string; flow?: number; pin?: boolean; part?: boolean }
export interface View { top: number; bottom: number; left: number; right: number }
export type Move =
  // beside: it stands in a row with others, so it comes and goes along the row, not down the page
  | { id: string; kind: 'in'; delay: number; beside: boolean }
  | { id: string; kind: 'out'; delay: number; beside: boolean }
  // dx, dy: from where it starts; grow: how much taller it got (its new part is uncovered), or
  // shorter (its old self is folded away)
  // ty: where it ends, off its real place, when that is far outside the view (a tall drawer)
  // cut: how much of its foot is hidden at the start and the end (of its old self, when it got shorter)
  | { id: string; kind: 'move'; dx: number; dy: number; grow: number; delay: number; ty?: number; cut?: [number, number] }
  // a drawer: the part of it that shows, top and bottom edge on the screen, at the start and the end.
  // What is under it moves with its bottom edge, in the same time: no gap, nothing drawn over it
  | { id: string; kind: 'open' | 'shut'; from: [number, number]; to: [number, number]; dy: number; delay: number; fade?: boolean };

// Long enough to see what happened, short enough not to wait for. What leaves goes first, then the
// gap closes, then what is new comes in: one thing to follow at a time.
// When nothing moves at all: the reader asked for less motion, the page is not seen, a finger is on the
// glass, or a phone's keyboard is up. A list that slid while it was pressed moved its rows from under the
// finger (the tap landed on the next one), and with the keyboard up the little that shows is the box being
// typed in (2026-12-21, docs/mobile-root-causes-2026-12-21.md).
export const calm = (s: { reduce: boolean; hidden: boolean; touches: number; kb: boolean }) => s.reduce || s.hidden || s.touches > 0 || s.kb;
export const OUT_MS = 360, MOVE_MS = 460, IN_MS = 520, STEP_MS = 40;
const AFTER_OUT = 280, AFTER_MOVE = 200, STEPS = 8;

// Where something comes from and goes back to: the side it hangs on. Down a page that is the line
// above it, in a row the one before it, at the foot of a page the edge under it (motion.ts).
export type Way = 'top' | 'bottom' | 'left' | 'right';
type Rect = { x: number; y: number; w: number; h: number };
export const besideOne = (b: Rect, others: Rect[]) => others.some(o => o !== b && o.w > 0 && Math.min(o.y + o.h, b.y + b.h) - Math.max(o.y, b.y) > Math.min(o.h, b.h) / 2 && (o.x + o.w <= b.x + 1 || o.x >= b.x + b.w - 1));
// the edge of a frame a panel stands nearest to
export function edgeOf(b: Rect, v: View): Way {
  const d: [Way, number][] = [['left', b.x - v.left], ['right', v.right - b.x - b.w], ['top', b.y - v.top], ['bottom', v.bottom - b.y - b.h]];
  return d.reduce((a, c) => c[1] < a[1] ? c : a)[0];
}
// a menu hangs on the control that opened it: under it it drops, over it it rises
export const dropWay = (menu: { top: number; bottom: number }, by: { top: number; bottom: number } | null, rises: boolean): 'top' | 'bottom' =>
  by && menu.top >= by.bottom - 8 ? 'top' : by && menu.bottom <= by.top + 8 ? 'bottom' : rises ? 'bottom' : 'top';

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
  const inRow = (b: Box, all: Map<string, Box>) => besideOne(b, [...all.values()].filter(o => o.up === b.up));
  const isDrawer = (b: Box, id: string, other: Map<string, Box>) => b.fold != null && !other.has(id) && before.has(b.fold) && after.has(b.fold);
  // an item inside one that itself comes or goes travels with it, and what an opened row shows
  // unfolds with the row
  const folds = (u: string) => !!after.get(u)?.swapped && Math.abs(after.get(u)!.h - (before.get(u)?.h ?? 0)) >= 4;
  const within = (b: Box, own: Map<string, Box>, other: Map<string, Box>) => {
    for (let u = b.up; u; u = own.get(u)?.up ?? null) if (!other.has(u) || folds(u)) return true;
    return false;
  };
  for (const [id, b] of before) if (!after.has(id) && !within(b, before, after) && seen(b, v)) {
    if (isDrawer(b, id, after)) drawer(id, b, false); else out.push({ id, kind: 'out', delay: 0, beside: inRow(b, before) });
  }
  for (const [id, b] of after) if (isDrawer(b, id, before) && !within(b, after, before) && seen(b, v)) drawer(id, b, true);
  // a conversation that is being written moves as one column of text
  const flow = drawers.length ? null : flows(before, after, v);
  if (flow) for (let i = out.length; i--;) if (flow.mine.has(out[i].id)) out.splice(i, 1);
  for (const u of flow?.around || []) hold.add(u);
  // a row that opens or folds up by itself is the same thing: what is under it goes with its foot
  const row = above || flow ? -1 : order.findIndex(([id, b]) => b.swapped && before.has(id) && Math.abs(b.h - before.get(id)!.h) >= 4 && (seen(b, v) || seen(before.get(id)!, v)));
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
    if (flow?.mine.has(id)) { shift.set(id, [0, flow.mine.get(id)!]); continue; }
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
  return [...out, ...drawers, ...(flow?.moves || []), ...moves, ...ins.map((id, i): Move => ({ id, kind: 'in', delay: first + Math.min(i, STEPS) * STEP_MS, beside: inRow(after.get(id)!, after) }))];
}

// A column of text that is being written (a conversation while Claude works): steps come in above the
// "working" line, a call gets its output, and the page follows the last line. Moved one by one these
// crossed: what came was drawn over the working line. Here every edge goes from where it stood to
// where it stands, all in the same time, so what was apart stays apart in every frame; what is new is
// uncovered in the gap that opens for it.
// mine: the items it takes care of, with how far off each starts. around: the boxes they are in
function flows(before: Map<string, Box>, after: Map<string, Box>, v: View): { moves: Move[]; mine: Map<string, number>; around: Set<string> } | null {
  const groups = new Map<number, { was: [string, Box][]; is: [string, Box][] }>();
  const of = (n: number) => { let g = groups.get(n); if (!g) groups.set(n, g = { was: [], is: [] }); return g; };
  for (const e of before) if (e[1].flow != null) of(e[1].flow).was.push(e);
  for (const e of after) if (e[1].flow != null) of(e[1].flow).is.push(e);
  let news = 0, sized = 0, part = 0;
  for (const g of groups.values()) {
    if (!g.was.length) { groups.delete(g.is[0][1].flow!); continue; } // a whole new list comes with the box it is in
    if (!g.is.length) { groups.delete(g.was[0][1].flow!); continue; }
    news += g.is.filter(([id]) => !before.has(id)).length + g.was.filter(([id]) => !after.has(id)).length;
    for (const [id, b] of g.is) { const o = before.get(id); if (o && b.swapped && Math.abs(b.h - o.h) >= 4) sized++; else if (o?.part) part++; }
    // turned round: not a text that grows
    const kept = g.was.filter(([id]) => after.has(id)).map(([id]) => id), now = g.is.filter(([id]) => before.has(id)).map(([id]) => id);
    if (kept.join('\n') !== now.join('\n')) return null;
  }
  // one row that opens or folds by itself was pressed: plan() keeps it under the pointer
  if (!news && !part && sized < 2) return null;

  const moves: Move[] = [], mine = new Map<string, number>(), around = new Set<string>();
  const foot = (b: Box) => b.y + b.h, H = v.bottom - v.top;
  const all = [...groups.values()];
  // so far that it would only streak past: nothing travels, what is new fades in where it stands
  const far = all.some(g => g.is.some(([id, b]) => { const o = before.get(id); return !!o && !b.pin && (seen(o, v) || seen(b, v)) && Math.abs(o.y - b.y) > H * 1.5; }));
  for (const g of all) {
    for (let u = g.is[0][1].up; u; u = after.get(u)?.up ?? null) if (after.get(u)?.flow == null) around.add(u);
    const by = (b: Box) => (b.up && mine.get(b.up)) || 0; // what the item it is in carries it by
    // what left, by the item that came after it ('' = it was the last)
    const left = new Map<string, [string, Box][]>();
    let gone: [string, Box][] = [];
    for (const e of g.was) if (after.has(e[0])) { if (gone.length) left.set(e[0], gone); gone = []; } else gone.push(e);
    if (gone.length) left.set('', gone);
    for (const e of g.was) if (!after.has(e[0])) mine.set(e[0], 0);

    let run: [string, Box][] = [], prev: [string, Box] | null = null;
    // what came between two items that stayed (next: null = at the end)
    const gap = (next: [string, Box] | null) => {
      const outs = left.get(next?.[0] ?? '') || [], o = next && before.get(next[0])!, p = prev && before.get(prev[0])!;
      if (!run.length) {
        // only gone: its edges meet
        if (outs.length && !far && g.was[0][1].up != null && after.get(g.was[0][1].up)?.flow == null) {
          const top = prev && !prev[1].pin ? foot(prev[1]) : next ? next[1].y : outs[0][1].y, end = next ? next[1].y : top;
          for (const [id, b] of outs) if (seen(b, v)) moves.push({ id, kind: 'shut', from: [b.y, foot(b)], to: [Math.min(top, end), end], dy: 0, delay: 0 });
        }
        return;
      }
      const from = outs[0]?.[1].y ?? o?.y ?? (p && !p.pin ? foot(p) : null), off = by(run[0][1]);
      const open = o?.y ?? (outs.length ? foot(outs[outs.length - 1][1]) : from), end = next ? next[1].y : foot(run[run.length - 1][1]) + 20;
      for (const [id, b] of run) {
        const same = outs.some(([, w]) => Math.abs(w.y - b.y) < 2 && Math.abs(w.h - b.h) < 2 && w.pin === b.pin);
        mine.set(id, off);
        if (!seen(b, v) || same && b.pin) continue; // the same prompt under its final name
        // in the place of what left, or too far: it fades in there, cut where the next one stands
        const still = far || from == null || open == null, dy = still ? off : from - run[0][1].y;
        mine.set(id, dy);
        moves.push({ id, kind: 'open', from: [b.y + dy - off - 20, still ? foot(b) + 20 : open - off], to: [b.y - 20, end], dy: dy - off, delay: 0, ...(still || outs.length ? { fade: true } : {}) });
      }
    };
    for (const [id, b] of g.is) {
      const o = before.get(id);
      if (!o) { run.push([id, b]); continue; }
      gap([id, b]); run = []; prev = [id, b];
      const dy = far ? 0 : o.y - b.y, rel = far ? 0 : dy - by(b), grow = far || Math.abs(b.h - o.h) < 1 ? 0 : b.h - o.h;
      mine.set(id, dy);
      if (Math.abs(rel) < 1 && !grow || !seen(o, v) && !seen(b, v)) continue;
      moves.push({ id, kind: 'move', dx: 0, dy: rel, grow: grow < 0 && !b.swapped ? 0 : grow, delay: 0 });
    }
    gap(null);
  }
  return { moves, mine, around };
}
