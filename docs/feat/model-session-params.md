# feat/model-session-params — per-session model parameters (model-providers S5)

> **Status:** implementation (APPROVED — slice S5a executes on this branch)
> **Branch:** `feat/model-session-params` (S5a); S5b `feat/model-session-params-b`, S5c `feat/model-session-params-c` (each copies its section below into its own doc when its branch opens)
> **Size:** L → SPLIT into S5a (M) · S5b (L) · S5c (M) · **Blast:** load-bearing · **Suited:** strong model executes each slice; mandatory fresh-context Review red-teaming AGENTS §7 persistence + "pod is not trusted"
> **Changelog:** `changelog.d/model-session-params.added.md` (S5a: the three config keys) · S5c adds `changelog.d/model-session-params-c.added.md` (the picker's Parameters page). S5b is not user-visible alone: none.

## Context

*— claude-opus-5-5, 2026-12-07*

Owner slice S5 «parameters» of feat/model-providers (brief P11, P12, P12-Q1..Q5,
all 2026-12-07, BINDING). From the Model|Profile picker, the **model in use**
opens a detail page (variant B: a page pushed inside the sheet on the phone; the
detail replaces the list in the TUI panel) with values that hold **for this
session only**: context window, max output tokens, temperature, top P, reasoning
effort, images on/off. Owner rules:

- **Only the model in use** opens Parameters (Q1); the **Profile tab opens no
  detail** (Q4).
- Overrides are keyed by **session + model** (Q2): switching away and back
  restores that model's values; another model starts from the config.
- `temperature`, `topP`, `reasoningEffort` are ALSO new keys of a config
  **model entry** (Q3). «Reset» returns to the config value; absent = «Server
  default» = send nothing.
- The picker **never writes `config.jsonc`**. Not overridable: server URL, keys,
  `apiKeyCommand`, hooks, permissions (shown read-only/absent) — so the phone can
  edit every overridable field: none runs anything on the host.
- Context window is capped by what the server really loaded (S2 discovery):
  only lower.
- An overridden value is marked by the WORD «session» (never colour only) with
  «Reset»; overrides **survive resume/reopen** through a new session-log entry
  that is **NON-critical** (Q5): an older build skips it, resumes on config
  values, keeps the line.
- Persistence per AGENTS §7: laptop + `serve` daemon write it; a pod never.
- Phone/Mac parity.

Mockup texts the UI must carry (`.tentacle/mockups/session-params/`, index +
`terminale.inline.html` + `phone-b.inline.html`): list row «Parameters · N
session ›» under the current model only; page head «‹ Model», alias, `id ·
provider`, «This session only»; bands Limits / Sampling / Model / From config;
a number is a free field with its range written; a choice is a segmented control
(Server · Off · Low · Medium · High); yes/no is a switch; out of range →
«Not applied. <reason>» under the row, value unchanged; at the cap «the most»
(«Home loaded it with 65,536 — the most»); unsupported → disabled WITH the reason
(«gemma3:12b does not reason — home says so»), a server that says nothing leaves
it enabled; locked rows (server, key «None» / «From a command»); footer «Reset
all (N)» · «Kept with this session — also after resume.» · «config.jsonc is
never written.»; status «qwen · 2 session params» (phone chat subtitle + a
Session-info row; TUI the line above the input «─ qwen · 2 session params ─»).
TUI keys: **→** on the current row opens, **esc** back, **enter** edits (a number
is typed, a choice cycles), **⌫** returns that row to the config.

**Repro** (2026-12-07, this worktree = main @ 50e693a6) — the capability is absent:

```
$ rg -c "temperature|topP|reasoningEffort" packages/config/src/schema.ts || echo 0
0
$ rg -c "set_model_params|model_params" packages/protocol/src || echo 0
0
$ rg -c "top_p" packages/providers/src || echo 0
0
```

## Implementation

*— claude-opus-5-5, 2026-12-07*

**APPROVED** (owner delegated the details, brief P12; no choice below weakens an
AGENTS §7 trust rule — the pod rule is tightened, see D9).

### Load-bearing assumption

**Every main-model request of a worker/`serve` session goes through ONE
per-session seam, the `LiveModelSwitch`, which knows the selected target and can
rewrite the request and the window — so overrides apply in one place, without a
second send path.** Proof: `createModelSwitch` returns the agent's provider whose
`stream` is `(request) => target.provider.stream(request)`
(`packages/cli/src/model-provider.ts:242`), its window is
`contextWindow: () => target.contextWindow` (`:253`), its output cap
`maxOutputTokens` reads the target (`:247-249`), and `select()` moves the target
(`:257-289`). The daemon keeps one switch per hosted session
(`packages/daemon/src/session-host.ts:2332`, replaced on a rebuild at
`:2404-2408`). A pod session has NO switch (`switchingUnavailable`,
`session-host.ts:2333-2334`; protocol comment `packages/protocol/src/session.ts:2137-2140`).

### Preconditions

- P1 Request fields reach both wires: `ChatRequest.temperature/maxTokens/reasoning`
  (`packages/core/src/model.ts:308-324`); openai `payload.temperature`,
  `max_tokens`, reasoning-off switches (`packages/providers/src/openai-provider.ts:720-733`)
  with a one-shot retry when a server refuses them (`:464`); anthropic
  `temperature` and `max_tokens` (`packages/providers/src/anthropic-provider.ts:642-656`,
  `:676`). No `top_p` anywhere (Repro). Anthropic has no reasoning control today.
- P2 Per-model provider defaults already flow from config into the factory:
  `create({… maxTokens, maxImageBytes, images })` (`model-provider.ts:161-170`,
  `:179-188`), options type `packages/providers/src/select-provider.ts:30-49`.
- P3 Config model entry = `ProviderModelSchema` (`packages/config/src/schema.ts:361-373`,
  `.strict()`), lowered to an old-shape entry by `lowerAlias`
  (`packages/config/src/providers.ts:417-440`); `ModelEntrySchema` derives from
  `ModelConfigSchema` (`schema.ts:128-133`, strict `:117`).
- P4 Discovery facts per id: `ModelFact {contextWindow?, images?}`
  (`packages/providers/src/list-models.ts:32-37`) — `false` images is a real
  answer; there is NO reasoning fact yet (Ollama `/api/show` capabilities is
  already read for vision, `list-models.ts:178-214`).
- P5 The exact precedent for a session switch persisted in the log:
  `capabilities` — NON-critical entry, whole state, last of a segment wins,
  re-logged after a `base` (`packages/protocol/src/session-log.ts:208-221`,
  table `:609-631`); written by `SessionLog.capabilities`
  (`packages/daemon/src/session-log.ts:191-197`) at each change then
  `persist()` (`packages/daemon/src/hosted-session.ts:4627-4636`); folded by
  `lastCapabilities` (`packages/daemon/src/session-log-file.ts:505-518`) for the
  laptop load (`packages/daemon/src/session-log-store.ts:1404`) and the `serve`
  reload through the sidecar's entry (`packages/daemon/src/daemon-state-file.ts:707`,
  then `session-host.ts:2003`); seeded on create by `session/open`
  `capabilities` (`packages/protocol/src/session.ts:2040-2045`) and returned in
  `OpenResult` (`:2095-2100`); laptop resume passes the record's value
  (`packages/cli/src/local-runtime.ts:1519-1528`), and a value only the laptop's
  own worker may take is guarded by `deps.keepArtifacts` (`:1526`).
- P6 Adding a NON-critical log type, a method, a display update and optional
  fields needs no `PROTOCOL_VERSION` bump (`session-log.ts:12-18`; AGENTS §7
  forward-compat). **No `protocol.d/` note.**
- P7 Model selection itself is NOT persisted (`session.ts:2141`): after resume
  the session is on its start model — whose key's overrides then apply.
- P8 Handlers hold no lock (`packages/daemon/src/connection.ts:525-550`); the
  new one follows (AGENTS §7 "don't serialize the RPC peer").

### Design

**Slicing (L → three merges, in order):**

- **S5a — config keys + wire (M, cross-module).** New model-entry keys and
  their effect on requests. No protocol, no persistence.
- **S5b — session overrides engine (L, load-bearing).** Protocol method +
  update + log entry, daemon apply/persist/reload, client API, laptop
  persistence/resume. Not user-visible alone (no UI).
- **S5c — the Parameters page (M, cross-module).** TUI panel detail + phone
  page + status line, on S5b's client API. Parity in one merge.

**D1 (S5a) config keys.** `ProviderModelSchema` gains `temperature`
(number 0–2), `topP` (number 0–1), `reasoningEffort` (`"off"|"low"|"medium"|"high"`),
all optional; absent = send nothing. Model entry only (owner Q3), not provider
level. Also added to `ModelConfigSchema` (so `ModelEntryConfig` carries them
through `lowerAlias`; an old-shape file may use them too — harmless, documented
under the new shape only). `key-docs.ts` documents them; `config migrate`
passes them through untouched.

**D2 (S5a) provider defaults.** `CreateModelProviderOptions` gains
`temperature?`, `topP?`, `reasoningEffort?` (like `maxTokens`, P2). Each
provider sends `req.X ?? default` — the request wins (this is how S5b's session
value overrides the config's). `ChatRequest` gains `topP?` and
`reasoningEffort?: "off"|"low"|"medium"|"high"`; the voice turn's
`reasoning: "off"` (`model.ts:324`) still wins over any effort.
Wire mapping: openai-compatible `top_p`, `reasoning_effort: <level>`; `off` =
the existing two switches (`openai-provider.ts:726-729`), and any refused field
rides the existing one-shot retry (`:464`, F9) — extended to drop `top_p` /
`reasoning_effort` too. Anthropic: `top_p`; effort per the CURRENT Messages API
(executor confirms the exact field via the `claude-api` skill before coding —
the one unverified point here); `off` = no thinking requested; a 400 naming
the field → one retry without it, never a failed turn. **Pods:** the provider
lives on the laptop (`ProxyModelProvider`, AGENTS §7), so a pod's model call
gets the laptop's config defaults with NO wire change; `WireChatRequestSchema`
(`packages/protocol/src/model.ts:90-94`) is untouched in S5a.
`createModelSwitch` and `providers.forEntry` pass the entry's values (model
entries only; a discovered id without an alias has none).

**D3 (S5b) the key.** Pure `modelParamsKey(target)` in a new
`packages/core/src/model-params.ts`: `a:<alias>` for an alias (also the start
model when `mainEntry` is set), `d:<provider>/<id>` for a discovered pick or a
start whose `{provider,id}` is known, `s:<profile>` otherwise (a start model
with no alias and no known pair — scoped by profile so a profile switch never
leaks values to another model). Alias names cannot contain `/` or `:`
(`MODEL_NAME`, `schema.ts:138`), so keys never collide.

**D4 (S5b) the state.** `ModelParamOverrides = {contextWindow?, maxTokens?,
temperature?, topP?, reasoningEffort?: "server"|"off"|"low"|"medium"|"high",
images?}` — `"server"` is an explicit «Server default» (send nothing even if the
config has a value). Session state = `Record<key, ModelParamOverrides>`, at most
32 keys; an empty overrides object deletes its key. Lives on the
`HostedSession` (NOT the switch: a profile rebuild replaces the switch,
`session-host.ts:2404-2408`) and is handed to every switch built for it as a
`paramsFor(key)` callback.

**D5 (S5b) apply, in the switch.** The switch's `stream` wraps the request:
`temperature`/`topP`/`reasoningEffort` from the override when set (`"server"`
→ the field is set to an explicit "omit" so the provider's config default is
NOT used — `ChatRequest` carries `null` for omit); `maxTokens` =
`min(req.maxTokens ?? o.maxTokens, o.maxTokens)`; `contextWindow()` =
`min(o.contextWindow, target.contextWindow)`; `maxOutputTokens` = override ??
target's. `images` → the switch selects a provider built with `images`
overridden (same `create` path, cached per target+flag). Main agent only:
sub-agents and the title model keep their own config (they have their own
model settings).

**D6 (S5b) validation (daemon, the truth; clients only pre-check).**
`contextWindow` integer > 0 and ≤ cap, cap = the server-loaded window when
known (discovery fact / `serverContextWindow()`), else the config window;
`maxTokens` integer > 0 and ≤ the effective window; `temperature` 0–2; `topP`
0–1; `reasoningEffort` other than server/off refused when the server says the
model does not reason (new optional `ModelFact.reasoning`, from Ollama
`capabilities` containing `thinking`; absent = unknown = allowed); `images:true`
refused when the fact says `images:false`. A refusal is `InvalidParams` with the
mockup's reason text; nothing changes. A stored value that a server now caps
lower is kept and applied as the min — the view says so (never silently
rewritten).

**D7 (S5b) protocol (additive, no bump).**
- `session/model_params {sessionId}` → `ModelParamsView` of the model in use:
  `{key, model: {alias?, id, provider?}, overrides, config: {contextWindow,
  maxTokens?, temperature?, topP?, reasoningEffort?, images?}, limits:
  {contextWindowMax, loadedBy?: "server"|"config", reasoning?: false,
  images?: false}, locked: {server: string /* provider name, never a URL */,
  key: "none"|"env"|"command"|"literal"}}` — names only, never a URL or key
  (like `session/models`, `session.ts:2140`).
- `session/set_model_params {sessionId, key, set}` where `set` is a partial
  overrides object, `null` per field = reset that field, `set: null` = reset
  all. `key` must equal the current model's key, else `InvalidParams` «the model
  changed — open Parameters again» (closes the race with a concurrent
  `set_model` from another client). Refused mid-turn (`assertIdle`, like
  `setModel` `session-host.ts:2336`) and on a session with no switch. Returns
  the new view.
- Display update `model_params {view}` (`UPDATE_CLASS` display) to every
  attachment on a change AND after `set_model`/`set_profile` (the key changed:
  the count in the status line follows). Reverse mapping in `client/mapping.ts`.
- `session/open` gains `modelParams?` (seed for a CREATED session, ignored
  otherwise — exactly like `capabilities`) and `OpenResult` gains
  `modelParams?: ModelParamsView` (absent = older daemon or no switch: the
  client hides Parameters).

**D8 (S5b) persistence (AGENTS §7).** New log entry `model_params
{params: Record<key, overrides>}` — NON-critical (owner Q5), whole state, last
of a segment wins, re-logged after a `base` when non-empty, written by the
hosting daemon at each change then `persist()` (P5's exact path). Folded by
`lastModelParams` for the laptop load AND the `serve` reload through the
sidecar's entry. `serve` writes it (its own log); the laptop writes it from its
worker's `session/log` like every validated entry; a pod daemon persists
nothing (unchanged). A `/clear` fork is built from messages only — it carries
none; the continuing session keeps its own. Resume seeds `session/open
{modelParams}` from the record **only into the laptop's own worker**
(`keepArtifacts` guard, `local-runtime.ts:1526`); the daemon re-validates the
seed against its own config (an invalid field is dropped with ONE grey notice,
never fails the open).

**D9 (S5b) pod rule (tightens §7).** A pod daemon has no switch, so it never
emits `model_params`; but a hostile pod could put one in its `session/log`. The
laptop's validated reader **drops `model_params` entries from any session not
hosted by its own worker** before writing `<uid>.jsonl`, so pod-supplied
history can never seed the laptop's model calls on a later resume. The client
refuses Parameters on a pod session before sending (like `/profile`,
`session.ts:2257-2259`).

**D10 (S5c) UI.** Pure view-model `packages/tui/src/model-params-view.ts`
(rows, ranges, «session» marks, disabled reasons, «Reset all (N)», the status
text «<alias> · N session params») + key routing in a pure module; `ModelSheet`
/ the Model|Profile panel only render. TUI: **→** on the current row only, esc,
enter, ⌫ (mockup). Phone: `apps/mobile/src/screens/ModelSheet.tsx` pushes the
page (variant B, bands Limits / Sampling / Model / From config), a free numeric
field with the range, segmented effort, switch for images, «Not applied.»
line; chat subtitle + Session-info row. New kit pieces the mockup marks «nuovo»
(switch, in-row field, band-on-sheet) are added to the app, not invented
per-screen. Offline / mid-turn → the row is inert with the standard
empty-action words (P10c).

#### Orchestrator decisions (owner delegated; recommended option taken)

- OD1 Split S5a/S5b/S5c as above (L, honest).
- OD2 Overrides apply to the main agent only, not sub-agents/title.
- OD3 Key scheme D3 (alias / provider+id / profile-scoped start).
- OD4 `reasoningEffort` levels `off|low|medium|high` (+ session `server`); no
  token-budget knob.
- OD5 `key` echoed in `set_model_params` (race refusal) rather than "applies to
  whatever is current".
- OD6 Stored-but-now-over-cap values are kept and applied as the min, shown,
  not rewritten.
- OD7 Seed only into the laptop's own worker; drop pod-hosted `model_params`
  entries at the laptop reader (D9).
- OD8 Context window floor = > 0 (the mockup's range); no extra floor.

### Files

S5a: `packages/config/src/schema.ts` · `providers.ts` (`lowerAlias`) ·
`key-docs.ts` · `packages/core/src/model.ts` (`ChatRequest.topP`,
`reasoningEffort`) · `packages/providers/src/select-provider.ts` ·
`openai-provider.ts` · `anthropic-provider.ts` · `packages/cli/src/model-provider.ts`
(+ the base-provider build in `wiring.ts`) · tests · `changelog.d/model-session-params.added.md`.

S5b: `packages/protocol/src/{session.ts,methods.ts,updates.ts,session-log.ts}` ·
`packages/providers/src/list-models.ts` (`reasoning` fact) · `packages/core/src/model-params.ts`
(new, pure: key, validation, merge) · `packages/daemon/src/{session-log.ts,session-log-file.ts,
session-log-store.ts,daemon-state-file.ts,hosted-session.ts,session-host.ts,connection.ts}` ·
`packages/cli/src/model-provider.ts` (switch wrap) · `packages/client/src/{remote-client.ts,mapping.ts}`
(+ the session/log reader filter, D9) · `packages/cli/src/local-runtime.ts` (seed) · tests.

S5c: `packages/tui/src/model-params-view.ts` (new) · the Model|Profile panel
component + its key module · status line · `apps/mobile/src/screens/ModelSheet.tsx`
+ page component + `ui/` switch · Session-info row · tests ·
`changelog.d/model-session-params-c.added.md`.

### Failure modes

- **Server refuses a field** (`top_p`, `reasoning_effort`, anthropic effort):
  one retry without it (existing F9 shape); the turn never fails on it.
- **Out of range / unsupported** at set: `InvalidParams` with the reason, state
  unchanged; the UI shows «Not applied. …».
- **Race: model switched by another client** between opening and setting: key
  mismatch → refused, the page reloads the view.
- **Mid-turn set**: refused (`TurnInProgress`), like `/model`.
- **Disconnect after set, before the update**: the reply or the next
  `OpenResult` on re-attach carries the view (snapshot, like capabilities F5).
- **Crash before the write lands** (`serve`): that one change is lost; the
  reload restores the last paired entry (P5's F6 behaviour).
- **Older build reads the log**: skips the non-critical entry, resumes on
  config values, keeps the line (owner Q5).
- **Older daemon**: `OpenResult.modelParams` absent → Parameters hidden; an
  older client ignores the display update (unsupported once).
- **Alias removed from config / provider gone**: its key stays in the map
  (harmless, restored if it comes back); never applied to another model.
- **Server now loads a smaller window**: min applied, view says «the most».
- **Pod**: no switch → refused; a forged pod entry is dropped at the laptop
  reader (D9); config defaults still apply to pod calls laptop-side (D2).
- **Empty `set` / no-op**: idempotent, no log entry, no update.
- **Profile switch**: new switch gets the same `paramsFor`; key may change
  (D3), update emitted.

### Tests

Red before green for each (§9), mutation-checked where marked (M).

S5a
- config: the three keys parse; out-of-range and unknown effort refused with a
  clear error; `lowerAlias` carries them (`packages/config/test/`).
- providers (injected `fetch`): openai payload has `temperature`/`top_p`/
  `reasoning_effort` from config defaults; request value wins over default;
  `off` = the two switches; absent = field absent (M: drop the `??` → fails);
  a 400 on `top_p` retries once without it; anthropic `top_p` + effort field.
- switch: `forEntry` passes the entry's defaults.

S5b
- pure `model-params.ts`: key scheme incl. profile-scoped start and the
  no-collision property; validation table (each boundary in/out); merge with
  `null` reset.
- daemon (fake provider spying on `ChatRequest`): set → next request carries
  the override; switch away → config value; switch back → override again (Q2,
  M); `contextWindow()` min; `"server"` sends nothing even with a config value;
  key mismatch refused; mid-turn refused; pod session (no switch) refused.
- persistence: set → log has `model_params` whole state; after `base`
  re-logged; `serve` restart restores via sidecar entry; a tail entry after
  `logHead` ignored; laptop load folds the last; resume seeds the worker only
  (hop/pod: not seeded, M); `LOG_ENTRY_CRITICAL.model_params === false`; an
  unknown-type reader skips it.
- D9: a pod session's `session/log` containing `model_params` → laptop file
  lacks it (M: remove the filter → test fails).
- protocol: schemas strip unknown fields; `json-schema` drift test regenerated.

S5c
- view-model unit tests (marks, ranges, disabled reasons, «Reset all (N)»,
  status text); TUI `ink-testing-library` frames: → opens only on the current
  row, esc back, ⌫ resets, «Not applied.» line; phone component test of the
  page and the subtitle.

## Execution

*— glm-5.3, 2026-12-07*

**Slice: S5a only** (config keys + provider wire) on `feat/model-session-params`;
S5b/S5c were not started.

**Load-bearing check re-run (before any edit):** the `LiveModelSwitch` exists and
is the single per-session seam — `createModelSwitch` at
`packages/cli/src/model-provider.ts:211`, `stream` = the target's provider,
`contextWindow: () => target.contextWindow` at `:253`, one switch per hosted
session (`daemon/src/session-host.ts`). Assumption **holds** (line numbers
shifted by earlier merges; the shape is unchanged). The Context Repro also holds
on the base commit: `rg -c "temperature|topP|reasoningEffort"
packages/config/src/schema.ts` → 0, `rg -c top_p packages/providers/src` → 0.

**As built (dependency order):**

1. `core/src/model.ts`: `ReasoningEffort` type; `ChatRequest.topP`,
   `reasoningEffort` (the voice turn's `reasoning: "off"` still wins).
2. `config/src/schema.ts`: the three optional keys on `ModelConfigSchema` and
   `ProviderModelSchema` (`temperature` 0–2, `topP` 0–1, `reasoningEffort`
   enum); `providers.ts` `lowerAlias` carries them from the model entry only.
3. `config/src/{models.ts,resolve.ts,load.ts}`: they reach `ResolvedModel`
   (`models.*` inherits the main value in the old shape, like `maxTokens`;
   a new-shape alias inherits nothing) and `ResolvedConfig`/`TentacleConfig`.
   **Drift from the plan's file list** (not named, but required: without them
   the schema key never reaches `providers.forEntry`/`forId`).
4. `config/src/key-docs.ts`: nine entries (main, old-shape entry, provider
   model alias); `bun run docs:config` regenerated
   `docs/guide/configuration.md` (T4 gate).
5. `providers/src/select-provider.ts`: `CreateModelProviderOptions` gains the
   three; both provider configs take them as DEFAULTS (`req.X ?? default`).
6. `providers/src/openai-provider.ts`: `temperature`, `top_p`,
   `reasoning_effort` (`off` = the existing two switches). A 400 with
   `top_p`/`reasoning_effort` present costs ONE retry without them, latched only
   when it succeeds (F9's rule); the voice-switch retry and the echo retry keep
   their order.
7. `providers/src/anthropic-provider.ts`: `temperature`, `top_p` and
   `output_config: {effort}` (`off` = request no reasoning, i.e. nothing; today
   the provider never requested thinking). A 400 costs one retry without
   `top_p`/`output_config`, latched when it succeeds. `countTokens` strips the
   generation-only fields (`top_p`, `output_config`) like it already stripped
   `temperature`.
8. `cli/src/model-provider.ts`: `forEntry`, `forId` and `configuredModelProvider`
   pass the values into the factory.
9. `changelog.d/model-session-params.added.md`.

**Anthropic effort field — the plan's one unverified point.** The `claude-api`
skill named in D2 is not available in this executor's environment; the field
was taken as the CURRENT Messages API's `output_config.effort`
(`low|medium|high`), and the 400-retry path is the backstop if that is wrong.
Verify against the live API once with a real key; a wrong field name costs one
retry per provider instance, never a failed turn.

**Tests (red before green).** New: `packages/config/test/model-sampling.test.ts`
(parse boundaries/refusals, alias carry, old-shape inheritance),
`packages/providers/test/model-sampling.test.ts` (defaults, request wins,
absent, `off`, 400 retries for both providers), plus two cases in
`packages/cli/test/models-providers.test.ts` (factory gets the values).
Mutations, each run and reverted (all showed the named test red):
- drop `?? defaults.temperature` → 2 red (defaults, retry-keeps-temperature).
- invent `?? 0.5` for `topP` → "unset sends nothing" red.
- `if (false)` for the retry guard → both 400 tests red.
- remove `lowerAlias`'s three spreads → "provider alias carries its values" red.
- `payload.output_config = undefined` → both Anthropic effort tests red.
- the resolved-carry step was itself red before it was fixed (`cfg.temperature`
  was `undefined` because `load.ts` rebuilds `TentacleConfig` explicitly; the
  final test was red on that assertion, then green).

**Gate.** Not run here (the orchestrator runs `bun run check`). Ran narrow:
`bun test packages/config/test` 691 pass / 0 fail; `bun test
packages/providers/test` 329 pass / 0 fail; the four cli/model test files + core
1697 pass / 0 fail; `biome check` on all 14 changed TS files clean.

### Fix round 1

*— claude-opus-5-5, 2026-12-07*

Both Review findings fixed, each with a red test on the buggy code and a
mutation that turns the new test red.

- **HIGH: the start model ignored its entry's sampling keys — TWO sites, not
  one.** (a) A new-shape alias start never goes through `withMainEntry`: it is
  mapped in `providers.ts` (`mainModel` → `file.model`), and that copy omitted
  the three keys — added. (b) The old-shape `--model <entry>` path does use
  `withMainEntry`, which kept the main values in `rest` and re-added only
  `maxTokens`/`maxImageBytes`/`images` — now strips and re-adds `temperature`/
  `topP`/`reasoningEffort` too (`models.ts`, `MainModelFields` gained the
  three). Red: the two new config tests failed (`undefined`, and `0.3` instead
  of the entry's `0.1`) plus the new `configuredModelProvider` test; green after.
  Mutation: delete the three re-adds in `withMainEntry` → 2 red; delete the
  three in `providers.ts` → the alias-start test red.
- **MEDIUM: any 400 latched "both newer fields refused" for the provider's
  lifetime.** Replaced the boolean with `SamplingDrop {topP, effort}`
  (`providers/src/sampling-fields.ts`): a 400 body that NAMES a field
  (`top_p` / `reasoning_effort`; `top_p` / `output_config`|`effort`) drops only
  that field and latches only that field when the retry succeeds; an UNNAMED
  400 drops both for the retry but latches neither, so the next turn tries the
  configured values again (one extra retry in that pathological case, never a
  silent permanent drop). The old "remembered" test now sends a body naming the
  field; two new tests per provider cover named-only and unnamed-no-latch. Red
  before green (4 failures); mutations: latch both unconditionally in either
  provider → 2 red each; drop both regardless of the name → 1 red each.

Tests: `bun test packages/config/test packages/providers/test
packages/cli/test/models-providers.test.ts packages/tools/test/anthropic-schemas.test.ts`
1050 pass / 0 fail. `biome check` clean on the 8 changed TS files. Gate left to
the orchestrator.

## Review

*— claude-opus-5-5, 2026-12-07*

**Verdict: REQUEST-CHANGES** (S5a, fresh context, `git diff main...HEAD`).

Gate: touched + package tests `bun test packages/providers/test packages/config/test packages/cli/test/models-providers.test.ts` 1043 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean. Mutation: `req.topP ?? defaults.topP` → `req.topP` in both providers → `providers/test/model-sampling.test.ts` 3 fail (reverted). Privacy: no owner IP/host/user/key path in the diff. No §7 invariant touched (no protocol, persistence, or pod-wire change; pod calls get the laptop's config defaults via `ProxyModelProvider`, as planned).

- **HIGH — the start model ignores its alias's sampling keys.** `withMainEntry` (`packages/config/src/models.ts:281-307`) replaces `maxTokens`/`maxImageBytes`/`images` with the entry's but never `temperature`/`topP`/`reasoningEffort`; the start model is built from those top-level fields (`packages/cli/src/wiring.ts:1015`, `engine-runtime.ts:142` → `configuredModelProvider`, `model-provider.ts:495-497`). Repro (`.tentacle/tmp/model-session-params/repro.ts`, `providers.home.models.qwen {temperature:0.3, topP:0.9, reasoningEffort:"off"}`, `"model":"qwen"`): `cfg.models.qwen` = `0.3 0.9 off`, `cfg.temperature/topP/reasoningEffort` = `undefined undefined undefined`. So with the new shape the session's first model sends nothing until a `/model qwen` round-trip. Opposite case: old shape + `--model <entry>` keeps the MAIN model's values (not stripped in `rest`), sending them to the entry's endpoint even if the entry sets other values. Tests miss it: they check `cfg.models.*` and `forEntry`, never the start provider. Fix: strip and re-add the three keys in `withMainEntry` like `maxTokens`; add a test on `configuredModelProvider(cfg, cfg.model)` for an alias start.
- **MEDIUM — any 400 permanently drops both newer fields.** `anthropic-provider.ts:502-516` and `openai-provider.ts:650-664` retry on ANY 400 when `top_p`/effort is present (the plan said only "a 400 naming the field") and latch `samplingRefused` for the provider's lifetime when the retry succeeds. Example 1: Anthropic models that refuse `temperature` + `top_p` together → the retry drops `top_p` AND `output_config.effort`, and the effort is silently gone for the rest of the daemon. Example 2: `reasoningEffort:"off"` on an endpoint that rejects `chat_template_kwargs` → `top_p` is also lost for good. No notice is shown, which is a silent drop of configured values. Fix: drop only the field the error names (as D9 does with `namesEchoField`), or don't latch an unnamed 400.


### Round 2

*— claude-opus-5-5, 2026-12-07*

**Verdict: PASS** (fix commit `86d96da4`, plus `f364ca8f`, which changes only a test).

- HIGH fixed: `withMainEntry` (`packages/config/src/models.ts:293-313`) now removes the main model's three sampling values and puts the entry's in their place. Repro now: start `0.3 0.9 off` (was `undefined ×3`). Mutation check: deleting the entry's `temperature` line makes config + cli tests fail 2/31; reverted.
- MEDIUM fixed: the retry now remembers a dropped field (`samplingRefused`) only when the 400 body names it (`namesSamplingFields`, openai `:756`, anthropic `:756`). An unnamed 400 drops both fields for that one retry and remembers neither. Mutation check: remembering `topP` without the name check makes 3 tests fail 3/13 (openai + anthropic unnamed, anthropic named-effort); reverted.
- Gate: `bun test packages/providers/test packages/config/test packages/cli/test/{models-providers,explain}.test.ts` passes 1093 / fails 0. `bun run lint` and `bun run typecheck` are clean.
- LOW (cost, not correctness): `reasoningEffort:"off"` on an OpenAI-compatible endpoint that refuses `chat_template_kwargs` gives a 400 that names neither field. The provider then never remembers the refusal, so every request pays one failed round-trip plus the retry. Worth remembering the refusal in a later slice.
