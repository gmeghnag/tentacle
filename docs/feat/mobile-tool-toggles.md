# feat/mobile-tool-toggles — Built-in tool switches, one Toggle, the sheet header (iPhone)

> **Status:** implementation (APPROVED — delegated by the owner, see Orchestrator decisions)
> **Branch:** `feat/mobile-tool-toggles`
> **Size:** L · **Blast:** cross-module · **Suited:** Opus plan/review (fresh-context Review mandatory: L), Sonnet exec + simulator check
> **Changelog:** `changelog.d/mobile-tool-toggles.added.md` — e.g. `- **iPhone: built-in tool switches.** The Tools sheet gains a «Built-in» segment (a switch per tool group, ~tokens per row); skills expand to their description; every switch uses the app's accent; sheets get a centred header band.`

## Context

*— claude-opus-5-5, 2026-11-30*

The phone's half of `/tools` (docs/feat/tool-toggles.md D8/Q8), extended by the owner on 30/11 into one batch on the same screens. Four owner-decided changes, `apps/mobile` only, **UI only** — the wire (`session/tools`, `session/set_capability{kind:"tool"}`) already exists (`packages/protocol/src/tools.ts:43`, `packages/protocol/src/session.ts:2073`, `RemoteSession.tools()` `packages/client/src/remote-session.ts:1870`).

1. **Built-in switches** — mockup `.tentacle/mockups/mobile-tool-toggles/` CHOSEN **A**: only in the hub Tools sheet, a third segment «Built-in» (MCP | Skills | Built-in), a switch per GROUP; no Session info row; groups the daemon does not report are **omitted** (as the TUI).
2. **One switch** — `mobile-switch-style/` CHOSEN **variant 4**: the native UISwitch tinted with the app accent, plus iOS's own On/Off Labels (a system accessibility setting a `UISwitch` honours by itself); ONE `ui/Toggle.tsx` replacing the 14 `<Switch>`.
3. **Sheet top** — `mobile-sheet-top/` CHOSEN **C** (NOT C′): grabber, a 44 pt header row in a band 0–56 tinted with the *other* ground, centred `headline` title, thin × in a 44×44 hit, 0.5 pt hairline; subtitle moves under the line (footnote). In `ui/Sheet.tsx` and the permission sheet (whose band inverts: `bg` on a `sheet` ground; the origin row becomes the header, no ×).
4. **Skills rows like MCP rows** — fixed height, one-line truncated subtitle, a «›» next to the switch expands the skill description, press again to collapse.

**Repro (capability missing), 2026-11-30, on `feat/mobile-tool-toggles` = main `809abc51`:**

```
$ rg -n "session/tools|\.tools\(\)|SessionToolsResult" apps/mobile/src
(no output: the phone never calls session/tools)
$ rg -n 'export type ToolsSegmentId' apps/mobile/src/tools-view.ts
36:export type ToolsSegmentId = "mcp" | "skill";
$ rg -c "<Switch$" apps/mobile/src/screens
apps/mobile/src/screens/ToolsSheet.tsx:1
apps/mobile/src/screens/SessionInfoSheet.tsx:2
apps/mobile/src/screens/BrowserPage.tsx:1
apps/mobile/src/screens/SettingsScreen.tsx:8
apps/mobile/src/screens/PermissionSheet.tsx:1
apps/mobile/src/screens/CommandsSheet.tsx:1
$ rg -n "trackColor" apps/mobile/src
(8 hits, all SettingsScreen.tsx, `trackColor={{ false: palette.fill, true: palette.green }}`; the other 6 switches use the system green)
```

## Implementation

*— claude-opus-5-5, 2026-11-30* — **APPROVED** (owner delegated the details; no choice below touches an AGENTS §7 trust rule).

### Load-bearing assumption

**A built-in group's switch is ONE existing `set_capability{kind:"tool", name:<group>}`, and its on/off is readable live from `capabilities.disabledTools` (member names).** Proven: the daemon expands a group name to its members atomically (`packages/core/src/capabilities.ts:128` `expandToolName` → `packages/core/src/tool-groups.ts:107-115`: group → `TOOL_GROUPS[name]`, an always-on tool → refusal); `disabledTools` holds the expanded names and is ABSENT on a daemon without tool switches (`packages/protocol/src/session.ts:1835-1842`); the phone already sends `kind:"tool"` (`CapabilityKind` includes `"tool"`, `apps/mobile/src/session-info.ts:114`; `setCapability` forwards any kind, `apps/mobile/src/session-info-controller.ts:797-822`). So no wire change and no new seam: membership + tokens from `session/tools`, state from the capabilities follow.

### Preconditions

- `session/tools` entries carry `name`, `group?`, `tokens`, `disabled?`, `locked?` (`skill`), max 128, every string bounded (`packages/protocol/src/tools.ts:18-46`); an older daemon answers `MethodNotFound` (ibid. header).
- The Tools sheet is a pure view-model over Session info's facts (`apps/mobile/src/tools-view.ts:1-12`, `toolsView` `:158`), rendered by `ToolsSheet.tsx` (render only, `:1-14`), fed at `apps/mobile/src/screens/session/SheetsPane.tsx:197-212` with `ToolsUi{segment, query, open}` owned by `SessionScreen.tsx:1217` — so a third segment and skill expansion are view-model + render changes; `open` already holds expanded band keys (`tools-view.ts:46`).
- The controller pulls skills on open and on the hub tap (`session-info-controller.ts:624-627`, `:750-756`); `InfoSession` already has optional handle capabilities (`schedules?`, `apps?`, `:51-59`); `settle` maps `MethodNotFound` → `unsupported` (`:278-287`). The Tools facts are assembled at `:536-543`; `toolsSummary(info.tools)` is called at `SessionScreen.tsx:1486` and drives the hub's dim (`hub-session.ts:131`, `known && total === 0`).
- Reusable words/helpers: `rowSwitch` (`session-info.ts:569`), `switchNote` (`:589`, typed `ListedKind`), `errorWords("unsupported")` = `Needs a newer tentacle on <computer>` (`:640`), `tokensText` (`:359`), `capabilityKey` (`:457`), `skillRow` (`:1091`, subtitle = description when on).
- `Row` draws the subtitle with NO line limit (`apps/mobile/src/ui/Row.tsx:236-246`) and the chevron after the trailing control (`:253-254`); MCP bands expand on row press with `chevron: !expanded` (`ToolsSheet.tsx:74-76`).
- `Sheet` head today: UIKit grabber on native formSheets (`sheet-plan.ts:77-81`, `Sheet.tsx:115-119`), `title2` title + `subhead` subtitle + 18 pt × in the head (`Sheet.tsx:99-157`); ground = `bg`, `sheet` when `floating` (`:98`). The permission sheet is not a `Sheet`: a ScrollView on `palette.sheet` (`PermissionSheet.tsx:94-97`) with `AskCard`'s origin row (`ui/AskCard.tsx:48-57`); `AskCard` has ONE user (`PermissionSheet.tsx:101`).
- Palette has `accent`/`accentFill` (`theme.ts:54-56`, light `#0E7490`, dark fill `#06B6D4`), `sheet`, `bg`, `sepSheet`.
- §7 touched only as "logic in pure modules": nothing here reaches a pod (the phone sees `serve` sessions), the broker, persistence or the wire.

### Orchestrator decisions

(Delegated; each is the recommended option.)

- **OD1 Segment id `"tool"`, label «Built-in»**, order MCP | Skills | Built-in; band key `capabilityKey("tool", group)` → testIDs `tools-segment-tool`, `tools-tool:<group>`, `tools-tool:<group>-switch`, `tools-tool:<group>-tools`.
- **OD2 One row per group**: `group ?? name` (an ungrouped tool is its own row), in the daemon's first-appearance order. Value (trailing, `sec`) = `~${tokensText(sum of members' tokens)}`. Subtitle: on → `N tools` (`1 tool`); off → `Off · hidden from the model`; partial → `Partly off · <first two off members>[ +N]`; locked → `Always on · it runs your skills` for `skill`, `Always on` otherwise (ghost switch ON, non-interactive). Members are a read-only accordion (the MCP band's `tools` panel, mono). Search matches a group name or a member (a member hit forces the band expanded, as MCP's `toolHit`).
- **OD3 On/off source** = live `capabilities.state.disabledTools` when present (off members = members ∩ set; partial → switch shows OFF, a tap sends `enabled:true` for the whole group — TUI Q7); when `disabledTools` is absent (F8) the rows are READ-ONLY (no switch, words from the entries' own `disabled`) and the note is `switchNote`'s unsupported line with `tools`.
- **OD4 Footnote** under the Built-in band: `~X tokens offered · N tools off` (X = sum of ON members) + `switchNote(…, "tool", …)`; `switchNote`'s `kind` widens to `ListedKind | "tool"` (`what = "tools"`).
- **OD5 Hub**: the rim arc stays MCP + skills (a default-off `browser` must not light it permanently — mockup open point); the dim rule counts toggleable built-in groups: `ToolsSummary` gains `builtins: number`, `hub-session.ts:131` becomes `known && total === 0 && builtins === 0`. Otherwise a session with no MCP and no skills would dim the only entry to Built-in.
- **OD6 No `changed on <device>` suffix on built-in rows** (v1): `diffOps` covers mcp/skill only (`session-info.ts:489`) and a group echo arrives as member names; mapping it back is the TUI's `CapOp.members` work. Left as debt; no false suffix is possible since tool ops are not diffed.
- **OD7 Toggle**: `ui/Toggle.tsx` = `<Switch trackColor={{ true: palette.accentFill }} …/>`, off track = UIKit's default (no `false` colour, no `thumbColor`), props `palette, value, onValueChange, disabled?, testID?, accessibilityLabel?` passed straight through (testIDs unchanged). On/Off Labels need no code (UISwitch).
- **OD8 Sheet head C**: applies to every titled non-floating `Sheet` (native formSheet and Modal); `floating` (Pair) and untitled sheets keep today's head. Band = 0–56 (`paddingTop` 12 + 44 row), colour = the other ground (`palette.sheet` on `bg`), title `typography.headline` centred with a 44 pt spacer left, × glyph 17 in a 44×44 `Pressable` at right 8 (no `hitSlop`), hairline `sepSheet` 0.5 at 56; subtitle under the line as `footnote`, `sec`. Same close testIDs. A JS-drawn grabber (non-native) sits inside the band at 5.
- **OD9 Permission sheet C**: a band `palette.bg` 0–56 with the origin row centred (glyph · lead · rest · age), hairline, card on `sheet` (padding top 14); no ×. `AskCard` gets the origin out as its own exported piece (`AskOrigin`) so `PermissionSheet` places it in the band; `AskCard` stops drawing it.
- **OD10 Skills band**: `ToolsBand` gains `detail: string | null` (the sanitized description, the same string as today's subtitle; empty → null). Expandable = `tools !== null || detail !== null`; same row-press + `chevron: !expanded` as MCP; the expanded panel draws `detail` as `footnote` with testID `tools-skill:<name>-detail`. All Tools bands draw their subtitle on ONE line, tail-ellipsised: `Row` gains `subtitleLines?: number` (default unchanged for every other caller).
- **OD11 Controller**: `InfoSession.tools?(): Promise<SessionToolsResult>` (optional like `schedules?`; absent → `unsupported`); `ToolsFacts` gains `builtins: Pull<SessionToolsResult>`; pulled on open and in `pullTools`, with the same generation stamp; handle null → `notOpen`.

### Design

- **Pure (tested):** `tools-view.ts` — `ToolsSegmentId` += `"tool"`; `builtinBands(facts, needle, open)` builds OD2/OD3 rows; `skillBand` sets `detail` and `expanded = detail !== null && open.has(key)`; the Built-in segment's phase/empty/retry come from a `builtinsSection(facts)` (loading / ready / empty `[]` / error / `unsupported` → `errorWords` / not-open → `Open the session to turn tools on or off`); `toolsSummary` adds `builtins`. `session-info.ts` — `RowSwitch.kind` widens to `ListedKind | "tool"`, `switchNote` kind widens. `rowSwitch` stays mcp/skill (built-in switch built in `tools-view.ts` from OD3).
- **Render only:** `ToolsSheet.tsx` draws `band.value`, the `detail` panel, `subtitleLines={1}`, `<Toggle>`; `onSwitch` kind type → `CapabilityKind`. `Sheet.tsx` OD8, `PermissionSheet.tsx`/`AskCard.tsx` OD9. Every `<Switch>` → `<Toggle>` (14 sites).
- **Wiring:** controller pull (OD11); `SheetsPane` unchanged (it already passes `info.tools` and `setCapability`).

### Files

Slice **S1 — Toggle + sheet top** (render, cross-module): `src/ui/Toggle.tsx` (new) · the 6 screens with `<Switch>` (`BrowserPage`, `CommandsSheet`, `PermissionSheet`, `SessionInfoSheet`, `SettingsScreen`, `ToolsSheet`) · `src/ui/Sheet.tsx` · `src/ui/AskCard.tsx` · `src/screens/PermissionSheet.tsx`.
Slice **S2 — Built-in segment + skills expand**: `src/session-info.ts` (types, `switchNote`) · `src/tools-view.ts` · `src/session-info-controller.ts` · `src/hub-session.ts` · `src/ui/Row.tsx` (`subtitleLines`) · `src/screens/ToolsSheet.tsx`.
Slice **S3 — evidence**: `e2e/flows/<next free number>-tool-toggles-shots.yaml` (cloned from `42-native-sheets-shots.yaml`, `_shot` = light + dark) · `changelog.d/mobile-tool-toggles.added.md` · this doc.
Tests listed below. No protocol, daemon, client or TUI file.

### Failure modes

| # | Case | Convergence |
|---|---|---|
| F1 | `session/tools` → `MethodNotFound` (older daemon / handle without `tools`) | Built-in segment `unsupported`: `Needs a newer tentacle on <computer>`, no rows; MCP/Skills unaffected. |
| F2 | Snapshot has no `disabledTools` (F8 of tool-toggles) | Read-only rows (no switch), `…can't turn tools off — update it.` |
| F3 | Not open (no handle) | `notOpen` → `Open the session to turn tools on or off`; never a fake list. |
| F4 | Link down | Bands dim, switches non-interactive (`facts.link === "down"`, like MCP); the pull's `offline` words. |
| F5 | Pull fails (other error) | `error` + `Try again` (`tools-retry` → `refreshTools`). |
| F6 | Set refused (unknown name, `skill`) | `capsError` with `kind:"tool"` → `Couldn't switch: …` under the band (OD4); the switch never flipped (echo-only, `:797-822`). |
| F7 | Echo from another device / membership changed after the pull | State is live from `capabilities`; membership refreshes on the next open / hub tap / Refresh. A disabled name not in any listed group is ignored (no phantom row). |
| F8 | Partial group | Shows OFF + `Partly off · …`; a tap turns the group ON (one op). |
| F9 | Empty list `[]` | `empty` phase, no band, no footnote. |
| F10 | Reopen while a pull is in flight | Generation stamp drops the stale answer (existing `paint`). |
| F11 | Hub with no MCP/skills | Not dimmed when built-in groups exist (OD5); arc unchanged. |
| F12 | Skill with empty description | Not expandable, no chevron. |
| F13 | Sheet head with a long title / AX sizes | Title `numberOfLines={1}` tail-ellipsised between the two 44 pt columns; Dynamic Type capped at `DENSE_FONT_SCALE` like today. |

### Tests

Red before green, each on the property's assertion (run narrow: `bun test apps/mobile/test/<file>`).

- `test/tools-view.test.ts` (extend): three segments in order with `Built-in` label and count; grouping/order/token sum/value; on/off/partial/locked words and switch (`on`, `interactive`); partial tap target = `enabled:true` (the band's switch `on === false`); F1/F2/F3/F4/F9 phases and notes; footnote `~X tokens offered · N tools off`; search by group and by member (forced expanded); skill `detail`, `expanded` follows `open`, F12; `toolsSummary.builtins` and the rim unchanged by built-ins.
- `test/session-info-controller.test.ts` (extend, existing fakes): open pulls `handle.tools()` into `tools.builtins`; no `tools` on the handle → `unsupported`; `MethodNotFound` → `unsupported`; handle null → not-open; `pullTools` re-pulls built-ins; a reopen drops a stale answer.
- `test/session-info.test.ts`: `switchNote(…, "tool", …)` words for unsupported / not-open / error.
- `test/hub-*` (the file covering `hub-session.ts:131`): F11.
- `test/toggle-wiring.test.ts` (new, source scan like `hub-tools-wiring.test.ts`): no `Switch` imported from `react-native` outside `ui/Toggle.tsx`; `Toggle` sets `trackColor.true` to `palette.accentFill`. RED today (6 files import it).
- Render tests with the repo's react-native mock (`test/commands-sheet.test.ts` / `browser-page.test.ts` pattern): `ToolsSheet` — a skill band's subtitle `numberOfLines === 1`, its row press calls `onToggle("skill:x", true)`, the expanded `-detail` node, a built-in band's switch `onValueChange(true)` → `onSwitch("tool", group, true)`; `Sheet` — a titled sheet's head band uses `palette.sheet`, `headline` centred, close `Pressable` 44×44 with the same testID; `floating` unchanged; `PermissionSheet` — the origin sits in a `bg` band and no × is drawn.
- Mutation (§9) on two: drop the partial→on rule; draw the band on the same ground. Both must go red.
- **Simulator (S3)**: take `/Users/gmeghnag/tentacle/.tentacle/tmp/orchestration/sim.lock` (`mkdir`; wait while it exists and while `xcodebuild`/Maestro run; `rmdir` at the end), run the new flow with `scripts/e2e-gate.sh <SIM> --only <flow>` and flows 34, 42, 43 (testIDs kept). Shots, light + dark each: Tools on MCP, on Skills with one skill expanded, on Built-in (one group expanded); the permission sheet; Settings (the Toggles). Read every PNG; paste paths into Execution. If no skill is installed in the e2e daemon, use a built-in skill (`built-in` chip) — say which.

## Execution

*— claude-sonnet-5-5, 2026-11-30*

**Load-bearing check re-run: holds** (`expandToolName`, `disabledTools` on the wire, `setCapability` forwards `kind:"tool"`, `CapabilityKind` includes it). The worktree had no mobile dependencies: `bun install --frozen-lockfile` (no tracked change).

**As built:** S1 `ui/Toggle.tsx` (14 sites), `Sheet.tsx` head band, `AskOrigin` + the permission band. S2 `session-info.ts` (`builtins` fact, `RowSwitch`/`switchNote` take `"tool"`, `cantTurnOff`), `tools-view.ts`, controller pull, hub dim rule, `Row.subtitleLines`, `ToolsSheet.tsx`. S3 flow `50-tool-toggles-shots` (+ two entries in `e2e/run.ts`), changelog fragment. No protocol/daemon/client/TUI file.

**Drift from the plan:**
- **The plan missed `apps/mobile/App.tsx`.** `infoWiring` wraps the handle in a new object, so without `tools: () => remote.tools()` Built-in would read `unsupported` on a device with every unit test green. Added, pinned by a source test.
- New tests are in `tool-toggles.test.ts` (view-model, `switchNote`, hub, controller, wiring), `sheet-head-render.test.ts` (ToolsSheet, Sheet, permission sheet) and `toggle-wiring.test.ts`, not appended to the old files. The render test stubs React 19's hook dispatcher for one call.
- `SessionInfoSheet.onSwitch`'s kind widened with `RowSwitch.kind`; `hub-session.ts`'s inline tools type is now `ToolsSummary` (found by `tsc`); `InfoSection` (pull names) gained `"tools"`.
- `Row` sets only `numberOfLines` (tail is React Native's default; an existing pin counts `ellipsizeMode`).
- Old pins updated: `band-wiring` (× is 17 in a band, else 18), `workflow-review-header` (one wrapped subtitle element, drawn by both variants), `tools-view`/`hub-actions` fixtures (`builtins`).

**Red → green (unit):** `toggle-wiring` + `sheet-head-render` before S1: 10 fail, 1 pass (the unchanged floating/untitled head). Two of those reds were OD9 tests failing on a bad fixture, so OD9's evidence is the mutations below. `tool-toggles` before S2: 21 fail, 1 pass. ToolsSheet render before its change: 2 fail.

**Mutations (each red, then reverted):**
- partial → on (`on: !allOff`): 1 fail (F8).
- band on the same ground (`Sheet` → `ground`, permission → `sheet`): 4 fail.
- `AskCard` draws the origin again: the first version of the test **stayed green** (vacuous: it only counted glyphs inside the band). Tightened to count that glyph in the whole tree; the same mutation then gave 1 fail.

**Checks:** `bun test --parallel apps/mobile/test/`: 6226 pass, 0 fail. `tsc -p apps/mobile`: clean. `biome check apps/mobile`: clean. Full gate not run (the orchestrator's).

**Simulator** (`0B43D716-…`, under `sim.lock`, released after).

Red, flow 50 on a build without the feature (`--app` the main checkout's cached build, `meta.json` run `1796048108047`, built 14:22Z today; its bundle has the old Tools sheet and none of the new words; its exact commit is not recorded). Settings and Tools/MCP pass, then `Assert that id: tools-skill:e2e-demo-detail is visible FAILED` (run `1796057835525`). The flow stops there, so the Built-in steps have no red of their own.

```
50-tool-toggles-shots  FAIL    88       1
GATE FAIL — 0 passed, 1 failed, 0 known-bug, 0 quarantined (of 1; 88 s)
```

Green, this tree (run `1796057009201`):

```
50-tool-toggles-shots   PASS    125      1
34-hub-tools            PASS    50       1
42-native-sheets-shots  PASS    103      1
43-native-sheets-lock   PASS    73       1
GATE PASS — 4 passed, 0 failed, 0 known-bug, 0 quarantined (of 4; 352 s)
```

Flow 50 also switches `visuals` off and on through the daemon (footnote: 12 tools off = 9 browser, off by default, + 3 visuals). The skill expanded is the harness's `e2e-demo`. All 12 PNGs were read, light and dark: `50-{settings,tools-mcp,tools-skill-expanded,tools-builtin,tools-builtin-off,permission}-{light,dark}.png` under `.tentacle/tmp/e2e-mobile/1796057009201/ios26/50-tool-toggles-shots/2026-11-30_175036/50-tool-toggles-shots/takeScreenshot/`.

**Seen on the simulator, matches the plan, worth the owner's eye:**
- An expanded row drops its «›» (the MCP rule), so its switch shifts right.
- One-line subtitles also cut a failed MCP server's error text in Tools.
- The Settings shot shows off switches only; the accent on-track is seen in Tools.

## Review

*— claude-opus-5-5, 2026-11-30* (fresh context; same model as the planner, different from the executor deepseek)

**Verdict: APPROVE** — no HIGH/MEDIUM findings.

- **Gate:** 9 touched test files 270 pass / 0 fail; `bun run lint` clean (2924 files); `bun run typecheck` clean (root + mobile + relay + apps-host). Full `bun run test` not re-run (scope: touched files).
- **E2E:** `scripts/e2e-gate.sh 0B43D716-… --only 50-tool-toggles-shots` → `GATE PASS — 1 passed, 0 failed` (run 1796059586479). The flow does a real round trip: it taps `tools-tool:visuals-switch` against a live `serve`, waits for the echo-driven footnote `… tools off`, then turns it back on. Red on main was NOT run (that needs a checkout, which this brief forbids); the flow's testIDs (`tools-segment-tool`, `tools-skill:*-detail`) do not exist on main. Shots read: built-in-off (light), permission (dark). Both match OD2/OD9.
- **Mutations (all reverted, `git status` clean):** partial→`on: !allOff` → F8 red; Sheet band `palette.sheet`→`bg` → 3 OD8 render tests red; hub dim without `builtins === 0` → F11 red.
- **Premises checked:** `CapabilityKind` includes `"tool"` (`session-info.ts:115`); `disabledTools` is optional (`protocol/src/session.ts:1842`); `RemoteSession.tools()` exists (`client/src/remote-session.ts:1870`), and App's wrapper forwards it (a test pins this); `setCapability` is echo-only (`session-info-controller.ts:833-858`). All TRUE.
- **Attacks tried:**
  - Locked `skill` group: off=[], ghost ON, non-interactive. Holds.
  - Phantom disabled name: ignored. Holds.
  - Reopen race: generation `paint`. Holds.
  - No `disabledTools` while attached: read-only rows plus `cantTurnOff`. Holds.
- **Nit (LOW):** while `session/tools` is still loading (or fails), `builtins = 0`. A session with no MCP and no skills therefore shows the hub's Tools item dimmed until the pull lands (`hub-session.ts:128`). It is transient, and the open-time pull fixes it.
- **Executor:** followed the plan's slices and ODs. Tests pin the planned properties and are non-vacuous.
