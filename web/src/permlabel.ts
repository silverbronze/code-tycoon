// The wording of Claude Code's own "Yes, and don't ask again" button (VS Code), for the
// suggestions it sends with a request, and the places an answer can be saved to.
export type PermSuggestion =
  | { type: 'addRules'; rules: { toolName: string; ruleContent?: string }[]; destination?: string }
  | { type: 'addDirectories'; directories: string[]; destination?: string }
  | { type: 'setMode'; mode: string; destination?: string };
export const DEST: [string, string, string][] = [
  ['localSettings', 'this project (just you)', 'Saves to .claude/settings.local.json (gitignored)'],
  ['userSettings', 'all projects', 'Saves to ~/.claude/settings.json'],
  ['projectSettings', 'this project (shared)', 'Saves to .claude/settings.json (shared with team)'],
  ['session', 'this session', 'Only for this session (not saved)'],
];
// `place`: the saved-to place goes between `before` and `after`
export function alwaysLabel(s: PermSuggestion[]): { before: string; place: boolean; after: string } {
  const rules = s.flatMap(x => x.type === 'addRules' ? x.rules.map(r => r.ruleContent?.replace(/:\*$/, '') || r.toolName) : []);
  const dirs = s.flatMap(x => x.type === 'addDirectories' ? x.directories : []);
  const edits = s.some(x => x.type === 'setMode' && x.mode === 'acceptEdits');
  const dir = dirs.length === 1 ? dirs[0] : `${dirs.length} directories`;
  if (rules.length) return { before: `Yes, allow ${rules.length < 3 ? rules.join(' and ') : `${rules[0]} and ${rules.length - 1} more`} for `, place: true, after: dirs.length ? `, and access to ${dir}` : '' };
  if (dirs.length) return { before: `Yes, allow access to ${dir} for `, place: true, after: edits ? ', and all edits and deletes this session' : '' };
  return { before: edits ? 'Yes, allow all edits and deletes this session' : 'Yes, and don’t ask again', place: false, after: '' };
}
