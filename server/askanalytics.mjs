// The Analytics page's question box (POST /api/analytics/ask): a question about usage, sessions,
// models, tokens or tools is answered by one tool-less model call over a digest of the same
// numbers the page charts (trends.mjs, plus per-project spend and the plan's week). It only
// answers about the analytics: a request to do work ("fix the login", "start a task") is turned
// down, since work goes through the task box on the home page.
import { db } from './db.mjs';
import { trends } from './trends.mjs';
import { planUsage } from './planshare.mjs';
import { SUMMARIZER_CWD } from './paths.mjs';
import { runAgent } from './llm.mjs';

const DAY = 864e5;
export const MAX_Q = 1000;

const r2 = n => (typeof n === 'number' && isFinite(n) ? Math.round(n * 100) / 100 : n);

const byProject = db.prepare(`SELECT u.project_id pid, p.name, SUM(COALESCE(u.cost,0)) cost, COUNT(*) calls,
  COUNT(DISTINCT u.session_id) sessions FROM usage u LEFT JOIN projects p ON p.id = u.project_id
  WHERE u.ts >= $from GROUP BY u.project_id ORDER BY cost DESC LIMIT 25`);

// What the model reads: compact, no session ids or file paths beyond project names.
// plan: planshare.mjs's answer (a test passes its own)
export function digest({ days = 30, now = Date.now(), plan = planUsage() } = {}) {
  const t = trends({ days, now });
  const proj = from => byProject.all({ $from: from }).map(r => ({ project: r.name || r.pid || 'other folders', cost: r2(r.cost), calls: r.calls, sessions: r.sessions }));
  return {
    today: new Date(now).toISOString().slice(0, 10),
    window: `${t.days} days from ${new Date(t.from).toISOString().slice(0, 10)}`,
    total: { ...t.total, cost: r2(t.total.cost) },
    daily: t.daily.map(d => ({ day: d.day, cost: r2(d.cost), calls: d.calls, prompts: d.prompts, sessions: d.sessions, outTokens: d.tout })),
    models: t.models.map(m => ({ model: m.model, cost: r2(m.cost), calls: m.calls, outTokens: m.tout })),
    tokens: { input: t.tokens.tin, output: t.tokens.tout, cacheRead: t.tokens.tcr, cacheWrite: t.tokens.tcw, cacheHit: r2(t.tokens.cacheHit) },
    tools: t.tools.map(x => ({ tool: x.tool, calls: x.n, failed: x.fail })),
    toolCalls: t.toolCalls, toolFails: t.toolFails,
    promptsByHour: t.hours, promptsByWeekday_MonFirst: t.weekdays,
    sessions: t.sessions && {
      count: t.sessions.n, medianActiveMins: r2(t.sessions.medianMins), p90ActiveMins: r2(t.sessions.p90Mins),
      medianCost: r2(t.sessions.medianCost), p90Cost: r2(t.sessions.p90Cost), medianPrompts: t.sessions.promptsPer,
      lengths: t.sessions.buckets,
      priciest: (t.sessions.priciest || []).map(s => ({ title: s.title, project: s.project, prompts: s.prompts, activeMins: r2(s.mins), cost: r2(s.cost) })),
    },
    projectsLast7Days: proj(now - 7 * DAY),
    projectsLast30Days: proj(now - 30 * DAY),
    plan: plan && plan.mode === 'plan' ? {
      name: plan.plan, weekUsedPercent: r2(plan.percent), weekResets: plan.resets ? new Date(plan.resets).toISOString() : null,
      percentOfWeekPerDollar: r2(plan.perDollar), sessionLimitPercent: r2(plan.session?.percent ?? null),
    } : null,
  };
}

// mode: how the page shows amounts ('plan' = share of the plan's week, 'api' = dollars)
export function promptFor(q, data, mode = 'plan') {
  const plan = mode === 'plan' && data.plan?.percentOfWeekPerDollar;
  return `You answer questions on the Analytics page of Code Tycoon, a local app that tracks a developer's coding-agent sessions (Claude Code, Codex, Gemini CLI) across their projects. Below is the page's data as JSON. Answer the developer's question from it.

Rules:
- Only answer questions about this data: usage, spend, plan limits, sessions, projects, models, tokens, cache, tools, when they work, and what the numbers suggest.
- You cannot do anything: no code changes, no tasks, no sessions, no settings. If the question asks you to do work or is not about this data, say in one sentence that this box only answers questions about the analytics, and that work goes in the task box on the home page. Do not attempt it.
- Use only numbers that are in the data or follow from it; if the data cannot answer, say what is missing. Never invent figures.
- "cost" values are API-equivalent US dollars (what the same calls would cost on the API), not money paid.${plan ? ` The developer reads amounts as a share of their plan's weekly limit: one dollar is about ${data.plan.percentOfWeekPerDollar}% of the week, so give amounts as a percent of the week (dollars only if asked).` : ''}
- Be short and plain: a direct answer first, then at most a few short lines or a short list. No headings, no tables, no markdown bold. Answer in the language of the question.

Data:
${JSON.stringify(data)}

Question:
"""${q}"""

Reply with JSON only: {"answer": "..."}`;
}

// -> { answer } | { error }
export async function askAnalytics({ q, mode, days } = {}, { run = runAgent, now = Date.now(), plan } = {}) {
  q = String(q || '').trim();
  if (!q) return { error: 'ask a question' };
  if (q.length > MAX_Q) return { error: `keep the question under ${MAX_Q} characters` };
  let data;
  try { data = digest({ days: Number(days) || 30, now, plan }); } catch (e) { return { error: 'could not read the analytics: ' + e.message }; }
  try {
    const { res, text } = await run({ want: 'map', tools: 'none', cwd: SUMMARIZER_CWD, prompt: promptFor(q, data, mode === 'api' ? 'api' : 'plan'), timeoutMs: 120e3 });
    const answer = String(res?.answer ?? text ?? '').trim();
    if (!answer) return { error: 'no answer came back' };
    return { answer: answer.slice(0, 6000) };
  } catch (e) { return { error: e.message }; }
}
