// Answering Claude from the page's own message box (pure: tested in test/answer.test.mjs). A task's
// page (board.ts) and a session's page (chat.ts) have one box, at the foot; a question above it is
// answered there, never in a box of its own. Two things are decided here: which question the box
// answers, and what the box says while it does.
import type { BoardAsk, PermRequest } from './api';

// bare: the button also sends with an empty box
export type AnswerBar = { send: string; sendText?: string; hint: string; bare?: boolean };

// keys: what waits for an answer, in the order shown. want: what the user picked, or what the words
// in the box were written for ('task': no question at all). Words written before a question came
// up never become its answer by themselves: a half-typed message would refuse a command.
export function aimOf(keys: string[], want: string | null, words: boolean): string | null {
  if (want && keys.includes(want)) return want;
  return want === 'task' || words ? null : keys[0] ?? null;
}
// want, after the user typed: the words are for what the box answered as they were written
export const wantAfter = (aim: string | null, want: string | null, words: boolean) => words ? aim ?? 'task' : want === 'task' ? null : want;

const OWN = 'Pick an answer above, or write your own';
// many: the same question from that many projects, answered together. held: one of several
// questions, picked first and sent together (askpick.ts): the box only sets its answer
export function askBar(a: Pick<BoardAsk, 'kind' | 'options'>, many = 0, held = false): AnswerBar {
  const use = held ? 'Use as answer' : '';
  if (a.kind === 'permission') return { send: held ? 'Deny with this' : 'Deny and send', hint: 'Allow or deny above, or say what to do instead' };
  if (a.kind === 'secret') return { send: 'Done', sendText: use || 'Send answer', hint: 'Never paste the secret here. Put it where asked, then press Done', bare: true };
  if (a.kind === 'action') return { send: 'Done', sendText: use || 'Send answer', hint: 'Press Done once you did it, or write how it went', bare: true };
  return { send: use || (many > 1 ? `Send to all ${many}` : 'Send answer'), hint: a.options.length ? OWN : 'Your answer' };
}
// what goes to the server: words on a blocked command are a no with a reason (board.mjs answers())
export const askValue = (kind: BoardAsk['kind'], text: string) => kind === 'permission' ? 'Deny: ' + text : text || 'Done';

// a live request (permcard.ts). asking: which of its several questions the box answers
export function permBar(p: Pick<PermRequest, 'kind'>, asking = ''): AnswerBar {
  if (p.kind === 'question') return { send: 'Send answer', hint: asking ? 'Your answer to: ' + asking : OWN };
  if (p.kind === 'plan') return { send: 'Keep planning', hint: 'Accept the plan above, or say what to change' };
  return { send: 'Say no and send', hint: 'Answer above, or tell Claude what to do instead' };
}
