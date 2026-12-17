// Ollama and OpenRouter as makers in the model picker. Neither has a coding CLI of its own here:
// both speak Anthropic's Messages API, so a task picked on one of their models runs on the user's
// Claude Code CLI pointed at them (ANTHROPIC_BASE_URL + a token, the way their own docs set it up).
// Model ids carry the gateway in front ("ollama/qwen3.5:9b", "openrouter/qwen/qwen4-35b-a3b") so a
// pick always says where it runs; Claude Code gets the id without it.
//   Ollama      the local server (OLLAMA_HOST, default 127.0.0.1:11434): /api/tags, models that take
//               tools only. Started with `ollama serve` when it is installed and down.
//   OpenRouter  the key in OPENROUTER_API_KEY or <data dir>/openrouter (set from the picker);
//               /api/v1/models, models that take tools, the most used first.
// Lists are kept with the CLIs' in models.json (setCatalog), refreshed in the background.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { DATA_DIR } from './paths.mjs';
import { catalog, setCatalog, findModel, isEffort } from './models.mjs';

export const GATEWAYS = ['ollama', 'openrouter'];
export const isGateway = p => GATEWAYS.includes(p);
export const gatewayOf = m => typeof m === 'string' ? GATEWAYS.find(g => m.startsWith(g + '/') && m.length > g.length + 1) || null : null;
// the id Claude Code sends: without the gateway in front
export const bareModel = m => gatewayOf(m) ? m.slice(gatewayOf(m).length + 1) : m;

const isWin = process.platform === 'win32';
const OR_API = 'https://openrouter.ai/api';
const KEY_FILE = path.join(DATA_DIR, 'openrouter');
const ollamaUrl = () => { const h = (process.env.OLLAMA_HOST || '127.0.0.1:11434').replace(/\/+$/, ''); return /^https?:\/\//.test(h) ? h : 'http://' + h.replace(/^0\.0\.0\.0/, '127.0.0.1'); };
// Claude Code and the tools it sends need room: below this a run is cut off mid-work
export const MIN_CTX = 32768;
// what we ask `ollama serve` for when we start it (Ollama's own advice for coding tools: 64k+)
const SERVE_CTX = '65536';

// ------------------------------------------------------------------ OpenRouter key
export function openRouterKey() {
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY.trim();
  try { return fs.readFileSync(KEY_FILE, 'utf8').trim() || null; } catch { return null; }
}
// Saves a key the user pasted in the picker, after OpenRouter accepted it. '' forgets it.
export async function setOpenRouterKey(key, { check = checkKey } = {}) {
  key = String(key || '').trim();
  if (!key) { try { fs.rmSync(KEY_FILE, { force: true }); } catch {} return { ok: true, connected: !!openRouterKey() }; }
  if (key.length > 200 || /\s/.test(key)) return { error: 'That does not look like an OpenRouter key.' };
  const why = await check(key);
  if (why) return { error: why };
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(KEY_FILE, key, { mode: 0o600 });
  listed.openrouter = 0;
  await refreshGateway('openrouter').catch(() => {});
  return { ok: true, connected: true };
}
async function checkKey(key) {
  try {
    const r = await fetch(OR_API + '/v1/key', { headers: { authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(15e3) });
    return r.ok ? null : r.status === 401 || r.status === 403 ? 'OpenRouter refused that key.' : 'OpenRouter answered ' + r.status + '; try again.';
  } catch { return 'Could not reach OpenRouter; try again.'; }
}

// ------------------------------------------------------------------ is it here
let bin = null; // { at, v }
function ollamaBin() {
  if (process.env.CODETYCOON_OLLAMA) return process.env.CODETYCOON_OLLAMA;
  if (bin && Date.now() - bin.at < 60e3) return bin.v;
  let v = null;
  try { v = execFileSync(isWin ? 'where' : 'which', ['ollama'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).split(/\r?\n/).find(Boolean) || null; } catch {}
  if (!v && isWin && process.env.LOCALAPPDATA) { const p = path.join(process.env.LOCALAPPDATA, 'Programs', 'Ollama', 'ollama.exe'); if (fs.existsSync(p)) v = p; }
  bin = { at: Date.now(), v };
  return v;
}
// the gateways a task can pick from now (Claude Code must be there to run them)
export function gatewaysHere() {
  const out = [];
  if (ollamaBin() || catalog('ollama') || process.env.OLLAMA_HOST) out.push('ollama');
  if (openRouterKey()) out.push('openrouter');
  return out;
}

// ------------------------------------------------------------------ the lists
const per1M = s => { const n = Number(s); return Number.isFinite(n) && n >= 0 ? Math.round(n * 1e12) / 1e6 : null; };
const kTok = n => n >= 1e6 ? Math.round(n / 1e5) / 10 + 'M' : Math.round(n / 1000) + 'k';
const usd = n => n == null ? '?' : n === 0 ? '0' : n < 0.1 ? n.toFixed(3).replace(/0+$/, '') : n < 10 ? n.toFixed(2).replace(/\.?0+$/, '') : String(Math.round(n));

// Ollama's /api/tags: a model without "tools" can't drive Claude Code (an older Ollama doesn't
// say, so those stay). ctx: the most the model takes; what it runs at is checked before a run.
export function parseOllama(j) {
  const list = Array.isArray(j?.models) ? j.models : [];
  return list.filter(m => m?.name && (!Array.isArray(m.capabilities) || m.capabilities.includes('tools'))).map(m => {
    const d = m.details || {}, cloud = !!m.remote_host || /:cloud$|-cloud$/.test(m.name), ctx = Number(d.context_length) || null;
    return { id: 'ollama/' + m.name, label: m.name, desc: [cloud ? 'Ollama cloud' : d.parameter_size, ctx ? kTok(ctx) + ' context' : null].filter(Boolean).join(' · ') || null,
      efforts: [], effort: null, more: false, ctx, cloud };
  });
}
// OpenRouter's /api/v1/models, asked for tools and sorted by use: the top ones in the picker, the
// rest behind "older models". Models too small for Claude Code's prompt are left out.
const TOP = 12;
export function parseOpenRouter(j) {
  const list = (Array.isArray(j?.data) ? j.data : []).filter(m => m?.id && /^[\w.:\/~-]{1,70}$/.test(m.id) && (m.context_length || 0) >= MIN_CTX
    && (!Array.isArray(m.supported_parameters) || m.supported_parameters.includes('tools')) && Number(m.pricing?.prompt) >= 0);
  return list.map((m, i) => {
    const inp = per1M(m.pricing?.prompt), out = per1M(m.pricing?.completion), read = per1M(m.pricing?.input_cache_read), write = per1M(m.pricing?.input_cache_write);
    const efforts = (m.reasoning?.supported_efforts || []).filter(isEffort).map(id => ({ id, desc: null }));
    return { id: 'openrouter/' + m.id, label: String(m.name || m.id).replace(/^[^:]{1,40}:\s*/, '') || m.id,
      desc: `${m.id} · $${usd(inp)} / $${usd(out)} per M · ${kTok(m.context_length)} context`, efforts: fillWords(efforts),
      effort: isEffort(m.reasoning?.default_effort) && efforts.some(e => e.id === m.reasoning.default_effort) ? m.reasoning.default_effort : null,
      more: i >= TOP, ctx: m.context_length, out: m.top_provider?.max_completion_tokens || null, price: inp == null || out == null ? null : [inp, out, read ?? inp * 0.1, write ?? inp * 1.25] };
  });
}
const WORDS = { none: 'No reasoning', minimal: 'Barely any reasoning', low: 'Fast and cheap', medium: 'Balances speed and depth', high: 'Thinks longer', xhigh: 'Thinks much longer', max: 'As deep as the model goes' };
const fillWords = l => l.map(e => ({ id: e.id, desc: e.desc || WORDS[e.id] || e.id }));

const TTL = 30 * 60e3, listed = { ollama: 0, openrouter: 0 }, going = {};
async function getJson(url, headers = {}, ms = 8e3) {
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(url + ' answered ' + r.status);
  return r.json();
}
export function refreshGateway(g) {
  if (process.env.CODETYCOON_MODEL_LIST === '0') return Promise.resolve();
  if (going[g]) return going[g];
  if (Date.now() - listed[g] < (catalog(g) ? TTL : 60e3)) return Promise.resolve();
  listed[g] = Date.now();
  const p = (g === 'ollama'
    ? getJson(ollamaUrl() + '/api/tags', {}, 3e3).then(parseOllama)
    : getJson(OR_API + '/v1/models?supported_parameters=tools&sort=top-weekly', openRouterKey() ? { authorization: 'Bearer ' + openRouterKey() } : {}, 20e3).then(parseOpenRouter))
    // Ollama down: keep the last list (it starts when a task picks one); an empty one is kept too
    .then(models => setCatalog(g, models), () => {})
    .finally(() => { delete going[g]; });
  going[g] = p;
  return p;
}
export function refreshGateways() { for (const g of gatewaysHere()) refreshGateway(g).catch(() => {}); }
// What the picker says under a gateway with nothing to pick
export function gatewayNote(g) {
  if (g === 'ollama' && !catalog('ollama')) return 'No Ollama model that takes tools yet. Pull one (ollama pull qwen3.5), then open this again.';
  return null;
}

// ------------------------------------------------------------------ running
async function ollamaUp() {
  try { await getJson(ollamaUrl() + '/api/version', {}, 2e3); return true; } catch { return false; }
}
// Ollama installed but not running: start its server, with room for Claude Code's prompt
async function startOllama() {
  if (await ollamaUp()) return;
  const b = ollamaBin();
  if (!b) throw new Error('Ollama is not running at ' + ollamaUrl() + '. Start it, then try again.');
  const p = spawn(b, ['serve'], { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, OLLAMA_CONTEXT_LENGTH: process.env.OLLAMA_CONTEXT_LENGTH || SERVE_CTX } });
  p.on('error', () => {});
  p.unref();
  for (let i = 0; i < 30; i++) { await new Promise(r => setTimeout(r, 500)); if (await ollamaUp()) return; }
  throw new Error('Ollama did not start (' + b + ' serve). Start it, then try again.');
}
// Loads the model and reads the context it got: Ollama's default on a small GPU is 4k, and Claude
// Code's prompt alone is bigger, so such a run would only fail in confusing ways.
async function ollamaContext(name, fetchJson = (u, b) => fetch(u, { method: 'POST', body: JSON.stringify(b), signal: AbortSignal.timeout(180e3) }).then(r => r.json())) {
  await fetchJson(ollamaUrl() + '/api/generate', { model: name, keep_alive: '10m' });
  const ps = await getJson(ollamaUrl() + '/api/ps');
  return (ps.models || []).find(m => m.name === name || m.model === name)?.context_length || null;
}
export const ctxNote = (name, ctx) => `Ollama runs ${name} with a ${kTok(ctx)} context, too small for a coding session (Claude Code's prompt alone is about 25k). Set the context length to 64k or more (Ollama → Settings → Context length, or OLLAMA_CONTEXT_LENGTH=65536 for ollama serve), then run the task again.`;

// What runClaude needs to run a gateway model: the model id Claude Code sends, the settings file
// that points it at the gateway (a --settings file outranks the user's own settings.json env, so a
// token there never goes to the gateway, and the key stays out of the command line), and env for the
// rest: every model tier and subagents on the same model, its real context and output limits.
export async function gatewayRun(g, id) {
  const model = bareModel(id), m = findModel(g, id);
  let ctx = m?.ctx || null;
  let auth;
  if (g === 'ollama') {
    await startOllama();
    if (!m?.cloud) {
      const got = await ollamaContext(model).catch(() => null);
      if (got && got < MIN_CTX) throw new Error(ctxNote(model, got));
      if (got) ctx = got;
    }
    auth = { ANTHROPIC_BASE_URL: ollamaUrl(), ANTHROPIC_AUTH_TOKEN: 'ollama' };
  } else {
    const key = openRouterKey();
    if (!key) throw new Error('No OpenRouter key. Add one in the model picker (or set OPENROUTER_API_KEY).');
    auth = { ANTHROPIC_BASE_URL: OR_API, ANTHROPIC_AUTH_TOKEN: key };
  }
  const file = path.join(DATA_DIR, `gateway-${g}.json`);
  const body = JSON.stringify({ env: { ...auth, ANTHROPIC_API_KEY: '' } });
  fs.mkdirSync(DATA_DIR, { recursive: true });
  let had = null; try { had = fs.readFileSync(file, 'utf8'); } catch {}
  if (had !== body) fs.writeFileSync(file, body, { mode: 0o600 });
  const out = Math.min(32000, m?.out || 32000, ctx ? Math.floor(ctx / 4) : 32000);
  const env = { ANTHROPIC_API_KEY: '', ANTHROPIC_DEFAULT_HAIKU_MODEL: model, ANTHROPIC_DEFAULT_SONNET_MODEL: model, ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    ANTHROPIC_DEFAULT_FABLE_MODEL: model, CLAUDE_CODE_SUBAGENT_MODEL: model, CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(out),
    ...(ctx ? { CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(ctx), CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(ctx) } : {}) };
  return { model, settings: file, env };
}

// What a run cost. Claude Code prices a model it doesn't know as if it were its own, so: Ollama
// is free, OpenRouter is its list price from the catalog, per model Claude Code used.
export function gatewayCost(g, j) {
  if (g === 'ollama') return 0;
  let sum = 0, known = false;
  for (const [name, u] of Object.entries(j?.modelUsage || {})) {
    const p = findModel(g, 'openrouter/' + name.replace(/\[1m\]$/i, ''))?.price;
    if (!p) continue;
    known = true;
    sum += ((u.inputTokens || 0) * p[0] + (u.outputTokens || 0) * p[1] + (u.cacheReadInputTokens || 0) * p[2] + (u.cacheCreationInputTokens || 0) * p[3]) / 1e6;
  }
  return known ? sum : j?.total_cost_usd || 0;
}
export const _test = { ollamaContext };
