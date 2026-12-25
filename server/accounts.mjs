// Which subscription each prompt ran on. Transcripts don't say: Claude Code keeps the login of a
// config folder in its .claude.json (oauthAccount), and a /login there changes it for every later
// prompt. So each folder's login is watched over time (kv `acct-log:<folder>`, periods of
// { a: account, from, to } while the server saw it), and a prompt gets the account its folder
// was logged into at that moment. Prompts from before the first sighting stay null (unknown);
// a prompt in a stretch the server didn't see gets an account only when the login was the same
// on both sides of it, else '' (can't tell). Codex and Gemini prompts are not labelled.
import fs from 'node:fs';
import { db, tx, kvGet, kvSet } from './db.mjs';
import { CLAUDE_DIRS } from './paths.mjs';

const isWin = process.platform === 'win32';
const logKey = c => 'acct-log:' + (isWin ? c.dir.toLowerCase() : c.dir);
const cache = new Map(); // accountFile -> { mtime, a }

// "email" or "email · organization" (a team seat and a personal plan can share an email);
// a personal plan's organization is just "<email>'s Organization", left out.
export function accountLabel(o) {
  const email = o?.emailAddress;
  if (!email) return null;
  const org = String(o.organizationName || '').trim();
  return org && !/'s organization$/i.test(org) && org !== email ? `${email} · ${org}` : email;
}

// The account a config folder is logged into now (null: logged out, or an API key).
export function currentAccount(c) {
  let st; try { st = fs.statSync(c.accountFile); } catch { return null; }
  const hit = cache.get(c.accountFile);
  if (hit && hit.mtime === st.mtimeMs) return hit.a;
  let a = null;
  try { a = accountLabel(JSON.parse(fs.readFileSync(c.accountFile, 'utf8')).oauthAccount); } catch { return hit?.a ?? null; } // mid-write: keep the last read
  cache.set(c.accountFile, { mtime: st.mtimeMs, a });
  return a;
}

// Extend the folder's current period, or start a new one when its login changed.
function observe(c, now) {
  const a = currentAccount(c);
  const log = kvGet(logKey(c)) || [];
  const last = log.at(-1);
  if (last && last.a === a) last.to = now;
  else log.push({ a, from: now, to: now });
  if (log.length > 1000) log.splice(0, log.length - 1000);
  kvSet(logKey(c), log);
  return log;
}

// The account a folder was logged into at ts, '' when it can't be told, null before the first sighting.
export function accountAt(log, ts) {
  if (!log.length || ts < log[0].from) return null;
  let i = log.length - 1;
  while (i > 0 && log[i].from > ts) i--;
  const p = log[i];
  if (ts <= p.to) return p.a || '';
  const q = log[i + 1];
  return q && q.a === p.a ? p.a || '' : '';
}

const st = {
  open: db.prepare(`SELECT t.id, t.ts, t.session_id sid, tr.file FROM tasks t JOIN transcripts tr ON tr.session_id = t.session_id AND tr.agent_id IS NULL
    WHERE t.account IS NULL AND t.ts >= ? ORDER BY t.ts`),
  set: db.prepare('UPDATE tasks SET account=? WHERE id=?'),
  sess: db.prepare(`UPDATE sessions SET account=(SELECT account FROM tasks WHERE session_id=$sid AND account <> '' ORDER BY ts DESC LIMIT 1) WHERE id=$sid`),
  config: db.prepare(`UPDATE sessions SET config=$label WHERE config IS NULL AND id IN
    (SELECT session_id FROM transcripts WHERE agent_id IS NULL AND ${isWin ? 'lower(substr(file, 1, $n))' : 'substr(file, 1, $n)'} = $prefix)`),
};

// One pass: sight every folder's login, then label the prompts that can be labelled now.
export function stampAccounts(now = Date.now()) {
  const logs = CLAUDE_DIRS.map(c => ({ c, log: observe(c, now), prefix: c.projects + (isWin ? '\\' : '/') }));
  const since = Math.min(...logs.map(l => l.log[0]?.from ?? Infinity));
  if (!Number.isFinite(since)) return 0;
  const rows = st.open.all(since);
  const touched = new Set();
  let n = 0;
  tx(() => {
    for (const r of rows) {
      const k = isWin ? r.file.toLowerCase() : r.file;
      const l = logs.find(l => k.startsWith(isWin ? l.prefix.toLowerCase() : l.prefix));
      if (!l) continue; // Codex, Gemini or a copied-in folder: stays null
      const a = accountAt(l.log, r.ts);
      if (a === null) continue;
      st.set.run(a, r.id); n++;
      touched.add(r.sid);
    }
    for (const sid of touched) st.sess.run({ sid });
    // the folder label is known for every session, old ones too; worth showing only with several folders
    if (CLAUDE_DIRS.length > 1) for (const l of logs) st.config.run({ label: l.c.label, n: l.prefix.length, prefix: isWin ? l.prefix.toLowerCase() : l.prefix });
  });
  return n;
}

// Once per start: the folders found and who each is logged into (for the history page's notes).
export function configFolders() {
  return CLAUDE_DIRS.map(c => ({ label: c.label, dir: c.dir, account: currentAccount(c), since: (kvGet(logKey(c)) || [])[0]?.from ?? null }));
}

let timer = null;
export function startAccountWatch() {
  if (timer) return;
  try { stampAccounts(); } catch (e) { console.warn('[accounts]', e.message); }
  timer = setInterval(() => { try { stampAccounts(); } catch (e) { console.warn('[accounts]', e.message); } }, 30e3);
  timer.unref();
}
