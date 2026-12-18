// Which model and effort level a task runs on: what a choice means and how it reads. No DOM here
// (modelpick.ts draws it). The lists come from each CLI's own picker (server/models.mjs).
export interface EffortLevel { id: string; desc: string }
// prov: the CLI that runs it; effort: its level when none is picked (null: not known); more: older models
export interface ModelOption { id: string; label: string; prov?: string; desc?: string | null; efforts?: EffortLevel[]; effort?: string | null; more?: boolean }
// what a task runs on with no model picked: the project's latest session's model
export interface ProjectModel { id: string | null; label: string; prov?: string; efforts?: EffortLevel[]; effort?: string | null; mostly?: boolean;
  session?: boolean } // what one session of the user's own runs on (chat.ts)
// note: what the picker says under a group with nothing to pick (Ollama without a model)
export interface ModelGroup { id: string; label: string; cli: string; note?: string }
// offer: makers that can still be connected from the picker (OpenRouter, with a key)
export interface ModelData { models: ModelOption[]; groups: ModelGroup[]; project: ProjectModel | null; offer?: string[] }
// null model: the project's own; null effort: the CLI's setting for that model
export interface ModelChoice { model: string | null; effort: string | null }

const ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
// what the foot of the picker says for a model with no levels to pick
export function noEffortNote(prov: string | null, label: string) {
  if (prov === 'gemini') return 'Gemini CLI has no effort setting.';
  if (prov === 'ollama') return `${label || 'This model'} runs on Ollama through Claude Code, at its own level.`;
  return `${label || 'This model'} has no effort setting.`;
}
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
// The bar of the picker: the model's levels, weakest first, and how many of its steps are filled
// (0: the level it will run at is not known).
export function effortBar(d: ModelData, c: ModelChoice): { levels: EffortLevel[]; n: number; def: number } {
  const { efforts, effort } = choiceModel(d, c);
  const levels = [...efforts].sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id)), at = runsAt(d, c);
  return { levels, n: levels.findIndex(e => e.id === at) + 1, def: levels.findIndex(e => e.id === effort) + 1 };
}
// the step under a pointer at x (0..1 along the bar), and the one a key moves to; null: not a key of the bar
export const stepAt = (x: number, steps: number) => Math.max(1, Math.min(steps, Math.ceil(x * steps)));
export function stepKey(key: string, n: number, steps: number): number | null {
  if (key === 'ArrowRight' || key === 'ArrowUp') return Math.min(steps, n + 1);
  if (key === 'ArrowLeft' || key === 'ArrowDown') return Math.max(1, n - 1);
  return key === 'Home' ? 1 : key === 'End' ? steps : null;
}
export const projectLabel = (p: ProjectModel | null) => (p?.session ? 'Session’s model' : 'Project’s model') + (p?.label ? ` (${p.mostly ? 'mostly ' : ''}${p.label})` : '');
// the model alone, as the button shows it (the level is drawn as a small bar beside it)
export const choiceName = (d: ModelData, c: ModelChoice) => c.model ? choiceModel(d, c).label : projectLabel(d.project);
// the button's words (the user, 2026-12-18): "Model: <name>", the project's own when nothing is picked
export const buttonName = (d: ModelData, c: ModelChoice) => 'Model: ' + (c.model ? choiceModel(d, c).label : d.project?.label || 'default');
export function choiceLabel(d: ModelData, c: ModelChoice) {
  const at = runsAt(d, c);
  return choiceName(d, c) + (at ? ' · ' + effortLabel(at) : '');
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
