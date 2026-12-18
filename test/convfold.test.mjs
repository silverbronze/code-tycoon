// A conversation folded the way VS Code folds it (web/src/convfold.ts, server/boardprompt.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { foldTurns, finished, foldWords, makeFold, endWords, liveWords, keepRead, callArg, cutRows, resultWords, elapsed } from '../web/src/convfold.ts';
import { boardTurn, withoutReport } from '../server/boardprompt.mjs';
import { analyticsNote } from '../server/askanalytics.mjs';
import { parseConversation } from '../server/conversation.mjs';

let n = 0;
const T = (tool, title = '', x = {}) => ({ k: 'tool', ts: 1, id: 'i' + n++, tool, name: tool, title, input: '', out: 'ok', err: false, ...x });
const say = text => ({ k: 'text', ts: 1, text });

test('the calls between two messages become one line that says what they did', () => {
  const items = foldTurns([{ k: 'user', ts: 1, text: 'go' }, T('Read', 'a.ts'), T('Read', 'a.ts (lines 5-20)'), T('Read', 'b.ts'), T('Bash', 'Run tests'), say('Found it.'), T('Edit', 'a.ts', { add: 12, del: 3 }), say('Done.')], false);
  assert.deepEqual(items.map(i => i.kind === 'fold' ? i.fold.words : i.m.text), ['go', 'Read 2 files, ran a command', 'Found it.', 'Edited a file', 'Done.']);
  assert.deepEqual([items[3].fold.add, items[3].fold.del, items[3].fold.dot], [12, 3, 'ok']);
});

test('more than four kinds: the three that matter most, the rest as tools', () => {
  assert.equal(foldWords([T('Read', 'a'), T('Grep'), T('WebSearch'), T('Bash'), T('Edit', 'a')]), 'Read a file, ran a command, used 2 tools, edited a file');
});

test('a file it created and then edited counts once, as created', () => {
  assert.equal(foldWords([T('Write', 'n.ts', { created: true }), T('Edit', 'n.ts'), T('Edit', 'm.ts')]), 'Created a file, edited a file');
});

test('failures are named, and a command that exits with an error still ran', () => {
  const one = makeFold([T('Bash', '', { err: true, end: 'failed' })], 'k', false);
  assert.equal(one.words, 'Ran a command');
  assert.equal(one.dot, 'bad');
  assert.equal(endWords(one, one.ends[0]), 'failed');
  const two = makeFold([T('Read', 'x', { err: true, end: 'failed' }), T('Edit', 'x', { err: true, end: 'declined' })], 'k', false);
  assert.equal(two.words, 'Tried to read a file, tried to edit a file');
  assert.deepEqual(two.ends.map(e => endWords(two, e)), ['1 failed', '1 declined']);
});

test('a call without an answer runs while the session works, and was stopped otherwise', () => {
  const msgs = [T('Read', 'a'), T('Bash', '', { out: null })];
  const live = foldTurns(msgs, true)[0].fold, dead = foldTurns(msgs, false)[0].fold;
  assert.deepEqual([live.live, live.words, live.dot], ['Running a command…', '2 tool calls', 'live']);
  assert.deepEqual([dead.live, dead.words, dead.ends[0][1]], [null, 'Read a file', 'stopped']);
  // an earlier turn's unanswered call is not the one running now
  assert.equal(foldTurns([...msgs, say('x'), T('Read', 'b')], true)[0].fold.live, null);
  assert.equal(liveWords(T('Write')), 'Writing a file…');
});

// regression: a finished turn's last words read as one more step after all the work above them
test('a finished turn is the prompt, one line for its work, and its reply', () => {
  const user = text => ({ k: 'user', ts: 1, text });
  const msgs = [user('go'), T('Read', 'a.ts'), say('Looking.'), T('Edit', 'a.ts', { add: 4 }), T('Bash', 'test'), say('All done: fixed it.'), { k: 'note', ts: 1, text: 'Compacted' },
    user('and then?'), T('Read', 'b.ts'), say('Still on it')];
  const shape = items => items.map(i => i.kind === 'work' ? `work:${i.fold.words}·${i.said}` : i.kind === 'fold' ? 'fold' : (i.reply ? 'reply:' : '') + i.m.text);
  // while it works the last turn stays as it goes; the one before is folded
  assert.deepEqual(shape(finished(foldTurns(msgs, true), true)), ['go', 'work:Read a file, ran a command, edited a file·1', 'reply:All done: fixed it.', 'Compacted', 'and then?', 'fold', 'Still on it']);
  const done = finished(foldTurns(msgs, false), false);
  assert.deepEqual(shape(done).slice(4), ['and then?', 'fold', 'reply:Still on it']); // one line of work is not folded again
  assert.equal(done[1].fold.add, 4);
  assert.deepEqual(shape(done[1].items), ['fold', 'Looking.', 'fold']);
  // a turn that ended in calls has no reply to set apart
  assert.deepEqual(shape(finished(foldTurns([user('go'), say('hm'), T('Read', 'a')], false), false)), ['go', 'hm', 'fold']);
  // the key holds when earlier messages load
  assert.equal(finished(foldTurns(msgs.slice(7), false, 7), false)[0].m.text, 'and then?');
  assert.equal(finished(foldTurns(msgs, false), false)[1].key, finished(foldTurns(msgs.slice(0), false, 0), false)[1].key);
});

test('a lone thought reads as its length; keys hold when earlier messages load', () => {
  const think = { k: 'think', ts: 5, text: 'hm', ms: 4200 };
  assert.equal(foldTurns([think], false)[0].fold.words, 'Thought for 4s');
  assert.equal(foldTurns([think], false, 10)[0].fold.key, foldTurns([say('a'), think], false, 9)[1].fold.key);
});

const FIRST = `You are working on a task from the user's task board. You run unattended.

Task:
Fix the login

It breaks on Safari

This task is one part of a longer message; the other parts went to other projects.

Do as much of the task as you can on your own, and make sensible choices.
End your reply with this JSON report as the very last thing: {"status": "done"}`;

test('a board session shows the words you typed, not the board\'s instructions', () => {
  assert.deepEqual(boardTurn(FIRST), { text: 'Fix the login\n\nIt breaks on Safari', notes: [] });
  assert.deepEqual(boardTurn(FIRST + '\n\nThe board planned this task in steps:\n1. Look: not started\n\nNow do step 1: Look\nDo only this step'), { text: 'Fix the login\n\nIt breaks on Safari', notes: ['Step 1: Look'] });
  assert.equal(boardTurn(FIRST.replace('This task is one part of a longer message; the other parts', () => analyticsNote({}))).text, 'Fix the login\n\nIt breaks on Safari', 'the page\'s numbers are not your words');
  assert.equal(boardTurn('Fix the login'), null);
});

test('the shorter instructions of today come off too', () => {
  const now = FIRST.slice(0, FIRST.indexOf('Do as much')) + 'Answer as you would in any session with the user: your reply is what they read.\n- Do not commit.';
  assert.deepEqual(boardTurn(now), { text: 'Fix the login\n\nIt breaks on Safari', notes: [] });
});

test('follow-ups and answers come back as yours, the board\'s own turns as notes', () => {
  assert.deepEqual(boardTurn('The user answered what you left for them:\n- You asked (info): A follow-up from the user\n  The user answered: Make it blue\nand bigger\n\nCarry on with the task from where you stopped. End with'), { text: 'Make it blue\nand bigger', notes: [] });
  assert.deepEqual(boardTurn('The user answered what you left for them:\n- You asked (decision): Red or blue?\n  The user answered: Red\n\nThe plan so far:\n1. A: done\n\nNow do step 2: Paint\nDo only'), { text: 'Red or blue?\n→ Red', notes: ['Step 2: Paint'] });
  assert.deepEqual(boardTurn('The user answered what you left for them:\n- From the board: Shipping your work failed at the check step `npm run gate` (attempt 1 of 2). Its output\n\nCarry on with the task from where you stopped.'), { text: null, notes: ['Shipping failed at the check step, sent back to fix'] });
  assert.deepEqual(boardTurn('Your last turn ended without the JSON report, so').notes, ['Resumed to finish the task']);
});

test('the JSON report at the end of a reply is left out', () => {
  assert.equal(withoutReport('Fixed it.\n\n```json\n{"status": "done", "tldr": "x"}\n```'), 'Fixed it.');
  assert.equal(withoutReport('{"status":"done","summary":"All good."}'), 'All good.');
  assert.equal(withoutReport('The shape is {"status": "done"} and more'), 'The shape is {"status": "done"} and more');
});

// regression: one line before the report, and the whole answer inside it was never shown
test('an answer written into the report is shown, once', () => {
  const r = answer => JSON.stringify({ status: 'done', tldr: 'x', answer });
  assert.equal(withoutReport('Here is how it works.\n\n' + r('There are three ways to install it.')), 'Here is how it works.\n\nThere are three ways to install it.');
  assert.equal(withoutReport('There are three ways to install it: a, b and c.\n\n' + r('Three ways: a, b, c.')), 'There are three ways to install it: a, b and c.');
  assert.equal(withoutReport('There are three ways.\n\n' + r(true)), 'There are three ways.');
  assert.equal(withoutReport(r('Three ways.')), 'Three ways.');
});

test('a transcript gives thoughts, line counts and the diff with the lines around it', () => {
  const L = o => JSON.stringify({ timestamp: '2026-12-01T10:00:00.000Z', ...o });
  const use = (id, name, input) => L({ type: 'assistant', message: { id: 'm' + id, content: [{ type: 'tool_use', id, name, input }] } });
  const res = (id, content, x = {}, e = false) => L({ type: 'user', ...x, message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error: e }] } });
  const m = parseConversation([
    L({ type: 'user', message: { content: FIRST } }),
    L({ type: 'assistant', thinkingDurationMs: 3000, message: { id: 'a', content: [{ type: 'thinking', thinking: 'Safari…' }] } }),
    L({ type: 'assistant', message: { id: 'b', content: [{ type: 'thinking', thinking: '' }] } }),
    L({ type: 'assistant', thinkingDurationMs: 12000, message: { id: 'b2', content: [{ type: 'thinking', thinking: '' }] } }),
    use('1', 'Edit', { file_path: '/p/a.ts', old_string: 'x', new_string: 'y\nz' }),
    res('1', 'updated', { toolUseResult: { structuredPatch: [{ lines: [' k', '-x', '+y', '+z'] }] } }),
    use('2', 'Write', { file_path: '/p/n.ts', content: 'a\nb\n' }), res('2', 'created', { toolUseResult: { type: 'create', content: 'a\nb\n', structuredPatch: [] } }),
    use('3', 'Bash', { command: 'ls' }), res('3', "The user doesn't want to proceed with this tool use.", {}, true),
    L({ type: 'assistant', message: { id: 'z', content: [{ type: 'text', text: 'Fixed.\n{"status":"done","tldr":"Fixed."}' }] } }),
  ]);
  assert.deepEqual(m.map(x => x.k), ['user', 'think', 'think', 'tool', 'tool', 'tool', 'text']);
  assert.equal(m[0].text, 'Fix the login\n\nIt breaks on Safari');
  assert.equal(m[1].ms, 3000);
  m.splice(2, 1);
  assert.deepEqual([m[2].add, m[2].del, m[2].input], [2, 1, '  k\n- x\n+ y\n+ z']);
  assert.deepEqual([m[3].add, m[3].created], [2, true]);
  assert.equal(m[4].end, 'declined');
  assert.equal(m[5].text, 'Fixed.');
});

// regression: what Claude says between its calls was missing (newer models store it as thinking)
test('an update written as a thinking block shows as Claude\'s words', () => {
  const m = parseConversation([JSON.stringify({ type: 'assistant', timestamp: '2026-12-01T10:00:00.000Z', thinkingDisplay: 'updates', thinkingDurationMs: 1, message: { id: 'a', content: [{ type: 'thinking', thinking: 'Checking the tests now.\n\n' }] } })]);
  assert.deepEqual(m.map(x => [x.k, x.text, x.summed]), [['text', 'Checking the tests now.', true]]);
});

// regression: reading back in a working session on a phone (last 80 messages only), each new
// message dropped the first one on the page and the text jumped under the finger
test('messages already on the page stay while you read further up', () => {
  const all = Array.from({ length: 12 }, (_, i) => say('m' + i));
  const had = { total: 10, messages: all.slice(5, 10) }, now = { total: 12, messages: all.slice(7, 12) };
  const r = keepRead(had, now);
  assert.deepEqual(r.messages.map(m => m.text), ['m5', 'm6', 'm7', 'm8', 'm9', 'm10', 'm11']);
  assert.equal(r.total - r.messages.length, 5); // keys count from here: they stay the same
  // a gap between the two, or a transcript that started over: only what the server sent
  assert.equal(keepRead({ total: 3, messages: all.slice(0, 3) }, now), now);
  assert.equal(keepRead({ total: 40, messages: all.slice(0, 5) }, now), now);
});

// ---------------------------------------------------------------- the terminal of a working task
test('in the terminal a call says the command itself, and a count where the text says less', () => {
  assert.equal(callArg(T('Bash', 'Run the tests', { input: 'npm test' })), 'npm test');
  assert.equal(callArg(T('Read', 'a.ts (lines 5-20)')), 'a.ts (lines 5-20)');
  assert.equal(resultWords(T('Read', 'a', { out: 'x\ny', rows: 2 })), 'Read 2 lines');
  assert.equal(resultWords(T('Grep', 'q', { out: 'No matches found', rows: 1 })), 'Nothing found');
  assert.equal(resultWords(T('Edit', 'a', { add: 3, del: 1 })), 'Added 3 lines, removed 1 line');
  assert.equal(resultWords(T('Bash', '', { out: '' })), '(no output)');
  assert.equal(resultWords(T('Bash', '', { out: 'hi' })), null); // the text itself shows
  assert.equal(resultWords(T('Read', 'a', { err: true, out: 'no such file' })), null);
});

test('long output is cut to its first rows, one line too many is not', () => {
  const lines = n => Array.from({ length: n }, (_, i) => 'l' + i).join('\n');
  assert.deepEqual(cutRows(lines(20), 5), { text: lines(5), more: 15 });
  assert.deepEqual(cutRows(lines(6), 5), { text: lines(6), more: 0 });
  assert.deepEqual(cutRows('', 5), { text: '', more: 0 });
  const min = cutRows('x'.repeat(4000), 5); // a minified file is one line
  assert.ok(min.text.length < 800 && min.more === 1);
});

test('the clock of a run counts seconds', () => {
  assert.deepEqual([4e3, 65e3, 3725e3].map(elapsed), ['4s', '1m 05s', '1h 02m']);
});
