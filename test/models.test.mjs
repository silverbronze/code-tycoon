// Models and effort levels as the CLIs' own pickers list them (server/models.mjs), what a picked
// level becomes on the command line (llm.mjs), and how a choice reads (modelchoice.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { listClaude, parseCodex, parseGemini, codexConfig, clampEffort, setCatalog, findModel } = await import('../server/models.mjs');
const { modelChoices, modelFor, effortArgs, effectiveModel, defaultModel } = await import('../server/llm.mjs');
const { choiceLabel, effortBar, stepAt, stepKey, runsAt, usualModel, parseRemembered } = await import('../web/src/modelchoice.ts');

const fake = fileURLToPath(new URL('./fixtures/fake-claude-list.mjs', import.meta.url));
const ids = l => l.map(e => e.id);
const CODEX = JSON.stringify({ models: [
  { slug: 'gpt-5.6-luna', priority: 4, visibility: 'list', default_reasoning_level: 'medium', supported_reasoning_levels: [{ effort: 'low', description: 'Fast' }, { effort: 'medium', description: 'Balanced' }] },
  { slug: 'gpt-6-luna', priority: 2, visibility: 'list', description: 'Fast model', default_reasoning_level: 'medium', supported_reasoning_levels: ['low', 'medium', 'high', 'xhigh', 'max'].map(effort => ({ effort, description: effort + ' words' })) },
  { slug: 'gpt-5.6-terra', priority: 3, visibility: 'hide', default_reasoning_level: 'medium', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'ultra' }] },
] });

test('Claude Code: the list, the levels and each model’s default come from its handshake', async () => {
  const list = await listClaude([process.execPath, fake], { effortLevel: 'xhigh', modelSettings: { 'claude-opus-5-5': { effortLevel: 'low' } }, hooks: { Stop: [] } });
  assert.deepEqual(list.map(m => [m.id, m.alias, m.effort, m.more]), [
    ['claude-opus-5-5', 'opus', 'low', false], ['claude-sonnet-5-5', 'sonnet', 'xhigh', false], ['claude-haiku-4-5-20251001', 'claude-haiku-4-5-20251001', null, true]]);
  assert.deepEqual(ids(list[0].efforts), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(list[2].efforts, [], 'a model without effort support offers no level');
  await assert.rejects(listClaude([process.execPath, '-e', 'process.exit(1)']), /no model list/);
});

test('Codex: its catalogue in its order, hidden ones marked, the level from config.toml', () => {
  const list = parseCodex(CODEX);
  assert.deepEqual(list.map(m => [m.id, m.hidden, m.effort]), [['gpt-6-luna', false, 'medium'], ['gpt-5.6-terra', true, 'low'], ['gpt-5.6-luna', false, 'medium']]);
  assert.equal(list[0].efforts[2].desc, 'high words');
  assert.deepEqual(parseCodex(CODEX, { effort: 'high' }).map(m => m.effort), ['high', 'low', 'medium'], 'lowered to what each model takes');
  // only the top-level keys, never a profile's or a server's
  assert.deepEqual(codexConfig('model = "gpt-6-luna"\nmodel_reasoning_effort = "high"\n[profiles.x]\nmodel_provider = "other"\n'), { model: 'gpt-6-luna', effort: 'high', provider: null });
});

test('Gemini CLI: its list, with no effort levels', () => {
  const list = parseGemini('Loaded.\n' + JSON.stringify([{ modelId: 'auto', name: 'Auto', description: 'Let it decide' }, { modelId: 'gemini-3.1-pro-preview-customtools', name: 'gemini-3.1-pro-preview' }]));
  setCatalog('gemini', list);
  assert.deepEqual(modelChoices([], 'gemini').map(m => [m.id, m.label, m.efforts.length]), [['auto', 'Auto', 0], ['gemini-3.1-pro-preview-customtools', 'Gemini 3.1 Pro Preview', 0]]);
  assert.deepEqual(effortArgs('gemini', 'auto', 'high'), []);
});

test('before a CLI has answered, the built-in models and levels stand in', () => {
  const opus = modelChoices(['claude-opus-5-5', 'claude-old-1-0'], 'claude');
  assert.ok(opus.some(m => m.id === 'claude-old-1-0'), 'models seen in sessions are offered too');
  assert.ok(ids(opus[0].efforts).includes('max'));
  assert.deepEqual(effortArgs('claude', null, 'high'), ['--effort', 'high']);
});

// regression: the built-in Codex default (gpt-6.1-sol) is refused on a ChatGPT account, so every
// Codex run without a picked model failed
test('Codex runs only models the account offers', () => {
  assert.equal(modelFor(null, 'codex'), 'gpt-6.1-sol', 'no list yet: the built-in default');
  setCatalog('codex', parseCodex(CODEX));
  assert.equal(modelFor(null, 'codex'), 'gpt-6-luna');
  assert.equal(modelFor('map', 'codex'), 'gpt-6-luna');
  assert.equal(modelFor('gpt-6.1-sol', 'codex'), 'gpt-6-luna', 'an old session’s model the account lost');
  assert.equal(modelFor('gpt-5.6-terra', 'codex'), 'gpt-5.6-terra', 'hidden models still run by name');
  assert.equal(modelFor('claude-opus-5-5', 'codex'), 'gpt-6-luna');
  assert.deepEqual(ids(modelChoices(['gpt-6.1-sol'], 'codex')), ['gpt-6-luna', 'gpt-5.6-luna'], 'the picker shows what Codex’s own does');
  // the user's own Codex default comes first
  const dir = path.join(os.homedir(), '.codex');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.toml'), 'model = "gpt-5.6-luna"\n');
  try { assert.equal(defaultModel('codex'), 'gpt-5.6-luna'); } finally { fs.rmSync(path.join(dir, 'config.toml')); }
});

test('a picked level goes to the CLI, lowered to what the model takes', () => {
  setCatalog('codex', parseCodex(CODEX));
  setCatalog('claude', [{ id: 'claude-opus-5-5', alias: 'opus', label: 'Opus 5.5', efforts: ['low', 'medium', 'high', 'max'].map(id => ({ id, desc: id })), effort: 'medium', more: false },
    { id: 'claude-haiku-4-5', alias: 'h', label: 'Haiku 4.5', efforts: [], effort: null, more: true }]);
  assert.deepEqual(effortArgs('claude', 'claude-opus-5-5', 'max'), ['--effort', 'max']);
  assert.deepEqual(effortArgs('claude', 'opus[1m]', 'xhigh'), ['--effort', 'high']);
  assert.deepEqual(effortArgs('claude', 'claude-haiku-4-5', 'high'), []);
  assert.deepEqual(effortArgs('codex', 'gpt-6-luna', 'high'), ['-c', 'model_reasoning_effort="high"']);
  assert.deepEqual(effortArgs('codex', 'gpt-6-luna', 'ultra'), ['-c', 'model_reasoning_effort="max"']);
  assert.deepEqual(effortArgs('codex', 'gpt-6-luna', null), [], 'nothing picked: the CLI’s own setting');
  assert.deepEqual(effortArgs('codex', 'gpt-6-luna', 'x" evil'), []);
  assert.equal(clampEffort('minimal', [{ id: 'medium' }, { id: 'low' }]), 'low');
  assert.equal(findModel('claude', 'opus[1m]').id, 'claude-opus-5-5');
  assert.equal(effectiveModel('opus[1m]', 'claude').effort, 'medium');
});

test('a choice reads as the model and the level it runs at', () => {
  const lv = (...a) => a.map(id => ({ id, desc: '' }));
  const opus = { id: 'o', label: 'Opus 5.5', prov: 'claude', efforts: lv('low', 'medium', 'high'), effort: 'medium' };
  const d = { models: [opus, { id: 'g', label: 'Auto', prov: 'gemini', efforts: [], effort: null }], groups: [], project: opus };
  assert.equal(choiceLabel(d, { model: 'o', effort: null }), 'Opus 5.5 · Medium');
  assert.equal(choiceLabel(d, { model: 'o', effort: 'high' }), 'Opus 5.5 · High');
  assert.equal(choiceLabel(d, { model: null, effort: 'low' }), 'Project’s model (Opus 5.5) · Low');
  assert.equal(choiceLabel(d, { model: 'g', effort: 'high' }), 'Auto');
  assert.equal(runsAt(d, { model: 'o', effort: 'max' }), 'high');
  const p = m => ({ tracked: true, model: m }), sonnet = { ...opus, label: 'Sonnet 5.5' };
  assert.equal(choiceLabel({ ...d, project: usualModel([p(opus), p(sonnet), p(opus)]) }, { model: null, effort: null }), 'Project’s model (mostly Opus 5.5)');
  assert.equal(usualModel([]), null);
  assert.deepEqual(parseRemembered('o', 'not json'), { model: 'o', efforts: {} });
});

test('the effort bar: one step per level, filled to the one it runs at; click, drag and keys pick a step', () => {
  const lv = (...a) => a.map(id => ({ id, desc: '' }));
  const opus = { id: 'o', label: 'Opus', prov: 'claude', efforts: lv('high', 'low', 'max', 'medium'), effort: 'medium' };
  const d = { models: [opus, { id: 'g', label: 'Auto', efforts: [] }, { ...opus, id: 'u', effort: null }], groups: [], project: opus };
  const bar = c => { const b = effortBar(d, c); return [b.levels.map(l => l.id).join(), b.n, b.def]; };
  assert.deepEqual(bar({ model: 'o', effort: null }), ['low,medium,high,max', 2, 2]);
  assert.deepEqual(bar({ model: 'o', effort: 'max' }), ['low,medium,high,max', 4, 2]);
  assert.deepEqual(bar({ model: 'u', effort: null }), ['low,medium,high,max', 0, 0], 'the CLI’s level is not known');
  assert.deepEqual(bar({ model: 'g', effort: 'max' }), ['', 0, 0]);
  assert.deepEqual([stepAt(-0.1, 4), stepAt(0, 4), stepAt(0.26, 4), stepAt(1, 4), stepAt(2, 4)], [1, 1, 2, 4, 4]);
  assert.deepEqual([stepKey('ArrowRight', 2, 4), stepKey('ArrowRight', 4, 4), stepKey('ArrowLeft', 1, 4), stepKey('End', 1, 4), stepKey('a', 1, 4)], [3, 4, 1, 4, null]);
});
