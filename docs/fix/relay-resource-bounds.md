# fix/relay-resource-bounds — Bounded relay resources

> **Status:** implementation (APPROVED — orchestrator decisions below)
> **Branch:** `fix/relay-resource-bounds`
> **Type:** fix · **Size:** M · **Blast:** load-bearing · **Suited:** Opus executes; mandatory fresh-context Review (relay availability path)
> **Changelog:** `changelog.d/relay-resource-bounds.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-01*

The relay (`apps/relay`) is a public, unauthenticated splice service. Two of its
resource statements are not true today (owner relay review, 2026-12-01):

**(A) Buffered bytes are bounded only per leg, not in total.** Every data leg
may queue up to `RELAY_CONTROL_LIMITS.backpressureBytes` = 16 MiB of outbound
backpressure (`packages/protocol/src/relay.ts:106-107`, applied as Bun's
`backpressureLimit` + `closeOnBackpressureLimit` at `apps/relay/src/server.ts:170-171`).
Nothing sums the legs, and the only total bound is the unit's last-resort
`MemoryMax=512M` (`apps/relay/deploy/relay.service:101-105`), whose own comment
says the per-IP / per-id limits are "the real bound" — they bound sockets, not
bytes. A leg whose reader stops reading pins memory up to the per-leg ceiling
and is never closed below it; reaching the unit cap kills every stream.

**(B) Per-client gauges are lost on table eviction.** `ipState`
(`apps/relay/src/relay-core.ts:1023-1045`) evicts the oldest `IpState` past
`maxTrackedIps` (4096, `:74`). `IpState` holds rate windows AND live gauges
(`open`, `registered`, `pending`, `:302-311`). The comment (`:41-43`,
`:1037-1038`) calls eviction "a fairness reset, never a bypass"; for the gauges
it is false: an evicted entry's live counts restart at 0, and the later
`releaseIp` / `releaseRegistered` / `releasePending` (`:991-1012`) decrement a
fresh entry (or nothing). The existing test pins the old belief
(`apps/relay/test/relay-core.test.ts:428-441`); `docs/fix/relay-hardening.md:373`
accepted it as a low "fairness reset".

**Repro** (2026-12-01, on `main` @ `7f8e6ce2`; scripts and full output kept in
the gitignored `.tentacle/tmp/relay-resource-bounds/` and the owner's private
review — this public doc stays neutral by owner decision):
- `core.test.ts` (pure `RelayCore`, no sockets): one key fills its
  `concurrentPerIp` / `pendingPerIp` gauge, is refused at the limit, then the
  table churns past `maxTrackedIps`; the same key is then admitted the FULL
  limit again while its first sockets are still open. Observed: `extra = 16`
  (concurrent), `extra = 128` (pending) — both should be 0.
- `backpressure.test.ts` (relay in a child process, RSS from `/__status`):
  streams whose accept leg never reads, each fed just under the per-leg ceiling.
  Observed: RSS grows by ≈ the per-leg ceiling per stuck stream, linearly, and
  the relay closes **none** of them.

## Implementation

*— claude-opus-5-5, 2026-12-01*

### Load-bearing assumption

**Bun 1.4.3's `ServerWebSocket` cannot pause reading a socket**, so the relay
cannot turn a slow reader into TCP backpressure on the sender; the only tools
are `getBufferedAmount()`, `send()`'s return code, the `drain` handler and
closing. Proven by probe (`.tentacle/tmp/relay-resource-bounds/probe-api.ts`,
2026-12-01): the prototype's methods are
`binaryType,close,cork,data,getBufferedAmount,isSubscribed,ping,pong,publish,publishBinary,publishText,readyState,remoteAddress,send,sendBinary,sendText,subscribe,subscriptions,terminate,unsubscribe`
— no `pause`/`resume`. Therefore the design is **accounted budgets + clean
close**, not read-pausing (see Orchestrator decision D1).

### Preconditions

- A spliced frame is forwarded synchronously in `relayFrame`
  (`server.ts:339-342`) from `forward` / `join` (`:359-397`); this is the one
  place bytes enter a leg's outbound buffer (control frames go through `send`,
  `:291-297`, tiny JSON). The pre-accept buffer is app memory, already capped at
  64 KiB per phone (`:368-383`, `relay.ts:105`).
- Every leg close funnels through the `close(ws)` handler (`server.ts:511-533`),
  so per-leg accounting can be released in one place.
- A sweep tick already runs every `DEFAULT_SWEEP_MS` = 250 ms (`server.ts:57`,
  `:759-768`): a re-read of recorded buffers rides it, no new timer.
- `RelayServerOptions.limits: Partial<RelayLimits>` (`server.ts:65`) is the
  existing injection seam; tests shorten limits through it.
- `trustProxy` + `X-Forwarded-For` from a loopback peer gives a test distinct
  client keys on one machine (`server.ts:419-425`, `client-ip.ts`).
- Legitimate bursts exist: the daemon's replay ring is 4 MiB
  (`packages/daemon/src/hosted-session.ts:421`, `DEFAULT_RING_BYTES`), and the
  relay design names a "frozen phone, 4 MiB replay burst" case
  (`docs/feat/mobile-relay.md:376`, F18). Uploads are windowed
  (`packages/client/src/upload-window.ts:20`); daemon→phone RPC is not paced
  end-to-end (`docs/eval/rpc-flow-control.md:192-211`).
- No client interprets the relay's refusal close code: `4429` /
  `RELAY_CLOSE_REFUSED` (`relay-core.ts:108`) appears nowhere in `packages/` or
  `apps/mobile/src` (rg, 2026-12-01). A data leg closed with it just detaches
  and resyncs (F18). ⇒ reusing it is not a wire change; **no `protocol.d/` note**.
- AGENTS §7 "relay is not trusted" (`server.ts:18-20`) is untouched: this is an
  availability policy, it authorises nothing and sees no plaintext.
- Gauge release sites store the key they charged (`relay-core.ts:261`, `:450`,
  `:886`, `:930`, `:973`), so exact accounting is possible without eviction.

### Orchestrator decisions

Owner delegated the details; none of these weakens an AGENTS §7 trust rule.

- **D1 — No read-pausing; accounted budgets with a clean close.** The owner's
  "pause the reading side" is not available on Bun 1.4.3 (load-bearing
  assumption). The relay keeps buffering only what Bun already queues per leg,
  accounts it, and closes the offending STREAM (both legs, `closeBoth`, code
  `RELAY_CLOSE_REFUSED`) when a budget is crossed. The relay never adds an
  app-level queue. *Rejected:* hand-rolled RFC 6455 on raw `Bun.listen` TCP
  (L-size rewrite of the splice, new attack surface).
- **D2 — Per-leg cap 8 MiB, not ~1 MiB.** Without read-pausing, a cap below a
  legitimate burst CLOSES legit streams to slow phones: a full 4 MiB replay
  (Preconditions) on a mobile link would loop detach→resync. Memory safety comes
  from D3's global budget, not from the per-leg number. 8 MiB = 2× the ring,
  half of today. **Gate:** Execution step 0 measures the wire size of a
  full-ring replay; if it exceeds 6 MiB, STOP and report (the cap must keep
  ≥ 1.33× headroom). Recommended alternative recorded: 1 MiB is right only
  after end-to-end flow control exists (Notes/debt).
- **D3 — Global budget 128 MiB, per-client share 16 MiB.** Global ≈ ¼ of
  `MemoryMax=512M`, leaving room for kernel socket buffers, JS heap and GC
  headroom (baseline RSS ~30 MiB). Share = 2 legs at the cap. All three are
  `RelayLimits` fields (flag-tunable like the others, `relay-core.ts:37-40`).
- **D4 — Charge the reader's key.** Buffered bytes belong to the leg that is not
  reading; they are charged to THAT leg's limiter key (`SocketData.ip`).
- **D5 — On a global overrun, close the largest buffering stream**, not the
  sender of the frame that crossed the line. A stream whose reader keeps up
  (buffer ≈ 0) is then never the one closed while a stuck one exists. Ties →
  the stream that crossed. Cost: an O(buffering legs) scan only on an overrun,
  each of which frees ≥ budget/n bytes.
- **D6 — Gauges move to an exact map; only rate windows are evicted.**
  `IpState` splits into `rates` (`dials`, `hellos`; bounded by `maxTrackedIps`,
  oldest-first eviction — a true fairness reset, as a key's own window is all
  it loses) and `gauges` (`open`, `registered`, `pending`; created on first
  increment, DELETED when all three are 0, never evicted). The gauges map is
  bounded by live sockets + registered ids, which are already bounded.
  *Not done:* /56 aggregation of IPv6 gauges — no longer needed to bound the
  table, and it risks refusing distinct subscribers of a carrier pool; left as
  a separate policy question (Notes/debt).

### Design

**A — `apps/relay/src/buffer-budget.ts` (new, pure, no Bun):**
```ts
export type BufferVerdict =
  | { ok: true }
  | { ok: false; scope: "leg" | "client" | "global"; close: string }; // close = a leg key
export class BufferBudget {
  constructor(limits: { legBytes: number; clientBytes: number; globalBytes: number });
  /** Record a leg's current outbound buffer (absolute bytes, from getBufferedAmount). */
  observe(leg: string, client: string, bytes: number): BufferVerdict;
  /** The leg closed: its bytes leave the leg, client and global totals. */
  release(leg: string): void;
  get totalBytes(): number;            // for /__status
  legsWithBytes(): Iterable<string>;   // for the sweep re-read
}
```
`observe` replaces the leg's previous value (delta into client + global sums);
per-client sums are deleted at 0 (same exact rule as D6). Order of checks:
leg > `legBytes` → close that leg; client sum > `clientBytes` → close that leg;
global > `globalBytes` → close the leg with the largest recorded bytes (D5).
Recorded values may be stale-HIGH between observations (a buffer only shrinks
silently) — conservative, and corrected by `drain` and the sweep.

**A — `server.ts` wiring (thin):**
- `relaySocketOptions` takes the per-leg cap from limits:
  `backpressureLimit: limits.legBufferBytes`, `closeOnBackpressureLimit: true`
  stays as Bun's native backstop.
- `relayFrame(socket, frame)` → after `socket.send`, `budget.observe(key, ip,
  socket.getBufferedAmount())`; a refusal → `log("buffer-close <scope> <prefix>")`
  + `closeBoth(verdict.close, RELAY_CLOSE_REFUSED)`. Also from `join`'s flush.
- New `drain(ws)` handler → `observe(ws.data.key, ws.data.ip, ws.getBufferedAmount())`.
- `sweep` → for each `legsWithBytes()` re-read `getBufferedAmount()` (fixes a
  stale value if `drain` did not fire at 0).
- `close(ws)` → `budget.release(key)` before the existing logic.
- `sample()` gains `bufferedBytes: budget.totalBytes`; `relay-counters.ts`
  maps `buffer-close` to a new counter `refusedBuffer` (additive in `/__status`).

**B — `relay-core.ts`:** `ips: Map<string, IpState>` → `rates` +
`gauges` (D6). `ipState(ip, at)` becomes `rateState` (evicting, as today) and
`gaugeState(ip)` (never evicts); the three `release*` decrement and delete the
entry when `open + registered + pending === 0`. Rewrite the `:37-44` and
`:1036-1038` comments to what is now true. `RELAY_LIMITS` gains
`legBufferBytes: 8 MiB`, `clientBufferBytes: 16 MiB`,
`globalBufferBytes: 128 MiB`; `RELAY_CONTROL_LIMITS.backpressureBytes` is
removed from `@tentacle/protocol` (only the relay and two pin tests read it:
`server.ts:170`, `server.test.ts:196`, `protocol/test/relay.test.ts:382`) so
the relay owns one source of truth. Not a wire change. Expose a read-only
`trackedGaugeCount` getter for tests (as `streamCount` is).

`main.ts` maps one flag per operator limit (`apps/relay/src/main.ts:73-80`):
add `--max-buffer-mib <n>` (global budget) in the same pattern, with its
`main.test.ts` parse case; the per-leg and per-client values stay code
defaults (injectable in tests).

### Files

1. `packages/protocol/src/relay.ts` — drop `backpressureBytes` (+ comment);
   `packages/protocol/test/relay.test.ts:382` pin removed.
2. `apps/relay/src/relay-core.ts` — limits, `rates`/`gauges` split, comments.
3. `apps/relay/src/buffer-budget.ts` — new pure module.
4. `apps/relay/src/server.ts` — options, `relayFrame`, `join`, `drain`, `sweep`,
   `close`, `sample`, header comments (`:22-24`, `:155-160`).
5. `apps/relay/src/relay-counters.ts` — `buffer-close` → `refusedBuffer`;
   `apps/relay/src/main.ts` — `--max-buffer-mib` (+ `apps/relay/test/main.test.ts`).
6. Tests: `apps/relay/test/relay-core.test.ts`, `apps/relay/test/buffer-budget.test.ts`
   (new), `apps/relay/test/server-backpressure.test.ts` (new),
   `apps/relay/test/server.test.ts:196`.
7. Docs: `apps/relay/deploy/relay.service:101-104` comment;
   `docs/feat/mobile-relay.md:250`, `:376` (F18), `:1005-1006`;
   `docs/fix/relay-hardening.md:373` (row → "fixed by fix/relay-resource-bounds").
   Neutral wording: "bounded relay resources"; no takedown arithmetic.
8. `changelog.d/relay-resource-bounds.fixed.md` — one bullet:
   `- **Relay resources are bounded.** The relay now caps the data it buffers per stream, per client and in total, and keeps per-client limits exact however many clients it tracks.`

### Failure modes

- **Legit slow phone + replay burst** → stays under 8 MiB (D2 gate); if a phone
  is truly frozen past it, closed → detach → resync, as F18 today.
- **`drain` not firing at 0 / stale-high records** → conservative (closes
  early, never late); the sweep re-reads within 250 ms. Test pins that a
  drained leg's bytes return to the totals.
- **Leg closes between `send` and `observe`** → `close` released it; a late
  `observe` on a released key must not resurrect it: `observe` on a socket with
  `data.done` is skipped (server), and `release` is idempotent (module).
- **Overrun while closing** (`closeBoth` → `close` handlers run later) → the
  closed legs' bytes stay counted until `close(ws)` fires; a second overrun in
  that gap picks the largest NOT-already-closing leg (module tracks a closing
  set; a leg is never chosen twice).
- **Global overrun with a legit stream largest** → it is closed and resyncs;
  memory stays bounded (the property), availability degrades only under load.
- **Gauge release with no entry** (should be impossible now) → still a no-op,
  never below zero; a test asserts the map returns to empty after full churn.
- **Rate-window eviction** → a key gets a fresh minute only when > 4096 keys
  churn: unchanged and documented as fairness (true now: no gauges inside).
- **Version skew** → none: no wire field, frame or close code added.

### Tests

Red on `main` first (assertion on the property, not an import/type error —
`bun test` does not typecheck, so injected new limit keys are simply ignored on
`main`), then green; confirm non-vacuity by mutation (§9).

- `relay-core.test.ts` (from `core.test.ts` F1/F1b, inverted):
  - one key at `concurrentPerIp`, then > `maxTrackedIps` other keys churn → that
    key is admitted **0** more (red on main: 16).
  - same for `pendingPerIp` with `maxTrackedIps: 4` (red on main: 128).
  - release is exact after churn: close the key's sockets → exactly the limit
    is admitted again, then refused; `trackedGaugeCount` returns to 0 after all
    close.
  - rewrite `:428-441` to pin the true contract (rates bounded; gauges kept).
  - mutation: re-add eviction to `gauges` → the first two fail.
- `buffer-budget.test.ts` (pure): leg cap, client share (two legs of one key),
  global overrun closes the LARGEST leg not the crossing one (D5), stale value
  replaced by a later `observe`, `release` idempotent, sums return to 0.
- `server-backpressure.test.ts` (in-process `startRelay`, raw `node:net`
  accept leg that stops reading, from `backpressure.test.ts`; `trustProxy` +
  `X-Forwarded-For` for distinct keys; polls with a throwing timeout, no fixed
  sleep sync, §9):
  - default limits: one stuck stream fed past 8 MiB → its phone leg is closed
    `4429` (red on main: no close within the deadline).
  - injected small limits (leg 256 KiB, client 512 KiB, global 1 MiB): one key
    with 3 stuck streams → a close once its share is crossed; 6 keys × 1 stuck
    stream → closes keep `budget` total ≤ global, and a concurrently spliced
    stream whose reader keeps up completes its transfer intact (red on main:
    no closes).
- **Throughput gate (Execution, not in the suite):** a local bulk transfer of
  64 MiB through `startRelay`, reader keeping up, before vs after: after ≥ 90 %
  of before MB/s. Plus step-0 replay-size measurement for D2. Both outputs
  pasted into Execution.
- Full `bun run check` green against the §6 baseline.

### Notes/debt

- 1 MiB per leg (the owner's number) becomes safe only with end-to-end flow
  control on daemon→phone RPC (`docs/eval/rpc-flow-control.md`), or a runtime
  with read-pausing on server WebSockets.
- IPv6 /56 aggregate gauge limits: separate policy question (D6).
- Pre-accept buffers (≤ 64 KiB per phone, app memory) are not in the budget;
  already bounded per socket.

## Execution

*— claude-opus-5-5, 2026-12-01*

As-built, in the order it was done. Every scratch script lives in the gitignored
`.tentacle/tmp/relay-resource-bounds/`; output pasted verbatim below.

**Step 0a — load-bearing assumption (D1), re-measured on this checkout.**
`probe-api.ts`:

```
HAS_PAUSE: false HAS_RESUME: false HAS_GETBUFFERED: true
```

No read-pausing on Bun 1.4.3's `ServerWebSocket` ⇒ accounted budgets + clean
close, as approved.

**Step 0b — D2 gate (per-leg cap 8 MiB).** `replay-size.ts` over the real
session logs on this machine (126 logs, 23 540 entries), projecting a full 4 MiB
`DEFAULT_RING_BYTES` replay onto the wire:

```
entries=23540 mean=1161.4B p10=192 p50=424 p90=2917
log-entry proxy: unit=1161.3832625318607B updates=3611 wire=4.24 MiB ratio=1.060
p10 (worst case): unit=192B updates=21845 wire=5.46 MiB ratio=1.365
p50: unit=424B updates=9892 wire=4.66 MiB ratio=1.165
```

Worst case 5.46 MiB ≤ the 6 MiB gate; the 8 MiB cap keeps 8/5.46 = **1.47×**
headroom (≥ the required 1.33×). Gate PASSES — no STOP.

**Step 0c — throughput gate (≥ 90 % of before).** `throughput.ts`, 64 MiB
through `startRelay` with the reader keeping up, early-exit off:
BEFORE (main's `server.ts`) **1480.6 MiB/s**; AFTER **1642.8 MiB/s**, re-measured
after the final formatting pass **1680.4 MiB/s** ⇒ 1.11–1.13× the baseline.
Gate PASSES.

**1. Protocol.** `packages/protocol/src/relay.ts`: `RELAY_CONTROL_LIMITS.backpressureBytes`
dropped (with its comment) — the relay now owns one source of truth for its
buffered-byte limits. Its pin at `packages/protocol/test/relay.test.ts:382`
removed. No wire field, frame, method or close code changed, so `protocol.json`
is untouched, `PROTOCOL_VERSION` is unchanged and **no `protocol.d/` note** is
needed (the removed symbol is a source constant, never serialised).

**2. `apps/relay/src/relay-core.ts`.** `RELAY_LIMITS` gains `legBufferBytes`
(8 MiB), `clientBufferBytes` (16 MiB), `globalBufferBytes` (128 MiB) with the
D2/D3 rationale (`:85-89`). `IpState` split: `RateState` (`rates` Map,
oldest-first eviction at `maxTrackedIps`, a true fairness reset) and
`GaugeState` (`gauges` Map, created on first charge, **never evicted**, deleted
when `open + registered + pending === 0`). `ipState` → `rateState` (`:1079`) +
`gaugeState` (`:1103`) + `dropIfEmpty` / `releaseGauge`; read-only
`trackedGaugeCount` (`:444`) for tests. The `:37-44` and eviction comments now
state what is true.

**3. `apps/relay/src/buffer-budget.ts` (new, pure, no Bun).** `BufferBudget`
(`:44`) as designed: `observe(leg, client, bytes)` is an absolute re-read
(previous value replaced; deltas into the per-client and global sums; a client
sum is deleted at 0), checks **leg > client > global**, a leg is chosen for
closing at most once via the `closing` set (`:50`), and a global overrun closes
the LARGEST leg not already closing, ties → the crossing leg (`:149-160`).
`release` is idempotent, plus `totalBytes` and `legsWithBytes()`.

**4. `apps/relay/src/server.ts`.** Budget built in `startRelay` from
`limits: RelayLimits = { ...RELAY_LIMITS, ...options.limits }` (`:306-308`).
`chargeBuffer(socket)` (`:378`) observes after every `send` in `relayFrame`
(`:369`), from a new `drain` handler (`:497`) and from `sweep` for each
`budget.legsWithBytes()` re-read (`:824-827`); a refusal logs
`buffer-close <scope> <prefix>` (`:389`) and closes both legs with
`RELAY_CLOSE_REFUSED`; `close(ws)` calls `budget.release(key)` first (`:573`);
`sample()` reports `bufferedBytes: budget.totalBytes` (`:401`).
`RELAY_LIMIT_FLAGS` gains `max-buffer-mib` → `globalBufferBytes`
(`:901`, `:935-938`). Header comments (`:26`, `:162`) and the `RelaySocket`
interface (`getBufferedAmount`, `:245`) updated.

**5. `relay-counters.ts` / `main.ts`.** New `refusedBuffer` counter
(`relay-counters.ts:23`) mapped from `buffer-close` (`:53-54`) — additive in
`/__status`. `--max-buffer-mib <n>` usage text (`main.ts:82-83`), `LIMIT_ENV`
`TENTACLE_RELAY_MAX_BUFFER_MIB` (`:118`) and the env list line (`:100`).

**6. Tests.** Details and mutation results below.

**7. Docs.** `apps/relay/deploy/relay.service:101-105` comment rewritten
(buffered bytes bounded per stream/client/total; the per-IP limits bound
sockets/ids; `MemoryMax` is the last resort — the pinned `Service/MemoryMax`
value is untouched, `deploy.test.ts` green). `docs/feat/mobile-relay.md`: the
splice bullet (~`:250`), F18 (`:376`) and the `relaySocketOptions` /
`limitsFromFlags` paragraph (`:1005-1006`) now describe the budget and the six
deploy flags. `docs/fix/relay-hardening.md:373` row → "**Fixed by
`fix/relay-resource-bounds`**". Neutral wording throughout.

**8.** `changelog.d/relay-resource-bounds.fixed.md` — the one approved bullet.
`CHANGELOG.md` untouched.

### Drift from Implementation (and why)

1. **`backpressureLimit` is a 1.25× backstop, not the per-leg cap.**
   Implementation said `backpressureLimit: limits.legBufferBytes`. As built,
   `server.ts:201-202` `nativeBackpressureLimit(legBufferBytes) = floor(leg * 5 / 4)`
   and `relaySocketOptions` takes `Pick<RelayServerOptions, "idleTimeoutSec" | "limits">`
   (`:170`, `:181`). Reason: Bun's own limit and the budget would otherwise
   trip at the *same* number, so which of the two closes — and with which code —
   would be a race. Keeping Bun's native close ABOVE the budget makes the
   budget's `4429` the bound that fires, with Bun's as a backstop if accounting
   ever misses. Same property, one deterministic actor.
2. **Server-level red-before-green was shown by mutation, not by a run on
   `main`.** The new `server-backpressure.test.ts` drives budgets through the
   limit injection the branch adds; on `main` there is no budget to observe, so
   a literal "new test on old code" is a missing-symbol situation, not an
   assertion. Restoring main's behaviour instead — `chargeBuffer` returning
   immediately after `send` — is the faithful red: **all 3 tests fail** (the
   default-limits one on the close code, the other two on `timed out waiting
   for a client-share close` / `... a global-budget close`), then green again
   after revert. The core and budget tests WERE also shown red on the branch's
   own pre-fix state (see mutations).
3. **One extra test fix, found by this pass:** the usage-text assertion added
   with the new flag (`main.test.ts:532`) expected the full
   `TENTACLE_RELAY_MAX_BUFFER_MIB`, but the help text abbreviates env names
   after the first (`_MAX_BUFFER_MIB`, the existing style). RED on the first
   full-directory run, changed to the abbreviated form on the model of the
   neighbouring assertions; the env *parsing* is separately pinned by the
   `parseRelayArgs` cases at `:406-411`.

No other deviation: no protocol bump, no wire field, no new timer, no app-level
queue, `RELAY_CLOSE_REFUSED`/`4429` reused.

### Test evidence

Commands (narrow, per §4):

```
bun test apps/relay/test/relay-core.test.ts          # new gauge-exactness tests
bun test apps/relay/test/buffer-budget.test.ts       # new pure module
bun test apps/relay/test/server-backpressure.test.ts # new, real sockets
bun test apps/relay/test                            # whole relay dir
bun test packages/protocol/test/relay.test.ts
bunx biome check <the 13 changed files>
```

Results: `apps/relay/test` **302 pass / 0 fail** (14 files, 1333 expect, 16.1 s);
`packages/protocol/test/relay.test.ts` **48 pass**;
`buffer-budget.test.ts` **11 pass**; `server-backpressure.test.ts` **3 pass** in
0.33 s; `deploy.test.ts` **35 pass**; biome on the changed files **clean**.

- **`relay-core.test.ts`** — 3 new tests, all RED first (concurrent gauge extra
  `+14`, pending admitted where it must be refused, registration admitted), now
  green: a key at `concurrentPerIp` gains **0** extra slots after
  `maxTrackedIps` churn; same for `pendingPerIp`; after all its sockets close
  exactly the limit is admitted again and then refused, and
  `trackedGaugeCount` returns to 0. Mutation M: re-add gauge eviction → 3 fail.
- **`buffer-budget.test.ts`** — leg cap, client share across two legs, global
  overrun closes the largest (D5), stale value replaced, `release` idempotent,
  sums return to 0. Mutations (all reverted): M1 `observe` adds instead of
  replaces → 3 fail; M2 close the crossing leg instead of the largest → 4 fail;
  M3 keep the client sum on release → 2 fail; M4 drop the `closing` set → 2 fail.
- **`server-backpressure.test.ts`** — in-process `startRelay`, raw
  `node:net` accept leg that handshakes then pauses reading, `trustProxy` +
  `X-Forwarded-For` for distinct keys, polled with throwing timeouts (no fixed
  sleep). Covers: default limits → the stuck leg is closed `4429`; injected
  leg 256 KiB / client 512 KiB → a client-share close; 6 keys × 1 stuck stream
  with a 1 MiB global → global-budget closes keep the reported total within it
  while a concurrently spliced healthy stream completes intact. Mutation =
  main's behaviour (drift 2) → all 3 RED.
- **`server.test.ts` / `server-status.test.ts`** — `relaySocketOptions`
  (backstop = 1.25× the leg cap) and `limitsFromFlags`
  (`--max-buffer-mib` → `globalBufferBytes`) cases; `bufferedBytes: 0` added to
  the two `/__status` snapshots.

Not run here (the orchestrator runs the gate): full `bun run check`.

## Review

*— claude-opus-5-5, 2026-12-01* (fresh context; same model family as the
planner, so shared blind spots are possible)

**Verdict: REQUEST-CHANGES** — part (B), the exact gauges, holds. Part (A) bounds
the relay's *accounted* bytes, but not the memory it actually holds.

**Findings**

1. **HIGH — a budget close frees the accounting at once, but Bun keeps the leg's
   buffer for up to the idle timeout.** `chargeBuffer` → `closeBoth` →
   `closeSocket` → `ws.close(code)` (`apps/relay/src/server.ts:344`, `:390`). Bun
   runs the `close` handler synchronously, so `budget.release` (`:571`) and the
   core's `open` gauge release run at once. A graceful close, though, keeps the
   whole queued buffer until the stuck peer reads or the idle timeout fires
   (60 s, `server.ts:64`). Probe (`.tentacle/tmp/relay-resource-bounds/review-close-mem.ts`,
   Bun 1.4.3, 10 non-reading legs × 8 MiB, idle 120 s):
   - With `close(4429)`: the close handlers ran synchronously and
     `getBufferedAmount` read 0. RSS stayed at 74–77 MiB for 12 s. When the
     readers resumed, each one received **8.00 MiB**: the buffer was still held.
   - With idle 8 s: RSS was freed only by t = 40 s.
   - With `ws.terminate()`: RSS went from 74 to 18 MiB within 100 ms, and each
     reader got only its kernel share (1.7–2.9 MiB).

   Scenario: one attacker controls both legs (its own daemon id plus phone
   dials). It runs 30 dials per minute per /64 (`dialsPerMinutePerIp`), and on
   each one the accept leg stops reading. Each leg is closed by the budget and
   drops out of `bufferedBytes`, yet pins about 8 MiB for about 60 s. That is
   about 240 MiB per /64, so two /64s reach `MemoryMax=512M`, the exact failure
   in Context (A). `server-backpressure.test.ts` asserts the *accounted* total,
   which is a weaker correlate than real memory (§2/§9).
   **Fix direction:** `terminate()` the leg the budget picked; the stuck reader
   never sees a close code anyway. Close its peer gracefully with `4429`. Then
   add a test that proves the memory is gone, e.g. the stuck reader resumes and
   gets ≪ the leg cap, or RSS returns to near baseline.

**Gate:** `bun test apps/relay/test packages/protocol/test/relay.test.ts` →
350 pass / 0 fail (15 files); `bun run lint` clean (3039 files);
`bun run typecheck` clean. I did not run the full `bun run check`. The mobile
e2e gate is not applicable: no mobile or app code is touched.

**Mutation (non-vacuity):** these were reverted and the tree is byte-clean
(`git status` empty).
- M1: `chargeBuffer` always returns early. All 3 `server-backpressure` tests
  fail.
- M2: re-adding `maxTrackedIps` eviction to `gauges` makes all 3 new
  `relay-core` gauge tests fail.

**Premises:** these were checked and are TRUE: no pause/resume on
`ServerWebSocket`; every close funnels through `close(ws)`; the limits seam.
FALSE (in spirit), see F1: "the closed legs' bytes stay counted until
`close(ws)` fires". `close(ws)` fires synchronously, while the memory outlives
it.

**Attacks tried**
- Close then re-dial, with memory measured outside the budget: found F1.
- A gauge entry leaking on the refuse paths or on re-register: none
  (`dropIfEmpty` runs on each refusal).
- A late `observe` resurrecting a closed leg: guarded by `data.done`.
- Control sockets entering the budget via `drain`: they are observed at about
  0 only, and Bun's 1.25× backstop still applies. Not a finding.
- A global overrun picking a closing leg: excluded by the `closing` set.

**Executor:** honest and thorough. The drift is documented and the mutations
are real. It missed that Bun's `close()` keeps the buffer after the handler has
run.

### Round 2

*— claude-opus-5-5, 2026-12-01* (fresh context, same model family)

**Verdict: REQUEST-CHANGES.** The round-1 fix is real for the leg the budget
picks, but the gate is red and the same attack still works through the other
leg.

1. **HIGH — `bun run typecheck` fails.** The new test helper has a type error:
   `apps/relay/test/server-backpressure.test.ts:291` reports
   `TS2322: Type 'Buffer' is not assignable to type 'Uint8Array<ArrayBufferLike>'`
   (it comes from `let tail = Buffer.alloc(0)` and the later `Buffer.concat`).
   `bun run check` short-circuits on it. Executor ran only Biome and `bun test`,
   which does not typecheck.
2. **HIGH — the PEER leg is still closed gracefully and can pin the same
   bytes.** `dropStream` (`apps/relay/src/server.ts:394`) runs
   `closeSocket(peer, code)` with a graceful `close()`. The close handler
   releases the peer's budget entry synchronously, while Bun keeps its queue
   until the peer reads or the 60 s idle timeout fires (round-1 probe). The
   round-1 scenario already assumes the attacker owns both ends, so it can make
   both legs stop reading:
   - its daemon fills the phone leg to just under the per-leg cap (≈ 8 MiB,
     under the 16 MiB client share);
   - then its phone pushes the accept leg over the cap.
   The relay terminates the accept leg and closes the phone leg gracefully. The
   phone leg's ≈ 8 MiB drops out of `bufferedBytes` but stays in RSS. That is
   ≈ 8 MiB per stream, as in round 1: ≈ 240 MiB per /64 per minute.
   *Fix direction:* terminate the peer too when its `getBufferedAmount()` is
   above a small threshold. A live reader holds about 0 bytes, so it still gets
   the flushed `4429`. Then add a test with both legs stuck.

**Holds:**
- The budget-picked leg is terminated. Mutation `closeSocket(key, code, true)`
  → `false` makes the new test fail
  (`expect(after.closeFrame).toBeUndefined()`). Reverted, and `git status` is
  clean.
- `terminate()` runs the `close` handler, so the accounting and the gauges are
  released. My round-1 probe saw 10/10 handlers fire and RSS drop from 74 to
  18 MiB.

**Gate:**
- `bun test apps/relay/test packages/protocol/test/relay.test.ts` → 351 pass /
  0 fail.
- `bun run lint` is clean.
- `bun run typecheck` FAILS (finding 1).

Finding 2 is reasoned from the Bun behaviour measured in round 1. No
relay-level run with both legs stuck was done.

### Round 3

*— claude-opus-5-5, 2026-12-01* (fresh context, same model family)

**Verdict: PASS (APPROVE-WITH-NITS).**

**Round-2 findings:**
- **R2-1 (typecheck): fixed.** `bun run typecheck` is clean.
- **R2-2 (graceful peer pins its queue): fixed.** `dropStream`
  (`apps/relay/src/server.ts:396-400`) now terminates the peer too when it holds
  more than `PEER_FLUSH_MAX_BYTES` (256 KiB). The new doubly-stuck test is
  non-vacuous: the mutation that forces the peer's close to stay graceful
  (`&& false`) fails it with `expect(after.closeFrame).toBeUndefined()`.
  Reverted, and `git status` is clean.
- **What is still pinned:** at most 256 KiB per stream for up to the idle
  timeout. That is about 30 × 256 KiB ≈ 7.5 MiB per /64 per minute, bounded and
  far below `MemoryMax`. Accepted.

**Gate:**
- `bun test apps/relay/test packages/protocol/test/relay.test.ts` → 352 pass /
  0 fail.
- `bun test --rerun-each 3 apps/relay/test/server-backpressure.test.ts` →
  15 / 15 pass (no flakes).
- `bun run lint` is clean (3039 files), and `bun run typecheck` is clean.

**Nit:** `PEER_FLUSH_MAX_BYTES` was inserted under the JSDoc
`/** The phone route's frozen shape … */` (`server.ts:132-134`). That comment now
documents the constant, not `PHONE_PREFIX`. Move the constant above it.

## Appendix — history

### Fix round 1 (Execution)

*— claude-code (the harness does not expose my model id), 2026-12-01*

Addresses Review finding **F1 (HIGH)**: a budget close released the accounting
at once but Bun kept the leg's buffer (a graceful `close()` flushes it first),
so a stuck leg pinned the cap's worth of RSS for up to `idleTimeout`.

**As-built** (`apps/relay/src/server.ts`):
- `RelaySocket` gains `terminate()` (`:249`) — the abrupt drop, documented as
  "no close handshake".
- `closeSocket(key, code, hard = false)` (`:346`) terminates instead of closing
  when `hard`.
- New `dropStream(key, code)` (`:386`): deletes both `peers` entries, then
  **terminates** the leg the budget picked and closes its live peer gracefully
  `4429`. `chargeBuffer` calls it (`:429`) instead of `closeBoth`.
- `apps/relay/test/server-backpressure.test.ts` — helper `drainClosedLeg` (reads
  a closed leg to its END, counts bytes, parses the WS close frame) and the new
  test "a budget close CUTS the stuck leg: its queued buffer is dropped, not
  flushed". Asserts (a) **no** WS close frame reaches the cut leg, (b) the bytes
  it receives after the close are `< RELAY_LIMITS.legBufferBytes` (the cap-sized
  queue was dropped, not flushed), (c) the live phone leg still gets `4429`.

**Evidence** — probe `.tentacle/tmp/relay-resource-bounds/fix1-probe.ts` (real
relay, one paused raw accept leg, 64 KiB frames from a phone leg):

| server | pushed | received after the close | close frame at the cut leg | phone leg |
|---|---|---|---|---|
| before (`closeBoth`) | 8.81 MiB | **8.81 MiB** | `[17, 77]` = `4429` | `4429` |
| after (`dropStream`) | 8.81 MiB | **0.77 MiB** | none | `4429` |

The 0.77 MiB is the kernel share Bun had already handed the socket before the
reader paused; the ~8 MiB app queue is gone, and RSS fell 61.3 → 51.2 MiB.

**Red before green** (`bun test apps/relay/test/server-backpressure.test.ts -t "CUTS"`):
- RED, `chargeBuffer` put back to `closeBoth`: `expect(after.closeFrame)
  .toBeUndefined()` → `Received: [ 17, 77 ]` — 1 fail.
- GREEN, with `dropStream`: whole file **4 pass / 0 fail**.

**Mutations (reverted; the reverted lines re-checked with `git diff`):**
- M1 `dropStream` → `closeBoth` (the pre-fix behaviour): the new test fails on
  the close frame (above).
- M2 `closeSocket(peer, code, true)` (terminate the live leg too): the new test
  fails — `Expected: 4429, Received: 1006`.

**Drift from Implementation:** D1 said "accounted budgets + a clean close". The
close is now asymmetric: the leg that stopped reading is terminated, its peer
closed cleanly. `buffer-budget.ts` is unchanged (pure accounting) and its
`closing`-set rationale still holds. No client interprets `4429` (`rg` over
`packages/`, `apps/mobile`: none), so the cut leg losing its close code costs
nothing — it was the leg not reading it.

**Tests run here** (narrow): `bun test apps/relay/test packages/protocol/test/relay.test.ts`
→ 351 pass / 0 fail (15 files, 16.3 s); `bunx biome check` on the two changed
files → clean. The mobile e2e gate does not apply: no mobile or app code is
touched. The full `bun run check` is the orchestrator's.

### Fix round 2 (Execution)

*— claude-sonnet-5-5, 2026-12-01*

Addresses Review round 2: **F1 (HIGH)** typecheck, **F2 (HIGH)** the peer leg closed gracefully.

- **F1** — `apps/relay/test/server-backpressure.test.ts` (`drainClosedLeg`): `tail` is typed `Buffer`, the concat is cast through `unknown`, the subarray cast `as Buffer`. `bunx tsc -p apps/relay` → 0 errors, `tsc --noEmit` → 0 errors.
- **F2** — `apps/relay/src/server.ts` `dropStream`: the peer is cut (`terminate`) when its `getBufferedAmount()` is above `PEER_FLUSH_MAX_BYTES` (256 KiB); a live reader (≈0 queued) still gets the flushed `4429`. Test "a doubly stuck stream is cut on BOTH legs" (raw stuck phone + raw stuck accept, 1 MiB cap, both pushed alternately): neither leg gets a close frame, and each receives `< cap` bytes. New helpers `stuckPhone`/`stuckLeg`/`maskedFrame`; `drainClosedLeg` returns at once for a socket already reset and ends on a close frame (a graceful close waits for a reply that never comes).
- **RED** (`PEER_FLUSH_MAX_BYTES = Infinity`, the pre-fix behaviour): `expect(after.closeFrame).toBeUndefined()` → `Received: [ 17, 77 ]` (the peer was closed `4429` gracefully, with its queue). **GREEN** with 256 KiB: `server-backpressure` 5 pass / 0 fail; `bun test apps/relay/test` 304 pass / 0 fail.
- **Mutation:** the RED run above is the mutation (threshold off → test fails); reverted. The round-1 test still fails if `dropStream` → `closeBoth`.
- Unverified: RSS with both legs stuck was not measured (the test proves no flush, which was the measured cause in round 1).
