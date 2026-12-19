// The phone's pickers as icons (web/src/pickicons.ts)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO } from './helpers.mjs';
import { makerOf, MAKER_ICON, PERM_ICON, NEXT_ICON } from '../web/src/pickicons.ts';
import { isIOS } from '../web/src/keyboard.ts';

test('a model shows the logo of the company that makes it', () => {
  assert.equal(makerOf('claude-opus-5-5', 'claude'), 'claude'); // Claude's own mark, not Anthropic's A (the user, 2026-12-19)
  assert.equal(makerOf('gpt-6.1-sol', 'codex'), 'openai');
  assert.equal(makerOf('gemini-3-pro', 'gemini'), 'google');
  // a gateway runs anyone's model: the id says whose
  assert.equal(makerOf('openrouter/anthropic/claude-sonnet-5', 'openrouter'), 'claude');
  assert.equal(makerOf('openrouter/openai/o3-mini', 'openrouter'), 'openai');
  assert.equal(makerOf('ollama/llama3.3', 'ollama'), 'meta');
  assert.equal(makerOf('ollama/qwen3-coder', 'ollama'), 'ollama');
  assert.equal(makerOf('openrouter/deepseek/deepseek-r1', 'openrouter'), 'openrouter');
  // the project's model: only its name may be known
  assert.equal(makerOf(null, null, 'Opus 5.5'), 'claude');
  assert.equal(makerOf(null, null, ''), 'other');
});

test('every mode and maker has an icon', () => {
  for (const m of ['manual', 'ask', 'plan', 'auto', 'full']) assert.match(PERM_ICON[m], /^<svg/);
  for (const m of ['auto', 'continue', 'fresh']) assert.match(NEXT_ICON[m], /^<svg/);
  for (const m of ['claude', 'openai', 'google', 'meta', 'mistral', 'ollama', 'openrouter', 'other']) assert.match(MAKER_ICON[m], /^<svg/);
});

// regression: on an iPhone the prompt box stood under the floating key/card/location strip over the keyboard
test('on iOS with the keyboard up the foot box stands above the floating strip', () => {
  const css = fs.readFileSync(path.join(REPO, 'web', 'src', 'taskpage.css'), 'utf8');
  assert.match(css, /\.ios\.kb-open \.tp-bar[^{]*\{[^}]*padding-bottom/);
});

test('iOS is told by its user agent, an iPad too', () => {
  assert.ok(isIOS('Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 Version/26.1 Mobile/15E148 Safari/604.1'));
  assert.ok(isIOS('Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) CriOS/140.0 Mobile/15E148 Safari/604.1'));
  assert.ok(isIOS('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.1 Safari/605.1.15', 5));
  assert.ok(!isIOS('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.1 Safari/605.1.15', 0));
  assert.ok(!isIOS('Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36', 5));
});
