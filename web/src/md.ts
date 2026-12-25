import { h } from './util';
import { linkUrls, urlLink } from './urls';
import { plugs } from './plugs';
import { taskRoute } from './routes';

type Child = Node | string | null | false;

// Markdown as DOM, never as HTML: fenced code, headings, lists, quotes, tables, paragraphs,
// and inline **bold**, *italic*, `code` and [links](url).
// flow: a document, whose lines are wrapped for an editor: they run on, as Markdown says. In a
// session's words each line break is meant.
export function md(src: string, flow = false): Node[] {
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
      out.push(h('blockquote', {}, ...md(q.join('\n'), flow)));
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
      out.push(h(ordered ? 'ol' : 'ul', start > 1 ? { start } : {}, ...items.map(t => h('li', {}, ...inline(t.text), ...(t.sub.length ? md(t.sub.join('\n'), flow) : [])))));
      continue;
    }
    const para: string[] = [];
    for (; i < lines.length && lines[i].trim() && !/^\s*(```|~~~|#{1,6}\s|>)/.test(lines[i]) && !isTable(lines[i]) && !isList(lines[i]); i++) para.push(lines[i]);
    const p = h('p', {});
    if (flow) para.splice(0, para.length, ...joined(para));
    para.forEach((t, k) => { if (k) p.appendChild(h('br', {})); inline(t).forEach(n => { if (n) p.append(n); }); });
    out.push(p);
  }
  return out;
}

// lines that run on become one; two spaces or a backslash at the end keep the break
export function joined(lines: string[]): string[] {
  const out: string[] = [];
  let on = false;
  for (const l of lines) {
    const t = l.replace(/(\s+|\\)$/, '');
    if (on) out[out.length - 1] += ' ' + t.trimStart(); else out.push(t);
    on = !/( {2,}|\\)$/.test(l);
  }
  return out;
}

function inline(s: string): Child[] {
  return s.split(/(<https?:\/\/[^>\s]+>|!\[[^\]\n]*\]\([^)\s]+\)|`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^)\s]+\)|(?<![\w*])\*[^*\n]+\*(?![\w*]))/).map((p, i, all) => {
    if (!p) return null;
    const before = all.slice(Math.max(0, i - 6), i).join(''); // "task `59ef8fac57`": the word is in the piece before
    // a picture: its words, and where it is (docpage.ts shows it)
    const img = /^!\[([^\]]*)\]\(([^)\s]+)\)$/.exec(p);
    if (img) return h('span', { class: 'ch-link', title: img[2], 'data-img': img[2] }, img[1] || img[2].split('/').pop()!);
    const auto = /^<(https?:\/\/[^>\s]+)>$/.exec(p);
    if (auto) return urlLink(auto[1]);
    if (p.length > 2 && p.startsWith('`') && p.endsWith('`')) {
      const c = p.slice(1, -1);
      const task = plugs.tasks?.in(c, before);
      return /^https?:\/\/\S+$/.test(c) ? urlLink(c, h('code', {}, c)) : task ? plugs.tasks!.link(task, h('code', {}, c)) : h('code', {}, c);
    }
    if (p.length > 4 && p.startsWith('**') && p.endsWith('**')) return h('b', {}, ...linkUrls(p.slice(2, -2), before));
    const a = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(p);
    if (a) return /^https?:\/\//.test(a[2]) ? urlLink(a[2], a[1]) : plugs.tasks && taskRoute(a[2]) ? plugs.tasks.link(taskRoute(a[2])!, a[1]) : h('span', { class: 'ch-link', title: a[2] }, a[1]);
    if (p.length > 2 && p.startsWith('*') && p.endsWith('*')) return h('i', {}, ...linkUrls(p.slice(1, -1), before));
    return linkUrls(p, before);
  }).flat();
}
