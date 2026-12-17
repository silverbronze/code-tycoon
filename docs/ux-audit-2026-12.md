# UX audit — December 2026

A full `ux-guide` audit of the local app as it stands after the December redesign (plain home,
sidebar and tabs, task and session pages, Analytics), plus the landing page in `site/`. Four stages:
route inventory, probe measurements, a look at every render plus the heuristics, and a check of each
finding against the source. **Everything below was fixed on 2026-12-17** (see [What was done](#what-was-done)); the findings
are kept as they were written. The fixes are listed per finding,
for a later task.

## Method & limits

- **No login exists** (single-user local app), so there was no test account to ask for. The probe
  ran against the real :4400 data through a read-only proxy: every POST/PUT/PATCH/DELETE and every
  `GET /api/suggest/*` (a paid model call) was refused. Probe runs used `--no-interact`.
  **State changes issued: 0.** 12 suggestion requests were blocked, so the suggested follow-up was
  never shown. Nothing was created or changed, so there is nothing to clean up, and no session
  file or credential was kept.
- **Routes.** There is no crawler for hash routes, so the list comes from the router
  (`main.ts`, `routes.ts`, `analytics.ts`). Every route carries a dummy `?a=` query so each load
  is a full page load. `<pid>` stands for the encoded project id, `<sid>` for a session id.
  - Home `#/`, project page `#/p/<pid>`, session page `#/p/<pid>/chat/<sid>`, a finished task
    `#/task/<id>`: 375, 390, 768 and 1280 px.
  - Analytics (5 tabs) and the city `#/p/<pid>/city`: 768 and 1280 only. A phone stays on the
    home page for these addresses (`PHONE_MQ`), so 375/390 would only render the home again.
  - **Fixtures for states the real data didn't have** (the proxy added fake tasks to
    `/api/board` and one permission request to `/api/perms`): a task with a decision and a
    secret question, a failed task, a 3-step task running step 2, an unrouted task, and a
    command permission card on the home. Rendered at all four widths.
  - **An empty install** (no projects, no tasks, no sessions): the home at all four widths.
  - **Landing page** `site/` served locally: `/`, `/privacy/`, `/terms/` at all four widths.
- **Not covered:** the city's schematic and domain layers beyond the one the city opened on,
  popups (model picker, permission mode menu, settings, history, stop confirmation), the search
  results list, the phone pull-to-restart, voice, and Codex/Gemini sessions on the session page.
- **Probe limit:** app pages scroll inside their own panes, so the whole-page renders show one
  screen per page. Lower parts of Analytics were judged in the live app. The landing page is
  taller than Chrome's capture limit (9022 px at 1280, 14046 at 375), so the stitched render
  repeats the hero after "Code Tycoon compared". This is a capture artifact: the source has one
  hero, and the real page ends with the closing CTA and footer, judged from viewport screenshots.
- **Timeouts:** five renders timed out on the first run (the server was busy) and were
  re-run alone with a 30 s timeout. All 64 route × width renders were taken and judged.
- **Readings ruled artifacts.** These are listed so it is clear the numbers were checked too:
  - Contrast 1.35:1 on the conversation's state lines (`.cv-state`: "Live · …", "Failed · …",
    "Needs you · …", "Pick project · …") and 1.16:1 on "1 failed", measured against `#808080`.
    The rail behind each item is a background image, which the probe reads as mid-grey. In the
    renders the text is `#6b6b6b` and `#c74e39` on white, which passes. This applies to `/?a=task#/task/<id>`,
    `/?a=fail#/task/fxfail`, `/?a=ask#/task/fxask` and `/?a=unrouted#/task/fxunrouted`.
  - The `Domain` layer tile's contrast on `/?a=city#/p/<pid>/city` (3.95:1 against the
    thumbnail's average) and its compass tooltip-only flag: both were dismissed in November and
    are unchanged.
  - Landing page `/` collisions: the H1's two spans overlap by 7 px (tight line-height,
    nothing hidden), and the FAQ's closed `<details>` answers are measured while hidden. Neither
    shows in any render.
  - Infinite animations on the app routes are the running labels (`vz-beat`), the needs-you rows'
    `vz-call`, the working-status drawing (`th-*`) and the city's live dots. All are intended
    status signals, and every route passed the `prefers-reduced-motion` check. Infinite animations
    were flagged on `/?a=home#/`, `/?a=project#/p/<pid>`, `/?a=chat#/p/<pid>/chat/<sid>`,
    `/?a=task#/task/<id>`, `/?a=fxhome#/`, `/?a=emptyhome#/`, `/?a=steps#/task/fxsteps`,
    `/?a=sessions#/analytics/sessions`, `/?a=projects#/analytics/projects` (the blinking live
    dot) and `/?a=city#/p/<pid>/city`. All of them are dismissed for this reason.
  - Skip link missing on the desktop routes: the desktop pages have a sidebar `nav` before
    `main`. Judged under F-14 below, not dismissed.
- **Squint test:** run on home, task with questions, finished task, Analytics usage, city, a
  session, and the landing page, at 375 and 1280, with a heavy blur.
- One evaluator. A second look at the High and Medium findings is recommended.

### Page goals assumed (not confirmed: the run is unattended)

- Home: give any project a task, and see at once what needs you.
- Task page: follow one task and answer it.
- Session page: read a session and send its next prompt.
- Analytics: see how usage, sessions and projects are going. Each tab answers its own question.
- City: see the project's code and the sessions working in it.
- Landing page: get a developer to press Start free.

## Visual pass

Fold budget (V3). Phone home: the task box starts right under a 60 px header. Task page at 375:
the conversation starts at 70 px, and the message box at the foot takes about 215 of 812 px.
Analytics: each tab's own content starts at about 280 px at 1280 and 350 px at 768 (F-06).
Landing page: the H1 starts at about 90 px at 375.

| Route | Viewport | Verdict |
|---|---:|---|
| `/?a=home#/` | 375 | clean |
| `/?a=home#/` | 390 | clean |
| `/?a=home#/` | 768 | clean |
| `/?a=home#/` | 1280 | F-05, F-07 |
| `/?a=project#/p/<pid>` | 375 | F-10 |
| `/?a=project#/p/<pid>` | 390 | F-10 |
| `/?a=project#/p/<pid>` | 768 | F-10 |
| `/?a=project#/p/<pid>` | 1280 | F-05, F-10 |
| `/?a=chat#/p/<pid>/chat/<sid>` | 375 | clean |
| `/?a=chat#/p/<pid>/chat/<sid>` | 390 | clean |
| `/?a=chat#/p/<pid>/chat/<sid>` | 768 | F-09 |
| `/?a=chat#/p/<pid>/chat/<sid>` | 1280 | F-08, F-09 |
| `/?a=task#/task/<id>` | 375 | clean |
| `/?a=task#/task/<id>` | 390 | clean |
| `/?a=task#/task/<id>` | 768 | F-02 |
| `/?a=task#/task/<id>` | 1280 | F-04, F-08 |
| `/?a=usage#/analytics/usage` | 768 | F-06, F-12 |
| `/?a=usage#/analytics/usage` | 1280 | F-04, F-06, F-12 |
| `/?a=sessions#/analytics/sessions` | 768 | F-01, F-04, F-06 |
| `/?a=sessions#/analytics/sessions` | 1280 | F-01, F-04, F-06 |
| `/?a=llm#/analytics/llm` | 768 | F-04, F-06 |
| `/?a=llm#/analytics/llm` | 1280 | F-04, F-06 |
| `/?a=projects#/analytics/projects` | 768 | F-06, F-12 |
| `/?a=projects#/analytics/projects` | 1280 | F-06, F-14 |
| `/?a=backup#/analytics/backup` | 768 | F-06 |
| `/?a=backup#/analytics/backup` | 1280 | F-06 |
| `/?a=city#/p/<pid>/city` | 768 | F-13 |
| `/?a=city#/p/<pid>/city` | 1280 | F-03 |
| `/?a=fxhome#/` | 375 | F-11 |
| `/?a=fxhome#/` | 390 | F-11 |
| `/?a=fxhome#/` | 768 | F-15 |
| `/?a=fxhome#/` | 1280 | F-15 |
| `/?a=ask#/task/fxask` | 375 | clean |
| `/?a=ask#/task/fxask` | 390 | clean |
| `/?a=ask#/task/fxask` | 768 | F-02 |
| `/?a=ask#/task/fxask` | 1280 | F-15 |
| `/?a=fail#/task/fxfail` | 375 | F-16 |
| `/?a=fail#/task/fxfail` | 390 | F-16 |
| `/?a=fail#/task/fxfail` | 768 | F-02, F-16 |
| `/?a=fail#/task/fxfail` | 1280 | F-16 |
| `/?a=steps#/task/fxsteps` | 375 | F-17 |
| `/?a=steps#/task/fxsteps` | 390 | F-17 |
| `/?a=steps#/task/fxsteps` | 768 | F-02, F-17 |
| `/?a=steps#/task/fxsteps` | 1280 | F-17 |
| `/?a=unrouted#/task/fxunrouted` | 375 | clean |
| `/?a=unrouted#/task/fxunrouted` | 390 | clean |
| `/?a=unrouted#/task/fxunrouted` | 768 | F-02 |
| `/?a=unrouted#/task/fxunrouted` | 1280 | F-15 |
| `/?a=emptyhome#/` | 375 | clean |
| `/?a=emptyhome#/` | 390 | clean |
| `/?a=emptyhome#/` | 768 | clean |
| `/?a=emptyhome#/` | 1280 | F-07 |
| `/` (site) | 375 | S-01, S-03 |
| `/` (site) | 390 | S-01, S-03 |
| `/` (site) | 768 | S-02 |
| `/` (site) | 1280 | S-01, S-02 |
| `/privacy/` | 375 | clean |
| `/privacy/` | 390 | clean |
| `/privacy/` | 768 | clean |
| `/privacy/` | 1280 | clean |
| `/terms/` | 375 | clean |
| `/terms/` | 390 | clean |
| `/terms/` | 768 | clean |
| `/terms/` | 1280 | clean |

## Findings — app

**F-01 · High.** Analytics → Sessions, "Open now": every session the board started is listed by
the board's own wrapper prompt ("You are working on a task from the user's task board. You run
unattended…"). All rows read the same, so none can be told apart. On this machine that was every
open session.
Heuristic: #6 Recognition rather than recall; #2 Match with the real world. Evidence: visual, on
`/?a=sessions#/analytics/sessions` at 768 and 1280.
Source: `overview.ts:166` shows `s.title || s.prompt`. A board session has no title yet, and its
prompt is the wrapper. The session already carries `task` (its board task id).
Fix: show the task's own words (as the sidebar does), or strip the wrapper the way
`server/boardprompt.mjs` does for conversations.

**F-02 · Medium · Bug · fixed 2026-12-17 (the UI gate checks it).** The message box of every task page at 768 px: the model picker shrinks to
a 41 px bar button that wraps under the row, and the docked mic overlaps it and the permission
switch. Measured in the live page: the mic (`.vc.docked`) is at x 307–341, y 930, and the model
button (`.mp-btn`) is at x 277–318, y 951.
Heuristic: Visual pass · V4 alignment, V6 text fit; #3 User control (the overlapped button is
hard to hit). Evidence: visual + DOM, on `/?a=task#/task/<id>`, `/?a=ask#/task/fxask`,
`/?a=fail#/task/fxfail`, `/?a=steps#/task/fxsteps` and `/?a=unrouted#/task/fxunrouted` at 768.
Source: the task page's footer row (`.tp-opts`, `.vc-slot`, `.tp-acts`; `taskpage.css` /
`board.css` `.bd-next-row`) wraps freely, and the mic slot isn't part of the wrap. The column
is about 460 px wide beside the sidebar. Phones (one column) and 1280 are fine.

**F-03 · Medium · Bug.** City view at 1280: the header runs past the right edge. Its contents are
1285 px wide in a 1256 px bar. "Fit the map" ends at x 1298 on a 1280 screen, and the rotate
buttons sit at the edge.
Heuristic: #3 User control; Visual pass · V6. Evidence: visual + DOM on `/?a=city#/p/<pid>/city`.
Source: November's F-02 drops controls only at ≤760 px. The header has since gained Health,
History, the alert bell and Uncommitted.
Fix: wrap or fold the lower-priority chips (rotate, colour) below about 1360 px.

**F-04 · Medium · the 12 px floor fixed 2026-12-17 (the UI gate checks it; body text is as it was).** Text under the 12 px floor is back. This undoes November's F-05 fix:
- the state pills in the sidebar and in search results: 11 px (`sidebar.css:16`, `chatsearch.css:18`);
- the Analytics table headers and state tags: 11 px (`styles.css:317`, `:328`);
- the chart tick labels: 10.5 px (`styles.css:357`; the session-length buckets "10–30 min" and
  "30 min–1 h" also touch: a jammed-together text collision on `/?a=sessions#/analytics/sessions` at 768);
- "Show more": 11.5 px (`conv.css:25`);
- the send tip: 11.5 px (F-05).

Body text is also under 14 px in several places: 12.5–13 px coaching paragraphs on LLM workings
(small body text on `/?a=llm#/analytics/llm`), the 13 px tab intros (`.an-about`) and Backup
lines (`/?a=backup#/analytics/backup`, `/?a=usage#/analytics/usage`,
`/?a=projects#/analytics/projects`), the task and session conversation at 1280
(`/?a=task#/task/<id>`, `/?a=chat#/p/<pid>/chat/<sid>`), and the setup card's list item on the
home (`/?a=home#/`, `/?a=fxhome#/`, `/?a=emptyhome#/`, at 13 px).
Heuristic: type floor (12 px absolute, 14 px body). Evidence: measured on every desktop route
(tiny text and small body text counts), source above.
Fix: one sweep back to 12 px for labels and 14 px for body text, plus a test in `test/` that greps
the CSS for sizes under 12 px, so it can't come back a third time.

**F-05 · Medium.** The "Ctrl+Enter to send" hint is `#9b9b9b` on `#f6f6f6`, 2.57:1 at 11.5 px.
It sits on every desktop prompt box: `/?a=home#/`, `/?a=project#/p/<pid>`,
`/?a=chat#/p/<pid>/chat/<sid>`, `/?a=task#/task/<id>`, the Analytics ask box, and the fixture task pages.
Heuristic: contrast floor 4.5:1 (tier 1). Source: `styles.css:1001`.
You asked for a small light grey note (2026-12-16). It can stay small and quiet and still be
readable: `#6b6b6b` at 12 px is 4.9:1 on `#f6f6f6`.

**F-06 · Medium.** Analytics: every tab opens with the same ask box and three "Try:" chips, about
170 px tall. Each tab's own content starts about 280 px down at 1280 and 350 px at 768. On
Sessions and Backup, the thing the tab is named after starts a third of the way down the screen,
under a box that is the same on every tab.
Heuristic: Visual pass · V3 fold budget; #8 Aesthetic and minimalist. Evidence: visual, every
Analytics route at both widths.
Fix: fold the box to one line until it is focused, or put it under each tab's numbers.

**F-07 · Medium.** Desktop home at 1280 has no focal point. In the squint test the black pills in
the sidebar and the setup card's "Turn on" come out first. The task box (pale outline on white)
and "Add task" come later, though they are the page's goal. On the phone the order is right:
"Add task" comes out first. Seen on `/?a=home#/` and `/?a=emptyhome#/` at 1280.
Heuristic: Visual pass · V5 hierarchy (squint); #8. Evidence: visual (squint at heavy blur).
Fix: give the desktop task box the phone's weight (a full-width black Add task, or a darker
border), and make the setup card's "Turn on" secondary.

**F-08 · Medium.** Reading measure on the desktop task and session pages: the conversation runs
the full width of the pane, about 1200 px and 180–190 characters per line at 1280, with 13 px
text. Long reports are hard to follow from one line to the next. Seen on `/?a=task#/task/<id>`
and `/?a=chat#/p/<pid>/chat/<sid>`.
Heuristic: tokens-and-visuals · Reading measure; Visual pass · V6. Evidence: visual.
Fix: cap the conversation column at about 70–80ch (around 720 px) and centre it, as Claude Code's
panel does.

**F-09 · Low.** The session page shows two different controls named "Continue" at once: the send
button and the middle option of "Auto | Continue | Fresh + brief". Measured as a duplicate control
on `/?a=chat#/p/<pid>/chat/<sid>` at 768 and 1280. They mean "send" and "how to send".
Heuristic: #4 Consistency.
Fix: the send button says "Send" (or "Send · Continue"), so the mode only names the mode.

**F-10 · Low.** One state, three looks: "Running" as a rounded sentence-case pill on the home and
in the sidebar, "RUNNING" as a square upper-case tag on the project page, and "WORKING" in
Analytics → Sessions.
Heuristic: #4 Consistency. Evidence: visual, on `/?a=project#/p/<pid>` at every width.
Fix: use one `bd-state` pill everywhere, with one word for it.

**F-11 · Low.** The permission card on a phone says "Esc to cancel" (there is no Esc key on a
touch screen), and its command box clips the command's second line mid-glyph at 375 and
390 px. Seen on `/?a=fxhome#/`.
Heuristic: #2 Match with the real world; Visual pass · V6. Source: `permcard.ts:106`; `.pm-code`.
Fix: drop the Esc note under `pointer: coarse`, and let the command box grow to its lines.

**F-12 · Low.** The floating voice widget ("Auto ⌄" + mic) covers content at the bottom right of
Analytics: the last tick of the usage chart at 1280, and at 768 the "wait" tile of the weekly
comparison and a project card's "synced". This is November's F-06 again, on a new page. Seen on
`/?a=usage#/analytics/usage` and `/?a=projects#/analytics/projects`.
Heuristic: #3 User control. Fix: the same bottom padding the old overview had.

**F-13 · Low.** The city opened on a spinner ("Building the city…"), and it was still spinning
when the probe took its picture about 8 s in, at 768 (`/?a=city#/p/<pid>/city`). This is one
sample, not a timing. The app's own rule is no spinners, only skeletons.
Heuristic: #1 Visibility of system status. Source: `cityview.ts:122`.

**F-14 · Low.** Accessibility leftovers:
- unnamed fields with a placeholder only: the session page's prompt box (`textarea.ch-input`,
  `/?a=chat#/p/<pid>/chat/<sid>`), the project page's task box (`textarea.ph-text`,
  `/?a=project#/p/<pid>`), and the city's search (`input.search`, `/?a=city#/p/<pid>/city`);
- the project cards' Rename and Stop tracking buttons are hover-only for mouse users
  (`/?a=projects#/analytics/projects` at 1280; November fixed only touch and focus);
- no skip-to-content link before the desktop sidebar: keyboard users tab through every sidebar
  row before reaching a page. Seen on every desktop route (`/?a=home#/`, `/?a=project#/p/<pid>`,
  `/?a=chat#/p/<pid>/chat/<sid>`, `/?a=task#/task/<id>`, `/?a=fxhome#/`, `/?a=ask#/task/fxask`,
  `/?a=fail#/task/fxfail`, `/?a=steps#/task/fxsteps`, `/?a=unrouted#/task/fxunrouted`,
  `/?a=emptyhome#/`).

Heuristic: accessible names; signifiers; WCAG 2.4.1.

**F-15 · Low.** Contrast on the pink "Needs you" rows in the sidebar: the age ("12m ago",
`#6b6b6b`, 12 px) is 4.05–4.45:1 on the pink fill. The "Failed" pill (red on `#ededed`, 11 px) is
4.47:1. Seen on `/?a=fxhome#/`, `/?a=ask#/task/fxask`, `/?a=fail#/task/fxfail`,
`/?a=unrouted#/task/fxunrouted`, and the city's "untested" tag (`/?a=city#/p/<pid>/city`, 4.47:1).
Heuristic: contrast floor. Fix: the age in `--text` on pink rows; `#b01d23` for the red pill text.

**F-16 · Low.** A failed task says why in one grey line with a small red dot ("Failed · The run
ended before it finished: the usage limit was reached."). It has the same weight as a "Live"
line, and it doesn't say when the limit resets. Recovery is good: the box below offers Continue
with an optional note. Seen on `/?a=fail#/task/fxfail`.
Heuristic: #9 Recognize and recover from errors.

**F-17 · Low.** A task working in steps shows only "step 2 of 3: Propose a layout with groups".
The plan's three steps and what is done are in Details (`board.ts:1368`, `:1397`) or in a
tooltip on the dots. Seen on `/?a=steps#/task/fxsteps`.
Heuristic: #1 Visibility of system status; #6 Recognition.
Fix: show the plan as a short checklist under the prompt while the task runs.

**Small things (no finding).** Desktop touch targets: the probe counts 6–33 targets under 44 px on
every desktop route (`/?a=home#/`, `/?a=project#/p/<pid>`, `/?a=chat#/p/<pid>/chat/<sid>`, `/?a=task#/task/<id>`,
every Analytics tab, `/?a=city#/p/<pid>/city`, and every fixture route). These are 26–36 px chips
for a mouse, which November's F-12 kept dense on purpose. Touch widths are measured separately.
The same goes for the small targets on `/?a=usage#/analytics/usage`, `/?a=sessions#/analytics/sessions`,
`/?a=llm#/analytics/llm`, `/?a=projects#/analytics/projects` and `/?a=backup#/analytics/backup`
at 768 (the range buttons and the 34 px voice button), `/?a=emptyhome#/` at 768/1280, and the
inline text links on `/privacy/` and `/terms/`.
At 375/390 the session page (`/?a=chat#/p/<pid>/chat/<sid>`) still has 30–32 px targets (mode
button, git chip, permission switch), the finished task page (`/?a=task#/task/<id>`) has the
"Show more" button and folds, the project page (`/?a=project#/p/<pid>`) has the 40 px History
chip, and `/?a=fxhome#/` and `/?a=fail#/task/fxfail` have the 25 px "Bypass permissions from here
on" link and 34–42 px text boxes. These belong in F-12's touch sweep, Low.

## Findings — landing page (`site/`)

**S-01 · Medium.** The hero's "Start free" is a white pill with a small black arrow (4.49:1 per
the probe, over the page's gradient). In the squint test at 375 the yellow tweet banner and the
photo come out before it. The black "Start free" in the nav, 385 px above, is stronger, so the
page asks twice and the louder one is the smaller (a duplicate control on `/`).
Heuristic: Visual pass · V5; #8. Fix: make the hero button the black one.

**S-02 · Low.** Footer: 26 "Featured on" directory badges in mixed sizes, colours and shapes,
in ragged rows (the last row is three badges on the left), then a loose row of five text links.
It is the only multi-colour part of a black-and-white page, and the last thing a reader sees.
Heuristic: Visual pass · V2/V4; #8. If the badges must stay for the backlinks, one even
monochrome row (or a "Listed on" page) keeps the links.

**S-03 · Low.** The logo marquee clips logos mid-word at both edges, and its 14 logo links are
named only by `title` (tooltip-only). Two links on `/` have no accessible name (the nav's GitHub
icon and the setup.txt link). The probe counts 50 small targets on `/` (footer links 26–47 px
wide, badges 32 px tall) and 11 px text in the product mock-ups (state chips and plan badges),
which are illustrations. The © line is 12 px. The marquee stops under reduced motion.

## What was done

| Finding | Fix |
|---|---|
| F-01 | A session the board runs is listed by its task's words (`asListed()` in board.mjs) |
| F-02 | Under 1000 px the pickers of a task's message box have a line of their own |
| F-03 | The rotate buttons leave the city's header under 1400 px (Q and E still turn it) |
| F-04 | No words under 12 px, explanations and conversations at 14 px (`test/look.test.mjs` guards the floor); the bar label is "30–60 min" |
| F-05 | The send hint is 12 px in `--dim` |
| F-06 | Analytics' ask box is one line until it is used |
| F-07 | The task box has the strongest border and a larger button; the setup card's buttons are secondary |
| F-08 | Task and session pages are a 760 px column |
| F-09 | The session page's button says "Send", or "Start fresh" when that is what it does |
| F-10 | One pill for every state, and work under way is "Working" everywhere |
| F-11 | No "Esc to cancel" on touch; the command box grows to the whole command |
| F-12 | The mic sits in Analytics' header |
| F-13 | The city opens on a placeholder, not a spinner |
| F-14 | The three boxes have names, "untrack" is always visible, and the first Tab offers "Skip to the page" |
| F-15 | Darker words on the pink rows and a darker red (`--red-ink`) on pale red |
| F-16 | "Failed" stands out in red and its reason is in full black. The limit's reset time is shown only when the run's own error names it |
| F-17 | A task with steps shows its plan above the message box until it is done |
| S-01 | The hero's button is black |
| S-02 | The directory badges are an even grid in grey, in colour under the pointer |
| S-03 | The product mock-ups' words are 12 px. The logo links keep their images' alt text as names, and the strip still fades at its edges: on a second look neither needed a change |

The session page and the city's loading screen were looked at afterwards, which found five more
things, fixed on the same day: an older session's tab read "Session" instead of its name; the line
that says where a prompt goes was cut off after a few words (on the desktop it has a line of its own now); the
city's loading screen had no way back; a city that failed to load showed the request's address and
nothing to press (now the reason, and "Try again"); its placeholder was lines of text (now a row of
houses, kept in place while the numbers count). The UI gate has both screens as scenes.

Found on the way: git's icon was a filled blob at 16 px; it is now a line-drawn branch, like the
other icons.

## Good

- Nothing scrolls sideways on any route at any width (the city header's overflow is inside its bar).
- The phone home has one clear goal: the task box comes first and "Add task" pops first in the
  squint test. Its controls are all 44 px or more (0 small targets at 375).
- Red is still only for what needs you. Questions show as cards with their options as buttons, and
  the message box says which question it answers ("Answering: Which address…").
- A failed task offers its own way out (Continue, with an optional note).
- The empty install reads well: "Nothing runs right now. Write a task above to start one."
- Every route respects `prefers-reduced-motion`.
- The landing page's privacy and terms pages are clean at every width.

## Cross-verification

Every measured finding was traced to its declaration (file and line above). The two layout bugs
(F-02, F-03) were measured again in a live browser after the probe, with element positions. The
source-derived points were checked against the renders: F-01's titles, F-13's spinner, F-14's
hover-only buttons and F-17's Details-only plan. The contrast readings ruled artifacts are listed
under Method. No finding was withdrawn after verification.
