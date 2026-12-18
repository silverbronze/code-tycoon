# Prompt box: design (step 2)

Follows `docs/prompt-box-audit.md`. Goal: every prompt box is a `contenteditable` div, as on
ChatGPT and claude.ai, so no phone shows its passwords / cards / addresses bar over the
keyboard, while the rest of the app keeps working with as few changes as possible.

## One module: `web/src/promptbox.ts`

```ts
export type PromptBox = HTMLDivElement & {
  value: string;                 // plain text, '\n' between lines
  placeholder: string;           // drawn by CSS from data-placeholder
  selectionStart: number; selectionEnd: number;
  setSelectionRange(s: number, e: number): void;
  select(): void;
};
export const PROMPT = '[data-prompt]';            // selector for "a prompt box"
export const TYPING = 'textarea, input, select, [data-prompt]'; // "the user is typing here"
export function promptBox(attrs: Record<string, any>): PromptBox;
export function isPromptBox(x: unknown): x is PromptBox;
export function insertText(box: PromptBox, text: string): void; // at the caret, keeps undo
export function focusEnd(box: PromptBox): void;               // caret after the last word
```

`promptBox()` takes the same attributes the boxes pass to `h('textarea', …)` today (`class`,
`data-k`, `aria-label`, `placeholder`, `rows`, `onkeydown`/`oninput`…), so a call site changes
from `h('textarea', {…})` to `promptBox({…})` and its type from `HTMLTextAreaElement` to
`PromptBox`. Everything else (`box.value = ''`, `box.value.trim()`, `selectionStart`) keeps
working, because the element itself gets those properties (`Object.defineProperties`).

### The element

```html
<div data-prompt contenteditable="plaintext-only" role="textbox" aria-multiline="true"
     aria-label="…" aria-placeholder="…" data-placeholder="…" data-empty tabindex="0"
     spellcheck="true" autocapitalize="sentences" enterkeyhint="enter" class="bd-text …"></div>
```

- `plaintext-only` (Chrome, Safari, Firefox 136+): paste comes in as plain text and Enter
  breaks the line without `<div>`/`<b>` markup. Where it isn't supported (the property reads
  back as something else), fall back to `contenteditable="true"` plus our own `paste`
  (`text/plain` only) and Enter (`insertLineBreak`) handlers.
- CSS: `white-space: pre-wrap; overflow-wrap: anywhere; overflow-y: auto; max-height` as each
  class has now; `[data-prompt]:focus-visible` keeps the current focus look.
- `enterkeyhint="enter"`: the phone's key says Return, since Enter adds a line.

### Text in and out (`prompttext.ts`, pure, tested in node)

- `textOf(raw)`: what `innerText` gives → our value: `\r\n` → `\n`, no-break spaces → spaces,
  the lone trailing `\n` Chrome leaves after a `<br>` dropped. An empty box (`<br>` only) is `''`.
- `value` setter: `textContent = v`, then `data-empty` is updated and, if the box has focus,
  the caret goes to the end. It sends no `input` event (as a textarea doesn't); callers that need
  one already dispatch it (`chat.ts put()`).
- `selectionStart/End`: offsets in `value`, counted by walking the text nodes up to the
  selection's ends (`offsetsOf()` / `rangeAt()`); `setSelectionRange()` does the reverse. Used by
  the caret restore after redraws (`board.ts:381`).
- `insertText()`: `document.execCommand('insertText')` when the box has focus (undo works),
  else append to `value`.

### Empty state and placeholder

- `data-empty` is on while `value === ''`, updated on `input` and by the setter.
- Placeholder: `[data-prompt][data-empty]::before { content: attr(data-placeholder); color:
  var(--muted); pointer-events: none; }`. The `placeholder` property reads/writes
  `data-placeholder` + `aria-placeholder`, so the suggestion code (`has-sug`) works unchanged.
- Every `:placeholder-shown` rule becomes `[data-empty]` (`board.css:199-205`, `phone.css:170`,
  `styles.css:316-318`): the send button still turns black by CSS alone, with no redraw.
- `styles.css` hides placeholders while a box has focus; the same rule for
  `[data-prompt]:focus::before`, with the `has-sug` override kept.

### Send key

Unchanged: `enterSends()` from `enter.ts` (Ctrl/Cmd+Enter sends, Enter adds a line, nothing
sends while composing). `promptBox()` doesn't add it itself; the boxes pass it as today, so
`test/enter.test.mjs` keeps checking each one (it learns `promptBox(` beside `h('textarea'`).

### Size

- No measuring: the div grows by itself with its text up to its CSS `max-height`, then scrolls.
  `autoGrow()` / `refit()` become no-ops for prompt boxes (kept for the textareas that stay).
- Desktop keeps the corner drag (`resize: vertical` under `pointer: fine`); `keepSize()` reads
  the div's `style.height` as it does a textarea's. Touch: no grip, as in ChatGPT.

### Redraws (`morph()` in util.ts) — the one real trap

`morph` compares `outerHTML`. A textarea's text is not in it, a div's is: a redraw that draws a
new empty box would see a "changed" box and replace the one being typed in (text, caret and
focus lost). So `sig()` treats a prompt box as closed: it compares the box's attributes only,
never its children, and ignores `data-empty` / `data-placeholder` changes it made itself.
`patch()` never goes inside one. Test: a node test with a fake DOM is too much; covered by the
UI gate's `*-send` scenes and a new rule (type, wait for a live redraw, text still there).

### Attachments, drafts, motion and the rest

- `attach.ts`: `HTMLTextAreaElement` → `PromptBox` in `promptOf`, `clearFiles`, `attachFiles`,
  `attachButton`; the delegated `paste`/`drop` listeners match `PROMPT` too. Files still win over
  text in a paste.
- `drafts.ts` / `keepDraft`: strings only, no change.
- `motion.ts copy()`: clone already holds the text; drop the `.value` copy for prompt boxes.
  `motion.ts:348` and `heldBy()` (a drag in a box holds redraws) learn `PromptBox`.
- `busy.ts:178/238`, `cityview.ts:490`, `pull.ts:40`: use `TYPING` / `PROMPT` instead of
  `textarea`.
- `NO_FILL` attributes are still set (harmless; password managers' own extensions read them).

## Which boxes change

New task (home, `board.ts:212`), project's new task (`phone.ts:248`), foot box of a session
(`chat.ts:86`) and of a task (`fillFoot`), message to a running task (`board.ts:1599`), follow-ups
and notes (`board.ts:799, 1000, 1530`), answers (`board.ts:1168`), the file page's box
(`docpage.ts:46`), "do this instead" on permission cards (`permcard.ts:102`).

Stay textareas: ship steps (`board.ts:1222`), the editable command (`permcard.ts:124`), the
domain map's box (desktop, multi-line placeholder). They are code or lists, not prompts.

## Tests and gate

- `test/prompttext.test.mjs`: `textOf()` cases (empty `<br>`, trailing newline, CRLF, nbsp),
  offset ↔ text round trip on a fake node list.
- `test/enter.test.mjs`: also scans `promptBox(` calls.
- `test/nofill.test.mjs`: every prompt box is a `promptBox()` (no `h('textarea'` left in the
  boxes listed above).
- `test/boxsize.test.mjs`: drag rule for `PromptBox`.
- `scripts/ui.mjs`: `ready: 'textarea'` → `[data-prompt]`, `send: '.tp-box [data-prompt]'`
  (Playwright's `fill()` works on contenteditable); `test/ui/checks.js` `CONTROL` adds
  `[data-prompt]`. New scene: type in the home box, let a live redraw pass, text and focus kept.

## Found while building (step 3)

- After Enter at the end, Chrome keeps a filler `\n` at the end of the text node so the caret can
  stand on the new line: `textOf()` drops one trailing `\n` of a last text piece.
- `insertText` with a `\n` makes `<div>` lines even in plaintext-only: a paste goes in line by line
  (`insertText` + `insertLineBreak`).
- Playwright's `inputValue()` throws on a div; the gate reads `.value` with `$eval`.

## Limits

- The gate can't see a phone keyboard: whether the iPhone bar is gone is checked by the user on
  a real iPhone after the ship.
- Setting `value` from code clears undo history (as ChatGPT's "use suggestion" does too).
