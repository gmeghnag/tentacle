# fix/model-switch-in-pod — `/model` and `/profile` work in a container session

> **Status:** implementation (APPROVED)
> **Branch:** `fix/model-switch-in-pod`
> **Size:** M · **Blast:** load-bearing (AGENTS §7 "model stays on the laptop" + "pod is not trusted"; the `model/stream` serving gate) · **Suited:** strong model executes + mandatory fresh-context Review (Opus)
> **Changelog:** `changelog.d/model-switch-in-pod.changed.md`

## Context

*— claude-opus-5-5, 2026-12-15*

In every container/pod session (`run` / `attach`, docker / podman / k8s) `/model`
and `/profile` are refused. The refusal is a planner decision (model-switch.md
D7, 2026-11-27) the owner never approved. **Owner decision 2026-12-15** («Si»,
unowned-decisions audit #1): in a pod session `/model` and profile switching must
work exactly like on a PC. The §7 rule that stays: the model key and endpoint
never leave the laptop, the pod reaches the model only through `model/stream`
(`ProxyModelProvider`), and a pod-originated request never selects a laptop
model by itself.

Where the refusal lives today:
- client, local, nothing sent: `packages/client/src/remote-session.ts:122-123`
  (the two strings), used at `:1629-1631`, `:1640-1642` (`models`/`setModel`)
  and `:1660-1662`, `:1671-1673` (`profiles`/`setProfile`), gated on
  `daemonWakes` (false for a pod client, `:492`, `:504`).
- daemon: `switchingUnavailable` (`packages/daemon/src/session-host.ts:796-797`),
  thrown when the host has no catalogue / the session has no switch
  (`:2351`, `:2393`, `:2480`, `:2504`, `:2524`, `:2542`). A pod daemon's host
  has no `models` option (`podSessionHost`, `packages/cli/src/serve.ts:1727-1760`)
  and its tunnelled agent gets no switch (`buildAgent` over a `modelOverride`,
  `packages/cli/src/wiring.ts:1019-1026`, `:1221`).

**Repro** (2026-12-15, this branch = `main` 957e1ca99): the refusal is pinned
by existing tests, which pass today:

```
$ bun test packages/client/test/set-model.test.ts packages/client/test/profiles.test.ts
 13 pass
 0 fail
```

`set-model.test.ts:76-86` ("a daemon the client does not trust (a pod) —
rejects locally and sends nothing"): `session.setModel("haiku")` and
`session.models()` reject with «model switching is not available in a
container session»; `profiles.test.ts:80` the same for «profiles can't be
switched in a container session». These two tests are inverted by this task.

Out of scope (separate audit items, untouched): **D3 / audit #7** (the switch is
not persisted across `--resume`); **D6 / OD14 / audit #10** (`run --model
<alias>` refused). See Notes/debt.

## Implementation

*— claude-opus-5-5, 2026-12-15*

### Load-bearing assumption

**The laptop alone decides which provider answers a pod's main-model call, at
one function: `RemoteClient.servingModel`** (`packages/client/src/remote-client.ts:5670-5709`),
used by `onModelStream` (`:5557`), `onModelStreamChunked` (`:5724`) and
count-tokens (`:5534`). Today it returns the fixed `this.modelProvider`
(`:1208`, set once in the constructor `:1302-1304`) for an unnamed call, and a
named call only if this laptop published the name (`namedModels.resolve`,
`:5682`; built from `publishedModelNames`, `packages/cli/src/engine-runtime.ts:144-164`,
`packages/config/src/models.ts:558-561`). So putting a per-session laptop
selection behind that one function switches what the pod gets without the pod
ever naming a model. Verified by reading; the journey test proves it.

Second fact it leans on: `model/stream` carries **no session id** today
(`ModelStreamParamsSchema`, `packages/protocol/src/model.ts:161-169`; the pod
sends `{request, purpose?, model?}`, `packages/daemon/src/connection.ts:459-471`),
and a pod daemon hosts several sessions on the same model link (the most
recently attached model-serving connection, `serve.ts:1720-1726`;
`AgentContext.modelLink`, `session-host.ts:161-167`). A per-session switch
therefore needs the session id on the frame (Design, D2).

### Preconditions

- Pod tunnel shape: the pod agent's main model is `tunnelFor()` →
  `ready().requestModelStream(request, purpose, name)` (`serve.ts:1657-1690`);
  named tunnels serve sub-agent entries the laptop published (`:1675-1685`).
- Laptop wiring: `run` and `attach` build the pod client with
  `...laptopModels(config)` (`engine-runtime.ts:902`, `:1377`) →
  `createLocalRuntime` → `new RemoteClient(channel, permissions, modelProvider, {…namedModels, titleModelProvider})`
  (`local-runtime.ts:1391-1421`). The reconnect path reuses the same client
  (`channelFactory`), so a laptop-held selection survives a redial.
- The PC switch already exists and is reusable as-is: `createModelSwitch(config, base, providers, facts)`
  (`packages/cli/src/model-provider.ts:230-300`) — a delegating provider whose
  `select` throws BEFORE the target moves (missing key, unknown entry). The
  catalogue is `modelCatalogue(config)` (names, ids, windows — never a URL or
  key, model-switch.md Design); discovery groups come from `modelDiscoveryFor(config)`
  + the pure `modelGroups` the daemon uses (`session-host.ts:2353-2371`).
- The pod's context window is ALREADY a laptop-carried setting: `contextWindow`
  is a `CARRIED` key (`packages/cli/src/carried-settings.ts:45`), applied by the
  pod at open/`session/update_settings` (`applyCarried`, `:317`); the pod
  rebuilds the session's agent at idle with `SessionHost.updateSettings`
  (`session-host.ts:2435-2470`: `assertIdle` → build → `swapAgent`, one
  synchronous stretch, conversation kept). The client side is
  `RemoteClient.updateSettings(sessionId)` (`remote-client.ts:2520-2535`), which
  today always sends `this.carried.settings`.
- Profiles on the laptop: `createProfileSwitch(startConfig)` (`packages/cli/src/profile-switch.ts:52-120`)
  folds a profile's session fields (`sessionOverlay`, `packages/config/src/profile-session.ts:92-162`,
  `SESSION_CONFIG_KEYS`) from the start-time copy; reusable on the laptop.
- §7 single broker / one session path: nothing here adds a prompt or a second
  send path — `RemoteSession.setModel`/`setProfile` stay the only entry points,
  called by the TUI's `/model`/`/profile` (and the phone, which reaches the same
  `RemoteSession` methods through the runtime).

### Design

**Principle.** For a pod session the switch is decided and applied ON THE
LAPTOP: the laptop holds, per pod session, a `LiveModelSwitch` over its OWN
catalogue; `servingModel` answers that session's main-model calls from it. The
pod learns only the new context window (for context sizing), through the
existing carried-settings path. The pod can name a session id, never a model.

#### Orchestrator decisions

1. **D1 — laptop-side, per-session selection (recommended; chosen).** A new
   client option `podModels?: PodModelSwitches` (cli-implemented, injected only
   by `run`/`attach`, i.e. only next to a `modelProvider`):
   `catalogue(sessionId?)`, `prepare(sessionId, pick) → {model, contextWindow}`
   (validates and builds the target; throws, changing nothing, on an unknown
   name or a missing key), `commit(sessionId, pick)`, `provider(sessionId) → ModelProvider | undefined`.
   Implemented with ONE `createModelSwitch(config, base, createModelProviders(config), facts)`
   per session id, created lazily on the first `prepare`. Rejected
   alternatives: (a) one selection per laptop link — a pod hosts several
   sessions on one link, so a switch in one would silently move the others
   (not "like a PC", where it is per session); (b) the pod holds the switch and
   calls named tunnels — that is the pod selecting a laptop model, refused by
   the owner's brief and §7.
2. **D2 — `model/stream`, `model/streamChunked`, `model/countTokens` params gain
   `sessionId?: SessionId`**, stamped by the pod daemon from the session that
   owns the call (`HostedSession.modelLink()` returns a link that adds
   `sessionId: hosted.id`; `session-host.ts:2595` and the other `modelLink:`
   sites `:918`, `:953`, `:988`, `:2222`). The laptop uses it ONLY to look up a
   selection the laptop itself committed; an unknown/absent id → the start
   model (today's behaviour). A pod that lies about the id can at most route a
   turn of one of its sessions to a model the USER picked for another session
   of the same pod, on the same laptop client — never to an entry nobody
   picked. Not a §7 weakening: today the pod already chooses, per call, among
   the laptop's published names (`servingModel` `:5679-5693`); this set is
   strictly smaller-or-equal in trust (user-picked). Because a laptop now
   RELIES on the id for correctness (an older pod that omits it would silently
   get the start model after a switch), write **`protocol.d/model-switch-in-pod.md`**
   (meaning change → bump at merge, a mixed pair fails at `initialize`). Do not
   edit `PROTOCOL_VERSION`.
3. **D3 — the pod learns the window through `session/update_settings`**, not a
   new method: the laptop sends its carried settings with `contextWindow`
   replaced by the pick's window (`RemoteClient.updateSettings(sessionId, settings?)`
   gains the optional override). The pod's `assertIdle` gives the PC's D2
   («a turn is running — switch the model after it ends») atomically. The
   laptop tracks the per-session settings it sent, so its own sync is not
   reported as a drift (`ownSettingsIds`, `remote-client.ts:2526`, and the
   drift notice in `cli/src/settings-view.ts:234`).
4. **D4 — order: pod first, then laptop commit.** `RemoteSession.setModel` for
   a pod: `ensureOpen` → `podModels.prepare` (local validation, nothing sent on
   failure) → `updateSettings(id, {...carried, contextWindow})` → on
   `applied: true`, `podModels.commit` → return `SetModelResult`
   `{active, model, contextWindow}` built on the laptop. A pod refusal (turn
   running, disconnect) leaves the laptop selection unchanged. `models()` for
   a pod is answered LOCALLY from `podModels.catalogue(id)` (same
   `ModelsResult` shape, `active` from the session's switch), nothing sent.
5. **D5 — profiles: same path.** `profiles()` answered locally from a laptop
   `createProfileSwitch(config)`; `setProfile(name)`: `prepare(name)` on the
   laptop → the folded config `P` → `updateSettings(id, carriedSettings(P))`
   → on success commit the session's laptop switch to `P`'s main model
   (`configuredModelProvider(P, P.model)` + `createModelSwitch(P, …)`, i.e. the
   session's switch is REPLACED by one over `P`). The profile's key/endpoint
   stay on the laptop. Fields of a profile that cannot reach a pod session are
   NOT refused: they keep the run's start value and the `/profile` notice
   lists them («kept from the run's start in a container session: …»).
   Which fields, see Owner questions Q1 (non-blocking: this default applies
   unless the owner says otherwise).
6. **D6 — remove the user-facing refusals.** `MODEL_SWITCH_UNTRUSTED` and
   `PROFILES_UNTRUSTED` (`remote-session.ts:122-123`) and their four guards go;
   a pod client WITHOUT `podModels` (none today: every pod client serves the
   model) answers with the generic «switching isn't available on this runtime»
   the TUI already has (model-switch.md Design, TUI). The daemon's
   `switchingUnavailable` (`session-host.ts:796`) is no longer on any user
   path: the laptop never sends `session/models`/`set_model`/`profiles`/`set_profile`
   to a pod. It is **kept** as the pod daemon's answer to a raw caller — a pod
   has no laptop catalogue and must never select by itself (§7); its comment
   is reworded from "D7" to that reason. (The orchestrator's brief listed it
   under "remove"; removing it would need a pod-side catalogue, which is the
   thing §7 forbids. Flagged for Review.)
7. **D7 — sub-agents and titles, PC parity.** A sub-agent on the MAIN model
   follows the switch (same session id on its calls — model-switch.md D8). A
   named entry is unaffected. Titles keep the laptop's start title provider
   (`titleModelProvider`, fixed per client) — listed in Q1 for profiles.

#### Owner questions

- **Q1 (non-blocking, default chosen).** These profile fields are in
  `SESSION_CONFIG_KEYS` (`profile-session.ts:92-142`) but cannot reach a pod
  session today, because the pod reads its own or the laptop fixes them at the
  run's start: `disabledTools`/`toolsEnabled` (seeded once at open,
  `baseDisabledTools`), `skills`/`builtinSkillsEnabled`/`skillDiagnostics` (the
  pod scans its own skills; only `skillsEnabled` is carried), `agentsMdContent`/`agentsPath`
  (the pod reads its own AGENTS.md; only `agentsMdEnabled` is carried),
  `systemPrompt`/`promptIdentity`/`systemPromptEnvironment`, `browser` (the
  laptop's browser link), `images`/`maxImageBytes`/`imageTokens` (the laptop's
  `localImages`, fixed at start), `titleModel`/`titleAlias` (the laptop's title
  provider, fixed per client). **Default:** apply the model + every carried key,
  and name the rest in the notice — no refusal. Alternative: carry some of them
  (a follow-up task each). Owner to confirm or pick.

### Files

1. `packages/protocol/src/model.ts` — `sessionId?` on `ModelStreamParams`,
   the chunked params and count-tokens params; `bun run schema:export`.
   `protocol.d/model-switch-in-pod.md` (D2).
2. `packages/daemon/src/session-host.ts` (+ `connection.ts:459-490` signatures) —
   the session-stamped model link (D2); reword the `:795` comment (D6).
3. `packages/client/src/remote-client.ts` — `podModels` option;
   `servingModel(method, purpose, name, sessionId)` consults
   `podModels.provider(sessionId)` for an UNNAMED, non-title call;
   `updateSettings(sessionId, settings?)` + per-session expected settings.
4. `packages/client/src/remote-session.ts` — drop `:122-123` and the four
   guards; pod branch of `models`/`setModel`/`profiles`/`setProfile` (D4/D5).
5. `packages/cli/src/engine-runtime.ts` (`laptopModels`, `:127-175`) — build
   `podModels` (per-session `createModelSwitch` + a laptop `createProfileSwitch`
   + `modelDiscoveryFor(config)`); `local-runtime.ts:1391-1421` passes it.
6. `packages/tui` — only if the `/profile` notice needs the "kept from start"
   line (pure module, not the component).
7. `docs/feat/model-switch.md` D7 (`:153-156`) + Scope line `:24-25`: mark
   «**Superseded by the owner 2026-12-15** (audit #1) → docs/fix/model-switch-in-pod.md».
8. `changelog.d/model-switch-in-pod.changed.md`: «- **`/model` and `/profile`
   work in container sessions.** In `run`/`attach` (docker, podman, k8s) the
   switch is applied on your machine; the model key never enters the container.»

### Failure modes

- **Turn running in the pod** → pod's `assertIdle` refuses `update_settings`;
  laptop never commits; TUI shows the existing TurnInProgress notice.
- **Disconnect mid-switch** (`once` call, result unknown) → laptop does not
  commit; the pod may hold the new window with the old model. Converges: the
  laptop's expected settings ≠ the session report → the existing drift notice
  offers `/settings sync`; the user re-runs `/model` (idempotent by value).
- **Missing key / unknown entry** → `prepare` throws locally, nothing sent.
- **New laptop client** (re-attach in a new process, detached-run hand-over)
  → no selection: start model (PC D3 parity, audit #7); the pod's window may
  still be the switched one → the drift notice surfaces it. No silent drift.
- **Forged frames from the pod**: `model/stream` naming an unpublished entry
  → refused as today; a `session/set_model`/`set_profile` sent by the pod TO
  the laptop → `MethodNotFound` (the client handles no such method); a forged
  `sessionId` → only a user-committed selection or the start model.
- **Version skew** → the D2 bump: `VersionMismatch` at `initialize` (and
  run/attach replace the pod binary on skew, `serve.ts` identity comment).
- **Window shrink** → PC D9 notice (`switchedNotice`) unchanged.
- **Sub-agent mid-flight on the main model** → follows from its next call (D7).

### Tests

Red first on `main` for each (the two existing "pod refuses" tests are the
pinned old behaviour; invert them).

- `packages/client/test/set-model.test.ts` / `profiles.test.ts`: the pod block
  becomes "a pod session switches on the laptop": `models()` sends nothing to
  the pod; `setModel("b")` sends exactly `[Open, UpdateSettings]` with
  `contextWindow` = entry b's; a pod refusal (TurnInProgress) leaves `provider(id)`
  on the start model; unknown name / missing key → rejects, nothing sent.
- `packages/client/test/named-models.test.ts` (pattern: `createChannelPair` +
  spy providers): with a committed selection for session S, an unnamed
  `model/stream{sessionId:S}` runs b; `{sessionId:T}` and no id run main; a
  title call runs the title provider; a pod `session/set_model` request to the
  client → `MethodNotFound`, spies untouched.
- **Journey (cli, `packages/cli/test/model-switch-pod-journey.test.ts`)**: the
  REAL `podSessionHost(config, …, {modelProxy:true})` behind a channel pair,
  the real client built from `laptopModels(config, spyFactory)` with two
  entries; user: prompt → main spy; `/model b` (via `RemoteSession.setModel`)
  → next prompt's `model/stream` hits spy b only, and the pod's settings
  report says b's window; a second pod session keeps main; a pod-forged switch
  (the pod connection sends `session/set_model` to the laptop, and a
  `model/stream` naming entry b unpublished) is refused and spy b's call count
  does not move. Cross-cutting rules crossed: §7 model-on-laptop, pod not
  trusted, single broker (no prompt added).
- **Mutation** (record in Execution): (1) `servingModel` ignores `podModels` →
  journey red; (2) the laptop takes the selection from a frame field the pod
  sends (e.g. honours an unpublished `model`) → forged-request test red;
  (3) commit before the pod's answer → the TurnInProgress test red.

## Execution

*— claude-opus-5-5, 2026-12-15*

**Load-bearing assumption, verified before any edit.** The plan stands on
`RemoteClient.servingModel` (`remote-client.ts:5670` at HEAD) being the SINGLE
gate for what a pod's tunnelled call reaches: an unnamed, non-title call returns
`this.modelProvider` unconditionally, so a committed pick has exactly one place
to be served from. Verified by reading the three call sites
(`onModelStream`, `onModelStreamChunked`, `onModelCountTokens`) — every model
call the daemon makes passes through it; a named call is already gated on
`namedModels` (the `models-map-pod` gate), which the fix leaves untouched.
**Repro on `main`** (`.tentacle/tmp/model-switch-in-pod/`, 13 assertions): a pod
session's `/model` was refused (`daemonWakes` false → `switching isn't available
on this runtime`) and no `session/set_model` reached the pod; recorded red
before the first slice.

**As-built, per slice (dependency order).**

1. **protocol** — `sessionId?: ModelSessionIdSchema` added to
   `ModelStreamParams`, `ModelStreamChunkedParams`, `ModelCountTokensParams`
   (`packages/protocol/src/model.ts`; the schema is local to `model.ts` because
   `session.ts` already imports it, so no cycle). `SetProfileResultSchema`
   gained an optional `kept` (max 32). `packages/protocol/schema/protocol.json`
   regenerated by `bun run schema:export`. Additive, so no `PROTOCOL_VERSION`
   edit — `protocol.d/model-switch-in-pod.md` says why (folded by the
   orchestrator at merge).
2. **daemon (the pod end)** — `connection.ts`'s three model request methods take
   a trailing `sessionId?: string` and put it in params; `hosted-session.ts`'s
   `modelLink()` returns a wrapper that STAMPS `this.id`, so the pod-supplied
   history can neither omit nor forge the session (D2: a pod-side value is UX,
   the laptop's stamp is the truth); `session-host.ts`'s `switchingUnavailable`
   comment reworded (the refusal is kept as the pod's answer to a raw caller,
   D6); `index.ts` exports `startTargetOf`.
3. **client** — `remote-session.ts`: `SWITCHING_UNAVAILABLE` =
   `"switching isn't available on this runtime"`, and `models` / `setModel` /
   `profiles` / `setProfile` gained the `podModels` branch — `setModel`:
   `ensureOpen` → `prepare` → `client.updateSettings(id, target.settings)` →
   `applied ? commit : throw`; `setProfile` likewise with
   `prepareProfile`/`commitProfile`. `remote-client.ts`:
   `PodSwitchTarget`/`PodProfileTarget`/`PodModelSwitches` (the laptop-side
   contract), `RemoteClientOptions.podModels`, `sentSettings` +
   `settingsSentTo`, `updateSettings(id, override?)` (the override carries the
   pick's window without changing what this client "carries"), and
   `servingModel`'s 4th param `sessionId` with
   `return this.podModels?.provider(sessionId) ?? this.modelProvider;` on the
   unnamed non-title path.
4. **cli** — new `packages/cli/src/pod-model-switch.ts`:
   `createPodModelSwitches({config, modelProvider, providers, discovery?,
   profiles?, create?})` implements the interface over per-session
   `createModelSwitch` candidates (pending-then-commit), `carriedSettings` for
   the settings, `createProfileSwitch` for profile folding, and
   `modelCatalogue` + `modelGroups` + `startTargetOf` for the catalogue; the
   `kept` list is Q1's non-reachable keys, compared start-of-run vs profile.
   `engine-runtime.ts`'s `laptopModels` returns `podModels`; `local-runtime.ts`
   threads `LocalRuntimeDeps.podModels` into `RemoteClient` and its settings
   notifier now uses `(sessionId) => client.settingsSentTo(sessionId) ?? mine`
   (`carried-settings.ts`'s `createSettingsNotifier` accepts a function or a
   value) — that is D3: this client's own pick is not reported back as drift.
5. **tui** — `profile-picker.ts`'s `profileSwitchedNotice` appends «kept from
   the run's start in a container session: …» from `next.kept`.

**Tests.** Rewritten/new and green: `packages/client/test/set-model.test.ts`
(13), `profiles.test.ts` (7), `named-models.test.ts` (30), and the journey
`packages/cli/test/model-switch-pod-journey.test.ts` (1) — a REAL
`podSessionHost` behind `Connection(tap(podSide), host, undefined,
{servesModel:true})` with the client from `laptopModels`; it asserts the switch,
a second session staying on main, an unpublished name refused, a forged
`session/set_model` → `MethodNotFound`, and
`settingsNotices(settingsSentTo) === []` (no self-drift).
`bun test packages/client/test/set-model.test.ts packages/client/test/profiles.test.ts packages/client/test/named-models.test.ts packages/cli/test/model-switch-pod-journey.test.ts`
→ **51 pass, 0 fail**.

**Mutations (non-vacuity, each reverted).** (1) `servingModel` ignores
`podModels` (`return this.modelProvider;`) → journey RED
(`the switch serves the next turn from the chosen entry` fails, 1 fail);
reverted → green. (2) The laptop serves an unpublished name → `named-models`
RED. (3) `commit` before the pod answers → `set-model` RED (the TurnInProgress
case). Mutation 1 was re-run after the recovery below to prove the restored file
is still non-vacuous.

**Incident, recorded honestly.** `packages/client/src/remote-client.ts` was
overwritten mid-task by a stale throwaway backup and left truncated (2494 of
5958 lines). It was restored from the pristine HEAD copy
(`.tentacle/tmp/model-switch-in-pod/rc.head.ts`, 5958 lines) and slices 3's
edits re-applied from the original anchors; the four test files and mutation 1
were re-run afterwards (51 pass; mutation RED then green), so the recovered file
is the one the evidence above was gathered on. `git diff --stat` = +80/−6, no
other hunk.

**Drift from the Implementation.**

- (a) `setModel`/`setProfile` send `session/open` BEFORE a local `prepare`
  refusal (D4's `ensureOpen`-then-prepare order): the open is idempotent and the
  plan's own order, but it means an unknown name / missing key still costs an
  open on a fresh session. Deliberate, no behaviour lost.
- (b) The daemon's `switchingUnavailable` refusal is KEPT (D6): the pod still
  answers a raw `session/set_model` caller clearly; the laptop-side branch is
  what makes the user's `/model` work.
- (c) `kept` (D5) is carried as an ADDITIVE optional field on
  `SetProfileResultSchema` (max 32) rather than a new method — forward-compatible
  by §7 (a field is free), so no version bump.
- (d) **Live use not reachable by the agent**: the core journey on a real target
  (a real `run`/`attach` against docker/podman/k8s and a real `/model`) cannot
  be driven from here — the task therefore stays in `execution` for the owner's
  one recording, and the gate (`bun run check`, full suite) is run by the
  orchestrator at merge, not by this executor.

### Fix round 1

*— deepseek, 2026-12-15*

All three findings fixed; each regression test was RED on the pre-fix tree on its
own assertion, and each fix is non-vacuous (mutation below, reverted).

1. **HIGH — a sync/view/recreate keeps the pod switch.** The session's effective
   settings are now one value: `RemoteClient.settingsFor(sessionId)` =
   `sentSettings.get(id) ?? this.carried.settings` (`remote-client.ts:2634-2638`).
   `updateSettings(id)` with no override uses it (`:2568`), so `/settings sync`
   re-sends the pick's window; the recreate open spreads it instead of
   `...this.carried` (`:5083-5085`); `RemoteSession.settingsInForce()`
   (`remote-session.ts:2262-2273`) lets `/settings` show/sync compare against what
   the pod actually runs (`local-runtime.ts:1202`, `:1211`, `:1223`). `applySettings`
   is unchanged by design: it calls `updateSettings(this.id)`, whose default is
   now the per-session value — one source, not two. Reviewer repro re-run:
   `after /model 32768` / `after sync: window 32768 calls [ "main", "fast-id" ]`.
2. **MEDIUM — `sentSettings` rolled back unless the pod took it.** The previous
   entry is captured before the call, restored when the RPC rejects (a drop also
   converges: expected = start ≠ the pod's report ⇒ the drift notice fires) and
   when `applied: false`; a later call's own record is never clobbered
   (`remote-client.ts:2571-2586`, `:2607`, `:2613`).
3. **MEDIUM — `/profile`'s `kept` reaches the caller.** The committed
   `SetProfileResult` now carries it (`pod-model-switch.ts:233-242`), which is
   what `setProfile` returns (`remote-session.ts:1722`), so
   `profileSwitchedNotice` fires.

**Tests (red first).** `set-model.test.ts` — sync re-sends 200 not 1000; a
refused update and an `applied: false` one record nothing (`remote-client.ts`
state, `settingsSentTo` undefined). `session-settings.test.ts` — a recreate
carries `contextWindow: 32768` (the applied override). `settings-apply-runtime.test.ts`
— through the real runtime: `/settings` shows 32768 with no drift line after a
pod `setModel`, and `/settings sync` keeps it. `model-switch-pod-journey.test.ts`
— the REAL `createPodModelSwitches` profile path: `kept` names `titleAlias` and
the next turn is served by the profile's entry (the extra main-model call is the
title request, start provider per D7).

**Mutations (each reverted).** (a) `updateSettings` default back to
`this.carried.settings` → sync test fails (`+1000`); (b) `/settings` back to
`carried.mine` → runtime test fails (`1 differs from this terminal`); (c) recreate
back to `...this.carried` → recreate test fails (no `contextWindow`); (d) drop
both `rollback()` calls → both rollback tests fail (`{contextWindow: 200}` still
recorded); (e) committed profile result without `kept` → journey profile test
fails (received `undefined`).

**Gate (touched/covering files only).** 9 files: **208 pass, 0 fail**. `biome
check` on the 8 changed files: clean. Package-scoped `tsc` reports no error in
any changed file (its other output is the package-tsconfig baseline noise). Full
`bun run check` is the orchestrator's at merge.

### Fix round 2 (gate)

*— deepseek, 2026-12-15*

Gate failure, daemon only: `packages/daemon/test/registry.test.ts` T1/T3/T5 asserted
`modelLink() === connection` by object identity. That identity is exactly what the
Implementation changed: `modelLink()` now returns a WRAPPER that stamps
`sessionId` (D2), so it is never the `Connection`. No production drift — the three
tests changed, and they assert MORE than before: `linkTarget(link, wires)` probes
the link over the real RPC (`model/stream`), each client's peer records what it
answered, and the test names the client that answered — plus T3 now asserts the
stamp (`sessionId: "X"`) on the probed call.

**Mutations (each reverted).** (a) `modelLink()` back to the FIRST serving
attachment → T1/T3/T5 fail (`Expected "b", Received "a"`); (b) drop the `id`
stamp from the wrapper's `requestModelStream` → T3 fails (no `sessionId`).

**Verification.** `bun test test/registry.test.ts` → **27 pass, 0 fail**;
`biome check` on the file: clean; package `tsc` reports no error in it.

## Review

**Verdict: REQUEST-CHANGES.**

1. **HIGH — `/settings sync` reverts a pod switch; the laptop keeps serving the pick.**
   `RemoteSession.applySettings` → `updateSettings(id)` with no override sends
   the run's START carried settings (`remote-client.ts:2568`, `remote-session.ts:2258`).
   `/settings` also compares against the start copy (`local-runtime.ts:1202`), so it
   shows the pick's window as drift and points the user to the sync that breaks it.
   Repro (`.tentacle/tmp/model-switch-in-pod/review-sync.test.ts`): `setModel("fast")` → pod window 32768;
   `applySettings()` → pod window **8192**, next turn served by `fast-id`. A profile's
   carried fields revert the same way. The recreate path (`remote-client.ts:5061`, `...this.carried`)
   has the same mismatch. The Failure-modes plan expects "/settings sync" to converge; it does not.
2. **MEDIUM — `sentSettings` is recorded before the call and never rolled back** (`remote-client.ts:2575`).
   Disconnect after the pod applied (no commit): pod = pick window, sent = pick,
   report = pick → no drift notice, laptop serves the start model — a silent mismatch the plan says
   the notice surfaces. A TurnInProgress refusal gives a false drift notice instead. (Found by reading; not run.)
3. **MEDIUM — the `/profile` "kept" line never shows.** `prepareProfile` computes `kept`,
   but the committed result is built without it (`pod-model-switch.ts:233`), and `setProfile`
   returns that result (`remote-session.ts:1722`). So `profile-picker.ts:238` never fires in production.
   It is masked by the fake in `profiles.test.ts`. No test exercises the real `createPodModelSwitches` profile path.

**Gate (touched files only):** 4 files, 51 pass / 0 fail. `bun run lint` clean, `bun run typecheck` clean.
Full `bun run check` not run (left to the orchestrator at merge).
**Mutations:** (a) `servingModel` ignores `podModels` → journey + named-models fail (3);
(b) commit before `update_settings` → set-model fails (2). Both reverted, tree clean.
**Holds:** the pod names a session, never a model. An unpublished name is still refused, and a pod
`session/set_model` to the laptop gets `MethodNotFound`. No creds leave the laptop, no broker
was added, and the sub-agent link is stamped. No private details in the diff.
**Attacks with no finding:** forged `sessionId` (bounded to user picks, as D2 says), forged `set_model`,
title routing.
**Same model family as the planner** (Opus): fresh context only.

*— claude-opus-5-5, 2026-12-15*

### Round 2

**Verdict: APPROVE.** Commits `9856ba511` (the fixes) and `7c27c2fea` (the `registry.test.ts` probe).

- **F1 fixed.** `/settings` view and sync use `settingsInForce()` (`local-runtime.ts:1202,1211,1223`).
  `updateSettings` without an override sends what was last applied (`remote-client.ts:2568`), and
  the recreate sends the same (`:5085`). The round-1 repro is now green (pod window stays 32768 after the sync).
  Mutation: the sync sends the start copy → 2 tests fail (settings-apply-runtime, set-model).
  Mutation: the recreate spreads `this.carried` → 1 test fails (session-settings).
- **F2 fixed.** A refusal, an `applied:false` or an error rolls `sentSettings` back to the previous value
  (`remote-client.ts:2578-2617`). A lost call that did land now differs from the report, so the notice shows it.
  Mutation: no rollback → 2 set-model tests fail.
- **F3 fixed.** `kept` is in the committed result (`pod-model-switch.ts:238`). A journey test now
  covers `/profile` through the real module. Mutation: drop `kept` → the journey test fails.
- **Regression check.** `modelLink()` now returns a stamping wrapper. No production code compares it
  by identity (grep), and `registry.test.ts` now checks which client's wire answered instead.
- **Gate.** 7 touched files: 98 pass / 0 fail. Lint and typecheck are clean. Every mutation was
  reverted, and `git status` is clean.
- **LOW, not blocking.** The "another terminal synced" notice (`changedNotice`) and the never-live
  open (`remote-client.ts:4752`) still use the start copy. They are cosmetic or unreachable after a pod switch.

*— claude-opus-5-5, 2026-12-15*

## Notes/debt

- D3 / audit #7 (switch not persisted on resume) and D6 / OD14 / audit #10
  (`run --model <alias>` refused) are untouched; both remain separate items.
- A detached run's relay that serves the model starts each attach on the start
  model (no laptop persistence of the pick) — same as audit #7.
