# feat/mobile-sensors-tools — the `sensors` tool group: `sensor_status`, `sensor_read` and the privacy notice (slice S3)

> **Status:** implementation (APPROVED — orchestrator, owner-delegated details; see *Orchestrator decisions*)
> **Branch:** `feat/mobile-sensors-tools`
> **Size:** L (≈ 18 files, but every edit is small and copies an existing pattern; see *Files*) · **Blast:** cross-module (a new tool group plus an additive `display` update kind across core, config, agent, tools, daemon, client, cli, TUI and phone; no persisted format, no mandatory/blocking kind, no change to a §7 invariant). The umbrella rated S3 `load-bearing` because it touches the tool list the loop sends; that edit is one optional predicate in the request projection (D2). · **Suited:** strong model executes; **mandatory fresh-context Review** (Size L), red-teaming the pod boundary (F1), the child deny (F2), the default-off and «seen» gates (F3–F5) and the notice rule (F8–F10).
> **Changelog:** none. Nothing reaches a user yet: no phone sends `sensor/push` before S5. The umbrella's `changelog.d/mobile-sensors.added.md` is written by S6, and it covers these tools and the `providers.*.sensorsWarning` key.

## Context

*— claude-opus-5-5, 2026-12-07*

This is slice **S3** of the APPROVED umbrella `docs/feat/mobile-sensors.md` (owner, 2026-12-07). The umbrella's §8 row S3 reads: «The `sensors` tool group. `packages/tools/src/sensors.ts` (`sensor_status`, `sensor_read`); `wiring.ts` registration on `options.sensors` (serve only); the deny-by-name in `subagent.ts`; the group name for `tool-toggles`». The orchestrator's brief adds the privacy warning that follows the owner's Q8 answer.

What is already merged:

- **S1** (`091f4412`, `docs/feat/mobile-sensors-protocol.md`): the wire and the pure core (validation, outbox, registry, clock). Decision O1 there moved the **zones/HRV/cadence folds to S3**, so they land here with their only consumer.
- **S2** (`75806b38`, `docs/feat/mobile-sensors-daemon-store.md`): `serve`'s in-memory `SensorStore` and its gated handlers. S2 states that «S3 will hand the same instance to the agent factory» (S2 Design §5) and that «S3 decides» ACC's derived cadence (S2 D7).

TODO.md tracks S3 under the umbrella row `feat/mobile-sensors` (`TODO.md:88`, «S1→S2→S3 queued»). The `feat/tool-toggles` dependency is merged (umbrella «Owner answers», fb644eb4).

**Binding owner answers** (umbrella «Owner answers», 2026-12-07) for this slice:

- **Q6: the `sensors` group is off by default in config.** Once it is turned on, it becomes effective only while a source has been seen on this `serve`. The turn's tool list must never churn on a BLE flap.
- **Q8: the privacy warning shows by default only for models served by the `anthropic` and `openai` providers** (the cloud ones). Every other provider (local servers, a home `serve`) gets no warning by default. Neither `local: true` nor a loopback `baseUrl` decides it. The plan sets the per-provider override key (D5).
- **Q5: tool results persist like any tool output.** A `sensor_read` summary is a `ChatMessage`, while raw samples are never persisted daemon-side.
- **Q7: HR zones come from a max-HR value set on the phone.** It travels as `SensorInfo.maxHr` (`packages/protocol/src/sensor.ts:56-67`).
- **Q3: the daemon window is memory-only.** It is S2's store, unchanged here.
- **Pods never see sensor data** (umbrella §6, F10; AGENTS §7 «a pod is not trusted»).

**Repro (capability missing), 2026-12-07,** on this branch before any edit (= `main` at `75806b38`). The script lives in `.tentacle/tmp/mobile-sensors-tools/repro.ts`:

```ts
import { DEFAULT_OFF_GROUPS, TOOL_GROUPS } from "@tentacle/core";
import { ProviderConfigSchema } from "@tentacle/config";
console.log("sensors group:", TOOL_GROUPS.sensors ?? "absent");
console.log("default-off groups:", DEFAULT_OFF_GROUPS.join(","));
console.log("providers.*.sensorsWarning:",
  ProviderConfigSchema.safeParse({ sensorsWarning: true }).success ? "accepted" : "refused");
```

```
$ bun run repro.ts
sensors group: absent
default-off groups: browser,desktop
providers.*.sensorsWarning: refused
$ rg -l "sensor_read|sensor_status" packages      # no output
```

## Implementation

*— claude-opus-5-5, 2026-12-07*

**Status: APPROVED** (orchestrator, owner-delegated details). No choice below weakens an AGENTS §7 trust rule:

- the tools exist only on `serve`;
- children are denied them by name;
- the notice is `display` only;
- nothing new is persisted.

The privacy override key (D5) is the one the owner asked for («overridable per provider in config»).

### Load-bearing assumption

**A per-tool, per-request predicate can hide a REGISTERED built-in from the model request without touching the registry, the session's capability switches or the persisted record. The tool list then follows «a source has been seen» live, with no agent rebuild, while `/tools` keeps listing (and switching) the group.**

Proof:

- The request's tool list is rebuilt **every round** from the registry and the round's capability snapshot. In `packages/agent/src/agent.ts:1803-1804`, `const caps = this.capabilities(); const tools = this.projectedTools(caps);`, and `projectedTools` returns `projectTools(this.config.tools.definitions(), this.serverOf, caps)` (`agent.ts:1202-1204`). `projectTools` is a pure filter over `defs` (`packages/agent/src/capabilities.ts:153-175`). Filtering `defs` before it hides a tool for that round only, and the next round re-reads.
- The other readers of the model-visible list use the same seams:
  - the context count (`agent.ts:2490-2491`);
  - the groups hint, which takes an `isRegistered` lambda (`agent.ts:1227-1230`, `packages/agent/src/tool-groups-hint.ts:11-19`);
  - the call guard `hiddenCallRefusal` (`agent.ts:1346-1349`).
  All three live in `agent.ts`, so one predicate applied in those four places covers them.
- `/tools` reads `builtinTools()` → `builtinToolList(this.config.tools.definitions(), …)` (`agent.ts:1178-1180`, `capabilities.ts:91-110`). It does **not** go through `projectedTools`, so the group stays listed and switchable before any phone pushes (D2).
- The capability state (`disabledTools`) is the persisted switch set (`packages/daemon/src/hosted-session.ts:1476-1491`). The predicate never writes it, so nothing about «seen» reaches a log or sidecar.

The executor proves this first with test **T4**: a fake tool whose `offered()` flips is absent from round 1's request and present in round 2's, with no rebuild. Mutation: drop the filter → T4 red.

### Preconditions

- **P1. Host-scoped tools are registered only when the host passes their option, and only `serve` builds with `createServeAgent`.**
  - Pattern: `options.browser` / `options.desktop` gate registration (`packages/cli/src/wiring.ts:1579-1593`), and their doc comments name the hosts (`wiring.ts:822-839`).
  - `serve` hands daemon-wide toolsets to `createServeAgent` as trailing parameters (`packages/cli/src/serve.ts:275-310`; call site `:998-1008`, `browserTools`/`desktopTools`).
  - `serve` already owns ONE `SensorStore` (`serve.ts:685`, threaded to `reloadedHost` at `:931-932` and `:1101-1103`).
  - The pod daemon (`tunnelledAgent`), the worker (`packages/cli/src/worker.ts:125`, which spreads only its ctx links) and oneshot never call `createServeAgent`, so they cannot pass `sensors`. This is the pod boundary (umbrella P4/F10).
- **P2. Default-off groups exist, with a reload rule.**
  - `TOOL_GROUPS` (`packages/core/src/tool-groups.ts:12-61`), `browserDefaultOff`/`desktopDefaultOff` (`:68-84`), `DEFAULT_OFF_GROUPS` and `isDefaultOffTool` (`:87-97`).
  - `wiring.ts:1594-1604` merges the default-off list when the host registered the toolset.
  - A `serve` reload keeps a default-off tool OFF when its host built it off (`hosted-session.ts:1485`).
  - `tools.enabled.<group>` is validated from the same table (`packages/config/src/tool-groups.ts:63-75`).
  Adding `sensors` to the table and to `DEFAULT_OFF_GROUPS` gets all of this for free.
- **P3. Children are denied session-level tools by name** (`packages/agent/src/subagent.ts:525-572`, e.g. `DESKTOP_TOOL_NAMES.includes(tool.name)` at `:565`). The child registry is built only from the parent's tools (`:506-513`), so the deny covers workflow steps' children too.
- **P4. The store's read side** (`packages/daemon/src/sensor-store.ts:250-289`):
  - `sources()` gives per `(device, sensor)`: `info` (with `maxHr`), `skewMs` and per-channel `highWater`/`values`/`lastSampleAt`/`droppedValues`/`rejectedCount`/`evictedByCap`.
  - `batches(device, sensor, channel)` returns the raw batches oldest first, each with `endAt` and `gapBefore` (`:71-78`).
  - `sources()` walks every batch for `lastSampleAt` (`:259-262`), so it is too costly for a per-round predicate. S3 adds a cheap `hasSources()`.
  - The clock offset is not exposed today, only `skewMs`. S3 adds `offsetMs` to `SourceView`, read via core `offsetMs` (`packages/core/src/sensors/clock.ts:48-50`). This is what umbrella §4 asks for: queries are «evaluated on phone time, `now − offset`».
- **P5. The core rules the folds reuse:**
  - `inBounds(channel, v)` (`packages/core/src/sensors/sample.ts:44`);
  - `sampleTimes(batch)` (`sample.ts:90-98`);
  - `SKEW_REPORT_MS = 2000` (`clock.ts:23`).
  - Batches are stored as received, with out-of-range values kept (S2 D2). The folds must filter with `inBounds`.
- **P6. The model a session talks to is named by provider, live.**
  - A new-shape config keeps every provider by name, with its aliases (`TentacleConfig.providers`: `packages/config/src/resolve.ts:366-371`; `LoweredProvider{name, models}`: `packages/config/src/providers.ts:88-101`, built at `:503-525`).
  - It also keeps the run's alias (`mainEntry`, `resolve.ts:360-361`).
  - The agent's `/model` switch reports the selected entry name live: `current: () => target.name`, which starts at `config.mainEntry` (`packages/cli/src/model-provider.ts:172, 198`). It is built in `buildAgent` at `wiring.ts:992-995`.
  - An old-shape file has `providers: {}` and only `provider` (the API flavour) + `baseURL`. The flavour `openai` is ALSO the local default (`DEFAULT_BASE_URL = "http://localhost:8080/v1"`, `packages/config/src/defaults.ts:5`), so the flavour cannot tell cloud from local.
  - `ProviderConfigSchema` is `.strict()` (`packages/config/src/schema.ts:383-406`), so a new key must be added to it. Every schema path must have a `KEY_DOCS` entry (`packages/config/test/key-docs.test.ts:59-63`).
- **P7. A notice for the user is a `display` update kind, never a new enum member of a known kind.**
  - A new member of `context_note.reason` makes an older client report `malformed`, so a new KIND is the free path (`packages/protocol/src/updates.ts:163-172, 195-198`; AGENTS §7).
  - The full pattern is `dsml_leak`/`empty_turn`: an agent event (`agent.ts:598, 616`), then `packages/daemon/src/mapping.ts:346-358`, then `UPDATE_CLASS` (`updates.ts`, `display`), then `packages/client/src/mapping.ts:392-410`, then TUI `packages/tui/src/state.ts:809-851`, then phone `apps/mobile/src/transcript.ts:767-777` (`pushNotice`).
  - A `display` kind needs no `protocol.d/` note.
  - Notices are rendering-only events, never written to the session log (AGENTS §7 persistence).

### Design

#### 1. The group — `packages/core/src/tool-groups.ts`

- `TOOL_GROUPS.sensors = ["sensor_status", "sensor_read"]`.
- `sensorsDefaultOff(enabled)`, the same shape as `desktopDefaultOff`. The `sensors` key turns both tools on, and a single tool turns only itself on.
- `DEFAULT_OFF_GROUPS = ["browser", "desktop", "sensors"]`. That gives `isDefaultOffTool` (the reload rule, P2) and the groups hint for free.
- The `tools.enabled` docs line (`packages/config/src/key-docs.ts:2096-2104`) adds `sensors` (sensor_status, sensor_read: off by default; `serve` only).

#### 2. «Effective only once a source was seen» — `Tool.offered?` (D2)

- `packages/core/src/tool.ts:230`: an optional `readonly offered?: () => boolean` on `Tool`. Absent means always offered, so every existing tool is unchanged. Its doc says: read every round; never a persisted fact; `/tools` still lists the tool.
- `agent.ts`: one private helper, `isOffered(name) = this.config.tools.get(name)?.offered?.() !== false`, used in four places:
  1. `projectedTools`: filter `definitions()` by it before `projectTools`.
  2. The hint's `isRegistered` lambda (`:1230`): registered **and** offered.
  3. `hiddenCallRefusal` (`:1346`): a call to a tool not offered now is refused with `"<name> is not available now"` (`isError`), which covers a revoke mid-turn.
  4. The context-count path (`:2491`), through `projectedTools`.
- The sensors tools set `offered: () => store.hasSources()`. `SensorStore.hasSources()` is new: true iff any device holds a sensor entry, O(devices).
- Why this never churns on a BLE flap (Q6): a flap stops batches but does not remove a source. A source disappears only when its phone is revoked (S2 D6), which also hides the tools (privacy), or at a daemon restart, when the memory-only window is empty (Q3). In both cases there is nothing to read.

#### 3. Store read additions — `packages/daemon/src/sensor-store.ts`

- `hasSources(): boolean`.
- `SourceView.offsetMs: number | undefined` (core `offsetMs`, `undefined` when no push was observed).
- `SensorStore` `implements SensorReader` (§4), structurally. The tools package never imports the daemon.

#### 4. Pure folds — `packages/core/src/sensors/` (S1 O1 lands here)

- `reader.ts` (types only): `SensorReader { hasSources(); sources(): readonly SensorSourceView[]; batches(device, sensor, channel): readonly SensorStoredBatch[] }`. The view types move from the daemon to core, and `sensor-store.ts` re-exports them under their S2 names (`SourceView`, `StoredBatch`, `ChannelView`), so S2's tests are untouched.
- `fold.ts`, pure, with `now` and the window always passed as parameters:
  - `windowSamples(batches, channel, fromMs, toMs)` → `{t, v}[]` in phone time. It uses `sampleTimes`, filters with `inBounds`, and counts the out-of-range values it dropped.
  - `contactAt(contactSamples, t)`: the last contact value ≤ t, or `undefined` if unknown.
  - `hrSummary(hr, contact, fromMs, toMs, maxHr?)` → avg/min/max bpm, plus time in zone from the 5-zone % split of `maxHr` (50–60–70–80–90–100 %, Q7; zones are omitted with the line «zones: set your max HR in the app» when `maxHr` is absent), plus coverage `{coveredS, windowS, noContactS, gaps[]}`. HR during contact = 0 is excluded and counted (umbrella F2). Coverage is the number of distinct phone-time seconds that hold a valid sample. A hole > 5 s, or a `gapBefore`, is a gap, and at most 3 are listed («gap 13:10–13:25»).
  - `hrvSummary(rr, fromMs, toMs)` → RMSSD and SDNN in ms, the beat count and the artefact %. A beat is an artefact if it is out of bounds or differs > 20 % from the previous accepted beat (the standard successive-difference filter). Fewer than 10 accepted beats → `undefined`, which the tool states as «not enough beats».
  - `movementSummary(acc, fromMs, toMs)` → mean |a| deviation from 1 g (mG) and coverage. **Cadence is deferred** (D4).
  - `genericSummary(samples)` for an unknown or other channel (`contact`, `battery`, `spo2`, …): n/min/max/avg/last. For an unknown channel the tool adds the label «unknown channel».
- Output is a typed summary. Text rendering is the tool's job (§5).

#### 5. The tools — `packages/tools/src/sensors.ts` (new)

`createSensorTools(reader, now = Date.now): Tool[]`. Both tools have `offered: () => reader.hasSources()` and `permission: "none"`, because they are read-only, like `agent_status`. Output is compact text with no raw arrays (token cost, umbrella §5).

- **`sensor_status {}`.** One block per source, most recently active first:
  - the source's name, driver and phone (a short device id);
  - per channel: the last sample's age in phone time («12 s ago»), the span held, and the last contact («skin contact: yes/no») and battery («battery 80 %»);
  - a `dropped`/`rejected`/«older data dropped: memory cap» count when > 0;
  - «phone clock off by N s» when `skewMs > SKEW_REPORT_MS`.
  - With no source: «No sensor data on this computer. Pair a sensor in the tentacle app (Settings → Sensors) and start recording.»
- **`sensor_read {channel, minutes?, sensor?}`.**
  - `channel` is a string, and an unknown channel is allowed.
  - `minutes` is 1–720, default 5. It is converted to a phone-time window `[toPhoneTime(now) − minutes, toPhoneTime(now)]`, using the source's `offsetMs`.
  - `sensor` is optional. By default the tool uses the most recently active source holding `channel`, and names it in the answer (umbrella F6).
  - Per channel, the answer is:
    - `hr`: `hrSummary`, with contact taken from the same source's `contact` channel;
    - `rr`: `hrvSummary` plus the line «indicative, not a medical measurement»;
    - `acc`: `movementSummary`;
    - `ecg`: «ECG is read on request (not in this version)»; S7 replaces this;
    - any other channel: `genericSummary`.
  - Every answer starts with its coverage line («54 of 60 s; 6 s no skin contact»).
  - «No data since 14:02» is a normal result, never `isError` (F14 of the umbrella: a BLE flap must not abort a turn).
  - `isError` is only for an invalid argument.

#### 6. Wiring — `wiring.ts` + `serve.ts`

- `AgentOptions.sensors?: SensorReader | undefined` (doc comment in the style of `desktop`, `wiring.ts:832-839`: `serve` only, never a pod, never a child, off by default).
- Registration beside the desktop block: `if (options.sensors !== undefined) for (const t of createSensorTools(options.sensors)) tools.register(t)`.
- The default-off merge (`wiring.ts:1597-1600`) adds `...(options.sensors !== undefined ? sensorsDefaultOff(config.toolsEnabled ?? {}) : [])`.
- `createServeAgent` gets a trailing `sensors?: SensorReader` and passes it to `buildAgent`. `reloadedHost`'s `createAgent` (`serve.ts:998-1008`) passes the store it already holds (`:931-932`). The worker, pod and oneshot paths are untouched (P1).

#### 7. Children — `subagent.ts`

`SENSOR_TOOL_NAMES` (exported by `@tentacle/tools`) joins the deny list at `:565` with the comment: «Health data is the SESSION's: a child's output is its report, and the parent can pass a reading in the task text» (umbrella P5).

#### 8. The privacy notice (Q8)

- **Config.** `providers.<name>.sensorsWarning?: boolean` (D5) is added to `ProviderConfigSchema`, carried on `LoweredProvider`, and documented in `KEY_DOCS` («Show the health-data notice when this provider's model is offered the sensors tools. Default: on for providers named `anthropic` or `openai`, off for every other»).
- **The rule, a pure function in `packages/config/src/sensors-privacy.ts`.** `sensorsNoticeFor(config, entry: string | null): string | undefined` (the provider's name to warn about, or `undefined`):
  1. `entry` (the switch's `current()`, else `config.mainEntry`) is an alias of a provider P in `config.providers`: warn iff `P.sensorsWarning ?? (P.name === "anthropic" || P.name === "openai")`. A provider used as a model by its own name (it has no aliases) matches by name.
  2. Otherwise (an old-shape file, or a raw `--model` id with no alias): warn iff that entry's `baseURL` host is `api.anthropic.com` or `api.openai.com`, the endpoints of the two first-run providers (`docs/feat/model-providers.md` D10) (D6).
- **Emission.**
  - `Tool.offerNotice?: () => string | undefined` is a second optional field in core. The sensors tools set it to a function built in `wiring.ts` from `sensorsNoticeFor(config, modelSwitch?.current() ?? null)`, read live so that a `/model` switch counts.
  - In the round (`agent.ts:1804`), right after `projectedTools`, for each projected tool with an `offerNotice()` text not yet shown by this agent, the agent yields `{ type: "privacy_notice", text }` once. The agent keeps a `Set<string>` of the texts already shown.
  - The text is fixed in `sensors.ts`: «Sensor data (heart rate, HRV) from your phone goes to the model of the `<provider>` provider when the agent reads it. Turn the sensors tools off in /tools to stop it.»
  - A new agent (a new session, a reload, a settings rebuild) shows it again once. A switch to another warned provider produces a new text and shows once.
- **Wire.** `PrivacyNoticeSchema {type: "privacy_notice", text: line(400)}` → the `SessionUpdate` union, and `UPDATE_CLASS.privacy_notice = "display"`. An older client shows `unsupported` once. Additive, so **no `protocol.d/` note**. `bun run schema:export` regenerates `protocol.json`.
- **Ends.** `daemon/mapping.ts` maps event → update. `client/mapping.ts` maps update → `{type: "privacy_notice", text}`. The TUI state pushes a system notice line, neutral grey with a written «privacy:» prefix (colour-blind rule). The phone `transcript.ts` calls `pushNotice(state, text)`.
- The notice is **never** written to the session log (rendering-only, P7), and **never** a permission ask: owner Q8 asked for a warning, not a gate.

#### Orchestrator decisions

- **D1 — group name `sensors`, two tools, off by default through `DEFAULT_OFF_GROUPS`.** *Recommended and taken.* It reuses the browser/desktop mechanism whole: config validation, the reload rule and the hint (P2). A separate «sensors off» switch is rejected as a second mechanism.
- **D2 — «seen» is a live per-round predicate (`Tool.offered`), not a registration-time check and not a capability write.** *Recommended and taken.*
  - A registration-time check would leave a session opened before the first push without the tools until a rebuild.
  - Writing `disabledTools` would persist a non-user fact and fight the reload rule.
  - `/tools` keeps listing the group, so it can be switched on before the phone is paired.
  - «Seen» = the store holds a source **now**, not a sticky flag. A revoked phone's tools disappear with its data (S2 D6), and a restart leaves nothing to read anyway.
- **D3 — the folds live in core (`sensors/fold.ts`), and the store's view types move to core with daemon re-exports.** *Recommended and taken* (AGENTS §7 «logic in pure modules»; the tools package must not import the daemon).
- **D4 — ACC is folded on read (movement only, from the 30 min raw ring). Cadence and RR-derived respiration are deferred** until S0 produces recorded fixtures (umbrella Tests: «cadence from a recorded ACC fixture»). *Recommended and taken.* This is drift from umbrella §5 and S2 D7, recorded here. An unvalidated cadence number is worse than none, and no S0 log exists yet.
- **D5 — the override key is `providers.<name>.sensorsWarning: boolean`.** *Recommended and taken.* It sits per provider as Q8 says, and it names its effect. A global `sensors.warn` is rejected: the owner scoped the rule per provider.
- **D6 — Q8 «served by the anthropic and openai providers» is read as the provider NAME** (the first-run file's `anthropic` and `openai`, model-providers D10), **with the cloud endpoint host as the fallback** when no provider name is known (an old-shape file or a raw id). *Recommended and taken.* The API flavour cannot decide it, because `openai` is also the local default (P6). The fallback keeps an old-shape cloud user warned. A provider named something else that points at a cloud endpoint is NOT warned by default, which is exactly what Q8 said («every other provider … no warning by default»). The user can set `sensorsWarning: true` on it.
- **D7 — the notice is a new `display` kind emitted once per agent per text when the tools are first sent to a warned model, not when they are first called.** *Recommended and taken.* This is umbrella §6 («at the moment the group becomes effective»). A permission gate is rejected: it would turn the owner's «warning» into an ask, and it would stall a hands-free coach mid-run.
- **D8 — the pairing-time warning on the phone and the `sensors` status update are S6.** *Recommended and taken* (umbrella §8 S6). S3 owns the rule and the in-session notice.

### Files

In dependency order:

1. **protocol:** `packages/protocol/src/updates.ts` (`PrivacyNoticeSchema`, the union member, `UPDATE_CLASS` `display`) · `packages/protocol/schema/protocol.json` (`bun run schema:export`) · the json-schema fixture for the new kind (the existing per-kind list in `packages/protocol/test/json-schema.test.ts`).
2. **core:** `src/tool.ts` (`offered?`, `offerNotice?`) · `src/tool-groups.ts` (group, `sensorsDefaultOff`, `DEFAULT_OFF_GROUPS`) · `src/sensors/reader.ts` (new) · `src/sensors/fold.ts` (new) · `src/sensors/index.ts` (exports).
3. **config:** `src/schema.ts` (`sensorsWarning` on `ProviderConfigSchema`) · `src/providers.ts` (carry it on `LoweredProvider`) · `src/sensors-privacy.ts` (new, `sensorsNoticeFor`) · `src/index.ts` (export) · `src/key-docs.ts` (`providers.*.sensorsWarning`; the `tools.enabled` groups line).
4. **tools:** `src/sensors.ts` (new: `createSensorTools`, `SENSOR_TOOL_NAMES`, the notice text) · `src/index.ts`.
5. **agent:** `src/agent.ts` (the `isOffered` helper in four places; the once-per-text `privacy_notice` yield; the event union member) · `src/subagent.ts` (deny `SENSOR_TOOL_NAMES`).
6. **daemon:** `src/sensor-store.ts` (`hasSources`, `offsetMs`, `implements SensorReader`, re-exported view types) · `src/mapping.ts` (event → update).
7. **client:** `src/mapping.ts` (update → event) and the client event union.
8. **cli:** `src/wiring.ts` (`options.sensors`, registration, default-off merge, `offerNotice` from `sensorsNoticeFor` + `modelSwitch`) · `src/serve.ts` (`createServeAgent` trailing param; pass the store).
9. **tui:** `src/state.ts` (the notice line).
10. **mobile:** `apps/mobile/src/transcript.ts` (`pushNotice`).
11. This doc (Execution, then Review).

### Failure modes

| # | Failure | Convergence |
|---|---|---|
| F1 | A pod session, the worker or oneshot. | No `createServeAgent`, so no `options.sensors`, so no tools (P1). `tools.enabled.sensors: true` there registers nothing (`true` never registers, `config/tool-groups.ts:6-8`). (T6) |
| F2 | A child or workflow step. | Denied by name (P3). The parent may pass a reading in text. (T7, with mutation) |
| F3 | Group on, no phone has pushed (or the daemon restarted). | `offered()` is false: the tools are absent from the request and the hint, and a call is refused «not available now». `/tools` still lists the group. (T4, T5) |
| F4 | Group off by default; the user never opted in. | `sensorsDefaultOff` puts both tools in `disabledTools`. They are hidden even with sources. (T5) |
| F5 | A reload of a `serve` session whose record has sensors ON, but this host built them OFF. | OFF wins (`hosted-session.ts:1485` via `isDefaultOffTool`), the same as the browser and the desktop. (T5, one assertion that `isDefaultOffTool("sensor_read")`) |
| F6 | BLE flap mid-turn. | Sources stay, so the list is unchanged. The tool answers «no data since 14:02», never an error. (T2) |
| F7 | A phone is revoked mid-turn. | `forgetDevice` (S2), then `hasSources()` false from the next round; a call in the current round is refused cleanly. (T4) |
| F8 | Model on an `anthropic`/`openai` provider; tools first projected. | One `privacy_notice` per agent per text. The next rounds and turns of the same agent do not repeat it. (T8) |
| F9 | Model on a local or other provider, or `sensorsWarning: false`. | No notice. (T9) |
| F10 | `/model` switch to a warned provider mid-session. | `offerNotice()` is read per round through `modelSwitch.current()`: the new text shows once from the next round. (T8) |
| F11 | An older client (TUI or phone) receives `privacy_notice`. | `display`: it shows `unsupported` once and nothing hangs (AGENTS §7). No bump. |
| F12 | Out-of-range values or a rejected batch in the window. | Out-of-range values are filtered by `inBounds` and counted in the answer. `rejectedCount`/`evictedByCap` appear in `sensor_status`, never silently. (T1, T3) |
| F13 | Contact lost; HR still arrives. | Excluded from the aggregates; «6 s no skin contact» in the coverage line. (T1) |
| F14 | Phone clock skewed (> 2 s) or jumped. | The window is evaluated in phone time via `offsetMs`. `sensor_status` says «phone clock off by N s». (T1, T3) |
| F15 | Two phones, or the same strap on two phones. | The default is the most recently active source holding the channel, and it is named. `sensor=` picks another. (T2) |
| F16 | Empty window, a single sample, all no-contact, < 10 RR beats. | Explicit text («no samples in the last 5 min», «not enough beats»), never NaN. (T1) |
| F17 | An unknown channel (`spo2`). | `genericSummary`, labelled «unknown channel». (T1) |
| F18 | A huge window over 12 h of 1 Hz data. | O(values) fold over ≤ 43 200 HR values. The output is a fixed handful of lines. (T2, a size assertion) |

### Tests

Every test is written first and shown **red** on today's code, on its assertion where the module exists. A missing-module failure is acceptable only for a new pure file. All tests are deterministic: injected `now`, `SensorStore` with small limits, fake tools and the existing scripted provider of the agent tests.

- **T1 — `packages/core/test/sensors/fold.test.ts` (new, pure):**
  - HR avg/min/max and time-in-zone from `maxHr`; no `maxHr` gives no zones plus the hint line;
  - no-contact exclusion and its count;
  - coverage seconds and gaps (`gapBefore`, a > 5 s hole, ≤ 3 listed);
  - RMSSD/SDNN against a hand-computed RR series, artefact rejection (> 20 % jump, out of bounds), < 10 beats → `undefined`;
  - movement on a synthetic ACC block;
  - generic summary for `spo2`;
  - every bound: empty window, a single sample, all no-contact.
- **T2 — `packages/tools/test/sensors.test.ts` (new):** a real `SensorStore` (S2) fed by `push`, then:
  - `sensor_status` lines (age, contact, battery, skew > 2 s, the cap/reject counts);
  - `sensor_read` source choice (most recent, named; `sensor=` overrides);
  - «no data since …» is not `isError`;
  - `ecg` placeholder text;
  - output stays under a fixed character cap for a 12 h window.
- **T3 — `packages/daemon/test/sensor-store.test.ts` (extend):**
  - `hasSources()` is false on a fresh store, true after a push naming a source, and false after `forgetDevice`;
  - `offsetMs` equals the core estimator's value.
- **T4 — `packages/agent/test/agent-capabilities.test.ts` (extend; the load-bearing property):**
  - a fake tool with a flippable `offered` is absent from round 1's request tools and present in round 2's, with no rebuild;
  - a call to it while not offered is refused with `isError`, and the tool's `execute` is never called;
  - the hint omits it when not offered.
  - Mutation: drop the filter in `projectedTools` → red.
- **T5 — `packages/config/test/tool-groups.test.ts` (extend):**
  - `expandToolName("sensors")`;
  - `sensorsDefaultOff({})` returns both tools, and `{sensors: true}` returns `[]`;
  - `isDefaultOffTool("sensor_read")`;
  - `tools.enabled.sensors` is accepted by `toolToggleIssues`.
- **T6 — `packages/cli/test/sensors-tools-wiring.test.ts` (new; copy `desktop-tools-wiring.test.ts`):**
  - `buildAgent` without `sensors` registers neither tool (the worker/pod shape);
  - with `sensors`, both are registered, start in `disabledTools`, and `tools.enabled.sensors: true` leaves them on;
  - `createServeAgent` passes the store through.
  - Mutation: register without the `options.sensors` check → red.
- **T7 — `packages/agent/test/subagent-sensors.test.ts` (new; copy `subagent-desktop.test.ts`):** a child of a parent holding the sensors tools gets neither, even with `tools: "all"`. Mutation: remove the deny entry → red.
- **T8 — agent notice (in T4's file or `agent-privacy-notice.test.ts`):**
  - with `offerNotice` returning a text and the tool offered and enabled, exactly ONE `privacy_notice` event over two rounds and two turns;
  - a changed text (a model switch) yields one more;
  - a disabled or not-offered tool yields none.
  - Mutation: drop the «already shown» set → red (two events).
- **T9 — `packages/config/test/sensors-privacy.test.ts` (new, pure):**
  - providers `anthropic`/`openai` warn; `home` does not;
  - `sensorsWarning: false` silences `anthropic`, and `true` warns `home`;
  - an old-shape `api.anthropic.com` warns and an old-shape `localhost:8080` does not;
  - a provider used by its own name;
  - `entry = null` falls back to `mainEntry`.
  - `key-docs.test.ts` must stay green with the new key (it fails if the `KEY_DOCS` entry is missing).
- **T10 — wire ends:**
  - `packages/protocol/test/json-schema.test.ts`: the new kind's fixture and the drift gate;
  - an `UPDATE_CLASS` assertion that `privacy_notice` is `display`;
  - `packages/client/test` mapping: update → event;
  - `packages/tui/test` state: the notice line contains «privacy:» and the text;
  - `apps/mobile/test` transcript: a notice is pushed.

**Gate before done:** `bun run check` (typecheck, lint, the full parallel suite) against the baseline: all pass except the five opt-in skips, and lint is clean.

## Execution

*— deepseek (first pass, stopped by the watchdog at 205 tool calls), then claude-opus-5-5, 2026-12-07*

**Repro.** Red: `bun .tentacle/tmp/mobile-sensors-tools/repro.ts` (resolves `main`'s packages) still prints `sensors group: absent` · `default-off groups: browser,desktop` · `providers.*.sensorsWarning: refused`. Green: the same three lines imported from this worktree (`repro-worktree.ts`) print `[ "sensor_status", "sensor_read" ]` · `browser,desktop,sensors` · `accepted`.

**Load-bearing check (T4).** `agent-capabilities.test.ts` «a source seen between turns shows the tool in the NEXT request; revoked hides it again»: green. With the filter removed from `projectedTools` it goes red (M1 below).

**As built, in plan order.** The files are the ones in *Files*. DeepSeek wrote most of them. Opus kept what matched the Design and corrected the rest (see *Drift*).

- **protocol:** `PrivacyNoticeSchema`, the union member, `UPDATE_CLASS.privacy_notice = "display"` (`updates.ts`). `protocol.json` regenerated with `bun run schema:export`. No `protocol.d/` note.
- **core:**
  - `Tool.offered?` and `Tool.offerNotice?` (`tool.ts`);
  - `TOOL_GROUPS.sensors`, `sensorsDefaultOff`, and `DEFAULT_OFF_GROUPS` with `sensors` added (`tool-groups.ts`);
  - `sensors/reader.ts` (the view types plus `SensorReader`) and `sensors/fold.ts`.
- **config:**
  - `sensorsWarning` on `ProviderConfigSchema` and `LoweredProvider`;
  - `sensors-privacy.ts` (`sensorsNoticeFor` → a provider name or `undefined`);
  - `KEY_DOCS` for `providers.*.sensorsWarning` and the `tools.enabled` groups line.
- **tools:** `sensors.ts`, which holds `createSensorTools(reader, now, offerNotice?)`, `SENSOR_TOOL_NAMES`, `sensorsNoticeText(provider)` (the plan's wording), `NO_SENSOR_DATA` and `ECG_NOT_YET`.
- **agent:**
  - `isOffered`, used in `projectedTools`, the hint lambda and `hiddenCallRefusal` («`<name>` is not available now»);
  - the once-per-text `privacy_notice` yield (`shownPrivacyNotices`);
  - `SENSOR_TOOL_NAMES` in the child deny (`subagent.ts`).
- **daemon:** `hasSources()`, `SourceView.offsetMs`, `implements SensorReader`, and the view types re-exported under their S2 names (`sensor-store.ts`). Event → update in `mapping.ts`.
- **client:** update → event (`mapping.ts`).
- **cli:**
  - `BuildAgentOptions.sensors`;
  - registration under `options.sensors !== undefined`;
  - the default-off merge;
  - `offerNotice = sensorsNoticeText(sensorsNoticeFor(config, modelSwitch?.current() ?? null))` (`wiring.ts`).
  - `createServeAgent(…, sensors?: SensorReader)`, and `reloadedHost` passes its store (`serve.ts`).
- **tui / mobile:** the `privacy: <text>` info notice (`state.ts`) and `pushNotice` (`transcript.ts`).

**Drift from Implementation (and why).**

1. **The Q8 rule was host-based in DeepSeek's pass** (`anthropic.com`/`openai.com` by `baseURL` for every provider). That contradicts D6. Opus rewrote `sensors-privacy.ts` to the plan:
   - the provider NAME decides (an alias in `P.models`, or a provider with no aliases used by its own name);
   - `sensorsWarning` overrides it;
   - the exact hosts `api.anthropic.com` and `api.openai.com` are the fallback only when no provider is known.
   The `KEY_DOCS`, schema and `LoweredProvider` comments were corrected to match. M5 pins it.
2. **The tool texts were brought to Design §5:**
   - the no-source text;
   - the `ecg` placeholder;
   - the rr line «indicative, not a medical measurement»;
   - the coverage line as line 2 of every answer (line 1 names the source, F6/F15);
   - «No data since HH:MM:SS UTC (phone time).» as a normal result;
   - «older data dropped: memory cap»;
   - `SKEW_REPORT_MS` instead of a literal.
   `channel` is now required, as in the plan (DeepSeek had defaulted it to `hr`).
3. **`WindowSamples.gapBefore: boolean` became `gapAt: number[]`.** DeepSeek's flag counted only a `gapBefore` on the window's first batch. The plan says «a hole > 5 s, or a `gapBefore`, is a gap», so a flagged batch anywhere in the window now lists a non-empty gap. The leading-gap start was also fixed: it began 1 s before the sample and now begins at the window's start. Both are covered in the fold tests.
4. **HR contact is read from the whole held window** (`−∞..to`), so a contact state set before the window applies to the window's first samples.
5. **`PrivacyNoticeSchema.text` is `z.string()`, not `line(400)`.** `updates.ts` has no `line` helper, and the sibling display kinds (`dsml_leak`) are unbounded. A bound would turn a long provider name into a `malformed` frame.
6. **The T2 tests use a fake `SensorReader` in `packages/tools`**, because tools has no runtime dependency on the daemon or protocol. The real-store path is one end-to-end test in `packages/daemon/test/sensor-store.test.ts`: push with a 60 s phone-clock offset, then `sensor_read` and `sensor_status`, then `forgetDevice` → `offered()` false (F7, F14). The T1 file is `packages/core/test/sensors-fold.test.ts` (flat, like its neighbours).
7. **`createServeAgent`'s trailing parameter is typed `SensorReader`**, not `SensorStore`, so a fake can be passed in T6.
8. **`packages/agent/test/tool-groups-hint.test.ts` was updated** for the third default-off group. That is the expected consequence of D1: its «all registered» lambda now also yields a `Sensors tools are on` line.
9. **Not covered by tests:**
   - `apps/mobile/test/transcript.test.ts` (the new case included) cannot run in this worktree, because `apps/mobile/node_modules` is absent and `@tentacle/core` does not resolve. The gate or a mobile-installed checkout verifies it.
   - No e2e simulator run: no flow can produce a `privacy_notice` before S5 (no phone pushes).
10. **No changelog fragment**, per this doc's header: S6 writes `changelog.d/mobile-sensors.added.md` for the umbrella.

**Tests.** 15 touched files, 258 pass, 0 fail:

```
bun test packages/core/test/sensors-fold.test.ts packages/tools/test/sensors.test.ts packages/daemon/test/sensor-store.test.ts packages/agent/test/agent-capabilities.test.ts packages/agent/test/tool-groups-hint.test.ts packages/config/test/tool-groups.test.ts packages/config/test/sensors-privacy.test.ts packages/config/test/key-docs.test.ts packages/cli/test/sensors-tools-wiring.test.ts packages/agent/test/subagent-sensors.test.ts packages/protocol/test/updates.test.ts packages/protocol/test/json-schema.test.ts packages/client/test/mapping.test.ts packages/daemon/test/mapping.test.ts packages/tui/test/harness-lines.test.ts
```

Per-package `tsc -p` is clean for the changed files. The other errors it prints are in unrelated files, from the stale per-package configs. `biome check` of the 38 changed files: clean after `--write`.

**Mutations.** Each was applied with `sed`, run, then restored from a copy. All went red:

| # | Mutation | Red test |
|---|---|---|
| M1 | drop `.filter(isOffered)` in `projectedTools` | T4: 3 fails (absent / next round / notice) |
| M2 | drop `!shownPrivacyNotices.has(text)` | T8 «ONE notice» |
| M3 | drop `SENSOR_TOOL_NAMES` from the child deny | T7 |
| M4 | register without `options.sensors !== undefined` | T6 «worker … neither tool» |
| M5 | rule by host instead of provider name | T9: 4 fails |
| M6 | ignore `offsetMs` in `sensor_read` | the daemon real-store phone-time test |
| M7 | drop `isOffered` from the hint lambda | T4 hint test |
| M8 | drop the «not available now» refusal | T4 refusal test |

### Fix round 1

*— claude-code (Claude Code 2.1.332; the runtime does not expose a model id), 2026-12-07*

Every HIGH/MEDIUM of Review round 1, each red before green and mutation-checked.

1. **HIGH — the gate is red.** Three separate fixes; the three tests below were red on the pre-fix tree (the review's own failing run).
   - `docs/guide/configuration.md`: `bun run docs:config` generated the `providers.*.sensorsWarning` row (`packages/config/test/readme-config-table.test.ts` green).
   - The TUI notice headline is `Privacy: …` (`packages/tui/src/state.ts:815`), and the phone's `pushNotice` matches (`apps/mobile/src/transcript.ts:775`); both tests updated. `notice-wording.test.ts` green.
   - `packages/tools/src/sensors.ts:24-28` exports `SENSOR_STATUS_TOOL_NAME` / `SENSOR_READ_TOOL_NAME` (the `*_TOOL_NAME` convention) and builds `SENSOR_TOOL_NAMES` from them; `tool-names-parity.test.ts` green.
2. **MEDIUM — the by-name main shape ignored `sensorsWarning`.** Root cause: `loadConfig` reports `model: "home"` as `namedProvider` with **no** `mainEntry`, and `sensorsNoticeFor` fell straight to the endpoint host. Fix (`packages/config/src/sensors-privacy.ts:56-66`): the start model is `entry ?? mainEntry ?? namedProvider`, and `providerOf` matches a provider by its own name whatever aliases it defines. Probe from this worktree (`.tentacle/tmp/mobile-sensors-tools/fix1-probe.ts`, a real `loadConfig`): before `home → undefined`, `anthropic → "anthropic"`; after `home → "home"` (override `true`), `anthropic → undefined` (override `false`). T9's vacuous case is replaced by one that passes `entry: null` + `namedProvider`, as production does.
3. **MEDIUM — HRV anchored on the first beat.** Fix (`packages/core/src/sensors/fold.ts:270-297`): a beat that disagrees with the anchor is held `pending`; when the NEXT beat agrees with it, the reference has moved — re-anchor on both, and a lone first beat the whole window disagrees with is itself the artefact. One ectopic beat mid-series is still one artefact, and a trailing odd beat still is one. Three new tests: a premature first beat (60 accepted, RMSSD 0, was `undefined`), a step change of 20 bars (40 accepted, was 20), and the mid-series ectopic (unchanged).
4. **MEDIUM — the production wiring was untested.** New `packages/cli/test/sensors-serve-wiring.test.ts`: a real `startDaemon` on loopback, a real client, `session/tools` with no session (the throwaway agent the daemon's `createAgent` builds) lists both sensor tools, group `sensors`, `disabled: true`.

**Mutations** (each applied, run, restored from a copy in `.tentacle/tmp/mobile-sensors-tools/`):

| # | Mutation | Red |
|---|---|---|
| F1 | remove `sensors` from `serve.ts`'s `createServeAgent` call (the finding's own mutation) | the new serve-wiring test |
| F2 | drop the lone-first-beat re-anchor (`accepted.length === 1` branch) | «a premature FIRST beat …» |
| F3 | drop `namedProvider` **and** restore `models.length === 0` in `providerOf` | the new T9 by-name case (both halves) |

**Tests.** 10 touched files: 138 pass, 0 fail. `packages/config/test` as a whole (48 files) + the two cli sensor files: 673 pass, 0 fail. `biome check` of the changed files: clean. The full gate is the orchestrator's.

**Mobile e2e: not run.** The phone diff is one capitalised notice line, and no flow produces a `privacy_notice` before S5 (no phone sends `sensor/push`).

### Sync with main 2026-12-07

*— claude-sonnet-5-5, 2026-12-07*

`git merge main` (`cf681aab`: model-providers-s2, browser-tools-need-extension). Two conflicts:

1. `packages/config/src/providers.ts` (two hunks, `LoweredProvider` and `lowerProviders`): both sides added a field at the same place. Kept both: `sensorsWarning` (this task) and `limits` (model-providers-s2).
2. `packages/protocol/schema/protocol.json` (generated): took main's, then `bun run protocol:bump` regenerated it. No `protocol.d/` notes; `PROTOCOL_VERSION` stays 36. It differs from main only by this branch's 19 added lines.

**Gate** (`bun run check`): typecheck and lint clean; 25639 pass, 24 skip, 0 fail (1768 files). Neither side's diff against the merge changes a skip declaration. Mobile e2e: not run.

## Review

*— claude-opus-5-5, 2026-12-07* (fresh context, but the SAME model as the planner: shared blind spots possible)

**Verdict: REQUEST-CHANGES.**

**Gate.** `bun run lint` clean; `bun run typecheck` clean; 17 touched test files: 337 pass, 0 fail. The full `bun run test` gives **25499 pass · 24 skip · 4 fail**. All 4 fails are caused by this branch:

1. **HIGH — the gate is red.**
   - `packages/config/test/readme-config-table.test.ts` (×2): `providers.*.sensorsWarning` has no row in `docs/guide/configuration.md`. Fix: `bun run docs:config`.
   - `packages/tui/test/notice-wording.test.ts:101`: the headline `privacy: …` (`packages/tui/src/state.ts:815`) starts with a lowercase letter.
   - `packages/agent/test/tool-names-parity.test.ts:21`: `sensor_read`/`sensor_status` are in `BUILTIN_TOOL_NAMES`, but no export follows the `*_TOOL_NAME` convention (`packages/tools/src/sensors.ts:41-42` exports `SENSOR_*_TOOL`).
2. **MEDIUM — the `sensorsWarning` override is ignored when the main model is a provider used by its own name** (`model: "<provider>"`, the S3-A shape). Location: `packages/config/src/sensors-privacy.ts:412-419`.
   - Cause: that shape has no `mainEntry`, so the rule falls through to the host fallback.
   - Real `loadConfig` probe (`.tentacle/tmp/mobile-sensors-tools/rev/by-name.ts`): `home` (local, `sensorsWarning: true`) → `undefined`, so the notice the user asked for is never shown. `anthropic` (`sensorsWarning: false`) → `"anthropic"`. The same provider reached through its alias `s` → `undefined`, which is correct.
   - T9's «by its own name» case passes the provider name as `entry`, which production never does. That case is therefore vacuous.
3. **MEDIUM — HRV anchors on the first beat** (`packages/core/src/sensors/fold.ts:277-287`). The filter compares each beat with the previous ACCEPTED beat. So one premature beat at the window start (600 ms, then 60 beats around 1000 ms) makes every later beat an «artefact», and the answer is «Not enough beats». The clean series, and the same ectopic beat in mid-series, both give RMSSD 19 ms (probe `rev/hrv.ts`). A real step change > 20 % locks out the rest of the window the same way.
4. **MEDIUM — the only production wiring is untested.** Mutation: drop `sensors` from `reloadedHost`'s `createServeAgent` call (`packages/cli/src/serve.ts:1014`). All of `packages/cli/test` still passes (3874 pass, 0 fail). T6 calls `createServeAgent` directly, so `serve` could lose the tools silently.

**Mutations.** I re-ran two: the default-off merge removed → T6 red (it holds); the `serve` call-site drop → survives (finding 4). Both were reverted, and `git status` is clean.

**Attacks that found nothing.**
- Pod/worker/oneshot: `createServeAgent` has one call site (`serve.ts:1005`).
- Child: deny by name at `subagent.ts:570`. The `readOnlyType` probe only classifies, it exposes nothing.
- Revoke mid-turn: the `hiddenCallRefusal` offered-check runs before the gate.
- Notice: emitted only for projected (enabled + offered) tools; it is a `display` kind, wired on both ends, and nothing is persisted.
- Phone-time sign: `offsetMs` = daemon − phone, so `now − offset` is correct.
- Privacy scan of the diff (no IPs, user names, hosts or key paths): clean.

**Mobile e2e: not run.** The phone diff is one `pushNotice` case, and no flow can reach it yet: no phone sends `sensor/push` before S5.

**Executor.** The diff is clean and small, and the plan was followed closely. But the last commit is titled «script gate failures», and the full gate is still red.

### Round 2

*— claude-opus-5-5, 2026-12-07* (same reviewer context as round 1; fix commit `7737bb17`, `git diff HEAD~1`)

**Verdict: PASS.** **Gate:** `bun run lint` clean; `bun run typecheck` clean; `bun run test` gives **25508 pass · 24 skip · 0 fail**, the same skip count as round 1, with no worker crash.

| R1 finding | Fix | Verified |
|---|---|---|
| 1 HIGH, gate red | config docs row; `Privacy:` capitalised (TUI and phone); `SENSOR_*_TOOL_NAME` exports | the 4 fails are gone (full suite above) |
| 2 MEDIUM, by-name override | `sensorsNoticeFor` falls back to `TentacleConfig.namedProvider`; `providerOf` matches by name | Re-ran the real `loadConfig` probe `rev/by-name.ts`: `home`+`true` → `home`, `anthropic`+`false` → `undefined`, alias → `undefined`. Mutation (drop `?? namedProvider`): T9 by-name test red. |
| 3 MEDIUM, HRV first-beat anchor | a pending beat re-anchors when two beats agree on a new level; a lone first beat is the artefact | `rev/hrv.ts`: ectopic first beat → RMSSD 19 ms, 60 beats. Mutation (drop the first-beat pop): «premature FIRST beat» red. |
| 4 MEDIUM, `serve` call site untested | new `packages/cli/test/sensors-serve-wiring.test.ts` (real `startDaemon` + `session/tools`) | Mutation (drop `sensors` at `serve.ts:1014`): the new test is red. |

All three mutations were reverted; `git status` is clean.

**Regressions tried:**
- `providerOf` checks aliases first, so an alias that matches a provider name still resolves to the alias's provider.
- The new test binds the daemon on `port: 0` and never rebinds it (§9 holds).
- Bigeminy (600/1400 alternating): 50 % artefacts and 20 beats kept, which is honest.

**LOW (not blocking).** A re-anchor puts the level jump itself into the successive differences. In `rev/hrv2.ts`, a flat 800 ms series that steps to 1000 ms reports RMSSD 32 ms where the true value is 0. The size is one jump over N beats, and the answer already says «indicative».


### Round post-sync (2026-12-07)

**Verdict: PASS**

Scope: only the conflict resolutions of merge `1b10ecd9` (`git show --remerge-diff`).

- `packages/config/src/providers.ts`: both hunks (`LoweredProvider`, `lowerProviders`) keep both sides verbatim. That is `sensorsWarning` (this branch, conditional spread) and `limits: limitsOf(provider)` (model-providers-s2). Nothing was dropped and no line was rewritten.
- `packages/protocol/schema/protocol.json` (generated): the merge's delta against main (`cf681aab`) is byte-identical to this branch's delta against the merge-base (`75806b38`), 19 added lines. So main's additions (e.g. `ModelSelection`) are kept, and so is this branch's.
- No test file conflicted, so neither side lost a test or an assertion.
- `bun test packages/config/test packages/protocol/test`: 1373 pass, 0 fail (124 files). That includes `json-schema.test.ts` (no drift).

— claude-opus-5-5, 2026-12-07
