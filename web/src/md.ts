import { h } from './util';

type Child = Node | string | null | false;

// Markdown as DOM, never as HTML: fenced code, headings, lists, quotes, tables, paragraphs,
// and inline **bold**, *italic*, `code` and [links](url).
export function md(src: string): Node[] {
  const out: Node[] = [], lines = src.replace(/\r\n/g, '\n').split('\n');
  const isTable = (l: string) => /^\s*\|.*\|\s*$/.test(l);
  const isList = (l: string) => /^\s*([-*+]|\d+[.)])\s+/.test(l);
  for (let i = 0; i < lines.length;) {
    const l = lines[i];
    const fence = /^\s*(```+|~~~+)\s*(\S*)/.exec(l);
    if (fence) {
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) body.push(lines[i]);
      i++;
      out.push(h('pre', { class: 'ch-pre' + (fence[2] === 'diff' ? ' diff' : '') }, ...(fence[2] === 'diff'
        ? body.map(b => h('span', { class: b.startsWith('+') ? 'add' : b.startsWith('-') ? 'del' : '' }, b + '\n')) : [body.join('\n')])));
      continue;
    }
    if (!l.trim()) { i++; continue; }
    const hd = /^(#{1,6})\s+(.*)$/.exec(l);
    if (hd) { out.push(h(hd[1].length <= 2 ? 'h3' : 'h4', {}, ...inline(hd[2]))); i++; continue; }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(l)) { out.push(h('hr', {})); i++; continue; }
    if (isTable(l)) {
      const rows: string[][] = [];
      for (; i < lines.length && isTable(lines[i]); i++) if (!/^\s*\|[\s:|-]+\|\s*$/.test(lines[i])) rows.push(lines[i].trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim()));
      out.push(h('div', { class: 'ch-tblw' }, h('table', {}, ...rows.map((r, k) => h('tr', {}, ...r.map(c => h(k ? 'td' : 'th', {}, ...inline(c))))))));
      continue;
    }
    if (/^\s*>/.test(l)) {
      const q: string[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) q.push(lines[i].replace(/^\s*>\s?/, ''));
      out.push(h('blockquote', {}, ...md(q.join('\n'))));
      continue;
    }
    if (isList(l)) {
      // items at this indent; deeper lines (a nested list, a continuation) belong to the item above
      const ordered = /^\s*\d/.test(l), base = l.search(/\S/);
      const items: { text: string; sub: string[] }[] = [];
      for (; i < lines.length; i++) {
        const x = lines[i], ind = x.search(/\S/);
        if (ind < 0) { if (i + 1 < lines.length && lines[i + 1].search(/\S/) > base && items.length) { items[items.length - 1].sub.push(''); continue; } break; }
        if (ind <= base && isList(x)) items.push({ text: x.replace(/^\s*([-*+]|\d+[.)])\s+/, ''), sub: [] });
        else if (ind > base && items.length) {
          const it = items[items.length - 1];
          if (!it.sub.length && !isList(x)) it.text += ' ' + x.trim(); else it.sub.push(x.slice(Math.min(ind, base + 2)));
        } else break;
      }
      const start = ordered ? parseInt(l.trim(), 10) : 1;
      out.push(h(ordered ? 'ol' : 'ul', start > 1 ? { start } : {}, ...items.map(t => h('li', {}, ...inline(t.text), ...(t.sub.length ? md(t.sub.join('\n')) : [])))));
      continue;
    }
    const para: string[] = [];
    for (; i < lines.length && lines[i].trim() && !/^\s*(```|~~~|#{1,6}\s|>)/.test(lines[i]) && !isTable(lines[i]) && !isList(lines[i]); i++) para.push(lines[i]);
    const p = h('p', {});
    para.forEach((t, k) => { if (k) p.appendChild(h('br', {})); inline(t).forEach(n => { if (n) p.append(n); }); });
    out.push(p);
  }
  return out;
}

function inline(s: string): Child[] {
  return s.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^)\s]+\)|(?<![\w*])\*[^*\n]+\*(?![\w*]))/).map(p => {
    if (!p) return null;
    if (p.length > 2 && p.startsWith('`') && p.endsWith('`')) return h('code', {}, p.slice(1, -1));
    if (p.length > 4 && p.startsWith('**') && p.endsWith('**')) return h('b', {}, p.slice(2, -2));
    const a = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(p);
    if (a) return /^https?:\/\//.test(a[2]) ? h('a', { href: a[2], target: '_blank', rel: 'noopener' }, a[1]) : h('span', { class: 'ch-link', title: a[2] }, a[1]);
    if (p.length > 2 && p.startsWith('*') && p.endsWith('*')) return h('i', {}, p.slice(1, -1));
    return document.createTextNode(p);
  });
}
