# fix/error-detail-clean — No class name or «Error:» in any failure detail

> **Status:** implementation (APPROVED — owner delegated the details, 2026-12-09)
> **Branch:** `fix/error-detail-clean`
> **Type:** fix · **Size:** S · **Blast:** contained · **Suited:** any (a weaker model may execute; standard in-context Review)
> **Changelog:** `changelog.d/error-detail-clean.fixed.md` — «**A failed turn no longer shows the error's class name.** …»

## Context

*— claude-sonnet-5-5, 2026-12-09*

Task 5 of `docs/eval/output-surfaces-audit.md` («Proposed tasks»). Owner rules
in force («Owner decisions»): variant A; `Error ·` only outside the chat (a chat
failure stays `Warning ·`); and **«always drop superfluous information»** —
every message keeps only what the reader needs to understand or act: no class
names, no `Error:`, an errno only after the human sentence, as `(EEXIST)`.

Two detail sources still print `String(error)`, which for an `Error` is
`<ClassName>: <message>`:

- the TUI's failed-turn detail: `modelErrorNotice` returns `String(error)` for a
  local model (`packages/tui/src/model-error.ts:40-43`), and that string is the
  `detail` of `Warning · The model returned an error` (`packages/tui/src/state.ts:518`,
  fed from `useTurnDriver.ts:756-760`). Pinned today as `⎿ Error: boom`
  (`packages/tui/test/notice-typed.test.ts:50-52`) and
  `modelErrorNotice(new Error("boom"), false) === "Error: boom"`
  (`packages/tui/test/model-error.test.ts:21`);
- the one-shot / plain-REPL trace line `[error] ${String(error)}`
  (`packages/cli/src/render.ts:119`), pinned as
  `[error] ModelRequestError: model request failed with status 400`
  (`packages/cli/test/oneshot-session.test.ts:192`, whose title says «keeps its class»).

The third item of the audit row, the `[config error]` errno, is **already done**
by `feat/cli-voice`: `whyOf` strips the `CODE: ` prefix and `say.ts` renders
`why (CODE)` (`packages/cli/src/say.ts:242-248`, `:170-177`; `[config error]`
no longer exists in `packages/*/src`). Nothing to do there except reuse it.

**Repro** (executor re-runs on current `main` before any edit; scratch
`.tentacle/tmp/error-detail-clean/`): `bun -e` calling
`modelErrorNotice(new Error("boom"), false)` → `"Error: boom"`;
`errorLine(new Error("boom"), true)` → `"[error] Error: boom\n"`.

## Implementation

*— claude-sonnet-5-5, 2026-12-09 — APPROVED (no AGENTS §7 trust rule is weakened: only the text of a local failure changes; the remote branch already uses `.message` and stays untouched)*

### Load-bearing assumption

An `Error`'s class name never carries information the reader acts on: the
message is the whole reason. Proven in the code: the remote branch already
shows only `error.message` (`model-error.ts:44-45`) and `whyOf` too
(`say.ts:243`); `daemon-log.ts` keeps `name` in the crash file for diagnosis
(`daemon-log.ts:29-44`) — that file is a log, not a detail, and is not touched.

### Preconditions

- `@tentacle/core` is a dependency of both `cli` (`packages/cli/package.json:18`)
  and `tui` (`packages/tui/package.json:13`), so one pure helper serves both
  (AGENTS §7: logic in a pure module). `packages/core/src/index.ts` is the barrel.
- `whyOf` is pinned by `packages/cli/test/say.test.ts:121-140`; its behaviour
  must not change (it will delegate to the core helper).
- The one-shot's `[error]` tag stays in this task: the trace-stream voice
  belongs to `feat/cli-voice-pod-daemon` (eval row 4; `say-voice-lint` baseline).

### Design

New pure module `packages/core/src/error-reason.ts`, exported from the barrel:

```ts
/** Why a thrown value failed — words only: no class name, no `Error:` prefix. */
export function splitError(error: unknown): { why: string; errno?: string };
/** `why (ERRNO)`, the one-line form of {@link splitError}. */
export function errorDetail(error: unknown): string;
```

Rules (D1–D3):

1. **D1 — class name dropped.** An `Error` → its `message` (never `String(error)`).
   A non-Error value → `String(value)`, with one leading `<Word>Error: ` prefix
   stripped (`/^[A-Z][A-Za-z0-9]*Error: /`; a thrown string `"Error: x"` → `x`).
2. **D2 — errno after the sentence.** If `error.code` matches `/^E[A-Z0-9]+$/`:
   the leading `CODE: ` is stripped from the message and the code is returned
   separately; `errorDetail` joins them as `why (CODE)`. This is exactly today's
   `whyOf` logic, moved.
3. **D3 — nothing left → no detail.** An empty `message` with no errno gives
   `why: ""`; callers keep their own fallback (`modelErrorNotice` already says
   `"turn failed"` for an empty remote message — reuse that for local).

Wiring (no new code path, two call sites switch to the helper):

- `modelErrorNotice` local branch: `errorDetail(error)` (empty → `"turn failed"`);
  the remote branch keeps its one-line / cap / hint pipeline, but takes `raw`
  from `splitError(error).why` so a remote errno also reads `… (CODE)`
  — no: the remote branch is unchanged (its text is the daemon's and already
  message-only; changing it risks the 600-char cap tests). Only the local branch moves.
- `render.ts` `errorLine`: `[error] ${errorDetail(error)}` (tag unchanged).
- `say.ts` `whyOf`: delegates to `splitError`; same return shape.

Chat stays `Warning`; no `Error ·` is added in the chat. No `✗` (owner Q5).

### Files

In dependency order:

1. `packages/core/src/error-reason.ts` (new) + export in `packages/core/src/index.ts`.
2. `packages/cli/src/say.ts` — `whyOf` delegates (≈6 lines → 1).
3. `packages/cli/src/render.ts:119` — `errorLine` uses `errorDetail`.
4. `packages/tui/src/model-error.ts:40-43` — local branch uses `errorDetail`.
5. Tests (below) and `changelog.d/error-detail-clean.fixed.md`.

### Failure modes

- `error` is not an Error (string, number, `null`, object): `String(value)`;
  `null`/`undefined` → `"null"`/`"undefined"` as today; never throws.
- An Error subclass with an own `code` that is not an errno (`"ERR_X"`,
  numeric 400): not split, the message is kept whole (the regex is the same as `whyOf`'s).
- A message that itself starts with `Error: ` (a re-wrapped error): D1 strips
  one prefix only for non-Error values; for an `Error` the message is shown as
  written (changing the words of a message is not this task).
- Empty message: D3 above — the notice never shows a bare `Warning ·` with an
  empty `⎿` row.
- A secret/escape in the message: unchanged by this task (the remote branch's
  `oneLine`, `say.ts`'s `field` clean control chars as before).

### Tests

Red first, each shown failing on `main`'s code on the assertion, not an import error
(write the core test with the import in place and a stub export returning
`String(error)` if the module does not exist yet):

- `packages/core/test/error-reason.test.ts` (new): `Error("boom")` → `{why:"boom"}`;
  `TypeError("x")` → `x` (no class); `ModelRequestError`-named error → message only;
  errno error `EEXIST: file exists, mkdir 'a'` → `{why:"file exists, mkdir 'a'", errno:"EEXIST"}` and
  `errorDetail` → `file exists, mkdir 'a' (EEXIST)`; non-errno `code` kept whole;
  strings: `"raw"` → `raw`, `"Error: x"` → `x`, `"Not an Error: x"` unchanged;
  `null`, empty message.
- `packages/tui/test/model-error.test.ts:21` → `"boom"`; `modelErrorNotice("raw", false)` stays `raw`;
  new: local errno error → `… (EPIPE)`; empty-message Error → `"turn failed"`; the
  remote tests (`:11-56`) pass unchanged.
- `packages/tui/test/notice-typed.test.ts:50-52` → `detail: "boom"`, row `"  ⎿ boom"`.
- `packages/cli/test/oneshot-session.test.ts:187-193` → title «the error shows no class»,
  `toContain("[error] model request failed with status 400")` and
  `not.toContain("ModelRequestError")`.
- `packages/cli/test/repl.test.ts:135-144` and `output-streams.test.ts:186`: re-run;
  update only a pinned `Error: ` if any.
- `say.test.ts:121-140` (whyOf) unchanged and green — proves the delegation.
- **Non-vacuity by mutation:** make `errorDetail` return `String(error)`; the core,
  tui and one-shot tests above must all fail; revert.

### Notes / debt

- Many `error instanceof Error ? error.message : String(error)` copies remain
  (`config-run.ts`, `packages-cmd.ts`, …). They already show only the message
  (the non-Error branch has no class). They migrate to `errorDetail` in
  `feat/cli-voice-subcommands` / `-pod-daemon`, not here (disjoint files, eval rows 3–4).
- A remote failure's errno is not moved after the sentence (daemon-supplied text,
  untrusted, capped): deliberate.

## Execution

*— claude-sonnet-5-5, 2026-12-09*

- **Repro on current code:** `modelErrorNotice(new Error("boom"), false)` → `"Error: boom"`; `errorLine(new Error("boom"), true)` → `"[error] Error: boom\n"`. Load-bearing check (remote branch and `whyOf` already message-only) holds.
- **Red first:** the three tui/cli tests failed on the assertion before the wiring (3 fail / 16 pass).
- **Built:** `packages/core/src/error-reason.ts` (`splitError`, `errorDetail`) + barrel export; `say.ts` `whyOf` → `splitError`; `render.ts` `errorLine` → `errorDetail`; `model-error.ts` local branch → `errorDetail(error) || "turn failed"`; tests per plan (core test new; model-error, notice-typed, oneshot-session updated); fragment `changelog.d/error-detail-clean.fixed.md`.
- **Drift:** the D1 regex is `/^(?:[A-Z][A-Za-z0-9]*)?Error: /` (the plan's form did not strip a bare `Error: x`; caught by the test). `errorDetail` of an empty message with an errno gives `(EPIPE)`. `repl.test.ts`, `output-streams.test.ts` needed no change (green).
- **Mutation:** `errorDetail` → `String(error)`: 8 fail (5 core, 2 model-error, 1 one-shot); reverted, 54 pass. (`notice-typed` pins `failTurn` state only, so it does not exercise the helper.)
- Gate (typecheck/lint/full suite) not run by me, per the budget.

## Review

*— (reviewer)*

*— claude-opus-5-5, 2026-12-09*

Verdict: PASS. Scope `main...HEAD`; no HIGH/MEDIUM findings.

- Gate: 5 touched files 54 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean. Full suite not run.
- Mutation: `errorDetail` returning `String(error)` fails 4 of 6 core tests; reverted, tree clean.
- Privacy: no IP, user, host or key path in the diff.
- §7: no invariant touched. `splitError` is pure; the remote branch is untouched, so daemon text stays untrusted.
- LOW: `say.ts:16` comment lost a space (`code,`<area>`).
- LOW: a core-test case, `errorDetail(new Error(""))`, passes on the mutated code too, so it is vacuous.
