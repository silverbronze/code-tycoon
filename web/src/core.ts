// What the analytics pages ask the server, and the live line. The harness's calls (tasks, replies,
// permissions, terminals…) are api.ts, which hands these on too: a public page imports only this file.
import { BEAT, GRACE, Pulse, WRITE_GRACE, cut, twice } from './line';
import { onWake } from './wake';
export interface Project {
  id: string; root: string; name: string; tracked: number; sessions: number; prompts: number;
  first_ts: number | null; last_ts: number | null; bytes: number; indexed_bytes: number;
  open: number; needs: number; indexing: { done: number; total: number } | null; cost14: number | null;
  // a real project or only a folder some session ran in, and why (server/projectkind.mjs)
  kind?: 'project' | 'folder'; why?: string;
}
// Share of the plan's weekly limit (server/planshare.mjs). mode 'api': no plan login, show dollars.
export interface PlanUsage {
  mode: 'plan' | 'api' | 'unknown'; plan?: string | null; percent?: number; start?: number; resets?: number; cost?: number;
  perDollar?: number | null; untrackedPct?: number | null; stale?: boolean; error?: string | null;
  projects?: Record<string, { cost: number; pct: number | null }>;
}
// A core property of a block or district for the role it plays (Database: engine,
// tables...; Payments: providers, currencies...). n: files showing a value, f: some of them.
export interface Prop { k: string; v: { t: string; n: number; f: string[] }[]; total?: number; unit?: string; basic?: boolean }
export interface District { id: string; name: string; desc: string | null; hue: number; x: number; z: number; w: number; h: number; born: number; members: [number, number][]; kind: string | null; style?: string; props: Prop[] }
export interface Module {
  id: string; key: string; district: number; x: number; z: number; w: number; h: number; cols: number; rows: number;
  warehouse: boolean; label: string; files: number; onDisk: string | null; desc: string | null; title: string | null; born: number;
  kind: string | null; props: Prop[];
}
export interface FileB {
  p: string; m: number; lot: number; x: number; z: number; kind: string; size: number;
  born: number | null; churn: number; w: number; r: number; last: number | null;
}
export interface External {
  id: string; label: string; type: 'host' | 'service' | 'web' | 'local'; n: number; x: number; z: number; w: number; h: number;
  district: number; born: number; first?: number; last?: number; refs: string[]; refCount: number; top: [string, number][] | null;
}
// An entry point, one per kind and module: `m` is the module that declares it, `items` what it
// lists (routes, commands, pages, hook events, schedules), at most 40 of `n`.
export interface Entry { kind: 'page' | 'http' | 'cli' | 'hook' | 'schedule'; m: number; n: number; items: string[]; files: string[] }
// A tie between two places ([tt, ti]: 1 module/store, 3 outside system): imports,
// files changed in the same task or commit, and code that names a system.
export interface Link { a: [number, number]; b: [number, number]; w: number; born: number; road: boolean; imp: number; task: number; commit: number; ref: number }
export interface City {
  project: { id: string; was?: string[]; name: string; root: string; isGit: boolean; depth: number; w: number; h: number; t0: number };
  districts: District[]; modules: Module[]; files: FileB[]; externals: External[];
  entries?: Entry[]; // where people, programs and the clock come into the code; absent from servers before 2026-11-26
  links: Link[]; fileEdges: [number, number][];
  commits: { h: string; ts: number; s: string; n: number }[];
}
export interface SessionT { id: string; title: string; first: number; last: number; prompts: number; branch: string | null; entry: string | null; model: string | null; cost?: number }
export interface AgentT { id: string; s: number; desc: string | null; type: string | null; first: number; last: number }
// One prompt of a project's history (server/history.mjs): a session prompt, a task board task or a reply follow-up.
// account: the subscription it ran on, null when not known (before Code Tycoon first saw that folder's login).
export interface HistRow { id: string; s: string | null; ts: number; end: number; prompt: string; title: string | null; account: string | null;
  config?: string | null; agent: 'claude' | 'codex' | 'gemini' | 'opencode' | 'antigravity'; session?: string | null; model?: string | null; branch?: string | null;
  machine?: string | null; n?: number[]; files?: number; cost?: number; source: 'session' | 'board' | 'follow-up'; state?: string }
export interface History { rows: HistRow[]; more: boolean; next: number | null; total: number; first: number | null;
  accounts: { a: string; n: number; first: number; last: number }[]; folders: { label: string; account: string | null; since: number | null }[] }
export interface HistQuery { q?: string; account?: string; agent?: string; before?: number }
const histQs = (o: HistQuery) => Object.entries(o).filter(([, v]) => v != null && v !== '').map(([k, v]) => k + '=' + enc(String(v))).join('&');
export interface TaskT { id: string; s: string; ts: number; end: number; title: string | null; prompt: string; n: number[]; cost?: number }
export interface Timeline {
  kinds: string[]; sessions: SessionT[]; agents: AgentT[]; tasks: TaskT[];
  events: { ts: number[]; s: number[]; a: number[]; k: number[]; tt: number[]; ti: number[]; task: number[] };
  since: number; older: number;
}
export interface OlderEvents { ids: { s: string[]; a: string[]; task: string[] }; events: Timeline['events'] }
export interface LiveSession {
  id: string; pid: string; title: string | null; state: 'working' | 'needs-you' | 'waiting' | 'idle' | 'ended';
  since: number; lastSeen: number; prompt: string | null; hooks: boolean; where?: string | null;
  action: { kind: string; tool: string; path: string | null; target: string | null; detail: string | null; agentId: string | null } | null;
  needs: { type: string; msg: string } | null; agents: { id: string; type?: string | null; ts: number }[];
  health?: SessionHealth | null;
  task?: string | null; // the running board task it works for (lists show the task instead)
}
// How the current task of a session is going (server/analytics.mjs)
export interface CheckRun { ok: boolean; ts: number; res: string | null; fails: number; runs: number }
export interface SessionHealth {
  task: string; since: number; checks: Partial<Record<'test' | 'build' | 'types' | 'lint', CheckRun>>; last: string | null;
  loop: { path: string; n: number; mins: number } | null; cost: number; median: number; ratio: number;
}
export interface LiveEvent { ts: number; s: string; a: string | null; k: number; tt: number; ti: number; task: string | null; tuid: string | null; d: string | null; tool: string | null; via: string }
export interface Alert { id: number; kind: 'collision' | 'overlap' | 'needs-you' | 'loop' | 'failing' | 'cost' | 'red-stop' | 'cold-resume' | 'context-big' | 'topic-switch' | 'compacted'; pid: string; sessions: string[]; text: string; ts: number; path?: string | null; module?: string | null; resolved?: boolean }
// Coaching on context and cache use (server/coach.mjs). Money is API-equivalent.
export type CoachKind = 'cold-resume' | 'big-context' | 'topic-switch' | 'compacted' | 'model-switch' | 'cache-reset' | 'model-fit' | 'big-results' | 'heavy-start';
export interface CoachFinding { kind: CoachKind; ts: number; text: string; fix: string; lost: number; save: number; task?: string; tasks?: string[] }
export interface CoachSession {
  id: string; pid: string; project: string | null; title: string; first: number; last: number; model: string; cost: number; agentCost: number; agents: number;
  calls: number; tasks: number; per10k: number; hit: number; base: number; peak: number; ttl: number; compactions: number;
  findings: CoachFinding[]; lost: number; save: number;
  curve?: [number, number][]; marks?: { ts: number; kind: string; pre?: number; post?: number }[];
}
export interface CoachHabit { kind: CoachKind; label: string; habit: string; steps?: string[]; n: number; sessions: number; lost: number; save: number }
export interface CoachRoll {
  sessions: number; cost: number; calls: number; hit: number; save: number; lost: number; compactions: number; coldResumes: number; coldLost: number;
  fitSave: number; bigShare: number; base: number; per10k: number; peak: number; habits: CoachHabit[];
}
// the Analytics page's charts (server/trends.mjs)
export interface TrendSession { id: string; title: string | null; pid: string; project: string | null; prompts: number; mins: number; cost: number; last: number }
export interface Trends {
  at: number; days: number; from: number;
  total: { cost: number; calls: number; prompts: number; sessions: number };
  daily: { day: string; cost: number; calls: number; tout: number; prompts: number; sessions: number }[];
  models: { model: string; cost: number; calls: number; tout: number }[];
  tokens: { tin: number; tout: number; tcr: number; tcw: number; cacheHit: number | null };
  tools: { tool: string; kind: string; n: number; fail: number }[]; toolCalls: number; toolFails: number;
  hours: number[]; weekdays: number[];
  sessions: { n: number; medianMins: number | null; p90Mins: number | null; medianCost: number | null; p90Cost: number | null; promptsPer: number | null;
    buckets: { label: string; n: number }[]; priciest: TrendSession[] };
}
export interface Coach { days: number; pid: string | null; since: number; totals: CoachRoll; projects: (CoachRoll & { id: string; name: string })[]; sessions: CoachSession[]; at: number }
export interface OpenSession extends LiveSession { project: string | null; tracked: boolean; from?: Kin | null }
export interface ProcGroup { n: number; mem: number; cpu: number }
export interface PulseT {
  open: number; needs: number; tracked: number; summarizer: { enabled: boolean; running: boolean; total: number; done: number };
  system: { cpu: number | null; cores: number; memUsed: number; memTotal: number; procs: { node: ProcGroup; claude: ProcGroup } | null; at: number };
  idle: { n: number; mem: number; at: number } | null;
  limits: AccountLimits | null;
}
// the Claude account's plan limits (server/limits.mjs), as Claude Code's /usage shows them
export interface PlanLimit { kind: string; group: string; percent: number; resets: number | null; severity: string; label: string; short: string | null }
export interface AccountLimits {
  limits: PlanLimit[]; at?: number; plan?: string | null; tier?: string | null; stale?: boolean; error?: string | null;
  extra?: { used: number | null; limit: number | null; percent: number | null; currency: string | null } | null;
}
// a Claude Code process (and everything it started) nobody has used for hours
export interface IdleProc {
  pid: number; kind: 'session' | 'orphan'; reason: 'idle' | 'ended' | 'unseen' | 'orphan';
  session: { id: string; title: string | null; project: string | null } | null; label?: string; ver?: string | null;
  born: number; seen: number; mem: number; priv: number; helpers: number; helperNames: string[];
}
export interface IdleScan { at: number; n: number; mem: number; items: IdleProc[] }
export interface StopResult { stopped: number[]; failed: number[]; skipped: number[]; freed: number; idle: IdleScan }
export interface ProcGroupD {
  label: string; n: number; mem: number; priv: number; cpu: number; owners: number;
  items: { pid: number; mem: number; priv: number; cpu: number; born: number; owner: number | null; kids?: number;
    session?: { id: string; title: string | null; project: string | null } | null }[];
}
export interface ProcBreakdown { kind: 'node' | 'claude' | 'cpu' | 'ram'; n: number; mem: number; priv: number; cpu: number; groups: ProcGroupD[]; memTotal?: number; memUsed?: number; idle?: IdleScan }
export type PulseDetail = ProcBreakdown
  | ({ kind: 'limits' } & AccountLimits)
  | { kind: 'sessions' | 'needs'; sessions: OpenSession[] }
  | { kind: 'tracked'; projects: { id: string; name: string; root: string; sessions: number; prompts: number; last_ts: number | null; open: number }[] };
export interface Changes { isGit: boolean; files: { p: string; st: string; writers: { s: string; ts: number; n: number }[] }[] }
// City health (server/health.mjs): factors with no data this week have score null
export interface HealthFactor { key: string; label: string; weight: number; score: number | null; value: string }
export interface Milestone { key: string; label: string; got: boolean; progress: number; have: number; need: number }
export interface Health {
  score: number | null; grade: string | null; factors: HealthFactor[]; tip: string | null; commits: number;
  streak: { current: number; best: number; today: boolean }; history: { day: string; score: number }[]; milestones: Milestone[]; at: number;
  look: CityLook; cosmetics: Cosmetic[];
}
// What the city looks like for its health; paths are relative to the project root
export interface CityLook { smog: number; light: number; rundown: string[]; litter: string[]; cones: string[] }
export interface Cosmetic { key: string; label: string; unlock: string; unlocked: boolean; on: boolean }
export interface ReviewFile {
  p: string; st: string; ti: number | null; district: string | null; add: number; del: number; score: number; level: 'high' | 'medium' | 'low';
  reasons: { t: string; k: string }[]; sessions: string[]; lastWrite: number | null; task: { id: string; title: string } | null; age: number | null;
}
export interface Review { isGit: boolean; files: ReviewFile[]; high?: number; medium?: number }
export interface WeekStats {
  tasks: number; writing: number; landed: number; abandoned: number; cost: number; perLanded: number | null; rework: number | null;
  waited: number; waitMedian: number; blind: number | null; checks: number; checkPass: number | null;
}
export interface Insights {
  at: number; week: WeekStats; prev: WeekStats;
  files: { churn: number; growth: number; tested: number | null }[];
  hot: { i: number; p: string; tasks: number }[]; growing: { i: number; p: string; g: number; size: number }[];
  untested: number; tested: number; suggestions: { text: string; n: number; rule: boolean }[];
  prompts: {
    good: PromptEx[]; bad: (PromptEx & { why: string })[];
    stats: { goodWords: number; badWords: number; goodNames: number; badNames: number; goodN: number; badN: number };
  } | null;
  deps: { weeks: { week: number; added: DepChange[]; removed: DepChange[] }[] };
}
export interface PromptEx { id: string; prompt: string; cost: number; words: number; names: boolean }
export interface DepChange { name: string; file: string; ts: number; commit: string; task?: { id: string; title: string } | null }
// per task (30 days): d districts written, u wrote code untested within the task, r files reworked by another task, f files
export type TaskFlags = Record<string, { d: number; u: number; r: number; f: number }>;
export interface FileHist { p: string; lines: number; weeks: { week: number; lines: number; commits: number; writes: number }[] }
export interface Weekly { week: Pick<WeekStats, 'perLanded' | 'landed' | 'writing' | 'rework' | 'waitMedian'>; prev: Weekly['week'] }
export interface CommitD { h: string; ts: number; s: string; files: string[]; committers: string[]; tasks: { id: string; s: string; ts: number; title: string | null; prompt: string; files: number }[] }
export interface Tie { a: [number, number]; b: [number, number]; an: string; bn: string; why: string; born: number }
export interface Digest {
  from: number; to: number; sessions: string[]; cost: number; outTokens: number; summary: string | null; summarizing?: boolean;
  tasks: { id: string; s: string; ts: number; title: string | null; prompt: string; w: number }[];
  modules: { i: number; name: string; n: number }[]; shared: { i: number; p: string; sessions: string[] }[];
  commits: { h: string; ts: number; s: string; n: number }[]; ties: Tie[]; tiesWeek: Tie[];
}
// An optimization run on a block (key m:<module key>) or district (d:<id>), server/optimize.mjs
export interface OptItem { id: string; title: string; gain: string; impact: 'high' | 'medium' | 'low'; risk: 'high' | 'medium' | 'low'; files: string[]; why: string; change: string }
export interface OptJob {
  id: string; key: string; label: string; kind: string; model: string | null; state: 'surveying' | 'planned' | 'applying' | 'applied' | 'undone' | 'error';
  started: number; applyStarted?: number; ended?: number; files: number; read: number; cost: number; error?: string;
  plan: { summary: string; items: OptItem[] } | null; picked?: string[];
  result?: { done: { id: string; note: string }[]; skipped: { id: string; why: string }[]; note: string | null } | null;
  changed?: string[]; created?: string[]; kept?: string[]; undo: boolean;
}
// The domain map (server/domain.mjs): what the project is about, tied to the code and the real world
export type EStatus = 'solid' | 'shaky' | 'partial' | 'missing' | 'unknown';
export interface DEntity {
  id: string; name: string; group: string; what: string; real: string; world: string[]; states: string[]; facts: string[];
  code: { p: string; does: 'defines' | 'stores' | 'changes' | 'shows' | 'uses'; note: string }[]; status: EStatus; statusWhy: string;
}
// start, end, step files and risks are missing on maps built before they were asked for
export interface DFlow {
  id: string; name: string; why: string; start?: { world: string | null; by: string }; end?: { world: string | null; outcome: string };
  steps: { e: string; do: string; files?: string[]; risk?: string }[]; files: string[]; status: 'works' | 'partial' | 'broken' | 'unknown'; note: string;
}
export interface DAssumption {
  id: string; text: string; holds: boolean; was: string; now: string; entities: string[]; files: string[];
  evidence: string; cost: string; fix: string; severity: 'high' | 'medium' | 'low';
}
export interface DomainModel {
  summary: string; groups: { id: string; name: string; what: string }[];
  world: { id: string; name: string; kind: 'person' | 'system' | 'device' | 'place' | 'thing' | 'money'; what: string }[];
  entities: DEntity[]; relations: { a: string; b: string; verb: string; card: string }[]; flows: DFlow[]; assumptions: DAssumption[];
}
export interface DriftFile { p: string; score: number; markers: { line: number; text: string }[]; markerCount: number; pinned: { line: number; text: string }[]; lines: number; rework: number; age: number; twin: boolean; churn: number }
export interface DomainJob { id: string; kind: 'build' | 'update'; auto?: boolean; why?: string | null; head?: string | null; state: 'working' | 'done' | 'error'; started: number; ended?: number; model: string | null; cost: number; error?: string }
export interface BriefResult {
  goal: string; entities: string[]; flows: string[]; newEntities: { name: string; what: string }[]; done: string[]; missing: string[];
  files: { p: string; why: string; act: 'edit' | 'read' | 'new' }[]; respect: { a: string | null; text: string }[];
  drift: { a: string | null; text: string; how: string; why: string }[]; steps: string[]; questions: string[]; prompt: string;
}
export interface Brief { id: string; task: string; state: 'working' | 'done' | 'error'; started: number; ended?: number; model: string | null; cost: number; error?: string; result: BriefResult | null }
export interface DomainState {
  model: DomainModel | null; job: DomainJob | null; briefs: Brief[]; drift: DriftFile[]; llm: string | null; cli?: string;
  meta: { builtAt: number; head: string | null; cost: number; model: string | null; kind: string; changed: string[]; changedCount: number;
    // auto: updates itself on commits that change the domain; git: the map follows commits; behind: commits since the map;
    // waiting: HEAD moved but its diff changes no entity, so the map waits for a commit that does
    auto: boolean; git?: boolean; behind?: number; waiting?: boolean; updateMode?: 'full' | 'patch'; lastCost?: number } | null;
}
// The task board (server/board.mjs): tasks for any project, routed and run by real sessions.
// asks: what a run left for the user (the to-do); permission asks are commands it was not allowed to run.
export type BoardState = 'routing' | 'unrouted' | 'targets' | 'ready' | 'queued' | 'running' | 'needs-you' | 'done' | 'failed' | 'stopped';
export const enc = encodeURIComponent;
export const post = (url: string, body?: unknown) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
// A chat the search found (server/search.mjs): a board task with all its sessions (task), or a session
// of its own (s). hits: from where to where a typed word stands in the text.
export type FoundChat = { task: string | null; s: string | null; pid: string | null; project: string | null; state: BoardState | null; ts: number | null;
  title: string | null; titleHits: [number, number][]; hits: number;
  // why: what the session did that a filter picked it by ("edited web/src/board.ts"); from/next: its thread (lineage.mjs)
  why?: string[]; from?: { task: string | null; sid: string; title: string } | null; next?: number;
  previews: { role: 'user' | 'text'; ts: number | null; s: string | null; text: string; hits: [number, number][] }[] };
// fixed: a word found nowhere -> the one it was taken for. index: how much of the chats is read
// all: how many sessions there are to search (a task with its sessions is one)
// projects: how many were found in each project, the project filter aside
export type SearchResult = { q: string; rows: FoundChat[]; total: number; all?: number; fixed: Record<string, string>; index: { done: number; total: number; ready: boolean };
  projects?: { pid: string | null; name: string | null; n: number }[] };
// what the search shows before anything is typed (server/search.mjs searchStart)
export type SearchStart = { searches: { q: string; f: Record<string, string>; at: number }[]; projects: { pid: string; name: string; at: number | null }[];
  opened: { task: string | null; s: string | null; pid: string | null; project: string | null; title: string | null; state: BoardState | null; ts: number }[] };
export const get = <T>(url: string): Promise<T> => twice(async () => {
  const r = await fetch(url);
  if (!r.ok) throw Object.assign(new Error(`${r.status} ${url}`), { status: r.status, body: await r.json().catch(() => null) });
  return r.json();
});
// One session as a conversation (server/conversation.mjs)
// a picture a call read or took: its place among the result's images, type and size; the bytes come from api.convImage
export type ConvImage = { n: number; type: string; w: number; h: number };
export type ConvMsg =
  | { k: 'user'; ts: number | null; text: string; queued?: boolean }
  | { k: 'text'; ts: number | null; text: string; mid?: boolean; summed?: boolean }
  | { k: 'note'; ts: number | null; text: string }
  // a fresh session started from another one's page: the brief it got, folded, and the prompt
  | { k: 'handoff'; ts: number | null; from: string | null; title: string; brief: string; text: string }
  | { k: 'think'; ts: number | null; text: string; ms: number | null }
  | { k: 'tool'; ts: number | null; id: string | null; tool: string;
      end?: 'failed' | 'declined' | 'blocked' | 'stopped'; add?: number; del?: number; created?: boolean; rows?: number; name: string; title: string;
      imgs?: ConvImage[]; input: string; lang?: 'diff' | 'code' | 'shell'; out: string | null; err: boolean };
// the session a fresh one went on from, or one that went on from this: a board task when it has one
export type Kin = { task: string | null; sid: string | null; title: string };
export type Conversation = {
  from?: Kin | null; next?: Kin[]; stop?: boolean; // stop: it runs from here, so it can be stopped here
  session: { id: string; pid: string; project: string | null; title: string | null; cwd: string | null; branch: string | null; model: string | null;
    entrypoint: string | null; first: number | null; last: number | null; source: 'transcript' | 'index';
    // a board task's session in an untracked project: read from its file, in no other list
    unindexed?: boolean };
  total: number; messages: ConvMsg[]; ver: string; state: string | null;
  docs?: { path: string; title: string }[]; // once it rests: what it wrote to be read (server/docview.mjs)
  opened?: string[]; // and the web pages its commands opened on the PC (server/termopen.mjs)
};
export const core = {
  // a picture in the result of call ref (server/convimage.mjs)
  convImage: (sid: string, ref: string, n: number) => `/api/session/${enc(sid)}/image?ref=${enc(ref)}&n=${n}`,
  conversation: (sid: string, limit = 400, ver = '') => get<Conversation | { same: true }>(`/api/session/${enc(sid)}/conversation?limit=${limit}${ver ? '&ver=' + enc(ver) : ''}`),
  projects: (all = false, lite = false) => get<{ projects: Project[]; sessions: OpenSession[]; summarizer: { enabled: boolean; running: boolean; total: number; done: number }; plan?: PlanUsage | null }>(`/api/projects${all ? '?all=1' : lite ? '?lite=1' : ''}`),
  // one project's card (phone project page)
  project: (id: string) => get<{ project: Project }>(`/api/projects/${enc(id)}`),
  version: async () => { const r = await fetch('/api/version', { cache: 'no-store', signal: AbortSignal.timeout(15e3) }); if (!r.ok) throw new Error(String(r.status)); return await r.json() as { sha: string | null; started: number; ui?: string | null }; },
  pulse: () => get<PulseT>('/api/pulse'),
  plan: () => get<PlanUsage>('/api/plan'),
  prefs: () => get<Record<string, unknown>>('/api/prefs'),
  setPrefs: async (p: Record<string, unknown>) => { const r = await post('/api/prefs', p); if (!r.ok) throw new Error(String(r.status)); return r.json(); },
  pulseDetail: (k: string) => get<PulseDetail>(`/api/pulse/${enc(k)}`),
  stopProcs: async (pids: number[]) => { const r = await post('/api/procs/stop', { pids }); if (!r.ok) throw new Error(String(r.status)); return r.json() as Promise<StopResult>; },
  // every message of every chat
  // filters: as searchquery.ts paramsOf() writes them
  search: (q: string, limit = 30, filters = '') => get<SearchResult>(`/api/search?q=${enc(q)}&limit=${limit}${filters ? '&' + filters : ''}`),
  searchStart: () => get<SearchStart>('/api/search/start'),
  rememberSearch: (q: string, f: Record<string, string>) => post('/api/search/recent', { q, f }).catch(() => null),
  forgetSearches: () => post('/api/search/recent', { clear: true }),
  rememberOpened: (o: { task: string } | { s: string }) => post('/api/search/opened', o).catch(() => null),
  track: (id: string) => post(`/api/projects/${enc(id)}/track`),
  untrack: (id: string) => post(`/api/projects/${enc(id)}/untrack`),
  rename: (id: string, name: string) => post(`/api/projects/${enc(id)}/name`, { name }),
  trends: (days: number) => get<Trends>(`/api/trends?days=${days}`),
  coach: (days: number, pid?: string | null) => get<Coach>(`/api/coach?days=${days}${pid ? '&pid=' + enc(pid) : ''}`),
  coachSession: (sid: string) => get<CoachSession>(`/api/coach/session/${enc(sid)}`),
  alerts: (pid?: string) => get<{ alerts: Alert[] }>(`/api/alerts${pid ? '?pid=' + enc(pid) : ''}`),
  // the open alerts that ask for action, newest 30, and how many there are (phone)
  urgentAlerts: (pid: string) => get<{ alerts: Alert[]; total: number }>(`/api/alerts?pid=${enc(pid)}&urgent=1`),
  dismiss: (ids: number[] | null, pid?: string) => post('/api/alerts/dismiss', { ids, pid: pid ?? null }),
  changes: (id: string) => get<Changes>(`/api/projects/${enc(id)}/changes`),
  health: (id: string) => get<Health>(`/api/projects/${enc(id)}/health`),
  cosmetic: (id: string, key: string, on: boolean) => post(`/api/projects/${enc(id)}/cosmetics`, { key, on }),
  review: (id: string) => get<Review>(`/api/projects/${enc(id)}/review`),
  insights: (id: string) => get<Insights>(`/api/projects/${enc(id)}/insights`),
  taskFlags: (id: string) => get<TaskFlags>(`/api/projects/${enc(id)}/taskflags`),
  weekly: (id: string) => get<Weekly>(`/api/projects/${enc(id)}/week`),
  history: (id: string, o: HistQuery = {}) => get<History>(`/api/projects/${enc(id)}/history?${histQs(o)}`),
  historyFile: async (id: string, o: HistQuery, format: 'md' | 'csv') => {
    const r = await fetch(`/api/projects/${enc(id)}/history?${histQs({ ...o, before: undefined })}&format=${format}`);
    if (!r.ok) throw new Error(String(r.status));
    return { blob: await r.blob(), name: /filename="([^"]+)"/.exec(r.headers.get('content-disposition') || '')?.[1] || 'prompts.' + format };
  },
  fileHist: (id: string, p: string) => get<FileHist>(`/api/projects/${enc(id)}/filehist?p=${enc(p)}`),
  commit: (id: string, h: string) => get<CommitD>(`/api/projects/${enc(id)}/commit/${enc(h)}`),
  digest: (id: string, from: number, to: number, summarize = false) => get<Digest>(`/api/projects/${enc(id)}/digest?from=${from}&to=${to}${summarize ? '&summarize=1' : ''}`),
  older: (id: string, before: number) => get<OlderEvents>(`/api/projects/${enc(id)}/timeline?before=${before}`),
  city: (id: string, fresh = false) => get<City>(`/api/projects/${enc(id)}/city${fresh ? '?fresh=1' : ''}`),
  timeline: (id: string, since = 0) => get<Timeline>(`/api/projects/${enc(id)}/timeline${since ? '?since=' + since : ''}`),
  live: (id: string) => get<{ sessions: LiveSession[] }>(`/api/projects/${enc(id)}/live`),
  task: (id: string, task: string) => get<TaskT & { tokens: { in: number; out: number }; events: { ts: number; kind: string; tool: string; path: string | null; target: string | null; detail: string | null; agent_id: string | null; inferred: number }[] }>(`/api/projects/${enc(id)}/task/${enc(task)}`),
  optimize: (id: string, key: string) => get<{ model: string | null; job: OptJob | null; prompt?: string }>(`/api/projects/${enc(id)}/optimize?key=${enc(key)}`),
  optimizeStep: async (id: string, step: 'survey' | 'apply' | 'solve' | 'stop' | 'undo', key: string, extra: { items?: string[]; force?: boolean } = {}) => {
    const r = await post(`/api/projects/${enc(id)}/optimize/${step}`, { key, ...extra });
    return { status: r.status, ...(await r.json()) } as { status: number; job?: OptJob; error?: string; busy?: { id: string; title: string | null }[]; restored?: string[]; kept?: string[] };
  },
  domain: (id: string) => get<DomainState>(`/api/projects/${enc(id)}/domain`),
  domainStep: async (id: string, step: 'build' | 'update' | 'stop' | 'auto', body: { on?: boolean } = {}) => {
    const r = await post(`/api/projects/${enc(id)}/domain/${step}`, body);
    return { status: r.status, ...(await r.json()) } as { status: number; job?: DomainJob; error?: string };
  },
  brief: async (id: string, task: string) => {
    const r = await post(`/api/projects/${enc(id)}/brief`, { task });
    return { status: r.status, ...(await r.json()) } as { status: number; brief?: Brief; error?: string };
  },
  dropBrief: (id: string, bid: string) => post(`/api/projects/${enc(id)}/brief/drop`, { id: bid }),
  file: (id: string, p: string) => get<{ path: string; tasks: { id: string; s: string; ts: number; kinds: string; title: string | null; prompt: string }[] }>(`/api/projects/${enc(id)}/file?p=${enc(p)}`),
};
type Handler = (msg: any) => void;
export class Live {
  private ws: WebSocket | null = null;
  private handlers: Handler[] = [];
  private pid: string | null = null;
  private quiet = false;
  private retry = 500;
  // a socket can be dead and say it is open (line.ts): no answer, and a new one takes its place, with
  // everything that waited on the old line asked again
  private pulse = new Pulse(() => this.send({ type: 'ping' }), () => { cut(Date.now()); this.renew(); });
  constructor() {
    this.connect();
    // a phone suspends the page in the background and its connections usually die with it; Chrome on
    // an iPhone often doesn't say so when its tabs are switched, wake.ts tells it all the same
    onWake(ms => this.woke(ms));
    addEventListener('online', () => this.woke(60e3)); // another network: the old connections are gone
    setInterval(() => { if (document.visibilityState === 'visible' && this.ws?.readyState === 1) this.pulse.ask(); }, BEAT);
  }
  // back on screen after `ms`
  private woke(ms: number) {
    // reconnect at once instead of waiting out the backoff
    if (this.ws && this.ws.readyState > 1) this.renew();
    else if (this.ws?.readyState === 1) this.pulse.ask(GRACE);
    if (ms < 3000) return;
    const at = Date.now();
    setTimeout(() => cut(at), GRACE);
    if (ms >= 30e3) setTimeout(() => cut(at, true), WRITE_GRACE);
  }
  private renew() { this.retry = 500; clearTimeout(this.again); this.connect(); }
  send(o: unknown) { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(o)); }
  private again = 0;
  private connect() {
    const old = this.ws;
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    this.ws = ws;
    this.pulse.stop();
    if (old && old.readyState <= 1) old.close(); // its handlers see that it is not the one any more
    // an attempt made while there was no network can hang as well
    const slow = setTimeout(() => { if (this.ws === ws && ws.readyState === 0) this.connect(); }, 20e3);
    ws.onopen = () => { clearTimeout(slow); if (this.ws !== ws) return; this.retry = 500; this.subscribe(this.pid, this.quiet); this.send({ type: 'ping' }); this.handlers.forEach(h => h({ type: 'connected' })); };
    ws.onmessage = e => { if (this.ws !== ws) return; const m = JSON.parse(e.data); this.pulse.heard(m.type === 'pong'); if (m.type !== 'pong') this.handlers.forEach(h => h(m)); };
    ws.onclose = () => { clearTimeout(slow); if (this.ws !== ws) return; this.pulse.stop(); this.handlers.forEach(h => h({ type: 'disconnected' })); this.again = window.setTimeout(() => this.connect(), this.retry = Math.min(this.retry * 2, 8000)); };
  }
  // quiet: a page without a map, which needs no map events (server/index.mjs QUIET_OK)
  subscribe(pid: string | null, quiet = false) { this.pid = pid; this.quiet = quiet; this.send({ type: 'subscribe', pid, quiet }); }
  on(h: Handler) { this.handlers.push(h); return () => { this.handlers = this.handlers.filter(x => x !== h); }; }
}
export const live = new Live();
