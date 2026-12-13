// A scripted stand-in for runAgent() (server/llm.mjs): no CLI, no model, no cost.
// Install it with installFakeAgent() before importing any module that imports llm.mjs.
//
// Each test task carries a token in its text ("[t1] fix the thing"). Replies are queued per token:
//   agent.route('[t1]', { tasks: [...] })         the router's answer (want 'route'), or o => answer
//   agent.steps('[t1]', [{ title }, ...])        the planner's answer (want 'small'); default: no steps
//   agent.task('[t1]', reply, reply, ...)        one per task run (tools 'task'), in order
// A reply: { status, summary, asks, plan, step, answer } -> a reply text ending in that JSON report,
// or { text } as is, plus optional { denials, write: { file: text }, run: o => {} }.
// A resumed run (o.resume) belongs to the token whose session id it resumes.
import fs from 'node:fs';
import path from 'node:path';
import { mock } from 'node:test';

const queues = { route: new Map(), steps: new Map(), task: new Map() };
const sidToken = new Map();
export const calls = [];
let n = 0;

const tokenOf = o => (o.resume && sidToken.get(o.resume)) || /\[t[\w-]+\]/.exec(o.prompt)?.[0] || null;

export const agent = {
  route(token, answer) { queues.route.set(token, answer); },
  steps(token, steps) { queues.steps.set(token, steps); },
  task(token, ...replies) { const q = queues.task.get(token) || []; q.push(...replies); queues.task.set(token, q); },
  pending(token) { return (queues.task.get(token) || []).length; },
  runs(token) { return calls.filter(c => c.tools === 'task' && c.token === token); },
};

export const report = r => `Working on it.\n\n${JSON.stringify({ status: 'done', summary: 'Did it.', tldr: 'Did it.', ...r })}`;

async function fakeRun(o) {
  const token = tokenOf(o);
  calls.push({ ...o, token });
  await new Promise(r => setTimeout(r, 5)); // replies come back later, as from a real process
  if (o.want === 'route') {
    let a = queues.route.get(token);
    if (!a) throw new Error('no route scripted for ' + token);
    if (typeof a === 'function') a = a(o);
    return { res: a, text: JSON.stringify(a), cost: 0.001, sid: null, model: 'fake' };
  }
  if (o.tools !== 'task') {
    // the planner; anything else small (ship recipe detection) gets nothing useful
    const steps = /plan of steps/.test(o.prompt) ? queues.steps.get(token) || [] : null;
    return { res: steps ? { steps } : null, text: '', cost: 0.001, sid: null, model: 'fake' };
  }
  const q = queues.task.get(token) || [];
  const r = q.shift();
  if (!r) throw new Error('no task reply scripted for ' + token + ' (run ' + agent.runs(token).length + ')');
  const sid = o.resume || `sid-${token.replace(/\W/g, '')}-${++n}`;
  sidToken.set(sid, token);
  for (const [f, text] of Object.entries(r.write || {})) {
    const abs = path.join(o.cwd, f);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
  await r.run?.(o);
  if (r.throw) throw new Error(r.throw);
  const { write, run, denials, text, ...rep } = r;
  return { res: null, text: text ?? report(rep), cost: 0.01, sid, model: 'fake', denials: denials || [] };
}

export async function installFakeAgent() {
  const url = new URL('../server/llm.mjs', import.meta.url).href;
  const real = await import(url);
  mock.module(url, {
    namedExports: { ...real, runAgent: fakeRun, provider: () => 'claude', codexBlocked: () => null },
  });
}
