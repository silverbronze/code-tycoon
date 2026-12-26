// The task box's nested model picker: models grouped by maker, one group per installed CLI,
// and the CLI a picked model runs on. Pure functions of llm.mjs; no CLI runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { modelGroups, isPickable, providerOf, prettyModel } = await import('../server/llm.mjs');

test('models come grouped by maker, one group per installed CLI, the default first', () => {
  const { models, groups } = modelGroups(['claude-opus-5-5', 'gpt-6-luna'], ['claude', 'codex']);
  assert.deepEqual(groups.map(g => [g.id, g.label, g.cli]), [['claude', 'Anthropic', 'Claude Code'], ['codex', 'OpenAI', 'Codex']]);
  const opus = models.find(m => m.id === 'claude-opus-5-5'), luna = models.find(m => m.id === 'gpt-6-luna');
  assert.deepEqual([opus.prov, opus.label], ['claude', 'Opus 5.5']);
  assert.deepEqual([luna.prov, luna.label], ['codex', 'Luna (GPT-6)']);
  // a model seen once is listed only in its own maker's group, once
  assert.equal(models.filter(m => m.id === 'claude-opus-5-5').length, 1);
  assert.ok(!models.some(m => m.prov === 'gemini'), 'no group for a CLI that is not installed');
  // groups follow the given order: the default CLI's models first
  assert.equal(models[0].prov, 'claude');
});

test('a model is pickable only when its CLI is installed', () => {
  assert.equal(providerOf('gpt-6-luna'), 'codex');
  assert.equal(providerOf('claude-opus-5-5'), 'claude');
  assert.equal(providerOf('gemini-3.8-flash'), 'gemini');
  assert.equal(providerOf('llama-9'), null);
  assert.ok(isPickable('gpt-6-luna', ['claude', 'codex']));
  assert.ok(!isPickable('gpt-6-luna', ['claude']));
  assert.ok(!isPickable('gemini-3.8-flash', ['claude', 'codex']));
  assert.ok(!isPickable('rm -rf /', ['claude', 'codex', 'gemini']));
  assert.ok(!isPickable(null, ['claude']));
});

test('model names read like the makers write them', () => {
  assert.equal(prettyModel('gpt-6.1-sol'), 'Sol (GPT-6.1)');
  assert.equal(prettyModel('gemini-3.5-flash-lite'), 'Gemini 3.5 Flash Lite');
  assert.equal(prettyModel('sonnet'), 'Sonnet');
});

test('the CLI its user picked goes first, as long as it is installed', async () => {
  const fs = await import('node:fs'), path = await import('node:path');
  const { provider, providersChanged, CLI_FILE } = await import('../server/llm.mjs');
  const had = process.env.CODETYCOON_LLM, codex = process.env.CODETYCOON_CODEX;
  delete process.env.CODETYCOON_LLM;
  fs.mkdirSync(path.dirname(CLI_FILE), { recursive: true });
  fs.writeFileSync(CLI_FILE, 'codex\n');
  try {
    process.env.CODETYCOON_CODEX = process.execPath; providersChanged();
    assert.equal(provider(), 'codex');
    fs.writeFileSync(CLI_FILE, 'something else'); providersChanged();
    assert.notEqual(provider(), 'something else');
  } finally {
    fs.rmSync(CLI_FILE); providersChanged();
    if (had == null) delete process.env.CODETYCOON_LLM; else process.env.CODETYCOON_LLM = had;
    if (codex == null) delete process.env.CODETYCOON_CODEX; else process.env.CODETYCOON_CODEX = codex;
  }
});
