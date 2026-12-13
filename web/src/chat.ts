// #/p/<project>/chat/<session>: one session read like Claude Code shows it (the VS Code panel,
// the terminal): your prompts in boxes, Claude's replies as Markdown, and each tool call as one
// line ("● Bash  npm test") that unfolds into what went in and what came back.
// No three.js here: the phone uses this page too.
import './chat.css';
import { api, type Conversation, type ConvMsg } from './api';
import { h, morph, every, ago, shortTime } from './util';

type Child = Node | string | null | false;

export class ChatView {
  root: HTMLElement;
  private head = h('div', { class: 'ch-head' });
  private list = h('div', { class: 'ch-list' });
  private scroller: HTMLElement;
  private data: Conversation | null = null;
  private limit = 400;
  private openTools = new Set<string>();
  private stop: () => void;
  private busy = false;
  private disposed = false;

  constructor(parent: HTMLElement, public pid: string, public sid: string) {
    this.scroller = h('div', { class: 'ch-scroll' }, h('div', { class: 'ch-col' }, this.list));
    this.root = h('div', { class: 'chat', role: 'main' }, this.head, this.scroller);
    parent.appendChild(this.root);
    morph(this.list, h('div', { class: 'ch-empty' }, 'Loading the conversation…'));
    this.load(true);
    this.stop = every(3000, () => this.load(false));
  }

  focusWhenReady(sid: string) {
    if (sid === this.sid) return;
    this.sid = sid; this.data = null; this.limit = 400; this.openTools.clear();
    this.load(true);
  }

  dispose() { this.disposed = true; this.stop(); this.root.remove(); }

  private async load(first: boolean) {
    if (this.busy || this.disposed) return;
    this.busy = true;
    const sid = this.sid;
    try {
      const r = await api.conversation(sid, this.limit, first || !this.data ? '' : this.data.ver);
      if (this.disposed || sid !== this.sid) return;
      if ('same' in r) return;
      const atEnd = first || this.scroller.scrollHeight - this.scroller.scrollTop - this.scroller.clientHeight < 80;
      this.data = r;
      this.render();
      if (atEnd) this.scroller.scrollTop = this.scroller.scrollHeight;
    } catch (e: any) {
      if (!this.data) morph(this.list, h('div', { class: 'ch-empty' }, e.status === 404 ? 'This session is not in Code Tycoon’s index.' : 'Could not load the conversation: ' + e.message));
    } finally { this.busy = false; }
  }

  private render() {
    const d = this.data!, s = d.session;
    const state = d.state === 'needs-you' ? 'Needs you' : d.state === 'working' ? 'Working' : d.state === 'waiting' ? 'Your turn' : d.state === 'idle' ? 'Idle' : null;
    morph(this.head,
      h('a', { class: 'back', href: '#/p/' + encodeURIComponent(this.pid), title: 'Back to the project' }, '←'),
      h('div', { class: 'ch-ttl' },
        h('h1', { title: s.title || '' }, s.title || 'Session'),
        h('div', { class: 'ch-sub' }, [s.project, s.branch, s.model?.replace(/^claude-/, ''), s.last ? 'last active ' + ago(s.last) : null].filter(Boolean).join(' · '))),
      state ? h('span', { class: 'chip' + (d.state === 'needs-you' ? ' alarm' : '') }, state) : null,
      h('a', { class: 'chip', href: '#/p/' + encodeURIComponent(this.pid) + '/s/' + encodeURIComponent(s.id), title: 'Follow this session on the project’s city map' }, 'Show in the city'));
    const more = d.total - d.messages.length;
    morph(this.list,
      more > 0 ? h('button', { class: 'chip ch-more', 'data-key': 'more', onclick: () => { this.limit += 1000; const keep = this.scroller.scrollHeight - this.scroller.scrollTop; this.load(true).then(() => { this.scroller.scrollTop = this.scroller.scrollHeight - keep; }); } },
        `Show ${Math.min(more, 1000)} earlier messages (${more} not shown)`) : null,
      s.source === 'index' ? h('div', { class: 'ch-note', 'data-key': 'src' }, 'This session’s transcript is not in Claude Code’s format: only your prompts and its tool calls are shown.') : null,
      !d.messages.length ? h('div', { class: 'ch-empty' }, 'Nothing in this session yet.') : null,
      ...d.messages.map((m, i) => this.msg(m, d.total - d.messages.length + i)),
      d.state === 'working' ? h('div', { class: 'ch-working', 'data-key': 'working' }, h('span', { class: 'ch-dot live' }), 'Working…') : null);
  }

  private msg(m: ConvMsg, i: number): HTMLElement {
    const key = m.k === 'tool' && m.id ? 't:' + m.id : `${m.k}:${i}:${m.ts || 0}`;
    if (m.k === 'user') return h('div', { class: 'ch-user', 'data-key': key },
      h('div', { class: 'ch-bubble' }, ...md(m.text)),
      m.ts ? h('div', { class: 'ch-time' }, (m.queued ? 'queued · ' : '') + shortTime(m.ts)) : null);
    if (m.k === 'note') return h('div', { class: 'ch-note', 'data-key': key }, m.text);
    if (m.k === 'text') return h('div', { class: 'ch-text', 'data-key': key }, ...md(m.text));
    const open = this.openTools.has(key);
    const pending = m.out == null && !!m.id;
    const toggle = () => { if (this.openTools.has(key)) this.openTools.delete(key); else this.openTools.add(key); this.render(); };
    const has = !!(m.input || m.out);
    return h('div', { class: 'ch-tool' + (m.err ? ' err' : '') + (open ? ' open' : ''), 'data-key': key },
      h('button', { class: 'ch-tline', disabled: !has, 'aria-expanded': has ? String(open) : null, onclick: toggle },
        h('span', { class: 'ch-dot' + (m.err ? ' err' : pending ? ' live' : '') }),
        h('b', {}, m.name), h('span', { class: 'ch-ttxt' }, m.title),
        has ? h('span', { class: 'ch-caret' }, open ? '▾' : '▸') : null),
      !open && m.out && !m.err ? h('div', { class: 'ch-tsum' }, '⎿ ' + summary(m)) : null,
      !open && m.err && m.out ? h('div', { class: 'ch-tsum err' }, '⎿ ' + firstLine(m.out)) : null,
      open ? h('div', { class: 'ch-tbody' },
        m.input ? h('div', { class: 'ch-io' }, h('span', { class: 'ch-lbl' }, 'IN'), code(m.input, m.lang)) : null,
        m.out ? h('div', { class: 'ch-io' }, h('span', { class: 'ch-lbl' }, 'OUT'), code(m.out)) : null) : null);
  }
}

const firstLine = (s: string) => { const l = s.split('\n').find(x => x.trim()) || ''; return l.length > 140 ? l.slice(0, 140) + '…' : l; };
function summary(m: Extract<ConvMsg, { k: 'tool' }>) {
  const out = m.out || '', n = out.split('\n').length;
  if (m.name === 'Read') return `Read ${n} line${n === 1 ? '' : 's'}`;
  if (m.name === 'Edit' || m.name === 'MultiEdit' || m.name === 'Write') return firstLine(out) || 'Done';
  if (m.name === 'Grep' || m.name === 'Glob') return n > 1 ? `${n} lines` : firstLine(out);
  return n > 1 ? `${firstLine(out)}  (+${n - 1} lines)` : firstLine(out);
}

function code(s: string, lang?: string) {
  if (lang === 'diff') return h('pre', { class: 'ch-pre diff' }, ...s.split('\n').map(l => h('span', { class: l.startsWith('+ ') ? 'add' : l.startsWith('- ') ? 'del' : '' }, l + '\n')));
  return h('pre', { class: 'ch-pre' }, s);
}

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
