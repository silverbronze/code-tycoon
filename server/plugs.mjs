// Where the harness (the task board and everything that acts) plugs into the analytics side.
// The analytics modules (public-files.json) import nothing of the harness: they call these, and the
// values here are what is true without one. A harness module fills in its own on load, with plug():
// taskmode.mjs (runs), board.mjs, lineage.mjs, boardhistory.mjs, boardmoves.mjs,
// harnessapi.mjs. Never copy a plug
// at import time (`const x = plugs.x`): the harness may load after you.
// A leaf module: it imports nothing.
export const plugs = {
  // --- model runs (llm.mjs)
  // the CLIs' own updates: is one under way, when is it over, is a newer version out, look now
  cliBusy: () => false,
  cliReady: () => Promise.resolve(),
  cliUpdate: () => null,
  checkCliUpdates: () => {},
  // a run's options, with the folders its prompt's attachments are in made readable
  withAttachments: o => o,
  // no hooks in the sessions started here (they report to another Code Tycoon)
  hooksOff: () => false,
  // runs a Claude task instead of `claude -p`: (o, model) => Promise, or null
  taskRunner: () => null,
  // a `claude -p` task run: ({ asker, cwd, perm }) => { args, waited(), over() }. Without it nothing runs with tools 'task'
  taskRun: null,

  // --- search and history (search.mjs, history.mjs)
  // the board's tasks as the search reads them (board.mjs searchTasks)
  searchTasks: () => [],
  // what a session goes on from, and what went on from it (lineage.mjs)
  lineage: () => ({ from: null, next: [] }),
  // prompts the transcripts don't hold as the user's own: (pid, accountAt: ts => account) => rows of history()
  morePrompts: () => [],

  // --- the server (app.mjs); harnessapi.mjs fills these in
  // a request, before the server's own addresses: false = not one of the harness's
  handle: async () => false,
  // a WebSocket on another address than /ws: true = taken
  upgrade: () => false,
  // what a page says on /ws that app.mjs does not know: { type, … }
  pageSaid: () => {},
  // what a phone app gets of a live message; null: nothing
  appMessage: () => null,
  // an open session as the lists show it (the board's name for it, the task it runs for)
  listed: s => s,
  // what a tracked project's card shows besides its numbers: { sync, ship }
  projectRow: () => null,
  projectRenamed: () => {},
  // a session's turn ended
  turnEnded: () => {},
  // the server listens
  started: () => {},

  // --- a project's folder moved (moves.mjs): what else on disk names the old one, (from, to)
  afterMove: null,
};
export function plug(o) {
  for (const k of Object.keys(o)) if (!Object.hasOwn(plugs, k)) throw new Error('no such plug: ' + k);
  Object.assign(plugs, o);
}

// a new version of a CLI is in place (cliupdate.mjs says so, llm.mjs asks it for its models)
let updated = () => {};
export function onCliUpdated(fn) { updated = fn; }
export const cliUpdated = () => updated();
