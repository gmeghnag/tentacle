# feat/mobile-sensors-daemon-store — `serve`'s in-memory SensorStore and the `sensor/*` handlers (slice S2)

> **Status:** implementation (APPROVED — orchestrator, owner-delegated details; see *Orchestrator decisions*)
> **Branch:** `feat/mobile-sensors-daemon-store`
> **Size:** M · **Blast:** load-bearing (a new device-principal surface on the RPC peer, AGENTS §7 "don't serialize the peer" and "a pod is not trusted"; health data in daemon memory) · **Suited:** strong model executes; **mandatory fresh-context Review** red-teaming the device gate, the pod boundary and the no-await rule.
> **Changelog:** none. Nothing user-visible ships in S2: no phone sends `sensor/push` before S5 and no tool reads the store before S3. The umbrella's `changelog.d/mobile-sensors.added.md` is written by S6.

## Context

*— claude-opus-5-5, 2026-12-07*

Slice **S2** of the APPROVED umbrella `docs/feat/mobile-sensors.md` (owner 2026-12-07): «Daemon store + methods. `sensor-store.ts` (rings, dedup by seq, high-water, limits), the device-principal handlers in `connection.ts`, the per-call limits» (umbrella §8, row S2). S1 (`docs/feat/mobile-sensors-protocol.md`, merged `091f4412`) shipped the wire (`packages/protocol/src/sensor.ts`), the pure core (`packages/core/src/sensors/`) and a daemon **stub** that answers `MethodNotFound` to both methods (`packages/daemon/src/connection.ts:874-884`). S2 replaces the stub with the real handlers and the store they write. S3 (tools) reads the store; S5 (phone outbox) is its producer.

TODO.md has no separate row for S2: it is tracked under the umbrella row `feat/mobile-sensors` (`TODO.md:88`, "S1→S2→S3 queued").

**Binding owner answers** (umbrella «Owner answers», 2026-12-07) that touch this slice:

- **Q3 — the daemon window is memory-only** (HR/RR 12 h, ACC 30 min raw, the last 5 ECG). Nothing in S2 writes to disk. A restart loses the window and `sensor/state` says so (`acks: []`).
- **Pods never see sensor data** (umbrella §6 "Never to a pod", F10; AGENTS §7 "a pod is not trusted"): only `serve` gets a store.
- Not this slice: the privacy warning (only `anthropic`/`openai` providers by default — S6), the `sensors` group off by default (S3), HR zones (S3).

**Repro (capability missing), 2026-12-07,** on this branch before any edit (= `main` at `091f4412`):

```
$ bun test packages/daemon/test/sensor-stub.test.ts
 2 pass
 0 fail
```

Those two tests pin today's behaviour: `sensor/push` and `sensor/state` from a `device` principal answer `-32601 MethodNotFound` ("sensor data is not served by this build"). No daemon can accept sensor data.

## Implementation

*— claude-opus-5-5, 2026-12-07*

**Status: APPROVED** (orchestrator, owner-delegated details). No choice below weakens an AGENTS §7 trust rule. The device gate stays daemon-side, the store exists only on `serve`, and decision D6 *tightens* privacy (a revoked phone's data is dropped).

### Load-bearing assumption

**A `sensor/push` is handled synchronously, with no `await` between the peer's dispatch and the end of the store update. It is therefore (a) atomic with respect to every other handler, so one call's batches are applied all-or-nothing in memory (umbrella F4), and (b) never queued behind a running `session/prompt` (AGENTS §7 "don't serialize the RPC peer").**

Proof:

- The peer dispatches every inbound request without awaiting the previous one: `void this.handleRequest(msg.id, msg.method, msg.params)` (`packages/transport/src/peer.ts:383`). Params are parsed (strip schema) before the handler runs (`peer.ts:398-402`).
- In `Connection`, the only awaits before the method `switch` are `initialize` and `device/pair` (`connection.ts:478-486`). The pairing gate is synchronous (`:491-496`), and the device cases inside the `switch` return synchronous host calls (`:811-873`; e.g. `registerPush` is a plain synchronous method, `session-host.ts:953-980`).
- JS runs one handler to completion between awaits. A handler with no `await` cannot interleave with another, which gives (a). Nothing it does waits on a turn, which gives (b).

The executor proves (b) with a test (Tests, T7), using the `clear-connection.test.ts:14-40` pattern: a gated model provider holds a prompt open, and `sensor/push` must settle meanwhile. The mutation is "add `await gate.promise` before the store call → T7 times out".

### Preconditions

- **P1. The device principal comes only from the authenticated device route on `serve`.** `principal = { kind: "device", id: verdict.id }` is set only in `packages/daemon/src/device-accept.ts:258`. A `Connection` defaults to `{ kind: "token" }` (`connection.ts:330`). A pairing connection can call only `device/pair` (`connection.ts:491-496`).
- **P2. Device methods check the principal in the connection, per method,** and refuse with `DomainErrorCode.Unauthorized` (`-32001`, `packages/protocol/src/jsonrpc.ts:30`). Pattern: `connection.ts:811-822`.
- **P3. "No such capability on this daemon" is `MethodNotFound` from the host**, when the host was built without the option. Pattern: `registerPush` throws `JsonRpcErrorCode.MethodNotFound` when `opts.push` is absent (`session-host.ts:953-957`). `push`/`liveActivity` are `serve`-only options (`session-host.ts:397-412`), passed only by `reloadedHost` (`packages/cli/src/serve.ts:902-915`, construction `:956`, spreads `:1070-1090`).
- **P4. The other `SessionHost` builders never pass `serve`-only options.** These are the pod daemon (`podSessionHost`, `serve.ts:1657`, construction `:1684`), the worker (`packages/cli/src/worker.ts:196`), oneshot (`packages/cli/src/oneshot-session.ts:74`) and the pairing responder (`packages/daemon/src/pairing-responder.ts:82`). Leaving `sensors` out of them gives the pod boundary for free, on top of P1.
- **P5. The wire is S1's, frozen:** `SensorPushParams {sentAt, sources ≤ 8, batches ≤ 256}`, `SensorPushResult {acks, rejected}`, `SensorStateResult {acks}`, `SENSOR_PUSH_MAX_BYTES = 512 KiB` ("S2 enforces it"), `SENSOR_BATCH_MAX_VALUES = 12 288` (`packages/protocol/src/sensor.ts:26-34, 109-134`). S2 changes **no** protocol file, so it needs no `protocol.d/` note.
- **P6. The S1 contracts S2 must honour** (`docs/feat/mobile-sensors-protocol.md` decisions O5, O6):
  - O5: a structurally valid but semantically invalid batch is **acked AND listed in `rejected[]`**, so the outbox drains and the drop is visible.
  - O6: an ack and a state entry both mean "the high-water seq this daemon holds for `(sensor, channel)` of THIS device".
  - The phone side applies acks idempotently by high-water (`packages/core/src/sensors/outbox.ts:216-228`).
  - The phone's byte budget is the sum of `wireBytes(batch)` over the call's batches (`outbox.ts:71-73, 287-300`). The daemon must measure the same quantity.
- **P7. The core gives the daemon its rules:**
  - `validateBatch` → `{ok:true, dropped}` | `{ok:false, reason}`. Out-of-range values are counted, never fixed. Unknown channels are kept, never bounded (`packages/core/src/sensors/sample.ts:44-84`).
  - `sampleTimes` (`sample.ts:90-98`).
  - The clock estimator `observe`/`offsetMs`/`skewMs` (`packages/core/src/sensors/clock.ts:35-62`).
  - S2 reuses all of these, with no copy (AGENTS §7 "logic in pure modules").
- **P8. A revoke is noticed by `DeviceAuthority`'s poll** (`packages/daemon/src/device-authority.ts:482-521`). It diffs the identity (`:486, :493`), honours `broken` (`:134`, the `continue` at `:503`), and closes the revoked device's live sockets. Today it has no callback. `serve` builds it in `deviceAuthority()` (`serve.ts:867-899`), called at `serve.ts:682`, before the host (`:789` → `reloadedHost`).

### Design

#### 1. `packages/daemon/src/sensor-store.ts` (new) — one per `serve` daemon

The store is a plain class with no I/O and no timers. Every method is synchronous, and `now` is a parameter. It is daemon-wide and keyed `device → sensor → channel` (umbrella §4 `SourceRef`). It is not session data, so no log, sidecar or `history_replaced` ever carries it (AGENTS §7 persistence, unchanged).

```ts
export class SensorStore {
  constructor(limits?: Partial<SensorStoreLimits>);
  push(deviceId: string, params: SensorPushParams, recvAt: number): SensorPushResult;
  state(deviceId: string): SensorStateResult;   // acks for every key held for this device
  forgetDevice(deviceId: string): void;         // D6
  // Read side for S3 (kept minimal; S3 may extend it):
  sources(): readonly SourceView[];             // per (device, sensor): info, clock skew, per-channel hw / counts / last sample / dropped / rejected
  batches(deviceId: string, sensor: string, channel: string): readonly StoredBatch[]; // oldest first
}
```

`push(deviceId, params, recvAt)` runs these steps, in order, with no `await`:

1. **Byte budget.** Compute `Σ wireBytes(batch)` (core `outbox.ts:71`). Over `SENSOR_PUSH_MAX_BYTES` → throw `RpcError(InvalidParams, "sensor/push over 524288 bytes")` **before any mutation** (D3). The phone's `nextPush` never produces this, so it signals a bug or abuse, and the call has no partial effect.
2. **Clock.** `observe(clock[device], {sentAt, recvAt})`. This runs for an empty push too (umbrella: an empty push is a keep-alive).
3. **Sources.** Upsert each `SensorInfo` under `(device, info.sensor)`; the last one wins. A source past the per-device sensor cap is not stored. Its batches are then rejected visibly (step 4), so the drop is never silent.
4. **Batches**, in array order. Per batch, key `k = (device, sensor, channel)`:
   - **Dedup.** If `k` is held and `seq ≤ hw[k]`: ignore it (not a reject) and ack it.
   - **Caps.** If `k` is new and the device is at `maxSensorsPerDevice` (new sensor) or `maxKeysPerDevice`: `rejected += {reason: "too many sensors/channels from this phone"}`. The batch is acked (O5) but not stored, so no `hw` is kept for it.
   - **Validation.** `validateBatch(batch)`. On `ok:false`, `rejected += {reason}`, `hw[k] = seq`, and the key's `rejectedCount++` (O5: the outbox drains). On `ok:true`, store the batch as-is (raw values, phone time; D2), `hw[k] = seq`, `droppedValues[k] += dropped`, and remember `gapBefore`.
   - **Trim** the key's ring (§2), then the device budget (§2).
5. **Result.** `acks` gets one entry per distinct key in this call: `seq = max(hw[k] if held, max seq of k in this call)`. `rejected` lists every refusal from step 4.

`state(deviceId)` returns `{acks: [{sensor, channel, seq: hw}]}` for every key held for that device. An unknown device or a fresh daemon gives `[]` (F13).

#### 2. Limits (D1) — in values, never only in time, so a phone cannot grow the store

| Channel | Max age (phone time, from the key's newest sample) | Max values per key | Why |
|---|---|---|---|
| `hr`, `contact`, `battery` | 12 h | 43 200 | 1 Hz × 12 h (Q3) |
| `rr` | 12 h | 172 800 | ≤ 4 beats/s × 12 h (250 bpm) |
| `acc` | 30 min | 270 000 | 50 Hz × 3 axes × 30 min (Q3). At 100–200 Hz the value cap wins, and the covered time is shorter. S3's `sensor_status` reports coverage. |
| `ecg` | none | 39 000 | 5 × 60 s × 130 Hz (Q3). Snapshot grouping is S7's. |
| unknown (`spo2`, …) | 12 h | 43 200 | kept, never rejected for being unknown (S1 F-unknown-channel) |

Per device: `maxSensorsPerDevice = 8` (= `SENSOR_PUSH_MAX_SOURCES`), `maxKeysPerDevice = 32`, and **`maxValuesPerDevice = 1 500 000`**. A normal H10 load is ≈ 0.5 M values: hr 43 k + rr ≈ 100 k + contact 43 k + acc 135–270 k + ecg 39 k. The device cap is ≈ 3 × that. Trimming evicts **whole batches, oldest first** (a batch holds ≤ 12 288 values). The device budget evicts the batch with the smallest device-wide arrival counter (O(keys ≤ 32) per eviction). Every eviction by cap (as opposed to age) sets a per-key `evictedByCap` count, so the read side can say "older data dropped: memory cap" (never silent). The limits are a constructor parameter, so tests use small ones.

The memory bound for a buggy or hostile paired phone is ≈ 1.5 M numbers ≈ 12–24 MB. The number of devices is bounded by the pairing registry.

#### 3. Handlers — `connection.ts` (replaces the stub at `:874-884`)

```ts
case Method.SensorPush: {
  if (this.principal.kind !== "device") throw new RpcError(DomainErrorCode.Unauthorized, "only a paired device may push sensor data");
  return this.host.sensorPush(this.principal.id, params as SensorPushParams) satisfies SensorPushResult;
}
case Method.SensorState: { /* same gate */ return this.host.sensorState(this.principal.id) satisfies SensorStateResult; }
```

The device id comes from the principal and never from a parameter (S1 O6). Both handlers are synchronous (load-bearing assumption).

#### 4. `SessionHost` — `opts.sensors?: SensorStore` (`serve` only)

Add `readonly sensors?: SensorStore` to `SessionHostOptions`, with a doc comment in the style of `push` (`session-host.ts:397-404`). Add two methods beside `registerPush` that mirror it (P3):

- `sensorPush(deviceId, params)`: no store → `MethodNotFound "sensor data is not available on this daemon"`. Otherwise `this.opts.sensors.push(deviceId, params, this.now())` (`now()` at `session-host.ts:1976`).
- `sensorState(deviceId)`: the same `MethodNotFound` rule, then `store.state(deviceId)`.

A pod daemon, the worker, oneshot and the pairing responder pass no `sensors` (P4). A phone that reaches one of them, which P1 already makes impossible, still gets the same `MethodNotFound` a pre-S1 daemon gives (umbrella F11).

#### 5. `serve` wiring — `packages/cli/src/serve.ts`

`startDaemon` builds **one** `new SensorStore()` before `deviceAuthority(config, options)` (`:682`), with no config switch (D5). It passes the store:

- to `reloadedHost` (a new trailing parameter beside `push`/`liveActivity`, `:913-915`), spread into `new SessionHost({...})` like `push` (`:1070-1080`);
- to `deviceAuthority()` as `onDevicesRemoved: (ids) => ids.forEach((id) => store.forgetDevice(id))` (D6).

S3 will hand the same instance to the agent factory. S2 does not touch `wiring.ts`.

#### 6. `DeviceAuthority` — `onDevicesRemoved?: (ids: readonly string[]) => void` (D6)

In `poll()` (`device-authority.ts:482`), capture `previousDevices = this.snapshot.devices` beside `previousIdentity` (`:486`). After the refresh:

- if `reset`, report every id in `previousDevices`;
- else if `!broken`, report `previousDevices ∖ devices`.

Call the callback once with a non-empty list, inside `try/catch`, so a throwing subscriber never stops the socket-closing loop. This runs **independently of live sockets**: a revoked phone that is offline still has its data dropped. A `broken` store reports nothing, matching F14's "deny, not kill".

#### Orchestrator decisions

- **D1 — limits in values per key + a per-device value budget + key caps** (§2). *Recommended and taken* over "time only" (the umbrella says "limits are in samples, not time") and over "per-key caps only": 32 keys × the largest cap would allow ≈ 5 M values per device, and the device budget closes that.
- **D2 — store raw batches as received** (phone time, out-of-range values kept and counted). *Recommended and taken.* Per umbrella §2, out-of-range values are "dropped by the core fold and counted, never fixed", and the folds are S3's (S1 O1). S3 filters with `inBounds`. Copying into typed arrays is deferred until memory shows a need.
- **D3 — an over-budget call is refused whole** (`InvalidParams`, no mutation). *Recommended and taken* over "store the prefix that fits": a partial apply would break F4's all-or-nothing, and an honest phone never sends one (`nextPush`).
- **D4 — no time-based rate limit in S2.** *Recommended and taken.* Memory is bounded by D1. Per-call CPU is bounded by the schema caps and the 512 KiB budget, and validation is O(values). The device is authenticated and revocable. Umbrella F12's "rate limit per device" is replaced by these bounds, recorded here as drift from the umbrella.
- **D5 — no config switch for the store.** *Recommended and taken.* The store only holds what a paired phone chose to send. Exposure to the **model** is gated by S3's `sensors` group (off by default, owner Q6). An empty store costs nothing.
- **D6 — drop a revoked device's data at once** (the authority's `onDevicesRemoved`). *Recommended and taken* over "keep it until restart". With the latter, a revoked phone's heart data would stay readable by the model for up to 12 h, so D6 tightens privacy. On `devices reset`, everything is dropped.
- **D7 — ACC's derived 12 h cadence/movement is NOT in S2.** It needs the cadence fold, which S1 O1 moved to S3. S3 decides whether it folds on read (30 min raw) or keeps a derived ring. This is drift from umbrella §4, recorded.
- **D8 — keep `sensor-stub.test.ts`, retitled** as "a daemon WITHOUT a store answers `MethodNotFound`". Its rig builds a host without `sensors`, so it stays a valid pin of P3/F11. New behaviour goes in new files.

### Files

In dependency order (no protocol or core change):

1. `packages/daemon/src/sensor-store.ts` (new): `SensorStore`, `SensorStoreLimits`, `DEFAULT_SENSOR_LIMITS`, `SourceView`, `StoredBatch`. Imports `validateBatch`, `wireBytes`, `observe`/`skewMs`/`emptyClock` from `@tentacle/core`.
2. `packages/daemon/src/session-host.ts`: the `sensors?` option, `sensorPush`, `sensorState`.
3. `packages/daemon/src/connection.ts`: the two gated cases replace the stub at `:874-884`.
4. `packages/daemon/src/device-authority.ts`: the `onDevicesRemoved?` option and the diff in `poll()`.
5. `packages/daemon/src/index.ts`: export `SensorStore` if `serve.ts` imports daemon symbols from the package root (follow how `SessionHost` is imported there).
6. `packages/cli/src/serve.ts`: construct the store in `startDaemon`, and thread it to `reloadedHost` → `SessionHost` and to `deviceAuthority()`.
7. Tests (below). `packages/daemon/test/sensor-stub.test.ts`: header comment only (D8).
8. This doc (Execution, then Review).

### Failure modes

| # | Failure | Convergence |
|---|---|---|
| F1 | `token` principal (laptop TUI, `connect`, a pod-facing client) calls `sensor/*`. | `Unauthorized` in the connection (P2). Nothing is stored. (T1) |
| F2 | `pairing` principal calls them. | Refused by the existing pairing gate (`connection.ts:491-496`). (T1) |
| F3 | A pod daemon / worker / oneshot gets a `sensor/*` call. | No `sensors` option → `MethodNotFound` (P3/P4), the same answer as a pre-S1 daemon (F11). (T2 + the kept stub test) |
| F4 | Lost ack: socket dies after the apply; the phone resends the same seqs. | `seq ≤ hw` → ignored and acked again. The result is identical, with no duplicate stored. (T3) |
| F5 | A semantically invalid batch (O5 poison), e.g. both `hz` and `dt`. | Acked, `hw` advances, listed in `rejected[]` with the core reason, and `rejectedCount++`. The outbox drains, and the drop is visible to S3. (T4) |
| F6 | Out-of-range values (`hr: 400`). | Batch stored, `droppedValues += n` (D2). Never altered. (T4) |
| F7 | Over-budget call (> 512 KiB of batch wire bytes). | `InvalidParams`, no mutation: clock, sources and hw are all unchanged. (T5) |
| F8 | Flood: many keys, huge rates. | Key caps → rejected, visible. Per-key and per-device value caps evict the oldest whole batches and count it. The store never grows past §2. (T6) |
| F9 | Daemon restart. | Memory only (Q3): `state` → `acks: []`, and the phone resends what it retains (S1 F13). (T3, fresh store) |
| F10 | Phone reinstalled (seq restarts at 0) while the daemon holds `hw = 500`. | The phone's `resync` raises `nextSeq` to `hw + 1` (S1 F-reinstall). The daemon is unchanged: `seq ≤ hw` is deduped. (T3) |
| F11 | Seq gap (phone expired 6–7, then sends 8; a late 6 arrives). | High-water, not a set: 8 is stored, and the late 6 is deduped and acked. The phone marks such gaps with `gapBefore`, which is stored for S3. (T3) |
| F12 | Phone clock jump. | Dedup is by seq, never time (S1 F7). Age trimming uses the key's newest **phone** sample time, so a backward jump cannot evict fresh data early beyond one batch's span. Skew is exposed via `sourceView.skewMs` (core estimator). (T6 covers the age trim) |
| F13 | A concurrent `sensor/push` and a long `session/prompt` on the same connection. | Answered while the prompt runs (load-bearing assumption). (T7) |
| F14 | Two pushes from two phones interleave. | Each handler is synchronous, so applies are serial and keyed by device. No cross-device ack. (T3: acks are per device) |
| F15 | A device is revoked (or `devices reset`), online or offline. | The authority poll reports it, and `forgetDevice` drops its keys, clock and sources. A `broken` registry reports nothing (F14 of device-authority). (T8) |
| F16 | An `onDevicesRemoved` subscriber throws. | Caught. Sockets are still closed. (T8) |
| F17 | Empty push (`batches: []`). | Clock observed, sources upserted, result `{acks: [], rejected: []}`. (T3) |

### Tests

All tests are deterministic and use injected `now` and small limits. Each test file is written first and shown **red** on the current code (the stub answers `MethodNotFound`; `SensorStore` does not exist → a missing-module failure is acceptable only for the pure store file; the connection tests must go red **on their assertion**: the stub's `-32601` instead of a result).

- **`packages/daemon/test/sensor-store.test.ts`** (new, pure; red = module missing, then on assertions):
  - **T3** dedup and acks:
    - a resend of the same seqs is idempotent (same result, same stored count);
    - `seq ≤ hw` is not stored;
    - a seq gap followed by a late lower seq is deduped;
    - `state` lists every held key with its `hw`, and is `[]` on a fresh store and for an unknown device;
    - acks are per device: device B's push never acks device A's keys;
    - an empty push returns empty `acks`/`rejected` and still feeds the clock.
  - **T4** O5 and D2:
    - an invalid batch is acked, listed in `rejected` with `validateBatch`'s reason, and advances `hw`;
    - out-of-range values are stored unchanged and counted in `droppedValues`;
    - an unknown channel (`spo2`) is stored.
  - **T5** budget: a call whose batches sum to `SENSOR_PUSH_MAX_BYTES + 1` wire bytes throws `InvalidParams`, and `state`, `sources()` and the clock are unchanged. Exactly `SENSOR_PUSH_MAX_BYTES` is accepted (boundary).
  - **T6** limits, with small injected caps:
    - per-key value cap evicts whole oldest batches and counts `evictedByCap`;
    - age trim on phone time;
    - device budget evicts the device-wide oldest batch across keys;
    - the sensor-cap and key-cap rejects are visible and keep no `hw`;
    - **property**: after N random pushes, total values ≤ `maxValuesPerDevice`.
    - Mutation check: drop the device-budget loop → the property fails.
- **`packages/daemon/test/sensor-connection.test.ts`** (new; rig from `sensor-stub.test.ts:18-41` plus `sensors: new SensorStore()` on the host):
  - **T1**:
    - a `token` principal → `-32001`;
    - a `pairing` principal → `-32001` (the existing gate);
    - a `device` principal → a valid `SensorPushResult` (parsed with `SensorPushResultSchema`), and `sensor/state` then returns the pushed key's `hw`.
    - Red on today's stub: `-32601`.
    - Mutation: delete the principal check → the `token` case stops failing, so T1 goes red.
  - **T2**: a host **without** `sensors` and a `device` principal → `-32601` (this is also what `sensor-stub.test.ts` keeps, D8).
  - **T7** (the load-bearing property, the `clear-connection.test.ts:14-40` pattern): a gated provider holds `session/prompt` open on a device connection, and `sensor/push` resolves before the gate opens. Mutation: `await` a never-resolving promise in `sensorPush` → the test times out (red).
- **`packages/daemon/test/device-authority.test.ts`** (extend; it already drives `poll` with injectable timers):
  - **T8**:
    - revoking a device (with **no** live socket) calls `onDevicesRemoved([id])` once;
    - `devices reset` reports every previous id;
    - a `broken` registry reports nothing;
    - a throwing callback does not stop sockets from closing.
    - Red: the option does not exist / is never called.
- **`serve` wiring**: if `serve.ts` already has a host-options test seam, assert that `startDaemon`'s host has a store and `podSessionHost`'s has none. Otherwise rely on T2 + P4 and say so in Execution (one line). Do not invent a new harness.

**Gate before done:** `bun run check` (typecheck, lint, then the full parallel suite) against the baseline: all pass except the five opt-in skips, and lint is clean.

## Execution

*— claude-sonnet-5-5, 2026-12-07*

**Load-bearing check re-run:** holds. `peer.ts:383` dispatches with `void this.handleRequest(...)`; in `Connection.onRequest` the only awaits before the `switch` are `initialize`/`device/pair`; the new cases are plain synchronous host calls. Proven again by T7 (below).

**As built, in order**
1. `packages/daemon/src/sensor-store.ts` (new) — `SensorStore` (push/state/forgetDevice/sources/batches/totalValues), `DEFAULT_SENSOR_LIMITS`, views. Per plan §1–§2; reuses core `validateBatch`, `wireBytes`, `observe`/`skewMs`, `sampleTimes`.
2. `session-host.ts` — `opts.sensors?`, `sensorPush`, `sensorState` (no store → `MethodNotFound`).
3. `connection.ts` — the stub replaced by two gated cases (`Unauthorized` unless `principal.kind === "device"`; id from the principal).
4. `device-authority.ts` — `onDevicesRemoved?`, called from `poll()` once with a non-empty list inside try/catch, before the socket loop.
5. `daemon/src/index.ts` exports the store; `cli/src/serve.ts` builds ONE `SensorStore` in `startDaemon` before `deviceAuthority(...)`, passes it to `reloadedHost` (trailing param, spread only when set) and as `onDevicesRemoved`.
6. Tests: `sensor-store.test.ts` (16), `sensor-connection.test.ts` (5: T1×3, T2, T7), `device-authority.test.ts` (+4, T8); `sensor-stub.test.ts` header retitled (D8).

**Drift from Implementation**
- `onDevicesRemoved` reports `previousDevices ∖ (devices ∪ adoptable)`, not `∖ devices`: it mirrors the socket loop's "still listed" rule so a device mid-adoption is not wiped.
- Red-before-green: `SensorStore` and `onDevicesRemoved` did not exist, so the store file was written with its tests (module-missing red is the plan's accepted form for that pure file); the connection tests were run RED on the stub (`Expected: -32001, Received: -32601`, 3 fail / 2 pass) before the handlers were written. T8 red is shown by the mutation below.
- No `serve` host-options seam exists, so the wiring is covered by T2 + P4 (pod/worker/oneshot/responder pass no `sensors`) and `serve-devices.test.ts` still passes (9). One line, no new harness.
- Changelog: none (plan: nothing user-visible until S6). No `protocol.d` note (no protocol file touched).
- Not run by me (owner budget): whole-repo `tsc`, full lint, full suite — the orchestrator's gate. Biome run on every touched file: clean.

**Mutations (results)**
- M1 principal check relaxed on `sensor/push` → T1 "token principal refused" FAILS (4 pass / 1 fail). Restored.
- M2 `await new Promise(() => {})` in `SessionHost.sensorPush` → T7 times out (also T1-device, T2): 3 fail. Restored.
- M3 `trimDevice` call removed → "device budget evicts…" and the property test FAIL (2 fail). Restored.
- M4 `onDevicesRemoved` call replaced by a no-op → T8 "revoke with no socket" and "reset" FAIL (2 fail). Restored.

**Evidence:** `bun test` on sensor-store + sensor-connection + sensor-stub + device-authority → 49 pass / 0 fail; `serve-devices.test.ts` 9 pass.

### Fix round 1

*— claude-sonnet-5-5, 2026-12-07*

**Finding 1 (MEDIUM, D6 misses a revoke) — fixed.** Root cause: `poll()` diffed against the last snapshot, which `authorize`/`knows`/`wantsReachability` also replace. Now `DeviceAuthority.adopt()` (every snapshot replacement, constructor included) moves ids from `held` (listed since their last removal) to `removed`; `poll()` only reports and clears `removed`. A reset moves all; a broken store moves and forgets nothing. The socket-closing loop is unchanged.

**Drift from §6:** the diff is no longer `previousDevices ∖ devices` in `poll()`; adoptable ids are tracked too (a legacy socket can push before the snapshot lists it under `devices`). Also covers: paired and revoked between two ticks; revoked while the registry was unreadable.

**Red first** (old code): the 6 new T8 tests failed on `calls` (26 pass / 6 fail).

**Mutations** (each reverted): no `reset ||` → both reset tests fail (30/2); no `next.broken ||` → "broken reports nothing" and "revoked while broken" fail (30/2); `held` filled only at construction → "paired AND revoked between two ticks" fails (31/1).

**Evidence:** device-authority + sensor-store + sensor-connection + sensor-stub + serve-devices → 64 pass / 0 fail; Biome clean on both touched files. Typecheck and full gate: the orchestrator's script.

**Left as is (not changed):** the socket loop's `reset` is still computed in `poll()`, so a reset another reader sees first closes only sockets whose id left the registry (predates this task). The doc nit is fixed by dropping the stray `## Review` heading over the as-built notes.

## Review

*— claude-opus-5-5, 2026-12-07* (fresh context; the planner's model, not the executor's, which was deepseek)

**Verdict: REQUEST-CHANGES** (one MEDIUM finding)

**Gate:** `bun run test` 25 433 pass / 24 skip / 0 fail (the diff adds no skip); `bun run lint` clean; `bun run typecheck` clean. The touched files: 49 pass.

**Findings**
1. **MEDIUM — D6 misses a revoke when anything refreshes the snapshot before the poll** (`packages/daemon/src/device-authority.ts:496,507-510`). `previousDevices` is the last *snapshot*, and the poll is not the only thing that refreshes it. `authorize` (`:221`), `wantsReachability` (`:285`, polled by the relay link) and `knows` (`:307`, called on every push send in `serve.ts:441,569`) all call `refreshIfChanged()`. Suppose a phone is revoked, and before the next tick another phone connects, the relay checks reachability or a push goes out. The snapshot already lacks the id, so `previousDevices ∖ devices` is empty and `forgetDevice` never runs. The revoked phone's heart data then stays readable until the daemon restarts, which defeats D6. Sockets still close, because that loop diffs `this.live`, not the snapshot. **Repro:** in T8 "a revoke with NO live socket", add `authority.knows(a.id)` after `removeDevices` → it FAILS (`calls` is `[]`). The probe was reverted and the tree is byte-identical. **Fix direction:** diff against what the *subscriber* holds, not against the previous snapshot. For example, take the removed set inside `refreshIfChanged`, or have `serve` forget every store device not in `devices ∪ adoptable` on each tick. Add that probe as a regression test.

**Mutation (non-vacuity):** adding `await new Promise(() => {})` before `host.sensorPush` in `connection.ts` makes T7 time out (T1-device and T2 time out too: 3 fail). Reverted. M1–M4 in the executor's notes are consistent with the tests as read.

**Premises:** P1–P4 and P8 hold as cited. P8's "today it has no callback" is true, but the plan missed the other `refreshIfChanged` callers, so finding 1 is a planner miss too.

**Attacks tried:** (a) a token or pairing principal on `sensor/*`: refused (T1). (b) A pod, worker or oneshot host: no `sensors` → `MethodNotFound`. Only `reloadedHost` receives the store. (c) Serialization of the peer: no await, proven by mutation. (d) Revoke detection: **broken** (finding 1). (e) Privacy scan of the diff for IPs, user, host and key paths: nothing found. (f) A phone-time forward jump (a bogus `t0`) age-evicts the key's older batches. That is self-harm by a paired phone, it stays within F12's accepted risk, and it is not flagged.

**Executor behaviour:** the code is careful and the tests are real. One doc nit: the as-built notes sit under a `## Review` heading signed `claude-sonnet-5-5`, while `## Execution` is empty, so the record mislabels who did what.

### Round 2

*— claude-opus-5-5, 2026-12-07*

**Verdict: APPROVE.**

- **Finding 1 is fixed.** `DeviceAuthority.adopt()` (`device-authority.ts:381-393`) now records who left at every snapshot replacement, so it no longer matters which reader sees the change first. The poll only reports and clears the result.
- **Mutation A:** only the poll adopts, and other readers set the snapshot directly. The three reader tests, the reset-read-first test and the paired-and-revoked test FAIL (5/10). Reverted.
- **Mutation B:** drop `next.broken ||`. "A broken registry reports nothing" and "revoked while broken" FAIL (2/10). Reverted. `git status` is clean after both.
- **Regressions:**
  - A broken registry keeps `identityId` (`read()` returns `idOf(identityValue)`), so a broken read is never treated as a reset.
  - `held` is bounded by the registry.
  - The socket loop is unchanged.
  - The doc nit is fixed: the stray `## Review` heading is gone.
- **Pre-existing, not new:** an unreadable identity file reads as a reset, which closes every socket and drops all sensor data. That matches the socket loop's existing semantics. The executor noted that the socket loop's `reset` is still computed in `poll()`. That gap predates this task.
- **Gate:** the touched tests (device-authority, sensor-store, sensor-connection, sensor-stub, serve-devices) give 64 pass / 0 fail. `bun run lint` and `bun run typecheck` are clean. I did not re-run the full suite this round (round 1: 25 433 pass / 0 fail). This diff touches only `device-authority.ts` and its test.
