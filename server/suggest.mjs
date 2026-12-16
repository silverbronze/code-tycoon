// A suggested next step for a follow-up box: one small-model call reads what the user asked
// and the session's last reply, and proposes the follow-up the user would most likely send.
// The UI shows it in the empty box as grey words (a placeholder, never its text): Tab or the
// button under them takes it. One call per finished turn: cached on the turn's stamp, shared by concurrent asks.
import { SUMMARIZER_CWD } from './paths.mjs';
import { runAgent } from './llm.mjs';

const cache = new Map(); // key -> { stamp, text }
const inflight = new Map(); // key + stamp -> Promise

const clip = (s, n, tail = false) => { s = String(s || '').trim(); return s.length <= n ? s : tail ? '…' + s.slice(-n) : s.slice(0, n) + '…'; };

// question: the session stopped to ask the developer something (a board task's ask); the
// suggestion is then the developer's most likely answer to it
export function promptFor({ project, prompt, text, question }) {
  if (question) return `A developer asked a coding agent (Claude Code) to do something in the project ${project || 'unknown'}. The agent stopped and is waiting for the developer's answer before it goes on. Suggest the answer the developer would most likely give.

What the developer asked:
"""${clip(prompt, 3000)}"""

What the agent said:
"""${clip(text, 8000, true)}"""

The agent's question (${question.kind}): ${clip(question.question, 1500)}${question.why ? `\nWhy it asks: ${clip(question.why, 800)}` : ''}${question.options?.length ? `\nOptions it offered: ${question.options.map(o => `"${clip(o, 200)}"`).join(', ')}` : ''}

Rules:
- Write it as the developer would type it: a direct answer to the agent, in the same language the developer wrote in.
- If it offered options or recommended one, pick the best one (usually its recommendation) and say why in a few words only if that helps the agent.
- If it asks for a fact only the developer knows, give the most likely answer from what you read, and keep it short so the developer can correct it.
- If it asks for approval, approve what it proposed unless the reply shows a real risk.
- One sentence, at most 30 words. Concrete: name the option, file or value. No greetings, no "please", no quotes around it.

Reply with JSON only: {"next": "..."}`;
  return `A developer asked a coding agent (Claude Code) to do something in the project ${project || 'unknown'}. The agent has finished its turn. Suggest the one follow-up message the developer would most likely send next to the same session.

What the developer asked:
"""${clip(prompt, 3000)}"""

The agent's final reply:
"""${clip(text, 8000, true)}"""

Rules:
- Write it as the developer would type it: a direct instruction or answer to the agent, in the same language the developer wrote in.
- If the reply asks the developer a question or offers options, answer it, picking what the reply recommends.
- If the reply lists open problems, unverified parts or next steps, ask for the most useful one.
- If the work looks complete, ask for the natural next step (verify it, commit it, ship it, or the obvious follow-on work).
- One sentence, at most 30 words. Concrete: name the file, feature or option. No greetings, no "please", no quotes around it.

Reply with JSON only: {"next": "..."}`;
}

// ctx: { key, stamp, project, prompt, text } -> { text } | { error }
export async function suggestNext(ctx) {
  if (!ctx?.text) return { error: 'no reply to read yet' };
  const hit = cache.get(ctx.key);
  if (hit && hit.stamp === ctx.stamp) return { text: hit.text };
  const id = ctx.key + '@' + ctx.stamp;
  let p = inflight.get(id);
  if (!p) {
    p = runAgent({ want: 'small', tools: 'none', cwd: SUMMARIZER_CWD, prompt: promptFor(ctx), timeoutMs: 60e3 })
      .then(({ res, text }) => {
        const next = String(res?.next || '').replace(/\s+/g, ' ').trim().replace(/^["“]|["”]$/g, '').slice(0, 400);
        if (!next) throw new Error('no suggestion in the reply' + (text ? '' : ' (empty)'));
        cache.set(ctx.key, { stamp: ctx.stamp, text: next });
        if (cache.size > 300) cache.delete(cache.keys().next().value);
        return next;
      })
      .finally(() => inflight.delete(id));
    inflight.set(id, p);
  }
  try { return { text: await p }; } catch (e) { return { error: e.message }; }
}
