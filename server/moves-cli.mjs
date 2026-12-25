// code-tycoon move <old folder> <new folder>: after renaming a project's folder, keep its history.
import path from 'node:path';
import { db } from './db.mjs';
import { queueMove, applyMoves, hasBoard } from './moves.mjs';
import { plugs } from './plugs.mjs';
import { PORT } from './paths.mjs';

const [from, to] = process.argv.slice(2).filter(a => !a.startsWith('-'));
if (!from || !to) { console.error('Usage: code-tycoon move <old folder> <new folder>   (rename the folder first)'); process.exit(1); }
db.exec('PRAGMA busy_timeout = 15000');
const r = queueMove(path.resolve(from), path.resolve(to));
if (r.error) { console.error('Not moved: ' + r.error); process.exit(1); }
let up = false;
try { up = (await fetch(`http://127.0.0.1:${PORT}/api/version`, { signal: AbortSignal.timeout(15000) })).ok; } catch (e) { up = e.name === 'TimeoutError'; }
// a board's worktrees are put right by the server alone (boardmoves.mjs): with one, the move waits for it
if (up || (hasBoard() && !plugs.afterMove)) console.log(`Queued: ${r.from} -> ${r.to}\nIt is made when Code Tycoon ${up ? 'restarts' : 'starts'}.`);
else { const bad = applyMoves().find(m => m.error); if (bad) { console.error('Not moved: ' + bad.error); process.exit(1); } }
