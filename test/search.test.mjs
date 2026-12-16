// Search in all chats: words and previews (searchtext.mjs), the index (searchindex.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseQuery, findHits, snippet, ranges, slips, plain } from '../server/searchtext.mjs';
import { SearchIndex, messagesIn } from '../server/searchindex.mjs';
import { scratch } from './helpers.mjs';

const marked = p => [...p.hits].reverse().reduce((s, [a, b]) => s.slice(0, a) + '[' + s.slice(a, b) + ']' + s.slice(b), p.text);
const show = (text, q) => { const p = snippet(text, parseQuery(q)); return p && marked(p); };
const L = o => JSON.stringify(o);
const you = (text, ts = '2026-12-01T10:00:00.000Z') => L({ type: 'user', timestamp: ts, message: { role: 'user', content: text } });
const claude = (text, id, ts = '2026-12-01T10:01:00.000Z') => L({ type: 'assistant', timestamp: ts, message: { id, content: [{ type: 'text', text }] } });

let n = 0;
// chats: { key: [lines] | { lines, ...source } }
function index(chats, extra = []) {
  const dir = scratch('search'), src = [];
  for (const [key, c] of Object.entries(chats)) {
    const o = Array.isArray(c) ? { lines: c } : c, file = path.join(dir, key + '.jsonl');
    fs.writeFileSync(file, o.lines.map(l => l + '\n').join(''));
    const { lines, agent = 'claude', ...rest } = o;
    src.push({ key, group: null, pid: 'p', ts: Date.now(), title: null, files: [{ file, agent }], ...rest });
  }
  const ix = new SearchIndex(path.join(dir, `s${++n}.db`));
  ix.setSources([...src, ...extra]);
  ix.catchUp();
  return { ix, dir, src, find: (q, o) => ix.search(q, o).rows.map(r => r.group) };
}

test('typed words become terms: prefixes, "phrases", words with marks in them', () => {
  assert.deepEqual(parseQuery('Fix  the "log in" board.mjs fix').map(t => [t.toks.join(' '), t.exact]),
    [['log in', true], ['fix', false], ['the', false], ['board mjs', false]]);
  assert.deepEqual(parseQuery('sign in goo').map(t => t.exact), [false, true, false], 'a finished "in" is not the start of "into"');
  assert.deepEqual(parseQuery('a'), [], 'one letter says nothing');
  assert.deepEqual(parseQuery(' -- * () '), []);
  assert.deepEqual(parseQuery('"still typ').map(t => t.toks[0]), ['still', 'typ'], 'an open quote is not a phrase yet');
});

test('a preview marks what was typed, in the words as they were written', () => {
  assert.equal(show('We are Merging the branch', 'merg'), 'We are [Merg]ing the branch');
  assert.equal(show('reconfigured it', 'config'), 're[config]ured it');
  assert.equal(show('either way', 'the'), null, 'a short word is not looked for inside others');
  assert.equal(show('Café Zoë', 'cafe zoe'), '[Café] [Zoë]');
  assert.equal(show('Cafe\u0301teria', 'cafe'), '[Cafe\u0301]teria', 'an accent written on its own stays with its letter');
  assert.equal(show('Ещё раз про Домены', 'еще домен'), '[Ещё] раз про [Домен]ы');
  assert.equal(show('שינוי בקובץ', 'קובץ'), 'שינוי ב[קובץ]');
  assert.equal(show('open server/board.mjs now', 'board.m'), 'open server/[board.m]js now');
  assert.equal(show('sign in or sign out', '"sign in"'), '[sign in] or sign out');
  assert.equal(show('signing', '"sign"'), null);
});

test('a preview is the stretch that holds the most of the words, cut at words', () => {
  const far = 'alpha ' + 'filler words here '.repeat(60) + 'the alpha and the beta meet ' + 'more filler text '.repeat(60);
  const p = snippet(far, parseQuery('alpha beta'));
  assert.match(marked(p), /^… .*the \[alpha\] and the \[beta\] meet .* …$/);
  assert.ok(p.text.length < 230, String(p.text.length));
  assert.equal(p.cover, 2);
  for (const [a, b] of p.hits) assert.match(p.text.slice(a, b), /^(alpha|beta)$/);
});

test('previews are plain words: no Markdown, and a word only in a link is still found', () => {
  assert.equal(plain('## Done\n- **Fixed** `a.ts`, see [the docs](https://x.y/z)\n```js\nlet a\n```'), 'Done Fixed a.ts, see the docs let a');
  assert.match(show('see [docs](https://example.com/zebra)', 'zebra'), /\[zebra\]/);
});

test('marks that overlap are one', () => {
  assert.deepEqual(ranges(findHits('sign in', parseQuery('"sign in" sign'))), [[0, 7]]);
});

test('slips counts typing mistakes, swapped letters as one', () => {
  assert.equal(slips('restrat', 'restart', 1), 1);
  assert.equal(slips('serch', 'search', 1), 1);
  assert.equal(slips('serch', 'church', 1), Infinity);
});

test('messages are prompts and replies; tool calls, reports and thoughts are not', () => {
  const m = messagesIn([you('Fix it<system-reminder>hidden</system-reminder>'),
    L({ type: 'assistant', message: { id: 'a', content: [{ type: 'tool_use', id: 't', name: 'Bash', input: { command: 'secretcmd' } }] } }),
    L({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', content: 'output' }] } }),
    you('<task-notification>\n<status>completed</status></task-notification>'),
    claude('All good.\n{"status":"done","summary":"s"}', 'b')]);
  assert.deepEqual(m.map(x => [x.role, x.text]), [['user', 'Fix it'], ['text', 'All good.']]);
});

test('Codex and Gemini replies are read too', () => {
  const c = messagesIn([L({ timestamp: '2026-12-01T10:00:00Z', type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', id: 'u', content: [{ type: 'text', text: 'add subtract' }] } } }),
    L({ timestamp: '2026-12-01T10:00:01Z', type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', id: 'm', content: [{ type: 'Text', text: 'Added it' }] } } })], 'codex');
  assert.deepEqual(c.map(x => [x.role, x.text]), [['user', 'add subtract'], ['text', 'Added it']]);
  const { ix } = index({ g: { agent: 'gemini', lines: [L({ id: '1', timestamp: '2026-12-01T10:00:00Z', type: 'user', content: 'paint the fence' }),
    L({ id: '2', timestamp: '2026-12-01T10:00:01Z', type: 'gemini', content: 'Painting' }), L({ id: '2', timestamp: '2026-12-01T10:00:02Z', type: 'gemini', content: 'Painting is done' })] } });
  const r = ix.search('painting');
  assert.equal(r.rows[0].hits, 1, 'a message written again is one message');
  assert.equal(r.rows[0].previews[0].text, 'Painting is done');
});

test('a chat is found when it holds every word, in whichever message', () => {
  const { find } = index({ one: [you('the payment page'), claude('refunds work now', 'a')], two: [you('the payment page')] });
  assert.deepEqual(find('payment refund'), ['one']);
  assert.deepEqual(find('payment').sort(), ['one', 'two']);
  assert.deepEqual(find('payment nothing_like_it'), []);
});

test('the words side by side come before the same words far apart', () => {
  const filler = 'lorem ipsum dolor '.repeat(5);
  const { find } = index({ apart: [you('search the attic'), claude('a bar of soap. search again, bar none', 'a')], side: [you(filler + 'make the search bar wider ' + filler)] });
  assert.equal(find('search bar')[0], 'side');
});

test('a typo finds the word that was meant, and says so', () => {
  const { ix } = index({ one: [you('restart the server')] });
  const r = ix.search('restrat server');
  assert.deepEqual(r.fixed, { restrat: 'restart' });
  assert.equal(marked(r.rows[0].previews[0]), '[restart] the [server]');
});

test('a task and its sessions are one result, the same words are shown once', () => {
  const task = { key: 'task:t1', group: 'task:t1', pid: 'p', ts: Date.now(), title: 'Dark mode added', files: [], docs: [{ role: 'user', ts: 1, text: 'add dark mode' }] };
  const { ix } = index({ s1: { lines: [you('add dark mode'), claude('The dark theme is in place', 'a')], group: 'task:t1' } }, [task]);
  const r = ix.search('dark');
  assert.equal(r.total, 1);
  assert.equal(r.all, 1, 'and one of those there are');
  assert.equal(r.rows[0].group, 'task:t1');
  assert.deepEqual(r.rows[0].titleHits, [[0, 4]]);
  assert.deepEqual(r.rows[0].previews.map(p => p.text).sort(), ['The dark theme is in place', 'add dark mode']);
});

test('only what is new is read, an unfinished line waits, a rewritten file is read anew', () => {
  const { ix, src, find } = index({ one: [you('first words')] });
  const f = src[0].files[0].file, line = you('second thoughts');
  fs.appendFileSync(f, line.slice(0, 40)); ix.catchUp();
  assert.deepEqual(find('thoughts'), []);
  fs.appendFileSync(f, line.slice(40) + '\n'); ix.catchUp();
  assert.deepEqual(find('thoughts'), ['one']);
  assert.equal(ix.search('first').rows[0].hits, 1, 'nothing is read twice');
  fs.writeFileSync(f, you('third') + '\n'); ix.catchUp();
  assert.deepEqual(find('thoughts'), []);
  assert.deepEqual(find('third'), ['one']);
});

test('a changed task is searched by its new words; what left the list is not found', () => {
  const t = text => ({ key: 'task:a', group: 'task:a', pid: 'p', ts: 1, title: null, files: [], docs: [{ role: 'user', ts: 1, text }] });
  const { ix, find } = index({}, [t('old wording')]);
  ix.setSources([t('new phrase')]);
  assert.deepEqual(find('wording'), []);
  assert.deepEqual(find('phrase'), ['task:a']);
  ix.setSources([]);
  assert.deepEqual(find('phrase'), []);
});

test('pid keeps the search to one project; limit and total', () => {
  const { ix, find } = index({ a: [you('same words')], b: { lines: [you('same words')], pid: 'q' } });
  assert.deepEqual(find('same', { pid: 'q' }), ['b']);
  const r = ix.search('same', { limit: 1 });
  assert.equal(r.rows.length, 1);
  assert.equal(r.total, 2);
  assert.equal(r.all, 2);
  assert.equal(ix.search('same', { pid: 'q' }).all, 1);
});

test('a broken index file is made again', () => {
  const f = path.join(scratch('search'), 'x.db');
  fs.writeFileSync(f, 'not a database at all, not at all'.repeat(100));
  const ix = new SearchIndex(f);
  assert.deepEqual(ix.search('x1').rows, []);
  ix.close();
});
