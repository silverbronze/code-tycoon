// Restarting the server from the app (the long pull on a phone, web/src/pull.ts).
// A restart stops whatever this server is running, so it says what that is first and goes
// ahead only when asked again with `force`.
import { cutByRestart } from './board.mjs';
import { repliesRunning } from './replies.mjs';
import { handoffsRunning } from './handoff.mjs';
import { devWatch, restartSelf } from './ship.mjs';

let going = false;
const real = { running: () => cutByRestart() + repliesRunning() + handoffsRunning(), watched: devWatch, restart: restartSelf };

// -> { ok } | { error: 'busy', running } | { error }
export function askRestart({ force = false } = {}, { running, watched, restart } = real) {
  if (going) return { ok: true }; // a second pull while it goes down
  if (watched()) return { error: 'npm run dev restarts the server by itself' };
  const n = running();
  if (n && force !== true) return { error: 'busy', running: n };
  going = true;
  restart();
  return { ok: true };
}
