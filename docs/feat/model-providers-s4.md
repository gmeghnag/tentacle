# feat/model-providers-s4 — The Profile tab of the Model | Profile picker (TUI + phone)

> **Status:** implementation (APPROVED: the owner delegated the details; no choice below weakens an AGENTS §7 trust rule)
> **Type:** feat · **Branch:** `feat/model-providers-s4`
> **Size:** L · **Blast:** load-bearing (new protocol methods, the live agent swap, session tool/skill switches, provider keys) · **Suited:** strong model executes; mandatory fresh-context Opus review that attacks the swap, the key rule and the pod refusal
> **Changelog:** `changelog.d/model-providers-s4.added.md`

## Context

*— claude-opus-5-5, 2026-12-07*

Slice S4 of `docs/feat/model-providers.md` («Slice S4 — `/profile` picker», D12, OD13).
S1, S2 and S3 are merged; S2 built the ONE picker with the Profile half left out
(S2-OD1: control hidden, Tab reserved, `tui/src/panels/model.ts:57-59`). S5
(per-session parameters) comes after this slice.

Owner decisions that bind this slice (brief `extras/model-providers.txt`; later
answers win):

- **P9** `/profile` opens a picker of the config's profiles (current marked);
  choosing one switches THIS session from the next turn (model, tools, skills,
  sub-agents…); `/profile <name>` switches directly; one grey line
  `○ profile local · model qwen3:8b`. Phone parity.
- **P10** profile list = variant B of `.tentacle/mockups/model-pickers/`: a profile
  whose settings need a restart says so IN THE ROW, before choosing. Model and
  profile are per session; new sessions start from the config.
- **P10b** one picker with a «Model | Profile» control on both: TUI = one panel,
  Tab switches, `/model` opens it on Model, `/profile` on Profile; phone = one
  sheet with the segmented control on top.
- **P10c** phone list style = variant 3 «Albero» of `model-pickers-2`; state never
  by colour alone (✓, words); a switch is refused mid-turn and offline (no
  queueing), UI empty-action standard.
- **P12-Q4** the Profile tab opens no detail (parameters are S5, Model tab only).

Mockup frames this slice must match (read from the inline HTML, 2026-12-07):

```
╭─ Model ─ Profile ──────────…        (active tab in reverse + bold; model-pickers-2/terminale)
  ✓ default       model sonnet          current
❯   local         model qwen            restart to apply: mcpServers, hooks
    cheap         model haiku
○ profile local · model qwen
○ Warning · restart to apply: mcpServers, hooks
  ⎿ profile local sets them; they belong to the process, not the session.
    The rest (model, tools, skills, prompt) applies from the next message.
○ Warning · profiles can't be switched in a container session
  ⎿ The pod's model and settings are chosen on this laptop at start: tentacle run --profile <name>.
○ Warning · /profile needs the new config format
  ⎿ tentacle config migrate
```

Phone (`profile-b`, `profRow`): `K.row` title = profile name, subtitle
`model <m> · restart to apply: …`, ✓ on the active one; sheet title «Profile»,
subtitle «for this session»; the segmented control is ToolsSheet's own
(`apps/mobile/src/screens/ToolsSheet.tsx:136-153`, styles `:266`).

**Repro** (2026-12-07, `.tentacle/tmp/model-providers-s4/repro.ts`, run from that
folder with `bun repro.ts`):

```ts
import { Method } from "../../worktrees/model-providers-s4/packages/protocol/src/index.ts";
import { BUILT_IN_NAMES } from "../../worktrees/model-providers-s4/packages/tui/src/commands/registry.ts";
const methods = Object.values(Method) as string[];
console.log("session/profiles:", methods.includes("session/profiles"));
console.log("session/set_profile:", methods.includes("session/set_profile"));
console.log("/profile command:", BUILT_IN_NAMES.has("profile"));
```

```
session/profiles: false
session/set_profile: false
/profile command: false
```

(The executor re-runs it with its own relative path to the worktree's packages.)

## Implementation

*— claude-opus-5-5, 2026-12-07*

**APPROVED.**

### Load-bearing assumption

**A profile switch can be applied as ONE synchronous step on the daemon — idle
check, agent rebuild on the session's own broker/jobs/approvals, swap — through
the rebuild path `session/update_settings` already uses, provided every async
part (resolving the profile's config from the start-time copy) is done BEFORE
that step.**

- `SessionHost.updateSettings` is synchronous from `hosted.assertIdle()` to
  `hosted.swapAgent(...)` (`daemon/src/session-host.ts:2309-2386`): it builds with
  `this.opts.createAgent(cwd, { …, reuse })`, refuses a factory that did not reuse
  the broker/jobs/agentJobs/shells/workflows (`:2340-2372`), swaps, and replaces
  the session's `ModelSwitch` with the new agent's (`:2379-2384`).
- `AgentFactory` returns its build synchronously (`session-host.ts:319-322`, not a
  Promise). `swapAgent` is synchronous (`daemon/src/hosted-session.ts:4340-4366`).
  `assertIdle` throws `TurnInProgress`/`CompactInProgress` (`hosted-session.ts:4562-4568`).
- The connection dispatches without a lock (`daemon/src/connection.ts:517-535`).
- The factories close over ONE `config` (`cli/src/worker.ts:244-257`,
  `cli/src/serve.ts:999-1013`), so the per-session config must reach them through
  the `AgentContext` (`session-host.ts:153-248`), as an opaque key looked up
  synchronously in a cache the async prepare filled.

### Preconditions

- **Profiles are applied by one pure function**: `applyProfile(file, name)`
  (`config/src/profile.ts:68-140`); `loadConfig` applies it before anything reads
  the model part (`config/src/load.ts:1070-1076`). A profile cannot hold
  `providers` (`config/src/schema.ts:1024-1037`, OD4), so every profile sees the
  same providers and keys; only which alias is the main model, and the other
  settings, differ.
- **Keys were all loaded at start where `/model` works.** `loadConfig` memoises
  each key command per load (`load.ts:1029-1039`, runner injectable via
  `options.runCommand`, `:1028`); under `otherProviderKeys` every alias's command
  runs (unused ones tolerated, `:1233-1235`) and every provider's
  (`providerKeys`, `:1243-1252`). `otherProviderKeys` is set for the TUI modes and
  the host daemon only (`cli/src/main.ts:1447-1455`). `${VAR}` keys are read from
  the environment by `interpolateProviderKeys` (`config/src/providers.ts:369-396`).
- **The file is read once, in `loadConfig`** (`readAndValidateConfigFile`,
  `load.ts:1062-1065`); `TentacleConfig` keeps no copy of it today
  (`load.ts:221-445`). The worker gets the config structured-cloned
  (`cli/src/local-runtime.ts:2014-2018`), so the start copy must be plain data.
- **No whole-config serialisation** to a pod: `rg "JSON.stringify\(config\b|structuredClone\(config"`
  over `packages/*/src` → 0 hits (2026-12-07); the `...config` spreads
  (`cli/src/serve.ts:314,1728`, `hop-targets.ts:522`, `carried-settings.ts:312`)
  are in-memory copies. A new in-memory field on `TentacleConfig` does not travel.
- **Pod never switches.** `RemoteSession.models/setModel` throw locally unless
  `daemonWakes` (`client/src/remote-session.ts:1605-1628`, text `:120`);
  `podSessionHost` passes no `models` (`cli/src/serve.ts:1674`, the only `models:`
  is `:1017`). The phone talks only to `serve` (`apps/mobile/src/connection.ts:78`).
- **Session tool/skill switches survive a rebuild**: `swapAgent` re-applies
  `this.caps` to the new agent (`hosted-session.ts:4350`); caps are the session's
  record, logged and emitted by `setCapability` (`:4490-4532`); a created session
  seeds them from the built agent (`:1488-1493`). So, untouched, a profile's
  `tools.enabled` / `skills.builtin` would be masked by the old switches (S4-OD4).
- **A reused sub-agent runtime takes the new cap**: `agentJobs.setCap(config.subagentMaxParallel)`
  on every build (`cli/src/wiring.ts:1037-1040`).
- **`swapAgent` requires a `settingsReport`** and emits `session_settings`
  (`hosted-session.ts:4343,4361`); the worker/serve factories return none (only
  the pod factory does, `cli/src/serve.ts:1593,1652`), which is why their
  `updateSettings` answers `applied: false` (`session-host.ts:2365-2367`).
- **S2 seams**: TUI picker panel `tui/src/panels/model.ts` (Tab consumed as a no-op,
  `:57-59`), pure rows `tui/src/model-picker.ts` (title `:101-105`), effects
  `keys/effects.ts:126-128`, executed `keys/execute.ts:260-265`; `/model` command
  `commands/model.ts`, registry `commands/registry.ts:61`. Phone: `ModelSheet.tsx`
  (title `:108-109`), controller `openModels/filterModels/chooseModel`
  (`session-screen-controller.ts:632-636`, `:2535`), Commands row «Model»
  (`session-commands.ts:8,154-156`), e2e `apps/mobile/e2e/flows/55-model-picker.yaml`.
- **Protocol**: `Method.Models`/`SetModel` (`protocol/src/methods.ts:209-211`,
  registry `:478-479`). New methods are free (AGENTS §7 forward-compat): an older
  daemon answers `MethodNotFound`.

### Design

#### Orchestrator decisions

The owner delegated the details. Each line is the recommended option.

- **S4-OD1 `name: null` = the base file (no profile), shown as `default`.** The
  parent D12 said "null = the profile the run started with"; that leaves the base
  file unreachable from a run started with `--profile work`, and the chosen mockup
  lists a `default` row. Label rule (pure): `default`, or `no profile` when the
  config defines a profile literally named `default`. `/profile default` means
  that profile if it exists, else the base.
- **S4-OD2 Prepare = `loadConfig` over the start-time copy, not a second
  resolver.** `loadConfig` gains `startCopy` (below): it skips the file read, the
  scaffold and the home probe, and its runner answers ONLY from the start's
  successful key answers (an unknown command is a rejection, never a spawn). So
  "the copy read at start" and "no key command runs" are both by construction.
- **S4-OD3 An explicit allowlist of SESSION settings, typed exhaustively.**
  Session = `model`, `autoTitle`, `titleModel`, `subagents`, `tools.enabled`,
  `loadSkills`, `skills`, `systemPromptFile`, `loadAgentsMd`,
  `systemPromptEnvironment`, `maxIterations`, `contextAwareness`, `contextReset`,
  `contextPrune` (D12's list). EVERYTHING ELSE is process-level (hooks, mcpServers,
  packages, `tools.writableDirs` and the other `tools.*`, relay, push, voice, apps,
  previews, desktop, mount, engine, network, rm, detach, tui, beta, sessions,
  harnesses, imageDetail, …). A `satisfies Record<keyof ProfileConfig, …>` table
  (and one for `tools`) makes a new schema key a compile error until classified.
  The prepared config = the start `TentacleConfig` with ONLY the session fields
  taken from the profile's load; every other field is the start's, by reference.
- **S4-OD4 The profile's tool and skill switches replace the session's; MCP and
  browser switches stay.** Choosing a profile is choosing its tools (P9); keeping
  the old switches would make `tools.enabled` dead. On a profile swap the
  session's caps become `{ …this.caps, disabledTools, disabledSkills }` from the
  new build, logged and emitted exactly as `setCapability` does (existing entry
  and update kind; nothing new on disk). Every tool still asks through the one
  broker; approvals already given in this session are kept (D12).
- **S4-OD5 `restart` = the process-level keys whose effective value DIFFERS**
  between the run's start profile and the row's profile (deep-equal on
  `applyProfile` output, dotted names, e.g. `tools.writableDirs`). The start row
  shows none. Shown in the row (variant B) and in the warning after the switch.
- **S4-OD6 Not saved with the session, like `/model`.** A resumed or reloaded
  session runs the start profile; its tool/skill switches are the session's
  logged caps, as today. (S5 adds per-session persistence for parameters only.)
- **S4-OD7 Two-phase list, as S2-OD2.** `session/profiles {wait?}`: a profile whose
  model is a provider name (`local: { model: "home" }`) shows the server's id from
  the discovery snapshot (P6, never the word `home`), `asking…` until known.
- **S4-OD8 Phone entry: the existing «Model» row only.** The sheet gains the
  segmented control on top; no new Commands row (owner minimalism, P10b "one
  sheet"). The control remembers nothing across openings: it opens on Model.
- **S4-OD9 Rows = mockup B only**: name, `model <alias|id>`, `restart to apply: …`,
  `current` + ✓. No "what it changes" column (P10's variant B supersedes P9's line).
- **S4-OD10 TUI: one panel, two tabs.** The `model` panel gains `tab:
  "model" | "profile"`, each tab with its own state (cursor; the Model filter).
  Tab toggles. On the Profile tab letters are consumed as no-ops (never the
  composer's); no filter (a short list).
- **S4-OD11 Choosing the active profile is a no-op** (closes, nothing sent);
  `set_profile` to the active one answers without a rebuild.
- **S4-OD12 Other attached clients** learn the tool/skill change through the
  existing `capabilities` update; the profile/model label is not broadcast (same
  known debt as `/model`, S2 Notes).

#### D1 — Protocol (`protocol/src/session.ts`, `methods.ts`)

```ts
ProfilesParams    = { sessionId?: string; wait?: boolean }       // no id: the host's list (pre-open)
ProfilesResult    = {
  start: string | null;            // the profile the run started with (null = base)
  active: string | null;           // this session's
  migrate?: true;                  // old-shape file: switching refused, say `tentacle config migrate`
  profiles: {                      // .max(64); the base row first
    name: string | null;           // 1..64
    label: string;                 // `default` / `no profile` / the name
    model?: string;                // alias, or the server id (P6); absent while unknown
    modelState?: "asking" | "unreachable";   // why `model` is absent
    restart: string[];             // .max(32), each 1..64
  }[];
}
SetProfileParams  = { sessionId: string; name: string(1..64) | null }
SetProfileResult  = { active: string | null; model: string; contextWindow: number; restart: string[] }
```

Two new methods, strip schemas, all bounded: additive ⇒ **no `protocol.d/` note**;
`bun run protocol:bump` at merge refreshes `protocol.json`. No new update kind.

#### D2 — Config (`config/src`)

- New pure `profile-session.ts`: the S4-OD3 classification tables,
  `sessionOverlay(start, loaded): TentacleConfig`, `restartKeys(file, startName,
  name): string[]` (S4-OD5), `profileLabel(name, file)` (S4-OD1), `profileRows(file,
  start)`.
- `load.ts`: under the SAME condition as `providerKeys` (`:1246-1250`: new shape,
  `otherProviderKeys`, not a pod, not a relay) the result carries in-memory
  `profileSource = { file: <parsed, validated, pre-interpolation>, variables:
  <the start values of the provider `${VAR}`s only>, keyAnswers: <command → output,
  successful ones only>, launchCwd }`. Plain data (structured-clone safe). New
  option `startCopy: profileSource`: use its `file` instead of reading, its
  `variables` over `env` for interpolation, a runner over `keyAnswers` only,
  `scaffold: false`, no `probeHome`; `TENTACLE_MODEL`/`TENTACLE_PROFILE` are
  dropped from that env (the chosen profile decides). `resolveModel` stays (a
  provider-name model is asked, ≤ 2 s, with only its own key).

#### D3 — Daemon (`session-host.ts`, `hosted-session.ts`, `connection.ts`)

- `AgentContext.profile?: { readonly name: string | null }` — absent = the start
  config. Opaque to the daemon.
- `SessionHostOptions.profiles?: { list(wait): Promise<ProfilesListing>;
  prepare(name: string | null): Promise<void> }` and `models?: (profile?) =>
  ModelsCatalogue` (the start row follows the session's profile). Only the worker
  and `serve` pass `profiles`; a pod host passes none → `switchingUnavailable()`.
- `profiles(hosted?, wait)` async: listing + `active` from a per-session
  `WeakMap<HostedSession, {name}>` (absent = start).
- `setProfile(hosted, name)` async in two halves: `await profiles.prepare(name)`
  (any throw → `InvalidParams` with its message, nothing changed); then ONE
  synchronous stretch: `assertIdle()` → the shared rebuild → swap → caps rebuild
  (S4-OD4) → `switches.set` → map set/delete. The rebuild body of
  `updateSettings` (`:2316-2372`) is EXTRACTED into one private method both call
  (never copied); `updateSettings` now passes the session's `profile` too, so a
  settings sync cannot silently revert the profile.
- `swapAgent`: `settingsReport` becomes optional — absent keeps the session's and
  emits no `session_settings`; new option `caps: "keep" | "fromBuild"`.
- `connection.ts`: `Method.Profiles`, `Method.SetProfile`, no lock.

#### D4 — Client (`client/src`)

- `remote-client.ts`: `profiles(sessionId?, {wait})`, `setProfile(sessionId,
  name)`; `MethodNotFound` → "this computer's tentacle predates profiles — update it".
- `remote-session.ts`: `profiles()`/`setProfile()` under the SAME `daemonWakes`
  gate as `models()` (`:1605-1628`): a pod session throws locally with
  `profiles can't be switched in a container session` and sends nothing;
  `setProfile` opens first (`ensureOpen`), like `setModel`.

#### D5 — CLI (`cli/src`)

- New `profile-switch.ts`: `createProfileSwitch(startConfig, deps)` →
  `{ list(wait), prepare(name), configFor(profile?) }`: `prepare` = `loadConfig({
  startCopy, profile: name ?? undefined, otherProviderKeys: true, resolveModel })`
  then `sessionOverlay(start, loaded)`, cached per name (single-flight); `null`
  with a start profile prepares the base; the start itself is `startConfig` by
  reference. Old shape → `list` answers `migrate`, `prepare` throws the migrate line.
- `worker.ts`, `serve.ts`: pass `profiles`, build with
  `configFor(ctx.profile)`, `models: (p) => modelCatalogue(configFor(p))`.

#### D6 — TUI

- New pure `tui/src/profile-picker.ts`: rows exactly as frame PB, cursor, Enter →
  pick / no-op on current, busy refusal (reuse `modelPickerBusy`), the notices
  (switched, restart warning, pod, migrate, no profiles: base row + grey
  `no profiles in config.jsonc — tentacle config docs`), and the tab title
  model `{ tabs: ["Model", "Profile"], active }`.
- `PanelView` gains optional `tabs`; `ListPanel` draws them (active reverse+bold,
  per frame). `panels/model.ts`: `tab` state, Tab toggles, dispatch per tab.
- Effects `setPickerTab`, `setProfile`; `execute.ts` host call mirrors `setModel`
  (label + window from the result; the switched notice; the restart warning).
- New `commands/profile.ts`: no argument → open the panel on Profile; `<name>` →
  direct (unknown → error listing names); pod → notice; old shape → notice.
  `/model` opens on Model. Registry line.

#### D7 — Phone

- New pure `apps/mobile/src/profile-picker.ts`: rows (title, subtitle
  `model … · restart to apply: …`, ✓ in use), refusal reasons (turn / offline /
  ended, as the model sheet), migrate and empty states (dimmed + inline label).
- `ModelSheet.tsx`: ToolsSheet's segmented control on top; the Profile segment
  renders the rows; title/subtitle follow the segment («Profile», «for this
  session»). Controller `openProfiles()`, `chooseProfile(name)`; `SessionHandle`
  += optional `profiles`/`setProfile` (absent → no Profile segment). After a
  landed switch the header label follows the result.

### Files

Dependency order.

1. `packages/protocol/src/session.ts`, `methods.ts` (D1).
2. `packages/config/src/profile-session.ts` (new), `load.ts`, `index.ts` (D2).
3. `packages/daemon/src/session-host.ts`, `hosted-session.ts`, `connection.ts` (D3).
4. `packages/client/src/remote-client.ts`, `remote-session.ts`, `index.ts` (D4).
5. `packages/cli/src/profile-switch.ts` (new), `worker.ts`, `serve.ts` (D5).
6. `packages/tui/src/profile-picker.ts` (new), `tree-panel.ts` (`tabs`),
   `components/ListPanel.tsx`, `panels/model.ts`, `panels/types.ts`,
   `keys/effects.ts`, `keys/execute.ts` + its host, `commands/profile.ts` (new),
   `commands/model.ts`, `commands/registry.ts` (D6).
7. `apps/mobile/src/profile-picker.ts` (new), `screens/ModelSheet.tsx`,
   `session-screen-controller.ts`, `session-controller.ts`;
   `apps/mobile/e2e/flows/55-model-picker.yaml` + its fixture (D7).
8. `docs/guide/configuration.md` (profiles: what a live switch applies, what needs a
   restart); `changelog.d/model-providers-s4.added.md`.

### Failure modes

| What goes wrong | What happens |
| --- | --- |
| `/profile` or a tap during a turn/compaction | Client refuses first (TUI notice, phone dimmed); a race → `TurnInProgress` at the sync step, old profile kept |
| A turn starts while prepare awaits | `assertIdle` in the sync step refuses; nothing swapped |
| Prepare fails (key of the profile's alias failed at start, unknown alias, server down for a provider-name model) | `InvalidParams` naming the cause; old agent, switch, caps untouched |
| Profile's alias key command never ran / failed at start | runner rejects (never spawns) → refused: "restart to use it" |
| Config file edited mid-session (by an agent or the user) | Ignored: prepare reads the start copy |
| `${VAR}` changed in the environment mid-session | Ignored: start values only |
| Profile sets hooks / MCP / writable dirs / relay… | Not applied; named in the row and the warning (`restart to apply: …`) |
| Factory did not reuse broker/jobs | Same refusal as `updateSettings` (`InternalError`), old agent kept |
| Settings sync after a profile switch | Rebuilds on the session's profile (ctx carries it) |
| Two `set_profile` at once | Both prepare; each sync step checks idle; last swap wins; no lock (§7) |
| Pod session (`run`/`attach`) | Refused locally, nothing sent; a pod host has no `profiles` anyway |
| Old-shape config | List says migrate; `set_profile` refused with the migrate line |
| No profiles defined | Base row only + the grey docs line; nothing to choose |
| A profile named `default` | Base row labelled `no profile` |
| New client, older daemon | `MethodNotFound` → "update it"; Profile tab shows that line |
| Older client, new daemon | Never calls the methods; unchanged |
| Phone offline / session ended | Rows dimmed with the reason; nothing sent (no queue) |
| Daemon restart / resume | Start profile (not saved, like `/model`); caps as logged |

### Tests

Red first for every new behaviour (§9); each names its mutation.

- `config/test/profile-session.test.ts` (pure): overlay takes only session fields and
  keeps every other field by reference (`hooks`, `mcpServers`, `packages`,
  `writableDirs`, relay/push/voice) — mutation: overlay `hooks` → red; restart
  diff (sets-but-equal → none; nested `tools.writableDirs` vs `tools.enabled`);
  start row none; label `default`/`no profile`.
- `config/test/load-start-copy.test.ts`: the file changed on disk after start →
  prepared profile is the start one (mutation: read the file → red); a runner spy
  sees ZERO spawns during prepare (mutation: real runner → red); an alias whose
  command failed at start → refused, named; `TENTACLE_MODEL` does not beat the
  profile's model; a pod/relay load carries no `profileSource`.
- `daemon/test/session-host-profile.test.ts`: swap reuses the SAME broker, jobs,
  agentJobs, grants (identity); turn running → refused, agent unchanged; turn
  started during a deferred prepare → refused at the sync step; prepare throws →
  nothing changed; caps: tools/skills from the build, MCP + browser kept,
  `capabilities` emitted and logged once; `models()` start row follows the
  profile; `updateSettings` after a switch keeps it (mutation: drop `profile` from
  its ctx → red); a new session starts on the start profile; no `profiles` option
  → unavailable; set to the active one → no rebuild.
- `client/test`: pod session `profiles`/`setProfile` throw and send ZERO frames
  (spy peer; mutation: remove the gate → red); `MethodNotFound` → update line.
- `protocol/test`: shapes, bounds, strip.
- `cli/test/profile-switch.test.ts` (worker host, injected provider): after
  `set_profile local` the NEXT request carries the profile's model id; a profile
  with `hooks` keeps the start hooks and reports `hooks` in `restart`.
- `tui/test/profile-picker.test.ts` (pure rows = frame PB; tabs; Tab both ways
  keeps each tab's state; `/profile <name>`, unknown, `default`; busy, pod,
  migrate notices) + one ink frame in the `app.test.tsx` pattern: `/profile` opens
  on Profile, Tab → Model, Enter switches, letters never reach the composer.
- `apps/mobile/test/profile-picker.test.ts` (pure) + controller cases (refusals).
- Phone e2e: extend `55-model-picker.yaml`: Profile segment → tap a profile →
  sheet closes, header label changes. **Simulator rule:** start only when
  `pgrep -fl 'maestro|xcodebuild|e2e'` is empty.

### Notes / debt

- Profile not persisted (S4-OD6); a later task may persist it with S5's entry.
- Other clients do not see the profile/model label change (S4-OD12, as `/model`).
- A provider-name profile model asks its server at prepare (≤ 2 s); with the
  server down the switch is refused, not deferred.
- Trust check (§7): set_profile picks among profiles the owner wrote in the
  daemon's start-time config; it runs no key command, applies no hook, MCP server
  or writable folder, and a pod can neither list nor switch. No owner question.

## Execution

*— deepseek (slices 1–5, partial, stopped by the watchdog) + claude-opus-5-5 (review of that tree, fixes, slices 6–8), 2026-12-07*

**Load-bearing check.** Re-checked after the fact, not before: DeepSeek started
the edits and a watchdog stopped it, so the "before" state is the base commit
`5ec1c2de`. On the finished tree, `SessionHost.setProfile` awaits only
`prepare` + `list`, then runs `assertIdle → buildAgent → reuse check → swap →
switches → map` with no `await` in between (`daemon/src/session-host.ts`,
`setProfile`). The test `a turn started while prepare awaits is refused at the
sync step` holds this. The repro's three `false` lines come from the Context
(base commit). I did not run them again on `main`.

**As built (dependency order).**
1. Protocol: `session/profiles`, `session/set_profile` (strip schemas, bounded)
   (`protocol/src/session.ts`, `methods.ts`). `protocol.json` is regenerated
   (`bun run schema:export`). The `json-schema.test.ts` fixtures and null-sites
   are extended. New `protocol/test/profiles.test.ts` covers shapes, bounds and
   strip. Additive: no `protocol.d/` note.
2. Config: `profile-session.ts` (the S4-OD3 tables use `satisfies`;
   `sessionOverlay`, `restartKeys`, `profileLabel`, `profileRows`), plus
   `load.ts` `profileSource` / `startCopy`.
3. Daemon: `setProfile`/`profiles`, and the rebuild extracted into `buildAgent`/`discardIfForeign`/`retireBuilt` (shared with `updateSettings`, which now passes the session's profile); `swapAgent` optional `settingsReport` + `caps: "fromBuild"`.
4. Client: `profiles`/`setProfile` on `RemoteClient` (MethodNotFound → "update it") and `RemoteSession` (the `daemonWakes` gate, `ensureOpen`).
5. CLI: `profile-switch.ts`, wired into the worker and `serve`. The factories
   now honour `ctx.reuse`: broker, jobs, agentJobs, grants, workflows and shells.
6. TUI: `profile-picker.ts` (pure), `PanelView.tabs` + `ListPanel`, `panels/model.ts` two tabs, effects `setPickerTab`/`setProfile`, `commands/profile.ts`, `/model` opens with the Profile tab where the session has one, `local-runtime.ts` adapter.
7. Phone: `apps/mobile/src/profile-picker.ts` (pure). The Model sheet's state
   and view carry `tab`/`profiles`, and `ModelSheet.tsx` draws ToolsSheet's
   segmented control. The controller has `modelTab`/`chooseProfile`, and the
   e2e flow `55` is extended.
8. `docs/guide/configuration.md` § «Switching profile in a session»; `changelog.d/model-providers-s4.added.md`.

**Fixes to the partial tree (found in review, before the slices on top):**
- Shells: the worker/`serve` rebuild made a NEW `WorkloadShells`. With
  `workloadShell.tool` on, `serve` refused every switch as foreign. In the
  worker, the session's open shells were orphaned, because
  `workerSessionBuild` never gave the host its shells.
  - Fix: `workloadShell.reuse` (wiring), passed from `ctx.reuse` (worker,
    serve), and `workerSessionBuild` now returns `workloadShells`.
  - Regression test: `with workload_shell on, the switch keeps the session's
    shells`.
- `profile-switch.ts`: discovery was never passed, so a provider-name row stayed
  `asking` forever. The `asking`/`unreachable` mapping was inverted, and the
  wire bounds were not applied (64 rows / 32 keys). All three are fixed.
- `swapAgent`: the caps entry was logged in a second write. It is now one write.
- `setProfile`: a `select` throw after the build leaked the built agent. It now retires it.
- Tests:
  - `load-start-copy` "file edited after start" was vacuous: it edited the
    base `model`, which the profile overrides. It now edits the profile.
  - `cli/profile-switch` asserted an exact request count, which the title
    request races. It now asserts that the start model is never asked.

**Drift from Implementation.**
- No `client/index.ts` change: the types come from `@tentacle/protocol`.
- No `session-controller.ts` change: the phone's handle is `RemoteSession`
  structurally.
- Phone e2e: the harness config is old-shape (S2-OD4), so flow 55 checks the
  Profile segment and its migrate line, not a tap → switch. That is covered by
  the controller tests. A new-shape fixture is debt.
- TUI: `/profile <name>` on an old-shape config, and `/profile` with no
  argument, push the migrate notice. Opened from `/model`, the Profile tab shows
  the migrate line instead.
- Phone: `profileErrorText` gives profile wording, instead of reusing `modelErrorText`.

**Mutations (each red, then reverted):**

| Mutation | Red test |
| --- | --- |
| overlay takes `hooks` | `sessionOverlay … keeps process fields by REFERENCE` |
| `updateSettings` drops `profile` | `a new session starts on the start profile; update_settings keeps a chosen one` |
| pod gate removed (`remote-session.ts`) | `rejects locally and sends nothing` |
| real runner in a prepared load | `no key command runs during prepare` + `a key command that failed at start is refused` |
| prepared load reads the file | `a file edited after start never reaches the prepared profile` (after the fix above; it was green before) |
| wiring ignores `workloadShell.reuse` | the shells test |
| Profile-tab letters pass through | `on Profile: letters consumed …` |

**Evidence.** These narrow runs all passed:
- config, daemon, client, cli, the protocol package, and the TUI's picker,
  app, model and registry tests: `906 pass, 0 fail`;
- the swap/caps/log neighbours: `60 pass, 0 fail`.

`biome check` on every changed path is clean.

**Not verified here:**
- `apps/mobile` tests: this worktree has no `apps/mobile/node_modules`
  (`marked` and the workspace links are missing).
- The mobile typecheck and the e2e flow 55: no simulator run. Verify with
  `scripts/e2e-gate.sh <sim> --only 55-model-picker`.
- The whole-repo typecheck is left to the gate.

**Found, not fixed (outside the plan):** `local-runtime.ts`
`models: () => inner.models()` drops `{ wait }`. So in the TUI, the waited
second answer of `/model` is the cached one. This is an S2 bug; the new
`profiles` adapter passes its options through.

### Fix round 1

*— claude-opus-5-5, 2026-12-07*

**M1 — FIXED.** `WorkflowDriver.rebind` (`packages/agent/src/workflow-driver.ts:687`)
refreshes the PER-BUILD deps of a live driver (`deps` is no longer `readonly`).
`wiring.ts` hoists `workflowContext`/`workflowRunner` out of the creation branch
(`packages/cli/src/wiring.ts:1388`), REBINDS a reused driver before returning it
and — the adjacent hole the same root cause hid — registers `workflow` on the
rebuilt `tools` registry (`:1398`): before, a `/profile` switch dropped the tool
from the agent. A rebuild whose profile turns sub-agents OFF has no runner of its
own; it binds a refusing one (`:1518`) instead of the previous build's, and a
`run` (command) step still works. `commands` is intentionally NOT rebound: it
closes over process-level things only (hooks, the project's cwd, the reused
shell registry), none of which a profile changes.

**Red before green.** `packages/cli/test/workflow-wiring.test.ts` (new describe,
2 tests): two real builds, the second reusing the first's driver (a
`createProfileSwitch` overlay, fake providers). On the unfixed wiring the step
asked `fast-id` and never `cheap-id` (`Expected: > 0, Received: 0`) and
`offers(second)` was false.

**Mutations (each red, then reverted):**

| Mutation | Red |
| --- | --- |
| drop the reuse `rebind` | `cheap-id` 0 requests |
| rebind `context` only (no `runnerFor`) | `cheap-id` 0 requests |
| drop `tools.register` on reuse | `offers(second)` false |
| drop the sub-agents-off guard | `offers(second)` false |
| guard without its refusing `runnerFor` | step `ok` (the old runner ran it) |

**Evidence.** `workflow-wiring` 15/15; with `session-host-profile`,
`profile-switch`, `workflow-driver`, `workflow-save`, `wiring`,
`update-settings`, `workflow-hosted`: 212 pass, 0 fail. `biome check` on the
three changed files: clean.

**Not verified here.** Whole-repo typecheck and full suite: the gate's. A foreign
build (a factory that ignores `reuse`, which the host already treats as a
factory bug) would leave the driver rebound to the discarded build; wiring
cannot produce one.

### Sync with main 2026-12-07

*— claude-sonnet-5-5, 2026-12-07*

`git merge main` (`eb734095`: `browser-tools-need-extension`,
`mobile-sensors-tools`).

**Conflicts.**
- `daemon/src/hosted-session.ts` (`swapAgent`): kept the profile's caps
  (`fromBuild`, logged, optional `session_settings`) and main's
  `browserRegistered` recompute. One `capabilities` update is sent when the caps
  changed OR the browser group flipped, with availability from
  `browserAvailable` (main's D3), not the bare port.
- `daemon/src/session-host.ts`, `tui/src/app-types.ts`: kept both type imports.
- `protocol/schema/protocol.json`: main's, then `bun run protocol:bump`
  (no notes; version stays 36).

**Gate fixes** (failures from this branch's `/profile` against repo guards):
- notice headlines now start with a capital: `Profile <name> · model <m>` and
  `Restart to apply: …`. This drifts from the lowercase mockup in Context
  (`notice-wording.test.ts`). Picker rows are unchanged.
- `/profile`, `profiles`, `setProfile` added to the two exact-list guards.
- `tentacle/SKILL.md` regenerated (`bun run skills:gen`); it then exceeded
  12 000 chars, so some hand-written sentences were shortened.

**Gate.** `bun run check` green: typecheck, lint (3339 files), 25699 pass,
24 skip, 0 fail. The merged `swapAgent` has no new test for a profile switch
that also flips the browser group, and was not re-reviewed.

## Review

*— claude-opus-5-5, 2026-12-07* (fresh context; same model as the planner, different from the executor)

**Verdict: REQUEST-CHANGES** (one MEDIUM).

**M1 — after a switch, workflow steps still run on the START profile's runner.**
`buildAgent` now takes a reused `workflowDriver` (`packages/cli/src/wiring.ts:1179`),
so a rebuild skips the block that creates the driver (`:1385`). The kept driver's
`runnerFor` and `context` were set up by the FIRST build (`:1387-1408`). They use that
build's `runnerDeps` (`:1255-1276`: `model`, `tools`, `maxIterations`, hooks, …)
and its `config.models`. The swap's reuse check (`session-host.ts` `discardIfForeign`)
requires the driver to be reused. Scenario: the worker starts on `work` (model A),
then `/profile local` (model B) succeeds, then the agent runs a workflow. Each step's
sub-agent calls model A with the old tool registry. It also ignores a later `/model`,
because the retired agent's switch is the one in the closure. This is new in this diff:
the worker/serve factories ignored `reuse` before, so no worker rebuild was ever
swapped. No test covers it. Fix direction: let the driver take its runner deps and
context through a setter or getter that the swap refreshes. Otherwise refuse
`set_profile` while a workflow is registered or running, and say so.

**Gate:** `bun run typecheck` clean. `bun run lint` clean (3326 files). The 11 touched
test files pass: 99 pass, 0 fail. Full `bun run test` was not re-run (not asked).
Phone e2e on this branch: `55-model-picker PASS · GATE PASS — 1 passed, 0 failed`.
It was not run on main (that would mean a second iOS build), so e2e red is not shown.

**Mutations (each reverted; `git status` clean):**
- In `updateSettings`, drop `profile` from the build ctx → `session-host-profile.test.ts`
  fails ("update_settings keeps a chosen one").
- Remove the pod gate in `RemoteSession.setProfile` → `client/test/profiles.test.ts`
  fails ("rejects locally and sends nothing").

**Attacks tried:**
1. Pod refusal: holds. The client gate is on `daemonWakes`, and `podSessionHost` passes
   no `profiles`.
2. `profileSource` (key answers) reaching a pod: it is only read by `profile-switch.ts`,
   and the `...config` spreads stay in memory. Holds.
3. One sync stretch: from `assertIdle` to `swapAgent` there is no await. `list(false)`
   is awaited before the stretch starts. Holds.
4. A settings sync reverting the profile: pinned (mutation above).
5. Workflow driver reuse: **M1**.
6. Privacy grep of the diff (IPs, user/host names, key paths): nothing found.

**Executor:** followed the plan's seams, extracted the rebuild instead of copying it,
and logged drift. The miss is a cross-module closure that the plan's precondition
list did not name.

### Round 2

*— claude-opus-5-5, 2026-12-07*

**Verdict: PASS** (M1 fixed; one LOW, not blocking).

- **M1 fixed.** `WorkflowDriver.rebind` (`packages/agent/src/workflow-driver.ts:686`)
  swaps `context` and `runnerFor`. `buildAgent` calls it on a reused driver
  (`packages/cli/src/wiring.ts:1396`). When the rebuild turns sub-agents off it rebinds
  to a runner that refuses loudly (`:1513-1530`). `commands` is left alone, which is
  correct: it closes over hooks, the cwd and the shell registry, all process-level
  (S4-OD3).
- **Mutations (each reverted; `git status` clean):** without the `rebind` on the reuse
  branch, "the next step runs on the new model" fails. Without the sub-agents-off
  rebind, "refuses an agent step, never the old runner" fails.
- **Gate:** typecheck clean. Lint clean (3326 files). `workflow-wiring`,
  `session-host-profile` and `profile-switch` tests: 30 pass, 0 fail.
- **LOW L1:** the rebind runs inside the factory, before the daemon decides to swap.
  A rebuild that is then discarded (`setProfile` when `selectCurrent` throws or there
  is no switch; `updateSettings` with no `settingsReport`) leaves the driver bound to
  the discarded build. The worker/serve `updateSettings` path is effectively
  pod-only (`carried`, `local-runtime.ts:1196`), and the `setProfile` throw is an
  edge case, so this is not blocking. Fix direction later: rebind from `swapAgent`, or
  restore the old deps in `retireBuilt`.

### Round post-sync (2026-12-07)

**Verdict: PASS**

Checked the merge `090b8d45` with `git show --remerge-diff`, looking only at the conflict resolutions:

- `daemon/src/hosted-session.ts` `swapAgent`: both sides are kept. From the branch: the `fromBuild` caps, `capsChanged`, `log.capabilities` and the now-optional `session_settings`. From main: the `browserRegistered` recompute and its `browserFlipped` emit. The two emits become one `capabilities` update when either condition holds. It is computed from `this.caps` (already assigned) and from main's `browserAvailable`, which replaces the branch's `browserPort !== undefined`, as main intended (D3). The settings-sync caller (`session-host.ts:2397`) still always passes `settingsReport`, so main's emit-every-time behaviour holds there.
- `session-host.ts` and `tui/app-types.ts`: the imports are the union of both sides.
- The gate fixes are additions or string-case edits only: the two capitalised notice headlines appear in both the source and the tests, the exact-list guards gained `/profile`, `profiles` and `setProfile`, and SKILL.md was shortened. No test or assertion from either side was dropped.

`bun test packages/daemon/test packages/tui/test/{app-profile,app-commands}.test.tsx packages/tui/test/profile-picker.test.ts packages/cli/test/subagent-panel-controller.test.ts packages/config packages/protocol`: 3842 pass, 1 skip, 0 fail.

*— claude-opus-5-5, 2026-12-07*
