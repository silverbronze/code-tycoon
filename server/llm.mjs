// One way to run a model for Code Tycoon's own work (task titles, district names, recaps,
// the domain map, briefs, Optimize): the user's Claude Code CLI, else the OpenAI Codex CLI,
// else the Google Gemini CLI (CODETYCOON_LLM=claude|codex|gemini picks one).
//
// runAgent({ want, effort, tools, cwd, prompt, budgetUsd, timeoutMs, persist, name, onSpawn })
//   want:  'small' (titles, recaps), 'map' (the domain map), 'route' (the task board's router),
//          or a model id (the project's own)
//   effort: 'low' … 'max' (models.mjs), lowered to what the model takes; null = the CLI's own
//   tools: 'none' | 'read' | 'edit'
//   persist: false = no transcript, no hooks (never drawn); true = a real, visible session
// resolves { res (first JSON object in the reply), text, cost, sid, model }
// With CODETYCOON_CLAUDE_SDK=1, Claude 'task' runs go through the Agent SDK (claudesdk.mjs)
// and also take isDone, onEvent, costBase; their onSpawn handle has send() and setMode().
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { findClaudeCli, isWin, CLAUDE_DIR, DATA_DIR } from './paths.mjs';
import { GEMINI_HOME } from './gemini.mjs';
import { costOf } from './prices.mjs';
import { runClaudeSdk, sdkOn } from './claudesdk.mjs';
import { catalog, findModel, refreshModels, clampEffort, builtInEfforts, readCodexConfig } from './models.mjs';
import { ATTACH_DIR, mentionsAttachment } from './attach.mjs';
import { cliMode } from './permmodes.mjs';
import { openRun, closeRun, waitedMs, permArgs } from './permrun.mjs';
import { isGateway, gatewayOf, gatewaysHere, gatewayRun, gatewayCost, gatewayNote, refreshGateways } from './gateways.mjs';

// "anthropic/claude-…" is a model on OpenRouter, "gpt-oss:20b" one on Ollama: not the CLIs' own
const isClaudeModel = m => /claude|opus|sonnet|haiku|fable|mythos/i.test(m || '') && !/^[\w.~-]+\//.test(m || '');
const isCodexModel = m => /^(gpt-|o\d|codex)/i.test(m || '') && !/^gpt-oss|:/i.test(m || '');
const isGeminiModel = m => /^(gemini-|gemma-|auto$)/i.test(m || '') && !/:/.test(m || '');
const isModelOf = prov => isGateway(prov) ? m => gatewayOf(m) === prov : prov === 'codex' ? isCodexModel : prov === 'gemini' ? isGeminiModel : isClaudeModel;
// Ollama and OpenRouter run on Claude Code (gateways.mjs)
export const onClaude = prov => prov === 'claude' || isGateway(prov);

// ------------------------------------------------------------------ which CLI
function which(name) {
  try { return execFileSync(isWin ? 'where' : 'which', [name], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).split(/\r?\n/).filter(Boolean); }
  catch { return []; }
}
function claudeFound() {
  const c = findClaudeCli();
  return c !== 'claude' ? fs.existsSync(c) : which('claude').length > 0;
}

// Codex ships as an npm package; on Windows its launcher is a .cmd that Node will not spawn
// without a shell, so run its codex.js with this Node instead. [command, ...leading args] or null.
export function findCodexCli() {
  const env = process.env.CODETYCOON_CODEX;
  const viaNode = p => /\.[cm]?js$/i.test(p) ? [process.execPath, p] : [p];
  if (env) return viaNode(env);
  const pkg = dir => path.join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  const tries = process.env.APPDATA ? [pkg(path.join(process.env.APPDATA, 'npm'))] : [];
  for (const p of which('codex')) {
    if (!isWin) return [p];
    if (/\.exe$/i.test(p)) return [p];
    tries.push(pkg(path.dirname(p)));
  }
  for (const t of tries) if (fs.existsSync(t)) return [process.execPath, t];
  return null;
}

// Gemini CLI is an npm package too (@google/gemini-cli, launcher bundle/gemini.js).
export function findGeminiCli() {
  const env = process.env.CODETYCOON_GEMINI;
  const viaNode = p => /\.[cm]?js$/i.test(p) ? [process.execPath, p] : [p];
  if (env) return viaNode(env);
  const pkg = dir => path.join(dir, 'node_modules', '@google', 'gemini-cli', 'bundle', 'gemini.js');
  const tries = process.env.APPDATA ? [pkg(path.join(process.env.APPDATA, 'npm'))] : [];
  for (const p of which('gemini')) {
    if (!isWin) return [p];
    if (/\.exe$/i.test(p)) return [p];
    tries.push(pkg(path.dirname(p)));
  }
  for (const t of tries) if (fs.existsSync(t)) return [process.execPath, t];
  return null;
}

let chosen = null; // { at, v }
export function provider() {
  const want = (process.env.CODETYCOON_LLM || 'auto').toLowerCase();
  if (want === 'claude' || want === 'codex' || want === 'gemini') return want;
  if (chosen && Date.now() - chosen.at < 60e3) return chosen.v;
  const v = claudeFound() ? 'claude' : findCodexCli() ? 'codex' : findGeminiCli() ? 'gemini' : 'claude';
  chosen = { at: Date.now(), v };
  return v;
}

// Every CLI installed here, the default one (provider()) first: a task can pick a model from
// any of them (the task box's "Anthropic → Opus", "OpenAI → Luna").
let found = null; // { at, v }
export function installedProviders() {
  const def = provider();
  if (!found || Date.now() - found.at > 60e3) {
    const v = [];
    if (claudeFound()) v.push('claude');
    if (findCodexCli()) v.push('codex');
    if (findGeminiCli()) v.push('gemini');
    if (v.includes('claude')) v.push(...gatewaysHere());
    found = { at: Date.now(), v };
  }
  return [def, ...found.v.filter(p => p !== def)];
}
// ask the installed CLIs for their model lists again when those are old (models.mjs), in the background
let asked = 0;
export function refreshCatalogs() {
  if (Date.now() - asked < 60e3) return;
  asked = Date.now();
  for (const p of installedProviders()) if (!isGateway(p)) refreshModels(p, cliOf(p)).catch(() => {});
  refreshGateways();
}
// forget which CLIs and gateways are here (an OpenRouter key was just added or removed)
export function providersChanged() { found = null; asked = 0; }
const cliOf = prov => prov === 'codex' ? findCodexCli() : prov === 'gemini' ? findGeminiCli() : [findClaudeCli()];
export const PROVIDERS = { claude: { label: 'Anthropic', cli: 'Claude Code' }, codex: { label: 'OpenAI', cli: 'Codex' }, gemini: { label: 'Google', cli: 'Gemini CLI' },
  ollama: { label: 'Ollama', cli: 'Claude Code' }, openrouter: { label: 'OpenRouter', cli: 'Claude Code' } };
// the provider whose CLI runs a model id (null: none of them)
export function providerOf(m) {
  if (typeof m !== 'string') return null;
  return gatewayOf(m) || (isClaudeModel(m) ? 'claude' : isCodexModel(m) ? 'codex' : isGeminiModel(m) ? 'gemini' : null);
}

// ------------------------------------------------------------------ models
const CODEX = {
  small: process.env.CODETYCOON_CODEX_SMALL_MODEL || 'gpt-6-luna',
  map: process.env.CODETYCOON_CODEX_MAP_MODEL || 'gpt-6.1-terra',
  route: process.env.CODETYCOON_CODEX_ROUTE_MODEL || process.env.CODETYCOON_CODEX_MAP_MODEL || 'gpt-6.1-terra',
  def: process.env.CODETYCOON_CODEX_MODEL || 'gpt-6.1-sol',
};
// A ChatGPT account runs only the models in its own list and refuses the rest ("not supported
// when using Codex with a ChatGPT account"), so a built-in name missing from it gives way to the
// user's Codex default, else the first model Codex offers. Custom providers have their own names.
const CODEX_ENV = { small: 'SMALL_', map: 'MAP_', route: 'ROUTE_', def: '' };
function codexModel(kind) {
  if (process.env[`CODETYCOON_CODEX_${CODEX_ENV[kind]}MODEL`]) return CODEX[kind];
  const conf = readCodexConfig();
  if (kind === 'def' && conf.model) return conf.model;
  return codexRuns(CODEX[kind], conf) ? CODEX[kind] : conf.model || catalog('codex').find(m => !m.hidden)?.id || CODEX[kind];
}
const codexRuns = (id, conf = readCodexConfig()) => !catalog('codex') || !!conf.provider || id === conf.model || !!findModel('codex', id);
// Flash for the small jobs, Pro where Claude uses Sonnet; tasks with no model run on
// Gemini CLI's own default ("auto")
const GEMINI = {
  small: process.env.CODETYCOON_GEMINI_SMALL_MODEL || 'gemini-3.8-flash',
  map: process.env.CODETYCOON_GEMINI_MAP_MODEL || 'gemini-3.1-pro-preview',
  route: process.env.CODETYCOON_GEMINI_ROUTE_MODEL || process.env.CODETYCOON_GEMINI_MAP_MODEL || 'gemini-3.1-pro-preview',
  def: process.env.CODETYCOON_GEMINI_MODEL || null,
};
// the board's router decides where work goes and how it splits: Haiku gave a different
// answer on each try of the same text, so it runs on Sonnet
const CLAUDE = { small: 'haiku', map: process.env.CODETYCOON_DOMAIN_MODEL || 'sonnet', route: process.env.CODETYCOON_ROUTE_MODEL || 'sonnet', def: null };

// The model for a job on this provider. A model id that belongs to the other provider
// (the project's latest session ran on Codex, the CLI is Claude Code) falls back to the default.
export function modelFor(want, prov = provider()) {
  if (isGateway(prov)) return isModelOf(prov)(want) ? want : catalog(prov)?.[0]?.id || null;
  if (prov === 'codex') return want in CODEX_ENV && want !== 'def' ? codexModel(want) : isCodexModel(want) && codexRuns(want) ? want : codexModel('def');
  const t = prov === 'gemini' ? GEMINI : CLAUDE;
  if (want === 'small' || want === 'map' || want === 'route') return t[want];
  return isModelOf(prov)(want) ? want : t.def;
}
// A name for the UI: "Sonnet", "gpt-6.1-terra"
export function modelLabel(want) {
  const m = modelFor(want);
  if (!m) return 'your default model';
  return /^(haiku|sonnet|opus|fable)$/.test(m) ? m[0].toUpperCase() + m.slice(1) : m.replace(/^claude-/, '');
}

// The models a task can run on with this provider, as its CLI's own /model picker lists them
// (models.mjs): [{ id, label, prov, desc, efforts: [{ id, desc }], effort (its default level), more
// (older ones) }]. Until the CLI has answered: the current families plus any model a session has
// used (`seen`, newest first).
const CLAUDE_MODELS = ['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'];
const GEMINI_MODELS = ['gemini-3.1-pro-preview', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'];
export function modelChoices(seen = [], prov = provider()) {
  const list = catalog(prov)?.filter(m => !m.hidden);
  if (isGateway(prov)) return (list || []).map(m => ({ id: m.id, label: m.label || m.id, prov, desc: m.desc, efforts: m.efforts || [], effort: m.effort || null, more: !!m.more }));
  if (list?.length) return list.map(m => ({ id: m.id, label: m.label || prettyModel(m.as || m.id), prov, desc: m.desc, efforts: m.efforts, effort: m.effort, more: m.more }));
  const ok = isModelOf(prov);
  const base = prov === 'codex' ? ['gpt-6-astra', CODEX.def, CODEX.map, CODEX.small] : prov === 'gemini' ? GEMINI_MODELS : CLAUDE_MODELS;
  const ids = [...new Set([...base, ...seen.filter(ok)])];
  return ids.map(id => ({ id, label: prettyModel(id), prov, desc: null, efforts: builtInEfforts(prov), effort: null, more: false }));
}
// the effort levels a model takes, and the level to run it at for the one picked (null = the CLI's)
export const effortsOf = (model, prov) => findModel(prov, model)?.efforts || builtInEfforts(prov);
export const effortFor = (effort, model, prov) => clampEffort(effort, effortsOf(model, prov));
// The same for every installed CLI, grouped by maker for the task box's nested picker:
// models [{ id, label, prov }] in group order, groups [{ id, label, cli }].
export function modelGroups(seen = [], provs = installedProviders()) {
  return { models: provs.flatMap(p => modelChoices(seen, p)), groups: provs.map(id => ({ id, ...PROVIDERS[id], ...(isGateway(id) && gatewayNote(id) ? { note: gatewayNote(id) } : {}) })),
    // a gateway that can still be connected from the picker (it takes a key)
    offer: provs.includes('claude') && !provs.includes('openrouter') ? ['openrouter'] : [] };
}
// a model a task may pick: a valid id run by an installed CLI
export function isPickable(m, provs = installedProviders()) { return isModelFor(m, providerOf(m)) && provs.includes(providerOf(m)); }
// "claude-opus-5-5" → "Opus 5.5", "sonnet" → "Sonnet", "gpt-6-luna" → "Luna (GPT-6)",
// "gemini-3.8-flash" → "Gemini 3.8 Flash"
export function prettyModel(m) {
  const c = m.match(/^claude-([a-z]+)-(\d+)-(\d+)/);
  if (c) return `${c[1][0].toUpperCase()}${c[1].slice(1)} ${c[2]}.${c[3]}`;
  const g = m.match(/^gpt-([\d.]+)-([a-z]+)$/i);
  if (g) return `${g[2][0].toUpperCase()}${g[2].slice(1)} (GPT-${g[1]})`;
  const ge = m.match(/^gemini-([\d.]+)-([a-z-]+)$/i);
  if (ge) return `Gemini ${ge[1]} ` + ge[2].split('-').map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
  return /^(haiku|sonnet|opus|fable)(\[1m\])?$/i.test(m) ? m[0].toUpperCase() + m.slice(1) : m.replace(/^claude-/, '');
}
// The model a job without a model id ends up on: the Codex default, or the `model` in the
// user's Claude Code settings (null = Claude Code's own default, which we can't name).
export function defaultModel(prov = provider()) {
  if (prov === 'codex') return codexModel('def');
  if (prov === 'gemini') return GEMINI.def;
  try { return JSON.parse(fs.readFileSync(path.join(CLAUDE_DIR, 'settings.json'), 'utf8')).model || null; } catch { return null; }
}
// What a task with no model choice runs on in this project: [id or null, label]
export function effectiveModel(projectModelId, prov = provider()) {
  const m = modelFor(projectModelId, prov) || defaultModel(prov);
  const about = { prov, efforts: effortsOf(m, prov), effort: findModel(prov, m)?.effort || null };
  return m ? { id: m, label: findModel(prov, m)?.label || prettyModel(m), ...about } : { id: null, label: prov === 'gemini' ? 'Gemini CLI default' : 'Claude Code default', ...about };
}
export function isModelFor(m, prov = provider()) { return typeof m === 'string' && m.length <= 90 && (isGateway(prov) ? /^[\w.:\-\/~]+$/ : /^[\w.:\-\[\]]+$/).test(m) && isModelOf(prov)(m); }

// ------------------------------------------------------------------ run
const firstJson = text => { const m = String(text || '').match(/\{[\s\S]*\}/); try { return m ? JSON.parse(m[0]) : {}; } catch { return {}; } };

// o.prov: run on that installed CLI instead of the default one (a task whose model the user
// picked from another maker)
export function runAgent(o) {
  const p = o.prov && o.prov !== provider() && installedProviders().includes(o.prov) ? o.prov : provider();
  // a prompt naming a pasted/uploaded file (attach.mjs): the session may read that folder
  if (mentionsAttachment(o.prompt) && !(o.dirs || []).includes(ATTACH_DIR)) o = { ...o, dirs: [...(o.dirs || []), ATTACH_DIR] };
  if (p === 'claude' && o.tools === 'task' && sdkOn()) {
    const model = modelFor(o.want, 'claude');
    return runClaudeSdk({ ...o, effort: effortFor(o.effort, model, 'claude') }, model).then(r => ({ ...r, res: firstJson(r.text) }));
  }
  if (isGateway(p)) return gatewayRun(p, modelFor(o.want, p)).then(g => runClaude({ ...o, gateway: { prov: p, ...g } }));
  return p === 'codex' ? runCodex(o) : p === 'gemini' ? runGemini(o) : runClaude(o);
}

// The flags that set a picked effort, as each CLI takes it (Gemini CLI has no such setting)
export function effortArgs(prov, model, effort) {
  const e = effortFor(effort, model, prov);
  return !e ? [] : onClaude(prov) ? ['--effort', e] : prov === 'codex' ? ['-c', `model_reasoning_effort="${e}"`] : [];
}

// tools 'task' (the task board): every tool and the user's MCP servers, edits accepted; commands
// need a rule in `allow` (or the user's settings) unless perm is 'full' (perm: permmodes.mjs). With
// `asker` (whose run it is, permrun.mjs) what needs the user's OK is asked in Code Tycoon while it
// runs, and waiting for the answer doesn't count against timeoutMs. Blocked calls come back as `denials`. `resume` continues an earlier session by id.
// gateway: an Ollama or OpenRouter model (gatewayRun()): its id, settings file and env
function runClaude({ gateway = null, want, effort = null, tools = 'none', cwd, prompt, budgetUsd, timeoutMs = 120e3, persist = false, name, onSpawn, env, perm = 'ask', allow = [], resume = null, dirs = [], sessionId = null, asker = null }) {
  const model = gateway ? gateway.model : modelFor(want, 'claude');
  const task = tools === 'task';
  // Ollama costs nothing, and Claude Code would count it at its own prices
  if (gateway?.prov === 'ollama') budgetUsd = null;
  const key = task ? openRun(asker, cwd, perm) : null;
  // dirs: more folders the session may read and edit (variadic, so a flag must follow)
  const args = ['-p', ...(dirs.length ? ['--add-dir', ...dirs] : []), '--output-format', 'json', ...(model ? ['--model', model] : []), ...(gateway ? effortArgs(gateway.prov, gateway.prov + '/' + model, effort) : effortArgs('claude', model, effort)), ...(gateway ? ['--settings', gateway.settings] : []), ...(task ? [] : ['--strict-mcp-config']),
    ...(resume ? ['--resume', resume] : sessionId ? ['--session-id', sessionId] : []),
    ...(persist ? (name && !resume ? ['-n', name] : []) : ['--no-session-persistence', '--setting-sources', 'project']),
    ...(task ? [...(perm === 'full' ? ['--dangerously-skip-permissions'] : ['--permission-mode', cliMode(perm)]), ...permArgs(key)]
      : tools === 'edit' ? ['--permission-mode', 'acceptEdits', '--tools', 'Read,Edit,Write,Glob,Grep'] : ['--tools', tools === 'read' ? 'Read,Glob,Grep' : '']),
    ...(budgetUsd ? ['--max-budget-usd', String(budgetUsd)] : []),
    // variadic: keep it last (the prompt goes on stdin)
    ...(task && perm !== 'full' && allow.length ? ['--allowedTools', ...allow] : [])];
  return new Promise((resolve, reject) => {
    const p = spawn(findClaudeCli(), args, { cwd, windowsHide: true, env: { ...process.env, CODETYCOON_INTERNAL: persist ? '' : '1', VISUALIZER_INTERNAL: persist ? '' : '1', ...gateway?.env, ...env } });
    onSpawn?.(p);
    let out = '', err = '';
    const start = Date.now();
    let timer = null;
    const tick = () => {
      const left = start + timeoutMs + (key ? waitedMs(key) : 0) - Date.now();
      if (left > 0) { timer = setTimeout(tick, left); return; }
      p.kill(); reject(new Error('timed out'));
    };
    tick();
    const over = () => { clearTimeout(timer); if (key) closeRun(key); };
    p.stdout.on('data', d => out += d);
    p.stderr.on('data', d => err += d);
    // Windows reports a missing cwd as ENOENT too
    p.on('error', e => { over(); reject(e.code !== 'ENOENT' ? e : !fs.existsSync(cwd) ? new Error('folder not found: ' + cwd) : new Error('Claude Code CLI not found (set CODETYCOON_CLAUDE, or install Codex)')); });
    p.on('close', code => {
      over();
      if (p.stopped) return reject(new Error('stopped'));
      let j;
      try { j = JSON.parse(out); } catch { return reject(new Error(`claude exited ${code}: ${(err || out).slice(0, 300)}`)); }
      if (j.is_error) return reject(new Error(String(j.result || j.subtype || 'failed').slice(0, 300)));
      const text = String(j.result || '');
      resolve({ res: firstJson(text), text, cost: gateway ? gatewayCost(gateway.prov, j) : j.total_cost_usd || 0, sid: j.session_id || null,
        model: gateway ? gateway.prov + '/' + model : model, denials: j.permission_denials || [] });
    });
    p.stdin.end(prompt);
  });
}

// Codex's sandbox on Windows blocks every command, reads included, even in workspace-write,
// so jobs that read or edit the project can only run there without it, and only when the
// user says so. A read job then runs in a throwaway copy of the project.
const UNSANDBOXED = process.env.CODETYCOON_CODEX_UNSANDBOXED === '1';
export function codexBlocked(tools) {
  // board tasks run without Codex's sandbox (it has no per-command rules), so they are never blocked
  if (!isWin || tools === 'none' || tools === 'task' || UNSANDBOXED || provider() !== 'codex') return null;
  return 'Codex cannot read or edit files in its sandbox on Windows yet. Set CODETYCOON_CODEX_UNSANDBOXED=1 to let it run without one (reads go to a throwaway copy of the project), or install Claude Code.';
}

async function runCodex({ want, effort = null, tools = 'none', cwd, prompt, timeoutMs = 120e3, persist = false, onSpawn, env }) {
  const blocked = codexBlocked(tools);
  if (blocked) throw new Error(blocked);
  const cli = findCodexCli();
  if (!cli) throw new Error('Codex CLI not found (set CODETYCOON_CODEX, or install Claude Code)');
  // the first run ever waits for the model list: which models the account may use comes from it
  const listed = refreshModels('codex', cli);
  if (!catalog('codex')) await listed;
  const model = modelFor(want, 'codex');
  // a task bypasses approvals and the sandbox (Codex has no per-command rules for an ask-me switch); no resume here, the board re-sends the history
  const loose = tools === 'task' || (isWin && tools !== 'none');
  if (tools === 'task') tools = 'edit';
  const dir = loose && tools === 'read' ? snapshot(cwd) : cwd;
  const sandbox = loose ? ['--dangerously-bypass-approvals-and-sandbox'] : ['-s', tools === 'edit' ? 'workspace-write' : 'read-only'];
  // a hidden job ignores the user's config (MCP servers, hooks, profiles), like Claude's
  // --setting-sources project --strict-mcp-config; a visible session runs as the user's own
  const args = [...cli.slice(1), 'exec', '--json', '--skip-git-repo-check', '-C', dir, '-m', model, ...effortArgs('codex', model, effort), ...sandbox,
    ...(persist ? [] : ['--ephemeral', '--ignore-user-config']), '-'];
  try {
    return await new Promise((resolve, reject) => {
      const p = spawn(cli[0], args, { cwd: dir, windowsHide: true, env: { ...process.env, CODETYCOON_INTERNAL: persist ? '' : '1', VISUALIZER_INTERNAL: persist ? '' : '1', ...env } });
      onSpawn?.(p);
      let buf = '', err = '', text = '', sid = null, failed = null;
      const use = { input_tokens: 0, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 0 };
      const timer = setTimeout(() => { p.kill(); reject(new Error('timed out')); }, timeoutMs);
      const line = l => {
        let j; try { j = JSON.parse(l); } catch { return; }
        if (j.type === 'thread.started') sid = j.thread_id || null;
        else if (j.type === 'item.completed' && j.item?.type === 'agent_message') text = String(j.item.text || '');
        else if (j.type === 'turn.completed' && j.usage) for (const k of Object.keys(use)) use[k] += j.usage[k] || 0;
        else if (j.type === 'turn.failed' || j.type === 'error') failed = j.error?.message || j.message || 'failed';
      };
      p.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { line(buf.slice(0, i)); buf = buf.slice(i + 1); } });
      p.stderr.on('data', d => { err += d; if (err.length > 20e3) err = err.slice(-10e3); });
      p.on('error', e => { clearTimeout(timer); reject(e); });
      p.on('close', code => {
        clearTimeout(timer);
        if (buf.trim()) line(buf);
        if (p.stopped) return reject(new Error('stopped'));
        // OpenAI counts cached tokens inside input_tokens; split them out like Claude's usage
        const cost = costOf(model, { input_tokens: Math.max(0, use.input_tokens - use.cached_input_tokens - use.cache_write_input_tokens),
          output_tokens: use.output_tokens, cache_read_input_tokens: use.cached_input_tokens, cache_creation_input_tokens: use.cache_write_input_tokens }, { perRequest: false });
        if (failed || (!text && code !== 0)) return reject(new Error(String(failed || `codex exited ${code}: ${err.split('\n').filter(Boolean).slice(-2).join(' ')}`).slice(0, 300)));
        resolve({ res: firstJson(text), text, cost, sid, model });
      });
      p.stdin.end(prompt);
    });
  } finally {
    if (dir !== cwd) fs.rm(dir, { recursive: true, force: true }, () => {});
  }
}

// Gemini CLI has no flag that keeps a session off disk, so a hidden job (persist false) runs in
// a home of its own (GEMINI_CLI_HOME = ~/.codetycoon/gemini-home): nothing lands in ~/.gemini
// where the indexer would draw it, and the user's settings, MCP servers and hooks are not
// loaded. Only the sign-in comes along: the auth type and the OAuth files, copied each run.
const GEMINI_JOB_HOME = path.join(DATA_DIR, 'gemini-home');
function geminiJobHome() {
  const dir = path.join(GEMINI_JOB_HOME, '.gemini');
  fs.mkdirSync(dir, { recursive: true });
  for (const f of ['oauth_creds.json', 'google_accounts.json', '.env']) {
    const src = path.join(GEMINI_HOME, f), dst = path.join(dir, f);
    try { if (!fs.existsSync(dst) || fs.statSync(src).mtimeMs > fs.statSync(dst).mtimeMs) fs.copyFileSync(src, dst); } catch {}
  }
  let auth = null;
  try { auth = JSON.parse(fs.readFileSync(path.join(GEMINI_HOME, 'settings.json'), 'utf8')).security?.auth || null; } catch {}
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(auth ? { security: { auth } } : {}, null, 2));
  return GEMINI_JOB_HOME;
}

// tools: 'none' and 'read' run in plan mode (read-only tools), 'edit' auto-accepts edits, a task
// runs in yolo mode when perm is 'full' and accepts edits otherwise.
function runGemini({ want, tools = 'none', cwd, prompt, timeoutMs = 120e3, persist = false, onSpawn, env, perm = 'ask', resume = null, dirs = [] }) {
  const cli = findGeminiCli();
  if (!cli) return Promise.reject(new Error('Gemini CLI not found (set CODETYCOON_GEMINI, or install Claude Code)'));
  const model = modelFor(want, 'gemini');
  const mode = tools === 'task' ? (perm === 'full' ? 'yolo' : perm === 'manual' ? 'default' : perm === 'plan' ? 'plan' : 'auto_edit') : tools === 'edit' ? 'auto_edit' : 'plan';
  const args = [...cli.slice(1), '-o', 'json', '--skip-trust', '--approval-mode', mode, ...(model ? ['-m', model] : []),
    ...(resume ? ['--resume', resume] : []), ...(dirs.length ? ['--include-directories', dirs.join(',')] : [])];
  const home = persist ? null : geminiJobHome();
  return new Promise((resolve, reject) => {
    const p = spawn(cli[0], args, { cwd, windowsHide: true,
      env: { ...process.env, ...(home ? { GEMINI_CLI_HOME: home } : {}), CODETYCOON_INTERNAL: persist ? '' : '1', VISUALIZER_INTERNAL: persist ? '' : '1', ...env } });
    onSpawn?.(p);
    let out = '', err = '';
    const timer = setTimeout(() => { p.kill(); reject(new Error('timed out')); }, timeoutMs);
    p.stdout.on('data', d => out += d);
    p.stderr.on('data', d => { err += d; if (err.length > 20e3) err = err.slice(-10e3); });
    p.on('error', e => { clearTimeout(timer); reject(e.code !== 'ENOENT' ? e : !fs.existsSync(cwd) ? new Error('folder not found: ' + cwd) : e); });
    p.on('close', code => {
      clearTimeout(timer);
      // a hidden job's session file is never read again
      if (home) fs.rm(path.join(home, '.gemini', 'tmp'), { recursive: true, force: true }, () => {});
      if (p.stopped) return reject(new Error('stopped'));
      // stdout is one JSON object, sometimes after a warning line
      let j = null;
      try { j = JSON.parse(out.slice(Math.max(0, out.indexOf('{')))); } catch {}
      if (!j) return reject(new Error(`gemini exited ${code}: ${(err || out).split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 300)}`));
      if (j.error) return reject(new Error(String(j.error.message || j.error).slice(0, 300)));
      let cost = 0;
      for (const [m, st] of Object.entries(j.stats?.models || {})) {
        const t = st.tokens || {}, cached = t.cached || 0;
        cost += costOf(m, { input_tokens: Math.max(0, (t.prompt ?? t.input ?? 0) - cached), output_tokens: (t.candidates || 0) + (t.thoughts || 0),
          cache_read_input_tokens: cached }, { perRequest: false });
      }
      const text = String(j.response || '');
      resolve({ res: firstJson(text), text, cost, sid: j.session_id || null, model: model || Object.keys(j.stats?.models || {})[0] || null });
    });
    p.stdin.end(prompt);
  });
}

// ------------------------------------------------------------------ throwaway copy
const SKIP = /(^|\/)(\.git|node_modules|dist|build|out|coverage|\.next|\.venv|venv|__pycache__|target)(\/|$)/;
const MAX_FILES = 20000, MAX_BYTES = 300 * 1024 * 1024;
// The project's files (git's view when it is a repo: tracked plus untracked, not ignored)
// copied to a temp folder, so a job without a sandbox can read but never change the project.
export function snapshot(root) {
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'code-tycoon-'));
  let files;
  try {
    files = execFileSync('git', ['-C', root, 'ls-files', '-co', '--exclude-standard', '-z'], { encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })
      .split('\0').filter(Boolean);
  } catch {
    files = [];
    const walk = d => {
      for (const e of fs.readdirSync(path.join(root, d), { withFileTypes: true })) {
        const r = d ? d + '/' + e.name : e.name;
        if (SKIP.test(r) || files.length >= MAX_FILES) continue;
        if (e.isDirectory()) walk(r); else if (e.isFile()) files.push(r);
      }
    };
    walk('');
  }
  let bytes = 0;
  for (const f of files.slice(0, MAX_FILES)) {
    const src = path.join(root, f);
    let st; try { st = fs.statSync(src); } catch { continue; }
    if (!st.isFile() || (bytes += st.size) > MAX_BYTES) continue;
    fs.mkdirSync(path.dirname(path.join(dest, f)), { recursive: true });
    try { fs.copyFileSync(src, path.join(dest, f)); } catch {}
  }
  return dest;
}
