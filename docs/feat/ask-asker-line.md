# feat/ask-asker-line — The asker line speaks in words, only when it means something

> **Status:** implementation (APPROVED)
> **Branch:** `feat/ask-asker-line`
> **Size:** M · **Blast:** contained · **Suited:** a weaker model may execute; standard in-context Review
> **Changelog:** `changelog.d/ask-asker-line.changed.md`

## Context

*— claude-sonnet-5-5, 2026-12-08*

Owner (2026-12-08, from the web-client mockups): «togli l'iconcina con scritto main agent o contestualizzala, non si capisce a cosa si riferisce». Today the phone permission sheet always draws, in its header band, a glyph (the mascot for the main agent) plus «Main agent» (`apps/mobile/src/ui/AskCard.tsx:49-67`, glyph chosen by `glyphFor`, `apps/mobile/src/ask-card.ts:183-192`; words from `originWords`, `packages/client/src/ask-origin.ts:82-99`). With a single agent it says nothing; with several, a bare icon + «Main agent» does not say what it refers to. The TUI only has the sub-agent half: `permissionAgentLine` (`packages/tui/src/permission-ui.ts:141-151`), drawn when `pendingAgent` is set (`packages/tui/src/AppView.tsx:154-158`), and nothing for the main agent.

**Decided rule (one, on phone, TUI, later web):** the asker line is **hidden** when the session has no sub-agents / workflow agents; otherwise it reads in words, English: «Asked by: main agent» / «Asked by: sub-agent <name>» (a workflow: «Asked by: workflow <name>»). Never meaning by hue or glyph alone.

**Repro (feature missing):** open a permission ask on a session with no sub-agents: the phone sheet still shows the mascot + «Main agent». Executor re-runs on current `main` and pastes the observed frame here.

## Implementation

*— claude-sonnet-5-5, 2026-12-08*

### Load-bearing assumption

The asker is decided from structured fields only — `askOrigin({agent, workflow})` (`packages/client/src/ask-origin.ts:60-77`; workflow beats agent, else `main`), never from pod-supplied text — and the new rule only **hides or relabels** display; it decides nothing (no approval, no routing). So no AGENTS §7 trust rule is touched: the pod-supplied words stay display-only, as `ask-card.ts:7-8` already states.

### Preconditions

- Phone consumes the origin in two places: the full header `AskOrigin` (`AskCard.tsx:49-67`, drawn at `screens/PermissionSheet.tsx:121`) and the slim bar's `originShort={view.origin.lead}` (`PermissionSheet.tsx:99`, `AskSlim.tsx:46`); the parked banner also uses `originWords(...).lead` (`ask-park.ts:89`, `WorkflowRun.tsx:102,112`). Those banner/slim uses are a *label of a queue*, not the asker line: out of scope unless the executor finds them reading the same hidden state (then they take the same `null`).
- Sub-agent rows exist on the phone (`SubagentRow[] | null`, `apps/mobile/src/session-screen-controller.ts:194,1548`) and in the TUI (`subagentsRef`, `packages/tui/src/App.tsx:684`). **Unverified, executor's first step:** the exact path that reaches `PermissionSheetView` / `AppView` (`SheetsPane.tsx` and `AppView`'s `permission` props). Thread ONE boolean `othersExist` there; do not pass rows.
- `ask-card.test.ts:92-96` and `ask-origin.test.ts:7` pin `originWords`' current strings; they change as in Tests.

### Design

1. **Pure module** `packages/client/src/asker-line.ts` (shared source, phone and TUI both import `@tentacle/client`, already the home of `ask-origin.ts`):
   `askerLine(origin: AskOrigin, othersExist: boolean): string | null`.
   - `origin.kind === "subagent"` → `Asked by: sub-agent <type>`; `"workflow"` → `Asked by: workflow <name>`. Always shown (an asking sub-agent proves agents exist — never hidden, so a missing `othersExist` cannot hide a sub-agent's identity).
   - `"main"` → `Asked by: main agent` only if `othersExist`, else `null`.
   Text is built from `originWords` pieces (already length-cut, `NAME_MAX`) and sanitised the same way; never from the glyph.
   Also export `othersExist(rows: readonly {state?: string}[] | null | undefined, workflowRuns: number): boolean` = any sub-agent row or workflow run in the session (rows kept in the list count: a finished agent still makes «main agent» meaningful).
2. **Phone:** `ask-card.ts` `origin` view-model gains `asker: string | null` (from `askerLine`) and **drops `glyph`** (+ `glyphFor`). `AskOrigin` renders only the words (+ age) and returns `null` when `asker === null`. Mascot: **not kept** — beside words it adds nothing in the minimal style; `MascotGlyph.tsx` / `mascot-glyph.ts` and their tests are deleted if a grep shows no other user (AskCard is the only importer found, `AskCard.tsx:20,41`). `rest` (task, step) stays after the words as today.
3. **TUI:** `AppView.tsx:154-158` calls `askerLine` and passes it as `agentLine` (the existing row in `PermissionPrompt.tsx:85`); for a sub-agent the line keeps its quoted description (`permissionAgentLine` becomes «Asked by: sub-agent explore · "find callers"», background suffix kept). A main-agent ask with no other agents shows no row.
4. Web client (later) imports the same pure function; nothing to do now.

### Files

In dependency order:
1. `packages/client/src/asker-line.ts` (new) + export from `packages/client/src/index.ts`.
2. `apps/mobile/src/ask-card.ts`, `apps/mobile/src/ui/AskCard.tsx`, `apps/mobile/src/screens/PermissionSheet.tsx` (+ `SheetsPane.tsx` to pass `othersExist`); delete `ui/MascotGlyph.tsx`, `mascot-glyph.ts` (+ tests) if unused.
3. `packages/tui/src/permission-ui.ts`, `AppView.tsx` (wiring only).
4. `changelog.d/ask-asker-line.changed.md`: «**The asker line of a permission ask now reads in words, and only when it helps.** …».

### Failure modes

- Agents list not loaded yet (`subagents === null`): `othersExist` = false → a main ask shows no line; a sub-agent ask still shows its line (rule 1). Converges when rows arrive (the sheet re-renders from state).
- Last sub-agent finishes while a main ask is open: the line disappears only if rows are dropped; rows linger in the list, so it stays stable during one ask.
- Hostile/long pod name: already cut by `askOrigin`; line truncated to width (TUI `truncateCells`, phone `numberOfLines={1}`).
- Workflow named «Main agent»: kind decides, text is ignored (`ask-origin.test.ts:82-84`).
- Screen reader: the line is the text itself; with `asker === null` nothing is announced.

### Tests

Red first (module absent / old strings):
- `packages/client/test/asker-line.test.ts`: main + no others → `null`; main + others → «Asked by: main agent»; sub-agent and workflow always shown regardless of `othersExist`; workflow named «Main agent» stays a workflow; `othersExist` over `null`/`[]`/rows/workflow count; over-long names cut.
- `apps/mobile/test/ask-card.test.ts`: view `origin.asker` null/with-text; no `glyph` key.
- A TUI frame test (copy the `ink-testing-library` pattern of `packages/tui/test/app.test.tsx`): no row for a lone main ask; «Asked by: main agent» when a sub-agent exists; sub-agent row text.
- Non-vacuity: mutate `askerLine` to always return text → the hidden-case tests fail; revert.

## Execution

*— claude-code (executor; the harness exposes no model id), 2026-12-08*

**Load-bearing check, re-run first.** `askOrigin` (`packages/client/src/ask-origin.ts:60-77`) is fed only structured `agent`/`workflow` fields; `askerLine` reads the resulting `AskOrigin` and nothing else, and no approval or routing path is touched. Pinned by `asker-line.test.ts` (“a workflow named «Main agent» stays a workflow”) and by the unchanged `ask-origin.test.ts`. No AGENTS §7 rule moved: pod text stays display-only.

**As built**, in dependency order:
1. `packages/client/src/asker-line.ts` (new): `askerLine(origin, othersExist)` and `othersExist(rows, workflowRuns)`; words built from `originWords` (already cut to `NAME_MAX`), never a glyph. Exported from `packages/client/src/index.ts`.
2. Phone: `ask-card.ts`'s `origin` gained `asker: string | null` and lost `glyph`/`AskGlyph`/`glyphFor`; `AskCtx` gained `othersExist`. `ui/AskCard.tsx`'s `AskOrigin` renders the words (+ `rest`, + age) and returns `null` for a lone main agent; `ui/MascotGlyph.tsx` deleted (only AskCard imported it). `screens/PermissionSheet.tsx` takes `othersExist` and draws **no band at all** when the asker line is null (a 56-pt empty strip would be worse than none). `screens/session/SheetsPane.tsx` passes `othersExist(slice.activity.subagents, 0)`.
3. TUI: `permissionAgentLine` now reads `Asked by: sub-agent …` (background suffix kept). The row itself is computed in `app-layout.ts` (`permissionAgentRow`) because `permissionPromptRows`'s agent-row flag feeds `activeRows` — the budget must know, so the decision belongs in the pure module (§7), and `AppView.tsx` only paints it (biome's organizeImports moved that file's imports under its doc comment). A main ask names itself only when the session has sub-agent rows or a live `workflowRun`; a `workflow_approve`/workflow-step ask names the workflow, from the requester's `options.workflow`, kept as the controller's `pendingWorkflow` (the `PermissionRequest` itself carries no workflow field).
4. `changelog.d/ask-asker-line.changed.md`.

**Drift from the Implementation (and why):**
- The plan named `apps/mobile/src/ui/SheetsPane.tsx`; it lives at `apps/mobile/src/screens/session/SheetsPane.tsx` (precondition “unverified” resolved).
- The phone sheet slice has **no workflow-run count** (workflow runs are a separate controller/screen), so the phone passes `0`. Consequence, stated: a *main* ask raised while a workflow run exists is hidden on the phone; a *workflow* ask still names itself (its kind decides), so no asker identity is lost.
- `mascot-glyph.ts` is **not** deleted: `scripts/mockup-kit/sources.ts:20` and `scripts/test/desktop-mascot-parity.test.ts:3` import `mascotMask`. Only the renderer `ui/MascotGlyph.tsx` (unused after AskCard) went.
- The TUI asker row is computed in `frameLayout`, not inline in `AppView` (see above): the plan's “AppView calls askerLine” would have desynced `activeRows` from the painted frame.
- TUI workflow asks name the workflow (the plan only spelled out sub-agent/main): the Context rule covers workflows and `PermissionRequestOptions.workflow` is already there (plumbed as `PermissionController.pendingWorkflow`).\n- The mockup kit (`tools/mockup-kit/kit.js`) still draws the old origin glyph in its ask card: it is a hand-maintained design tool, not in the approved Files, and no test pins it to `AskCard.tsx`.

**Red before green** (`| tail` shown for each): the new `asker-line.test.ts` failed on “Cannot find module
'../src/asker-line.ts'”; the phone tests failed `origin.asker` Received `undefined` (4 fail) and “a lone main agent draws no band at all” before the code; the TUI tests failed `permissionAgentRow` Received `undefined` (8 fail). Every file is green now (`asker-line`, `ask-origin`, `ask-card`, `sheet-head-render`, `browser-ask-switch`, `permission-sheet-desktop`, `permission-agent-line`, `app-layout`: 103 pass / 0 fail; `app.test.tsx`: 125 pass / 0 fail).

**Mutation checks** (§9), both reverted after:
- `askerLine` main branch → always text ⇒ 4 failures (`askerLine` hidden case, `ask-card`, `app-layout` lone main).
- `activeRows` flag → `false` ⇒ `app-layout`'s “a main agent's asker row is part of activeRows” fails (the frame would overflow by one row).

**Screenshots.** `scripts/e2e-gate.sh <udid> --only 50-tool-toggles-shots` → `GATE PASS — 1 passed, 0 failed` (137 s); that flow is a screenshot walk through an `EDIT` ask on a session with no sub-agents, at **440 pt** (1320×2868 px), light + dark:
- `.tentacle/tmp/e2e-mobile/1796754619058/ios26/50-tool-toggles-shots/2026-12-08_193635/50-tool-toggles-shots/takeScreenshot/50-permission-light.png`
- `…/50-permission-dark.png`
That flow asserts ids only, so it passes on the old code too (it is the screenshot record, not the red/green proof; the element-walk test is). **Unverified:** the 402-pt pair and the “with sub-agents (line visible)” pair — neither is a flow in the approved Files list, and this run boots one device; the pure/layout tests pin the decision, but a reviewer should eyeball those two cells if they matter.

**Gate:** the orchestrator runs the full `bun run check` after this; `tsc -p apps/mobile --noEmit` and `biome check` on all 17 changed files are clean here.

## Review

*— (reviewer)*

**Verdict: APPROVE.** Gate subset: 93 pass (7 files) + app.test.tsx 125 pass + mockup/mascot-parity 33 pass; typecheck and lint clean. Full `bun run check` and the simulator e2e were not run.

Mutation: `askerLine` made to always return text → 5 tests failed (client, app-layout ×2, ask-card, sheet-head); reverted, tree clean.

Attacks tried: workflow named «Main agent» (kind decides, holds); null subagents rows (sub-agent ask still shown); no residual `perm-band` / glyph users (`mascot-glyph.ts` is kept for mockup-kit, tests green); trust (display only, no §7 effect). Observation (not blocking): the phone passes `workflowRuns: 0`, but workflow asks always show their line, so it is harmless.

*— claude-opus-5-5, 2026-12-08*
