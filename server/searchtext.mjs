// The words side of the chat search (searchindex.mjs), pure: how text and a typed query become
// words, where the words of a query stand in a message, and the piece of it a preview shows.

// One spelling for search: lowercase, no accents ("Café" = "cafe", "ё" = "е", "й" = "и").
export const fold = s => String(s ?? '').toLowerCase().normalize('NFKD').replace(/\p{M}+/gu, '');
const WORD = /[\p{L}\p{N}\p{M}]+/gu;
const words = s => fold(s).match(/[\p{L}\p{N}]+/gu) || [];

// Inside a word only what is long enough to mean something there: "the" in "either" does not. Other
// scripts from three letters (Hebrew puts "the", "in", "and" on the front of the word).
export const inWord = w => w.length >= (/^[a-z0-9]+$/.test(w) ? 4 : 3);

// What was typed -> terms, every one of which a chat must hold. A plain word also matches what it
// starts ("merg": merge, merging) or stands in ("config": reconfigure); "in quotes" is taken
// exactly; a word with marks in it (board.mjs, rank-math) is its parts side by side.
//   { raw, toks, exact, alts } - alts: whole words that count too (a corrected typo), set by the index
export function parseQuery(q) {
  const out = [], seen = new Set();
  const add = (raw, exact) => {
    const toks = words(raw).slice(0, 12);
    const k = (exact ? '=' : '') + toks.join(' ');
    if (!toks.length || seen.has(k) || out.length >= 12) return;
    seen.add(k);
    out.push({ raw: raw.trim(), toks, exact, alts: null });
  };
  // a quote still being typed ("so far) is no phrase yet: its words count as plain ones
  const rest = String(q ?? '').slice(0, 500).replace(/["“”„«]([^"“”„«»]+)["“”»]/g, (_, p) => { add(p, true); return ' '; });
  // two letters with more words after them ("in", "to") are that word, not the start of "into"
  const typed = rest.trim().split(/\s+/);
  typed.forEach((w, i) => add(w, i < typed.length - 1 && /^[a-z0-9]{2}$/i.test(w)));
  // one letter says nothing while more is being typed
  return out.filter(t => t.exact || t.toks.length > 1 || t.toks[0].length > 1);
}

// from where to where, in the word as written, its folded letters [a, b) stand
function rawRange(tok, f, a, b) {
  if (f.length === tok.length) return [a, b];
  let n = 0, s = -1;
  const chars = [...tok];
  for (let i = 0, at = 0; i < chars.length; at += chars[i].length, i++) {
    const l = fold(chars[i]).length;
    if (s < 0 && n + l > a) s = at;
    n += l;
    if (n >= b) {
      let e = at + chars[i].length; // with the accents that follow the letter
      while (i + 1 < chars.length && !fold(chars[i + 1])) { e += chars[i + 1].length; i++; }
      return [Math.max(s, 0), e];
    }
  }
  return [0, tok.length];
}

// Where the terms stand in a text: [{ s, e, t, whole }], in order; t = the term's index.
export function findHits(text, terms, max = 2000) {
  const toks = [];
  for (const m of text.matchAll(WORD)) toks.push({ w: m[0], f: fold(m[0]), at: m.index });
  const hits = [];
  for (let i = 0; i < toks.length && hits.length < max; i++) {
    for (let t = 0; t < terms.length; t++) {
      const { toks: q, exact, alts } = terms[t], k = toks[i], n = q.length;
      let r = null, whole = false;
      if (n === 1) {
        const w = q[0];
        if (k.f === w) { r = [0, k.w.length]; whole = true; }
        else if (exact) continue;
        else if (k.f.startsWith(w)) r = rawRange(k.w, k.f, 0, w.length);
        else if (inWord(w) && k.f.includes(w)) { const a = k.f.indexOf(w); r = rawRange(k.w, k.f, a, a + w.length); }
        else if (alts?.has(k.f)) r = [0, k.w.length];
        if (r) hits.push({ s: k.at + r[0], e: k.at + r[1], t, whole });
        continue;
      }
      const last = toks[i + n - 1];
      if (!last || q.slice(0, -1).some((w, j) => toks[i + j].f !== w)) continue;
      const w = q[n - 1];
      whole = last.f === w;
      if (!whole && (exact || !last.f.startsWith(w))) continue;
      hits.push({ s: k.at, e: last.at + (whole ? last.w.length : rawRange(last.w, last.f, 0, w.length)[1]), t, whole });
    }
  }
  return hits;
}

// overlapping marks become one: [[start, end], ...]
export function ranges(hits) {
  const out = [];
  for (const h of [...hits].sort((a, b) => a.s - b.s || b.e - a.e)) {
    const l = out.at(-1);
    if (l && h.s <= l[1]) l[1] = Math.max(l[1], h.e);
    else out.push([h.s, h.e]);
  }
  return out;
}

// a message on one line, without its Markdown marks
export const plain = s => String(s ?? '')
  .replace(/^\s*```.*$/gm, ' ').replace(/!?\[([^\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/g, '$1')
  .replace(/^\s{0,3}(?:#{1,6}|>|[-*+])\s+/gm, '').replace(/\*\*|__|`/g, '').replace(/^\s*\|?[\s:|-]{5,}\|?\s*$/gm, ' ')
  .replace(/\s+/g, ' ').trim();

// The piece of a message to show: the stretch with the most different terms in it, then the most
// hits, cut at words. -> { text, hits: [[start, end]], cover: terms in the piece, whole, near } or
// null when no term is in it. near: the terms stand side by side, in the order typed.
export function snippet(message, terms, width = 200) {
  let text = plain(message), hits = findHits(text, terms);
  // it stood only in what plain() drops (a link's address)
  if (!hits.length) { text = String(message ?? '').replace(/\s+/g, ' ').trim(); hits = findHits(text, terms); }
  if (!hits.length) return null;
  let best = null;
  for (let i = 0; i < hits.length; i++) {
    const seen = new Set();
    let j = i, whole = 0, near = 0;
    for (; j < hits.length && (j === i || hits[j].e - hits[i].s <= width * 0.75); j++) {
      seen.add(hits[j].t);
      if (hits[j].whole) whole++;
      if (j > i && hits[j].t === hits[j - 1].t + 1 && hits[j].s - hits[j - 1].e <= 3) near++;
    }
    const v = seen.size * 1000 + Math.min(near, 9) * 50 + Math.min(whole, 20) * 2 + Math.min(j - i, 20);
    if (!best || v > best.v) best = { v, from: hits[i].s, to: hits[j - 1].e, cover: seen.size, whole: whole > 0, near: near > 0 };
  }
  let a = 0, b = text.length;
  if (text.length > width) {
    // a third of the room goes before the words, the rest after them
    const room = Math.max(width - (best.to - best.from), 40);
    a = Math.max(0, best.from - Math.round(room / 3));
    b = Math.min(text.length, a + Math.max(width, best.to - a + 20));
    a = Math.max(0, Math.min(a, b - width));
    if (a > 0) { const sp = text.indexOf(' ', a); if (sp >= 0 && sp < best.from) a = sp + 1; }
    if (b < text.length) { const sp = text.lastIndexOf(' ', b); if (sp > best.to) b = sp; }
    // never half of a character pair (an emoji)
    if (/[\uDC00-\uDFFF]/.test(text[a] || '')) a++;
    if (/[\uD800-\uDBFF]/.test(text[b - 1] || '')) b--;
  }
  const pre = a > 0 ? '… ' : '', d = pre.length - a;
  return { text: pre + text.slice(a, b) + (b < text.length ? ' …' : ''),
    hits: ranges(hits.filter(h => h.s >= a && h.e <= b).map(h => ({ s: h.s + d, e: h.e + d }))), cover: best.cover, whole: best.whole, near: best.near };
}

// Typing slips between two words (letters missing, extra, changed or swapped), or Infinity past max.
export function slips(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return Infinity;
  let p2 = null, p1 = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let low = i;
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1];
      let v = Math.min(p1[j] + 1, row[j - 1] + 1, p1[j - 1] + (same ? 0 : 1));
      if (p2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, p2[j - 2] + 1);
      row.push(v);
      if (v < low) low = v;
    }
    if (low > max) return Infinity;
    p2 = p1; p1 = row;
  }
  return p1[b.length] <= max ? p1[b.length] : Infinity;
}
