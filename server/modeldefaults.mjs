// The default model and effort of the tasks started here: one for all projects (kv `model-default`),
// and a project can have its own instead (`model-default:<pid>`). A model picked on a task goes first;
// with no default at all a task runs on the model of its project's latest session, as before.
import { kvGet, kvSet } from './db.mjs';
import { isPickable, providerOf, provider } from './llm.mjs';
import { isEffort } from './models.mjs';

const KEY = 'model-default';
const keyOf = pid => pid ? `${KEY}:${pid}` : KEY;
const listeners = [];
export function onModelDefault(fn) { listeners.push(fn); }

// what is set for all projects (pid null) or for one, as long as an installed CLI still runs it
export function setFor(pid = null) {
  const d = kvGet(keyOf(pid));
  return d?.model && isPickable(d.model) ? { model: d.model, effort: isEffort(d.effort) ? d.effort : null } : null;
}
// the default a task in this project gets (null: none is set). from: where it comes from.
// CODETYCOON_OPTIMIZE_MODEL pins the model of a test server's tasks, so it wins.
export function defaultFor(pid = null) {
  if (process.env.CODETYCOON_OPTIMIZE_MODEL) return null;
  const own = pid ? setFor(pid) : null;
  if (own) return { ...own, from: 'project' };
  const all = setFor();
  return all && { ...all, from: 'all' };
}
// the same for the jobs that only run on the app's main CLI (Optimize, briefs)
export function mainDefault(pid) {
  const d = defaultFor(pid);
  return d && providerOf(d.model) === provider() ? d : null;
}
// model null: no default any more (for a project: back to the one for all)
export function setDefault(pid, { model = null, effort = null } = {}) {
  if (model && !isPickable(model)) return { error: 'that model is not available here' };
  if (effort && !isEffort(effort)) return { error: 'unknown effort level' };
  kvSet(keyOf(pid), model ? { model, effort: effort || null } : null);
  for (const l of listeners) l({ type: 'model-default', pid: pid || null });
  return { ok: true };
}
