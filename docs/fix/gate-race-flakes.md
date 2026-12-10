# fix/gate-race-flakes — three gate tests that fail only under parallel load

> **Status:** implementation (APPROVED)
> **Branch:** `fix/gate-race-flakes`
> **Size:** S · **Blast:** contained · **Suited:** a weaker model may execute; standard in-context Review
> **Changelog:** `changelog.d/gate-race-flakes.fixed.md`

Type: fix · Size: S · Blast: contained · Suited: Sonnet/DeepSeek

## Context

*— claude-sonnet-5-5, 2026-12-10*

The full parallel gate on `main` + `fix/device-refused-log` (10/12 02:38, a branch that touches only `packages/daemon` device-accept/authority) went red on 3 tests. Each failed fast (9–32 ms, not a timeout) and each passes alone 3/3 on `main`. Evidence: `.tentacle/tmp/orchestration/runs/gate-race-flakes-evidence.log`:

1. `packages/transport/test/noise-channel.test.ts` «a close while decaps is pending …» and «a timeout while decaps is pending …»: `expect(client.counts.decaps).toBe(1)` got 0 (`heldInDecaps`, line 2088).
2. `packages/mcp/test/connect.test.ts` «a server that answers the probe with an error and then exits is respawned too»: `result.errors` was `{ s: "EPIPE: broken pipe, write" }` (line 131).

**Two different races.** (1) is a **test** race: a fixed 5×1 ms wait is used as the sync point for a whole handshake. (2) is a **product** race: a real bug in the MCP client, not in the test.

**Repro** (each file N× concurrently with `.tentacle/tmp/gate-race-flakes/conc.ts`: N `bun test <file>` processes at once, collecting `(fail)` lines; 2026-12-10, unloaded otherwise):

```
bun conc.ts 20  packages/mcp/test/connect.test.ts
  runs=20 failures=4   4 (fail) … a server that answers the probe with an error and then exits is respawned too
bun conc.ts 40  packages/mcp/test/connect.test.ts          → failures=3 (same test)
bun conc.ts 20  packages/transport/test/noise-channel.test.ts   → failures=0   (not enough load)
bun conc.ts 100 packages/transport/test/noise-channel.test.ts -t "decaps is pending"
  runs=100 failures=43   20 (fail) … a timeout while decaps is pending …
                         23 (fail) … a close while decaps is pending …
bun conc.ts 100 packages/transport/test/noise-channel.test.ts   → 44 × (fail) "a verdict it cannot read fails CLOSED …"
```

The last line is a **third test of the same class** (found by the repro, not in the gate log; it did not fail in the full run because the earlier tests warm the crypto): same fixed `await ticks()` before `kindOf(ini)` (`noise-channel.test.ts:1734`). It is fixed with the other two.

### Race 1 — noise `heldInDecaps` (test)

`heldInDecaps` (`noise-channel.test.ts:2061-2090`) starts a full initiator + responder handshake (message 1 signed and sent, responder runs its KEM, message 2 is back, initiator enters `kemDecaps`) and waits only `await ticks()` (`:2086`), i.e. 5 × `setTimeout(1)` (`:130-133`). That is a time budget, not a condition. With the first-use cost of the native crypto under a loaded machine, the handshake has not reached `counts.decaps += 1` (`:1874`) within ~5 ms, so the assertion at `:2088` reads 0. AGENTS §9 forbids exactly this: a sleep as a sync point; a polling helper `until` (throws on timeout) already exists in the file (`:136-142`), as does `settle` (`:143-144`).

### Race 2 — MCP era probe vs a server that exits right after answering (product)

Fixture mode `reply-then-exit` answers the first (non-`initialize`) request with an error and exits at once (`fixtures/strict-legacy-stdio-server.ts:34-41`). The documented contract (`connect.ts:138-141`: «at once, or after answering it. Respawn once, legacy-only») is that this respawns. Sequence:

1. `probe()` gets the error reply → returns "legacy" (`client.ts:219-247`); `this.closed` is still false because the process exit is observed later, through `proc.exited.then(emitClose)` (`transport.ts:117`).
2. `initialize()` calls `this.request("initialize", …)` (`client.ts:158`). `request` calls `this.transport.send` inside the Promise executor (`client.ts:422`); the stdio `send` does `proc.stdin.write(...)` (`transport.ts:124`), which **throws EPIPE synchronously** because the process is already gone. The Promise rejects with the raw EPIPE error.
3. The catch (`client.ts:164`) tests `this.closed && !options.legacyOnly` → false (exit not yet observed) → rethrows the raw EPIPE. `connectServer` respawns only for `McpHandshakeClosedError` (`connect.ts:143-149`) → no respawn; the server is reported as failed with `EPIPE: broken pipe, write`.

It depends on whether the exit event or the next write comes first: pure scheduling, hence load-sensitive (4/20, 3/40 here). A real legacy server with this behaviour would hit it too on a loaded host, so the test is flagging a genuine bug.

## Implementation

*— claude-sonnet-5-5, 2026-12-10*

#### Orchestrator decisions

- **Race 2: fix the product (recommended), not the fixture.** Alternative B (the fixture sleeps a few ms before exiting, or the test retries) makes the test green and leaves the user-visible failure: a legacy server that exits after the probe reply fails to connect with `EPIPE` instead of respawning. **Chosen: A.** No AGENTS §7 trust rule is touched (MCP client's write path, no pod/laptop effect, no protocol or persistence change) → APPROVED.
- **Race 1: poll the exact condition** (`until`) rather than raising the tick count (a bigger sleep is still a sleep).

### Load-bearing assumption

A synchronous throw from `transport.send` means the transport is dead, so the client may treat it as a close. For stdio, `send` throws only from `proc.stdin.write` after the process or pipe is gone (`transport.ts:121-125`), and the later `proc.exited` close is idempotent (`emitClose` guards on `closed`, `transport.ts:44-48`; `handleClose` guards on `closed`, `client.ts:512-514`). HTTP `send` (`http-transport.ts:416`) does not write a pipe; the executor only sees what it throws. Prove-it step for the executor: confirm by reading `http-transport.ts:416-440` that `send` does not throw synchronously for a recoverable condition (if it does, restrict the new catch to errors with `code === "EPIPE"` / stdio — see Failure modes).

### Preconditions

- `McpHandshakeClosedError` is the only trigger for the legacy respawn (`connect.ts:143`; `client.ts:164`, `:229`).
- `handleClose` rejects all pending requests, fires close listeners once, and sets `closed` (`client.ts:511-530`); `connectServer`'s `fireClose` is one-shot (`connect.ts:155-166`), and the supervisor attaches through that (respawn on close).
- The tests in `noise-channel.test.ts` already have `until`/`settle` (`:136-144`) and `track`/`kindOf`.

### Design

**MCP (`packages/mcp/src/client.ts`, `request`, `:422`).** Wrap the `transport.send` in `try/catch`. On a throw: `this.handleClose(<error message>)` (sets `closed`, rejects the pending request with `MCP connection closed: EPIPE…`, notifies listeners), instead of letting the executor reject with the raw error. `initialize`'s catch (`:164`) and `probe`'s catch (`:228`) then see `this.closed === true` and throw `McpHandshakeClosedError`, so `connectServer` respawns once, legacy-only. `legacyOnly` open still surfaces the error (`!options.legacyOnly` branch): no respawn loop. One place, no new type, no change to the transport.

**Noise (`packages/transport/test/noise-channel.test.ts`).** In `heldInDecaps` replace `await ticks()` (`:2086`) with `await until(() => client.counts.decaps === 1)`; keep the following asserts (they are now sound: `ini` is pending and `raw.sent() === 1` once decaps has started, since message 1 went out before message 2 came back). In «a verdict it cannot read fails CLOSED» replace `await ticks()` (`:1734`) with `await settle(ini, res)`.

### Files

1. `packages/mcp/src/client.ts` — the try/catch around `this.transport.send` in `request` (≈6 lines).
2. `packages/mcp/test/client.test.ts` — new unit test (below).
3. `packages/mcp/test/connect.test.ts` — new unit test with a fake transport (below); the real-process test stays as is.
4. `packages/transport/test/noise-channel.test.ts` — the two sync-point edits above.
5. `changelog.d/gate-race-flakes.fixed.md` — `- **A stdio MCP server that exits right after answering the protocol probe is respawned, instead of failing with "EPIPE: broken pipe".** …`

### Failure modes

- **Send throws mid-session** (a `tools/call` on a dead server): that call rejects as before (now «MCP connection closed: …»), the client is closed at once, the supervisor's close listener respawns. Previously the client stayed "open" until the exit event; the window is now shorter. Convergence: the exit event later is a no-op (idempotent guards, see assumption).
- **Send throws during the `legacyOnly` respawn:** `closed` is true but `!options.legacyOnly` is false → the error is thrown to the caller; one respawn only, no loop.
- **Send throws for a non-pipe reason** (e.g. a serialisation error from `JSON.stringify` of a cyclic `params`): the client would be closed for a bug of one caller. If the executor sees this as a risk, narrow the catch to the stdio write: catch inside `transport.ts` `send` and call `emitClose()` there instead (equivalent effect through the existing `onClose` path; then the same `closed` check applies, but `send` must not swallow for a still-open process). Decision rule: keep the client-level catch unless `JSON.stringify` is in the same `send` call — it is (`client.ts:422` builds the object, `transport.ts:124` stringifies) — so **the stringify error belongs to the transport's try**: do the `JSON.stringify` outside the try and only the `write/flush` inside. Executor: implement it that way in `transport.ts` (`send`: stringify first, then `try { write; flush } catch (e) { emitClose(); throw e }`) **instead of** the client-level catch if it is the smaller diff; the client's `closed` check then fires. Pick one place; the tests below hold for both.
- **Race 1:** `until` throws on a 5 s timeout, so a real regression (decaps never reached) is loud, not a hang.
- **Exit observed first** (the common case): unchanged path, `closed` already true, respawn as before.

### Tests

Red before green (§9). Both MCP tests are **deterministic**, so red is shown without load.

1. `client.test.ts`: a fake `McpTransport` that answers the first request (`server/discover`) with an error reply, then **throws `Error("EPIPE: broken pipe, write")` synchronously from `send`** on the next request, and fires `onClose` only later (e.g. after a `setTimeout 20`). Assert `client.initialize()` rejects with `McpHandshakeClosedError` (red now: a plain `Error` with the EPIPE text) and `client.isClosed === true`.
2. `connect.test.ts`: `connectMcpServers({ s: spec }, { createTransport })`, where the first transport behaves as in 1 and the second is a normal `okTransport` (legacy-only: no discover). Assert `errors` is `{}` and `connections[0].toolNames` is the tool, and `createTransport` was called exactly twice (red now: `errors.s` = EPIPE, one call).
3. Real-process test «answers the probe with an error and then exits» stays: green under `bun conc.ts 40` (0 failures; today 3/40).
4. Noise: red via a **deterministic slow peer**, scratch only (not committed): temporarily make the responder's `kem` in `heldInDecaps` wait 30 ms before returning (`await new Promise(r => setTimeout(r, 30))` in a wrapper) → the old `ticks()` code fails `counts.decaps` 0 on every run, the `until` code passes. Statistical evidence too: `bun conc.ts 100 … -t "decaps is pending"` 43/100 red before, expected 0/100 after; same for the «verdict it cannot read» test (44/100 → 0/100).
5. **Mutation:** revert the `client.ts`/`transport.ts` change → tests 1–2 fail again; change `until(counts.decaps === 1)` to `until(counts.decaps === 2)` → the noise tests throw the `until` timeout (proves the poll is the real condition).

Gate before done: `bun run check` (typecheck, lint, test), compared with the clean lint baseline; the three tests and the full parallel run green. Debt (not done here, noted): `noise-channel.test.ts` has ~49 other `await ticks()` calls; the two found by the 100× run are fixed, the rest passed under it. A follow-up sweep would convert them to `until`/`settle` where they gate an assertion.

## Execution

*— claude-sonnet-5-5, 2026-12-10*

- Load-bearing check: `http-transport.ts` `send` (:416-440) only does `void post(message)` — no recoverable synchronous throw. Stdio `send` throws only from the pipe write. Holds.
- **Drift:** client-level catch chosen, not transport-level. Reason: Test 1 uses a fake transport that throws from `send` without firing `onClose`; a transport-level fix cannot be tested at client level (the plan's "tests hold for both" is wrong for it). Accepted edge: a `JSON.stringify` error (cyclic params) in `send` now also closes the client; a caller bug, not a pipe fault.
- `packages/mcp/src/client.ts` `request`: `try { transport.send } catch → handleClose(message)`.
- Tests (red first: both failed before the fix, green after): `client.test.ts` «a synchronous send failure after an error-answered probe is a McpHandshakeClosedError»; `connect.test.ts` «a send that throws EPIPE right after the probe error reply is respawned once» (asserts `errors {}`, tool listed, `createTransport` ×2).
- `noise-channel.test.ts`: `heldInDecaps` `ticks()` → `until(counts.decaps === 1)`; «verdict it cannot read» `ticks()` → `settle(ini, res)`.
- Evidence: `conc.ts 100 noise-channel.test.ts` before: 44 fails (plan) → after: 0/100. `conc.ts 20 connect.test.ts` before 4/20 → after 0/20 twice.
- Mutations: `catch { throw error }` → `connect`/`client` new tests fail (40/40 for the connect one); `until(decaps === 2)` → both decaps tests time out with `until: timed out waiting for …decaps === 2`. Both reverted.
- Unverified: at `conc.ts 40` (heavier load than the plan's runs) `exit-on-unknown` and `reply-then-exit` real-process tests still hit the 5 s test timeout on this machine (9–12/40, also with the fix reverted): saturation of 40 parallel bun+subprocess runs, not the EPIPE race. Check: rerun at 20×.
- Lint on the 4 changed files clean; `bun test packages/mcp packages/transport/test/noise-channel.test.ts`: 211 pass, 0 fail. Full gate left to the script.

## Review

*— claude-opus-5-5, 2026-12-10*

Verdict: PASS. No HIGH/MEDIUM findings.

- `bun test packages/mcp packages/transport/test/noise-channel.test.ts`: 211 pass, 0 fail. `bun run lint` is clean. `bun run typecheck` is clean.
- Mutation: replacing the `client.ts` catch with `throw error` fails both new MCP tests (client + connect). I reverted it, and `git status` is clean.
- `handleClose` is idempotent, so the later exit event is a no-op. `legacyOnly` still surfaces the error, so there is no respawn loop. HTTP `send` does not throw synchronously.
- Accepted edge, already noted in Execution: a `JSON.stringify` error in `send` also closes the client. Low severity.
- Not re-run: the full `bun run check`, the Noise mutation and the 100× `conc.ts` runs. The full-suite gate is left to the script.
- Privacy: no IPs, user names, host names or key paths in the diff.
