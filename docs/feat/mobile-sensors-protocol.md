# feat/mobile-sensors-protocol — S1: `sensor/*` wire schemas + pure sensor core

Type: feat · Size: M · Blast: load-bearing · Suited: strong executor (Opus/Sonnet), mandatory fresh-context Review

> Slice **S1** of the approved umbrella `docs/feat/mobile-sensors.md` (owner 2026-12-07; Design §1–§4, §8, Failure modes F3/F4/F7/F11/F12, Owner answers). Branch `feat/mobile-sensors-protocol` off `main`.
> **Changelog:** none. Nothing user-visible ships in S1 (no phone UI, no tool, no daemon store); the umbrella's `changelog.d/mobile-sensors.added.md` is written by S6.
> **protocol.d:** none. Two new request methods only, no update kind (umbrella §3: "No `mandatory` or `blocking` kind is added").

## Context

*— claude-opus-5-5, 2026-12-07*

The umbrella decides how live BLE sensor data (first: a Polar H10) reaches a tentacle model through the phone and `serve`. Every later slice speaks one shared vocabulary: S2's daemon store parses `sensor/push`, S5's phone outbox produces it, S3's tools read the store. S1 creates that vocabulary and the logic both ends share, so neither end invents its own copy (AGENTS §7 "Protocol: one shared truth"; "Logic lives in pure modules").

Scope of S1, as the orchestrator brief sets it:

- `@tentacle/protocol`: the sample model and the two phone → `serve` methods `sensor/push` and `sensor/state` (umbrella §2, §3).
- `packages/core/src/sensors/`: sample validation, the outbox reducer, the device-registry reducer and the clock-offset estimator (umbrella §1 "Pure TS", §4 "Clock").

Out of S1 (later slices): the daemon store and its real handlers (S2), the tools and the zones/HRV/cadence folds (S3, see decision O1), the native module (S4), the on-disk outbox and uploader (S5), UI and the `sensors` display update (S6), `sensor/capture` (S7).

Binding owner answers that touch this slice (umbrella «Owner answers», 2026-12-07): the daemon window is memory-only (so the wire must let a restarted daemon tell the phone "I have nothing", F13); HR zones come from a max-HR set on the phone and travel with `SensorInfo` (Q7); the privacy warning applies only to the `anthropic`/`openai` providers by default (Q8 — not S1's code, no wire field needed here); the `sensors` group is off by default (Q6 — S3).

**Repro (capability missing), 2026-12-07, on this branch = `main` @ 63eb05a3:**

```
$ grep -rnc "sensor/" packages/protocol/src packages/core/src | grep -v ":0"
(no output)
$ ls packages/core/src/sensors
ls: packages/core/src/sensors: No such file or directory
```

## Implementation

*— claude-opus-5-5, 2026-12-07*

**Status: APPROVED** (orchestrator, owner-delegated details; no choice below weakens an AGENTS §7 trust rule — the device-principal gate stays the daemon's, and S1 adds no path that accepts sensor data at all).

### Load-bearing assumption

**A method added to `Method` + `RequestSchemas` is additive: an older peer answers `MethodNotFound`, and no `PROTOCOL_VERSION` bump is needed.** Proven:

- The peer refuses any name not in `RequestSchemas` with `MethodNotFound` before dispatch: `packages/transport/src/peer.ts:393-396` (`if (!isMethodName(method)) … JsonRpcErrorCode.MethodNotFound`); `isMethodName` is `value in RequestSchemas` (`packages/protocol/src/methods.ts:627-629`).
- AGENTS §7 "Fields and methods are free"; stated again at `packages/protocol/src/watch.ts:20-22` and for the device methods at `packages/protocol/src/methods.ts:349-353`.
- The only exact-version pin is `packages/protocol/test/version.test.ts:32` (`toBe(36)`), untouched.

The corollary S1 must handle: a `serve` built FROM S1 knows the names, so its peer parses the params and calls the connection handler, whose `switch` falls to `default` → `DomainErrorCode.NotInitialized "unexpected method"` (`packages/daemon/src/connection.ts:874-875`). That is the wrong answer for a phone between S1 and S2 (umbrella F11 maps `MethodNotFound` to "update tentacle on <computer>"). Decision O2 below fixes it.

### Preconditions

- **P1. The method table is the wire truth and is checked exhaustively.** `Method` (`methods.ts:183-410`), `MethodName` (`:411`), `RequestSchemas: Readonly<Record<MethodName, RequestSchema>>` (`:445`) — so a name without schemas fails `tsc`; `methods.test.ts:16-21` checks params+result for every name.
- **P2. Every method needs zod ⇔ JSON-Schema fixtures.** `packages/protocol/test/json-schema.test.ts:1113-1122` demands a fixture for `methods/<name>/params` and `/result` of every `RequestSchemas` key (pattern: `"methods/device~1push_register/params"` at `:712`), and `:1124-1144` asserts Ajv and zod agree on them. `schema/protocol.json` is generated (`package.json:20` `schema:export`; drift gate `json-schema.test.ts:38-44`) — the executor runs `bun run schema:export`, never hand-edits it (AGENTS §10 merge step re-runs `protocol:bump` anyway).
- **P3. Payloads are strip objects; a bounded display string is `line(max)`.** `packages/protocol/src/index.ts:8-12` (strip, never `.strict()`); `line` = `z.string().min(1).max(max).regex(NO_CONTROL)` at `packages/protocol/src/text-line.ts:11`. Device-method precedent: `packages/protocol/src/device.ts:36-46`.
- **P4. Device-principal gating is daemon-side and per method.** `connection.ts:812-813` / `:824` (`if (this.principal.kind !== "device")` for `device/push_*`); a pairing connection can call nothing but `device/pair` (`:491-496`). S1 adds no accepting handler, so S1 cannot widen this; S2 copies the `:812` gate.
- **P5. A thrown `RpcError` reaches the peer with its own code.** `packages/transport/src/peer.ts:418-420` (`error instanceof RpcError → sendErrorResponse(id, error.code, …)`); `RpcError(code, message)` at `packages/transport/src/errors.ts:14-20`; `JsonRpcErrorCode.MethodNotFound = -32601` at `packages/protocol/src/jsonrpc.ts:19`, already imported in `connection.ts:58`.
- **P6. Core may depend on protocol and is a pure package with a sub-folder pattern.** `packages/core/package.json` deps `@tentacle/protocol` + `zod`; sub-folder export `export * from "./voice/index.ts"` at `packages/core/src/index.ts:65`.
- **P7. Frame cap.** A device connection's frames are capped at `DEFAULT_MAX_FRAME_BYTES = 8 MiB` (`packages/daemon/src/device-accept.ts:42`); S1's per-call budget (512 KiB, umbrella §3) sits well under it.

### Design

#### Orchestrator decisions

- **O1 — zones/HRV/cadence folds move to S3.** *Recommended and taken.* The umbrella's slice table (§8 S1) lists them in S1; the orchestrator brief scopes S1 to validation, outbox, registry, clock. The folds have exactly one consumer (S3's `sensor_read`) and need recorded fixtures (umbrella Tests: "fixtures from S0's log"), so they land with their consumer. The umbrella is not edited here; S3's doc records it.
- **O2 — S1 adds a 4-line daemon stub answering `MethodNotFound` for both methods.** *Recommended and taken* over "register the names in S2 only" (that would leave S1's schemas unreachable by `protocol.json` and the drift/fixture gates) and over "leave the default branch" (wrong code, see Load-bearing). S2 replaces the stub with the gated handler.
- **O3 — `v` is a FLAT number array plus `dim` (1 default, 3 for `acc`).** *Recommended and taken* over the umbrella's `number[] | number[][]`: one array type keeps the JSON Schema a plain `array<number>` (no `oneOf` of arrays for the Ajv⇔zod gate, P2), is ~30 % smaller on the wire for ACC, and the sample count is `v.length / dim`. Drift from umbrella §2, noted here.
- **O4 — cross-field rules live in core, not in the zod schema.** The wire schema is structural only (types, integer-ness, array caps). "Exactly one of `hz`/`dt`", "`dt.length === v.length / dim`", "`v.length % dim === 0`", and the per-channel physiological bounds are `validateBatch` in core: a `.superRefine` does not survive the JSON-Schema export, so keeping it out keeps zod and Ajv agreeing (P2), and both ends call the same core function.
- **O5 — a structurally valid but semantically invalid batch is ACKED, and reported.** The push result carries per-key high-water acks AND a `rejected[]` list (`{sensor, channel, seq, reason}`). If the daemon refused to advance past a bad batch, the phone would resend it forever (a poison entry in the outbox). Advancing + reporting makes the drop visible, never silent (AGENTS §8). S1 defines the shape; S2 fills it.
- **O6 — `ack` and `state` mean the same thing: the high-water seq the daemon holds per `(sensor, channel)` for THIS device.** The device is never a parameter — it comes from the channel (umbrella §2 `SourceRef`; P4). One `SensorAck` shape serves both results.

#### 1. `packages/protocol/src/sensor.ts` (new)

```ts
export const SENSOR_PUSH_MAX_BYTES = 512 * 1024;     // per call (umbrella §3); S2 enforces, S5's outbox chunks to it
export const SENSOR_PUSH_MAX_BATCHES = 256;
export const SENSOR_PUSH_MAX_SOURCES = 8;
export const SENSOR_BATCH_MAX_VALUES = 12_288;       // ECG 130 Hz × 60 s = 7 800; ACC 200 Hz × 3 axes × 20 s = 12 000
export const SENSOR_KNOWN_CHANNELS = ["hr", "rr", "ecg", "acc", "contact", "battery"] as const;

SensorIdSchema      = z.string().regex(/^[a-z][a-z0-9-]{0,15}:[\x21-\x7e]{1,80}$/)   // "<driver>:<hardware id>", printable ASCII
ChannelKindSchema   = z.string().regex(/^[a-z][a-z0-9_]{0,23}$/)                     // open: a newer phone's channel is kept (umbrella §2)
SensorInfoSchema    = { sensor, driver: z.string().regex(/^[a-z][a-z0-9-]{0,15}$/), name: line(64), model?: line(64),
                        channels: ChannelKind[] .max(16), maxHr?: int 100..250 }      // maxHr: Owner Q7
SensorBatchSchema   = { sensor, channel, seq: int 0..MAX_SAFE, t0: int ≥ 0 (phone wall ms),
                        hz?: number > 0 ≤ 1000, dt?: int ≥ 0 [] .max(MAX_VALUES), dim?: int 1..3,
                        v: number[] .max(MAX_VALUES), gapBefore?: literal(true) }
SensorAckSchema     = { sensor, channel, seq: int ≥ 0 }
SensorPushParams    = { sentAt: int ≥ 0, sources: SensorInfo[] .max(8), batches: SensorBatch[] .max(256) }
SensorPushResult    = { acks: SensorAck[], rejected: { sensor, channel, seq, reason: line(200) }[] }
SensorStateParams   = {}
SensorStateResult   = { acks: SensorAck[] }
```

File header states the rules: device principal only (enforced daemon-side, S2), additive/no bump, strip schemas, phone time not daemon time, raw data never persisted daemon-side in v1 (Owner Q3).

#### 2. `packages/protocol/src/methods.ts` + `index.ts`

`Method.SensorPush: "sensor/push"`, `Method.SensorState: "sensor/state"` (doc comment: device principal only; an older daemon answers `MethodNotFound`), both in `RequestSchemas`; `export * from "./sensor.ts"` in `index.ts`. Regenerate `schema/protocol.json` with `bun run schema:export`.

#### 3. `packages/daemon/src/connection.ts` — the stub (O2)

Beside the `device/*` cases (`:808-873`): `case Method.SensorPush: case Method.SensorState: throw new RpcError(JsonRpcErrorCode.MethodNotFound, "sensor data is not served by this build");` with a comment "S2 replaces this with the device-principal handler".

#### 4. `packages/core/src/sensors/` (new, React-free, no I/O, no `Date.now()` — time is always a parameter)

- **`sample.ts`** — `CHANNEL_BOUNDS` (`hr` 20–250 bpm, `rr` 200–3000 ms, `ecg` ±20 000 µV, `acc` ±16 000 mG per axis, `contact` 0|1, `battery` 0–100); `validateBatch(b) → {ok: true, dropped: number} | {ok: false, reason}` (structure per O4; an unknown channel is structurally checked only, never bounded or rejected); `sampleTimes(b) → number[]` (`t0 + i·1000/hz` or `t0 + dt[i]`); `inBounds(channel, value)`. Out-of-range values are counted, never "fixed" (umbrella §2).
- **`outbox.ts`** — pure reducer over a JSON-serialisable state (S5 persists it):
  `{ nextSeq: Record<key, number>, entries: SensorBatch[] /* oldest first */, bytes: number, pendingGap: Record<key, true> }`, key = `sensor + "\u0000" + channel`.
  Actions: `append({sensor, channel, t0, hz|dt, dim, v, gapBefore?}, now)` → assigns `seq = nextSeq[key]++`; `ack(acks)` / `resync(acks)` → drops every entry with `seq ≤ hw` for its key, and raises `nextSeq[key]` to `max(nextSeq, hw + 1)` (a phone whose state was lost must not have new data deduped as old — F-reinstall below); `expire(now, {maxAgeMs = 24 h, maxBytes})` → drops oldest, sets `pendingGap[key]` so the key's next kept/new batch carries `gapBefore`, and returns the dropped span `{key, fromT, toT}` for the UI (never a silent drop, umbrella F3); `nextPush(budgetBytes = SENSOR_PUSH_MAX_BYTES)` → oldest-first batches whose serialized size fits, never splitting a batch, and a batch alone over budget is split by the reducer at `append` time (so `nextPush` always progresses).
- **`registry.ts`** — pure reducer per sensor id: `unpaired → pairing → paired{link: disconnected{since, reason} | connecting | streaming{channels}} → forgotten` (umbrella §1). Events `pairStart | pairOk(info) | pairFail(reason) | connectStart | connected | channel(on/off) | disconnected(at, reason) | forget`. An event illegal in the current state returns the SAME state object plus `ignored: true` (no throw: a late BLE callback after `forget` must not crash the bridge). `forget` is terminal; a re-pair starts a new entry.
- **`clock.ts`** — NTP-lite estimator (umbrella §4 "Clock"): `observe(state, {sentAt, recvAt}) → state` keeps a ring of the last `N = 16` `recvAt − sentAt`; `offset = min(ring)`; `toPhoneTime(state, now) = now − offset`; `skewMs = |offset|`, `SKEW_REPORT_MS = 2000`. Documented behaviour: a phone clock jumping FORWARD shows at once (min drops); jumping BACKWARD ages out after `N` pushes — pinned by tests, reported, never applied to samples.
- **`index.ts`** re-exports; `packages/core/src/index.ts` adds `export * from "./sensors/index.ts"` beside `:65`.

### Files

In dependency order:

1. `packages/protocol/src/sensor.ts` (new) · `packages/protocol/src/methods.ts` (+2 names, +2 registry rows, imports) · `packages/protocol/src/index.ts` (+1 export) · `packages/protocol/schema/protocol.json` (regenerated, `bun run schema:export`).
2. `packages/protocol/test/sensor.test.ts` (new) · `packages/protocol/test/json-schema.test.ts` (+4 fixtures).
3. `packages/daemon/src/connection.ts` (stub, O2) · one daemon test (below).
4. `packages/core/src/sensors/{sample,outbox,registry,clock,index}.ts` (new) · `packages/core/src/index.ts` (+1 export).
5. `packages/core/test/sensors/{sample,outbox,registry,clock}.test.ts` (new).
6. This doc (Execution, Review).

No client, cli, tui, mobile or tools file changes in S1.

### Failure modes

| # | Failure | Convergence in S1 |
|---|---|---|
| F-skew-S1 | A phone built on S5 talks to a `serve` built on S1 (before S2). | Stub answers `MethodNotFound` (O2), exactly like a pre-S1 `serve` (peer `:393-396`) — one answer for "this computer can't take sensor data", umbrella F11. |
| F-skew-old | Phone newer than `serve` (pre-S1). | `MethodNotFound` from the peer (Load-bearing). |
| F-unknown-field | A newer phone adds a batch/info field. | Strip schema drops it; known fields validate (P3). Test pins it. |
| F-unknown-channel | A newer phone sends `channel: "spo2"`. | Structure validated, no bounds, kept (umbrella §2 "shown as unknown"); never rejected for being unknown. |
| F-poison | A structurally valid batch with `dt.length ≠ v.length`, or all values out of bounds. | `validateBatch` → `{ok:false, reason}`; contract (O5) = acked + listed in `rejected[]`, so the outbox drains and the drop is visible. |
| F-empty | `v: []`, `batches: []`, `sources: []`. | Empty push is valid (a keep-alive/resync carrier); an empty batch is `{ok:false, reason:"empty"}`. |
| F3 offline | Phone offline for a long time. | `expire` drops oldest at 24 h / byte cap, sets `gapBefore` on the key's next batch, returns the span. |
| F4 lost ack | Socket dies after the daemon applied a push. | Phone resends the same seqs; `ack` with `hw ≥ seq` is idempotent in the reducer (and S2 dedups `seq ≤ hw`). |
| F13 daemon restart | `sensor/state` → `acks: []` (hw 0 / absent). | `resync([])` trims nothing; `nextPush` resends everything retained. |
| F-reinstall | Phone state lost (fresh outbox, `nextSeq = 0`) but the daemon still holds `hw = 500` for that key. | `resync` raises `nextSeq` to `hw + 1`, so new batches are not deduped as old. Test pins it. |
| F7 clock jump | Phone wall clock jumps ±. | Seq, not time, drives dedup; estimator behaviour pinned per direction; skew > 2 s reported. |
| F12 flood | Oversized arrays / too many batches. | Schema caps (`SENSOR_PUSH_MAX_*`, `SENSOR_BATCH_MAX_VALUES`) refuse at parse (`InvalidParams`, peer `:400-402`); byte budget enforced in S2. |
| F-late-BLE | BLE callback after `forget`/before `pairOk`. | Registry returns the same state + `ignored: true`; no throw. |

### Tests

All deterministic, no I/O; red first (each test file written and shown failing on the missing module/assertion before the code — on the property's assertion, AGENTS §4).

- **`packages/protocol/test/sensor.test.ts`:** `isMethodName("sensor/push")`/`("sensor/state")`; a full push parses; an unknown field on params, batch and info is STRIPPED (`"bogus" in data === false`); caps refuse at `MAX+1` (batches, values, sources, channels); `seq` non-integer / negative refused; `SensorIdSchema` refuses a control character and a space; `name` refuses ANSI (via `line`); an unknown channel string parses.
- **`json-schema.test.ts`:** 4 new fixtures (params+result × 2) — the existing gate (`:1113-1144`) then proves zod⇔Ajv agreement and the drift gate (`:38-44`) proves `protocol.json` was regenerated.
- **Daemon (`packages/daemon/test/sensor-stub.test.ts`, new, using the device-principal `Connection` set-up of `packages/daemon/test/connection-preview.test.ts`):** `sensor/push` and `sensor/state` from a `device` principal answer error code `-32601`. Red: on the code without the stub it is `NotInitialized` (assert the CODE, so the default branch fails it).
- **Core `sample.test.ts`:** `hz` xor `dt`; `dt.length × dim === v.length`; `v.length % dim`; bounds per channel (edges 20/250 accepted, 19/251 dropped and counted); unknown channel unbounded; `sampleTimes` for both modes.
- **Core `outbox.test.ts`:** seq monotonic per key and independent across keys; serialise → `JSON.parse` → continue (restart) keeps numbering; ack trims `≤ hw` only for its key; repeated ack idempotent (F4); `resync([])` resends all (F13); `resync` with `hw > nextSeq` raises `nextSeq` (F-reinstall — **mutation check**: drop the raise, test fails); `expire` by age and by bytes sets `gapBefore` on the next batch and returns the span (F3); `nextPush` respects the budget, is oldest-first, always progresses (an oversized append is split).
- **Core `registry.test.ts`:** every legal transition; illegal events return the same object + `ignored` (late BLE after `forget`); `forget` terminal.
- **Core `clock.test.ts`:** offset = min under jitter; forward jump visible next push; backward jump ages out after exactly `N` pushes; `skewMs` and the 2 s threshold; empty estimator → offset 0, `skewMs` undefined/unknown (not 0-as-truth).

Gate before "done": `bun run check` (typecheck → lint → test), lint baseline clean (AGENTS §6).

## Execution

*— claude-code (Claude, Anthropic), 2026-12-07*

**Load-bearing check (re-run first).** Holds, with one line-number correction: the
peer refuses an unknown method BEFORE dispatch at `packages/transport/src/peer.ts:394-395`
(plan cites `:418-420`, which is the `RpcError` re-code path); `isMethodName` is
`value in RequestSchemas` at `packages/protocol/src/methods.ts:648-650`; the
version pin is `toBe(36)` (`packages/protocol/test/version.test.ts:34`) and is
untouched. So adding `Method` members + `RequestSchemas` rows is additive and an
old peer answers `MethodNotFound`.

**Repro (capability missing).** `grep -rn "sensor/" packages/protocol/src
packages/core/src` → nothing; `ls packages/core/src/sensors` → no such directory.
Green after: see slices.

### S1 — wire (`packages/protocol`)
1. `src/sensor.ts` (new): caps (`SENSOR_PUSH_MAX_BYTES` 512 KiB,
   `SENSOR_PUSH_MAX_BATCHES` 256, `SENSOR_PUSH_MAX_SOURCES` 8,
   `SENSOR_BATCH_MAX_VALUES` 12 288, `SENSOR_INFO_MAX_CHANNELS` 16,
   `SENSOR_MAX_SEQ` = `Number.MAX_SAFE_INTEGER`), `SENSOR_KNOWN_CHANNELS`, and
   the schemas `SensorId` / `ChannelKind` / `SensorInfo` / `SensorBatch` /
   `SensorAck` / `SensorPushParams` / `SensorPushResult` / `SensorStateParams` /
   `SensorStateResult` (`{ acks: SensorAck[] }`).
2. `src/methods.ts`: `Method.SensorPush = "sensor/push"`,
   `Method.SensorState = "sensor/state"` + their `RequestSchemas` rows, placed
   after the device live-activity rows. `src/index.ts` re-exports `sensor.ts`.
3. `test/sensor.test.ts` (11 tests) written first (red: `SENSOR_MAX_SEQ` not
   exported); `test/json-schema.test.ts` gained the 4 fixtures;
   `bun run schema:export` regenerated `schema/protocol.json` (+220 lines).

### S2 — daemon stub (`packages/daemon`)
`src/connection.ts:879-885`: `case Method.SensorPush: case Method.SensorState:`
→ `RpcError(JsonRpcErrorCode.MethodNotFound, "sensor data is not served by this
build")`, before `default`. `test/sensor-stub.test.ts` (2 tests) written first:
red as `-32005` (`DomainErrorCode.NotInitialized`) from `default`, green on the
stub. Device principal, minimal `SessionHost` (the `daemon-discover.test.ts`
rig); both `sensor/push` and `sensor/state` assert the CODE.

### S3 — pure core (`packages/core/src/sensors/`)
`sample.ts` (`CHANNEL_BOUNDS`, `inBounds`, `validateBatch`, `sampleTimes`),
`outbox.ts`, `registry.ts`, `clock.ts`, `index.ts` (+ `export *` in
`packages/core/src/index.ts`). Four test files written first (34 tests total) and
shown red on the missing module.

### Drift from Implementation (and why)
- Core modules live in `packages/core/src/sensors/` (the `voice/` sub-folder
  pattern, P6) rather than flat in `src/`.
- `OutboxEntry` is `{ batch: SensorBatch; addedAt: number }`, not a bare
  `SensorBatch`: age-based expiry needs a daemon-side timestamp, while `t0` is
  the phone's wall clock (F7). `nextPush` therefore emits wire batches directly.
- `append` also splits an input batch at `SENSOR_BATCH_MAX_VALUES`/the byte
  budget (not only the byte budget): such a batch is already `InvalidParams` on
  the wire, so it must be split before it can ever be sent. Each chunk gets its
  own seq and a `t0` shifted to its first sample (`dt[start]`, or
  `round(start·1000/hz)`).
- Every registry event carries `sensor` (a per-id reducer needs its key);
  `paired` keeps `info` so S6 can render a name; `pairFail` returns to
  `unpaired` with `lastError` (not dropped); `pairStart` after `forget` creates a
  NEW entry, as the umbrella's "a re-pair starts a new entry" requires.
- `resync` is the same function as `ack` (one high-water operation, both names
  exported per plan).
- `SensorAck.seq` and `t0`/`sentAt` are capped at `MAX_SAFE_INTEGER` (an
  unbounded JSON integer is not representable in Swift/Kotlin codegen).
- **Changelog: none** — the approved Implementation says so and AGENTS §10
  ("internal/dev/test-only work adds no fragment"); S1 ships no user-visible
  behaviour, the umbrella writes `changelog.d/mobile-sensors.added.md` in S6.
  **protocol.d: none** — two new methods, no new/changed update kind.

### Mutation checks (each restored afterwards; all red, all statements as printed)
| Mutation | Test file | Result |
| --- | --- | --- |
| drop the `nextSeq` raise in `ack`/`resync` (F-reinstall) | outbox | 10 pass, **1 fail** |
| `expire` does not set `pendingGap` (F3) | outbox | 10 pass, **1 fail** |
| `append` never splits (`totalSamples - start`) | outbox | 10 pass, **1 fail** |
| clock ring keeps every offset | clock | 4 pass, **1 fail** |
| `forget` stores `unpaired` instead of `forgotten` | registry | 6 pass, **2 fail** |
| `hr.min` 20 → 19 | sample | 9 pass, **1 fail** |
| `SensorPushParamsSchema.strict()` (strip → reject) | protocol/sensor | 10 pass, **1 fail** |

Restored sanity: `bun test packages/core/test/sensors
packages/protocol/test/sensor.test.ts` → 45 pass, 0 fail. The daemon stub's
red-before-green is itself the mutation (drop it → `-32005`).

### Narrow gate run by this executor (the orchestrator runs the full one)
- `packages/protocol/test/{sensor,json-schema,methods,version}.test.ts` → 46 pass, 0 fail.
- `packages/core/test/sensors/` → 34 pass, 0 fail.
- `packages/daemon/test/sensor-stub.test.ts` → 2 pass, 0 fail.
- `bunx biome check` on the 17 changed/new files → clean.
- `tsc -p packages/core --noEmit` → clean. `tsc -p packages/{protocol,daemon}` (targeted,
  not the repo gate) emit only pre-existing unrelated errors from their narrower
  configs; grep for `sensor.ts` / `sensors/` / `sensor-stub` in their output: no hits.
- Not run here (per the executor brief): the full `bun run check`.

### Gate repair (fix pass)

*— deepseek, 2026-12-07*

The orchestrator's post-exec gate failed 15 CLI tests, all with
`"home" is a provider name, and TENTACLE_PROVIDER changes its server: set
TENTACLE_MODEL too`. Root cause: `packages/cli/test/config-main.test.ts`
restored `TENTACLE_PROVIDER` with `= undefined`, which Bun stores as the STRING
`"undefined"` (truthy). The serial runner shares one `process.env`, so every
later file's first-run config (`model: "home"`) was refused. Reproduced by
running `config-main.test.ts` then `tui-version-option.test.ts` in one process
(the second threw that exact error); fixed by delete-or-restore, and the same
`= undefined` shape was removed from `main.test.ts` / `ps-dispatch.test.ts`
(`TENTACLE_MODEL_API_KEY`). `scripts/test/env-guard.test.ts` now scans test
sources for that shape (red on the old lines, green after). Re-ran the five
affected files serially and in parallel: 95/101 pass, 0 fail; `biome check` on
the five changed files: clean. No production code touched.

### Fix round 1

*— claude-sonnet-4-5, 2026-12-07*

Review findings 1 and 2, both in `packages/core/src/sensors/outbox.ts`.

1. **Split `dt` batch (MEDIUM, FIXED).** `chunkOf` rebased a later chunk's `t0`
   to its first sample's time but kept the original offsets, so `sampleTimes`
   added `dt[start]` twice. The slice is now rebased by the same base
   (`dt.slice(start, start + samples).map((d) => d - dtBase)`; `dtBase =
   input.dt?.[startSample] ?? 0`). Regression test: `nextPush > a split dt batch
   keeps every sample's absolute time` — 12 290 samples, `dt[i] = 10·i`,
   `t0 = 1 000 000`; red on the old code with the last samples at
   `1245760, 1245770` instead of `1122880, 1122890`, green after (and every
   chunk passes `validateBatch`).
2. **Empty append cleared the gap (MEDIUM, FIXED, F3).** `append` deleted
   `pendingGap[key]` whenever `needsGap` was set, even when `split` queued
   nothing (`v: []`), losing the gap untraced. It now clears the marker only
   when `added.length > 0`. Regression test: `expire > an empty append does not
   clear the pending gap marker` — red on the old code (`gapBefore` undefined on
   the next real batch), green after.

**Mutations (each source change applied alone, test run, file restored from a
scratch copy; `git status` shows only the intended edits):**
- drop the `- dtBase` rebase → 12 pass, **1 fail** (`a split dt batch keeps
  every sample's absolute time`).
- `if (needsGap) delete pendingGap[key]` unconditionally → 12 pass, **1 fail**
  (`an empty append does not clear the pending gap marker`).
- Restored: `packages/core/test/sensors/` 36 pass / 0 fail; `biome check` on the
  two changed files: clean.

**Plan drift noted (no code change):** F-poison in the plan says "all values out
of bounds → `ok:false`", but `validateBatch` returns `ok:true, dropped:n` (the
batch is still stored with the count) — the code matches umbrella §2 "counted,
never fixed"; the plan's wording is the stale side and no behaviour changed.

## Review

*— claude-opus-5-5, 2026-12-07* (fresh context; the SAME model that wrote the plan, so shared blind spots on the plan can survive; a different model from the executor, deepseek)

**Verdict: REQUEST-CHANGES**

1. **MEDIUM: a split `dt` batch gets the wrong sample times.** `packages/core/src/sensors/outbox.ts:100-103,109`: `chunkOf` sets a later chunk's `t0 = input.t0 + dt[start]` but keeps the ORIGINAL offsets (`dt.slice(start, …)`), so `sampleTimes` adds `dt[start]` twice. Repro (`.tentacle/tmp/mobile-sensors-protocol/r.ts`): RR append, 12 290 samples, `dt[i] = 10·i`, `t0 = 1 000 000` → chunk 2 `t0 = 1122880`, first sample time `1245760`, expected `1122880` (+122.9 s shift). `validateBatch` says `ok`, so the corrupt times would go out without any error. Fix: rebase the slice (`d - dt[start]`), and add an outbox test for a `dt` split (there is no `dt` case in `outbox.test.ts` today).
2. **MEDIUM: an empty append clears the gap marker, so the gap is lost without a trace (F3).** `outbox.ts:155,173`: `needsGap` deletes `pendingGap[key]` even when `split` returns `[]` (empty `v`), so no batch carries `gapBefore`. Repro: expire → `pendingGap {hr:true}` → `append(v: [])` → `append(v: [61])` → `pendingGap {}`, `gapBefore undefined`. Fix: clear the flag only when `added.length > 0`, plus a test.

Not a finding (plan drift, note it in Execution): F-poison says "all values out of bounds → `ok:false`", but `validateBatch` returns `ok:true, dropped:n`. That matches "counted, never fixed", but the plan and the code should agree.

**Gate (touched files):** 273 pass / 0 fail across 12 files; `bun run lint` clean; `bun run typecheck` clean. Full `bun run test` not re-run by this reviewer.
**Mutations (all reverted, `git status` clean):** removing the F-reinstall raise turns `outbox.test.ts` red; the stub's code changed to `NotInitialized` turns both `sensor-stub.test.ts` tests red.
**Premises checked:** P2 (fixtures and drift gate are green with regenerated `protocol.json`), O2 (the stub sits before `default`), P3 (all objects use strip, none `.strict()`): TRUE.
**Attacks tried:** splitting `dt` (found 1); a gap followed by an empty append (found 2); byte overflow of a split chunk from the `seq`/`gapBefore` placeholder (needs values of about 40 chars or more each, not realistic: no finding); non-device principal on the stub (gets `MethodNotFound`, no new path accepts data: holds); privacy scan of the diff (no IP, user name, host or key path).
**Executor:** stayed within the plan's scope apart from the justified gate repair in CLI tests; the core helpers lack coverage for the `dt` path.

### Round 2

*— claude-opus-5-5, 2026-12-07*

**Verdict: APPROVE.** Diff `165ae949` (`git diff HEAD~1`).

- **Finding 1 (split `dt` times) is fixed.** `outbox.ts:101-115` subtracts `dt[start]` from the offsets. Mutation `d - dtBase` → `d - 0`: the test "a split dt batch keeps every sample's absolute time" fails; restored, it passes. The round-1 repro now gives first sample `1122880`, which is the expected time.
- **Finding 2 (empty append loses the gap) is fixed.** `outbox.ts:177` clears the flag only when `added.length > 0`. Mutation back to `if (needsGap)`: the test "an empty append does not clear the pending gap marker" fails; restored, it passes. The repro now gives `next gapBefore true`.
- **Regressions:** the byte-split loop calls `chunkOf` with the rebased offsets. Rebasing only lowers each `dt` value, so its size check stays safe. The sensor test files give 49 pass / 0 fail, `bun run lint` and `bun run typecheck` are clean, and `git status` is clean after the mutations.
