// What each CLI's own model picker offers: the models, the effort levels each one takes and the
// level it runs at when none is picked. Asked from the CLI itself, so a new model or level shows
// up here when the CLI gets it, and an account sees only the models it can run:
//   Claude Code  the SDK handshake over stdin (initialize, then set_model + get_settings per
//                model for its default level); nothing is sent to a model
//   Codex        `codex debug models` (else ~/.codex/models_cache.json), defaults from config.toml
//   Gemini CLI   `gemini models list -o json`; it has no effort setting, so no levels
//   Antigravity  `agy models`: a line per model and level, put together again here
//   OpenCode     1.x `opencode models --verbose`, 2.x its own server for a moment (listOpencode)
// Kept in <data dir>/models.json and refreshed in the background: when the CLI or its settings
// file changes, and every few hours. Until the first answer llm.mjs uses its built-in list.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { CLAUDE_DIR, DATA_DIR } from './paths.mjs';

const FILE = path.join(DATA_DIR, 'models.json');
const CODEX_HOME = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const TTL = 6 * 3600e3, RETRY = 10 * 60e3, LIST_MS = 40e3;

// ------------------------------------------------------------------ effort levels
// weakest first; the order a level falls back along when a model does not take it
export const EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
// used where the CLI gives no words of its own
const WORDS = {
  none: 'No reasoning', minimal: 'Barely any reasoning', low: 'Fast and cheap, for simple tasks', medium: 'Balances speed and depth, for everyday tasks',
  high: 'Thinks longer, for complex problems', xhigh: 'Thinks much longer, for hard problems', max: 'As deep as the model goes, slowest and most expensive',
  ultra: 'Maximum reasoning with automatic task delegation',
};
const BUILT_IN = { claude: ['low', 'medium', 'high', 'xhigh', 'max'], codex: ['low', 'medium', 'high', 'xhigh'], gemini: [] };
export const isEffort = e => typeof e === 'string' && EFFORT_ORDER.includes(e);
const levels = list => (Array.isArray(list) ? list : []).map(x => typeof x === 'string' ? { id: x } : { id: x?.effort, desc: x?.description })
  .filter(x => isEffort(x.id)).map(x => ({ id: x.id, desc: String(x.desc || WORDS[x.id]).slice(0, 160) }));
export const builtInEfforts = prov => levels(BUILT_IN[prov]);

// The level a model really runs at for a wanted one: itself, else the nearest weaker level the
// model has, else its weakest (Claude Code's own rule). null: it takes no effort setting.
export function clampEffort(effort, efforts) {
  if (!isEffort(effort)) return null;
  const ids = efforts.map(e => e.id).sort((a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b));
  if (!ids.length) return null;
  return ids.filter(i => EFFORT_ORDER.indexOf(i) <= EFFORT_ORDER.indexOf(effort)).at(-1) || ids[0];
}

// ------------------------------------------------------------------ asking the CLIs
// cmd: [command, ...leading args]
function run(cmd, args, { cwd = os.tmpdir(), env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd[0], [...cmd.slice(1), ...args], { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, ...env } });
    const out = [];
    const timer = setTimeout(() => { p.kill(); reject(new Error('timed out')); }, LIST_MS);
    p.stdout.on('data', d => out.push(d));
    p.on('error', e => { clearTimeout(timer); reject(e); });
    p.on('close', code => { clearTimeout(timer); code ? reject(new Error('exited ' + code)) : resolve(Buffer.concat(out).toString('utf8')); });
  });
}

// Only the user's model and effort settings go along: their hooks and MCP servers must not
// start for a list.
export function listClaude(cmd, settings = {}) {
  const pass = {};
  for (const k of ['effortLevel', 'modelSettings', 'availableModels']) if (settings[k] != null) pass[k] = settings[k];
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence',
    '--setting-sources', 'project', '--strict-mcp-config', '--settings', JSON.stringify(pass)];
  return new Promise((resolve, reject) => {
    const p = spawn(cmd[0], [...cmd.slice(1), ...args], { cwd: os.tmpdir(), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
      env: { ...process.env, ...(settings.env || {}), CODETYCOON_INTERNAL: '1' } });
    let buf = '', n = 0, models = null, over = false;
    const waits = new Map();
    const end = e => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      for (const w of waits.values()) w(null);
      p.kill();
      // a list without every default level is still the list
      models ? resolve(models) : reject(e || new Error('no model list'));
    };
    const timer = setTimeout(() => end(new Error('timed out')), LIST_MS);
    const ask = request => new Promise(res => {
      if (over) return res(null);
      const id = 'ct' + ++n;
      waits.set(id, res);
      p.stdin.write(JSON.stringify({ type: 'control_request', request_id: id, request }) + '\n');
    });
    p.stdin.on('error', () => {});
    p.on('error', end);
    p.on('close', () => end());
    p.stdout.on('data', d => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
        let j; try { j = JSON.parse(buf.slice(0, i)); } catch { continue; }
        const r = j.type === 'control_response' && j.response;
        if (!r || !waits.has(r.request_id)) continue;
        waits.get(r.request_id)(r.subtype === 'success' ? r.response || {} : null);
        waits.delete(r.request_id);
      }
    });
    (async () => {
      const init = await ask({ subtype: 'initialize' });
      if (!Array.isArray(init?.models)) return end();
      const list = [];
      for (const m of init.models) {
        // "default" is another name for one of the others; the empty choice covers it
        if (m.value === 'default' || typeof m.value !== 'string') continue;
        const id = m.resolvedModel || m.value;
        if (list.some(x => x.id === id)) continue;
        list.push({ id, alias: m.value, label: m.displayName || null, desc: m.description || null, efforts: m.supportsEffort === false ? [] : levels(m.supportedEffortLevels), effort: null, more: !!m.overflow });
      }
      models = list;
      for (const m of list) {
        if (!m.efforts.length) continue;
        if (!await ask({ subtype: 'set_model', model: m.alias })) continue;
        const e = (await ask({ subtype: 'get_settings' }))?.applied?.effort;
        if (isEffort(e)) m.effort = e;
      }
      end();
    })();
  });
}

// the top-level string keys of config.toml we need, and no others: the file also holds tokens
export function codexConfig(text) {
  const top = String(text || '').split(/^\s*\[/m)[0], get = k => new RegExp(`^\\s*${k}\\s*=\\s*["']([^"'\\r\\n]+)["']`, 'm').exec(top)?.[1] || null;
  return { model: get('model'), effort: get('model_reasoning_effort'), provider: get('model_provider') };
}
export function readCodexConfig() {
  try { return codexConfig(fs.readFileSync(path.join(CODEX_HOME, 'config.toml'), 'utf8')); } catch { return codexConfig(''); }
}
export function parseCodex(json, conf = {}) {
  const list = JSON.parse(json)?.models;
  if (!Array.isArray(list) || !list.length) throw new Error('no model list');
  return list.filter(m => m?.slug).sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99)).map(m => {
    const efforts = levels(m.supported_reasoning_levels);
    return { id: m.slug, label: null, desc: m.description || null, efforts,
      effort: clampEffort(conf.effort || m.default_reasoning_level, efforts), more: false,
      // not in Codex's picker, but it runs when asked for by name
      hidden: !!m.visibility && m.visibility !== 'list' };
  });
}
async function listCodex(cmd) {
  const conf = readCodexConfig();
  try { return parseCodex(await run(cmd, ['debug', 'models']), conf); }
  catch { return parseCodex(fs.readFileSync(path.join(CODEX_HOME, 'models_cache.json'), 'utf8'), conf); }
}

export function parseGemini(text) {
  const list = JSON.parse(text.slice(Math.max(0, text.indexOf('['))));
  if (!Array.isArray(list) || !list.length) throw new Error('no model list');
  // name: the plain id when modelId is a variant of it ("gemini-3.1-pro-preview-customtools")
  return list.filter(m => m?.modelId).map(m => ({ id: m.modelId, label: m.modelId === 'auto' ? 'Auto' : null, as: /^gemini-/.test(m.name || '') ? m.name : null,
    desc: m.description || null, efforts: [], effort: null, more: false }));
}
// OpenCode runs anyone's models: "opencode/<provider>/<model>" here, its own id without the front. Its
// free ones and those of the provider set as default come first, the rest behind "more".
export function opencodeModels(list, def = null) {
  const seen = new Set(), out = [];
  for (const m of list) {
    const id = m.providerID && m.id ? m.providerID + '/' + m.id : null, caps = m.capabilities || {};
    // a task needs tools; image, speech and embedding models have none
    if (!id || seen.has(id) || (caps.tools ?? caps.toolcall) === false || (m.status && m.status === 'deprecated') || m.enabled === false) continue;
    seen.add(id);
    const cost = [].concat(m.cost || [])[0], free = m.providerID === 'opencode' && cost && !cost.input && !cost.output;
    const variants = Array.isArray(m.variants) ? m.variants.map(v => v.id) : Object.keys(m.variants || {});
    out.push({ id: 'opencode/' + id, label: m.name || m.id, desc: [m.providerID === 'opencode' ? 'OpenCode' : m.providerID, free ? 'free' : cost?.input ? `$${cost.input} in, $${cost.output} out per million tokens` : null].filter(Boolean).join(' · '),
      efforts: levels(variants), effort: null, more: false, at: Number(m.time?.released) || Date.parse(m.release_date) || 0, top: id === def ? 2 : free ? 1 : 0 });
  }
  out.sort((a, b) => b.top - a.top || b.at - a.at);
  return out.map(({ at, top, ...m }, i) => ({ ...m, more: i >= 12 }));
}
// `opencode models --verbose` (1.x): each id on a line, then its JSON
export function parseOpencode(text) {
  const out = [];
  for (const part of String(text).split(/^(?=[\w.-]+\/\S+\r?$)/m)) { const i = part.indexOf('{'); if (i > 0) try { out.push(JSON.parse(part.slice(i))); } catch {} }
  if (!out.length) throw new Error('no model list');
  return out;
}
const majors = new Map(); // executable + its time -> 1 | 2
export async function opencodeMajor(cmd) {
  const k = cmd.at(-1) + mtime(cmd.at(-1));
  if (!majors.has(k)) majors.set(k, Number(/(\d+)\.\d+\.\d+/.exec(await run(cmd, ['--version']))?.[1]) || 2);
  return majors.get(k);
}
async function listOpencode(cmd) {
  if (await opencodeMajor(cmd) < 2) return opencodeModels(parseOpencode(await run(cmd, ['models', '--verbose'])));
  // 2.x prints bare ids; names and levels come from its API. A server of our own on a free port, behind a
  // password nobody else knows, gone as soon as it has answered
  const password = randomUUID(), p = spawn(cmd[0], [...cmd.slice(1), 'serve', '--port', '0'], { cwd: os.tmpdir(), windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, OPENCODE_PASSWORD: password, OPENCODE_SERVER_PASSWORD: password } });
  try {
    const end = Date.now() + LIST_MS;
    const url = await new Promise((ok, no) => {
      let out = '';
      const t = setTimeout(() => no(new Error('timed out')), LIST_MS);
      p.on('error', no); p.on('close', () => no(new Error('opencode serve ended')));
      p.stdout.on('data', d => { out += d; const u = /listening on (http:\/\/\S+)/.exec(out)?.[1]; if (u) { clearTimeout(t); ok(u); } });
    });
    const get = async at => { const r = await fetch(url + at, { headers: { authorization: 'Basic ' + Buffer.from('opencode:' + password).toString('base64') }, signal: AbortSignal.timeout(10e3) }); return r.ok ? (await r.json()).data : null; };
    // it answers before it has read its providers: empty at first, then one provider after another, so the
    // list counts once it has stopped growing
    for (let n = 0, same = 0; Date.now() < end;) {
      const list = await get('/api/model').catch(() => null);
      same = list?.length && list.length === n ? same + 1 : 0; n = list?.length || 0;
      if (same >= 4) { const d = await get('/api/model/default').catch(() => null); return opencodeModels(list, d?.id ? d.providerID + '/' + d.id : null); }
      await new Promise(r => setTimeout(r, 500));
    }
    throw new Error('no model list');
  } finally { p.kill(); }
}
// "gemini-4-neon-high	Gemini 4 Neon (High)": one model with the levels it is listed at. Which of them it
// takes when none is named, the list does not say
export function parseAntigravity(text) {
  const by = new Map();
  for (const l of String(text).split(/\r?\n/)) {
    const m = /^([a-z\d][\w.-]*)(?:\t| {2,}| (?=[A-Z]))\s*(\S.*)$/.exec(l);
    if (!m) continue;
    const lv = /-(none|low|medium|high|xhigh|max)$/.exec(m[1])?.[1], id = 'antigravity/' + (lv ? m[1].slice(0, -lv.length - 1) : m[1]);
    if (!by.has(id)) by.set(id, { id, label: lv ? m[2].replace(/\s*\([^()]*\)\s*$/, '') : m[2].trim(), of: [] });
    if (lv) by.get(id).of.push(lv);
  }
  if (!by.size) throw new Error('no model list');
  return [...by.values()].map(({ of, ...m }, i) => ({ ...m, desc: null, efforts: levels(EFFORT_ORDER.filter(e => of.includes(e))), effort: null, more: i >= 8 }));
}
// Signed out, anything else it is asked for opens Google's sign-in page in the browser and waits: ask this first
export const antigravitySignedIn = cmd => run(cmd, ['login', '--status']).then(() => true, () => false);
const listAntigravity = async cmd => {
  if (!await antigravitySignedIn(cmd)) throw Object.assign(new Error('not signed in'), { signedOut: true });
  return parseAntigravity(await run(cmd, ['models']));
};
const listGemini = async cmd => parseGemini(await run(cmd, ['models', 'list', '-o', 'json']));

// ------------------------------------------------------------------ the kept lists
let store = null; // { [prov]: { at, sig, models } }
const load = () => { if (!store) { try { store = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { store = {}; } } return store; };
export function catalog(prov) { const m = load()[prov]?.models; return Array.isArray(m) && m.length ? m : null; }
export function setCatalog(prov, models, sig = '') {
  load()[prov] = { at: Date.now(), sig, models };
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(store)); } catch {}
}
// a model by its id or the CLI's short name for it, with or without "[1m]"
export function findModel(prov, id) {
  const m = String(id || '').replace(/\[1m\]$/i, '');
  return (m && catalog(prov)?.find(x => x.id === m || x.alias === m || x.as === m)) || null;
}

const mtime = f => { try { return Math.round(fs.statSync(f).mtimeMs); } catch { return 0; } };
const settingsOf = { claude: path.join(CLAUDE_DIR, 'settings.json'), codex: path.join(CODEX_HOME, 'config.toml'), gemini: null,
  antigravity: path.join(os.homedir(), '.gemini', 'antigravity-cli', 'settings.json'),
  // a provider signed in to or out of (1.x): other models
  opencode: path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'opencode', 'auth.json') };
const LIST = {
  claude: cmd => { let s = {}; try { s = JSON.parse(fs.readFileSync(settingsOf.claude, 'utf8')); } catch {} return listClaude(cmd, s); },
  codex: listCodex, gemini: listGemini, opencode: listOpencode, antigravity: listAntigravity,
};
const going = new Map(), failed = new Map();
// Ask the CLI again when its list is old. Resolves when the list is there (or the try failed);
// callers that only want it fresh next time don't wait. CODETYCOON_MODEL_LIST=0 turns it off.
export function refreshModels(prov, cmd) {
  if (process.env.CODETYCOON_MODEL_LIST === '0' || !cmd || !LIST[prov]) return Promise.resolve();
  if (going.has(prov)) return going.get(prov);
  const sig = [...cmd, mtime(cmd.at(-1)), settingsOf[prov] ? mtime(settingsOf[prov]) : 0,
    // another Codex login may offer other models
    prov === 'codex' ? mtime(path.join(CODEX_HOME, 'auth.json')) : 0].join('|'), have = load()[prov];
  if (have?.sig === sig && Date.now() - have.at < TTL) return Promise.resolve();
  if (Date.now() - (failed.get(prov) || 0) < RETRY) return Promise.resolve();
  const p = LIST[prov](cmd).then(models => { if (models.length) setCatalog(prov, models, sig); else failed.set(prov, Date.now()); }, e => { if (!e?.signedOut) failed.set(prov, Date.now()); }) // signed out: asked again as soon as somebody looks
    .finally(() => going.delete(prov));
  going.set(prov, p);
  return p;
}
