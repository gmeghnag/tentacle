# fix/tui-read-range-preview — a ranged Read row's preview repeats its own header

> **Status:** implementation (APPROVED)
> **Branch:** `fix/tui-read-range-preview`
> **Size:** S · **Blast:** contained · **Suited:** Sonnet/DeepSeek exec, standard in-context Review
> **Changelog:** none (polish of the unreleased feat/tui-read-range)

Type: fix · Size: S · Blast: contained · Suited: Sonnet.

## Context

*— claude-sonnet-5-5, 2026-12-05*

Since feat/tui-read-range (9a86d0c7) the row header says `Read <path> · lines A–B of N`
(`render-lines.ts:749-752`, from `servedReadRange`). The body is still the tool
result verbatim, whose first line is `[<path> lines A-B of N]`, so the collapsed
preview opens with that line (grey, `read-highlight.ts:204,215`), then the code;
the «+N more lines» count includes it (`render-lines.ts:882-889` counts
`body.length`). Evidence (site story generator, `.tentacle/tmp/read-row/gen.ts`):
`⎿ [src/services/auth.ts lines 13-27 of 96]` then `13 /**`…

Fix: the TUI body (collapsed AND ctrl+o expanded: it is the same body, only cut
differently) drops that line, found by the SAME parser as the header
(`packages/core/src/read-range.ts`) — never a second regex. Whole-file reads
unchanged.

Phone: already done. `apps/mobile/src/file-body.ts:447-463` (`readBody`) strips
the header and shows it once as `lines A–B of N`; the row subtitle comes from
`servedReadRange` (`tool-summary.ts:347`). Nothing to drop; add one pin test only
if none asserts the header is absent from the body lines.

**Repro** (executor re-runs before any edit): in `.tentacle/tmp/tui-read-range-preview/`,
`itemLines(readItem, {expandAll:false, width:80})` with `resultText =
"[src/a.ts lines 13-27 of 96]\n/**\n…"` (pattern of
`packages/tui/test/read-range-row.test.ts:11-27`). Observed (to paste by the
executor): line 1 is `⎿ [src/a.ts lines 13-27 of 96]`.

## Implementation

*— claude-sonnet-5-5, 2026-12-05*

**APPROVED** (owner delegated; no §7 trust rule touched).

### Load-bearing assumption

The header line is exactly the line `servedReadRange` already validates:
`lines[hooked ? 1 : 0]` (`read-range.ts:34-38`), of `row.output`, or of
`spill.head` when spilled (`read-range.ts:30`). So the parser can report WHERE
that line is, and the TUI removes exactly that line — no second regex, no false
strip of a whole-file read whose first line merely looks like a header
(`read-range.ts:49-52` returns null there).

### Preconditions

- TUI body reads `tool.resultText` in two places: `readLines` (`render-lines.ts:611-613`,
  highlighted path) and the plain fallback (`render-lines.ts:700`); both go
  through `cleanReadText` (`read-highlight.ts:179`).
- The preview count is `body.length` after the body is built (`collapsedBody`,
  `render-lines.ts:882-889`), so a shorter body fixes the «+N» automatically.
- A spilled result: `output` is the banner, the header lives in `spill.head`
  (`read-range.ts:30`); there is no header line in `output` to strip.

### Design

1. `core/read-range.ts`: `servedReadRange` also returns `headerLine: number | null`
   — the index of the header line in `row.output` (0, or 1 after a hook note);
   `null` when spilled (header not in `output`). Same function, same match.
2. TUI: a small pure helper `readBodyText(tool)` (in `read-highlight.ts` or next
   to `toolTitle`) = `cleanReadText(resultText)` minus line `headerLine` when
   `servedReadRange({...tool, output: resultText})` is non-null and
   `headerLine !== null`. Used by BOTH `readLines` and the plain path (line 700).
   Because `cleanReadText` runs first, index the CRLF-normalised text.
   A hook note line (`[hook] …`) is kept — it is information, not a duplicate.
3. `highlightRead`: drop its own `RANGE_HEADER` branch (`read-highlight.ts:204-215`
   and the regex) — it would be a second parser and is dead once the header is
   stripped upstream; the `limit` then counts code lines only. Update its test
   (`read-highlight.test.ts:81`) to the new contract.
4. Memoisation (`readHlCache`) unchanged: key is the tool item.

### Files

1. `packages/core/src/read-range.ts` — `headerLine` in the result.
2. `packages/core/test/read-range.test.ts` — pin `headerLine` (plain, hooked, spilled, whole read → null).
3. `packages/tui/src/read-highlight.ts` — remove header handling; add/host `readBodyText`.
4. `packages/tui/src/render-lines.ts` — `readLines` and plain path use it.
5. `packages/tui/test/read-range-row.test.ts`, `read-highlight.test.ts` — tests below.
6. `apps/mobile` — none (pin test only if missing).

### Failure modes

- Whole-file read starting with a line that looks like a header → `servedReadRange`
  is null → nothing stripped (test).
- Hook note first → header is line 1: strip line 1, keep the note (test).
- Spilled ranged read → `headerLine` null, banner shown as today; range label in
  the header unchanged.
- Header only, no body (empty range) → body becomes empty → `plainToolBody`
  returns no lines; the row keeps its header alone (verify no bare `⎿`).
- Error result (`status !== "ok"`) → `servedReadRange` null → output untouched.
- Args ask past end of file: parser reads the header, not args (unchanged).

### Tests

Red before green on the buggy code (§9), via `itemLines` as in `read-range-row.test.ts`:
1. Collapsed ranged read: no output line contains `lines 40-120 of 310]` (the raw
   header); first body line is the first code line.
2. «+N more lines»: a 20-line body with threshold/preview shows `N = lines − preview`
   without counting the header (assert the exact number).
3. Expanded (`expandAll: true`): header absent, code line count equals the file lines.
4. Whole read whose first line is `[x lines 1-2 of 3]`: shown verbatim.
5. Hooked: note kept, header gone. 6. Spilled: unchanged.
7. Non-vacuity by mutation: make `headerLine` always `null` → tests 1–3 fail.
Core: `headerLine` table in `read-range.test.ts`.

## Execution

*— claude-sonnet-5-5, 2026-12-05*

**Load-bearing check:** held — `servedReadRange` validates `lines[hooked ? 1 : 0]` of `output` (or `spill.head`); no code changed that contract.

**Repro / red:** new tests run against the unchanged TUI first: 5 of the row tests failed on the property (e.g. `⎿ [src/routes/auth.ts lines 40-120 of 310]` then `""` for header-only; hook case showed the header line after the note).

**As built (dependency order):**
1. `packages/core/src/read-range.ts` — result gains `headerLine: number | null` (0, 1 after a hook note, `null` when spilled).
2. `packages/tui/src/read-highlight.ts` — `readBodyText(tool)` = `cleanReadText` minus line `headerLine`; `RANGE_HEADER` and the header branch of `highlightRead` removed (limit counts code lines only).
3. `packages/tui/src/render-lines.ts` — `readLines` and the plain path use `readBodyText`; an empty body returns `[]` (header-only → row header alone, no bare `⎿`).
4. Tests: `core/test/read-range.test.ts` (`headerLine` 0 / 1 hooked / null spilled), `tui/test/read-range-row.test.ts` (collapsed, +N exact = 15, expanded, whole-read verbatim, hook note kept, header-only), `tui/test/read-highlight.test.ts` (new `highlightRead` contract + `readBodyText`).
5. Mobile: no change; `apps/mobile/test/file-body.test.ts:124-133` already pins the header being stripped from the body.
6. `changelog.d/tui-read-range-preview.fixed.md` (the brief asked for one; the plan said none).

**Drift:** none in code. Spilled case is covered by the core table (`null`) only: the TUI spill path (`spillBody`) never goes through `readBodyText`.

**Mutations:** `headerLine` always `null` → 11 fail (row tests + core table). `headerLine` ignoring the hook (always 0) → 2 fail (core hook table + TUI hook test). Reverted.

**Tests:** `bun test` on the three touched files + `read-range.test.ts`: all pass with `FORCE_COLOR=3`. Without it, 3 colour-level assertions in `read-highlight.test.ts` (`\x1b[38;2` truecolor) fail in this shell; they assert colour depth only and are unrelated to the header. Biome on changed files: clean. Not run (orchestrator's gate): full suite, typecheck.

## Review

*— (reviewer)*

### Round (claude-opus-5-5)

Verdict: PASS. Diff reviewed; core/tui/tools tests 94 pass (FORCE_COLOR=3), lint clean, typecheck clean. Header found by the same parser (no 2nd regex); hook note kept; whole-file and error reads untouched; no privacy leaks. Mobile gate not needed (TUI/core only). No HIGH/MEDIUM findings.

*— claude-opus-5-5, 2026-12-05*
