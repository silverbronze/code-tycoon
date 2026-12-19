// Where the next prompt goes, on a session's page and a task's alike: on in the same session
// (Continue), into a new one that gets a brief of this one (Fresh), or whichever Code Tycoon picks
// (Auto, and it says why before you send). server/handoff.mjs decides and runs it.
// One button in the row of the message box, with the menu the permissions have; the pick is kept
// per browser, for both pages.
import { api, type NextMode, type NextPreview } from './api';
import { menuButton } from './permswitch';
import { NEXT_ICON } from './pickicons';

const KEY = 'vz-next-mode';
export const NEXT: [NextMode, string, string][] = [
  ['auto', 'Auto', 'Code Tycoon picks: the same session when your prompt needs this conversation, a fresh one otherwise'],
  ['continue', 'Continue', 'One more turn of this same session: keeps every detail, re-reads the whole context'],
  ['fresh', 'Fresh + brief', 'A new session, listed under this one. It gets a brief of this one and can search it: small, sharp context'],
];
const name = (m: NextMode) => NEXT.find(x => x[0] === m)![1];
const saved = (): NextMode => { try { const m = localStorage.getItem(KEY); return NEXT.find(x => x[0] === m)?.[0] || 'auto'; } catch { return 'auto'; } };

// what a send would do: the pick, or what Auto made of the words. null: not known yet
export const resolved = (mode: NextMode, pv: Pick<NextPreview, 'mode' | 'canFresh' | 'canResume'> | null): 'continue' | 'fresh' | null =>
  pv && pv.canFresh === false ? 'continue' : mode === 'auto' ? pv?.mode ?? null : mode === 'continue' && pv && !pv.canResume ? null : mode;

// the line under the box. busy: the session works, or waits for an answer
export function nextLine(mode: NextMode, pv: NextPreview | null, busy: boolean, words: boolean): { text: string; stop: boolean } {
  const to = resolved(mode, pv);
  if (pv && pv.canFresh === false) return { text: '', stop: busy };
  if (mode === 'continue' && pv && !pv.canResume) return { text: 'This session can’t be resumed from here: send it as Fresh + brief', stop: true };
  if (busy && to !== 'fresh') return { text: mode === 'fresh' ? '' : 'It works right now: wait for it, or send this as Fresh + brief', stop: true };
  if (mode === 'auto') return { text: pv ? `Auto → ${name(pv.mode)}: ${pv.why}${pv.sure || !words ? '' : ' (a quick look at your prompt decides)'}` : '', stop: false };
  if (mode === 'fresh') return { text: 'Goes to a new session with a brief of this one', stop: false };
  return { text: 'Goes on in this session' + (pv?.ctx ? `, with ${Math.round(pv.ctx / 1000)}k tokens of context` : ''), stop: false };
}

export class NextPick {
  mode = saved();
  pv: NextPreview | null = null;
  // the words `pv` was made for
  private of = '';
  private seq = 0;
  private soon = 0;
  private warmSoon = 0;
  private warmed = '';
  // sid: the session as it is now; words: what stands in the box; changed: something to redraw
  constructor(private sid: () => string | null, private words: () => string, private changed: () => void, private loaded: (p: NextPreview) => void = () => {}) {}

  get to() { return resolved(this.mode, this.pv); }
  // Auto has settled on these very words (else the server decides when they are sent)
  get sure() { return this.mode !== 'auto' || !!this.pv?.sure && this.of === this.words(); }
  line(busy: boolean) { return nextLine(this.mode, this.pv, busy, !!this.words().trim()); }
  button(disabled = false) {
    const b = menuButton(NEXT.map(([m, l, t]) => [m, l, t, m === 'continue' && !!this.pv && !this.pv.canResume]), this.mode,
      { label: 'Where it goes', disabled, icon: m => NEXT_ICON[m] || '', pick: m => { this.mode = m as NextMode; try { localStorage.setItem(KEY, m); } catch {} this.changed(); this.load(); } });
    b.dataset.key = 'next-mode'; b.classList.add('next-sw');
    return b;
  }

  typed() {
    this.stop();
    this.soon = window.setTimeout(() => this.load(), 500);
    // fresh looks likely: have the brief written while the user is still typing
    if (this.mode !== 'continue' && this.words().trim().length >= 12) this.warmSoon = window.setTimeout(() => {
      const sid = this.sid();
      if (sid && this.warmed !== sid) { this.warmed = sid; this.load(true); }
    }, 1500);
  }
  async load(warm = false) {
    const n = ++this.seq, sid = this.sid(), words = this.words();
    if (!sid) return;
    try {
      const p = await api.nextPreview(sid, words, warm);
      if (n !== this.seq || sid !== this.sid()) return;
      this.pv = p.error ? null : p; this.of = words;
      if (this.pv) this.loaded(this.pv);
      this.changed();
    } catch { /* a session that is not indexed yet: no hint */ }
  }
  private stop() { clearTimeout(this.soon); clearTimeout(this.warmSoon); }
  dispose() { this.stop(); this.seq++; }
}
