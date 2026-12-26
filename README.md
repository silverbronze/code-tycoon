<p align="center"><img src="brand/logo.svg" alt="Code Tycoon" width="360"></p>

<p align="center"><b>Free, open-source analytics for your Claude Code, Codex, Gemini CLI, OpenCode and Antigravity CLI sessions.</b></p>

<p align="center"><code>npx code-tycoon</code> · runs on your machine · MIT</p>

![The domain map of an open-source app: every entity is an isle, the people and systems it serves stand on the ground below](docs/media/domain.png)

Code Tycoon reads what is already on your disk: your code, its git history and the transcripts your coding agents keep. It shows what the sessions did, what they cost and what the project looks like now.

## Run it

```
npx code-tycoon
```

It needs Node 22.13 or newer. The app opens on http://127.0.0.1:4400. Pick a project to have its history read; from then on the app opens on the last one you looked at, and its name there opens the others.

## What it shows

- **Usage**: the share of your weekly plan limit, or dollars at API prices, by day, model and project.
- **Sessions**: how long they run, when you prompt, and the priciest ones.
- **Tokens and tools**: cache hits, cold resumes and oversized contexts, with what each one cost and the habit that avoids it.
- **City**: the project as a map of its architecture, with the sessions drawn on the code they touch.
- **Domain map**: the things the code deals with, how they connect, and the assumptions that no longer hold.
- **Search**: every message of every session, and a page to read any of them.

## What leaves your machine

What it reads is kept in a database in `~/.codetycoon`. Two things go out:

- **Model calls.** Titles, recaps and the names of districts are written by a small model, by themselves. The domain map, briefs and the optimizer run only when you ask. All of them go through the coding agent you already have installed, on your own account. `CODETYCOON_NO_LLM=1` turns off the ones that run by themselves.
- **Your plan's limits**, asked of Anthropic with the login Claude Code keeps on this machine.

## Work on it

```
npm install
npm run dev      # the API on :4400, the pages on :5173
npm test
npm run check    # types, tests and a build
```

## Licence

MIT. Others' work built into the pages (the fonts, three.js, GSAP and a few small parts) keeps its own licence, listed in `THIRD-PARTY-NOTICES.md`.

## The task board

Running tasks from a board, answering permissions and driving sessions from a phone are part of the managed service at [codetycoon.dev](https://codetycoon.dev).
