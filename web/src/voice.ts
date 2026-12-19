// Voice control on every page: press the mic (or Alt+V), speak in English, Russian or Hebrew,
// and stop talking. The server turns the recording into text (Deepgram) and the text into
// actions: task board changes it makes itself, page changes (open a project, switch the map,
// follow a session) it hands back to be done here. A mic docked beside a prompt box only types:
// the words go into that box (?dictate=1), nothing is run. Where its panel stands: voiceplace.ts.
import { h } from './util';
import './voice.css';
import { SETTINGS_EVENT } from './settings';
import { permDefault } from './permswitch';
import { rememberedChoice } from './modelpick';
import { cityHash } from './routes';
import { panelAt } from './voiceplace';
import { PROMPT, isPromptBox, insertText, type PromptBox } from './promptbox';

type Lang = 'auto' | 'en' | 'ru' | 'he';
type UiAction = { do: 'overview' } | { do: 'open' | 'follow'; pid: string; sid: string | null; layer: string | null } | { do: 'layer'; layer: string };
interface Reply { text: string; lang: string | null; say: string | null; ui: UiAction[]; did: { do: string; task: string; text?: string }[]; errors: string[]; error?: string }

const LANG_KEY = 'vz-voice-lang', SPEAK_KEY = 'vz-voice-speak';
const LANG_LABEL: Record<Lang, string> = { auto: 'Auto', en: 'EN', ru: 'RU', he: 'HE' };
const SPEECH: Record<string, string> = { en: 'en-US', ru: 'ru-RU', he: 'he-IL' };
const lsGet = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch {} };
const MIC = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5"/></svg>';

// silence detection: stop after this long quiet once speech was heard, or if nothing is said at all
const QUIET_MS = 1500, NOTHING_MS = 7000, MAX_MS = 30e3;

export class Voice {
  el: HTMLElement;
  private btn: HTMLButtonElement;
  private lang: HTMLSelectElement;
  private panel: HTMLElement;
  private state: 'idle' | 'listening' | 'thinking' = 'idle';
  private rec: MediaRecorder | null = null;
  private stopAll: (() => void) | null = null;
  private hideTimer = 0;
  private target: PromptBox | null = null; // the prompt box a dictation types into

  constructor(private view: () => any) {
    this.btn = h('button', { class: 'vc-btn', title: 'Speak a command (Alt+V)', 'aria-label': 'Voice command', onclick: () => this.toggle() });
    this.btn.innerHTML = MIC;
    this.lang = h('select', { class: 'vc-lang', title: 'The language you speak. Auto detects it.', 'aria-label': 'Voice language', onchange: () => lsSet(LANG_KEY, this.lang.value) },
      ...(Object.keys(LANG_LABEL) as Lang[]).map(l => h('option', { value: l }, LANG_LABEL[l])));
    this.lang.value = (lsGet(LANG_KEY) as Lang) || 'auto';
    window.addEventListener(SETTINGS_EVENT, () => { this.lang.value = (lsGet(LANG_KEY) as Lang) || 'auto'; }); // changed in Settings
    this.panel = h('div', { class: 'vc-panel' });
    this.el = h('div', { class: 'vc' }, h('div', { class: 'vc-bar' }, this.lang, this.btn));
    // the replies live on <body>: docked in a header, they would sit under the map's own layers
    document.body.append(this.el, this.panel);
    // a page can offer a spot for the mic (the project header has one); else it floats bottom-right.
    // The project page builds its header after its data loads, so look again for a few seconds.
    const dock = () => {
      const slot = document.querySelector('.vc-slot');
      const want = slot || document.body;
      if (this.el.parentElement !== want) { want.appendChild(this.el); this.el.classList.toggle('docked', !!slot); }
    };
    setInterval(dock, 1000);
    window.addEventListener('hashchange', () => setTimeout(dock, 50));
    window.addEventListener('vz-view', dock); // main.ts built a page: its header may have a slot
    dock();
    window.addEventListener('keydown', e => {
      // by physical key, so it works on Russian and Hebrew layouts too
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyV') { e.preventDefault(); this.toggle(); }
      else if (e.key === 'Escape' && this.state === 'listening') this.cancel();
    });
  }

  private toggle() {
    if (this.state === 'listening') this.rec?.stop();
    else if (this.state === 'idle') this.listen();
  }
  private cancel() { this.stopAll?.(); this.set('idle'); this.show([h('div', { class: 'vc-dim' }, 'Cancelled')], 1500); }

  private set(s: typeof this.state) {
    this.state = s;
    this.el.classList.toggle('listening', s === 'listening');
    this.el.classList.toggle('thinking', s === 'thinking');
    this.btn.title = s === 'listening' ? 'Stop and send (Alt+V)' : 'Speak a command (Alt+V)';
  }

  private show(children: (Node | null)[], ms = 0) {
    clearTimeout(this.hideTimer);
    this.panel.replaceChildren(...children.filter(Boolean) as Node[]);
    // under the mic when it is docked up top, above it when it floats at the bottom
    // from the mic's side of what shows of the page (a phone's mic is bottom left, its keyboard may be up)
    // in a prompt box it stands over the whole box, so it never covers the box's own buttons
    const vv = window.visualViewport, m = this.el.getBoundingClientRect(), a = this.boxNear()?.area.getBoundingClientRect() ?? m;
    const r = { left: m.left, right: m.right, top: a.top, bottom: a.bottom };
    const view = vv ? { left: vv.offsetLeft, top: vv.offsetTop, width: vv.width, height: vv.height } : { left: 0, top: 0, width: innerWidth, height: innerHeight };
    const p = panelAt(r, view, innerHeight, innerWidth), px = (n: number | null) => n == null ? '' : n + 'px';
    Object.assign(this.panel.style, { left: px(p.left), right: px(p.right), top: px(p.top), bottom: px(p.bottom), maxWidth: px(p.maxWidth), maxHeight: px(p.maxHeight) });
    this.panel.style.setProperty('--from', p.up ? '12px' : '-12px'); // out of the mic (styles.css)
    this.panel.classList.add('open');
    if (ms) this.hideTimer = window.setTimeout(() => this.panel.classList.remove('open'), ms);
  }

  // a mic docked beside a prompt box types into it; anywhere else it takes commands
  private boxNear(): { box: PromptBox; area: HTMLElement } | null {
    if (!this.el.classList.contains('docked')) return null;
    for (let n = this.el.parentElement, i = 0; n && i < 6; n = n.parentElement, i++) {
      const box = n.querySelector(PROMPT);
      if (isPromptBox(box)) return { box, area: n };
    }
    return null;
  }

  private async listen() {
    this.target = this.boxNear()?.box ?? null;
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
    catch (e) { this.show([h('div', { class: 'vc-err' }, 'No microphone: ' + (e as Error).message)], 6000); return; }
    const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'].find(t => MediaRecorder.isTypeSupported(t)) || '';
    const rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    const chunks: Blob[] = [];
    let cancelled = false;
    // level meter for silence detection and the ring on the button
    const ac = new AudioContext(), an = ac.createAnalyser();
    an.fftSize = 1024;
    ac.createMediaStreamSource(stream).connect(an);
    const buf = new Float32Array(an.fftSize);
    const t0 = performance.now();
    let spoke = false, lastLoud = t0, raf = 0;
    const tick = () => {
      an.getFloatTimeDomainData(buf);
      let s = 0; for (const v of buf) s += v * v;
      const rms = Math.sqrt(s / buf.length), now = performance.now();
      this.el.style.setProperty('--lvl', String(Math.min(1, rms * 12)));
      if (rms > 0.02) { spoke = true; lastLoud = now; }
      if ((spoke && now - lastLoud > QUIET_MS) || (!spoke && now - t0 > NOTHING_MS) || now - t0 > MAX_MS) { if (rec.state === 'recording') rec.stop(); return; }
      raf = requestAnimationFrame(tick);
    };
    const release = () => { cancelAnimationFrame(raf); stream.getTracks().forEach(t => t.stop()); ac.close().catch(() => {}); this.el.style.removeProperty('--lvl'); };
    this.stopAll = () => { cancelled = true; if (rec.state === 'recording') rec.stop(); };
    rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = () => {
      release(); this.rec = null; this.stopAll = null;
      if (cancelled) return;
      if (!spoke) { this.set('idle'); this.show([h('div', { class: 'vc-dim' }, 'Didn’t hear anything')], 2500); return; }
      this.send(new Blob(chunks, { type: rec.mimeType || 'audio/webm' }));
    };
    this.rec = rec;
    rec.start();
    tick();
    this.set('listening');
    this.show([h('div', { class: 'vc-dim' }, 'Listening… stop talking to ' + (this.target ? 'type it in' : 'send') + (matchMedia('(pointer: coarse)').matches ? ', or tap the mic' : ', Esc to cancel'))]);
  }

  // the page the user is on, and the board defaults they picked on the overview
  private query() {
    const m = /^#\/p\/([^/]+)/.exec(location.hash);
    const v = this.view();
    // tasks start with the task form's defaults (its permissions switch, start right away, no pauses) and its model
    const q = new URLSearchParams({ lang: this.lang.value, mode: permDefault(), auto: '1' });
    const { model, effort } = rememberedChoice();
    if (model) q.set('model', model);
    if (effort) q.set('effort', effort);
    if (m) { q.set('pid', decodeURIComponent(m[1])); if (typeof v?.layer === 'string') q.set('layer', v.layer); }
    return q;
  }

  private async send(blob: Blob) {
    this.set('thinking');
    this.show([h('div', { class: 'vc-dim' }, 'Thinking…')]);
    let r: Reply;
    try {
      const q = this.query();
      if (this.target) q.set('dictate', '1');
      const res = await fetch('/api/voice?' + q, { method: 'POST', headers: { 'content-type': blob.type.split(';')[0] || 'audio/webm' }, body: blob });
      r = await res.json();
      if (!res.ok) throw new Error(r.error || 'failed');
    } catch (e) {
      this.set('idle'); this.target = null;
      this.show([h('div', { class: 'vc-err' }, (e as Error).message)], 8000);
      return;
    }
    this.set('idle');
    if (this.target) { this.type(this.target, r); return; }
    for (const a of r.ui) this.doUi(a);
    const did = r.did.map(d => d.do === 'add' ? `Task added: ${d.text}` : null).filter(Boolean) as string[];
    this.show([
      r.text ? h('div', { class: 'vc-heard', dir: 'auto' }, '“' + r.text + '”') : null,
      r.say ? h('div', { class: 'vc-say', dir: 'auto' }, r.say) : null,
      ...did.map(t => h('div', { class: 'vc-did', dir: 'auto' }, t)),
      ...r.errors.map(e => h('div', { class: 'vc-err' }, e)),
      h('label', { class: 'vc-speak' }, h('input', { type: 'checkbox', checked: lsGet(SPEAK_KEY) === '1', onchange: (e: Event) => lsSet(SPEAK_KEY, (e.target as HTMLInputElement).checked ? '1' : '0') }), 'Read replies aloud'),
    ], 12000);
    if (r.say && lsGet(SPEAK_KEY) === '1') this.speak(r.say, r.lang);
  }

  // the words go where the caret is (or at the end), with a space before them when needed
  private type(box: PromptBox, r: Reply) {
    this.target = null;
    if (!r.text) { this.show([h('div', { class: 'vc-dim' }, r.errors[0] || 'Didn’t hear anything')], 2500); return; }
    const before = document.activeElement === box ? box.value.slice(0, box.selectionStart ?? box.value.length) : box.value;
    insertText(box, (before && !/\s$/.test(before) ? ' ' : '') + r.text);
    this.panel.classList.remove('open');
  }

  private doUi(a: UiAction) {
    const v = this.view();
    if (a.do === 'overview') { location.hash = '#/'; return; }
    if (a.do === 'layer') { v?.setLayer?.(a.layer); return; }
    // the city view opens on the layer kept in localStorage
    if (a.layer) lsSet('vz-layer', a.layer);
    const here = location.hash.startsWith('#/p/' + encodeURIComponent(a.pid));
    if (here && a.layer) v?.setLayer?.(a.layer);
    location.hash = cityHash(a.pid, a.do === 'follow' ? a.sid : null);
  }

  // the browser's own voices; Windows often has no Russian or Hebrew one, then it stays quiet
  private speak(text: string, lang: string | null) {
    const want = SPEECH[lang || 'en'] || 'en-US';
    const voice = speechSynthesis.getVoices().find(x => x.lang.toLowerCase().startsWith(want.slice(0, 2)));
    if (!voice) return;
    const u = new SpeechSynthesisUtterance(text);
    u.voice = voice; u.lang = voice.lang;
    speechSynthesis.cancel(); speechSynthesis.speak(u);
  }
}
