# Visualizer

Live isometric city of a project's code plus the Claude Code sessions working in it.
Server: `server/` (Node 22, built-in `node:sqlite`, `ws`). UI: `web/` (Vite + TS + Three.js).
Data: `~/.visualizer/visualizer.db`. Hook script: `~/.visualizer/hook.mjs` (copied by `npm run hooks:install`).

- `npm run dev` — API on :4400 + Vite on :5173 · `npm run build && npm start` — everything on :4400
- `node scripts/probe.mjs probe-out` — screenshots + fps + console errors (uses installed Chrome)
- `node scripts/live-test.mjs <demo repo>` — two real sessions edit one file, expects a collision alert

## Known Pitfalls

- `node:sqlite` does not support repeated numbered params (`?1` used twice → "column index out of range") — use named params (`$pid`) and pass an object.
- SQLite `MIN(x, NULL)` is NULL, so `first_ts=MIN(first_ts, ?)` wiped values when a chunk had no timestamp — wrap with `COALESCE(..., first_ts)`.
- `claude -p ... --allowedTools A,B "<prompt>"`: `--allowedTools` is variadic and swallows the prompt ("Input must be provided") — send the prompt on stdin.
- The `claude` CLI is not on PATH here; it lives in `~/.vscode/extensions/anthropic.claude-code-<ver>-win32-x64/resources/native-binary/claude.exe` and the folder changes on every update — resolve it at runtime (`findClaudeCli()`).
- Summarizer calls must use `--no-session-persistence --setting-sources project` from `~/.visualizer/summarizer`, or they write transcripts and fire hooks and Visualizer draws its own summarizer.
- Playwright's bundled headless shell is not downloaded on this machine — launch with `channel: 'chrome'`.
