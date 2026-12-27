# eval/mobile-polar — Live Polar H10 (and any BLE sensor) data from the iPhone to a tentacle

> **Status:** APPROVED by the owner 2026-12-07 (promoted from `docs/eval/mobile-polar.md`; answers below). Umbrella: one branch per slice, descriptive slugs (`mobile-sensors-spike`, `-protocol`, `-daemon-store`, `-tools`, …).
> **Branch:** none. An `eval` is committed directly to `main` (AGENTS §10). Approval = `git mv` to `docs/feat/mobile-sensors.md` + one branch per slice, in the slice order below.
> **Size:** L as an umbrella, split into **nine slices, each S or M** (table in *Design § Slices*). No slice is XL. · **Blast:** load-bearing as a whole: a new protocol surface (`sensor/*`), a new iOS background mode, health data at rest and on the wire. Per-slice blast is in the table. · **Suited:** Opus eval. Execution per slice, by blast. Any `load-bearing` slice gets an Opus plan and a **mandatory fresh-context Review**.
> **Changelog:** none for the eval. After promotion: `changelog.d/mobile-sensors.added.md`, written by the slice that makes it user-visible (S6).

## Context

*— claude-opus-5-5, 2026-11-20*

### The question being decided

**How should live data from a BLE sensor reach a tentacle model while the owner runs outdoors with only the iPhone? Which layers, which protocol surface, which tools, in what order? And which parts must be proven on the device before any code is written?**

The first sensor is the owner's Polar H10. The first use is a hands-free voice coach built with `feat/voice-conversation`. Owner decisions already taken (TODO.md row `eval/mobile-polar`, 2026-11-20). The eval does not reopen them:

1. **Native in the app.** Polar support is built into the mobile app with the official Polar BLE SDK. This is a deliberate exception to "mobile UI minimal". The Apple Watch comes later.
2. **Device-agnostic from day one.** There is a device registry and a pairing/connection lifecycle. All samples share one timestamped model (`hr`, `rr`, `ecg`, `acc`, …). Store-and-forward, the `sensor/*` protocol and the daemon tools all speak in terms of "sensor + channel", never "Polar". The Polar SDK is **one driver**. The standard BLE Heart Rate Service (0x180D) is a **second driver**, for any HR strap. A new device means a new driver, not a redesign.
3. **The model sees data only through daemon tools.** The tools form a `tool-toggles` group (e.g. `sensors`). The group is off when no strap is paired. Nothing is auto-injected. A threshold wake-up of a turn is optional.
4. **Privacy.** Health data triggers a warning when the model is not local.
5. **Explicitly rejected for live use:** HealthKit via Polar Flow, and Polar AccessLink (both are post-session only). **Parked:** a generic, package-declared phone-capabilities layer.

The TODO row leaves five points open: Mac parity, pods, battery budget, location in v1 or later, and the Watch path. Each is answered in *Design § Open points answered*.

### Evidence: what exists today (verified 2026-11-20)

| Fact | Where |
|---|---|
| **The app has one local native module.** It is an Expo module (`expo-module.config.json` → `TentacleSpeechModule`, Swift under `ios/`) plus a config plugin that is the single writer of its plist keys. This is the pattern a sensor module copies. | `apps/mobile/modules/tentacle-speech/{expo-module.config.json, app.plugin.js:1-19, ios/*.swift}`, registered at `apps/mobile/app.json:55` |
| **There is no `UIBackgroundModes` at all.** No `bluetooth-central`, no `audio`, no `location`, and no Bluetooth usage string. | `apps/mobile/app.json:18-25` (the whole `infoPlist`); `grep -rn UIBackgroundModes apps/mobile` (outside `node_modules`) finds nothing |
| **The app closes its socket when it goes to the background.** The foreground gate `suspend()` closes the live channel and holds redials. The only exception is `hold(ms)`, a bounded hold of ≤ 25 s for a notification action. | `apps/mobile/src/foreground-gate.ts:16-17, 49-68`; `docs/feat/mobile-relay.md:316-317, 369` (F14) |
| **Voice background is approved but not built.** `feat/voice-conversation` P2b plans `UIBackgroundModes: audio`, written by the speech plugin. While the mode is active, "the relay WebSocket and the outbox keep working". | `docs/feat/voice-conversation.md:201, 204, 211`; App Review 2.5.4 reasoning `:214-222` |
| **Device-scoped RPC already exists.** `device/push_register` and the `device/live_activity_*` methods are refused unless the connection's principal is `device`. The device id comes from the authenticated channel and is never a parameter. They run synchronously and take no lock (the "don't serialize the peer" rule). | `packages/daemon/src/connection.ts:516-580`; `packages/protocol/src/device.ts:1-27`; `packages/protocol/src/methods.ts:197-225` |
| **Per-device daemon stores exist.** Push registrations are stored at `<configDir>/devices/push/<id>.json`. `devices reset` / `removeDevices` reach that directory. | `packages/daemon/src/push-store.ts:2, 71-78` |
| **Frames are bounded.** A device connection's frames are capped at 8 MiB. | `packages/daemon/src/device-accept.ts:34, 187` |
| **Methods are free. Update kinds are classed.** A new method needs no `PROTOCOL_VERSION` bump, and an older peer answers `MethodNotFound`. Each `session/update` kind has one class in `UPDATE_CLASS`. A `display` kind is free to add, and an older client shows `unsupported` once. | `packages/protocol/src/updates.ts:535-582, 599-609`; `packages/protocol/src/watch.ts:19-22`; AGENTS §7 "Forward compatibility" |
| **A client declares the update kinds it understands** at `initialize`. | `packages/protocol/src/session.ts:221-233` |
| **Optional daemon tools are registered conditionally** on a host-supplied option. Example: `schedule_*` is registered only when `options.schedules` is passed, which happens in `serve` and the worker, never in a pod daemon. | `packages/cli/src/wiring.ts:443, 759-764` (also `workload_shell` `:747-757`, `chart` `:725`) |
| **Children are denied session-level tools by name.** A child agent never gets `chart`, `schedule_*`, `present`, … | `packages/agent/src/subagent.ts:402-420` |
| **Wake turns exist.** A background exit or a scheduled fire starts a `wake-` turn, and only the daemon may mint that prefix. | `packages/daemon/src/hosted-session.ts:438, 1037-1074`; `packages/daemon/src/connection.ts:1127-1128` |
| **Persistence rule.** Persist the conversation only: `ChatMessage`s and their typed facts. Pod daemons persist nothing. `serve` writes `<uid>.jsonl` and a sidecar through `SessionPersister`. | AGENTS §7; `packages/daemon/src/session-persister.ts:127, 153` |
| **`feat/tool-toggles` is being planned in parallel.** Its shape: `tools.enabled: { "<group or tool>": false }`, owner-approved group names, usable in a profile, a `/tools` panel, "a disabled tool never reaches the model (pods too)", "a sub-agent never re-enables a tool its parent has off", phone parity. | `TODO.md:1293-1316` |

**External facts.**

- Apple's Core Bluetooth background guide (archived, last updated 2013-09-18) covers `bluetooth-central`. With it, the system wakes the app for "updated characteristic values", connection changes and state changes. "Upon being woken up, an app has around 10 seconds to complete a task." Apps "should not use being woken up as an opportunity to perform extraneous tasks". Opting in to state preservation and restoration lets the system relaunch an app it terminated for memory into the background, with connections and subscriptions preserved. The guide does not cover a user force-quit. Source: `developer.apple.com/library/archive/documentation/NetworkingInternetWeb/Conceptual/CoreBluetooth_concepts/CoreBluetoothBackgroundProcessingForIOSApps/PerformingTasksWhileYourAppIsInTheBackground.html`.
- Polar BLE SDK README:
  - iOS 14+, installed by SPM or CocoaPods. SDK 8.x uses async/await, and RxSwift is no longer required.
  - Setup needs the background mode "Uses Bluetooth LE accessories" and `NSBluetoothAlwaysUsageDescription`.
  - The H10 provides HR + RR at 1 Hz, ECG at 130 Hz in µV, ACC at 25/50/100/200 Hz, an HR broadcast, and internal HR recording at 1 s.
  - The license permits private and commercial use with the notice kept.
  - Source: `github.com/polarofficial/polar-ble-sdk` + `documentation/products/PolarH10.md`.
- **Not confirmed from a source:** the H10's "2 simultaneous BLE connections", that the H10 advertises 0x180D (the SDK says HR is "sent through the BLE Heart Rate Service" but names no UUID), the behaviour after a force-quit, and whether network I/O inside a BLE wake keeps a WebSocket alive for a whole run. Spike S0 settles each of these on the owner's devices.

**Repro (capability missing), 2026-11-20:**

```
$ grep -rn "UIBackgroundModes\|NSBluetooth" apps/mobile --exclude-dir=node_modules
(no output)
$ grep -rn "sensor/" packages/protocol/src
(no output)
```

### Constraints

- **AGENTS §7 invariants this touches:**
  - one session path (no parallel transport: the phone's existing `RemoteClient` link carries `sensor/*`)
  - logic in pure modules
  - persistence rules (sensor samples are not conversation)
  - "a pod is not trusted"
  - protocol forward-compat
  - don't serialize the peer
- **Owner taste:**
  - The mobile UI stays minimal. Sensor UI lives in Settings plus one compact live view.
  - **The owner is colour-blind. Never encode meaning by hue alone.** A zone is always written ("Z3 · 152 bpm"), and a lost contact is a word and a glyph, not a grey.
  - Mac/phone parity is an owner rule (`voice-conversation.md:10`). Where the Mac cannot do something, it says so.
- **Health data.** It never goes to a pod, and never into a durable approval. A warning is shown when the model is remote. Tool output about ectopic beats is **indicative, never diagnostic**.
- **Pre-public.** Breaking changes are allowed, but the design below needs none (memory `project-pre-public-breaking-ok`).

## Implementation

*— claude-opus-5-5, 2026-11-20*

This is a proposal, not an approved plan. It becomes the feat doc's Implementation on promotion, after the owner answers the questions below.

### Load-bearing assumption

**With the screen locked and the app in the background for a whole run (≥ 60 min), the iPhone can stay a BLE central that receives the H10's 1 Hz notifications, and can push them to `serve` over the existing relay E2E link, with no more than one batch interval of delay.**

If this is false, "live data while running" degrades to "data after the run" (store-and-forward only), and the coach use case dies.

What is proven, and what is not:

1. **Receiving BLE in the background is documented.** `bluetooth-central` wakes the app on every characteristic update, with about 10 s per wake (Apple guide, above). The H10 notifies HR at 1 Hz (Polar H10 doc), so the app is woken every second and is never idle long enough to be suspended between wakes. *Proven by documentation. Not yet proven on the owner's iOS 18.3.1 phone.*
2. **The network path today is the opposite: the app closes the socket on background** (`foreground-gate.ts:16-17`). The design must therefore add a **sensor hold** to the gate. This is the same mechanism as the existing `hold(ms)` (`:56-68`), but held for as long as a recording is active rather than for ≤ 25 s. *A code fact, cited.*
3. **Sending over the network inside BLE wakes** is the unproven link. Apple's restraint clause ("not … extraneous tasks") allows work *related* to why the app was woken. Forwarding the sample that woke it is related, and that is the argument. Two things are not proven: whether a WebSocket stays usable across a 60-minute chain of ~10 s wakes, and whether iOS throttles it under Low Power Mode.
4. **Two fallbacks exist, and both are legitimate background purposes (App Review 2.5.4):**
   - **(a)** During a voice-coach run, `voice-conversation`'s `audio` mode is already active and keeps the app fully running (`voice-conversation.md:192, 211`). The coach case therefore holds whatever S0 says about (3).
   - **(b)** The `location` background mode with continuous updates, justified by a real pace/route feature, never as a keep-alive trick.

**Proof required before any code: spike S0, owner-assisted, on the owner's phone and H10.** It is the analogue of `voice-conversation`'s P1/E11. It is a throwaway dev build with `bluetooth-central` and the standard 0x180D driver only. The phone is locked for 60 min, outdoors, on cellular, with HR+RR forwarded every 10 s to a `serve` through the relay. The daemon logs `(sample time, receive time)`.

S0 passes if all of these hold:

- the gaps between consecutive receive times are p95 ≤ 2 × the batch interval, with no gap > 60 s that the link did not report as a drop;
- battery use is ≤ 5 %/h with HR+RR only;
- the daemon receives ≥ 99 % of samples within the run, and the rest arrive via store-and-forward after it.

S0 also records five more answers:

- whether 0x180D is visible next to the Polar SDK's connection (this settles "2 connections");
- what happens after an iOS memory kill (restoration);
- what happens after a force-quit;
- the same run with Low Power Mode on;
- whether ECG streaming at 130 Hz changes any of the numbers.

If S0 fails on (3) with no voice mode running, the plan does not change shape: Owner Q4 (location in v1) flips to "yes", and S0 is re-run with `location`.

### Preconditions

- **P1.** A paired phone already holds an authenticated, device-principal link to `serve` over the relay (`connection.ts:516-580`; `docs/feat/e2e-channel.md`). `sensor/*` rides it. No new transport is added (§7 one session path).
- **P2.** A new method is additive (`watch.ts:19-22`; AGENTS §7). `sensor/push` needs no `PROTOCOL_VERSION` bump. An older `serve` answers `MethodNotFound`.
- **P3.** Device-level requests already run synchronously, with no lock, beside a long `session/prompt` (`connection.ts:521-523`). `sensor/push` follows the same rule: an append into memory, never awaited on disk.
- **P4.** Optional tools are registered on a host option (`wiring.ts:759-764`). The `sensors` tools are registered only when `serve` passes `options.sensors`. A pod daemon and the in-process worker never pass it. This holds independently of `tool-toggles`, and is a §7 trust boundary, not a preference.
- **P5.** Children are denied session-level tools by name (`subagent.ts:402-420`). The `sensors` tools are added to that list. The parent can pass a reading into the child's task text.
- **P6.** `tool-toggles` (in planning) provides `tools.enabled.<group>` and the `/tools` panel. This eval only **registers a group named `sensors`**, does not redesign the toggle, and defines its default (Owner Q6).
- **P7.** Wake turns exist (`hosted-session.ts:438, 1037-1074`). The threshold wake-up (S8) reuses the scheduled-wake path. It does not add a second way to start a turn.

### Design

#### 1. Layers (every arrow is an existing seam unless marked NEW)

```
H10 ──BLE──► [driver: polar | hrs-0x180D] ──► SensorHub (native, Swift) ──► JS: sensor-core (pure TS)
                                                                         ├─► live view (offline)
                                                                         └─► outbox (on-disk, per channel seq)
                                                                                 │ NEW sensor/push (device principal)
                                                                                 ▼
                                    existing RemoteClient ⇄ relay E2E ⇄ serve: SensorStore (memory, bounded)
                                                                                 │
                                                       `sensors` tool group (serve sessions only) ──► model
```

- **Native, `apps/mobile/modules/tentacle-sensors/`.** This is an Expo module that copies `tentacle-speech`'s layout. It holds one `CBCentralManager`, owned by `SensorHub` with a restoration identifier, and a `SensorDriver` protocol:
  ```swift
  protocol SensorDriver {
    static var id: String { get }            // "polar" | "hrs"
    func matches(_ adv: Advertisement) -> Bool
    func connect(_ peripheral: CBPeripheral) async throws -> DeviceInfo
    var channels: [ChannelSpec] { get }      // what this device can stream
    func start(_ channel: ChannelKind, rate: Int?) async throws
    func stop(_ channel: ChannelKind) async
  }
  ```
  Drivers emit **normalised samples only** (below). Nothing above the driver knows "Polar".
  - `PolarDriver` wraps `PolarBleSdk` (SPM). It covers `hr`, `rr`, `ecg`, `acc`, `contact`, `battery`.
  - `HrsDriver` speaks GATT 0x180D / 0x2A37 directly. It covers `hr`, `rr` (when the strap sends RR) and `contact` (the sensor-contact bits), plus `battery` via 0x180F.
  - The JS bridge passes **batches** of samples (≤ 1 per second per channel for low-rate channels, one block per ECG/ACC packet). It never passes one event per sample.
- **Pure TS, `packages/core/src/sensors/`.** It is shared by the phone, the daemon and the TUI, like `core/src/voice/` (`voice-conversation.md:20`). It holds:
  - the sample model and its zod schemas (these live in `@tentacle/protocol`; core holds the logic);
  - zone computation;
  - the RR → HRV fold (RMSSD/SDNN over a window, artefact rejection);
  - the cadence fold from ACC;
  - the outbox reducer (seq, ack, retention, gaps);
  - the device registry reducer (`unpaired → pairing → paired(disconnected | connecting | streaming{channels}) → forgotten`);
  - the clock-offset estimator.
  All of it is React-free and unit-tested (§7 "logic lives in pure modules").
- **Phone app (`apps/mobile/src/`).** It adds:
  - a Settings section "Sensors": scan, pair, forget, the list of devices with written state, which computer receives the data (Owner Q2), and the privacy line;
  - a compact live view. It is reachable from the session header when a sensor is streaming, and also from Settings, so it works offline and without a session. It shows `152 bpm · Z3 tempo · contact ✓ · battery 80 %` and a sparkline. Zones are always written, and contact loss reads `no skin contact` with a glyph.
  - a recording toggle. "Recording" means streaming, plus the outbox, plus the gate's sensor hold.

#### 2. Sample model (one shape for every device)

```ts
// @tentacle/protocol  sensor.ts  (strip schemas, AGENTS §7)
SourceRef  = { device: DeviceId /* the phone, from the channel */, sensor: string /* stable per physical sensor: driver id + hardware id, e.g. "polar:A1B2C3D4", "hrs:<peripheral uuid>" */ }
SensorInfo = { sensor, driver: "polar" | "hrs" | string, name: line(64), model?: line(64), channels: ChannelKind[] }
ChannelKind = "hr" | "rr" | "ecg" | "acc" | "contact" | "battery" | string   // string: a newer phone's channel is kept, shown as unknown
Batch = {
  sensor: string, channel: ChannelKind,
  seq: number,              // per (sensor, channel), monotonic on the phone, survives app restarts (outbox state)
  t0: number,               // phone wall-clock ms of the first sample
  hz?: number,              // fixed-rate channels (ecg, acc): sample i is at t0 + i*1000/hz
  dt?: number[],            // event channels (hr, rr, contact, battery): ms offsets from t0
  v: number[] | number[][], // bpm | ms | µV | [x,y,z] mG | 0/1 | %
  gapBefore?: true,         // the phone dropped data before this batch (retention overflow, driver restart)
}
```

The values are typed per channel and validated with bounds: `hr` 20–250, `rr` 200–3000 ms. An out-of-range value is dropped by the core fold and counted. It is never "fixed".

#### 3. Wire surface `sensor/*` (all methods: additive, no bump)

| Method | Direction | Class / rule |
|---|---|---|
| `sensor/push {sentAt, sources: SensorInfo[], batches: Batch[]}` → `{acks: {sensor, channel, seq}[], window: {…}}` | phone → serve | **Device principal only** (the same gate as `connection.ts:525-535`). Synchronous append into `SensorStore`, no lock (P3). Bounded by the frame cap (8 MiB) and by a server-side per-call limit (e.g. ≤ 512 KB). |
| `sensor/state {}` → `{sources, acksHigh}` | phone → serve | After a (re)connect, the phone learns the daemon's high-water marks, so it re-sends only what the daemon lacks (dedup, F-3/F-4). |
| `sensor/capture {sensor, channel:"ecg", seconds}` | serve → phone | **S7, later.** The daemon asks the phone for an ECG snapshot. An older phone answers `MethodNotFound`, and the tool says "this phone cannot record ECG on request". |
| `sensors` (session/update) | serve → clients | **display**: the full state ("streaming · 152 bpm · 2 min ago"). It is free to add, and an older client shows `unsupported` once (`updates.ts:535`). It lets the TUI and the phone header show that the model *can* read sensors. Optional (S6). |

No `mandatory` or `blocking` kind is added, so this surface never needs a `protocol.d/` note.

#### 4. Daemon `SensorStore` (`packages/daemon/src/sensor-store.ts`)

- It is daemon-wide and keyed by `SourceRef`. Sensor data is **not session data**, so no session's log, sidecar or `history_replaced` ever carries it. AGENTS §7 "persist only the conversation" holds unchanged.
- **Bounded recent window, in memory (v1).** One ring per channel:
  - `hr`/`rr`/`contact`/`battery`: 12 h;
  - `acc`: 30 min raw plus a 1 Hz derived `cadence`/`movement` for 12 h;
  - `ecg`: the last 5 snapshots of ≤ 60 s each.
  - Limits are in samples, not time, so a misbehaving phone cannot grow the store. The defaults are proposed in Owner Q3.
- A daemon restart loses the window. The phone's outbox re-sends whatever it still retains (`sensor/state` → high-water 0). The source of truth for raw data is the phone. The daemon holds a cache for the model.
- **What *is* persisted:** a sensors tool's **result**, i.e. the summary the model read, because it is a `ChatMessage` like any tool output. This is the correct §7 behaviour, and it is called out to the owner (Owner Q5). Raw samples are never persisted daemon-side in v1.
- **Clock.** Each push carries the phone's `sentAt`. The daemon keeps `offset = min over the last N pushes of (recvAt − sentAt)` (NTP-lite, in core). Queries like "the last 10 min" are evaluated on phone time, `now − offset`. A skew above 2 s is reported in `sensor_status`, never silently corrected inside samples.

#### 5. Tools: the `sensors` group (`packages/tools/src/sensors.ts`)

Few tools, because token cost matters: `tool-toggles` exists because definitions eat context on qwen.

| Tool | What it returns |
|---|---|
| `sensor_status` | Sources, channels, last sample age, contact, battery, clock skew. |
| `sensor_read {channel, window, aggregate?}` | `hr`: avg/min/max/time-in-zone (zones from Owner Q7). `rr`: HRV (RMSSD, SDNN, artefact %). `acc`: cadence/movement. `respiration`: derived from RR (indicative). Every answer states its coverage ("54 of 60 s; 6 s no skin contact"). It never returns raw arrays beyond a small cap. A chart is the model's own `chart` call on the summary. |
| `sensor_ecg {seconds}` | **S7.** The latest snapshot, or a capture request to the phone. Its output carries the fixed line *"indicative only, not a diagnosis"*. Ectopic beats are reported as "possible irregular beats (n)". |

Registration and visibility:

- The tools are registered only when `options.sensors` is set (`serve` only, P4).
- The group is switchable as `sensors` (P6).
- Children never get it (P5).
- **"Off when no strap is paired"**: the tools stay registered (a turn's tool list must not churn on a BLE flap), but with no source ever seen, `tool-toggles`' effective state hides them (Owner Q6).

#### 6. Privacy

- **Remote model.**
  - **When the phone pairs its first sensor**, a one-time warning appears: *"Heart data goes to the model this computer uses. If that model is not on your computer, the provider receives it."*
  - **At the moment the `sensors` group becomes effective in a session whose model is not local**, a `context_note`-style display notice appears in the TUI and on the phone.
  - "Local" needs a definition (Owner Q8). The proposal is an explicit per-model `local: true` in config, rather than guessing from a loopback `baseUrl`, because an SSH tunnel makes loopback lie.
- **At rest.**
  - The phone's outbox is a file under the app's container with `NSFileProtectionCompleteUntilFirstUserAuthentication`. This is the strongest class that still lets the app write while the phone is locked during a run.
  - Retention: delete on ack, plus at most 24 h unacked.
  - The daemon writes nothing (v1).
- **Never to a pod** (P4, §7 "a pod is not trusted"). Health data in a pod would be "pod-supplied" and outside the identity boundary.

#### 7. Open points answered (the TODO's "Open for the eval")

- **Mac parity.**
  - The Mac has no strap. Parity means the **TUI reads what the phone sends**: a `serve` session driven from the Mac (`connect`) gets the same `sensors` tools (they run daemon-side), the same tool rows, and the `sensors` status line (S6).
  - A **local** Mac session (in-process worker) has no sensors, and `/tools` says why: *"sensors: phone data reaches `serve` only"*.
  - Mac BLE (CoreBluetooth on macOS with the same `HrsDriver`) is possible later as a new edge, not a redesign. It is not in v1 (Owner Q9).
- **Pods.** No sensor data in a pod session, ever. The data stays on `serve`. If the owner later wants a pod's agent to see heart data, the right shape is a laptop-side tool exposed to the pod session through the existing laptop-gated path, not shipping samples into the pod. Out of scope.
- **Battery budget.**
  - Targets, to be measured by S0 and then pinned in the README:
    - HR+RR streaming with upload: ≤ 5 %/h phone;
    - + ACC 25 Hz: ≤ 7 %/h;
    - ECG: on request only (S7), never continuous.
  - The levers, all implemented in the pure outbox:
    - **batch interval**: 10 s while a voice coach or a session screen is live, 60 s otherwise;
    - one push per interval for all channels;
    - phone-side reduction: ECG/ACC off unless asked, and ACC reduced to 1 Hz cadence/movement on the phone when the daemon has not asked for raw.
  - Cellular radio tail energy dominates, so batching matters more than payload size.
- **Location in v1 or later.** **Later, unless S0 fails** (Owner Q4). Location adds a permission, an App Review justification and a large battery cost. HR coaching does not need it. Pace and route are a real feature, but a second one. If S0 shows the link dies without it (and no voice mode), location moves into v1 as a real pace/route feature (2.5.4), never as a keep-alive.
- **Watch path (the H10's "2 BLE connections").**
  - The registry keys data by `(device, sensor)`, so a Watch edge is **a second device with its own drivers**, and the store needs no change.
  - If the phone and the Watch both stream the same strap, the daemon keeps both sources and the tools default to the **most recently active source per sensor id**. No merging, which avoids double-counting.
  - The "2 connections" claim is unverified (see External facts). S0 checks whether the Polar SDK connection and a 0x180D connection coexist.
  - A Watch app is Swift (watchOS) and would forward over the phone (WatchConnectivity) or over its own cellular link. That is a separate eval when the owner starts it.

#### 8. Slices (each is one branch, after promotion; order = dependency order)

| # | Slice | Type | Size | Blast | Suited |
|---|---|---|---|---|---|
| **S0** | **Spike (owner-assisted):** a throwaway dev build with `bluetooth-central` + the 0x180D read + a 10 s push to a logging endpoint. Measures the load-bearing assumption and records the numbers in this doc. No merge. | spike | S | contained (throwaway) | Opus + owner on device |
| S1 | **Protocol + pure core.** `@tentacle/protocol/src/sensor.ts` (the schemas, `sensor/push`, `sensor/state`); `packages/core/src/sensors/` (sample validation, outbox reducer, registry reducer, clock offset, zones, HRV, cadence folds); regenerate `protocol.json`. | feat | M | cross-module (new additive wire, no bump) | strong exec, standard review |
| S2 | **Daemon store + methods.** `sensor-store.ts` (rings, dedup by seq, high-water, limits), the device-principal handlers in `connection.ts`, the per-call limits. | feat | M | load-bearing (a new device-principal surface on the RPC peer; §7 "don't serialize") | Opus plan, **fresh-context review** |
| S3 | **The `sensors` tool group.** `packages/tools/src/sensors.ts` (`sensor_status`, `sensor_read`); `wiring.ts` registration on `options.sensors` (serve only); the deny-by-name in `subagent.ts`; the group name for `tool-toggles`. **Depends on feat/tool-toggles being merged.** | feat | M | load-bearing (the tool list the loop sends; the pod trust boundary) | Opus plan, **fresh-context review** |
| S4 | **Native module.** `modules/tentacle-sensors/` (`SensorHub`, `HrsDriver`, `PolarDriver`, restoration), its config plugin (`UIBackgroundModes: bluetooth-central`, `NSBluetoothAlwaysUsageDescription`; the single writer of those keys, merging with `audio` from P2b, never overwriting), the JS bridge with a **fake driver** for tests. | feat | M | load-bearing (a new background mode; App Review) | Opus plan, fresh-context review |
| S5 | **Phone outbox + upload.** The on-disk outbox (file protection), the foreground gate's **sensor hold** (`foreground-gate.ts`: `holdWhile(active)` beside `hold(ms)`), the uploader on the chosen computer's link, `sensor/state` resync. | feat | M | load-bearing (the gate is the ghost-attachment guard, `foreground-gate.ts:6-12`) | Opus plan, fresh-context review |
| S6 | **Phone UI + parity.** The Settings "Sensors" section (scan/pair/forget, written states), the live view (offline, written zones, sparkline), the privacy warning; the `sensors` display update + TUI/phone header line. Changelog fragment. | feat | M | cross-module | weaker model OK on the UI; standard review |
| S7 | **ECG on request.** `sensor/capture` (serve → phone), `sensor_ecg`, the snapshot ring, the "indicative" wording. | feat | S–M | cross-module | strong exec, standard review |
| S8 | **Threshold wake-up (optional).** A session-scoped rule ("wake me if HR > X for 60 s"), evaluated in `SensorStore` on append and fired through the scheduled-wake path (`wake-` turn). Rate-limited, and off when no turn-capable client is attached. | feat | M | load-bearing (it starts turns) | Opus plan, fresh-context review |

Order: S0 → (S1 → S2 → S3) ∥ (S4 → S5) → S6 → S7 → S8. S3 waits for `feat/tool-toggles`. S5 should land after, or together with, `voice-conversation` P2b. Both touch the gate and the plugin's `UIBackgroundModes`, so whichever lands second merges the key list, and the plugin test pins both.

### Files

The full list per slice is in the table. In dependency order, these are the files a promoted plan will touch:

1. `packages/protocol/src/sensor.ts` (new), `packages/protocol/src/methods.ts` (+3 method names, request schemas), `packages/protocol/src/updates.ts` (+`sensors` → `display`, S6), `packages/protocol/src/index.ts`, `packages/protocol/schema/protocol.json` (regenerated by `protocol:bump`, never by hand).
2. `packages/core/src/sensors/{sample,outbox,registry,clock,zones,hrv,cadence}.ts` (new).
3. `packages/daemon/src/sensor-store.ts` (new), `packages/daemon/src/connection.ts` (handlers beside `:525`), the `serve` host wiring that owns one `SensorStore`.
4. `packages/tools/src/sensors.ts` (new), `packages/cli/src/wiring.ts` (`options.sensors`, near `:761`), `packages/agent/src/subagent.ts` (deny list `:402-420`), the `tool-toggles` group table (wherever that task puts it).
5. `packages/client/src/remote-client.ts` (`sensorPush`, `sensorState`, and the `sensor/capture` handler, as with `pushRegister` `:1223`), `packages/client/src/mapping.ts` (the `sensors` update).
6. `apps/mobile/modules/tentacle-sensors/**` (new), `apps/mobile/app.json` (register the plugin; usage strings agreeing with it), `apps/mobile/src/foreground-gate.ts`, `apps/mobile/src/sensor-*.ts` (controller, outbox fs, settings), `apps/mobile/src/screens/*` (Settings section, live view).
7. `packages/tui/src/*` (the status line from the `sensors` update; `/tools` reason text).
8. Docs: `docs/feat/mobile-sensors.md` (this doc, promoted), `README.md` (battery numbers from S0), `changelog.d/mobile-sensors.added.md`.

### Failure modes

| # | Failure | Convergence |
|---|---|---|
| F1 | **Strap disconnects** (out of range, battery). | `SensorHub` reconnects with backoff, using CoreBluetooth's pending `connect` (it never times out, so the reconnect costs no battery). The registry shows `disconnected · since 14:02`. Samples resume with `gapBefore`. Tools report coverage, never interpolate. |
| F2 | **Skin contact lost** (the strap is still connected). | `contact=0` samples are kept. HR values during no-contact are flagged and excluded from aggregates. `sensor_read` says "6 s no skin contact". The live view shows the word and a glyph (colour-blind rule). |
| F3 | **Phone offline** (no cellular in a park). | The outbox keeps batches with seq. On reconnect, `sensor/state` returns the daemon's high-water, and the phone sends only `seq > high-water`, oldest first, ≤ 512 KB per call. **Dedup** happens on the daemon: `seq ≤ high-water` is ignored. Retention overflow (24 h or N MB) drops the oldest and marks `gapBefore`. That is never a silent drop: `sensor_status` shows "gap 13:10–13:25 (phone storage)". |
| F4 | **Relay drop / socket dies mid-push.** | The push has no ack, so the phone re-sends the same seqs. Dedup makes this idempotent. A partial apply is impossible because one call's batches are applied atomically in memory. |
| F5 | **iOS kills the app** (memory). | Restoration (`CBCentralManagerOptionRestoreIdentifierKey`) relaunches the app into the background with its subscriptions. The outbox seq state is on disk, so numbering continues. **Force-quit:** unverified (S0). The documented expectation is no relaunch, and the next launch shows "recording stopped at 14:31 (app was closed)". |
| F6 | **Two phones** paired to one `serve`. | Different `device` ids give different sources. `sensor_status` lists both. `sensor_read` defaults to the most recent active source per channel and names it in the answer. Two phones on **one strap**: different `(device, sensor)` keys, with the same rule. |
| F7 | **Clock skew** (the phone clock is wrong, or a time zone change mid-run). | Samples keep phone time. The daemon offset estimator maps "now" to phone time for queries. A skew > 2 s is reported in `sensor_status`. Monotonic seq, not time, drives dedup, so a clock jump cannot cause duplicates or losses. |
| F8 | **Bluetooth permission denied / BT off.** | The Settings section reads "Bluetooth is off for tentacle" with an "Open Settings" link. No scanning, no crash. The tools say "no sensor connected". |
| F9 | **Location denied** (only if Q4 brings location in). | HR is unaffected. Pace/route are absent, with a written notice. |
| F10 | **A pod session.** | No `options.sensors`, so no tools. `/tools` explains why. Nothing about sensors goes to a pod. |
| F11 | **Version skew: the phone is newer than `serve`.** | `sensor/push` gets `MethodNotFound`, and the phone shows "update tentacle on <computer> to receive sensor data" while the outbox keeps recording locally. **`serve` newer than the phone:** the daemon never calls `sensor/capture` unless the phone listed the capability. An older TUI shows the `sensors` display update as `unsupported` once, and tool rows render generically. |
| F12 | **Malicious or buggy phone floods `sensor/push`.** | Device principal only; per-call size cap; per-channel ring caps; a rate limit per device. Values out of physiological bounds are dropped and counted. The store can never grow unbounded. |
| F13 | **Daemon restart.** | The window is lost (memory only). The phone's `sensor/state` sees high-water 0 and re-sends what it retains (≤ 24 h). The model sees a re-filled window, with gaps only where the phone also dropped data. |
| F14 | **BLE flap during a turn.** | The tool list does not change mid-turn (the tools stay registered). The tool answers "no data since 14:02", never an error that aborts the turn. |
| F15 | **Remote model, the user unaware.** | Warnings at pairing and at the group's activation in a session (Design §6). The tools never run without the group being effective. |
| F16 | **Gate sensor hold leaks** (recording stopped but the socket stays held). | `holdWhile` is tied to the recording state in the pure controller. Stop, an error or app termination releases it. A test pins "stop ⇒ the next background suspends". |

### Tests

**Deterministic, AI-free (in `bun test`):**

- **Core** (`packages/core/test/sensors/*.test.ts`):
  - outbox reducer: seq monotonic across restart, ack trims, retention overflow sets `gapBefore`, resend after a lost ack is idempotent;
  - registry transitions;
  - clock offset under jitter and under a jump;
  - zones;
  - HRV against **recorded RR streams** (fixtures from S0's log, plus a published RR sample with known RMSSD);
  - artefact rejection;
  - cadence from a recorded ACC fixture;
  - every bound (empty window, a single sample, all-no-contact).
- **Protocol:** the schemas accept and strip unknown fields; `json-schema.test.ts` shows no drift; `sensors` is `display` in `UPDATE_CLASS`.
- **Daemon** (`sensor-store.test.ts`, `connection` tests):
  - a `token`/`pairing` principal is refused (mutation check: remove the gate, and the test fails);
  - dedup by seq; ring caps; per-call limit;
  - `sensor/push` does not wait on a running `session/prompt` (the same style as the existing concurrency tests).
- **Tools:**
  - `sensor_read` coverage text with gaps and no-contact;
  - the tools are **absent** when `options.sensors` is not passed (pod/worker);
  - a child never sees them (mutation: drop the deny entry, and the test fails);
  - a disabled `sensors` group never reaches the model (through `tool-toggles`' own seam).
- **Mobile JS** (`apps/mobile/test/`):
  - a **fake driver** replays recorded streams through the bridge interface: live view model (written zone text, contact word), uploader + outbox against a fake link (drop, reconnect, `MethodNotFound`);
  - the gate's `holdWhile` (suspend while held keeps the channel; release then suspend closes it);
  - the plugin writes `bluetooth-central` and keeps `audio` when both are present.

**Needs the device (owner-assisted, results pasted into the feat doc):**

- S0 (the load-bearing run);
- per slice S4/S5: pairing the real H10 and a generic 0x180D strap;
- a 60-min locked outdoor run with numbers (gaps, battery %/h);
- iOS memory-kill restoration (Xcode "simulate memory warning" / `kill -9` under debug);
- force-quit behaviour;
- Low Power Mode;
- S7: ECG capture while running.

None of this can run in CI, and the docs say so.

### Owner questions

1. **Start with spike S0 before any slice?** It is a throwaway dev build, owner-assisted outdoors: a 60-min locked run measuring the background BLE → relay path. *Recommendation: yes.* Everything rests on it, and it costs about half a day plus one run.
2. **Which computer receives the sensor data?** *Recommendation: one `serve` chosen in the phone's Settings → Sensors* (default: the computer the phone last attached to). It is never broadcast to every paired computer, so health data goes to one place.
3. **The daemon's recent window: memory only, with HR/RR 12 h, ACC 30 min raw (12 h derived), and the last 5 ECG snapshots?** *Recommendation: yes, memory only in v1.* The phone is the raw store. A daemon-side on-disk history is a later decision.
4. **Location (pace/route) in v1?** *Recommendation: no, later.* It flips to v1 only if S0 shows the link does not survive the background without it (and no voice mode is running). It would then come in as a real pace/route feature.
5. **Tool results persist like any tool output.** A `sensor_read` summary becomes part of the session log (`<uid>.jsonl`, on the laptop and on `serve`). Accept? *Recommendation: yes.* It is the §7 rule unchanged, and the alternative (scrubbing tool results) breaks resume. Raw samples are never persisted daemon-side.
6. **The `sensors` group default:** *Recommendation: off by default in config. Once the owner turns it on, it becomes effective only while some source has been seen on this `serve`.* The user opts in to health data once, and the turn's tool list never churns on a BLE flap.
7. **HR zones: from what?** *Recommendation: a max-HR value set in phone Settings, with the 5-zone % split* (the user can override it). It is stored on the phone, sent with `SensorInfo`, and used identically by the live view and the tools.
8. **What counts as a "local" model for the privacy warning?** *Recommendation: an explicit per-model `local: true` in config.* Absent means remote, so the warning shows. A loopback `baseUrl` is not trusted, because of SSH tunnels.
9. **Mac BLE in v1?** *Recommendation: no.* Mac parity is "the TUI reads and shows what the phone sends". A Mac `HrsDriver` edge is a later task.
10. **Build order relative to `feat/voice-conversation`:** *Recommendation: S0 now; S1–S3 after `feat/tool-toggles` merges; S4–S5 after voice-conversation P2b lands* (the shared gate and `UIBackgroundModes` key). The coach use case needs both anyway.
11. **Threshold wake-up (S8): build it in this umbrella or park it?** *Recommendation: park it until the coach has been used on real runs.* It starts turns, which is load-bearing, and a voice coach that asks "how am I doing" may make it unnecessary.

### Owner answers

- **Q8 (2026-12-07):** the config changed since this eval (feat/model-providers: `providers.<name>{baseURL|provider, …}`). The privacy warning shows **by default only for models served by the `anthropic` and `openai` providers** (the cloud ones); every other provider (local servers, a home `serve`) gets no warning by default. Not decided by `local: true` or by a loopback `baseUrl`. (Overridable per provider in config — the plan sets the exact key.)
- **Order, revised by the owner 2026-12-07:** S4–S5 NO LONGER wait for voice-conversation P2b — they start as soon as the S0 spike passes. Whichever of S4/S5 and P2b lands second adapts the shared `UIBackgroundModes` line and the foreground gate (`holdWhile(active)` beside `hold(ms)`). S0 stays the gate: if it fails (e.g. location needed to survive the background), S4–S5 are re-planned first.
- **Q1–Q7, Q9–Q11 (2026-12-07): as recommended** — S0 spike first; data to ONE `serve` chosen in phone Settings; daemon window memory-only (HR/RR 12 h, ACC 30 min raw, last 5 ECG); no location in v1; tool results persist like any tool output; `sensors` group off by default, effective only once a source was seen; HR zones from a phone-set max HR; no Mac BLE in v1; order S0 now, S1–S3 now (tool-toggles merged fb644eb4), S4–S5 after voice-conversation P2b; S8 parked.

### Implementation — S4

*— claude-opus-5-5, 2026-12-26*

> **Slice:** `feat/mobile-sensors-native` · **Size:** M (one new Expo module + one plugin + two TS seams; with `PolarDriver` it becomes L, see Q12) · **Blast:** load-bearing (a new iOS background mode, App Review 2.5.4, the app's first CoreBluetooth code) · **Suited:** Opus executes; **mandatory fresh-context Review**. · **Changelog:** none (S6 makes it user-visible).

Verified against `main` at `8ab2df0fd` (2026-12-26). Line numbers are from that tree.

#### Load-bearing assumption

**ONE `CBCentralManager`, created by native code with a restoration identifier and independent of the JS runtime, keeps the strap's 0x2A37 notifications flowing while the app is backgrounded and locked, and hands them to JS through a bounded native buffer, so no sample needs JS to be running at the instant it arrives.**

- The background half is proven on the owner's phone by S0 (Execution, *S0 spike*): 2537 of 2548 samples in background, max gap 2.5 s, one process for 42.5 min, no suspension (tick gaps ≤ 5.3 s).
- The restoration half (memory kill → relaunch into background with the subscription) is **not** proven: S0 never saw a kill. It is S4's device check (Tests, *on the device*), not an assumption the design may lean on silently. If restoration fails on the device, the design does not change: the next foreground launch reconnects (S0's `poweredOn` path), and the gap is reported as `gapBefore`.

#### Preconditions (verified)

- **Expo module layout.** A local module is `apps/mobile/modules/<name>/{expo-module.config.json, ios/*.swift, ios/<Name>.podspec, README.md}`; the config lists `apple.modules` (`modules/tentacle-speech/expo-module.config.json:1-6`); the podspec targets iOS 18.0 and depends on `ExpoModulesCore` only (`ios/TentacleSpeech.podspec:9,14,17`), matching `deploymentTarget: "18.0"` (`app.json:52`). Four modules exist today: `tentacle-clock`, `-pq`, `-preview`, `-speech`. None uses CoreBluetooth (`grep -rn CoreBluetooth apps/mobile/src apps/mobile/modules` → nothing).
- **AppDelegate hook for restoration.** Autolinking reads `apple.appDelegateSubscribers` from a module's `expo-module.config.json` (`expo-modules-autolinking` 58.0.14, `build/platforms/apple/apple.js:146`); the base class is `BaseExpoAppDelegateSubscriber` + `ExpoAppDelegateSubscriberProtocol` (`expo-modules-core` 58.0.24, `ios/AppDelegates/ExpoAppDelegateSubscriber.swift:7-25`). No module in the app uses one yet.
- **Config plugins.** The only local plugin is `modules/tentacle-speech/app.plugin.js:9-18`: a plain function that spreads `config.ios.infoPlist` and adds its key; registered at `app.json:79`; tested by importing it (`test/pairing-guards.test.ts:245-264`). Usage strings shared by two plugins must agree (P4, `app.plugin.js:3-5`).
- **No `UIBackgroundModes` today, and a test says so.** `app.json:35-40` (the whole `infoPlist`) has none; `test/voice-wiring.test.ts:110-114` ("F6: no background audio") asserts `app.json` does not contain the string. That test reads only `app.json`, so a plugin-written key would pass it vacuously (see Files).
- **voice-conversation P2b is not built.** No `BackgroundAudio.swift` / `NowPlaying.swift` in `modules/tentacle-speech/ios/` (it holds `AnalyzerEngine`, `RecognizerEngine`, `SpeechCore`, `TentacleSpeechModule`); `TODO.md:91` lists the phone slices as open. Its plan writes `UIBackgroundModes: audio` from the **speech** plugin (`docs/feat/voice-conversation.md:249`). So two plugins will write the same array: each must **append its own entry**, never assign the array.
- **One native seam per feature.** A structural port with no native import (`src/speech-native.ts:1-9`) and ONE file calling `requireOptionalNativeModule` (`src/speech-native-expo.ts:1-11`, null on a build without the module), pinned by `test/voice-wiring.test.ts:84-96` and `:98-108` (module name, config and Swift `Name(...)` agree). `src/pq-native-expo.ts:11-14` is the same shape.
- **Swift logic is tested on macOS against shared fixtures.** `apps/mobile/native-tests/PushCoreTests/Package.swift` compiles a module's Foundation-only core through a `Sources/<Core>` symlink (`ClockCore` ← `modules/tentacle-clock/ios/ClockCore`, `PqCore` ← `modules/tentacle-pq/ios/PqCore`) against fixtures under `apps/mobile/test/fixtures/`; run by `bun run test:swift` (`package.json:43`), macOS only, outside `bun run check`.
- **The pure core S4 feeds already exists (S1).** `reduceRegistry` and `RegistryEvent` (`packages/core/src/sensors/registry.ts:33-74`, with "a late BLE callback after `forget` … returns the SAME state plus `ignored: true`", `:8-11`); the outbox's `AppendInput` / `append` (`outbox.ts:36, 153`); `validateBatch` (`sample.ts:57`); the wire shapes `SensorInfo`, `SensorBatch` with `dt` for event channels, and the id rule `"<driver>:<hardware id>"` (`packages/protocol/src/sensor.ts:39-90`).

#### Design

1. **Native, `apps/mobile/modules/tentacle-sensors/`** (copies `tentacle-speech`'s layout).
   - `SensorHub` (singleton) owns the app's **only** `CBCentralManager`, created on the main queue with `ShowPowerAlert: false`, plus `CBCentralManagerOptionRestoreIdentifierKey` = one constant **only when the running bundle declares `bluetooth-central`** (rev 2, F-S4-17: `Bundle.main` `UIBackgroundModes` read at run time; without it the central is created without the restore key, foreground only). It is created **lazily**: on the first JS call that needs Bluetooth (`state()` with `ask: true`, `scan`), or at launch by the AppDelegate subscriber when (a) the launch options carry `UIApplication.LaunchOptionsKey.bluetoothCentrals`, or (b) a persisted "has paired sensors" flag is set. Never otherwise: creating a central is what shows the iOS Bluetooth prompt, which must follow a user action (F-S4-2).
   - `SensorDriver` protocol (as in Design §1) with ONE driver in S4: `HrsDriver` (0x180D/0x2A37 notify, 0x180F/0x2A19 read + notify when offered). `PolarDriver` is Q12.
   - `SensorCore/` (Foundation only, no CoreBluetooth): the 0x2A37 parser (uint8/uint16 HR, contact bits → `contact` only when "supported", energy skipped, RR in 1/1024 s → ms, truncated → nil), the 0x2A19 parser, and the **batcher**: per `(sensor, channel)` a bounded ring (default 900 samples ≈ 15 min at 1 Hz) that emits event-channel batches `{t0, dt[], v[]}` and counts drops; a flush after a drop marks `gapBefore`. This is the S0 spike's parser hardened; the spike's six hand-built cases become the fixture.
   - **Scan** only in the foreground, filtered on `[180D]` (a background scan needs a service filter anyway; the filter also keeps unrelated devices out of the list). **Connect** keeps a pending `connect` after every disconnect and on `poweredOn` (S0's path: in background the link was back 1.9 s after the `disconnected` event, with a data gap of 8.5 s, F-S4-6; no `EnableAutoReconnect` option).
   - **Restoration:** `willRestoreState` re-adopts the peripherals, re-sets their delegate, and re-enables 0x2A37 notify if it is off. Paired peripheral identifiers and the recording flag live in the module's own `UserDefaults` suite (local only; the identifier is a per-install UUID, never sent except as the `hrs:<uuid>` sensor id S1 already defines).
   - **Delivery to JS:** one `batches` event at most every `flushMs` — 1000 ms while the app is active (the live view), 10 000 ms in the background — plus `drain()` for a JS runtime that starts late (a restoration relaunch). Never one event per sample (Design §1).
   - **RR timing (rev 1).** HRS carries no sensor time. All RR values of one notification (1–3 in S0) get the notification's arrival offset as their `dt`, in the order the strap sent them. No beat time is reconstructed: the HRV fold uses the RR sequence, not the timestamps.
   - **`lastSampleAt` (rev 1)** is kept in memory and written to `UserDefaults` only on entering the background, on a disconnect, and at most every 30 s while recording. Never at 1 Hz.
   - **Threading (rev 1, F-S4-14).** The main queue is the one owner of all `SensorHub` state.
   - The native side **decides nothing** beyond BLE mechanics: no zones, no folds, no retention policy, no upload (S5).
2. **Expo glue `TentacleSensorsModule`**, `Name("TentacleSensors")`. Functions, all `AsyncFunction(…).runOnQueue(.main)`: `state({ask})` → `{bluetooth: "on"|"off"|"resetting"|"unsupported"|"unauthorized", auth: "granted"|"denied"|"restricted"|"undetermined", restored: boolean, background: boolean}` (`background`: the bundle declares `bluetooth-central`, rev 2), `scan(on)`, `pair(peripheralId)`, `forget(sensor)`, `setRecording(on)`, `drain()`. Events: `state`, `discovered {peripheralId, name, rssi, services}`, `link {sensor, kind, reason?}`, `info {SensorInfo}`, `batches {batches[], dropped}`.
3. **AppDelegate subscriber `TentacleSensorsAppDelegate`** (registered in `expo-module.config.json` `apple.appDelegateSubscribers`): in `didFinishLaunchingWithOptions` it instantiates `SensorHub` under the conditions in 1, so the central with the same restore id exists before iOS delivers restored state.
4. **Config plugin `modules/tentacle-sensors/app.plugin.js`** — the single writer of `NSBluetoothAlwaysUsageDescription` and of the `bluetooth-central` entry. It appends `bluetooth-central` to `UIBackgroundModes` (creating the array if absent), de-duplicates, and keeps every other entry and its order. It writes no `bluetooth-peripheral`, no `location`, no `NSBluetoothPeripheralUsageDescription` (pre-iOS-13). *Rev 1, the App Review gate (F-S4-1):* the `bluetooth-central` entry is written only when `SENSORS_SHIPPABLE` (exported, `false` until S6) is `true` or `process.env.TENTACLE_SENSORS_DEV === "1"` at prebuild. The usage string is written always. String: *"tentacle connects to your heart-rate strap to record your workout, also while the iPhone is locked"* (App Review wording, F-S4-1).
5. **JS seams (`apps/mobile/src/`).**
   - `sensor-native.ts`: the structural `SensorPort` (types only, no native import).
   - `sensor-native-expo.ts`: the ONE `requireOptionalNativeModule("TentacleSensors")`; null on Android or an older build ⇒ the feature is absent (S6 hides it).
   - `sensor-bridge.ts`: **pure**, React-free. Maps port events to `RegistryEvent`s (`reduceRegistry`). It maps `batches` to S1's `AppendInput`. *Rev 1:* `validateBatch` (`sample.ts:57`) only counts out-of-range values and takes a `SensorBatch` with `seq`. So the bridge filters `v` and `dt` **together**, index by index, with `inBounds` (`sample.ts:44`, no second bounds table), and counts what it drops. It keeps `gapBefore` even when the result is empty, and the fixed `append` (F-S4-15) holds the marker for the next batch. It never "fixes" a value. It maps `state` to a written status key (`"bluetooth-off"`, `"permission-denied"`, `"background-off"` (rev 2), …) that S6 renders. S5's outbox consumes the `AppendInput`s; S4 only proves they are produced.
   - `test/fake-sensor-port.ts`: the **fake driver**, a `SensorPort` that replays a scripted stream (synthetic RR/HR series and lifecycle events), driven by `tick()`, no timers.

#### Files (dependency order)

0. *Rev 1:* `packages/core/src/sensors/outbox.ts:177` (an empty `append` with `needsGap` sets `pendingGap[key]`) and `packages/core/test/sensors/outbox.test.ts` (its red test). This is the only change outside `apps/mobile`, and it is the F-S4-15 fix.
1. `apps/mobile/modules/tentacle-sensors/{expo-module.config.json, app.plugin.js, README.md}` — new.
2. `apps/mobile/modules/tentacle-sensors/ios/{TentacleSensors.podspec, TentacleSensorsModule.swift, TentacleSensorsAppDelegate.swift, SensorHub.swift, SensorDriver.swift, HrsDriver.swift, SensorCore/SensorCore.swift}` — new. Podspec adds `s.frameworks = 'CoreBluetooth'`.
3. `apps/mobile/native-tests/PushCoreTests/{Package.swift (+ target SensorCore), Sources/SensorCore (symlink), Tests/PushCoreTests/SensorCoreTests.swift}` + `apps/mobile/test/fixtures/hrm-2a37-v1.json` — new/changed.
4. `apps/mobile/app.json` — register `./modules/tentacle-sensors/app.plugin.js` (after the speech plugin).
5. `apps/mobile/src/{sensor-native.ts, sensor-native-expo.ts, sensor-bridge.ts}` — new.
6. `apps/mobile/test/{fake-sensor-port.ts, sensor-bridge.test.ts, sensor-plugin.test.ts, sensor-wiring.test.ts}` — new; `apps/mobile/test/voice-wiring.test.ts:110-114` — changed: F6 now runs **every local plugin in `app.json` order** (rev 1, Tests), instead of reading only `app.json`'s text, which would no longer test anything.
7. This doc (Execution / Review).

No protocol, daemon, client, cli or tui file changes. No `protocol.d/` note. `SENSORS_SHIPPABLE` is flipped by S6, not here.

#### Failure modes

| # | Failure | Convergence |
|---|---|---|
| F-S4-1 | **App Review rejects `bluetooth-central`** (2.5.4: a background mode needs a user-visible feature that uses it). | *Rev 1: the gate is in the config.* The repo has no scripted store-build path (no `xcodebuild`/`archive`/`eas` in `scripts/` or `apps/mobile/scripts/`), so the gate lives in the plugin the archive's prebuild runs. The plugin writes the `bluetooth-central` entry only when its exported `SENSORS_SHIPPABLE` is `true`, or when the prebuild sets `TENTACLE_SENSORS_DEV=1` (the dev build for the device checks). `SENSORS_SHIPPABLE` is `false` in S4, and **S6 flips it** in the same commit that adds the Settings section. A store build cut from `main` before S6 therefore declares no Bluetooth background mode. `NSBluetoothAlwaysUsageDescription` is written always: the binary links CoreBluetooth, and a missing purpose string is an upload rejection (ITMS-90683); a purpose string with no prompt is harmless. Pinned by `sensor-plugin.test.ts` (both states). The review note, written at S6, names the feature ("records a workout from a Bluetooth heart-rate strap while the phone is locked; data goes to the user's own computer"). No `location`, no `audio` added for keep-alive (Q4 stays "no": S0 needed neither). |
| F-S4-2 | **Permission undetermined / denied / restricted / revoked.** | The central is never created at launch for a user who never paired (Design 1), so the prompt appears only after "Search" (S6). `denied`/`restricted` ⇒ `state` reports it, no scan is attempted, the bridge yields `permission-denied` (S6 shows the word + an "Open Settings" link, F8). *Rev 1:* a permission **revoked in Settings** makes iOS terminate the app, and it is not relaunched for Bluetooth. That is the force-quit path (F-S4-5): the next launch reads the persisted `recording` flag and `lastSampleAt`, finds `auth` now `denied`, and reports `disconnected{since: lastSampleAt, reason: "permission-revoked"}`. Recording stays requested, and resumes on its own once access is granted and the app is opened. |
| F-S4-3 | **Bluetooth off / resetting / unsupported.** | `poweredOff` ⇒ links reported `disconnected{reason: "bluetooth-off"}`, pending connects are dropped by iOS; on `poweredOn` the hub re-issues `connect` for every paired id (S0's path). `resetting` ⇒ wait, no new central. `unsupported` ⇒ the feature is absent. No system power alert (`ShowPowerAlert: false`); the written state replaces it. |
| F-S4-4 | **Memory kill** (restoration). | Relaunch into background ⇒ the subscriber recreates the central with the same restore id ⇒ `willRestoreState` re-adopts and re-subscribes ⇒ samples buffer natively until JS calls `drain()`. Unproven on the device (S0 saw no kill): a device check below. If it fails, the next launch reconnects and the batcher marks `gapBefore`. |
| F-S4-5 | **Force-quit.** | Documented: iOS does not relaunch a force-quit app for Bluetooth. Untested in S0. The hub persists `lastSampleAt`; the next launch reports `disconnected{since, reason: "app-closed"}` so S6 can write "recording stopped at 14:31 (app was closed)". Device check below records what really happens. |
| F-S4-6 | **Strap disconnect** (range, battery, CB timeout). | Seen once in S0, outside the run: a CBError 6 timeout in background. The pending `connect` restored the link 1.9 s after the event, but the **data gap was 8.5 s**, because the supervision timeout hides the first 6.7 s. Registry `disconnected → connecting → streaming`; the first batch after the reconnect carries `gapBefore`. Tests and tools measure the gap from the last sample before it, never from the `disconnected` event. |
| F-S4-7 | **JS not running or slow** (restoration relaunch, JS busy). | The native ring is bounded (900 samples per channel); overflow drops the oldest, counts it, and the next emitted batch carries `gapBefore` + `dropped`. Never unbounded memory, never a silent drop. |
| F-S4-8 | **Late callback after `forget`.** | Native cancels the connection and removes the id first; a callback already queued reaches the bridge, and `reduceRegistry` ignores it (`registry.ts:8-11`). |
| F-S4-9 | **A strap without RR or without contact bits.** | No `rr` batch / no `contact` channel in `SensorInfo.channels`; never a fabricated `0`. |
| F-S4-10 | **Malformed notification** (truncated, odd RR byte). | The parser returns nil or drops the trailing byte (fixture cases); counted, never crashes. |
| F-S4-11 | **A second `CBCentralManager`** (a later driver or SDK creating its own). | S4 pins exactly one `CBCentralManager(` in the module and one restore id (source test). Q12 is where a second one could come from. |
| F-S4-12 | **Battery** (S0: 21 %/h with 19 unlock events, see Execution). | S4 adds no per-sample JS work: background delivery is one event per 10 s. The honest number is S5's measurement with a baseline. |
| F-S4-13 | **Version skew.** | A build without the module ⇒ `requireOptionalNativeModule` null ⇒ feature absent. No wire change in S4. |
| F-S4-14 | **Data races on `SensorHub` state** (rev 1). The delegate callbacks, the flush timer, `drain()`, the Expo function bodies (which run on `expo.modules.AsyncFunctionQueue` by default, `expo-modules-core` 58.0.24 `AsyncFunctionDefinition.swift:20, 142`) and `willRestoreState` (which may arrive before JS exists) all touch the rings and the registry. | **One owner: the main queue.** The central is created with `queue: .main`. The flush timer is a main-queue `DispatchSourceTimer`. Every module function is an `AsyncFunction(…).runOnQueue(.main)`, as `TentacleSpeechModule.swift:45` already does; there is no synchronous `Function`, whose body runs on the JS thread. Every `SensorHub` entry point starts with `dispatchPrecondition(condition: .onQueue(.main))`. Pinned by `sensor-wiring.test.ts`. |
| F-S4-15 | **A reported gap lost silently** (rev 1, review finding 8). This is a real S1 core bug, shown by execution: `append(s, {…, v: [], dt: [], gapBefore: true})` leaves `pendingGap` empty, so the next batch has no `gapBefore`. `outbox.ts:159-177` stores the marker only when it was already pending, contrary to its own comment at `:175-176`. | **Fixed in core, in this branch.** `append` sets `pendingGap[key] = true` when `needsGap` and no chunk was queued, with its own red test in `packages/core/test/sensors/outbox.test.ts`. The bridge always passes `gapBefore` through, even when filtering empties `v`. |
| F-S4-17 | **A restorable central in a bundle without `bluetooth-central`** (rev 2, review R2-1). With the gate off (`SENSORS_SHIPPABLE` false, no `TENTACLE_SENSORS_DEV`), CoreBluetooth raises `NSInternalInconsistencyException` ("State restoration of CBCentralManager is only allowed for applications that have specified the bluetooth-central background mode") on the first central created with a restore key. That would crash a pre-S6 store build, or a dev build made without the env, on `state({ask:true})`, `scan`, or a stale "has paired" flag. | The hub reads `Bundle.main.object(forInfoDictionaryKey: "UIBackgroundModes")` once, at run time. The restore key is passed **only** if the array contains `bluetooth-central`. Otherwise the central is foreground-only: `state` reports `background: false`, the bridge yields the written key `"background-off"` ("recording works only while tentacle is open"), and the AppDelegate subscriber creates nothing at launch, since there is no restoration to receive. The plist and the code can therefore never disagree in a way that crashes. |
| F-S4-16 | **The H10 reports no skin contact over 0x180D** (rev 1, S0: `null` in 2548/2548). | `contact` is not listed in `SensorInfo.channels`, and no `0` is ever fabricated (F-S4-9). S6 writes "contact: not reported by this strap", and `sensor_read` omits the no-contact part of its coverage line. The device check logs the raw flags byte to settle whether the H10 omits the bits. Q12 carries the cost. |

#### Tests

Each new test is written first and shown **red** on the tree without the module (capability missing, §9), then green. *Rev 1:* red by absence does not prove a property, so every test file below also names the **mutations** that must turn it red. Each is applied once, seen red, and reverted, and the result is recorded in Execution.

- **Swift, `bun run test:swift`** (`SensorCoreTests.swift` against `test/fixtures/hrm-2a37-v1.json`): uint8 and uint16 HR; contact not-supported / supported-off / on; energy + RR; truncated packet; odd trailing RR byte; 0x2A19 battery; batcher: `dt` offsets from `t0`, ring overflow ⇒ `dropped` + `gapBefore` on the next batch, flush cadence. Fixture values are synthetic (no data from the owner's run).
- **`sensor-bridge.test.ts`** with `FakeSensorPort` (`tick()`-driven, no sleeps): scan → pair → `info` → streaming registry; batches → `AppendInput`s that pass `validateBatch`; an out-of-bounds HR dropped and counted; disconnect ⇒ registry `disconnected`, next batch `gapBefore`; `bluetooth-off`, `permission-denied`, `restricted` status keys; `restored: true` with a paired id ⇒ `connecting` without a scan; a batch after `forget` ⇒ ignored; an unknown channel kept. *Rev 1 cases:*
  - a native batch with `gapBefore` whose values are ALL out of bounds ⇒ nothing queued now, and the next non-empty batch carries `gapBefore` (F-S4-15);
  - `v` and `dt` stay aligned after filtering (drop the 2nd of 3 values ⇒ the 2nd `dt` goes too);
  - several RR values in one notification share one `dt`, in order;
  - a strap that never reports contact ⇒ no `contact` channel, never `0` (F-S4-16);
  - a relaunch with `recording` persisted and `auth: denied` ⇒ `disconnected{reason: "permission-revoked", since: lastSampleAt}`.
  *Mutations:* drop the `gapBefore` propagation; skip the registry's `ignored` handling after `forget`; stop counting out-of-bounds values; filter `v` without `dt`; route `restored: true` through a scan. Each must turn a named case red.
- **`packages/core/test/sensors/outbox.test.ts` (rev 1):** an empty `append` with `gapBefore: true` ⇒ the next non-empty append's first batch has `gapBefore`. It is red on today's `outbox.ts:177` (shown by `.tentacle/tmp/mobile-sensors-s4-review/gap.ts`: `pendingGap {}`, next `gapBefore undefined`) and green after the fix.
- **`sensor-plugin.test.ts` — pins the key list.** Plugin on `{}` ⇒ `UIBackgroundModes` = `["bluetooth-central"]`; on `["audio"]` ⇒ `["audio", "bluetooth-central"]` (P2b's future entry kept, order kept); run twice ⇒ no duplicate; other `infoPlist` keys kept; `NSBluetoothAlwaysUsageDescription` set; never `bluetooth-peripheral`, `location`, `NSBluetoothPeripheralUsageDescription`. Plus: the plugin is registered in `app.json`; `expo-notifications` keeps `enableBackgroundRemoteNotifications: false` (`app.json:90`), so no other plugin adds a mode. Mutation check: make the plugin assign `["bluetooth-central"]` ⇒ the `audio` case fails. *Rev 1, the App Review gate:*
  - with `SENSORS_SHIPPABLE` false and no env ⇒ no `bluetooth-central`, usage string present;
  - with `TENTACLE_SENSORS_DEV=1` ⇒ the entry is present;
  - `SENSORS_SHIPPABLE === false` is asserted as such, so flipping it is a visible S6 diff that changes this test.
  *Mutation:* ignore the gate ⇒ the first case fails.
- **`sensor-wiring.test.ts`** (source pins, the `voice-wiring` pattern): only `sensor-native-expo.ts` names `"TentacleSensors"`; `expo-module.config.json` lists the module and the subscriber, and the Swift `Name(...)` agrees; exactly one `CBCentralManager(`, and the restore-id key appears **only inside the branch guarded by the `UIBackgroundModes` / `bluetooth-central` check** (rev 2, F-S4-17; *mutation:* pass the key unconditionally ⇒ red), and the AppDelegate subscriber returns early under the same check; the scan passes a `180D` filter; no `polar` / `Polar` outside driver files (device-agnostic rule); no `audio` or `location` key in the plugin. *Rev 1, threading (F-S4-14):*
  - every `AsyncFunction(` in `TentacleSensorsModule.swift` is followed by `.runOnQueue(.main)`, and there is no synchronous `Function(`;
  - the central is created with `queue: .main`;
  - every public `SensorHub` method begins with `dispatchPrecondition(condition: .onQueue(.main))`.
  *Mutation:* delete one `.runOnQueue(.main)` ⇒ red.
- **`voice-wiring.test.ts` F6** reworked (rev 1). It runs **every local plugin (`./…`) of `app.json`, in its order**, on an empty config, twice: once by default and once with `TENTACLE_SENSORS_DEV=1`. It asserts that `audio` is absent in both runs, and that `bluetooth-central` is absent by default and present with the env. It also runs the **speech plugin on `{UIBackgroundModes: ["bluetooth-central"]}`** and asserts the entry survives. That pins the reverse order today, so an assigning P2b speech plugin fails this test whichever order the plugins are registered in. *Mutations:* append `audio` in the sensors plugin; make the speech plugin assign `UIBackgroundModes = ["audio"]`. Each ⇒ red.
- **Journey test:** none in S4 (one client, no second principal). The umbrella journey (phone records → `serve` → `sensor_read`) is S5's, built on `FakeSensorPort` + the real daemon store.
- **On the device (owner-assisted, recorded in Execution):** the dev build is prebuilt with **`TENTACLE_SENSORS_DEV=1`** (rev 2: without it the build has no `bluetooth-central` and records only in the foreground, F-S4-17). Once, on a build **without** the env: tap Search ⇒ no crash, `background-off` shown. Then: pair the H10 through the real module; a 10-min locked run whose gaps match S0; Bluetooth off/on mid-run; permission denied then granted; a memory kill (kill under the debugger with the strap streaming) ⇒ restoration or not, written down; a force-quit ⇒ what the next launch says. A generic 0x180D strap if the owner has one. *Rev 1 additions:*
  - log the **raw 0x2A37 flags byte** from the H10, with the strap worn and then taken off, to settle contact (F-S4-16);
  - **revoke Bluetooth** in Settings while recording, then reopen the app ⇒ the `permission-revoked` line;
  - measure the data gap of a disconnect from the last sample (F-S4-6);
  - record the iOS version.

#### Owner question Q12 — `PolarDriver`: S4 or S7?

S0 showed that the H10 advertises 0x180D (plus Polar's `FEEE`), and that 0x180D alone delivered HR and RR on **every** sample (2548/2548). *Rev 1 correction:* it did **not** deliver skin contact, which was `null` in 2548/2548 (F-S4-16). So `HrsDriver` covers HR, RR/HRV and battery via 0x180F, and **not contact on the H10**, unless the raw-flags device check shows otherwise. The umbrella's F2, the live view's `contact ✓ / no skin contact` and `sensor_read`'s no-contact coverage depend on contact. The H10's GATT list also shows Polar's PMD service, which ECG and ACC need, and only those need the SDK.

**Recommendation: move `PolarDriver` (the Polar BLE SDK) to S7, beside ECG/ACC.** Reasons:
- S4 stays M, with no third-party dependency, no SDK licence notice, and no extra binary size until a feature needs it.
- The SDK brings its own BLE stack. Whether it can share the app's single central and its restoration identifier is unverified, and so is "2 simultaneous connections" (S0 did not test it). Those questions belong with the slice that needs the SDK, so S7 is planned with its own spike.
- Owner decision 1 ("Polar support native, with the official SDK") is kept, only deferred to the slice that uses it.

Cost: until S7, the H10 is the source `hrs:<id>`. When S7 adds `polar:<id>`, the daemon would see a second source for the same strap, unless S7 keeps one id per strap. The impact is small (the daemon window is memory-only, and the tools pick the most recently active source), and S7 decides it. The alternative, keeping `PolarDriver` in S4, makes S4 size L.

**The contact cost (rev 1).** With the recommendation, the H10 shows no skin contact until S7. It reads "contact: not reported by this strap", a written state, never a grey. It is not certain that the SDK fixes this: per its README, HR is "sent through the BLE Heart Rate Service", so the SDK may read the same flags. The raw-flags check in S4's device checks answers that first. The recommendation stands **(S7)**, and the contact gap until S7 is an explicit part of the choice. If the owner rates contact as essential for the coach before S7, the answer is "PolarDriver in S4, size L", once the raw-flags check shows the SDK actually reports contact.

#### Owner question Q13 — start S4 although S0's battery criterion failed?

S0 met its delivery and coverage criteria but **not** the battery one: 21.3 %/h measured, against ≤ 5 %/h, confounded (Execution, *S0 spike*). The umbrella's rule says S4–S5 start "as soon as the S0 spike passes" (Owner answers, *Order*), so starting now is the owner's call. **Recommendation: yes, start S4.** S4 adds no network traffic and only one JS event per 10 s in the background. The battery cost belongs to S5's upload path, and S5 must measure it against a baseline before it is done. If S5's measured number is still far above target, the batching design (Design §7) is revisited there, not here.

#### Owner answers Q12–Q13 (2026-12-26)

*— claude-opus-5-5 (orchestrator), recording the owner's words*

- **Q12 — PolarDriver moves to S7.** S4 ships the standard 0x180D driver only (owner, on S0 showing 0x180D covers HR+RR: «Fantastico, meno dipendenze e più compatibilità»; the orchestrator's note that the Polar SDK goes to the ECG/ACC slice was left unopposed).
- **Q13 — start S4 now** despite the failed battery criterion («Si grazie alla batteria»). Battery is measured properly in S5 (baseline, few unlocks, 60 s batching).

#### Plan revision 1

*— claude-opus-5-5, 2026-12-26 — answers «Plan review — S4» (REQUEST-CHANGES)*

| # | Finding | Resolution |
|---|---|---|
| 1 | Contact `null` in 2548/2548; "0 without contact" was vacuous | **Fixed.** Re-verified on the log: `contact` is `null` in every sample of the run. The spike's parser maps the bits per spec (`HRM.swift`: `3` = on, `2` = off, otherwise not supported). Changed: the S0 table row, the not-tested list, risk 6, the new F-S4-16, Q12's text and its contact cost, and a raw-flags device check. |
| 2 | Sink coverage filter | **Fixed.** The filter is stated in the Receiver row: run seq 3189–5736, the earlier run's seq 244–336 excluded. |
| 3 | CBError 6 cost 8.4 s of data | **Fixed**, re-measured as **8.5 s** (last sample 6.7 s before the event, first sample 1.9 s after it). Changed in the S0 note and F-S4-6. |
| 4 | Not-tested additions; "unlocks" label | **Fixed.** Added contact, store-and-forward, the iOS version and BT off/on mid-run. "19 unlock events" is now labelled as `protectedDataDidBecomeAvailable`, a proxy. |
| 5 | Battery failed ⇒ an owner decision | **Fixed.** The Conclusion no longer says "S4 can start". New **Q13**, recommending yes. |
| 6 | No App Review gate mechanism | **Fixed.** The repo has no scripted store build, so the gate is in the plugin: `SENSORS_SHIPPABLE` (false until S6) or `TENTACLE_SENSORS_DEV=1`. The usage string is written always (ITMS-90683). Pinned by `sensor-plugin.test.ts` with a mutation. Changed in F-S4-1 and Design 4. |
| 7 | Threading undesigned | **Fixed.** The main queue is the one owner; every function is `AsyncFunction(…).runOnQueue(.main)` (default queue cited: `AsyncFunctionDefinition.swift:20, 142`; precedent `TentacleSpeechModule.swift:45`); `dispatchPrecondition` in the hub; a source pin and a mutation. New F-S4-14. |
| 8 | Silent gap on an empty append; `validateBatch` drops nothing | **Fixed**, and the bug is real: the reviewer's repro was re-run with the same output. The core fix is at `outbox.ts:177` with its own red test (Files 0). The bridge filters `v` and `dt` together with `inBounds` and keeps `gapBefore` (Design 5). New F-S4-15, and bridge test cases. |
| 9 | A permission revoke kills the app | **Fixed.** F-S4-2 now converges through the persisted state to `permission-revoked`. Added a bridge case and a device check. |
| 10 | Non-vacuity only for the plugin/F6; plugin order | **Fixed.** Mutations are named per test file. F6 runs every local plugin in `app.json` order, with and without the dev env. The speech plugin is run on an existing `bluetooth-central` entry, which pins the reverse order. |
| 11 | RR `dt` rule; `lastSampleAt` rate; median HR | **Fixed.** One `dt` per notification, in order (Design 1). `lastSampleAt` is written on background, on disconnect and at most every 30 s. The median HR line is dropped from the S0 table. |

Size and blast are unchanged (M · load-bearing). The one core line raises the reach to `packages/core`. It is the slice's only change outside `apps/mobile`, and it has its own test.

#### Plan revision 2

*— claude-opus-5-5, 2026-12-26 — answers «Plan review — S4 round 2» (REQUEST-CHANGES)*

| # | Finding | Resolution |
|---|---|---|
| R2-1 | A gate-off build would crash on a restorable central | **Fixed, accepted as stated.** The restore key is passed only when the running bundle's `UIBackgroundModes` contains `bluetooth-central`, read at run time. Otherwise the central is foreground-only and reports `background: false` / `"background-off"`, and the AppDelegate subscriber does nothing. Changed: Design 1 and 2, the bridge keys, the new **F-S4-17**, a `sensor-wiring.test.ts` pin with a mutation, and the device recipe, which now names `TENTACLE_SENSORS_DEV=1` plus a one-off no-crash check without it. |
| R2-2 | "2 s" reconnect in Design 1 | **Fixed.** Now "link back 1.9 s after the event, data gap 8.5 s", matching F-S4-6. |
| R2-3 | Typo in Design 5 | **Fixed** ("It maps `state`"). |

Size and blast are unchanged (M · load-bearing).

### Implementation — S5

*— claude-opus-5-5, 2026-12-26*

> **Slice:** S5, phone outbox + upload · **Size:** **L**. The umbrella table said M. As verified below, S5 also needs two core fixes, a client method pair, a session-less sensor link, and a journey test across four packages. It stays ONE slice because no part is useful alone, and none of it is XL. · **Blast:** load-bearing. It changes the foreground gate, which is the ghost-attachment guard (`foreground-gate.ts:6-12`), and it adds a second, long-lived device connection. · **Suited:** Opus executes. **Mandatory fresh-context Review.** · **Changelog:** none (S6 makes the feature user-visible). · **No `protocol.d/` note:** S5 adds no wire change. It only calls `sensor/push` and `sensor/state`, which S1 added.

Verified against `main` at `7d99c744f` (2026-12-26). Line numbers are from that tree. The repros are in `.tentacle/tmp/mobile-sensors-s5-plan/repro.ts` (gitignored). Their output is pasted where it is used.

#### Load-bearing assumption

**The phone can keep ONE session-less device connection to the chosen `serve` open, through the backgrounded app, for a whole locked run. It carries only `sensor/state` and `sensor/push`, and attaches no session. So holding it open never creates the ghost attachment the gate exists to prevent: push notifications to this phone keep working during the run.**

Why a separate connection, and not the main link held open:
- **A held main link would silence this phone's notifications for the whole run.** The daemon counts attachments per session (`hosted-session.ts:4416-4424`, `pushAttached`). The push rules skip a device that is attached to the session (`push-rules.ts:261-262`) and stay silent while any client is attached (`:386`). The main link re-attaches every session it follows on each redial (`remote-client.ts:9`, docs/feat/client-reattach.md). Holding it open, or redialling it once per push, would keep the phone attached. A permission ask during the run would then reach no banner, and the turn would wait.
- **A connection that never attaches a session does not touch any of that.** Attachment is per session, not per socket (cited above). Two phone sockets are within the relay's limits: `concurrentPerIp: 16` and `dialsPerMinutePerIp: 30` (`apps/relay/src/relay-core.ts:51-53`).
- **It is not a second session path** (§7). It is the same `openComputer` → `RemoteClient` → `Connection` stack (`apps/mobile/src/connection.ts:370-579`), with the same options (`APP_CLIENT_OPTIONS`, `:64-89`, including `acceptOlderDaemon`). Its narrow type exposes no session method at all.

What is proven and what is not:
- The BLE half is proven (S0: 42.5 min locked, no suspension).
- The network half was proven only with **short HTTPS POSTs**. S0 explicitly lists *"the relay WebSocket across BLE wakes"* as untested (Execution, *S0 spike*, risk 1).
- So **S5 is not done until a locked run over the real link** is recorded (Tests, *on the device*). If the socket does not survive, the design does not change shape. The uploader already treats every drop as a redial followed by a resync. Only the battery cost changes (one Noise handshake per push), and the battery runs measure that.

#### Preconditions (verified)

- **The wire exists (S1/S2).**
  - `sensor/push` and `sensor/state` are schema-validated by the peer (`packages/protocol/src/methods.ts:709-710`).
  - The limits are `SENSOR_PUSH_MAX_BYTES = 512 KiB`, `SENSOR_PUSH_MAX_BATCHES = 256` and `SENSOR_PUSH_MAX_SOURCES = 8` (`protocol/src/sensor.ts:27-29`).
  - The daemon refuses a push over the byte budget before any mutation (`daemon/src/sensor-store.ts:120-128`). It counts the budget with core's `wireBytes`, the same function the outbox uses (`:27, :122`).
  - It dedups by `seq ≤ hw` (`:159`), acks per key the max of held and sent (`:207-213`), and lists refused batches in `rejected` (`:145, :187`).
  - `sensor/state` returns `acks: []` for an unknown device or a fresh daemon (`:218-226`).
  - A host without a store answers `MethodNotFound` (`session-host.ts:1216-1225`). Only `serve` builds one (`cli/src/serve.ts:753`).
  - A revoked device's data is forgotten (`serve.ts:1028`).
- **The device gate.** `sensor/*` is refused unless the principal is `device` (`daemon/src/connection.ts:1149-1169`). The device id comes from the channel.
- **The outbox reducer exists (S1, with S4's fix).** `append` / `ack` / `resync` / `expire` / `nextPush` (`core/src/sensors/outbox.ts:153-302`). It is pure and JSON-serialisable, and "S5 persists this state verbatim" (`:3`).
- **Two real defects in it, shown by execution** (`repro.ts`):
  1. **`nextPush` has no batch-count cap** (`outbox.ts:289-302`). A 6 h offline backlog of 10-sample HR batches gives `nextPush batches 2160 … schema ok false`. That push is refused as `InvalidParams` on every attempt, so the outbox is **stuck for good**.
  2. **`resync` drops entries the daemon cannot have** (`:192-216, :227`). A fresh outbox (a reinstall: the Keychain device key survives, the outbox file under `Paths.document` does not, `outbox-fs-expo.ts:29-32`) records 3 batches offline, then meets a daemon holding `hw = 500` for this device. The repro prints `fresh entries 3 after resync 0`: three never-sent batches are **dropped silently**. The same happens on a computer change, when the new computer holds an older, higher `hw`.
- **The phone half from S4.**
  - The pure bridge `stepBridge` returns `appends: AppendInput[]` (`apps/mobile/src/sensor-bridge.ts:90-94, :312`) and the registry with each paired sensor's `SensorInfo` (`core/src/sensors/registry.ts:27`).
  - The port has `setRecording`, `drain` and the `state` snapshot with `background` (`sensor-native.ts:43-60, :114-122`).
  - Native flushes to JS every 1 s when the app is active and every 10 s in the background (`modules/tentacle-sensors/ios/SensorCore/SensorCore.swift:83-84`).
  - Nothing in the app calls the bridge yet (`grep sensor-bridge App.tsx src` finds only `sensor-*` files).
- **The gate today.**
  - `suspend()` closes the live channel **even while a hold is active** (`foreground-gate.ts:151-160`; `holds` is not consulted there).
  - When the last `hold(ms)` is released, nothing closes the socket that hold produced (`:180-190`). In the notification path, iOS suspends the app right afterwards, so this goes unnoticed. In a BLE-awake app the socket would stay up.
  - The App drives every main link from one `AppState` effect (`App.tsx:3512-3523`, over `LIVE_LINKS` `:411-412`).
  - Existing tests pin `hold(ms)` (`test/foreground-gate.test.ts:186-272`). None asserts that `suspend` closes a held socket, or that a release leaves it open.
- **Keys are readable while locked.** The device key and the computer records use `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY` (`src/secure-kv.ts:21`; `App.tsx:871`: the record and key are read from the store on every dial). So a background redial works with the screen locked, but not before the first unlock after a reboot.
- **The on-disk pattern exists.** The chat outbox store has a versioned header (an unknown version is refused and nothing is written), sets aside an unparsable file as `.corrupt-<ts>`, replaces atomically with tmp + rename, and turns a failed write into `not-saved` (`src/outbox-store.ts:1-23`). Its `OutboxFs` port over `expo-file-system` is `src/outbox-fs-expo.ts:21-70`.
- **File protection.**
  - `expo-file-system` (SDK 58) exposes no protection attribute (`outbox-fs-expo.ts:13-16` says the same about backup).
  - The app sets no `com.apple.developer.default-data-protection` (`app.json:15-21`: `keychain-access-groups` and `com.apple.developer.usernotifications.time-sensitive`, nothing about data protection). So files get the iOS default class, `CompleteUntilFirstUserAuthentication`, which is the class the umbrella requires (§6).
  - S5 sets it **explicitly** anyway, so that a future `Complete` entitlement cannot silently make the outbox unwritable while the phone is locked.
- **Large frames are already carried.** The Noise carrier chunks a frame into messages of at most `MAX_CHUNK` (`packages/transport/src/noise-frame.ts:17`; `noise.ts:30`). So a 512 KiB push stays under the relay's 96 KiB per-message cap (`apps/relay/src/server.ts:236-241`).
- **The client pattern for device calls.** `pushRegister` rejects with "not connected to the daemon" while the link is down, then makes a schema-validated `call` (`packages/client/src/remote-client.ts:1609-1616`). `RemoteClient` has no `sensor*` method today (`grep sensor packages/client/src` → `mapping.ts:408` only).

#### Design

1. **Core fixes (`packages/core/src/sensors/outbox.ts`).**
   - **(a) `nextPush(state, budgetBytes, maxBatches = SENSOR_PUSH_MAX_BATCHES)`**: it stops at whichever limit is reached first, and it is still oldest-first. This fixes defect 1.
   - **(a′) Rev 1: `nextPush` always takes the FIRST entry,** whatever the budget. `append` guarantees that entry fits 512 KiB (`outbox.ts:17-18`), so a shrunk budget (Design 4's timeout halving) can make a push small but never empty. Without this, one ECG batch (≈ 37 KB) above a 16 KiB floor returns `[]` for ever (review finding 2).
   - **(b) The outbox remembers whom it resynced with.** `OutboxState.target?: string` is the computer id of the last `resync`. `resync(state, acks, target)` keeps today's rule (drop `seq ≤ hw`) only when `target === state.target`. That case is a lost ack, F4: the entries were sent to this daemon.
   - Otherwise (a fresh outbox, `target` undefined, or a different computer), an entry with `seq ≤ hw` **cannot** have been sent there. So it is **re-sequenced, never dropped**: every remaining entry of that key gets consecutive seqs from `hw + 1`, in its original order. `nextSeq = max(nextSeq, last + 1, hw + 1)`, and `state.target = target`. This fixes defect 2.
   - `ack()` is unchanged. It is only applied to the answer of a push sent after a `resync` on the same connection, and the uploader enforces that (Design 4).
   - A state file without `target` (none exists yet: S5 is the first writer) loads as `undefined`. It is therefore re-sequenced on its first resync, which is the safe direction.
2. **Client (`packages/client/src/remote-client.ts`).** Add `sensorPush(params)` and `sensorState()`, shaped exactly like `pushRegister` (`:1609`): they reject while the link is down, and an older daemon rejects with `MethodNotFound`. They are never re-sent after a drop: the uploader owns retry, so a resend is a NEW push of the same seqs, which dedup makes idempotent.
3. **Gate (`apps/mobile/src/foreground-gate.ts`).** Add **`holdWhile(): () => void`**, an untimed hold. The caller takes it when its condition becomes active (here: recording, on a bundle that can record in the background) and calls the returned release when the condition ends. It uses the same counter as `hold(ms)`. Two rule changes apply to every hold:
   - `suspend()` **does not close** `current` while `holds > 0`. This is what `hold(ms)`'s own doc promises (`:68-70`), and what the code does not do today.
   - When the **last** hold is released while suspended, the gate **closes `current`**: suspended with no hold means no live socket. This also closes the notification path's leftover socket.
   - `holdWhile` has no timer, so it relies on its caller. F16 pins that every way out of recording releases it.
   - *Rev 1 (finding 8), a stated side effect:* a notification answer's `hold(ms)` that EXPIRES while suspended now closes the answer's socket, even if the answer is still in flight. Before, the socket was left to iOS. It is bounded by the same budget, and the answer's scheduled fallback covers any outcome other than `sent`. `test/notification-answer.test.ts` must stay green **unchanged**.
4. **The uploader, `apps/mobile/src/sensor-uploader.ts` (pure, React-free, `stepUploader(state, event, now) → {state, commands}`, the `stepBridge` shape).**
   - **Events:** `linkUp`, `linkDown`, `tick`, `appended`, `stateOk(acks)`, `stateErr(kind)`, `pushOk(result)`, `pushErr(kind)`, `persisted(ok)`, `target(id | null)`, `foreground(bool)`, `fast(bool)`.
   - **Commands:** `resync`, `persist`, `push{batches, sources}`, `wakeAt(ms)`, `note(kind)`.
   - **Order on every connection:** `linkUp` ⇒ `resync`, and nothing is pushed before its answer (`stateOk` applies `resync(…, target)`). That is the precondition of the `target` rule.
   - **One push in flight at a time.** `nextPush` sends a per-key contiguous prefix, so with one push in flight the daemon's `hw` is exact.
   - **Persist before push.** A `push` command is issued only after a `persisted(ok)` that covers its seqs. Otherwise a kill after a send would let new data reuse a seq the daemon already holds, and the daemon would dedup it as old: a silent loss.
   - **Persistence modes (rev 1, finding 3).** The uploader takes a `persistence` input:
     - `durable` (the file loaded or freshly created) ⇒ persist-before-push, as above;
     - `memory` (the file has an unknown `schemaVersion` and is left untouched, `storage-refused`) ⇒ pushes are allowed WITHOUT a persist. That is safe: after a kill, the next launch finds the same refused file, starts again from an empty state with no `target`, and its first resync re-sequences everything above the daemon's `hw` (Design 1b). So no seq the daemon holds is reused. Pinned by a test (Tests, uploader);
     - `loading` (`storage-locked`, the read failed before the first unlock) ⇒ no push and no write. Appends go to a separate pre-load outbox (in memory, same `expire` limits). When the load succeeds, every pre-load entry is **re-appended** onto the loaded state as an `AppendInput` (its seq dropped, `gapBefore` kept), in order, so it takes seqs after the file's. Nothing from the pre-load outbox was ever sent, so no seq leaks. The file is never overwritten by the pre-load state, and the pre-load data is never lost. A set-aside corrupt file is NOT `memory`: the file is gone, so the store writes a fresh one (`durable`).
     - a write failure in `durable` (`not-saved`, disk full) keeps persist-before-push: no push, persist retried with the backoff. Here pushing without a persist WOULD be unsafe, because the old file on disk still names the same `target` with an older counter.
   - **Cadence:**
     - **60 s in the background** (umbrella §7);
     - **10 s while the app is active, or while `fast`** (`fast` is for the voice coach, P2b/S6);
     - **at once** when queued bytes reach 64 KiB, or when the last push was full (backlog drain, chained).
   - **Errors and backoff:**
     - `pushErr` / `stateErr`:
       - `link` / `timeout` ⇒ backoff 2 s → 4 → … → 60 s cap, ±20 % jitter, reset on success. The link's own redial produces a later `linkUp`, which resyncs. A timeout on a push over 64 KiB also halves the byte budget for the next attempt (floor 16 KiB), which grows ×2 per success back to 512 KiB. The floor can never block the queue: `nextPush` always takes the first entry (Design 1a′).
       - `MethodNotFound` ⇒ phase `unsupported` (a `serve` without S2, or an N-1 `serve` from before it). Nothing is retried until the next `linkUp`, i.e. a reconnect, which is what a `serve` upgrade causes. No timer loop.
       - **`revoked` comes from the LINK, not from `sensor/*` (rev 1, finding 4).** `Unauthorized` on `sensor/*` fires only for a non-device principal (`daemon/src/connection.ts:1150-1166`), which the phone never is. A revoked phone fails the Noise handshake at dial instead (`apps/mobile/src/connection.ts:455-457`, `denied → unauthorized`). `firstAnswering` rethrows `unauthorized` unchanged (`packages/client/src/address-dial.ts:26, 147-149, 181`), `terminalReason` makes it terminal (`link-machine.ts:98-101`), and the client stops: status `stopped`, no more redials (`remote-client.ts:4760-4766`). **Rebuttal, in part:** the review's "redials for the whole run" does not happen. The redial loop already ends at the first denied handshake. What was wrong is the uploader's signal. Fix: `SensorLink` reports `onStopped(reason)` from `client.onLinkStatus` plus its own diagnoser's verdict (Design 7). `stopped` with the verdict `revoked` ⇒ phase `revoked`; any other `stopped` (`gone`, `VersionMismatch`) ⇒ phase `error`. In both cases the recorder closes the sensor link, and does not reopen it until the target changes or the computer is re-paired. A `sensor/*` `Unauthorized` is still handled (⇒ `error`, logged) because it means a wiring bug.
       - **Every push is validated LOCALLY before it is sent (rev 1, finding 1):** the params against `SensorPushParamsSchema`, each batch with `validateBatch`. A batch that fails locally is the only kind that is ever dropped: counted as `refused`, logged, with a pending gap for its key. A bad `sources` entry is left out of the push (logged), never allowed to fail the batches.
       - A REMOTE `InvalidParams` on a push that passed locally means the two ends disagree (schema drift, an envelope problem), not that a batch is bad. On n > 1 batches ⇒ halve `maxBatches` and retry, to isolate it. On a single batch that passes locally ⇒ phase `error`, **the entry is kept**, nothing else is sent, and it is retried only at the next `linkUp`. The queue is bounded by `expire`, which reports its spans. Nothing is drained into `refused` by a remote refusal.
     - `pushOk` ⇒ `ack(acks)`, `rejected` counted (logged, shown by S6), then `persist`.
   - **Retention:** `expire` runs before each persist: 24 h (umbrella §6), and at most **8 MiB**. At about 150 KB/h for HR + RR, that is far more than 24 h, so the age limit is the one that bites. A `DroppedSpan` is kept in the view (the last 20 spans) and logged. The key's next batch carries `gapBefore` (S1), so the daemon and `sensor_status` see it too.
   - **Sources:** every push carries the registry's paired `SensorInfo`s, at most 8. They are small, and this refills a restarted daemon.
   - **A view for S6** (`phase`, `lastOkAt`, `queued`, `refused`, `rejected`, `dropped`) is exported. S5 renders nothing.
5. **The persisted state, `apps/mobile/src/sensor-outbox-store.ts`.**
   - One file, `<Paths.document>/sensors/outbox.json`, containing `{schemaVersion: 1, outbox: OutboxState}`. It is written through the existing `OutboxFs` port (`createExpoOutboxFs`, a new root), with the chat store's rules (`outbox-store.ts:1-23`): tmp + rename, unknown version ⇒ `refused`, unparsable ⇒ set aside as `.corrupt-<ts>`, write failure ⇒ `not-saved`.
   - **Load validation:** each entry is checked with `SensorBatchSchema` + `validateBatch`. A failing entry is dropped, counted, and its key gets a pending gap. The file is never half-trusted.
   - **Rev 1 (finding 3): `refused` ⇒ the `memory` mode; set-aside ⇒ a fresh file (`durable`); a read failure ⇒ the `loading` mode with the pre-load outbox and its merge rule** (all in Design 4, *Persistence modes*). A read failure is never taken for an empty file.
   - **Write cadence:** before each push (Design 4), at most every 30 s otherwise, and on the background transition. While online, the file holds about a minute of data. The offline worst case (24 h ≈ 3.6 MB, rewritten every 60 s) is part of the battery runs. If it is measurably expensive, segment files are the follow-up (Notes).
6. **File protection, native (`modules/tentacle-sensors`).**
   - Add `protect(uri) → {protection, excludedFromBackup}`. It calls `FileManager.setAttributes([.protectionKey: .completeUntilFirstUserAuthentication])` and sets `isExcludedFromBackup`. It is an `AsyncFunction(…).runOnQueue(.main)`, as S4's pin requires (`sensor-wiring.test.ts`).
   - It is called on the `sensors/` directory at start, and on the state file after every rename. *Rev 1 (finding 7), the rationale corrected:* the per-file call does NOT make S5 independent of inheritance. The tmp file is created and written (`outbox-fs-expo.ts:46-50`) before `protect` runs. Under a future `Complete` default, that write would fail while the phone is locked, whatever `protect` does afterwards. **The real guards are the directory's class and the `app.json` pin** (no `default-data-protection` entitlement, Tests). The per-file call is only belt and braces for the final file. The simulator has no Data Protection, so its readback proves the plumbing only. The behaviour while locked is an owner check (zero `not-saved` during the locked run).
   - A build without the module (`requireOptionalNativeModule` null) has no sensors at all.
7. **The sensor link, `apps/mobile/src/sensor-link.ts`.**
   - `openSensorLink(record, deps) → SensorLink {sensorState(), sensorPush(p), onUp(cb), onDown(cb), suspend(), resume(), holdWhile(), close()}`. It is built with `openComputer` from the same deps object `LINKS.open` uses (`App.tsx:867-882`), extracted into one shared `dialDeps` so the two cannot drift. *Rev 1 (finding 6):* `dialDeps` does NOT include `diagnosis`. `diagnoserFor(id)` is one diagnoser per computer, kept across mounts (`App.tsx:388-400`, passed at `:877`). The sensor link gets **its own** `createLinkDiagnoser()`, so its background dial failures never rewrite what the main screen shows for that computer. Pinned by a source test (`sensor-link.ts` / the recorder shell never call `diagnoserFor`) and by a unit test (a sensor-link failure leaves the main diagnoser's verdict unchanged).
   - **Open order (rev 1, finding 9).** `openComputer` dials at construction (`src/connection.ts:521`), before any hold can exist. So the shell does: open ⇒ `holdWhile()` if the recorder wants a hold ⇒ only then `suspend()` if the app is in the background. With the `App.tsx:894` pattern (suspend at once), a background open would close its first socket and redial. Pinned: a background open with a hold dials exactly once and leaves the first channel open.
   - The `SensorLink` type has **no** `client` field and no session method. It is never put in `LINKS` / `LIVE_LINKS` / `CLIENTS`, so push sync, discovery and screens never see it.
   - It is closed by the computer-removal path (`computer-memory.ts`, beside `links`), on a target change, and after 30 s with no recording and an empty queue.
8. **The runtime, `apps/mobile/src/sensor-recorder.ts` (pure core + a thin shell).**
   - The pure part, `stepRecorder`, composes bridge → `append` → uploader. It also decides the gate command: **`hold` exactly when `recording && snapshot.background`**, and `release` on recording off, on an error that stops recording, on a target change (before the old link closes), and on dispose.
   - Without `background` (a store build before S6 flips `SENSORS_SHIPPABLE`, F-S4-17), no hold is taken: iOS suspends the app anyway, and the link is suspended like any other.
   - The shell (`sensor-recorder-expo.ts`) is the only file that binds the port, `AppState`, the fs, timers and `openSensorLink`. It exposes `setRecording(on)`, `setTarget(id)`, `setFast(on)` and `view()` for S6.
   - **The target:**
     - the id chosen in Settings (S6), kept in a small Keychain-backed store (`AFTER_FIRST_UNLOCK`, the `*-settings-store.ts` pattern);
     - **default:** the only paired computer, if there is exactly one;
     - otherwise none: the phase is `no-target`, and the outbox keeps recording and expiring.
   - The umbrella's default (Q2: "the computer the phone last attached to") has no store today. S5 does not invent one (Notes).
9. **App wiring (`App.tsx`), minimal.**
   - Create the recorder when `sensorPort()` is not null.
   - Give it `AppState`: background ⇒ `link.suspend()`, active ⇒ `link.resume()`. This is its own subscription, so the main links' effect (`:3512-3523`) is untouched.
   - No UI. Recording cannot start before S6 except through the native flag a dev harness sets (see Q14).

#### Files (dependency order)

1. `packages/core/src/sensors/outbox.ts` (Design 1) + `packages/core/test/sensors/outbox.test.ts`.
2. `packages/client/src/remote-client.ts` (`sensorPush`, `sensorState`) + a client test beside the `pushRegister` one.
3. `apps/mobile/src/foreground-gate.ts` (Design 3) + `apps/mobile/test/foreground-gate.test.ts`.
4. `apps/mobile/modules/tentacle-sensors/ios/TentacleSensorsModule.swift` (`protect`), `src/sensor-native.ts` (+ `protect` on the port), `src/sensor-native-expo.ts`, `test/fake-sensor-port.ts` (records `protect` calls).
5. `apps/mobile/src/{sensor-uploader.ts, sensor-outbox-store.ts, sensor-link.ts, sensor-recorder.ts, sensor-recorder-expo.ts, sensor-target-store.ts}` — new.
6. `apps/mobile/App.tsx` (`dialDeps` extraction, recorder creation, its `AppState` binding), `apps/mobile/src/computer-memory.ts` (close the sensor link on removal).
7. `apps/mobile/test/{sensor-uploader.test.ts, sensor-outbox-store.test.ts, sensor-recorder.test.ts, sensor-link.test.ts, sensor-journey.test.ts}` — new; `test/sensor-wiring.test.ts` — new pins (below).
8. This doc (Execution / Review).

No protocol, daemon, tools, cli or tui source changes. No `protocol.d/`, no changelog fragment.

#### Failure modes

Each row says how the state converges. No row ends in a silent drop.

| # | Failure | Convergence |
|---|---|---|
| F-S5-1 | **Offline** (no cellular). | `linkDown`; pushes stop, append + persist continue. Retention is 24 h / 8 MiB; overflow ⇒ `DroppedSpan` + `gapBefore` (S1 F3). On `linkUp`: `resync`, then a chained drain, at most 256 batches / 512 KiB per push. A 24 h backlog (~19 000 batches) takes ~75 pushes. |
| F-S5-2 | **Socket dies mid-push** (no answer). | `pushErr{link}` ⇒ backoff ⇒ the next `linkUp` resyncs. Same `target` ⇒ the entries the daemon applied are dropped by `seq ≤ hw`, the rest are resent. Idempotent (F4). |
| F-S5-3 | **App killed by iOS** (memory). | Persist-before-push ⇒ every seq ever sent is on disk. Unpersisted samples (≤ 30 s) are lost, but S4 marks `gapBefore` on every key in a new process while recording (`modules/tentacle-sensors/ios/SensorHub.swift:85-90`), so the gap reaches the daemon. If iOS restores the app, the recorder reloads the file, the bridge drains the native ring, and the uploader resyncs. |
| F-S5-4 | **Force-quit.** | No relaunch (S4 F-S4-5). The file holds the queue. The next launch loads it, the bridge reports `app-closed`, and the uploader resyncs and sends the backlog. |
| F-S5-5 | **Phone rebooted.** | No BLE relaunch after a reboot. Before the first unlock, the class-C file and the Keychain are unreadable. The runtime starts only once the app runs; a read failure ⇒ `storage-locked` (the `loading` mode), retried on the next `AppState` `active`, **never** treated as an empty outbox (which would be written over the real one). Appends made meanwhile go to the pre-load outbox and are re-appended after the file's entries once it loads (rev 1, Design 4). After the unlock: load ⇒ merge ⇒ resync ⇒ upload. |
| F-S5-6 | **Computer changed** (Settings). | Release the hold, close the old link, ignore any late answer from it (a link generation counter), open the new one ⇒ `resync(acks, newTarget)` re-sequences instead of dropping (Design 1b). Unacked data goes to the new computer. It may duplicate what the old one got without acking: accepted, stated. |
| F-S5-7 | **Computer removed / phone revoked.** | Removal closes the sensor link (`computer-memory.ts`); the target becomes `no-target`, and recording continues locally. On a revoke, the daemon forgets the device's data (`serve.ts:1028`). The next dial fails the handshake (`unauthorized`), the client stops (no more redials), and the link's `stopped` + its own diagnoser's `revoked` ⇒ phase `revoked`. The recorder closes the sensor link until a re-pair or a target change (rev 1, finding 4). A re-pair gives a new device id ⇒ `acks: []` ⇒ everything retained is resent. |
| F-S5-8 | **`serve` without S2**, or an N-1 `serve` from before it. | `sensor/state` ⇒ `MethodNotFound` ⇒ `unsupported` (S6: "update tentacle on <computer>"). The outbox keeps recording within its retention. Retried once per `linkUp`, never on a timer. |
| F-S5-9 | **Version skew, the other way** (the daemon newer than the phone). | S5 adds no update kind and no method the daemon calls. The App Store phone build has no `sensor/*` and is unaffected. N-1 compat steps translate session traffic only (`transport/peer.ts`). `sensor/*` is additive and outside them, which matches S1's design. |
| F-S5-10 | **Daemon restart.** | `linkUp` ⇒ `acks: []` ⇒ everything still queued is resent. Acked data is deleted on ack (umbrella §6), so the window refills only from what was unacked. **Umbrella F13's "re-sends whatever it still retains (≤ 24 h)" does not hold:** see Q15. |
| F-S5-11 | **Batches refused by the daemon** (`rejected`: bounds, too many keys). | They are acked (`hw` advanced), so the queue drains. Counted in the view, logged by reason, and visible daemon-side in `sensor_status` (`rejectedCount`). |
| F-S5-12 | **`InvalidParams` on a push** (rev 1). | Local validation first: only a batch that fails LOCALLY is dropped (`refused` + gap). A remote refusal of a locally valid push ⇒ halve to isolate; a single locally valid batch refused ⇒ phase `error`, entry kept, retried at the next `linkUp`. An envelope or schema-drift refusal therefore keeps the whole queue (bounded by `expire`), never drains it. Defect 1 is fixed at the source (Design 1a). |
| F-S5-13 | **Reinstall** (the Keychain key survives, the file does not). | An empty state has no `target` ⇒ the first resync re-sequences the offline entries above the daemon's `hw` (Design 1b, defect 2). |
| F-S5-14 | **Unknown schema version / corrupt file / disk full.** | Unknown version: refused, left untouched, the `memory` mode: pushes allowed without a persist, safe because a reload re-sequences (Design 4, rev 1). Corrupt: set aside, then a fresh file (`durable`). Write failure: `not-saved`, **no push** (persist-before-push), persist retried with the backoff. The queue is bounded by `expire`. |
| F-S5-15 | **Ghost attachment.** | Impossible by construction: the sensor link has no session method (type), and the journey test taps its frames. Only `initialize`, `sensor/state` and `sensor/push` may appear (Tests). The main links' gate behaviour is unchanged, except the two hold rules (Design 3). |
| F-S5-16 | **Hold leak** (umbrella F16). | `stepRecorder` releases on recording off, a stopping error, a target change and dispose. Process death needs no release. Pinned: "stop ⇒ the next background closes the socket". |
| F-S5-17 | **Hold on a bundle without `bluetooth-central`.** | Not taken (`snapshot.background === false`). Background ⇒ suspended like any link; native does not record in the background there anyway (F-S4-17). |
| F-S5-18 | **Link flaps** (relay drops every few seconds). | Each `linkUp` resyncs (one tiny call). Pushes back off. The relay allows 30 dials per minute per IP; the client's own redial is already paced. |
| F-S5-19 | **Push timeout on a slow uplink.** | The byte budget is halved (floor 16 KiB) and grows back per success. The client's liveness (15 s, `link-machine.ts:25`) decides "dead". |
| F-S5-20 | **Clock jump on the phone.** | Seq drives dedup (S1 F7). `addedAt` is the phone's `now`, which is used only for expiry. `sentAt` feeds the daemon's estimator. Nothing is rewritten. |
| F-S5-22 | **A push budget shrunk below one entry** (rev 1, finding 2). | `nextPush` always takes the first entry (Design 1a′). An ECG backlog under a 16 KiB budget still sends one batch per push. |
| F-S5-23 | **The sensor link's failures and the main screen** (rev 1, finding 6). | Separate diagnosers: a background sensor dial failure never changes the computer row's verdict. |
| F-S5-21 | **Low Power Mode / iOS throttling.** | Unknown. Measured (battery run R60-LPM). The design has no keep-alive timer of its own: the socket stays up through the server's pings (`relaySocketOptions` `sendPings: true`, `server.ts:228-233`). |

#### Tests

Every new or changed test is written first and shown **red on the assertion** (not on an import error, §9). Then it goes green. Each file names the mutations that must turn it red. Each mutation is applied once, seen red, and reverted, and the result is recorded in Execution.

- **`outbox.test.ts`** (core):
  - `nextPush` on 2 160 small entries ⇒ ≤ 256 batches, and the params pass `SensorPushParamsSchema`. Red today: the repro's `schema ok false`.
  - `resync` with a different or absent `target` ⇒ entries re-sequenced from `hw + 1` in order, none dropped, counter above them. Red today: `after resync 0`.
  - Same `target` ⇒ `seq ≤ hw` dropped (F4 unchanged).
  - Mixed key (`[5, 11]`, `hw = 10`, other target) ⇒ `[11, 12]`, no collision.
  - *Rev 1:* `nextPush(state, 16 * 1024)` whose first entry is a 7 800-value ECG batch ⇒ exactly that one batch, never `[]`. *Mutation:* break before the first entry ⇒ red.
  - *Mutations:* drop the count cap; drop entries regardless of `target`; re-sequence without keeping the order.
- **`foreground-gate.test.ts`:**
  - `holdWhile` then `suspend` ⇒ the live channel is NOT closed, and a redial is not parked.
  - Release while suspended ⇒ `current` is closed and the next dial parks.
  - **`hold(ms)` then `suspend` ⇒ not closed** (new rule). Its expiry while suspended ⇒ closed.
  - Two overlapping holds (one `holdWhile`, one `hold(ms)`) ⇒ closed only after both end.
  - The existing ten tests stay green unchanged.
  - *Mutations:* `suspend` ignores `holds`; release does not close; release closes while NOT suspended (a foreground socket must survive).
- **`sensor-uploader.test.ts`** (pure, injected `now`, no timers):
  - no push before `stateOk`;
  - one in flight;
  - persist before push (a `persisted(false)` ⇒ no push);
  - cadence 60 s background / 10 s active / at once at 64 KiB / chained drain;
  - backoff sequence and reset;
  - `MethodNotFound` ⇒ `unsupported` with no retry until `linkUp`;
  - *rev 1:* the link's `stopped` with the verdict `revoked` ⇒ `revoked`, and no further `resync`/`push` command; another `stopped` ⇒ `error`;
  - *rev 1, finding 1:* a locally invalid batch is dropped (counted, gap); a bad `sources` entry is omitted and the batches still go; a remote `InvalidParams` on one locally valid batch ⇒ `error`, the entry still queued, retried only after `linkUp`; **an envelope refusal on every push ⇒ the queue length is unchanged** (the review's mass-loss case);
  - *rev 1, finding 2:* an ECG backlog (7 800-value batches) with the budget at the 16 KiB floor ⇒ every push carries exactly one batch, and the queue drains;
  - *rev 1, finding 3:* the `memory` mode pushes without a persist; then a "kill" (a new uploader over the same refused file, i.e. an empty state) appends and resyncs against the daemon's `hw` ⇒ every new seq is above it, nothing deduped. The `loading` mode issues no push and no write; after `loaded`, the pre-load entries follow the file's, in order, with their gaps;
  - `InvalidParams` halving down to a dropped single batch, counted, with `gapBefore` on the next;
  - timeout halving of the byte budget;
  - `rejected` counted;
  - a late answer after `target` changed ⇒ ignored;
  - `expire` spans reported.
  - *Mutations:* push before resync; skip persist-before-push; retry `MethodNotFound` on a timer; drop the single refused batch without a gap.
- **`sensor-outbox-store.test.ts`** (memory `OutboxFs`, as `outbox-store.test.ts`): round trip; tmp + rename; unknown version ⇒ refused and the file is byte-identical; corrupt ⇒ set aside; an invalid entry dropped and counted with a gap; a read error ⇒ `storage-locked`, never an empty state that gets written; *rev 1:* a refused file stays byte-identical across a whole `memory`-mode session that pushed; a set-aside file is followed by a fresh `durable` file. *Mutations:* treat a read error as empty ⇒ the "never overwrite" case is red; drop the pre-load re-append ⇒ the merge case is red.
- **`sensor-recorder.test.ts`** (`FakeSensorPort`, fake link, fake fs):
  - recording on with `background: true` ⇒ `holdWhile` taken;
  - **stop ⇒ released ⇒ the next background closes the socket** (umbrella F16);
  - `background: false` ⇒ never held;
  - target change ⇒ release before close;
  - no target ⇒ `no-target`, still appending;
  - `protect` called on the dir and after each rename.
  - *Mutations:* hold regardless of `background`; skip release on stop.
- **`sensor-link.test.ts`** + **`sensor-wiring.test.ts` additions** (source pins):
  - `SensorLink` exposes no `client`;
  - `sensor-link.ts` never names `attachSession` / `openSession` / `newSession`;
  - `sensor-recorder-expo.ts` is the only file importing `sensor-recorder.ts`'s shell deps;
  - `protect` is an `AsyncFunction(…).runOnQueue(.main)` (S4's pin covers it);
  - `app.json` sets no `com.apple.developer.default-data-protection`;
  - *rev 1:* `sensor-link.ts` and `sensor-recorder-expo.ts` never call `diagnoserFor`;
  - *rev 1:* in the shell, `holdWhile(` comes before `suspend(` on the open path.
  - *Mutation:* add the entitlement with `NSFileProtectionComplete` ⇒ red.
- **The CORE USER JOURNEY, `apps/mobile/test/sensor-journey.test.ts`.** *The phone records a run → `serve` holds it → the model's `sensor_read` answers from it.* It is red before S5 (the recorder and link do not exist), and must be shown red **on an assertion**: a stub recorder that never pushes ⇒ "No sensor source…".
  - **At the real boundaries:**
    - the real daemon with the `/e2e` device route and a registered phone, from `connection.test.ts`'s `daemon()` harness (`apps/mobile/test/connection.test.ts:156-210`), with `SessionHost({…, sensors: new SensorStore()})`;
    - the phone's real `openComputer` over Noise (`openSensorLink`), driven by the real `sensor-recorder` with `FakeSensorPort` replaying a 3-minute HR + RR series and a memory `OutboxFs`;
    - then `createSensorTools(store, now)` `sensor_read {channel: "hr", window: "3m"}` (`packages/tools/src/sensors.ts:295`) returns an average within ±1 bpm of the fixture, and a coverage line.
  - **Cross-cutting rules it crosses, each an assertion:**
    - the device principal (a `token` connection's push is refused);
    - **no attachment**: the phone's frames are tapped, and only `initialize`, `sensor/state` and `sensor/push` are sent; a session on the same daemon shows `attachedCount === 0` throughout;
    - persistence ownership: the daemon writes no file for sensor data (`configDir` lists no new file);
    - forward-compat: a host without a store ⇒ the phone's view becomes `unsupported`, and the outbox is kept.
  - **Journey variants in the same file:**
    - the link killed mid-push ⇒ after the redial, the daemon holds each sample exactly once;
    - a new `SensorStore` (daemon restart) ⇒ the unacked tail is resent;
    - the computer changes to a second daemon ⇒ data lands there, none lost.
  - *Rev 1 (finding 5), the load-bearing property, proven, not inferred.* The `attachedCount === 0` assertion alone is vacuous (nothing attached). The journey instead:
    1. opens the phone's MAIN link with the real `openComputer` and attaches a session (the session controller, as `outbox-link.test.ts` does);
    2. starts recording; the sensor link takes `holdWhile`;
    3. backgrounds the app: both links get `suspend()`, as the App does;
    4. asserts, through the daemon's push-observer seam (`SessionHostOptions.push.observer`, `session-host.ts:510, 2476`, which receives `pushAttached()` on every attach/detach, `hosted-session.ts:4404, 4439`), that the session's audience after the suspend has `clients === 0` and its `devices` **exclude** the phone;
    5. while sensor pushes keep landing in the store (the store's high-water rises after the suspend).
    *Mutation:* take the hold on the MAIN link's gate (or route the uploader through `LINKS`) ⇒ step 4 is red.
  - *Rev 1:* a revoke variant: remove the device from the registry mid-run ⇒ the phase becomes `revoked`, and no dial happens after the first denied handshake (counted on the WebSocket factory).
  - *Mutations:* the recorder opens its link through `LINKS` (main link) ⇒ the attachment assertion is red; `resync` drops instead of re-sequencing ⇒ the change-computer variant is red; drop persist-before-push and kill the phone after a send ⇒ the exactly-once variant is red.
- **Native:** `expo prebuild` + `xcodebuild` for the simulator (S4's command), default and `TENTACLE_SENSORS_DEV=1`, BUILD SUCCEEDED. Then launch on **iPhone 17 Pro `0FA4B51F`** (headless `simctl`, no window beyond Simulator): the app starts, and `protect` on a temp dir reads back `completeUntilFirstUserAuthentication`. That proves the plumbing only: the simulator has no Data Protection (rev 1, finding 7; the locked behaviour is owner check 11). The simulator has no Bluetooth, so nothing more runs there. Stop every simulator / `xcodebuild` / `bun test` process started.
- **Gate:** `bun run check` green; `bun run test:swift` green.

#### Battery measurement plan

Baseline to beat: **S0's 21.3 %/h**. It is confounded: 19 unlock events, an HTTPS POST every 10 s, no baseline run, and 1 % resolution over 15 points. Target: **≤ 5 %/h above the baseline** for HR + RR (umbrella §7).

**Protocol.** A Release build with a **temporary bundle id**, on a device that is not the App Store install (S4's caution: `so.tentacle.app` would replace it). Same phone, start ≥ 80 %, not charging, Wi-Fi off, cellular only, locked in a pocket, **no unlock during the run**, same strap, same `serve` reached through the relay. Each run lasts 60 min. Battery % start and end come from the app log (`UIDevice.batteryLevel`, logged every 5 min, as S0 did). Settings → Battery per-app % and background minutes are recorded too.

| Run | What | Why |
|---|---|---|
| **B0** | Recording off, the app not running in the background, the strap worn. | The baseline drain of this phone in these conditions. |
| **R60** | Recording, 60 s background pushes (the default). | The number S5 ships. Pass: `R60 − B0 ≤ 5 %/h`. |
| **R10** | Recording, 10 s pushes (`fast` forced on). | The batching lever's size (umbrella §7). |
| **R60-LPM** | R60 with Low Power Mode on. | F-S5-21. |
| **R60-off** (optional) | R60 with the network off for the first 30 min, then on. | The offline rewrite cost and the backlog drain (F-S5-1); file size logged. |

Also recorded per run: from the daemon, push gaps (p50/p95/max) and coverage; from the app log, pushes ok/failed, link redials and persist count. **If R60 fails the target**, in this order, each re-measured: push every 120 s in the background; native background flush 30 s (S4's `flushIntervalMs`); then compare a kept socket against one dial per push. A failing number is written down, not rounded. The owner decides shipping in S6.

#### On-device checks for the owner

Not run by the agent. Nothing is installed on the owner's iPhone, which carries the App Store build. Use a second device or a temporary bundle id, prebuilt with `TENTACLE_SENSORS_DEV=1`.

1. Record, lock, walk 10 min ⇒ `sensor_status` on the Mac shows the source; `sensor_read` covers the window.
2. **The 60-min locked run over the real relay link** (risk 1 from S0): gaps p95 ≤ 2 × 60 s, ≥ 99 % coverage. This doubles as R60.
3. During that run, have a session ask a permission on the Mac ⇒ **the phone gets the banner** (F-S5-15, the ghost-attachment check).
4. Airplane mode for 10 min mid-run, then off ⇒ the backlog arrives, with no duplicates (F-S5-1).
5. Force-quit while recording, reopen ⇒ the queue is sent, and `app-closed` is shown (F-S5-4).
6. Reboot, unlock, open ⇒ the queue from before the reboot is sent (F-S5-5).
7. Restart `serve` mid-run ⇒ the unacked tail arrives, and the window fills from the restart onward (F-S5-10).
8. Change the target to a second computer ⇒ data lands there (F-S5-6). Needs S6's Settings, or the harness of Q14.
9. A `serve` from before S2 ⇒ `unsupported`, and the queue is kept (F-S5-8).
10. The battery runs B0, R60, R10 and R60-LPM, with the iOS version noted.
11. *Rev 1:* during the 60-min locked run, the app log shows **zero `not-saved`**, and the persist count ≥ the push count (finding 7: the class-C write while locked, which the simulator cannot show).
12. *Rev 1:* revoke the phone on the Mac mid-run ⇒ the phase becomes `revoked`, and the app log shows no dial after the first denied handshake (finding 4).
13. *Rev 1:* check 3 again (a Mac permission ask during the locked run ⇒ the banner arrives). It is the device half of the journey's step 4 (finding 5).

#### Owner question Q14 — how S5's device checks run before S6 has a UI

S5 adds no UI, and nothing can start recording before S6's Settings section exists.

**Recommendation: run S5's device checks together with S6's.** S5 merges with its unit tests, the journey test and the simulator build. Its task stays in `execution` (the AGENTS §10 live-use rule) until the combined run records the checks above. Nothing user-visible ships in between: `SENSORS_SHIPPABLE` stays `false` until S6.

The alternative is a dev-only harness in S5 (a `__DEV__` deep link that pairs the first strap found and starts recording). It is throwaway code, and a Debug build would skew the battery numbers anyway.

#### Owner question Q15 — refill the daemon window after a `serve` restart?

Umbrella F13 says a restarted `serve` is refilled from the phone's retained data (≤ 24 h). The approved retention is "delete on ack" (§6), and S1's reducer does that. So **nothing acked is retained**, and F13 cannot hold as written.

**Recommendation: no refill in S5.** Accept that after a `serve` restart the model sees data from the restart onward; `sensor_status` already shows the span held. Restarts mid-run are rare. Keeping 12 h of acked data on the phone means a larger file, a costlier rewrite every minute, and a second retention rule.

If the owner wants refill: add `retainAckedMs` to core, a later slice after the battery numbers.

#### Notes / debt

- **Default target.** S5 uses "the only paired computer, else none", not Q2's "last attached", because no store records the last attached computer. S6 can add one when it adds the picker.
- **Segment files** instead of one rewritten JSON file, only if R60-off shows the rewrite matters.
- **Duplicate after a computer change.** Data the old computer got but never acked is sent again to the new one (F-S5-6). It is accepted: it is rare, and both copies are real data.
- **X → Y → X switch (rev 1, finding 11).** Entries sent to X without an ack, then a switch to Y and back to X before Y ever resynced, are re-sequenced on X and duplicated there. Nothing is lost. Same class as F-S5-6; accepted as rare.
- **Residue after recording stops in the background.** It is sent at the next foreground, or at the next recording. There is no `beginBackgroundTask` in S5.

#### S5 plan revision 1

*— claude-opus-5-5, 2026-12-27 — answers «Plan review — S5» (REQUEST-CHANGES)*

| # | Finding | Resolution |
|---|---|---|
| 1 | HIGH: a remote `InvalidParams` drains the queue into `refused` | **Fixed.** Every push is validated locally first (`SensorPushParamsSchema` + `validateBatch`). Only a batch that fails LOCALLY is dropped (counted + gap). A bad `sources` entry is omitted. A remote refusal of a locally valid single batch ⇒ phase `error`, the entry is kept, retried at the next `linkUp`. Changed: Design 4, F-S5-12, uploader tests (including the envelope-refusal case: queue length unchanged). |
| 2 | HIGH: a budget floor below one entry stalls `nextPush` | **Fixed at the source.** `nextPush` always takes the first entry (Design 1a′; `append` guarantees it fits 512 KiB). Changed: Design 1 and 4, new F-S5-22, an outbox test and an uploader test with an ECG backlog at the 16 KiB floor. |
| 3 | HIGH: persist-before-push vs. "run in memory"; `storage-locked` merge undefined | **Fixed.** Three explicit persistence modes (Design 4). `memory` (refused file) pushes without a persist, safe because a reload re-sequences (1b): pinned by a kill-and-reload test. `loading` (`storage-locked`) neither pushes nor writes; appends go to a pre-load outbox that is re-appended after the file's entries once it loads. A set-aside file ⇒ a fresh `durable` file. A `durable` write failure keeps persist-before-push. Changed: Design 4 and 5, F-S5-5, F-S5-14, store and uploader tests. |
| 4 | MEDIUM: the revoke signal is wrong; redials for the whole run | **Signal fixed; the redial claim rebutted with evidence.** `unauthorized` is rethrown unchanged by `firstAnswering` (`address-dial.ts:26, 147-149, 181`), is terminal in `terminalReason` (`link-machine.ts:98-101`), and `RemoteClient.stop` ends the redials (`remote-client.ts:4760-4766`). So the redial loop already ends at the first denied handshake. The uploader now takes `revoked` from the link's `stopped` plus the sensor link's own diagnoser, and the recorder closes the link. Changed: Design 4, F-S5-7, uploader test, a journey variant (no dial after the first denied handshake), owner check 12. |
| 5 | MEDIUM: the journey's no-attachment claim is vacuous | **Fixed.** The journey attaches a session on the real main link, takes `holdWhile` on the sensor link, suspends both, and asserts through the push-observer seam (`session-host.ts:510, 2476`; `hosted-session.ts:4404, 4439`) that the audience is `clients 0` and excludes the phone, while the store's high-water keeps rising. Mutation: hold on the main link ⇒ red. Owner check 13 is the device half. |
| 6 | MEDIUM: a shared diagnoser | **Fixed.** `dialDeps` excludes `diagnosis`; the sensor link has its own `createLinkDiagnoser()` (`App.tsx:388-400, 877`). Source pin + unit test. New F-S5-23. |
| 7 | MEDIUM: wrong file-protection rationale; no device check | **Fixed.** Design 6 now says the tmp write precedes `protect`, so the real guards are the directory class and the `app.json` pin; the per-file call is belt and braces. The simulator readback is stated as plumbing only. Owner check 11: zero `not-saved` and persist count ≥ push count during the locked run. |
| 8 | LOW: the gate side effect on the notification path | **Stated** in Design 3: a `hold(ms)` expiring while suspended now closes the answer's socket; bounded, covered by the fallback; `notification-answer.test.ts` green unchanged. |
| 9 | LOW: the open order in the background | **Fixed.** Open ⇒ `holdWhile` ⇒ `suspend` (Design 7). Pinned by a source order check and a unit test (one dial, first channel kept). |
| 10 | LOW: premise inaccuracies | **Fixed:** `app.json:15-21` (also `time-sensitive`), `modules/tentacle-sensors/ios/SensorHub.swift:85-90`, the outbox root is `Paths.document` (`outbox-fs-expo.ts:29-32`). |
| 11 | LOW: X → Y → X duplicate | **Added to Notes** (same class as F-S5-6: duplicated, never lost). |

Size and blast are unchanged (L · load-bearing). No owner question was added. Q14 and Q15 are still open.

## Execution

### S0 spike — 2026-12-26 (owner run)

*— claude-opus-5-5, 2026-12-26*

**What ran.** A throwaway SwiftUI app (separate bundle id, never the tentacle app), built and installed on the owner's iPhone 12 Pro from `.tentacle/tmp/mobile-sensors-spike/` (gitignored; nothing tracked changed). It had:
- `UIBackgroundModes = [bluetooth-central]` and a restoration identifier;
- a hand-written 0x2A37 parser;
- a 5 s lifecycle/battery tick, an append-only JSONL log (file protection `completeUntilFirstUserAuthentication`), and `NWPathMonitor`;
- a push of the new samples every ≥ 10 s as an **HTTPS POST**, each wrapped in `beginBackgroundTask`, to a small token-protected receiver (`sink.ts`) on a host the owner chose, reached over cellular.

The phone log was pulled with `devicectl`. It was analysed with `bun analyze.ts run-2612.jsonl sink-2612.jsonl` (times in UTC). The log also holds an earlier 5-min run; the numbers below are the last run only.

**The run** (the owner's description: outdoors-equivalent, phone locked in a pocket, Wi-Fi off). Run time 12:01:58 → 12:44:26 UTC, **42.5 min**.

| Measure | Result |
|---|---|
| Samples | **2548**, of which **2537 in background**. All carried RR (2548/2548), 1–3 RR values per notification. **Contact: never reported.** `contact` is `null` in 2548/2548: the "contact supported" bit of 0x2A37 was never set (*rev 1*: it was wrongly given as "0 without skin contact", which counted only `false`). The raw flags byte was not logged, so whether the H10 omits it over 0x180D is undecided. |
| Gap between samples | p50 0.99 s · p95 1.49 s · p99 1.98 s · **max 2.5 s**. 91 samples arrived < 0.2 s after the previous one (queued deliveries). |
| Link | **0 disconnects**, 0 connect failures, 0 relaunches, 0 restorations, 0 memory warnings, one process id for the whole run. |
| Process alive | 5 s tick gaps max 5.3 s, none > 15 s: the app was never suspended. |
| Network | cellular only (every path update reported cellular, none Wi-Fi). |
| Pushes | **241/241 ok** (239 in background), 0 failed, 0 background tasks expired. Latency p50 159 ms · p95 322 ms · max 748 ms. 1–12 samples per push. Time between successful pushes p95 11.2 s · **max 12.0 s**. |
| Receiver | **2548/2548** of the run's samples received, 0 missing, no duplicates. Sample → receive delay p50 5.1 s · p95 10.0 s · max 13.0 s. *Filter (rev 1):* `analyze.ts` with the sink prints `2641 rows … 103.6 %`, because the sink file also holds the earlier run (seq 244–336). The figures here keep only the sink rows whose `seq` belongs to the last run (3189–5736, one pid). |
| Strap | The H10 advertises **0x180D** and **FEEE**. Its GATT list: 0x180D, 0x180A, 0x180F, FEEE and two Polar-specific services, one of them the PMD service ECG/ACC need. |
| Battery | 40 % → 25 % in 0.71 h = **21.3 %/h** (1 % resolution, not charging). **19 unlock events** during the run: these count `protectedDataDidBecomeAvailable` (10 locks against 19 unlocks), a proxy for the phone being opened, not screen-on time. Low Power Mode **off** (0/509 ticks). |

**Incidental, outside the run window.** Between the two runs, in the background, the strap dropped once (CBError 6, "connection timed out"). The pending `connect` re-established the link 1.9 s after the `disconnected` event, and notifications resumed. The data gap was **8.5 s**, because the last sample came 6.7 s before the event (the supervision timeout).

**Against S0's pass criteria** (Implementation, *Load-bearing assumption*):
- Delivery gaps p95 ≤ 2 × the batch interval, no unreported gap > 60 s: **met**. Push gap p95 11.2 s and max 12 s against 20 s, BLE max 2.5 s.
- ≥ 99 % of samples received within the run: **met**, at 100 %.
- Battery ≤ 5 %/h: **not met as measured** (21.3 %/h). The number is confounded. It includes 19 unlocks of screen-on time and a cellular push every 10 s, and there is no baseline of the same phone without the spike. The 1 % resolution over 15 points is coarse. The spike's own share of the drain is unknown.

**What S0 did NOT test:**
- **The relay WebSocket to `serve`.** The push was a plain HTTPS POST, a fresh short request per batch inside its own background task. A long-lived E2E WebSocket kept usable across BLE wakes is a different path, still unproven.
- **Force-quit behaviour.** The README's extra step was not run.
- **The full 60 min.** The run lasted 42.5 min.
- **The H10's "2 simultaneous connections"** (Polar SDK + 0x180D, or phone + Watch).
- **The Polar SDK**, and with it ECG/ACC.
- Not tested either: Low Power Mode on, an iOS memory kill and restoration, a walk out of range, and a generic non-Polar 0x180D strap.
- *Added in rev 1:*
  - **Skin contact.** It was never reported (above).
  - **Store-and-forward after the run.** Nothing was lost, so the third criterion's "the rest arrive via store-and-forward" path never ran.
  - **The iOS version.** It is not in the log, although the load-bearing assumption names one. The owner states it when recording S4's device checks.
  - **Bluetooth off/on mid-run.** S0 ran the `poweredOn` reconnect only at a foreground start.

**Conclusion.**
- **Background reception holds.** A locked iPhone in the background, on cellular, kept receiving the H10's 1 Hz HR+RR over plain 0x180D for 42.5 min with no gap over 2.5 s and no suspension.
- **Network I/O inside the BLE wakes held a 10 s cadence**, with every sample delivered within 13 s. So the BLE half of the assumption holds on the owner's phone. Location is not needed (Q4 stays "no").
- **S0 did not pass all its criteria.** The battery criterion failed. Starting S4 anyway is an **owner decision (Q13)**, not something S0's result settles.
- **Risks still open:**
  1. **The relay WebSocket** across BLE wakes, S5's risk. S5 must re-run a locked run over the real link before it is done.
  2. **Battery.** 21 %/h is far above the ≤ 5 %/h target. S5 measures it with a baseline, few unlocks and 60 s batching when no coach is live (Design §7).
  3. **Restoration after a memory kill, and force-quit**, S4's device checks.
  4. **The full hour and Low Power Mode**, to be re-run with S5.
  5. **The 2-connection and Polar SDK questions**, moved with Q12.
  6. **Skin contact on the H10 over 0x180D** (rev 1). S4's device check logs the raw flags byte.


### Execution — S4

*— claude-opus-5-5, 2026-12-26*

Branch `feat/mobile-sensors-native`, on `38a344263`. Executed as planned (Implementation — S4, revisions 1–2, owner answers Q12–Q13: no `PolarDriver`). The repro is the plan's: `grep -rn "CoreBluetooth\|UIBackgroundModes" apps/mobile/src apps/mobile/modules` printed nothing before this branch.

**As built, in the plan's file order:**

0. **Core fix F-S4-15.** `packages/core/src/sensors/outbox.ts:179`: an append that queues nothing but reports a gap now SETS `pendingGap[key]` (it only kept an already-pending one). Test `packages/core/test/sensors/outbox.test.ts:150`, **red first** (`Expected: true / Received: undefined`, 13 pass 1 fail), then green.
1. **Module** `apps/mobile/modules/tentacle-sensors/`: `expo-module.config.json` (module + `appDelegateSubscribers`), `app.plugin.js`, `README.md`.
2. **Swift** `modules/tentacle-sensors/ios/`:
   - `SensorCore/SensorCore.swift` (Foundation only): `parseHRM` (keeps the raw `flags` byte), `parseBattery`, `rrMs`, `flushIntervalMs` (1 s active / 10 s background), and the `Batcher` (900-sample ring per `(sensor, channel)`, overflow drops the oldest + counts + marks `gapBefore`; `markGap`, `discard`; a clock step back clamps the TIME, never the value).
   - `SensorDriver.swift` (protocol), `HrsDriver.swift` (0x180D/0x2A37 notify, 0x180F/0x2A19 read + notify when offered; a channel is reported only once the strap sent it; the flags byte is logged to the unified log when it changes, `HrsDriver.swift:133`).
   - `SensorHub.swift`: ONE `CBCentralManager(delegate: self, queue: .main, …)` (`:338`), restore key only under `if Self.backgroundDeclared` (`:335`), which reads `Bundle.main` `UIBackgroundModes` at run time (`:38`). Every non-private method starts with `dispatchPrecondition(condition: .onQueue(.main))`. Pending `connect` after every disconnect and on `poweredOn`; `willRestoreState` re-adopts paired peripherals only (`:207`), notify re-enabled on `poweredOn` if off; `lastSampleAt` written on background, on a disconnect and ≤ every 30 s while recording; flush to JS only while JS observes (`OnStartObserving`), else the bounded ring keeps it for `drain()`.
   - `TentacleSensorsModule.swift`: six `AsyncFunction(…).runOnQueue(.main)`, no `Function(`. `TentacleSensorsAppDelegate.swift`: returns early without `bluetooth-central` (`:16`), else starts the hub for a Bluetooth relaunch or a persisted paired list.
   - `TentacleSensors.podspec`: `ExpoModulesCore`, frameworks `CoreBluetooth`, `UIKit`.
3. **Swift tests**: `native-tests/PushCoreTests/Package.swift:36-43` (+ target `SensorCore`), `Sources/SensorCore` → `modules/tentacle-sensors/ios/SensorCore`, `Tests/PushCoreTests/SensorCoreTests.swift` (8 tests), fixture `apps/mobile/test/fixtures/hrm-2a37-v1.json` (11 HRM + 5 battery cases, synthetic).
4. `apps/mobile/app.json:80`: the plugin, after the speech plugin.
5. **JS** `apps/mobile/src/`: `sensor-native.ts` (the port, types only), `sensor-native-expo.ts:67` (the ONE `requireOptionalNativeModule("TentacleSensors")`), `sensor-bridge.ts` (pure: `statusOf` `:91`, `appendInputOf` `:111`, `seedEvents` `:148`, `stepBridge` `:211`).
6. **Tests** `apps/mobile/test/`: `fake-sensor-port.ts`, `sensor-bridge.test.ts` (27), `sensor-plugin.test.ts` (11), `sensor-wiring.test.ts` (12); `voice-wiring.test.ts:118` F6 reworked (runs every local plugin of `app.json` in order, default and with the env, plus the speech plugin on an existing `bluetooth-central`).

No protocol, daemon, client, cli or tui file changed; no `protocol.d/` note; no changelog fragment (S6). `SENSORS_SHIPPABLE` is `false` (`app.plugin.js:15`).

**Red first, then every named mutation (applied once, seen red, reverted):**

| Test file | Red first | Mutation → red case |
|---|---|---|
| `outbox.test.ts` | the new case on the S1 code (above) | — (the red IS the S1 code) |
| `SensorCoreTests.swift` | `unable to resolve module dependency: 'SensorCore'` | overflow without `ring.gap = true` → `testOverflowDropsTheOldest…` (`gapBefore: false` ≠ `true`) |
| `sensor-bridge.test.ts` | module missing (0 pass, 1 error) | drop `gapBefore` propagation → 3 fail (incl. «a gap whose values are all out of bounds…»); skip the paired check after `forget` → «a batch after forget is ignored…»; stop counting out-of-bounds → «an out-of-bounds HR is dropped and counted»; filter `v` without `dt` → «v and dt stay aligned…» (+1); `restored: true` → a `scan` command → «restored with a paired id ⇒ connecting, a drain, and no scan» |
| `sensor-plugin.test.ts` | module folder moved away: with `sensor-wiring` + `voice-wiring`, 17 pass 4 fail 2 errors | assign `["bluetooth-central"]` → «keeps audio, in order» (+1); ignore the gate → «gate closed: no background mode…» (+1) |
| `sensor-wiring.test.ts` | (same run) | restore key passed unconditionally → «the restore key only under the bluetooth-central check»; one `.runOnQueue(.main)` deleted → «every AsyncFunction runs on the main queue»; one `dispatchPrecondition` deleted (extra) → «every non-private SensorHub method…» |
| `voice-wiring.test.ts` F6 | (same run) | the sensors plugin appends `audio` → «with TENTACLE_SENSORS_DEV=1 …»; the speech plugin assigns `UIBackgroundModes = ["audio"]` → 3 fail, incl. «the speech plugin keeps an existing bluetooth-central» |

After each revert the file is green again (bridge 27/27, plugin 11/11, wiring 12/12, voice-wiring 19/19, Swift 8/8).

**iOS native build** (`expo prebuild -p ios --no-install --clean`, `pod install`, `xcodebuild -workspace tentacle.xcworkspace -scheme tentacle -configuration Debug -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' ARCHS=arm64` with `XCODE_XCCONFIG_FILE=apps/mobile/e2e/sim-arch.xcconfig`, `CODE_SIGNING_ALLOWED=NO`; logs in `.tentacle/tmp/mobile-sensors-native/`):

| Prebuild | Info.plist (generated, and in the built `tentacle.app`) | `NSBluetoothAlwaysUsageDescription` | Build |
|---|---|---|---|
| default (no env) | `UIBackgroundModes` **does not exist** | present (the S4 string) | **BUILD SUCCEEDED** |
| `TENTACLE_SENSORS_DEV=1` | `UIBackgroundModes = [bluetooth-central]` | present | **BUILD SUCCEEDED** |

`pod install` printed `Installing TentacleSensors (1.0.0)`; the generated `ExpoModulesProvider.swift` registers `TentacleSensorsModule` and `TentacleSensorsAppDelegate`. No warning or error from any `modules/tentacle-sensors/` source in either log. `expo prebuild` changed no tracked file. The generated `apps/mobile/ios/` and the DerivedData were deleted afterwards. Not launched on a simulator: the booted simulators belonged to other sessions, and the simulator has no Bluetooth anyway.

**Drift from the Implementation, and why:**
- **`SensorDriver` is callback-shaped, not `async`.** CoreBluetooth delivers on the main queue, the hub's one owner (F-S4-14); an `async` driver would hop executors for nothing. Same members otherwise (`id`, `scanServices`, `matches`, `sensor`, `channels`, `start()`).
- **The pairing completes at the strap's first measurement**, not at the connect: only then does the hub know whether the strap sends RR or contact bits, so `info.channels` never claims a channel the strap does not send (F-S4-9, F-S4-16). `battery` is listed once a level was read.
- **Port surface additions** (native → JS only, no wire): `bluetooth: "unknown"` (the central not created yet), the snapshot's `recording`, `lastSampleAt` and `paired` list (the bridge needs them to seed the registry after a relaunch and to write `permission-revoked` / `app-closed`), `malformed` in `batches` (F-S4-10's count), `link.kind` values (`pairing`, `pairFailed`, `connecting`, `connected`, `channel`, `disconnected`, `forgotten`) with `at`. Status keys: `permission-restricted`, `permission-undetermined`, `bluetooth-resetting`, `bluetooth-unknown`, `unsupported`, `ready` beside the plan's three.
- **Background BLE only while recording**: entering the background with recording off cancels the paired links (they come back on the next foreground). The plan was silent; without it a merely paired strap would keep a non-recording app awake.
- **A new process while recording marks `gapBefore`** on every known channel of each paired sensor (`SensorHub.swift:81`): what happened between the last sample and the relaunch is unknown, so it is reported, never hidden. It can over-report once after a successful restoration; S5 reads it as a gap marker, not a measured gap.
- **`state` on `poweredOff` / `unauthorized`** reports every up link `disconnected{reason: "bluetooth-off" | "permission-revoked"}`; a disconnect error is `cb-<code>` (S0's timeout is `cb-6`).
- **The xcodebuild needs `ARCHS=arm64` + the e2e `sim-arch.xcconfig`**: the generic-simulator build first failed in `TentaclePq` (`Unable to resolve module dependency: 'TentacleAwsLc'`, the aws-lc xcframework has no x86_64 simulator slice). Pre-existing, unrelated to S4; the repo's own e2e build uses the same xcconfig.
- The aws-lc `vendor/` (gitignored) was copied from another worktree and confirmed by `bun scripts/awslc-ios.ts` («up to date, aws-lc v5.15.0»).

**Gate:** `bun run check` exit 0 — typecheck clean, `biome check` 4027 files no fixes, tests **30653 pass · 29 skip · 0 fail**. Base `38a344263` in a separate worktree (`bun install --frozen-lockfile`, `bun run test`): **30599 pass · 29 skip · 0 fail**. +54 = the new tests (27 bridge + 11 plugin + 12 wiring + 1 outbox + 3 more in F6); same skips (none added: no `skip`/`if`/`todo` in the new tests). `bun run test:swift`: 68 tests, 0 failures (8 new `SensorCoreTests`).

**Unverified (needs the device):** everything CoreBluetooth does at run time — pairing, notifications, background delivery, restoration, permission flows. No UI calls the port yet (S6), so on-device checks need a small dev harness or S6. The simulator has no Bluetooth: it can only show that the app starts.

**On-device checks for the owner.** Not run by the agent (nothing was installed on the owner's iPhone). Caution: the dev build carries the App Store app's bundle id (`so.tentacle.app`), so installing it on the phone would REPLACE the App Store install; run the checks on a second device, or with a temporary bundle id as S0 did. No UI drives the port before S6, so the checks need S6's Settings section or a small dev harness. The S4 plan's device checks, as a recipe:
1. Prebuild **with** `TENTACLE_SENSORS_DEV=1` (`TENTACLE_SENSORS_DEV=1 bunx expo prebuild -p ios --clean`), build to the phone. Check in the built `Info.plist`: `UIBackgroundModes = [bluetooth-central]`.
2. Once, a build **without** the env: tap Search ⇒ no crash, the status reads `background-off` (F-S4-17).
3. Pair the H10 through the module (Search → pair). Record the iOS version.
4. In Console.app (subsystem `so.tentacle.app`, category `sensors`), the **raw 0x2A37 flags byte**, strap worn and then taken off (F-S4-16: does the H10 set the contact bits over 0x180D?).
5. Recording on, a 10-min locked run: gaps similar to S0 (p95 ≈ 1.5 s, max ≤ 2.5 s), batches arriving every ~10 s in background.
6. Bluetooth off then on mid-run ⇒ `disconnected · bluetooth-off`, then `connecting` → streaming, the first batch after it `gapBefore`.
7. Walk out of range and back ⇒ the data gap measured from the last sample before it (F-S4-6, S0: 8.5 s).
8. Memory kill with the strap streaming (Xcode: debug → kill the process under the debugger while backgrounded) ⇒ restoration or not, written down (`restored: true` in `state`, F-S4-4).
9. Force-quit while recording, reopen ⇒ `disconnected · app-closed` since the last sample (F-S4-5).
10. Revoke Bluetooth in Settings while recording, reopen ⇒ `permission-revoked`; grant it again ⇒ recording resumes (F-S4-2).
11. A generic non-Polar 0x180D strap, if available.

## Review

## Plan review — S4

*— claude-opus-5-5, 2026-12-26 (fresh context; SAME model as the plan's author, so shared blind spots may survive — a different-family pass is advisable for this load-bearing slice)*

**VERDICT: REQUEST-CHANGES** (plan only, no code; findings 1, 6, 7, 8 must be fixed in the plan before Execution).

**Gate:** not run (no code in this review). **S0 numbers:** re-derived with `bun analyze.ts run-2612.jsonl [sink-2612.jsonl]` plus a filter on the run window (log lines `run_start` → `run_stop` of the last run). Matching: 42.5 min; 2548 / 2537 in background; gaps p50 0.99 · p95 1.49 · p99 1.98 · max 2.5 s; 91 bunched; 0 launch / restore / disconnect / connect_failed / memory warning; one pid; tick max 5.3 s, 0 over 15 s; 40 → 25 % in 0.71 h = 21.3 %/h; LPM 0/509; 80 path updates, all cellular; 241/241 pushes, 239 in background, p50 159 · p95 322 · max 748 ms, 1–12 samples per push; push gap p95 11.2 · max 12.0 s; sink 2548/2548 unique for the run, delay p50 5.1 · p95 10.0 · max 13.0 s; RR 2548/2548; median HR 157; GATT list; the CBError 6 between the runs.

**Premise table (S4, tree `8ab2df0fd`):** all TRUE — `tentacle-speech/expo-module.config.json:1-6`; podspec `:9,14,17`; `app.json:35-40, 52, 79, 90`; no CoreBluetooth in `src/` or `modules/`; autolinking 58.0.14 `apple.js:146` (`appDelegateSubscribers`); expo-modules-core 58.0.24 `ExpoAppDelegateSubscriber.swift:7-25`; `app.plugin.js:9-18` (static `config.ios.infoPlist` spread, app is CNG: no `ios/` tracked); `pairing-guards.test.ts:245-264`; `voice-wiring.test.ts:84-96, 98-108, 110-114` (F6 reads only `app.json`: correctly flagged as vacuous after S4); `speech-native.ts:1-9`, `speech-native-expo.ts:1-11`, `pq-native-expo.ts:11-14`; `PushCoreTests` symlink pattern; `package.json:43`; `registry.ts:8-11, 33-74`; `outbox.ts:36, 153`; `sample.ts:57`; `sensor.ts:39-90`; `TODO.md:91`; `voice-conversation.md:249` (P2b writes `audio` from the speech plugin). One premise is FALSE in the S0 section, finding 1.

**Findings**

1. **(S0 / Q12, important) "0 without skin contact" and "0x180D alone delivered … contact" are false.** `contact` is `null` in **2548/2548** samples: the strap never set the "contact supported" bit over 0x180D (the spike's parser, `HRM.swift:26-27`, maps the bits per spec, so either the H10 does not report it on 0x180D, or the bits differ; the raw flags byte was not logged, so this is undecided). `analyze.ts` counts only `contact === false`, so its "0" is vacuous. Consequences: the Execution table row and Q12 (`:469`, "Everything S4–S6 need … contact … is covered by `HrsDriver`") must be corrected. Contact is what the umbrella's F2, the live view's `contact ✓` / `no skin contact` and `sensor_read`'s coverage line depend on. Either the owner accepts "no contact for the H10 until S7" (Q12 then carries that cost explicitly), or that weighs for `PolarDriver` in S4. Add to S4's device checks: log the raw flags byte of 0x2A37 on the H10.
2. **(S0, nit) Sink coverage needs its filter stated.** `analyze.ts` with the sink prints `2641 rows … 103.6 %`. The doc's 2548/2548 holds only for the run (one pid, seq 3189–5736); the 93 extra rows are the earlier run (seq 244–336). Say so, or fix the script, so the number is reproducible from the command the doc gives.
3. **(S0 / F-S4-6, nit) The CBError 6 drop cost ≈ 8.4 s of data, not 2 s.** The reconnect came 1.7 s after the `disconnected` event, but the last sample was 6.7 s before it (supervision timeout). F-S4-6 and the `gapBefore` expectations should use the data gap.
4. **(S0, nit) Not-tested list: add four items.** (a) Contact (finding 1). (b) Store-and-forward after the run: no loss happened, so the third pass criterion's "the rest arrive via store-and-forward" path was never exercised. (c) The iOS version is not in the log, though the load-bearing assumption names a version. (d) Bluetooth off/on mid-run (F-S4-3 cites "S0's path" for `poweredOn`, but S0 only ran it at a foreground start). Also, "19 unlocks" counts `protectedDataDidBecomeAvailable` events (`App.swift:37-38`, 10 locks vs 19 unlocks). It is a proxy, not screen-on time: label it so. Otherwise the list is honest: relay WebSocket, force-quit, 60 min, two connections, SDK/ECG, LPM, memory kill and range are all correctly listed.
5. **(S0, nit) The battery criterion failed.** The doc says so honestly and explains the confounders. Proceeding to S4 anyway is an owner decision; record it as one, not as "S4 can start".
6. **(S4 / F-S4-1, important) The App Review gate has no mechanism.** Store builds are real (`store-builds.json`: build 22 live). Once S4 merges, the plugin is in `app.json`, so any release cut from `main` before S6 ships `bluetooth-central` + CoreBluetooth with no user-visible feature, and nothing stops it. "The release step is gated" needs a concrete gate and a test. For example: `bun run release` / `release-plan.ts` refuses while the plugin is registered and the S6 marker is absent; or the plugin is applied only under a dev-build env flag until S6 flips it; or S4–S6 merge as one release train.
7. **(S4, important) Threading is undesigned.** CoreBluetooth delegates run on the main queue (as planned), but Expo `Function`/`AsyncFunction` bodies run off the main queue by default. The ring/batcher is shared by `drain()`, the flush timer and the delegate, and restoration (`willRestoreState`) can arrive before JS exists. Name ONE serial owner for all `SensorHub` state (main, with `.runOnQueue(.main)` on every function, or a private queue), add it as a failure mode, and add a source pin in `sensor-wiring.test.ts`.
8. **(S4 bridge, important) A gap can be lost silently.** Shown by execution (`.tentacle/tmp/mobile-sensors-s4-review/gap.ts`): `append(s, {…, v: [], dt: [], gapBefore: true})` leaves `pendingGap` empty, and the next batch has no `gapBefore`. `outbox.ts:159-177` honours `input.gapBefore` only when something is queued. The plan has the bridge drop out-of-bounds values, so a native batch carrying `gapBefore` whose values are all dropped turns a reported gap into a silent one. Also, `validateBatch` (`sample.ts:57`) takes a `SensorBatch` (with `seq`) and only COUNTS out-of-range values; it drops nothing. The plan must say how the bridge filters `v` and `dt` together using `inBounds` (`sample.ts:44`, no second bounds table), and how a gap survives an empty result. Either the bridge carries it to the next non-empty input, or `append` records `pendingGap` from an empty input (an S1 core fix, then with its own red test). Add the case to `sensor-bridge.test.ts`.
9. **(S4 / F-S4-2, medium) Revoking a permission kills the app.** iOS terminates an app when its privacy permission changes in Settings, and does not relaunch it for Bluetooth. So "recording stays on and resumes when granted" is really the force-quit path (F-S4-5): the next launch must report `disconnected{reason: "permission-revoked"}` (or `app-closed`) from the persisted state. Fix the convergence and the device check.
10. **(S4 tests, medium) Non-vacuity is named only for the plugin and F6.** "Red because the module is missing" is red by absence, not by a broken property. For `sensor-bridge.test.ts`, name mutations: drop `gapBefore` propagation; skip the registry's `ignored` handling after `forget`; stop counting out-of-bounds values; route `restored: true` through a scan. Also make the reworked F6 run **every local plugin in `app.json` order** and assert both `bluetooth-central` present and `audio` absent. That pins the P2b merge in both orders: today it would pass with an assigning speech plugin registered before the sensors one, and break silently the day the order changes.
11. **(S4, nit) Unspecified details.** (a) The RR time rule: several RR values in one notification share the arrival time — say which `dt` each gets, in order. (b) `lastSampleAt` persisted at 1 Hz to `UserDefaults`: throttle it (e.g. on background, and every N s). (c) The Execution table's "Median HR 157 bpm" is the owner's health data in a tracked file. It is aggregate, but nothing in the review needs it, so consider dropping it (umbrella §6 Privacy).

**Attacks tried:**
- Plugin merge vs P2b. It holds for the sensors plugin alone, but the order-dependence exists (finding 10).
- `expo-notifications` adding a mode. No, `:90` is `false`.
- A committed `ios/` folder bypassing static `infoPlist`. No, the app is CNG.
- Autolinking subscriber support in the installed versions. Yes.
- Empty-batch gap. Silent loss confirmed (finding 8).
- Contact data. All null (finding 1).
- Sink totals. Need the filter (finding 2).
- A second central via Q12. Covered by F-S4-11.

**What holds:** one native seam + structural port, pure bridge, native decides nothing (§7 pure modules). No wire change and no `protocol.d/` note needed. The plugin as the single writer of the Bluetooth keys, appending. The bounded ring with counted drops. The restoration framed honestly as unproven. Q12's deferral reasoning (apart from the contact claim).

**How the author behaved:** the S0 section is careful and mostly exact, with confounders stated and no overclaiming except the contact line. The S4 citations are all accurate. The misses are the concurrency and empty-input edges, the classic gap of a happy-path-plus-table plan.

## Plan review — S4 round 2

*— claude-opus-5-5, 2026-12-26 (fresh context on «Plan revision 1»; same model as the author, so the round-1 caveat still applies)*

**VERDICT: REQUEST-CHANGES.** All 11 round-1 findings are closed. Revision 1's App Review gate opens one new crash path (finding R2-1). It is a small fix to the plan.

**Round-1 findings, re-checked against the log and the code:**
- **1 (contact): closed.** The table row, F-S4-16, Q12's contact cost and the raw-flags device check are all present. The Q12 caveat that the SDK may read the same 0x180D flags is fair.
- **2 (sink filter): closed.** The filter is stated in the Receiver row.
- **3 (disconnect gap): closed.** The gap re-measures to 8.52 s: 6.66 s before the `disconnected` event plus 1.87 s after it. "1–3 RR per notification" holds (counts 1: 11, 2: 1115, 3: 1422).
- **4 (not-tested list and labels): closed.**
- **5 (battery): closed.** It is now owner question Q13.
- **6 (App Review gate): closed, with R2-1 below.** "No scripted store build" is TRUE: the `xcodebuild` hits in `scripts/` are the aws-lc xcframework and the simulator e2e, and there is no archive or `eas` step.
- **7 (threading): closed.** `AsyncFunctionDefinition.swift:20, 142` (the default `expo.modules.AsyncFunctionQueue`) and `TentacleSpeechModule.swift:45` (`.runOnQueue(.main)`) are TRUE. The pin and its mutation are named.
- **8 (silent gap): closed.** The core fix at `outbox.ts:177` has its red test, and the bridge filters `v` and `dt` together with `inBounds`. The existing `outbox.test.ts:116` (gap by age) is unaffected.
- **9 (permission revoke): closed.**
- **10 (non-vacuity and plugin order): closed.** The reverse-order pin is sound: today's speech plugin spreads `infoPlist`, so the `bluetooth-central` entry survives it, and an assigning P2b plugin turns the test red.
- **11 (details): closed.** The median HR line is gone.

**New findings:**

1. **R2-1 (important) The gate makes `Info.plist` and the native code disagree, which can crash the app.** With `SENSORS_SHIPPABLE` false and no `TENTACLE_SENSORS_DEV`, the build has no `bluetooth-central`. `SensorHub` still creates its central with `CBCentralManagerOptionRestoreIdentifierKey` (Design 1). CoreBluetooth raises `NSInternalInconsistencyException` ("State restoration of CBCentralManager is only allowed for applications that have specified the bluetooth-central background mode") when that happens. So any call that creates the central (`state({ask:true})`, `scan`, a stale "has paired" flag) crashes a pre-S6 store build or a dev build made without the env. Fix: the hub reads `Bundle.main` `UIBackgroundModes` at run time and passes the restore key only when `bluetooth-central` is present (otherwise it creates no restorable central and `state` reports a written `"background-off"`). Pin this in `sensor-wiring.test.ts` (the restore key appears only under that check, with a mutation), add it as a failure mode, and make the device-check recipe say `TENTACLE_SENSORS_DEV=1` explicitly.
2. **R2-2 (nit) Design 1 still says the reconnect took "2 s".** The *Connect* line says "S0's path, which reconnected in 2 s in background". Align it with F-S4-6 (link back after 1.9 s, data gap 8.5 s).
3. **R2-3 (nit) Typo in Design 5:** "It and maps `state`".

**Attacks tried:**
- Re-derived the 8.5 s and the RR-per-notification counts from the log. Both hold.
- Grepped for any store-build script that would bypass the plugin. There is none.
- Checked whether the `outbox.ts` change breaks an S1 test (`:116` gap by age). It does not.
- Checked whether the F6 reverse-order pin is vacuous today. It is not.
- Checked the gate against CoreBluetooth's restoration precondition. That attack produced R2-1.

## Plan review — S4 round 3

*— claude-opus-5-5, 2026-12-26 (fresh context on «Plan revision 2»; same model as the author, so the round-1 caveat stands)*

**VERDICT: APPROVE.** Every round-2 finding is closed, and no new one was found. The plan may go to Execution once the owner answers Q12 and Q13.

**Round-2 findings, re-checked:**
- **R2-1: closed.** The restore key is passed only when the bundle's `UIBackgroundModes` contains `bluetooth-central`, read at run time (Design 1, F-S4-17). Without it the central is foreground-only, `state.background: false` → the written key `"background-off"`, and the AppDelegate subscriber returns early. The `sensor-wiring.test.ts` pin has its mutation (the key passed unconditionally ⇒ red). The device recipe names `TENTACLE_SENSORS_DEV=1` and adds a one-off no-crash check without it.
- **R2-2: closed.** Design 1 now gives the link back 1.9 s after the event and the data gap as 8.5 s, consistent with F-S4-6.
- **R2-3: closed.** The typo is fixed.

**Attacks tried:**
- Whether a gate-off build is still a coherent state. It is: a foreground scan and connect need no background mode. A persisted `recording` flag on such a build gets no restoration, and the build says so in writing (`background-off`), never with a silent gap.
- Whether the new `background` field touches the wire. It does not: it is a native → JS port field only, with no protocol or `protocol.d/` note.
- Whether S6's flip of `SENSORS_SHIPPABLE` still pins the change. It does: `sensor-plugin.test.ts` asserts `false` as a literal, so the flip is a visible diff.
- Whether stale text remains. A grep finds no remaining "reconnected in 2 s" or "It and maps".

**Left to Execution, as the plan states:**
- every named mutation seen red, then reverted;
- the core `outbox.ts:177` red → green;
- the device checks (raw flags byte, restoration, force-quit, revoke, iOS version), recorded with dates;
- the mandatory fresh-context code review.

## Review — S4

*— claude-opus-5-5, 2026-12-26 (fresh context, code review of `68ca77201`; SAME model as the executor and the plan reviewers, so shared blind spots may survive. A different-family pass is still advisable for this load-bearing slice.)*

**VERDICT: REQUEST-CHANGES.** Findings 1 and 2 must be fixed, each with a red-first test. The App Review gate, the restoration crash guard, main-queue threading, the outbox fix, the plugin merge and the build claims all hold.

**Gate (re-run):** `bun run check` exit 0. Typecheck clean; `biome check` 4027 files, no fixes; tests **30653 pass · 29 skip · 0 fail** (same as Execution). `bun run test:swift`: 68 tests, 0 failures (8 `SensorCoreTests`).

**Native build (re-run):**
- `expo prebuild -p ios --no-install --clean` with `TENTACLE_SENSORS_DEV=1` gives `UIBackgroundModes = [bluetooth-central]`. Without the env, `UIBackgroundModes` does not exist. `NSBluetoothAlwaysUsageDescription` (the S4 string) is present in both.
- Default config: `pod install` printed `Installing TentacleSensors (1.0.0)`. The Execution's `xcodebuild` (arm64 + `sim-arch.xcconfig`) gave **BUILD SUCCEEDED**, with no warning or error from `modules/tentacle-sensors/`. The built `tentacle.app/Info.plist` has no `UIBackgroundModes` and has the usage string. `ExpoModulesProvider.swift` registers the module and the subscriber.
- `ios/` and DerivedData were deleted afterwards. Nothing was launched or installed on any device.

**Mutations (each applied by the reviewer, seen red, then reverted; the tree is byte-identical, `git status` clean):**

| # | Mutation | Result |
|---|---|---|
| M1 | `outbox.ts`: drop `else if (needsGap) pendingGap[key] = true` | F-S4-15 case red (13 pass, 1 fail) |
| M2 | plugin assigns `[bluetooth-central]` | 2 red («keeps audio, in order», «run twice») |
| M3 | plugin ignores the gate | 3 red (F6 default, «gate closed», «any other value») |
| M4 | restore key passed unconditionally | «the restore key only under the bluetooth-central check» red |
| M5 | bridge drops `gapBefore` | 3 red (incl. the all-out-of-bounds gap) |
| M6 | speech plugin assigns `UIBackgroundModes = ["audio"]` | 3 red in F6 (incl. the reverse order) |
| M7 | AppDelegate `guard backgroundDeclared` removed | «returns early under the same check» red |
| M8 | one `.runOnQueue(.main)` removed | «every AsyncFunction runs on the main queue» red |
| M9 | `Batcher` overflow without `ring.gap = true` | `testOverflowDropsTheOldest…` red |

**Findings**

1. **(important) Buffered samples and the relaunch gap are thrown away before the bridge is seeded.**
   - *Mechanism.* In expo-modules-core 58.0.24, `OnStartObserving` with no event name fires on the first listener of any event (`ios/Core/Events/EventObservingDefinition.swift:59-64`). `sensor-native-expo.ts` `addListener` subscribes `state` first. Through `TentacleSensorsModule.swift:43`, the hub's `setObserving(true)` calls `flush()` at once (`SensorHub.swift:108-111`), and the main-queue timer keeps flushing after that. So the ring a restoration filled is emitted as a `batches` event before any snapshot has seeded the registry.
   - *Effect.* For a sensor still `unpaired` in the registry, `stepBridge` counts each batch as `ignored` and drops it (`sensor-bridge.ts:255-258`). The `drain` command the seed then issues (`:173`) finds an empty ring.
   - *Repro* (`.tentacle/tmp/mobile-sensors-s4-codereview/order.ts`, the native order replayed through the real bridge): `appends from the buffered flush: 0 ignored: 1`.
   - *Consequence.* The samples are lost, and so is their `gapBefore`, including the gap `SensorHub.swift:79-83` marks on every new process while recording. The outbox never sees the gap, so downstream it is silent: the same class as F-S4-15. The plan's F-S4-4 path ("samples buffer natively until JS calls `drain()`") does not hold as built.
   - *Fix* (the executor's choice): the hub does not flush until JS has taken its first snapshot (`state()`), or the bridge holds pre-seed batches and replays them after the seed. Add a test with the order `batches` → `state`.
2. **(important) The registry's link state can desync from the hub's for good.**
   - *Mechanism.* `emit` drops every event while JS is not observing (`SensorHub.swift:460-463`). The snapshot carries no per-sensor link state, so the seed (`sensor-bridge.ts:148-170`) has to guess it.
   - *(a) Restoration with the peripheral still connected.* `reconnectPaired` (`:358-360`) emits neither `connecting` nor `connected`. The seed sets `connecting`, so the registry stays `connecting` while the strap streams, and every `channel` event is ignored.
   - *(b) Cold launch with a paired sensor.* The AppDelegate subscriber creates the central before JS exists. `connect` emits `connecting` (`:371`) into the void, and the later `connected` is refused because the link is `disconnected`, not `connecting`. The registry shows `disconnected` while data flows.
   - *Repro* (`desync.ts`): `A restored+streaming: {"kind":"connecting"} ignored 1`, and `B cold, connecting missed: {"kind":"disconnected","since":10} ignored 1`.
   - *Consequence.* S6's live view and `sensor_read`'s link line would be wrong until the next disconnect/connect cycle.
   - *Fix:* the snapshot reports each paired sensor's current link (`connecting` / `connected` + channels / `disconnected{since, reason}`), and the seed uses it. Or the hub re-emits the current link state when observing starts. Add a test for each of (a) and (b).
3. **(nit) Every foreground re-runs `driver.start()` on an already connected peripheral** (`SensorHub.swift:403-405` → `:358-360`). It resets `channels`, re-emits a `channel` link for each channel, and rewrites the paired record each time. This is harmless to the registry (a set), but it is churn. Skip `start()` when the driver is already notifying.

**Premise table (code vs Execution):**

| Claim | Verdict |
|---|---|
| One `CBCentralManager(…, queue: .main, …)`, `:338` | TRUE |
| Restore key only under `backgroundDeclared` (`:335`), read from `Bundle.main` (`:38`) | TRUE |
| AppDelegate returns early without `bluetooth-central` (`:16`) | TRUE |
| `ExpoAppDelegateSubscriber` exists | TRUE: a typealias of `BaseExpoAppDelegateSubscriber & …Protocol`, `ExpoAppDelegateSubscriber.swift:50` |
| Six `AsyncFunction(…).runOnQueue(.main)`, no `Function(` | TRUE |
| `outbox.ts:179` fix and red test `outbox.test.ts:150` | TRUE (M1) |
| `SENSORS_SHIPPABLE = false` (`app.plugin.js:15`); `app.json:80` registers the plugin after speech | TRUE |
| No `PolarDriver` (Q12) | TRUE: no Polar file, no "polar" outside driver files |
| Gate counts 30653 / 29 / 0 | TRUE |
| Native build claims | TRUE for the default config (re-run); the dev prebuild plist re-checked |
| "samples buffer natively until JS calls `drain()`" (F-S4-4) | **FALSE as wired** (finding 1) |

**Attacks tried:**
- **App Review gate on a store build.** It holds: no `bluetooth-central` (plugin, prebuild and built `.app`), the usage string is present, the subscriber exits early, and no JS calls the port.
- **Restoration crash guard.** It holds: there is one site for the key, guarded at run time, and `launch()` re-checks the guard.
- **Threading.** It holds: every entry point asserts the main queue, `OnCreate`/`OnStartObserving` hop to main, and the timer and NotificationCenter observers run on main.
- **Plugin order and P2b.** It holds both ways (M2, M6).
- **Event order at JS start-up.** Broken: findings 1 and 2.
- **Privacy.** No personal detail in the diff, and the fixture is synthetic.

**What holds:** the slice matches the plan (revisions 1–2, Q12/Q13). The drift listed in Execution is reasonable and stated honestly. Native code decides nothing. The bridge is pure and well tested on the orders it covers. No protocol, daemon, client or TUI file changed.

**How the executor behaved:** thorough and honest. Every named mutation reproduces, the counts and build claims are exact, and the unverified device part is clearly marked. The miss is the native → JS start-up ordering. The pure bridge tests replay hand-picked orders, so they cannot see it.

**On-device checks for the owner** (Execution's list 1–11 stands; do NOT install on the iPhone that carries the App Store build — use a second device or a temporary bundle id). After the fixes, add:

12. A memory kill while recording, then reopen the app: the buffered samples arrive, and the first batch carries `gapBefore`.
13. A cold launch with a paired strap: the status reaches «streaming», not «connecting» or «disconnected».

## Execution — S4 round 2

*— claude-opus-5-5, 2026-12-26 — answers «Review — S4» (REQUEST-CHANGES)*

All three findings are fixed. The new tests were seen **red on the round-1 code first**: 7 bridge cases red with the `BRIDGE_HOLD_MAX` constant only (29 pass, 7 fail), and 4 source pins red (12 pass, 4 fail). They turned green after the fix.

| # | Finding | Fix (file:line) | Test, then mutation → red |
|---|---|---|---|
| 1 | Buffered samples and their gap are dropped before the seed | **Both ends.** *Native:* no batch is flushed until JS has taken a snapshot (`jsReady`, `SensorHub.swift:53, 127, 451`; the module calls `snapshot(ask:forJS: true)`; an emitted `state` also sets it). *Bridge:* `batches`, `link` and `info` events that arrive before the first snapshot are HELD (`sensor-bridge.ts` `hold` `:255`), then replayed after the seed (`onSnapshot` `:210`). The hold is bounded (`BRIDGE_HOLD_MAX = 64` batches events, `:86`). On overflow the oldest event is dropped, its samples are counted in `nativeDropped`, and its key's next batch carries `gapBefore`. The bridge half also covers the race where an event overtakes the `state()` result. | `sensor-bridge.test.ts:306`: «a restoration's buffered batch, gap included, survives the order batches → state», «a held batch of a sensor the snapshot does not list is still ignored», «the hold is bounded…»; `sensor-wiring.test.ts:169`. Mutations: no hold for batches → 2 red; `jsReady` dropped from the flush guard → 1 red. |
| 2 | Registry link desyncs from the hub | **The snapshot carries each paired sensor's current link** (`linkJSON` `SensorHub.swift:476`: `streaming{channels}` when the link is up or the peripheral is connected, `connecting` while a connect is pending, otherwise `disconnected{reason}` with the last reason) **and the hub's event sequence number** (`"seq": eventSeq` `:140`; every emitted event takes the next number, `:495`, whether or not JS is listening; `link`/`info` bodies carry it). The seed uses the link (`seedEvents` `:166`; a revoke while recording still wins, `app-closed` when no reason is known). A held `link`/`info` event with `seq ≤ snapshot.seq` is already reflected in the snapshot, so it is skipped; a newer one is replayed. (a) also natively: a restored peripheral that is still connected now emits `connected` (`:376`). Port types: `NativeLinkState`, `NativeSensorInfo.link?`, `seq` (`sensor-native.ts`). | `sensor-bridge.test.ts:357`: (a) restored + connected ⇒ streaming, and a later `channel` applies (0 ignored); (b) cold launch, `connecting` missed ⇒ `connecting`, then `connected` accepted; reason kept; revoke wins; held events older than the snapshot dropped and newer ones replayed; a stale held `connecting` never rolls back `streaming`. `sensor-wiring.test.ts:175` and «a restored, still-connected peripheral reports connected». Mutations: seed ignores the snapshot link → 5 red; replay ignoring `seq` → 2 red; `seq` dropped from the snapshot → 1 red. |
| 3 (nit) | A foreground re-runs `start()` on a connected peripheral | `reconnectPaired` calls `start()` only for a link that was not up, or a driver that is not notifying (`SensorHub.swift:378`; `HrsDriver.notifying` `:32`, also in the `SensorDriver` protocol). | «a foreground skips start() on a driver that already streams». Mutation `else {` → 1 red. |

Every mutation was reverted. After the reverts: bridge 36/36, wiring 16/16, plugin 11/11, voice-wiring 19/19.

**The reviewer's repros, re-run** (`.tentacle/tmp/mobile-sensors-native/round2.ts`, the same orders with the round-2 native shapes):
- `1 appends after seed: [{…"v":[120,121],"gapBefore":true}] ignored 0`;
- `A restored+streaming: {"kind":"streaming","channels":["hr"]} ignored 0`;
- `B cold: {"kind":"streaming","channels":[]} ignored 0`.

The reviewer's own scripts still print the old output for A and B, because they feed a snapshot without `link` (the round-1 native shape). That is the fallback path, kept for a hub that reports no link.

**Drift:** none from the reviewer's suggested fixes. Finding 1 got both of its suggested fixes, not one. The hold also covers `link`/`info` (needed by finding 2's race). The bridge fixture `PAIRED` and the pair-failure test now start with a `state()`, since JS always seeds first. A `link` before any snapshot is now held, not applied.

**Gate:** `bun run check` exit 0. Typecheck clean; `biome check` 4027 files, no fixes; tests **30666 pass · 29 skip · 0 fail**. That is round 1's 30653 plus 13 new tests (9 bridge, 4 wiring); the skips are the same 29 as on the base. `bun run test:swift`: 68 tests, 0 failures. **Native build** (default config, same command as round 1): `expo prebuild --clean` + `pod install` + `xcodebuild` (arm64, `sim-arch.xcconfig`) gave **BUILD SUCCEEDED**, with no warning or error from `modules/tentacle-sensors/`; the built `Info.plist` has no `UIBackgroundModes`. The dev variant was not rebuilt: neither the plugin nor any plist input changed in round 2. `ios/` and DerivedData were deleted afterwards.

**Unverified:** the device behaviour, as before. **On-device checks for the owner:** Execution — S4's list 1–11, plus the review's:
12. A memory kill while recording, then reopen: the buffered samples arrive, and the first batch carries `gapBefore`.
13. A cold launch with a paired strap: the status reaches «streaming», not «connecting» or «disconnected».

As before, do NOT install on the iPhone that carries the App Store build (same bundle id `so.tentacle.app`). Use a second device or a temporary bundle id.

## Review — S4 round 2

*— claude-opus-5-5, 2026-12-26 (fresh context, the same reviewer context as «Review — S4», on `c979240e2`; same model family as the executor, so the shared-blind-spot caveat stands)*

**VERDICT: APPROVE.** All three findings are closed and verified by execution, and nothing new is broken. Two nits are left for S6; neither blocks.

**Gate (re-run):** `bun run check` exit 0. Typecheck clean; `biome check` 4027 files, no fixes; tests **30666 pass · 29 skip · 0 fail**. That is round 1 plus the executor's 13 new tests, with the same 29 opt-in skips.

**Native build (re-run, default config):**
- `expo prebuild --clean` + `pod install` + `xcodebuild` (arm64, `sim-arch.xcconfig`) gave **BUILD SUCCEEDED**, with 0 warnings or errors from `SensorHub` / `HrsDriver`.
- The built `Info.plist` has no `UIBackgroundModes`.
- `ios/` and DerivedData were deleted. Nothing was installed on any device.

**Findings re-checked:**
1. **Closed.** Native: `flush()` waits for `jsReady` (`SensorHub.swift:451`), which `state()` (`forJS: true`) or an emitted `state` sets. Bridge: `link` / `info` / `batches` events that arrive before the seed are held and replayed after it. My round-1 order, re-run in the round-2 shape (`.tentacle/tmp/mobile-sensors-s4-codereview/round2.ts`), gives `appends [{…v:[120,121], gapBefore:true}] ignored 0`. A hold overflow (70 events against a cap of 64) gives 65 appends: the first is the gap marker, and `nativeDropped` counts 6.
2. **Closed.** The snapshot carries each paired sensor's link plus `seq`. Held events with `seq ≤ snapshot.seq` are skipped, so a stale `connecting` cannot roll back `streaming`.
   - (a) Restored and still connected: `streaming{hr,rr}`, 0 ignored.
   - (b) Cold launch with `connecting` missed: the seed gives `connecting`, then `connected` is accepted ⇒ `streaming`, 0 ignored.
   - A snapshot without `link` falls back to the round-1 inference, which is intentional.
3. **Closed.** `reconnectPaired` re-runs `start()` only for a link that was not up, or a driver that is not notifying (`:376-380`).

**Mutations (applied by me, each seen red, then reverted; `git status` clean):**

| Mutation | Result |
|---|---|
| R1 no hold for batches | 2 red |
| R2 flush without `jsReady` | 1 red |
| R3 seed ignores the snapshot link | 5 red |
| R4 replay ignores `seq` | 2 red |
| R5 `seq` dropped from the snapshot | 1 red |
| R6 a foreground always re-runs `start()` | 1 red |
| R7 hold overflow leaves no gap | 1 red |
| R8 restored peripheral emits no `connected` | 1 red |
| R9 `state()` without `forJS` | 1 red |
| Round 1 M1 (outbox), M3 (gate), M4 (restore key), M5 (bridge `gapBefore`), M8 (`runOnQueue`) | still red |

**Attacks tried:**
- **Duplicate or lost samples between `drain()` and the timer flush.** None: both take from the ring destructively, and batches are never skipped by `seq`.
- **An event overtaking the `state()` result.** It is held, and replayed if newer than the snapshot.
- **`seq` of an emitted `state`.** It is overwritten with the event's own number, which is consistent.
- **App Review gate and crash guard.** Unchanged; the plugin and the plist inputs were not touched.
- **Privacy.** No personal detail in the diff.

**Nits (for S6, not blocking):**
- (a) The port contract implies JS calls `state()` before anything else: a `pair` link raised before the first snapshot is held until then. Say so in `sensor-native.ts`, or S6's wiring test should pin it.
- (b) A restored, still-connected sensor whose snapshot already says `streaming` then receives the native `connected` (a newer `seq`), which the registry refuses. The effect is `ignored += 1`. It is cosmetic, but S6 should not read `ignored` as an error count.

**How the executor behaved:** every finding was fixed at both ends, each fix with red-first tests and named mutations that reproduce. The counts and build claims are exact, and the fallback path is honestly explained.

**On-device checks for the owner:** do NOT install on the iPhone that carries the App Store build; use a second device or a temporary bundle id. Run Execution — S4's list 1–11, plus:

12. A memory kill while recording, then reopen the app: the buffered samples arrive, and the first batch carries `gapBefore`.
13. A cold launch with a paired strap: the status reaches «streaming».

## Plan review — S5

*— claude-opus-5-5, 2026-12-27 · fresh context, SAME model as the planner (shared blind spots possible; a load-bearing slice wants a different model for the code Review).*

**VERDICT: REQUEST-CHANGES**

Plan only: no code changed, so `bun run check` was not re-run (nothing to gate). Repro re-run: `.tentacle/tmp/mobile-sensors-s5-plan/repro.ts` prints `nextPush batches 2160 … schema ok false` and `fresh entries 3 after resync 0` — both core defects are real.

### Findings

1. **HIGH — silent mass loss through `InvalidParams` single-batch drop** (Design 4, F-S5-12). An `InvalidParams` caused by the *envelope* (a bad `sources` entry, `sentAt`, a schema drift with the daemon) fails every push. Halving to 1 then drops entries one at a time, so the whole queue drains into `refused`. Counted is not the same as kept. Fix: validate each push locally first (`SensorPushParamsSchema` + `validateBatch` per batch), and drop only an entry that fails *locally*. A remote `InvalidParams` on a single batch that passes locally ⇒ phase `error`, keep the entry, retry only at the next `linkUp`. Test + mutation.
2. **HIGH — the timeout halving can leave the uploader stuck.** The byte-budget floor is 16 KiB. One ECG batch (7 800 values, the `sensor.ts:30` cap) measures **37 230 B** in `wireBytes`. `nextPush` (`outbox.ts:289-302`) breaks on the first entry that doesn't fit and returns `[]`, so nothing is sent again. Fix: `nextPush` always takes the first entry (append guarantees it fits 512 KiB), or floor = max(16 KiB, first entry). Test with an ECG backlog.
3. **HIGH — persist-before-push contradicts "run in memory".** In `storage-refused`, set-aside and `storage-locked`, no `persisted(ok)` ever arrives, so the uploader never pushes. Yet F-S5-14 / Design 5 say the runtime carries on. Specify:
   - (a) in memory-only mode, pushes are allowed. The argument is that a state reloaded after a kill has no `target`, so it re-sequences (1b) and no seq can be reused. Pin it with a test.
   - (b) `storage-locked`: what happens to appends made before the read succeeds (merge rule: re-sequence them after the file's entries, or don't drain the native ring until loaded). As written, either the file is overwritten or the in-memory data is lost.
4. **MEDIUM — the revoke signal is wrong.** `Unauthorized` on `sensor/*` fires only for a non-device principal (`daemon/src/connection.ts:1150-1166`). A revoked phone fails the Noise handshake at dial (`apps/mobile/src/connection.ts:455-457`, `denied → unauthorized`). So the uploader only sees `linkDown`, never `revoked`, and the client keeps redialling in the background (cap 30 s, `link-machine.ts:11`) for the whole run. That costs battery, and the state is wrong. Take `revoked` from the link's dial verdict and stop redials on it.
5. **MEDIUM — the journey does not prove the load-bearing property.** "`attachedCount === 0` on a session" is vacuous if no main link ever attached, and the journey never backgrounds. Required:
   - the main link (real `openComputer`) attaches a session;
   - both links are suspended (the sensor link with `holdWhile`);
   - the session's push audience (`pushAttached().devices`) then **excludes** the phone, while sensor pushes keep landing in the store.
   - *Mutation:* take the hold on the main link's gate ⇒ red.
6. **MEDIUM — shared `dialDeps` shares the diagnoser.** `diagnosis: diagnoserFor(id)` is a per-computer singleton (`App.tsx:392-400, 877`). The sensor link's background dial failures would rewrite the main screen's diagnosis for that computer. Give the sensor link its own diagnoser and pin it.
7. **MEDIUM — the file-protection rationale is wrong; the device check is missing.** Design 6 claims the per-file `protect` after rename "does not depend on" directory inheritance. It does: the tmp file is created and written (`outbox-fs-expo.ts:46-50`) *before* `protect` runs. Under a future `Complete` default, that write fails while the phone is locked whatever `protect` does. The real guards are the directory's class and the `app.json` pin; say so. The simulator has no Data Protection, so the readback there proves only the plumbing. Add an owner check: during the locked run, the log shows zero `not-saved` (persist count ≥ push count).
8. **LOW — gate side effect on the notification path.** With the new release rule, a `hold(ms)` that expires while suspended now closes the answer's socket even if the answer is still in flight. Before, the socket was left to iOS. This is acceptable (bounded, the fallback covers it), but state it, and keep `notification-answer` tests green unchanged.
9. **LOW — ordering on a background open.** `openComputer` dials at construction (`src/connection.ts:521`), before any `holdWhile` exists. Specify open → `holdWhile` → `suspend` if in the background (the `App.tsx:894` pattern otherwise closes the first socket and redials). Pin it.
10. **LOW — premise inaccuracies.**
    - `app.json:15-19`: the entitlements also hold `time-sensitive` (`:15-21`). The conclusion (no data-protection entitlement) still holds.
    - `SensorHub.swift:81` should read `ios/SensorHub.swift:85-90`.
    - The Precondition says "Application Support file", but the store root is `Paths.document` (`outbox-fs-expo.ts:29-32`), as Design 5 says.
11. **LOW — X → Y → X switch.** Entries sent to X without an ack, then a switch to Y and back before Y ever resynced, are re-sequenced on X and duplicated there (not lost). Same class as F-S5-6; add it to Notes.

### Premise table (sample; all others TRUE)

| Cite | Verdict |
|---|---|
| `foreground-gate.ts:6-12, 68-70, 151-160, 180-190` | TRUE (suspend ignores `holds`; release closes nothing) |
| `hosted-session.ts:4416-4424`, `push-rules.ts:261-262, :386` | TRUE (attachment is per session) |
| `relay-core.ts:51-53`, `sensor.ts:27-29`, `sensor-store.ts:120-128, 159, 207-226` | TRUE |
| `session-host.ts:1216-1225`, `serve.ts:753, 1028`, `connection.ts:1149-1169` | TRUE |
| `outbox.ts:192-216, 227, 289-302` | TRUE; defects reproduced |
| `remote-client.ts:1609-1616`, `mapping.ts:408`, `link-machine.ts:25`, `noise*.ts`, `server.ts:228-241` | TRUE |
| `app.json:15-19` "only keychain-access-groups" | FALSE (minor, #10) |
| `SensorHub.swift:81` | line drift (#10) |

### Attacks tried

- **The ghost attachment comes back through the gate change.** Nothing found: the gate is per `openComputer` (`src/connection.ts:520`), so `holdWhile` on the sensor link cannot hold a main socket. The main links get only the bounded `hold(ms)`, which now closes on release, an improvement. The leak risk is battery only (no session). The journey still has to prove it (#5).
- **N-1 / forward-compat.** Holds: compat steps touch only named methods (`compat/codec.ts:95`), so `sensor/*` passes through. An older `serve` ⇒ `MethodNotFound` ⇒ `unsupported`, no timer loop.
- **Battery from a hidden heartbeat.** None: the client checks liveness only while a watched request is outstanding (`remote-client.ts:4638`). Pings come from the server side (`ws-server.ts:188`, relay `server.ts:232`). Found instead: the redial loop after a revoke (#4).
- **Silent loss.** Found #1, #2 and #3. The rest holds: re-sequencing (1b) and persist-before-push are sound as designed.

### On-device checks for the owner (in addition to the plan's 1-10; nothing on the App Store iPhone)

11. During the 60-min locked run, the log shows no `not-saved` and the persist count ≥ the push count (#7).
12. Revoke the phone on the Mac mid-run ⇒ the phase becomes `revoked`, and the redials stop (#4).
13. During the locked run, a Mac session that asks a permission ⇒ the banner arrives (the plan's #3; it is the device half of #5).

**Executor behaviour (planner):** citations are careful and almost all exact. The two core defects were found by execution, not by reading. The misses are in failure paths the plan wrote itself (#1-#3) and in a property the journey claims but does not test (#5).

## Plan review — S5 round 2

*— claude-opus-5-5, 2026-12-27 · fresh context, SAME model as the planner (shared blind spots possible). The code Review of this load-bearing slice should use a different model.*

**VERDICT: APPROVE**

Plan only, no code: no gate to re-run. Every new citation in revision 1 was checked against the tree:

- `address-dial.ts:26, 147-149, 181`: TRUE;
- `link-machine.ts:98-101`: TRUE;
- `remote-client.ts:4760-4766`: TRUE;
- `session-host.ts:510, 2476`: TRUE;
- `hosted-session.ts:4404, 4439`: TRUE;
- `outbox.ts:17-18`: TRUE;
- `App.tsx:388-400, 877`: TRUE;
- `link-diagnosis.ts:29, 160`: a `revoked` verdict exists.

| # | Closed? | Note |
|---|---|---|
| 1 | YES | Local validation first. A remote refusal keeps the entry; the envelope-refusal test pins "queue length unchanged". |
| 2 | YES | `nextPush` always takes the first entry. ECG test at the 16 KiB floor. |
| 3 | YES | Three modes. The `memory` safety argument holds: a reload starts with no `target` ⇒ re-sequence. The `loading` re-append takes seqs after the file's, and the file's `nextSeq` covers every seq ever sent (persist-before-push). |
| 4 | YES | The rebuttal is right: `unauthorized` is terminal and the client stops. My "redials for the whole run" claim was wrong. The signal now comes from the link. |
| 5 | YES | Real main-link attach, suspend, and an audience check through the push-observer seam, with a mutation. |
| 6 | YES | The sensor link has its own diagnoser; pinned in source and by a unit test. |
| 7 | YES | Rationale corrected; owner check 11. |
| 8–11 | YES | Stated, pinned or added to Notes. |

**Nits for the executor (they do not block):**

- (a) A single, locally valid batch that the daemon refuses puts the uploader in `error` until the next `linkUp`. The queue behind it then waits, and `expire` drops it loudly after 24 h. That is acceptable for a schema drift, but S6 must show `error` prominently.
- (b) Journey step 4: the daemon sees the detach only after the socket closes. Poll with `until` and never sleep (AGENTS §9).
- (c) The source pin "`holdWhile(` before `suspend(`" is fragile. The unit test that counts one dial is the real proof.

**On-device checks for the owner:** the plan's 1–13 (*On-device checks for the owner*), on a second device or with a temporary bundle id. Nothing goes on the App Store iPhone.

**Planner behaviour:** all findings closed with citations. Finding 4 was rebutted with evidence, correctly. No scope creep.

## Execution — S5

*— claude-opus-5-5, 2026-12-27*

Branch `feat/mobile-sensors-native`, on `3b183f237`. Executed as planned (Implementation — S5, revision 1, plan review round 2 APPROVE). Nothing was installed on the owner's iPhone.

**Open owner questions, taken PROVISIONALLY (both reversible):**
- **Q14 → the recommendation:** no dev harness in S5. The device checks run together with S6's (S6 adds the UI). The task stays in `execution` until that run is recorded (AGENTS §10 live use). Reversible: a harness can still be added in S6 or before it.
- **Q15 → the recommendation:** no refill after a `serve` restart. After a restart the model sees data from the restart onward; the journey pins that the UNACKED tail is resent. Reversible: `retainAckedMs` in a later slice.

**Repro (the capability is missing on `3b183f237`):** the plan's `.tentacle/tmp/mobile-sensors-s5-plan/repro.ts` defects, shown again as red tests: `nextPush` on 2 160 batches returns 2 160 (the schema refuses the push); a fresh outbox meeting `hw = 500` keeps 0 of 3 entries. `RemoteClient` has no `sensorPush`/`sensorState` (`TypeError: … is not a function`); the gate has no `holdWhile`; nothing in the app calls the bridge.

**As built, in the plan's file order:**
1. **Core** `packages/core/src/sensors/outbox.ts`:
   - `nextPush(state, budget, maxBatches = 256)` (`:337`): it stops at whichever cap comes first, and it always takes the FIRST entry (rev 1a′).
   - `OutboxState.target?` (`:71`); `resync(state, acks, target)` (`:241`): the same target ⇒ drop `seq ≤ hw` (F4); otherwise every entry of a key the daemon knows is re-sequenced from `hw + 1`, in order, with the counter raised.
   - **Drift (a real bug found while wiring the uploader):** `append` rebuilt the state without `...state` (`:190`), so `target` was lost at the first append. The next same-computer resync then re-sequenced instead of trimming. Fixed; new test "the target survives append, ack and expire".
2. **Client** `packages/client/src/remote-client.ts:1628, :1638`: `sensorPush`, `sensorState`, shaped like `pushRegister`.
3. **Gate** `apps/mobile/src/foreground-gate.ts`: `holdWhile()` (`:227`) and one shared `takeHold` (`:137`). `suspend()` keeps `current` while `holds > 0` (`:209`). The last release while suspended closes it (`:159`). `ComputerLink.holdWhile` (`apps/mobile/src/connection.ts:181, :577`). *Drift:* this `ComputerLink` member was not in the Files list; the sensor link needs it to reach the gate.
4. **Native** `modules/tentacle-sensors/ios/TentacleSensorsModule.swift:43`: `AsyncFunction("protect").runOnQueue(.main)`. It creates a missing directory, sets `.completeUntilFirstUserAuthentication` and `isExcludedFromBackup`, and reads them back. Port: `sensor-native.ts` (`protect`, `ProtectResult`), `sensor-native-expo.ts`, and `test/fake-sensor-port.ts` (records the calls).
5. **New** `apps/mobile/src/`:
   - `sensor-uploader.ts`, the pure `stepUploader` (`:293`). Inside it: `decide` (`:591`), `sendable` (`:509`, persist-before-push by the landed write's per-key `nextSeq` and target), `refuseInvalid` (`:522`, local validation only; the next queued batch of the key carries the gap) and `onCallError` (`:473`). It has three persistence modes; `memory` runs `expire` without a write.
   - `sensor-outbox-store.ts` (`:146`): one file `<document>/sensors/outbox.json` `{schemaVersion: 1, outbox}`, tmp + rename, `refused`/`corrupt`/`storage-locked`, each entry validated, `afterWrite` = native `protect`.
   - `sensor-link.ts` (`openSensorLink` `:116`, `callErrorKind` `:62`): its own diagnoser (the caller keeps one per target, so a failed first dial's `revoked` stays readable), open ⇒ `holdWhile` ⇒ `suspend`, a 30 s call deadline (`SensorCallTimeout`).
   - `sensor-recorder.ts`: the pure `stepRecorder` (`:98`, `wantHold` `:86` = recording ∧ background ∧ target ∧ not stopped; `wantLink` `:91`) and the injected runtime `createSensorRecorder` (`:193`, `reconcile` `:338`: release before close, the hold before the suspend, open backoff 2 s → 60 s, a link idle 30 s is closed).
   - `sensor-recorder-expo.ts` (`:44`), the ONLY binder: port, `AppState`, expo fs, Keychain target, `openComputer`.
   - `sensor-target-store.ts` (the `*-settings-store` shape; `resolveSensorTarget`).
6. **App** `apps/mobile/App.tsx`: `dialDeps(id)` (`:876`) is shared by `LINKS.open` (`{...dialDeps(id), diagnosis: diagnoserFor(id)}`) and the sensor link (no diagnoser). `SENSORS` (`:990`) is created at module load when the native module exists. `MEMORY.sensors` (`:1008`). `computer-memory.ts:81`: `forgetComputer` calls `memory.sensors?.forgetComputer(id)`. That closes the link and resolves the target again.
7. **Log** `apps/mobile/src/app-log.ts:76`: a new kind `sensors`. Its events are `open`/`link`/`resync`/`push`/`persist`/`load`/`protect`/`note`, with counts, seqs and enums only (never a sample). *Drift:* not in the Files list, but owner checks 2, 11 and 12 need it.
8. **Tests**:
   - new: `packages/client/test/sensor-client.test.ts`; in `apps/mobile/test/`: `sensor-uploader`, `sensor-outbox-store`, `sensor-recorder`, `sensor-link`, `sensor-target-store`, `sensor-journey`, plus the helper `sensor-memory-fs.ts`;
   - additions to `outbox.test.ts`, `foreground-gate.test.ts`, `computer-memory.test.ts` and `sensor-wiring.test.ts` (S5 pins);
   - pins updated on purpose: `sensor-wiring.test.ts:136` counts 7 `AsyncFunction`s (S4's 6 + `protect`), and `pairing-guards.test.ts` lists `sensor-recorder-expo.ts` among the Keychain wiring files.

No protocol, daemon, tools, cli or tui source changed. No `protocol.d/` note, no changelog fragment (S6). `SENSORS_SHIPPABLE` is still `false`.

**Red first, then the named mutations (each applied once, seen red, reverted).** New modules were first run against a STUB that exports the API but does nothing, so the red is on assertions, never on an import:

| File | Red first | Mutation → red |
|---|---|---|
| `outbox.test.ts` | 16 pass 6 fail; then the `append` bug: 22/1 | no count cap → 2; drop regardless of target → 3; re-sequence in reverse order → 3; break before the first entry → 1 |
| `sensor-client.test.ts` | 0/3 (`not a function`: an API addition) | — |
| `foreground-gate.test.ts` | 10 pass 5 fail (`hold(ms)`+`suspend` on the assertion; `holdWhile` absent) | `suspend` ignores holds → 3; release does not close → 3; release closes while not suspended → 1. The ten earlier tests and `notification-answer.test.ts` are green **unchanged** (45/45) |
| `sensor-uploader.test.ts` | stub: 0 pass 20 fail | skip persist-before-push → 3; `MethodNotFound` on a timer → 1; local drop without a gap → 1; drop the pre-load re-append → 1; push while the resync is outstanding → 3 (see below) |
| `sensor-outbox-store.test.ts` | stub: 0/9 | a read error as empty → 1; write a refused file → 2; keep an invalid entry → 1 |
| `sensor-recorder.test.ts` | stub: 0/9; then 8/1 (the idle bug, below) | hold regardless of `background` → 1; skip the release on stop → 2 |
| `sensor-link.test.ts` + S5 pins | written after the code, proven by mutation | entitlement `NSFileProtectionComplete` in `app.json` → 1; `diagnoserFor` in `SENSORS` → 1; `client` on `SensorLink` → 1; suspend before hold → 3 (unit, pin, recorder's one-dial test) |
| `computer-memory.test.ts` | 16/1 | (the red is the missing call) |
| `sensor-target-store.test.ts` | written after the code | chosen without the paired check → 1 |
| **`sensor-journey.test.ts`** (8) | a recorder that never pushes (the pre-S5 state) → "load-bearing" red (`until hwOf ≥ 8` times out) | the sensor link = the MAIN link (the hold on the main gate) → "load-bearing" red: the audience never reaches `clients 0`; `resync` drops whatever the target → "the computer changes" red (`toEqual`); skip persist-before-push → "the phone killed after a send" red on the final `toEqual` (B deduped as old) |

Three mutations survived their first test, and were fixed honestly:
- **Push before resync.** Removing only `s.synced` from the push guard is an EQUIVALENT mutant: the resync is always issued first and blocks through `inFlight`. A test "a failed resync sends no push" was added. The real mutation (push while the resync is outstanding) is red, 3 fail.
- **The `app.json` pin was vacuous.** `toHaveProperty("com.apple.developer.default-data-protection")` reads the dots as a path. It is now a key list plus a text check, and red under the mutation.
- **The kill-after-send variant stayed green under the mutation** as first written. The file was absent, so the reload had no target and re-sequenced: the target rule already covers that case. The test now starts from a landed file naming the target, the case persist-before-push exists for, and it is red.

**The journey** (`sensor-journey.test.ts`) runs on a real `SessionHost` + `SensorStore`, the `/e2e` device route, the phone's real `openComputer` over Noise, the real recorder, `FakeSensorPort` and a memory fs.
- The main link creates and attaches a session.
- Recording takes the sensor link's `holdWhile`, and both links are suspended.
- The push observer then reports `clients 0`, with the phone not among `devices`, while the store's high-water keeps rising.
- `sensor_read {hr, 3 min}` gives an avg within ±1 bpm of the fixture, plus a `coverage … of … s` line.
- The sensor link's frames, tapped on the plaintext side (`RpcPeer.request/notify` by owning client), are exactly `initialize`, `sensor/push`, `sensor/state`.
- The daemon's configDir gets no sensor file.
- The variants are: token principal ⇒ `Unauthorized`; no store ⇒ `unsupported`, with the queue kept; socket killed mid-push ⇒ each sample exactly once; the phone killed after a send ⇒ no seq reused; a fresh `SensorStore` + drop mid-push ⇒ the unacked tail resent; target → a second daemon already at `hw 500` ⇒ the queue lands above it, none lost; revoke ⇒ `revoked`, with no dial after the denied handshake (polled 300 ms).

Review nit (b) applied: every wait is `until`/`poll`, never a sleep.

**Other drift, and why:**
- **Recorder idle window (a real bug, found red):** the 30 s idle window started at construction, so `setTarget` alone opened an UNHELD background link before recording. Then the hold came after the suspend, and the first socket was lost. The window now starts only after the runtime was busy.
- **A retry after `link`/`timeout`/`other`, or an `InvalidParams` halving, is due at once** when its backoff ends (`drain: true`), not one push interval later. The plan was silent on this; without it, a 2 s backoff waited 10–60 s.
- **The client has no per-call timeout**, so the `timeout` class needed one. `sensor-link.ts` wraps each `sensor/*` call in 30 s (`SensorCallTimeout`).
- **The `unsupported`/`error` retry is "at the next `linkUp`"**, as planned. A HELD link that never drops gets no `linkUp`, so a schema-drift `error` waits for the next reconnect or a new target. S6 must show `error` prominently (review nit a).
- **The journey's attach:** the push observer hears the ordinary attach path, not the create. So the main link re-attaches through a suspend/resume, which is the app's own path. The device route writes `devices/seen/<id>`; the assertion checks that new files carry no strap id or `sensor`.
- **No battery logger.** The plan's battery protocol reads `UIDevice.batteryLevel` from the app log "as S0 did", but S0's logger was in the throwaway build, and S5's Files list has none. The owner reads battery % from Settings → Battery, below. If 1 %-step resolution is too coarse, a 5-min battery line in the `sensors` log is a one-file follow-up.

**Gate:**
- `bun run check`: exit 0. Typecheck clean; `biome check` 4128 files, no fixes; tests **30888 pass · 29 skip · 0 fail**. The 29 skips are the same as S4's run (the opt-in families). The new tests add no skip, `if` or `todo`.
- `bun run test:swift`: 68 tests, 0 failures.

**iOS build** (S4's command; logs in `.tentacle/tmp/mobile-sensors-s5/`): `TENTACLE_SENSORS_DEV=1 expo prebuild -p ios --no-install --clean`, `pod install` (`Installing TentacleSensors (1.0.0)`), then `xcodebuild … -configuration Debug -sdk iphonesimulator ARCHS=arm64` with `XCODE_XCCONFIG_FILE=apps/mobile/e2e/sim-arch.xcconfig`, `CODE_SIGNING_ALLOWED=NO`: **BUILD SUCCEEDED**. The built `Info.plist` has `UIBackgroundModes = [bluetooth-central]`. No warning or error from `modules/tentacle-sensors/`.

**Mobile e2e gate** (the touched screens are only the shell and the session list: S5 adds no screen): `bun run e2e:mobile --only 01-shell,02-session-list --udid 0FA4B51F-…` (iPhone 17 Pro, the default Release build) ⇒ **GATE PASS, 2/2**. The S5 wiring in `App.tsx` starts at launch without breaking either flow.

**Simulator readback** (the dev build above, from the app log `Documents/tentacle-log.txt`): `sensors event=protect protection=none excluded=true`, then `sensors event=load result=absent entries=0`. The `sensors/` directory is created and carries the backup-exclusion xattr. `protection=none` is expected: the simulator has no Data Protection. So this proves the plumbing only; the class-C protection itself is a device check (11 below).

**Owner questions taken provisionally (both reversible):** Q14 — no dev harness in S5; the device checks run together with S6's, which brings the Settings section that drives the recorder. Q15 — no refill after a `serve` restart: the window fills from the restart onward.

**Unverified (needs the device):** everything on the device. That covers the held relay socket over a locked 60-min run, the class-C outbox write while locked (the simulator reads `none`), BLE delivery into the recorder, the phase after a real revoke, iOS throttling and Low Power Mode, and battery. No battery number exists yet.

**On-device checks for the owner.** None was run by the agent, and nothing was installed on the owner's iPhone. Use a second device, or a temporary bundle id: `so.tentacle.app` would replace the App Store install. Prebuild with `TENTACLE_SENSORS_DEV=1`, and run together with S6 (Q14). The plan's checks 1–13 (*On-device checks for the owner*) stand as written. Where to read each:
- **App log lines** (`sensors`):
  - `event=push ok=…` (pushes ok/failed);
  - `event=persist ok=…`: a not-saved write is `persist ok=false`, so check 11 means zero of those and persist count ≥ push count;
  - `event=open` / `event=link` (redials);
  - `event=protect`: on the device it must read `NSFileProtectionCompleteUntilFirstUserAuthentication excluded=true`;
  - `event=resync`.
- **Daemon:** `sensor_status` / `sensor_read` for coverage. The push gaps p50/p95/max come from the store's batch times.

**Battery measurement** (the plan's protocol, with one change):
- **Runs:** B0, R60, R10, R60-LPM, and optionally R60-off.
- **Each run:** 60 min, start ≥ 80 %, not charging, Wi-Fi off, cellular only, locked in a pocket, no unlock, the same strap, the same `serve` via the relay. Note the iOS version.
- **The change:** S5 has no battery logger (drift above). Read battery % at start and end from Settings → Battery, plus that run's per-app % and background minutes.
- **Pass:** `R60 − B0 ≤ 5 %/h`. Write down a failing number, don't round it. If R60 fails, follow the plan's fallback order (120 s pushes → 30 s native flush → a kept socket vs one dial per push).

**Status:** the task stays in `execution` until the owner's device run is recorded (§10 «Live use before done»).

*— claude-opus-5-5, 2026-12-27*

## Review — S5

*— claude-opus-5-5, 2026-12-27 · fresh context, SAME model as the executor (shared blind spots possible; this load-bearing slice wants a different-model pass too).*

**VERDICT: REQUEST-CHANGES**

The code matches the plan, and the ghost-attachment guard holds. Two of the guards that prevent silent loss have no test (findings 1 and 2). Both fixes are tests only.

**Gate (re-run):** `bun run check` exit 0. Tests: **30888 pass · 29 skip · 0 fail** (2173 files), the same as Execution's numbers. The build claims were checked against the logs in `.tentacle/tmp/mobile-sensors-s5/`:
- `xcode-dev.log`: `** BUILD SUCCEEDED **`, 0 `error:`, no warning from `tentacle-sensors`;
- `swift.log`: `Executed 68 tests, with 0 failures`;
- `e2e.log`: `GATE PASS — 2 passed` (01-shell, 02-session-list).

I did not rebuild the iOS app.

### Findings

1. **MEDIUM — the generation guards against a late answer have no test (silent-loss path).** If the `event.gen !== s.gen` check is removed from `pushOk` (`apps/mobile/src/sensor-uploader.ts`, `case "pushOk"`), `sensor-uploader` + `sensor-recorder` still pass 31/31. The same holds for `stateOk`. The race: `setTarget(Y)` while a push to X is in flight, and X's answer lands just before its link closes. X's acks are then applied to an outbox already re-sequenced for Y. Entries Y never received are trimmed, silently. The code is right; nothing pins it. Add a test: a stale-gen `pushOk`/`stateOk` after a `target` change leaves the queue untouched. Show it red under the mutation.
2. **LOW — the hold taken by `reconcile` has no test.** Removing `if (wantHold(state) && release === null) release = link.holdWhile()` (`sensor-recorder.ts`, `reconcile`) leaves `sensor-recorder` 9/9 and the journey green. The open-time hold (`sensor-link.ts`) covers the journey path. The uncovered case: recording starts while the link is already open (the idle window or a queued backlog). That link has no hold, so the next background closes its socket. Add a recorder test: link open → `setRecording(true)` → `holdWhile` called once.
3. **LOW — a `storage-locked` load is retried only on `setActive(true)`** (`sensor-recorder.ts` `setActive`, `sensor-recorder-expo.ts`). Case: BLE restoration relaunches the app after a reboot, before the first unlock, and the user never opens the app. The runtime then stays `loading`: no push, no write, and the pre-load queue expires after 24 h. The loss is reported (`dropped`), not silent, but the run never uploads. Retry `load` on the uploader's tick or on protected-data-available. At least state it in Notes and add an owner check.
4. **NIT — the journey's step 5 says "the held socket survived", but the test does not prove it.** With the gate mutated so that `suspend` ignores holds (it closes anyway), the journey stays green. `holds > 0` lets the redial through at once, so pushes still land. The gate unit tests do pin it (3 red under this mutation). Either count the sensor link's sockets in the journey, or reword the comment.

### Mutations I ran (each reverted; the tree was clean after each)

| Mutation | Result |
|---|---|
| The main link takes an untimed hold on `suspend` (the ghost attachment) | journey load-bearing **red** (`clients === 0` times out) |
| No hold at either site (`sensor-link.ts` + recorder) | journey **red** (`hwOf > hwAtSuspend` times out) |
| Only the open-time hold removed / only the reconcile hold removed | journey green (each site covers the other) → finding 2 |
| `suspend` ignores holds | gate tests red 3; journey green → finding 4 |
| Skip persist-before-push (`sendable` returns everything) | uploader red 3 |
| `resync` always re-sequences | outbox + uploader red 2 |
| A remote `InvalidParams` drops the entry | uploader red 2 |
| Releasing the hold does not close the socket | gate + `notification-answer` red 3 |
| `linkUp` keeps the `unsupported` halt | uploader red 2 |
| No timeout budget halving | uploader red 1 |
| No gen check on `pushOk` / `stateOk` | **green** → finding 1 |

### Attacks tried

- **The ghost attachment.** The gate is per `openComputer`. Only the sensor link takes `holdWhile`. Main links take only the bounded `hold(ms)`. The sensor link's narrow type has no `client`, and the journey's frame tap shows only `initialize` / `sensor/push` / `sensor/state`. The ghost mutation is red. **Holds.**
- **No silent loss.**
  - Holds: persist-before-push; a remote refusal keeps the entry; the daemon acks rejected batches (`sensor-store.ts:143-214`), so a rejected entry is never resent in a loop; `expire` reports what it drops.
  - Gaps: findings 1 and 3.
  - Also checked: a link `stopped` that is not a revoke (only `VersionMismatch` on a phone; `gone` exists only for pods) halts `error` until the app relaunches or the target changes. Loud, acceptable.
- **File protection vs locked upload.**
  - `protect` runs after the rename and sets class C + backup exclusion. On the simulator the journey readback shows `NSFileProtectionCompleteUntilFirstUserAuthentication`, and the dev build logs `none` (no Data Protection there).
  - The class actually in force on a device is a device check.
  - A locked write that fails is `persist ok=false`, so nothing is pushed: no seq is reused.
- **N-1.** No protocol diff in S5, and the compat steps touch only named methods. An older `serve` answers `MethodNotFound`, and the uploader goes `unsupported` with the queue kept (journey test). **Holds.**
- **Journey red on main.** On `3b183f237` the new modules do not exist, so the file fails at import. The meaningful red is by mutation: no hold, or the ghost hold → red (above). **Holds.**
- **Regressions elsewhere.**
  - `notification-answer` tests are green unchanged.
  - `App.tsx`: `dialDeps` is shared, and the main link keeps `diagnoserFor(id)`.
  - `forgetComputer` closes the sensor link.
  - The e2e gate passed 2/2.
  - The only change to the main links' behaviour is the bounded `hold(ms)` across `suspend` (planned, #8).

### Premise table (sample)

| Cite | Verdict |
|---|---|
| `foreground-gate.ts` `suspend` keeps `current` while `holds > 0`; last release while suspended closes | TRUE |
| `connection.ts:577` `holdWhile` → `gate.holdWhile()` | TRUE |
| `outbox.ts` `append` keeps `...state` (target survives) | TRUE |
| `nextPush` always takes the first entry | TRUE |
| `link-machine.ts:98-110` terminal reasons (`unauthorized`/`gone`/`VersionMismatch`) | TRUE |
| Build/Swift/e2e logs as claimed | TRUE |

### On-device checks for the owner

None is to be run on the App Store iPhone. Use a second device or a temporary bundle id. They run together with S6 (Q14):
- the plan's 1–13 stand as written;
- **14** (finding 3): reboot the phone and do not unlock it; let BLE restoration relaunch the app. The log shows `load result=storage-locked`. After the unlock, WITHOUT opening the app, check whether pushes resume.
- **15:** on the device, `event=protect` reads `NSFileProtectionCompleteUntilFirstUserAuthentication excluded=true`.

**Executor behaviour:** a faithful build of the plan. The drift was declared, with reasons. The mutation table is honest, and the three survivors were fixed openly. It missed that the generation guards it wrote were left unpinned.

## Execution — S5 round 2

*Answers «Review — S5» (REQUEST-CHANGES). Every finding is fixed. Each new test or assertion was shown red under the reviewer's own mutation, which was then reverted. Scratch copies are in `.tentacle/tmp/mobile-sensors-s5r2/`.*

1. **Finding 1 (MEDIUM): the generation guards are now pinned.** Two tests were added in `apps/mobile/test/sensor-uploader.test.ts`.
   - `:416` A late `pushOk` for computer-a lands while computer-b's push is in flight. Same kind in flight, so only `gen` tells them apart. Nothing is acked, the queue stays 1, and `lastOkAt` stays null.
   - `:432` A late `stateOk` from computer-a (hw 9) lands while computer-b's resync is in flight. Nothing is applied: `synced` stays false, the queue stays 2, and `outbox.target` stays unset.
   - Mutations:
     - `pushOk` without `event.gen !== s.gen` ⇒ `:416` red (1 fail);
     - the same for `stateOk` ⇒ `:432` red (1 fail).
   - The older "a late answer after the target changed" test could not catch either mutation: `inFlight` was null, so the kind check guarded it.
2. **Finding 2 (LOW): the hold taken in `reconcile` is now pinned.** New test at `apps/mobile/test/sensor-recorder.test.ts:247`. The flow: record, stop, then record again on the link that stays open through the idle window.
   - Assertions: a second `hold`, still ONE `open`, and the socket survives `setActive(false)`.
   - Mutation: removing `if (wantHold(state) && release === null) release = link.holdWhile()` ⇒ red.
3. **Finding 3 (LOW): a `storage-locked` load is now retried on a timer, not only on `active`.**
   - The fix is in `apps/mobile/src/sensor-recorder.ts:425` (`load`).
     - After `storage-locked`, the runtime retries every `LOAD_RETRY_MS` = 30 s (`:197`). The delay can be injected as `loadRetryMs`.
     - A `loadingNow` guard stops two loads running at once, and `dispose` clears the timer.
   - Logging: `load result=storage-locked` is written once per locked spell. The load that finally lands logs `lockedTries=N`.
   - Wake-up: on the device the timer fires whenever the app is awake for its BLE deliveries (bluetooth-central). Whether iOS wakes it often enough before the first unlock is owner check 14.
   - New test at `:265`. The app stays in the background (never `setActive(true)`) and the first 3 loads are locked ⇒ 4 loads, `durable`, seq 0 pushed, 2 `load` log lines.
   - Red-first: red on the pre-fix recorder (the queue never uploads), and red again with the retry timer removed.
   - A native protected-data-available event was not added. That would be a Swift change, and the timer covers the case.
4. **Nit 4: the journey now proves the held socket survived.** `apps/mobile/test/sensor-journey.test.ts:410` and `:427` count the sensor link's dials before `setActive(false)` and require the same count after step 5's pushes land.
   - Mutation: the gate's `suspend` ignores holds (`if (false && holds > 0)`) ⇒ the load-bearing variant is red. It was green before this change.

**Gate:** `bun run check` exit 0. Typecheck clean; `biome check` 4128 files, no fixes. Tests **30892 pass · 29 skip · 0 fail**: +4 new tests, and the 29 opt-in skips are unchanged.

**iOS build / e2e: not re-run.** This round touches only TypeScript (the recorder and tests): no Swift, no native config, no screen. Round 1's dev build, `test:swift` and the e2e gate (2/2) still stand for the native side.

**Unverified:** as in round 1, everything on the device.

**On-device checks for the owner.** None is to be run on the App Store iPhone. Use a second device or a temporary bundle id, prebuilt with `TENTACLE_SENSORS_DEV=1`, together with S6 (Q14).
- **1–13:** as in round 1, plus the battery runs B0 / R60 / R10 / R60-LPM. Pass: `R60 − B0 ≤ 5 %/h`.
- **14 (finding 3):** reboot and do not unlock. Let BLE restoration relaunch the app; the log shows `load result=storage-locked` once. Unlock WITHOUT opening the app. Within about 30 s of the next BLE wake, the log shows `load result=… lockedTries=N` and then `push ok=true`.
- **15:** on the device, `event=protect` reads `NSFileProtectionCompleteUntilFirstUserAuthentication excluded=true`.

**Status:** stays in `execution` until the owner's device run is recorded.

*— claude-opus-5-5, 2026-12-27*

## Review — S5 round 2

*— claude-opus-5-5, 2026-12-27 · fresh context, SAME model as the executor (shared blind spots possible; a different-model pass on this load-bearing slice is still advisable).*

**VERDICT: APPROVE**

**Gate (re-run):** `bun run check` exit 0. Tests: **30892 pass · 29 skip · 0 fail** (2173 files), +4 over round 1, the same skips. This round changes only TypeScript (`sensor-recorder.ts` and tests): no Swift, native config or screen. So round 1's build, `test:swift` and e2e evidence still stand. I did not rebuild.

| # | Closed? | My mutation (reverted; the tree was clean after) |
|---|---|---|
| 1 | YES | `pushOk` without the gen check ⇒ uploader red 1. `stateOk` without it ⇒ red 1. Both tests put the new target's call of the SAME kind in flight, so only `gen` can tell the answers apart. |
| 2 | YES | The `reconcile` hold removed ⇒ recorder red 1 (record → stop → record again on the open link, then background). |
| 3 | YES | The retry timer in `load` removed ⇒ recorder red 1. The test never calls `setActive(true)`. |
| 4 | YES | Gate `suspend` ignores holds ⇒ the journey's load-bearing test is red (same dial count required). It was green in round 1. |

**Attacks tried on the fix (finding 3):**
- **Two loads at once:** `setActive(true)` while a retry is pending clears the timer, and `loadingNow` blocks the overlap. Holds.
- **A retry after `dispose`:** the `disposed` check runs before and after the await, and `dispose` clears the timer. Holds.
- **Log spam:** one `storage-locked` line per locked spell. Holds.
- **Wake-up:** a JS timer fires only while iOS has the app awake (BLE deliveries). The doc says so honestly, and it is owner check 14.

**On-device checks for the owner.** None goes on the App Store iPhone. Use a second device or a temporary bundle id, `TENTACLE_SENSORS_DEV=1`, together with S6 (Q14):
- the plan's 1–13, plus the battery runs (pass: `R60 − B0 ≤ 5 %/h`);
- **14:** reboot, keep the phone locked, and let BLE restoration relaunch the app. Then unlock it without opening the app ⇒ `load … lockedTries=N`, then `push ok=true`;
- **15:** `event=protect` reads `NSFileProtectionCompleteUntilFirstUserAuthentication excluded=true`.

The task stays in `execution` until that run is recorded (AGENTS §10).

**Executor behaviour:** every finding was closed with a test that is red under the reviewer's own mutation. The fix stayed in scope, and the Execution notes are accurate.

## Review — S5 (second reviewer, Opus 5.6)

*— claude-opus-5-6, 2026-12-27 · fresh context, a different model from the planner, executor and first reviewer (claude-opus-5-5), but the same family. I read the earlier «Review — S5» sections only after forming my own view.*

**VERDICT: REQUEST-CHANGES**

The pure uploader, the core outbox and the ghost-attachment gate hold. The problems are at the edges the tests replace with fakes: the real file adapter, the Expo shell, and the time while a dial is in flight.

### Findings

1. **HIGH — persist-before-push does not hold on the phone: silent loss.** `apps/mobile/src/outbox-fs-expo.ts:51` (`file.write(text)`) and `:54` (`new File(from).move(…)`) drop their promises. In the installed `expo-file-system` 58.0.10 both are `AsyncFunction`s (`ios/FileSystemModule.swift:382`, `:434`; its CHANGELOG `:70`, `:164`).
   - `save()` therefore answers `true` before anything is on disk, and also when the write FAILS. `not-saved` can only come from the synchronous `create`.
   - Reproduced with the real adapter, store and recorder over a `File` with those semantics. Healthy disk: `persist ok=true | PUSH SENT | … | write landed | move landed`. Failing write, kill, relaunch: `persist ok=true`, `notSaved 0`, the push goes out, and the next run's samples reuse seqs the daemon holds. They are deduped away: phone `queued 0`, daemon without them, nothing reported.
   - `afterWrite` (`protect`) also runs before the move lands. On a missing path `protect` CREATES A DIRECTORY (`TentacleSensorsModule.swift:48-50`), here named `outbox.json` (from reading, not run).
   - Owner check 11 ("zero `persist ok=false`") is vacuous until this is fixed.
   - Known prior art, missed: `docs/feat/mobile-file-preview-cards.md` lists `outbox-fs-expo.ts:51` as an open follow-up. The chat outbox shares the adapter.
   - *Fix:* await both (or `writeSync`/`moveSync`), and test the adapter itself over an async `File` fake. Make `protect` create a directory only for the directory call.
2. **HIGH — relaunched before the first unlock, the phone never uploads, even after the unlock.** `sensor-recorder-expo.ts:75-88`: `refreshTarget` runs once after `start()`. While the Keychain is locked, `source.list()` rejects ⇒ `[]` ⇒ target `null`. The round-2 load retry works, but nothing resolves the target again: not the timer, not `active`. Reproduced: after the unlock AND after opening the app, `phase no-target`, `persistence durable`, 0 dials. Only a pairing, a removal or a new process recovers it; after 24 h the queue expires. Round 1's finding 3 is closed in the recorder, not in the app. *Fix:* tell "unreadable" from "none paired", and resolve again when the load lands and on `active`.
3. **HIGH — a change of app state or recording during a dial leaves the link useless.** `sensor-recorder.ts` (`reconcile`, the `openLink` call) captures `hold` and `background: !active` when the dial STARTS and does not correct them when it lands. `onLinkStatus` reports changes only, so a missed `linkUp` never comes. Reproduced:
   - (a) a leftover queue is dialling, the person taps record and locks the phone ⇒ the hold is taken, `linkUp` is never sent, and the socket stays up but unused: `offline`, 0 pushes, until that socket happens to drop;
   - (b) a short dip to the background and back during the dial ⇒ `offline` while the socket is up;
   - (c) a dial started in the background, the app opened before it lands ⇒ the link is suspended while the app is active, and nothing resumes it.
   - *Fix:* when the open resolves, reconcile hold, suspend/resume and `linkUp` against the CURRENT state. Test all three.
4. **HIGH (privacy) — heart data is queued and uploaded while NOT recording.** `stepRecorder` (`sensor-recorder.ts`, `case "port"`) appends every batch and never checks `recording`. Native streams a paired strap whenever the app is active (`SensorHub.swift`, `shouldStayConnected = active || recording`). Reproduced: `recording: false`, 1 push sent; after Stop, new samples are still queued. The umbrella (Design 1) defines recording as "streaming, plus the outbox, plus the hold". *Fix:* no append outside recording, while keeping what native had buffered up to the stop.
5. **MEDIUM — the outbox replace is not atomic, and the load ignores the leftover.** `move({overwrite: true})` is `removeItem` then `moveItem` (`FileSystemPath.swift`, `move`), not the atomic rename `sensor-outbox-store.ts` promises. After a kill or an error between the two, `outbox.json` is gone and only `.tmp` is left. Reproduced: `load` ⇒ `absent`, 0 of 100 entries, and the next save overwrites the `.tmp`. The window is short, but it opens on every write and the loss is silent. *Fix:* recover a valid `.tmp` when the state file is absent, or use a native replace.
6. **MEDIUM — removing the target computer selects it again.** `computer-memory.ts` `removeComputer` calls `forgetComputer` BEFORE the store delete, and the shell's `refreshTarget` then reads the list with the computer still in it. Reproduced with two computers: after the removal the target is still the removed one, it is dialled again, and the remaining computer never becomes the target. If the record read wins the race, the phone connects to a computer the person just removed. *Fix:* refresh after the removal.
7. **MEDIUM — changing computer while the old one's dial is failing opens nothing.** The rejection branch of `openLink` returns on `gen !== linkGen` without `reconcile()`. Reproduced: `opens: ["a"]`, target `b`, `offline` with a queue. An unreachable old computer is the usual reason to switch. While recording, the next batch heals it; with only a leftover queue nothing does until another event.
8. **MEDIUM — the shell and two guards have no test.** These mutations leave all the S5 tests green: `refreshTarget` never called; `AppState` background ignored; the file adapter's `rename` doing nothing; the late-open guard removed (`gen !== linkGen || … target !== target`), which would adopt the OLD computer's link for the new target. Findings 1, 2 and 6 live exactly there.
9. **LOW — X → Y → X can push under a stale write.** `persisted` survives a re-sequencing, so if the write for Y fails, going back to X pushes seqs 98–100 whose content on disk is different. A kill then loses samples. *Fix:* clear `persisted` whenever `resync` re-sequences.
10. **LOW — a phone clock set back stops uploads for that long.** `lastPushAt` is wall time: 1 h back ⇒ the next push after 3610 s (unless 64 KiB queue up first). The 30 s periodic write uses the same comparison. F-S5-20 does not mention it.
11. **LOW — samples that arrive while a write is in flight at backgrounding** wait for the next 30 s write. When the app is not held awake, iOS may suspend it first.

### Gate and build claims

- `bun run check`, first run: **exit 1**, 30891 pass · 29 skip · 1 fail (`packages/cli/test/desktop-guard-worker-journey.test.tsx` J3). S5 does not touch it, it passes alone, and the machine was loaded. Second full run: **exit 0, 30892 pass · 29 skip · 0 fail**; Biome 4128 files, clean.
- Logs: `BUILD SUCCEEDED`, 68 Swift tests with 0 failures, e2e `GATE PASS` 2/2: TRUE. They predate round 2, which changed only TypeScript. I did not rebuild or use a simulator. The recorded simulator run shows only `load result=absent`, so no evidence exists of a real outbox write.

### Mutations (each reverted; the tree was clean after)

| Mutation | Result |
|---|---|
| The recorder never pushes (the pre-S5 state) | red 8, journey included |
| No hold wanted | red 9 |
| No persist-before-push | red 4, journey included |
| `resync` always drops | red 4, journey included |
| `sendable` ignores the target | red 1 |
| The last release keeps the socket | red 4 |
| A channel dialled while suspended is kept | red 1 |
| The four of finding 8 | **green** |

### Attacks tried

- **Ghost attachment: holds.** The hold is per `openComputer` gate, only the sensor link takes the untimed one, and its type exposes no session method. Release during a dial, a double release and overlapping holds all converge.
- **Journey: real** (real daemon, Noise, `openComputer`, recorder, tool), and red without S5's behaviour. On `main` the modules do not exist, so there it fails at import. Its file system is a synchronous fake, which is why finding 1 passed.
- **`serve` without S2 / N-1: holds.** `unsupported`, the queue is kept, retried on the next connection.
- **Late answers after a target change: hold** (generation checks). Late OPENS: findings 3, 7 and 8.
- **File protection while locked:** class C is the right class, but a failed write is invisible today (finding 1).
- **Backoff and battery:** both redial loops are capped (30 s and 60 s) with jitter. A 24 h HR backlog drained in 68 pushes. No battery number exists yet.

### On-device checks for the owner

Nothing goes on the App Store iPhone: use a second device or a temporary bundle id, together with S6 (Q14). Checks 1–15 stand; run 11 and 14 only after findings 1 and 2 are fixed. Add:
- **16:** tap record right after opening the app with a queue left over, and lock at once ⇒ `push ok=true` within about 60 s (finding 3).
- **17:** strap on, app open, recording off ⇒ no `push` with batches in the log (finding 4).
- **18:** fill the storage while recording ⇒ `persist ok=false` and no push; free it ⇒ the queue arrives (finding 1).
- **19:** remove the target computer while another is paired ⇒ no further `open` for the removed one (finding 6).

**Executor and first reviewer:** the plan was followed and the drift declared honestly. The shared blind spot: both trusted the ports (file system, Expo shell, Keychain) and tested only behind them.

*— claude-opus-5-6, 2026-12-27*

## Execution — S5 second-review round 2

*This round answers «Review — S5 (second reviewer, Opus 5.6)» (REQUEST-CHANGES).*
- Every finding is fixed. None is rebutted.
- Each new test was shown red on the round-1 code (or under the named mutation) before the fix, and every mutation was reverted.
- Scratch copies are in `.tentacle/tmp/mobile-sensors-s5r3/`.

1. **Finding 1 (HIGH): the Expo file adapter now awaits the native work.**
   - `apps/mobile/src/outbox-fs-expo.ts:56` awaits `file.write` and `:62` awaits `move`. Both are `AsyncFunction`s in expo-file-system 58; the `.d.ts` types them as `Promise<void>`.
   - New `apps/mobile/test/outbox-fs-expo.test.ts` (5 tests) runs the REAL adapter over a `mock.module("expo-file-system")` `File` whose writes and moves land later and can reject. It covers the sensor store over the adapter too: a failed native write ⇒ `save` is `false`, and `afterWrite` sees the moved file.
     - Round-1 adapter: **5/5 red**.
     - Mutation "drop `await` on write" ⇒ 3 red; "drop `await` on move" ⇒ 3 red; "rename does nothing" (the reviewer's) ⇒ 3 red.
   - `protect` no longer creates a directory for a file.
     - The Swift module now takes `protect(uri, createDirectory)` and throws on a missing path unless asked: `TentacleSensorsModule.swift:52`, `guard createDirectory else`.
     - The JS port is `protect(uri, {createDirectory})`. The recorder passes `true` for `sensors/`; the shell's `afterWrite` passes `false`.
     - Pinned from source in `sensor-wiring.test.ts` ("protect creates a directory only when asked"), red on the round-1 Swift.
   - **Shared fix, stated:** the chat outbox uses the same adapter, so its writes are now awaited too. That closes the follow-up listed in `docs/feat/mobile-file-preview-cards.md` for `outbox-fs-expo.ts:51`. The chat suites stay green. `pdf-source.ts:59` is the other port named there; it is not on S5's path and is left as is.
2. **Finding 2 (HIGH): a locked Keychain is "unknown", not "none paired".**
   - New pure module `apps/mobile/src/sensor-shell.ts` (`bindSensorShell`, `:56`). It is the target and `AppState` logic moved out of `sensor-recorder-expo.ts`, which now only binds `AppState`, the Keychain and the source to it.
   - A rejected `source.list()` (`:79`), or `targets.read()` returning `unreadable` (`sensor-target-store.ts:63`), keeps the current target. It logs `target result=unreadable` once and retries every `TARGET_RETRY_MS` = 30 s, and on every `active`, until a read succeeds.
   - Writes to the target record stay refused after a failed read, since the record may be a newer build's.
   - New `apps/mobile/test/sensor-shell.test.ts` (6 tests):
     - mutation "unreadable read as `[]`" (the round-1 `.catch(() => [])`) ⇒ red;
     - "`refreshTarget` never called" ⇒ 6 red;
     - "`AppState` background ignored" ⇒ red;
     - "no sequence check" ⇒ red: an older resolve that lands late no longer overrides a newer one (`:82`).
   - `sensor-target-store.test.ts` +1 (the `unreadable` read).
3. **Finding 3 (HIGH): a dial that lands is reconciled against the state at landing.**
   - `sensor-recorder.ts:395` and after. When the open resolves, the order is:
     1. the hold is taken or released by `wantHold(state)`;
     2. then `resume` if it was dialled for the background and the app is now active, or `suspend` if the reverse;
     3. then `linkUp` if the link is usable (active, or held).
   - New tests at `sensor-recorder.test.ts:357` (a), `:385` (c), using a harness barrier that holds a dial open (`holdOpens`/`pendingOpens`) and a leftover queue on disk.
     - (a) and (c) are red on the round-1 recorder (mutation "no reconcile at landing" ⇒ both red); "no resume at landing" ⇒ (c) red.
     - (b) `:372`, the dip to the background and back, was **green on the round-1 code in this harness**: I could not reproduce the reviewer's (b) with the fake link. It stays as a guard.
4. **Finding 4 (HIGH, privacy): only a recording is queued.**
   - `stepRecorder` (`sensor-recorder.ts:137`) keeps an append only while `recording`, or, once stopped, a batch that STARTED before the stop (`stoppedAt`): what native buffered up to the stop.
   - Everything else is counted in `notRecording` and never queued.
   - `stoppedAt` is set by the person's toggle and by a native snapshot that turns recording off.
   - Test `:320`: not recording ⇒ queue 0; after Stop, the buffered batch is kept and a post-stop one is not; `notRecording` is 2.
     - Red on the round-1 code (queue 1).
     - Mutation "no stop boundary" ⇒ red.
   - Residual: a batch spanning the stop carries up to one native flush of samples after it (its `t0` is before the stop).
5. **Finding 5 (MEDIUM): the replace is not atomic, so `load` recovers the tmp.**
   - `sensor-outbox-store.ts:186` `recoverTmp`. When `outbox.json` is absent and `outbox.json.tmp` is a valid current-version file, `load` returns it (`loaded`, `recovered: true`) and finishes the rename.
   - A newer build's tmp ⇒ `refused` (`memory`), left byte-identical.
   - An unparsable tmp is a first write cut before any rename ⇒ `absent`.
   - Tests `sensor-outbox-store.test.ts:50`, `:62`, plus the unparsable case. The first two are red on the round-1 store.
   - The adapter's doc comment now says the replace is remove-then-move.
6. **Finding 6 (MEDIUM): the target is resolved only after the removal landed.**
   - The `sensors` hook is now `{forgetComputer, storeChanged}` (`computer-memory.ts:57`). `forgetComputer` only drops the link.
   - `removeComputer` calls `storeChanged()` in its `finally`, after the delete (`:127`). `withForgottenRecord` calls it after the forget (`:107`): for a re-pair the store's `add` already landed.
   - Tests in `computer-memory.test.ts:239` (order `forget → deleted → refresh`) and "a failed delete still resolves". Red on the round-1 `computer-memory.ts` (3 red). Mutation "refresh before the delete" ⇒ red.
   - The shell test "removing the target with another paired ⇒ the remaining one" covers the other half.
7. **Finding 7 (MEDIUM): an old target's failed dial reconciles.** `sensor-recorder.ts:433`: on `gen !== linkGen` the rejection now calls `reconcile()`. The verdict is read from the dial's own diagnoser. Test `:400`, red under "no reconcile on the old target's failure".
8. **Finding 8 (MEDIUM): the four survivors are pinned.**

   | Mutation | Now red in |
   |---|---|
   | `refreshTarget` never called | `sensor-shell.test.ts`, 6 red |
   | `AppState` background ignored | `sensor-shell.test.ts` |
   | the adapter's `rename` does nothing | `outbox-fs-expo.test.ts`, 3 red |
   | the late-open guard removed | `sensor-recorder.test.ts:412`: the old computer's link is closed, never adopted |

9. **Finding 9 (LOW): a re-sequencing resync invalidates the writes.**
   - In `stateOk` (`sensor-uploader.ts:400`), when the target differs from the outbox's (core `resync` re-sequences), `persisted` is cleared. A write in flight is marked `stale` and, when it lands, covers nothing.
   - Tests `sensor-uploader.test.ts:463` (X at hw 97 → Y, whose write fails → X: 98–100 would have gone out over the disk's old content) and `:497` (an old write landing after the re-sequencing).
   - Both red on the round-1 uploader. Mutations "resequencing keeps persisted" ⇒ 2 red; "a stale in-flight write counts" ⇒ 1 red.
10. **Finding 10 (LOW): the wall clock set back.**
    - `clockBack` (`sensor-uploader.ts:628`) runs before each decision. A future `lastPushAt`/`lastPersistAt` is forgotten, and a future retry is capped at `now + BACKOFF_MAX_MS`.
    - Test `:516`, 1 h back ⇒ a push 60 s later. Red on the round-1 uploader, and under the mutation.
    - F-S5-20's clock note is extended by this.
11. **Finding 11 (LOW): the background flush.**
    - Leaving the foreground sets `bgFlush`: every change is written as soon as the previous write lands (`:669`), until a write lands with nothing left over.
    - Test `:531`: a sample that arrives while the transition's write is in flight is written when it lands, not 30 s later. Red on the round-1 code, and under the mutation.

**Gate:** `bun run check` **exit 0**.
- Typecheck clean; `biome check` 4131 files, no fixes.
- Tests **30920 pass · 29 skip · 0 fail**: +28 tests since round 2's 30892. The 29 opt-in skips are unchanged.
- A first run failed lint on one `noAssignInExpressions` in the new shell test, fixed by hand.

**iOS build** (the Swift `protect` signature changed). Logs are in `.tentacle/tmp/mobile-sensors-s5r3/`:
- `TENTACLE_SENSORS_DEV=1 expo prebuild -p ios --no-install --clean`;
- `pod install`;
- `xcodebuild -workspace tentacle.xcworkspace -scheme tentacle -configuration Debug -sdk iphonesimulator ARCHS=arm64 CODE_SIGNING_ALLOWED=NO` with `sim-arch.xcconfig`: **BUILD SUCCEEDED**, 0 `error:`, and no warning from `modules/tentacle-sensors/`.

`bun run test:swift`: 68 tests, 0 failures. Afterwards `apps/mobile/ios` and the DerivedData were deleted.

The e2e gate was not re-run: no screen changed, and the touched native function is not reached by the two flows.

**Unverified (needs the device):** everything on the device, as before. Specifically for this round:
- real `File.write`/`move` failures, such as a full disk;
- a real kill inside the native replace;
- the Keychain before the first unlock;
- that a background timer fires often enough for the 30 s retries.

**On-device checks for the owner.** None is to be run on the App Store iPhone. Use a second device or a temporary bundle id, prebuilt with `TENTACLE_SENSORS_DEV=1`, together with S6 (Q14).
- Checks **1–19** as listed, including the battery runs B0 / R60 / R10 / R60-LPM. Pass: `R60 − B0 ≤ 5 %/h`.
- **11** and **14** are now meaningful: the write is awaited, and the target is re-resolved after the unlock.
- For 14, also look for `target result=unreadable`, then `target result=resolved`, then `push ok=true`, all without opening the app.
- **15:** `event=protect` for `sensors/` and for `outbox.json` both read `NSFileProtectionCompleteUntilFirstUserAuthentication excluded=true`, and no DIRECTORY named `outbox.json` exists in the container (Xcode → Devices → Download Container).

**Status:** the task stays in `execution` until the owner's device run is recorded.

*— claude-opus-5-5, 2026-12-27*

## Review — S5 (second reviewer, Opus 5.6) round 2

*— claude-opus-5-6, 2026-12-27 · same reviewer as round 1 of this section, not the executor's model (claude-opus-5-5), same family.*

**VERDICT: APPROVE**

All 11 findings are closed. I re-ran my own round-1 repros on `0a82d2cb6`, then broke each fix in turn (19 mutations).

**Gate (re-run):** `bun run check` **exit 0**: 30920 pass · 29 skip · 0 fail, Biome 4131 files clean. Build claims, from the logs in `.tentacle/tmp/mobile-sensors-s5r3/`: `BUILD SUCCEEDED`, 0 `error:`, 68 Swift tests with 0 failures: TRUE. I did not rebuild or use a simulator.

| # | Closed | My repro on the new code | Fix broken ⇒ |
|---|---|---|---|
| 1 | YES | Healthy disk: `write landed, move landed, persist ok=true, PUSH SENT`. Failing write: `persist ok=false`, nothing pushed; after a kill and relaunch the new samples ARE held | write 3 red, move 3 red, `protect` creating for a file 1 red |
| 2 | YES | Locked start, unlock, app opened ⇒ target resolved, dials | 1 red |
| 3 | YES | (a), (b) and (c) all push. After (a), Stop in the background closes the link | hold, suspend, resume at landing: 1 red each |
| 4 | YES | Not recording ⇒ queue 0 and no link | 1 red |
| 5 | YES | 100 of 100 entries recovered from the `.tmp` | 2 red |
| 6 | YES | The remaining computer becomes the target; the removed one is not dialled again | 2 red |
| 7 | YES | `opens: ["a", "b"]`, the queue is sent | 1 red |
| 8 | YES | — | target never resolved 6 red, background ignored 1, late open adopted 1, rename 3 (executor's run) |
| 9 | YES | Back at X: no push until a new write lands | 2 red |
| 10 | YES | — | 1 red |
| 11 | YES | The late sample is written as soon as the first write lands | 1 red |

**On finding 3 (b):** the executor could not reproduce it because their test does both flips before the dial lands. My sequence is background, dial LANDS, then foreground. It works now (1 push), but the committed test does not cover that order.

### Residuals (none blocks S5)

1. **LOW, to fix in S6 before a record button exists.** A native `state` snapshot taken before the tap but delivered after it sets `recording` back to `false` (`sensor-recorder.ts`, `case "port"`). Since finding 4's fix, the batches that follow are then dropped, not only un-held. Reproduced by delaying the start snapshot. The window is milliseconds and S5 has no way to tap record, but the cost is a whole run. Ignore a snapshot older than the last toggle, and show `notRecording` in the view or log.
2. **LOW.** `openRetryAt` in the recorder is still wall time: after a failed first dial, a clock set back delays the next one by the jump (from reading, not run). The uploader's `clockBack` does not cover it.
3. **NIT.** Two mutations stay green: no target refresh on `active` (the 30 s timer covers it), and `afterWrite` passing `createDirectory: true` (harmless now that the move is awaited).
4. **NIT.** The chat outbox shares the non-atomic replace but has no `.tmp` recovery. Pre-existing and outside S5: a separate `fix`.

### On-device checks for the owner

Nothing goes on the App Store iPhone: use a second device or a temporary bundle id, built with `TENTACLE_SENSORS_DEV=1`, together with S6 (Q14). Checks **1–19** and the battery runs (pass: `R60 − B0 ≤ 5 %/h`). The ones that matter most, because no real outbox write, locked Keychain or held relay socket has been observed yet:
- **2 / 11:** 60 min locked over the relay: coverage ≥ 99 %, zero `persist ok=false`;
- **3 / 13:** a permission ask during the locked run ⇒ the banner arrives;
- **14:** reboot, unlock without opening the app ⇒ `target result=resolved`, then `push ok=true`;
- **15:** `protect` reads `NSFileProtectionCompleteUntilFirstUserAuthentication`, for the file too;
- **18:** storage full ⇒ `persist ok=false`, no push; freed ⇒ the queue arrives.

The task stays in `execution` until that run is recorded (AGENTS §10).

**Executor behaviour:** every finding fixed at its cause, with tests that fail when the fix is broken. The one repro they could not get was reported openly.

*— claude-opus-5-6, 2026-12-27*

### Owner answers Q14–Q15 (2026-12-27)

*— claude-opus-5-5 (orchestrator), 2026-12-27*

Both as recommended, so the provisional choices above become decisions. **Q14:** no dev harness in S5; the device checks run together with S6's, and the task stays in `execution` until that run is recorded. **Q15:** no refill of the daemon window after a `serve` restart in S5.

**Second reviewer (owner 2026-12-27):** claude-opus-5-6, approved for this slice only. Round 1 found 4 HIGH findings (silent loss on the phone's file writes, no upload after a pre-unlock relaunch, a stale dial, heart data queued while not recording) that the first review (claude-opus-5-5) had missed; all closed in round 2.
