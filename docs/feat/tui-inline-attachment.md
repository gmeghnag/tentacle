# feat/tui-inline-attachment — the image as a token inside the input

> **Status:** execution
> **Branch:** `feat/tui-inline-attachment`
> **Size:** M · **Blast:** cross-module · **Suited:** ergo + standard Review
> **Changelog:** `changelog.d/tui-inline-attachment.changed.md` — one bullet; never `CHANGELOG.md` (AGENTS §10).

## Context

*— ergo, 2026-12-22*

Owner (2026-12-22): «quella molletta così non mi piace, preferisco che l'immagine
compaia nel testo dove si typa tra parentesi quadre, es [Screenshot ...]». The
owner chose mockup variant **A** (`.tentacle/mockups/tui-inline-attachment/`,
`CHOSEN.txt`: `CHOSEN: A`). Today an attached image is a separate row above the
input (`  📎 <name> <size>`, `packages/tui/src/AppView.tsx:273-281`); the new
behaviour is a token **inside** the input text at the cursor,
`[Screenshot 17.09.08.png]`, one atomic unit.

Owner requirements:

- one Backspace/Delete removes the whole token; the cursor never lands inside it;
- it wraps whole on a narrow terminal;
- it is told apart from typed text by **brackets and weight**, never by hue alone
  (the owner is colour-blind);
- pasting a file path (or a dragged image file) makes a token at the cursor;
- on send the model gets the text with the tokens in place and the images in
  token order — no protocol change unless unavoidable;
- the upload progress leaves the 📎 row and moves to the status line;
- removing a token drops that image;
- logic in pure modules (`editor.ts` and friends), components only render.

**Repro (before, 2026-12-22):** `.tentacle/tmp/tui-inline-attachment/capture.ts`
(App + `ink-testing-library`, two screenshot paths pasted, then a sentence).
Current `main` shows the separate row and no token:

```
──────────────────────────────────────────────────────────────────────────────────────────── qwen4 ─
  📎 Screenshot 2026-11-06 at 17.09.08.png 283 KB  Screenshot 2026-11-06 at 17.11.42.png 141 KB
❯ guarda questo e dimmi cosa non va 
────────────────────────────────────────────────────────────────────────────────────────────────────
~/tentacle · ctx –/128k                                              ⏵⏵ auto-accept off (shift+tab)
```

At 52 columns the second name collapses to `+…`; the row is one more line of
input-box height. After the change the same script must show the tokens in the
input (`[Screenshot 17.09.08.png]`, `[Screenshot 17.11.42.png]`), no 📎 row, and
the token wraps whole.

## Implementation

*— ergo, 2026-12-22*

### Load-bearing assumption

A token is a **single UTF-16 code unit** (a private-use character, `U+E000`–
`U+F8FF`) in the editor buffer. `editor.ts` already edits code units: `insert`
(`editor.ts:69-88`), `deleteBack` (`:91-111`), `moveCursor` (`:113-116`) and
selection all operate on offsets, so a one-code-unit token is automatically
atomic: one Backspace/Delete removes it, an arrow steps over it, a selection can
only cover whole tokens, and the cursor can never be inside it. The visible
`[label]` is a **display expansion** in `input-view.ts`, exactly as a TAB is a
display expansion today (`TAB_WIDTH`, `input-view.ts:30-38`). No protocol field
changes: the refs already travel as a list on the user message
(`packages/protocol/src/session.ts:236-240`); only the text and the list order
change.

### Preconditions

- The editor is a pure `value + cursor + anchor` module (`editor.ts:18-29`);
  components call it through `useLineEditor` (`hooks.ts:132-195`) and `LineInput`
  only renders `inputRender` (`components/LineInput.tsx:14-53`).
- Input soft-wrap is pure and grapheme-based (`input-view.ts:55-91`), and
  `inputRender` resolves selection/cursor/segments (`input-view.ts:270-368`).
- Attachment decisions are pure in `attach-draft.ts`; `useAttachments.ts` is the
  only executor (`routeAttach` at `useAttachments.ts:196-242`, `attachCommand`
  at `:253-292`, `convertToChips` at `:294-345`, `sendWithImages` at `:363-465`).
- The attach row is rendered only by `AppView.tsx:273-281` and measured only by
  `app-layout.ts:308-314`; upload progress text is `attachRowView`'s
  (`attach-draft.ts:440-470`).
- The status bar is one row computed purely by `status-line.ts`; the component
  paints it (`components/StatusBar.tsx:173-253`).
- Session text is sent with `session.send(text, …, {attachments})` in
  `useTurnDriver.ts:1108-1126`; attachments are refs, never bytes
  (`protocol/src/session.ts:236-240`).

### Design

1. **Token alphabet — new pure `token-text.ts`.** `isTokenChar`, `tokenChar(i)`,
   `tokenChars(value)` (the markers present, in order), `removedTokenMarkers(before,
   after)`, and `expandTokenText(value, labels, {unknown})` which returns the
   display text (`[label]`), the atomic display spans and a raw→display boundary
   map. Unknown markers are kept for the editor but dropped for the model.
2. **Editor (`editor.ts`).** Word movement/deletion treats a token as one
   standalone word: a token char is a word boundary on both sides (so Ctrl+W
   from after `[A]` removes only `[A]`, and Ctrl+Arrow stops at it). Plain
   arrows/Backspace/Delete/selection already work because the token is one code
   unit.
3. **Draft (`attach-draft.ts`).** A chip/document gains `token` (its marker char)
   and `label` (short name). `withChips`/`withDocuments` assign a marker and a
   unique label: macOS `Screenshot 2026-11-06 at 17.09.08.png` →
   `Screenshot 17.09.08.png`; other names over 24 cells are middle-ellipsised
   (`diagramma-ar…v2.png`); a repeated base gets ` #2`, ` #3`. The App passes a
   session-wide monotonic allocator (`tokenChar` over a counter), so a marker is
   never reused: a restored raw text carrying an old marker can never collide
   with a newer attachment. `tokenLabels(draft)` feeds the renderer;
   `removeTokens(draft, markers)` drops chips/documents whose marker left the
   buffer; `orderedAttachments(text, chips, documents)` returns them in token
   order (a chip whose token left the text is dropped, so it is never sent behind
   the user's back); `uploadStatusText(draft)` is the status-line sentence.
4. **Rendering (`input-view.ts`, `LineInput.tsx`).** `inputView`/`inputRender`/
   `inputRowCount` take an optional token-label map. Tokens are expanded to
   `[label]` and wrapped as **atomic spans**: if the whole token does not fit in
   the remaining cells it moves whole to the next visual row. `InputSegment`
   gains `token?: "bracket" | "body"`; `LineInput` paints brackets bold and the
   body in the existing subtle colour, and a selected/cursor token is inverse
   without an explicit foreground (the mockup's rule: shape/weight first, never
   hue alone).
5. **Executor (`useAttachments.ts`).** After a decision adds chips/documents,
   insert their marker chars at the cursor, joined by one space; the path text is
   not inserted. `sendWithImages` expands the raw text to `[label]` text for the
   model and uploads/attaches in token order. Failures restore the raw marker
   text, so the restored chips and the restored tokens still match.
6. **App (`App.tsx`, `app-layout.ts`, `AppView.tsx`).** Wrap the three mutating
   editor methods (`insert`, `deleteBack`, `deleteWord`) so a marker that leaves
   the buffer removes its chip/document (`removeTokens`). `frameLayout` supplies
   the token-label map and the upload status text; the 📎 row and its height are
   gone. `StatusBar` paints `uploading …` on the left while an upload runs, the
   auto-accept side stays on the right; the row height does not change.
7. **No protocol change.** The model text is the expanded text; the images are
   the same `AttachmentRef[]` in token order.

### Files

In dependency order:

- `packages/tui/src/token-text.ts` (new, pure)
- `packages/tui/src/editor.ts` (word boundaries)
- `packages/tui/src/input-view.ts`, `packages/tui/src/components/LineInput.tsx`
- `packages/tui/src/attach-draft.ts`
- `packages/tui/src/useAttachments.ts`
- `packages/tui/src/App.tsx`, `packages/tui/src/app-layout.ts`,
  `packages/tui/src/AppView.tsx`, `packages/tui/src/components/StatusBar.tsx`
- tests: `packages/tui/test/editor.test.ts`, `input-view.test.ts`,
  `attach-draft.test.ts`, new `app-inline-attachment.test.tsx`, plus the existing
  attachment/frame/structure tests that pin the old 📎 row
- `changelog.d/tui-inline-attachment.changed.md`

### Failure modes

- **Backspace/Delete on a token** → the marker leaves the buffer, the wrapper
  removes the chip/document; nothing is sent for it.
- **Typing/pasting over a selection containing a token** → `insert` replaces the
  selection, the wrapper sees the missing marker and drops the chip.
- **Two images** → two distinct markers; token order is text order, not paste
  order; removing one leaves the other.
- **Paste a non-image path / mixed image+text path** → `decideAttachment` keeps
  the 3a rule: the whole paste stays text; no token, no chip.
- **Images off / refused** → no chip, no marker inserted; the reason is shown.
- **Narrow terminal** → the token is one atomic span and moves whole; it is never
  split across rows.
- **Duplicate names** → ` #2`, ` #3`, so two tokens are distinguishable and each
  maps to its own image.
- **Upload fails** → the raw marker text and the chips are restored together;
  the markers still resolve to the same chips.
- **Daemon refuses the refs** → the prompt is withdrawn and the raw text + chips
  are restored; nothing is lost.
- **Unmount mid-upload** → the existing generation/abort path is unchanged.
- **A token missing from the text** → `orderedAttachments` drops that chip, so
  an image whose token was removed is never sent behind the user's back. Only a
  legacy chip with no token at all (a caller that never went through
  `withChips`) is appended after the token-ordered ones.
- **Marker reuse after a removal** → the App's allocator is a session-wide
  counter, so a new attachment never takes the marker of a removed one; a
  restored raw text therefore cannot point at a different chip.

### Tests

Red first (the new assertions fail on current `main`), then green:

- `editor.test.ts`: insert a token between words; Backspace after it removes the
  whole marker; Delete/selection; plain arrows step over it (cursor never inside);
  Ctrl+W / word-left treat it as one word; two tokens are independent.
- `input-view.test.ts`: a token expands to `[label]`; a token that does not fit
  moves whole to the next row; cursor column before/after the token; two tokens;
  token segments carry `bracket`/`body` and inverse covers the whole token.
- `attach-draft.test.ts`: macOS screenshot short name; long-name middle
  ellipsis; duplicate ` #2`; `withChips` assigns a unique marker; `tokenLabels`;
  `orderedAttachments` follows token order; `removeTokens` drops the image.
- `app-inline-attachment.test.tsx` (new, `ink-testing-library` like
  `app.test.tsx`): pasted path → token in the input and **no 📎 row**; two paths
  → two tokens in order; Backspace removes token and image; send gives the model
  `[label]` text and refs in token order; upload progress is on the status line;
  narrow frame wraps the token whole.
- Existing attachment/frame/structure tests are updated to the new frame (the
  old 📎 row assertions become token assertions).

No core-journey test: this is one client's composer; the daemon/model boundary
is unchanged (refs list on the user message, `protocol/src/session.ts:236-240`).

## Execution

*— ergo, 2026-12-22*

As-built, in order:

1. **Repro first** (`.tentacle/tmp/tui-inline-attachment/capture.ts`, App +
   `ink-testing-library`): on the pre-feature code the 📎 row is there and the
   input has no token; after the change the same script shows the tokens and no
   📎 row (output below). The script is gitignored; its output is kept here.
2. **`token-text.ts`** (new, pure): marker alphabet (`U+E000`–`U+F8FF`),
   `tokenChars`, `removedTokenMarkers`, `expandTokenText` (text, atomic spans,
   raw→display boundary map).
3. **`editor.ts`**: a token is one code unit, so insert/Backspace/Delete/arrows/
   selection are already atomic. Word movement/deletion treats a token as one
   standalone word; Backspace/Ctrl+W with the cursor ON a token removes that
   token (the inverse cell is the unit the key acts on), not the character
   before it.
4. **`input-view.ts` + `LineInput.tsx`**: markers expand to `[label]`; wrap lays
   an atomic span out whole; cursor on a token is the whole token inverse;
   `InputSegment.token` is `bracket`/`body`; brackets are bold, body uses the
   existing subtle colour, and an inverse token carries no explicit foreground
   (shape/weight, not hue).
5. **`attach-draft.ts`**: `DraftImage`/`DraftDocument` carry `token` + `label`;
   `withChips`/`withDocuments` assign them (macOS screenshot date stripped,
   24-cell middle ellipsis, ` #2`/` #3` for duplicates); `tokenLabels`,
   `newTokenMarkers`, `removeTokens`, `orderedAttachments` (token order; a chip
   whose token left the text is dropped), `retokenizeText` (a restored
   `[label]` becomes its marker again, no duplicate), `uploadStatusText`.
   The App passes a session-wide monotonic `allocateToken`, so a marker is
   never reused after a removal. The dead 📎-row helpers (`attachRowView`,
   `attachRowRows`, `chipLabel`, `documentChip`) were removed, not kept.
6. **`useAttachments.ts`**: a paste/drop/`/attachment` inserts the new markers at
   the cursor (paths never become text); `sendWithImages` uploads in token order
   and sends the expanded `[label]` text; failures restore the raw marker text
   and the chips together; `restoreChips`/`restoreDocuments` retokenize the
   restored text (and use the stable `field.update`, so `onReturned` does not
   re-subscribe every render).
7. **`App.tsx` / `app-layout.ts` / `AppView.tsx` / `StatusBar.tsx`**: the three
   mutating editor methods report removed markers → `removeTokens`; the 📎 row
   and its height are gone; `inputTokens` and `uploadStatus` are view-model
   fields; the status bar paints `uploading …` on the left while an upload runs
   (right side and row height unchanged).
8. **Tests**: new `token-text.test.ts`, `editor-tokens.test.ts`,
   `input-view-tokens.test.ts`, `attach-tokens.test.ts`,
   `app-inline-attachment.test.tsx`; existing attachment/frame/structure tests
   updated to the token frame (no 📎 row).
9. **Docs/changelog**: this doc and
   `changelog.d/tui-inline-attachment.changed.md`. No `protocol.d/` note: the
   wire is unchanged (text with `[label]`, refs list in token order).

**Red evidence (revert runs, non-vacuity).** With the new tests in place, the
implementation was reverted once per layer and the tests re-run:

- `git show HEAD:packages/tui/src/input-view.ts` (pre-feature renderer):
  `input-view-tokens.test.ts` → **6 fail** (e.g. `Expected: "a[a.png]b"`,
  `Received: "a<marker>b"`), restored after the run.
- `git show HEAD:packages/tui/src/useAttachments.ts` (pre-feature executor):
  `app-inline-attachment.test.tsx` → **5 fail** (no token in the input; the
  narrow-wrap and Backspace cases fail), restored after the run.

**After (same repro, 2026-12-22):**

```
──────────────────────────────────────────────────────────────────────────────────────────── qwen4 ─
❯ [Screenshot 17.09.08.png] [Screenshot 17.11.42.png]guarda questo e dimmi cosa non va 
────────────────────────────────────────────────────────────────────────────────────────────────────
~/tentacle · ctx –/128k                                              ⏵⏵ auto-accept off (shift+tab)
```

At 52 columns the second token moves whole to the next row; no 📎 row exists.

**Gate (`bun run check`, 2026-12-22):** typecheck (all projects) and lint
(0 errors/warnings) green, then the parallel suite:

```
 30402 pass
 29 skip
 0 fail
 415288 expect() calls
Ran 30431 tests across 2088 files. [127.53s]
```

The 29 skips are the repo's opt-in live-infra skips (AGENTS §6), not failures.

**Drift from Implementation:**

- The dead 📎-row helpers were removed rather than left exported; their tests
  were deleted with them.
- A session-wide marker allocator was added (not in the first sketch) after
  red-teaming restore: reusing a freed marker could make a restored raw text
  point at a newer chip.
- `orderedAttachments` drops a chip whose token left the text (a removal must
  not be sent); only a legacy chip with no token at all is appended.
- The transcript's existing `[image: name]` row is unchanged (the task's scope
  was the composer, the send order and the status line). Inline tokens in the
  transcript are a possible follow-up.

**Live use:** not reachable from this agent (no interactive TTY). The task
therefore stays in `execution`: the owner should paste a screenshot path in a
real terminal, check the token/Backspace/narrow wrap, send it, and watch the
upload progress on the status line.

### Fix round 1

*— ergo, 2026-12-22* — all seven review findings, each with an App-level red
test first (the reviewer's `ink-testing-library` repro, extended).

1. **Live markers, not the PUA alphabet** (`token-text.ts`, `editor.ts`,
   `App.tsx`). `expandTokenText` keeps unlabelled private-use chars as plain
   text; `tokenChars`/`removedTokenMarkers` take the live-marker lookup, and
   word boundaries only treat live markers as tokens. The App passes the
   frame's `inputTokens` to the editor through a ref (the structure test keeps
   `tokenLabels` out of `App.tsx`), and the allocator skips markers already in
   the buffer, so a pasted `U+E000` cannot become the first token.
2. **History recalls visible text** (`useTurnDriver.ts`): the send/steer branch
   pushes `modelTextWithTokens(plan.text, draft)` (`[a.png] look`), never the
   raw marker.
3. **Backspace before, forward delete after, no cursor on a token**
   (`editor.ts`, `input-view.ts`, `input-actions.ts`, key layers). `deleteBack`
   always removes the unit before the cursor; `deleteForward` (Ctrl+D) removes
   the unit after it; the renderer paints only the boundary cell, never the
   whole token.
4. **Narrow tokens shorten whole** (`input-view.ts`, `app-layout.ts`,
   `AppView.tsx`). A token wider than the row renders as `[Screenshot…]` (or a
   truncated label), so it is never split, and the input measures/renders at
   the real terminal width (`inputColumns`) — the row count and the painted
   rows agree at 24 and 16 columns.
5. **No glued tokens** (`editor.ts` `insertTokens`, `useAttachments.ts`): a
   marker inserted next to non-whitespace gets a space on that side.
6. **Vertical movement keeps the visual column** (`editor.ts` `moveVertical`
   with the token labels).
7. **The App wrapper is pinned** (`app-inline-attachment.test.tsx`): after
   Backspace removes a token, re-pasting the same file must get the plain
   `a.png` label again (a leftover chip would make it `a.png #2` / a duplicate
   refusal).

**Red first:** the new App tests on the pre-fix code gave `8 fail / 4 pass`
(PUA glyphs, U+E000 collision, history marker, Backspace after typing, Ctrl+D,
16/24-column split, visual column, glued tokens); the existing test updates
failed on the old semantics too.

**Non-vacuity (each fix reverted once, then restored):**

| mutation | test that went red |
| --- | --- |
| `expandTokenText` default back to `"drop"` | "pasted private-use glyphs stay visible…" |
| history stores `plan.text` | "history recalls the visible [label] text…" |
| restore cursor-on-token `deleteBack` | "Backspace deletes the letter before the cursor…" |
| Ctrl+D mapped to `deleteBack` | "Ctrl+D deletes the token after the cursor" |
| restore whole-token cursor inverse | input-view-tokens "boundary paints…" |
| bypass `fitTokenLabels` | "below 29 columns a long token shortens…" |
| `field.insert(added.join(" "))` | "two tokens are sent in TOKEN order…" |
| `moveVertical` without token labels | "up/down keeps the visual column…" |
| allocator without the buffer check | "a pasted U+E000 is not the marker…" |
| App `deleteBack` wrapper without `removeTokens` | "one Backspace removes the token and its image" |

**Gate (`bun run check`, 2026-12-22):** typecheck and lint (0 errors/warnings)
green, then:

```
 30414 pass
 29 skip
 0 fail
 415329 expect() calls
Ran 30443 tests across 2088 files. [141.71s]
```

The 29 skips are the repo's opt-in live-infra skips (AGENTS §6), not failures.

## Review

*— claude-opus-5-5 (fresh context, different model family from the executor), 2026-12-22*

**Verdict: REQUEST-CHANGES.** The core of mockup A works and is well tested;
four edge cases lose data or break the "wraps whole" promise.

**Findings**

1. **Pasted private-use text is dropped silently** (major).
   `expandTokenText` drops every PUA char without a label
   (`token-text.ts:104`), and both the screen (`inputRender`) and the model text
   (`modelTextWithTokens`, `attach-draft.ts:424`) use that default. Nerd Font /
   Powerline glyphs (U+E0A0, U+F115…) are common in copied terminal output.
   Repro: paste `main \uE0A0 branch \uF115 dir`, Enter → sent
   `"main  branch  dir"` (on `main` it goes through unchanged). Such a char also
   acts as a word boundary, and a pasted U+E000 is the same marker as the
   session's first token. Only markers the allocator handed out should count as
   tokens; any other PUA char is plain text.
2. **History ↑ recalls an invisible marker** (major).
   `pushHistory(…, plan.text)` (`useTurnDriver.ts:1491`) stores the raw marker
   text. After the send the chip is gone, so the recalled entry shows `"  look"`
   and the cursor stops on an invisible cell. Repro: Home+→ then `Z` → `Z`
   lands at column 0 and sends `"Z look"`. History should hold the expanded
   text, or the text with the markers stripped.
3. **Backspace after typing just before a token deletes the image** (major —
   owner decision). Typing before a token leaves the block cursor ON it, and
   `deleteBack`'s cursor-on-token rule (`editor.ts:117`, same in `deleteWord`
   `:192`) then removes the token, not the typo. Repro: `[a.png] rest` → move
   before the token → type `see itt` → Backspace → `see itt rest`, and the
   image is gone (there is no undo). Mockup A's «sopra il token (inverso)
   Backspace/Canc lo tolgono» did not foresee this. Recommendation: Backspace
   always deletes the unit BEFORE the cursor; the token under the cursor goes
   only with a forward delete.
4. **Narrow terminal: the token is split and the box height is wrong**
   (medium). A token wider than the row is placed on its own row, but
   `LineInput` does not truncate (the `input-view.ts:61` comment is false), so
   Ink wraps it in the middle of the label. Repro at 24 and 16 columns:
   `[Screenshot  ]` / `17.09.08.png`, with one row more than `inputRowCount`
   measured. Mockup A asks for the token to shorten below ~30 columns
   (`[Screenshot…]`). The changelog's "wraps whole" claim is false below about
   29 columns. The App test uses a 7-cell token, so it misses this.
5. *Nit:* separate pastes glue tokens to their neighbours: `[b.png][a.png]`,
   `[a.png #2][Screenshot 17.09.08.png]` (the same in the model text).
   Insert a space when the char before is not whitespace
   (`useAttachments.ts:275/335/395`).
6. *Nit:* `moveVertical` (`editor.ts:275`) keeps a RAW column. A token is one
   unit but 20+ cells, so ↑/↓ next to a token lands at a different visual column.
7. *Nit:* the App test "one Backspace removes the token and its image" still
   passes with the App's `removeTokens` wrapper disabled, because
   `orderedAttachments` drops the chip at send. The wrapper (which frees the
   per-message cap) is pinned only by `attach-app` "Backspace on an empty input
   removes the last chip".

**Gate (re-run, this worktree):** `bun run check` EXIT 0: typecheck green,
lint 0/0, then `30402 pass · 29 skip · 0 fail · 415287 expect() · 30431 tests
/ 2088 files`. These match Execution's numbers.

**Red first (re-run):** I put `main`'s `packages/tui/src` in place and ran the
new files. `editor-tokens`, `attach-tokens`, `input-view-tokens` and
`app-inline-attachment` FAIL. `token-text` passes, because it is a new module
that stays in the tree. Tree restored, `git status` clean.

**Mutation (each reverted, tree byte-identical):**

| mutation | caught by |
| --- | --- |
| App wrapper: no `removeTokens` | attach-app "Backspace on an empty input…" (only — see 7) |
| `orderedAttachments` in chip order | attach-tokens + app-inline (2 fail) |
| wrap not atomic | input-view-tokens + app-inline (3 fail) |
| brackets not bold | 1 fail |
| no token word boundary | editor-tokens (1 fail) |
| no cursor-on-token Backspace | editor-tokens + app-inline (2 fail) |
| status bar ignores `upload` | app-inline upload test |
| restore without `retokenizeText` | attachments-mid-turn (2 fail) |

A first, partial word-boundary mutation (one return of two) survived; it was
equivalent, and the full mutation is caught.

**Premises:** I checked these TRUE on `main`: the 📎 row at `AppView.tsx:273-281`,
its height at `app-layout.ts:308-314`, `TAB_WIDTH` at `input-view.ts:30-38`,
the refs list at `protocol/session.ts:234-240`, `insert` at `editor.ts:69`,
`session.send` at `useTurnDriver.ts:1106-1126`. Context repro: the After frame
matches.

**Attacks tried** (scratch `.tentacle/tmp/tui-inline-attachment-review/repro.ts`,
real `App` + ink-testing-library):
- These were all OK: two images sent in token order; duplicate names → `[a.png #2]`;
  image removed then sent (no ref); multi-line (`\` + Enter) with a token on
  line 2 sends `…\n[Screenshot 17.09.08.png] end` with 3 refs in order; restore
  paths (refused/returned/pulled-back) retokenize; no protocol change is needed.
- These found 1–4 above: history recall, typing then Backspace, PUA paste, 16/24 columns.

**Holds:** the design (one code unit per token, expanded only for display)
is sound and the logic is pure (`token-text.ts`, `editor.ts`, `input-view.ts`,
`attach-draft.ts`). The 📎 row is gone and the upload is on the status line.
The brackets are bold and the body is subtle, so hue is never the only signal.
The commit has no trailers. Live use is not done and Execution says so
honestly.

**Executor:** careful and honest. The doc's numbers and red evidence
reproduce, and it red-teamed marker reuse on its own. It missed the PUA
alphabet clash, history, and widths below the label, and it left a false
comment and a false changelog claim about truncation.

### Review — round 2

*— claude-opus-5-5 (fresh context, different model family from the executor), 2026-12-22*

**Verdict: APPROVE** (one nit, not blocking). All seven round-1 findings are
fixed through the real `App`. The new tests are red under mutation, and the
gate is green.

**Round-1 findings, re-run through the real App** (scratch
`.tentacle/tmp/tui-inline-attachment-review2/{repro,pua,ctrld}.ts`,
`ink-testing-library`, the PUA chars printed as `<U+…>`):

| # | repro | result |
| --- | --- | --- |
| 1 | paste `main \uE0A0 branch \uF115 dir`, Enter | input and sent prompt keep both glyphs ✓ |
| 1b | paste `x\uE000y`, then an image | `x<U+E000>y [a.png]`, the image is sent ✓ |
| 2 | send `[a.png] look`, then ↑ | recalls `[a.png] look` as plain text (no dead cell); a resend has no image, by design ✓ |
| 3 | `[a.png] rest` → before the token → `see itt` → Backspace | `see it[a.png] rest`, the image is kept ✓ |
| 3b | Ctrl+D right before the token | token and image removed ✓ (Ctrl+D was unbound on `main`, so there is no conflict) |
| 4 | `ab ` + screenshot at 8/12/16/24/28/29/30 columns | `[Scr…]`, `[Screens…]`, `[Screenshot…]` ×2, then the full label: never split, no extra row ✓ |
| 5 | two pastes | `[a.png] and [a.png #2]`, no glued tokens ✓ |
| 6 | ↑ from column 13 of line 2 onto `[a.png] abcdef` | lands at visual column 13 (`abcdeQf`) ✓ |
| 7 | App `deleteBack` wrapper mutated | red (see below) ✓ |

**Findings**

1. *Nit — the reverse order of finding 1 still collides.* The allocator skips
   a marker that is ALREADY in the buffer (`App.tsx:548-557`). But text pasted
   AFTER an attachment that holds that live marker's char becomes the token.
   Repro: paste `/tmp/a.png` (it takes U+E000), then paste `\uE000`. The input
   shows `[a.png] [a.png]`. One Backspace removes the pasted copy, and
   `removedTokenMarkers` (count-based) drops the image. The real token is then
   sent as a raw `<U+E000>` with no attachment, so the image is lost silently.
   The doc's claim "a pasted U+E000 cannot become the first token" holds in
   one order only. In practice it is rare: markers go up from U+E000, one per
   attachment, so common Powerline glyphs (U+E0A0+) collide only after 160
   attachments in one session. Only Pomicons (U+E000–E00A) collide sooner.
   Suggested follow-up: when inserted text contains a live marker, move that
   token to a fresh marker first.

*Note (not a finding):* the Delete key (`ESC[3~`) still acts as Backspace,
because Ink 5 reports it as `delete`, the same as `\x7f`. This was already
so on `main`. Ctrl+D is the only forward delete.

**Gate (re-run, this worktree):** `bun run check` EXIT 0. Typecheck green,
lint `Checked 3929 files … No fixes applied` (0/0), then `30414 pass · 29 skip ·
0 fail · 415330 expect() · 30443 tests / 2088 files [148.06s]`. Execution
recorded the same pass/skip/fail counts (its expect() count is 1 lower).

**Mutation** (perl on the source, then the five token test files; each
reverted with `git checkout`, and `git status` is clean at the end):

| mutation | went red |
| --- | --- |
| `expandTokenText` default `"drop"` | 3 (App PUA, App U+E000, token-text) |
| history stores `plan.text` | App history |
| cursor-on-token `deleteBack` restored | App + editor Backspace (2) |
| `fitTokenLabels` bypassed (both sites) | App narrow + input-view (2) |
| allocator without the buffer check | App U+E000 |
| `insertTokens` without the spacing | 5 |
| App `moveVertical` without the labels | App visual column |
| App `deleteBack` wrapper reports nothing | App "one Backspace…" + attach-app (2): round-1 nit 7 is closed |
| Ctrl+D mapped to `fieldDeleteBack` | App Ctrl+D |
| word boundary on the PUA alphabet, not live markers | editor-tokens |

**Premises:** the round-1 file:line citations (`token-text.ts:104`,
`useTurnDriver.ts:1491`, `editor.ts:117/192`, `input-view.ts:61`) were the
buggy lines. Each has changed as Fix round 1 describes: TRUE. `inputColumns`
(`app-layout.ts`) is the real width, used both to measure (`inputRowCount`)
and to paint (`AppView.tsx` `width={inputColumns}`). This is why the row count
now matches the painted rows.

**Attacks tried:** the repros above, plus the following:
- The reverse paste order: this found nit 1.
- Ctrl+W across a PUA glyph: `foo\uE0A0bar` → `foo\uE0A0`. The glyph acts as
  punctuation, not a token. OK.
- Ctrl+D on an empty input: a no-op, with no quit. OK.
- Another history path: `dispatch.ts:35` only holds slash commands, so no
  tokens can reach it. OK.
- Commit trailers: none on the three branch commits. OK.

**Holds:** each fix is in its pure module (`editor.ts`, `token-text.ts`,
`input-view.ts`). `App.tsx` only passes the live map through a ref, and the
structure test stays green. The changelog's "wraps whole" claim is now true,
with the shortened form described.

**Executor (Ergo):** it fixed every finding with a red App-level test, and
its mutation table reproduces. It went past what was asked: the allocator
guard and the Ctrl+D forward delete. It missed only the reverse-order
collision. Live use is still pending (owner), so the status stays `execution`.

### Live use (owner, 2026-12-22)

The owner waived the live test: «No non c'è bisogno di provare immagine nel testo, mi fido». Recorded as waived, not performed.
