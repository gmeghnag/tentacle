# feat/subagent-slug-model — sub-agent model on every row, and a name the model gives

> **Status:** implementation (APPROVED)
> **Branch:** `feat/subagent-slug-model`
> **Size:** L · **Blast:** load-bearing · **Suited:** strong model executes; mandatory fresh-context Review (protocol + session-log marker + the §7 "pod is not trusted" display path)
> **Changelog:** `changelog.d/subagent-slug-model.added.md` (user-visible: names in the sub-agent list, the model on every row)

`Type: feat · Size: L · Blast: load-bearing · Suited: strong exec + fresh-context review`

## Context

*— claude-opus-5-5, 2026-12-01*

Owner decisions (01/12):

1. **Model on every row.** The sub-agent list (TUI dropdown `packages/tui/src/background-list.ts`, the phone's Activity sheet + child detail; the site mock follows the TUI) shows the model on EVERY sub-agent row, same column. A row on the main agent's model is DIMMED (luminance only — the owner is colour-blind, never hue); a different model is full ink. Today the column exists only when some row runs another model, and inherited rows leave it empty.
2. **The model names a sub-agent.** `agent_task` gets an optional `name` (slug: lowercase `a-z0-9` and `-`, ≤ 20 chars, starts with a letter). The slug is what the person SEES and how they ADDRESS it (the list, the `→ <slug> · enter sends…` rule, sending it a message). `sa-N` stays the stable key (session log, wire ids, persistence). Missing/invalid → `sa-N`, never an error to the model. Duplicate in the session → `<slug>-2`, `-3`, …
3. **Wire:** optional additive fields (no `PROTOCOL_VERSION` bump; strip schemas). The phone shows the slug when present, `sa-N` otherwise. The `subagent_background` log marker gains the optional field (additive; NOT a new critical type).

> **OWNER AMENDMENT 4 (01/12 18:10, after the plan — overrides the plan wherever it says the person SEES `sa-N`):** the FALLBACK label is **`agent #N`** (the N of `sa-N`), never `sa-N`. It is shown whenever there is no valid name: list rows, the `→ agent #1 · enter sends to agent #1` rule, notices, the phone. It matches the status pill «3 agents». The person can ADDRESS a sub-agent by `#N` or by its slug; `sa-N` stays internal only (log, wire ids, tool results to the MODEL may keep `sa-N`). Tests pin `agent #N` where they pin the paint of an unnamed child.

Scope: TUI + agent tool + protocol + client bounding + mobile + persistence round-trip (a reload shows the slug). Phone/Mac parity.

**Repro** (2026-12-01, on `eb07459d`; `.tentacle/tmp/subagent-slug-model/repro.ts`, run from the worktree root with `bun <path>`):

```ts
import { SubagentRowSchema } from "../../worktrees/subagent-slug-model/packages/protocol/src/index.ts";
import { backgroundListView, rowText } from "../../worktrees/subagent-slug-model/packages/tui/src/background-list.ts";
const base = { agentType: "general", state: "running", toolUses: 3, tokens: 1200, startedAt: 0, tail: [] as string[] };
const show = (rows) => backgroundListView({ rows, focus: { kind: "input" }, width: 120, now: 60_000 }).rows.map((r) => JSON.stringify(rowText(r)));
// A) all inherited   B) one on another model   C) wire row keeps `name`?
// D) (bun -e) LogSubagentBackgroundEntrySchema.parse({...marker, name: "fix"}) keeps `name`?
```

```
A) all inherited:
"  ● sa-1  map the repo   3 tools · 1.2k · 1m 0s"
"  ● sa-2  fix tests      3 tools · 1.2k · 1m 0s"
B) one on another model:
"  ● sa-1  map the repo          3 tools · 1.2k · 1m 0s"
"  ● sa-2  fix tests      qwen   3 tools · 1.2k · 1m 0s"
C) wire row keeps name? false
D) log marker keeps name? false
```

A: no model column at all. B: the inherited row's cell is blank. C/D: a `name` is stripped on both the wire and the log. After the change: A and B show a model on both rows (the inherited one dimmed), and C/D print `true`.

## Implementation

*— claude-opus-5-5, 2026-12-01* — **APPROVED** (owner delegated the details; choices under *Orchestrator decisions*; none weakens a §7 trust rule)

### Load-bearing assumption

**`sa-N` is the only KEY anywhere; the name is a paint-time label.** Every method, state key and kind test takes the wire id, so a label can be resolved from the rows at paint time without touching addressing:

- The panel's methods take the id: `SubagentMessageParamsSchema.agentId = SubagentAgentIdSchema` (`packages/protocol/src/session.ts:781-786`); `agent_control` takes `agent_id` (`packages/tools/src/agent-control.ts:61-65`).
- The TUI's ONE key space is the wire id, and the kind is read from the id alone (`dockKindOf`, `packages/tui/src/background-focus.ts:78-89`; `openable` by prefix, `packages/tui/src/keys/layer-dock.ts:39`).
- The id is minted once, synchronously, by the ledger (`AgentJobLedger.nextId`, `packages/core/src/agent-job-ledger.ts:143-147`) inside `HostedSession.backgroundAgent` (`packages/daemon/src/hosted-session.ts:2961-2982`), called synchronously from `launched` (`hosted-session.ts:1564-1570`) — so assigning the name in the same synchronous step has no race between two concurrent `agent_task` calls.

Hence the person "addresses by slug" by SEEING the slug on the row/rule they select; what is sent stays the id. No method takes a name.

### Preconditions

- Wire row: `SubagentRowSchema` (`packages/protocol/src/session.ts:731-765`) is a strip `z.object`, lenient by design (comment `session.ts:725-728`: "no member is bounded here — the client cuts"); it rides `subagents` (`packages/protocol/src/updates.ts:438-441`, class `display` at `updates.ts:637`) and the snapshot (`session.ts:1712`). `model` means "absent = same model as the main agent" (`session.ts:746-755`).
- The daemon builds rows in `subagentRows` (`packages/daemon/src/subagents-view.ts:33-56`), drops `model` when ids match (`subagents-view.ts:65-75`), and skips identical frames with `sameRows` (`subagents-view.ts:77-…`, member by member).
- The client rebuilds each row field by field in `boundRow` (`packages/client/src/subagents.ts:~12-40`): a new field is DROPPED unless added there. A pod's daemon is not trusted (comment in `boundRow`).
- Log marker: `subagent_background` = `agentId/callId/agentType/description` (`packages/protocol/src/session-log.ts:278-285`), non-critical (`session-log.ts:609`), strip schema. The ledger is the one transition set for live + replay (`agent-job-ledger.ts:9-27`): `background` (`:153-177`), `segmentFacts` re-emits (`:253-277`), `adopt` (`:291-299`), `fromHistory` seeds the counter from `sa-N` in message text (`:107-141`), `subagentLoadNotes` replays markers into notes (`:382-407`), whose text uses `subjectOf` (`:332-335`). Loads: daemon `session-log-store.ts:1400`, `daemon-state-file.ts:701`; the session's live ledger: `hosted-session.ts:1404` (`fromHistory(messages)` — messages only, not markers).
- Tool: `agent_task` input schema `packages/tools/src/task.ts:375-399` (`background` offered only when wired); background result text `task.ts:504-508`; moved result `movedText` `task.ts:221-223`; spec `{callId, agentType, description}` (`task.ts:264`, `:482`). The host seam: `AgentJobHost.launched(spec): string` (`packages/core/src/agent-jobs.ts:30-33`), used by `start` (`agent-jobs.ts:509`) and the move (`agent-jobs.ts:574`); rows `AgentJobRow` (`agent-jobs.ts:220-245`).
- TUI: row mirror `BackgroundAgentRow` (`packages/tui/src/background-view.ts:15-40`); columns `rowColumns` (`background-list.ts:247-280`, model column only if some row has one), `paintRow` (`:283-340`, model tone `dim`/`accent`), items built in `backgroundListView` (`:446-493`, `model: row.model ?? ""`); armed meta `stop ${row.id}? ctrl+x` (`:198`); caller `packages/tui/src/app-layout.ts:383-392`. The main model's painted label is `shownModel` (`packages/tui/src/App.tsx:713-717`, from `modelLabel ?? model`, `App.tsx:289`), already passed to `inputRuleText(rule, model, width)` (`packages/tui/src/status-line.ts:50`), whose target branch paints `─ → ${rule.id}` (`status-line.ts:57-70`). Other id paints: `subagentNotifyNotice` (`packages/tui/src/subagent-notify.ts:23-34`), the user-message notice (same file, below), quit names `backgroundNames` (`background-view.ts:56-58`, used by `keys/layer-dialog.ts:143`, `useQuitClear.ts:199`), the permission prompt's child (`permission-ui.ts:54`).
- `dim` tone is luminance only: SGR 2 in dark, grey `#6b6b6b` in light (`packages/tui/src/theme.ts:148-150, 211, 278, 344-345`).
- Phone: Activity live row meta joins `[row.id, agentType, model?, state?, steps, elapsed]` (`apps/mobile/src/activity.ts:104-125`); finished rows `activity.ts:147-158`; detail meta + placeholder + stop title (`apps/mobile/src/subagent-detail.ts:155-185`, `:330`). The main model the header shows: `modelOf()` = `infoPort.daemon().model` (`apps/mobile/src/session-screen-controller.ts:1091-1094`, `:1183`). The Mac has no sub-agent surface of its own (`native/desktop-mac` has no sub-agent code; grep), so parity = the same `apps/mobile` modules.
- No site mock lives in this repo (the mockup kit has no background-list case: `scripts/mockup-kit/tui-cases.ts`).

### Orchestrator decisions

Recommended option taken for each delegated detail:

- **D1 — Model fill on the CLIENT, no wire meaning change.** Keep `model` = "absent ⇒ same as main". Each client fills an inherited row with the main model label IT already paints (TUI `shownModel`; phone header `modelOf()`), and dims exactly the rows whose `model` is absent. *Why:* no field changes meaning, the dim rule cannot disagree with the daemon's own id comparison (`subagents-view.ts:65-75`), and the text equals the label the user already reads as "main". Phone with no header model → the token `main model`, dimmed.
- **D2 — Model tone ignores selection.** Inherited = `dim`, different = `normal` (full ink), on selected rows too, so the distinction never disappears under the cursor. Jobs/schedules get a blank cell (column alignment kept).
- **D3 — Narrow widths:** the model column follows the type column's tier (`TIER_TYPE = 60`, `background-list.ts:40`): below it, it leaves ALL rows (alignment holds). At ≥ 60 cells it is on every agent row.
- **D4 — One grammar, in `@tentacle/protocol`:** `SUBAGENT_NAME_MAX = 20` and `isSubagentName(s)`: `/^[a-z][a-z0-9-]{0,19}$/` AND NOT `/^(sa|bg|sc)-\d+$/` (an id-shaped name would let a label impersonate another item's id). No coercion (no lowercasing/trim): invalid ⇒ unused.
- **D5 — Schemas lenient, readers validate.** Wire `SubagentRow.name: z.string().optional()` (lenient like its siblings: a bad name must not fail the whole `subagents` frame); log `name: z.string().max(64).optional()` (bounded like `agentId`; a bad value must not cost the marker). Every reader (client `boundRow`, the ledger replay, the TUI/phone resolver) applies `isSubagentName` and treats a failure as absent.
- **D6 — Authority = the daemon's ledger.** `AgentJobLedger` assigns: `requested` valid → that slug if free, else `<base>-N` from N=2, base cut so the whole is ≤ 20 (trailing `-` of the cut base removed), skipping taken and id-shaped candidates, giving up after N=99 → no name. Names are never released in a ledger's lifetime (a finished child's slug is not reused). `fromHistory` also reserves every `(name: <slug>)` found in message text (the same scan that reserves `sa-N`, `agent-job-ledger.ts:115-139`), so a restarted session does not reuse a slug the model has seen.
- **D7 — The model-visible text:** one form, `agentRef(id, name)` = `sa-3 (name: fix-tests)` (or `sa-3`): used by the background and moved tool results and by `subjectOf` in the load notes. An unused requested name adds ONE sentence to the result (not `isError`): `The name "<first 40 chars>" was not used (lowercase a-z, 0-9, '-', at most 20, starting with a letter); call it sa-3.` A suffixed name is simply the name in the result.
- **D8 — `agent_control` accepts a live child's name as an alias** of its id (resolved through the rows `AgentJobs` holds; an id always wins; unknown → today's error). *Why:* the model chose the name and reads it back; refusing it would make a slip cost a turn. Daemon-side, pod-local tool: no laptop effect.
- **D9 — The label resolver (TUI and phone, one pure function each side):** `agentLabel(id, rows)` = the row's `name` if `isSubagentName` and UNIQUE among the current rows, else `id`. Applied to: list id column, armed `stop <label>? ctrl+x`, drawer head, input rule `→ <label>`, notices built while the row exists, quit names, permission prompt's child token (inside its existing "sub-agent" framing). A frozen drawer uses its frozen row. `name` offered on `agent_task` only when `background` is wired (same gate, `task.ts:388-398`); a foreground child that never moves gets no name (it never has a row).
- **D10 — Adopt collision:** `AgentJobLedger.adopt` keeps an adopted job's name if free, else re-suffixes it by D6 (deterministic).
- **D11 — No `PROTOCOL_VERSION` note.** Additive optional fields, `subagents` stays `display`; the marker stays non-critical. Run `bun run schema:export` on the branch if `protocol/test/json-schema.test.ts` reports drift (the snapshot carries `SubagentRow`).

### Design

Data flow, one authority, both ends wired:

1. `agent_task{name?}` → `AgentJobSpec.requestedName?` (`task.ts:264`, `:482`).
2. `AgentJobHost.launched(spec)` returns `{ agentId, name? }`; `HostedSession.backgroundAgent` calls `ledger.nextId()` then `ledger.background({…, requestedName})`, which assigns the name (D6) and returns the marker body with `name` when assigned; logged + persisted as today (`hosted-session.ts:2966-2980`). If the ledger returns `null` (duplicate), no name.
3. `AgentJobs` stores the name in the job → `AgentJobRow.name?` → `subagentRows` emits `name` (bounded `wireLine(…, 64)`), `sameRows` compares it. `AgentJobStart` (ok) and `slot.adopt` return the name for the tool result (D7).
4. Ledger: `AgentJob.name?`; `segmentFacts` re-emits it; `subagentLoadNotes` passes `entry.name` (validated) to `background`; `subjectOf` uses `agentRef`. A marker WITHOUT name yields byte-identical notes to today.
5. Client `boundRow` keeps `name` iff `isSubagentName(clean(name))`.
6. TUI: `BackgroundAgentRow.name?`; `backgroundListView` gains `mainModel: string`; agent items carry `model: row.model ?? mainModel`, `inherited: row.model === undefined`, `label: agentLabel(...)`; `rowColumns` widens the id column to the widest label; `paintRow` tones per D2/D3. `InputRule` target carries `label` (paint) beside `id` (key). Callers pass `shownModel`.
7. Phone: `ActivityRowView` / detail view gain `metaParts: readonly { text: string; dim: boolean }[]` (the joined `meta` stays for accessibility/tests); the model part is always present on a live row (D1); the id token becomes the label; placeholder `Message <label>…`, `Stop <label>?`. Components render `dim` parts with the sheet's existing dimmed text token (luminance only, no new colour).

### Files

Dependency order:

1. `packages/protocol/src/session.ts` — `SUBAGENT_NAME_MAX`, `isSubagentName`, `SubagentRowSchema.name`. `packages/protocol/src/session-log.ts` — marker `name`. (export via the package index.)
2. `packages/core/src/agent-job-ledger.ts` — `AgentJob.name`, assignment, `names` reservation, `fromHistory` scan, `segmentFacts`, `adopt`, `agentRef`/`subjectOf`, `subagentLoadNotes`. `packages/core/src/agent-jobs.ts` — spec `requestedName`, `launched` return, job/row `name`, `AgentJobStart`/adopt return, name→id alias lookup.
3. `packages/tools/src/task.ts` — `name` in the schema (with `background`), spec, result texts. `packages/tools/src/agent-control.ts` — alias + description.
4. `packages/daemon/src/hosted-session.ts` — `launched`/`backgroundAgent`. `packages/daemon/src/subagents-view.ts` — `name`, `sameRows`.
5. `packages/client/src/subagents.ts` — `boundRow`.
6. `packages/tui/src/background-view.ts` (`name`, `agentLabel`, labels for quit names), `background-list.ts`, `app-layout.ts` (pass `shownModel`), `status-line.ts` + its rule builder (label), `subagent-notify.ts`, `permission-ui.ts` (child token), the drawer head in `background-list.ts`.
7. `apps/mobile/src/activity.ts`, `subagent-detail.ts`, their components (`screens/session/SheetsPane.tsx` and the detail screen), and the input that carries the header model into `activityView`.
8. `changelog.d/subagent-slug-model.added.md`.

### Failure modes

- **Missing / invalid / id-shaped name** → no name; rows and rules show `sa-N`; the tool result says why in one sentence (D7), not an error.
- **Duplicate** → `-2`, `-3`…; a 20-char base is cut so the result is ≤ 20; base `sa`/`bg`/`sc` (every suffix id-shaped) or > 99 collisions → no name (`sa-N`). Never a throw.
- **Hostile/buggy pod daemon** (§7: pod not trusted) sends a name with escapes, > 20 chars, id-shaped, or two rows with one name → `boundRow` drops invalid ones; `agentLabel` shows ids for a non-unique name. A name never selects or approves anything (keys stay ids), so it cannot create an effect on the laptop. An over-64 name in a pod's log marker makes that one non-critical entry refused (as any other over-bound field today).
- **Version skew:** older client strips `name` → `sa-N` (today). Older daemon sends none → `sa-N`. An older build reading the log drops `name`; if it rewrites the segment, the name is lost → reload shows `sa-N` (display only, accepted).
- **`/model` mid-session:** the daemon recomputes `model` per frame against the current id; the TUI fills with the current `shownModel` → tones converge on the next frame. Daemon with no main id (`subagents-view.ts:69-72`) → `model` present though equal → full ink (pre-existing, unchanged).
- **Restart:** a running child is lost → its lost note names the slug (`subagentLoadNotes`); the new ledger reserves the slug from that text, so a new child does not reuse it.
- **Child ends:** its row leaves; an open drawer keeps its frozen row (with name); a later notice whose row is gone shows the id (honest fallback).
- **Narrow terminal:** below 60 cells the model column leaves all rows (D3); the id column is the widest label (≤ 20), the title shrinks under the existing `MIN_DESC` rule.

### Tests

Red before green for each (write, show it failing on the pre-change code on the property's assertion, then implement). Confirm non-vacuity by mutation where named.

- **protocol** (`packages/protocol/test/…`): `isSubagentName` table — `fix-tests` ✓, `a` ✓, 20 chars ✓; 21 chars, `Fix`, `1abc`, `-a`, `fix_tests`, `""`, `é`, `sa-3`, `bg-1`, `sc-2` ✗. `SubagentRowSchema` keeps `name`; a row without it still parses. Marker keeps `name`; a marker without it still parses (repro C/D become `true`).
- **core ledger** (existing ledger test file): assignment (valid, missing, invalid, duplicate → `-2`/`-3`, 20-char base duplicate ≤ 20, base `sa` → none, name never reused after `noteSeen`); `segmentFacts` carries `name`; `fromHistory` reserves `(name: x)`; `subagentLoadNotes` note text contains `sa-3 (name: fix-tests)` and is byte-identical to today with no name; `adopt` collision re-suffix. Mutation: drop the reserved-shape check → `sa` duplicate test fails.
- **tools**: `agent_task` schema exposes `name` only with `background`; background and moved results name the slug; an invalid name adds the sentence and is not `isError`; `agent_control` resolves a live child's name, an id wins over a same-text name, unknown name → today's error.
- **daemon**: `subagentRows` carries `name`; `sameRows` false when only `name` differs; persistence round-trip through the existing `subagent_background` daemon test (write a session with a named child ended-undelivered and one running → reload via `session-log-store` → notes name both slugs; the reloaded live ledger then assigns `fix-tests-2` for a new `fix-tests`).
- **client** (`packages/client/test/…subagents…`): `boundRow` keeps a valid name; drops `"Evil\u001b[31m"`, `"sa-2"`, a 64-char name; absent stays absent.
- **TUI** (`packages/tui/test/background-list…`, `status-line…`): every agent row has a model segment; inherited → tone `dim`, different → `normal`, also when selected; jobs/schedules blank; below 60 cells no model column; label column shows the slug; two rows with one name → both ids; armed meta `stop fix-tests? ctrl+x`; `inputRuleText` target `─ → fix-tests · enter sends…`; quit names use labels. One `ink-testing-library` frame (pattern of `packages/tui/test/app.test.tsx`) showing the slug and model text on both rows. Mutation: paint inherited with `normal` → the tone test fails.
- **mobile** (`apps/mobile/test/activity…`, `subagent-detail…`): label replaces `sa-N`; model part present on every live row, `dim` iff inherited; no header model → `main model` dimmed; placeholder/stop title use the label; invalid/duplicate names → id.
- **Gate:** `bun run check` (typecheck incl. `tsc -p apps/mobile`, lint clean, tests: only the 5 opt-in skips).

### Notes / debt

- The **site mock** is not in this repo: it follows the TUI out of tree (owner's "the site mock follows the TUI"); flag it to whoever maintains it after merge.
- `background_exit` / `subagent_notify` / permission frames carry only the id; a label is resolved from the live rows, so a notice after the row is gone shows `sa-N`. Adding `name` to those frames is deliberately left out (smaller wire change); revisit if the owner wants the slug there too.

## Execution

*— claude-opus-5-5, 2026-12-01* (resumed DeepSeek's partial tree after its watchdog stop; its protocol/core/tools/daemon/client/TUI edits kept after review, fixes below)

**Load-bearing check (holds):** every key is still the wire id. The unchanged frame tests that assert what is SENT still pass on `sa-N` while the paint is the label: `api.messages` `[{ agentId: "sa-1", … }]` and `api.killSubagents ["sa-1"]` (`packages/tui/test/subagent-panel-frames.test.tsx`, `dock-type-through-frames.test.tsx`); `agent_control` resolves a name to the id before any action (`packages/tools/src/agent-control.ts`, `AgentJobs.resolveAgentId`).

**Repro after** (same script, `mainModel: "opus"` added — the view now requires it):
```
A) all inherited:
"  ● agent #1  map the repo   opus   3 tools · 1.2k · 1m 0s"
"  ● agent #2  fix tests      opus   3 tools · 1.2k · 1m 0s"
B) one on another model:
"  ● agent #1  map the repo   opus   3 tools · 1.2k · 1m 0s"
"  ● agent #2  fix tests      qwen   3 tools · 1.2k · 1m 0s"
C) wire row keeps name? true
```
(D, the log marker, is pinned by `packages/protocol/test/subagent-name.test.ts`.)

As built, in plan order:
1. **protocol** — `SUBAGENT_NAME_MAX`, `isSubagentName`, `SubagentRow.name`, marker `name` (≤ 64). `protocol.json` regenerated (`bun run schema:export`, +7 lines). No `protocol.d/` note (D11).
2. **core** — ledger `assignName` (D6), `names` never released, `fromHistory` reserves `(name: x)`, `segmentFacts`/`subagentLoadNotes` carry it, `agentRef`/`subjectOf` (D7). `adopt` (D10): fixed DeepSeek's version, which kept an un-assignable name unchecked — it now drops it. `AgentJobs`: spec `requestedName`, `launched` returns `{agentId, name?}`, rows/exit carry `name`, `resolveAgentId` (D8); removed a duplicated doc comment DeepSeek left.
3. **tools** — `agent_task{name}` only with `background`, results via `agentRef`, the one-sentence "not used" note (not `isError`); `agent_control` alias.
4. **daemon** — `backgroundAgent` returns `{agentId, name?}`; `subagentRows` emits `name`, `sameRows` compares it.
5. **client** — `boundRow` keeps a name only if `isSubagentName`; `@tentacle/client` re-exports `isSubagentName`/`SUBAGENT_NAME_MAX` (drift: the TUI has no runtime dep on `@tentacle/protocol`, so `agentLabel` imports the grammar through the client).
6. **TUI** — `agentLabel`/`unnamedLabel` (now validating with `isSubagentName`, D5), model on every agent row with `mainModel = shownModel` (dim inherited / normal different, selection-independent, blank for jobs, gone below 60 cells), labels in the list, armed meta, drawer head, `→ <label>` rule, notices, quit names, permission line. **Drift (amendment 4, "never `sa-N` to the person"):** also the pill's `▲ <label> asks` / `✓ <label> done` and the `not sent to <label>` refusal notices (`app-layout.ts`, `useDock.ts`) — not in D9's list but visible paints. ~30 existing frame tests re-pinned from `sa-N` to `agent #N` (paint only; key assertions untouched); `app-frames` inline snapshots updated (diff = exactly the label + model column).
7. **mobile** — new pure `apps/mobile/src/subagent-label.ts`; `ActivityRowView` / `SubagentDetailView` gain `label` + `metaParts` (`meta` stays the joined string); the live model part is always present (`main model` with no header model); placeholder `Message <label>…`, `Stop <label>?`, the row Stop's a11y label. Components paint a non-dim part with `palette.label` over the `palette.sec` caption (luminance only, no new colour). The header model reaches the sheet through the hub slice (`session-store.ts`: `view.headerModel` → `["header", "hub"]`). A finished child's detail keeps today's "model only when it differs" (no live main to compare).
8. `changelog.d/subagent-slug-model.added.md`.

**Tests added:** `packages/protocol/test/subagent-name.test.ts`; ledger/jobs/tools/daemon/client cases (DeepSeek's, reviewed); `packages/tui/test/subagent-slug-model.test.ts` (12); one Ink frame test in `subagent-panel-frames.test.tsx`; `apps/mobile/test/subagent-slug-model.test.ts` (6).

**Runs** (narrow, per slice): core+protocol+daemon+client+agent+cli selection 2322 pass / 0 fail; tools+TUI dir+persistence 4642 pass after the schema refresh; TUI dir 3497 pass / 0 fail; mobile (activity, subagent-detail, new file) 61 pass / 0 fail.

**Mutations (each red, then reverted and green):**
- ledger: drop `!isSubagentName(candidate)` in `assignName` → `a base whose every suffix is id-shaped gets no name at all` fails.
- daemon: `sameRows` without `row.name === other.name` → `a name alone makes a frame necessary` fails.
- client: `boundRow` without `isSubagentName` → 2 fails (escape/id-shaped/over-long dropped; snapshot bounded).
- TUI: inherited model tone `normal` → 2 fails (tone; selection-independent tone).
- mobile: inherited model part `dim: false` → 3 fails.

**Unverified here (environment):** this worktree has no `apps/mobile/node_modules`, so `tsc -p apps/mobile` and the React-dependent mobile tests could not run; the touched mobile modules + tests were typechecked with a scratch tsconfig (paths → worktree packages; only 3 unrelated missing-dep errors) and run with `bun test --tsconfig-override`. The `.tsx` component edits (`ActivityRow.tsx`, `SubagentDetail.tsx`, `SessionScreen.tsx`) are verified by the gate's `tsc -p apps/mobile` only. Red-on-base for the new TUI file could not be run (linking `node_modules` into a scratch copy needs approval); non-vacuity is shown by the mutations above. The full `bun run check` is the orchestrator's gate.

## Review

*— claude-opus-5-5, 2026-12-01*

**Verdict: PASS** (no HIGH/MEDIUM).

- **Gate (narrow):** 18 touched test files (protocol, core ledger/jobs, tools task/agent-control, client, daemon log-store/seam/progress, TUI slug/list/panel/notify, mobile activity/detail/slug, `json-schema`) → 414 pass / 0 fail. `bun run lint` clean (3061 files). `bun run typecheck` green, `tsc -p apps/mobile` included. Full `bun run check` not run here (that's the orchestrator's merge gate).
- **§7 "pod is not trusted":** a name never becomes a key. Every method, `dockKindOf`, testID and stop/message call still takes the `sa-N` id. `boundRow` (`packages/client/src/subagents.ts:45`) keeps a name only if it passes `isSubagentName(clean(...))`. The grammar can't produce `#` or a space, so a name can't impersonate `agent #N`. It also refuses id-shaped names (`sa-N`, `bg-N`, `sc-N`). `agentLabel`/`subagentLabel` fall back to `agent #N` when two rows share a name. In the permission prompt the label sits inside the existing "· background" sub-agent line and decides nothing. No laptop effect is reachable through a name.
- **Protocol:** both fields are additive optional. `subagents` stays `display` and the marker stays non-critical, so no `protocol.d` note is needed. `protocol.json` is regenerated and `json-schema.test` passes.
- **Mutation:** my own mutation script was blocked by the sandbox, so I didn't re-run it. Non-vacuity was checked by reading the tests: `packages/client/test/subagents.test.ts:388-390` fails if the `isSubagentName` gate is dropped. Execution's mutation list (TUI tone, mobile dim) matches the assertions in the tests.
- **Low/nit (not blocking):**
  - `unusedNameText` (`packages/tools/src/task.ts:233`) blames the grammar even when a valid name ran out of suffixes past `-99`.
  - `AgentJobs.resolveAgentId` (`packages/core/src/agent-jobs.ts:497`) matches names on running children only, so `status <name>` on a finished child answers "no such".
  - `AgentJobLedger.adopt`'s D10 re-suffix has no caller in `src` yet.
- **Not run:** the mobile simulator e2e gate (optional). The mobile view-models are covered by the unit tests above.
