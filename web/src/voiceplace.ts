// Where the voice panel (voice.ts) stands, pure: next to the mic, from the edge on the mic's side
// of the screen, above it when the mic is in the lower half, and always inside what shows of the
// page (the visual viewport: with a phone's keyboard up that is smaller than innerHeight).
export type Box = { left: number; right: number; top: number; bottom: number };
export type View = { left: number; top: number; width: number; height: number };
export type Place = { left: number | null; right: number | null; top: number | null; bottom: number | null; up: boolean; maxWidth: number; maxHeight: number };

const EDGE = 12, GAP = 8;

// layoutW/H: the size fixed elements are placed against (innerWidth/innerHeight)
export function panelAt(mic: Box, view: View, layoutH = view.top + view.height, layoutW = view.left + view.width): Place {
  const vl = view.left, vr = view.left + view.width, vt = view.top, vb = view.top + view.height;
  const mid = (Math.max(vl, Math.min(vr, mic.left)) + Math.max(vl, Math.min(vr, mic.right))) / 2;
  const fromLeft = mid < vl + view.width / 2;
  const up = (mic.top + mic.bottom) / 2 > vt + view.height / 2;
  const maxWidth = Math.max(0, Math.min(380, view.width - 2 * EDGE));
  const left = fromLeft ? Math.round(Math.min(Math.max(vl + EDGE, mic.left), vr - EDGE - maxWidth)) : null;
  const right = fromLeft ? null : Math.round(layoutW - Math.max(Math.min(vr - EDGE, mic.right), vl + EDGE + maxWidth));
  const anchorTop = Math.min(Math.max(mic.top, vt + EDGE), vb - EDGE), anchorBottom = Math.min(Math.max(mic.bottom, vt + EDGE), vb - EDGE);
  return {
    left, right, up,
    top: up ? null : Math.round(anchorBottom + GAP + 4),
    bottom: up ? Math.round(layoutH - anchorTop + GAP) : null,
    maxWidth,
    maxHeight: Math.max(80, Math.round(up ? anchorTop - vt - GAP - EDGE : vb - anchorBottom - GAP - 4 - EDGE)),
  };
}
