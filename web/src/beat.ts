// The slow fade on the labels of running work (`vz-beat` in styles.css), and the sidebar's breath on
// what needs the user (`vz-call` in sidebar.css). Rows are redrawn whole
// every few seconds, and a new element starts its animation over, which shows as a jump. Every
// fade is moved onto the page's own clock instead, so a redrawn label goes on where it was.
type Target = { getAnimations?(): { animationName?: string; startTime: unknown }[] };

const OURS = new Set(['vz-beat', 'vz-call']);
export function onBeat(e: { animationName: string; target: unknown }) {
  if (!OURS.has(e.animationName)) return;
  for (const a of (e.target as Target).getAnimations?.() ?? []) if (a.animationName === e.animationName) a.startTime = 0;
}

export function installBeat() { document.addEventListener('animationstart', onBeat); }
