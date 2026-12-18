// #/doc/<session>/<path>: one file a session wrote or named, to be read in the app: on a phone there
// is no editor to open it in. Markdown as a page, code and text as they are, pictures, HTML reports
// shut in a frame, a PDF in the browser's own reader. At the foot a box that writes to that session,
// so a report is answered where it is read. What may be shown: server/docview.mjs.
// On the desktop it is a tab with no header; a phone has no tabs, so it keeps its way back.
import './chat.css';
import './phone.css';
import './conv.css';
import './docpage.css';
import { api, type Doc } from './api';
import { h, morph, every, ago, bytes, autoGrow, keepPlace, heldBy, skeleton } from './util';
import { md } from './md';
import { decode, fileLink, linkFiles, pathFrom } from './filelink';
import './chat.css';
import { fitKeyboard } from './keyboard';
import { attachable, attachButton, clearFiles, notReady, promptOf } from './attach';
import { enterSends, sendTip, SEND_KEY } from './enter';
import { taskHash } from './routes';
import { keepDraft, stash, unstash } from './drafts';
import { glide, opening } from './motion';
import { Place } from './place';
import { goBack } from './nav';
import { isPhone } from './phonemq';
import { promptBox, type PromptBox } from './promptbox';

export class DocPage {
  root: HTMLElement;
  private key: string;
  private body = h('div', { class: 'cv-text doc-body' });
  private scroller = h('div', { class: 'ch-scroll' }, h('div', { class: 'ch-col' }, this.body));
  private facts = h('span', { class: 'doc-facts' });
  private acts = h('span', { class: 'doc-acts' });
  private ta: PromptBox;
  private sendBtn: HTMLButtonElement;
  private data: Doc | null = null;
  private sending = false;
  private note = '';
  private gone = false;
  private busy = false;
  private place: Place;
  private ready: (content?: HTMLElement) => void;
  private ends: (() => void)[] = [];

  constructor(parent: HTMLElement, public sid: string, public path: string) {
    this.key = 'doc:' + sid + ':' + path;
    const name = path.replace(/\\/g, '/').split('/').pop() || path;
    this.ta = promptBox({ class: 'ch-input', 'data-k': this.key, 'aria-label': 'Write to the session about this file', placeholder: 'Say what to do with it…', ...enterSends(() => this.send()) });
    this.sendBtn = h('button', { class: 'ch-send', title: `Send to the session that wrote it (${SEND_KEY})`, onclick: () => this.send() }, 'Send');
    const foot = h('div', { class: 'ch-compose' }, h('div', { class: 'ch-ccol' },
      h('div', { class: 'ch-cbox' }, this.ta, h('div', { class: 'box-icons' }, h('span', { class: 'vc-slot' }), attachButton(() => this.ta)), this.sendBtn),
      h('div', { class: 'ch-cmeta' }, this.facts, this.acts, sendTip())));
    this.root = h('div', { class: 'chat docpage', role: 'main' },
      isPhone() ? h('header', { class: 'ph-top' }, h('a', { class: 'ph-back', href: '#/', title: 'Back', 'aria-label': 'Back', onclick: goBack }, '←'), h('h1', { class: 'ph-name', title: path }, name)) : null,
      this.scroller, foot);
    attachable(foot); autoGrow(this.ta);
    this.ta.addEventListener('input', () => { this.note = ''; this.foot(); });
    this.ta.value = unstash(this.key);
    this.ends.push(keepDraft(() => stash(this.key, this.sending ? '' : this.ta.value)));
    this.place = new Place(this.key, this.scroller);
    this.ready = opening(this.root);
    parent.appendChild(this.root);
    document.title = name + ' · Code Tycoon';
    const slow = window.setTimeout(() => { if (!this.body.childElementCount) morph(this.body, skeleton(6, 'Loading the file')); }, 1500);
    // asked again while it is open: the session may be writing it
    this.ends.push(() => clearTimeout(slow), fitKeyboard(this.root), every(5000, () => this.load()));
    this.foot(); this.load();
  }

  dispose() { this.gone = true; this.place.dispose(); for (const f of this.ends) f(); this.root.remove(); document.title = 'Code Tycoon'; }

  private async load() {
    if (this.busy || this.gone) return;
    this.busy = true;
    try {
      const d = await api.doc(this.sid, this.path, this.data?.mtime);
      if (this.gone || 'same' in d) return;
      if (this.data && heldBy(this.root, () => this.load())) return;
      const first = !this.data;
      this.data = d;
      if (first) this.draw(); else keepPlace(this.body, () => this.draw());
      this.place.back(); this.foot(); this.ready(this.body);
    } catch (e: any) {
      if (this.gone || this.data) return; // what is on screen stays, though the file went or the line dropped
      const maybe: string[] = e.body?.maybe || [];
      morph(this.body, h('div', { class: 'doc-none', 'data-key': 'none' }, e.body?.error || 'The file could not be loaded: ' + e.message,
        maybe.length ? h('ul', {}, ...maybe.map(p => h('li', {}, fileLink(this.sid, p, p)))) : null));
      this.ready(this.body);
    } finally { this.busy = false; }
  }

  private draw() {
    const d = this.data!, raw = api.docRaw(this.sid, d.path) + '&t=' + d.mtime;
    this.root.classList.toggle('framed', d.kind === 'html');
    const cut = d.cut ? h('p', { class: 'doc-none', 'data-key': 'cut' }, 'Only the start of this file is shown: it is ' + bytes(d.size) + '.') : null;
    const none = (say: string) => h('div', { class: 'doc-none', 'data-key': 'none' }, say);
    if (d.kind === 'md') morph(this.body, ...this.page(d), d.text?.trim() ? null : none('This file is empty.'), cut);
    else morph(this.body,
      d.kind === 'text' ? d.text ? h('pre', { class: 'doc-code', 'data-key': 'code' }, d.text) : none('This file is empty.')
        : d.kind === 'image' ? h('img', { class: 'doc-img', 'data-key': 'img', src: raw, alt: d.name })
        : d.kind === 'html' ? h('iframe', { class: 'doc-frame', 'data-key': 'frame', sandbox: '', src: raw, title: d.name })
        : none(d.kind === 'pdf' ? 'A PDF opens in your browser’s own reader: press Open PDF below.' : 'This kind of file can’t be shown here. Download it to open it in another app.'), cut);
  }
  private page(d: Doc) {
    // a block of settings at the top is shown as one, not as a line and a heading
    const text = (d.text || '').replace(/^---\r?\n([\s\S]*?)\r?\n---(?=\r?\n|$)/, (_, b) => '```\n' + b + '\n```');
    const nodes = linkFiles(md(text, true), this.sid, d.path) as HTMLElement[];
    // a link to a heading of this same document
    const slug = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s/g, '-');
    const at = (id: string) => [...this.body.querySelectorAll('h3, h4')].find(x => slug(x.textContent || '') === id);
    nodes.forEach((n, i) => {
      for (const l of n.querySelectorAll<HTMLElement>('.ch-link[title^="#"]')) {
        const id = decode(l.title.slice(1)).toLowerCase();
        l.replaceWith(h('button', { class: 'doc-jump', onclick: () => at(id)?.scrollIntoView({ behavior: glide(), block: 'start' }) }, ...l.childNodes as any));
      }
      n.setAttribute('data-key', 'd' + i);
      for (const p of n.querySelectorAll<HTMLElement>('[data-img]')) {
        const src = decode(p.dataset.img!);
        if (/^[a-z][\w+.-]+:/i.test(src)) continue; // not from this machine: named, not fetched
        p.replaceWith(h('img', { class: 'doc-img', alt: p.textContent || '', src: api.docRaw(this.sid, pathFrom(d.path, src)) }));
      }
    });
    return nodes;
  }

  private foot() {
    const d = this.data;
    this.facts.textContent = this.note || (d ? [d.path, bytes(d.size), 'changed ' + ago(d.mtime)].join(' · ') : this.path);
    this.facts.title = d?.path || this.path;
    this.facts.classList.toggle('warn', this.note.startsWith('Not sent'));
    if (d) morph(this.acts,
      d.kind === 'pdf' ? h('a', { class: 'chip', href: api.docRaw(this.sid, d.path), target: '_blank', rel: 'noopener' }, 'Open PDF') : null,
      h('a', { class: 'chip', href: api.docRaw(this.sid, d.path) + '&download=1', download: d.name }, 'Download'),
      d.pid ? h('a', { class: 'chip', href: this.chat(d.pid, this.sid), title: 'The session this file was opened from' }, 'Session') : null);
    this.sendBtn.disabled = this.sending || !(promptOf(this.ta) || notReady(this.ta));
    this.sendBtn.textContent = this.sending ? 'Sending…' : 'Send';
  }
  private chat(pid: string, sid: string) { return '#/p/' + encodeURIComponent(pid) + '/chat/' + encodeURIComponent(sid); }

  // one more turn of the session that wrote it; a fresh one with a brief when that can't be resumed
  private async send() {
    const hold = notReady(this.ta), words = promptOf(this.ta), typed = this.ta.value;
    if (this.sending || !hold && !words) return;
    if (hold) { this.note = hold; this.foot(); return; }
    this.sending = true; this.foot();
    try {
      const p = await api.nextPreview(this.sid, words);
      const r = await api.sendNext(this.sid, `About the file \`${this.data?.path || this.path}\`:\n\n${words}`, p.canResume ? 'continue' : 'fresh', p.perm || 'full');
      this.ta.value = ''; clearFiles(this.ta); this.ta.dispatchEvent(new Event('input'));
      if (r.mode === 'fresh' && r.task && !this.gone) { location.hash = taskHash(r.task); return; }
      this.note = r.mode === 'fresh' ? 'Sent to a fresh session.' : 'Sent to the session.';
      if (!this.gone && this.data?.pid) location.hash = this.chat(this.data.pid, r.sid || this.sid);
    } catch (e: any) {
      this.note = 'Not sent: ' + e.message;
      if (this.gone) stash(this.key, typed);
    } finally { this.sending = false; if (!this.gone) this.foot(); }
  }
}
