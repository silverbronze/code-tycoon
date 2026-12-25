// What the model pickers show: the task box's, a project card's on the Analytics page, Settings'.
import { db } from './db.mjs';
import { modelGroups, isPickable, providerOf, effectiveModel, effortFor, refreshCatalogs, onClaude } from './llm.mjs';
import { latestModel } from './optimize.mjs';
import { defaultFor, setFor } from './modeldefaults.mjs';

// The models and effort levels a task can be started on, grouped by maker (groups), one group per
// installed CLI and each as that CLI's own picker lists them (models.mjs). project: what a task in
// `pid` runs on when none is picked: the default set for it or for all projects (modeldefaults.mjs), else
// its latest session's model. defaults: what is set, for all and for this project.
// sid: one session of the user's own: what it runs on, and only what can go on with it (Claude Code)
export function taskModels(pid = null, sid = null) {
  refreshCatalogs();
  if (sid) {
    const all = taskModels(pid), groups = all.groups.filter(g => onClaude(g.id)), m = db.prepare('SELECT model FROM sessions WHERE id=?').get(sid)?.model;
    return { ...all, groups, models: all.models.filter(x => onClaude(x.prov || all.groups[0]?.id)), project: { ...effectiveModel(m && isPickable(m) ? m : latestModel(pid)), session: true } };
  }
  return { ...modelGroups(db.prepare('SELECT model FROM sessions WHERE model IS NOT NULL GROUP BY model ORDER BY MAX(last_ts) DESC LIMIT 20').all().map(r => r.model)),
    project: defaultShown(pid) || (pid ? effectiveModel(latestModel(pid)) : null),
    defaults: { all: setFor(), own: pid ? setFor(pid) : null } };
}
// the default as the picker shows it: set = where it comes from, effort = the level it runs at
export function defaultShown(pid) {
  const d = defaultFor(pid);
  if (!d) return null;
  const prov = providerOf(d.model), m = effectiveModel(d.model, prov);
  return { ...m, effort: effortFor(d.effort, m.id, prov) || m.effort, set: d.from };
}
