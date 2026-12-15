// Which model and effort level a task runs on: what a choice means and how it reads. No DOM here
// (modelpick.ts draws it). The lists come from each CLI's own picker (server/models.mjs).
export interface EffortLevel { id: string; desc: string }
// prov: the CLI that runs it; effort: its level when none is picked (null: not known); more: older models
export interface ModelOption { id: string; label: string; prov?: string; desc?: string | null; efforts?: EffortLevel[]; effort?: string | null; more?: boolean }
// what a task runs on with no model picked: the project's latest session's model
export interface ProjectModel { id: string | null; label: string; prov?: string; efforts?: EffortLevel[]; effort?: string | null; mostly?: boolean }
export interface ModelGroup { id: string; label: string; cli: string }
export interface ModelData { models: ModelOption[]; groups: ModelGroup[]; project: ProjectModel | null }
// null model: the project's own; null effort: the CLI's setting for that model
export interface ModelChoice { model: string | null; effort: string | null }

const ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
export const effortLabel = (e: string) => e === 'xhigh' ? 'Extra high' : e[0].toUpperCase() + e.slice(1);

// the levels and the default level of the model a choice runs on
export function choiceModel(d: ModelData, c: ModelChoice): { label: string; efforts: EffortLevel[]; effort: string | null; prov: string | null } {
  const m = c.model ? d.models.find(x => x.id === c.model) || null : d.project;
  return { label: m?.label || c.model || '', efforts: m?.efforts || [], effort: m?.effort || null, prov: m?.prov || null };
}
// the level it really runs at: the picked one, else the nearest weaker one the model takes
// (as clampEffort() on the server), else the default
export function runsAt(d: ModelData, c: ModelChoice): string | null {
  const { efforts, effort } = choiceModel(d, c);
  if (!c.effort || !efforts.length) return effort;
  const ids = efforts.map(e => e.id).sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
  return ids.filter(i => ORDER.indexOf(i) <= ORDER.indexOf(c.effort!)).pop() || ids[0];
}
export const projectLabel = (p: ProjectModel | null) => 'Project’s model' + (p?.label ? ` (${p.mostly ? 'mostly ' : ''}${p.label})` : '');
export function choiceLabel(d: ModelData, c: ModelChoice) {
  const at = runsAt(d, c);
  return (c.model ? choiceModel(d, c).label : projectLabel(d.project)) + (at ? ' · ' + effortLabel(at) : '');
}

// The project is still to be found: the model most tracked projects use stands in for it.
export function usualModel(projects: { tracked: boolean; model?: ProjectModel }[]): ProjectModel | null {
  const count = new Map<string, { n: number; m: ProjectModel }>();
  for (const p of projects) if (p.tracked && p.model) { const x = count.get(p.model.label) || { n: 0, m: p.model }; x.n++; count.set(p.model.label, x); }
  const top = [...count.values()].sort((a, b) => b.n - a.n);
  return top.length ? { ...top[0].m, mostly: top.length > 1, effort: top.length > 1 ? null : top[0].m.effort } : null;
}

// What the new-task boxes remember per browser: the model, and the effort picked for each model
// (Claude Code and Codex keep the level per model too). '' = the project's own model.
export interface Remembered { model: string; efforts: Record<string, string> }
export function parseRemembered(model: string | null, efforts: string | null): Remembered {
  let e: Record<string, string> = {};
  try { const j = JSON.parse(efforts || '{}'); for (const [k, v] of Object.entries(j || {})) if (typeof v === 'string') e[k] = v; } catch { e = {}; }
  return { model: model || '', efforts: e };
}
