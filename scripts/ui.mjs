#!/usr/bin/env node
// The UI gate: `npm run ui` (also the last step of `npm run gate`).
// A real Chrome opens the built app on a made-up home (test/ui/world.mjs) at phone, tablet and
// desktop width, looks at each page at rest, then presses everything that opens and closes and
// looks at every frame of it (test/ui/checks.js says what is wrong). Animations are paused and
// stepped by hand, so a busy machine gives the same answer as an idle one.
//
//   npm run ui                      everything
//   npm run ui -- session desktop   only scenes and screens with one of these words
//   npm run ui -- --shots <folder>  also keep pictures: each page, and each frame of what failed
//   npm run ui -- --accept          write what fails now into test/ui/known.json
//
// known.json is the debt: what was already wrong when the gate came. It does not block, anything
// else does, and an entry that is fixed must be taken out, so the list only gets shorter.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { makeWorld } from '../test/ui/world.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = process.argv.slice(2), opt = n => { const i = args.indexOf(n); return i < 0 ? null : args.splice(i, 2)[1]; };
const shots = opt('--shots'), accept = args.includes('--accept'), only = args.filter(a => !a.startsWith('-'));
const KNOWN = path.join(ROOT, 'test', 'ui', 'known.json');
const CHECKS = fs.readFileSync(path.join(ROOT, 'test', 'ui', 'checks.js'), 'utf8');

const SCREENS = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 },
  tablet: { viewport: { width: 768, height: 1024 } },
  desktop: { viewport: { width: 1280, height: 800 } },
};
// a page, and how to know that it is there. task: what the board says about it instead (a task
// that works cannot be seeded: the server would see that nothing runs). open: how many controls of
// each kind are pressed
const SCENES = w => {
  const p = '#/p/' + encodeURIComponent(w.pid);
  return {
    home: { hash: '#/', ready: '[data-prompt]' },
    project: { hash: p, ready: '[data-prompt]' },
    session: { hash: `${p}/chat/${w.sids.done}`, ready: '.cv-fold', open: 2 },
    'session-short': { hash: `${p}/chat/${w.sids.short}`, ready: '.cv-fold', open: 1 },
    'task-done': { hash: '#/task/uidone', ready: '.cv-fold', open: 2 },
    'task-asks': { hash: '#/task/uiask', ready: '.cv-fold' },
    // its answer is the conversation's last message: never repeated in the foot, which then took the page (absent: must not be there)
    'task-answer': { hash: '#/task/uianswer', ready: '.bd-todo .bd-q', absent: '.bd-todo .bd-reply', open: 0 }, // its folds are task-asks' own
    'task-several-asks': { hash: '#/task/uiasks', ready: '.bd-sendall', open: 0 },
    'task-failed': { hash: '#/task/uifail', ready: '.cv-fold' },
    // finished, its branch not merged: the message box says so, no card above it
    'task-unmerged': { hash: '#/task/uidone', ready: '.tp-box .tp-merge', open: 0, task: { wt: { branch: 'task/4bec050030', base: 'main', merge: { state: 'conflict', why: 'uncommitted changes in the main folder touch the same files', files: ['docs/history/mbe-and-retail.md'] } } } },
    'task-working': { hash: '#/task/uidone', ready: '.tm-cmd', open: 2, task: { state: 'running', finished: null, tldr: null, summary: null } },
    // fresh sessions: a brief at the top, the one they came from a link away, nested in the lists
    'session-fresh': { hash: `${p}/chat/${w.sids.fresh}`, ready: '.cv-hline', open: 1 },
    'task-fresh': { hash: '#/task/uichild', ready: '.cv-hline', open: 1 },
    // written while you look: one step at a time comes in (grow: the list they come into)
    'session-writing': { hash: `${p}/chat/${w.sids.short}`, ready: '.cv-work .th', grow: '.cv-list' },
    'task-writing': { hash: '#/task/uidone', ready: '.cv-work .th', grow: '.cv-list', task: { state: 'running', finished: null, tldr: null, summary: null } },
    // from one to the next and back, as with clicks in the sidebar: each comes in once, as one page
    'open-session': { hash: '#/', ready: '[data-prompt]', turns: [`${p}/chat/${w.sids.done}`, `${p}/chat/${w.sids.short}`, '#/task/uidone', `${p}/chat/${w.sids.done}`, '#/task/uiask', '#/task/uidone'] },
    // a follow-up is sent from the box at the foot (send: the box), on a slow line
    'task-send': { hash: '#/task/uidone', ready: '.cv-fold', send: '.tp-box [data-prompt]' },
    'session-send': { hash: `${p}/chat/${w.sids.done}`, ready: '.cv-fold', send: '.tp-box [data-prompt]' },
    // typing in the foot box, then a picker (where it goes, permissions, model): the words keep the caret
    // words left unsent in a finished session's box: a Drafts list, and the mark on its row
    'home-drafts': { hash: '#/', ready: '.ph-drafts .ls-row, .sd-unsent', unsent: { key: 'chat:' + w.sids.done, href: `${p}/chat/${w.sids.done}`, title: 'Make the footer stop jumping', text: 'and check it on the phone too, the box must not jump when the keyboard opens' } },
    // the mic of a session's foot box pressed (a made-up microphone): its panel stands on the screen, beside the mic
    'session-voice': { hash: `${p}/chat/${w.sids.done}`, ready: '.cv-fold', mic: true, clicks: ['.tp-box [data-prompt]', '.vc.docked .vc-btn'], shown: '.vc-panel.open' },
    'session-picks': { hash: `${p}/chat/${w.sids.done}`, ready: '.cv-fold', picks: { box: '.tp-box [data-prompt]', buttons: '.tp-box .tp-opts [aria-haspopup]' } },
    // the city itself is not looked at, but what stands there before it is, and when it fails
    'city-wait': { hash: p + '/city', ready: '.map-wait', not: 'phone', city: 'wait' },
    'city-fails': { hash: p + '/city', ready: '.map-wait [role=alert]', not: 'phone', city: 'fails' },
    // a shell on the PC (termpage.ts): a real one, in the made-up home
    terminal: { hash: '#/term', ready: '.xterm-rows > div' },
    // what has finished, by day, with the search (historypage.ts)
    history: { hash: '#/history', ready: '.hs-day .ls-row' },
    // the search's panel: pressed (its filters, the last searches), then with words typed (search: what is typed)
    'search-panel': { hash: '#/', ready: '[data-prompt]', search: '' },
    'search-found': { hash: '#/', ready: '[data-prompt]', search: 'jumps' },
    'analytics-usage': { hash: '#/analytics/usage', ready: '[data-prompt]', not: 'phone' },
    'analytics-sessions': { hash: '#/analytics/sessions', ready: '[data-prompt]', not: 'phone' },
    'analytics-llm': { hash: '#/analytics/llm', ready: '.co-more', not: 'phone' },
    'analytics-backup': { hash: '#/analytics/backup', ready: '.sa-more', not: 'phone' },
    'analytics-projects': { hash: '#/analytics/projects', ready: '[data-prompt]', not: 'phone' },
    // Add a project from the task box's picker: Browse…, the path, the trail of folders (clicks: pressed in turn, then shown: waited for)
    'add-project': { hash: '#/', ready: '[data-prompt]', clicks: ['.pp-sel', '.pp-add'], shown: '.pp-trail .pp-here' },
  };
};

// no CLI runs here, so the models to pick come from this list
// as the server sends them ({ id, desc }): as plain words the effort bar was never drawn, and the phone's
// row of icons looked narrower than on a real phone (the user, 2026-12-19)
const E = ['low', 'medium', 'high', 'xhigh', 'max'].map(id => ({ id, desc: id }));
const MODELS = {
  models: [{ id: 'claude-opus-5-5', label: 'Opus 5.5', prov: 'claude', desc: 'Most capable for complex work', efforts: E, effort: 'high' }, { id: 'claude-sonnet-5', label: 'Sonnet 5', prov: 'claude', desc: 'Best for everyday tasks', efforts: E, effort: 'high' }, { id: 'claude-haiku-5', label: 'Haiku 5', prov: 'claude', desc: 'Fastest for quick answers', efforts: [] },
    { id: 'gpt-6.1-sol', label: 'Sol (GPT-6.1)', prov: 'codex', desc: 'The strongest one', efforts: E, effort: 'medium' }],
  groups: [{ id: 'claude', label: 'Anthropic', cli: 'Claude Code' }, { id: 'codex', label: 'OpenAI', cli: 'Codex' }], offer: ['openrouter'],
};
const PROJECT_MODEL = { id: 'claude-opus-5-5', label: 'Opus 5.5', prov: 'claude', efforts: E, effort: 'high' };

async function launch() {
  const tried = [];
  for (const o of [{ channel: 'chrome' }, {}, { channel: 'msedge' }]) try { return await chromium.launch({ ...o, args: ['--force-color-profile=srgb'] }); } catch (e) { tried.push(e.message.split('\n')[0]); }
  throw new Error('The UI gate needs a browser: install Chrome, or run `npx playwright install chromium`.\n' + tried.join('\n'));
}

const t0 = Date.now();
const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-ui-dist-'));
const found = []; // { scene, screen, rule, at, say }
let world, browser, ran = 0, presses = 0, code = 1;
try {
  const b = spawnSync(process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  if (b.status) throw new Error('the build failed');
  [world, browser] = await Promise.all([makeWorld({ root: ROOT, dist }), launch()]);
  console.log(`built and started in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  const wanted = (scene, screen) => !only.length || ['scene', 'screen'].every((_, i) => { const names = i ? Object.keys(SCREENS) : Object.keys(SCENES(world)); const mine = only.filter(o => names.some(n => n.includes(o))); return !mine.length || mine.some(o => [scene, screen][i].includes(o)); });
  const jobs = Object.entries(SCENES(world)).flatMap(([scene, s]) => Object.keys(SCREENS).filter(x => x !== s.not && wanted(scene, x)).map(screen => ({ scene, s, screen })));
  if (!jobs.length) throw new Error('no scene matches ' + only.join(' '));
  await Promise.all(Array.from({ length: 3 }, async () => { for (let j; (j = jobs.shift());) await look(j); }));
  code = report();
} catch (e) { console.error(e.stack || e.message); if (world) console.error(world.log().slice(-1500)); }
await browser?.close().catch(() => {});
await world?.stop();
fs.rmSync(dist, { recursive: true, force: true, maxRetries: 3 });
process.exit(code);

async function look({ scene, s, screen }) {
  const ctx = await browser.newContext({ ...SCREENS[screen], reducedMotion: 'no-preference', locale: 'en-US' });
  const page = await ctx.newPage(), where = `${scene}/${screen}`;
  const add = list => { for (const f of list) if (!found.some(x => x.scene === scene && x.screen === screen && x.rule === f.rule && x.at === f.at)) found.push({ scene, screen, ...f }); };
  page.setDefaultTimeout(30e3);
  page.on('pageerror', e => add([{ rule: 'script-error', at: e.message.slice(0, 80), say: (e.stack || '').split('\n')[1]?.trim() || '' }]));
  page.on('console', m => { if (m.type() === 'error' && !(s.city === 'fails' && /status of 500/.test(m.text()))) add([{ rule: 'console-error', at: m.text().replace(/\d{4,}/g, '#').slice(0, 100), say: m.location().url || '' }]); });
  // a sent prompt: the server takes a second to say yes
  const sent = async r => { await new Promise(ok => setTimeout(ok, 1000)); return r.fulfill({ json: { ok: true, mode: 'continue', why: 'same topic' } }).catch(() => {}); };
  if (s.send) await ctx.route(u => /^\/api\/session\/[^/]+\/next$/.test(u.pathname), r => r.request().method() === 'GET' ? r.fallback() : sent(r));
  // only this server: a page must not wait for, or tell, anyone else
  await ctx.route(u => !u.href.startsWith(world.base) && !/^(data|blob):/.test(u.href), r => r.abort());
  await ctx.route(u => /^\/api\/board/.test(u.pathname), async r => {
    if (r.request().method() !== 'GET') return s.send ? sent(r) : r.abort(); // it looks, it starts nothing
    // regression: a request cut on its way (the page closing at the end of a scene, a reset socket)
    // threw out of this handler and the unhandled rejection killed the whole gate (ECONNRESET)
    const res = await r.fetch().catch(() => null);
    if (!res) return r.abort().catch(() => {});
    const j = await res.json().catch(() => null);
    const fix = t => s.task && t?.id === s.hash.split('/').pop() ? { ...t, ...s.task, runs: s.task.state === 'running' ? t.runs?.map(x => ({ ...x, ended: null })) : t.runs } : t;
    if (j?.tasks) j.tasks = j.tasks.map(fix); else if (j?.task) j.task = fix(j.task);
    if (j?.groups) { Object.assign(j, MODELS); if ('project' in j) j.project = PROJECT_MODEL; for (const p of j.projects || []) p.model = PROJECT_MODEL; }
    return r.fulfill({ response: res, json: j }).catch(() => {});
  });
  if (s.city) await ctx.route(u => /^\/api\/projects\/[^/]+\/city$/.test(u.pathname), r => s.city === 'fails' ? r.fulfill({ status: 500, json: { error: 'database is locked' } }) : null);
  // a suggested follow-up is a model call: here there is none
  await ctx.route(u => u.pathname.startsWith('/api/suggest'), r => r.fulfill({ json: { text: 'Run the tests once more and tell me what is left.' } }));
  // a conversation that is being written: the session as it stood after each step
  let at = 2, steps = 99;
  if (s.grow) await ctx.route(u => /^\/api\/session\/[^/]+\/conversation$/.test(u.pathname), async r => {
    const u = new URL(r.request().url()); u.searchParams.delete('ver');
    const j = await r.fetch({ url: u.href }).then(x => x.json()).catch(() => null), all = [];
    if (!j?.messages) return r.abort().catch(() => {}); // cut on its way (see above)
    // a call is there twice: while it runs, then with what came back
    j.messages.forEach((m, i) => { const was = j.messages.slice(0, i); if (m.k === 'tool') all.push([...was, { ...m, out: null, rows: null }]); all.push([...was, m]); });
    steps = all.length;
    const messages = all[Math.min(at, steps) - 1];
    return r.fulfill({ json: { ...j, messages, total: messages.length, state: 'working', ver: 'step' + at } }).catch(() => {});
  });
  let n = 0;
  const pic = async name => { if (shots) { fs.mkdirSync(path.join(shots, scene), { recursive: true }); await page.screenshot({ path: path.join(shots, scene, `${screen}-${name}.png`) }); } };
  try {
    await page.addInitScript(CHECKS);
    // a microphone that hums: the voice panel opens on 'Listening…' and stays
    if (s.unsent) await page.addInitScript(u => { localStorage.setItem('vz-unsent:' + u.key, JSON.stringify({ text: u.text, at: Date.now() - 600e3, title: u.title, href: u.href })); }, s.unsent);
    if (s.mic) await page.addInitScript(() => { navigator.mediaDevices.getUserMedia = async () => { const ac = new AudioContext(), o = ac.createOscillator(), d = ac.createMediaStreamDestination(); o.connect(d); o.start(); return d.stream; }; });
    await page.exposeFunction('uiShot', t => pic(`press${n}-${String(t).padStart(4, '0')}`));
    await page.goto(world.base + '/' + s.hash, { waitUntil: 'load' });
    await page.waitForSelector(s.ready);
    for (const c of s.clicks || []) await page.locator(c + ':visible').first().click();
    if (s.shown) await page.waitForSelector(s.shown);
    if (s.search != null) {
      await page.locator('.cs-in:visible').first().click();
      if (s.search) await page.keyboard.type(s.search);
      await page.waitForSelector(s.search ? '.cs-list .cs-note[data-key=head]' : '.cs-tools .cs-fb');
      await page.waitForTimeout(600);
    }
    if (s.city !== 'wait') await page.waitForFunction(() => !window.uiGate.pending(), null, { timeout: 15e3 }).catch(() => add([{ rule: 'never-loads', at: 'page', say: 'a placeholder is still there after 15 s' }]));
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(400);
    await page.evaluate(() => window.uiGate.rest());
    ran++;
    await pic('rest');
    if (s.absent && await page.$(s.absent)) add([{ rule: 'repeated', at: s.absent, say: 'shown at the foot though the conversation above already has it' }]);
    add(await page.evaluate(() => window.uiGate.still()));
    add(await page.evaluate(() => window.uiGate.steady()));
    if (!s.turns && !s.grow && !s.send) {
      add(await page.evaluate(() => window.uiGate.pins()));
      // pictures of one prompt pinned, and of the next one pushing it out
      if (shots) for (const off of [200, 60, 30]) if (await page.evaluate(o => window.uiGate.handOff(o), off)) await pic('prompt-' + off);
      if (shots) await page.evaluate(() => window.uiGate.handOff(null));
    }

    // regression: a picker opened while typing in the foot box took the focus, the phone's keyboard
    // dropped and the page jumped under its menu, and closing it folded the box (the user, 2026-12-19)
    if (s.picks) {
      // regression: on a tablet the pickers (in words) filled a line and the mic, Attach and the git status
      // went under them; wider than a phone the pickers, the icons and Go! stand on one line (the user, 2026-12-19)
      if (screen !== 'phone') {
        const row = await page.evaluate(() => {
          const ys = [...document.querySelectorAll('.tp-box .tp-opts [aria-haspopup], .tp-box .box-icons > *, .tp-box .chip.go')].filter(e => e.offsetWidth).map(e => { const r = e.getBoundingClientRect(); return r.top + r.height / 2; });
          return { n: ys.length, spread: Math.round(Math.max(...ys) - Math.min(...ys)) };
        }).catch(e => ({ err: e.message }));
        if (row.err || row.n < 5 || row.spread > 6) add([{ rule: 'foot-layout', at: '.tp-box', say: 'the pickers, the mic, Attach, the git status and Go! should stand on one line: ' + JSON.stringify(row) }]);
        return await ctx.close(); // a mouse has no keyboard to drop
      }
      await page.locator(s.picks.box + ':visible').first().click();
      await page.keyboard.type('Half a thought');
      const tap = sel => (screen === 'phone' ? page.locator(sel).first().tap() : page.locator(sel).first().click());
      const state = () => page.evaluate(box => ({ words: !!document.activeElement?.closest(box), open: !!document.querySelector('.tp-bar.tp-open') }), s.picks.box);
      // the open box on a phone (the user, 2026-12-19): the pickers and the icons on one line, then Go!
      // on a line of its own, in the middle
      const lay = await page.evaluate(() => {
        const box = document.querySelector('.tp-box').getBoundingClientRect(), mid = e => { const r = e.getBoundingClientRect(); return { y: r.top + r.height / 2, x: r.left + r.width / 2, top: r.top, bottom: r.bottom, left: r.left, right: r.right, h: r.height }; };
        const icons = [...document.querySelectorAll('.tp-box .tp-opts [aria-haspopup], .tp-box .box-icons > *')].filter(e => e.offsetWidth).map(mid), ys = icons.map(i => i.y);
        const go = mid(document.querySelector('.tp-box .chip.go'));
        // the line in the middle of the box, also when it holds fewer icons than here (no Terminal on the user's phone)
        const rowOff = () => { const rs = [...document.querySelectorAll('.tp-box .tp-opts [aria-haspopup], .tp-box .box-icons > *')].filter(e => e.offsetWidth).map(e => e.getBoundingClientRect()); return Math.round(Math.abs((Math.min(...rs.map(r => r.left)) + Math.max(...rs.map(r => r.right))) / 2 - (box.left + box.width / 2))); };
        const last = document.querySelector('.tp-box .box-icons > :last-child'), was = last?.style.display ?? '';
        if (last) last.style.display = 'none';
        const lessOff = rowOff();
        if (last) last.style.display = was;
        return { spread: Math.round(Math.max(...ys) - Math.min(...ys)), below: icons.every(i => go.top >= i.bottom), off: Math.round(Math.abs(go.x - (box.left + box.width / 2))), h: go.h, rowOff: Math.max(rowOff(), lessOff) };
      }).catch(e => ({ err: e.message }));
      if (lay.err || lay.spread > 6 || !lay.below || lay.off > 4 || lay.rowOff > 6 || lay.h < 48) add([{ rule: 'foot-layout', at: '.tp-box', say: 'the open box should hold its pickers and icons on one line, in the middle of the box (regression: they stood to the left, the user 2026-12-19), then a big Go! in the middle under them: ' + JSON.stringify(lay) }]);
      for (let i = 0; i < await page.locator(s.picks.buttons).count(); i++) {
        n++; presses++;
        const at = `${s.picks.buttons} #${i + 1}`, b = `:nth-match(${s.picks.buttons}, ${i + 1})`;
        await tap(b); await page.waitForTimeout(500); await pic('pick' + n);
        let st = await state();
        if (!st.words) add([{ rule: 'takes-focus', at, say: 'opening its menu took the caret out of the words (a phone drops its keyboard and the page jumps)' }]);
        const item = await page.$('.perm-menu [role^=menuitem][aria-checked=false]:not([disabled]), .mp-pop .mp-row:not(.on)');
        if (item) await (screen === 'phone' ? item.tap() : item.click()); else await tap(b);
        await page.waitForTimeout(500);
        // regression: the model's popup stays open after a pick, and a phone had no way to shut it
        // but a tap on the sliver of page left above it
        if (await page.$('.mp-pop')) {
          const x = await page.$('.mp-pop .mp-close');
          if (!x || !(await x.isVisible())) add([{ rule: 'no-close', at, say: 'the model popup has no button to close it on a phone' }]);
          else { await x.tap(); await page.waitForTimeout(500); if (await page.$('.mp-pop')) add([{ rule: 'no-close', at, say: 'its close button left the model popup open' }]); }
        }
        if (await page.$('.perm-menu, .mp-pop')) await tap(b), await page.waitForTimeout(400);
        st = await state();
        if (!st.words || !st.open) add([{ rule: 'takes-focus', at, say: 'after picking, ' + (st.open ? 'the caret left the words' : 'the box folded') }]);
      }
      return await ctx.close();
    }
    if (s.turns) {
      for (const hash of s.turns) { n++; presses++; add(await page.evaluate(h => window.uiGate.turn(h), hash)); await pic('turn' + n); }
      return await ctx.close();
    }
    if (s.grow) {
      await page.exposeFunction('uiNext', () => { at += n % 3 ? 1 : 3; });
      // in turns: one that the next one interrupts half-way, one alone, three steps at once
      let drawn = 0;
      for (; at < steps && n < 14; presses++) {
        n++;
        const r = (await page.evaluate(([list, hold, pics]) => window.uiGate.grow(list, { hold, next: window.uiNext, each: pics ? t => window.uiShot(t) : null }), [s.grow, n % 3 === 1 ? 120 : null, !!shots]));
        add(r.bad); if (!r.none) drawn++;
      }
      if (drawn < 5) add([{ rule: 'never-comes', at: 'a new step', say: `the page drew ${drawn} of ${n} steps` }]);
      await pic('end');
      return await ctx.close();
    }
    if (s.send) {
      // by key, then by the button: the page itself shows the prompt on its way, so nothing is drawn over the box
      for (const how of ['key', 'button']) {
        n++; presses++;
        if (how === 'button') await page.reload({ waitUntil: 'load' }).then(() => page.waitForSelector(s.ready));
        await page.fill(s.send, 'And the same for the footer, please.');
        // regression: a prompt box (a contenteditable div) holds its words as children, and a redraw that
        // compared them replaced the box being typed in: the words and the caret must outlast the page's redraws
        await page.$eval(s.send, b => { b.uiMine = true; });
        await page.waitForTimeout(2500);
        const kept = await page.evaluate(sel => { const b = document.querySelector(sel); return { same: !!b?.uiMine, words: b?.value, focus: document.activeElement === b }; }, s.send);
        if (!kept.same || kept.words !== 'And the same for the footer, please.' || !kept.focus) add([{ rule: 'lost-words', at: 'typing in ' + s.send, say: 'a redraw replaced the box being typed in: ' + JSON.stringify(kept) }]);
        await page.evaluate(() => { window.uiOver = new Set(); const t0 = performance.now(), see = () => { for (const e of document.querySelectorAll('.vz-busy-ring, .vz-busy-badge')) if (e.style.display !== 'none') window.uiOver.add(e.className); if (performance.now() - t0 < 4000) requestAnimationFrame(see); }; see(); });
        if (how === 'key') await page.press(s.send, 'Control+Enter'); else await page.click('.tp-row > .chip.go');
        await page.waitForTimeout(500); await pic('sending-' + how);
        await page.waitForTimeout(700); await pic('sent-' + how);
        await page.waitForTimeout(1300);
        const over = await page.evaluate(() => [...window.uiOver]);
        if (over.length) add([{ rule: 'flashes', at: 'send by ' + how, say: 'drawn over the control while a prompt is sent: ' + over.join(', ') }]);
        if (await page.$eval(s.send, b => b.value)) add([{ rule: 'not-sent', at: 'send by ' + how, say: 'the words are still in the box' }]);
      }
      return await ctx.close();
    }
    // the mouse on every kind of button there is now (a phone has none): each must answer it
    const hovers = async () => {
      if (screen !== 'desktop') return;
      const still = await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; }' });
      for (const d of await page.evaluate(() => window.uiGate.buttons())) {
        await page.mouse.move(0, 0);
        const p = await page.evaluate(d => window.uiGate.aim(d), d); if (!p) continue;
        const was = await page.evaluate(d => window.uiGate.looks(d), d);
        await page.mouse.move(p.x, p.y);
        const now = await page.evaluate(d => window.uiGate.looks(d), d);
        if (was && now && was.look === now.look) add([{ rule: 'no-hover', at: was.name, say: 'it looks the same with the mouse on it' }]);
      }
      await page.mouse.move(0, 0);
      await still.evaluate(e => e.remove());
    };
    const done = new Set();
    // press one thing open, look inside it, press it closed
    const press = async (d, depth) => {
      n++; presses++;
      const r = await page.evaluate(async ({ d, pics }) => {
        const g = window.uiGate, find = () => g.get(d), o = { each: pics ? t => window.uiShot(t) : null };
        find()?.scrollIntoView({ block: 'center' }); await g.rest();
        const el = find(); if (!el) return { bad: [] };
        const sc = g.scrollerOf(el), top = sc.scrollTop, was = JSON.stringify(g.layout(el.closest('.cv-list, .ch-list, .sd-list') || document.body));
        const a = await g.film(find, { ...o, at: 'open ' + d.kind });
        return { bad: a.bad, top, was };
      }, { d, pics: !!shots });
      add(r.bad);
      if (depth < 2) {
        const inner = (await page.evaluate(d => { const el = window.uiGate.get(d), host = el?.closest('[data-key]'); return window.uiGate.toggles().filter(t => t.key && t.key !== d.key && (t.key.startsWith('t:') || t.key.startsWith(d.key)) && host && document.querySelector(`[data-key="${CSS.escape(t.key)}"]`).offsetTop >= 0); }, d)).filter(t => { const k = d.kind + '>' + t.kind; if (done.has(k)) return false; done.add(k); return true; });
        for (const t of inner) await press(t, depth + 1);
      }
      n++;
      // closed from its far end, when it has a control there ("Collapse")
      const far = await page.evaluate(async ({ d, pics }) => {
        const g = window.uiGate, host = g.get(d)?.closest('[data-key]'), end = () => document.querySelector(`[data-key="${CSS.escape(d.key + ':end')}"]`);
        if (!host || !d.key || !end()) return null;
        end().scrollIntoView({ block: 'center' }); await g.rest();
        let first = true;
        const r = await g.film(() => first ? (first = false, end()) : g.get(d), { at: 'collapse ' + d.kind, each: pics ? t => window.uiShot(t) : null });
        g.get(d)?.click(); await g.rest(); // open again, for the close below
        return r.bad.filter(b => b.rule !== 'slips');
      }, { d, pics: !!shots });
      if (far) { add(far); n++; }
      const c = await page.evaluate(async ({ d, was, top, pics }) => {
        const g = window.uiGate, find = () => g.get(d), el = find(); if (!el) return { bad: [{ rule: 'lost', at: 'close ' + d.kind, say: 'the control is gone once opened' }] };
        const sc = g.scrollerOf(el);
        sc.scrollTop = top; await g.rest();
        const a = await g.film(find, { at: 'close ' + d.kind, each: pics ? t => window.uiShot(t) : null });
        // and by someone in a hurry: opened and closed again half-way, then the other way round
        a.bad.push(...(await g.film(find, { hurry: 100, at: 'press twice ' + d.kind })).bad);
        find()?.click(); await g.rest();
        a.bad.push(...(await g.film(find, { hurry: 100, at: 'press twice ' + d.kind })).bad);
        find()?.click(); await g.rest();
        sc.scrollTop = top; await g.rest();
        const old = was && JSON.parse(was), now = g.layout(find()?.closest('.cv-list, .ch-list, .sd-list') || document.body), off = old && (old.find((x, i) => String(x) !== String(now[i])) || old.length !== now.length && ['an item', '?', '?', '?']);
        if (off) a.bad.push({ rule: 'not-the-same', at: 'close ' + d.kind, say: `opened and closed, the page is not as it was: ${off} is now ${now.find(x => x[0] === off[0])}` });
        return a;
      }, { d, was: r.was, top: r.top, pics: !!shots });
      add(c.bad);
    };
    const count = new Map();
    for (const d of await page.evaluate(() => window.uiGate.toggles())) {
      const c = count.get(d.kind) || 0; if (c >= (s.open ?? 1)) continue;
      count.set(d.kind, c + 1);
      await press(d, 0);
    }
    // menus and dialogs: each opens whole on the screen and goes with Escape
    const pops = await page.evaluate(() => window.uiGate.poppers());
    for (let i = 0; i < pops.length; i++) {
      if (pops.findIndex(p => p.kind === pops[i].kind) !== i) continue;
      n++; presses++;
      const r = await page.evaluate(async d => window.uiGate.pop(d), pops[i]);
      add(r.bad); await pic('menu-' + pops[i].kind.replace(/\W+/g, '_'));
      await hovers();
      await page.keyboard.press('Escape');
      add(await page.evaluate(async ({ d, had }) => window.uiGate.popped(d, had), { d: pops[i], had: r.had }));
    }
    await hovers();
    await pic('end');
  } catch (e) { add([{ rule: 'broken', at: 'page', say: e.message.split('\n').slice(0, 3).join(' ') }]); await pic('broken').catch(() => {}); }
  await ctx.close();
}

function report() {
  const id = f => `${f.scene} · ${f.screen} · ${f.rule} · ${f.at}`;
  const known = fs.existsSync(KNOWN) ? JSON.parse(fs.readFileSync(KNOWN, 'utf8')) : [];
  found.sort((a, b) => id(a) < id(b) ? -1 : 1);
  if (accept) { const keep = only.length ? known : []; fs.writeFileSync(KNOWN, JSON.stringify([...new Set([...keep, ...found.map(id)])].sort(), null, 1) + '\n'); console.log(`${found.length} written to test/ui/known.json`); return 0; }
  const fresh = found.filter(f => !known.includes(id(f))), ids = new Set(found.map(id)), fixed = only.length ? [] : known.filter(k => !ids.has(k));
  console.log(`${ran} pages, ${presses} things opened and closed, ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  if (found.length > fresh.length) console.log(`${found.length - fresh.length} known problems (test/ui/known.json), not blocking`);
  if (fixed.length) console.log(`\nNo longer wrong, take them out of test/ui/known.json:\n` + fixed.map(k => '  ' + k).join('\n'));
  if (!fresh.length) { console.log('The UI gate passed.'); return 0; }
  console.log(`\n${fresh.length} new problem${fresh.length > 1 ? 's' : ''}:`);
  for (const f of fresh) console.log(`  ${id(f)}\n      ${f.say}`);
  console.log(`\nSee it: npm run ui -- ${fresh[0].scene} ${fresh[0].screen} --shots ui-shots`);
  return 1;
}
