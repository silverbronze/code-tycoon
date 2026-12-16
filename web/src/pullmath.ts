// The long pull that reloads the server (pull.ts): its numbers and its wait, without the DOM.

export const ARM = 200;    // how far the finger travels before letting go reloads: long on purpose
export const SPOKES = 8;
const GIVE = 0.55, REACH = 600;

// how far the page follows the finger: less and less, as iOS does at the end of a list
export const follow = (dy: number) => dy <= 0 ? 0 : (dy * GIVE * REACH) / (REACH + dy * GIVE);
export const progress = (dy: number) => Math.max(0, Math.min(1, dy / ARM));
export const armed = (dy: number) => dy >= ARM;
// the spokes of the wheel come in one after the other while pulling
export const spoke = (i: number, p: number) => Math.max(0, Math.min(1, p * SPOKES - i));

export const runningText = (n: number) => `${n} ${n === 1 ? 'task is' : 'tasks are'} running and would be stopped.`;

// Waits until another server than the one started at `old` answers. False: it did not come back.
export async function cameBack(old: number, ask: () => Promise<{ started: number }>, { every = 1000, tries = 90, sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms)), stop = (): boolean => false } = {}) {
  for (let i = 0; i < tries && !stop(); i++) {
    await sleep(every);
    try { if ((await ask()).started !== old) return true; } catch {} // down: that is the restart
  }
  return false;
}
