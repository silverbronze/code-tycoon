// API list prices in USD per million tokens, used for an API-equivalent cost
// estimate (a subscription plan is not billed per token).
// Anthropic: [input, output, cache read]; cache writes cost 1.25x input (5 min) or 2x (1 hour).
const P = {
  'claude-fable-5-1': [10, 50, 0.25], 'claude-mythos-5-1': [10, 50, 0.25], 'claude-fable-5': [10, 50, 1],
  'claude-opus-5-5': [4, 20, 0.2], 'claude-opus-5': [5, 25], 'claude-opus-4-8': [5, 25], 'claude-opus-4-7': [5, 25], 'claude-opus-4-6': [5, 25],
  'claude-sonnet-5-5': [2, 10, 0.2], 'claude-sonnet-5': [2, 10], 'claude-sonnet-4-6': [3, 15],
  'claude-haiku-5-5': [0.1, 0.5], 'claude-haiku-4-5': [1, 5],
};
const FAMILY = [[/fable|mythos/, P['claude-fable-5-1']], [/opus/, P['claude-opus-5-5']], [/sonnet/, P['claude-sonnet-5-5']], [/haiku/, P['claude-haiku-5-5']]];

// OpenAI (Codex), standard tier, from developers.openai.com/api/docs/pricing (2026-11-08):
// [input, output, cached input, long]. Cache writes are taken at the 30-minute rate (1.25x input).
// long: one request over 272k input tokens costs 2x input (and cached input) and 1.5x output.
const O = {
  'gpt-6-astra': [10, 50, 1, 1], 'gpt-6.1-sol': [2, 10, 0.1, 1], 'gpt-6.1-terra': [1, 5, 0.05, 1], 'gpt-6-luna': [0.1, 0.5, 0.01, 1],
  'gpt-6-sol': [2, 10, 0.2, 1], 'gpt-5.6-sol': [4, 20, 0.4, 1], 'gpt-5.6-terra': [2, 12, 0.2, 1], 'gpt-5.6-luna': [0.2, 1.2, 0.02, 1],
  'gpt-5.5': [5, 30, 0.5, 1], 'gpt-5.5-pro': [30, 180, 30, 1], 'gpt-5.4': [2.5, 15, 0.25, 1], 'gpt-5.4-pro': [30, 180, 30, 1],
  'gpt-5.4-mini': [0.75, 4.5, 0.075], 'gpt-5.4-nano': [0.2, 1.25, 0.02], 'gpt-5.2': [1.75, 14, 0.175], 'gpt-5.2-pro': [21, 168, 21],
  'gpt-5.1': [1.25, 10, 0.125], 'gpt-5': [1.25, 10, 0.125], 'gpt-5-mini': [0.25, 2, 0.025], 'gpt-5-nano': [0.05, 0.4, 0.005], 'gpt-5-pro': [15, 120, 15],
};
const O_FAMILY = [[/astra/, O['gpt-6-astra']], [/terra/, O['gpt-6.1-terra']], [/luna/, O['gpt-6-luna']], [/sol/, O['gpt-6.1-sol']],
  [/-nano\b/, O['gpt-5-nano']], [/-mini\b/, O['gpt-5-mini']]];
const LONG = 272e3;

// Google (Gemini CLI), paid tier standard, from ai.google.dev/gemini-api/docs/pricing (2026-12-11):
// [input, output (thinking included), cached input, long]. long: past 200k prompt tokens Pro costs
// 2x input and 1.5x output. Gemini 3.8 Flash doubles on 2027-01-01 ($1.50 / $7.50 / $0.15).
const G = {
  // Gemini 4: cloud.google.com/vertex-ai/generative-ai/pricing, standard, global (2026-12-25)
  'gemini-4-neon': [3, 15, 0.15], 'gemini-4-hydrogen': [1.5, 7.5, 0.075], 'gemini-4-carbon': [4, 20, 0.2], 'gemini-4-argon': [4, 20, 0.2],
  'gemini-3.8-flash': [0.75, 3.75, 0.075], 'gemini-3.5-flash-lite': [0.3, 2.5, 0.03],
  'gemini-3.1-pro-preview': [2, 12, 0.2, 200e3], 'gemini-3-flash-preview': [0.5, 3, 0.05],
  'gemini-2.5-pro': [1.25, 10, 0.125, 200e3], 'gemini-2.5-flash': [0.3, 2.5, 0.03], 'gemini-2.5-flash-lite': [0.1, 0.4, 0.01],
};
const G_FAMILY = [[/flash-lite/, G['gemini-3.5-flash-lite']], [/flash/, G['gemini-3.8-flash']], [/pro/, G['gemini-3.1-pro-preview']]];

export function rates(model) {
  // a model run by OpenCode costs what its maker asks; its own free ones are free
  if (/^opencode\/.*free$/i.test(model || '')) return null;
  const m = String(model || '').toLowerCase().replace(/^(?:opencode\/(?:.+\/)?|antigravity\/)/, '').replace(/-\d{8}$/, '').replace(/-\d{4}-\d{2}-\d{2}$/, '').replace(/\[.*\]$/, '');
  if (/^gemini-/.test(m)) {
    const base = m.replace(/-customtools$/, '');
    return G[m] || G[base] || G_FAMILY.find(([re]) => re.test(m))?.[1] || null;
  }
  if (/^(gpt-|o\d)/.test(m)) {
    // Codex variants cost what their base model costs: gpt-5.1-codex -> gpt-5.1, gpt-5.1-codex-mini -> mini
    const base = m.replace(/-codex(-max)?$/, '').replace(/-codex-/, '-');
    return O[m] || O[base] || O_FAMILY.find(([re]) => re.test(m))?.[1] || null;
  }
  return P[m] || FAMILY.find(([re]) => re.test(m))?.[1] || null;
}

// u: a transcript `message.usage` object (Codex usage is mapped to the same fields).
// perRequest: u is one API request, so the long-context rate can apply; a sum over many is not.
export function costOf(model, u, { perRequest = true } = {}) {
  // OpenCode says what a request cost; $0 is a subscription or a free model, priced as the others are
  if (u?.cost_usd > 0) return u.cost_usd;
  const r = rates(model); if (!r || !u) return 0;
  let [inp, out, read = inp * 0.1] = r;
  const w1h = u.cache_creation?.ephemeral_1h_input_tokens || 0;
  const w5m = (u.cache_creation_input_tokens || 0) - w1h;
  // r[3]: 1 = OpenAI's long-context step, a number = that model's own threshold
  if (r[3] && perRequest && (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) > (r[3] > 1 ? r[3] : LONG)) {
    inp *= 2; read *= 2; out *= 1.5;
  }
  return ((u.input_tokens || 0) * inp + (u.output_tokens || 0) * out + (u.cache_read_input_tokens || 0) * read
    + Math.max(0, w5m) * inp * 1.25 + w1h * inp * 2) / 1e6;
}
