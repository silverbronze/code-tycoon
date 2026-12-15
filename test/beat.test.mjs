// The fade on running labels (web/src/beat.ts, `vz-beat` in styles.css).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { onBeat } from '../web/src/beat.ts';

test('a redrawn running label goes on with the shared fade instead of starting over', () => {
  const beat = { animationName: 'vz-beat', startTime: 5321 }, other = { animationName: 'blink', startTime: 5321 };
  const target = { getAnimations: () => [beat, other] };
  onBeat({ animationName: 'blink', target });
  assert.equal(beat.startTime, 5321, 'another animation starting changes nothing');
  onBeat({ animationName: 'vz-beat', target });
  assert.equal(beat.startTime, 0);
  assert.equal(other.startTime, 5321);
});

test('labels of running work fade, finished and waiting ones stay still', () => {
  const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  const sel = css.match(/([^{}]+)\{ animation: vz-beat/)?.[1] ?? '';
  for (const c of ['.state.working', '.bd-state:is(.running', '.ph-tstate:is(.running', '.an-state.working']) assert.ok(sel.includes(c), c);
  assert.doesNotMatch(sel, /done|queued|needs-you|paused|idle/);
});
