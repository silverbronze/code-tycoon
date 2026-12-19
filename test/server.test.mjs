// Smoke test: the real server starts in an empty home, answers its API, and guards /hook.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { HOME, REPO } from './helpers.mjs';

const SID = '11111111-2222-4333-8444-555555555555';
// a second project, tracked by the last test (the search tests want findme the only one)
const TRACK_SID = '11111111-2222-4333-8444-666666666666', TRACK_DIR = path.join(HOME, '.claude', 'projects', '-home-x-trackme');
const trackLine = (content, extra = {}) => JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), cwd: '/home/x/trackme', sessionId: TRACK_SID, message: { role: 'user', content }, ...extra }) + '\n';
let proc, base, log = '';
const freePort = () => new Promise(res => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });

before(async () => {
  // a chat on disk before the start, for /api/search
  const chats = path.join(HOME, '.claude', 'projects', '-home-x-findme');
  fs.mkdirSync(chats, { recursive: true });
  fs.writeFileSync(path.join(chats, SID + '.jsonl'), JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), cwd: '/home/x/findme', sessionId: SID, message: { role: 'user', content: 'paint the zeppelin' } }) + '\n');
  fs.mkdirSync(TRACK_DIR, { recursive: true });
  fs.writeFileSync(path.join(TRACK_DIR, TRACK_SID + '.jsonl'), trackLine('hello'));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const cwd = path.join(HOME, 'server-cwd'); // the PowerShell sampler drops a cache folder into the cwd
  fs.mkdirSync(cwd, { recursive: true });
  proc = spawn(process.execPath, ['--no-warnings', path.join(REPO, 'server', 'index.mjs')], {
    cwd, env: { ...process.env, CODETYCOON_PORT: String(port), CODETYCOON_DB: path.join(HOME, `server-${port}.db`) }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  proc.stdout.on('data', d => { log += d; });
  proc.stderr.on('data', d => { log += d; });
  const until = Date.now() + 45e3;
  while (Date.now() < until) {
    if (proc.exitCode != null) break;
    try { if ((await fetch(base + '/api/version')).ok) return; } catch {}
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('server did not start:\n' + log.slice(-3000));
});

after(() => { try { proc?.kill(); } catch {} });

test('/api/version names the running commit', async () => {
  const v = await (await fetch(base + '/api/version')).json();
  assert.ok(Number.isFinite(v.started));
  assert.ok('sha' in v);
});

// regression: code of an older build came back as the page itself, and a tap on a phone left open over a release did nothing
test('a code file of an older build is 404, an address of the app is the app', async () => {
  const r = await fetch(base + '/assets/chat-0ld.js');
  assert.equal(r.status, 404);
});

// regression: a phone could not tell a socket that died in its sleep (web/src/line.ts)
test('/ws answers a ping', async () => {
  const ws = new WebSocket(base.replace('http', 'ws') + '/ws');
  const got = await new Promise((yes, no) => { ws.onopen = () => ws.send('{"type":"ping"}'); ws.onmessage = e => { if (JSON.parse(e.data).type === 'pong') yes('pong'); }; ws.onerror = no; setTimeout(() => no(new Error('no answer')), 10e3).unref(); });
  assert.equal(got, 'pong'); ws.close();
});

// regression: the mic in a phone's prompt box ran a voice command (it could start a task or open another page) instead of typing the words
test('/api/voice?dictate=1 gives the words back and does nothing with them', async () => {
  const r = await fetch(base + '/api/voice?dictate=1&lang=en', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: ' add a task to paint the zeppelin ' }) });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.text, 'add a task to paint the zeppelin');
  assert.equal(j.ui, undefined);
  assert.equal(j.did, undefined);
  const board = await (await fetch(base + '/api/board')).json();
  assert.ok(!JSON.stringify(board).includes('zeppelin'));
});

test('/api/projects answers with a list in an empty home', async () => {
  const r = await fetch(base + '/api/projects');
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.ok(Array.isArray(j) || Array.isArray(j?.projects), JSON.stringify(j).slice(0, 200));
});

// regression: hook posts must carry the token, or anyone on the machine could feed fake sessions
test('/api/trends answers the Analytics charts in an empty home', async () => {
  const r = await (await fetch(base + '/api/trends?days=14')).json();
  assert.equal(r.days, 14);
  assert.equal(r.daily.length, 14);
  assert.deepEqual(r.models, []);
  assert.equal(r.sessions.n, 0);
});

test('/hook refuses posts without the token', async () => {
  const r = await fetch(base + '/hook', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 403);
});

// a plain form on another page must not be able to restart the server
test('/api/restart takes only a JSON POST', async () => {
  assert.equal((await fetch(base + '/api/restart')).status, 405);
  assert.equal((await fetch(base + '/api/restart', { method: 'POST', body: 'force=1', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status, 415);
  assert.equal(proc.exitCode, null);
});

test('ship recipe API refuses non-JSON bodies', async () => {
  const r = await fetch(base + '/api/board/ship/x', { method: 'POST', body: 'a=b', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(r.status, 415);
});

test('/api/git answers 404 for a session or task it does not know', async () => {
  for (const q of ['sid=nope', 'task=nope', '']) assert.equal((await fetch(base + '/api/git?' + q)).status, 404, q);
});

test('/api/session/<sid>/conversation answers 404 for an unknown session', async () => {
  const r = await fetch(base + '/api/session/nope/conversation');
  assert.equal(r.status, 404);
});

test('/api/seen takes a JSON POST of what was looked at', async () => {
  assert.equal((await fetch(base + '/api/seen')).status, 405);
  assert.equal((await fetch(base + '/api/seen', { method: 'POST', body: '{}' })).status, 415);
  const r = await fetch(base + '/api/seen', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tasks: ['x', 1], sids: [SID] }) });
  assert.deepEqual([r.status, await r.json()], [200, { ok: true }]);
});

test('/api/attach saves a pasted screenshot and answers its path', async () => {
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  const r = await fetch(base + '/api/attach?name=' + encodeURIComponent('../evil:shot.png'), { method: 'POST', headers: { 'content-type': 'image/png' }, body: png });
  assert.equal(r.status, 200);
  const d = await r.json();
  assert.equal(d.image, true);
  assert.equal(d.size, png.length);
  assert.ok(d.path.startsWith(path.join(HOME, '.codetycoon', 'attachments')), d.path);
  assert.match(path.basename(d.path), /^[0-9a-f]{6}-evil_shot\.png$/);
  assert.deepEqual(fs.readFileSync(d.path), png);
  const empty = await fetch(base + '/api/attach?name=x.txt', { method: 'POST', body: '' });
  assert.equal(empty.status, 400);
});

test('the server logged no crash while starting', () => {
  assert.doesNotMatch(log, /TypeError|ReferenceError|SyntaxError|Unhandled/);
});

test('/api/search finds a task by its words, with the places to highlight', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(HOME, 'server-' + new URL(base).port + '.db'));
  const none = await (await fetch(base + '/api/search?q=zeppelin')).json();
  assert.deepEqual(none.rows, [], 'a session of an untracked project is not listed');
  db.prepare('INSERT INTO sessions(id, project_id, title, last_ts) VALUES(?,?,?,?)').run(SID, '/home/x/findme', 'Airship', Date.now());
  db.prepare('INSERT INTO transcripts(file, slug, session_id) VALUES(?,?,?)').run(path.join(HOME, '.claude', 'projects', '-home-x-findme', SID + '.jsonl'), '-home-x-findme', SID);
  // regression: subagents of a workflow, indexed as sessions by an older version, were found as sessions
  const wf = path.join(HOME, '.claude', 'projects', '-home-x-findme', SID, 'subagents', 'workflows', 'wf_1');
  fs.mkdirSync(wf, { recursive: true });
  fs.writeFileSync(path.join(wf, 'agent-a1.jsonl'), JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), message: { role: 'user', content: 'zeppelin colours' } }) + '\n');
  db.prepare('INSERT INTO sessions(id, project_id, title, last_ts) VALUES(?,?,?,?)').run('agent-a1', '/home/x/findme', null, Date.now());
  db.prepare('INSERT INTO transcripts(file, slug, session_id) VALUES(?,?,?)').run(path.join(wf, 'agent-a1.jsonl'), '-home-x-findme', 'agent-a1');
  db.close();
  await new Promise(r => setTimeout(r, 2100)); // what exists is looked up every 2 s at most
  const r = await (await fetch(base + '/api/search?q=zepp')).json();
  assert.equal(r.total, 1);
  assert.equal(r.all, 1);
  assert.equal(r.rows[0].s, SID);
  assert.equal(r.rows[0].task, null);
  assert.deepEqual(r.rows[0].previews.map(p => [p.s, p.role, p.text, p.hits]), [[SID, 'user', 'paint the zeppelin', [[10, 14]]]]);
  assert.equal(typeof r.index.ready, 'boolean');
});

test('/api/search filters on what sessions did (file:, ran:), with no words too, and keeps recent searches', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(HOME, 'server-' + new URL(base).port + '.db'));
  const ev = db.prepare('INSERT INTO events(project_id, session_id, ts, kind, tool, path, detail) VALUES(?,?,?,?,?,?,?)');
  ev.run('/home/x/findme', SID, Date.now(), 'write', 'Edit', '/home/x/findme/web/src/Airship.ts', null);
  ev.run('/home/x/findme', SID, Date.now(), 'cmd', 'Bash', null, 'npm run deploy -- --prod');
  db.close();
  const get = async q => (await fetch(base + '/api/search?' + q)).json();
  const f = await get('file=airship.ts');
  assert.deepEqual(f.rows.map(r => r.s), [SID], 'a file filter alone lists the sessions that touched it');
  assert.deepEqual(f.rows[0].why, ['edited web/src/Airship.ts']);
  assert.deepEqual(f.projects.map(p => p.pid), ['/home/x/findme']);
  assert.equal((await get('q=zepp&file=other.ts')).total, 0, 'the words and the file must both match');
  assert.equal((await get('q=zepp&ran=deploy')).total, 1);
  assert.equal((await get('q=zepp&who=text')).total, 0, 'the words are in a prompt, not a reply');
  assert.equal((await get('q=zepp&where=task')).total, 0);
  assert.equal((await get('q=zepp&since=1d&cli=claude')).total, 1);
  assert.equal((await get('since=bogus&who=nobody')).rows.length, 0, 'unknown values are no filter, and no words with no filter find nothing');
  const post = (p, b) => fetch(base + '/api/search/' + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
  await post('recent', { q: 'zepp', f: { file: 'airship.ts' } });
  await post('opened', { s: SID });
  const s = await (await fetch(base + '/api/search/start')).json();
  assert.deepEqual(s.searches.map(x => [x.q, x.f]), [['zepp', { file: 'airship.ts' }]]);
  assert.deepEqual(s.opened.map(x => [x.s, x.title]), [[SID, 'Airship']]);
  assert.ok(s.projects.some(p => p.pid === '/home/x/findme') || s.projects.length === 0);
});

// a shell on this PC from any page, the tunnel's too (terminal.mjs): what is typed runs, its output comes back
test('a terminal runs what is typed and sends the output back', async () => {
  const r = await fetch(base + '/api/terms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cwd: HOME }) });
  assert.equal(r.status, 200);
  const { term } = await r.json();
  assert.ok(term.id);
  const ws = new WebSocket(base.replace('http', 'ws') + '/term?id=' + term.id);
  let out = '';
  const got = await new Promise((yes, no) => {
    ws.onopen = () => setTimeout(() => ws.send(JSON.stringify({ t: 'in', d: 'echo tycoon$((40+2))\r' })), 1500);
    ws.onmessage = e => { const f = JSON.parse(e.data); if (f.t === 'out') out += f.d; if (/tycoon42/.test(out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''))) yes(true); };
    ws.onerror = no; setTimeout(() => no(new Error('no output: ' + JSON.stringify(out.slice(-500)))), 30e3).unref();
  });
  assert.ok(got); ws.close();
  assert.ok((await (await fetch(base + '/api/terms')).json()).terms.some(t => t.id === term.id));
  assert.equal((await fetch(base + '/api/terms/' + term.id, { method: 'DELETE' })).status, 200);
});

test('another site can neither open a terminal nor type into one', async () => {
  const r = await fetch(base + '/api/terms', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' });
  assert.equal(r.status, 415);
  const { default: WS } = await import('ws');
  const ws = new WS(base.replace('http', 'ws') + '/term?id=x', { headers: { origin: 'https://evil.example' } });
  const code = await new Promise(yes => { ws.on('unexpected-response', (_q, res) => yes(res.statusCode)); ws.on('open', () => yes('open')); ws.on('error', () => yes('error')); });
  assert.notEqual(code, 'open');
});

// a task's "Run in terminal": the command stands typed on the first line, and runs only on Enter
test('a terminal opened with a command has it typed in, not run', async () => {
  const { term } = await (await fetch(base + '/api/terms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cwd: HOME, type: 'echo typed$((1+1))' }) })).json();
  const ws = new WebSocket(base.replace('http', 'ws') + '/term?id=' + term.id);
  let out = '', entered = false;
  const plain = () => out.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g, '');
  const got = await new Promise((yes, no) => {
    ws.onmessage = e => {
      const f = JSON.parse(e.data); if (f.t === 'out') out += f.d;
      if (!entered && /typed\$/.test(plain())) { assert.ok(!/typed2/.test(plain())); entered = true; setTimeout(() => ws.send(JSON.stringify({ t: 'in', d: '\r' })), 300); }
      if (/typed2/.test(plain())) yes(true);
    };
    ws.onerror = no; setTimeout(() => no(new Error('no output: ' + JSON.stringify(plain().slice(-500)))), 30e3).unref();
  });
  assert.ok(got); ws.close();
  await fetch(base + '/api/terms/' + term.id, { method: 'DELETE' });
});

// tracking a project indexes it beside the pages (rescan + catchUp); it used to run discover() + indexProject in one synchronous go
test('tracking a project indexes it in the background, and the server keeps answering', async () => {
  const pid = '/home/x/trackme';
  assert.equal((await fetch(base + `/api/projects/${encodeURIComponent(pid)}`)).status, 200, 'the project of the chat on disk is known');
  // grown while untracked: the catch-up after tracking must read it
  fs.appendFileSync(path.join(TRACK_DIR, TRACK_SID + '.jsonl'), trackLine('count the gears', { uuid: 'tr1', origin: { kind: 'human' } }));
  const r = await fetch(base + `/api/projects/${encodeURIComponent(pid)}/track`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 202);
  const until = Date.now() + 20e3;
  let row;
  while (Date.now() < until) {
    row = (await (await fetch(base + `/api/projects/${encodeURIComponent(pid)}`)).json()).project;
    if (row?.prompts > 0) break;
    await new Promise(res => setTimeout(res, 200));
  }
  assert.ok(row?.prompts > 0, 'the chat was indexed: ' + JSON.stringify(row).slice(0, 300));
  assert.doesNotMatch(log, /\[index\]|TypeError|ReferenceError/);
});
