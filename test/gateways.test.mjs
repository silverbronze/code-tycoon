// Ollama and OpenRouter in the model picker (server/gateways.mjs): their lists, their ids, and
// how a task on one runs: on Claude Code, pointed at the gateway. No network, no CLI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const { parseOllama, parseOpenRouter, gatewayOf, bareModel, gatewayRun, gatewayCost, setOpenRouterKey, openRouterKey, MIN_CTX } = await import('../server/gateways.mjs');
const { setCatalog } = await import('../server/models.mjs');
const { providerOf, isPickable, modelGroups, modelFor, effortArgs, isModelFor, onClaude } = await import('../server/llm.mjs');
const { DATA_DIR } = await import('../server/paths.mjs');
const { noEffortNote } = await import('../web/src/modelchoice.ts');

const OLLAMA = { models: [
  { name: 'qwen3.5:9b', details: { parameter_size: '9B', context_length: 262144 }, capabilities: ['completion', 'tools', 'thinking'] },
  { name: 'nomic-embed-text:latest', details: {}, capabilities: ['embedding'] },
  { name: 'glm-5.3-flash:cloud', remote_host: 'https://ollama.com:443', details: { context_length: 1048576 }, capabilities: ['completion', 'tools'] },
] };
const OR = { data: [
  { id: 'qwen/qwen4-35b-a3b', name: 'Qwen: Qwen4 35B A3B', context_length: 1000000, pricing: { prompt: '0.00000003', completion: '0.0000002' }, top_provider: { max_completion_tokens: 65536 },
    supported_parameters: ['tools', 'reasoning'], reasoning: { supported_efforts: ['xhigh', 'high', 'low', 'none'], default_effort: 'high' } },
  { id: 'anthropic/claude-opus-5.5', name: 'Anthropic: Claude Opus 5.5', context_length: 1000000, pricing: { prompt: '0.000004', completion: '0.00002', input_cache_read: '0.0000002', input_cache_write: '0.000005' }, supported_parameters: ['tools'] },
  { id: 'some/chat-only', name: 'Chat only', context_length: 128000, pricing: { prompt: '0', completion: '0' }, supported_parameters: ['temperature'] },
  { id: 'tiny/ctx', name: 'Tiny', context_length: 8192, pricing: { prompt: '0', completion: '0' }, supported_parameters: ['tools'] },
  { id: 'openrouter/auto', name: 'Auto Router', context_length: 2000000, pricing: { prompt: '-1', completion: '-1' }, supported_parameters: ['tools'] },
] };

test('Ollama: only models that take tools are offered, ids say where they run', () => {
  const l = parseOllama(OLLAMA);
  assert.deepEqual(l.map(m => m.id), ['ollama/qwen3.5:9b', 'ollama/glm-5.3-flash:cloud']);
  assert.equal(l[0].ctx, 262144);
  assert.match(l[0].desc, /9B · 262k context/);
  assert.equal(l[1].cloud, true);
});

test('OpenRouter: tool models big enough for Claude Code, with prices and the levels they take', () => {
  const l = parseOpenRouter(OR);
  assert.deepEqual(l.map(m => m.id), ['openrouter/qwen/qwen4-35b-a3b', 'openrouter/anthropic/claude-opus-5.5']);
  const q = l[0];
  assert.equal(q.label, 'Qwen4 35B A3B');
  assert.deepEqual(q.efforts.map(e => e.id), ['xhigh', 'high', 'low', 'none']);
  assert.equal(q.effort, 'high');
  assert.match(q.desc, /\$0\.03 \/ \$0\.2 per M · 1M context/);
  assert.deepEqual(l[1].price, [4, 20, 0.2, 5]);
  assert.ok(l.every(m => m.ctx >= MIN_CTX));
});

test('a gateway model is pickable only when that gateway is here, and runs on Claude Code', () => {
  assert.equal(providerOf('ollama/qwen3.5:9b'), 'ollama');
  assert.equal(providerOf('openrouter/anthropic/claude-opus-5.5'), 'openrouter');
  // regression: an OpenRouter or Ollama model a session ran on must not be taken for Claude's or Codex's own
  assert.equal(providerOf('anthropic/claude-opus-5.5'), null);
  assert.equal(providerOf('gpt-oss:20b'), null);
  assert.equal(gatewayOf('ollama/'), null);
  assert.equal(bareModel('openrouter/qwen/qwen4-35b-a3b'), 'qwen/qwen4-35b-a3b');
  assert.ok(isPickable('ollama/qwen3.5:9b', ['claude', 'ollama']));
  assert.ok(!isPickable('ollama/qwen3.5:9b', ['claude']));
  assert.ok(!isPickable('openrouter/x; rm -rf /', ['claude', 'openrouter']));
  assert.ok(isModelFor('openrouter/~anthropic/claude-sonnet-latest', 'openrouter'));
  assert.ok(onClaude('ollama') && onClaude('openrouter') && !onClaude('codex'));
});

test('the picker groups gateway models under their own maker, with a note when Ollama has none', () => {
  setCatalog('ollama', parseOllama(OLLAMA));
  setCatalog('openrouter', parseOpenRouter(OR));
  const { models, groups, offer } = modelGroups([], ['claude', 'ollama', 'openrouter']);
  assert.deepEqual(groups.map(g => [g.id, g.label, g.cli]), [['claude', 'Anthropic', 'Claude Code'], ['ollama', 'Ollama', 'Claude Code'], ['openrouter', 'OpenRouter', 'Claude Code']]);
  assert.deepEqual(models.filter(m => m.prov === 'ollama').map(m => m.label), ['qwen3.5:9b', 'glm-5.3-flash:cloud']);
  assert.deepEqual(offer, []);
  assert.deepEqual(modelGroups([], ['claude']).offer, ['openrouter'], 'OpenRouter can be connected from the picker');
  assert.deepEqual(modelGroups([], ['codex']).offer, [], 'not without Claude Code to run it');
  // a model from another maker falls back to the gateway's first
  assert.equal(modelFor('claude-opus-5-5', 'ollama'), 'ollama/qwen3.5:9b');
  assert.deepEqual(effortArgs('openrouter', 'openrouter/qwen/qwen4-35b-a3b', 'medium'), ['--effort', 'low']);
  assert.deepEqual(effortArgs('ollama', 'ollama/qwen3.5:9b', 'high'), []);
  assert.match(noEffortNote('ollama', 'qwen3.5:9b'), /Ollama/);
});

test('an OpenRouter run: Claude Code pointed at OpenRouter, every tier on the model, the key only in a private settings file', async () => {
  setCatalog('openrouter', parseOpenRouter(OR));
  delete process.env.OPENROUTER_API_KEY;
  assert.deepEqual(await setOpenRouterKey('sk-or-bad', { check: async () => 'OpenRouter refused that key.' }), { error: 'OpenRouter refused that key.' });
  assert.equal(openRouterKey(), null);
  await assert.rejects(gatewayRun('openrouter', 'openrouter/qwen/qwen4-35b-a3b'), /No OpenRouter key/);
  process.env.CODETYCOON_MODEL_LIST = '0';
  assert.equal((await setOpenRouterKey('sk-or-good', { check: async () => null })).ok, true);
  const g = await gatewayRun('openrouter', 'openrouter/qwen/qwen4-35b-a3b');
  assert.equal(g.model, 'qwen/qwen4-35b-a3b');
  assert.equal(path.dirname(g.settings), DATA_DIR);
  assert.deepEqual(JSON.parse(fs.readFileSync(g.settings, 'utf8')).env, { ANTHROPIC_BASE_URL: 'https://openrouter.ai/api', ANTHROPIC_AUTH_TOKEN: 'sk-or-good', ANTHROPIC_API_KEY: '' });
  assert.equal(g.env.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'qwen/qwen4-35b-a3b');
  assert.equal(g.env.CLAUDE_CODE_SUBAGENT_MODEL, 'qwen/qwen4-35b-a3b');
  assert.equal(g.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS, '1000000');
  assert.ok(!JSON.stringify(g.env).includes('sk-or-good'), 'the key is not in the environment');
  // cost: OpenRouter's list price, not Claude Code's guess
  const j = { total_cost_usd: 9, modelUsage: { 'anthropic/claude-opus-5.5': { inputTokens: 1e6, outputTokens: 1e5, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } } };
  assert.equal(gatewayCost('openrouter', j), 6);
  assert.equal(gatewayCost('ollama', j), 0);
  assert.equal((await setOpenRouterKey('')).connected, false);
});
