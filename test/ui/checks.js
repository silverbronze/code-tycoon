// The UI gate's rules, run inside the page (scripts/ui.mjs loads this file into it). Two kinds:
//   uiGate.still()      a page at rest: controls reachable, words whole, nothing off the side
//   uiGate.film(...)    one press, frame by frame: what a person sees between before and after
// Each returns [{ rule, at, say }]: at = where, in words that stay the same from run to run
// (known.json lists by it), say = the measurement.
(() => {
  const STEP = 20;         // ms between frames
  const px = n => Math.round(n) + 'px';
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  // numbers change from run to run ("3m ago"), so they are left out of a name
  const nameOf = el => {
    const c = [...el.classList].slice(0, 2).join('.'), t = clean(el.getAttribute('aria-label') || el.textContent).replace(/[\d.,]+/g, '#').slice(0, 32);
    return `${el.tagName.toLowerCase()}${c ? '.' + c : ''}${t ? ` "${t}"` : ''}`;
  };
  const scrollers = el => { const o = []; for (let p = el.parentElement; p; p = p.parentElement) { const s = getComputedStyle(p); if (/auto|scroll|hidden|clip/.test(s.overflowY + s.overflowX)) o.push(p); } return o; };
  const inset = (cs, r) => {
    const m = /^inset\(([^)]*)\)/.exec(cs.clipPath); if (!m) return r;
    const v = m[1].split(' round ')[0].trim().split(/\s+/).map(x => x.endsWith('%') ? parseFloat(x) / 100 : parseFloat(x));
    const raw = m[1].split(' round ')[0].trim().split(/\s+/), g = i => v[i] ?? v[i - 2] ?? v[0], pc = i => (raw[i] ?? raw[i - 2] ?? raw[0]).endsWith('%');
    const a = (i, size) => pc(i) ? g(i) * size : g(i), w = r.right - r.left, h = r.bottom - r.top;
    return { left: r.left + a(3, w), top: r.top + a(0, h), right: r.right - a(1, w), bottom: r.bottom - a(2, h) };
  };
  const cut = (a, b) => ({ left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) });
  const some = r => r.right - r.left > 1 && r.bottom - r.top > 1;

  // Every line of text as it shows now: clipped by what it is in, with how solid it is
  function words(root) {
    const seen = new Map(), out = [];
    // what an element lets through: its clip and opacity with those of everything around it
    const pass = el => {
      if (!el || el === document.documentElement) return { box: { left: 0, top: 0, right: innerWidth, bottom: innerHeight }, o: 1 };
      let v = seen.get(el); if (v) return v;
      const up = pass(el.parentElement), cs = getComputedStyle(el);
      if (cs.display === 'contents') v = up;
      else {
        const r = el.getBoundingClientRect(); let box = up.box;
        if (cs.clipPath !== 'none') {
          const poly = /^polygon\((.*)\)$/.exec(cs.clipPath);
          if (poly) { const p = poly[1].split(',').map(q => q.trim().split(/\s+/).map(parseFloat)), xs = p.map(q => q[0] + r.left), ys = p.map(q => q[1] + r.top); box = cut(box, { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) }); }
          else box = cut(box, inset(cs, r));
        }
        if (/auto|scroll|hidden|clip/.test(cs.overflowY)) box = cut(box, r);
        v = { box, o: up.o * +cs.opacity * (cs.visibility === 'hidden' ? 0 : 1) };
      }
      seen.set(el, v); return v;
    };
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), range = document.createRange();
    for (let n; (n = w.nextNode());) {
      if (!n.data.trim()) continue;
      const el = n.parentElement; if (!el || /^(SCRIPT|STYLE|OPTION)$/.test(el.tagName)) continue;
      const p = pass(el); if (p.o < 0.2 || !some(p.box)) continue;
      const er = el.getBoundingClientRect(); if (er.bottom < p.box.top - 50 || er.top > p.box.bottom + 50) if (er.height) continue;
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) {
        // the letters, not the space around them
        const pad = Math.min(4, (r.bottom - r.top) * 0.2), c = cut(p.box, { left: r.left, right: r.right, top: r.top + pad, bottom: r.bottom - pad });
        if (some(c) && c.bottom - c.top > 3) out.push({ ...c, el, o: p.o, t: clean(n.data).slice(0, 40) });
      }
    }
    return out;
  }
  const paints = el => { const m = /rgba?\(([^)]+)\)/.exec(getComputedStyle(el).backgroundColor); const a = m && m[1].split(/[,/]\s*/).map(Number); return !!a && (a.length < 4 || a[3] > 0.9) || /gradient/.test(getComputedStyle(el).backgroundImage) && getComputedStyle(el).position === 'sticky'; };
  // an opaque box between the two texts: one lies on top of the other on purpose (a menu, a pinned prompt)
  const covered = (a, b) => { for (const [x, y] of [[a, b], [b, a]]) for (let p = x; p && !p.contains(y); p = p.parentElement) if (paints(p)) return true; return false; };
  function overlaps(ws) {
    ws = [...ws].sort((a, b) => a.top - b.top);
    for (let i = 0; i < ws.length; i++) for (let j = i + 1; j < ws.length && ws[j].top < ws[i].bottom; j++) {
      const a = ws[i], b = ws[j]; if (a.el === b.el) continue;
      const c = cut(a, b);
      if (c.right - c.left < 6 || c.bottom - c.top < 4) continue;
      // the same words in the same place: an old copy over its new self, nobody sees two
      if (a.t === b.t && Math.abs(a.left - b.left) < 2 && Math.abs(a.top - b.top) < 2) continue;
      if (covered(a.el, b.el)) continue;
      return { a, b, h: c.bottom - c.top };
    }
    return null;
  }
  // the tallest empty stretch between two lines of text in a box
  function hole(ws, box) {
    const l = ws.filter(w => w.left < box.right && w.right > box.left && w.bottom > box.top && w.top < box.bottom).sort((a, b) => a.top - b.top);
    let end = l[0]?.top ?? 0, most = 0, at = 0;
    for (const w of l) { if (w.top - end > most) { most = w.top - end; at = end; } end = Math.max(end, w.bottom); }
    return { most, at };
  }

  // ---------------------------------------------------------------- a page at rest
  const CONTROL = 'button, a[href], input:not([type=hidden]):not([type=file]), select, textarea, [data-prompt], [role=button], [role=radio], [role=tab]';
  function still() {
    const shown = [], bad = [], add = (rule, el, say) => bad.push({ rule, at: typeof el === 'string' ? el : nameOf(el), say });
    const over = document.documentElement.scrollWidth - innerWidth;
    if (over > 1) add('off-side', 'page', `the page is ${px(over)} wider than the screen`);
    // a panel put on <body> (voice, menus, toasts) stands wholly on the screen: the voice panel opened off a phone's left edge
    for (const el of document.body.children) {
      if (el.closest('[data-side], [aria-hidden=true], [inert]')) continue;
      const cs = getComputedStyle(el), r = el.getBoundingClientRect();
      if (cs.position !== 'fixed' || cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity < 0.1 || r.width < 2 || r.height < 2) continue;
      if (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1) add('popup-off-screen', el, `it stands at ${px(r.left)},${px(r.top)} to ${px(r.right)},${px(r.bottom)} on a screen of ${px(innerWidth)} by ${px(innerHeight)}`);
    }
    for (const el of document.querySelectorAll(CONTROL)) {
      if (el.closest('[aria-hidden=true], [inert], .cityview') || el.disabled) continue;
      const cs = getComputedStyle(el), r = el.getBoundingClientRect();
      if (cs.visibility === 'hidden' || cs.pointerEvents === 'none' || +cs.opacity < 0.1 || r.width < 2 || r.height < 2) continue;
      let v = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
      for (const s of scrollers(el)) v = cut(v, s.getBoundingClientRect());
      const on = cut(v, { left: 0, top: 0, right: innerWidth, bottom: innerHeight });
      // sideways out of reach, in a box that does not scroll that way
      if (r.right > innerWidth + 2 && r.top < innerHeight && r.bottom > 0 && !scrollers(el).some(s => /auto|scroll/.test(getComputedStyle(s).overflowX) && s.scrollWidth > s.clientWidth)) add('off-side', el, `ends ${px(r.right - innerWidth)} past the right edge`);
      if (!some(on) || on.bottom - on.top < r.height * 0.6 || on.right - on.left < r.width * 0.6) continue;
      if (el.getClientRects().length === 1) shown.push({ ...on, el });
      const pts = el.getClientRects().length > 1 ? [[el.getClientRects()[0].left + 3, (el.getClientRects()[0].top + el.getClientRects()[0].bottom) / 2]] : [[(on.left + on.right) / 2, (on.top + on.bottom) / 2]];
      for (const [x, y] of pts) {
        const top = document.elementFromPoint(x, y);
        if (!top || el.contains(top) || top.contains(el) && !paints(top) || top.closest('label')?.contains(el)) continue;
        if (top.contains(el)) continue;
        // scrolled under something pinned: that is what pinned means
        let pin = top; while (pin && !/sticky/.test(getComputedStyle(pin).position)) pin = pin.parentElement;
        if (pin && !pin.contains(el)) continue;
        add('covered', el, `${nameOf(top)} lies over it`);
      }
      if (/BUTTON|^A$/.test(el.tagName) && cs.overflowX === 'hidden' && cs.textOverflow !== 'ellipsis' && el.scrollWidth > el.clientWidth + 2) add('cut-words', el, `needs ${px(el.scrollWidth)}, has ${px(el.clientWidth)}`);
    }
    // two controls that share a piece of the screen, even if their middles are free
    for (let i = 0; i < shown.length; i++) for (let j = i + 1; j < shown.length; j++) {
      const a = shown[i], b = shown[j], c = cut(a, b);
      if (c.right - c.left < 4 || c.bottom - c.top < 4 || a.el.contains(b.el) || b.el.contains(a.el)) continue;
      // one scrolled under something pinned, or a button that floats over a list on purpose
      const floats = e => { for (let p = e; p && !p.contains(e === a.el ? b.el : a.el); p = p.parentElement) if (/sticky|fixed|absolute/.test(getComputedStyle(p).position)) return true; return false; };
      if (!floats(a.el) && !floats(b.el)) add('collide', a.el, `${nameOf(b.el)} covers ${px(c.right - c.left)} by ${px(c.bottom - c.top)} of it`);
    }
    // "Pr…": a control so narrow that its words say nothing
    for (const el of document.querySelectorAll('button, button *, a[href], a[href] *')) {
      if (!el.clientWidth || el.closest('[aria-hidden=true], .cityview') || getComputedStyle(el).textOverflow !== 'ellipsis' || el.scrollWidth <= el.clientWidth + 2) continue;
      if (el.clientWidth < 60 && el.clientWidth < el.scrollWidth * 0.6) add('squeezed', el.closest('button, a'), `shows ${px(el.clientWidth)} of ${px(el.scrollWidth)} of its words`);
    }
    bad.push(...arrows());
    const ws = words(document.body), o = overlaps(ws.filter(w => !w.el.closest('.cityview')));
    if (o) add('text-over-text', o.a.el, `“${o.a.t}” and “${o.b.t}” share ${px(o.h)}`);
    const small = new Map();
    for (const w of ws) { const s = parseFloat(getComputedStyle(w.el).fontSize); if (s < 12 && !w.el.closest('.cityview, svg')) { const k = `${w.el.tagName.toLowerCase()}.${w.el.classList[0] || w.el.parentElement.classList[0] || ''}`; if (!small.has(k)) small.set(k, s); } }
    for (const [k, s] of small) add('small-text', k, `${s}px, the floor is 12px`);
    for (const el of document.querySelectorAll('button, a[href]')) if (el.getClientRects().length && !clean(el.textContent) && !el.getAttribute('aria-label') && !el.title && !el.querySelector('img[alt]:not([alt=""])')) add('no-name', el, 'a control a screen reader cannot name');
    return bad;
  }

  // ---------------------------------------------------------------- one press, frame by frame
  const tick = () => new Promise(r => setTimeout(r, 0)), frame = () => new Promise(r => requestAnimationFrame(() => r()));
  // the moving parts that belong to a press: not the endless ones (a working label's beat)
  const playing = () => document.getAnimations().filter(a => { const t = a.effect?.getComputedTiming(); return t && t.endTime !== Infinity && !a.effect.pseudoElement?.startsWith('::view') && !/vz-press|vz-busy/.test(a.effect.target?.className || ''); });
  async function rest() { for (let i = 0; i < 4; i++) { await frame(); await tick(); for (const a of playing()) try { a.finish(); } catch {} } }
  // where each item stands, to tell whether closing puts everything back
  const layout = root => [...root.querySelectorAll('[data-key]')].filter(e => e.getClientRects().length && !e.closest('[aria-hidden=true]')).map(e => { const r = e.getBoundingClientRect(); return [e.dataset.key, Math.round(r.left), Math.round(r.top), Math.round(r.height)]; });
  const scrollerOf = el => { for (let p = el; p; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight) return p; return document.scrollingElement; };
  const ghosts = () => document.querySelectorAll('[data-side][aria-hidden=true]');

  // find: the control, looked up anew each frame (a redraw may replace it). each(t): a picture is taken
  async function film(find, opts = {}) {
    await rest();
    const el = find(), bad = new Map();
    // in a conversation a press opens or closes in place, and nothing else moves; elsewhere a
    // panel may come in from the side
    opts = { ...opts, fold: !!el?.closest('.cv-list, .ch-list') };
    if (!el) return { bad: [], gone: true };
    const at = opts.at || nameOf(el), add = (rule, say, t) => { const o = bad.get(rule); if (!o) bad.set(rule, { rule, at, say: `${say} (${t} ms after the press)`, n: 1 }); else o.n++; };
    const sc = scrollerOf(el), page = sc === document.scrollingElement, view = () => page ? { left: 0, top: 0, right: innerWidth, bottom: innerHeight } : sc.getBoundingClientRect();
    const keyed = () => { const m = new Map(); for (const e of sc.querySelectorAll('[data-key]')) { if (e.closest('[aria-hidden=true]')) continue; const r = e.getBoundingClientRect(); if (r.height) m.set(e.dataset.key, { top: r.top, left: r.left, bottom: r.bottom }); } return m; };
    const line = () => { const e = find(); return e?.isConnected ? (e.closest('[data-key]') || e).getBoundingClientRect().top : null; }, y0 = line(), top0 = sc.scrollTop, calm0 = () => hole(words(sc), view()).most;
    let hole0 = calm0();
    // hurry: pressed a moment ago, and again before that was over
    // (what is empty in the other state at rest is no hole either)
    if (opts.hurry) { el.click(); await rest(); hole0 = Math.max(hole0, calm0()); find()?.click(); await rest(); find()?.click(); await null; await null; await tick(); for (const a of playing()) { a.pause(); a.currentTime = opts.hurry; } }
    let last = keyed();
    (opts.hurry ? find() : el)?.click();
    await null; await null; await tick();
    const anims = playing(); for (const a of anims) a.pause();
    const end = Math.max(0, ...anims.map(a => a.effect.getComputedTiming().endTime));
    // how it looks when all is over, measured first
    const shots = [];
    const look = async t => {
      for (const a of anims) a.currentTime = Math.min(t, a.effect.getComputedTiming().endTime - 0.01);
      const ws = words(sc), v = view(), now = keyed(), o = overlaps(ws);
      const s = { t, hole: hole(ws, v), o, y: line(), now };
      shots.push(s);
      if (opts.each) await opts.each(t);
    };
    for (let t = 0; t <= end; t += STEP) await look(t);
    for (const a of anims) try { a.finish(); } catch {}
    await rest();
    const after = { hole: hole(words(sc), view()).most, y: find()?.getBoundingClientRect().top ?? null, top: sc.scrollTop, max: sc.scrollHeight - sc.clientHeight };
    const H = view().bottom - view().top, calm = Math.max(hole0, after.hole) + 24;
    const v = view(), on = r => r && r.bottom > v.top && r.top < v.bottom;
    for (const s of shots) {
      if (s.o) add('text-over-text', `“${s.o.a.t}” is drawn over “${s.o.b.t}”`, s.t);
      if (opts.fold && s.hole.most > calm) add('hole', `an empty gap of ${px(s.hole.most)} opens in the text, ${px(Math.max(hole0, after.hole))} at rest`, s.t);
      // a jump: an item on screen in both frames is suddenly somewhere else
      for (const [k, r] of s.now) { const was = last.get(k); if (on(was) && on(r) && Math.abs(r.top - was.top) > H * 0.3) { add('jump', `an item jumps ${px(r.top - was.top)} between two frames`, s.t); break; } }
      for (const [k, r] of s.now) { const was = last.get(k); if (opts.fold && on(was) && on(r) && Math.abs(r.left - was.left) > 1) { add('sideways', 'an item of a list that only opens or closes moves sideways', s.t); break; } }
      last = s.now;
      // what you press stays under the finger, unless the page ended and had to move
      const ended = after.top >= after.max - 1 || after.top <= 0;
      if (opts.fold && s.y != null && y0 >= v.top && Math.abs(s.y - y0) > 2 && !ended) add('slips', `the pressed control moves ${px(s.y - y0)} from under the pointer`, s.t);
    }
    for (const b of arrows()) add(b.rule, `${b.at}: ${b.say}`, Math.round(end));
    if (opts.fold && ghosts().length) add('left-over', 'a copy of what closed is still on the page', Math.round(end));
    if (end > 900) add('slow', `it takes ${Math.round(end)} ms`, Math.round(end));
    // closed, and its line is out of sight or under the pinned prompt: where did I land?
    // ("Show less" at the foot of a long output: there its item's head is what must be in sight)
    let c = find()?.getClientRects().length ? find() : find()?.closest('[data-key]');
    const head = c?.closest('[data-key]'), off = e => { const r = e.getBoundingClientRect(); return r.bottom < v.top || r.top + Math.min(10, r.height / 2) > v.bottom; }; // a sliver at the foot is out of sight too
    if (c && head && off(c)) c = head;
    if (opts.fold && c && !/^open/.test(at)) {
      const r = c.getBoundingClientRect(), x = Math.min(r.left + 12, r.right - 2), hit = document.elementFromPoint(x, r.top + Math.min(10, r.height / 2));
      if (r.bottom < v.top || r.top > v.bottom) add('lost', `the line that was closed is off the screen (at ${px(r.top)}, the view is ${px(v.top)} to ${px(v.bottom)}, it was at ${px(y0)}, scrolled ${px(top0)} then ${px(after.top)})`, Math.round(end));
      else if (hit && !c.contains(hit) && !hit.contains(c)) add('lost', `the line that was closed ends up under ${nameOf(hit)} (at ${px(r.top)}, it was at ${px(y0)}, scrolled ${px(top0)} then ${px(after.top)} of ${px(after.max)}, the view is ${px(v.top)} to ${px(v.bottom)})`, Math.round(end));
    }
    return { bad: [...bad.values()], ms: Math.round(end), frames: shots.length, top0 };
  }

  // A conversation that is being written: what comes is drawn by itself, nobody pressed anything.
  // Waits for the next redraw of the list, then looks at each frame of it. hold: leaves it that many
  // ms in, so the next one comes while this one still moves.
  async function grow(list, { hold = null, each = null, next } = {}) {
    const el = document.querySelector(list), bad = new Map(), at = 'a new step';
    const add = (rule, say, t) => { if (!bad.has(rule)) bad.set(rule, { rule, at, say: `${say} (${t} ms after it came)` }); };
    const came = new Promise(r => { const o = new MutationObserver(ms => { if (ms.some(m => [...m.addedNodes].some(n => n.nodeType === 1 && !n.matches('[aria-hidden=true]')))) { o.disconnect(); r(true); } }); o.observe(el, { childList: true, subtree: true }); setTimeout(() => { o.disconnect(); r(false); }, 8000); });
    await next();
    if (!await came) return { bad: [], none: true };
    await tick();
    const anims = playing(); for (const a of anims) a.pause();
    const end = Math.max(0, ...anims.map(a => a.effect.getComputedTiming().endTime)), to = hold ?? end;
    const work = () => el.querySelector('[data-key=working]')?.getBoundingClientRect().top ?? null;
    let y = null;
    for (let t = 0; t <= to; t += STEP) {
      for (const a of anims) a.currentTime = Math.min(t, a.effect.getComputedTiming().endTime - 0.01);
      const o = overlaps(words(document.body)), w = work();
      if (o) add('text-over-text', `“${o.a.t}” is drawn over “${o.b.t}”`, t);
      if (y != null && w != null && Math.abs(w - y) > (scrollerOf(el).clientHeight) * 0.3) add('jump', `the working line jumps ${px(w - y)} between two frames`, t);
      y = w;
      if (each) await each(t);
    }
    if (hold == null) await rest();
    return { bad: [...bad.values()], ms: Math.round(end) };
  }

  // Read past each prompt: one prompt is pinned at a time. The next one pushes it up, none shows under
  // or behind another (a long one stuck out under the short one that had taken its place).
  async function pins() {
    const bad = new Map(), first = document.querySelector('.cv-user'); if (!first) return [];
    const sc = scrollerOf(first), was = sc.scrollTop;
    sc.scrollTop = 0;
    const box = sc === document.scrollingElement ? 0 : sc.getBoundingClientRect().top, ends = [...sc.querySelectorAll('.cv-user')].slice(1, 6).map(e => e.getBoundingClientRect().top - box);
    for (const y of ends.flatMap(e => [e - 60, e - 20, e + 1, e + 40])) {
      sc.scrollTop = y;
      const all = [...sc.querySelectorAll('.cv-user')].filter(e => !e.closest('[aria-hidden=true]')).map(e => ({ e, r: e.getBoundingClientRect() }));
      for (let i = 1; i < all.length; i++) { const a = all[i - 1], b = all[i], at = nameOf(a.e), over = a.r.bottom - b.r.top; if (over > 1 && !bad.has(at)) bad.set(at, { rule: 'prompts-stack', at, say: `${px(over)} of it lie behind the next prompt, scrolled to ${px(y)}` }); }
    }
    sc.scrollTop = was; await rest();
    return [...bad.values()];
  }

  // for a picture: the second prompt stands that far under the top (null: back to where it was)
  let before = null;
  function handOff(off) {
    const p = document.querySelectorAll('.cv-user')[1]; if (!p) return false;
    const sc = scrollerOf(p); before ??= sc.scrollTop;
    if (off == null) { sc.scrollTop = before; before = null; return true; }
    sc.scrollTop = 0; sc.scrollTop = p.getBoundingClientRect().top - sc.getBoundingClientRect().top - off;
    return true;
  }

  // The words of work under way take turns: what stands after them (the time, the stage) and the line
  // itself keep their place through a whole round.
  function steady() {
    const bad = new Map();
    for (const th of document.querySelectorAll('.th')) {
      if (!th.getClientRects().length || th.closest('[aria-hidden=true]')) continue;
      const anims = th.getAnimations({ subtree: true }).filter(a => a.animationName === 'th-slot'), was = anims.map(a => a.startTime), line = th.parentElement, at = nameOf(th);
      const look = () => { const r = th.nextElementSibling?.getBoundingClientRect(), l = line.getBoundingClientRect(); return { x: r?.left ?? th.getBoundingClientRect().right, y: r?.top ?? 0, h: l.height }; };
      if (!anims.length) { bad.set(at, { rule: 'jump', at, say: 'its words do not take turns' }); continue; }
      let first = null;
      for (const a of anims) a.pause();
      for (let t = 0; t < 12000; t += 100) {
        for (const a of anims) a.currentTime = 12000 + t;
        const p = look(); first ??= p;
        const d = ['x', 'y', 'h'].find(k => Math.abs(p[k] - first[k]) > 0.5);
        if (d) { bad.set(at, { rule: 'jump', at, say: `what stands after the changing words moves ${px(p[d] - first[d])} (${d}) when they change` }); break; }
      }
      anims.forEach((a, i) => { a.play(); a.startTime = was[i]; });
    }
    return [...bad.values()];
  }

  // Another page: it slides in once, with all that is in it. Nothing in it may move by itself, and no
  // copy of the old page may hang over it (it looked as if the page loaded twice).
  async function turn(hash) {
    const bad = new Map(), seen = new Set(), t0 = performance.now(), at = hash.includes('/chat/') ? 'a session' : 'a task';
    const add = (rule, say) => { if (!bad.has(rule)) bad.set(rule, { rule, at, say: `${say} (${Math.round(performance.now() - t0)} ms after the click)` }); };
    location.hash = hash;
    while (performance.now() - t0 < 1400) {
      await frame();
      for (const a of document.getAnimations()) {
        const el = a.effect?.target; if (seen.has(a) || !el || a.effect.pseudoElement) continue;
        seen.add(a);
        if (el.closest('[data-side][aria-hidden=true]') && !el.closest('.side, .tabs')) add('loads-twice', `a copy of ${nameOf(el)} of the old page moves over the new one`);
        else if (el.closest('.ch-list [data-key], .cv-list [data-key]') && a.effect.getComputedTiming().endTime !== Infinity && !a.animationName) add('loads-twice', `${nameOf(el)} comes in by itself, after or on top of its page`);
      }
    }
    if (!document.querySelector('.cv-fold')) add('never-loads', 'no conversation after 1.4 s');
    await rest();
    return [...bad.values()];
  }

  // An arrow points where a press takes you: down while it is folded, up once it is open (or a
  // menu's, which opens upwards). One that says something else lies.
  function arrows() {
    const bad = [];
    for (const a of document.querySelectorAll('.vz-arrow')) {
      const by = a.closest('[aria-expanded]'); if (!by || by.hasAttribute('aria-haspopup') || !a.getClientRects().length || a.closest('[aria-hidden=true]:not(.vz-arrow)')) continue;
      const deg = (parseFloat(getComputedStyle(a).rotate) + 360) % 360, want = by.getAttribute('aria-expanded') === 'true' ? 270 : 90;
      if (Math.abs(deg - want) > 1) bad.push({ rule: 'arrow', at: nameOf(by), say: `it is turned ${deg}°, ${want}° points where it goes` });
    }
    return bad;
  }

  // Every control that opens something in place, by a name that finds it again after a redraw
  const OPENS = '[aria-expanded]:not([aria-haspopup]), .cv-io.more';
  function toggles(root = document) {
    const n = new Map();
    return [...root.querySelectorAll(OPENS)].filter(e => e.getClientRects().length && !e.closest('[aria-hidden=true], .cityview') && e.getAttribute('aria-expanded') !== 'true' && !e.disabled).map(e => {
      const host = e.closest('[data-key]'), key = host?.dataset.key ?? null, kind = `${e.tagName.toLowerCase()}.${e.classList[0] || ''}`;
      const i = host ? [...host.querySelectorAll(kind)].indexOf(e) : [...document.querySelectorAll(kind)].indexOf(e);
      const id = `${key}|${kind}|${i}`; n.set(kind, (n.get(kind) || 0) + 1);
      return { id, key, kind, i, label: nameOf(e), nth: n.get(kind) };
    });
  }
  const get = ({ key, kind, i }) => {
    const host = key == null ? document : [...document.querySelectorAll(`[data-key="${CSS.escape(key)}"]`)].find(e => !e.closest('[aria-hidden=true]'));
    if (!host) return null;
    return host.matches?.(kind) ? host : [...host.querySelectorAll(kind)][Math.max(0, i)] || null;
  };
  // ---------------------------------------------------------------- menus and dialogs
  const poppers = () => [...document.querySelectorAll('[aria-haspopup]')].filter(e => e.getClientRects().length && !e.disabled && !e.closest('[aria-hidden=true], .cityview')).map((e, i) => { const kind = `${e.tagName.toLowerCase()}.${e.classList[0] || ''}`; return { kind, i: [...document.querySelectorAll(kind)].indexOf(e) }; });
  const floats = () => [...document.body.children].filter(e => e.id !== 'app' && !/SCRIPT|STYLE/.test(e.tagName) && !/vz-|^vc\b/.test(e.className) && e.getAttribute('aria-hidden') !== 'true' && e.getClientRects().length);
  async function pop(d) {
    const had = floats().length, el = document.querySelectorAll(d.kind)[d.i], at = 'menu of ' + d.kind;
    if (!el) return { bad: [], had };
    el.scrollIntoView({ block: 'center' }); el.click(); await tick(); await rest();
    const bad = [];
    for (const f of floats().slice(had)) {
      const r = f.getBoundingClientRect(), b = el.getBoundingClientRect(), ar = el.querySelector('.vz-arrow');
      // turned round while it is open: back towards the button
      if (ar && el.isConnected) { const deg = (parseFloat(getComputedStyle(ar).rotate) + 360) % 360, up = r.bottom <= b.top + 8; if (Math.abs(deg - (up ? 90 : 270)) > 1) bad.push({ rule: 'arrow', at, say: `it opens ${up ? 'upwards' : 'downwards'}, and its arrow says the other way` }); }
      if (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1) bad.push({ rule: 'menu-off-screen', at, say: `it stands at ${px(r.left)},${px(r.top)} to ${px(r.right)},${px(r.bottom)} on a screen of ${px(innerWidth)} by ${px(innerHeight)}` });
      const o = overlaps(words(f)); if (o) bad.push({ rule: 'text-over-text', at, say: `“${o.a.t}” and “${o.b.t}” share ${px(o.h)}` });
      for (const b of f.querySelectorAll('button')) if (b.scrollWidth > b.clientWidth + 2 && getComputedStyle(b).textOverflow !== 'ellipsis' && getComputedStyle(b).overflowX !== 'visible') bad.push({ rule: 'cut-words', at, say: nameOf(b) });
    }
    return { bad, had };
  }
  async function popped(d, had) {
    await tick(); await rest();
    const el = document.querySelectorAll(d.kind)[d.i], left = floats().length > had;
    if (el?.getAttribute('aria-expanded') === 'true' && !left) { el.click(); await rest(); } // opens in the page, not over it
    return left ? [{ rule: 'stays-open', at: 'menu of ' + d.kind, say: 'Escape does not close it' }] : [];
  }

  // ---------------------------------------------------------------- under the mouse
  // Every kind of button and link that looks like one, once each: scripts/ui.mjs puts the mouse on it and asks looks()
  // before and after. A button that does not change says nothing about being one.
  const BUTTONS = 'button, summary, a[class], [role=button], [role=tab], [role=switch], select';
  function buttons() {
    const seen = new Set(), top = floats().pop() || document;
    return [...top.querySelectorAll(BUTTONS)].filter(e => e.getClientRects().length && !e.disabled && !e.closest('[aria-hidden=true], .cityview, .skip') && (e.matches('button, summary, select, [role]') || e.href)).filter(e => {
      const k = [e.tagName, e.className, e.parentElement.className, e.getAttribute('aria-current') || e.getAttribute('aria-selected')].join('|'); return !seen.has(k) && seen.add(k);
    }).map(e => {
      const host = e.closest('[data-key]'), key = host?.dataset.key ?? null, kind = e.tagName.toLowerCase() + [...e.classList].map(c => '.' + CSS.escape(c)).join('');
      return { key, kind, i: [...(host || document).querySelectorAll(kind)].indexOf(e) };
    });
  }
  // what is drawn of it: itself, what is in it and the box it fills (a tab's link)
  function looks(d) {
    const el = get(d); if (!el) return null;
    const of = (e, p) => { const c = getComputedStyle(e, p); return [c.backgroundColor, c.backgroundImage, c.borderTopColor, c.borderBottomColor, c.color, c.boxShadow, c.textDecorationLine, c.textDecorationColor, c.opacity, c.filter, c.transform].join(); };
    return { name: nameOf(el), look: [el.parentElement, el, ...[...el.querySelectorAll('*')].slice(0, 30)].map(e => of(e) + of(e, '::before') + of(e, '::after')).join('\n') };
  }
  // in sight, and the point on it that the mouse really reaches (null: something lies over it)
  function aim(d) {
    const el = get(d); if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect(), p = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    return el.contains(document.elementFromPoint(p.x, p.y)) ? p : null;
  }

  window.uiGate = { pins, handOff, buttons, looks, aim, turn, steady, arrows, poppers, pop, popped, still, film, grow, rest, toggles, get, layout, scrollerOf, nameOf, pending: () => document.querySelectorAll('.vz-skel').length };
})();
