# fix/browser-tools-need-extension — offer the browser tools only where the extension's host is set up, and say why a group is missing

> **Status:** implementation (APPROVED — orchestrator decisions below, delegated by the owner)
> **Branch:** `fix/browser-tools-need-extension`
> **Type:** fix · **Size:** M · **Blast:** cross-module · **Suited:** Sonnet exec, Opus fresh-context review (touches `session/tools` wire + daemon capability projection)
> **Changelog:** `changelog.d/browser-tools-need-extension.changed.md`

## Context

*— claude-opus-5-5, 2026-12-07*

Owner, 2026-12-07 ~14:25: «se non è installato il plugin desktop/browser/ecc si
possono nascondere i tools al modello? così salviamo tokens» → «sì, apri il task
per il browser».

**Problem.** The desktop group is already right: each laptop host probes the
helper once and, when it is not offered, builds no toolset at all
(`packages/cli/src/serve.ts:729` `desktopLink.ready()`, `:732` toolset only when
`desktopOffer.offered`; the worker the same at `packages/cli/src/worker.ts:456`).
The browser group is not: both laptop hosts build the toolset unconditionally
(`serve.ts:720-721`, `worker.ts:439-440`) and every agent build registers its
ten `browser_*` tools whenever a toolset is passed
(`packages/cli/src/wiring.ts:1568-1577`). The only filter is default-off
(`wiring.ts:1598-1599` → `browserDefaultOff`, `packages/core/src/tool-groups.ts:69`;
projected out at `packages/agent/src/capabilities.ts:153`). So a user who turned
`tools.enabled.browser` on but never ran `tentacle browser setup` (or whose
setup is stale) sends the ten definitions on EVERY request — measured by the
orchestrator on name + description + schema: ~5.2k chars ≈ 1.4–1.5k tokens — and
the model can only call them to fail.

**Second half (debt).** `/tools` (TUI) and the phone's Tools sheet never say why
a group is absent: `docs/feat/desktop-control-d1.md:383` lists «`/tools` does
not yet say WHY `desktop` is missing» as debt. `session/tools` carries only
registered tools (`packages/protocol/src/tools.ts:43-45`), so an unregistered
group is simply invisible.

**Constraints.** Same rule on every host that registers the group (worker and
`serve`), never a pod (a pod passes no browser toolset and no port:
`worker.ts:96-97` / `serve.ts:305` comments, `session-host.ts:447-452`). Words in
neutral grey (the owner is colour-blind). Phone and Mac show the same reason for
a `serve` session. No protocol bump expected.

**Repro (code path, 2026-12-07).** Not a runtime bug, a missing gate; the
regression tests below are the repro. Evidence: `serve.ts:721`
`const browserTools = browserToolsetOf(browserLink);` has no condition, and
`wiring.ts:1568` registers whenever it is defined. The executor's first red
test (T1) on current `main` shows `browser_*` in the built tools with the
native host absent.

## Implementation

*— claude-opus-5-5, 2026-12-07*

### Load-bearing assumption

**There is ONE synchronous, spawn-free (macOS/Linux), Chrome-independent
detector of "set up": `browserHostState(env)`** (`packages/cli/src/browser-install.ts:381-401`),
whose `"installed"` is exactly `nativeHostInstalled` (`:365-372`) — the same
fact `browser/status` already uses as `manifestOk` (`packages/cli/src/browser-status.ts:45`)
and `linkState` maps to `not_installed` (`packages/browser/src/link-state.ts:25`).
It reads only files (`existsSync`, manifest contents), so it does NOT depend on
Chrome running: Chrome closed with the host set up is `installed` → tools stay
(`linkState` then says `not_running`, `link-state.ts:27`). On Windows it also runs
a synchronous `reg query` per present browser (`browser-install.ts:410-414`) —
acceptable once per agent build. No second detector is introduced.

### Preconditions

- Tools reach the model only if registered at the agent build
  (`wiring.ts:1568`); the prompt hint names a default-off group only when its
  tools are registered and on (`packages/agent/src/tool-groups-hint.ts:17-18`
  `isRegistered(name) && …`). So **not registering = zero tokens AND no hint**,
  with no change to the hint.
- Every agent build goes through the host's ONE `createAgent` factory: create
  (`packages/daemon/src/session-host.ts:2018`), reload paths (`:833`, `:869`),
  the no-session `/tools` listing (`:807`), the settings rebuild (`:2191`).
  serve's factory passes `browserTools` (`serve.ts:991-999`); the worker's
  passes `options.browser` (`worker.ts:139`).
- The session's browser availability signal is the attached port:
  `attachBrowser` at create when the host has one (`session-host.ts:2095-2096`);
  `capabilities.browser` is projected from it
  (`packages/daemon/src/hosted-session.ts:4418`, `mapping.ts:149-158`), and its
  `enabled` is computed from `disabledTools` only (`packages/core/src/capabilities.ts:53-55`)
  — so a port attached to a session whose tools are NOT registered would say
  «browser on» falsely. The gate must cover the projection too.
- `session/tools` result is a strip schema (`protocol/src/tools.ts:43`; AGENTS §7
  forward-compat): an added optional field is dropped by an older client.
- Desktop's not-offered reason is already known at host start
  (`packages/cli/src/desktop-link.ts:499` `"no helper installed"`, `:503`/`:531`
  `cannot start the helper at <path>`, `:443` `helper did not answer`) — it
  contains a path in one case, so it is mapped to fixed words, never forwarded.

### Orchestrator decisions

1. **Probe per agent build, not once at host start** (recommended over the
   desktop's once-per-host). The detector is a few file reads; per build means
   `tentacle browser setup` (or `remove`) while a daemon runs takes effect at
   the next NEW session with no restart and no silent state. A session keeps
   the set it was built with until it is rebuilt (a settings change re-probes;
   see failure modes). Desktop stays once-per-host (its probe spawns the helper;
   not in scope).
2. **"Set up" = `browserHostState(env) === "installed"`** — host files present
   and current. An extension removed from Chrome while the host files remain is
   NOT detectable without Chrome and stays "set up" (tools stay; a call reports
   the existing `extension_missing` state). Installed-but-Chrome-closed keeps
   the tools (macOS launches Chrome; on Windows/Linux the existing link error
   says Chrome is not running).
3. **Availability is derived from the built agent's registry**, the single
   source of truth: the hosted session treats the browser as available iff its
   current agent registered the `browser` group (and the host has a port). The
   port stays attached for `browser/status` (it already explains
   `not_installed`), but `capabilities.browser` and the `browser` capability op
   follow the derived flag.
4. **The reason is a free display field** on `session/tools`:
   `unavailable?: { group: line(64), reason: line(160) }[]` (max 8). Additive,
   optional, strip schema → **no `protocol.d/` note, no bump**;
   `schema:export` regenerates `protocol.json` on the branch.
5. **Words** (fixed, from the host-state enum — never a path):
   - browser `absent`: `extension not installed — run tentacle browser setup`
   - browser `stale`: `extension set up by an older build — run tentacle browser setup`
   - browser `no_browser`: `Chrome not found on this computer`
   - browser `unsupported`: `not supported on this system yet`
   - browser, session built before setup, host now `installed` (daemon-derived):
     `set up after this session started — start a new session`
   - desktop `no helper installed`: `helper not installed — run tentacle desktop setup`
   - desktop, any other not-offered reason: `helper not available — run tentacle desktop status`
   Rendered as one grey line per group (`<group>: <reason>`), TUI dim colour,
   phone `ter` — no red/green.

### Design

- **CLI (worker + serve).** Add `browserOffer(env): { offered: true } | { offered: false; reason: string }`
  in `browser-status.ts` beside `defaultBrowserLinkProbes`, reading
  `browserHostState` once and mapping the enum to decision 5's words. Each
  host's `createAgent` factory passes the browser toolset only when
  `browserOffer(...).offered` at that build (serve: the `browserTools` argument
  at `serve.ts:991-999`; worker: the `options.browser` spread at `worker.ts:139`
  reads a per-build check). Each host also hands its `SessionHost` a
  `unavailableGroups(): readonly { group; reason }[]`, computed live: the
  browser entry from `browserOffer` (when not offered), the desktop entry from
  the host-start `desktopOffer` (when not offered). A pod passes nothing.
- **Daemon.** `SessionHostOptions.unavailableGroups?` (new, optional).
  `HostedSession` keeps `browserRegistered` = its current agent's
  `builtinTools()` contains a `browser` group entry, set at create/reload and
  re-set at `updateSettings`; `toWireCapabilities(caps, port !== undefined && browserRegistered)`
  at every call site (`hosted-session.ts:4418`, `:4527`, `:4542`) and the op
  guard at `:4493` reads the same predicate. `tools()` and `newSessionTools()`
  return `toSessionTools(entries, unavailable)` where `unavailable` = the host's
  list filtered to groups NOT registered in this agent, plus — when the host has
  a port, the agent has no `browser` group and the host list has no browser
  entry — the daemon-derived «set up after this session started» line.
  `toSessionTools` (`mapping.ts:139`) gains the optional second argument.
- **Protocol.** `SessionToolsResultSchema` gains `unavailable` (decision 4);
  `schema:export`.
- **TUI.** `tools-panel.ts` (pure) gets the list and emits one dim row per
  entry after the groups; `commands/tools.ts` passes `result.unavailable`. No
  logic in the `.tsx`.
- **Phone.** `tools-view.ts` (pure) appends the same `<group>: <reason>` lines
  to the Built-in segment (bands with no switch, `dim: true`, or the
  `builtinsNote` — executor picks whichever renders without a switch and keeps
  `session-info.ts` as the one source of words if it projects builtins too).

### Files

1. `packages/protocol/src/tools.ts` (+ `bun run schema:export` → `packages/protocol/schema/protocol.json`)
2. `packages/daemon/src/mapping.ts` (`toSessionTools`), `packages/daemon/src/session-host.ts`
   (option + pass-through at create/reload/newSessionTools/updateSettings),
   `packages/daemon/src/hosted-session.ts` (`browserRegistered`, caps projection, op guard, `tools()`)
3. `packages/cli/src/browser-status.ts` (`browserOffer`), `packages/cli/src/serve.ts`,
   `packages/cli/src/worker.ts`
4. `packages/tui/src/tools-panel.ts`, `packages/tui/src/commands/tools.ts` (and `panel.ts` if `toolsPanel` signature carries it)
5. `apps/mobile/src/tools-view.ts` (+ `ToolsSheet.tsx` only if a new row kind needs drawing)
6. `changelog.d/browser-tools-need-extension.changed.md`

### Failure modes

- **Setup run while the daemon runs** → next new session (and the TUI's
  pre-session `/tools`) gets the group; an existing session shows «set up after
  this session started — start a new session». No restart, nothing silent.
- **`tentacle browser remove` while running** → new sessions drop the group;
  a live session keeps its tools until rebuilt and its calls fail with the
  existing link error (`not_installed`). Converges at the next session.
- **Extension removed in Chrome, host files kept** → undetectable offline;
  tools stay, a call reports `extension_missing` (existing words). Documented
  limit, not hidden.
- **Chrome closed** → `installed`, tools stay; macOS launches Chrome on call;
  Windows/Linux the existing `not_running` error.
- **Stale host (older build)** → not offered, reason names `setup`.
- **Settings rebuild flips registration** (setup/remove happened since) → the
  derived flag follows the new agent; the executor verifies a capabilities
  update is emitted on that path (if `updateSettings` does not already emit
  one, emit it) so no client keeps showing a browser switch that no longer
  exists.
- **Reload of a `serve` session** whose record has browser tools on but the
  host is no longer set up → not registered; `disabledTools` entries for absent
  tools are inert (projection only filters registered defs).
- **Detector throws** (unreadable manifest, `reg.exe` failure) → treated as not
  offered with the `absent`/`stale` words already produced by
  `browserHostState`; wrap in try → not offered, reason
  `extension state unreadable — run tentacle browser status`.
- **Version skew** → older client drops `unavailable` (shows nothing, as
  today); older daemon omits it. A pod daemon could send arbitrary
  `unavailable` text: bounded `line()`s, display only, no effect on any
  decision — no §7 trust rule weakened.
- **Sub-agents** → unchanged (children never get browser tools).

### Tests

Red first on current `main`, each on its property's assertion (§9):

- **T1 (cli, worker)** `workerSessionHost` with a fake/temp config dir where the
  native host is absent and `tools.enabled.browser: true`: the built session's
  `tools()` has NO `browser_*` and `unavailable` has
  `{group:"browser", reason:"extension not installed — run tentacle browser setup"}`.
  Red today (tools listed, no field). Twin with the host files written
  (`installed`): ten `browser_*` present, no browser entry. Mutation: make
  `browserOffer` always `offered` → T1 red.
- **T2 (cli, serve)** same pair through the serve factory/host (`startDaemon`
  test seam already used by serve tests).
- **T3 (daemon)** with an injected factory: agent without browser group + port
  attached ⇒ `capabilities.browser` absent and a `browser` capability op is
  `InvalidParams`; with the group ⇒ present. Mutation: project from the port
  alone → red.
- **T4 (daemon)** session built while not offered, host list then empty ⇒
  `tools().unavailable` has the «set up after this session started» line; a
  pod-style host (no port, no list) ⇒ no `unavailable`.
- **T5 (daemon/cli)** desktop not offered ⇒ `desktop: helper not installed —
  run tentacle desktop setup`; a «cannot start the helper at /x» reason ⇒ the
  generic words, and no path in the output.
- **T6 (agent)** hint: with the browser not registered the request's hint line
  does not name Browser (pins the precondition; expected green — it is a guard,
  not the fix; say so in Execution).
- **T7 (protocol)** `SessionToolsResultSchema` accepts and bounds `unavailable`;
  a control character / over-long reason is rejected; `json-schema.test.ts`
  green after `schema:export`.
- **T8 (tui)** `tools-panel` pure: given `unavailable`, the rows read
  `browser: extension not installed — run tentacle browser setup`, dim, after
  the groups; no row when empty.
- **T9 (mobile)** `tools-view` pure: the Built-in segment shows the same words,
  dimmed, no switch.

Gate: `bun run check` (lint baseline clean; five opt-in skips only).

## Execution

*— DeepSeek (first executor, stopped by the watchdog; the text below was signed
«claude-sonnet-4.5» by mistake), verified and finished by claude-opus-5-5, 2026-12-07*

**Load-bearing check first (passed).** `browserHostState(env)`
(`packages/cli/src/browser-install.ts:381-401`) reads only files (plus the
injected `reg.exe` on Windows) and returns `installed` iff the wrapper AND every
present browser's manifest are current — the same fact `nativeHostInstalled`
(`:365-372`) / `defaultBrowserLinkProbes.manifestOk` use. No second detector.

**As built, in dependency order.**

1. **protocol** (`packages/protocol/src/tools.ts`): `ToolGroupUnavailableSchema`
   (`group` `line(64)`, `reason` `line(160)`), `MAX_UNAVAILABLE_GROUPS = 8`, and
   `SessionToolsResultSchema.unavailable` (optional, `.max(8)`). Additive/optional
   ⇒ no `protocol.d/` note; `bun run schema:export` regenerated
   `packages/protocol/schema/protocol.json` (+26 lines).
2. **daemon**: `mapping.ts` — `toSessionTools(entries, unavailable = [])` (capped),
   `BROWSER_SET_UP_LATER`, and the pure `unavailableGroupsFor(entries, host, hostHasBrowser)`
   (host list minus registered groups, plus the derived line).
   `session-host.ts` — `SessionHostOptions.unavailableGroups?: () => readonly ToolGroupUnavailable[]`,
   passed to the hosted session (`hosted.unavailableGroups = …`) and used by
   `newSessionTools`. `hosted-session.ts` — `browserRegistered` (private, set at
   construction and in `swapAgent` from `builtinTools()`), the
   `browserAvailable` getter (`port AND registered`) used by `capabilities()`,
   the `browser` op guard and both `toWireCapabilities` sites; `tools()` returns
   `toSessionTools(entries, unavailableGroupsFor(...))`; `swapAgent` emits a
   `capabilities` update when the registration flipped on a host with a port.
3. **cli**: `browser-status.ts` gains `browserOffer(env)` (fixed words per host
   state, `try` → "extension state unreadable — run tentacle browser status") and
   `browserUnavailable`; `desktop-link.ts` gains `desktopUnavailable(offer)`
   (maps the link's own reason — which can name a path — to fixed words).
   `unavailable-groups.ts` (NEW, pure) composes the two. `worker.ts` gates
   `deps.browser` per build on the offer and passes `unavailableGroups`;
   `serve.ts` does the same in `reloadedHost`'s `createAgent` (per build) and
   passes the list; `ServeOptions.browserOffer` / `workerSessionHost.browserOffer`
   are injectable test seams.
4. **tui**: `toolsGroups(tools, phase, unavailable = [])` appends one dim
   (`off: true`) childless row per entry; `ToolsPanel.unavailable`, `toolsPanel(data, unavailable)`,
   `panels/tools.ts` (rows + the empty-note condition), `commands/tools.ts` passes
   `result.unavailable`. No logic in a `.tsx`.
5. **mobile**: `tools-view.ts` `unavailableBands` appended after the Built-in
   groups — a dim band, no switch, `detail`/`tools` null, search-filtered;
   `ToolsSheet.tsx` needed no change (such a band renders as one dimmed row).
6. `changelog.d/browser-tools-need-extension.changed.md`.

**Drift from the Implementation (and why).**

- One NEW pure file (`packages/cli/src/unavailable-groups.ts`) instead of the
  same ~8 lines inlined in both hosts: the words must be identical, and a shared
  pure function is the §7 shape.
- The offer is an injectable seam (`ServeOptions.browserOffer`,
  `workerSessionHost.browserOffer`): the plan's "temp config dir" repro depends
  on the CI machine's Chrome presence (`absent` vs `no_browser`), so the wiring
  tests inject the answer and the pure `browserOffer` is tested per state.
- Two existing daemon tests' rigs built an agent with NO browser group while
  attaching a port (`browser-switches.test.ts`): under D3 that is exactly the
  "session built before setup" case, so their rigs now register a no-op
  `browser_click` (a build made while offered). `browser-status.test.ts`'s
  worker rig injects `browserOffer: () => ({ offered: true })`. No assertion
  weakened.

**Tests (red before green / mutation).**

- New: `packages/protocol/test/tools.test.ts` (T7), `packages/daemon/test/browser-unavailable.test.ts`
  (T3/T4 + the swap emit), `packages/cli/test/browser-tools-need-extension.test.ts`
  (T1/T2/T5 + the offer per state + the throwing detector), `packages/tui/test/tools-panel.test.ts`
  (T8), `apps/mobile/test/tools-view.test.ts` (T9).
- Mutations run on the finished code (then reverted, suite green again):
  `browserOffer` → always `{offered:true}` → 2 unit assertions red (the two
  host tests inject the offer, so their own mutation follows); worker passes
  `deps.browser` unconditionally → "the worker … offered=false" red;
  `browserAvailable` → port alone → the daemon D3 test and the swap test red;
  drop the derived `BROWSER_SET_UP_LATER` push → T4 red; drop the TUI rows → T8
  red.
- T6 (agent hint unchanged) already holds: not registering means
  `isRegistered(name)` is false, so the hint names no browser tool; no change
  and no new test (guard, not the fix).
- **Unverified here:** `apps/mobile`'s own tests cannot run in this worktree
  (no `apps/mobile/node_modules`; CI installs with `--filter '!@tentacle/mobile'`).
  `apps/mobile/src/tools-view.ts` + its test were linted, not executed; verify
  with a mobile-enabled install (`bun test apps/mobile/test/tools-view.test.ts`).

**Resume verification (claude-opus-5-5, 2026-12-07).** Re-read the whole
production diff against the Design: matches it, including the reload path (the
one `SessionHost.build` assigns `attachBrowser` + `unavailableGroups` for create
AND reload, `session-host.ts:2118-2121`). Narrow suites: 107 pass / 0 fail over
`protocol/test/tools`, `protocol/test/json-schema`, `daemon/test/browser-unavailable`,
`daemon/test/browser-switches`, `daemon/test/mapping`, `cli/test/browser-tools-need-extension`,
`cli/test/browser-status`, `tui/test/tools-panel`. `bunx biome check` on every
changed file: clean. Mutations re-run by hand (each reverted, files back to
the same diffstat, suites green again) — each mutation restores the pre-fix
behaviour of one gate, so it doubles as the red-on-buggy-code evidence:

| mutation | red |
|---|---|
| M1 serve passes `browserTools` unconditionally | `serve … (T2) > browserOffer offered=false` |
| M2 worker spreads `deps.browser` unconditionally | `the worker: no set up, no tools (T1) > browserOffer offered=false` |
| M3 `browserAvailable` = port alone | `(D3) > a port with NO browser tools …`, `a swap to an agent WITH the group tells every client …` |
| M4 drop the derived `BROWSER_SET_UP_LATER` push | `built before setup, the host list now empty → the daemon-derived line` |
| M5 `browserOffer` always offered | `browserOffer: the words per host state (D2/D5)` |

Still unverified: `apps/mobile/test/tools-view.test.ts` fails to load here
(`Cannot find module '@tentacle/client'` from `session-info.ts` — no mobile
install in this worktree), and the simulator e2e gate was not run (the change
is the pure `tools-view.ts` projection; `ToolsSheet.tsx` untouched).

### Fix round 1

*— claude-opus-5-5, 2026-12-07*

**Gate red, reproduced.** `bun test packages/client/test/{upload,document-attach,attach-image}.test.ts`
→ 9 pass / 43 fail, every failure an `RpcError` «internal error» from
`session/open`. Exposing the peer's internals on one test connection named the
throw: `TypeError: this.config.tools.definitions is not a function` at
`Agent.builtinTools` (`packages/agent/src/agent.ts:1179`), through
`agentHasGroup` in the `HostedSession` constructor
(`hosted-session.ts:1472`). Root cause: the branch derived `browserRegistered`
at construction, but `SessionHost.build` calls `attachBrowser` only AFTER
(`session-host.ts:2117`) and only when the host has a browser — so every
session, including a pod/plain-daemon host that can never reach the browser,
had to build its agent's tool registry. The client rigs use a minimal agent
(`tools: {}`) precisely because they never run a tool; the eager read turned
that into a failed `session/open`. The rigs are not wrong about what those
tests need — the derivation was in the wrong place.

**Fix (product).** `browserRegistered` stays false until `attachBrowser` runs,
and that call derives it from the current agent's registry (the one point the
host knows it has a browser); `swapAgent` derives it only when a port is
attached. `browserAvailable` is still `port && registered`, so D3, the swap
emit and the derived `BROWSER_SET_UP_LATER` line are unchanged.

**Red before green.** New test `daemon/test/browser-unavailable.test.ts` >
"a host with no browser never reads the agent's tool registry" (opens and
swaps a session whose agent carries `tools: {}`). Red on the buggy code — the
same TypeError at construction — green after. Mutations (each reverted):
restore the constructor derivation → that test red; make `swapAgent` derive
unconditionally → its swap half red; drop the `attachBrowser` derivation →
"a port WITH the group" red. The three client files: 52 pass / 0 fail.

**Round-2 M1 (desktop words on Linux).** `desktopUnavailable(offer, platform)`
returns `not supported on this system yet` (the browser's `unsupported` words)
off darwin/win32, never `run tentacle desktop setup`, which refuses there;
`unavailableGroupsOf` threads an injectable platform. New Linux test covers
both entry points; mutation: remove the platform guard → red.

**Round-2 M2 (TUI wiring untested).** New App-level test in
`tui/test/tools-panel-app.test.tsx` drives `/tools` with `tools()` returning
`unavailable` and asserts the row renders. Mutation: `toolsPanel(result.tools)`
in `commands/tools.ts:21` → red. No production change was needed there.

**Gate.** Full `bun run test` in this worktree: 25372 pass / 24 skip / 0 fail
(an earlier run under a load average of ~9 had 3 `docker/test/ssh-dialer`
timeouts — that file passes 24/24 alone and is untouched here). `bunx biome
check` on the six changed files: clean.

### Fix round 2 — gate (test-env leak, not product)

*— deepseek, 2026-12-07*

**Gate red, reproduced.** The whole gate failure list (`args`, `tui-version-option`,
`voice-tui-config`, `logs-watch`, …) showed one line: `main exited 1: [config
error] "home" is a provider name, and TENTACLE_PROVIDER changes its server`.
Each file passed alone. Two files in ONE process reproduced it:
`bun test packages/cli/test/config-main.test.ts packages/cli/test/args.test.ts`
→ `args` fails with that exact config error. Root cause, test-only:
`config-main.test.ts:357` restored with `process.env.TENTACLE_PROVIDER =
undefined`, which stores the STRING `"undefined"` (Bun), so the next file in
that worker sees a truthy `TENTACLE_PROVIDER` and every provider-name main
refuses. The branch's new test file changed the worker scheduling and exposed
a pre-existing leak.

**Fix (test only).** Capture the previous value, and unset with a computed
`delete` (same biome-clean pattern as `connect-resume-main.test.ts:87`).
No production file touched.

**Red before green.** The two-file command above: red before, 77 pass / 0 fail
after; `config-main` + `logs-watch` 64 pass; six affected files together: 102
pass / 0 fail; `bunx biome check packages/cli/test/config-main.test.ts` clean.

Still leaking (pre-existing, not in this failure set, left alone):
`process.env.TENTACLE_MODEL_API_KEY = undefined` at `main.test.ts:119` and
`ps-dispatch.test.ts:32`.

### Sync with main 2026-12-07

*— claude-sonnet-5-5, 2026-12-07*

`git merge main` (main at `a61a365b`), three conflicts:

- `packages/cli/src/serve.ts` (`reloadedHost` call and signature): both sides
  appended a trailing parameter. Both kept: `desktopOffer` (this task), then
  `sensors` (mobile-sensors-daemon-store).
- `packages/cli/test/config-main.test.ts`: both sides fixed the same
  `TENTACLE_PROVIDER` restore leak. Took main's shorter `Reflect.deleteProperty`
  form and its comment.
- `packages/protocol/schema/protocol.json`: generated. Took main's, then
  `bun run protocol:bump` (no notes, `PROTOCOL_VERSION` stays 36).

Gate: `bun run check` green — typecheck and lint clean; 25570 pass, 24 skip,
0 fail (25594 tests, 1762 files).

## Review

*— claude-opus-5-5, 2026-12-07* (fresh context; same model family as the plan's author, a different one from the executor)

**Verdict: APPROVE** — no HIGH/MEDIUM finding on `git diff main...HEAD`.

**Gate.** Touched files: 81 pass / 0 fail (7 files: cli browser-status + need-extension, daemon browser-switches + browser-unavailable, protocol tools + json-schema, tui tools-panel); `apps/mobile/test/tools-view.test.ts` 24 pass (it loads here now). `bun run lint` clean; `bun run typecheck` clean (all four projects). Full `bun run test` in this worktree: 25320 pass / 49 fail / 24 skip. All 49 fails are blob/attachment upload tests (`packages/client/test/upload.test.ts` and siblings, daemon `internal error`). The diff touches none of that path, and the same file passes against the main checkout (25/25). This looks like worktree package resolution (no `node_modules/@tentacle` in the worktree), not this branch. **Unverified:** the full gate on the merged tree. The orchestrator's merge `bun run check` decides it.

**Mutations (all caught, then reverted; `git status` clean):** removed the swapAgent capabilities emit → `a swap to an agent WITH the group tells every client` fails; forwarded the desktop reason raw → `a desktop reason that carries a path is NOT forwarded` fails; dropped the phone's unavailable bands → 2 tools-view tests fail; stopped filtering registered groups in `unavailableGroupsFor` → `a group ON but registered: nothing is reported missing` fails. The executor's M1–M5 cover the offer gate on both hosts.

**Attacks tried:** (1) Every agent build passes through the gate: there is one `new HostedSession` (`session-host.ts:2067`), and `browserRegistered` is set in its constructor (`hosted-session.ts:1472`). There is one `replaceAgent` caller (`swapAgent`), so reload, create and settings rebuild are all covered. Holds. (2) A false «set up after this session started» line: `browserTools` and `browserPort` are always built together (`serve.ts:733/761`, `worker.ts:463/465`), and registration is unconditional once a toolset is passed (`wiring.ts:1568`). Holds. (3) TUI Space on an unavailable row: the index runs past `toolsItems`, so `toolsSwitchOp` returns null and there is no stray op. Holds. (4) Pod trust: a pod passes no list and no port, and its text goes through `line()` plus `oneLine`/`sanitizeDisplay` for display only. Holds. (5) Privacy scan of the diff: the only path is the fixture `/Users/someone/...`. Clean. (6) Protocol: the new field is optional on a strip schema, `protocol.json` is regenerated, and no bump is needed. Holds.

**Not run:** the mobile simulator e2e gate. `ToolsSheet.tsx` is unchanged and the projection is pinned by unit tests; whether the empty-subtitle band renders correctly is still unchecked.

**Executor:** followed the plan. Its drift is documented, and its mutation table is honest.

## Review

*— claude-opus-5-5, 2026-12-07* (round 2, fresh context, adversarial)

**Verdict: REQUEST-CHANGES** — two MEDIUM, no HIGH.

**Gate.** Touched files 105 pass / 0 fail (8 files incl. mobile `tools-view`); `bun run lint` clean; `bun run typecheck` clean (4 projects). Full suite and mobile simulator e2e not run (`ToolsSheet.tsx` unchanged).

**M1 — desktop reason is wrong on Linux.** `packages/cli/src/desktop-link.ts:79-88` maps `"no helper installed"` to `helper not installed — run tentacle desktop setup`. On Linux the probe returns exactly that reason (`desktop-link.ts:516`), so every Linux worker/`serve` `/tools` (TUI and phone) shows that line. But `tentacle desktop setup` on Linux refuses (`desktop-cmd.ts:280-286`, "desktop control is a macOS and Windows feature"), so the instruction leads nowhere. Fix: when the platform is not darwin/win32, either send no desktop entry or send `not supported on this system yet`, the same words as browser `unsupported`. Add a test with an injected platform.

**M2 — TUI wiring is untested (survives mutation).** In `packages/tui/src/commands/tools.ts:21` I changed `toolsPanel(result.tools, result.unavailable)` → `toolsPanel(result.tools)`. `bun test packages/tui/test` still gave 3609 pass / 0 fail (reverted). T8 covers only the pure `toolsGroups`, so dropping the field on the real `/tools` path is not caught. Fix: a test that drives `/tools` with a session whose `tools()` returns `unavailable` and asserts the row shows.

**Mutations caught (reverted, tree clean):** `browserAvailable` projected from the port alone → 2 fails in `daemon/test/browser-unavailable.test.ts`.

**Holds:** the pod host (`serve.ts:1709`) gets no list or port; the client and `local-runtime.ts:998` pass `unavailable` through untouched; the no-session `/tools` and the per-session `tools()` share `unavailableGroupsFor`; the capability op guard and projection follow the registry; no new privacy leak (the only path is the fixture `/Users/someone/…`).

### Round 2

*— claude-opus-5-5, 2026-12-07* (fix diff `e5442011..HEAD`)

**Verdict: PASS.** Both findings are fixed. No regression found.

- **M1 fixed.** `desktopUnavailable` now takes `platform` (`desktop-link.ts:79-88`). Outside darwin/win32 it reports `not supported on this system yet`. Mutation (guard disabled) → `an OS with no helper: not supported…` fails. Reverted.
- **M2 fixed.** The new App-level test in `tui/test/tools-panel-app.test.tsx` drives `/tools` with `unavailable`. Mutation (dropped `result.unavailable` in `commands/tools.ts:21`) → that test fails. Reverted.
- **Regression checked.** `browserRegistered` is now read in `attachBrowser` and gated on the port in `swapAgent`. `attachBrowser` is the only place a port is set (`session-host.ts:2119`). Mutation (`attachBrowser` sets `false`) → 11 fails across `browser-unavailable` and `browser-switches`. Reverted. The `config-main.test.ts` env restore is correct (it deletes the variable instead of storing the string "undefined").
- **Gate.** Touched files: 159 pass / 0 fail (10 files). `bun run lint` clean. `bun run typecheck` clean. Tree clean after every mutation. Full suite and mobile e2e not run.

### Round post-sync (2026-12-07)

**Verdict: PASS**

Checked the merge `d268eaa3` with `git show --remerge-diff`. Each of the three conflicts keeps both sides.

- **`cli/src/serve.ts`.** Both parameters are kept, in the same order at the call site (`:820-821`) and in the `reloadedHost` signature (`:946-948`): `desktopOffer` (this task), then `sensors` (main). Both are still used: `desktopOffer` at `:1020` (`unavailableGroups`), `sensors` at `:1131`.
- **`cli/test/config-main.test.ts`.** Both sides made the same fix: restore by delete, never by `= undefined`. Main's `Reflect.deleteProperty` form was taken. It is the same behaviour, and no assertion was dropped: both `expect`s around the env block are unchanged.
- **`protocol/schema/protocol.json`.** Regenerated. Compared with main, the only difference is this branch's own `tools.ts` addition (26 lines). `json-schema.test.ts` passes, so the file has not drifted from the schemas.
- **Run.** `config-main`, `browser-tools-need-extension`, protocol `json-schema`/`tools`/`version`, daemon `sensor-connection`/`browser-unavailable` and `serve-devices` all pass: 110 pass, 0 fail (8 files). I did not run `typecheck` myself because it needed an approval I did not have. The executor's full `bun run check` after the sync was green.

*— claude-opus-5-5, 2026-12-07*
