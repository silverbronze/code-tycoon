// A project's whole prompt history, whichever subscription, config folder, agent or machine it
// came from: every human prompt the indexer stored (tasks) plus the task board's tasks, newest
// first, searchable (SQLite FTS5 over prompts and titles), filterable by account and agent,
// and exportable as Markdown or CSV.
import { db, kvGet } from './db.mjs';
import { CLAUDE_DIRS } from './paths.mjs';
import { accountAt, configFolders, stampAccounts } from './accounts.mjs';

// The index keeps the task id as an unindexed column, not the rowid: tasks has a text key,
// and VACUUM may renumber the rowids of such a table under an external-content index.
db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS tasks_fts USING fts5(id UNINDEXED, prompt, title, tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER IF NOT EXISTS tasks_fts_ai AFTER INSERT ON tasks BEGIN
  INSERT INTO tasks_fts(id, prompt, title) VALUES (new.id, new.prompt, new.title); END;
CREATE TRIGGER IF NOT EXISTS tasks_fts_ad AFTER DELETE ON tasks BEGIN
  DELETE FROM tasks_fts WHERE id = old.id; END;
CREATE TRIGGER IF NOT EXISTS tasks_fts_au AFTER UPDATE OF prompt, title ON tasks BEGIN
  DELETE FROM tasks_fts WHERE id = old.id;
  INSERT INTO tasks_fts(id, prompt, title) VALUES (new.id, new.prompt, new.title); END;`);
// first start (or an index that fell behind, e.g. a DB copied without it): fill it from tasks
{
  const n = db.prepare('SELECT COUNT(*) n FROM tasks').get().n, f = db.prepare('SELECT COUNT(*) n FROM tasks_fts').get().n;
  if (n !== f) db.exec(`DELETE FROM tasks_fts; INSERT INTO tasks_fts(id, prompt, title) SELECT id, prompt, title FROM tasks;`);
}

// Words become prefix terms, all required; "quoted text" stays a phrase. null: nothing to search.
export function ftsQuery(q) {
  const parts = [];
  const s = String(q || '').replace(/"([^"]+)"/g, (_, p) => { const w = p.match(/[\p{L}\p{N}_]+/gu); if (w) parts.push('"' + w.join(' ') + '"'); return ' '; });
  for (const w of s.match(/[\p{L}\p{N}_]+/gu) || []) parts.push('"' + w + '"*');
  return parts.length ? parts.join(' ') : null;
}

const agentOf = slug => slug?.startsWith('codex:') ? 'codex' : slug?.startsWith('gemini:') ? 'gemini' : 'claude';
const UNKNOWN = '(unknown)';

// board runs and follow-ups go through the default config folder (runAgent), so its login at the time
function defaultLog() {
  const def = CLAUDE_DIRS.find(c => c.isDefault);
  return def ? kvGet('acct-log:' + (process.platform === 'win32' ? def.dir.toLowerCase() : def.dir)) || [] : [];
}
function boardTasks(pid, log) {
  const out = [];
  let all = []; // the board is small (tens of tasks), and may not exist yet
  try { all = db.prepare('SELECT v FROM board').all(); } catch {}
  for (const r of all) {
    let t; try { t = JSON.parse(r.v); } catch { continue; }
    if (t.pid !== pid || !t.text) continue;
    out.push({ id: 'board:' + t.id, board: t.id, s: t.sid || null, ts: t.created, end: t.updated || t.created, prompt: t.text.slice(0, 4000),
      title: t.tldr || null, account: accountAt(log, t.created) || null, agent: t.agent || 'claude', state: t.state, source: 'board' });
  }
  return out;
}

// Follow-ups sent from a reply card (replies.mjs keeps the latest one per session): scripted too.
function followUps(pid, log) {
  const out = [];
  for (const r of db.prepare(`SELECT k.k, k.v, s.title FROM kv k JOIN sessions s ON s.id = substr(k.k, 14) WHERE k.k LIKE 'reply-follow:%' AND s.project_id = ?`).all(pid)) {
    let f; try { f = JSON.parse(r.v); } catch { continue; }
    if (!f?.prompt || !f.at) continue;
    const sid = r.k.slice(13);
    out.push({ id: 'follow:' + sid + ':' + f.at, s: sid, ts: f.at, end: f.at, prompt: String(f.prompt).slice(0, 4000), title: null,
      account: accountAt(log, f.at) || null, agent: 'claude', session: r.title || null, source: 'follow-up' });
  }
  return out;
}

// One page of history. Filters: q (search), account ('(unknown)' = not known), agent, from/to (ms),
// before (ms, for the next page), limit. Facets count the whole project, unfiltered.
export function history(pid, opts = {}) {
  try { stampAccounts(); } catch {}
  const limit = Math.min(Math.max(Number(opts.limit) || 100, 1), 10000);
  const where = ['t.project_id = $pid'], args = { pid };
  const fq = ftsQuery(opts.q);
  if (fq) { where.push('t.id IN (SELECT id FROM tasks_fts WHERE tasks_fts MATCH $q)'); args.q = fq; }
  if (opts.account === UNKNOWN) where.push("(t.account IS NULL OR t.account = '')");
  else if (opts.account) { where.push('t.account = $acct'); args.acct = String(opts.account); }
  if (opts.from) { where.push('t.ts >= $from'); args.from = Number(opts.from); }
  if (opts.to) { where.push('t.ts <= $to'); args.to = Number(opts.to); }
  if (opts.before) { where.push('t.ts < $before'); args.before = Number(opts.before); }
  if (opts.agent === 'codex' || opts.agent === 'gemini') { where.push('tr.slug LIKE $ag'); args.ag = opts.agent + ':%'; }
  else if (opts.agent === 'claude') where.push("tr.slug NOT LIKE 'codex:%' AND tr.slug NOT LIKE 'gemini:%'");
  let rows;
  try {
    rows = db.prepare(`SELECT t.*, s.title stitle, s.model, s.branch, s.entrypoint, s.config, tr.slug,
        (SELECT COALESCE(SUM(cost), 0) FROM usage u WHERE u.task_id = t.id) cost,
        (SELECT COUNT(DISTINCT path) FROM events e WHERE e.task_id = t.id AND e.kind = 'write') files
      FROM tasks t LEFT JOIN sessions s ON s.id = t.session_id
      LEFT JOIN transcripts tr ON tr.session_id = t.session_id AND tr.agent_id IS NULL
      WHERE ${where.join(' AND ')} GROUP BY t.id ORDER BY t.ts DESC LIMIT ${limit + 1}`).all(args);
  } catch (e) { return { error: 'bad search: ' + e.message }; }
  let out = rows.map(r => ({ id: r.id, s: r.session_id, ts: r.ts, end: r.end_ts, prompt: r.prompt, title: r.title && r.title !== '—' ? r.title : null,
    account: r.account || null, config: r.config || null, agent: agentOf(r.slug), session: r.stitle || null, model: r.model || null,
    branch: r.branch || null, machine: r.entrypoint?.includes('@') ? r.entrypoint.split('@').pop() : null,
    n: [r.n_read, r.n_write, r.n_cmd, r.n_remote, r.n_agent], files: r.files, cost: +r.cost.toFixed(4), source: 'session' }));

  // the task board's tasks and reply follow-ups: their prompts are scripted (not human) in the transcript, so not in tasks
  if (opts.source !== 'session') {
    const words = fq ? (String(opts.q).toLowerCase().match(/[\p{L}\p{N}_]+/gu) || []) : [];
    const log = defaultLog();
    const b = [...boardTasks(pid, log), ...followUps(pid, log)].filter(t => (!words.length || words.every(w => (t.prompt + ' ' + (t.title || '')).toLowerCase().includes(w)))
      && (!opts.account || (opts.account === UNKNOWN ? !t.account : t.account === opts.account))
      && (!opts.agent || t.agent === opts.agent)
      && (!opts.from || t.ts >= Number(opts.from)) && (!opts.to || t.ts <= Number(opts.to)) && (!opts.before || t.ts < Number(opts.before)));
    out = out.concat(b).sort((x, y) => y.ts - x.ts);
  }
  const more = out.length > limit;
  out = out.slice(0, limit);

  const accounts = db.prepare(`SELECT COALESCE(NULLIF(account, ''), $u) a, COUNT(*) n, MIN(ts) first, MAX(ts) last FROM tasks
    WHERE project_id = $pid GROUP BY a ORDER BY n DESC`).all({ pid, u: UNKNOWN });
  const total = db.prepare('SELECT COUNT(*) n, MIN(ts) first FROM tasks WHERE project_id = ?').get(pid);
  return { rows: out, more, next: more ? out.at(-1).ts : null, total: total.n, first: total.first, accounts,
    folders: configFolders().map(f => ({ label: f.label, account: f.account, since: f.since })) };
}

// The same rows as a file to download.
export function exportHistory(pid, opts, format) {
  const h = history(pid, { ...opts, limit: 10000 });
  if (h.error) return { error: h.error };
  const d = ts => new Date(ts).toISOString().replace('T', ' ').slice(0, 16);
  if (format === 'csv') {
    const q = v => v == null ? '' : /[",\n\r]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v);
    const lines = [['time', 'account', 'agent', 'source', 'session', 'title', 'prompt', 'files_written', 'cost_usd', 'session_id'].join(',')];
    for (const r of h.rows) lines.push([d(r.ts), r.account || '', r.agent, r.source, r.session || '', r.title || '', r.prompt, r.files ?? '', r.cost ?? '', r.s || ''].map(q).join(','));
    return { type: 'text/csv', ext: 'csv', body: '﻿' + lines.join('\r\n') + '\r\n' };
  }
  const md = [`# Prompt history`, '', `${h.rows.length} prompts${opts.q ? ` matching "${opts.q}"` : ''}, newest first.`, ''];
  for (const r of h.rows) {
    md.push(`## ${d(r.ts)}${r.title ? ' · ' + r.title : ''}`, '',
      [r.account || 'account unknown', r.agent !== 'claude' ? r.agent : null, r.source === 'board' ? 'task board' : null, r.session ? `session "${r.session}"` : null,
        r.files ? `${r.files} files written` : null].filter(Boolean).join(' · '), '', ...r.prompt.split('\n').map(l => '> ' + l), '');
  }
  return { type: 'text/markdown', ext: 'md', body: md.join('\n') };
}
