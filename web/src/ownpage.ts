// A session of the user's own, said in the words of a task's page (pure: tested in test/ownpage.test.mjs;
// drawn by chat.ts). A session has no board state: how it stands is read from its conversation, its
// last finished turn (replies.mjs) and what the server says is open.
import type { Conversation, ConvMsg, Reply } from './api';
import type { AnswerBar } from './answer';
import { needsAnswer, replyBar } from './phonelist';

export const atWork = (state: string | null | undefined) => state === 'working' || state === 'needs-you';
// commands its last follow-up was not allowed to run
export const asksOf = (r: Pick<Reply, 'follow'> | null) => r?.follow && r.follow.state !== 'running' ? r.follow.asks || [] : [];
// when the turn under way began
export function sinceOf(msgs: ConvMsg[] | undefined): number | null {
  for (let i = (msgs?.length || 0) - 1; i >= 0; i--) if (msgs![i].k === 'user' || msgs![i].k === 'handoff') return msgs![i].ts;
  return null;
}
// the last line of its conversation: how it ended, and where its work is
export function endOfOwn(d: Pick<Conversation, 'messages'>, r: Pick<Reply, 'merge' | 'follow'> | null, said = ''): { dot: string; text: string } | null {
  if (!d.messages.length) return null;
  if (r?.follow?.error) return { dot: 'bad', text: 'Failed · ' + r.follow.error };
  const last = d.messages.at(-1)!;
  if (last.k === 'tool' || last.k === 'user' || last.k === 'handoff' || last.k === 'think') return { dot: 'warn', text: 'Stopped · Its last turn did not finish' };
  const line = said || (r && r.merge.kind !== 'none' ? replyBar(r.merge).line : '');
  return { dot: 'ok', text: ['Finished', line].filter(Boolean).join(' · ') };
}
// what the box says and what its button does. to: where a send would go (nextmode.ts)
export function ownBox(o: { busy: boolean; to: 'continue' | 'fresh' | null; ans: AnswerBar | null; line: { stop: boolean } }): { send: string; hint: string } {
  if (o.ans) return { send: o.ans.sendText || o.ans.send, hint: o.ans.hint };
  const send = o.to === 'fresh' ? 'Send to a new session' : o.busy ? 'Send' : 'Send follow-up';
  return { send, hint: o.busy && o.line.stop ? 'Your next message: it can be sent when this run is done' : 'Ask for a change or the next step' };
}
// it stands under Needs you (sidelist.ts) until it is answered or marked done
export const ownNeeds = (r: Pick<Reply, 'text' | 'follow'>) => !!r.follow?.error || !!r.follow?.asks?.length || needsAnswer(r.text);
