# feat/tui-read-range — a ranged Read row says which lines were read

> **Status:** implementation (APPROVED)
> **Branch:** `feat/tui-read-range`
> **Size:** S · **Blast:** contained · **Suited:** Sonnet exec + standard review
> **Changelog:** `changelog.d/tui-read-range.added.md`

## Context

*— claude-sonnet-5-5, 2026-12-05*

Owner 05/12 («ok riga del tool read», TODO.md): the header of a ranged `fs_read`
row shows which lines were read, e.g.
`Read src/routes/auth.ts · lines 40–120 of 310`. Found while building the site
stories.

The truth is the range the tool **served**: the first line of its result,
`[<path> lines A-B of N]` (`packages/tools/src/builtins.ts:188`). It covers
`offset`/`limit` and `path:start:end` (`builtins.ts:150-165`, `:279-287`).

Constraints: a whole-file read, an error, and a running or queued call keep
today's header. The 6-line preview, its numbering and ctrl+o do not change. The
phone gets the same where it shows a Read header.

Today:

- Mac: the header is the raw `args.path`, nothing else
  (`packages/tui/src/render-lines.ts:759-762`).
- Phone: the step line is `basename · A–B` built from the **args** alone
  (`apps/mobile/src/tool-summary.ts:312-348`), so it can disagree with what was
  served. The open body already says `lines A–B of N`
  (`apps/mobile/src/file-body.ts:442-473`).

**Repro** (`.tentacle/tmp/tui-read-range/repro.ts`, 2026-12-05):

```ts
const W = "<this worktree>";
const { toolTitle } = await import(`${W}/packages/tui/src/render-lines.ts`);
const { fsReadTool } = await import(`${W}/packages/tools/src/builtins.ts`);
const text = Array.from({ length: 310 }, (_, i) => `l${i + 1}`).join("\n");
const ctx = { env: { id: "x", readFile: async () => text } } as never;
for (const input of [
  { path: "src/routes/auth.ts", offset: 40, limit: 81 },
  { path: "src/routes/auth.ts:300:400" },
]) {
  const { content } = await fsReadTool.execute(input as never, ctx);
  const args = JSON.stringify(input);
  const item = { kind: "tool", id: "1", name: "fs_read", args, status: "ok", resultText: content };
  console.log("result:", content.split("\n")[0]);
  console.log("  tui  :", toolTitle(item).subtitle);
}
```

```
result: [src/routes/auth.ts lines 40-120 of 310]
  tui  : src/routes/auth.ts
result: [src/routes/auth.ts lines 300-310 of 310]
  tui  : src/routes/auth.ts:300:400
```

The second case asks for 300–400 and gets 300–310: args alone would lie.

## Implementation — APPROVED

*— claude-sonnet-5-5, 2026-12-05*

### Orchestrator decisions

The owner delegated the details. None of these touches an AGENTS §7 trust rule.

1. **Wording, both frontends:** ` · lines A–B of N` (en dash), also when A = B.
   Same as the phone's open body (`file-body.ts:467`).
2. **Path shown with a range:** the path the result header names, so a
   `:start:end` suffix is dropped.
3. **A narrow row cuts the path, never the range.**
4. **Running / queued:** Mac unchanged; the phone keeps its args range
   (`· 40–120`). **Error / denied:** path only on both (the phone today shows
   the args range there; it stops).
5. **Phone, ok:** `auth.ts · lines A–B of N` replaces `auth.ts · A–B`. With no
   served header: basename only.
6. **Empty slice** (offset past the end, header `lines 500-499`): path only.
7. The open phone body keeps its own `lines A–B of N · LANG` line, although the
   step line now repeats it.

### Load-bearing assumption

A ranged text read's result starts with `[<path> lines A-B of N]`, and both
frontends hold that text when the row is drawn.

- Written at `builtins.ts:188-189`; a whole read returns the bare content
  (`:280-281`). The repro above shows it.
- Mac: `ToolItem.resultText` / `spill` (`packages/tui/src/state.ts:160,165`;
  resume `resume.ts:153-160`).
- Phone: `output` / `spill` on the row (`transcript.ts:1028`,
  `transcript-history.ts:226`), already parsed by `file-body.ts:373,448`.

### Preconditions

- The header is not always the first line:
  - **Spilled:** the content starts with the banner; the original head is in
    `spill.head` (`packages/agent/src/result-pipeline.ts:92-105`).
  - **Hook rewrote the input:** one line `[hook] input modified by hook …` is
    prepended (`packages/agent/src/agent.ts:3639-3641`) and the stored args stay
    the model's own, so the args may not ask for a range.
- The header's path is `args.path` when `offset` or `limit` is given, else
  `args.path` without its `:start[:end]` suffix (`builtins.ts:279-287`,
  `:150-165`).
- A PDF refuses line ranges (`builtins.ts:261-263`), so it never writes this
  header.
- `fitSubtitle` cuts the **tail** (`packages/tui/src/tool-expand.ts:106-128`).
  Appending the range to the subtitle would lose it on a long path.
- The phone step line is one line with `flex: 1`, cut at the tail too
  (`apps/mobile/src/ui/StepNode.tsx:569-580,859`).
- Both frontends import `@tentacle/core` (`render-lines.ts:27`,
  `file-body.ts:22`); the phone never imports the TUI (`tool-summary.ts:7-9`).

### Design

**One pure function** in `packages/core/src/read-range.ts`:

```ts
servedReadRange(row: {
  name: string; args: string; status: string;
  output?: string; spill?: { head: string };
}): { path: string; label: string } | null   // label: "lines 40–120 of 310"
```

It returns non-null only when all of these hold:

- `name === "fs_read"`, `status === "ok"`, args parse and `path` is a string;
- the text is `spill.head` when spilled, else `output`;
- if its first line starts with `[hook] input modified by hook `, that line is
  skipped (`hooked`);
- not `hooked` → the args must ask for a range (`offset`, `limit` or a suffix),
  and the expected path is the one the tool writes (Preconditions). This gate
  stops a whole file whose first line merely looks like a header;
- `hooked` → the expected path is `args.path` or its stripped form;
- the line is exactly `[<expected path> lines A-B of N]` (match the path as a
  literal prefix, then anchor the rest), and `B >= A`.

The numbers come only from the result, never from the args.

**Mac** (`render-lines.ts`): `toolTitle` also returns `suffix`
(`" · lines …"` or `""`); with a served range, `subtitle` is the served path.

- (As built: `suffix` is absent, not `""`, when there is no range, so the
  existing `toEqual` tests of `toolTitle` hold.)
- Collapsed: `room = budget - stringWidth(suffix)`. If `room >= 2`, draw
  `fitSubtitle(subtitle, room) + suffix`; else `fitSubtitle(subtitle + suffix,
  budget)`. The header stays one row.
- Expanded: `targetRows(subtitle + suffix, cols)`.
- Queued rows and group summaries need no change: no result, so no suffix.
- The body path (`plainToolBody`) is untouched.

**Phone:**

- `rowSubtitle(name, raw, result?)` (`tool-summary.ts:339`). Without `result`,
  or while queued/running: today's output. For `fs_read` with `result`: `ok`,
  `error` and `denied` give the basename (of the served path when there is one).
- A new `rowSubtitleTail(row): string` returns `· lines …` (with its leading
  space) from `servedReadRange`, else `""`.
- `StepRowView` gets an optional `subtitleTail`, set in `stepRowView`
  (`tool-steps.ts:794`). `stepA11yLabel` (`:674`) says subtitle + tail as one
  part, and its `Pick` gains `output` and `spill`.
- `StepNode.tsx` draws the tail as its own `Text` with `flexShrink: 0` beside a
  shrinking subtitle, inside the `flex: 1` slot. Without a tail the tree is as
  today.
- `TranscriptRow.tsx` passes `subtitleTail` at the settled tool row (`:977`).
  The group's live row (`:874`) is running, so it has none.

### Files

1. `packages/core/src/read-range.ts` (new) + one export line in
   `packages/core/src/index.ts`.
2. `packages/tui/src/render-lines.ts`.
3. `apps/mobile/src/tool-summary.ts`, `apps/mobile/src/tool-steps.ts`,
   `apps/mobile/src/ui/StepNode.tsx`,
   `apps/mobile/src/screens/transcript/TranscriptRow.tsx`.
4. `changelog.d/tui-read-range.added.md`:
   `- **A partial read says which lines it read.** The Read row shows, for example, «lines 40–120 of 310», in the terminal and on the phone.`
5. Tests below.

No protocol, persistence or tool change.

### Failure modes

| Case | Result |
|---|---|
| Whole-file read, even one whose text looks like a header | path only |
| Error, denied, running, queued | no `lines … of N` |
| Asked past the end of file | the served, clamped range |
| Empty slice (`B < A`) | path only |
| Spilled ranged read | range from `spill.head` |
| Header cut by a tiny `spill.head`, pruned or unreadable text | path only |
| Hook rewrote the input | served range if the path matches, else path only |
| Hook redirected the read to another file | path only (the row never gives one file's lines under another's name) |
| Path with spaces, `[`, regex characters, a Windows drive | literal prefix match |
| Resumed / attached session | same text stored, same header |
| Very narrow terminal | range kept while it fits, else one cut line |

### Tests

Red first (§9): each new assertion must fail on its property, not on an import
(add a stub `servedReadRange` returning `null` before the core tests).

- `packages/core/test/read-range.test.ts`: every row of the table above, plus
  `offset` only, `limit` only, suffix, and `offset` with a suffix-looking path.
- `packages/tools/test/builtins.test.ts`: contract. Run `fsReadTool` for both
  range forms and feed its real result to `servedReadRange`, so a change of the
  header's format fails here.
- TUI (the existing `render-lines` test pattern, SGR stripped): header shows the
  range; narrow width keeps it and stays one row; expanded target shows it;
  whole-file and error headers unchanged; the body lines are equal to before.
- `apps/mobile/test/tool-summary.test.ts`: ok / error / running; the cases
  without `result` (`:311-325`) stay green. The tool-steps test: `subtitle`,
  `subtitleTail` and the a11y label.
- Mutation check: drop the args gate → the look-alike whole-file test fails.

Validation: narrow files per slice, then `bun run check`. If
`apps/mobile` cannot resolve `@tentacle/core` in this worktree (it did not
during planning), run `bun install` first.

### Notes / debt

- `N` is the tool's count (`split("\n")`, `builtins.ts:184`): a file ending in a
  newline counts one more line. Shown as served; changing the tool is out of
  scope.
- The `:start:end` parsing now exists in one more place (also `builtins.ts:150`,
  `tool-summary.ts:322`, `packages/agent/src/prune.ts:278`). The contract test
  guards the one this change adds.
- `StepNode`'s layout has no automated render check here: verify on the
  simulator with a long basename, or leave it listed as unverified.

## Execution

*— claude-sonnet-5-5, 2026-12-05*

Load-bearing check: the Repro on the base commit printed the headers
`lines 40-120 of 310` and `lines 300-310 of 310`, while the TUI showed the bare
args path. After the change it prints:

```
tui  : src/routes/auth.ts · lines 40–120 of 310
tui  : src/routes/auth.ts · lines 300–310 of 310
```

As built, in order:

1. `bun install` in the worktree (`apps/mobile` had no `node_modules`).
2. `packages/core/src/read-range.ts` + export. Red with a `null` stub: 7 of 14
   core tests failed (the other 7 expect `null`; see the mutations).
3. `render-lines.ts`. Red: 4 of 7 tests in the new
   `packages/tui/test/read-range-row.test.ts`. The contract test is in
   `builtins.test.ts`.
4. Phone. Red with a stub `rowSubtitleTail`: 3 tests failed (the running/queued
   one passes on both, it pins today's output). Then `tool-summary.ts`,
   `tool-steps.ts`, `StepNode.tsx`, `TranscriptRow.tsx`. Group members draw
   through the same settled-row call, so one pass-through covers them.
5. Changelog fragment.

Drift: `toolTitle`'s `suffix` is optional (see Design). Without a tail,
`StepNode`'s tree is unchanged. `output-sticky.ts` needs nothing: it skips file
bodies.

Mutations (each reverted):

| Mutation | Failed |
|---|---|
| args gate dropped | the look-alike whole-file test (core and TUI) |
| `B >= A` dropped | empty slice |
| suffix never reserved | narrow row keeps the range |
| header format changed in the parser | the `builtins` contract test |

Narrow run: 418 pass, 0 fail (12 files). `tsc -p apps/mobile` clean; Biome clean
on the changed files. The full gate is left to the orchestrator. No protocol
change.

**Unverified:** `StepNode`'s tail layout on a device. Open a ranged read with a
long basename on the simulator: the name is cut, `· lines …` stays.

### Fix round 1

*— claude-sonnet-5-5, 2026-12-05*

Review finding 1 (HIGH, mockup-kit drift): **FIXED**. Ran `bun run mockup-kit`
and no hand edit: `tokens.css` gains the three `--m-step-subtitle-*` variables;
`kit-data.json` gains the three styles and the new source hashes of
`TranscriptRow.tsx`, `tool-steps.ts` and `StepNode.tsx`. No production code
changed.

`bun test scripts/test/mockup-kit.test.ts`:

```
red (before):   tokens.css:412 … ≠ source «--m-step-subtitle-slot-flex: 1;»   41 pass, 1 fail
green (after):  42 pass, 0 fail
mutation (--m-step-subtitle-tail-flex-shrink line removed):
                tokens.css:414 … ≠ source «--m-step-subtitle-tail-flex-shrink: 0;»   41 pass, 1 fail
regenerated:    42 pass, 0 fail
```

Biome clean on the two generated files. The simulator gate was not rerun (no app
source changed). The full gate is left to the orchestrator.

## Review

*— claude-opus-5-5, 2026-12-05*

**Verdict: REQUEST-CHANGES** — the behaviour holds; the test gate is red.

1. **HIGH** — `tools/mockup-kit/generated/tokens.css:412` was not regenerated
   after the new styles (`apps/mobile/src/ui/StepNode.tsx:884-886`).
   `bun run test` fails `scripts/test/mockup-kit.test.ts:351` («drift …
   --m-step-subtitle-slot-flex»), so `bun run check` is red and the branch
   cannot merge. Fix: `bun run mockup-kit`, commit the output, rerun the gate.

**Gate:** typecheck and lint clean; `bun run test` 24914 pass, 16 skip, 1 fail
(finding 1). The five touched test files: 202 pass.

**Premises** (all TRUE): header written by the range path of `fs_read`; spill
keeps the original head in `spill.head`; a hook rewrite prepends one line
(`clipText` adds no newline); a PDF refuses line ranges; `fitSubtitle` cuts the
tail; the phone rows carry `output`/`spill`. The Repro on `main` was not rerun.

**Mutations** (temporary, reverted; `git status` clean before this section):
spill ignored, args gate dropped, expanded suffix dropped, a11y tail dropped,
hook line not skipped, `B >= A` dropped, suffix never reserved. Each made a test
fail.

**Attacks tried:** other `toolTitle` callers (label or queued only: no effect);
look-alike header in a whole read (rejected); long hook args (still one line);
privacy scan of added lines (nothing). No §7 invariant is touched.

**Simulator** (iOS 26, `--only 29-tool-rows`): `29-tool-rows PASS 106 s` ·
`GATE PASS — 1 passed, 0 failed, 0 known-bug, 0 quarantined`. The open-group
shot shows `Read notes.txt · lines 1–20 of 41` on one row. The flow asserts
nothing about the tail (visual evidence only, no red run). Still unverified: a
basename long enough to be cut.

**Executor:** tight to the plan; left the full gate unrun, which hid finding 1.
The exec commit says `deepseek` but Execution is signed `claude-sonnet-5-5`:
check the signature.

### Round 2

*— claude-opus-5-5, 2026-12-05*

**Verdict: PASS.** Finding 1 is fixed. `4898e4c1` changes only the two
generated mockup-kit files and this doc.

- Mutation (the `--m-step-subtitle-cut-flex-shrink` line removed): the drift
  test fails, 41 pass, 1 fail. Reverted; tree clean before this section.
- `bun run typecheck` and `bun run lint` clean; `bun run test` 24915 pass,
  16 skip, 0 fail (the drift test checks the regenerated files against source).
- Simulator not rerun: no app source changed since the round 1 run.
