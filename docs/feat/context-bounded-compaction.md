# feat/context-bounded-compaction — compaction that always fits (chunked, rolling, keep recent)

> **Status:** implementation (APPROVED — orchestrator, owner-delegated 2026-12-08)
> **Branch:** `feat/context-bounded-compaction`
> **Size:** M · **Blast:** cross-module · **Suited:** strong model executes (agent package, feeds the load-bearing slice 4); fresh-context Review recommended
> **Changelog:** `changelog.d/context-bounded-compaction.fixed.md` — one bullet: `/compact` now works on a conversation as large as (or larger than) the model's window — it summarises in pieces that each fit — and keeps the most recent exchanges verbatim.

Slice 3 of `docs/eval/context-exhaustion.md` («Bounded compaction (chunked,
rolling, keep recent)»). Slices 1 (`495ca26c`, planner/classifier) and 2
(`030ad98d`, clamp, `context_full`, effective window) are on `main`. Slice 4
(`feat/context-recovery-ladder`) will CALL what this task exposes.

## Context

*— claude-opus-5-5, 2026-12-08*

**Trigger (owner, 08/12, TUI on Qwen4 NVFP4, 262,144-token window):**
`TurnFailedError: the context window is full: the next request needs ~255.2k of
262.1k tokens — it was not sent`. Slice 2 now refuses the round honestly; the
only way out is `/compact`, and `/compact` cannot work at that size: it renders
the WHOLE conversation into ONE summariser request
(`packages/agent/src/compact.ts:108-129`) with no `maxTokens`, so the provider
sends the configured output cap (`packages/core/src/model.ts:388-392`) on top of
a prompt that already fills the window.

**Binding owner decisions** (eval «Owner decisions», 2026-11-28): Q1
auto-compaction is the safety net, on by default, run by the ladder (slice 4) —
this slice only makes compaction itself fit; Q2 `contextPrune` stays OFF
(this slice does not touch pruning); Q3/Q6 effective window and soft default
(below, D2); Q4 margin 2 %, floor 4 096 (`context-budget.ts:21-24`, reused);
Q5 a compaction stays a persisted epoch — superseded history per
`sessions.keepSuperseded`, unchanged; summary shown on tap — unchanged
(`compaction-view.ts`, `turn-feed.ts:105`).

**Repro** (2026-12-08, current `main` = `a472a2d9`; `.tentacle/tmp/context-bounded-compaction/repro.ts`):

```ts
// A fake server with a 262,144-token window (4 chars/token): `length` when
// prompt + max_tokens overflow it, a llama.cpp-worded 400 when the prompt alone does.
import type { ChatMessage, ChatRequest, ModelProvider, StreamEvent } from "@tentacle/core";
import { summarizeConversation } from "../../../packages/agent/src/compact.ts";

const WINDOW = 262_144;
const tokens = (r: ChatRequest) =>
  Math.ceil(r.messages.reduce((n, m) => n + m.content.length, 0) / 4);
const sizes: number[] = [];
const fake: ModelProvider = {
  id: "fake-262k",
  maxOutputTokens: 32_768,
  async *stream(r: ChatRequest): AsyncIterable<StreamEvent> {
    const p = tokens(r);
    sizes.push(p);
    if (p > WINDOW) {
      throw Object.assign(new Error("400"), {
        name: "ModelRequestError",
        status: 400,
        body: '{"error":{"message":"the request exceeds the available context size"}}',
      });
    }
    yield { type: "text", delta: "partial brief" };
    const out = r.maxTokens ?? 32_768;
    yield p + out > WINDOW
      ? { type: "done", stopReason: "length", usage: { promptTokens: p, completionTokens: WINDOW - p } }
      : { type: "done", stopReason: "stop", usage: { promptTokens: p, completionTokens: 10 } };
  },
};

for (const target of [255_200, 300_000]) {
  sizes.length = 0;
  const history: ChatMessage[] = [{ role: "system", content: "sys" }];
  for (let i = 0; history.length < 10_000 && tokens({ messages: history }) < target; i++) {
    history.push({ role: "user", content: `q${i} ${"u".repeat(4000)}` });
    history.push({ role: "assistant", content: `a${i} ${"a".repeat(16_000)}` });
  }
  try {
    await summarizeConversation(fake, history);
    console.log(`history ~${tokens({ messages: history })} tok: OK`);
  } catch (e) {
    console.log(`history ~${tokens({ messages: history })} tok: requests=${sizes.length} sizes=${sizes} -> ${(e as Error).name}: ${(e as Error).message}`);
  }
}
```

Output:

```
history ~260100 tok: requests=1 sizes=260488 -> CompactError: model's summary was cut off (the output limit) — conversation left intact — retry /compact, or raise the model's output limit
history ~300116 tok: requests=1 sizes=300546 -> ModelRequestError: 400
```

One request carrying everything; near the window the cut is misreported as the
OUTPUT limit (the advice «raise the output limit» makes it worse); past the
window, a raw 400. The executor re-runs this on `main` before any edit; after
the change the same script (pointed at the new API with a window) must show
several requests, each ≤ the window, and a summary.

## Implementation

*— claude-opus-5-5, 2026-12-08*

### Load-bearing assumption

**Every summariser request can be sized before it is sent, and a request that
still does not fit is detectable afterwards — so a bounded split-and-retry
always converges or fails cleanly.** Proof:

- The window is known to the agent: `budgetWindow(contextBudget, serverWindow())`
  (`packages/agent/src/agent.ts:2574-2583`, `:2456-2469`); `contextBudget` is
  always wired by the CLI (`packages/cli/src/wiring.ts:1180-1185`) and for
  sub-agents (`packages/agent/src/subagent.ts:614-618`).
- A request can be estimated locally (`HeuristicTokenCounter`,
  `packages/core/src/token-counter.ts:23-60`, rounds up at 4 chars/token) and
  counted exactly where the provider can, bounded and never throwing
  (`countTokensBounded`, used at `agent.ts:2504-2513`; `ModelProvider.countTokens`,
  `model.ts:386`).
- The output can be capped per request (`ChatRequest.maxTokens`, `model.ts:326`)
  — the knob slice 2 already uses for rounds (`agent.ts:1886-1888`).
- A request that did not fit is classified, not guessed: `classifyStop` maps a
  `length` stop with `prompt + completion ≥ window − margin` to `context_full`
  (`context-budget.ts:165-186`) and a server refusal to `server_refused_context`
  (`:151-154`, `isContextRefusal` `:217-258`); `isContextFull` (`:285-287`).
  The summariser's reader already sees the `done` event's `usage` and
  `stopReason` (`model.ts:289-291`, read at `compact.ts:65-79` — it keeps only
  `stopReason` today; it will keep `usage` and catch the stream's error).

### Preconditions

- **The summary message's shape and position do not change.** It stays the
  FIRST user message of the compacted history: the daemon finds it that way
  (`packages/daemon/src/hosted-session.ts:6020`, «their first user message is the
  head this session installed»), `awaitsAnswer` compares identity (`:4232-4235`),
  the TUI finds it (`packages/tui/src/turn-feed.ts:105`), and every view keys on
  `COMPACTION_SUMMARY_HEAD` / the `compacted` stamp (`packages/core/src/compaction-view.ts:10-34`).
  ⇒ `hosted-session.ts` needs no change (only its comment at `:6017-6019`
  describes the old shape; the executor may update the comment, nothing else).
- **`Session.compact` stamps `compacted` on every user message of the built
  history** (`packages/agent/src/session.ts:484`, «the only user message
  `compactedHistory` writes»). With a verbatim tail that is FALSE: tail user
  messages would each read as a compaction (`compactionOf`, `compaction-view.ts:25-34`)
  → spurious separators and the user's text shown as a brief on resume. ⇒ the
  stamp must go on the summary only (this is why `session.ts` changes).
- **Context-awareness stamps live on messages**: `lastEmitted` returns the LAST
  `contextUsage` in the history (`packages/agent/src/context-awareness.ts:120-128`)
  and `shouldEmit` only emits on a HIGHER step (`:131-140`). A tail message
  carrying a stale «97 %» would suppress every awareness line until the context
  is back above 97 %, and show the model a false fill. ⇒ tail copies drop
  `contextUsage`.
- **A compaction is already an epoch**: the history is replaced, the baseline and
  prune state are forgotten, then persisted (`session.ts:485-490`); the daemon's
  barrier runs in `onReplaced` (`:440-442`). Unchanged — the persisted format,
  the `session/log` entries, and `sessions.keepSuperseded` (wired at
  `packages/cli/src/main.ts:2145`) are untouched. No protocol change.
- **Consecutive user messages are already a normal shape**: today's
  `[system, summary]` is followed by the next turn's user prompt
  (`compact.ts:327-348`), so `summary → user` (a tail opening on a user message)
  adds no new shape.
- **Skills**: carried skills are found by `resultIndex` into the history
  (`compact.ts:206-214`), their bodies left out of the transcript (`:114-116`).
- **Pods**: the summariser uses `this.config.model` (`agent.ts:1450`), which in a
  pod is the laptop's model through the reverse tunnel — no new capability, no
  key moves (AGENTS §7 «model stays on the laptop»: unchanged).

### Design

Everything decision-shaped is pure in `compact.ts` and table-tested; the agent
only supplies the window, the counter and the provider.

1. **Tail (keep recent, pure): `recentTailStart(messages, { window, counter })` → index.**
   The tail is the longest suffix of the history such that:
   (a) its estimated size ≤ `floor(window / 8)` (`KEEP_RECENT_DIVISOR = 8`);
   (b) it starts on a `user` or `assistant` message, and every `tool` message
   in it has its call (`toolCallId` ↔ an assistant `toolCalls[].id`) inside the
   tail — pairs are never split;
   (c) it contains no compaction summary (`compactionOf(m) !== null`) — it
   starts after the last one;
   (d) the head (`[first non-system, tailStart)`) is non-empty — there is always
   something to summarise.
   No valid start → `messages.length` (empty tail, today's shape).

2. **Chunk plan (pure): `planSummaryChunks(lines, budgetTokens, counter)` → `string[][]`.**
   The head is rendered line by line exactly as today (`renderMessage`,
   `compact.ts:32-45`, skills kept out). Lines are packed in order into chunks
   whose estimate ≤ the chunk budget. A single line larger than the budget is
   cut into character pieces, each prefixed `[part i of n]`, packed like lines.
   Planning uses a CONSERVATIVE counter: `HeuristicTokenCounter({ charsPerToken: 3 })`
   (code-heavy text runs nearer 3 than 4 chars/token; slice 2's 4 is right for a
   meter, not for a request that must not overflow).

3. **Budget per call.**
   `margin = ceil(window / 50)` (Q4, `context-budget.ts:21,76`);
   `reserve = min(maxOutputTokens ?? ∞, max(CONTEXT_FLOOR_TOKENS, floor(window / 8)))`
   — sent as the request's `maxTokens`, so the server can never generate past
   the window. Chunk budget = `window − margin − reserve (the reply) − reserve
   (the previous brief, itself a reply capped at `reserve`) − overhead` (overhead
   = system + instruction, counted). Worked: 262,144 window, 32,768 configured →
   margin 5,243, reserve 32,768, chunk ≈ 191k tokens (≈ 2 calls for the trigger's
   255k); 32,768 window → reserve 4,096, chunk ≈ 23.7k. Budget `< CONTEXT_FLOOR_TOKENS` →
   `CompactError("the model's context window (Nk) is too small to compact this
   conversation — conversation left intact")` before any call.

4. **Rolling summary (`summarizeConversation`, extended).** New optional last
   argument `bounds?: { window: number; maxOutputTokens?: number; counter?: TokenCounter }`.
   - No `bounds`, or the whole head fits ONE chunk → ONE call with today's
     exact system + instruction text (`compact.ts:17-24,118-128`); with `bounds`
     it also carries `maxTokens: reserve`.
   - Several chunks → call 1: `COMPACT_SYSTEM` + «Summarise the following
     conversation (the first part; more follows) as a briefing to continue
     from:»; call k > 1: «Here is the briefing so far: <briefing>…</briefing>
     Update it with the next part of the conversation. Keep everything in the
     briefing that still matters; the result replaces it:» + `<transcript>`.
     The last call's text is the summary.
   - **Every call** passes today's guards (cut → `CompactError`, empty →
     `CompactError`, `compact.ts:130-145`): an empty intermediate brief would
     silently drop the earlier parts.
   - **Fit check before sending**: when the provider can count
     (`countTokensBounded`, bounded by `CONTEXT_COUNT_TIMEOUT_MS`), a request over
     `window − margin − reserve` is not sent: its chunk is halved and re-planned.
   - **After sending**: `classifyStop({ stopReason, usage, budget, error, produced })`
     with the call's own `planContextBudget` plan → `isContextFull` → halve that
     chunk and retry; any other error propagates as today; `output_limit` →
     today's cut `CompactError`.
   - **Bounded**: at most `MAX_CHUNK_SPLITS = 3` halvings per chunk; a 4th, or a
     piece that cannot be halved below the budget → `CompactError("a part of the
     conversation does not fit the model's context window even when split —
     conversation left intact")`. Chunk count is finite by construction, so the
     number of calls is bounded.
   - `signal` is passed to every call and checked between calls.

5. **History (`compactedHistory`, extended).** New optional last argument
   `tailStart = messages.length`. Output: `[system?, summary, (skill call,
   result)*, ...tail]`, where tail = `messages.slice(tailStart)` copied with
   `contextUsage` removed. The summary stays the first user message. Returns the
   array as today; the summary is `next.findIndex(role === "user")`.

6. **Skills.** Only skills whose `resultIndex < tailStart` are carried and kept
   out of the transcript; a skill activated inside the tail is already there
   verbatim (not carried twice).

7. **The seam slice 4 calls: `Agent.prepareCompaction(sessionId, messages, signal)`.**
   Moves `session.ts:450-466` into the agent and adds the window: computes
   `window` (`budgetWindow(contextBudget, serverWindow())`, `undefined` with no
   `contextBudget`), the tail, the carried skills (head only), the rolling
   summary, the running note, and returns
   `{ summary, history: ChatMessage[], summaryIndex: number, tailStart: number, calls: number }`
   WITHOUT mutating anything. `Session.compact` = `prepareCompaction` → count
   sizes → stamp `compacted` on `history[summaryIndex]` ONLY → replace → as today.
   Slice 4 runs the same `prepareCompaction` from inside the loop and installs
   it with its own barrier. `Agent.summarize` stays (a thin wrapper, no tail)
   for any other caller.

#### Orchestrator decisions

(owner-delegated, 08/12; none weakens an AGENTS §7 trust rule)

- **D1 — manual `/compact` keeps the tail too** (one behaviour, not two).
  Recommended: the last exchanges verbatim are what the user and model need to
  carry on, and slice 4 needs the current turn's rounds intact. Alternative
  (tail only for the ladder) rejected: two compaction shapes to test and explain.
- **D2 — chunk against the budget window even when it is the soft default
  (Q6).** Q6 forbids *refusing or clamping a request that fits*; chunking at a
  too-small soft window only costs extra summary calls, never a refusal. The
  `maxTokens: reserve` cap is the summariser's own, not the round's clamp.
- **D3 — no `contextBudget` (no window at all) → today's single call, no tail.**
- **D4 — fit = conservative estimate (3 chars/token) + exact count when the
  provider can + reactive halving (≤ 3)**, not the estimate alone: the trigger
  is a local model where an estimate error is a failed compaction.
- **D5 — the summariser's reasoning is NOT switched off** (`reasoningEffort`
  untouched): turning it off is a behaviour change for every model and some
  servers reject it; the reserve (`window/8`, 32k on 262k) covers a reasoning
  pass. A cut stays today's honest `CompactError`.
- **D6 — no progress updates**: a multi-call compaction shows today's
  «compacting» state until done; a per-chunk progress notice is slice 5's typed
  `turn_notice` (display class), not a protocol change here.

### Files

Dependency order; no protocol, daemon, client, cli or tui change.

1. `packages/agent/src/compact.ts` — `recentTailStart`, `planSummaryChunks`,
   the rolling path of `summarizeConversation` (+ `bounds`), `collectSummary`
   keeping `usage` and the stream error, `compactedHistory(…, tailStart)`,
   constants `KEEP_RECENT_DIVISOR`, `MAX_CHUNK_SPLITS`.
2. `packages/agent/src/agent.ts` — `prepareCompaction` (+ a private
   `compactionWindow()` reusing `budgetWindow`/`serverWindow`); `summarize`
   unchanged in signature.
3. `packages/agent/src/session.ts` — `compact` uses `prepareCompaction`;
   stamp only `history[summaryIndex]` (`:484`).
4. `packages/agent/test/compact.test.ts` (+ a new
   `packages/agent/test/compact-bounded.test.ts` if it reads better).
5. `changelog.d/context-bounded-compaction.fixed.md`.
6. Optional: the comment at `packages/daemon/src/hosted-session.ts:6017-6019`
   (shape now `[system?, summary, skills*, tail*]`) — comment only.

### Failure modes

| Case | Convergence |
|---|---|
| A call is cut at the output limit (`output_limit`) | `CompactError` (today's text), history untouched |
| A call does not fit (estimate wrong; `context_full` / `server_refused_context`) | halve that chunk, retry; ≤ 3 halvings, then `CompactError`; history untouched |
| An intermediate or final summary is empty | `CompactError` (today's empty text), history untouched — never a partial brief |
| Abort between/during calls | `signal` rejects; history untouched (`session.ts:457-459` order kept) |
| Window too small for even one chunk | `CompactError` before any call |
| One message larger than the window (a 300k tool output) | cut into `[part i of n]` pieces; summarised across calls |
| History smaller than the tail budget | head kept non-empty (rule d): at least the first exchange is summarised |
| Tail would split a tool call from its result | start moved earlier/later to a valid boundary; none valid → empty tail |
| Previous compaction summary near the end | tail starts after it; the old summary is rolled into the new one |
| Stale awareness stamp in the tail | stripped (`contextUsage` removed on tail copies) |
| Provider cannot count | estimate (3 chars/token) + reactive halving |
| No window (`contextBudget` absent) | today's single call, no tail (D3) |
| Pod session | same provider path through the tunnel; no new pod→laptop capability |
| Version skew | none: no wire or on-disk change (the summary is the same message kind) |

### Tests

Red first on current code (the property's assertion, not an import error —
add the new exports as stubs first if needed), then green; confirm
non-vacuity by mutation for the two marked ★.

- ★ **No request overflows** — a windowed fake provider (the Repro's: `length`
  on `prompt + maxTokens > W`, llama.cpp-worded 400 on `prompt > W`; prompt
  measured by the same 4 chars/token so the test is exact) and a history of
  ~1.0 × W and ~1.15 × W: every recorded request's `prompt + maxTokens ≤ W`, ≥ 2
  calls, the final text returned. RED today (repro output). Mutation: drop
  `maxTokens` or the reserve term → fails.
- **Rolling**: call k > 1 carries call k − 1's text inside `<briefing>`; the
  final summary is the last call's text.
- **Single-chunk path is today's request** byte-for-byte (system + user text),
  plus `maxTokens` when bounded; with no `bounds` identical to today.
- **Oversized message** split into `[part i of n]` pieces, each request fits.
- **Reactive halving**: a fake that refuses the first attempt
  (`isContextRefusal` shape) → the chunk is halved and succeeds; a fake that
  always refuses → `CompactError` after 3 halvings (call count asserted).
- **`length` with usage under the window** → today's cut `CompactError`, no retry.
- **Empty intermediate summary** → `CompactError`, no later call.
- **Window too small** → `CompactError`, zero calls.
- ★ **Tail table** (`recentTailStart`): token budget respected; never starts on a
  `tool`; a call/result pair never split (incl. a pair interleaved with a user
  steer); stops after the last compaction summary; head never empty; empty tail
  when nothing valid. Mutation: allow a `tool` start → a pairing test fails.
- **`Session.compact` with a tail**: history = `[system, summary, skills…, tail…]`;
  `compactionOf` is non-null for the summary ONLY (RED today via `session.ts:484`
  stamping tail users); tail messages carry no `contextUsage`; a skill
  activated inside the tail is not duplicated; abort leaves history untouched.
- **`prepareCompaction` does not mutate** the passed array.
- Existing `compact.test.ts` suites stay green unchanged (single-call path).

Gate: `bun test packages/agent/test/compact*.test.ts` while iterating; before
done `bun run check` (typecheck → lint → test), lint baseline clean.

## Execution

*— glm-5.3, 2026-12-08*

**Load-bearing check (re-run on `a472a2d9` + this branch's base `9c88e55b`), before
any edit** — `.tentacle/tmp/context-bounded-compaction/repro.ts`, output identical
to Context: `260100 tok: requests=1 sizes=260488 -> CompactError … raise the
model's output limit`; `300116 tok: requests=1 sizes=300546 -> ModelRequestError:
400`. After the change (`repro-after.ts`, same fake, `Agent.prepareCompaction`, a
262,144 window):

```
history ~260100 tok: OK calls=2 sizes=141325,89275 worst=174093 tailStart=93/105
history ~300116 tok: OK calls=2 sizes=141325,129333 worst=174093 tailStart=109/121
```

`worst` is `prompt + maxTokens` over every request (≤ 262,144).

Slice-by-slice (all DONE):

1. **`packages/agent/src/compact.ts`** — `KEEP_RECENT_DIVISOR`, `MAX_CHUNK_SPLITS`,
   `recentTailStart` (:604), `planSummaryChunks` (:661), `halveChunk` (:410),
   `planSummaryBudget` (:269), `runSummaryChunk`/`splitChunk` (:388, the rolling path),
   `summarizeRolling` (:216, returns `{summary, calls}`), `summarizeConversation`
   now a thin wrapper over it with the new optional `bounds`, `collectSummary`
   keeps `usage`, `usableSummary` centralises today's cut/empty guards, and
   `compactedHistory(…, tailStart)` copies the tail with `contextUsage` dropped.
   Planning uses `HeuristicTokenCounter({charsPerToken: 3})` when no counter is
   injected.
2. **`packages/agent/src/agent.ts:1468-1533`** — `prepareCompaction(sessionId,
   messages, signal)` (window → tail → head skills → rolling summary → history,
   no mutation) and private `compactionWindow()` (`budgetWindow` + `serverWindow`).
   `summarize` keeps its signature (no tail, no bounds → today's single call).
3. **`packages/agent/src/session.ts:449-473`** — `compact` installs
   `prepareCompaction`'s history and stamps `compacted` on `summaryIndex` ONLY.
4. **`packages/agent/test/compact-bounded.test.ts`** — 21 tests: the ★ no-overflow
   test (1.0× and 1.15× window, every `prompt + maxTokens ≤ W`, ≥ 2 calls),
   rolling briefing, byte-identical single-chunk request (± `maxTokens`),
   oversized `[part i of n]`, reactive halving (refuse-then-succeed; always-refuse
   → `CompactError` after exactly 4 requests), `length` under the window → cut, no
   retry, empty intermediate → no later call, window too small → 0 calls, the ★
   tail table, `Session.compact` with a tail (stamp only the summary, no
   `contextUsage` in the tail, skill inside the tail not duplicated),
   `prepareCompaction` does not mutate, abort leaves the history untouched.
   `compact.test.ts` (31 tests) unchanged and green.
5. **`changelog.d/context-bounded-compaction.fixed.md`** — one bullet.

Drift from the Implementation (and why):

- **`summarizeRolling` was added as a sibling of `summarizeConversation`**: the
  plan needs `prepareCompaction` to return `calls`, which a `string` return
  cannot carry. `summarizeConversation` keeps its contract (now a wrapper), so
  every existing caller and test is untouched. The plan's "`summarizeConversation`,
  extended" holds for `bounds`; the extra export is how `calls` comes out.
- **`prepareCompaction` does NOT pass the agent's 4-chars/token counter into
  `bounds`** (Design 2: planning is conservative, 3 chars/token). Only the tail
  budget uses the agent's counter, as Design 1 reads.
- **`CompactionPlan` lives in `compact.ts`**, next to `SummaryRun` (the agent
  imports it) — same data, one fewer cross-module type.
- **`recentTailStart` returns the LONGEST valid suffix** (smallest index); the
  first implementation returned the first valid one walking down (the shortest).
  Caught by the tail test — the fix keeps the size-monotone break and remembers
  the last valid start. No behaviour change intended by the plan.
- Not done (deliberate): the optional `hosted-session.ts` comment (comment only,
  no behaviour); leaving it avoids touching the daemon package.

Mutation checks (non-vacuity, each reverted):

- drop `maxTokens` from the bounded request → ★ no-overflow (and 2 others) RED:
  `3 fail`.
- drop the pairing guard in `recentTailStart` → "a pair whose call no longer fits
  is never split" RED: `1 fail`.
- stamp `compacted` on every user message (`m.role === "user"`) instead of
  `i === summaryIndex` → "only the summary is a compaction" RED: `1 fail`.

Gate: iterating with `bun test packages/agent/test/compact*.test.ts` (52 pass,
0 fail) and `bunx biome check` on the four changed files (clean); the full
gate is the orchestrator's script.

### Fix round 1

*— claude-opus-5-5, 2026-12-08*

All four Review findings fixed; the tree's full gate is the orchestrator's.

1. **HIGH 1a** — `packages/agent/src/compact.ts:228-233`: the unbounded request now
   spreads the caller's `signal` into the `ChatRequest` (as main did), so an
   abort reaches the provider. RED before: `client/test/compact-signal.test.ts`
   → `1 fail` ("an abort during compact … rejects Cancelled": got `undefined`).
   GREEN after: 3 pass. Mutation: drop the spread → `1 fail` again.
2. **HIGH 1b** — a skill activated inside the verbatim tail is re-read IN PLACE:
   `Agent.prepareCompaction` builds `refreshed` (`agent.ts:1488-1494`, a tail
   activation whose `source === "fresh"`), and `compactedHistory(…, refreshed)`
   (`compact.ts:735`, applied per tail index at `:751-760`) replaces that
   message's content — the tail stays verbatim everywhere else, and an
   `unreadable`/`unavailable` re-read keeps the earlier copy. New regression
   test `compact-bounded.test.ts` ("a skill activated inside the tail is re-read
   in place"). RED before: it fails on `STEP EDITED`, and
   `cli/test/wiring.test.ts:281-282` fails (old body kept). GREEN after: agent
   file 23/0, wiring 48/0. Mutation: pass `new Map()` instead of `refreshed` →
   both RED (`1 fail` each).
3. **HIGH 1c** — root cause: the peer aborts inbound handlers with NO reason on
   close, and `HostedSession.compact` read every abort as a cancel, so a dropped
   link killed the compaction before its first model call. Now the peer aborts
   with `PEER_CLOSED_ABORT_REASON` (`packages/transport/src/peer.ts:132`,
   `:283`) and `compact` ignores that reason, for both the pre-start check and
   the listener (`packages/daemon/src/hosted-session.ts:5891-5905`); an explicit
   `$/cancelRequest` (no reason) and `session/cancel` still cancel it. RED
   before: `client/test/reattach.test.ts:514` timed out (`model.calls` stayed
   1). GREEN after: 54/0 in that file; `daemon/test/integration.test.ts` +
   `send-now.test.ts` 95/0 (the `$/cancelRequest` and already-aborted tests
   still pass). Mutation: `controller.abort()` without the reason → the
   reattach test RED again.
4. **MEDIUM 2** — `compact.ts:361-368`: `classifyStop`'s budget now names
   `plan.reserve`, the cap the request actually sent, not the model's
   (possibly absent) configured cap; `SummaryPlan.configuredMaxTokens` is gone.
   New test "a length stop with no usage on a model without a declared cap is
   the cut, not a too-big part" (27k-token history, window 131072, `length`,
   no usage). RED before: `does not fit … even when split`. GREEN after: 1
   request, the cut message. Mutation: `configuredMaxTokens: undefined` → RED.

Low/nits left as Review labels them (slice 5's `calls` counter, the `single`
wording of split halves, the two tail tests that do not isolate the pairing
check).

Drift from the Implementation: the plan said "no protocol, daemon, client, cli
or tui change", but finding 1c cannot be fixed in the agent package — the drop
vs cancel distinction lives in the transport/daemon seam, so `peer.ts` and
`hosted-session.ts` change (13 + 19 lines; no wire or on-disk change: the abort
reason is in-process only).

Gate: `bun test packages/agent/test/compact*.test.ts` (54/0),
`wiring.test.ts` (48/0), `compact-signal.test.ts` (3/0), `reattach.test.ts`
(54/0), `peer.test.ts` (45/0), daemon `integration`+`send-now` (95/0),
`history-cut.test.ts` (16/0); `bunx biome check` on the five changed files
(clean).

## Review

*— claude-opus-5-5, 2026-12-08* (fresh context; same model family as the planner, different from the executor)

**Verdict: REQUEST-CHANGES.**

**Gate:** lint clean, typecheck clean, `compact*`/`session*` tests 102/0. Full
`bun run test`: 25758 pass · 24 skip · **4 fail**. Three are deterministic and
pass (105/0) with `main`'s `agent.ts`/`compact.ts`/`session.ts` swapped in; the
4th (`reattach` S2 property) failed only under parallel load.

1. **HIGH — gate red, 3 regressions.**
   a. `packages/agent/src/compact.ts:228` — the unbounded path builds its request
      WITHOUT `signal` (main passed it): an abort never reaches the provider, a
      hanging summary hangs `/compact` (`client/test/compact-signal.test.ts:105`).
      Adding `signal` there makes that test pass.
   b. `packages/agent/src/agent.ts:1482` — a skill activated inside the tail is no
      longer re-read: it keeps its activation-time body, breaking the
      `docs/feat/skills-compaction.md` contract (edited skill picked up)
      (`cli/test/wiring.test.ts:281-282`). Either re-read tail skill results in
      place, or get the contract change decided and update the test + that doc.
   c. `client/test/reattach.test.ts:514` — after a drop the compaction never
      reaches its model call (`model.calls` stays 1). Not fixed by (a); root
      cause unpinned (likely the cancel now wins before the first model call).
2. **MEDIUM — `compact.ts:360-364`**: the budget handed to `classifyStop` names
   the model's configured cap, not the request's actual cap (`plan.reserve`).
   A `length` stop with no usage (or zero usage) on a model without
   `maxOutputTokens` (or a prompt near the bound) reads `context_full` → 3
   halvings → «does not fit even when split», instead of the cut message.
   Repro (27k-token history, window 131072, no cap, `length` without usage):
   `calls 4 -> a part of the conversation does not fit …`. Fix: pass
   `configuredMaxTokens: plan.reserve`.

Low/nits: `compact.ts:406` counts a pre-send split as a request; split halves
inherit `single` (first half says «the following conversation» though more
follows); the «never starts on a tool» / «interleaved steer» tail tests pass
with the pairing check removed (only the «call no longer fits» test catches it).

**Mutations** (each reverted, tree byte-identical): drop `maxTokens` → ★ overflow
test + 2 fail ✔; drop the pairing/role check → 1 tail test fails ✔; stamp every
user message in `Session.compact` → the session test fails ✔.

**Attacks tried:** daemon `awaitsAnswer`/`compactionSummary` (first user msg
stays the summary — holds); persistence/protocol (no format or wire change —
holds); `length` misclassification (finding 2); abort path (finding 1a);
privacy grep of the diff (no IPs/hosts/key paths — holds).

**Executor:** the plan's design is implemented faithfully and narrow tests are
solid, but the full gate was not green when handed over.

### Round 2

*— claude-opus-5-5, 2026-12-08* (fresh context; diff `367bf2e0`)

**Verdict: APPROVE-WITH-NITS (PASS).**

**Gate:** full `bun run test` 25764 pass · 24 skip (opt-in) · **0 fail**; lint
clean; typecheck 0 errors; touched files (6, incl. `peer.test.ts`) 204/0.

**Each round-1 finding, by mutation** (all four reverted, tree clean):
- 1a `compact.ts:228-233` signal on the unbounded request — removing it makes
  `compact-signal.test.ts` fail ✔.
- 1b `agent.ts:1488-1492` tail skill re-read in place — disabling it fails both
  the new tail-skill test and `wiring.test.ts` (edited + redacted) ✔.
- 1c `hosted-session.ts:5891-5905` + `peer.ts:132,283` drop ≠ cancel — making
  the peer-close reason count as a cancel fails `reattach.test.ts:514` ✔.
- 2 `compact.ts:365` `configuredMaxTokens: plan.reserve` — removing it fails the
  new no-usage-cut test ✔.

**Regression attacks on the fix diff:** (a) `peer.ts` now aborts with a string
reason, so `throwIfAborted`/`fetch` reject with `"peer closed"` instead of an
`AbortError`. I grepped for code that checks `AbortError` or reads `signal.reason`:
the agent loop checks `signal.aborted`; the other `AbortError`s are created
locally (k8s/docker) — holds. (b) A dropped connection no longer cancels a
daemon compaction. This matches `docs/feat/client-reattach.md` Q9 («the barrier,
if it happened, arrives on recovery»). An explicit `$/cancelRequest` and
`session/cancel` still abort it. In a pod, the proxied model call dies with the
link → a clean failure, history untouched — holds. The file-scope drift
(transport/daemon) is recorded in Execution.

Low (not blocking): the in-place tail re-read does not apply
`disabledSkills`, and does not apply the `MAX_KEPT_SKILL_CHARS` cap that a
carried skill gets (`agent.ts:1488`). Also, only the client-level reattach test
pins «drop ≠ cancel» at the daemon (no daemon unit test).

**Executor:** fixed each finding at its root cause (1c honestly diagnosed, not
papered over), red tests for each, drift documented.

#### Notes / debt (for Review)

- Carried skills are capped by characters (`MAX_KEPT_SKILL_CHARS`, `compact.ts:195`),
  not by the window: on a small window they can dominate the compacted history.
  Pre-existing; out of scope.
- Per-chunk progress is slice 5 (`turn_notice`); auto-triggering is slice 4.
