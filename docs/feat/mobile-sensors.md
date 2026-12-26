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
