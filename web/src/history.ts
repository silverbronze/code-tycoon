// The project's prompt history: every prompt, whichever subscription, config folder, agent or
// machine it came from, plus task board tasks and reply follow-ups. Searchable, filterable by
// account and agent, exportable. A sheet on <body> (popups inside the project header draw under
// the map labels), closed with Esc, × or a click outside.
import { core as api, type History, type HistRow, type HistQuery } from './core';
import { h, skeleton } from './util';
import { showEl } from './motion';
import { cost as spend, costTip } from './view';

const UNKNOWN = '(unknown)';
const AGENT: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI', opencode: 'OpenCode', antigravity: 'Antigravity' };
const day = (ts: number) => new Date(ts).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const time = (ts: number) => new Date(ts).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

let open: { close: () => void } | null = null;

export function openHistory(pid: string, name: string, onOpenTask?: (id: string) => void) {
  open?.close();
  const q: HistQuery = {};
  let rows: HistRow[] = [], data: History | null = null, seq = 0, typing = 0, anyKnown = false;

  const search = h('input', { class: 'hist-q', type: 'search', placeholder: 'Search prompts and titles ("exact phrase" works)', 'aria-label': 'Search prompts',
    oninput: () => { clearTimeout(typing); typing = window.setTimeout(() => { q.q = search.value.trim(); load(); }, 250); } }) as HTMLInputElement;
  const acctSel = h('select', { class: 'hist-sel', 'aria-label': 'Account', onchange: () => { q.account = acctSel.value; load(); } }) as HTMLSelectElement;
  const agentSel = h('select', { class: 'hist-sel', 'aria-label': 'Agent', onchange: () => { q.agent = agentSel.value; load(); } },
    h('option', { value: '' }, 'All agents'), ...Object.entries(AGENT).map(([v, l]) => h('option', { value: v }, l))) as HTMLSelectElement;
  const save = async (format: 'md' | 'csv') => {
    try {
      const { blob, name: file } = await api.historyFile(pid, q, format);
      const a = h('a', { href: URL.createObjectURL(blob), download: file });
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (e: any) { note.textContent = 'Export failed: ' + e.message; }
  };
  const note = h('div', { class: 'hist-note' });
  const list = h('div', { class: 'hist-list' });
  const more = h('button', { class: 'chip hist-more', onclick: () => load(true) }, 'Older prompts');
  const close = () => { back.remove(); removeEventListener('keydown', onKey, true); open = null; };
  const onKey = (ev: KeyboardEvent) => { if (ev.key === 'Escape') { ev.stopPropagation(); close(); } };

  const sheet = h('div', { class: 'hist glass', role: 'dialog', 'aria-label': 'Prompt history' },
    h('div', { class: 'hist-h' }, h('h2', {}, 'Prompt history', h('span', { class: 'n' }, ' · ' + name)),
      h('div', { class: 'spacer' }),
      h('button', { class: 'chip', title: 'Download what is shown (all pages) as Markdown', onclick: () => save('md') }, 'Export .md'),
      h('button', { class: 'chip', title: 'Download what is shown (all pages) as CSV, for a spreadsheet', onclick: () => save('csv') }, 'Export .csv'),
      h('button', { class: 'chip icon', title: 'Close (Esc)', 'aria-label': 'Close', onclick: close }, '×')),
    h('div', { class: 'hist-bar' }, search, acctSel, agentSel),
    note, list);
  const back = h('div', { class: 'hist-back', onclick: (ev: MouseEvent) => { if (ev.target === back) close(); } }, sheet);
  document.body.appendChild(back);
  addEventListener('keydown', onKey, true);
  open = { close };
  search.focus({ preventScroll: true });

  function fillAccounts(d: History) {
    const keep = acctSel.value;
    acctSel.replaceChildren(h('option', { value: '' }, 'All accounts'),
      ...d.accounts.map(a => h('option', { value: a.a }, `${a.a === UNKNOWN ? 'Account unknown' : a.a} (${a.n})`)));
    acctSel.value = keep;
    // one account and nothing unknown: nothing to choose
    showEl(acctSel, !!(d.accounts.length > 1 || acctSel.value), 'block');
  }

  function paintNote(d: History) {
    const known = d.accounts.filter(a => a.a !== UNKNOWN);
    const since = Math.min(...d.folders.map(f => f.since ?? Infinity));
    const bits: (string | HTMLElement)[] = [`${d.total} prompts in sessions` + (d.first ? ` since ${day(d.first)}` : '')];
    if (known.length) bits.push(` · ${known.length} account${known.length > 1 ? 's' : ''}`);
    if (Number.isFinite(since)) bits.push(`. The account is recorded from ${day(since)}, when Code Tycoon first saw each config folder's login; earlier prompts show "account unknown".`);
    if (d.folders.length > 1) bits.push(h('div', { class: 'hist-folders' }, 'Config folders: ', ...d.folders.map((f, i) =>
      h('span', {}, i ? ' · ' : '', h('b', {}, f.label), ' → ', f.account || 'not logged in'))));
    note.replaceChildren(...bits);
  }

  function row(r: HistRow) {
    const body = h('div', { class: 'hist-p', title: 'Click to show the whole prompt', onclick: () => body.classList.toggle('full') }, r.prompt);
    const files = r.files ? `${r.files} file${r.files > 1 ? 's' : ''} written` : null;
    return h('div', { class: 'hist-row', 'data-key': r.id },
      h('div', { class: 'hist-t' }, time(r.ts)),
      h('div', { class: 'hist-main' },
        h('div', { class: 'hist-chips' },
          // "account unknown" on every row says nothing until some account is known
          r.account || anyKnown ? h('span', { class: 'hc' + (r.account ? '' : ' dim'), title: r.account ? 'The subscription this prompt ran on' : 'Sent before Code Tycoon recorded this folder\'s login, or while the login changed' }, r.account || 'account unknown') : null,
          r.agent !== 'claude' ? h('span', { class: 'hc' }, AGENT[r.agent]) : null,
          r.source === 'board' ? h('span', { class: 'hc', title: 'A task from the task board' }, 'task board' + (r.state ? ' · ' + r.state : '')) : null,
          r.source === 'follow-up' ? h('span', { class: 'hc', title: 'Sent from a reply card' }, 'follow-up') : null,
          r.config && r.config !== '.claude' ? h('span', { class: 'hc dim', title: 'Claude config folder' }, r.config) : null,
          r.machine ? h('span', { class: 'hc dim', title: 'Sent on another machine' }, '@' + r.machine) : null,
          r.title ? h('b', { class: 'hist-title' }, r.title) : null),
        body,
        h('div', { class: 'hist-meta' },
          [r.session ? `Session: ${r.session}` : null, r.branch ? `branch ${r.branch}` : null, files].filter(Boolean).join(' · '),
          r.cost ? h('span', { title: costTip('this prompt’s turn') }, (r.session || files ? ' · ' : '') + spend(r.cost)) : null,
          r.s ? h('button', { class: 'link', title: 'Read the whole session: prompts, replies and tool calls', onclick: () => { close(); location.hash = '#/p/' + encodeURIComponent(pid) + '/chat/' + encodeURIComponent(r.s!); } }, 'Open conversation') : null,
          onOpenTask && r.source === 'session' ? h('button', { class: 'link', onclick: () => { close(); onOpenTask(r.id); } }, 'Show in the city') : null)));
  }

  function paint() {
    const out: HTMLElement[] = [];
    let last = '';
    for (const r of rows) {
      const d = day(r.ts);
      if (d !== last) { out.push(h('div', { class: 'hist-day' }, d)); last = d; }
      out.push(row(r));
    }
    if (!rows.length) out.push(h('div', { class: 'hist-empty' }, q.q || q.account || q.agent ? 'No prompts match.' : 'No prompts yet.'));
    if (data?.more) out.push(more);
    list.replaceChildren(...out);
  }

  async function load(older = false) {
    const my = ++seq;
    if (!older) list.replaceChildren(skeleton(4));
    const d = await api.history(pid, { ...q, before: older ? data?.next ?? undefined : undefined }).catch((e: any) => { note.textContent = 'Could not load: ' + e.message; return null; });
    if (!d || my !== seq) return;
    data = d;
    rows = older ? rows.concat(d.rows) : d.rows;
    anyKnown = d.accounts.some(a => a.a !== UNKNOWN);
    fillAccounts(d); paintNote(d); paint();
  }
  load();
  return { close };
}
