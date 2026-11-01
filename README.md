# Visualizer

A live isometric city of a project and the Claude Code sessions working in it.

- **The city** is built from the code: top-level folders are districts, folders are blocks, files are buildings (height = size and commit churn). Gitignored data that sessions touch becomes warehouses. Files outside the repo and outside systems (MCP servers, websites, SSH hosts) sit around the edge as a harbor.
- **Sessions are drones**, one colour each. A read is a scan beam, a write throws sparks and lights the building, a command puffs smoke, a remote call sends a packet to the harbor. Subagents are small drones tethered to their parent. A session waiting on a permission prompt gets a red light column.
- **Zoom** out for one building per module, in for one per file. Click a building for its imports, the tasks that touched it, and AI-written module descriptions.
- **Timeline**: activity histogram, one lane per session, git commits as landmarks. Scrub, or play the whole history back at up to 7200×; quiet stretches are skipped.
- **Task log**: one entry per prompt you gave, with a short title written by Haiku through your own `claude` CLI, and everything that task changed, read, ran and called.
- **Alerts**: two open sessions editing the same file, two sessions working in the same module, a session that needs you.

## Run

```
npm install
npm run build
npm start                # http://127.0.0.1:4400
npm run hooks:install    # instant live updates; backs up ~/.claude/settings.json first
```

`npm run autostart:install` starts the server hidden at every Windows login (logs to `~/.visualizer/server.log`); `npm run autostart:uninstall` removes it. A second copy started while one is running exits quietly.

`npm run dev` runs the API and Vite with hot reload (http://127.0.0.1:5173).
Without hooks the live view still works from transcript tailing, a second or two behind.
`npm run hooks:uninstall` removes them again.

## How it works

Everything is read locally from `~/.claude/projects/*/*.jsonl` (plus `subagents/`), parsed incrementally into `~/.visualizer/visualizer.db`. Nothing leaves the machine except the batched task-title requests, which go through your own `claude -p` (Haiku, no tools, no session saved, no hooks). Key-shaped strings in prompts are masked before they are stored or sent. Set `VISUALIZER_NO_LLM=1` to turn titling off.

The installer also sets `cleanupPeriodDays` to 3650 so Claude Code stops deleting transcripts after 30 days; the database keeps everything it has already indexed either way.

## Checks

- `node scripts/probe.mjs probe-out [--full-replay]` — screenshots at 1280 and 1920, fps, console errors, full-history replay
- `node scripts/live-test.mjs <git repo>` — two real sessions edit one file; expects the collision alert
