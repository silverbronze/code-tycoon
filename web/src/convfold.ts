// How Claude Code's VS Code panel folds a turn: your prompt and Claude's words stay, and every
// run of tool calls (and thoughts) between them becomes one line that says what they did, "Read 2
// files, ran a command +12 −3 · failed", which opens to the calls themselves. The wording and
// the order follow the extension's own (its webview, new look). No DOM here: tested in node.
import type { ConvMsg } from './api';

export type ToolMsg = Extract<ConvMsg, { k: 'tool' }>;
export type ThinkMsg = Extract<ConvMsg, { k: 'think' }>;
export type Step = ToolMsg | ThinkMsg;
export type Ended = 'failed' | 'declined' | 'blocked' | 'stopped';
export type Fold = {
  key: string; steps: Step[]; tools: ToolMsg[];
  live: string | null; // "Reading a file…" while a call runs
  words: string; add: number; del: number; ends: [number, Ended][];
  dot: 'live' | 'ok' | 'bad' | 'warn' | 'none';
};
export type Item = { kind: 'msg'; m: ConvMsg; i: number; reply?: boolean } | { kind: 'fold'; fold: Fold }
  // a finished turn: all it did before its last words, as one line (finished())
  | { kind: 'work'; key: string; fold: Fold; items: Item[]; said: number };

// in the order the line names them; rank: which ones stay when there are more than four kinds
type Kind = { did: string; does?: string; tried?: string; one: string; many?: string; rank: number };
const file = { one: 'a file', many: 'files' };
const READ: Kind = { did: 'read', does: 'Reading', tried: 'tried to read', ...file, rank: 3 };
const SEARCH: Kind = { did: 'searched', does: 'Searching', one: 'code', rank: 5 };
const WEB: Kind = { did: 'searched', does: 'Searching', one: 'the web', rank: 6 };
const FETCH: Kind = { did: 'fetched', does: 'Fetching', tried: 'tried to fetch', one: 'a page', many: 'pages', rank: 7 };
const RUN: Kind = { did: 'ran', does: 'Running', tried: 'tried to run', one: 'a command', many: 'commands', rank: 2 };
const AGENT: Kind = { did: 'ran', does: 'Running', one: 'an agent', many: 'agents', rank: 4 };
const ASK: Kind = { did: 'asked', does: 'Asking', one: 'a question', many: 'questions', rank: 9 };
const PLANMODE: Kind = { did: 'entered', does: 'Entering', one: 'plan mode', rank: 10 };
const PLAN: Kind = { did: 'proposed', does: 'Proposing', one: 'a plan', rank: 8 };
const TOOL: Kind = { did: 'used', one: 'a tool', many: 'tools', rank: Infinity };
const CREATE: Kind = { did: 'created', ...file, rank: 1 };
const EDIT: Kind = { did: 'edited', does: 'Editing', tried: 'tried to edit', ...file, rank: 0 };
const ORDER = [READ, SEARCH, WEB, FETCH, RUN, AGENT, ASK, PLANMODE, PLAN, TOOL, CREATE, EDIT];
const MOST = 4;
const KINDS: Record<string, Kind> = {
  Read: READ, Grep: SEARCH, Glob: SEARCH, WebSearch: WEB, WebFetch: FETCH, Bash: RUN, PowerShell: RUN, Agent: AGENT, Task: AGENT,
  AskUserQuestion: ASK, EnterPlanMode: PLANMODE, ExitPlanMode: PLAN, Edit: EDIT, MultiEdit: EDIT, Write: EDIT, NotebookEdit: EDIT,
  // Codex and Gemini name the same calls their own way
  shell: RUN, exec_command: RUN, run_shell_command: RUN, apply_patch: EDIT, read_file: READ, write_file: EDIT, replace: EDIT, search_file_content: SEARCH, glob: SEARCH, google_web_search: WEB, web_fetch: FETCH,
};
const kindOf = (t: ToolMsg) => KINDS[t.tool] || TOOL;
// the file a call is about: the title without its "(lines 5-20)"
const target = (t: ToolMsg) => t.title.replace(/ \((?:lines?|from line) [\d-]+\)$/, '');
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const num = (n: number) => n.toLocaleString('en-US');

// a call with no answer: still running if the session is, else it was cut off. The stored calls
// of Codex and Gemini (no id) never carry an answer, so there it says nothing.
export const endOf = (t: ToolMsg, live: boolean): Ended | 'live' | null =>
  t.err ? t.end || 'failed' : t.out == null && t.id ? live ? 'live' : 'stopped' : null;

// "Read 2 files, ran a command": '' when nothing in it got anywhere
export function foldWords(tools: ToolMsg[], live = false): string {
  const did = new Map<Kind, { what: Set<string>; tools: Set<string> }>(), tried = new Map<Kind, Set<string>>();
  tools.forEach((t, i) => {
    if (t.tool === 'TodoWrite') return;
    const end = endOf(t, live); let k = kindOf(t);
    if (end === 'live' || end === 'stopped') return;
    const what = [READ, EDIT, FETCH].includes(k) && target(t) ? target(t) : '#' + i;
    // a command that exits with an error still ran
    if (end && !(end === 'failed' && k === RUN)) { tried.set(k, (tried.get(k) || new Set()).add(what)); return; }
    // a file it made and then edited counts once, as created
    if (k === EDIT && (t.created || did.get(CREATE)?.what.has(what)) && !did.get(EDIT)?.what.has(what)) k = CREATE;
    const d = did.get(k) || { what: new Set(), tools: new Set() };
    d.what.add(what); d.tools.add(t.tool); did.set(k, d);
  });
  if (did.has(CREATE)) tried.delete(EDIT);
  const all = ORDER.filter(k => did.has(k) || k.tried && tried.has(k));
  const named = all.filter(k => k !== TOOL).sort((a, b) => a.rank - b.rank);
  const keep = all.length > MOST ? named.slice(0, MOST - 1) : named;
  const rest = all.filter(k => !keep.includes(k)).reduce((n, k) => n + (did.get(k)?.tools.size || 0), 0);
  const parts = ORDER.flatMap(k => {
    const n = k === TOOL ? rest : keep.includes(k) ? did.get(k)?.what.size ?? tried.get(k)?.size ?? 0 : 0;
    return n ? [`${k === TOOL || did.has(k) ? k.did : k.tried} ${n > 1 && k.many ? `${num(n)} ${k.many}` : k.one}`] : [];
  });
  return cap(parts.join(', '));
}

// what a running call says: "Reading a file…"
export const liveWords = (t: ToolMsg) => {
  const k = kindOf(t);
  if (t.tool === 'AskUserQuestion') return 'Waiting for your answer…';
  return t.tool === 'Write' ? 'Writing a file…' : k.does ? `${k.does} ${k.one}…` : `Running ${t.name}${t.title && k === TOOL ? ' · ' + t.title : ''}…`;
};
export const thoughtWords = (ms: number | null) => ms != null ? `Thought for ${Math.max(1, Math.round(ms / 1000))}s` : 'Thought';

export function makeFold(steps: Step[], key: string, live: boolean): Fold {
  const tools = steps.filter((s): s is ToolMsg => s.k === 'tool');
  const ends = new Map<Ended, number>(); let running: ToolMsg | null = null;
  for (const t of tools) {
    const e = endOf(t, live);
    if (e === 'live') running = t; else if (e) ends.set(e, (ends.get(e) || 0) + 1);
  }
  const n = tools.length, ms = steps.reduce((a, s) => s.k === 'think' && s.ms != null ? (a ?? 0) + s.ms : a, null as number | null);
  const count = `${num(n)} tool call${n === 1 ? '' : 's'}`;
  const list = (['failed', 'blocked', 'declined', 'stopped'] as Ended[]).filter(e => ends.has(e)).map(e => [ends.get(e)!, e] as [number, Ended]);
  return {
    key, steps, tools, live: running ? liveWords(running) : null,
    words: !n ? thoughtWords(ms) : running ? n > 1 ? count : '' : foldWords(tools, live) || count,
    add: tools.reduce((a, t) => a + (!t.err && t.add || 0), 0), del: tools.reduce((a, t) => a + (!t.err && t.del || 0), 0),
    ends: list,
    dot: running ? 'live' : ends.has('failed') ? 'bad' : ends.size ? 'warn' : n ? 'ok' : 'none',
  };
}
// "· failed" for a single call, "· 2 failed" otherwise
export const endWords = (f: Fold, [n, e]: [number, Ended]) => f.tools.length === 1 ? e : `${n} ${e}`;

export const keyOf = (m: ConvMsg, i: number) => m.k === 'tool' && m.id ? 't:' + m.id : `${m.k}:${i}:${m.ts || 0}`;

// The server sends the last N messages, so while a session works its first ones drop off the top.
// For someone reading further up they must not: the ones already here stay in front of the new.
export function keepRead<C extends { total: number; messages: ConvMsg[] }>(had: C, now: C): C {
  const a = had.total - had.messages.length, b = now.total - now.messages.length;
  return now.total < had.total || b <= a || b > had.total ? now : { ...now, messages: [...had.messages.slice(0, b - a), ...now.messages] };
}

// ---------------------------------------------------------------- as a terminal (ConvBox, `term`)
// Nothing is folded there: each call is a line "Bash(npm test)" with what came back under it.
export const isShell = (t: ToolMsg) => kindOf(t) === RUN;
// the part in brackets: the command itself, not its description
export const callArg = (t: ToolMsg) => isShell(t) ? t.input.trim() || t.title : t.title;
// the first rows of a text, and how many lines are left out. A row is a line or ROW characters
// of one: a minified file is one line and would fill the screen. One line too many is just shown.
const ROW = 140;
export function cutRows(text: string, max: number): { text: string; more: number } {
  const lines = text.replace(/\s+$/, '').split('\n');
  let rows = 0, n = 0;
  for (; n < lines.length; n++) { rows += Math.max(1, Math.ceil(lines[n].length / ROW)); if (rows > max) break; }
  if (n >= lines.length - 1 && rows <= max + 1) return { text: lines.join('\n'), more: 0 };
  if (!n) return { text: lines[0].slice(0, ROW * max) + '…', more: lines.length };
  return { text: lines.slice(0, n).join('\n'), more: lines.length - n };
}
// what came back, when a count says it better than the text: null = show the text
export function resultWords(t: ToolMsg): string | null {
  if (t.err || t.out == null) return null;
  const n = t.rows ?? (t.out.trim() ? t.out.split('\n').length : 0), of = (k: number, one: string) => `${num(k)} ${one}${k === 1 ? '' : 's'}`;
  switch (t.tool) {
    case 'Read': return t.out.trim() === '[image]' ? 'Read an image' : `Read ${of(n, 'line')}`;
    case 'Grep': case 'Glob': return !n || /^No (matches|files) found/.test(t.out) ? 'Nothing found' : `Found ${of(n, t.tool === 'Glob' ? 'file' : 'line')}`;
    case 'Write': return `Wrote ${of(t.add || 0, 'line')}`;
    case 'Edit': case 'MultiEdit': case 'NotebookEdit':
      return cap([t.add ? `added ${of(t.add, 'line')}` : '', t.del ? `removed ${of(t.del, 'line')}` : ''].filter(Boolean).join(', ') || 'edited');
  }
  return t.out.trim() ? null : '(no output)';
}
// how long it has worked, to the second
export function elapsed(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000)), two = (n: number) => String(n).padStart(2, '0');
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${two(s % 60)}s` : `${Math.floor(s / 3600)}h ${two(Math.floor(s % 3600 / 60))}m`;
}

// messages -> what is drawn. from: how many messages came before the first one here (keys stay
// the same when "Show earlier" brings more). Only the last run of calls can still be running.
export function foldTurns(msgs: ConvMsg[], live: boolean, from = 0): Item[] {
  const out: Item[] = [];
  let run: Step[] = [], at = 0;
  const flush = (last: boolean) => { if (run.length) out.push({ kind: 'fold', fold: makeFold(run, 'f:' + keyOf(run[0], at), live && last) }); run = []; };
  msgs.forEach((m, i) => {
    if (m.k === 'tool' || m.k === 'think') { if (!run.length) at = from + i; run.push(m); return; }
    flush(false);
    out.push({ kind: 'msg', m, i: from + i });
  });
  flush(true);
  return out;
}

// A finished turn reads as a message received (the user, 2026-12-18): your prompt, one line for
// everything it did on the way ("Read 9 files, edited 3 files, ran 12 commands · 4 messages"), then
// its last words, the reply, set apart. The line opens to the work as it was. The turn still being
// worked on (live, the last one) and a turn that ended in calls, not words, stay as they are.
export function finished(items: Item[], live: boolean): Item[] {
  const out: Item[] = [], turns: Item[][] = [[]];
  for (const it of items) {
    if (it.kind === 'msg' && (it.m.k === 'user' || it.m.k === 'handoff')) turns.push([it]); else turns[turns.length - 1].push(it);
  }
  turns.forEach((t, n) => {
    const head = t[0]?.kind === 'msg' && (t[0].m.k === 'user' || t[0].m.k === 'handoff') ? 1 : 0;
    let j = t.length - 1;
    while (j >= head && t[j].kind === 'msg' && (t[j] as any).m.k === 'note') j--;
    const last = t[j];
    if ((live && n === turns.length - 1) || j < head || last.kind !== 'msg' || last.m.k !== 'text') { out.push(...t); return; }
    const body = t.slice(head, j);
    out.push(...t.slice(0, head));
    if (body.length > 1) {
      const steps = body.flatMap(b => b.kind === 'fold' ? b.fold.steps : []);
      const first = body[0], key = 'w:' + (first.kind === 'msg' ? keyOf(first.m, first.i) : first.kind === 'fold' ? first.fold.key : first.key);
      out.push({ kind: 'work', key, fold: makeFold(steps, key, false), items: body, said: body.filter(b => b.kind === 'msg' && b.m.k === 'text').length });
    } else out.push(...body);
    out.push({ ...last, reply: true }, ...t.slice(j + 1));
  });
  return out;
}
