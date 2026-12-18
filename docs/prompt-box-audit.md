# Prompt boxes: today vs ChatGPT / claude.ai

Step 1 of "rebuild it the way ChatGPT and Claude does" (2026-12-18). The task is about the
prompt boxes (the box you write a task or a message in), not the rest of the app.

## Why rebuild

Every prompt box is a `<textarea>`. On a phone, iOS Safari shows its password / card /
address bar over the keyboard for a textarea, and no HTML attribute turns that off (Apple
forums 816125, WebKit 190564). Chrome on Android was handled earlier (`noFill()`, one-line
inputs became `type=search`), but the textareas still have the bar on iPhones.
ChatGPT and claude.ai write in a `contenteditable` div (ProseMirror / TipTap), which the
browser never treats as a form field, so the bar doesn't show.

## The boxes that count

| Box | Where | Code |
|---|---|---|
| New task (home, desktop + phone) | `BoardPanel.text` | `board.ts:212` |
| New task for a project (phone) | `PhoneProject.text` | `phone.ts:248` |
| Foot box of a task page / session page | `fillFoot()`, `chat.ts:86` | `foot.ts`, `chat.ts` |
| Message a running task, follow-ups, answers to questions | `.bd-ans` | `board.ts:799, 1000, 1168, 1530, 1599` |
| Write about a file | `docpage.ts:46` | |
| Permission card "do this instead" | `permcard.ts:102` | |

Left as textareas on purpose: ship-step editors (`board.ts:1222`), the editable command
(`permcard.ts:124`), the domain map's "what next" box (desktop only). They are one item per
line or code, not prompts.

## What differs from ChatGPT / claude.ai

1. **Element.** Ours: `<textarea>`. Theirs: `contenteditable` div → no autofill bar on any phone,
   no native resize grip, no form-field heuristics.
2. **Placeholder.** Ours: the `placeholder` attribute, and the send button turns black by CSS on
   `:placeholder-shown` (`board.css:199-205`, `phone.css:170`, `styles.css:316-318`), suggestions
   use `textarea.has-sug::placeholder`. Theirs: a `data-placeholder` drawn by `:empty::before`.
   Every one of those CSS rules has to move to an `[data-empty]` / `:empty` test.
3. **Growing.** Ours: `autoGrow()` measures `scrollHeight`, sets `style.height`, plus a corner
   drag kept by `keepSize()` (`util.ts:210-258`). Theirs: the div grows by itself up to a
   `max-height`, then scrolls; no drag. Most of `autoGrow`/`keepSize`/`refit` goes away.
4. **Send key.** Ours: Ctrl/Cmd+Enter sends, Enter adds a line (the user's rule, `enter.ts`).
   Theirs: Enter sends, Shift+Enter adds a line. **Keep ours** (CLAUDE.md: don't bring
   Enter-to-send back); only the line break must be inserted by hand in a div.
5. **Reading and writing the text.** Ours: `.value` in ~40 places (`board.ts`, `chat.ts`,
   `phone.ts`, `pull.ts`), `selectionStart/End` to keep the caret over redraws (`board.ts:381`).
   Theirs: an editor object with `getText()`/`setText()`. We need one small wrapper
   (`value` getter/setter that reads `innerText`, writes plain text) so callers change little.
6. **Paste.** A textarea pastes plain text. A div pastes HTML (bold, links, pictures from a web
   page). Theirs strip it to text; ours must too (`paste` → `insertText` of `text/plain`),
   while files and screenshots still go to `attach.ts`.
7. **Attachments.** Same model already (tray of thumbnails in front of the box, words only in the
   box: `promptOf`, `clearFiles`, `attachFiles` take an `HTMLTextAreaElement`). Only the type changes.
8. **Drafts and redraws.** `drafts.ts`, `keepDraft`, `morph()` (keeps a box by `data-k`), and
   `motion.ts:274` (copies `textarea, input, select` values onto the leaving copy) read
   `.value`; they need the same wrapper.
9. **Focus / keyboard.** `busy.ts:178/238`, `cityview.ts:490`, `motion.ts:348` match
   `textarea` to know "the user is typing" — add `[contenteditable]`. `pull.ts:40` counts unsent
   words in textareas only.
10. **Phone fold.** The foot box is one line until used (`folding()` in `foot.ts`,
    `.tp-bar:not(.tp-open)`) and `.an-ask.fold` collapses on `:placeholder-shown` — same change as 2.
11. **Look.** ChatGPT / Claude: one rounded box, words on top, a row of quiet icons under them
    (attach, tools left; send right, a round arrow that darkens once there is text). Ours on the
    new-task boxes is close (icons bottom left, "Go!" pill right); the foot boxes and the
    `.bd-ans` follow-up boxes are bordered textareas with a corner grip and a separate send button.
12. **Tests and gate.** `test/enter.test.mjs` fails on a textarea without `enterSends` (must learn
    the new box), `test/boxsize.test.mjs` (6 textarea checks) and `test/nofill.test.mjs` cover
    the old element, `scripts/ui.mjs` waits on `ready: 'textarea'` in ~10 scenes and sends via
    `.tp-box textarea`.

## Not different (keep)

Ctrl+Enter to send, the send-tip note, attachments as a tray, mic / Attach / Terminal icons,
suggestions in the empty box with "Use this suggestion" under it, drafts per tab.

## Size

About 15 files in `web/src`, 4 CSS files, 3 tests and the gate scenes. Doable as one change if
every box goes through one new module (`promptbox.ts`: make, get/set text, empty state,
paste, Enter handling) and the rest of the code only talks to it.
