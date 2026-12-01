# fix/tui-schedule-row — TUI shows `schedule_create` / `schedule_control` as raw JSON

> **Status:** implementation (APPROVED — orchestrator decisions below, owner delegated)
> **Branch:** `fix/tui-schedule-row`
> **Size:** S · **Blast:** contained · **Suited:** weaker model executes, standard in-context Review
> **Changelog:** `changelog.d/tui-schedule-row.fixed.md` — `- **A schedule call reads as a sentence in the TUI.** …`

## Context

*— claude-sonnet-5-5, 2026-12-01*

Owner 01/12 23:00: the TUI prints `● Schedule {"workflow":"rassegna-mattina","daily":"07:30"}`; the phone shows the same call as «Schedule daily 07:45 · workflow rassegna-…».

Root cause (one sentence): the TUI's `toolSubtitle` has no `schedule_*` case, so it hits `default: return tool.args` (`packages/tui/src/render-lines.ts:810-811`); the phone has no schedule formatter either — its text is the GENERIC `mcpRowArgs` key/value flattening (`apps/mobile/src/tool-summary.ts:268-292`, used for every name not in `SUMMARISED_TOOLS` by `rowSubtitle`, `tool-summary.ts:337-339`), so its order is just the args' key order («daily» first in that call). Two different, unplanned outputs, not a shared rule.

Other built-ins with the same raw-JSON fallback in the TUI (no `toolSubtitle` case; the phone flattens them via `mcpRowArgs`): `browser_*` (`packages/tools/src/browser.ts:48-57`), `desktop_*` (`desktop.ts:88-97`), `workload_shell`, `workflow`, `move_session`, `context_reset`, `agent_notify`, `step_verdict`. Labelled/handled already: shell, fs_*, search, agent_*, skill, chart, diagram, image_view, present. MCP tools (`mcp__*`) stay raw in the TUI on purpose (comment `tool-summary.ts:~296`, not changed here).

**Repro (to paste at Execution):** in `packages/tui/test/render-lines.test.ts` style (or `app.test.tsx` frame), render a `ToolItem` `{name:"schedule_create", args:'{"workflow":"rassegna-mattina","daily":"07:30"}', status:"ok"}`; frame contains `Schedule {"workflow":…}` today. Not yet run by the planner (no code written).

## Implementation

*— claude-sonnet-5-5, 2026-12-01*

### Load-bearing assumption

The phone can import a pure function from `@tentacle/core` — it already does (`apps/mobile/src/transcript.ts:16` imports `toolLabel` from `@tentacle/core`; `apps/mobile/package.json:11` depends on it), and the TUI imports `toolLabel` from core too (`render-lines.ts:20`). So ONE function in core serves both, no mirroring (the existing mirror + parity test, `tool-summary.ts:1-10`, is the debt this avoids).

### Preconditions

- Create schema fields: `prompt`/`workflow` (one of), `inputs[{name,value}]`, and one of `every` / `daily` / `at` (`packages/tools/src/schedule.ts:92-117`, description line 119). Control: `action` `list|delete`, `id` (`schedule.ts:174-178`).
- Labels already exist: `Schedule` / `Schedules` (`packages/core/src/tool-labels.ts:19-20`). Only the subtitle is missing.
- `SUMMARISED_TOOLS` is parity-pinned to the TUI's `toolSubtitle` cases by `apps/mobile/test/tool-summary.test.ts:155-190`: adding a TUI case REQUIRES adding it to the list (test fails otherwise).
- Core is pure/no-I/O (`packages/core/src/tool-groups.ts:1-6`); no protocol, persistence or §7 invariant touched.

### Design

Recommended options (orchestrator decisions, **#### Orchestrator decisions** — all chosen, none weakens a §7 trust rule):

1. New `packages/core/src/tool-subtitles.ts` (exported from `core/src/index.ts`), pure:
   - `scheduleSubtitle(name, rawArgs): string | null` — `schedule_create`: `<timing> · <what>`, timing = `every 10m` | `daily 07:30` | `at <at>`; what = `workflow <name>` or `prompt <text flattened to one line>`; fixed order (timing first, then target) so phone and TUI agree regardless of key order; `inputs` omitted. `schedule_control`: `list` | `delete <id>` (just `delete` without id). Unparseable / unknown shape → `null`, caller uses its existing fallback (TUI raw args, phone `mcpRowArgs`) — never an empty row.
   - `argsLine(raw)` — the phone's `mcpRowArgs` moved verbatim (with `objectOf`, `flatten`, `basename`, `PRIMARY_KEYS`) so the TUI can use the SAME one-line flattening for the other built-ins. Mobile's `mcpRowArgs` becomes a re-export (its tests keep passing unchanged).
2. TUI `toolSubtitle` (`render-lines.ts:733`): add `case "schedule_create": case "schedule_control": return scheduleSubtitle(...) ?? tool.args;` and, in `default`, `tool.name.startsWith("mcp__") ? tool.args : argsLine(tool.args)` — built-ins (browser/desktop/workflow/…) stop printing JSON; MCP unchanged (deliberate TUI behaviour).
3. Phone `subtitleOf` (`tool-summary.ts:~96`): add the same two cases calling `scheduleSubtitle`; add both names to `SUMMARISED_TOOLS`; add `schedule_control` to `ROW_SAYS_ALL` (row already says it all). The phone's text for a schedule row changes only in ordering/`prompt` wording (accepted: owner asked for the same summary).

#### Orchestrator decisions

- D1 Shared function in core (not a TUI mirror): chosen — AGENTS §7 pure-module rule; removes drift.
- D2 Fixed order timing → target; `inputs` left out of the row (visible in the expanded body/permission prompt): chosen.
- D3 Generic `argsLine` for non-MCP built-ins in the TUI: chosen (same fix class, phone already formats them); MCP rows left raw in TUI.

### Files

1. `packages/core/src/tool-subtitles.ts` (new) + `core/src/index.ts` export + `packages/core/test/tool-subtitles.test.ts`.
2. `packages/tui/src/render-lines.ts` (`toolSubtitle`: 2 cases + default) + frame/unit tests.
3. `apps/mobile/src/tool-summary.ts` (`subtitleOf` cases, `SUMMARISED_TOOLS`, `ROW_SAYS_ALL`, `mcpRowArgs` → core re-export).
4. `changelog.d/tui-schedule-row.fixed.md`.

### Failure modes

- Malformed/non-object args, array, missing both prompt and workflow, unknown extra keys → `scheduleSubtitle` returns `null` → existing fallback; no throw (JSON.parse in try/catch).
- Streaming partial args (call still arriving): same `null` path; row updates when args complete.
- Very long prompt: flattened to one line; the row's existing width cut (`fitSubtitle`) truncates with `…`; full text stays in the expanded body.
- Old sessions' logs replay through the same function — no persisted-format change.
- Mobile/TUI drift: guarded by one source plus the existing parity test.

### Tests

Red first (§9), shown failing on current code:
- TUI frame test with the owner's exact call `{"workflow":"rassegna-mattina","daily":"07:30"}` → expects `Schedule daily 07:30 · workflow rassegna-mattina`, and NOT `{"workflow"`. Red today (raw JSON in frame).
- Core unit table: every/at/daily × prompt/workflow; key-order independence (daily before workflow and reverse give the same string); `inputs` ignored; control `list`, `delete sc-3`, `delete` without id; garbage → `null`; `argsLine` cases moved from the mobile tests.
- TUI: `browser_open {"url":…}` reads the URL, not JSON; `mcp__x__y` still raw (non-vacuity of the prefix guard).
- Mobile: `tool-summary.test.ts` parity test passes with the two new names; a schedule row subtitle equals the TUI's for the same args (import the core function in both tests).
- Mutation check: drop the TUI case → frame test fails.

## Execution

*— claude-sonnet-5-5, 2026-12-01*

- Load-bearing check holds: `@tentacle/core` is imported by the TUI (`render-lines.ts`) and by mobile (`transcript.ts`).
- RED (before any code): `bun test packages/tui/test/render-lines.test.ts -t "schedule_create|built-in tools without"` → 2 fail: schedule row received raw `{"workflow":…}`; `browser_open` received `{"url":"https://a.b/c"}` instead of `https://a.b/c`.
- Built: `packages/core/src/tool-subtitles.ts` (`argsLine` = mobile's `mcpRowArgs` moved verbatim; `scheduleSubtitle`), exported from `core/src/index.ts`; TUI `toolSubtitle` two cases + `default` (MCP raw, built-ins `argsLine`); mobile `subtitleOf` cases, `SUMMARISED_TOOLS`, `ROW_SAYS_ALL`, `mcpRowArgs` now an alias of `argsLine`; fragment `changelog.d/tui-schedule-row.fixed.md`.
- GREEN: core `tool-subtitles.test.ts` + TUI `render-lines.test.ts` + mobile `tool-summary.test.ts` (incl. parity guard and phone-equals-core test) pass; `bun test packages/tui/test` + those = 3602 pass, 0 fail. Biome clean on changed files.
- Mutations: (1) schedule case returns `tool.args` → schedule test fails; (2) `default` always `argsLine` (no `mcp__` guard) → the new MCP assertion AND existing "unlabelled (MCP) tool keeps raw args" fail. Reverted.
- Drift/env: no drift from the plan. This worktree has no `apps/mobile/node_modules`, so mobile tests could not resolve `@tentacle/core` (pre-existing: `transcript.test.ts` fails the same); I created an untracked, gitignored symlink `apps/mobile/node_modules/@tentacle/core → packages/core` to run them. Whole-repo typecheck/lint/suite NOT run (orchestrator's gate); `tsc` shows no errors in the touched files (mobile third-party module errors are the missing install).

## Review

*— (pending)*

*— claude-opus-5-5, 2026-12-01*

Verdict: PASS. Diff reviewed (main...HEAD). Ran core tool-subtitles + all packages/tui/test + mobile tool-summary: 3602 pass, 0 fail. `bun run lint` clean; `bun run typecheck` clean (all four tsc projects). No §7 invariant touched (pure core fn; no protocol/persistence/IO). Premise holds: core is already imported by TUI and mobile. Failure modes (malformed/streaming/array/missing fields) return null → existing raw fallback; no throw. MCP guard keeps `mcp__*` raw. Mutation non-vacuity taken from Execution (not re-run; code not edited). No mobile e2e run: row-text change only, covered by the parity + phone-equals-core unit test. No HIGH/MEDIUM findings.
