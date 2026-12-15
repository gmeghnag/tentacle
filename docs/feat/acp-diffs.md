# feat/acp-diffs — ACP diff content: `oldText`/`newText` rebuilt from the patch hunks (v2b)

> **Status:** implementation (APPROVED, ready to execute)
> **Branch:** `feat/acp-diffs`
> **Size:** S · **Blast:** contained · **Suited:** a weaker model may execute; standard in-context Review
> **Changelog:** `changelog.d/acp-diffs.added.md`

Design source: `docs/eval/acp-adapter.md`: Option B, phasing row **v2b** (`:397`), the mapping table row for `ToolCall` (`:168`: "Diff rebuilt from hunks (v2b)"), F1–F18 and owner decisions D1–D5 (all as recommended). v1a (`acp-adapter-daemon`), v1b (`acp-sessions-resume`) and v2a (`acp-in-process`) are merged. None is restated here.

## Context

*— claude-sonnet-5-5, 2026-12-15*

Owner approval 15/12 («completiamo anche il lavoro su acp v1 e acp v2»). Today a write tool's result reaches the editor as a plain text block: `eventToUpdates` maps `tool_result` to `content: [{type:"content", content: textBlock(result.content)}]` (`packages/cli/src/acp-map.ts:350-366`), e.g. `wrote 12 bytes to a.ts (+1 -0)`. The patch that `fs_write`/`fs_edit`/`fs_patch` attach (`details.kind: "diff"`, `packages/core/src/tool.ts:24-32`, built at `packages/tools/src/builtins.ts:428,505,560`) is dropped. So Zed shows no diff review for a tentacle edit, which is exactly the gap the eval names (`docs/eval/acp-adapter.md:23`). ACP has a native `diff` content block `{type:"diff", path, oldText?, newText}` for this.

**Spike B (Zed capture):** `.tentacle/tmp/acp-adapter/zed-capture.jsonl` does **not** exist (checked 2026-12-15; the folder holds the spike scripts and `OWNER-STEPS.md` only). The permission design stays v1a's F-list defaults ("match" + "inline" fallback, F1); this slice does not touch the permission path. How Zed renders a diff built from partial text is therefore **unverified** (see Failure modes, Execution).

**Repro** (feature missing; the executor re-runs it on current `main` before any edit): a unit call `eventToUpdates({type:"tool_result", id:"t1", name:"fs_edit", result:{content:"edited", details:{kind:"diff", path:"a.ts", patch:<patch>, added:1, removed:1}}}, state)`. On `main` the `content` array holds one `{type:"content"}` block and no `{type:"diff"}` block. This is the first red test below.

## Implementation

*— claude-sonnet-5-5, 2026-12-15* · **APPROVED.** The owner delegated the details (15/12). No choice below weakens an AGENTS §7 trust rule: the change is a pure projection of data the adapter already holds, on the client side of the daemon boundary. It adds no capability, no protocol field and no persisted format.

### Load-bearing assumption

**The adapter sees the structured diff, so it never has to parse `text/x-diff` off the wire: `AgentEvent.tool_result.result.details` already carries `{kind:"diff", path, patch}`, and `patch` is a standard unified diff whose hunks can be inverted into old/new text.**

Proof:
- The adapter consumes `AgentEvent`s (`eventToUpdates(event: AgentEvent, …)`, `packages/cli/src/acp-map.ts:315`), the output of `createLocalRuntime`'s `RemoteClient`. That client's reverse mapping already rebuilds `details` from the wire's `resource` block with `uri` under `DIFF_SCHEME` and `text` = the patch (`packages/client/src/mapping.ts:296-305`). The in-process place (v2a) carries the tool's own `details` directly. So both places hand `eventToUpdates` the same `ToolResultDetail` (`packages/core/src/tool.ts:24-32`, `ToolResult.details` `:99`).
- The patch format is fixed by one producer: `createTwoFilesPatch(path, path, before, after, "", "")` (`packages/tools/src/builtins.ts:53`). Observed on the repo's `diff` package (run from `packages/tools`, 2026-12-15) for before `"x\ny\nz\n"`, after `"x\nY\nz\nw"`: `Index: a/b.ts\n====…\n--- a/b.ts\t\n+++ a/b.ts\t\n@@ -1,3 +1,4 @@\n x\n-y\n+Y\n z\n+w\n\\ No newline at end of file\n`. Hunks are ` `/`-`/`+` lines under `@@ -a,b +c,d @@`, with `\ No newline at end of file` markers.
- What a hunk can and cannot give: its ` ` and `-` lines are the old text of that region, its ` ` and `+` lines the new text. The unchanged parts of the file outside the hunks (3 lines of context at most) are **not** in the patch, so the rebuilt text is the hunk's region, not the whole file. This is the eval's wording too: "rebuild from the hunks".

### Preconditions

- `ToolResult.details` is optional and only the three write tools set it (`builtins.ts:428,505,560`); every other result has none and keeps today's output.
- `fs_write` on a new file calls `makeDiff(path, "", content)` (`builtins.ts:420-428`: `before` is `""` when the read throws). Its patch is `@@ -0,0 +1,N @@` with only `+` lines. This is how "create" shows: old side empty.
- `path` in the details is the tool's own argument. It is display text that came through the daemon, so it passes `untrustedText` like every other daemon-sourced string (`acp-map.ts:8-10`, `:148`). The old/new texts are the user's own file content; they are passed through unchanged (a sanitiser would corrupt code; the editor renders a diff block as text, not as markup).
- ACP's `diff` content block is `{type:"diff", path, oldText?: string|null, newText: string}` in the SDK pinned by D1 (a). **Executor: confirm the exact optionality of `oldText` against the installed SDK types before writing the mapper**, and type the result with the SDK's own `ToolCallContent` (a type-only import, F18).
- The stream order (`tool_start` → `tool_phase` → `tool_result`, `acp-map.ts:332-366`) and the F1 ask path are untouched.

### Design

One new pure function in `packages/cli/src/acp-map.ts`:

`diffBlocks(path: string, patch: string): DiffBlock[]` where `DiffBlock = {type:"diff", path, oldText?: string, newText: string}`.

1. Skip header lines (`Index:`, `====`, `---`, `+++`) until the first `@@ -a,b +c,d @@`. A line that starts a hunk header is parsed with a strict regex; one that does not match ends parsing (no guessing).
2. Per hunk, walk its lines: ` ` → old+new, `-` → old, `+` → new, `\ No newline at end of file` → strip the trailing `\n` of the side the previous line belonged to (` ` both, `-` old, `+` new). Stop reading at the declared line counts `b`/`d` (so a `+`-prefixed line of the *next* section can never be misread), then continue with the next `@@`.
3. **One diff block per hunk**, each with its own `oldText`/`newText` (the region, context included). A pure-add hunk (`-0,0`) has no `oldText` (omitted, i.e. a new file); a pure-delete hunk has `newText: ""`. A patch with zero hunks (an unchanged rewrite, `makeDiff` on equal text) yields no block, and the result keeps its text block (below).
4. Why one block per hunk, not one joined block: joining hunks with a placeholder would invent text that is in neither file, and the editor would offer it as file content. Per-hunk blocks stay true to the data. (The reported behaviour of Zed on a diff whose old text is only a fragment is the unverified part; see Failure modes.)

Wiring in `eventToUpdates`' `tool_result` case: `content` becomes `[...diffBlocks(path, patch).map(b => ({type:"diff", ...b})), {type:"content", content: textBlock(result.content)}]` when `event.result.details?.kind === "diff"`; otherwise unchanged. The text block stays after the diffs (the result line `wrote N bytes …` and any hook note remain visible; no silent drop). `rawOutput` is unchanged (it deliberately carries no second copy of the text). A failed call (`isError`) with `details` is mapped the same way: it does not occur today (tools set `details` only on success), but the rule is "diff iff details", not "diff iff success".

Out of scope, stated so nobody expects it: the diff inside the **permission ask** (`session/request_permission`'s `toolCall.content`). The ask is raised before the write, when no patch exists yet (the tool computes it while running; `unifiedDiff` at `builtins.ts:67-81` exists for the workflow editor's pre-write preview but the broker request carries only the call's arguments). A pre-write diff in the ask would be a separate slice, and the F-list default for the ask stays as built. No new protocol field, no daemon change, no `protocol.d/` note.

### Files

1. `packages/cli/src/acp-map.ts`: add `diffBlocks` (pure, exported) and the `tool_result` wiring; `path` through `untrustedText`.
2. `packages/cli/test/acp-map.test.ts`: the table tests and the wiring tests below.
3. `packages/cli/test/acp-journey.test.ts`: one journey row (below).
4. `changelog.d/acp-diffs.added.md`: `- **Edits show as diffs in ACP editors.** The files tentacle writes or edits arrive in Zed (and other ACP editors) as native diff blocks instead of a text line.`

No other file changes. No new dependency.

### Failure modes

- **Patch we cannot parse** (a header-less string, an unknown line prefix, a hunk shorter than its declared counts, a non-numeric `@@`): `diffBlocks` returns `[]` for that patch (no partial block), and the result is the text block alone, exactly today's behaviour. Converges to the pre-slice output; never a half-diff. Pinned by a table row per case.
- **Binary / huge diff.** The tools build a patch only for text they wrote. A very large patch makes a large frame: cap at a fixed total of old+new text per result (a constant in `acp-map.ts`, 256 KiB). Over the cap: no diff blocks, and the text block gets an appended line ``diff omitted (N KiB)`` so the omission is visible, not silent. (The TUI shows the same patch whole; the cap protects the stdio frame, not the user's view.)
- **Pre-existing no-newline-at-EOF files, CRLF.** `\ No newline` handled as in Design step 2. CRLF lines keep their `\r` (the patch preserves it); the old/new texts round-trip byte-for-byte for the region. A table row pins both.
- **New file / deleted content.** Add-only hunk → `oldText` omitted; delete-only → `newText: ""`. Pinned.
- **Empty patch / no hunks.** No diff block; text block only.
- **Zed renders a fragment diff badly (unverified).** The editor may line the fragment up against the whole file wrongly, or only show it as a standalone diff. Containment: the text block is always kept, the data is true to the patch, and the change is one mapping function: if Spike B shows a bad render, it is reverted or turned into a text-only fallback in one place. Mark in Execution as unverified until the owner's Zed run.
- **Untrusted display text.** `path` sanitised (above). Old/new text is file content and is passed as is; a pod is not a place here (the adapter has the daemon and local places only), and the editor treats a diff block's text as data.
- **Version skew.** None: no wire change. An older editor that does not know `diff` blocks is an ACP-level concern (the block is stable ACP v1, in the SDK pinned by D1).
- **Windows stdio:** the `\n` handling is line-based on the patch string (always `\n`, from the `diff` package), independent of the platform. The stdio path itself is **unverified on Windows** (not runnable here).

### Tests

Red before green (§9): the first two tests fail on `main` because there is no diff block; the executor shows that output before writing `diffBlocks`.

`packages/cli/test/acp-map.test.ts` (pure, table-driven; inputs are real `createTwoFilesPatch` output pasted as strings, so the format is pinned, and one row computes its patch with the `diff` package from `packages/tools`' dev side if importable, else is literal):
- `tool_result` with `details.kind:"diff"` → `content[0]` is `{type:"diff", path, oldText, newText}` and `content[last]` is the text block. **(red on main)**
- modification hunk: old `["x","y","z"]`, new `["x","Y","z"]` region → exact `oldText`/`newText` strings. **(red on main)**
- two hunks → two diff blocks, in order, each its own region (no joined placeholder).
- create (`-0,0 +1,N`) → `oldText` omitted; delete-only → `newText: ""`.
- `\ No newline at end of file` on the old side, the new side and both; CRLF content.
- a `+`-prefixed content line like `+++ b` inside a hunk is kept as content (the line counts bound the walk, not the prefix).
- malformed rows (no `@@`, bad header, hunk shorter than declared, unknown prefix) → `[]` and a text-only result.
- over the size cap → no diff blocks, "diff omitted" line present.
- a result with no `details`, and one with `details.kind` other than `"diff"` → byte-identical to today's output (regression).
- `path` with control characters/escapes is sanitised (same helper test as `locationsOf`).

Non-vacuity by mutation (§9): break the `-`/`+` side assignment (swap old/new), break the count bound, drop the no-newline strip, remove the wiring; each must fail at least one row. The executor records the four runs.

**Core journey test (AGENTS §8)** in `packages/cli/test/acp-journey.test.ts`: the editor fake at its real boundary (its real `initialize`), the real in-process/daemon stack from the existing rig (`acp-rig.ts`), the model scripted to call `fs_edit` on a temp-file workspace. The editor approves the permission ask, then asserts the stream: a `tool_call_update` with a `{type:"diff"}` block whose `oldText`/`newText` match the edit, the file changed on disk, and the text block still follows. Cross-cutting rules crossed: permission routing / single broker (the write is gated through the same ask, answered by the fake editor), the F1 ask-before-announce order (unchanged, the diff rides the result only), and persistence ownership (the result's `details` are stored by whichever place wrote the log; nothing new is written). Red on `main` (no diff block), kept running across v1a–v2a rows already in that file.

## Execution

*— claude-sonnet-5-5, 2026-12-15*

Load-bearing check re-run: holds (`AgentEvent.tool_result.result.details` is `{kind:"diff", path, patch}`; SDK `oldText?: string | null` confirmed in the installed SDK types).

As built, in order:
1. Red: tests + a stub `diffBlocks` returning `[]` → 9 fail on assertions (`acp-map.test.ts`: 17 pass / 9 fail).
2. `packages/cli/src/acp-map.ts`: `DiffBlock`, `DIFF_TEXT_CAP` (256 KiB), `diffBlocks` (strict, count-bounded, `[]` on anything unplaceable, `path` via `untrustedText`) and the `tool_result` wiring (diff blocks first, text block last; over the cap: no blocks and `diff omitted (N KiB)` appended to the text). Green: 26 pass.
3. Journey row in `acp-journey.test.ts` (+ `editCall` in `acp-rig.ts`, rig given `fsEditTool` through its existing `tools` option): the ask is approved, the edit lands on disk, the last `tool_call_update` has the diff block then the text block, one ask on the single broker. Red with the wiring removed, green with it (journey file: 5 pass).
4. `changelog.d/acp-diffs.added.md`.

Mutations (each on `acp-map.test.ts`, then reverted; final state 26/26): swap old/new side of `-` lines → 7 fail; count bound `||`→`&&` → 5 fail; drop the no-newline strip → 1 fail (EOF-marker row); remove the wiring → 2 fail (and the journey).

Drift: none from the Design. The journey needs `fsEditTool` registered in the rig (default is `fsWriteTool` only).

Unverified: how Zed renders a diff block that holds only a hunk region (Spike B capture absent; verify in the owner's Zed run). Windows stdio not runnable here. Live use not done, so the task stays in `execution`.

## Review

*— claude-opus-5-5, 2026-12-15* (fresh context; different family from the executor)

**Verdict: APPROVE-WITH-NITS.** Touched tests 31 pass / 0 fail, `bun run lint` clean, `bun run typecheck` clean (full `bun run check` not re-run). Mutation: disabling the no-newline strip fails `diffBlocks: no-newline-at-EOF...`; tree restored (git status clean).

1. (nit) The diff block `path` is the tool's relative argument; ACP docs ask for an absolute path. Same as existing `locationsOf`; check against Zed.
2. (nit) Fragment-only `oldText` per hunk: Zed render unverified (the plan says so). The text block is always kept.
3. (nit) The size cap counts UTF-16 chars, not bytes.

Attacks tried: malformed headers/short hunks (`[]`, text only); a `+++` content line (bounded by counts); cap overflow (diff omitted, text kept); the journey checks permission routing (one ask). No privacy leaks. No §7 invariant touched.

Executor: followed the plan.
