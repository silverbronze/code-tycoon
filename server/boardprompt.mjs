// What the task board wrote around your words, taken off again for the conversation view:
// your task, your answers and follow-ups show as you typed them, the board's own turns as a
// one-line note, and the JSON report at the end of a reply is left out (the board shows it).
// The wordings are board.mjs's (firstPrompt, stepPrompt, followUp, cutShortPrompt, a failed ship).
const OPEN = "You are working on a task from the user's task board.";
// a task that moved to another machine of the user's (spare.mjs): one paragraph before the turn's own prompt
export const MOVED = 'The computer you were working on,';
// a task that worked in the main folder and got a worktree once the project had its first commit (board.mjs)
export const OWN_FOLDER = 'This task now has a folder of its own,';
// a task another person handed over (pass.mjs)
export const HANDED = 'This work was handed over to the user by';
export const GOES_ON = 'This task goes on from an earlier session:';
// where the board's instructions start: today's, and those of sessions from before 2026-12-17
const RULES = ['Answer as you would in any session with the user:', 'Do as much of the task as you can on your own,'];
const AFTER_TASK = [
  GOES_ON,
  'The user wrote this on the Analytics page of Code Tycoon,',
  "This is a question about the user's projects as a whole,",
  'The user asked for this same change in ',
  'This task is one part of a longer message; the other parts',
  'This task builds on another task, done first in the project ',
];
const OWN = ['A follow-up from the user', 'Anything else?']; // asks that only carry a note of yours
const STEP = /^(?:Now do step (\d+)|Now finish step (\d+)|Step (\d+) was cut short.*?Finish it): (.+)$/m;

function stepNote(s) {
  const m = STEP.exec(s);
  return m && !/^(Follow-up|Fix|Ship again)\b/.test(m[4]) ? `Step ${m[1] || m[2] || m[3]}: ${m[4].trim()}` : null;
}

// "- You asked (kind): …\n  The user answered: …" and the board's own notes, back into what was said
function answered(block) {
  const said = [], notes = [];
  for (const part of block.split(/^(?=- (?:You asked \(|From the board: |Command `|Tool \S+: (?:denied|allowed)))/m)) {
    const q = /^- You asked \([^)]*\): ([\s\S]*?)\n {2}The user answered(?: \([^\n]*?\))?: ([\s\S]*)$/.exec(part);
    if (q) { said.push(OWN.includes(q[1].trim()) ? q[2].trim() : `${q[1].trim()}\n→ ${q[2].trim()}`); continue; }
    const ship = /^- From the board: Shipping your work (?:had )?failed at the (.+?) step\b/.exec(part);
    if (ship) notes.push(`Shipping failed at the ${ship[1]} step, sent back to fix`);
    else if (/^- From the board: /.test(part)) notes.push('A note from the board');
    else if (part.trim()) notes.push(part.replace(/^- /, '').replace(/: (denied|allowed)\.[\s\S]*$/, ': $1').trim());
  }
  return { said: said.join('\n\n') || null, notes };
}

// the earlier session a task goes on from, and its brief
function handedOver(s) {
  const i = s.lastIndexOf('\n\n' + GOES_ON);
  const m = i >= 0 && / "([^"\n]*)" \(([^)\n]*)\)[\s\S]*?<brief>\n([\s\S]*)\n<\/brief>/.exec(s.slice(i));
  return m ? { from: m[2], title: m[1], brief: m[3].trim() } : null;
}

// null: not a board prompt. Else { text: your words or null, notes: [one-liners], from: the session it goes on from }
export function boardTurn(text) {
  const s = String(text || '');
  if (s.startsWith(MOVED)) {
    const rest = boardTurn(s.slice(s.indexOf('\n\n') + 2));
    return rest && { ...rest, notes: ['Went on on another computer', ...rest.notes.filter(n => n !== 'Picked up where it was cut short')] };
  }
  if (s.startsWith(HANDED)) {
    const rest = boardTurn(s.slice(s.indexOf('\n\n') + 2));
    return rest && { ...rest, notes: ['Goes on here, with a new owner', ...rest.notes] };
  }
  if (s.startsWith(OWN_FOLDER)) {
    const rest = boardTurn(s.slice(s.indexOf('\n\n') + 2));
    return rest && { ...rest, notes: ['Now works in a folder of its own', ...rest.notes] };
  }
  if (s.startsWith(OPEN)) {
    const i = s.indexOf('\n\nTask:\n');
    if (i < 0) return null;
    let task = s.slice(i + 8);
    // the last one: the task's own words may quote the board's
    const end = Math.max(...RULES.map(r => task.lastIndexOf('\n\n' + r)));
    if (end >= 0) task = task.slice(0, end);
    const from = handedOver(task);
    for (const m of AFTER_TASK) { const k = task.indexOf('\n\n' + m); if (k >= 0) task = task.slice(0, k); }
    const note = stepNote(s.slice(i + 8 + Math.max(end, 0)));
    return { text: task.trim() || null, notes: note ? [note] : [], ...(from ? { from } : null) };
  }
  const note = stepNote(s);
  if (s.startsWith('The user answered what you left for them:\n')) {
    const body = s.slice(s.indexOf('\n') + 1);
    const cut = [body.lastIndexOf('\n\nThe plan so far:\n'), body.lastIndexOf('\n\nCarry on with the task from where you stopped.')].filter(k => k >= 0);
    if (!cut.length) return null;
    const a = answered(body.slice(0, Math.max(...cut)));
    return { text: a.said, notes: [...a.notes, ...(note ? [note] : [])] };
  }
  if (s.startsWith('The plan so far:\n') && note) return { text: null, notes: [note] };
  if (/^You were cut short[\s\S]*\n\nCarry on with the task from where you stopped\./.test(s)) return { text: null, notes: ['Picked up where it was cut short'] };
  if (s.startsWith('Your last turn ended without the JSON report')) return { text: null, notes: ['Resumed to finish the task'] };
  return null;
}

// A reply without the JSON report it ends with. An answer written into the report (sessions from before
// 2026-12-17) is put back under the words before it, unless those are longer: then they say it already.
export function withoutReport(text) {
  const s = String(text || '');
  // its fields come in any order (a step's starts with "step"): the object that closes the text, if it has a status
  for (let i = s.lastIndexOf('{', s.lastIndexOf('"status"')); i >= 0; i = i ? s.lastIndexOf('{', i - 1) : -1) {
    if (!/^\{\s*"/.test(s.slice(i, i + 40))) continue;
    let r; try { r = JSON.parse(s.slice(i).replace(/\s*```\s*$/, '')); } catch { continue; }
    if (!['done', 'needs-you', 'failed'].includes(r?.status)) return s;
    const said = s.slice(0, i).replace(/\s*```(?:json)?\s*$/, '').trim(), ans = typeof r.answer === 'string' ? r.answer.trim() : '';
    if (!said) return ans || String(r.summary || r.tldr || '').trim();
    return ans.length > said.length && !ans.startsWith(said) ? said + '\n\n' + ans : ans.length > said.length ? ans : said;
  }
  return s;
}
