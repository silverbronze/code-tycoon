// From "Add task" to the task's own page (taskpage.ts), on the desktop. The page opens before the
// server has answered, so whoever sent the prompt settles it here: the page moves on to the task
// the server made of it, or the words go back into the home's task box (board.ts takeLost()).
import { api, type BoardTask } from './api';
import { taskHash } from './routes';
import { tellSent, type Lost } from './sending';

export const openTask = (id: string) => { location.hash = taskHash(id); };

// task: null when it came another way (a live message), nothing to add then
export function arrived(id: string, task: BoardTask | null) {
  tellSent({ settled: id, task });
  // the same prompt was under way already (sentAlready() in board.mjs): show that one
  if (task && task.id !== id && location.hash === taskHash(id)) location.replace(taskHash(task.id));
}
export async function notSent(lost: Lost) {
  // no answer is not a no: ask once more whether the server has it after all
  const t = await api.board(lost.id).then(b => b.tasks.find(x => x.id === lost.id), () => null);
  if (t) return arrived(lost.id, t);
  tellSent({ settled: lost.id, task: null, lost });
  if (location.hash === taskHash(lost.id)) location.hash = '#/';
}
