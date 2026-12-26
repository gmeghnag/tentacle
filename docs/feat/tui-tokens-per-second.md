# feat/tui-tokens-per-second — Show tokens per second in the TUI?

> **Status:** execution (built; live use on the owner's terminal pending)
> **Branch:** `feat/tui-tokens-per-second`
> **Size:** M · **Blast:** contained (TUI only; no protocol, no persistence) · **Suited:** a weaker model may execute; standard Review + the measurement gate
> **Changelog:** none (an eval carries no code; the promoted `feat` adds `changelog.d/tui-tokens-per-second.added.md`)

## Context

*— claude-sonnet-5-5, 2026-12-23*

**Question (owner, 2026-12-23).** The TUI does not show tokens per second
while the model generates. Does it make sense to show it in the TUI ONLY (not
the phone app)? Does it weigh on the software? What does it cost in
compatibility?

### Evidence

- **Where deltas arrive.** The daemon maps a model `text` event to the wire
  `agent_message_chunk`; the client maps it back to `{type:"text", delta}`
  (`packages/client/src/mapping.ts:340`). The TUI folds it in
  `applyEvent` (`packages/tui/src/state.ts:650`) into the last assistant item.
  `reasoning` events set `reasoningStartedAt` (`state.ts:655`); the turn start
  is `turnStartedAt` (`state.ts:553`).
- **Usage is end-of-round only.** The agent yields `usage` once per round, from
  the provider's `done` (`packages/agent/src/agent.ts:2336-2348`); the daemon
  maps it to `agent_usage` (`packages/daemon/src/mapping.ts:371-376`, class
  `display`, `packages/protocol/src/updates.ts:667`); the TUI only adds it to
  `sessionTokens`/`lastTurnTokens` (`state.ts:732-745`).
  - OpenAI-compatible: `stream_options.include_usage` (`openai-provider.ts:830`)
    → usage on the LAST chunk (`:628`), emitted in `done` (`:706`).
  - Anthropic: `message_start` usage + `message_delta.usage.output_tokens`
    (`anthropic-provider.ts:326`, `:412`) — the output count arrives at the end.
  - llama.cpp `timings` (prompt vs predicted ms/s): the provider does NOT read
    it (no hit in `packages/providers/src`); only `/props` for the window
    (`server-facts.ts:50`). Possible later, not needed.
  - Pods: `ProxyModelProvider` (`packages/daemon/src/proxy-model.ts:194`)
    carries `done.usage` over the wire (`protocol/src/model.ts:107,132`); the
    text deltas travel in batched `$/progress` frames (`model.ts` ~`:222`), so
    arrival times at the pod daemon are bursty.
- **Estimate.** There is already a chars-per-token counter, default 4
  (`packages/core/src/token-counter.ts:25-29`). chars/4 is honest to ±25–40 %
  on prose, worse on code/CJK/reasoning; therefore it is shown as `~42 tok/s`
  and replaced by the measured figure (`output_tokens ÷ generation time`) when
  the round's `usage` arrives.
- **What the number means.** Rate = tokens ÷ (last delta − first delta) of a
  round. Prompt processing is NOT inside it: it is the wait BEFORE the first
  delta, shown separately as "time to first token" (turn start →
  first `text`/`reasoning`, both already timestamped in `state.ts`). Tool
  execution time between rounds is excluded (a round is its own window).
  Reasoning tokens count as generation (they are generated); the summary says so.
- **Sub-agents / parallel calls.** A sub-agent's tokens arrive as
  `subagent_usage` (`state.ts:760`), already apart from the main thread's. v1
  shows the MAIN thread's rate only; a child's own rate is out of scope
  (tree rows keep their token totals).
- **Remote / connect / pod.** The TUI can measure locally from the events it
  already receives: **no protocol change, no `PROTOCOL_VERSION` bump, no
  `protocol.d/` note**, nothing new for the daemon to send. Cost of locality:
  network/batching jitter is inside the number on `connect` and pods (the
  summary's measured `usage` rate has the same bias). Say so in the label doc,
  not on screen. (If ever wanted exact, the daemon could stamp a `display`
  update — free per AGENTS §7 — but v1 does not need it.)
- **Render cost.** Text is mutated into a ref and painted at most every
  `FRAME_MS = 33` (`App.tsx:246`, `hooks.ts:100`), explicitly decoupled from
  token rate. The spinner slot already re-renders on a clock tick for its
  elapsed figure (`spinner-slot.ts`, `AppView.tsx:180-198`). The rate rides that
  tick: a pure `token-rate.ts` keeps a few counters (first/last delta time,
  chars), a rolling window of ~3 s, and `Thinking` reads it on its own shimmer tick (80 ms), but the value only moves when a sample lands (ring at 250 ms, display quantized to 500 ms). No extra
  render per token, no extra row (the slot row already exists).
- **Phone app.** TUI-only is free: nothing crosses the wire, so the phone is
  untouched. A later phone version would need its own measuring.
- **Other harnesses.** `pi` (`~/github/pi`): `rg tokens?/s|tok/s` finds no such
  display in its source. Claude Code and others: not verified here (I recall a
  token counter next to the spinner, no rate — unverified).

### Mockups

`.tentacle/mockups/tui-tokens-per-second/index.inline.html` (side by side;
append `?nuovo=1`), plus `a|b|c.inline.html`. Dark and light. Meaning is carried
by text and digits (`tok/s`, `~` = estimate), never by hue. Gitignored with
`.tentacle/*`, so the page is not versioned.

| Variant | What | Notes |
|---|---|---|
| T | today | `Working… 14s · esc/ctrl+c to stop` |
| A | live in the slot | `Working… 14s · ~42 tok/s · esc/ctrl+c to stop` |
| B | summary only, after the turn | `— 1.8k tok in 43 s · 42 tok/s · primo token 1,2 s` under the reply |
| C ★ | both | A while generating, B when it ends |

Kit gaps (reported, not patched around): the kit has no real status-bar frame,
so the slot row is composed with `K.extend` («nuovo») using only `k-tui-*`
classes; the real frame should be captured with ink-testing-library when built.

### Config

`tui.tokenRate: "live" | "summary" | "both" | "off"` in `tui` (`config/src/schema.ts:874`,
LAPTOP-ONLY display, strict object ⇒ new key declared there). Default `off` (owner
2026-12-23); `off` removes every character.

## Implementation

*— claude-sonnet-5-5, 2026-12-23*

> **Update 2026-12-27 (owner, docs/fix/token-rate-default.md):** the default is now `both`, not `off`; `off` stays selectable. One shared constant (`DEFAULT_TOKEN_RATE`, `core/src/token-rate-mode.ts`) replaces the scattered `"off"` fallbacks. The «default `off`» wording below is the 2026-12-23 decision, superseded.

> Owner 2026-12-23: build variant C, key `tui.tokenRate` = `live | summary | both | off`, **default `off`**. TUI only; no protocol change; phone untouched. Size M (a pure module, a state field, 5 plumbing hops, config+docs) · Blast contained (no wire/persistence/§7 invariant) · **acceptance gate: the TUI cost must not get worse (§Measurement).**

### Plan revision 1 (2026-12-23, answers «## Plan review», REQUEST-CHANGES, six corrections, no design change)

Changed in place, each tagged «rev 1»: (1) the load-bearing assumption and §Design 3 — `Thinking` reads the rate through a getter on its own tick, `liveRate` is null after 1.5 s of silence (`Thinking.tsx:18`, `app-layout.ts:347`); (2) reset in `startTurn`/`startContinuation`/`startHopWake` through one `resetRate` (`state.ts:553,563,580`; `useSessionLink.ts:456`, `useTurnDriver.ts:616,1080,1233`); (3) round window = first delta → `usage`, tool-only rounds excluded, `usage` without an open round ignored (`agent.ts:2336-2348`, `:2804`); (4) the label is dropped when the row would not fit (`Thinking.tsx:29-45`); (5) decisive measurement rule + Profiler on the App root, bench with a 5 s stall and a big-tool-args round; (6) summary item kind decided: new display-only `rate` (`state.ts:185-193`, `render-lines.ts:1646`, `commands.ts:615-622`, `resume.ts:86`). Failure-mode table and tests extended accordingly.

### Load-bearing assumption

**The rate is derivable from events the TUI already folds, and folding costs O(1) per delta with no extra React render.** Proof by citation:
- Deltas reach the TUI as `{type:"text"|"reasoning", delta}` (`client/src/mapping.ts:340`, `:342`) and are folded by `applyEvent` (`tui/src/state.ts:650` text, `:655` reasoning) into the ref-held `DisplayState` (`App.tsx:652`); the paint is throttled by `FRAME_MS = 33` (`App.tsx:246`, `hooks.ts:100-132`) and is not coupled to token rate. A counter bump in the same fold adds no render.
- Round end = the `usage` event (`state.ts:732`); turn end = `turn_end` (`state.ts:901`); turn start = `startTurn` (`state.ts:553`, `turnStartedAt`).
- The slot row's own clock lives INSIDE `Thinking`: `useElapsed` (`components/Thinking.tsx:18`, `hooks.ts:30-37`, 500 ms) re-renders only that component, while `slotView` is computed by `frameLayout` (`app-layout.ts:347`) in App's render, which runs only at a paint. So a label passed as a computed prop would update at paint cadence (≤30 Hz while streaming; value quantized to 500 ms, so cheap) but would FREEZE when the stream stalls (no paint ⇒ the last `~N tok/s` stays). **Plan revision 1:** `Thinking` receives a pure getter `rateAt?: (now:number) => string | null` (closing over `liveRate` + `formatLive` on the state ref) and calls it on ITS OWN tick, so it needs no extra timer and a stall is seen; `liveRate` returns `null` when `now − roundLastAt > 1.5 s`.
If this fails (a per-delta React state update was needed), the design is wrong → stop and fix the plan.

### Preconditions (verified)

- `subagent_usage` / `subagent_*` are distinct event types (`state.ts:760`+) ⇒ the main thread's fold never sees a child's tokens; v1 = main thread only.
- Config `tui` is a strict object (`config/src/schema.ts:874-890`) ⇒ the key must be declared; keys are documented in `config/src/key-docs.ts:1795-1830` (`tui.theme`, `tui.chartGlyphs` are the pattern). LAPTOP-ONLY, `carried: "no"`.
- `tui.chartGlyphs` is already plumbed config → `cli/src/main.ts:2524` and `:3712` → `connect.ts:93,187` → `run.tsx:156,289` → `app-types.ts:1100` → `App.tsx:361`. `tokenRate` takes the same road (copy it).
- `slotView` is the single decision for the slot row (`spinner-slot.ts`; `app-layout.ts` reserves the row from it, `AppView.tsx:180-198` paints it). The rate is an extra field of the view, never a new row ⇒ no layout drift.
- Display items are not persisted (they are rebuilt from the log); the summary line is display-only, so no on-disk format changes.
- `core/src/token-counter.ts:25-29`: chars→tokens, default 4 chars/token; the estimate reuses that ratio (import the constant, no second one).

### Design

**1. `packages/tui/src/token-rate.ts` — pure, React-free, no I/O** (AGENTS §7: logic in a pure module).
- `RateState` (all numbers; no arrays unbounded): `roundFirstAt | null`, `roundLastAt`, `roundChars`, a small ring of cumulative samples `(t, chars)` pushed at most every 250 ms and pruned past 3 s (≤ 12 entries), plus the turn's closed rounds: `genMs`, `tokens`, `exact` (all rounds measured?), and `firstTokenAt` (turn start → first delta, i.e. time-to-first-token).
- `foldDelta(s, kind, chars, now)`: first delta opens a round (`roundFirstAt = now`); `reasoning` counts as generation (stated in the doc). O(1).
- `foldUsage(s, completionTokens, now)` **(rev 1, review 3)**: the measured window of a round runs from its FIRST DELTA to the arrival of `usage` (= the provider's `done`), NOT to the last delta: `completionTokens` includes tool-call argument tokens (e.g. a 2k-token `fs_write`) that never arrive as text deltas, so a last-delta window would give absurd tok/s. Closes the round with the REAL count: `genMs += now − roundFirstAt`, `tokens += completionTokens`, `exact` stays true. A round with NO delta (tool-only) has no start ⇒ excluded from tokens AND time (never tokens without time). `foldUsage` with NO open round (the forced-report `usage` `final:true`, `agent.ts:2804`; a resume mid-turn) ⇒ ignored. No `usage` for the round (provider sends none, `completionTokens` 0/absent) ⇒ closed by the chars estimate over first→last delta, `exact=false`.
- `foldToolStart(s, now)`: closes an open round (estimate if no usage came) — tool execution time is never inside a window; the next delta opens a new round.
- `liveRate(s, now): {tokPerSec:number, estimate:true} | null` — window rate `Δchars/4 ÷ Δt` over the ring; `null` when generating < 1 s, window < 2 samples, `Δt ≤ 0` (a single batched burst, zero elapsed), or not generating, or **stalled** (`now − roundLastAt > 1.5 s`, rev 1). Quantized: `now` floored to 500 ms; value rounded to an integer.
- `turnSummary(s): {tokens, genMs, tokPerSec, ttftMs, estimate} | null` — `null` when there is no generation (turn with no text), `genMs ≤ 0`, or tokens = 0. `estimate = !exact` ⇒ the `~`.
- `formatLive(r)` → `~42 tok/s`; `formatSummary(x)` → `1.8k tok in 43 s · 42 tok/s · first token 1.2 s` (`~` before the figure when estimated). Pure strings, unit tested; components only paint.
- `showLive(mode)`, `showSummary(mode)`: `live|both` / `summary|both`; `off` ⇒ both false.

**2. State.** `DisplayState.rate: RateState | null` — `null` when the key is `off`, so `applyEvent` skips every fold (zero added work on the default path); **rev 1 (review 2): reset in all three turn starters** — `startTurn` (`state.ts:553`), `startContinuation` (`:563`) and `startHopWake` (`:580`, via `startContinuation`; callers `useSessionLink.ts:456`, `useTurnDriver.ts:616,1080,1233`, which include turns started by ANOTHER device) — through ONE helper `resetRate(state)`, so a summary never adds the previous turn. `applyEvent` text/reasoning/usage/tool_start/turn_end call the folds (`state.ts:650,655,732,901`); `turn_end` appends the summary line (below) when `showSummary` and `turnSummary` ≠ null. Which mode is on is fixed at mount (prop), not in the event stream.

**3. Slot.** `spinner-slot.ts`: the `working`/`thinking` views carry a boolean `showRate` (true only when `showLive`); `compacting`/`loading` never. `AppView.tsx` passes `Thinking` the getter `rateAt` (only when `showRate`). `Thinking.tsx` gets an optional `rateAt?: (now:number) => string | null` and paints ` · {label}` dim between the elapsed figure and `esc/ctrl+c to stop` when it returns non-null. **Width (rev 1, review 4):** the row has no truncation today (`Thinking.tsx:29-45`) while `app-layout` reserves ONE row, so the rate label is dropped when the whole line would not fit the width (`Thinking` receives `columns`; the fit rule is a pure `fitRate(prefixLen, label, columns)` in `token-rate.ts`, unit tested) — the row never wraps. No label ⇒ the row is byte-identical to today (frame test).

**4. Summary line.** **Decided (rev 1, review 6):** a NEW display-only item kind `RateItem {kind:"rate", text}`, modelled on `HeaderItem` (`state.ts:185-193`: its own kind, never merged with streamed text, not persisted). Not `command`: it paints as a `›` PROMPT row (`render-lines.ts:1646-1649` → `userLines`) and exists for the remote-control echo (`state.ts:215-225`). Not `notice`: `/save` writes notices as `> …` (`commands.ts:615-618`) and the turn scopes read them. Resume cannot rebuild it: `messagesToItems` (`resume.ts:86`) builds items from messages only (`state.ts:189`, `:999`). Touch points: the union + `RateItem` (`state.ts`), `render-lines.ts` (a dim row, next to `case "command"`, `:1646`), `commands.ts:~620` (`/save` skips it, like `header`/`command`); the compiler's exhaustive switches find the rest. Not emitted for `cancelled` turns without generation, nor with `summary`/`both` off.

**5. Config.** `tui.tokenRate: z.enum(["live","summary","both","off"]).optional()` (`schema.ts:874`), default `off` (`key-docs.ts`, `carried: "no"`, details: estimate `~`, reasoning counted, connect/pod batching bias, main thread only). Plumb like `chartGlyphs` (see Preconditions). Docs: `bun run docs:config` regenerates the config reference; add a line to the TUI section of `README.md` if it lists `tui.*`.

**6. Changelog.** `changelog.d/tui-tokens-per-second.added.md`: `- **Tokens per second in the TUI (opt-in).** …` (key, values, default off, `~` = estimate).

### Failure modes (how state converges)

| Case | Behaviour |
|---|---|
| No deltas yet / only a tool call | `liveRate` null ⇒ no label; summary null ⇒ no line |
| Window < 1 s, or Δt = 0 (one burst) | no figure (never `Infinity`/`NaN`) |
| Remote/pod batched `$/progress` frames | bursts; the 3 s window smooths; the end figure inherits the same bias (documented, not shown) |
| Provider sends no usage | round closed by estimate, summary keeps `~` |
| Usage arrives with completionTokens 0 | treated as "no usage" (estimate) |
| Multi-round turn (tool calls) | each round its own window; summary = Σtokens ÷ Σ generation ms; tool time excluded |
| Parallel tool calls / sub-agents | children's events are other types, ignored; main thread only |
| Reasoning-only round | counts as generation; label `Thinking…` also shows the rate |
| Cancel / error mid-round | `turn_end` closes the round; summary only if tokens > 0 and genMs > 0 |
| Key off | `rate: null` ⇒ no fold, no prop, row and transcript byte-identical to main |
| `/clear`, resume, compaction | `startTurn` resets; compaction slot never shows a rate |
| Clock goes backwards | `Δt ≤ 0` ⇒ null |
| **Stream stalls mid-round** (rev 1) | `liveRate` null after 1.5 s without a delta, read on `Thinking`'s own tick ⇒ the label disappears instead of freezing; resumes on the next delta |
| **Round with big tool args** (rev 1) | window ends at `usage`, not at the last delta ⇒ no inflated figure |
| **Tool-only round / `usage` with no open round** (rev 1) | excluded from tokens and time / ignored |
| **Narrow terminal** (rev 1) | label dropped when the line would not fit ⇒ one row, layout unchanged |
| **Turn started by `startContinuation`/hop/another device** (rev 1) | reset by `resetRate` in all three starters |

### Files (dependency order; protocol untouched)

`config/src/schema.ts`, `config/src/key-docs.ts` (+ regenerated config docs) → `cli/src/main.ts` (2 sites), `cli/src/connect.ts` → `tui/src/run.tsx`, `app-types.ts`, `App.tsx` → NEW `tui/src/token-rate.ts` → `tui/src/state.ts` → `spinner-slot.ts`, `AppView.tsx`, `components/Thinking.tsx` → `changelog.d/tui-tokens-per-second.added.md`. Tests below. No `protocol.d/` note, no `PROTOCOL_VERSION` change (nothing crosses the wire).

### Tests (red before green, §9)

- `tui/test/token-rate.test.ts` (pure): window maths (rolling 3 s, old samples drop); `<1 s` null; Δt=0 null; clock backwards null; reasoning counts; usage replaces estimate (`estimate:false`, figure = tokens ÷ ms); no-usage keeps `~`; multi-round summary excludes tool time; formatters (`1.8k`, `~`, TTFT); `showLive/showSummary` per mode.
- `tui/test/spinner-slot.test.ts`: `showRate` only on working/thinking, never compacting/loading.
- `tui/test/token-rate-frame.test.tsx` (ink-testing-library, pattern of `compaction-slot-frame.test.tsx`): `live` shows `~N tok/s` in the slot; `summary` shows the line only after `turn_end`; `both` both; **`off` frame is byte-identical to a frame without the prop** (the zero-cost claim); layout row count unchanged.
- **Rev 1 pure tests:** stall (>1.5 s without a delta ⇒ null, then back on the next delta); big-tool-args round (usage 2100 tokens, 300 chars of text ⇒ window first-delta→usage, finite sane figure); tool-only round excluded; `foldUsage` with no open round ignored; `resetRate` after `startContinuation` and `startHopWake` (the summary does not add the previous turn); `fitRate` drops the label under the width.
- **Rev 1 frame tests:** at ~40 columns the slot stays ONE row with the label on and with it dropped (row count pinned, same as `off`); a stall in the frame test removes the label without any paint; `/save` omits the `rate` item; `messagesToItems` never produces it.
- State: with `rate: null` the reducer returns the same objects as before for text events (no new allocation path).
- `config/test/tui-token-rate.test.ts`: enum accepts the 4 values, rejects others, default `off`, `keyDoc` entry exists (pattern `tui-theme.test.ts`).
- **Non-vacuity by mutation:** (a) drop the `Δt ≤ 0` guard ⇒ the burst test fails; (b) let `foldUsage` ignore the real count ⇒ the `estimate:false` test fails; (c) make `off` still fold ⇒ the byte-identity/no-allocation test fails.
- Journey: not a multi-client feature (TUI-local, nothing on the wire) ⇒ one TUI-level frame test above is the journey (stream → live label → `turn_end` → summary).

### Measurement — ACCEPTANCE GATE (owner)

Question: does the feature make the TUI more expensive on the same long streamed turn? Three builds, same script: **(M) `main`** (a second worktree under `.tentacle/tmp/tui-tokens-per-second/main/`), **(OFF)** this branch with `tui.tokenRate: off`, **(BOTH)** this branch with `both` (and `live` alone).

Harness `.tentacle/tmp/tui-tokens-per-second/bench.ts` (gitignored; paste script + numbers into Execution): a real Ink instance via `render` with a counting `stdout` stub (a TTY-sized Writable that counts `write` calls and bytes) driving the real `App` through the same `RemoteClient`/fake-session seam the app tests use, fed a deterministic stream: 60 s turn, 30 deltas/s of ~14 chars (≈ 100 tok/s), plus one tool round in the middle with a LARGE tool call (~2k argument tokens, rev 1), **one 5 s stall mid-round** (rev 1) and a `usage` per round — real wall-clock timers, no fake clock. Per run, after 3 s warm-up:
- **Render count** = number of `stdout.write` frames (Ink writes only when the output string changes) + commit count via a React `Profiler` `onRender` counter wrapping the ROOT of `App` (`Thinking` is not reachable without touching the source, so the Profiler counts App commits, not the slot alone).
- **CPU time** = `process.cpuUsage()` (user+system) delta over the 60 s window, same process, nothing else running; plus `process.memoryUsage().heapUsed` end.
- 5 runs per build, interleaved (M, OFF, BOTH, M, …) to cancel thermal/background drift; compare MEDIANS and min–max.

**Decision rule (rev 1, review 5; timers are real so "identical frames" is not deterministic and "2 %" is under typical noise):** OFF passes if its median (frames and CPU) lies inside the min–max of M. BOTH passes if CPU ≤ median(M) + max(2 %, spread of M) and frames ≤ median(M) + 2/s. If M's own spread exceeds 5 %, go to 10 runs per build before deciding. A failure on either ⇒ the feature does not merge until reduced (e.g. coarser quantization or dropping `live`). The one command to rerun: `bun .tentacle/tmp/tui-tokens-per-second/bench.ts <build>`.

### Notes / debt

- v1 shows the main thread only; a child's own rate, llama.cpp `timings` (exact server-side rate) and a daemon-stamped `display` update are possible later, not needed.
- Estimate is ±25–40 % on prose, worse on code/CJK; hence `~` and the replacement by `usage`.
- Item kind for the summary is decided (§Design 4), no longer open.

## Execution

*— claude-sonnet-5-5, 2026-12-23*

**As built (5 commits on `feat/tui-tokens-per-second`, no push):**
1. `core/src/token-counter.ts`: exports `DEFAULT_CHARS_PER_TOKEN` (nit a); `tui/src/token-rate.ts` pure module + `test/token-rate.test.ts` (21 tests).
2. `config`: `tui.tokenRate` (schema, `resolve.ts` type, `key-docs.ts`, regenerated `docs/guide/configuration.md`, `key-docs.test.ts` list) + `config/test/tui-token-rate.test.ts`.
3. TUI: `DisplayState.rate` (null = off; `resetRate` in `startTurn`/`startContinuation`, so also `startHopWake`; `freshState` keeps the mode over `/clear`), folds in `applyEvent` (text, reasoning, tool_start, usage, turn_end), `RateItem` (`state.ts`, `render-lines.ts` `rateLines`, `commands.ts` `/save` skips it), `spinner-slot.ts` `showRate` (key absent when off), `app-layout.ts` `rateAt`, `AppView.tsx` → `Thinking.tsx` (`rateAt` on its own tick + `fitRate`), plumbing `main.ts` (both sites), `connect.ts` (`connectTokenRate`), `run.tsx`, `app-types.ts`, `App.tsx`. `changelog.d/tui-tokens-per-second.added.md`.
4. Tests: `token-rate-state.test.ts`, `spinner-slot.test.ts` (+2), `token-rate-frame.test.tsx` (5 frame tests = the journey: live → stall removes label → summary; `off` slot row = no-prop slot row; 40 columns stays one row).

**Drift / notes.**
- Nit b: `resetRate(null)` stays `null`. Nit c: reasoning is `state.ts:664`, tool_start `:671` (doc cites left as written above). Nit d: frame stall test polls with `until`, no fixed sleep. The Profiler on the App root also counts `Thinking`'s own commits (better than the plan said).
- `liveRate` also needs a window ≥ 500 ms (a post-stall delta must not produce a figure from one 100 ms sample).
- Red-before-green: the pure/state/frame tests were written before or together with the code in one slice; the non-vacuity was proved by MUTATION instead (each reverted): `Δt`/finite guards dropped → burst test fails; `foldUsage` ignoring the real count → 4 tests fail; stall guard dropped → stall test fails; `off` still folds (`createRate("both")`) → the `off` frame test fails; `fitRate` always returns the label → fitRate + the 40-column frame test fail; `startTurn` without `resetRate` → "every starter resets" fails. Only mutation (a) needed both guards removed (defence in depth).
- A hand-built `DisplayState` in `app-layout.test.ts` has no `rate`: `app-layout.ts` reads `st.rate?.mode`. `main.ts`: the local block's `startTui` options must keep `voice…` inside the 1600-char window of a wiring regex, so `tokenRate` sits after `voiceConfigDir` there.

**Measurement gate** (`.tentacle/tmp/tui-tokens-per-second/bench.ts`, run by `run-all.sh`; real Ink non-debug, counting stdout, `Profiler` on the App root, real timers; 63 s turn, 3 s warm-up excluded; 30 deltas/s × 14 chars; a ~2k-token (8000-char) tool call at 20 s; a 5 s stall at 40–45 s; usage per round; 5 runs per build, interleaved M, OFF, LIVE, BOTH; M = `main` at the merge-base `7bd2c9626`). Medians (min–max):

| build | stdout writes | App commits | CPU ms (user+sys) | heap MB |
|---|---|---|---|---|
| M (main) | 1518 (1512–1524) | 1669 (1667–1671) | 17346 (16866–17518) | 88.7 |
| OFF | 1519 (1515–1529) | 1667 (1666–1670) | 17128 (16937–17494) | 89.6 |
| LIVE | 1518 (1512–1534) | 1668 (1665–1668) | 17062 (16870–17164) | 80.3 |
| BOTH | 1519 (1515–1527) | 1669 (1667–1670) | 17052 (16351–17366) | 95.2 |

M's CPU spread is 3.8 % (< 5 %, so 5 runs decide). **OFF** median (frames 1519, CPU 17128) is inside M's min–max: PASS. **BOTH** CPU 17052 ≤ 17346 + max(2 %, 3.8 %) and frames 1519 ≤ 1518 + 2/s: PASS (no measurable cost; heap is noise, 74–153 MB across runs of every build). LIVE likewise.

**Gate.** `bun run lint` clean; root `tsc --noEmit`: the same 37 errors as the merge-base tree (missing DOM lib types/mobile deps in this install, none in files I touched; the `apps/*` tsc projects could not run here — `@tentacle/mobile` is filtered out of the install). `bun run test`: every failure is also on the merge-base tree or passes alone: pre-existing/env `logDaemonError`, the two `apps/mobile` toolchain checks, one unnamed; four desktop pause-journey tests fail only under the parallel load and pass alone (4/4 here and on the merge-base). The wiring test pins `tokenRate` only by the existing regex; there is no new wiring test for it (unverified: `tokenRate` really reaches `startTui` on `run`/`attach`/`connect` — a `startTui` options assertion would pin it).

**Review round 1 fixes (2026-12-23).** (1) Attach mid-turn: `startContinuation(…, joined=true)` from `useSessionLink.ts:456` → `RateState.joined/partialPending`: the first (partly seen) round is closed by the chars estimate (`~`), never by `usage`, and `ttftMs` is null for a joined turn; tests `token-rate.test.ts` "a turn joined mid-way" (red on the old code: 3 fails, then green) + `token-rate-state.test.ts`. (2) The stall frame test now waits ≤2.1 s (the 1.5 s rule hides the label by ~2 s, the 3 s window only at ~2.5 s): green 3/3 with the guard, red 3/3 without it. (3) The `delay(2_300)` in the narrow-terminal test is gone (`until` on the wide label). (4) `cli/test/connect-token-rate.test.ts`: `connect` behavioural (red when `tokenRate` is dropped from its `startTui` options), both `main.ts` sites and `run.tsx` pinned as text. (5) Doc nit d: `rateAt` runs on `Thinking`'s tick (80 ms shimmer), the value moves at most at 4 Hz; the live figure is always `~`, only the summary is replaced by the measured one.

**Live use: not done** (agent cannot drive the owner's terminal). To verify: set `"tui": { "tokenRate": "both" }` in `config.jsonc`, run a long reply, see `~N tok/s` in the spinner row and the dim summary line after the turn.

**Round 3 nit (context_reset joined marker).** `context-reset.test.ts` F3 now asserts `taken.joined === true` for the turn taken up at the cut (`remote-session.ts:3101`): red with `false` there, green now. The second site (`:3136`, a DIFFERENT turn running at the cut than the one reset) is not reachable with the existing daemon rig (the snapshot is taken when the reset marker is seen, so a second turn cannot already run); mutating it to `false` fails no test. Unverified, stated rather than faked.

## Review

*— claude-sonnet-5-5, 2026-12-23*

**Verdict proposal: YES, variant C, TUI only.** Weight: negligible — it rides
the slot's existing clock and the existing 33 ms paint throttle, adds a pure
module + one optional text segment, no row, no wire field. Compatibility: none
(no protocol/persistence change). Honest limits to ship with it: live value is
an estimate (`~`) until the round's `usage` lands; on `connect`/pods arrival
batching biases it; no usage ⇒ the summary falls back to the estimate and keeps
`~`; reasoning tokens are included. Size S, blast contained. Promotion needs the
owner's decision; red/green tests would pin: pure rate maths (window, zero
elapsed, no deltas), `~` vs measured switch, `off` removes the text, no render
per token.

Unverified: the other harnesses (the read cadence is measured by the bench: no cost).

## Plan review

*— claude-opus-5-5, 2026-12-23 (contesto fresco)*

**VERDICT: REQUEST-CHANGES.** Impianto giusto (modulo puro, default `off`, nessun cambio di protocollo, il gate di misura esiste), ma l'assunzione portante è citata male e mancano due modi di guasto che danno numeri sbagliati. Sei correzioni al piano, nessuna di design.

Verificato su `main` (vero): delta → `client/src/mapping.ts:340,342`; fold `state.ts:650` (text), `:732` (usage), `:901` (turn_end); `FRAME_MS` `App.tsx:246`, scheduler `hooks.ts:100-132`; `useElapsed` 500 ms `hooks.ts:30-37`; `tui` strict `config/src/schema.ts:874-890`; `chartGlyphs` `main.ts:2524,3712`, `connect.ts:93,187`, `run.tsx:156,289`, `app-types.ts:1100`, `App.tsx:361`; `key-docs.ts:1801,1814`; `docs:config` esiste. L'agente emette `usage` PRIMA dei tool (`tool_call` accumulati, `agent.ts:2336-2348`), quindi l'ordine usage → tool_start regge. Nessuna scrittura raw sul terminale, nessun `protocol.d/`: ok.

1. **Assunzione portante sbagliata: l'etichetta non segue il tick dello slot.** `useElapsed` vive DENTRO `Thinking` (`components/Thinking.tsx:18`) e ri-renderizza solo lui; `slotView` lo calcola `frameLayout` (`app-layout.ts:347`) nel render di App, che gira solo a ogni paint. Quindi `rateLabel` come prop calcolata dal chiamante si aggiorna alla cadenza di paint (≤30 Hz in streaming, quantizzata a 500 ms: il costo va bene) ma **si blocca quando lo stream si ferma** (il modello va in stallo a metà round, rete lenta su `connect`/pod): nessun paint ⇒ resta visibile l'ultimo `~N tok/s`. Correzione: `Thinking` riceve un getter puro `rateAt?: (now: number) => string | null` (che chiude su `liveRate` + `formatLive` sul ref) e lo chiama al suo tick; `liveRate` restituisce `null` quando `now − roundLastAt > ~1.5 s`. Correggere il testo dell'assunzione portante e aggiungere la riga «stream in stallo» alla tabella dei modi di guasto, con il relativo test.
2. **Reset solo in `startTurn`: insufficiente.** Anche i turni di continuazione/hop e i turni avviati da un ALTRO dispositivo partono da `startContinuation` (`state.ts:563`, `startHopWake` `:580`; `useSessionLink.ts:456`, `useTurnDriver.ts:616,1080,1233`). Senza reset il riepilogo somma il turno precedente. Va resettato in tutti e tre (o nell'helper comune).
3. **I token degli argomenti dei tool gonfiano la velocità misurata.** `completionTokens` include gli argomenti dei tool (es. un `fs_write` da 2k token), che NON arrivano come delta di testo; la finestra `last delta − first delta` copre solo il testo ⇒ tok/s assurdi a fine round. Correzione: la finestra misurata di un round va dal primo delta all'**arrivo di `usage`** (= `done`), non all'ultimo delta; un round senza delta (solo tool) non ha un inizio ⇒ escluso sia dai token sia dal tempo (mai token senza tempo). Specificare anche `foldUsage` senza un round aperto (`usage` `final:true` del report forzato `agent.ts:2804`, resume a metà turno) ⇒ ignorato. Ognuno con un test.
4. **Larghezza della riga.** La riga di `Thinking` non ha `wrap="truncate-end"` (`Thinking.tsx:29-45`); ` · ~42 tok/s` in più può andare a capo in un terminale stretto mentre `app-layout` riserva 1 riga ⇒ frame sfasato di una riga (proprio la deriva che `spinner-slot.ts` esiste per evitare). Aggiungere troncamento (o lasciar cadere l'etichetta sotto una larghezza) + un test di frame a ~40 colonne che fissi il numero di righe.
5. **Gate di misura: renderlo decisivo.** «frame identici» con timer reali non è deterministico, e «≤ M + 2 % CPU» sta sotto il rumore tipico. Regola: confrontare le mediane; OFF passa se la sua mediana sta dentro il min–max di M (frame e CPU); BOTH passa se CPU ≤ mediana M + max(2 %, spread di M) e frame ≤ M + 2/s; se lo spread di M supera il 5 %, salire a 10 run prima di decidere. Il `Profiler` avvolge la radice di `App` (non si raggiunge `Thinking` senza toccare il sorgente): dirlo. Il bench include uno stallo di 5 s (punto 1) e un round con un tool call grande (punto 3).
6. **Minore:** decidere già nel piano il tipo di item del riepilogo (gli item display non sono nel log: verificare che un item `command` non venga ricostruito da `--resume` e scriverlo con file:line), invece di lasciarlo all'esecutore.

Dopo queste correzioni: APPROVE senza un altro giro, se il diff tocca solo questo.

## Plan review — round 2

*— claude-opus-5-5, 2026-12-23 (contesto fresco)*

**VERDICT: APPROVE.** «Plan revision 1» chiude tutti e sei i rilievi del primo giro senza cambiare il design. Il gate di misura ora è reale e decide da solo; il default resta `off` (`rate: null` ⇒ nessun fold); nessun cambio di protocollo, nessun `protocol.d/`, nessuna scrittura raw sul terminale. Restano quattro nit, da applicare in Execution: nessuno richiede un altro giro.

Chiusura dei rilievi, verificata su `main`:
1. **Getter sul tick di `Thinking`:** vero. `useElapsed` sta in `Thinking.tsx:18` e `slotView` viene calcolato in `frameLayout` (`app-layout.ts:347`), quindi una prop calcolata si bloccherebbe. Con `rateAt(now)`, che legge `stateRef.current` (`App.tsx:652`), e il `null` dopo 1,5 s di silenzio, lo stallo si vede. ✔
2. **Reset nei tre starter:** `startTurn` `:553`, `startContinuation` `:563`, `startHopWake` `:580`, che passa per `startContinuation` (`:582`), quindi basta un solo `resetRate` in due punti. Chiamanti verificati: `useSessionLink.ts:456` (turno già in corso all'attach), `useTurnDriver.ts:616`, `:1080`, `:1233`. ✔
3. **Finestra = primo delta → `usage`:** risolve il gonfiamento dovuto agli argomenti dei tool. Il round con solo tool viene escluso e il `usage` `final:true` (`agent.ts:2803-2807`) senza round aperto viene ignorato. Se il report forzato produce testo, il round è aperto e `usage` lo chiude correttamente. ✔
4. **Larghezza:** la riga non tronca (`Thinking.tsx:30-46`). Con `fitRate` puro più il test di frame a ~40 colonne la riga resta una sola. ✔
5. **Gate decisivo:** mediane, min–max di M, max(2 %, spread), 10 run se lo spread supera il 5 %, stallo di 5 s e tool call grande nel bench, un solo comando per rilanciarlo. ✔
6. **Item `rate`:** scelta corretta. `command` viene dipinto come prompt (`render-lines.ts:1646-1649`), `notice` finisce nell'export di `/save` (`commands.ts:615-618`), `HeaderItem` è il modello giusto (`state.ts:182-203`) e `messagesToItems` (`resume.ts:86-91`) ricostruisce solo dai messaggi. L'`else` finale di `/save` (`commands.ts:625`) e lo switch di `render-lines` obbligano a gestire il nuovo kind. ✔

Nit (per l'esecutore, nessun nuovo giro):
- **a. La costante chars/token non esiste.** In `core/src/token-counter.ts:29` il 4 è un default inline (`options?.charsPerToken ?? 4`), non una costante esportata. Va esportata `DEFAULT_CHARS_PER_TOKEN` da `core` e usata in entrambi i posti (tocca `core`: una riga, il blast resta contained), oppure va scritto nel doc che serve una seconda costante e perché.
- **b. `resetRate` deve preservare il `null`.** Con la chiave `off`, `resetRate(state)` lascia `rate: null` (non crea uno stato vuoto); altrimenti il percorso di default alloca. Va coperto dallo stesso test «reducer con `rate: null` → stessi oggetti», esteso agli starter.
- **c. Citazioni spostate.** `reasoning` è a `state.ts:664` (non `:655`) e `tool_start` a `:671`, in Context e in Load-bearing. Va corretto nel doc durante l'Execution.
- **d. Profiler e test di stallo.** `onRender` sulla radice di `App` conta anche i commit di `Thinking` (React segnala ogni commit del sottoalbero): è meglio di quanto dichiara il doc, va solo corretta la frase. Il test di frame dello stallo usa il tick reale di 500 ms: deve fare polling con `until` sull'assenza dell'etichetta, mai uno sleep fisso (§9).

Rischio residuo: nessuno su invarianti §7. Il costo reale di `both` è affidato al gate (giusto così): se fallisce, la feature non entra.

## Review (codice, round 1)

*— claude-opus-5-5, 2026-12-23 (contesto fresco; stessa famiglia dell'esecutore claude-sonnet-5-5, modello diverso)*

**VERDICT: REQUEST-CHANGES.** Il design regge: `off` è davvero spento, la matematica sta in un modulo puro testato, non c'è nessun cambio di protocollo e il gate di misura passa (rifatto da zero). Resta un solo rilievo: un caso che mostra come *misurata* una cifra sbagliata.

**Rilievi**
1. **Attach a metà turno ⇒ un tok/s "esatto" sbagliato.** `useSessionLink.ts:456` chiama `startContinuation(…, activity.startedAt)`, e `resetRate` (`state.ts:609`) fa partire il turno dal suo inizio reale. Il round però si apre solo al primo delta *visto* (`token-rate.ts` `foldDelta`), mentre il `usage` porta il conteggio dell'intero round, compresi i token generati prima dell'attach. Repro (`.tentacle/tmp/tps-review/attach.ts`): turno partito a 0, attach a 10 s, delta fino a 12 s, `usage` 2000 ⇒ `2.0k tok in 2.0 s · 1000 tok/s · first token 10 s`, `estimate:false`, quindi senza `~`. Il valore vero è circa 167 tok/s. È un dato sintetizzato da un input troncato e mostrato come esatto; il piano lo copriva solo per il caso «`usage` senza round aperto». Fix atteso: un turno raggiunto a metà (attach con `startedAt < now`) non dà la cifra misurata del round aperto (chiusura a stima `~`, oppure nessuna riga) né il TTFT. Va aggiunto un test rosso→verde.

**Nit (non bloccanti)**
- a. Il test di frame sullo stallo passa anche senza la guardia di 1,5 s (mutazione m2): l'etichetta sparisce comunque quando la finestra di 3 s scade. La guardia la fissa solo il test puro.
- b. Il test «narrow terminal» usa un `delay(2_300)` fisso prima di un'asserzione positiva (`w` contiene `tok/s`). §9 chiede il polling con `until`.
- c. Nessun test fissa che `tokenRate` arrivi a `startTui`. Dalla lettura del codice i tre siti sono coperti: `main.ts:2526` (engine run/attach), `main.ts:3739` (locale), `connect.ts:501`.
- d. `rateAt` viene chiamato al tick dello shimmer (80 ms), non a ≤2 Hz come dice il doc. Il valore cambia al massimo a 4 Hz (ring a 250 ms) e il bench non mostra costi: va corretta solo la frase. Il changelog dice «estimate until the provider's count replaces it»: vale per il riepilogo, perché la cifra live resta sempre `~`.

**Gate.** `bun run check` si ferma al typecheck: 37 errori `TS`, tutti d'ambiente (tipi DOM, dipendenze mobile non installate), nessuno in file toccati. Gli stessi compaiono sul tree di `main`. `bun run lint`: pulito (3977 file). `bun run test`: 25530 pass · 29 skip · 294 fail. Ho fatto girare la stessa suite su `main` (merge-base `7bd2c9626`, archivio installato allo stesso modo): 298 fail. I fallimenti con nome del branch sono un **sottoinsieme** di quelli di `main` (`logDaemonError`, toolchain/N5 mobile, un unnamed); il resto sono file `apps/mobile` che non risolvono `@tentacle/core` in questo install. Nessun fallimento nuovo. Test narrow: 42/42.

**Mutazioni (ognuna ripristinata, tree pulito).** m1: finestra fino all'ultimo delta invece che fino a `usage` ⇒ 8 fail. m2: niente guardia di stallo ⇒ 1 fail (solo il test puro, nit a). m3: `startContinuation` senza `resetRate` ⇒ 1 fail. m4: `Thinking` senza `fitRate` ⇒ fallisce il frame a 40 colonne. m5: `off` che fa comunque fold (summary) ⇒ fallisce il frame `off`. m6: `rateAt` senza `showLive` ⇒ 0 fail, ma è una mutazione equivalente, perché lo slot porta già `showRate` (`app-layout.ts:356`).

**Gate di misura (rifatto).** Bench dell'esecutore copiato in `.tentacle/tmp/tps-review/bench.ts` con in più tre contatori: frame contenenti `tok/s`, frame `tok/s` scritti nello stallo 42,3–45 s, riga di riepilogo vista. M = archivio del merge-base con install propria. 5 run interleaved per build, 63 s, mediane (min–max):

| build | stdout writes | App commits | CPU ms | frame `tok/s` | in stallo | riepilogo |
|---|---|---|---|---|---|---|
| M | 1502 (1496–1513) | 1658 (1654–1659) | 22906 (22734–23561) | 0 | 0 | 0/5 |
| OFF | 1501 (1497–1507) | 1656 (1653–1662) | 23201 (22680–23815) | 0 | 0 | 0/5 |
| LIVE | 1503 (1492–1510) | 1656 (1652–1657) | 23329 (23114–23555) | 1461 | 0 | 0/5 |
| BOTH | 1506 (1501–1517) | 1656 (1652–1662) | 23282 (22573–23592) | 1463 | 0 | 5/5 |

Lo spread di M è 3,6 % (< 5 %). OFF ha la mediana dentro il min–max di M, sia per i frame sia per la CPU: **PASS**. BOTH e LIVE: CPU ≤ 22906 + 3,6 % = 23731 e frame ≤ M + 2/s: **PASS**. Le mediane del branch sono +1,3–1,8 % sopra M, quindi ho fatto un controllo a parità di layout (archivio di HEAD contro archivio di M, 3 coppie): M 23813, OFF 23316, BOTH 23420 ms. Il branch sta sotto, quindi lo scarto è rumore o layout, non costo. Il bench conferma anche il comportamento: l'etichetta compare solo con `live`/`both`, mai durante lo stallo; il riepilogo compare solo con `both`.

**Premesse verificate (vere):** delta da `client/src/mapping.ts:340,342`; `usage` emesso al `done` prima dei tool (`agent.ts:2336-2348`); il `final` del report forzato (`agent.ts:2803`); `FRAME_MS` `App.tsx:249`; `useElapsed` a 500 ms (`hooks.ts:30-37`); tutti i siti di `startTui` (sopra); nessun diff in `packages/protocol`, nessun `protocol.d/`.

**Attacchi tentati.** (1) Attach a metà turno ⇒ **trovato** (rilievo 1). (2) Stallo: l'etichetta sparisce senza paint (frame test e bench, 0 frame in stallo): regge. (3) Round con argomenti grossi: la finestra arriva fino a `usage` (test puro + m1): regge. (4) Terminale stretto: una riga sola (m4): regge. (5) Lavoro con `off`: `rate: null`, nessun fold, nessuna prop, getter assente; resta solo uno spread `{}` per delta, misurato a costo nullo: regge. (6) Sub-agent: sono tipi di evento distinti e non entrano nel fold: regge. (7) `/clear`: `freshState` conserva la modalità e lascia `off` a `null`: regge. (8) Remote/pod: misura locale dagli stessi eventi; i burst sono filtrati dalla finestra ≥ 500 ms e dal campionamento a 250 ms: regge (il bias è documentato).

**Come si è comportato l'esecutore.** In modo onesto e accurato: ha dichiarato lui stesso il wiring non testato e la live use non fatta, ha documentato i drift (finestra minima di 500 ms, posizione in `main.ts`), ha provato la non-vacuità per mutazione e ha costruito un bench serio. Gli è sfuggito l'unico caso che produce un falso «esatto». La live use sul terminale dell'owner è ancora da fare.

## Review — round 2

*— claude-opus-5-5, 2026-12-23 (contesto fresco)*

**VERDICT: REQUEST-CHANGES.** Il caso del round 1 è chiuso: un attach a metà turno non mostra più una cifra «esatta» sbagliata. Il fix però si applica a **ogni** turno esterno, non solo all'attach, e il punto in cui viene cablato non è fissato da nessun test. Sono due rilievi piccoli e nello stesso punto. I nit del round 1 sono chiusi e non ci sono regressioni.

**Rilievi**
1. **`joined=true` è incondizionato: anche il turno di un altro dispositivo, visto dall'inizio, perde la cifra misurata e il first token.** `useSessionLink.ts:459` passa `true` per ogni attività `kind: "turn"`. Quell'attività nasce da `startForeign`, che viene chiamato sia per un turno ripreso a una reset o a un attach (`remote-session.ts:3029`, `:3089`, `:3123`) sia per un turno annunciato dal vivo con `turn_start` (`:3172`: un prompt dal telefono mentre il Mac è collegato, oppure un wake del daemon). In quest'ultimo caso la TUI vede ogni delta dal primo. Repro (`.tentacle/tmp/tps-review/attach2.ts`, stessi eventi, primo delta a 0,5 s):
   ```
   A attach mid-turn (joined=true, from 10s)          → ~194 tok in 4.0 s · ~49 tok/s
   B other device's live turn (joined=true, from 0.5s) → ~526 tok in 14 s · ~39 tok/s
   C same, joined=false (seen from start)              → 2.1k tok in 14 s · 157 tok/s · first token 0.5 s
   ```
   B è ciò che la TUI mostra oggi per un turno avviato dal telefono: un numero sempre stimato e senza TTFT, mentre il dato misurato c'era (C). Non è un falso «esatto», ma è una perdita di precisione proprio nel percorso telefono↔Mac. Fix atteso: il client segnala sull'attività se il turno è stato **ripreso a metà** (chiamate da reset/attach) oppure **visto da `turn_start`** (`:3172`), e la TUI passa quel valore. Il campo `startedAt` non basta: il percorso `:3089` è a metà turno ma non lo porta.
2. **Il cablaggio del fix non è testato.** Mutazione M3: tolto il `true` da `useSessionLink.ts:459`, i test passano 49/49. I test nuovi chiamano solo `startContinuation(…, true)` e `resetRate(…, true)` direttamente, quindi la riga che conta nel prodotto può sparire senza che nulla diventi rosso. Serve un test TUI che guidi un'attività `kind: "turn"` (sul modello di `app-keys-precedence.test.tsx:263`) e copra entrambi i casi del rilievo 1: ripreso a metà ⇒ `~` e niente first token; `turn_start` dal vivo ⇒ cifra misurata e first token. Deve essere rosso con entrambe le mutazioni (sempre `true`, sempre `false`).

**Nit del round 1: chiusi**
- a. Ora il test di frame sullo stallo fissa la guardia: con M4 (tolta la regola di 1,5 s) fallisce sia lui sia il test puro.
- b. Il `delay(2_300)` non c'è più: si fa polling con `until` sull'etichetta larga. I `delay` rimasti (`token-rate-frame.test.tsx:73-84`) servono a cadenzare lo stream e non sincronizzano niente.
- c. Con M5 (tolto `tokenRate` dalle opzioni di `connect.ts`) il nuovo `connect-token-rate.test.ts` diventa rosso. I due siti di `main.ts` e `run.tsx` sono fissati come testo, e il motivo è dichiarato nel test.
- d. La frase è corretta in Execution. Restano due residui minori: Context `:68` dice ancora «≤2 Hz», e il changelog («an estimate (`~`) until the provider's token count replaces it») vale solo per il riepilogo, perché la cifra live resta sempre `~`.

**Repro del round 1, rilanciata.** `attach.ts` chiama il modulo puro con il default `joined=false` e stampa ancora `1000 tok/s · first token 10 s`: è atteso, perché il default non è cambiato. Il percorso che usa la TUI (`joined=true`, riga A sopra) dà `~194 tok … ~49 tok/s` senza first token, quindi non c'è più una cifra misurata e non c'è TTFT. ✔

**Gate.** `bun run typecheck`: exit 0 (i 37 errori d'ambiente del round 1 non ci sono più). `bun run lint`: pulito (3978 file). `bun run test`: 30411 pass · 29 skip · 3 fail. I 3 fail vengono tutti da `cli/test/browser-asks-worker-journey.test.tsx` (`until` scaduto a 15 s sotto il carico parallelo). Rilanciato da solo passa 3/3, e il branch non tocca né quel file né `packages/browser`: non è un fallimento introdotto dal branch. Test stretti del tok/s: 49/49.

**Mutazioni (ognuna ripristinata, tree pulito).** M1 (tolto `|| s.partialPending` in `foldUsage`) ⇒ 3 fail. M2 (tolto `s.joined ||` dal TTFT) ⇒ 3 fail. **M3 (tolto `true` in `useSessionLink.ts:459`) ⇒ 0 fail (rilievo 2).** M4 (tolta la guardia di stallo) ⇒ 2 fail, compreso il frame test. M5 (tolto `tokenRate` da `connect.ts`) ⇒ 1 fail.

**Altri commit del giro.** `daemon-log.test.ts`: l'ancora `"] first"`/`"] second"` evita di trovare le parole dentro i path dello stack, è corretto. `kit-data.json`: è solo l'hash rigenerato di `Thinking.tsx`. Nessun diff in `packages/protocol`, nessun `protocol.d/`, invarianti §7 invariati.

**Come si è comportato l'esecutore.** Ha corretto con precisione il caso segnalato, ha mostrato il rosso→verde e ha chiuso ogni nit, compresi i test di wiring chiesti in c. L'errore è stato applicare la correzione a una classe più larga del caso segnalato senza controllare da dove nasce `kind: "turn"`, e non fissare la riga di cablaggio. La live use sul terminale dell'owner resta da fare.

## Review — round 3

*— claude-opus-5-5, 2026-12-23 (contesto fresco)*

**VERDICT: APPROVE.** I due rilievi del round 2 sono chiusi. Il client distingue un turno **ripreso a metà** (`joined: true`) da uno **visto da `turn_start`** (campo assente), e la TUI passa quel valore. Il test nuovo diventa rosso sia con `true` sia con `false` scritti a mano. Il gate è verde e non ci sono regressioni. Resta un solo nit, che non blocca.

**Rilievi del round 2: chiusi**
1. **Ora il flag si decide alla fonte.** `remote-session.ts` passa `joined=true` nei tre punti in cui un turno viene ripreso a metà: reset/attach `:3039`, `context_reset` non tracciato `:3101`, turno più recente al taglio `:3136`. Nell'unico punto annunciato dal vivo (`turn_start`, `:3185`) passa `false`. `useSessionLink.ts:459` passa `activity.joined === true`. Repro (`.tentacle/tmp/tps-review/attach2.ts`, rilanciata) con i valori che ora arrivano dal client:
   ```
   A attach mid-turn (joined=true, from 10s)          → ~194 tok in 4.0 s · ~49 tok/s
   B other device's live turn: ora joined=false ⇒ come C
   C joined=false (seen from start)                    → 2.1k tok in 14 s · 157 tok/s · first token 0.5 s
   ```
   `attach.ts`, cioè il modulo puro con il default `false`, stampa ancora `1000 tok/s · first token 10 s`. È atteso, perché il percorso della TUI non usa più quel default per un attach. Il percorso reale App → attività `turn` è coperto dal test nuovo (sotto) e quello client → attività da `turn-age-attach.test.ts`, che ora controlla `joined` in tutti e due i casi.
2. **Ora il cablaggio ha un test.** `token-rate-external-turn.test.tsx` guida `App` con un'attività `kind: "turn"` e controlla i due casi: visto dall'inizio ⇒ `2.0k tok … · first token`, senza `~`; ripreso a metà ⇒ `~… tok/s`, senza `2.0k` e senza first token. Mutazioni su `useSessionLink.ts:459`:
   - con `true` fisso fallisce «seen from its turn_start»;
   - con `false` fisso fallisce «joined mid-way».

   Base: 4/4 pass, cioè i due test nuovi più i due di `turn-age-attach`.

**Mutazioni lato client (ognuna ripristinata, tree pulito)**
- MC1: `turn_start` `:3185` → `true` ⇒ 1 fail (`turn-age-attach`, «not at the cut»).
- MC3: reset/attach `:3039` → `false` ⇒ 1 fail (`turn-age-attach`, «a turn at the cut»).
- **MC2: `:3136` → `false` ⇒ 0 fail. MC4: `:3101` → `false` ⇒ 0 fail** (`packages/client/test` completo: 1221 pass).

**Nit (non blocca)**
- a. I due siti di `context_reset` (`:3101`, `:3136`) non sono coperti da nessun test. Se uno dei due perdesse il `true`, tornerebbe in silenzio il caso del round 1: una cifra «esatta» calcolata su un turno visto a metà. Si tratta di percorsi rari, cioè una compaction a metà turno con il consumer fermo oppure un turno più nuovo al taglio, e il valore è un letterale accanto agli altri. Va aggiunto un caso in un test esistente di `context_reset` (es. `expect(activity.joined).toBe(true)`), anche dopo il merge.
- b. I residui di testo del round 2 (d) sono chiusi: «≤2 Hz» non compare più nel Context, e il changelog ora dice «always an estimate» per la cifra live e «`~` when only estimated» per il riepilogo.

**Gate.** `bun run typecheck`: exit 0. `bun run lint`: pulito (3979 file). `bun run test`: **30416 pass · 29 skip · 0 fail** (exit 0; gli skip sono gli stessi del round 2). Il diff dal round 2 non tocca `packages/protocol` e non aggiunge `protocol.d/`. `joined` è un campo opzionale di `SessionActivity`, un tipo interno al client: non va sul filo e non viene persistito. Gli invarianti §7 restano invariati.

**Come si è comportato l'esecutore.** Ha seguito il fix suggerito alla lettera, mettendo il flag alla fonte e non in `startedAt`. Ha aggiunto il test di wiring nella forma richiesta, rosso con entrambe le mutazioni, e ha aggiornato il test di journey del client. Non ha coperto i due siti di `context_reset`, che sono meno visibili. La live use sul terminale dell'owner resta da fare: per un prompt dal telefono con il Mac collegato, il riepilogo deve mostrare la cifra misurata e il first token.

## Change 2026-12-26 — the speed line only under the LAST reply

*— claude-sonnet-5-5, 2026-12-26* (task `docs/fix/tui-rate-last-only.md`)

Owner request: the summary line no longer piles up under every reply. There is at most ONE `rate` item in the transcript: `withRateSummary` (`state.ts`) drops every earlier `rate` item when it appends the new one, so the old line stays while the next reply streams and is replaced at `turn_end`. A turn that adds no line (tool-only, cancelled before any text) leaves the old line in place. `/clear` and a resume start with no `rate` item anyway.

