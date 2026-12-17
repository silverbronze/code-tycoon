// Files of a session as pages of the app: what opens, what never does (server/docview.mjs), and
// which words become links (web/src/filelink.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { HOME, git, repo, scratch, write } from './helpers.mjs';
const { docsIn, docsOf, findDoc, rawDoc, readDoc, secretPath, wroteIn } = await import('../server/docview.mjs');
const { fileIn, pathFrom } = await import('../web/src/filelink.ts');
globalThis.addEventListener ??= () => {}; // util.ts listens at load
const { joined } = await import('../web/src/md.ts');
const { docHash, docRoute } = await import('../web/src/routes.ts');
const { closeTab, openTab, tabKey } = await import('../web/src/tablist.ts');

const root = repo({ 'docs/audit.md': '# The audit\n\nAll fine.\n', 'src/a/util.ts': 'export {}\n', 'src/b/util.ts': 'export {}\n', 'src/only.ts': 'let x;\n', '.gitignore': 'out/\n.env\n*.local.md\n' }, 'docs');
write(root, { '.env': 'KEY=1\n', 'out/run.md': '# Ignored\n', 'out/mine.md': '# Mine\n', 'keys/server.pem': 'x', 'notes.local.md': 'private' });
const open = (p, wrote) => findDoc([root], p, wrote);

test('a file of the project opens: by its path, its whole path, or the end of it when only one ends so', async () => {
  for (const p of ['docs/audit.md', './docs/audit.md', path.join(root, 'docs', 'audit.md'), 'audit.md']) assert.equal((await open(p)).path, 'docs/audit.md', p);
  assert.equal((await open('only.ts')).path, 'src/only.ts');
  assert.deepEqual((await open('util.ts')).maybe, ['src/a/util.ts', 'src/b/util.ts']);
  const d = readDoc(await open('docs/audit.md'));
  assert.deepEqual([d.kind, d.name, d.text, d.cut], ['md', 'audit.md', '# The audit\n\nAll fine.\n', false]);
});

test('keys, ignored files and anything outside the project never open', async () => {
  const other = scratch('other');
  write(other, { 'b.md': 'secret', 'sub/c.md': 'x' });
  for (const p of ['.env', 'keys/server.pem', '.git/config', 'out/run.md', 'notes.local.md', path.join(other, 'b.md'), `../${path.basename(other)}/b.md`, 'docs/../../x.md', 'docs', '', 'nothing.md', 'a\0.md'])
    assert.ok((await open(p)).error, p);
  assert.ok(secretPath('C:\\x\\.ssh\\id_rsa') && secretPath('.env.production') && secretPath('a/credentials.json'));
  assert.ok(!secretPath('.env.example') && !secretPath('.github/workflows/gate.yml') && !secretPath('docs/tokens-and-visuals.md'));
});

test('a home folder is not a project, and a folder the session went into is not its project', async () => {
  write(HOME, { 'diary.md': 'x' });
  assert.ok((await findDoc([HOME], 'diary.md')).error);
  const other = scratch('went');
  write(other, { 'b.md': 'x' });
  assert.ok((await findDoc([other, root], 'b.md')).error);
});

test('a link inside the project does not lead out of it', async t => {
  const other = scratch('target');
  write(other, { 'b.md': 'x' });
  try { fs.symlinkSync(other, path.join(root, 'linked'), 'junction'); } catch { return t.skip('no links here'); }
  assert.ok((await open('linked/b.md')).error);
  assert.ok((await open('linked/b.md', () => [path.join(root, 'out/mine.md')])).error);
});

test('a document the session wrote itself opens wherever it put it, a key file does not', async () => {
  const temp = scratch('scratchpad'), f = path.join(temp, 'report.md');
  write(temp, { 'report.md': '# R', 'other.md': 'x', 'secrets.txt': 'x', 'a.mjs': 'x' });
  const wrote = () => [f, path.join(root, 'out/mine.md'), path.join(temp, 'secrets.txt'), path.join(temp, 'a.mjs')];
  assert.equal((await open(f, wrote)).file, fs.realpathSync.native(f));
  assert.ok((await open('out/mine.md', wrote)).file);
  for (const p of ['other.md', 'secrets.txt', 'a.mjs']) assert.ok((await open(path.join(temp, p), wrote)).error, p);
  assert.ok((await open('out/run.md', wrote)).error, 'ignored, and not its own');
});

test('a task reads its worktree first, and the project once the worktree is gone', async () => {
  const wt = path.join(root, '.claude', 'worktrees', 'task-x1');
  git(root, 'worktree', 'add', '-q', '-b', 'task/x1', wt);
  write(wt, { 'docs/new.md': 'new', 'docs/audit.md': 'changed' });
  const asked = path.join(wt, 'docs', 'audit.md');
  assert.equal(readDoc(await findDoc([wt, root], 'docs/audit.md')).text, 'changed');
  assert.equal(readDoc(await findDoc([wt, root], asked)).text, 'changed');
  assert.equal((await findDoc([wt, root], 'docs/new.md')).path, 'docs/new.md');
  git(root, 'worktree', 'remove', '--force', wt);
  assert.match(readDoc(await findDoc([wt, root], asked)).text, /^# The audit/);
});

test('an HTML report is shut in, a PDF is not (it would not open), the rest downloads', () => {
  const d = scratch('raw');
  write(d, { 'r.html': '<script>1</script>', 'p.pdf': '%PDF', 'x.docx': 'PK\0', 'pic.svg': '<svg/>' });
  const of = (n, dl) => rawDoc({ file: path.join(d, n) }, dl).headers;
  for (const n of ['r.html', 'pic.svg']) assert.match(of(n)['content-security-policy'], /^sandbox; default-src 'none'/);
  assert.equal(of('p.pdf')['content-security-policy'], undefined);
  assert.match(of('x.docx')['content-disposition'], /^attachment/);
  assert.match(of('r.html', true)['content-disposition'], /^attachment/);
  assert.equal(readDoc({ file: path.join(d, 'x.docx'), path: 'x.docx' }).kind, 'other');
});

const wrote = (title, input = '', err = false) => ({ k: 'tool', tool: 'Write', title, input, err });
test('the documents of a session: what it wrote to be read, and what its last words name', async () => {
  const msgs = [wrote('docs/audit.md', '# The *audit*\nx'), wrote('CLAUDE.md'), wrote('src/page.html', '<p>'), wrote('docs/report.html'), wrote('docs/bad.md', '', true), wrote('src/a.ts'),
    { k: 'text', text: 'See `old.md`.' }, wrote('docs/audit.md', 'again'), { k: 'text', text: 'Read `docs/made.pdf` and `src/a.ts`.' }];
  assert.deepEqual(docsIn(msgs, root, 'Also `docs/said.md`.').map(d => [d.path, d.title]), [['docs/report.html', 'report.html'], ['docs/audit.md', 'The audit'], ['docs/made.pdf', 'made.pdf'], ['docs/said.md', 'said.md']]);
  assert.deepEqual((await docsOf(msgs, [root])).map(d => d.path), ['docs/audit.md'], 'only those that open');
  assert.deepEqual(wroteIn(msgs, root)[0], path.join(root, 'docs/audit.md'));
  assert.deepEqual(await docsOf(msgs, null), []);
});

test('which words are the name of a file', () => {
  assert.equal(fileIn('docs/a.md'), 'docs/a.md');
  assert.equal(fileIn('server/board.mjs:120-140'), 'server/board.mjs');
  assert.equal(fileIn('docs/a.md#part-2'), 'docs/a.md');
  assert.equal(fileIn('C:\\My Files\\a b.md'), 'C:\\My Files\\a b.md');
  for (const s of ['npm test', 'node build.mjs', '*.md', 'docs/<name>.md', 'https://x.dev/a.md', '.md', 'e.data', 'foo()', '@types/node', 'mailto:a@b.md']) assert.equal(fileIn(s), null, s);
  assert.equal(pathFrom('docs/x/b.md', '../a.md'), 'docs/a.md');
  assert.equal(pathFrom('b.md', './img/1.png'), 'img/1.png');
});

// regression: a document wrapped at 100 characters broke in the middle of its lines on a phone
test('the lines of a document run on, a meant break stays', () => {
  assert.deepEqual(joined(['one', 'two  ', 'three\\', 'four']), ['one two', 'three', 'four']);
});

test('a file has an address and a tab of its own', () => {
  const at = docHash('s1', 'docs/a b.md');
  assert.deepEqual(docRoute(at), { sid: 's1', path: 'docs/a b.md' });
  assert.equal(docRoute('#/task/x'), null);
  assert.notEqual(tabKey(at), tabKey(docHash('s1', 'docs/c.md')));
  assert.equal(closeTab(openTab(openTab([], '#/task/x'), at), at, at).go, '#/task/x');
});
