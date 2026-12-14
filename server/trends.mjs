// Analytics over a window of days (/api/trends?days=): what the Analytics page charts beyond
// the live numbers. Usage per day and per model, the token mix and cache reuse, tool use and
// how often each tool failed, and what sessions are like (length, cost, the hours you work).
// Everything comes from tables the indexer already fills; only tracked projects are indexed.
import { db } from './db.mjs';

const DAY = 864e5;
const IDLE = 15 * 60e3;

// minutes of work in a list of call times: gaps longer than IDLE are breaks
export function activeMins(ts) {
  if (!ts || ts.length < 2) return 0;
  const a = [...ts].sort((x, y) => x - y);
  let ms = 0;
  for (let i = 1; i < a.length; i++) { const g = a[i] - a[i - 1]; if (g <= IDLE) ms += g; }
  return ms / 60e3;
}

const q = {
  usage: db.prepare(`SELECT ts, model, session_id s, project_id p, COALESCE(tin,0) tin, COALESCE(tout,0) tout,
    COALESCE(tcr,0) tcr, COALESCE(tcw,0) tcw, COALESCE(cost,0) cost FROM usage WHERE ts >= $from`),
  tasks: db.prepare('SELECT ts, session_id s FROM tasks WHERE ts >= $from'),
  tools: db.prepare(`SELECT tool, kind, COUNT(*) n, SUM(CASE WHEN ok=0 THEN 1 ELSE 0 END) f FROM events
    WHERE ts >= $from AND tool IS NOT NULL AND kind != 'touch' AND inferred = 0 GROUP BY tool, kind`),
  sessions: db.prepare(`SELECT s.id, s.title, s.project_id p, p.name project, s.first_ts t0, s.last_ts t1, s.prompts
    FROM sessions s LEFT JOIN projects p ON p.id = s.project_id WHERE s.last_ts >= $from AND s.first_ts IS NOT NULL`),
};

// local midnight of the day ts falls in, as YYYY-MM-DD
export function dayKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function median(xs) {
  if (!xs.length) return null;
  const a = [...xs].sort((x, y) => x - y), m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}
export function quantile(xs, p) {
  if (!xs.length) return null;
  const a = [...xs].sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.floor(p * a.length))];
}

// mcp__server__tool → "server · tool"; the built-ins stay as they are
export function toolName(t) {
  const m = /^mcp__(.+?)__(.+)$/.exec(t || '');
  return m ? `${m[1].replace(/^claude_ai_/, '').replace(/^plugin_[^_]+_/, '')} · ${m[2]}` : t;
}

export function trends({ days = 30, now = Date.now() } = {}) {
  days = Math.min(90, Math.max(7, Math.round(days) || 30));
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const from = start.getTime() - (days - 1) * DAY;

  // ---- days: one row per local day, oldest first, empty days included
  const byDay = new Map();
  for (let i = 0; i < days; i++) {
    const k = dayKey(from + i * DAY + DAY / 2); // noon: daylight-saving days still land right
    byDay.set(k, { day: k, cost: 0, calls: 0, tout: 0, prompts: 0, sessions: new Set() });
  }
  const models = new Map(), sessCost = new Map(), sessTs = new Map();
  const tok = { tin: 0, tout: 0, tcr: 0, tcw: 0 };
  for (const u of q.usage.all({ $from: from })) {
    const d = byDay.get(dayKey(u.ts));
    if (d) { d.cost += u.cost; d.calls++; d.tout += u.tout; if (u.s) d.sessions.add(u.s); }
    const name = u.model || 'unknown';
    const m = models.get(name) || { model: name, cost: 0, calls: 0, tout: 0 };
    m.cost += u.cost; m.calls++; m.tout += u.tout; models.set(name, m);
    tok.tin += u.tin; tok.tout += u.tout; tok.tcr += u.tcr; tok.tcw += u.tcw;
    if (u.s) { sessCost.set(u.s, (sessCost.get(u.s) || 0) + u.cost); (sessTs.get(u.s) || sessTs.set(u.s, []).get(u.s)).push(u.ts); }
  }

  // ---- when you work: prompts per hour of the day and per weekday (Mon first)
  const hours = Array(24).fill(0), weekdays = Array(7).fill(0);
  for (const t of q.tasks.all({ $from: from })) {
    const d = byDay.get(dayKey(t.ts)); if (d) d.prompts++;
    const dt = new Date(t.ts);
    hours[dt.getHours()]++; weekdays[(dt.getDay() + 6) % 7]++;
  }

  // ---- tools: calls and failures, by tool
  const tools = new Map();
  for (const r of q.tools.all({ $from: from })) {
    const name = toolName(r.tool);
    const t = tools.get(name) || { tool: name, kind: r.kind, n: 0, fail: 0 };
    t.n += r.n; t.fail += r.f || 0; tools.set(name, t);
  }
  const toolList = [...tools.values()].sort((a, b) => b.n - a.n);

  // ---- sessions: active time (model calls less than IDLE apart; a session left open overnight
  // is not a 14-hour session) and cost
  const sess = q.sessions.all({ $from: from }).map(s => ({
    id: s.id, title: s.title, pid: s.p, project: s.project, prompts: s.prompts || 0,
    mins: activeMins(sessTs.get(s.id)), cost: sessCost.get(s.id) || 0, last: s.t1,
  }));
  const withWork = sess.filter(s => s.prompts > 0 || s.cost > 0);
  const lengths = withWork.map(s => s.mins), costs = withWork.map(s => s.cost);
  const buckets = [['< 10 min', 10], ['10–30 min', 30], ['30 min–1 h', 60], ['1–3 h', 180], ['3 h +', Infinity]]
    .map(([label, max], i, all) => ({ label, n: withWork.filter(s => s.mins < max && s.mins >= (i ? all[i - 1][1] : 0)).length }));

  const cost = [...byDay.values()].reduce((n, d) => n + d.cost, 0);
  const allIn = tok.tin + tok.tcr + tok.tcw;
  return {
    at: now, days, from,
    total: { cost, calls: [...byDay.values()].reduce((n, d) => n + d.calls, 0), prompts: hours.reduce((a, b) => a + b, 0), sessions: withWork.length },
    daily: [...byDay.values()].map(d => ({ day: d.day, cost: d.cost, calls: d.calls, tout: d.tout, prompts: d.prompts, sessions: d.sessions.size })),
    models: [...models.values()].sort((a, b) => b.cost - a.cost),
    tokens: { ...tok, cacheHit: allIn ? tok.tcr / allIn : null },
    tools: toolList.slice(0, 15),
    toolCalls: toolList.reduce((n, t) => n + t.n, 0), toolFails: toolList.reduce((n, t) => n + t.fail, 0),
    hours, weekdays,
    sessions: {
      n: withWork.length, medianMins: median(lengths), p90Mins: quantile(lengths, 0.9),
      medianCost: median(costs), p90Cost: quantile(costs, 0.9),
      promptsPer: median(withWork.map(s => s.prompts)), buckets,
      priciest: [...withWork].sort((a, b) => b.cost - a.cost).slice(0, 8),
    },
  };
}
