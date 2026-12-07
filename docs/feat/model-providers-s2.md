# feat/model-providers-s2 — Ask servers for their models, and the model picker (TUI + phone)

> **Status:** implementation (APPROVED: the owner delegated the details; no choice below weakens an AGENTS §7 trust rule). Re-planned 2026-12-07 on `main` with S3b merged (former blocker P0 resolved).
> **Type:** feat · **Branch:** `feat/model-providers-s2`
> **Size:** L · **Blast:** load-bearing (protocol `session/models` + `session/set_model`, the main model switch, provider keys) · **Suited:** strong model executes; mandatory fresh-context Opus review that attacks the key and pod rules
> **Changelog:** `changelog.d/model-providers-s2.added.md` (user-visible; the parent doc's name `model-providers-picker` is replaced by the task slug, AGENTS §10)

## Context

*— claude-opus-5-5, 2026-12-07*

Slice S2 of `docs/feat/model-providers.md` («Slice S2 — ask servers for their
models, and the `/model` picker»). S1 (new config shape) and all of S3 are merged:
S3-B (local queue) and `feat/model-providers-s3b` (S3-A provider name as the main
model + `providers/src/list-models.ts`, S3-C, S3-D; merged `093caf18`, post-merge
review round 4 PASS, merged `427de905`). This branch has taken `main` (`5011ba8e`).
S2 extends `list-models.ts` (S3-A: "S2 extends this file. Do not write a second one").

Owner decisions that bind this slice (brief `extras/model-providers.txt`, later
answers win): P6 (a provider name shows the server id, never `home`), P7 (`input`
list; server facts win), P9 (`/model` with no argument opens a picker grouped by
provider; `/model <alias|id>` still switches), P10/P10b (TUI = variant A, today's
ListPanel; one picker with a «Model | Profile» control on both), P10c (phone = variant
3 «Albero» of `.tentacle/mockups/model-pickers-2/`; state never by colour: ✓ in use,
words `asking…`, `no key`, `not reachable`; switch refused mid-turn and offline, no
queueing, UI empty-action standard; `session/models` carries description and image
capability as optional fields; `feat/mobile-model-switch` is folded in here).
Owner 07/12: the daemon runs with a profile whose models live inside the profile —
the pickers show the **session's effective list** (the daemon's loaded config,
profile applied).

**Repro** (2026-12-07, re-run after S3b merged; `.tentacle/tmp/model-providers-s2/repro.ts`,
run from that folder with `bun repro.ts`):

```ts
import { ModelsResultSchema, SetModelParamsSchema } from "@tentacle/protocol";
const withGroups = {
  start: { model: "qwen3:8b", contextWindow: 32768 },
  entries: [{ name: "sonnet", model: "claude-sonnet-5-5", contextWindow: 200000 }],
  active: null,
  groups: [{ provider: "home", state: "ok", models: [{ id: "qwen3:8b" }] }],
};
console.log("groups kept:", "groups" in ModelsResultSchema.parse(withGroups));
const pick = SetModelParamsSchema.safeParse({ sessionId: "s1", name: { provider: "home", id: "qwen3:8b" } });
console.log("set_model {provider,id}:", pick.success ? "accepted" : pick.error.issues[0]?.message);
```

```
groups kept: false
set_model {provider,id}: Expected string, received object
```

No groups, no discovered pick, and `/model` alone prints a markdown list
(`tui/src/commands/model.ts:30-35`), not a picker. The phone has no model switch at
all (no `Method.Models` caller under `apps/mobile/src`; `rg "session/models|Method.Models"`
hits only `packages/client/src/remote-client.ts:841,1783-1795`).

## Implementation

*— claude-opus-5-5, 2026-12-07*

**APPROVED.**

### Load-bearing assumption

**A model switch stays ONE synchronous step on the daemon, and a discovered pick
can be checked against the daemon's own last answer inside that step — so a
client can never make the daemon call an id (or a server) the daemon did not list
itself.**

- `SessionHost.setModel` is synchronous from the idle check to the select
  (`daemon/src/session-host.ts:2156-2172`); `ModelSwitch.select` is synchronous and
  throws before moving (`session-host.ts:265-273`, `cli/src/model-provider.ts:199-217`).
- The connection calls it without an await or lock (`daemon/src/connection.ts:525-528`).
- Building a provider is synchronous (`ProviderFactory` returns a `ModelProvider`,
  `cli/src/model-provider.ts:27`; `forEntry` builds inside the call, `:96-120`), so a
  discovered target can be made inside `select` too.
- Discovery is async, so it is kept OUT of `setModel`: `models()` fills a cache,
  `setModel` only reads it (a `Map` lookup). The cache entry is written by the
  daemon's own `listModels` result, never by a client value.

### Preconditions

- **S3b is in this branch (former P0, now true).** `listModels({kind, baseURL,
  apiKey?, fetch?, signal?}) → ModelList = ok{ids, id?} | unreachable`
  (`providers/src/list-models.ts:16-31`, `:141-163`): 2 s, 1 MiB, 500 ids, 256 chars,
  control characters stripped (`:33-36`, `:86-93`), `redirect: "manual"` (`:55`),
  Ollama `/api/ps` loaded pick on a local server, key never sent there (`:118-139`,
  `:156-161`). `TentacleConfig.mainProvider`/`namedProvider`/`mainProviderModels`
  are set at `config/src/load.ts:1211-1216`. `LoweredProvider.hasKey` is
  **optional** (`config/src/providers.ts:96`; `:84` is the unrelated `AliasKey.hasKey`).
- **Catalogue comes from the loaded config, profile applied.** `loadConfig`
  applies the `--profile` before anything reads the model part
  (`config/src/load.ts:1019-1022`), then lowers both shapes into one form
  (`:1045`); the CLI passes the flag (`cli/src/main.ts:1441`). Worker and daemon build
  the catalogue from that config (`cli/src/worker.ts:218`, `cli/src/serve.ts:1005`,
  `cli/src/local-runtime.ts:1183`; `modelCatalogue`, `config/src/models.ts:261-273`).
  So the owner's daemon started with its profile lists that profile's models.
  Nothing in S2 re-reads the file.
- **Pod never asks, never lists.** `RemoteSession.models/setModel` throw locally
  unless `daemonWakes` (`client/src/remote-session.ts:1604-1627`); a pod daemon
  has no `models` option (`session-host.ts:484-488`). The phone's client is
  `daemonWakes: true` (`apps/mobile/src/connection.ts:78`) — it talks only to a
  `serve` daemon.
- **Keys stay per provider.** An entry's provider gets only its own key
  (`cli/src/model-provider.ts:96-120`); a keyless `command`/`interpolated` entry is
  never called (`entryLacksKey`, `model-provider.ts:42-48`). `${VAR}` values exist
  in memory per provider (`interpolateProviderKeys`, `config/src/providers.ts:363`,
  used at `load.ts:1017`). Alias-less providers' key commands do NOT run today:
  `resolveModelKeys` runs per alias only (`load.ts:866-970`), and
  `otherProviderKeys` only widens that to unused aliases (`load.ts:206-212`,
  `:1176-1185`; set for the TUI and the host daemon, `cli/src/main.ts:1447-1455`).
- **No whole-config serialisation.** `rg "JSON.stringify\(config\)"` over
  `packages/*/src` (non-test) → 0 hits; a pod gets only `publishedModels` names
  (`config/src/models.ts:347-384`). A new in-memory key map on the config does not
  travel.
- **Descriptions exist.** `ResolvedModel.description` (`config/src/models.ts:47`, set at `:101`).
- **Old peers.** An older daemon answers `MethodNotFound` → "update it"
  (`client/src/remote-client.ts:841-849`); payload schemas are strip, so an older
  client drops `groups` (AGENTS §7 forward-compat).
- **Panels are one file + one registry line.** `tui/src/panels/registry.ts:42`
  (`PanelKindName`), `:101` (`PANEL_KINDS`), the `OpenPanel` union in
  `panels/types.ts`, effects `keys/effects.ts:122` (`switchTo` is the model to copy),
  drawn by `components/ListPanel.tsx:12-38` from precomputed `row.text`;
  `sessions-panel.ts` is the pure view-model pattern to copy.
- **Phone commands sheet** rows and reasons: `apps/mobile/src/session-commands.ts:9-35`
  (`CommandId`, `WAITS_FOR_TURN`, `NOT_CONNECTED`, `SESSION_ENDED`), `:125`
  (`commandRows`); input built at `session-screen-controller.ts:1365` (`canCompact`
  from the handle: the "absent when the handle lacks it" rule); `SessionHandle` at
  `session-controller.ts:49`; the handle is a `RemoteSession`, whose
  `models`/`setModel` already exist (`client/src/remote-session.ts:1604-1627`).
- **Window probe** to share, not copy: `providers/src/openai-provider.ts:254-385`
  (`serverContextWindow` at `:263`: `/props` n_ctx, `/models` `max_model_len`/`meta.n_ctx`,
  Ollama `/api/ps`). The smaller window wins today (`core/src/context-budget.ts:115`).
- **The S3-A notice lacks its hint.** `providerChoseNotice` returns
  `○ home has N models · using <id>` (`cli/src/config-notices.ts:63`); its doc comment
  (`:49`) already promises `— /model to change`, which only becomes true with this picker.

### Design

#### Orchestrator decisions

The owner delegated the details. Each line is the recommended option.

- **S2-OD1 Segmented control: hidden until S4.** The picker is titled «Model» on
  both, with «this session only» on the right (mockup). Why: a Profile tab that
  does nothing is a dead control (empty-action standard), and S4 adds the control
  with its real content. Tab is **reserved**: the model panel consumes it as a no-op
  so it never reaches the composer; S4 binds it.
- **S2-OD2 Two-phase list.** `session/models` gains `wait?: boolean`. Without it the
  daemon answers at once from its cache (a provider with no fresh answer is
  `asking`) and starts discovery; with it, it awaits discovery (bounded). Clients
  call both: the picker opens instantly, then fills. An older daemon strips `wait`
  and answers today's shape.
- **S2-OD3 `set_model.name` becomes `string | null | { provider, id }`** (parent
  doc). An older daemon rejects the object with `InvalidParams` → the client says
  "update tentacle on that computer". A separate optional field was rejected: an
  older daemon would strip it and silently switch to the start model. Additive for
  old clients ⇒ **no `protocol.d/` note**; run `bun run protocol:bump` at merge
  for the schema file.
- **S2-OD4 Old-shape config: one group, no discovery.** Rows = start model +
  `models` entries, group name `models`, and one grey row `tentacle config migrate
  lists each server's models`. Old-shape entries carry no provider name, and
  naming a group by host would put part of a URL on the wire, which
  `session/models` promises never to do (`protocol/src/session.ts:2135-2143`).
- **S2-OD5 Location word, not host.** A group carries `local: boolean`
  (`isLocalURL`, `@tentacle/core`); screens say `local` / `cloud`. Never a host or URL.
- **S2-OD6 Window "server wins over a configured alias" (parent D8 flag on
  `contextBudget`) is deferred** to a follow-up (`feat/model-providers-server-window`,
  Notes). Today the smaller of configured and probed wins
  (`core/src/context-budget.ts:115`; the agent reads the probe at `agent/src/agent.ts:2410-2423`).
  A discovered pick takes the server's REPORTED window as its configured one (D3),
  so the rule already yields the server's value; only an alias whose configured
  window is smaller than the server's keeps the smaller — that is the case the
  flag changes, and it is not new behaviour. Keeps `agent/` and `core/` out of this slice.
- **S2-OD7 Collapse.** Unfiltered, a group shows its aliases plus at most 5
  discovered ids, then `+ N more · type to filter`; a filter shows all matches.
- **S2-OD8 Phone entry point: the Commands sheet row «Model» only.** The parent
  doc says "opens it from the hub"; it does not make the header label a button.
- **S2-OD9 `/model <id>`** resolves: alias → that; else exactly one group lists the
  id → `{provider,id}`; two groups → "`<id>` is on home and work — use /model to
  pick"; none → today's error. It asks with `wait: true` first.

#### D1 — Discovery (daemon side)

- `providers/src/list-models.ts` (from S3b) gains per-id **facts** parsed from the
  same `/models` body (`max_model_len`, `meta.n_ctx`) and, for a local
  OpenAI-type server only: llama.cpp `/props` (`n_ctx`, `modalities.vision`) and
  Ollama `/api/show` `capabilities` (`vision`) for at most 20 ids, 4 at a time,
  inside the same 2 s budget, key never sent to `/api/show` or `/props` unless the
  provider has a key (same host). An absent fact is `undefined` ("not known"),
  never `false`. **Before code:** record one real answer from each server
  (Ollama, llama.cpp) into test fixtures (parent Notes "Check in S2 before code").
- The parsers move to new `providers/src/server-facts.ts`
  (`windowFromModelsRow`, `propsFacts`, `psWindow`), and `openai-provider.ts:299-375`
  calls them: one parser, two users.
- New `cli/src/model-discovery.ts`: `createModelDiscovery({ providers, keys, fetch?,
  now? })` →
  - `snapshot()` (sync): per provider `{ state, ids, facts, keyVariable? }`;
  - `refresh()` (async): asks every provider at once, single-flight per provider,
    reuses an answer younger than 60 s, never rejects;
  - `has(provider, id)` (sync): `id` is in that provider's **last ok** answer.
  States: `ok`, `asking`, `no-key` (a keyed provider without its key: `${VAR}`
  missing/empty, command failed or did not run; a non-local provider with
  `apiKeySource: "none"` — "With no key, a cloud provider is not asked"),
  `unreachable`. Never an error text, URL or key. The key state is decided from
  `providerKeys` (below), never from `LoweredProvider.hasKey` alone: that field is
  optional, so `hasKey === false` means "no key" and `undefined` means "unknown —
  do not claim one" (a local provider is then asked without a key; a cloud one is
  `no-key`).
- Keys: `loadConfig` adds in-memory `providerKeys: Record<provider, string>` to
  `TentacleConfig` (new shape only): interpolated values, and — under
  `otherProviderKeys` only — the command output of every provider, **alias-less
  included** (same 10 s bound, shared-command dedupe, failure = no key). A pod or
  `-p` load fills nothing.

#### D2 — Protocol (`protocol/src/session.ts:2145-2183`)

```ts
ModelsParams  += { wait?: boolean }
ModelsResult  += { groups?: {
  provider: string; local: boolean;
  state: "ok" | "asking" | "no-key" | "unreachable";
  keyVariable?: string;            // the ${VAR} NAME only
  models: { alias?: string; id: string; description?: string;
            images?: boolean; contextWindow?: number }[];
}[]; activeTarget?: { provider: string; id: string } }
SetModelParams.name: string(1..64) | null | { provider: string(1..64); id: string(1..256) }
SetModelResult += { activeTarget?: { provider; id } }
```

`active` stays the alias (or null); for a discovered pick it is the **id** (an older
client then marks no row; nothing wrong is marked). All new fields optional.

#### D3 — Daemon (`session-host.ts`, `connection.ts`)

- `SessionHostOptions.discovery?: { snapshot; refresh; has; target(provider, id) }`
  next to `models` (`session-host.ts:488`). Only the worker and `serve` pass it.
- `models(hosted, wait)` becomes async: `wait` → `await discovery.refresh()`, else
  `void discovery.refresh()`; then builds `groups` = config aliases (with
  description/images/window from config) merged with discovered ids not already an
  alias's id, marked by `activeTarget`/`active`.
- `setModel(hosted, name)` stays **synchronous**: string/null as today; object →
  refuse with `InvalidParams` unless `discovery.has(provider, id)`; else
  `modelSwitch.select({ provider, id })`. A refusal leaves the selection.
- `ModelSwitch.select` accepts the object; `createModelSwitch`
  (`model-provider.ts:146-208`) gets it from new `ModelProviders.forDiscovered(provider,
  id)`: that provider's kind, baseURL, **its own key** (`providerKeys`), provider-level
  limits (new `LoweredProvider.limits`, as written), images = server fact if known
  else provider config; window = server fact, else provider config, else default.
  Throws (before `target` moves) when the provider needs a key it lacks.
- A provider-name main model (S3-A) is the start row; its notice gains
  `— /model to change` (`cli/src/config-notices.ts:63`, as its comment at `:49` says).

#### D4 — Client (`client/src`)

- `remote-client.ts:1788-1808`: `models(sessionId, { wait })`, `setModel(sessionId,
  name | {provider,id})`; an `InvalidParams` to an object pick → "this computer's
  tentacle predates picking a server model — update it".
- New pure `client/src/model-catalogue.ts` (shared by TUI and phone, one rule):
  `catalogueGroups(result)` (old daemon without `groups` → one `models` group from
  `start`+`entries`), `filterGroups(groups, text)`, `collapse(groups, filter)`
  (S2-OD7), `isCurrent(row, result)`, `pickFor(row)` → `string | null |
  {provider,id}`, `resolveTyped(groups, text)` (S2-OD9), `stateWords(group)`
  (`asking…`, `no key, not asked — set <VAR>`, `not reachable — its aliases stay
  listed`).

#### D5 — TUI (variant A, ListPanel)

- New pure `tui/src/model-picker.ts`: rows exactly as the mockup frames A_main /
  A_states / A_filter: provider head (`home`, `home · asking…`, `openai · no key, not
  asked — set OPENAI_API_KEY`), model rows in columns `✓ alias  id  window · image
  · description`, `current` in text; cursor skips heads; type-to-filter edits the
  title `Model · filter: <text>▏`; hint `↑↓ select · enter use · type to filter ·
  esc close`; Tab = no-op (reserved).
- New `tui/src/panels/model.ts` (descriptor) + one line in `PANEL_KINDS` + a
  `ModelPanel` union member; Enter → effect `{ kind: "setModel", pick }` (new in
  `keys/effects.ts`), refused with today's notice while a turn/compaction runs
  (`model-switch.ts:88-97`), panel closes on success.
- `commands/model.ts`: no argument → `openPanel(first, () => models({wait:true}))`;
  `/model <word>` → S2-OD9; `/model default` unchanged; pod → today's refusal.
  The panel also renders an older daemon's result (D4 fallback), so
  `modelListLines` (`model-switch.ts:54-67`) is removed and its test cases move to
  the picker's.

#### D6 — Phone (variant 3 «Albero»)

- New pure `apps/mobile/src/model-picker.ts`: sheet view-model from
  `model-catalogue.ts`: per group a head (glyph kind `local`/`cloud`, name, footnote
  `local · 4 models` or the state word + its line), rows aliases first then ids
  (`tall` for alias rows), `✓ in use`, `N more · type to filter`, `Asking…`;
  **refusal**: `turnRunning` → every row dimmed, one inline line `Waits for the
  turn to end`; link down → `Not connected`; ended → `The session has ended`; a tap
  then does nothing (no queue). A daemon refusal (race) → one inline error line.
- `session-commands.ts`: `CommandId` += `"model"`, row «Model» with the current
  label as value; dimmed by the same `turnBound` reasons; absent when the handle has
  no `models` (P6 rule).
- New `screens/ModelSheet.tsx` (dumb renderer, the same sheet detent as the Tools
  sheet) wired from `CommandsSheet.tsx` / `SheetsPane.tsx`; controller methods
  `openModels()`, `filterModels(text)`, `chooseModel(pick)` in
  `session-screen-controller.ts`; `SessionHandle` += optional `models`/`setModel`.
  After a landed switch the header label follows the result on that session.

### Files

Dependency order. (S3b files are cited at their merged location.)

1. `packages/protocol/src/session.ts` (D2); regenerate `schema/protocol.json` via `bun run protocol:bump` at merge.
2. `packages/providers/src/server-facts.ts` (new), `list-models.ts` (facts), `openai-provider.ts` (use the parsers), `index.ts`.
3. `packages/config/src/providers.ts` (`LoweredProvider.limits`), `load.ts` (`providerKeys`, alias-less commands under `otherProviderKeys`), `index.ts`.
4. `packages/daemon/src/session-host.ts`, `connection.ts` (D3).
5. `packages/client/src/remote-client.ts`, `remote-session.ts`, `model-catalogue.ts` (new), `index.ts`.
6. `packages/cli/src/model-discovery.ts` (new), `model-provider.ts` (`forDiscovered`, `select` object), `worker.ts`, `serve.ts`, `wiring.ts`, `config-notices.ts`.
7. `packages/tui/src/model-picker.ts` (new), `panels/model.ts` (new), `panels/types.ts`, `panels/registry.ts`, `keys/effects.ts` + its App effect handler, `model-switch.ts`, `commands/model.ts`.
8. `apps/mobile/src/model-picker.ts` (new), `session-commands.ts`, `session-screen-controller.ts`, `session-controller.ts`, `screens/ModelSheet.tsx` (new), `screens/CommandsSheet.tsx`, `screens/session/SheetsPane.tsx`; `apps/mobile/e2e/flows/<next>-model-picker.yaml` (new) + its fixture.
9. `changelog.d/model-providers-s2.added.md`.

### Failure modes

| What goes wrong | What happens |
| --- | --- |
| One server down / slow / junk / redirect | That group `not reachable` (aliases still listed); others fill |
| Provider without its key | `no key`, not asked; head names the variable, never a value |
| Cloud provider with no key at all | `no key`, not asked |
| Picker opened twice fast | single-flight: one request per provider |
| Server list changes between list and pick | pick checked against the daemon's LAST ok answer; not in it → refused, model unchanged |
| Client sends an id it made up | `InvalidParams`, model unchanged (never sent to a server) |
| Pick while a turn/compaction runs (any device) | `TurnInProgress`/compact refusal; phone shows it inline, TUI notice; no queue |
| Pick of a provider whose key is missing | `forDiscovered` throws before `target` moves → refusal |
| Phone offline / link drops with sheet open | rows dimmed `Not connected`; nothing sent |
| New client, older daemon | no `groups` → one `models` group from today's fields; object pick → "update it" |
| Older client, new daemon | strips `groups`/`activeTarget`; `active` = id for a discovered pick → no wrong row marked |
| Pod session | client refuses locally, sends nothing (unchanged) |
| Old-shape config (owner's profile models) | one `models` group with the profile's entries + migrate hint |
| Very long id / control chars | cut at 256, stripped (listModels) |
| 500+ ids | capped at 500; picker collapses to 5 + `N more` |
| `/model <id>` on two providers | asks to use the picker, nothing switched |

### Tests

Red first for every new behaviour (§9); mutation check named per test.

- `providers/test/list-models.test.ts` (extend): facts parsed; absent ≠ false;
  `/api/show` capped at 20 and never gets the key of another host; recorded real
  Ollama/llama.cpp fixtures. `providers/test/openai-provider*.test.ts` window tests
  pass unchanged (proof the shared parser kept behaviour).
- `cli/test/model-discovery.test.ts` (new, injected `fetch`): states ok / no-key
  (missing var, failed command, keyless cloud) / unreachable / asking; key only to
  its own provider's host; one dead provider never hides others; 60 s reuse with
  injected `now`; single-flight. Mutation: send the main key to every provider → red.
- `config/test/provider-keys.test.ts` (new): alias-less provider's command runs only
  under `otherProviderKeys`; pod load fills no `providerKeys`; failure = no key, start continues.
- `daemon/test/session-host-models.test.ts` (extend or new): `set_model` round trip —
  alias, null, known pair, **unknown pair refused and selection unchanged**,
  mid-turn refused, synchronous (no await between idle check and select: assert a
  turn started right after cannot interleave); `models(wait:false)` returns
  `asking` and does not block. Mutation: skip `discovery.has` → red.
- Owner's case (profile models): `config/test` or `cli/test` — a config loaded with
  `profile: "<p>"` whose models live in that profile (old shape `profiles.<p>.models`,
  and new shape `profiles.<p>.model: <alias>`) → `modelCatalogue` and the groups list
  exactly that profile's effective entries, current marked. Mutation: build the
  catalogue from the base file instead of the applied profile → red.
- `cli/test/config-notices*.test.ts`: the S3-A notice ends `— /model to change`.
- `protocol/test/*`: new fields optional; object `name` accepted; `.max` bounds.
- `client/test/model-catalogue.test.ts` (new, pure): grouping, old-daemon fallback,
  filter, collapse, current mark, `resolveTyped` (alias / one / two / none).
- `tui/test/model-picker.test.ts` (new, pure rows = the mockup frames A_main,
  A_states, A_filter) + one ink frame in `tui/test/app.test.tsx` pattern: `/model`
  opens the panel, Enter switches, Tab does not reach the composer, pod refusal.
- `apps/mobile/test/model-picker.test.ts` (pure) and `session-commands` cases (Model
  row dimmed mid-turn / offline / ended; absent without `models`).
- Phone e2e: `apps/mobile/e2e/flows/<next>-model-picker.yaml` (copy
  `34-hub-commands.yaml`): Commands → Model → tree shows groups → tap a model → sheet
  closes, header label changes; second run mid-turn: row dimmed with
  `Waits for the turn to end`. **Simulator rule:** start only when no
  `e2e`/`maestro`/`xcodebuild` process runs (`pgrep -fl 'maestro|xcodebuild|e2e'` empty).

### Notes / debt

- S2-OD6: server window beating a configured alias window → follow-up task.
- Other clients attached to the same session do not see a switch made elsewhere
  (no update kind today; unchanged from `/model`).
- The «Model | Profile» control arrives with S4 (S2-OD1).

- The phone's session-header model label stays a label (S2-OD8); making it a
  button is a one-line follow-up once the sheet exists.

## Execution

*— claude-opus-5-5, 2026-12-07* (continues a DeepSeek run stopped by the watchdog; its slices 1–4 kept after review)

**Load-bearing check (re-run): HOLDS.** `SessionHost.setModel` is still a plain
synchronous method (idle check → `discovery.has` → `select`, no `await`);
`connection.ts` `Method.SetModel` calls it with no await. A test pins it
(`session-host-models.test.ts` "setModel is never an async function").

**Repro** (Context) matched before the work: `groups kept: false`,
`set_model {provider,id}: Expected string, received object`.

Slices, in order:

1. **Protocol — DONE** (DeepSeek, kept): `wait`, `groups` (+ `hint`, an addition to
   D2 for the old-shape line), `activeTarget`, `ModelSelectionSchema`; `protocol.json`
   regenerated; `json-schema.ts` allows the one scalar union.
2. **Providers — DONE** (DeepSeek, kept): `server-facts.ts`, facts in `listModels`,
   `/api/show` ≤ 20 ids, 4 at a time. The fixtures under `providers/test/fixtures/`
   were NOT verified by me as recorded from real servers (unverified: diff them
   against a live Ollama/llama.cpp answer).
3. **Config — DONE**: `providerKeys`, `LoweredProvider.limits`, catalogue
   `providers`. **Fix (mine):** an old-shape file lowers to `providers: {}`, not
   absent, so `modelCatalogue` emitted an empty provider list and the old-shape
   `models` group (S2-OD4) never appeared — `models.ts` now treats `{}` as absent.
4. **Daemon — DONE** (DeepSeek, kept): async `models(hosted, wait)`, object pick
   checked by `discovery.has` inside the sync `setModel`; pure `model-groups.ts`.
   `index.ts` now exports `modelGroups`/`DiscoveryRow`.
5. **Client — DONE**: `models(id, {wait})` (sends `wait` only when asked),
   `setModel(ModelPick)`; an older daemon's schema `InvalidParams` on an object pick →
   "this computer's tentacle predates picking a server model — update it" (this
   daemon's own refusal names `/model` and keeps its words). New pure
   `model-catalogue.ts` (+ `displayLine`, shared by TUI/phone).
6. **CLI — DONE**: `model-discovery.ts` (`createModelDiscovery`, `modelDiscoveryFor`),
   `ModelProviders.forDiscovered`, `ModelSwitch.select({provider,id})` +
   `currentTarget`; worker and `serve` pass `discovery`; notice ends `— /model to change`.
   **Drift:** the plan's `discovery.target(provider,id)` became `fact(provider,id)`
   read by the switch (the provider is built by `forDiscovered`, as D3 says). One
   discovery per load is keyed by the `providers` object, because `serve` builds
   each agent from `{ ...config, cwd }` (a WeakMap on the config would miss).
   **Drift (fix):** the option is `SessionHostOptions.modelDiscovery`, not
   `discovery` — that name was already the sibling-daemon `DiscoverySource`
   (`daemon/discover`), so the two collided at typecheck.
7. **TUI — DONE**: `model-picker.ts` (pure), `panels/model.ts`, registry line,
   `ModelPanel`, effects `setModelPanel`/`setModel`, App host wiring (2 entries),
   `commands/model.ts` (picker, S2-OD9, exported `switchModel`); `modelListLines`
   removed, its cases replaced by `model-picker.test.ts`. **Drift:** `usePanels`
   `openPanel` merges a model panel's second load (`withLoaded`) so the cursor
   and filter typed while servers answer are kept.
8. **Phone — NOT STARTED** (context budget). Remaining exactly as D6/Files 8:
   `apps/mobile/src/model-picker.ts`, `session-commands.ts` row «Model»,
   controller methods, `screens/ModelSheet.tsx`, `CommandsSheet`/`SheetsPane`
   wiring, e2e flow `<next>-model-picker.yaml`. Build on
   `@tentacle/client` `model-catalogue.ts` (already shared).
9. **Changelog — DONE**: `changelog.d/model-providers-s2.added.md`.

**Mutations** (each applied, run, reverted; all RED):

| Mutation | Test | Result |
| --- | --- | --- |
| skip `discovery.has` in `setModel` | daemon `session-host-models.test.ts` | 2 fail (unlisted pair, unknown provider) |
| main/first key sent to every provider (discovery + `forDiscovered`) | `cli/test/model-discovery.test.ts` | 3 fail |
| catalogue from the base file (`applyProfile(…, undefined)`) | `cli/test/models-profile-picker.test.ts` | 2 fail |
| old-shape `providers: {}` treated as present | same | 1 fail |
| no old-daemon pick mapping | `client/test/set-model.test.ts` | 1 fail |
| ambiguity check removed (`rest.length > 99`) | `client/test/model-catalogue.test.ts` | 1 fail |
| Tab not consumed by the panel | `tui/test/model-picker.test.ts` | 1 fail (the ink frame test could NOT see it: Tab into the composer shows nothing, so the pin is the pure panel test) |

**Tests run (touched files only):** protocol/providers/config/daemon new tests 77
pass; client 26; cli `model-discovery`, `models-profile-picker`, `model-switch*`,
`models-*`, `serve-model-notice`, `no-model-notice` pass; tui `model-picker`,
`app-model-switch`, `app-commands`, `app-frames`, `panels-registry`, `keys-layers`,
`commands*` 151 pass (after updating the palette snapshot and the registry's kind
list). `biome check --write` on the touched paths: clean. Typecheck NOT run here
(owner budget: the gate script runs it).

### Fix round 1

*— claude-sonnet-4-5, 2026-12-07* (executor of Review round 1; every item below was
re-run red then green, and each fix mutated back to show the test bites)

**Finding 1 (HIGH, gate red) — FIXED**, five test files:
- `packages/tui/src/model-picker.ts:143`: the cursor is `glyphs().pointer`, never a
  `❯` literal (the class guard scans sources outside `glyphs.ts`).
- `packages/config/test/model-main-entry.test.ts`: expects the catalogue's new
  `local: false` (S2-OD5's location word; names/ids/windows only, never a URL/key).
- `packages/tui/test/notice-typed.test.ts`: `/model` opens a panel now (D5), so the
  spy records `openPanel`, and the test asserts 3 replies + 1 panel. The old ctx
  had no `openPanel`, which is what threw at `commands/model.ts:70`.
- `packages/tui/test/app-panels-structure.test.tsx`: the registry has 11 kinds
  (`model` added, D5).
- `packages/config/builtin-skills/tentacle/SKILL.md`: regenerated with
  `bun run skills:gen` (the `/model` description changed).

**Finding 2 (MEDIUM, duplicate start id) — FIXED.** The daemon now sends
`startTarget: {provider, id}` (optional, additive ⇒ no `protocol.d/` note;
`schema:export` regenerated `protocol.json`):
- `packages/protocol/src/session.ts`: `ModelsResult.startTarget` optional.
- `packages/config/src/models.ts`: `ModelCatalogue.start.provider` from
  `namedProvider` (S3-A's provider-name start) — the config knows what the wire
  alone could not.
- `packages/daemon/src/model-groups.ts`: pure `startTargetOf` — an alias start
  needs none; a named provider wins; otherwise only a single listing names it;
  two listings and no name ⇒ `undefined` (never a guess).
- `packages/daemon/src/session-host.ts` `models()`: sends it alongside `groups`.
- `packages/client/src/model-catalogue.ts` `isStart/pickFor`: the start row is
  `startTarget`'s, and without one it is marked only in a ONE-group answer. Two
  servers listing the id no longer both read `current` and both send `null`; the
  non-start row sends its `{provider, id}`.

Repro (`.tentacle/tmp/model-providers-s2/dup-start.ts` scenario) in
`client/test/model-catalogue.test.ts`: two groups listing `qwen3:8b`, start on
`home` ⇒ `home [true,false]`, `work [false]`, home picks `null`, work picks
`{work, qwen3:8b}`. Daemon side pinned in `daemon/test/session-host-models.test.ts`
(named provider wins over a second server listing the id) and
`daemon/test/model-groups.test.ts` (pure rules).

**Finding 3 (MEDIUM, phone half) — PARTIAL, not started.** D6 and Files step 8
(`apps/mobile/src/model-picker.ts`, the command row, the sheet route, the
controller methods, `ModelSheet.tsx`, the e2e flow) are still absent: no mobile
file changed, so no simulator gate was run. This is a full slice (the sheet
stack in `sheet-plan.ts`/`SessionScreen.tsx` + a 2.7k-line controller), and
Review round 1 itself calls build-vs-split an orchestrator decision. Not done
inside a fix round without that decision; Implementation/Files/Tests unchanged.

**Mutations (applied → RED, reverted → GREEN; 0 failures after):**

| Mutation | Test | Result |
| --- | --- | --- |
| `isStart` back to `firstById` + ignore `startTarget` | `client/test/model-catalogue.test.ts` | 2 fail |
| `startTarget` never sent (`session-host.ts`) | daemon `session-host-models.test.ts` | 2 fail |
| the `❯` literal restored in `model-picker.ts` | `tui/test/glyphs.test.tsx` | 1 fail |
| `modelKind` dropped from `PANEL_KINDS` | `tui/test/app-panels-structure.test.tsx` | 1 fail |
| `/model` pushes a reply instead of a panel | `tui/test/notice-typed.test.ts` | 1 fail |
| a stale line appended to the generated `SKILL.md` | `cli/test/builtin-skills.test.ts` | 1 fail |
| `local:` dropped from `modelCatalogue` | `config/test/model-main-entry.test.ts` | 1 fail |

**Tests run (touched files only):** 140 pass, 0 fail across the 11 files named
above; `packages/protocol/test` (79 files) 714 pass; `config/provider-main` +
`cli/models-profile-picker` pass. `biome check --write` on the 12 changed source
files: clean. Whole-repo typecheck NOT run here (owner budget: the gate script
runs it). The schema file was regenerated by `bun run schema:export`, never
hand-edited.

### Fix round 2

*— claude-opus-5-5, 2026-12-07* (executor of Review round 2; it took over DeepSeek's
partial working tree after the watchdog stopped it: the 2b fix + its test and the
e2e flow file were kept as found and verified)

**Finding 2b (MEDIUM, start's named provider silent) — FIXED.**
`packages/daemon/src/model-groups.ts` `startTargetOf`: when `start.provider` is set,
only that group can name the start; if it does not list the id, `undefined`
(never another server). Test `daemon/test/model-groups.test.ts` "a named provider
that lists nothing is never replaced by another server". RED on the old fall-through
(`Received: {provider: "work", id: "qwen3:8b"}`, 1 fail), GREEN after (model-groups +
session-host-models: 22 pass).

**Finding 3 (MEDIUM, phone half) — FIXED in code and unit tests; simulator gate
NOT run (see below).** D6 built:
- `apps/mobile/src/model-picker.ts` (new, pure): `modelSheetView` over the shared
  `@tentacle/client` catalogue rule (`catalogueGroups`/`filterGroups`/`collapse`/
  `isCurrent`/`pickFor`/`stateWords`): per group a head (`local`/`cloud`, name,
  `local · N models` or the state words, the hint), rows aliases first then ids
  (alias rows `tall`, detail `id · 33k · image · description`), `✓ in use`,
  `N more · type to filter`, `Asking…` before the first answer. Refusal with the
  Commands words (`The session has ended` / `Not connected` / `Waits for the turn to
  end`); `pickAt` returns nothing while refused or while a pick is in flight (no
  queue). `modelErrorText` = one inline line.
- `session-commands.ts`: `CommandId` += `model`; row «Model» after Clear, value
  `In use: <model>` in its explanation, dimmed by the same turn-bound reasons;
  absent unless the handle has `models` AND `setModel` (P6).
- `session-screen-controller.ts`: `SendableHandle` += optional `models`/`setModel`
  (the `RemoteSession` methods); state `modelSheet`; `openModels()` (cached answer,
  then the waited one; an answer for an earlier open is dropped), `filterModels`,
  `chooseModel(index)`, `closeModels()`. A landed switch closes the sheet and the
  header (and the row's value) follow its `model`/`contextWindow` while the
  handshake still reports the model it replaced. `session-store.ts`: `modelSheet`
  slice → header + sheets.
- `screens/ModelSheet.tsx` (new, render only), `CommandsSheet.tsx` (`onModel`),
  `SheetsPane.tsx`, `session/actions.ts` + `SessionScreen.tsx`
  (`modelFromCommands`, intent `model`, the hub button hides under it),
  `sheet-plan.ts` (`AfterDismissIntent` += `model`).
- e2e: `apps/mobile/e2e/flows/55-model-picker.yaml` + its `run.ts` entries
  (DeepSeek's, kept: Commands → `command-model` → `model-sheet` → `model-in-use-0` →
  tap → sheet gone).
- Changelog fragment extended with the phone sentence.

**Drift from D6:** the Model sheet is an RN `Modal` opened through Rename's
`afterDismiss` queue (Commands closes first, F6b), not a native sheet route at the
Tools detent: a new route kind would touch `SheetKind`, the detent tables and the
shell's reconciler, with no gain for a short list. The `Model | Profile` control
(P10c) is not built — not in D6's bullets. The header-follow uses the switch's own
result, overridden as soon as the handshake reports another model.

**Mutations (applied → RED on the assertion, reverted → GREEN):**

| Mutation | Test | Result |
| --- | --- | --- |
| `startTargetOf` falls through to another server again | `daemon/test/model-groups.test.ts` | 1 fail |
| `pickAt` ignores `enabled` | `mobile/test/model-picker.test.ts` + `session-screen-model.test.ts` | 3 fail (refusal, in flight ×2) |
| Model row present unless `canModel === false` | `mobile/test/session-commands.test.ts` | 3 fail |
| no header follow (`switched` never set) | `mobile/test/session-screen-model.test.ts` | 1 fail (`claude-sonnet-4-5` ≠ `claude-haiku-4-5`) |
| no stale-open guard (`open !== modelsOpen`) | same | 1 fail (reopened sheet filled by the old read) |

**Tests run (touched/covering files only):** daemon 22 pass; mobile 18 files 547
pass, 0 fail (new `model-picker`, `session-screen-model`; extended
`session-commands`; `commands-sheet`, `row-a11y`, `sheet-plan`,
`native-sheets-wiring`, `session-screen-commands`, `session-screen-info`,
`session-store`, `session-slices-wiring`, `e2e-flows`, …). `tsc -p apps/mobile`
clean; `biome check` on the 18 changed files clean.

**Unverified:** the simulator flow `55-model-picker`. At the moment of the run the
simulator was busy with another worktree's Maestro run (one iOS run at a time, no
sleep-polling), so neither the red run nor the green run exists yet. To verify:
`scripts/e2e-gate.sh <udid> --only 55-model-picker` here (green expected); red =
the same flow with the Model row removed (`canModel` forced false), which is the
base behaviour (no row ⇒ `assertVisible command-model` fails).

### Fix round 1 (round 3's HIGH + LOW)

*— claude-opus-5-5, 2026-12-07*

**HIGH — Commands → Model left no sheet and no hub: FIXED. Root cause:** the
picker was a second presentation. `afterDismiss` fires the moment the route leaves
the navigation STATE, which is when the pop is dispatched, not when UIKit's
dismiss animation ends; iOS drops a `presentViewController` requested during that
animation, and RN's `Modal` keeps `visible: true` for ever (F6b).

**Fix (as built, drift from D6's Modal):** the picker is the Commands sheet's OWN
content — no second presentation, no timing dependency.
- `sheets/session/SheetsPane.tsx`: the `commands` route publishes
  `slice.modelSheet === null ? <CommandsSheet…> : <ModelSheet…>` (the route stays up).
- `screens/ModelSheet.tsx`: rewritten as `Sheet native scroll` content (no
  `Modal`, no `visible`), the Tools sheet's shape; same testIDs (`model-sheet`,
  `model-row-N`, `model-in-use-N`, `model-filter`).
- `SessionScreen.tsx`: `modelFromCommands` only calls `openModels()` (never
  closes the route, never queues an intent); `chooseModel(key)` closes the host
  once the pick landed; `closeModelSheet` closes both; a native swipe on the
  commands route also calls `controller.closeModels()`.
- `sheet-plan.ts`: `AfterDismissIntent` loses `model` (nothing queues it now).

**LOW — a tap resolved by row index: FIXED.** `model-picker.ts`'s `pickAt` →
`pickForKey(view, key)`; the row `key` is `row:<provider>:<alias|id>` and is
stable across answers. `ModelSheet` sends `item.key`; the controller's
`chooseModel(key)` and the pane/action plumbing follow.

**Red before green (e2e).**
- RED on base (`0c2aa3da`, run `1796659388729`):
  `55-model-picker FAIL 68 s` → `GATE FAIL — 0 passed, 1 failed (of 1; 68 s)`,
  Maestro: `Assertion is false: id: model-sheet is visible`.
- GREEN here (run `1796662133209`): `55-model-picker PASS 139 s` →
  `GATE PASS — 1 passed, 0 failed, 0 known-bug, 0 quarantined (of 1; 139 s)`.

**Mutations (applied → RED on the assertion, reverted → GREEN):**

| Mutation | Test | Result |
| --- | --- | --- |
| `pickForKey` ignores the key (takes the first row) | `model-picker` + `session-screen-model` | 6 fail (both shifted-row tests, the id pair, in-flight) |
| `modelFromCommands` closes the route + queues `"model"` again | `native-sheets-wiring` | 1 fail ("swaps the sheet's CONTENT") |
| a swipe on the commands route does not call `controller.closeModels()` | same | 1 fail ("takes the picker's state with it") |

**Tests run (touched files):** mobile 10 files, 381 pass, 0 fail; `tsc -p
apps/mobile --noEmit` clean; `biome check` on the 10 changed files clean.

**Unverified:** the picker's detent inside the Commands host (it keeps the
commands sheet's M; the spike never asked for L) — a visual check, not a step the
flow asserts. And a landed pick clears the picker's state in the same tick as the
pop, so the Commands list is drawn for the dismiss animation (~300 ms); the flow
passes, but it is a polish item (keep the last picker view until the route is gone).

### Sync with main 2026-12-07

*— claude-sonnet-5-5, 2026-12-07*

Two merges (`git merge`, no rebase). The first was found already started in this
worktree, resolved but uncommitted, against `main` at `091f4412`; its resolutions
were checked and committed as `9550bfd1`. `main` had moved on, so `75806b38` was
merged next, with no conflicts.

| Conflict (first merge) | Resolution |
| --- | --- |
| `cli/test/config-main.test.ts` | both sides fixed the `= undefined` env leak; kept main's, which also restores a previous value |
| `cli/test/main.test.ts` | same fix on both sides; kept main's |
| `cli/test/ps-dispatch.test.ts` | same fix on both sides; kept main's |
| `protocol/schema/protocol.json` | generated, not hand-merged |

`bun run protocol:bump` on the final tree: no notes, `PROTOCOL_VERSION` stays 36,
schema unchanged. `bun run check`: typecheck and lint clean; 25547 pass, 24 skip,
0 fail. The simulator e2e gate was not re-run.

## Review

*— claude-opus-5-5, 2026-12-07* (fresh context; same model family as the planner, different from the executor, DeepSeek)

**Verdict: REQUEST-CHANGES.**

**Findings**

1. **HIGH: the gate is red.** `bun run test`: 25446 tests, **5 fail, 1 error**, 24 skip. Every failure comes from this diff. These test files were not touched:
   - `packages/config/test/model-main-entry.test.ts` "modelCatalogue … never a URL or a key": the new `local` field.
   - `packages/tui/test/glyphs.test.tsx`: a `❯` literal at `packages/tui/src/model-picker.ts:143`. It must come from `glyphs.ts`.
   - `packages/tui/test/notice-typed.test.ts` "/model list are replies": `/model` now opens a panel. Its ctx has no `openPanel`, so there is also an unhandled `TypeError` at `commands/model.ts:70`.
   - `packages/tui/test/app-panels-structure.test.tsx` S7: the registry now has 11 kinds, the test expects 10.
   - `packages/cli/test/builtin-skills.test.ts` T8: `tentacle/SKILL.md` is stale (the `/model` description changed). Fix: run `bun run skills:gen`.

   `bun run typecheck` and `bun run lint` are clean. Execution ran only the touched files.
2. **MEDIUM: the picker marks and picks the wrong server when two servers list the start id.** `packages/client/src/model-catalogue.ts:128-137` (`isStart` → `firstById`) and `:156-166` (`pickFor`). `isStart` runs per group. When the start has no alias (an S3-A provider-name start, or a plain id), every group that lists `start.model` gets a row marked `current`, and that row's pick is `null`. Repro (`.tentacle/tmp/model-providers-s2/dup-start.ts`), start `qwen3:8b`, groups home `[qwen3:8b, llama3]` and work `[qwen3:8b]`:
   `home qwen3:8b current= true pick= null` · `work qwen3:8b current= true pick= null`.
   If the user chooses work's row, the client sends `null` and the session stays on home. The switch notice still reports success, so this is a silent wrong state. The cause is that `ModelsResult.start` carries no provider. Fix: have the daemon send the start's `{provider,id}` (e.g. `startTarget`), mark only that row, and add a test.
3. **MEDIUM: the phone half of the approved plan is missing.** D6, Files step 8 and the e2e flow were not built: the diff has no `apps/mobile` file (Execution §8 "NOT STARTED"). The changelog only describes the TUI, so it is consistent. Still, the task as planned is not done. Either build it, or split it into its own task and amend Implementation/Files/Tests. This is a decision for the orchestrator. No mobile code changed, so the simulator gate was not run.

**Mutation:** I removed `discovery.has` from `SessionHost.setModel`. `daemon/test/session-host-models.test.ts` went red (2 fail: "pair the daemon did NOT list", "provider never discovered"). I reverted it, and `git status` is clean.

**Attacks tried that found nothing:**
- **Key per provider.** `forDiscovered` and `keyFor` use only `providerKeys[name]`. A keyless cloud provider is never called. No key is sent to `/api/ps`, `/props` or `/api/show`. `redirect: "manual"`.
- **Sync `set_model`.** There is no await between `assertIdle`, `has` and `select`. No lock was added in `connection.ts`.
- **Pod.** The pod has no `modelDiscovery`, `RemoteSession` still refuses locally, and `buildAgent` has no switch under `modelOverride`.
- **Profile.** `resolveProviderKeys` reads the file with the profile applied (`picked.file`). It runs only under `otherProviderKeys`, never for a pod or the relay.
- **Wire.** All new fields are optional and strip. The object `name` is refused by an older daemon, and the client maps that refusal to "update it".
- **Privacy.** No owner IP, user name, host or key path in the diff. `10.0.0.5` is a generic test address.

**Lesser notes (not blocking):**
- llama.cpp `/props` `n_ctx` is applied to every id on that server (`list-models.ts:245`).
- `/model <word>` now waits for discovery (up to about 2 s) before it switches.

**Executor:** its drifts are honest and documented, and its mutation table is real. It declared "done" without running the full gate, and the typecheck was skipped "by budget".

### Round 2

*— claude-opus-5-5, 2026-12-07* (reviewed commits `a3179370` and `dc18409d`)

**Verdict: REQUEST-CHANGES.**

- **Gate:** `bun run check` passes. 25430 pass, 0 fail, 24 skip; typecheck and lint clean.
- **Finding 1 (HIGH, gate red): FIXED.** All five tests pass again. The glyph now comes from `glyphs().pointer`, and `SKILL.md` is regenerated.
- **Finding 2 (MEDIUM, start id on two servers): mostly fixed.** `startTarget` is added to the wire, the daemon sends it, and the client marks only that row.
  - Mutations, each red then reverted:
    - client `isStart` back to `firstById` and ignoring `startTarget` → `client/test/model-catalogue.test.ts` 2 fail.
    - daemon never sends `startTarget` → `daemon/test/session-host-models.test.ts` 2 fail.
  - The tree was clean after both reverts.
- **Finding 2b (MEDIUM, new, left over from finding 2).** `packages/daemon/src/model-groups.ts:148-157` (`startTargetOf`). The start's named provider may not list the id on this answer (`unreachable`, a timeout, or `asking`). The code then falls through to "exactly one group lists it" and names ANOTHER server. Repro (`.tentacle/tmp/model-providers-s2/start-target.ts`): start `{model: "qwen3:8b", provider: "home"}`, home `unreachable`, work lists `qwen3:8b` → `{"provider":"work","id":"qwen3:8b"}`. The picker then marks work's row as current, and choosing it sends `null`, so the session silently stays on home. This is the round 1 bug again, in a narrower case.
  - Fix: when `start.provider` is set and its group does not list the id, return `undefined`.
  - Test: named provider unreachable plus another server listing the id → no `startTarget`.
- **Finding 3 (MEDIUM, phone half): still open.** No `apps/mobile` file has changed. The orchestrator must decide whether to build it here or split it into its own task (and amend Implementation/Files/Tests). The simulator gate was not run because no mobile code changed.

### Round 3

*— claude-opus-5-5, 2026-12-07* (reviewed commits `26ebe60d` and `0c2aa3da`)

**Verdict: REQUEST-CHANGES.**

- **Gate:** `bun run check` passes. 25453 pass, 0 fail, 24 skip; typecheck and lint clean.
- **Finding 2b (start's named provider is silent): FIXED.**
  - Mutation: restoring the fall-through in `startTargetOf` → `daemon/test/model-groups.test.ts` 1 fail ("a named provider that lists nothing is never replaced…"). Reverted; the tree is clean.
- **Finding 3 (phone half): built, but it FAILS on the simulator. HIGH.**
  - Command: `scripts/e2e-gate.sh 0B43D716-… --only 55-model-picker` →
    `55-model-picker  FAIL  68  1` · `GATE FAIL — 0 passed, 1 failed … (of 1; 68 s)`, run `1796659388729`.
  - Step that fails: `Assertion is false: id: model-sheet is visible`. The earlier steps `assertVisible command-model` and the tap on it COMPLETED, so the cached app does contain this branch's code.
  - Screenshot `step-048-assertCondition-model-sheet.png`: the Commands sheet has closed, no Model sheet is shown, and the floating hub button is gone. The hub hides on `sheetsSlice.modelSheet !== null` (`SessionScreen.tsx:1351`), so the controller's sheet state is open while the RN `Modal` (`ModelSheet.tsx:101`, queued through `afterDismiss` "model") is not presented.
  - The user is left with no picker and no hub button. Unit tests cannot see this; only the flow does.
  - The flow's red run (base) is still missing too. Write it down once the green run exists.
- **LOW (not blocking):** a tap is resolved by its row INDEX against the view at tap time (`session-screen-controller.ts` `chooseModel` → `pickAt`). The waited answer (`wait: true`) adds ids to the first group and shifts every later row. A tap that lands between that emit and the re-render picks a different row. Keying the tap by `row.key` closes this.

### Round 4

*— claude-opus-5-5, 2026-12-07* (fresh context; reviewed HEAD `4a50c081`)

**Verdict: REQUEST-CHANGES.**

- **No code changed since round 3.** `git diff 0c2aa3da HEAD` touches only this doc. So round 3's HIGH is still open: on the simulator, Commands → Model leaves no Model sheet and no hub button (`ModelSheet.tsx:101`, queued through `SessionScreen.tsx:1449-1452` → `:1704`). The last run is `1796659388729`: `GATE FAIL — 0 passed, 1 failed (of 1; 68 s)`. I did not re-run it, because the code is byte-identical and the simulator is shared with another review.
  - For the fixer: the wiring matches Rename's exactly. The store fact (`session-store.ts:63`), `yields`, the `afterDismiss` intent and the Modal props are all the same. So the cause is in the presentation path, not in the slice. Compare `controller.openModels()` (async, it emits before or after its `models()` await) with the synchronous `beginRename()`, and capture a frame.
- **Gate (narrow):** 10 touched test files: 115 pass, 0 fail. `bun run lint`: clean. `bun run typecheck`: clean (all 4 projects).
- **Privacy:** no owner IP, user name, host or key path in `git diff main...HEAD`.
- **Still missing:** the e2e red run on base, and a green run here.

### Round 2

*— claude-opus-5-5, 2026-12-07* (this follows Round 4, despite the name: it re-reviews fix commit `2e636461`, `git diff HEAD~1`)

**Verdict: PASS.**

- **HIGH (Model sheet never presents): FIXED.** The picker is now the Commands route's own content (`SheetsPane.tsx:130-156`), so nothing is presented a second time and nothing depends on timing.
  - e2e red, base `0c2aa3da` (run `1796659388729`): `GATE FAIL — 0 passed, 1 failed (of 1; 68 s)`.
  - e2e green, here (run `1796662133209`, `summary.txt` read): `GATE PASS — 1 passed, 0 failed, 0 known-bug, 0 quarantined (of 1; 139 s)`.
  - Mutation: I deleted the swipe path's `controller.closeModels()` (`SessionScreen.tsx:1688`) → `native-sheets-wiring.test.ts` 1 fail. Reverted.
- **LOW (a tap resolved by row index): FIXED.** `pickForKey` (`model-picker.ts:195`) resolves a tap by the row's key, `row:<provider>:<alias>:<id>`.
  - The key is unique: an aliased row and an alias-less row with the same id carry different alias parts.
  - Mutation: making `pickForKey` ignore the key → `model-picker` + `session-screen-model` 6 fail. Reverted; `git status` is clean.
- **Regressions:**
  - A refused or failed pick keeps the picker open: `chooseModel` closes the route only when `modelSheet === null`.
  - Done closes both the picker and its sheet, and so does a native swipe.
  - Nothing still queues `AfterDismissIntent` `"model"`.
- **Gate:** `bun test apps/mobile/test`: 6685 pass, 0 fail. `bun run typecheck`: clean. `bun run lint`: clean.
- **Not blocking (the executor already notes it):** after a landed pick, the Commands list shows for the ~300 ms dismiss animation.

### Round post-sync (2026-12-07)

**Verdict: PASS**

*— claude-opus-5-5, 2026-12-07* (fresh context; reviewed the two merges `9550bfd1` and `36c06778`)

- **Method:** `git show --remerge-diff` on each merge. I also diffed each side against the merge base `427de905`.
- **`36c06778`:** no conflicts. The remerge diff touches only this doc (the Sync section).
- **`cli/test/{config-main,main,ps-dispatch}.test.ts`:** the branch's ONLY change to these files since the base was the `= undefined` → delete env-leak fix (`git diff 427de905 7d5c9ca9`). Main fixed the same leak. In `config-main` it goes further: it saves `TENTACLE_PROVIDER` (`:354`) and restores it (`:360-361`).
  - Main's form keeps the branch's intent: the variable is deleted, never set to the string `"undefined"`.
  - `git diff 091f4412 9550bfd1` on the three files is empty. Main dropped no test or assertion of its own, and the branch had none to drop.
- **`protocol/schema/protocol.json`:** regenerated, not hand-merged. `json-schema.test.ts` (the no-drift check) passes on the merged tree.
- **Gate (narrow):** `bun test` on the three CLI files plus `protocol/test/{json-schema,version}.test.ts`: 221 pass, 0 fail. I did not re-run the full gate or the simulator e2e. The Sync section reports the full gate green; the e2e was not re-run.


Earlier rounds on the first version of this plan (2026-12-07), kept short; the
full text is in this file's git history.

- **Execution (first round):** STOP before code — precondition P0 unmet
  (`feat/model-providers-s3b` was in neither `main` nor this branch, so
  `providers/src/list-models.ts` was absent). The load-bearing check held then too
  (`setModel` synchronous, `connection.ts` calls it with no await). Repro matched
  the baseline.
- **Review rounds 1–3 (claude-opus-5-5):** REQUEST-CHANGES, blocked on P0 only
  (the orchestrator's merge step). Round 2 LOW: a fix note had "corrected" the
  `LoweredProvider.hasKey` cite to `:84`, which is `AliasKey.hasKey`; the plan's
  `:96` was right and the field is optional — fixed in fix round 2. Round 3 NIT:
  write the `hasKey === undefined` rule into Design — done in D1 of this revision.
  Gates run then: `bun run lint` and `bun run typecheck` clean; no code, so no tests
  or mutation.
- **Fix rounds 1–2:** doc-only; measured that s3b merged into `main` with no
  conflict markers.
- **2026-12-07 (orchestrator):** P0 resolved — s3b merged (`093caf18`), post-merge
  review round 4 PASS (`427de905`), `main` merged into this branch (`5011ba8e`).
  This revision re-cites every precondition against that code.
