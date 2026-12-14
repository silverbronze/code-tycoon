// The next prompt from a session's page (server/handoff.mjs): continue the session or start a
// fresh one with a brief, and how Auto decides.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideRule, refersBack, digest, fallbackBrief, handoffPrompt } from '../server/handoff.mjs';
import { parseConversation } from '../server/conversation.mjs';

const L = o => JSON.stringify(o);

test('a prompt that needs the conversation behind it refers back', () => {
  for (const p of ['yes', 'do it', '2', 'why did you change the router?', 'Go with the second option please, and add tests', 'that error is back after the restart, look again'])
    assert.equal(refersBack(p), true, p);
  for (const p of ['Add a dark mode toggle to the settings page, stored in localStorage', 'Write a README section about installing on Linux'])
    assert.equal(refersBack(p), false, p);
});

test('Auto: pointing back continues; a big, compacted or cold context starts fresh; a small one continues', () => {
  const long = 'Add a dark mode toggle to the settings page, stored in localStorage';
  assert.equal(decideRule({ prompt: 'do it', ctx: 400e3 }).mode, 'continue');
  assert.equal(decideRule({ prompt: long, ctx: 200e3 }).mode, 'fresh');
  assert.equal(decideRule({ prompt: long, ctx: 60e3, compactions: 1 }).mode, 'fresh');
  const cold = decideRule({ prompt: long, ctx: 80e3, gapMs: 2 * 3600e3, ttl: 3600e3 });
  assert.equal(cold.mode, 'fresh');
  assert.match(cold.why, /cache expired/);
  assert.equal(decideRule({ prompt: long, ctx: 12e3 }).mode, 'continue');
  // a session that can't be resumed is always fresh, even when the prompt points back
  assert.equal(decideRule({ prompt: 'do it', canResume: false }).mode, 'fresh');
});

test('Auto: with no clear signal the default is fresh, and it says it is not sure', () => {
  const d = decideRule({ prompt: 'Add a dark mode toggle to the settings page, stored in localStorage', ctx: 80e3, gapMs: 60e3, ttl: 3600e3 });
  assert.deepEqual([d.mode, d.sure], ['fresh', false]);
});

test('the digest keeps the first prompt and the newest part when the conversation is long', () => {
  const msgs = [{ k: 'user', text: 'FIRST goal' }, ...Array.from({ length: 400 }, (_, i) => ({ k: 'text', text: 'reply ' + i + ' ' + 'x'.repeat(200) })), { k: 'text', text: 'LAST words' }];
  const d = digest(msgs, 5000);
  assert.ok(d.length <= 5000);
  assert.match(d, /FIRST goal/);
  assert.match(d, /LAST words/);
  assert.match(d, /left out/);
});

test('the fallback brief holds the prompts, the last answer and the files written', () => {
  const b = fallbackBrief([{ k: 'user', text: 'Fix login' }, { k: 'text', text: 'checking', mid: true }, { k: 'tool', name: 'Edit', title: 'a.ts' }, { k: 'text', text: 'Fixed it in a.ts' }],
    { written: ['src/a.ts'] });
  assert.match(b, /Fix login/);
  assert.match(b, /Fixed it in a\.ts/);
  assert.doesNotMatch(b, /checking/);
  assert.match(b, /src\/a\.ts/);
});

test('a fresh session\'s first prompt reads back as a folded brief plus the user\'s prompt', () => {
  const text = handoffPrompt({ sid: 'abc-123', title: 'Fix "login"', brief: '## Goal\nFix login', facts: { project: 'p', cwd: '/home/x/p', transcripts: ['/home/x/t.jsonl'], dirty: [] }, prompt: 'Now add tests' });
  assert.match(text, /\/home\/x\/t\.jsonl/);
  const m = parseConversation([
    L({ type: 'user', timestamp: '2026-12-01T10:00:00Z', message: { role: 'user', content: text } }),
    L({ type: 'assistant', timestamp: '2026-12-01T10:00:01Z', message: { id: 'a', content: [{ type: 'text', text: 'On it.' }] } }),
  ]);
  assert.equal(m[0].k, 'handoff');
  assert.equal(m[0].from, 'abc-123');
  assert.equal(m[0].text, 'Now add tests');
  assert.match(m[0].brief, /## Goal/);
  assert.equal(m[1].mid, undefined);
});
