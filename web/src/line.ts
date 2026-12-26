// The line to the PC. A phone that slept, or went from Wi-Fi to mobile, keeps connections that are
// dead without saying so: a request on one never ends, and the live socket still calls itself open.
// Whatever waited for them waited for good (a conversation that never moved again, "Sending…", a tap
// that opened nothing), and only a reload of the page got out of it. So:
// - guardFetch(): every request ends. It has a limit, and when the line is found dead (cut()) those
//   that were on it end at once; the pages ask again by themselves, on a new connection.
// - Pulse: asks over the live socket whether anyone is there (server/index.mjs answers), when the
//   page comes back on screen and every now and then. No answer: the line is dead.
// No DOM at import: tested in test/line.test.mjs.

export const LIMIT = 140e3;     // longest wait for a change, or a model's words; the relay itself gives up at 130 s
export const READ_LIMIT = 45e3; // for anything else that is only read: the server answers in 10 s at its slowest
export const BODY_LIMIT = 180e3; // and then for the rest of it
export const GRACE = 4e3;       // back on screen: how long an answer already on its way may take
export const WRITE_GRACE = 20e3; // a change is given longer: it may well have gone through
export const LOST = 'the connection was lost. Check if it went through before you try again';
export const READ_LOST = 'the connection was lost'; // nothing was changed, so there is nothing to check

const SLOW = /\/api\/suggest\/|\/history\?/;
type Open = { at: number; write: boolean; answered?: boolean; end: () => void };
const open = new Set<Open>();

// a change is on its way: a reload now would cut it (fresh.ts). Answered is enough: nobody reads the
// body of some, and those stay in `open` for minutes
export const writing = () => [...open].some(o => o.write && !o.answered);

// ends what was asked before `before` and has no answer yet
export function cut(before: number, writes = false) {
  for (const o of [...open]) if (o.at <= before && o.write === writes) o.end();
}

export function guardFetch(orig: typeof fetch, limit?: number, bodyLimit = BODY_LIMIT): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const ctl = new AbortController(), theirs = init?.signal;
    const write = !/^(GET|HEAD)$/i.test(init?.method ?? (input instanceof Request ? input.method : 'GET'));
    const o: Open = { at: Date.now(), write, end: () => { open.delete(o); clearTimeout(t); ctl.abort(new Error(write ? LOST : READ_LOST)); } };
    let t = setTimeout(o.end, limit ?? (write || SLOW.test(input instanceof Request ? input.url : String(input)) ? LIMIT : READ_LIMIT));
    if (theirs?.aborted) ctl.abort(theirs.reason);
    theirs?.addEventListener('abort', () => ctl.abort(theirs.reason), { once: true });
    open.add(o);
    const over = () => { clearTimeout(t); open.delete(o); };
    try {
      const r = await orig(input, { ...init, signal: ctl.signal });
      o.answered = true;
      // the rest can get stuck too: the request is over once its body was read
      clearTimeout(t); t = setTimeout(o.end, bodyLimit);
      for (const k of ['json', 'text', 'blob', 'arrayBuffer'] as const) {
        const read = r[k].bind(r) as () => Promise<any>;
        (r as any)[k] = () => read().finally(over);
      }
      if (!r.body) over();
      return r;
    } catch (e) { over(); throw e; }
  }) as typeof fetch;
}

// Something read is asked once more when the line died under it: the next request goes over a new one.
// Only for reads: a change may have gone through.
export const twice = <T>(ask: () => Promise<T>): Promise<T> => ask().catch(e => { if (e?.message !== READ_LOST) throw e; return ask(); });

// For what a page asks once and can't do without: after a failure it is asked again by itself, sooner
// at first, until it came (ok) or the page is gone (stop).
export class Again {
  private t: ReturnType<typeof setTimeout> | undefined;
  private n = 0;
  constructor(private ask: () => void, private first = 3e3, private most = 30e3) {}
  get waiting() { return this.t !== undefined; }
  failed() { clearTimeout(this.t); this.t = setTimeout(() => this.now(), Math.min(this.most, this.first * 2 ** this.n++)); }
  now() { clearTimeout(this.t); this.t = undefined; this.ask(); }
  ok() { this.stop(); this.n = 0; }
  stop() { clearTimeout(this.t); this.t = undefined; }
}

export const BEAT = 25e3;   // how often it asks
export const ANSWER = 15e3; // how long it waits: a server that has just started can take 10 s
// `say` sends the question; `dead` is called once when no answer came. A server from before this
// never answers: until one has, silence means nothing.
export class Pulse {
  private able = false;
  private t: ReturnType<typeof setTimeout> | undefined;
  constructor(private say: () => void, private dead: () => void) {}
  // anything that came over the socket is an answer
  heard(pong = false) { if (pong) this.able = true; clearTimeout(this.t); this.t = undefined; }
  ask(wait = ANSWER) {
    if (this.t) {
      if (wait >= ANSWER) return; // one question at a time, unless this one is in a hurry
      clearTimeout(this.t);
    }
    this.say();
    this.t = setTimeout(() => { this.t = undefined; if (this.able) this.dead(); }, wait);
  }
  stop() { clearTimeout(this.t); this.t = undefined; }
}

// A page's code that can't be had: a new version of the app took the place of the one on screen (its
// files have other names now), or the line died under it. The browser gives the same failure again at
// every tap, so the page is loaded anew, at the address that was asked for. Not twice in a row: when
// that did not help, it is something else. `there` says whether the server answers at all: without it a
// reload would put the browser's own error page in place of the app.
const KEY = 'vz-fresh';
export function loadedOr<T>(p: Promise<T>, reload: () => void, o: { there?: () => Promise<unknown>; wait?: number; store?: Pick<Storage, 'getItem' | 'setItem'>; now?: () => number } = {}): Promise<T> {
  const { wait = 20e3, store = sessionStorage, now = Date.now } = o;
  let t: ReturnType<typeof setTimeout>;
  return Promise.race([p, new Promise<never>((_, no) => { t = setTimeout(() => no(new Error('its code did not come')), wait); })]).catch(async e => {
    if (o.there) try { await o.there(); } catch { throw e; }
    let last = 0;
    try { last = +(store.getItem(KEY) || 0); store.setItem(KEY, String(now())); } catch { /* blocked: it can't count, so it does not reload */ last = now(); }
    if (now() - last > 60e3) reload();
    throw e;
  }).finally(() => clearTimeout(t));
}
