# fix/session-info-no-tools — Session info no longer lists MCP servers and skills

> **Status:** implementation (APPROVED — see Orchestrator decisions)
> **Branch:** `fix/session-info-no-tools`
> **Size:** S · **Blast:** contained · **Suited:** weaker model executes (DeepSeek), standard in-context Review
> **Changelog:** `changelog.d/session-info-no-tools.changed.md` — «Session info no longer lists MCP servers and skills; they live in the Tools button.»

Type: fix · Size: S · Blast: contained · Suited: DeepSeek exec + Sonnet review

## Context

*— claude-sonnet-5-5, 2026-12-10*

Owner 10/12 10:40: «skills e mcp non dovrebbero più stare in session info ora che hanno il loro bottone». The phone's Session info sheet still draws «MCP SERVERS · ON <computer>» and «SKILLS» (with per-row switches), although the hub's Tools sheet lists the same servers and skills. The duplicate costs a long scroll in a sheet that opens at the middle detent, and two places to flip the same switch. Evidence: `.tentacle/tmp/session-info-no-tools/owner-session-info.png` (owner screenshot, not versioned).

**Repro (pure, no device):** `sessionInfoView(facts()).sections.map(s => s.id)` returns `["model","session","mcp","skills"]` (`apps/mobile/test/session-info.test.ts:455` pins exactly that today). Expected after the fix: `["model","session"]`.

**Phone/Mac parity (report only):** the TUI has no Session-info duplicate. Its MCP/skills surface is a single panel (`packages/tui/src/tools-panel.ts`, `capability-toggles.ts`), and `commands.ts` has no `info`/`status` command listing them. Nothing to remove there.

## Implementation

*— claude-sonnet-5-5, 2026-12-10*

#### Orchestrator decisions (all taken by the planner, owner delegated)

1. **Remove the two sections from the view only; keep the gathering.** Recommended, taken. The MCP/skills pulls are NOT only Session info's: the Tools sheet and the hub item are projections of the same controller state (`tools-view.ts:7-12`, "a SECOND PROJECTION of the one source Session info already gathers"; `SheetsPane.tsx:229-232` feeds `toolsView(info.tools, …)`; `hub-session.ts:128` reads the counts). Deleting the pulls would break Tools. The "pulls that only fed them" set is therefore empty.
2. **Keep `mcpSection`/`skillsSection` exported.** `tools-view.ts:35-41,386-387` imports them: they ARE the Tools sheet's words (one source, so both can never disagree). Only `sessionInfoView` stops calling them.
3. **Move the daemon-truth switch e2e step to the Tools flow** (`34-hub-tools.yaml`), not drop it: `25-session-capabilities.js` runs only in flow 25 (`rg`), so removing the step from 25 alone would lose the only "tap → daemon is OFF → tap → ON" proof.
4. No trust-rule (AGENTS §7) is touched: no protocol, persistence or pod path. Hence no Owner questions.

### Load-bearing assumption

Every capability that existed only in Session info is reachable from the Tools sheet. Proven:

| Was in Session info | In Tools sheet |
|---|---|
| per-server switch | `mcpRow(server, facts.capabilities)` → `tools-view.ts:141`; `onSwitch` wired `SheetsPane.tsx:235` |
| per-skill switch, locked ghost switch | `skillRow(skill, facts.capabilities)` → `tools-view.ts:170`; same `onSwitch` |
| tool names accordion | `serverTools` + `open` set, `tools-view.ts:38,396-402` (and uncapped, which Session info capped) |
| error / offline / unsupported words, retry | `mcp.empty`/`mcp.retry` copied into the segment, `tools-view.ts:430-441`; Refresh `SheetsPane.tsx:239` |
| switch note ("Off hides it from the model…", too many names) | `switchNote` as the active segment's `note`, `tools-view.ts:419-424` |
| skipped-skills line («open /skills on the computer») | `skillsSection` footer (`session-info.ts:1301`) is the same builder |
| empty hint «Add them under `mcpServers` in its config» (`session-info.ts:1148`) | `ToolsSheet.tsx:215-216` draws `empty.footnote` of the MCP segment → reachable **whenever the sheet opens**. **One caveat (not a capability):** with NO servers, NO skills AND NO built-in groups the hub item is dimmed (`hub-session.ts:128-129`, `hub-actions.ts:261`, D3) and the sheet never opens, so the hint is not shown there. That state has nothing to switch, and the dimmed label already says «No MCP servers or skills in this session»; accepted, reported to the owner in the final note. |

The one assumption to re-verify at execution: `tools-mcp:<name>-switch` is the Tools row's switch testID (pattern seen in `50-tool-toggles-shots.yaml:105`, `tools-tool:visuals-switch`); if the MCP row differs, use whatever `ToolsSheet.tsx` draws.

### Preconditions

- `sessionInfoView` is the only place Session info's sections are assembled: `session-info.ts:1396-1397`.
- `SectionId` includes `"mcp" | "skills"` (`session-info.ts:206`); nothing outside tests opens or reveals those two (`rg startReveal|revealStart` → only `SessionScreen.tsx:1385`, driven by artifacts/schedules/apps ids; executor re-checks `rg '"mcp"|"skills"' apps/mobile/src`).
- The facts (`InfoFacts`, `SwitchFacts`) keep `mcp`/`skills`/`capabilities`: `toolsView` reads them (`tools-view.ts:386-391`). Do NOT remove them.

### Design

1. `session-info.ts`: drop `mcpSection(facts)`, `skillsSection(facts)` from `sections` in `sessionInfoView` (`:1396-1397`); drop `"mcp" | "skills"` from `SectionId` (`:206`) — but `InfoSection["id"]` is also what the builders return, so keep the builders typed with a local widened id: simplest is `SectionId = … | "mcp" | "skills"` KEPT if the builders still return `InfoSection`. Prefer: keep the type, fix the stale comments. (Executor's call; the smaller diff wins.)
2. `SessionInfoSheet.tsx`: delete only what became dead and TypeScript/biome flags (`onSwitch`, `onRetry`, `expanded`/`onExpand` props if no remaining section uses them; the browser page keeps its own `onSwitch`, `SheetsPane.tsx:190`). If the Artifacts/Schedules/Apps rows still use expand/retry, leave them.
3. `session-info-controller.ts`, `session-screen-controller.ts`: untouched (the pulls and `setCapability` feed Tools and the browser auto switch, `session-screen-controller.ts:1251`).
4. e2e: `25-session-info.yaml` — remove the MCP/skills assertions, the `25-session-info-skills` shot, the `_sheet-expand` step if nothing below the fold remains asserted (keep it if the Apps/Schedules bands need it), and the switch block (`:85-110`). Add the same daemon-truth block (tap `tools-mcp:demo-switch` → `25-session-capabilities.js EXPECT off` → tap → `on`) to `34-hub-tools.yaml`. Header comment of 25 updated. Screenshots: `25-session-info-skills` and `25-session-info-switch-off` disappear; the Tools shots already exist (`50-tools-mcp`, `50-tools-skill-expanded`).
5. Changelog fragment `changelog.d/session-info-no-tools.changed.md`: `- **Session info no longer lists MCP servers and skills.** They have their own Tools button; switch them there.`

### Files

`apps/mobile/src/session-info.ts` · `apps/mobile/src/screens/SessionInfoSheet.tsx` (dead props only) · `apps/mobile/test/session-info.test.ts` · `session-info-artifacts.test.ts` · `session-screen-info.test.ts` · `e2e-flows.test.ts` · `e2e-session-capabilities.test.ts` · `apps/mobile/e2e/flows/25-session-info.yaml` · `34-hub-tools.yaml` · `changelog.d/session-info-no-tools.changed.md`.

### Failure modes

- **A switch no longer reachable:** table above; the e2e daemon-truth block in Tools is the proof on a device.
- **Loading/offline states:** Session info stays honest without the two bands: the banner (`facts.link === "down"`) and the model/session sections do not depend on the pulls (`session-info.ts:13`, a failed pull never changes the other sections).
- **Stale fixtures:** `test/fixtures/e2e-summary-*.json` is a recorded run; leave it.
- **Dangling reveal:** a hub entry asking to reveal `mcp`/`skills` would never land; `rg` shows none (precondition 2).
- **Hub item dimmed, nothing to configure:** see the caveat in the table; unchanged by this task.

### Tests

Red first (run on current code, assert FAIL on the property, not on an import):

1. `session-info.test.ts:455`: `sessionInfoView(facts()).sections.map(s => s.id)` equals `["model","session"]` — and with every phase (`loading`, `ready` with servers+skills, `offline`, `unsupported`) no section id is `"mcp"`/`"skills"`. Red now (the two ids are present).
2. `session-info-artifacts.test.ts:66`: «artifacts sits before the computer-wide ones» → becomes «artifacts is the last of the session's own sections / after `session`», no `mcp` index.
3. `session-screen-info.test.ts:249-274,515-594`: assertions on `sections.find(id==="mcp"|"skills")` move to `toolsView(info.tools, {segment:"mcp"|"skill",…})` (phase of the segment; `setCapability("mcp","k8s",false)` still reaches the daemon and flips the band's `switch.on`). These keep the capability behaviour pinned at the screen-controller boundary.
4. `session-info.test.ts` ~280-640 (`section(f,"mcp"|"skills")`): the helper calls `mcpSection(f)` / `skillsSection(f)` directly, so the words/switch rules stay pinned (they are still the Tools words).
5. New, in the Tools test file or `session-info.test.ts`: `toolsView` MCP segment with `servers: []` has `empty.footnote` containing `mcpServers` (the hint's new home); a ready skill has a band whose `switch` is on/off by `capabilities`. Green on both old and new code by design (characterization of the destination); stated as such.
6. `e2e-flows.test.ts:740,766,775-778`: drop the `session-info-mcp-demo` rows from the «lows»/«firsts»/«notAtM» tables (34-hub-tools stays); `e2e-session-capabilities.test.ts:21-40`: read `34-hub-tools.yaml` and the testID the Tools sheet draws; keep the «tap → OFF → tap → ON, then closes» ordering test. Line `:40`'s «sheet testID» test points at `ToolsSheet.tsx`.
7. **Non-vacuity (mutation):** re-add `mcpSection(facts)` to `sessionInfoView` → tests 1-2 fail; revert.

Gate: `bun test apps/mobile/test/session-info*.test.ts apps/mobile/test/session-screen-info.test.ts apps/mobile/test/e2e-*.test.ts` while iterating; before done `bun run check`. Device flows (25, 34) run by the orchestrator's mobile gate; the screenshots are regenerated there.

## Execution

*— claude-sonnet-5-5, 2026-12-10*

Load-bearing check re-run: `ToolsSheet.tsx` draws `tools-${band.key}-switch`, and `capabilityKey("mcp","demo")` is `mcp:demo`, so the Tools row's switch is `tools-mcp:demo-switch`. It holds. `rg '"mcp"|"skills"' apps/mobile/src` finds no reveal of the two ids.

**Red (before the change):** `bun test session-info.test.ts session-info-artifacts.test.ts` with the new assertions gave 4 fail, on the property (`["model","session","mcp","skills"]` received, `mcp` present).

**As built, in order:**
1. `session-info.ts` (`sessionInfoView`): dropped `mcpSection`/`skillsSection` from `sections`. `SectionId` and the builders are kept: the Tools sheet reuses them. `SessionInfoSheet.tsx` is untouched, because retry/expand/switch props are still used by the other sections.
2. Tests: `session-info.test.ts` (two sections; no phase brings mcp/skills back; the `section()` helper calls `mcpSection`/`skillsSection` directly); `session-info-artifacts.test.ts` (artifacts is last, no `mcp`); `session-screen-info.test.ts` (assertions moved to `toolsView(info.tools, …)`, which keeps the "switch reaches the daemon" check at the screen boundary); `e2e-flows.test.ts` (the 25 rows removed from lows/firsts/notAtM); `e2e-session-capabilities.test.ts` (reads `34-hub-tools.yaml` and `ToolsSheet.tsx`).
3. e2e: `25-session-info.yaml` loses the MCP/skills assertions, the two shots and the switch block (the flow still renames). `34-hub-tools.yaml` gets the tap → OFF → tap → ON block on `tools-mcp:demo-switch`. `25-session-capabilities.js` now reads `HUBITEM_ID` (the Tools flow's session).
4. Changelog fragment `changelog.d/session-info-no-tools.changed.md`.

**Drift:** plan item 5 (a characterization test for the `toolsView` empty footnote) not added; the existing Tools tests cover the segment. Plan item 3's e2e step moved as designed.

**Mutation:** re-adding `mcpSection(facts)` to `sessionInfoView` → 4 fail (two-sections, offline, no-phase, artifacts-last). Reverted.

**Narrow tests:** `session-info*.test.ts`, `session-screen-info.test.ts`, `e2e-flows.test.ts`, `e2e-session-capabilities.test.ts`: all pass. `tsc -p apps/mobile` clean; biome clean on the touched files.

## Review

**Verdict: APPROVE.** No HIGH/MEDIUM findings.

- Gate (narrow): `bun test` session-info*, session-screen-info, e2e-*, band-notes: 605 pass / 0 fail. `bun run lint` clean; `bun run typecheck` clean.
- Device: `--only 34-hub-tools` GATE PASS (1/1, 59 s; switch OFF→ON proof through the `HUBITEM_ID` session); `--only 25-session-info` GATE PASS (1/1, 68 s).
- Attacks: (1) `HUBITEM_ID` reaches the runScript env and the session has `demo`: proven by the green run; (2) dangling refs to removed shots / `25-session-capabilities`: only the Tools flow and its test use them; (3) privacy: the diff has no IPs, hosts or key paths.
- Not re-run: full `bun run check`, my own mutation (the executor's mutation result is accepted).
- Same model family as the executor (shared blind spots possible); change is contained, S.

*— claude-opus-5-5, 2026-12-10*
