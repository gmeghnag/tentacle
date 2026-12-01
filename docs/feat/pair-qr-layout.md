# feat/pair-qr-layout — `tentacle pair`: QR beside the instructions, confirmation apart

> **Status:** implementation (APPROVED — owner delegated the details, 2026-12-01)
> **Branch:** `feat/pair-qr-layout`
> **Size:** S · **Blast:** contained · **Suited:** Sonnet executes; standard in-context Review
> **Changelog:** `changelog.d/pair-qr-layout.changed.md`

## Context

*— claude-sonnet-5-5, 2026-12-01*

Owner (2026-12-01): «il qrcode e la riga dopo di conferma y/N sono attaccate». Today `pair` prints the QR, the payload, one `[pair] project …` line and then the bare question `Add 'iPhone' to project assistant? It must show 842 634. [y/N] ` with no blank line anywhere (`pair.ts:620-639` writes `qr\n`, `payload\n`, the `[pair]` line; the prompt is `pairPrompt`, `pair.ts:340`). Approved look: **variant B** in `.tentacle/mockups/pair-qr/index.html` (text in `mockups.txt:58-85`): QR left (indent 2), instructions right, blank, `or paste: <payload>`, blank, a small box with the confirmation, `Add it? [y/N]` under it. Under 80 columns or without a QR: variant A (`mockups.txt:26-55`, same texts stacked).

**Repro:** `tentacle pair` in a terminal with a live daemon → the QR's last row, payload line, `[pair]` line and the question are consecutive lines.

## Implementation

*— claude-sonnet-5-5, 2026-12-01*

**APPROVED.** No choice weakens an AGENTS §7 trust rule (all peer text still goes through `untrustedText`; stdout/stderr split and the host-`show` path are unchanged).

### Load-bearing assumption

The payload must stay the ONLY thing on stdout (`out(`${payload}\n`)`, `pair.ts:628`; scripts read it) and every other line stays on `err`. Layout therefore only re-shapes what is written to `err` plus the `ask` prompt string; `out` is untouched. The prompt reaches the human via `io.ask(pairPrompt(...))` (`pair.ts:818`), a plain string, so a multi-line prompt needs no new seam.

### Preconditions

- `show` hosts (`pair.ts:620-627`, `PairShow` at `pair.ts:80`) receive data and write nothing; the in-TUI `/pair` window paints from `packages/tui/src/pair-view.ts` (its own layout from `PairShow`), NOT from this text. **Out of scope**; the TUI path stays byte-identical. Existing test `pair.test.ts:945` pins that `show` hosts get no text on out/err — must stay green.
- Colour/columns come from `termOf(stream)` (`streams.ts:35-45`: `colour = tty && !NO_COLOR`, `columns()` live), `dimIf` (`streams.ts:58`) exists; width cutting from `cutToCells` (`status-line.ts:61`, display cells). Reuse both; no new width code.
- `untrustedText` (`untrusted-text.ts:12`) is applied to name, label, cwd, relay URL as today.
- Callers: `main.ts:264` (`pair`) and `main.ts:1707` (`daemon --pair`) both call `pairCommand`; both pass `qr: terminal.stdout`.

### Design

New pure module `packages/cli/src/pair-layout.ts` (React-free, no I/O):

- `type PairStyle = { colour: boolean; columns: number | undefined }`.
- `layoutPairWindow(view: {qr, label, cwd, minutes, offlineRelay?}, style): string[]` → the stderr lines (without payload). If `qr !== ""` and `columns >= 80` (undefined columns = 80 columns assumed only when a TTY… decision: undefined ⇒ stacked, the safe form): variant B — each QR row indented 2, padded to the QR width + 3 gap, instruction rows beside it (`Pair a phone` / `with <label>` / `<cwd>` / blank / `In the app:` / `Add a computer` / `→ scan this code` / blank / `Expires in N min` / `waiting for the phone…`), placed as in `mockups.txt:61-78`; remaining QR rows blank on the right. Then blank, `  or paste: <payload>`... **but the payload itself goes to stdout**: stderr shows `or paste:` only as the label line?? No — decision: the `or paste:` hint is printed on stderr WITHOUT the payload (`  or paste the line on stdout`? rejected: confusing on a TTY where both share the screen). **Chosen:** the executor prints `or paste:` on stderr and the payload on stdout immediately after it, in that order (`err("  or paste:")` with no newline via a `write` is NOT used; instead stderr line `  or paste (below):` + blank-free newline, then `out(payload)`). On a shared TTY this reads as the mockup's `or paste:` line followed by the payload line, keeps stdout = payload only, and costs nothing for scripts. Executor: if this reads badly in the real terminal, report it to the orchestrator rather than moving the payload to stderr.
- Variant A (narrow / no QR): blocks separated by one blank line: QR (if any, indent 2), `Pair a phone with <label>  (<cwd>)`, `In the app: Add a computer → scan the code, or paste the line below`, payload (stdout), `Expires in N min · waiting for the phone…`.
- Long label / cwd cut with `…` to fit (`cutToCells`, budget = columns − QR width − 5 in B; columns − 4 in A). Min 1 cell, never negative.
- `layoutPairConfirm(name, sas, project, style): string` → `\n┌ '<name>' wants to join <project> ─…┐\n│  Check the phone shows   <SAS>  │\n└─…┘\nAdd it? [y/N] ` (box width = min(columns−4, content), name/project cut with `…`, `untrustedText` applied BEFORE measuring). ALWAYS begins with a blank line (the owner's bug) and the box also has the blank line from the preceding block. With `columns` undefined or < 40: no box, plain two lines (`'<name>' wants to join <project>.` / `Check the phone shows <SAS>`).
- Style: SAS digits `\x1b[1m` bold + accent (`\x1b[36m` cyan; bold carries it, hue is only extra); secondary text (`or paste`, `Expires…`, cwd) `dimIf`. `colour:false` → zero escape bytes.

`pair.ts` changes: new optional `PairOptions.term?: PairStyle`; `pairPrompt(name, sas, project, style?)` delegates to `layoutPairConfirm` (no style ⇒ plain, no colour, columns undefined); the `show === undefined` branch (`pair.ts:629-645`) writes `layoutPairWindow` lines to `err` with the payload `out` call between the two blocks; the offline relay `[pair]` line stays as is. `main.ts:264` and `:1707` pass `term: styleOf(termOf(process.stderr))`.

### Files

1. `packages/cli/src/pair-layout.ts` (new)
2. `packages/cli/src/pair.ts` (options, `pairPrompt`, window branch)
3. `packages/cli/src/main.ts` (two call sites pass `term`)
4. `packages/cli/test/pair-layout.test.ts` (new); `packages/cli/test/pair.test.ts` (update `:204`, `:210` expectations)
5. `changelog.d/pair-qr-layout.changed.md`: `- **\`tentacle pair\` is easier to read.** The QR sits beside the instructions on terminals of 80+ columns, and the "Add it? [y/N]" question is set apart in a box with the code to compare in bold.`

### Failure modes

- Terminal resized between window and prompt: columns read at call time (`termOf().columns()`); each block is laid out when printed, never reflowed. Acceptable.
- `columns` undefined (pipe/odd TTY) → variant A, no box < 40 cols; never throws.
- Hostile name/label with escapes or 500 chars: `untrustedText` then cut; box width bounded by columns, so no overflow or line injection.
- Narrow terminal (60) with QR 37 wide: variant A, QR not wrapped (QR needs ≥ 39 cols; below that, unchanged behaviour: it wraps as today).
- `NO_COLOR`/non-TTY: no escape bytes at all (asserted).
- `show` hosts and `out`: unchanged (existing test).

### Tests

Red first on current code (new file fails on import; updated `pair.test.ts` expectations fail).
`pair-layout.test.ts`: (1) width 120 and 80 → variant B: QR rows start with 2 spaces, `Pair a phone` on the QR's row 3, `waiting for the phone…` present, every line ≤ columns; (2) width 79/60 → stacked, blank line between blocks; (3) no QR → stacked and no QR rows; (4) a blank line ALWAYS separates the last window line and the confirm box's first line (the owner's bug; mutate: drop the leading `\n` → red); (5) 200-char label/name cut with `…`, all lines ≤ columns; (6) escape/control bytes in name/label never survive; (7) colour on: SAS wrapped in bold, colour off → `/\x1b/` absent; (8) columns undefined → stacked, plain confirm. `pair.test.ts` integration (existing fakes): stdout is exactly `payload\n`; err contains no payload; with `show` unchanged. Gate: `bun test packages/cli/test/pair*.test.ts`, then `bun run check`.

## Execution

*— claude-sonnet-5-5, 2026-12-01*

As built: `pair-layout.ts` (new: `layoutPairWindow` → `{before, after}` stderr lines around the stdout payload; `layoutPairConfirm`); `pair.ts` window branch writes `before`, `out(payload)`, `after`; `pairPrompt(…, style?)` delegates; `PairOptions.term`.
Drift: (1) `term` is a getter `() => PairStyle` (not a value), so columns are read when each block prints (plan's resize failure mode); `main.ts` `pairStyleOf` (from `termOf(process.stderr)`) is passed at both call sites and threaded through `waitForClaim`/`answerClaim`. (2) The `[pair] project …` line is replaced by the new `Expires in N min · waiting for the phone…` block (the offline-relay `[pair]` line is kept). (3) Variant-B box text/mockup file was not readable here; layout follows the plan's text. Instructions start on QR row 3.
Tests: `pair-layout.test.ts` (14), `pair.test.ts` updated (`:204`); 48 pass. Mutation: dropping the leading `\n` from both confirm forms → 1 red (the "ALWAYS begins with a blank line" test), restored → green. Not run: red-first on the new file (written with the module); full gate (script's).
Unverified: how `or paste (below):` + payload reads in a real terminal.

## Review

*— claude-opus-5-5, 2026-12-01*

Verdict: PASS. `bun test packages/cli/test/pair*` 105 pass/0 fail; lint and typecheck clean. Stdout stays payload-only (`pair.ts` window branch); `show` path untouched; peer text goes through `untrustedText` before measuring; the confirm always starts with `\n`. No HIGH/MEDIUM.
Low: `cells()` (`pair-layout.ts:36`) counts code points, not display cells, so a CJK/emoji peer name misaligns the box border (no overflow, no injection). Mutation not re-run (executor's leading-`\n` mutation accepted).
