# fix/tui-bg-agent-row-id — a background `agent_task` row never shows `sa-N`

> **Status:** implementation (APPROVED) · execution · review
> **Branch:** `fix/tui-bg-agent-row-id`
> **Type:** fix · **Size:** S · **Blast:** contained (display only: no protocol, persistence or tool-result change) · **Suited:** Sonnet, standard Review
> **Changelog:** `changelog.d/tui-bg-agent-row-id.fixed.md`

## Context

*— claude-sonnet-5-5, 2026-12-05*

Job/agent ids are never shown in the UI (owner decision 4, `docs/feat/job-rows-s2.md:22`).
A background `agent_task` row breaks this: it draws the model-facing tool result
(`packages/tools/src/task.ts:543`, and the moved text `:227-228`). The job
projection builds a launch view for `shell` only
(`packages/core/src/job-reads.ts:360`, s3 D7), so the generic body prints the
result.

- **Trigger:** an `agent_task` row whose result is a launch text: `started in
  background as …` (live and resumed), or `moved to background as …` on a row
  with no live `sub` (resumed).
- **Magnitude:** the whole result text, id included.
- **Collateral, phone (confirmed):** (a) same projection, so the step's output is
  the same text; (b) the card link reads `sa-1 · Activity ›`, a11y `Open sa-1 in
  Activity` (`apps/mobile/src/screens/transcript/TranscriptRow.tsx:940,948`);
  (c) a live moved row reads `Moved to background · sa-N`
  (`apps/mobile/src/tool-summary.ts:205-208`, pinned at
  `apps/mobile/test/tool-summary.test.ts:265-271`). (c) was found by reading,
  (a) and (b) are in the repro.

**Repro** (run 2026-12-05; `.tentacle/tmp/tui-bg-agent-row-id/repro.ts`, run with
`bun --tsconfig-override=<scratch>/tsconfig.json repro.ts`, whose `paths` map
`@tentacle/*` to `<worktree>/packages/*/src/index.ts`):

```ts
const W = "../../worktrees/tui-bg-agent-row-id";
const { createElement: h } = await import(`${W}/packages/tui/node_modules/react/index.js`);
const { render } = await import(`${W}/packages/tui/node_modules/ink-testing-library/build/index.js`);
const { App } = await import(`${W}/packages/tui/src/App.tsx`);
const { messagesToItems } = await import(`${W}/packages/tui/src/resume.ts`);
const { inertSession } = await import(`${W}/packages/tui/test/session-stub.ts`);
const { PermissionBroker } = await import(`${W}/packages/core/src/index.ts`);
const { projectJobRows } = await import(`${W}/apps/mobile/src/job-rows.ts`);
const { agentCardTarget } = await import(`${W}/apps/mobile/src/activity.ts`);

const args = { description: "Run the test suite", prompt: "p", background: true, name: "tests" };
const tail = "Run the test suite. Its report will arrive later as a [background] note; you can keep working or end your turn.";
for (const verb of ["started in", "moved to"]) {
  const result = `${verb} background as sa-1 (name: tests): ${tail}`;
  const items = messagesToItems([
    { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "agent_task", arguments: JSON.stringify(args) }] },
    { role: "tool", toolCallId: "c1", content: result },
  ]);
  const app = render(h(App, { createSession: () => inertSession(), permissions: new PermissionBroker(), model: "m", cwd: "/work", initialItems: items }));
  await new Promise((r) => setTimeout(r, 200));
  console.log(`--- TUI (${verb})\n${app.lastFrame()}`);
  app.unmount();
  const rows = projectJobRows([{ kind: "tool", key: "c1", id: "c1", name: "agent_task", label: "Agent", args: JSON.stringify(args), status: "ok", output: result }], new Map());
  console.log(`--- phone (${verb})`, JSON.stringify({ job: rows[0].job ?? null, output: rows[0].output }));
}
console.log("--- phone card link:", `${agentCardTarget("c1", undefined, [{ id: "sa-1", callId: "c1", name: "tests" }], [])} · Activity ›`);
process.exit(0);
```

Output (blank rows and footer cut; the `moved to` case is identical apart from
the verb):

```
--- TUI (started in)
● Agent Run the test suite
⎿ started in background as sa-1 (name: tests): Run the test suite. Its report will arrive later as a
 [background] note; you can keep working or end your turn.
--- phone (started in) {"job":null,"output":"started in background as sa-1 (name: tests): Run the test suite. Its report will arrive later as a [background] note; you can keep working or end your turn."}
--- phone card link: sa-1 · Activity ›
```

(The last line composes the component's template by hand; it is not a render.)

## Implementation

*— claude-sonnet-5-5, 2026-12-05* · **APPROVED** (details delegated by the owner)

### Load-bearing assumption

An `agent_task` launch is already recognised, id and validated name included, by
core's `launchedId` for both verbs (`packages/core/src/job-reads.ts:131-155`),
and both clients draw job rows from the one `jobReadViews`
(`packages/tui/src/job-items.ts`, `apps/mobile/src/job-rows.ts:74`). So one new
view in core reaches both. Pinned today by
`packages/core/test/job-reads.test.ts:119-133` and
`packages/tools/test/job-reads-contract.test.ts`.

### Preconditions

- The label rule exists: valid name (ledger, else the launch's), else `agent #N`;
  two ids with one name both fall back (`job-reads.ts`, `labeller`,
  `unnamedLabel`). `agent #N` is the UI label, not the wire id.
- The note rule exists: ledger description, else the call's `description`
  (`resolveNote` / `launchOf`).
- Hiding is render-only: `resultText` / `output` stay on the item, so the model
  text, persistence and `agentCardTarget` (keyed on `callId`,
  `apps/mobile/src/activity.ts:360-376`) are untouched.
- A live moved row in the TUI has `tool.sub` and already draws the tree with no
  result and no id (`render-lines.ts`, `plainToolBody`; closing row in
  `subagent-view.ts`).

### Orchestrator decisions

- **D1 — Row shape. Chosen:** `● Agent · <label>  <intent><elapsed>`, one row,
  no body (the read row's grammar; keeps the word that says it is a sub-agent).
  Rejected: bare `● <label>` like a shell launch (it has a `$` line to say what
  it is); keeping `● Agent <description>` and only dropping the body (loses the
  name).
- **D2 — Expanded (click / Ctrl+O). Chosen:** header without the note, then
  `⎿ <intent>` in full, wrapped. The result is never drawn (as s3 D10).
- **D3 — Core view. Chosen:** a new kind
  `{ kind: "agent_launch"; label; note }`, leaving `launch` (shell, with its `$`
  line) unchanged.
- **D4 — Forged text.** A foreground child's report is free text and could open
  with a launch sentence, which would now hide it. **Chosen:** emit the view only
  when the call's args have `background: true`, or the result starts with `moved
  to ` (a moved call has no flag). `launchedId` itself does not change.
- **D5 — Phone card link. Chosen:** `Activity ›`, a11y `Open in Activity`; the
  card's title already names the child. Drop `id` from the `agent` prop.
- **D6 — Phone moved line. Chosen:** `Moved to background`, with no id.

No AGENTS §7 trust rule is touched (display only, no new pod-driven effect).

### Design

1. `jobReadViews` collects both kinds of launch (today only `kind === "job"`),
   feeds them all to `labeller` and `resolveNote`, and emits `launch` for a job,
   `agent_launch` for an agent that passes D4.
2. TUI: a branch beside the `launch` one (`render-lines.ts:1052`), taken when
   `tool.job?.kind === "agent_launch" && tool.sub === undefined`; with a `sub`,
   today's tree stays. Reuse `NOTE_SEP`, `fitSubtitle` (label first, then note),
   `targetRows`, `bullet`, the elapsed suffix.
3. Phone: a branch in `stepRowView` (`tool-steps.ts:812`):
   `name: { server: "Agent", tool: label }`, `note`, empty `subtitle`,
   `subline: null`, `command: []`, `output: null`, `tappable: false`, `trailing`
   from `toolMeta`, a11y `Agent, <label>, <note>`. Then D5 and D6. The below-row
   progress line and Activity link stay.

### Files

1. `packages/core/src/job-reads.ts` — the view kind, collection, D4.
2. `packages/tui/src/render-lines.ts` — the agent launch rows.
3. `apps/mobile/src/tool-steps.ts` — the step view.
4. `apps/mobile/src/tool-summary.ts` — D6.
5. `apps/mobile/src/screens/transcript/TranscriptRow.tsx` (D5, prop type at
   `:106`) and `TranscriptCell.tsx:90` (stop passing `id`).
6. Tests (below).
7. `changelog.d/tui-bg-agent-row-id.fixed.md`:
   `- **No sub-agent ids on background rows.** A background `agent_task` row (TUI and phone) now shows the agent's name and task instead of the model-facing result with its `sa-N` id.`

Unchanged: `packages/tools/src/task.ts` (the model needs the id).

### Failure modes

- Launch refused (`isError`, reason text): no match, today's error row.
- Running / queued call (no result): no view, today's row.
- Invalid or duplicate name: `agent #N` (existing rules).
- Unnamed, no ledger: `agent #N` plus the description.
- Empty description: label only; expanded has no `⎿` row.
- Narrow terminal: label fitted first, note cut or dropped; one row.
- Foreground report imitating a launch: D4. Residual: one opening exactly with
  `moved to background as sa-N: ` is hidden on a row without `sub` (resumed TUI,
  phone). Only that child's own row; the report still reaches the model.
- The `name was not used` suffix (`unusedNameText`) is hidden with the result; it
  is advice to the model.
- Old transcripts, no version skew: the projection reads the persisted result.
- Phone, between `subagent_end` and the moved result: title `Agent`, line `Moved
  to background`; no id in either.

### Tests

Red first, on the property's assertion.

- `packages/core/test/job-reads.test.ts`: replace "an agent_task launch is NOT
  projected" (`:145-152`) with: named ⇒ `{ kind: "agent_launch", label, note }`;
  unnamed ⇒ `agent #1`; moved without `background` ⇒ projected; "started in"
  without `background: true` ⇒ `null`; refused text ⇒ `null`.
- `packages/tui/test/job-rows.test.tsx` (real App, `mount`/`history`): started
  and moved histories show `● Agent · tests  Run the test suite`; the whole frame
  has no `sa-1` and no `background as`. Click the header: `⎿ Run the test suite`,
  still no `sa-1`. An item with `sub` (`done`, `stopReason: "background"`) plus a
  moved result still draws the sub-agent tree.
- `apps/mobile/test/job-rows.test.ts`: `projectJobRows` + `stepRowView` on a
  background agent row: name/note as above, `output: null`, and
  `JSON.stringify(view)` has no `sa-1`.
- `apps/mobile/test/tool-summary.test.ts:265-271`: expect `Moved to background`.
- `apps/mobile/test/tool-rows-wiring.test.ts` (source pin): `TranscriptRow.tsx`
  contains no `agent.id`.

Mutation check: drop the `tool.sub === undefined` guard ⇒ the tree test fails;
drop D4 ⇒ the core `null` case fails.

### Validation

`bun run check`. This worktree has no mobile dependencies (on 2026-12-05
`bun test apps/mobile/test/job-rows.test.ts` fails with `Cannot find module
'@tentacle/core'`): run `bun install --frozen-lockfile` first, so the mobile red
is an assertion and not an import error.

## Execution

## Review
