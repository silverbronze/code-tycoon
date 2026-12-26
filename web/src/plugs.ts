// What the harness (board, sessions, settings, permissions) puts into the analytics pages. The public
// pages (public-files.json) never import it: they ask here, and with the harness left out each slot is
// empty. Filled by harness.ts, overviewplugs.ts and taskref.ts; server/plugs.mjs is the server's.
import type { Project } from './core';

export type Panel = { el: HTMLElement; dispose(): void };
export type AskPanel = Panel & { keep(was: unknown): void; kept(): unknown }; // what is typed in it, over a reload
// a project card's own lines: note = a word beside its numbers, rows = switches under them
export type CardRows = { note(p: Project): Node | null; rows(p: Project): (Node | null)[]; dispose(): void };
export type TaskPart = string | { id: string; words: string };

export const plugs = {
  home: null as string | null,                               // the page above Analytics: its address
  settings: null as ((inCity: boolean) => HTMLElement) | null, // the settings button of a page's header
  ask: null as (() => AskPanel) | null,                      // the question box over Usage
  card: null as ((draw: () => void, render: () => void) => CardRows) | null,
  // board tasks named in a session's words, as links (taskref.ts)
  tasks: null as { split(text: string, before?: string): TaskPart[]; in(code: string, before?: string): string | null; link(id: string, body: Node | string): HTMLAnchorElement } | null,
  pc: null as ((url: string) => string | null) | null,       // where an address on the PC opens from another device (pclink.ts)
};
export const plug = (o: Partial<typeof plugs>) => { Object.assign(plugs, o); };
