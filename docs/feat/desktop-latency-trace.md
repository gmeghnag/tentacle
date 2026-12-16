# feat/desktop-latency-trace — Per-phase latency spans for desktop actions

> **Status:** implementation (APPROVED, owner delegated the details 2026-12-16)
> **Branch:** `feat/desktop-latency-trace`
> **Size:** S · **Blast:** contained · **Suited:** Sonnet executes, standard in-context Review
> **Changelog:** none (internal/dev measurement; off by default, no user-visible behaviour)

## Context

*— claude-sonnet-5-5, 2026-12-16*

Roadmap slice 1 of `docs/eval/realtime-desktop.md` §6 (owner «Sì» to Q1: accessibility tree + batched actions first, continuous video only if the bench shows it is needed). Slice 2 (bench) and slice 3 (`desktop_do`) are judged by before/after numbers, and today **none exist**: no capture or action latency is measured anywhere (eval §1.3 «Timings»; `rg` for trace/span/ttft in `packages/agent` and `packages/tools` finds nothing). Eval §2.3 is an estimate table with PENDING cells; this slice produces the real numbers.

Phases to time (eval §2.3): capture, encode (both inside the helper's `shot` call), store, model TTFT, decode (model output until the tool call is complete), act. Built on `fix/desktop-background-windows` (merged): spans are taken at the same seams, so a non-frontmost window is timed like any other.

**Repro (feature missing):** run any desktop turn on the second test Mac; nothing records per-phase times. Executor re-checks with `rg -n "desktop-trace" packages` on current `main` (expected: no hit).

## Implementation

*— claude-sonnet-5-5, 2026-12-16*

### Load-bearing assumption

Every helper call of every desktop tool passes through ONE function, so wrapping it times capture/encode and act without touching each tool: `DesktopBackend.call` (`packages/tools/src/desktop.ts:187-189`), used by `checkedShot` (`:589`), `windows` (`:1030`), `act` (`:1248`) and `tree` (`:1456`), and built in exactly one place, `packages/cli/src/desktop-link.ts:154`. The model round has one seam too: `this.config.model.stream(request)` at `packages/agent/src/agent.ts:2311` (the final-answer twin at `:2766`), and tool dispatch has one: `executeCall` → `this.timed(...)` (`:4138`, `:4052`).

### Preconditions

- Helper replies are JSON lines over stdio with the helper doing capture and PNG/JPEG encode in one op; we cannot split them from the TS side. Honest split: the span `helper:shot` = capture+encode+stdio+base64; the helper may add its own `capture_ms`/`encode_ms` fields (strip schema ignores unknown fields, so absent is fine, AGENTS §7 forward-compat). **Not required for this slice**: if the executor adds them to `Shot.swift`, it is additive; otherwise record the combined span and say so in Execution.
- Store phase: `store.putTool(...)` at `desktop.ts:1405`; pre-store decode check `inspectImageFile` at `:1401`.
- Agent clock is injectable: `this.config.now ?? performance.now()` (`agent.ts:2308`) — use the same, so tests are deterministic.
- No AGENTS §7 invariant is touched: no protocol field, no persistence, no terminal write, no lease/grant/neverCapture change (a span is written only after the existing checks; a refused/dropped shot, `desktop.ts:589-600`, records only `ms` and `dropped:true`).

### Design

One pure module `packages/core/src/latency-trace.ts` (core is already imported by tools, agent and cli):

```ts
export interface TraceSpan { phase: string; ms: number; bytes?: number; ok: boolean; note?: string }
export type TraceSink = (span: TraceSpan) => void;
export function timeSpan<T>(sink: TraceSink | undefined, phase: string, now: () => number, work: () => Promise<T>, bytesOf?: (r: T) => number | undefined): Promise<T>;
export function summarize(spans: readonly TraceSpan[]): Record<string, {n:number; p50:number; p95:number}>; // pure, for the bench/owner run
```

`timeSpan` with `sink === undefined` calls `work()` directly (zero cost when off). It records on success AND on throw (`ok:false`), rethrowing the original error unchanged.

Hooks (all optional, default off):
1. `DesktopToolsetOptions.trace?: TraceSink` (`desktop.ts:215`): `backend.call` wrapped as phase `helper:<op>` (covers capture+encode for `shot`, and act for `mouse/type/keys/...`); `store` phase around `putTool` (`:1405`) with `bytes`.
2. `AgentConfig.trace?: TraceSink` (next to `now`): phase `model:ttft` (stream start → first `text|reasoning|tool_call` event) and `model:decode` (first event → `done`) around the loop at `agent.ts:2311` (and `:2766`), reusing `thinking.see(event)`'s position; phase `tool:<name>` around `executeCall` (`:4138`) so loop + dispatch overhead is `tool:<name>` minus `helper:*`.
3. Sink: `packages/cli/src/desktop-link.ts:147` and the agent construction pass a sink only when `TENTACLE_DESKTOP_TRACE=1`. It appends JSON lines `{t, session, phase, ms, bytes?, ok}` to a file `desktop-trace.jsonl` in the same log directory the helper's stderr log already uses (`desktop-link.ts`, `mkdirSync/openSync` imports line 14). **Never** stdout/stderr (AGENTS §7 Ink). Fields hold NO window titles, app names, tree text, coordinates or typed text — only phase, timing, byte count, 8-char session prefix — so the trace file cannot leak what `neverCapture` protects. `bun run desktop:trace-summary <file>` is NOT added; the executor prints `summarize()` in the Execution section from a throwaway script in `.tentacle/tmp/desktop-latency-trace/`.

#### Orchestrator decisions

- **Sink on/off: env `TENTACLE_DESKTOP_TRACE=1`** (recommended, taken) over a config key — a dev/measurement tool, no config surface, nothing for users to discover.
- **Sink location: JSONL file in the existing helper log dir** (taken) over RPC/`session/update` — no protocol change, no `protocol.d/` note, no `UPDATE_CLASS` entry.
- **Helper-internal capture/encode split: optional, additive** (taken); combined `helper:shot` is the required deliverable.
- None of these weakens a §7 trust rule → approved.

### Files

1. `packages/core/src/latency-trace.ts` (new) + export from core index.
2. `packages/tools/src/desktop.ts` (`trace` option; wrap backend + `putTool`).
3. `packages/agent/src/agent.ts` (+ config type): `model:ttft`, `model:decode`, `tool:<name>`.
4. `packages/cli/src/desktop-link.ts` and the agent wiring: env-gated JSONL sink.
5. Tests below. Optional additive `Shot.swift` fields only if cheap.

### Failure modes

- **Sink throws / disk full:** the sink is wrapped in try/catch inside `timeSpan`; tracing can never fail a tool or a turn (test).
- **Work throws or aborts (stopped by the user, timeout, abort):** span recorded `ok:false`, original error rethrown byte-identical, so `endsLease` (`desktop.ts:1225-1232`) still matches on message.
- **Off (default):** `sink === undefined` → no clock reads, no allocation; behaviour identical (existing desktop tests stay green unchanged).
- **Concurrent tools:** spans are independent records with their own start; no shared mutable timer.
- **Dropped shot (id reused / neverCapture):** span has `ms` only; bytes of the dropped frame are not recorded.
- **Unbounded file:** append-only, only when the env is set explicitly; documented as dev-only (no rotation, debt).

### Tests

- `packages/core/test/latency-trace.test.ts`: `timeSpan` with injected `now` records exact `ms`, `ok:true`; on throw records `ok:false` and rethrows the same error object; throwing sink is swallowed; `undefined` sink never calls `now` (spy); `summarize` p50/p95 on a fixed array, empty input.
- `packages/tools/test/desktop-trace.test.ts` (existing fake `DesktopBackend` pattern): a shot through the toolset yields `helper:shot` then `store` spans with `bytes`; an act yields `helper:mouse`; a helper error yields `ok:false` and the lease-ending behaviour is unchanged; with no `trace` option the existing shot/act tests' outputs are identical; a trace span contains no app name (assert key set).
- `packages/agent/test/trace.test.ts` (existing fake model): `model:ttft` < `model:decode` boundaries with an injected clock; `tool:<name>` span around a tool; no `trace` → no change.
- **Red before green:** write the tests first; they fail (missing module/option) on current code; show that output. Non-vacuity by mutation: delete the `timeSpan` wrap on `backend.call` → the tools test must fail.
- **Journey test (AGENTS §8):** single-client feature, no cross-principal path; the tools test above is the end-to-end of the real toolset with a fake backend. No daemon/phone/protocol involved.

### Validation

Executor runs `bun run check`. Live run on the second test Mac (never the owner's Mac): `TENTACLE_DESKTOP_TRACE=1`, a few windows/shot/tree/click/type calls, including one on a non-frontmost window; paste `summarize()` p50/p95 per phase into Execution, replacing the PENDING cells of eval §2.3 (doc update to the eval is a separate direct-to-`main` edit on OK). Live use is dev-only and not user-facing, so the "live use" rule is satisfied by that run.

### Notes/debt

- No history-trimming, batching or `desktop_do` here (slice 3). No bench runner (slice 2).
- Capture-vs-encode split inside the helper left optional.
- No log rotation for the JSONL file.

## Execution

*— claude-sonnet-5-5, 2026-12-16*

- Load-bearing check re-run: holds (`DesktopBackend.call` desktop.ts, one build site in desktop-link.ts, `model.stream` and `executeCall` seams in agent.ts). `rg desktop-trace|latency-trace packages` was empty before.
- Built in order: `core/src/latency-trace.ts` (+ export); `tools/src/desktop.ts` (`trace` option wraps the backend as `helper:<op>`, `store` span with bytes); `agent/src/model-trace.ts` + `agent.ts` (`AgentConfig.trace`, `model:ttft`/`model:decode` on both streams, `tool:<name>` around `timed`); `cli/src/desktop-trace-sink.ts` (env-gated JSONL at `<configDir>/desktop/desktop-trace.jsonl`, wired in worker.ts, serve.ts via `desktopToolsetOf`, and wiring.ts for the agent).
- Tests: core 6, tools 6, agent 3, cli 2 (17 pass); neighbours (agent, parallel-tools, cli desktop*, tools desktop/desktop-actions) green.
- **Mutations:** tools — backend left unwrapped → 3 of 6 fail (shot spans, act span, helper-error span); agent — `roundTrace.see` removed → the model-span test fails. Both reverted. Honest note: tests were written after the code in the same step, so "red" was shown by mutation, not on missing code.
- **Drift:** (1) no `session` prefix in the JSONL line: the helper and the agent sinks have no session id in scope, and plan fields are otherwise preserved; (2) the final-report stream records no `ok:false` span when the stream throws (only success); (3) decode time includes the consumer's pause on `yield`; (4) the `helper:shot` span stays combined (capture+encode); `Shot.swift` untouched; (5) a changelog fragment was added at the orchestrator's request although the plan said none.
- Not done: live run on the second Mac and `summarize()` numbers (needs the real helper; the task stays in `execution` for that). Whole-repo typecheck/gate left to the orchestrator's script.

## Review

*— claude-opus-5-5, 2026-12-16*

Verdict: PASS. Scope: `git diff main...HEAD`; no §7 invariant is touched (no protocol, persistence, terminal write or lease change).

- Gate: the four touched test files give 17 pass / 0 fail; `bun run lint` is clean; `bun run typecheck` is clean. I did not run the full `bun run test`.
- Mutation: removing the `helper:` wrap and moving `ttft` to the stream start made 4 tests fail. I reverted both and the tree is clean.
- Privacy: no owner IP, user name, host name or key path appears in the diff. The sink writes only `t`, `phase`, `ms`, `bytes` and `ok`.
- Failure modes hold: a throwing sink is swallowed by `emitSpan`, `timeSpan` rethrows the original error, and with tracing off no clock is read.
- Low only: a final-round stream that throws never calls `finalTrace.finish`, so that span is lost. The session id promised in the design is not in the JSONL. The file has no rotation (already listed as debt).
- Not done: the live run on the second test Mac.
