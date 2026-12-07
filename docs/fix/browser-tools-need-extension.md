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

*— <model-id>, <YYYY-MM-DD>*

## Review

*— <model-id>, <YYYY-MM-DD>*
