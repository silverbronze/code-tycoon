// Permission modes of a run, the same five Claude Code's own mode menu offers. Stored ids are
// older than the menu: 'full' = Bypass permissions (the default here), 'ask' = Accept edits.
const CLI = { manual: 'default', ask: 'acceptEdits', plan: 'plan', auto: 'auto', full: 'bypassPermissions' };
export const MODES = Object.keys(CLI);
export const toMode = m => Object.hasOwn(CLI, m) ? m : 'full';
// Claude Code's id (--permission-mode, setPermissionMode); anything unknown asks rather than bypasses
export const cliMode = m => CLI[m] || 'acceptEdits';

export const isEdit = tool => /^(Edit|MultiEdit|Write|NotebookEdit)$/.test(tool);
// tools that are a question to the user by nature: never answered by a mode or a rule
export const isPrompt = tool => tool === 'AskUserQuestion' || tool === 'ExitPlanMode';

// Does the run's mode answer this request without the user? Matters when the mode was changed
// after the process started: the CLI still asks, with the mode it was launched in.
export function modeAllows(mode, tool) {
  if (tool === 'AskUserQuestion') return false;
  return mode === 'full' || (mode === 'ask' && isEdit(tool));
}
