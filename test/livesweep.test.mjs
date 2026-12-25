// A session that reports through hooks is never marked idle by silence (a long command sends
// nothing), so one killed without SessionEnd stayed "Working" for the 2-hour open window.
// Its folder being gone is proof enough that it is over (server/live.mjs sweepLive()).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const { onHook, sessions, sweepLive } = await import('../server/live.mjs');

const start = (sid, cwd) => {
  onHook({ session_id: sid, cwd, hook_event_name: 'UserPromptSubmit', prompt: 'sleep 400' });
  onHook({ session_id: sid, cwd, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'sleep 400' }, tool_use_id: 'tu-' + sid });
};

// regression: a killed test session (folder deleted) showed Working on the board for 2 hours
test('a hook session whose folder is gone ends at the next sweep', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ct-live-'));
  start('gone-1', dir);
  assert.equal(sessions.get('gone-1').state, 'working');
  rmSync(dir, { recursive: true, force: true });
  sweepLive();
  assert.equal(sessions.get('gone-1').state, 'ended');
});

test('a quiet hook session whose folder is still there keeps working (a long command)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ct-live-'));
  start('long-1', dir);
  sessions.get('long-1').lastSeen = Date.now() - 30 * 60e3;
  sweepLive();
  assert.equal(sessions.get('long-1').state, 'working');
  rmSync(dir, { recursive: true, force: true });
});
