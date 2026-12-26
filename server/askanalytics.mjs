// What a task from the Analytics page gets to read (board.mjs, t.analytics): the same numbers the
// page charts (trends.mjs, plus per-project spend and the plan's week), in its first prompt and in
// a file in its folder that is written again before every run, so a follow-up sees today's numbers.
import { db, DB_FILE } from './db.mjs';
import { trends } from './trends.mjs';
import { planUsage } from './planshare.mjs';

const DAY = 864e5;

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

// The part of the task's prompt about the analytics. unit: how the page shows amounts ('plan' =
// share of the plan's week, 'api' = dollars); file: where the same data is on disk
export function analyticsNote(data, { unit = 'plan', file = 'analytics.json' } = {}) {
  const plan = unit !== 'api' && data.plan?.percentOfWeekPerDollar;
  return `The user wrote this on the Analytics page of Code Tycoon, a local app that tracks their coding-agent sessions (Claude Code, Codex, Gemini CLI, OpenCode, Antigravity CLI) across their projects. It is about that page's numbers: usage, spend, plan limits, sessions, projects, models, tokens, cache, tools, when they work. The page's data is below as JSON, and in ${file}, which is written again before each of your turns.
- A question: answer it in the report's "answer", from these numbers. Most questions need nothing more: answer at once, without looking around. Never invent figures. When the data is not detailed enough (one day by project, one session's prompts), read more from the app's SQLite database ${DB_FILE}: open it read-only (node:sqlite, \`new DatabaseSync(file, { readOnly: true })\`; tables usage, sessions, tasks, projects; ts in milliseconds) and never write to it.
- "cost" values are API-equivalent US dollars (what the same calls would cost on the API), not money paid.${plan ? ` The user reads amounts as a share of their plan's weekly limit: one dollar is about ${data.plan.percentOfWeekPerDollar}% of the week, so give amounts as a percent of the week (dollars only if asked).` : ''}
- Be short and plain: a direct answer first, then at most a few short lines, a short list or a small table. Answer in the language of the question.
- Work the user asks for (a report file, a fix for a habit that wastes usage, a change in a project's settings or CLAUDE.md): do it. You run in a scratch folder, so put new files there unless the task says where. Change a project's files only when the task asks for a change there, only what it asks, and name every file you changed; a question changes nothing.

Data:
${JSON.stringify(data)}`;
}
