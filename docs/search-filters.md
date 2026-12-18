# Search all sessions: filters and a panel (built 2026-12-18)

Pressing the search box (sidebar on a desktop, the home on a phone) opens a panel under it.

## The panel

- **Project ▾**: All projects, then every project by last activity, with a find box once there are
  more than 8. On a project's page (or one of its sessions) the search starts in that project: a
  pale chip, one press on its × takes it away.
- **When ▾**: Any time, Today, Last 7 days, Last 30 days.
- **More ▾** (each one toggles):
  - who said it: My prompts or Replies
  - where it ran: Board tasks or My sessions
  - which CLI: Claude Code, Codex or Gemini CLI
  - state: Needs you, Working, Finished or Unread
  - Wrote a document
  - Newest first
  - Touched a file… and Ran a command…: these two type `file:` or `ran:` into the box.
- Every filter that is on shows as a black chip with ×. Backspace in an empty box takes the last one
  away.
- With nothing typed: the last searches (saved when a result is opened or Enter is pressed, shared by
  every screen, with Clear) and the sessions and tasks opened lately.

## Typed filters

These typed words become chips as soon as a space follows them:

- `project:auctions`
- `file:board.ts`
- `ran:"npm publish"`
- `in:prompts` / `in:replies`
- `since:today|week|month`
- `cli:codex`
- `is:task|session|needs|working|finished|unread|doc`
- `sort:new`

Typing `@` and the start of a name lists projects (Enter or Tab picks the first). Words that look
like a filter but aren't one (`http://…`, `project:nowhere`) stay words.

## Code Tycoon's own filters

- `file:` lists the sessions that read or edited a file whose path contains the words, even if no
  message names it. Each result says why, e.g. "Edited web/src/board.ts" (a worktree path is shown
  as the project path).
- `ran:` lists the sessions that ran a command containing the words.
- "Wrote a document" lists the sessions that wrote `.md`, `.html`, `.txt`, `.pdf` or `.csv` files.
- Any filter works with no words at all: you get its sessions, newest first.
- A result shows its thread: "Continued from “…”, continued in 2 sessions".

## Results

- A row of counts per project (`codetycoon.dev 12 · auctions 4`); pressing one keeps only that project.
- Ctrl+K also goes to places: typing a project's name or a page (Home, Analytics, Usage, Backup,
  Terminal) shows "Go to …" rows above the results. Enter still opens the first found session.
- Phone: the filter buttons and chips are one row that scrolls sideways, and the menus open as a
  sheet from the bottom of the screen.

## Where it lives

- Page: `web/src/chatsearch.ts` (panel), `searchquery.ts` (filters, typed words, chips; pure),
  `searchrow.ts` (a row), `permswitch.ts` `openMenu()` (the menus).
- Server: `server/searchfilter.mjs` (reads `?pid=&since=&who=&where=&cli=&state=&file=&ran=&docs=&sort=`),
  `searchindex.mjs` `search()`/`chats()` (applies them), `searchevents.mjs` (file/ran/docs, from the
  events table, run in the search's own thread and kept 30 s), `search.mjs` (state, recent, opened).
- `GET /api/search/start`, `POST /api/search/recent {q, f}` or `{clear: true}`, `POST /api/search/opened {task}|{s}`.
- Tests: `test/searchfilter.test.mjs`, `test/searchquery.test.mjs`, `test/searchrow.test.mjs`,
  `test/server.test.mjs`; UI gate scenes `search-panel` and `search-found`.
