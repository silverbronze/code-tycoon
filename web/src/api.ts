export interface Project {
  id: string; root: string; name: string; tracked: number; sessions: number; prompts: number;
  first_ts: number | null; last_ts: number | null; bytes: number; indexed_bytes: number;
  open: number; needs: number; indexing: { done: number; total: number } | null;
}
export interface District { id: string; name: string; hue: number; x: number; z: number; w: number; h: number }
export interface Module {
  id: string; district: number; x: number; z: number; w: number; h: number; cols: number; rows: number;
  warehouse: boolean; label: string; files: number; onDisk: string | null; desc: string | null; title: string | null;
}
export interface FileB {
  p: string; m: number; lot: number; x: number; z: number; kind: string; size: number;
  born: number | null; churn: number; w: number; r: number; last: number | null;
}
export interface External { id: string; label: string; type: 'host' | 'service' | 'local'; n: number; x: number; z: number; first?: number; last?: number }
export interface City {
  project: { id: string; name: string; root: string; isGit: boolean; depth: number; w: number; h: number };
  districts: District[]; modules: Module[]; files: FileB[]; externals: External[];
  modEdges: [number, number, number][]; fileEdges: [number, number][];
  commits: { h: string; ts: number; s: string; n: number }[];
}
export interface SessionT { id: string; title: string; first: number; last: number; prompts: number; branch: string | null; entry: string | null; model: string | null }
export interface AgentT { id: string; s: number; desc: string | null; type: string | null; first: number; last: number }
export interface TaskT { id: string; s: string; ts: number; end: number; title: string | null; prompt: string; n: number[] }
export interface Timeline {
  kinds: string[]; sessions: SessionT[]; agents: AgentT[]; tasks: TaskT[];
  events: { ts: number[]; s: number[]; a: number[]; k: number[]; tt: number[]; ti: number[]; task: number[] };
}
export interface LiveSession {
  id: string; pid: string; title: string | null; state: 'working' | 'needs-you' | 'waiting' | 'idle' | 'ended';
  since: number; lastSeen: number; prompt: string | null; hooks: boolean;
  action: { kind: string; tool: string; path: string | null; target: string | null; detail: string | null; agentId: string | null } | null;
  needs: { type: string; msg: string } | null; agents: { id: string; type?: string | null; ts: number }[];
}
export interface LiveEvent { ts: number; s: string; a: string | null; k: number; tt: number; ti: number; task: string | null; tuid: string | null; d: string | null; tool: string | null; via: string }
export interface Alert { kind: 'collision' | 'overlap' | 'needs-you'; pid: string; sessions: string[]; text: string; ts: number; path?: string; module?: string }

const enc = encodeURIComponent;
async function get<T>(url: string): Promise<T> {
  const r = await fetch(url);
  if (!r.ok) throw Object.assign(new Error(`${r.status} ${url}`), { status: r.status, body: await r.json().catch(() => null) });
  return r.json();
}
export const api = {
  projects: (all = false) => get<{ projects: Project[]; summarizer: { enabled: boolean; running: boolean; total: number; done: number } }>(`/api/projects${all ? '?all=1' : ''}`),
  track: (id: string) => fetch(`/api/projects/${enc(id)}/track`, { method: 'POST' }),
  city: (id: string, fresh = false) => get<City>(`/api/projects/${enc(id)}/city${fresh ? '?fresh=1' : ''}`),
  timeline: (id: string) => get<Timeline>(`/api/projects/${enc(id)}/timeline`),
  live: (id: string) => get<{ sessions: LiveSession[] }>(`/api/projects/${enc(id)}/live`),
  task: (id: string, task: string) => get<TaskT & { events: { ts: number; kind: string; tool: string; path: string | null; target: string | null; detail: string | null; agent_id: string | null; inferred: number }[] }>(`/api/projects/${enc(id)}/task/${enc(task)}`),
  file: (id: string, p: string) => get<{ path: string; tasks: { id: string; s: string; ts: number; kinds: string; title: string | null; prompt: string }[] }>(`/api/projects/${enc(id)}/file?p=${enc(p)}`),
};

type Handler = (msg: any) => void;
export class Live {
  private ws: WebSocket | null = null;
  private handlers: Handler[] = [];
  private pid: string | null = null;
  private retry = 500;
  constructor() { this.connect(); }
  private connect() {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => { this.retry = 500; this.subscribe(this.pid); this.handlers.forEach(h => h({ type: 'connected' })); };
    ws.onmessage = e => { const m = JSON.parse(e.data); this.handlers.forEach(h => h(m)); };
    ws.onclose = () => { this.handlers.forEach(h => h({ type: 'disconnected' })); setTimeout(() => this.connect(), this.retry = Math.min(this.retry * 2, 8000)); };
  }
  subscribe(pid: string | null) { this.pid = pid; if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ type: 'subscribe', pid })); }
  on(h: Handler) { this.handlers.push(h); return () => { this.handlers = this.handlers.filter(x => x !== h); }; }
}
export const live = new Live();
