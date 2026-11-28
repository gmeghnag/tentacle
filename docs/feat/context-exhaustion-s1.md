# feat/context-exhaustion-s1 — pure context-budget planner + stop classifier

> **Status:** implementation (**APPROVED**) · execution · review
> **Branch:** `feat/context-exhaustion-s1`
> **Type:** feat · **Size:** S · **Blast:** contained · **Suited:** Sonnet plan, DeepSeek exec, standard Review
> **Changelog:** `none` — pure code with no caller yet; nothing a user can see changes.

## Context

*— claude-sonnet-5-5, 2026-11-28*

Slice 1 of 5 of `docs/eval/context-exhaustion.md` (read 'The pattern' points 1
and 3, and 'Owner decisions' Q1–Q5). Today a full context and a real output
limit arrive as the same `length` stop, and nothing computes the room left. This
slice adds the two pure decisions (how much room, why the round stopped).
**No provider, agent-loop, config or protocol change**; wiring is slices 2 and 4.

**Repro** (2026-11-28, the capability is missing):

```
$ rg -n "classifyStop|effectiveWindow|planContextBudget" packages apps
(no matches)
$ rg -nw "ContextManager|DefaultContextManager|ContextBudget" packages apps -g '*.ts' -g '*.tsx'
packages/core/src/context.ts          lines 5, 6, 62, 69, 71, 79, 82
packages/core/test/context.test.ts    lines 2, 5, 7
```

So `ContextManager` has no live caller: only its definition and its own test.

## Implementation

*— claude-sonnet-5-5, 2026-11-28* — **APPROVED** (owner delegated the details)

### Load-bearing assumption

A `length` stop can be attributed to the window from data the loop already has:
the plan of that request plus the round's `usage`.

Verified in code:
- `done` carries `usage?` and `stopReason?` (`packages/core/src/model.ts:262-276`),
  and the loop reads both there (`packages/agent/src/agent.ts:1740-1750`).
- `promptTokens` is the whole prompt, cache hits included (`model.ts:224-227`).
  OpenAI asks for it (`packages/providers/src/openai-provider.ts:565`);
  Anthropic sums the cached parts (`anthropic-provider.ts:247-256`).
- A **missing** count arrives as `0`, not absent (`openai-provider.ts:398-400`,
  `anthropic-provider.ts:378-381`). So `0` means unknown.
- The prompt size before sending already exists: `estimateUsed`
  (`packages/agent/src/context-awareness.ts:148`).

**Not verified:** that the owner's 27/11 empty rounds satisfy the inequality, or
that llama-server reports `usage` on a `length` stop. The replay needs the
owner's session log; the planning session was not allowed to read it. To verify:
take the `usage` of the two rounds of 27/11 23:47 and check
`promptTokens + completionTokens ≥ 112700` (115000 − 2300). The tests here
prove the rule on constructed numbers only. The fake server that stops at
`n_ctx` is slice 2.

### Preconditions

- Stop reasons classifyStop receives: `"stop" | "length" | "tool_calls" |
  "other"` (`model.ts:259`), or `undefined` from a provider that says nothing
  (`agent.ts:1715-1716`).
  - OpenAI: `length`→`length`; `tool_calls`/`function_call`→`tool_calls`; any
    other value→`stop` (`openai-provider.ts:472-482`); no `finish_reason`→`other`
    (`:463`).
  - Anthropic: `max_tokens`/`refusal`→`length`; `tool_use`→`tool_calls`; any
    other→`stop` (`anthropic-provider.ts:66`, `:425-430`); none→`other` (`:392`).
- Error shapes: `ModelRequestError` has `name`, `status`, `body`
  (`openai-provider.ts:78-92`, thrown at `:353` and `anthropic-provider.ts:204`).
  In-band `ModelServerError` has `name`, `serverMessage`, `serverType?`,
  `serverCode?` (`openai-provider.ts:100-111`, thrown at `:376-395` and
  `anthropic-provider.ts:227-229`, `:339-343`). Status `0` is synthesized by the
  provider (`anthropic-provider.ts:354`, `:369`).
- `core` depends only on `protocol` (`packages/core/package.json`), so errors are
  matched **structurally**, never by importing the provider classes.
- `maxTokens` is optional in the resolved config (`packages/config/src/resolve.ts:180`)
  and in `ChatRequest` (`model.ts:290`).

### Design

New module `packages/core/src/context-budget.ts`: no I/O, only type imports
(`ModelStopReason`, `Usage` from `./model.ts`).

```ts
export const CONTEXT_MARGIN_DIVISOR = 50;   // margin = 2 % of the window
export const CONTEXT_FLOOR_TOKENS = 4096;
export type ContextPressure = "ok" | "warn" | "ultimatum" | "full";

export interface ContextBudgetInput {
  readonly window: number;                  // effective window
  readonly promptTokens: number;            // anchored prompt size
  readonly configuredMaxTokens?: number | undefined;
}
export interface ContextBudget {
  readonly window: number;
  readonly promptTokens: number;
  readonly margin: number;
  readonly room: number;                    // may be negative
  readonly configuredMaxTokens?: number | undefined;
  readonly maxTokens: number;               // what to send; meaningless when "full"
  readonly clamped: boolean;                // the window, not the config, set maxTokens
  readonly level: ContextPressure;
}
export function planContextBudget(input: ContextBudgetInput): ContextBudget;
export function effectiveWindow(config: number, server?: number): number;

export type StopClass =
  | "completed" | "output_limit" | "context_full"
  | "stream_cut" | "empty" | "server_refused_context";
export interface StopInput {
  readonly stopReason?: ModelStopReason | undefined;
  readonly usage?: Usage | undefined;
  readonly budget?: ContextBudget | undefined;   // the plan of THIS request
  readonly error?: unknown;                      // what the stream threw
  readonly produced: boolean;                    // non-blank answer text or a tool call
}
export function classifyStop(input: StopInput): StopClass | undefined;
export function isContextRefusal(error: unknown): boolean;
export function isContextFull(stop: StopClass | undefined): boolean;
```

**`planContextBudget`**
- `window` not a positive integer, or `promptTokens` not finite or `< 0` →
  `RangeError` (a `NaN` would otherwise read as `ok`). A fractional prompt is
  rounded up.
- A `configuredMaxTokens` that is not a finite number `> 0` is unset (and is
  omitted from the result).
- `margin = Math.ceil(window / 50)` (integer division form: no float drift).
- `room = window − promptTokens − margin`.
- `maxTokens = max(0, configured === undefined ? room : min(configured, room))`.
- `clamped = configured === undefined || room < configured`.
- `level`, on room, tested in this order: `room < 4096` → `full`;
  `room ≤ 6144` (1.5×floor) → `ultimatum`; `room ≤ 12288` (3×floor) → `warn`;
  else `ok`.

**`effectiveWindow`**: `min(config, server)` when `server` is a positive integer,
else `config`. A larger server never overrides (Q3).

**`classifyStop`**, first match wins:
1. `error !== undefined`: `isContextRefusal(error)` → `server_refused_context`,
   else `undefined` (not a stop this module classifies; the caller propagates the
   error as today).
2. `stopReason === "other"` → `stream_cut`.
3. `stopReason === "length"` (with or without output):
   - no `budget` → `output_limit` (today's behaviour);
   - `prompt` = `usage.promptTokens` if `> 0`, else unknown; `completion` =
     `usage.completionTokens` if `> 0`, else unknown;
   - a. configured set and `completion ≥ configured` → `output_limit`;
   - b. `prompt` known and `prompt + (completion ?? 0) ≥ window − margin` →
     `context_full`;
   - c. `budget.clamped` and (`completion` unknown or
     `completion ≥ budget.maxTokens`) → `context_full`. The cap that was hit was
     the window's. With no usage this is the "counted prompt" fallback:
     `clamped` is derived from it;
   - d. else `output_limit`.
4. `"stop"`, `"tool_calls"`, `undefined` → `produced ? "completed" : "empty"`.

**`isContextRefusal`**
- The value is an object with `name === "ModelRequestError"` and `status === 400`
  and a string `body`, or with `name === "ModelServerError"`. Anything else →
  `false` (a plain `Error` quoting the phrase is not a server refusal).
- Phrases, case-insensitive: `exceeds the available context size`,
  `context_length_exceeded`, `prompt is too long`.
- `ModelServerError`: test `serverMessage`, `serverType`, string `serverCode`.
- `body`: if it parses as a JSON object, test only the `message`, `code`, `type`
  strings of it and of its `error` object (or `error` itself when a string), so a
  400 that echoes user input cannot trigger a compaction. If it does not parse,
  test the whole text.

**`isContextFull`**: true for `context_full` and `server_refused_context`.

**Retirement.** Delete `ContextManager`, `DefaultContextManager` and the old
`ContextBudget` interface from `context.ts`, plus their test. The new
`ContextBudget` takes the name, so removal and export land together. `context.ts`
keeps `countTokensBounded`, `COUNT_TOKENS_CAP_MS` and `TokenCounter` (used by
`token-counter.ts:10`).

### Files

In this order:
1. `packages/core/test/context-budget.test.ts` (new).
2. `packages/core/src/context-budget.ts` (new).
3. `packages/core/src/index.ts`: add `export * from "./context-budget.ts";`
   after the `context.ts` line (`:30`).
4. `packages/core/src/context.ts`: remove the three declarations; rewrite the
   header to cover only the token counter and the bounded count.
5. Delete `packages/core/test/context.test.ts`.

Nothing else. No changelog fragment, no `protocol.d/` note.

### Failure modes

| Case | Behaviour |
|---|---|
| `length`, no usage (or `0`/`0`) | `context_full` if the plan was clamped, else `output_limit` |
| `length`, no budget | `output_limit`, as today |
| Prompt under-estimated | server stops → rule 3b on measured usage; or refuses → `server_refused_context` |
| Server window far below config (26/11) | `output_limit` until slice 2 feeds the server's `n_ctx` to `effectiveWindow` |
| Unrelated error (401, 500, network, status 0) | `undefined`; error path unchanged |
| Bad planner input | `RangeError`; an invalid server window is ignored |
| Small window (about 12.5k or less) | never `ok`; about 4.1k or less, always `full`. Accepted: Q4 constants are fixed |

**Obligations for slice 2** (found while verifying; nothing to do here):
- Send exactly `budget.maxTokens`, and pass the provider's effective default cap
  as `configuredMaxTokens` (Anthropic has one, `anthropic-provider.ts:667-668`).
  Rule 3c depends on both.
- Anthropic throws (status 0) on a `max_tokens` stop during a tool call
  (`anthropic-provider.ts:360-373`): usage is lost, so it cannot be classified.
- An Anthropic context-window stop reason (believed to be
  `model_context_window_exceeded`; check the API docs) would normalise to `stop`
  today (`:425-430`) and must map to `length`.
- Anthropic `refusal` is `length`; with usage and room left it stays
  `output_limit`.
- In a pod the error body does not cross the tunnel: a `ModelRequestError`
  becomes "the model endpoint answered 400 …"
  (`packages/client/src/remote-client.ts:4928-4929`, `:4966-4973`), and
  `ModelServerError` is not mapped there. The laptop must classify and send a
  fixed marker, never the body (AGENTS §7).

### Tests

`bun:test`, tables, in `context-budget.test.ts`. Base: `window 115000` (margin
2300), `configured 32768`.

**Planner**
- Levels at each edge, `promptTokens` → room, level: 100411 → 12289 `ok`;
  100412 → 12288 `warn`; 106555 → 6145 `warn`; 106556 → 6144 `ultimatum`;
  108604 → 4096 `ultimatum`; 108605 → 4095 `full`; 113000 → −300 `full`,
  `maxTokens 0`.
- Clamp: 79932 → `maxTokens 32768`, `clamped false`; 79933 → 32767, `true`.
- Configured unset (and `0`) → `maxTokens = room`, `clamped true`.
- `configured 1000`, prompt 20000 → `maxTokens 1000`, level `ok` (level reads
  room, not `maxTokens`).
- Margin: 130048 → 2601; 1000000 → 20000; 32768 → 656.
- `RangeError`: window `0`, `NaN`, `1.5`; prompt `-1`, `NaN`. Prompt `10.2` → 11.

**`effectiveWindow`** (config 115000): no server → 115000; 32768 → 32768;
130048 → 115000; `0`, `-1`, `NaN`, `1.5` → 115000.

**`classifyStop`, `length`** — budget `B(p)` = plan with prompt `p`:

| budget | usage (prompt, completion) | expected | pins |
|---|---|---|---|
| B(111800) | 111800, 1000 | `context_full` | the 27/11 shape |
| B(20000) | 20000, 32768 | `output_limit` | real limit |
| B(79932) | 79932, 32768 | `output_limit` | 3a before 3b |
| B(20000) | 111700, 1000 | `context_full` | 3b boundary |
| B(20000) | 111699, 1000 | `output_limit` | 3b boundary − 1 |
| B(100000) | 99000, 12700 | `context_full` | 3c clamp hit |
| B(100000) | 100000, 500 | `output_limit` | clamped, cap not hit |
| B(100000) | 0, 500 | `output_limit` | prompt unknown, cap not hit |
| B(100000) | 100000, 0 | `context_full` | completion unknown |
| B(100000) | 0, 0 | `context_full` | zeros = unknown |
| B(100000) | none | `context_full` | counted fallback |
| B(20000) | none | `output_limit` | unclamped fallback |
| none | 111800, 1000 | `output_limit` | no budget |
| unset cap, prompt 20000 | 20000, 500 | `output_limit` | short of the room |
| unset cap, prompt 20000 | 20000, 92700 | `context_full` | room filled |

**`classifyStop`, rest**
- `other` → `stream_cut` (produced or not).
- `stop`, `tool_calls`, `undefined` × produced → `completed` / `empty`.
- Refusals → `server_refused_context`: 400 JSON body
  `{"error":{"message":"the request exceeds the available context size"}}`; 400
  JSON with `error.code "context_length_exceeded"`; 400 Anthropic-shaped
  `prompt is too long: 210000 tokens > 200000 maximum`; 400 plain text body;
  `ModelServerError` shape by message, and by code.
- → `undefined`: same phrase with status 500 or 0; plain `Error` with the phrase;
  400 other body; 400 JSON echoing the phrase only in another field
  (`{"error":{"message":"bad tool schema"},"input":"prompt is too long"}`);
  `error: null`; a string.
- An error wins over `stopReason: "length"`.
- One test builds the real `ModelRequestError` / `ModelServerError` field names as
  plain objects; add a comment pointing at `openai-provider.ts:78-111` (core must
  not import providers).
- `isContextFull`: true for the two classes, false for the other four and
  `undefined`.

**Red before green.** First create `context-budget.ts` as a typed stub (planner
returns level `ok` and zeros; `effectiveWindow` returns `config`; `classifyStop`
returns `"completed"`; predicates `false`). Run the test file and paste the
**assertion** failures. Then implement.

**Mutations** (each must fail a test, then revert): swap rules 3a and 3b; drop
rule 3c; change `room < 4096` to `≤`; treat completion `0` as known; test the raw
body even when it parses as JSON.

**Gate:** `bun test packages/core/test/context-budget.test.ts` while iterating;
`bun run check` before done.

### Orchestrator decisions

*— claude-sonnet-5-5, 2026-11-28* (delegated; recommended option taken; none
weakens an AGENTS §7 trust rule)

- **D1** Six classes as listed. A refusal stays `server_refused_context` (slice 2
  learns the window from it); `isContextFull` makes the ladder treat it as
  `context_full`.
- **D2** Cap unset → `maxTokens = room`, marked clamped (the Q4 formula with an
  unlimited cap).
- **D3** `classifyStop` takes one object and adds `produced`: stop reason, usage,
  budget and error cannot tell `empty` from `completed`. An unrelated error
  returns `undefined`, not an invented class.
- **D4** A reached configured cap is `output_limit` even near the window (eval
  rule); the next pre-flight plan then reports `full`.
- **D5** Only the three decided phrases. vLLM and proxy wordings are not added
  unverified; they keep today's error.
- **D6** Delete `ContextManager` now (no live caller).
- **D7** Levels follow Q1's room thresholds; the eval's `ok|tight|full` and the
  "90/95 %" wording in Q3/Q5 are superseded by them.

## Execution

*— deepseek-v4.1-flash, 2026-11-28*

**Load-bearing check re-run first** (as briefed): `rg -n
"classifyStop|effectiveWindow|planContextBudget" packages apps` → no matches
(exit 1); the `ContextManager`-word grep still shows only `context.ts:5,6,62,69,71,79`
and its own test. The capability is missing exactly as Context describes — not
stale. The Implementation's preconditions were re-verified against the source
before writing code: `ModelStopReason`/`Usage`/`done{usage,stopReason}`
(`packages/core/src/model.ts:259,224-235,264-276`),
`ModelRequestError`/`ModelServerError` field names
(`packages/providers/src/openai-provider.ts:78-92,100-110`), the loop reading both
on `done` (`packages/agent/src/agent.ts:1740-1752`), and `core`'s dependencies
(`packages/core/package.json`: `protocol` + `zod` only). No drift found.

**As built, in the Implementation's order:**

1. `packages/core/test/context-budget.test.ts` (new, 324 lines) — tables as
   specified: planner edges/clamp/margin/`RangeError`, `effectiveWindow`, the 15
   `length` rows (labeled with the property each pins), the rest of the stop
   reasons, refusals by shape, `isContextFull`. Error shapes are built as plain
   objects with a comment pointing at `openai-provider.ts:78-111` (core must not
   import providers).
2. `packages/core/src/context-budget.ts` as a **typed stub** (planner → level
   `ok`/zeros, `effectiveWindow` → `config`, `classifyStop` → `"completed"`,
   predicates `false`), plus steps 3–5 below so the stub compiles (the old
   `ContextBudget` had to leave `context.ts` for the new name to be importable).
   **Red** — assertion failures only, no import/compile error:

   ```
    79 tests across 1 file: 23 pass, 56 fail, 97 expect() calls
   (fail) isContextRefusal > in-band server error by code is a refusal
     expect(received).toBe(expected)  Expected: true  Received: false
   (fail) isContextFull > "context_full" → %s
     expect(received).toBe(expected)  Expected: true  Received: false
   ```
3. Implemented `planContextBudget` (`RangeError` on a non-positive-integer
   window or a non-finite/negative prompt; ceil of the prompt; `margin =
   ceil(window/50)`; `room`; the Q4 formula with an unset cap ⇒ `maxTokens =
   room`, `clamped`; room-tested level order), `effectiveWindow` (`min`, an
   invalid or larger server value ignored), `classifyStop` (error → refusal or
   `undefined`; `other` → `stream_cut`; `length` → 3a/3b/3c/`output_limit`;
   else `produced ? completed : empty`) and `isContextRefusal` (`name`/`status
   400`/`body` or `ModelServerError`, three phrases, a JSON body read only at
   `message`/`code`/`type` of itself and of its `error`, an unparseable body as
   whole text), `isContextFull`. `maxTokens`/`clamped`/`level` are exactly the
   reviewed formulas.
4. `packages/core/src/index.ts:31` — `export * from "./context-budget.ts";`
   right after the `context.ts` line.
5. `packages/core/src/context.ts` — `ContextBudget`, `ContextManager`,
   `DefaultContextManager` deleted; header rewritten to the token counter and
   the bounded count; `countTokensBounded`, `COUNT_TOKENS_CAP_MS`, `TokenCounter`
   kept (still imported by `token-counter.ts:10`).
6. `packages/core/test/context.test.ts` deleted (its only subject was
   `DefaultContextManager`).

**Green:** `bun test packages/core/test/context-budget.test.ts` → 79 pass, 0
fail, 115 `expect()` calls. `rg -n "ContextManager|DefaultContextManager"
packages apps` → no matches. `bunx biome check` on the four touched files → clean
(the only hand-fix needed after `--write` was `noParameterAssign` in
`matchesPhrase`).

**Mutations** (script `.tentacle/tmp/context-exhaustion-s1/mutate.py`: patch →
run the file → restore; the source was byte-identical afterwards, printed
`restored: True`):

| Mutation | Result |
|---|---|
| 1. swap rules 3a and 3b | 78 pass / **1 fail** — `plan 79932, usage 79932/32768 → output_limit (3a before 3b)` |
| 2. drop rule 3c | 75 / **4 fail** — `99000/12700`, `100000/0`, `0/0` rows |
| 3. `room < 4096` → `≤` | 78 / **1 fail** — `prompt 108604 leaves room 4096 (ultimatum)` |
| 4. completion `0` counts as known | 77 / **2 fail** — `100000/0`, `0/0` |
| 5. test the raw body even when it parses as JSON | 78 / **1 fail** — `the phrase only in another field is not` |

Every mutation kills a test; none is vacuous.

**Drift from the Implementation:** one, deliberate and inside the plan's intent.
The spawn prompt asked for a `changelog.d/` fragment; the approved Implementation
says **none** ("pure code with no caller yet; nothing a user can see changes"),
and AGENTS §10 exempts dev/internal work from the curated changelog. No fragment
was written. `scripts/test/changelog-guard.test.ts` only validates the
well-formedness of fragments that exist, so this cannot fail the gate — but the
orchestrator should overrule if it wants one anyway. No `protocol.d/` note: no
wire change. `packages/protocol/schema/protocol.json` untouched: no schema change.

**Not verified here (naming it, per §5):** that the owner's 27/11 empty rounds
satisfy `promptTokens + completionTokens ≥ 112700`, and that llama-server reports
`usage` on a `length` stop — unchanged from the Implementation's *Not verified*;
the tests prove the rule on constructed numbers. Also unverified by me: repo-wide
typecheck, since the gate is run after this hand-off (I ran only the narrow test
file and biome on the changed files).

## Review

*— claude-sonnet-5-5, 2026-11-28*

**Verdict: PASS** — no HIGH or MEDIUM findings.

**Signature:** the spawn prompt asked for `claude-opus-5-5`, but this session
runs as `claude-sonnet-5-5`, so it is signed as such. That is the planner's
model (the executor was DeepSeek): the plan may share blind spots with this pass.

**Gate:** touched test file 79 pass, 0 fail, 115 `expect()`; `bun run typecheck`
OK; `bun run lint` OK (2837 files). Full suite not run (not in the brief given).

**§7:** the diff is pure `core` code plus a deletion. It changes no provider,
loop, protocol or persistence path. No new function has a caller to wire.

**Attacks tried**
- Real `ModelRequestError` / `ModelServerError` instances with a llama-server
  style message: both detected.
- `safeText` in both providers returns the whole body, so it does not truncate
  valid JSON. A long echo in a valid object is ignored.
- A top-level JSON array that echoes the phrase matches. The plan only restricts
  fields for objects; no provider path producing such a body was shown.
- Rules 3a–3c against the failure table (zero or missing usage, unset cap):
  as planned.

**Mutations** (by Edit, reverted; `git diff` empty before this section)
- Ignoring `clamped` in rule 3c: 1 fail (non-vacuous).
- Removing the `serverType`, top-level `message`/`code`/`type`, string `error`
  and `error.type` matches together: 79 pass. These branches are unpinned; the
  code matches the plan.
- My batch script needed approval and was not run. The Execution mutation
  results were not reproduced.

**Not checked:** the Repro on `main`, the full premise table, and the
Implementation's own *Not verified* item (27/11 usage numbers).

**Executor:** the code and test diff matches the Implementation.
