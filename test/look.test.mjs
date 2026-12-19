// What the UX audit of 2026-12 fixed and a later change could quietly undo (docs/ux-audit-2026-12.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const { planShown, STATE } = await import('../web/src/taskstate.ts');

const { cityError } = await import('../web/src/cityerror.ts');

// regression: a city that could not be loaded said "Could not load: 500 /api/projects/c%3A%2F…/city"
test('a city that fails says why in words, never an address', () => {
  assert.equal(cityError({ status: 500, body: { error: 'database is locked' } }), 'The city could not be built: database is locked.');
  assert.equal(cityError({ status: 502, body: null }), 'The city could not be built: error 502.');
  assert.match(cityError({}), /does not answer/);
  assert.match(cityError({ status: 404 }), /does not know this project/);
});

const dir = fileURLToPath(new URL('../web/src/', import.meta.url));
const read = f => fs.readFileSync(dir + f, 'utf8');

// regression: table headings, state labels and chart ticks were 10.5-11.5 px
test('no words under 12 px', () => {
  const small = [];
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.css')))
    read(f).split(/\r?\n/).forEach((l, i) => {
      if (/content: '[!✓✕]/.test(l) || l.startsWith('.vz-busy-badge')) return; // a sign in a dot, not words
      if (/font(-size)?:[^;{}]*(?<![\d.])([0-9]|1[01])(\.\d+)?px/.test(l)) small.push(`${f}:${i + 1} ${l.trim().slice(0, 80)}`);
    });
  assert.deepEqual(small, []);
});

// regression: these boxes had only a placeholder, which is gone once something is typed
test('boxes a screen reader could not name have a name', () => {
  for (const [f, cls] of [['chat.ts', 'bd-text'], ['docpage.ts', 'ch-input'], ['phone.ts', 'ph-text'], ['cityview.ts', 'search']]) {
    const box = read(f).split(`class: '${cls}'`)[1]?.slice(0, 260);
    assert.match(box || '', /'aria-label': '/, `${f} .${cls}`);
  }
});

test('a task shows its plan while it has several steps to go', () => {
  const steps = [{ n: 1 }, { n: 2 }];
  assert.equal(planShown({ steps, state: 'running' }), true);
  assert.equal(planShown({ steps, state: 'failed' }), true);
  assert.equal(planShown({ steps, state: 'done' }), false);
  assert.equal(planShown({ steps: [{ n: 1 }], state: 'running' }), false);
  assert.equal(planShown({ state: 'running' }), false);
});

// regression: the same work read "Running" on a task and "Working" on its session and in the sidebar
test('work under way has one word', () => assert.equal(STATE.running, 'Working'));

// regression: what waits on the user was a card with a thick red edge; the user, 2026-12-17: no
// red outlines on cards, their label says it
test('no card has a red edge', () => {
  const bad = [];
  for (const f of ['board.css', 'phone.css', 'styles.css', 'permcard.css', 'taskpage.css'])
    for (const m of read(f).matchAll(/([^{}]+)\{([^{}]*)\}/g))
      if (/\.(bd-item|ls-one|task\.live|toast\.needs-you)(?![\w-])[^ ]*\s*(,|$)/.test(m[1].trim()) && /(border[\w-]*|box-shadow):[^;]*--red/.test(m[2])) bad.push(f + ' ' + m[1].trim());
  assert.deepEqual(bad, []);
});

// an arrow says where a press takes you: arrow() in util.ts, which turns with what it opens. A typed ▸
// pointed right at what came out under it, and jumped to ▾
test('arrows of what opens are drawn by arrow()', () => {
  const dir = new URL('../web/src/', import.meta.url), bad = [];
  for (const f of fs.readdirSync(dir).filter(f => /\.(ts|css)$/.test(f) && f !== 'schematic.ts')) fs.readFileSync(new URL(f, dir), 'utf8').split('\n').forEach((l, i) => { if (/[▸▾▴◂]/.test(l.replace(/\/\/.*/, ''))) bad.push(`${f}:${i + 1}`); });
  assert.deepEqual(bad, []);
});

// regression: the mode in use was marked with a thick bar at its side; a menu marks what is picked with a tick
test('no menu marks the picked one with a bar', () => {
  for (const f of ['permcard.css', 'modelpick.css', 'stopask.css']) assert.doesNotMatch(read(f), /box-shadow: inset [1-9]\d*px 0 0/, f);
});

// regression: the mic, Attach and git icons stood in boxes of their own, with Merge between them
test('the icons by a prompt box are bare and stand together, the buttons after them', () => {
  assert.match(read('styles.css'), /\.icon-btn \{[^}]*border: 0;[^}]*background: none;/);
  assert.match(read('voice.css'), /\.vc\.docked \.vc-btn \{[^}]*border: 0;[^}]*background: none;/);
  assert.match(read('foot.ts'), /p\.opts, p\.icons, h\('div', \{ class: 'tp-acts' \}, p\.acts\), p\.stop \|\| null, p\.send/);
  for (const f of ['board.ts', 'chat.ts']) assert.match(read(f), /fillFoot\(/); // a task's page and a session's: one box
});

// regression: Analytics draws the mic's slot once its data is here, after the page was announced; the
// mic floated over the "30 days" button for up to a second
test('Analytics calls the mic once its slot is there', () => {
  assert.match(read('overview.ts'), /'vc-slot'[^\n]*\n\s*dispatchEvent\(new Event\('vz-view'\)\)/);
});

// regression: on the phone a line of the list had its state and project over the words, as far from its
// own as from the next one's, and a big "Open session" button; the words were the first line only
// ("For code tycoon:"), cut at the edge. The user, 2026-12-17: which words belong to which session?
test('a phone\'s list is lines that are links: the words first, then where it stands', () => {
  const row = read('listrow.ts');
  assert.ok(row.indexOf("class: 'ls-title'") < row.indexOf("class: 'ls-meta'"));
  assert.match(row, /l\.href \? arrow\('right'/);
  assert.match(read('listrow.css'), /:not\(:first-child[^{]*\{ border-top: 1px solid/);
  assert.match(read('listrow.css'), /\.ls-title \{[^}]*-webkit-line-clamp: 2/);
  const board = read('board.ts'), lean = board.slice(board.indexOf('private row('), board.indexOf('// phone: an open task'));
  assert.match(lean, /lineRow\(\{ title: name \|\| titleOf\(t\)[\s\S]*href: t\.pending \? null : taskHash\(t\.id\)/);
  assert.doesNotMatch(lean.slice(lean.indexOf('!isOpen')), /openBtn/);
  for (const f of ['board.ts', 'phone.ts']) assert.match(read(f), /lineRow\(/, f);
});

// regression: Claude's messages in the middle of the work had the same grey dot and the same black
// text as the commands around them, so a message worth reading looked like one more step
test("Claude's words stand apart from the work", () => {
  const css = read('conv.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = sel => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(m => (m[1].trim() === sel || m[1].split(',').some(s => s.trim() === sel))).map(m => m[2]).join(';');
  for (const sel of ['.cv-fold', '.cv-head', '.tm-cmd']) assert.match(rule(sel), /color: var\(--cv-quiet\)/, sel);
  assert.match(rule(':is(.cv-list, .ch-list, .cv-turn, .cv-did) > .cv-text::before'), /background: var\(--text\)/);
  assert.doesNotMatch(rule('.cv-text'), /color: var\(--cv-quiet\)/);
  // regression: a finished turn's reply read as one more step of the work, on the rail like the calls
  const reply = rule(':is(.cv-list, .ch-list, .cv-turn) > .cv-text.cv-reply');
  assert.match(reply, /background: none/);
  assert.match(reply, /border-top: 1px solid var\(--line\)/);
  assert.match(rule(':is(.cv-list, .ch-list, .cv-turn) > .cv-text.cv-reply::before'), /content: none/);
});

// regression: on an iPhone a tap leaves :hover on a control, and a picker in the prompt box kept a black
// ring after the user had pressed Attach beside it (the user, 2026-12-19): the hover looks of the
// controls in a prompt box are for a mouse only, inside @media (hover: hover)
test('prompt box controls change their look on hover only with a mouse', () => {
  const CTRL = /\.(perm-sw|mp-btn|chip|vc-btn|stop-btn|bd-sel|icon-btn)\b[^,{]*:hover/;
  const bare = [];
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.css'))) {
    const css = read(f).replace(/\/\*[\s\S]*?\*\//g, '');
    const stack = [];
    for (const m of css.matchAll(/([^{}]*)([{}])/g)) {
      const pre = m[1].trim();
      if (m[2] === '{') {
        const mouse = stack.some(s => s) || /^@media[^{]*hover:\s*hover/.test(pre);
        if (!pre.startsWith('@') && !mouse && CTRL.test(pre)) bare.push(`${f}: ${pre.replace(/\s+/g, ' ').slice(0, 90)}`);
        stack.push(mouse);
      } else stack.pop();
    }
  }
  assert.deepEqual(bare, []);
});

// regression: the Terminal icon's svg had no size; iPhone Safari drew it 0 wide, so its button stood empty at the
// end of the icon line and the line looked off centre (the user, 2026-12-19). Chrome sizes it, so the gate passed.
test('every bare icon of a prompt box has a size of its own', () => {
  for (const [f, name] of [['termopen.ts', 'ICON'], ['gitchip.ts', 'GIT'], ['voice.ts', 'MIC']]) {
    const svg = read(f).match(new RegExp('const ' + name + " = '(<svg[^>]*>)"))?.[1] || '';
    assert.match(svg, /width="\d+" height="\d+"/, f);
  }
  assert.match(read('styles.css'), /\.icon-btn > svg[^{]*\{[^}]*width: 18px; height: 18px;/);
});
