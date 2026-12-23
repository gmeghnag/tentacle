# eval/tui-tokens-per-second — Show tokens per second in the TUI?

> **Status:** context (Review verdict proposed, awaiting the owner)
> **Branch:** none — an `eval` is committed directly to `main` (AGENTS §10)
> **Size:** S · **Blast:** contained (TUI only; no protocol, no persistence) · **Suited:** a weaker model may execute if promoted; standard Review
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
  chars), a rolling window of ~3 s, and the slot reads it at ≤2 Hz. No extra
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
LAPTOP-ONLY display, strict object ⇒ new key declared there). Proposed default
`both`; `off` removes every character.

## Implementation

*— (empty until promoted)*

## Execution

*— (empty until promoted)*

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

Unverified: the 2 Hz claim is by design, not measured; the other harnesses.
