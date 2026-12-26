// The index behind the chat search: every message of every session (your prompts and the agent's
// words, not tool calls) and what the task board holds of a task, in a database of its own
// (search.db: it can be deleted at any time and is built again). Runs inside the worker
// (searchworker.mjs), since the first build reads gigabytes of transcripts; search.mjs is the
// server's side of it. Knows nothing of the main database: what exists comes in through setSources().
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseConversation } from './convparse.mjs';
import { redact } from './transcript.mjs';
import { withoutReport } from './boardprompt.mjs';
import { parseCodexRecord, codexQuickSkip } from './codex.mjs';
import { parseGeminiRecord, geminiQuickSkip, geminiLines } from './gemini.mjs';
import { readable } from './sessioncopy.mjs';
import { fold, inWord, parseQuery, snippet, findHits, ranges, slips } from './searchtext.mjs';

const VERSION = 4; // raise it when what is indexed changes: the index is then built again
const CHUNK = 8 * 1024 * 1024, MAX_LINE = 256 * 1024 * 1024, MAX_TEXT = 100e3;
const DAY = 864e5;
const WEIGHT = { title: 2.5, user: 1.4, text: 1 };

// The messages in some lines of a transcript: [{ role: 'user' | 'text', ts, text, mid? }].
// mid: the message's id where the file writes a message again as it grows (Gemini).
export function messagesIn(lines, agent = 'claude') {
  const out = [];
  if (['claude', 'opencode', 'antigravity'].includes(agent)) { // the last two are written in Claude Code's format (opencode.mjs, antigravity.mjs)
    // a tool's result is most of the file and never a message: not worth parsing
    for (const m of parseConversation(lines.filter(l => !l.includes('"tool_use_id":')))) {
      if (m.k === 'user' || m.k === 'handoff') out.push({ role: 'user', ts: m.ts, text: m.text });
      else if (m.k === 'text') out.push({ role: 'text', ts: m.ts, text: withoutReport(m.text) });
    }
    return out.filter(m => m.text && !m.text.startsWith('<task-notification>')); // Claude Code's own note to itself
  }
  const ctx = { seen: new Set(), done: new Set() };
  const textOf = c => typeof c === 'string' ? c : Array.isArray(c) ? c.map(p => p?.text || '').filter(Boolean).join('\n') : '';
  for (const l of lines) {
    if (l[0] !== '{' || (agent === 'codex' ? codexQuickSkip : geminiQuickSkip)(l)) continue;
    let o; try { o = JSON.parse(l); } catch { continue; }
    const ts = Date.parse(o.timestamp) || null;
    const said = agent === 'codex' ? (o.payload?.type === 'item_completed' && o.payload.item?.type === 'AgentMessage' ? textOf(o.payload.item.content)
      : o.payload?.type === 'agent_message' && !ctx.paged ? String(o.payload.message || '') : '')
      : o.type === 'gemini' ? textOf(o.content) : '';
    if (said.trim()) { out.push({ role: 'text', ts, text: redact(said.trim()), mid: agent === 'gemini' ? o.id : null }); continue; }
    if (agent === 'codex' ? o.payload?.item?.type !== 'UserMessage' && o.payload?.type !== 'user_message' : o.type !== 'user') continue;
    for (const it of (agent === 'codex' ? parseCodexRecord : parseGeminiRecord)(o, ctx).items)
      if (it.kind === 'prompt' && it.text !== '(no text)') out.push({ role: 'user', ts: it.ts, text: it.text, mid: agent === 'gemini' ? o.id : null });
  }
  return out;
}

const q1 = s => '"' + s.replace(/"/g, '""') + '"';

export class SearchIndex {
  constructor(file) {
    this.file = file;
    try { this.open(); } catch (e) {
      // broken by a crash or a full disk: it only holds copies, so start over
      if (/locked|busy/i.test(e.message)) throw e;
      console.warn('[search] index rebuilt:', e.message);
      try { this.db?.close(); } catch {}
      for (const x of ['', '-wal', '-shm']) fs.rmSync(file + x, { force: true });
      this.open();
    }
    this.sources = new Map(); // key -> { key, group, pid, ts, files: [{ file, agent }], docs: [{ role, ts, text }], title }
    this.queue = []; // files with something new in them, the newest chats first
    this.stated = 0;
  }

  open() {
    const db = this.db = new DatabaseSync(this.file);
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    if (db.prepare('PRAGMA user_version').get().user_version !== VERSION) {
      db.exec(`DROP TABLE IF EXISTS vocab; DROP TABLE IF EXISTS fts; DROP TABLE IF EXISTS msgs; DROP TABLE IF EXISTS files; DROP TABLE IF EXISTS docs; DROP TABLE IF EXISTS convs;`);
    }
    // fts keeps no copy of the text (content=''): it is fed the folded words, msgs has the real ones
    db.exec(`CREATE TABLE IF NOT EXISTS convs (id INTEGER PRIMARY KEY, key TEXT UNIQUE);
      CREATE TABLE IF NOT EXISTS files (id INTEGER PRIMARY KEY, file TEXT UNIQUE, offset INTEGER DEFAULT 0, size INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS docs (conv INTEGER PRIMARY KEY, hash TEXT);
      CREATE TABLE IF NOT EXISTS msgs (id INTEGER PRIMARY KEY, conv INTEGER, file INTEGER, role TEXT, ts INTEGER, mid TEXT, text TEXT);
      CREATE INDEX IF NOT EXISTS msgs_file ON msgs(file, mid);
      CREATE INDEX IF NOT EXISTS msgs_doc ON msgs(conv) WHERE file IS NULL;
      CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(text, content='', contentless_delete=1, prefix='2 3', tokenize='unicode61 remove_diacritics 0');
      CREATE VIRTUAL TABLE IF NOT EXISTS vocab USING fts5vocab(fts, 'row');
      PRAGMA user_version = ${VERSION};`);
    this.st = {
      conv: db.prepare('INSERT INTO convs(key) VALUES(?) ON CONFLICT(key) DO UPDATE SET key=key RETURNING id'),
      keyOf: db.prepare('SELECT id, key FROM convs'),
      file: db.prepare('INSERT INTO files(file) VALUES(?) ON CONFLICT(file) DO UPDATE SET file=file RETURNING *'),
      at: db.prepare('UPDATE files SET offset=?, size=? WHERE id=?'),
      add: db.prepare('INSERT INTO msgs(conv, file, role, ts, mid, text) VALUES(?,?,?,?,?,?)'),
      addF: db.prepare('INSERT INTO fts(rowid, text) VALUES(?,?)'),
      del: db.prepare('DELETE FROM msgs WHERE id=?'), delF: db.prepare('DELETE FROM fts WHERE rowid=?'),
      ofFile: db.prepare('SELECT id FROM msgs WHERE file=?'), ofMid: db.prepare('SELECT id FROM msgs WHERE file=? AND mid=?'),
      ofDoc: db.prepare('SELECT id FROM msgs WHERE conv=? AND file IS NULL'),
      hash: db.prepare('SELECT hash FROM docs WHERE conv=?'),
      setHash: db.prepare('INSERT INTO docs(conv, hash) VALUES(?,?) ON CONFLICT(conv) DO UPDATE SET hash=excluded.hash'),
      ids: db.prepare('SELECT rowid id FROM fts WHERE fts MATCH ?'),
      match: db.prepare('SELECT f.rowid id, m.conv, m.role, m.ts, f.rank r FROM fts f JOIN msgs m ON m.id = f.rowid WHERE fts MATCH ?'),
      msg: db.prepare('SELECT * FROM msgs WHERE id=?'),
      like: db.prepare("SELECT term FROM vocab WHERE term LIKE ? ESCAPE '\\' AND term NOT LIKE ? ESCAPE '\\' ORDER BY doc DESC LIMIT 60"),
      near: db.prepare('SELECT term, doc FROM vocab WHERE length(term) BETWEEN ? AND ?'),
    };
  }
  close() { this.db.close(); }

  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { fn(); this.db.exec('COMMIT'); } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  put(conv, file, m) {
    const text = String(m.text).slice(0, MAX_TEXT);
    const id = this.st.add.run(conv, file, m.role, m.ts || null, m.mid || null, text).lastInsertRowid;
    this.st.addF.run(id, fold(text));
  }
  drop(rows) { for (const { id } of rows) { this.st.delF.run(id); this.st.del.run(id); } }

  // What there is to search: one entry per session and per board task. A chat that is no longer
  // in the list is not found any more; its messages stay, in case it comes back.
  setSources(list) {
    this.sources = new Map(list.map(s => [s.key, s]));
    this.tx(() => {
      for (const s of list) {
        const docs = [...(s.title ? [{ role: 'title', ts: s.ts, text: s.title }] : []), ...(s.docs || [])];
        const conv = this.st.conv.get(s.key).id;
        const hash = JSON.stringify(docs.map(d => [d.role, d.text]));
        if ((this.st.hash.get(conv)?.hash ?? '[]') === hash) continue;
        this.drop(this.st.ofDoc.all(conv));
        for (const d of docs) if (d.text) this.put(conv, null, d);
        this.st.setHash.run(conv, hash);
      }
    });
    this.stated = 0;
  }

  // which files grew since they were read
  scan(every = 3000) {
    if (Date.now() - this.stated < every) return;
    const known = new Map(this.db.prepare('SELECT file, offset, size FROM files').all().map(f => [f.file, f]));
    this.queue = [];
    this.files = 0;
    for (const s of [...this.sources.values()].sort((a, b) => (b.ts || 0) - (a.ts || 0))) for (const f of s.files || []) {
      let size, from = f.file;
      try { size = fs.statSync(from).size; } catch {
        // deleted by its CLI: what was read stays, else our copy is read (after the index was built anew)
        if (known.get(f.file)?.size > 0 || !(from = readable(f.file))) continue;
        size = fs.statSync(from).size;
      }
      this.files++;
      if (known.get(f.file)?.size !== size) this.queue.push({ ...f, from, key: s.key });
    }
    this.stated = Date.now();
  }
  progress() { return { done: Math.max(0, (this.files || 0) - this.queue.length), total: this.files || 0 }; }

  // Reads the next piece of what is queued. false: nothing left.
  step() {
    const q = this.queue[0];
    if (!q) return false;
    let more = false;
    try { more = this.readPiece(q); } catch (e) {
      if (/locked|busy|full/i.test(e.message)) throw e;
      console.warn('[search]', q.file, e.message); // one unreadable file never stops the rest
    }
    if (!more) this.queue.shift();
    return this.queue.length > 0;
  }
  // for tests, and the little that is new before a search: read on for up to `ms`
  catchUp(ms = Infinity) {
    const end = Date.now() + ms;
    this.scan(ms === Infinity ? 0 : 3000);
    while (this.queue.length && Date.now() < end) this.step();
  }

  // The same session read before from another path: an archived Codex rollout, or the old JSON of a
  // Gemini session that went on as a log. Its messages go, or each would be found twice.
  dropOther(id, file, agent) {
    const base = path.basename(file), old = file.replace(/\.jsonl$/i, '.json');
    for (const o of this.db.prepare('SELECT id, file FROM files WHERE id != ?').all(id))
      if (agent === 'codex' ? path.basename(o.file) === base : o.file === old && old !== file) this.tx(() => { this.drop(this.st.ofFile.all(o.id)); this.db.prepare('DELETE FROM files WHERE id=?').run(o.id); });
  }

  // true: the file has more to read
  readPiece({ file, from = file, agent, key }) {
    const f = this.st.file.get(file), conv = this.st.conv.get(key).id;
    let fd; try { fd = fs.openSync(from, 'r'); } catch { return false; }
    try {
      const size = fs.fstatSync(fd).size;
      if (!f.offset && (agent === 'codex' || agent === 'gemini')) this.dropOther(f.id, file, agent);
      if (agent === 'gemini' && /\.json$/i.test(file)) { // one object, not a log
        const msgs = messagesIn(geminiLines(fs.readFileSync(fd, 'utf8')), agent);
        this.tx(() => { this.drop(this.st.ofFile.all(f.id)); for (const m of msgs) this.put(conv, f.id, m); this.st.at.run(size, size, f.id); });
        return false;
      }
      let offset = f.offset;
      const anew = size < offset; // written anew (shorter than what was read)
      if (anew) offset = 0;
      let len = Math.min(CHUNK, size - offset), buf, n = 0, cut = -1;
      for (;;) {
        buf = Buffer.allocUnsafe(len);
        n = len ? fs.readSync(fd, buf, 0, len, offset) : 0;
        cut = buf.subarray(0, n).lastIndexOf(10);
        if (cut >= 0 || offset + n >= size || len >= MAX_LINE) break;
        len = Math.min(len * 4, MAX_LINE, size - offset); // one line longer than the piece (an image)
      }
      // no line end: the line is still being written (wait for it), or too long to be a message (skip it)
      const used = cut >= 0 ? cut + 1 : offset + n < size ? n : 0;
      const msgs = used ? messagesIn(buf.toString('utf8', 0, used).split('\n'), agent) : [];
      const end = offset + used, more = used > 0 && offset + n < size;
      this.tx(() => {
        if (anew) this.drop(this.st.ofFile.all(f.id));
        for (const m of msgs) {
          if (m.mid) this.drop(this.st.ofMid.all(f.id, m.mid));
          this.put(conv, f.id, m);
        }
        // the size is noted only once all of it was read: a build cut off by a restart goes on here
        this.st.at.run(end, more ? -1 : size, f.id);
      });
      return more;
    } finally { fs.closeSync(fd); }
  }

  exprOf(t) {
    const p = q1(t.toks.join(' '));
    if (t.exact) return p;
    const w = t.toks[0], e = [p + '*'];
    if (t.toks.length === 1 && inWord(w)) for (const r of this.st.like.all(`%${w}%`, `${w}%`)) e.push(q1(r.term));
    return e.join(' OR ');
  }
  // words one or two slips away from one that is nowhere, the most used first
  correct(w) {
    if (w.length < 4 || /^\d+$/.test(w)) return [];
    const max = w.length >= 8 ? 2 : 1;
    const all = [];
    for (const r of this.st.near.all(w.length - max, w.length + max)) { const d = slips(w, r.term, max); if (d <= max) all.push({ ...r, d }); }
    const best = Math.min(...all.map(r => r.d));
    return all.filter(r => r.d === best).sort((a, b) => b.doc - a.doc).slice(0, 5).map(r => r.term);
  }

  // Which chats the filters leave (searchfilter.mjs): name (a task's key or a session's) -> its own
  // source and those under it. pid is left for later, so the counts per project see past it.
  chats({ where = null, cli = null, keys = null, skip = null } = {}) {
    const members = new Map();
    for (const s of this.sources.values()) { const g = s.group || s.key; const l = members.get(g); if (l) l.push(s); else members.set(g, [s]); }
    const out = new Map();
    for (const [name, l] of members) {
      const own = this.sources.get(name) || l[0];
      if (where && (where === 'task') !== name.startsWith('task:')) continue;
      if (cli && !l.some(s => s.files?.some(f => f.agent === cli))) continue;
      if (keys && !keys.every(k => k.has(name) || l.some(s => k.has(s.key)))) continue; // each Set must hold the chat or one of its sessions
      if (skip && (skip.has(name) || l.some(s => skip.has(s.key)))) continue;
      out.set(name, { own, l });
    }
    return out;
  }

  // The chats that hold every word of q, the best first (sort 'new': the newest first). A chat is a
  // board task with all its sessions, or a session of its own. With no words (`browse`), every chat
  // the filters leave, the newest first.
  //   { rows: [{ group, pid, ts, title, titleHits, hits, why, previews: [{ key, role, ts, text, hits }] }], total, all, fixed, projects: [{ pid, n }] }
  // all: how many there are to search; projects: how many were found in each project, pid aside
  // opts beside the filters: keys ([Set], each must hold the chat or one of its sessions), skip (a Set of them), notes (Map key -> [why it was picked])
  search(q, { pid = null, limit = 30, previews = 3, since = 0, who = null, sort = null, browse = false, notes = null, ...pick } = {}) {
    const terms = parseQuery(q), fixed = {};
    if (!terms.length && !browse) return { rows: [], total: 0, all: 0, fixed, projects: [] };
    const chats = this.chats(pick), inPid = c => !pid || c.own.pid === pid;
    const all = [...chats.values()].filter(inPid).length;
    const why = (name, c) => notes ? [...new Set([name, ...c.l.map(s => s.key)].flatMap(k => notes.get(k) || []))].slice(0, 3) : [];
    const counts = found => {
      const n = new Map();
      for (const g of found) { const p = g.own.pid ?? null; n.set(p, (n.get(p) || 0) + 1); }
      return [...n].map(([p, k]) => ({ pid: p, n: k })).sort((a, b) => b.n - a.n);
    };
    const row = g => ({ group: g.name, pid: g.own.pid ?? null, ts: g.ts || null, title: g.own.title || null,
      titleHits: g.own.title && terms.length ? ranges(findHits(g.own.title, terms)) : [], hits: g.hits || 0, why: why(g.name, chats.get(g.name)), previews: g.previews || [] });
    if (!terms.length) {
      const found = [...chats].map(([name, c]) => ({ name, own: c.own, ts: Math.max(0, ...c.l.map(s => s.ts || 0)) })).filter(g => !since || g.ts >= since);
      const mine = found.filter(g => !pid || g.own.pid === pid).sort((a, b) => b.ts - a.ts);
      return { total: mine.length, all, fixed, projects: counts(found), rows: mine.slice(0, limit).map(row) };
    }
    const groups = new Map(), convs = new Map();
    for (const { id, key } of this.st.keyOf.all()) {
      const s = this.sources.get(key);
      if (s && chats.has(s.group || s.key)) convs.set(id, s);
    }
    for (let i = 0; i < terms.length; i++) {
      const t = terms[i];
      let rows = this.st.match.all(this.exprOf(t));
      if (!rows.length && !t.exact && t.toks.length === 1) {
        const alts = this.correct(t.toks[0]);
        if (alts.length) { t.alts = new Set(alts); fixed[t.raw] = alts[0]; rows = this.st.match.all(alts.map(q1).join(' OR ')); }
      }
      if (!rows.length) return { rows: [], total: 0, all, fixed, projects: [] };
      for (const r of rows) {
        const s = convs.get(r.conv);
        if (!s) continue;
        if (who && r.role !== who) continue;
        if (since && (r.ts ?? s.ts ?? 0) < since) continue;
        const name = s.group || s.key;
        let g = groups.get(name);
        if (!g) { if (i) continue; groups.set(name, g = { name, at: -1, best: [], msgs: new Map() }); } // every term is needed
        if (g.at < i - 1) continue;
        g.at = i;
        const v = -r.r * (WEIGHT[r.role] || 1);
        if (!(g.best[i] >= v)) g.best[i] = v;
        const m = g.msgs.get(r.id);
        if (m) { m.n++; m.v += v; } else g.msgs.set(r.id, { id: r.id, n: 1, v, role: r.role, key: s.key });
      }
    }
    const last = terms.length - 1, now = Date.now();
    // the words side by side, as typed: what was most likely meant
    const side = new Set(last && terms.every(t => !t.alts) ? this.st.ids.all(q1(terms.flatMap(t => t.toks).join(' ')) + '*').map(r => r.id) : []);
    const every = [...groups.values()].filter(g => g.at === last);
    for (const g of every) g.own = this.sources.get(g.name) || this.sources.get([...g.msgs.values()][0].key);
    const found = every.filter(g => !pid || g.own.pid === pid);
    for (const g of found) {
      g.ts = g.own.ts || 0;
      g.hits = [...g.msgs.values()].filter(m => m.role !== 'title').length;
      let v = g.best.reduce((a, b) => a + b, 0);
      // all the words in one message mean more than the same words all over a long chat
      if (last && [...g.msgs.values()].some(m => m.n > last)) v *= 1.6;
      for (const m of g.msgs.values()) if (side.has(m.id)) { m.side = 1; g.side = true; }
      if (g.side) v *= 2;
      g.score = v * (1 + 0.08 * Math.log2(1 + g.hits)) * (1 + 0.6 * Math.exp(-Math.max(0, now - g.ts) / (30 * DAY)));
    }
    const order = (a, b) => sort === 'new' ? b.ts - a.ts : b.score - a.score;
    found.sort(order);
    const top = found.slice(0, Math.max(limit, 40));
    for (const g of top) {
      const picks = [], seen = [];
      for (const m of [...g.msgs.values()].filter(m => m.role !== 'title').sort((a, b) => (b.side || 0) - (a.side || 0) || b.n - a.n || b.v - a.v).slice(0, 8)) {
        const row = this.st.msg.get(m.id), p = row && snippet(row.text, terms);
        if (!p) continue;
        // the same words twice: a task's text is also its session's first prompt
        const f = fold(p.text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
        if (seen.some(x => x.includes(f) || f.includes(x))) continue;
        seen.push(f);
        picks.push({ key: m.key, role: row.role === 'user' ? 'user' : 'text', ts: row.ts, text: p.text, hits: p.hits, p });
      }
      const c = picks.reduce((b, { p }) => Math.max(b, p.cover * 4 + (p.near ? 3 : 0) + (p.whole ? 2 : 0)), 0);
      g.score *= 1 + c / (4 * terms.length + 5) * 0.8;
      g.previews = picks.sort((a, b) => b.p.cover - a.p.cover || b.p.near - a.p.near || b.p.whole - a.p.whole).slice(0, previews).map(({ p, ...x }) => x);
    }
    top.sort(order);
    return { total: found.length, all, fixed, projects: counts(every), rows: top.slice(0, limit).map(row) };
  }
}
