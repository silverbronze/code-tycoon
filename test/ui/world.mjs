// The world the UI gate looks at (scripts/ui.mjs): a throwaway home with a small git project, a few
// made-up sessions and board tasks in every state a person sees, and the real server on it.
// Nothing here reads or writes the real ~/.codetycoon, ~/.claude or a real project, and no model runs.
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const L = o => JSON.stringify(o);
const LONG = 'The list keeps its place while new rows arrive above it, and the row under the pointer stays where it is. ';
const file = (n, from = 1) => Array.from({ length: n }, (_, i) => `${String(from + i).padStart(5)}\texport const value${from + i} = compute(${from + i}, options);`).join('\n');

// one session as Claude Code writes it. turns: how often the whole pattern repeats
// first: its first prompt, as a run of ours sends it (not typed by a human)
export function transcript({ sid, cwd, turns = 3, end = true, ago = 60, first = null }) {
  const out = []; let t = Date.now() - ago * 60e3, n = 0, id = 0;
  const ts = () => new Date(t += 4000).toISOString();
  const base = () => ({ timestamp: ts(), cwd, sessionId: sid, version: '2.1.0', uuid: `${sid}-${++n}` });
  const user = text => out.push(L({ type: 'user', ...base(), ...(first ? { turnOrigin: 'sdk' } : { origin: { kind: 'human' } }), message: { role: 'user', content: text } }));
  const say = (text, stop = 'tool_use') => out.push(L({ type: 'assistant', ...base(), message: { id: 'm' + ++id, role: 'assistant', model: 'claude-opus-5', stop_reason: stop, usage: { input_tokens: 10, output_tokens: 20 }, content: [{ type: 'text', text }] } }));
  const think = text => out.push(L({ type: 'assistant', ...base(), message: { id: 'm' + ++id, role: 'assistant', model: 'claude-opus-5', content: [{ type: 'thinking', thinking: text, signature: 'x' }] } }));
  const tool = (name, input, res, err = false) => {
    const tu = `${sid.slice(0, 4)}-tu${++id}`;
    out.push(L({ type: 'assistant', ...base(), message: { id: 'm' + id, role: 'assistant', model: 'claude-opus-5', content: [{ type: 'tool_use', id: tu, name, input }] } }));
    if (res != null) out.push(L({ type: 'user', ...base(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tu, content: res, is_error: err }] } }));
  };
  for (let k = 1; k <= turns; k++) {
    user(first && k === 1 ? first : k === 1 ? 'The list jumps when I close a row. ' + LONG.repeat(6) : `Now part ${k}: the same for the sidebar.`);
    say('I will look at how the list is drawn first.');
    think('The redraw replaces the row. ' + LONG.repeat(3));
    tool('Read', { file_path: cwd + '/src/list.ts' }, file(60));
    tool('Grep', { pattern: 'redraw', path: cwd + '/src' }, 'src/list.ts:4:redraw()\nsrc/row.ts:9:redraw()');
    tool('Bash', { command: 'npm test -- list', description: 'Run the list tests' }, Array.from({ length: 40 }, (_, i) => `ok ${i + 1} - the list keeps row ${i + 1} in place`).join('\n'));
    say('The row is replaced while it is open. ' + LONG);
    tool('Edit', { file_path: cwd + '/src/list.ts', old_string: file(12).replace(/^ *\d+\t/gm, ''), new_string: file(16, 40).replace(/^ *\d+\t/gm, '') }, 'The file was updated');
    tool('Bash', { command: 'npm run build', description: 'Build' }, 'src/list.ts(4,1): error TS2304: Cannot find name "redraw".', true);
    tool('TodoWrite', { todos: [{ content: 'Find the jump', status: 'completed' }, { content: 'Fix it', status: 'in_progress' }, { content: 'Test it', status: 'pending' }] }, 'ok');
    say(`Part ${k} is done.\n\n- the row keeps its place\n- \`npm test\` passes\n\n| File | Change |\n|---|---|\n| \`src/list.ts\` | keeps the row |\n\n` + LONG.repeat(2), 'end_turn');
  }
  if (!end) { user('And one more thing: check the footer.'); tool('Bash', { command: 'npm run check', description: 'Check the footer' }, null); }
  return out.join('\n') + '\n';
}

const SIDS = { done: 'aaaaaaaa-0000-4000-8000-000000000001', short: 'aaaaaaaa-0000-4000-8000-000000000002', task: 'aaaaaaaa-0000-4000-8000-000000000003', fresh: 'aaaaaaaa-0000-4000-8000-000000000004', child: 'aaaaaaaa-0000-4000-8000-000000000005' };
const BRIEF = '## Goal\nThe list keeps its place when a row closes.\n\n## Done so far\n- `src/list.ts` keeps the row\n\n## Open threads\n- the footer still jumps';

const freePort = () => new Promise(res => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });

// a long answer with a question under it: the answer scrolls, the question stays in sight
const ANSWER = ['**Suggestion: a document page inside the app.** Sessions keep writing files as they do now, and you tap the file to read it.', '**What is missing today**\n- A file named in a conversation is plain text, so you can\'t tap it.\n- The conversation keeps only the first 2,500 characters of a file.\n- The app draws headings, lists and tables in replies, but can\'t open a file.',
  '**How it would work**\n1. **A card for the result.** It shows under the last message, such as `docs/ux-audit.md`.\n2. **Tappable file names.** Any file of the project opens the same way.\n3. **The page itself.** On the phone it fills the screen, on the desktop it opens as a tab.\n4. **A message box at the foot.** You read, you write, and it goes to the session that wrote the file.\n5. **Safety.** The page is read only and never opens keys.',
  '| Kind | When |\n|---|---|\n| Markdown, code, images | First |\n| PDF, HTML | Later |'].join('\n\n');

export async function makeWorld({ root, dist }) {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ct-ui-')));
  for (const d of ['AppData/Roaming', 'AppData/Local', 'tmp', 'cwd', '.codetycoon']) fs.mkdirSync(path.join(home, d), { recursive: true });
  fs.writeFileSync(path.join(home, '.gitconfig'), '[user]\n\tname = Test\n\temail = test@example.com\n[core]\n\tautocrlf = false\n');
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(CODETYCOON_|VISUALIZER_|CLAUDE|GEMINI_|CODEX_|OLLAMA|OPENROUTER|ANTHROPIC|DEEPGRAM|GIT_|NODE_OPTIONS$)/i.test(k)) env[k] = v;
  const port = await freePort();
  Object.assign(env, {
    HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    TEMP: path.join(home, 'tmp'), TMP: path.join(home, 'tmp'), TMPDIR: path.join(home, 'tmp'),
    GIT_CONFIG_GLOBAL: path.join(home, '.gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
    CODETYCOON_PORT: String(port), CODETYCOON_DB: path.join(home, '.codetycoon', 'codetycoon.db'), CODETYCOON_DIST: dist,
    CODETYCOON_NO_LLM: '1', CODETYCOON_MODEL_LIST: '0', CODETYCOON_AUTOUPDATE: '0',
    // no CLI can start from here, whatever is installed on this machine
    CODETYCOON_CLAUDE: path.join(home, 'no-claude'), CODETYCOON_CODEX: path.join(home, 'no-codex'), CODETYCOON_GEMINI: path.join(home, 'no-gemini'),
  });

  const proj = path.join(home, 'code', 'demo-shop'), git = (...a) => execFileSync('git', ['-C', proj, ...a], { env, stdio: 'pipe', windowsHide: true });
  fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
  for (const f of ['list', 'row', 'cart', 'server']) fs.writeFileSync(path.join(proj, 'src', f + '.ts'), file(40).replace(/^ *\d+\t/gm, '') + '\n');
  fs.writeFileSync(path.join(proj, 'package.json'), '{ "name": "demo-shop" }\n');
  git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-q', '-m', 'init');

  const cwd = proj.replace(/\\/g, '/'), chats = path.join(home, '.claude', 'projects', proj.replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(chats, { recursive: true });
  fs.writeFileSync(path.join(chats, SIDS.done + '.jsonl'), transcript({ sid: SIDS.done, cwd }));
  fs.writeFileSync(path.join(chats, SIDS.short + '.jsonl'), transcript({ sid: SIDS.short, cwd, turns: 1, ago: 200 }));
  fs.writeFileSync(path.join(chats, SIDS.task + '.jsonl'), transcript({ sid: SIDS.task, cwd, turns: 2, ago: 100 }));

  // two that went on from those in a fresh session, with a brief
  fs.writeFileSync(path.join(chats, SIDS.fresh + '.jsonl'), transcript({ sid: SIDS.fresh, cwd, turns: 1, ago: 30, first: `[Handoff from session ${SIDS.done}: "The list jumps when I close a row"]\nYou are picking up work.\n\n<brief>\n${BRIEF}\n</brief>\n\n[New request]\nNow stop the footer from jumping too.` }));
  fs.writeFileSync(path.join(chats, SIDS.child + '.jsonl'), transcript({ sid: SIDS.child, cwd, turns: 1, ago: 20, first: `You are working on a task from the user's task board. You run unattended.\n\nTask:\nThe same for the cart page\n\nThis task goes on from an earlier session: "Keep the list in place when a row closes" (${SIDS.task}). Its brief is below; its work is in the files already.\n<brief>\n${BRIEF}\n</brief>\n\nDo as much of the task as you can on your own, and stop.` }));

  // board tasks go into the database before the server starts; pid as the server names it
  const pid = process.platform === 'win32' ? cwd.toLowerCase() : cwd;
  const now = Date.now();
  const task = (id, text, o) => ({ id, created: now - 3600e3, at: now - 60e3, text, pid, project: 'demo-shop', why: null, mode: 'full', autoRun: true, state: 'done', runs: [], sid: null, provider: 'claude',
    cost: 0, asks: [], allow: [], summary: null, error: null, group: null, after: null, noSplit: false, steps: [], fan: null, model: null, effort: null, answer: null, across: false, finished: now - 60e3, ...o });
  const run = { sid: SIDS.task, started: now - 3000e3, ended: now - 60e3 };
  const tasks = [
    task('uidone', 'Keep the list in place when a row closes', { sid: SIDS.task, runs: [run], tldr: 'Rows now close in place.', summary: 'The row keeps its place when it closes. Tests cover it.' }),
    task('uichild', 'The same for the cart page', { created: now - 1800e3, sid: SIDS.child, runs: [{ sid: SIDS.child, started: now - 1200e3, ended: now - 30e3 }], tldr: 'The cart page keeps its place too.', from: { task: 'uidone', sid: SIDS.task, title: 'Keep the list in place when a row closes', brief: BRIEF } }),
    task('uiask', 'Pick a payment provider for the shop', { state: 'needs-you', sid: SIDS.task, runs: [run], finished: null, summary: 'Two providers fit.', asks: [{ id: 'a1', kind: 'decision', question: 'Which payment provider should the shop use?', why: 'The checkout depends on it', options: ['Stripe', 'Paddle'] }] }),
    // several questions at once: a press only picks, Send answers sends them all (askpick.ts)
    task('uiasks', 'Set up the shop checkout', { state: 'needs-you', sid: SIDS.task, runs: [run], finished: null, summary: 'Two things to settle.', asks: [{ id: 'a1', kind: 'decision', question: 'Which payment provider should the shop use?', why: '', options: ['Stripe', 'Paddle'] }, { id: 'a2', kind: 'decision', question: 'Which currency should prices show in?', why: '', options: ['USD', 'EUR', 'Both'] }] }),
    task('uianswer', 'Can the app show the documents a session writes?', { state: 'needs-you', sid: SIDS.task, runs: [run], finished: null, summary: 'A suggestion, nothing is built.', answer: ANSWER, asks: [{ id: 'a1', kind: 'decision', question: 'Should I build the document page as suggested?', why: 'You asked for a suggestion, so I have not built it.', options: ['Yes, build it', 'Build it, with PDF and HTML too', 'Only make file names tappable', 'No, leave it'] }] }),
    // how far finished work got: live, committed, not shipped, stopped (landmark.ts)
    task('uilive', 'Show the delivery date in the cart', { sid: SIDS.task, runs: [run], tldr: 'The cart shows the date.', wt: { dir: '', branch: 'task/uilive', base: 'main', top: proj, merge: { state: 'merged', into: 'main' } }, ship: { state: 'live', tries: 0, shas: ['abc1234'], files: [], at: now, proof: { why: 'answers with the new commit', url: null, sha: 'abc1234', shot: false, checked: true, at: now } } }),
    task('uicommit', 'Write down how the cart counts', { sid: SIDS.task, runs: [run], tldr: 'It is written down.', seen: false, wt: { dir: '', branch: 'task/uicommit', base: 'main', top: proj, merge: { state: 'merged', into: 'main' } }, ship: { state: 'off', tries: 0, shas: ['abc1235'], files: [], at: now } }),
    // its first line says nothing, and one change in two projects
    task('uilong', 'For the demo shop:\nthe list of orders is hard to read on a phone, show the customer first and the number of the order under it', { sid: SIDS.task, runs: [run], seen: false, tldr: 'The customer stands first.' }),
    task('uifan1', 'Add the new footer to every shop', { sid: SIDS.task, runs: [run], group: { id: 'uifan', i: 0, n: 2, fan: true, source: 'Add the new footer to every shop' } }),
    task('uifan2', 'Add the new footer to every shop', { project: 'demo-blog', sid: SIDS.task, runs: [run], group: { id: 'uifan', i: 1, n: 2, fan: true, source: 'Add the new footer to every shop' } }),
    task('uistop', 'Try another font for the prices', { state: 'stopped', sid: SIDS.task, runs: [run] }),
    task('uifail', 'Move the images to the new bucket', { state: 'failed', sid: SIDS.task, runs: [run], error: 'The bucket refused the upload: access denied.' }),
  ];
  const seed = path.join(home, 'seed.mjs');
  fs.writeFileSync(seed, `const { db } = await import(${JSON.stringify(pathToFileURL(path.join(root, 'server', 'db.mjs')).href)});\nawait import(${JSON.stringify(pathToFileURL(path.join(root, 'server', 'board.mjs')).href)});\nfor (const t of ${JSON.stringify(tasks)}) db.prepare('INSERT INTO board (id, created, v) VALUES (?, ?, ?)').run(t.id, t.created, JSON.stringify(t));\ndb.prepare('INSERT INTO kv (k, v) VALUES (?, ?)').run('session-from:${SIDS.fresh}', ${JSON.stringify(JSON.stringify({ sid: SIDS.done, title: 'The list jumps when I close a row', prompt: 'Now stop the footer from jumping too.', at: now - 1800e3 }))});\nprocess.exit(0);\n`);
  const s = spawnSync(process.execPath, ['--no-warnings', seed], { cwd: path.join(home, 'cwd'), env, encoding: 'utf8', windowsHide: true });
  if (s.status) throw new Error('could not seed the test board:\n' + s.stderr);

  let log = '';
  const proc = spawn(process.execPath, ['--no-warnings', path.join(root, 'server', 'index.mjs')], { cwd: path.join(home, 'cwd'), env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  proc.stdout.on('data', d => { log += d; }); proc.stderr.on('data', d => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  const stop = async () => {
    if (proc.exitCode == null) { const gone = new Promise(r => proc.once('exit', r)); proc.kill(); await Promise.race([gone, new Promise(r => setTimeout(r, 5000))]); }
    try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
  };
  const json = async (p, o) => { const r = await fetch(base + p, o); if (!r.ok) throw new Error(`${p}: ${r.status} ${await r.text()}`); return r.json(); };
  const until = async (what, fn) => {
    for (const end = Date.now() + 90e3; Date.now() < end; await new Promise(r => setTimeout(r, 250))) {
      if (proc.exitCode != null) break;
      try { if (await fn()) return; } catch {}
    }
    throw new Error(`the test server: ${what} did not happen\n` + log.slice(-3000));
  };
  try {
    await until('start', () => json('/api/version'));
    await until('project', async () => (await json('/api/projects?all=1')).projects.some(p => p.id === pid));
    await json(`/api/projects/${encodeURIComponent(pid)}/track`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    await until('index', async () => (await json(`/api/session/${SIDS.done}/conversation?limit=400`)).messages?.length > 10);
  } catch (e) { await stop(); throw e; }
  return { base, pid, sids: SIDS, stop, home, log: () => log };
}
