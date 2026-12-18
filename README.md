
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/logo-dark.svg">
    <img src="brand/logo.svg" alt="Code Tycoon" width="360">
  </picture>
</p>

<p align="center"><b>Know what your project is about, what your Claude Code sessions are doing to it, and what they cost you.</b></p>

<p align="center">
  <code>npx code-tycoon</code> · runs on your machine · free and open source
</p>

[![The domain map of an open-source Next.js app: every entity is an isle, the people and systems it serves stand on the ground below](docs/media/domain.png)](https://github.com/user-attachments/assets/2ae065a3-c7e6-4c9e-a862-c2c394d2a57d)

<p align="center">▶ <a href="docs/media/demo-github.mp4"><b>Watch the tour</b></a> (1:40)</p>

## The problem

Claude Code writes code faster than you can read it. That is the point, and it is also how you lose track of your own project.

- **You no longer know what is in the codebase.** A week of sessions adds tables, routes and files you never opened. The picture in your head is a month old, and the folder tree doesn't tell you what the code is *for*.
- **Old design keeps carrying the new one.** Code written for the first version stays, and newer code quietly works around it. Nobody notices until a change breaks something two modules away.
- **Five terminals, no overview.** Which session is waiting for your answer? Which one has failed the type check four times in a row? Which one finished an hour ago?
- **Two sessions, one file.** Parallel sessions edit the same file, and one of them silently drops the other's work.
- **"What did it actually do today?"** By evening there are 40 changed files, a dozen tasks and a bill, and no easy way to see what changed, what was tested and what it cost.
- **You pay for habits you can't see.** Coming back to a session after the cache expired, letting a context grow to 250k tokens, asking Opus a question Sonnet could answer, reading a whole log into context: each one quietly costs dollars, or burns through your plan's usage limits hours early. Nothing tells you which of them you do, or how much they cost.
- **Explaining the project** to a teammate, or to a fresh Claude session, means drawing boxes from memory.

Code Tycoon reads what is already on your disk (your code, its git history, and the Claude Code transcripts in `~/.claude/projects`) and turns it into three live maps of the project, with every session drawn on them as it works. From the token usage in the same transcripts it shows where your money goes and which habits to change to spend less.

| The pain | What Code Tycoon shows |
|---|---|
| Don't know what the project is about anymore | **Domain map**: the things the code deals with (users, posts, subscriptions), how they connect, and the people and systems they serve |
| Old code dragging the new design | **Drift**: each assumption the code was built on that no longer holds, with the evidence, what it costs today and the fix. **Solve** hands it to a session you can watch and undo, or copy the fix as a prompt |
| Don't know if a feature really works end to end | **Flows**: walk a user journey isle by isle and file by file, marked works, partial or broken |
| Lost among terminals | **Sessions panel and dashboard**: needs you, stuck, working, your turn, in every project |
| Sessions colliding | **Alerts** the moment two sessions edit the same file or work in the same module |
| No idea what the AI did | **Task log, review tab, digest**: every prompt, the files it changed, whether a test or type check passed after, and its cost |
| The bill keeps climbing, limits hit early | **Working with Claude**: cache hit rate, cold resumes, oversized contexts, pricier models than needed, each with what it cost and the habit that avoids it |
| Not sure your way of working is getting better | **Analytics**: cost per task that reached a commit, rework, prompts that landed against prompts that didn't, rules you keep repeating that belong in CLAUDE.md |
| Can't see the structure | **City and architecture diagram**: districts by role, roads and connectors from real imports |
| Code grew slow and bloated | **Optimize**: a ranked list of fixes for one block or district, applied by a session you can watch, undone in one click |

## Domain map: what the project is about

The city shows the code. The domain map shows what the code is *for*.

Every entity the project deals with is a floating isle: `User`, `Post`, `Subscription`, `Stripe webhook event`. Bridges between isles are their relations, labelled with a verb. The files that implement an entity stand on its isle as small buildings, shaped by what they do for it (defines, stores, changes, shows, uses). Far below lies the real world: the people the project serves, the outside systems it calls (Stripe, GitHub, the database), and the money that moves, each tied up to the isles that stand for it.

The isles show how healthy each part is: cracks and falling rocks where the code is shaky, scaffolding where it is half built, a ghost where something is needed but missing, a red flag where code built for an older setup is still carrying the new one.

| | |
|---|---|
| ![A flow played on the map: Upgrade to PRO, from the billing page through Subscription, Stripe checkout and the webhook to the money](docs/media/domain-flow.png) | ![Drift: posts are published somewhere other than the editor, with the evidence, the cost today and the fix](docs/media/domain-drift.png) |
| **Flows.** Pick one and a courier walks it from the person who starts it to where the result lands, step by step, with the files at each step and what is fragile there. | **Drift.** Code made for an earlier setup that newer code now works around, ranked by severity, flagged on the isles that carry it. Also: the rules any change must keep. |

- **Start from** the real world: pick a person, system or the money and see the flows it sets going and what is strained around it.
- **Next task**: describe what you want to build next and get a brief of exactly the slice of the project it touches, ready to hand to a Claude Code session.
- **Live**: each session at work hovers over the isle it is touching, in its colour.

The map is built once by Claude Sonnet, through your own Claude Code, with read-only tools (Read, Glob, Grep), from the project folder. It is capped at $10 API-equivalent; the map in these screenshots cost $0.33. Without Claude Code it is built by GPT-6.1 Terra through Codex instead ([see below](#with-codex-instead-of-claude-code)); the same map cost $0.08 there. After that it **follows your commits**: it updates only when a commit adds, deletes or renames a code file or declares or drops a type, class, table, schema or route. Uncommitted work never triggers it.

## The city: how the code is built

![The project as a city during a busy few minutes: districts by role, one drone per Claude Code session, task labels over the buildings they touch](docs/media/sessions.png)

Modules and files are buildings, grouped into districts by what they do (database, payments, auth, UI, API) rather than where they sit in the folder tree. Roads are real imports. Building height is size and commit churn. Data stores, outside systems and local folders are places on the same map.

Every Claude Code session is a drone flying over it: a read is a scan beam, a write throws sparks, a command puffs smoke, a call to an outside system sends a packet to it. Subagents are small drones tethered to their parent.

| | |
|---|---|
| ![Zoomed in on one file: its imports drawn as arcs, its commits, AI edits and the tasks that touched it in the inspect panel](docs/media/inspect.png) | ![The same project as an architecture diagram while sessions work: the modules they touch light up in their colour](docs/media/schematic-live.png) |
| **Inspect.** Zoom in for one building per file. Click one for its imports, commits, the tasks that touched it and an AI-written description. | **Architecture diagram.** The same map as boxes and connectors, drawn by metro-map rules. Each session lights up the modules it reads and changes. |

### Optimize a block or district

Select a block or a district and press **Survey for optimizations**. The model your sessions in that project use reads its busiest files (the ones imported most, changed most and edited most by AI) and follows calls in and out with read-only tools. It returns a short ranked list of what is worth changing: work repeated in hot paths, N+1 queries, blocking I/O on request or render paths, needless re-renders, missing caches, oversized payloads, extra network or model calls, duplicated or dead code. Each item names its files, the gain (speed, memory, size, I/O, cost, simpler), its impact and its risk, and explains what the code does now and exactly what to change. Style nits and speculative rewrites are left out, and "nothing worth changing" is a valid answer.

Nothing changes until you tick items and press **Apply**. A real Claude Code session then makes the edits in the project folder, so you watch it work in the city and the collision alerts cover it. It keeps behavior and public interfaces, adds no dependencies and skips any item that turns out unsafe, saying why. If another session is editing those files right now, you are asked first. The files are snapshotted before the run, so **Undo** puts them back in one click, but never over an edit made after it.

## Watch your sessions work

| | |
|---|---|
| ![Six sessions at work on the domain map: each isle being touched is ringed in that session's colour, with a drone over it](docs/media/domain-live.png) | ![Collision alert: two sessions edited components/site-footer.tsx](docs/media/alerts.png) |
| **On the domain map.** Each session hovers over the entity it is working on, so you see which parts of the product are changing right now, not just which files. | **Alerts.** Two sessions on one file, two sessions in one module, a session that needs your answer. Desktop notifications while the tab is in the background. |

![Dashboard: every open session in every project, waiting ones first, with the machine's Claude processes, CPU and RAM](docs/media/overview.png)

**Dashboard.** Every open session in every project, waiting ones first, with the machine's Claude processes, CPU and RAM.

- **Sessions panel**: needs you / stuck / working / your turn / idle, longest wait first. A session is marked *Stuck?* when it keeps failing the same check, goes in circles, or runs far longer than its usual task.
- **Uncommitted markers** over files with uncommitted changes, in the colour of the session that wrote them. The **Review** tab lists them, riskiest first.
- **Untested** badge on any task that wrote code without a passing test, type check or build afterwards.

## Analytics: spend less, work better with Claude

Every API call in a transcript carries its token usage: what was sent, written to the prompt cache, read from it, and which model answered. Code Tycoon prices each call and works out where the money went and which of your habits wasted it. Amounts are at API list prices, Anthropic's for Claude Code sessions and OpenAI's for Codex sessions. On a Pro or Max plan you are not billed per token, but the same tokens count against your usage limits, so the same habits make you hit them sooner.

![Working with Claude, scoped to Code Tycoon's own repo over 30 days: $170 spent in 56 sessions, 97% cache hit rate, $19.88 that could have been saved; the habit "Pricier model than needed" is open, with each session where it happened, the problem, the cheaper way and its price](docs/media/coach.png)

**Working with Claude** (on the dashboard, for all projects or one, over the last 7 or 30 days) opens with the numbers that matter: spend, cache hit rate, money lost to cold resumes, the share of calls made in oversized sessions, compactions, how many tokens every turn carries before you type a word, and how much could have been saved. Below them, **the habits that cost you the most**, ranked by dollars:

| Habit | What it catches |
|---|---|
| Cold resume | Coming back after the prompt cache expired, so the whole context is written again. Shows what a fresh session with a short handoff would have cost instead. |
| Large context | Turns that re-read more than 150k tokens of context, every time. |
| New topic, old session | A task in a part of the code the session never touched, still carrying all the earlier work through every call. |
| Auto-compacted | Sessions that ran into the limit and threw away history they had paid to carry. |
| Model switched, cache rebuilt | The cache written again mid-session because the model, tools, MCP servers or settings changed. |
| Pricier model than needed | Read-only tasks (questions, lookups, reviews) run on Opus that Sonnet would have answered for less. |
| Bulky tool output | Whole files and long logs read into context and re-read on every later turn. |
| Heavy start | A starting context bloated by MCP servers, tool definitions, CLAUDE.md and memory. |

Click a habit for every time it happened: the session, the prompts involved, what went wrong and the cheaper way, each with its price. Then the steps that keep it from happening again. Open a session for its context size over time, with compactions, cold resumes and cache rebuilds marked on the curve.

**While you work**, the same checks raise alerts: you just returned to a session whose cache expired (and what a fresh one would cost), a session is carrying a big context, a session moved to a new topic, a session compacted itself, a task has cost four times your usual one.

**Is it getting better?** Each project on the dashboard shows this week against last on four numbers:

- **Cost per landed task**: spend divided by the tasks whose edits reached a commit, so abandoned work counts against it.
- **Landed**: the share of writing tasks that made it into a commit.
- **Rework**: the share of edits another task rewrote within three days.
- **Wait**: how long a finished turn sat waiting for your next prompt.

**Insights** (per project) go after the causes:

- **Prompt → outcome**: your cheapest prompts that landed next to the ones that were abandoned or reworked, and what tells them apart (length, whether they name files).
- **Rules for CLAUDE.md**: corrections you keep typing ("don't…", "always…", "use X instead") that your CLAUDE.md doesn't cover yet, ready to paste in.
- **Rewritten again and again**, **growing fast**, untested code, and dependencies added per week, each linked to the task behind it.
- **Cost** per task, session and project, in the task log and the daily digest, plus a 0–100 project health score.

## Look back

| | |
|---|---|
| ![Task log: one entry per prompt, with its title, files written and read, commands, cost, and stuck or untested badges](docs/media/tasklog.png) | ![Daily digest: tasks, sessions, commits and cost for the day, busiest modules, files edited by several sessions](docs/media/digest.png) |
| **Task log.** One entry per prompt, with a short AI-written title and everything that task changed, read, ran, called and cost. | **Daily digest.** Tasks, sessions, commits, busiest modules, files edited by several sessions, new connections between parts, and an optional written recap. |

- **Replay from the first commit**: the city starts on empty ground and every file, module, road and label appears when it was born. Up to 7200×, quiet stretches skipped.
- **Timeline**: activity histogram, one lane per session, git commits as landmarks, nights shaded.

The screenshots show [shadcn-ui/taxonomy](https://github.com/shadcn-ui/taxonomy), an open-source Next.js app, after a dozen real Claude Code sessions. The analytics screenshot is Code Tycoon's own repo instead, where a month of real sessions gives the habits something to find.

**Renamed a project's folder?** A project is known by its folder path. Run `npx code-tycoon move <old folder> <new folder>` after renaming it, then restart Code Tycoon: history, tasks, settings and task worktrees go to the new path.

## Back up and move your AI setup

```
npx code-tycoon audit                        # what would be lost if this disk died today
npx code-tycoon protect --to github          # or --to <folder of backups>: push what is only here
npx code-tycoon snapshot ~/setup-backup      # or a private git repo URL
npx code-tycoon restore ~/setup-backup       # on the new machine, any OS
```

The audit lists, ranked, what exists only on this disk: projects with no remote or unpushed commits, `.env` files git ignores, and your Claude Code, Codex and Gemini CLI setup (settings, MCP servers, `CLAUDE.md`/`AGENTS.md`/`GEMINI.md`, project memory, skills, SSH keys). The same list is on the dashboard under **Setup backup**. Nothing leaves your machine.

**Protect** (a button on the panel, or `code-tycoon protect`) fixes the project items in one go: a folder not in git gets a `.gitignore` first (build output, data, media, `.env` and anything over 50 MB stay out; you see the list), then a first commit and a new **private** repo; a repo with no remote gets a private repo; unpushed branches and uncommitted work on an existing remote go to hidden refs (`refs/codetycoon/backup/*`, `refs/codetycoon/wip/*`), so nothing is ever pushed over your branches. While Code Tycoon runs it keeps them pushed. New repos go to GitHub (`--login`, or `CODETYCOON_GITHUB_TOKEN`) or to any folder of bare repos, such as a NAS.

A snapshot copies that setup with every absolute path turned into a placeholder, and cuts API keys, MCP tokens and private keys out into a vault encrypted with your passphrase (AES-256-GCM, scrypt; a recovery key is shown once). Restore clones your projects, puts every file back with paths rewritten for the new OS and user name, reinstalls the tools and packages, re-registers the hooks, and tells you which sign-ins to redo (logins are never copied). Format and crypto: [docs/setup-snapshot.md](docs/setup-snapshot.md).

## Use it from your phone

```
npx code-tycoon autostart install    # keep it running on this PC
npx code-tycoon tunnel login         # prints a code; approve it at app.codetycoon.dev
```

Then sign in at [app.codetycoon.dev](https://app.codetycoon.dev) with GitHub on your phone or any browser, and you get this PC's Code Tycoon: the city, the task board, "Needs you". Free. The PC only dials out (one WebSocket to the relay), so there are no ports to open and no VPN; your browser's requests come down that connection and are answered by the server on this PC, and the relay stores none of it. When the PC is off, the page says so. `code-tycoon tunnel status` shows the account and connection, `tunnel off` stops it, and the account page lists your PCs and disconnects any of them.

**Not a terminal person?** The welcome page at app.codetycoon.dev gives you a prompt to paste into Claude Code. It runs a short install script ([install.ps1](site/install.ps1), [install.sh](site/install.sh); what they touch: [setup.txt](site/setup.txt)) that brings its own Node if yours is missing, installs Code Tycoon into `~/.codetycoon` and runs `code-tycoon setup`. Copies installed that way update themselves daily. `code-tycoon uninstall` removes it all again.

The relay side lives in the hosted service, not in this repo; the PC side (`server/tunnel.mjs`) works with any relay that speaks the same frames (`code-tycoon tunnel connect <wss url> --token <t>`).

## Install

```
npx code-tycoon                  # opens http://127.0.0.1:4400
```

The page then offers to turn on live updates and start at login, one click each. Pick a project on the dashboard to track it; the first index of a large history takes a minute. Needs Node 22.13+ and a project you have used Claude Code in.

**Not a terminal person?** Paste this into Claude Code and it does the rest:

> Install Code Tycoon for me. Check that Node.js 22.13 or newer is installed (install or update it if not, and tell me if I need to restart anything), then run `npx -y code-tycoon` in the background so it keeps running, and tell me to open http://127.0.0.1:4400 and click "Turn on" in the "Finish setting up" box.

### Requirements

- Node 22.13 or newer (uses the built-in `node:sqlite`)
- Claude Code, Codex CLI or Gemini CLI, with some sessions already run. Claude Code transcripts are read from `~/.claude/projects`. OpenAI Codex CLI sessions (`~/.codex/sessions`, or `$CODEX_HOME/sessions`) are tagged "Codex", and Google Gemini CLI sessions (`~/.gemini/tmp/<project>/chats`, or under `$GEMINI_CLI_HOME`) are tagged "Gemini", subagents included. Both update from the session file a second or two behind and are priced at their API list prices. Finished turns show as reply cards for all three; skills and MCP calls are drawn for all three. Claude Code gets the full set of hooks. Gemini CLI gets two: one for its approval prompt (the session turns "Needs you", as Claude's does) and one for the session's end. Gemini runs every hook in a new shell, which costs about half a second each time, so per-tool hooks would slow it down. Codex gets none: its hooks are still an experimental flag. "Allow?" cards that answer a prompt from Code Tycoon, and follow-ups from reply cards, are Claude Code only.
- `git` on PATH for commits, churn, uncommitted-file markers and domain map updates
- The `claude`, `codex` or `gemini` CLI for the domain map, task briefs, Optimize, AI task titles and recaps. `claude` is found on PATH or inside the VS Code extension (`CODETYCOON_CLAUDE` points at it otherwise), `codex` and `gemini` on PATH or in npm's global folder (`CODETYCOON_CODEX`, `CODETYCOON_GEMINI`). Everything else works without any of them.
- Windows, macOS or Linux (autostart on Linux needs a systemd user session).

### Models and effort

The task box offers the models and effort levels of every CLI you have installed, read from the CLIs themselves (what `/model` shows in each), so new models appear when the CLI gets them.

- **Claude Code** and **Codex**: pick a model, then one of the effort levels it takes. "Default" keeps the level set in that CLI. A level you pick is remembered per model.
- **Gemini CLI**: models only; it has no effort setting.
- A task's own details have the same picker, for its next run.
- **Ollama** and **OpenRouter** show up as two more groups when Claude Code is installed. Both speak Anthropic's API, so a task on one of their models runs in your `claude` CLI pointed at them, with tools, permissions and "Open session" working as usual. Ollama lists the local models that take tools (`OLLAMA_HOST`, default `127.0.0.1:11434`). If Ollama is installed but not running, it is started with a 64k context. A model loaded with less than 32k is refused with a note, because Claude Code's prompt alone is about 25k. Ollama's default on a small GPU is 4k, so set the context length in Ollama's settings. OpenRouter lists its tool-capable models, the most used first, with their prices. Add the key with "Add an OpenRouter key" in the picker (kept in `~/.codetycoon/openrouter`) or set `OPENROUTER_API_KEY`. Runs are billed by OpenRouter and shown at its list prices; Ollama runs cost $0. Claude Code is built for Claude models, so other models may handle its tools less well.

### With Codex or Gemini instead of Claude Code

Code Tycoon's own AI work (task titles, recaps, the domain map, briefs, Optimize) runs through Claude Code when it is installed, else through the Codex CLI, else through the Gemini CLI. `CODETYCOON_LLM=codex` or `=gemini` picks one even when Claude Code is installed.

On Codex:

- **Models**: titles and recaps on `gpt-6-luna`, the domain map on `gpt-6.1-terra`, briefs and Optimize on the model your latest Codex session in that project used, otherwise the `model` in your `config.toml`, otherwise `gpt-6.1-sol`. If your Codex account doesn't offer one of these, the first model in its own list is used (`CODETYCOON_CODEX_SMALL_MODEL`, `CODETYCOON_CODEX_MAP_MODEL`, `CODETYCOON_CODEX_MODEL`).
- **Background jobs** run with `--ephemeral --ignore-user-config`: no session file, none of your MCP servers or hooks. Optimize's edits run as a normal Codex session, so you watch it work in the city.
- **No spending cap.** Codex has no budget flag, so a run is stopped only by its time limit. Its cost shows when it ends.
- **Windows**: Codex's sandbox there blocks every command, reads included, even in `workspace-write`. Jobs that read or edit the project (the map build, briefs, Optimize) therefore refuse to run unless you set `CODETYCOON_CODEX_UNSANDBOXED=1`. Read jobs then run without a sandbox in a throwaway copy of the project, deleted afterwards; Optimize's apply edits the project itself, with its usual undo. Titles, recaps and map updates need no files and stay sandboxed (on Windows, map updates then work from the diff alone). On macOS and Linux Codex's own read-only and workspace-write sandboxes are used.

On Gemini:

- **Models**: titles and recaps on `gemini-3.8-flash`, the domain map and the board's router on `gemini-3.1-pro-preview`, tasks on the model you pick or Gemini CLI's own default (`CODETYCOON_GEMINI_SMALL_MODEL`, `CODETYCOON_GEMINI_MAP_MODEL`, `CODETYCOON_GEMINI_MODEL`). It signs in the way your `gemini` does: `GEMINI_API_KEY`, or your Google sign-in.
- **Background jobs** run in a home of their own (`GEMINI_CLI_HOME=~/.codetycoon/gemini-home`), since Gemini CLI has no flag that keeps a session off disk. Their sessions never reach `~/.gemini`, and none of your MCP servers, extensions or hooks load. Only your sign-in is copied there. Read jobs run in plan mode (read-only tools); board tasks run in yolo mode when set to full access, otherwise with edits auto-accepted.
- **No spending cap**, as with Codex: the cost shows when a run ends.

### Commands

```
npx code-tycoon                      # http://127.0.0.1:4400, opens the browser
npx code-tycoon hooks install        # instant live updates; backs up ~/.claude/settings.json first
                                     # (an HTTP hook with a token header; CODETYCOON_HOOK=command for the old node hook)
npx code-tycoon hooks uninstall      # removes them again
npx code-tycoon autostart install    # start hidden at every login, and again if it stops (copies the app to ~/.codetycoon/app)
npx code-tycoon autostart uninstall  # removes the login launcher and the watchdog
npx code-tycoon audit [--json]       # what of your AI setup and projects exists only on this disk
npx code-tycoon protect [--to github[:org]|<folder>] [--only a,b] [--yes] [--login]
npx code-tycoon snapshot <target>    # setup + encrypted vault to a folder or a private git repo
npx code-tycoon restore <source>     # rebuild it here; --yes, --projects <dir>, --recovery-key
npx code-tycoon setup [--code <c>]   # hooks + start at login + server (+ account, with a setup code), no questions
npx code-tycoon tunnel login         # reach this PC from app.codetycoon.dev; also: status, off,
                                     # connect <wss url> --token <t> for a relay of your own
npx code-tycoon uninstall [--all]    # hooks, start at login and the tunnel off; --all deletes ~/.codetycoon too
```

Hooks and autostart are also the "live updates" and "start at login" switches on the dashboard. Without hooks the live view still works from transcript tailing, a second or two behind. A second copy started while one is running exits quietly. `CODETYCOON_PORT` changes the port. Settings named `VISUALIZER_*` and data in `~/.visualizer` (from before v0.4) still work; the folder is moved on the first start.

### From source

```
npm install
npm run build
npm start                # http://127.0.0.1:4400
npm run hooks:install
```

`npm run dev` runs the API and Vite with hot reload (http://127.0.0.1:5173).
`npm run autostart:install` starts the server hidden at every login from this checkout (logs to `~/.codetycoon/server.log`): a Startup-folder launcher on Windows, a LaunchAgent on macOS, a systemd user service on Linux. If the server stops, it comes back: on Windows a scheduled task, "CodeTycoon watchdog", looks every 2 minutes and runs the launcher again when the port refuses connections; launchd and systemd restart it after a crash. `npm run autostart:uninstall` removes all of it. Run through npx, autostart copies the app to `~/.codetycoon/app` instead, since npm may clear its cache, and a newer `npx code-tycoon` refreshes that copy.

## Privacy and how it works

Everything is read locally from `~/.claude/projects/*/*.jsonl` (plus `subagents/`, and the same in every other Claude Code config folder: `CLAUDE_CONFIG_DIR`, `~/.claude-<name>`, or `CODETYCOON_CLAUDE_DIRS`), `~/.codex/sessions/**/rollout-*.jsonl` (and `archived_sessions/`) and `~/.gemini/tmp/*/chats/**/*.jsonl` (and the older `session-*.json`), parsed incrementally into `~/.codetycoon/codetycoon.db`. Sessions their CLI may delete (Gemini removes chats after 30 days by default) are also copied, compressed, to `~/.codetycoon/sessions`, so you can still open them here afterwards; `CODETYCOON_KEEP_SESSIONS=0` turns that off. There is no Code Tycoon server and no account, unless you choose to connect the PC to app.codetycoon.dev ([Use it from your phone](#use-it-from-your-phone); [privacy](https://codetycoon.dev/privacy)).

The only things that leave the machine go through your own `claude` CLI, to the Anthropic API you already use with Claude Code (or your own `codex` CLI to OpenAI, or `gemini` CLI to Google, when Claude Code is not installed), with no session saved where Code Tycoon reads and no hooks fired. The spending caps below apply to Claude Code; Codex and Gemini have none:

- **Task titles and recaps**: batched prompts to Haiku, no tools. Key-shaped strings in prompts are masked before they are stored or sent. `CODETYCOON_NO_LLM=1` turns this off.
- **The domain map and task briefs**, only when you click build or ask for a brief: Sonnet for the map, and for briefs the model your latest session in that project used, reads the project folder with read-only tools, under a spending cap ($10 per build, $2 per brief; `CODETYCOON_DOMAIN_USD`, `CODETYCOON_BRIEF_USD`). Auto-update can be switched off per project.
- **Optimize**, only when you press survey or apply: the model your latest session in that project used (`CODETYCOON_OPTIMIZE_MODEL` overrides it). The survey reads with read-only tools under a $2 cap, and applying edits only files in the project folder, runs no commands and stops at $8 (`CODETYCOON_OPTIMIZE_SURVEY_USD`, `CODETYCOON_OPTIMIZE_APPLY_USD`). **Solve** on a drift item runs the same way, with the same $8 cap and undo.

The server only answers requests from this machine's own pages (Host and Origin are checked), and `/hook` needs the token in `~/.codetycoon/token`, so another website open in the browser cannot read your prompts or post fake activity.

The hook installer works on every Claude Code config folder it finds, and also sets `cleanupPeriodDays` to 3650 in each so Claude Code stops deleting transcripts after 30 days (uninstalling leaves that setting, or Claude Code would delete the older ones); the database keeps everything it has already indexed either way.

**Prompt history** (the History button in a project): every prompt of the project in one list, whichever subscription, config folder, agent or machine it came from, plus task board tasks and reply follow-ups. Search it, filter it by account or agent, and export it as Markdown or CSV. Transcripts don't record which account a prompt used, so Code Tycoon watches each config folder's login (its `.claude.json`) while it runs and labels prompts from then on; earlier prompts show "account unknown". Running one config folder per subscription (`CLAUDE_CONFIG_DIR=~/.claude-work claude`) keeps the labels exact even while Code Tycoon is off.

## Checks

- `npm run gate`: syntax check of the server, type check (Vite's build does not), unit, regression and server smoke tests. Shipping, `npm publish` and CI all require it to pass
- `npm test [-- <name>]`: the tests alone (`test/`, Node's built-in runner, in a throwaway home)
- `PID=<project path> node scripts/probe.mjs probe-out [--full-replay]`: screenshots at 1280 and 1920, fps, console errors, full-history replay (needs Chrome installed)
- `node scripts/live-test.mjs <git repo>`: two real sessions edit one file; expects the collision alert

## License

[AGPL-3.0](LICENSE). You can use, change and share it freely. If you run a modified version as a service for other people, you must publish your changes under the same license.

Code Tycoon is an independent project, not made or endorsed by Anthropic. Claude and Claude Code are trademarks of Anthropic.
