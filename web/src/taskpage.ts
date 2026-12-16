// #/task/<id>: one board task on a page of its own, what happens in it as it happens. "Add task"
// lands here on the desktop, and the sidebar's rows open it (each task is a tab, tabs.ts). The page is a frame:
// the board's panel (board.ts, `task`) draws the task with all it needs (its questions, its
// conversation, the plan, follow-ups, merge and ship), the same code the lists use.
// Nothing stands above the conversation, in any state: no header, no facts (the user asked twice).
// Where the task stands is the conversation's last line, its buttons and details are at the foot.
// The sidebar is the way out; a phone has none, so it keeps its header.
import './phone.css';
import './taskpage.css';
import { api, live } from './api';
import { h, morph } from './util';
import { isPhone } from './phone';
import { BoardPanel } from './board';
import { goBack } from './nav';
import { titleOf } from './taskstate';
import { opening } from './motion';

const APP = 'Code Tycoon';

export class TaskPage {
  root: HTMLElement;
  private ttl = h('div', { class: 'tp-ttl' });
  private note = h('div', { class: 'tp-note' });
  private mic = h('span', { class: 'vc-slot' });
  private phone = isPhone(); // main.ts makes the page anew when that changes
  private top = h('header', { class: 'ph-top' }, h('a', { class: 'ph-back', href: '#/', title: 'Back', 'aria-label': 'Back', onclick: goBack }, '←'), this.ttl);
  private board: BoardPanel;
  private off: () => void;
  private soon = 0;

  constructor(parent: HTMLElement, public id: string) {
    this.root = h('div', { class: 'phone desk taskpage', role: 'main' },
      this.phone ? this.top : null, this.note);
    live.subscribe(null, true);
    const ready = opening(this.root);
    this.board = new BoardPanel({ phone: true, task: id, onReady: ready, onChange: () => this.draw() });
    this.root.append(this.board.el);
    (this.phone ? this.top : this.board.mic).append(this.mic); // voice.ts looks for its slot
    parent.appendChild(this.root);
    // Codex and Gemini name their session themselves: until the run has ended, only the open
    // sessions tell which one is this task's
    this.off = live.on(m => { if ((m.type === 'session' || m.type === 'indexed' || m.type === 'connected') && !this.soon) this.soon = window.setTimeout(() => { this.soon = 0; this.findSession(); }, 1500); });
    this.draw();
  }

  private async findSession() {
    const t = this.board.task;
    if (!t || t.state !== 'running' || t.runs.at(-1)?.sid) return;
    try {
      const s = (await api.projects(false, true)).sessions.find(x => x.task === this.id);
      if (s) this.board.showSessions([], new Map([[this.id, s.id]]));
    } catch { /* the next message tries again */ }
  }

  private draw() {
    if (!this.board) return; // its first draw comes while it is being made
    const t = this.board.task, gone = !t && this.board.loaded;
    document.title = t ? titleOf(t, 60) + ' · ' + APP : APP;
    morph(this.ttl, h('h1', { class: 'ph-name', title: t?.text.slice(0, 600) || '' }, t ? titleOf(t, 200) : 'Task'));
    morph(this.note, gone ? h('p', { class: 'ph-none ph-quiet', 'data-key': 'gone' }, 'This task is not on the board any more. ', h('a', { href: '#/' }, 'Write a new one')) : null);
  }

  dispose() { clearTimeout(this.soon); this.off(); this.board.dispose(); this.root.remove(); document.title = APP; }
}
