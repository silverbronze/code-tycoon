// Task titles and subsystem descriptions through the user's own Claude Code CLI
// (`claude -p`, Haiku). Runs from an empty folder with project-only settings and
// no session persistence, so these calls fire no hooks and leave no transcripts:
// Visualizer never draws its own summarizer.
import { spawn } from 'node:child_process';
import { db, kvGet, kvSet } from './db.mjs';
import { SUMMARIZER_CWD, findClaudeCli, rel } from './paths.mjs';

const BATCH = 20;
let running = false;
let disabled = process.env.VISUALIZER_NO_LLM === '1';
let failures = 0;
const listeners = [];
export function onSummaries(fn) { listeners.push(fn); }

function runClaude(prompt, timeoutMs = 120e3) {
  return new Promise((resolve, reject) => {
    const p = spawn(findClaudeCli(), ['-p', '--model', 'haiku', '--no-session-persistence', '--setting-sources', 'project',
      '--tools', '', '--output-format', 'json'], { cwd: SUMMARIZER_CWD, windowsHide: true,
      env: { ...process.env, VISUALIZER_INTERNAL: '1' } });
    let out = '', err = '';
    const timer = setTimeout(() => { p.kill(); reject(new Error('timeout')); }, timeoutMs);
    p.stdout.on('data', d => out += d);
    p.stderr.on('data', d => err += d);
    p.on('error', e => { clearTimeout(timer); reject(e); });
    p.on('close', code => {
      clearTimeout(timer);
      try {
        const j = JSON.parse(out);
        if (j.is_error) return reject(new Error(String(j.result).slice(0, 200)));
        const text = String(j.result || '');
        const m = text.match(/\{[\s\S]*\}/);
        resolve(m ? JSON.parse(m[0]) : {});
      } catch (e) { reject(new Error(`claude exited ${code}: ${(err || out).slice(0, 300)}`)); }
    });
    p.stdin.end(prompt);
  });
}

function describeTask(t, root) {
  const ev = db.prepare(`SELECT kind, path, target, COUNT(*) n FROM events WHERE task_id=? AND kind IN ('write','read','remote','spawn')
    GROUP BY kind, path, target ORDER BY (kind='write') DESC, n DESC LIMIT 10`).all(t.id);
  const places = ev.map(e => `${e.kind}:${e.path ? (rel(root, e.path) ?? e.path.split('/').slice(-2).join('/')) : e.target}`);
  return { id: t.id, prompt: t.prompt.replace(/\s+/g, ' ').slice(0, 700), did: places };
}

async function titleBatch(pid) {
  const root = db.prepare('SELECT root FROM projects WHERE id=?').get(pid)?.root;
  const tasks = db.prepare('SELECT id, prompt FROM tasks WHERE project_id=? AND title IS NULL ORDER BY ts DESC LIMIT ?').all(pid, BATCH);
  if (!tasks.length) return 0;
  const items = tasks.map(t => describeTask(t, root));
  const prompt = `You label work items in a software project's activity log. For each item, write a title of 3-8 words that says what was done or asked, in plain words (sentence case, no trailing period, no quotes). Use the files touched as context. If the prompt is a short reply ("yes", "go", "done"), infer the task from the files.
Return ONLY a JSON object mapping each id to its title.

${JSON.stringify(items)}`;
  const res = await runClaude(prompt);
  const up = db.prepare('UPDATE tasks SET title=? WHERE id=?');
  const titled = [];
  for (const t of tasks) {
    const title = typeof res[t.id] === 'string' ? res[t.id].trim().slice(0, 90) : null;
    up.run(title || '—', t.id); // '—' marks "tried", so a bad answer is not retried forever
    titled.push({ id: t.id, title: title || null });
  }
  for (const l of listeners) l({ type: 'titles', pid, titles: titled });
  return tasks.length;
}

export async function describeModules(pid, modules) {
  if (disabled) return;
  const sig = modules.map(m => m.id).join('|');
  const cached = kvGet('subsys:' + pid);
  if (cached && kvGet('subsys-sig:' + pid) === sig) return;
  const list = modules.filter(m => !m.warehouse).map(m => ({ id: m.id || '(root)', files: m.files, sample: m.sample }));
  const prompt = `These are the folders of one code project with sample file names. For each id give "name": a 1-3 word plain-English name for what that folder is (e.g. "Payment API", "Crawler jobs"), and "desc": one sentence on its role. Return ONLY JSON: {"<id>": {"name": "...", "desc": "..."}}.

${JSON.stringify(list)}`;
  try {
    const res = await runClaude(prompt, 180e3);
    const out = {};
    for (const [k, v] of Object.entries(res)) if (v && typeof v === 'object') out[k === '(root)' ? '' : k] = { name: String(v.name || '').slice(0, 40), desc: String(v.desc || '').slice(0, 200) };
    kvSet('subsys:' + pid, out);
    kvSet('subsys-sig:' + pid, sig);
    for (const l of listeners) l({ type: 'subsys', pid });
  } catch (e) { console.warn('[summarize] modules:', e.message); }
}

// Work through untitled tasks of tracked projects, newest first.
export async function pump(pids) {
  if (running || disabled) return;
  running = true;
  try {
    for (const pid of pids) {
      while (true) {
        let n;
        try { n = await titleBatch(pid); failures = 0; }
        catch (e) {
          console.warn('[summarize]', e.message);
          if (++failures >= 3) { disabled = true; console.warn('[summarize] disabled after 3 failures; titles fall back to prompts'); }
          break;
        }
        if (!n) break;
      }
    }
  } finally { running = false; }
}

export function summarizerStatus() {
  const r = db.prepare("SELECT COUNT(*) total, SUM(title IS NOT NULL) done FROM tasks t JOIN projects p ON p.id=t.project_id WHERE p.tracked=1").get();
  return { enabled: !disabled, running, total: r.total, done: r.done || 0 };
}
