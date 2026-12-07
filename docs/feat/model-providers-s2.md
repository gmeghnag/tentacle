# feat/model-providers-s2 — Ask servers for their models, and the model picker (TUI + phone)

> **Status:** implementation (APPROVED: the owner delegated the details; no choice below weakens an AGENTS §7 trust rule). **Execution waits for `feat/model-providers-s3b` to merge into `main`, then for this branch to take `main` (precondition P0).**
> **Type:** feat · **Branch:** `feat/model-providers-s2`
> **Size:** L · **Blast:** load-bearing (protocol `session/models` + `session/set_model`, the main model switch, provider keys) · **Suited:** strong model executes; mandatory fresh-context Opus review that attacks the key and pod rules
> **Changelog:** `changelog.d/model-providers-s2.added.md` (user-visible; the parent doc's name `model-providers-picker` is replaced by the task slug, AGENTS §10)

## Context

*— claude-opus-5-5, 2026-12-07*

Slice S2 of `docs/feat/model-providers.md` («Slice S2 — ask servers for their
models, and the `/model` picker»). S1 (new config shape) is merged. S3 was split:
S3-B (local queue) is merged; **S3-A (provider name as the main model, and
`providers/src/list-models.ts`), S3-C and S3-D are on `feat/model-providers-s3b`,
not merged yet** (`git merge-base --is-ancestor 5b7a11d1 HEAD` → not merged;
`packages/providers/src/` on `main` has no `list-models.ts`). S2 extends that file
(S3-A: "S2 extends this file. Do not write a second one").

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

**Repro** (2026-12-07, `.tentacle/tmp/model-providers-s2/repro.ts`, on this branch = `main` d983fd2d):

```ts
import { ModelsResultSchema, SetModelParamsSchema } from "../../worktrees/model-providers-s2/packages/protocol/src/index.ts";
import { parseModelArg } from "../../worktrees/model-providers-s2/packages/tui/src/model-switch.ts";
const parsed = ModelsResultSchema.parse({
  start: { model: "claude-sonnet-5-5", contextWindow: 200000 }, entries: [], active: null,
  groups: [{ provider: "home", state: "ok", models: [{ id: "qwen3:8b" }] }],
});
console.log("groups kept:", "groups" in parsed);
const pick = SetModelParamsSchema.safeParse({ sessionId: "s1", name: { provider: "home", id: "qwen3:8b" } });
console.log("set_model {provider,id} accepted:", pick.success);
console.log("/model (no arg):", JSON.stringify(parseModelArg("/model")));
```

```
groups kept: false
set_model {provider,id} accepted: false
/model (no arg): {"list":true}
```

No groups, no discovered pick, and `/model` alone prints a markdown list
(`tui/src/commands/model.ts:30-35`), not a picker. The phone has no model switch at
all (no `Method.Models` caller under `apps/mobile/src`).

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
  throws before moving (`session-host.ts:265-275`, `cli/src/model-provider.ts:191-206`).
- The connection calls it without an await or lock (`daemon/src/connection.ts:525-528`).
- Discovery is async, so it is kept OUT of `setModel`: `models()` fills a cache,
  `setModel` only reads it (a `Map` lookup). The cache entry is written by the
  daemon's own `listModels` result, never by a client value.

### Preconditions

- **P0 (blocking).** `feat/model-providers-s3b` merged into `main`, and `main`
  merged into this branch, before any code. It brings `listModels`
  (`providers/src/list-models.ts` at `feat/model-providers-s3b`: `ModelList`
  `ok{ids,id?}|unreachable`, 2 s / 1 MiB / 500 ids / 256 chars, `redirect: "manual"`,
  Ollama `/api/ps` loaded pick), `TentacleConfig.mainProvider`/`namedProvider`/
  `mainProviderModels` (`config/src/load.ts` there, ~l.317-329) and
  `LoweredProvider.hasKey` (`config/src/providers.ts` there, l.96). If that branch
  changes before merge, re-read these three and fix this plan first (§8).
- **Catalogue comes from the loaded config, profile applied.** `loadConfig`
  applies the profile before anything reads the model part (`config/src/load.ts:877-888`);
  worker and daemon build the catalogue from that config
  (`cli/src/worker.ts:218`, `cli/src/serve.ts:1005`, `cli/src/local-runtime.ts:1183`).
  So the owner's profile models are the list. Nothing in S2 re-reads the file.
- **Pod never asks, never lists.** `RemoteSession.models/setModel` throw locally
  unless `daemonWakes` (`client/src/remote-session.ts:1604-1627`); a pod daemon
  has no `models` option (`session-host.ts:484-488`). The phone's client is
  `daemonWakes: true` (`apps/mobile/src/connection.ts:78`) — it talks only to a
  `serve` daemon.
- **Keys stay per provider.** An entry's provider gets only its own key
  (`cli/src/model-provider.ts:69-103`); a keyless `command`/`interpolated` entry is
  never called (`entryLacksKey`, `model-provider.ts:30-37`). `${VAR}` values exist
  in memory per provider (`config/src/providers.ts:367-390`, used at
  `load.ts:873,887`). Alias-less providers' key commands do NOT run today
  (parent doc, S1 Execution note 7); `otherProviderKeys` runs per alias only
  (`load.ts:159-166`, `:771`).
- **No whole-config serialisation.** `rg "JSON.stringify\(config\)"` over
  `packages/*/src` (non-test) → 0 hits; a pod gets only `publishedModels` names
  (`config/src/models.ts:347-384`). A new in-memory key map on the config does not
  travel.
- **Descriptions exist.** `ResolvedModel.description` (`config/src/models.ts:47`, set at `:101`).
- **Old peers.** An older daemon answers `MethodNotFound` → "update it"
  (`client/src/remote-client.ts:841-849`); payload schemas are strip, so an older
  client drops `groups` (AGENTS §7 forward-compat).
- **Panels are one file + one registry line.** `panels/registry.ts:71-112`
  (`PanelKind`, `PANEL_KINDS`), union `panels/types.ts:122-130`, effects
  `keys/effects.ts:122` (`switchTo` is the model to copy), drawn by
  `components/ListPanel.tsx:12-45` from precomputed `row.text`.
- **Phone commands sheet** rows and reasons: `apps/mobile/src/session-commands.ts:8-35`
  (`CommandId`, `WAITS_FOR_TURN`, `NOT_CONNECTED`, `SESSION_ENDED`), `:125`
  (`commandRows`); input built at `session-screen-controller.ts:1355-1367`; the
  handle is `RemoteSession` behind `SessionHandle` (`session-controller.ts:48-60`).
- **Window probe** to share, not copy: `providers/src/openai-provider.ts:262-375`
  (`/props` n_ctx, `/models` `max_model_len`/`meta.n_ctx`, Ollama `/api/ps`).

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
  (`core/src/context-budget.ts:111-116`, used at `agent.ts:1294-1295`, `:2344-2345`).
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
  `unreachable`. Never an error text, URL or key.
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
  `— /model to change` (`cli/src/config-notices.ts` from S3b).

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

## Execution

*— claude (model id not exposed by the harness), 2026-12-07*

**STOP — precondition P0 is not met; no code written.**

Re-ran the plan's load-bearing check first: it HOLDS on this HEAD. `setModel`
is synchronous from the idle check to the select (`daemon/src/session-host.ts:2156-2172`),
`Connection` calls it with no await (`daemon/src/connection.ts:527-528`), and
`ModelSwitch.select` is synchronous — so a cache-read-only object pick inside
`setModel` is still a single step.

P0 fails, and it is declared **blocking, before any code**:

```
$ git branch --show-current
feat/model-providers-s2
$ git log --oneline -1
ce945f31 docs(model-providers-s2): plan (claude-opus-5-5)     # parent d983fd2d
$ git log --oneline main -1
6994b8a4 Merge branch 'fix/openai-tool-schema-2020'          # branch has NOT taken main
$ git merge-base --is-ancestor feat/model-providers-s3b HEAD && echo merged || echo NOT merged
NOT merged
$ git ls-tree -r --name-only feat/model-providers-s3b -- packages/providers/src | grep list-models
packages/providers/src/list-models.ts                        # exists only on s3b
$ ls packages/providers/src/list-models.ts
ls: packages/providers/src/list-models.ts: No such file or directory
$ rg -n "mainProviderModels|namedProvider|providerKeys" packages/config/src/load.ts
(no hits; S3b's `load.ts` diff is +294 lines)
$ rg -n "ModelList" packages/providers/src
(no hits)
```

`git diff --stat HEAD...feat/model-providers-s3b` = 75 files, +5548/−399, including
`providers/src/list-models.ts` (new, 163 lines) and the `config` `mainProvider*` /
`LoweredProvider.hasKey` work this slice extends. Steps D1 and D3 are unimplementable
without them, and the plan forbids writing a second `list-models.ts` (S3-A).

Repro re-run anyway (`.tentacle/tmp/model-providers-s2/repro.ts`, unchanged):

```
groups kept: false
set_model {provider,id} accepted: false
/model (no arg): {"list":true}
```

Matches the plan's stated baseline, so the task itself is not stale — only its base.

**Decision needed (orchestrator):** merge `feat/model-providers-s3b` into `main`
(run its merge step: `bun run protocol:bump` + full `bun run check`), then bring
`main` into `feat/model-providers-s2`; then re-dispatch S2. Per §8 the plan must
then be reconciled against the merged code (re-read the three cited S3b sites,
`config/src/load.ts` `providerKeys` and `LoweredProvider.hasKey`, plus
`list-models.ts`'s actual signature) before Execution resumes. No files were
modified beyond this note; no changelog fragment is written for a blocked task.

### Fix round 1

*— claude-code 2.1.332 agent (exact model id not exposed by this harness), 2026-12-07*

**No code: the review's single finding (P0 unmet) still holds, and closing it is the
orchestrator's merge step (§10), not a branch edit. Re-verified at HEAD 47a5bbc9:**

```
$ git log --oneline -1 main
13e27e1d docs(todo): model-providers S5 — per-session parameter overrides
$ git merge-base --is-ancestor feat/model-providers-s3b HEAD && echo merged || echo NOTmerged
NOTmerged
$ ls packages/providers/src/list-models.ts
No such file or directory
$ git grep -n "mainProvider\|namedProvider" main -- packages/config/src   # only providers.ts:503 (unrelated local)
$ git grep -n "providerKeys" main -- packages/config/src                  # no hits
$ git ls-tree -r main --name-only -- packages | rg "discover|list-model|server-fact"
packages/cli/src/discovery.ts        # sibling-daemon discovery (docs/feat/sibling-discovery.md), unrelated
```

Checked the reconciliation the Implementation's P0 asks for, read-only against
`s3b` HEAD `abe4ca65`, so the plan does **not** need amending when it lands:
`listModels({kind,baseURL,apiKey?,fetch?,signal?}) → ModelList = ok{ids,id?} |
unreachable` (`packages/providers/src/list-models.ts:16-38,141`, 2 s / 1 MiB / 500
ids / 256 chars / `redirect:"manual"`, Ollama `/api/ps` pick) matches the plan's
cite; `mainProvider`/`mainProviderModels`/`namedProvider`/`mainProviderAnswer`
still at `config/src/load.ts:317,319,325,329`; `LoweredProvider.hasKey` still at
`config/src/providers.ts:96`, and it is OPTIONAL (`hasKey?: boolean`; `:84` is
`AliasKey.hasKey: boolean`, unrelated). Round 1's "correction" to `:84` was wrong;
corrected in fix round 2 — the plan's cite was right.

Merge feasibility, measured (`git merge-tree <base> main abe4ca65`, no working-tree
change): **no conflict markers** — `s3b` merges into current `main` cleanly
(content-level; 75 files, +5548/−399).

**Decision needed (orchestrator):** run the merge step for `s3b` into `main`
(`bun run protocol:bump` + full `bun run check`), then merge `main` into this
branch and re-dispatch Execution. No test, mutation or gate was run: nothing
changed, so there is nothing to make red-then-green.

## Review

*— claude-opus-5-5, 2026-12-07* (fresh context; same family as the planner — shared blind spots possible)

**Verdict: REQUEST-CHANGES (blocked — nothing to review yet; do NOT merge as done).**

`git diff main...HEAD` is this doc only (plan + Execution STOP note); no code,
tests or changelog fragment. The executor's stop is correct:

1. **P0 unmet (verified).** `git branch -a --contains feat/model-providers-s3b`
   lists only `feat/model-providers-s3b` — it is in neither `main` nor this
   branch; `packages/providers/src/list-models.ts` is absent here. D1/D3 cannot
   be built without it. Next step is the orchestrator's: merge S3b (protocol:bump
   + full check), merge `main` into this branch, reconcile the plan against the
   merged S3b code, then re-dispatch Execution.

Premises checked: `daemon/src/session-host.ts:2156-2172` (`setModel` synchronous
from `assertIdle` to `select`) TRUE; `daemon/src/connection.ts:527-528` (called
with no await) TRUE.

Attacks tried: (a) code slipped in under a doc-only commit — none (`--stat` is the
doc only); (b) privacy scan of the doc (paths, IPs, user/host names, key files) —
clean; (c) gate on the unchanged code — `bun run lint` clean (3255 files),
`bun run typecheck` clean. Full test suite and mutation not run: no code or test
changed, so there is nothing to mutate.

Executor behaviour: good — honoured the blocking precondition before writing code,
with evidence; it only failed to name its model id.

### Round 2

*— claude-opus-5-5, 2026-12-07*

**Verdict: REQUEST-CHANGES (still blocked on P0 — orchestrator).** `git diff HEAD~1`
is doc-only again ("Fix round 1" note); no code, so no mutation is possible.

1. **P0 still unmet (verified).** `git branch -a --contains feat/model-providers-s3b`
   → only `feat/model-providers-s3b`. Unchanged from round 1; fixing it is the
   orchestrator's merge step, as the note says.
2. **LOW — wrong "correction" of a plan cite.** The note says
   `LoweredProvider.hasKey` is at `config/src/providers.ts:84` "not `:96`". On
   s3b, `:84` is `AliasKey.hasKey: boolean` (interface at `:82`); `LoweredProvider`
   (`:88`) has `hasKey?: boolean` at `:96`. So the plan's cite was right, and the field
   is OPTIONAL. Reconciling the plan after the merge must use `:96` and treat
   `undefined` correctly.

Gate: `bun run lint` clean (3255 files), `bun run typecheck` clean. Privacy scan
of the new lines: clean.

### Fix round 2

*— rits/deepseek-ai/DeepSeek-V4.1-Flash-1017 (harness alias `deepseek`), 2026-12-07*

**No code: P0 is still unmet; the one actionable finding was LOW and is fixed.**
Re-verified at HEAD `b81129f9`, `main` `ac9f15c2` (main moved since round 1):

```
$ git merge-base --is-ancestor feat/model-providers-s3b HEAD && echo MERGED || echo NOTmerged
NOTmerged
$ git merge-base --is-ancestor feat/model-providers-s3b main && echo merged || echo NOTmerged
NOTmerged
$ ls packages/providers/src/list-models.ts
No such file or directory
$ git merge-tree <base> main abe4ca65 | grep -c '^<<<<<<<'
0            # still merges into the CURRENT main with no conflict markers
```

**LOW (round 2, #2) — wrong cite correction: FIXED (doc-only).** Re-matched
against `feat/model-providers-s3b` `abe4ca65`: `AliasKey.hasKey: boolean` at
`config/src/providers.ts:84` (interface `:82`), `LoweredProvider` at `:88` with
`readonly hasKey?: boolean` at `:96` — so the plan's `l.96` was right, and the
field is optional. The false sentence in the "Fix round 1" note is corrected
above. Red-before-green for a doc fix = the wrong text on disk (shown by
`git show HEAD:docs/feat/model-providers-s2.md` before this edit) vs the corrected
text now; no mutation applies, and no code or test changed, so there is nothing to
make fail/pass and no test to run. Mitigation for the optional field, for the
executor that resumes: treat `hasKey === false` as "no key", `undefined` as
"unknown, do not claim one" (the plan's own wording, l.87-89, already says this).

Not started: any partial slice. Every file in *Files* either extends S3b's
`list-models.ts` / config `providerKeys` or consumes them (step 1's
`session/models` shape carries the per-id facts parsed from S3b's parsers), so a slice now would be a second, conflicting
half-plan — and the plan forbids a second `list-models.ts` (S3-A).

**Decision needed (orchestrator):** drop the measure above into the merge step —
`s3b` (`abe4ca65`) merges into `main` (`ac9f15c2`) with no conflict markers —
then `bun run protocol:bump` + full `bun run check`, merge `main` into this
branch, re-dispatch Execution. No test, mutation or gate was run here: nothing
executable changed. Privacy scan of the new lines: clean (no IP, host, user or
key path).

### Round 3

*— claude-opus-5-5, 2026-12-07*

**Verdict: REQUEST-CHANGES (still blocked on P0 — orchestrator).** `git diff HEAD~1`
is doc-only; no mutation is possible.

1. **Round-2 LOW (hasKey cite): FIXED.** l.443-446 now say `:96`, optional, `:84` =
   `AliasKey`; matches s3b (`git grep hasKey feat/model-providers-s3b`).
2. **P0 still unmet (verified):** `git branch -a --contains feat/model-providers-s3b`
   → only s3b itself.
3. **NIT — unsupported claim.** "Fix round 2" says the plan's l.87-89 already
   defines `hasKey === undefined` as "unknown, do not claim one"; l.87-89 only cite
   the field's location. When the plan is reconciled after the merge, write that
   rule into Design.

Gate: `bun run lint` clean (3255 files), `bun run typecheck` clean. Privacy: the
`rits/…` signature already appears throughout `main`, so nothing new.
