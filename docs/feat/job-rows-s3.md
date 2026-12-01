# feat/job-rows-s3 — phone rows for background jobs, and a name for every shell job

> **Status:** implementation (APPROVED)
> **Branch:** `feat/job-rows-s3`
> **Size:** L · **Blast:** cross-module · **Suited:** Opus plans/reviews; a strong model executes (L ⇒ not the DeepSeek/Qwen tier); Review mandatory fresh-context (L). No §7 invariant changes; the trust-relevant part (a pod-supplied name) is display-only and validated on read, exactly as `feat/subagent-slug-model` D5.
> **Changelog:** `changelog.d/job-rows-s3.added.md` — one bullet: background shell jobs get a name (`shell{name}`, else `job #N`), shown on every row about them in the TUI and the app; on the phone a job's reads are one compact `Read output · <name>` row (×N, last state), and `BashOutput` / `bg-N` / `sa-N` no longer appear there.

## Context

*— claude-opus-5-5, 2026-12-01*

Slice 3 of `feat/job-rows-and-notices` (TODO.md:26). s1 (`43185cf1`) put each job's
`description`/`callId` on the wire; s2 (`9ebbe648`, `docs/feat/job-rows-s2.md`) drew
the TUI rows from ONE pure core module, `packages/core/src/job-reads.ts`. This slice
spends the same module on the **phone**, and takes two owner decisions of 01/12 22:00:

1. «nell'app vedo ancora BashOutput» → the phone rows of owner decisions 1–4
   (TODO.md:26): a `shell_output` read = `Read output · <label>`, state trailing, no
   ms, output collapsed; `agent_control status` = `Status · <label>`; consecutive
   reads folded (×N, last state); `bg-N`/`sa-N` never shown. Same projection rules
   as s2 (phone/TUI parity). Mockup: `.tentacle/mockups/bg-job-rows/snapshot.html`
   B4 (`snapshot.html:2803-2804`: `read({ prefix: "Read output · ", name: JOB,
   trailing: "exited (code 0)" })`).
2. «anche bash-output chiama lo slug del job?» → **background shell jobs get a
   NAME like sub-agents** (`feat/subagent-slug-model`, merged `1befca9b`): `shell`
   takes an optional `name` slug for a background launch; the slug validator,
   `-2` dedup, «never an error to the model» and persistence are reused. A job's
   LABEL everywhere (launch row, `Read output · …`, the end row, the TUI dock) =
   its slug, else `job #N` (the N of `bg-N`), mirroring `agent #N`. `bg-N` stays
   the key (wire, log, what the model uses). The intent (`description`) stays as
   the row's SECONDARY text where s2 shows it.

**Repro A** — the s2 join no longer labels a NAMED sub-agent (2026-12-01, this
branch = main `918bc0f4`; `.tentacle/tmp/job-rows-s3/launch.ts`, `bun launch.ts`
from that folder). Since slug-model the launch text is `started in background as
sa-1 (name: map-auth): …` (`tools/src/task.ts:553`, `agentRef`
`core/src/agent-job-ledger.ts:404-406`), which `AGENT_LAUNCH`
(`core/src/job-reads.ts:113`, `as ([\w-]{1,64}): `) does not match:

```ts
// job-rows-s3 repro A: does s2's launch join still label a NAMED sub-agent?
const W = "../../worktrees/job-rows-s3/packages";
const { launchedId, jobReadViews } = await import(`${W}/core/src/job-reads.ts`);
const { agentRef } = await import(`${W}/core/src/index.ts`);
const r = (id: string, name: string, args: unknown, resultText: string) => ({
  id, name, args: JSON.stringify(args), status: "ok", resultText,
});
const named = r("c1", "agent_task",
  { description: "Map the auth flow", background: true, name: "map-auth" },
  `started in background as ${agentRef("sa-1", "map-auth")}: Map the auth flow. Its report will arrive later`);
const plain = r("c2", "agent_task", { description: "Fix tests", background: true },
  `started in background as ${agentRef("sa-2", undefined)}: Fix tests. Its report`);
console.log("named launch:", JSON.stringify(launchedId(named)), "| unnamed:", JSON.stringify(launchedId(plain)));
const st = (id: string, a: string) =>
  r(id, "agent_control", { action: "status", agent_id: a }, `${a} · general · x · running 3s · 1 tools · 0 unread`);
const v = jobReadViews([named, plain, st("c3", "sa-1"), "gap", st("c4", "sa-2")], new Map());
console.log(JSON.stringify(v.map((x: { label?: string } | string | null) => (x && typeof x === "object" ? x.label : x))));
```

```
named launch: null | unnamed: {"kind":"agent","id":"sa-2"}
[null,null,"",null,"Fix tests"]
```

**Repro B** — the phone row today (same folder, `bun phone-core.ts`). The phone's
step name is `toolLabel(name)` (`apps/mobile/src/transcript.ts:627`,
`transcript-history.ts:185`) and its subtitle `rowSubtitle`
(`apps/mobile/src/tool-summary.ts:371`); there is no job projection on the phone:

```ts
const W = "../../worktrees/job-rows-s3";
const { toolLabel } = await import(`${W}/packages/core/src/index.ts`);
const { rowSubtitle } = await import(`${W}/apps/mobile/src/tool-summary.ts`);
const calls: [string, unknown][] = [
  ["shell_output", { job_id: "bg-1" }],
  ["shell_output", { job_id: "bg-1" }],
  ["agent_control", { action: "status", agent_id: "sa-1" }],
];
for (const [name, args] of calls) {
  console.log(`● ${toolLabel(name)} ${rowSubtitle(name, JSON.stringify(args))}`);
}
```

```
● BashOutput bg-1
● BashOutput bg-1
● agent_control status sa-1
```

(A full `stepRowView` repro needs `@tentacle/*` resolvable from `apps/mobile`; this
worktree has no `apps/mobile/node_modules` — s2's executor used a temporary link,
removed after. The executor re-runs B through `stepRowView` once linked.)

After this task (phone; TUI the same words in its `● …` grammar):

```
● nap  Wait a bit                       (launch: label, then the intent; $ sleep 30 under it)
● Read output · nap  Wait a bit   ×2 · running
● Status · agent #1  Map the auth flow   running
```

## Implementation

*— claude-opus-5-5, 2026-12-01*

**APPROVED** (owner delegated the details; decisions below; none weakens an AGENTS
§7 trust rule — the name is pod/model-supplied text, display-only, validated by
every reader, never a key: D3/D9).

#### Orchestrator decisions

- **D1 — One grammar, reused.** A job name is validated by the SAME
  `isSubagentName` (`protocol/src/session.ts:745-747`: `/^[a-z][a-z0-9-]{0,19}$/`,
  never id-shaped `sa|bg|sc-N`). No rename (smaller diff); its doc comment gains
  "a background job's name too". Job names and sub-agent names are separate
  namespaces (a job `fix` and a child `fix` may coexist; every row says its verb).
- **D2 — Authority = the job registry.** `BackgroundJobs` (`exec/src/background.ts:153`,
  the one `JobController`, built once at `cli/src/wiring.ts:1011`) assigns the name
  inside `start`, synchronously with the id (`background.ts:174`), so two concurrent
  launches cannot race. The rule is EXTRACTED from `AgentJobLedger.assignName`
  (`core/src/agent-job-ledger.ts:215-236`) into a pure core
  `assignName(requested, taken: Set<string>): string | undefined` that both call
  (no behaviour change for sub-agents: its existing tests stay green unchanged):
  requested valid & free → it; else `<base>-N` from 2 (base cut to 17, trailing `-`
  dropped), skipping taken/id-shaped; past 99 → none. Names are never released in
  the registry's lifetime. `JobMeta.requestedName?` in, `BackgroundJob.name?` out
  (`core/src/jobs.ts:27-48`).
- **D3 — Model-visible text, `bg-N` first.** The launch result becomes
  `started background job ${agentRef(job.id, job.name)}${pid}: …`
  (`tools/src/builtins.ts:646`; `agentRef` = `bg-2 (name: nap)`,
  `agent-job-ledger.ts:404-406`, reused as is). An unused requested name appends the
  one sentence of `task.ts:234-239` (moved to core beside `assignName` as
  `unusedNameText(requested, id)`, `task.ts` calls it) — not `isError`. `name` is in
  the `shell` schema (`builtins.ts:598-621`) as optional, described "only with
  `run_in_background`; shown to the user instead of the job id"; a foreground call
  ignores it silently. `shell_output`/`shell_kill` take **only** `bg-N` (owner: "bg-N
  … what the model uses") — no name alias (unlike `agent_control` D8).
- **D4 — Wire: additive, no bump.** `JobRowSchema.name` and
  `BackgroundExitSchema.name` = `z.string().optional()` (lenient like their
  siblings, `session.ts:1380-1405`, `updates.ts:110-126`); both kinds are `display`
  (`updates.ts:608,639`) ⇒ no `protocol.d/` note. The daemon emits it through the ONE
  carrier function `jobMetaWire` (`daemon/src/jobs-view.ts:35-45`, used by the row
  at `:56` and the exit at `hosted-session.ts:1548`) only when `isSubagentName`;
  `sameJobs` (`jobs-view.ts:70-86`) compares it. `bun run schema:export` regenerates
  `protocol.json`.
- **D5 — Readers validate.** Client `boundRow` (`client/src/jobs.ts:55-69`) keeps
  `name` iff `isSubagentName(cleaned)`; the exit's `gateExitMeta`
  (`remote-client.ts:5020`, `mapping.ts`) likewise, and `BackgroundExitNotice`
  (`remote-client.ts:405-416`) gains `name?`. `remoteJobsView`
  (`cli/src/local-runtime.ts:297-306`) passes `description`, `callId` and `name`
  through (it drops them today — s2's "Plan correction 3", closed here).
- **D6 — The label rule, in core (`job-reads.ts`), for both clients.**
  `unnamedLabel(id)` moves to core: `bg-N` → `job #N`, `sa-N` → `agent #N`, else the
  id. The TUI (`tui/src/background-view.ts:75-78`) and the phone
  (`apps/mobile/src/subagent-label.ts:19-22`) re-export it (one source). A target's
  **label** = the first valid name of: the ledger entry (`JobMetaEntry.name`, from
  `JobRow.name` / `SubagentRow.name` / the exit), the launch row's `(name: x)`; else
  `unnamedLabel(id)`. If two DIFFERENT ids of one kind resolve to the same name in
  one projection, both show their `#N` (mirrors `agentLabel`'s duplicate rule,
  `background-view.ts:90-108`). Target without id (`status` of all) → `""` (bare
  verb). This **replaces s2's D10** (HH:MM suffix): labels are now unique by
  construction, so `wakeTimeText` leaves `job-reads.ts`.
- **D7 — The intent is the secondary `note`.** s2's label chain (ledger
  `description` → launch intent → abbreviated command, `job-reads.ts:255-262`) is
  kept verbatim as `note`. `JobRowView.read` gains `note`; a NEW
  `{ kind: "launch"; label; note }` view is emitted for a `shell` call whose result
  is a background launch (`launchedId`). `agent_task` launch rows are NOT projected
  (their sub-agent rendering is `subagent-view.ts`'s; s2 leftover, stays a
  follow-up).
- **D8 — Fix the launch parsers.** `SHELL_LAUNCH` and `AGENT_LAUNCH`
  (`job-reads.ts:112-113`) accept an optional ` (name: <slug>)` after the id and
  capture it; `launchedId` returns `name?` (validated). This is Repro A's fix (a
  live s2 regression since slug-model) and the transcript half of persistence: the
  launch result is a `ChatMessage`, already persisted by both writers, so a reload
  shows the name with NO on-disk format change.
- **D9 — Trust (§7 "a pod is not trusted").** A pod daemon (`serve --stdio`) runs
  its own `BackgroundJobs`, so the name is pod-supplied: grammar-checked by the
  daemon, the client and the projection; used only as display text; never sent
  back, never a key (`bg-N` stays the key of `job_kill`, the dock, `expandedIds`).
  A forged `(name: x)` in a result can only mislabel one display row — the same
  bound as s2 D9 / s1 D7.
- **D10 — The TUI rows.** Read: `● Read output · <label>` + dim ` <note>` + dim
  ` ×N · <state>` (`render-lines.ts:1055-1087`; the budget fits label first, then
  the note). Launch (`render-lines.ts:1006-1010` → `shellIntentLines`
  `:1143-…`): row 0 = `● <bold label>` + dim ` <note>` + elapsed; the `⎿ $ command`
  block unchanged; expanded, the tool's model-facing result (`… shell_output({
  job_id: "bg-1" }) …`) is NOT drawn (it is instructions to the model, and names the
  id). Control rows: subtitle `<action> <label>` (unchanged shape). Exit notice:
  `background job · <label> · <note> · <state>` / `sub-agent · <label> · <note> ·
  <how> · N tool uses — …` (`state.ts:257-286`; `foldExit` `job-items.ts:50-68`
  returns the joined text from a core `jobNaming(entry, id) → { label, note }`,
  which replaces `jobLabel`). Dock: a job's id column and drawer head paint the
  label (`background-list.ts:491`, `:779`, and the armed `stop <label>?` for a job);
  keys stay `job.id`.
- **D11 — The phone rows.** New pure `apps/mobile/src/job-rows.ts`:
  `projectJobRows(rows, ledger)` maps `Row[]` → `Row[]` with core's
  `jobReadViews` (tool row → `{ id, name, args, status, resultText: output }`;
  a `reasoning` row and an `assistant` row with empty text → `"transparent"`;
  anything else → `"gap"`), drops `"folded"` rows, and returns `{ ...row, job }`
  for the rest, identity-cached per row (a `WeakMap` + view key, as
  `tui/src/job-items.ts:77-114`), `rows` itself when nothing is projected.
  `ToolRow.job?: JobRowView` (`transcript-rows.ts:105-146`), set ONLY there — never
  by the fold (`transcript-parity` stays untouched). It runs in `listFacts`
  (`apps/mobile/src/session-store.ts:168-179`) BEFORE `stepLayout`/`liveRow`, so
  `settled`, `cells`, `looks`, the live slot and every consumer of `settled`
  (`SessionScreen.tsx:339-340,978`, `output-sticky.ts:92`) see the projected rows;
  a folded read never is the live row (a later read follows it). The ledger is
  folded INSIDE the memo (`createListMemo`, `session-store.ts:182-190`, one per
  store, `:353`) from `s.activity.jobs?.rows` and `s.activity.subagents`
  (`session-screen-controller.ts:167-169`) with `ledgerWith` (identity-stable), and
  the memo key gains those two references. Reasoning between two reads is folded by
  `stepLayout` into the drawn read's thought, as today for any step.
  `stepRowView` (`tool-steps.ts:478-549`) gains a `row.job` branch FIRST:
  - read: `name = { server: verb, tool: label || verb-only }` (the `server` slot is
    already drawn `sec` + ` · `, `tool-summary.ts:235-258`: exactly the mockup's
    prefix; its comment says "or a job row's verb"); new `note` = the intent;
    `trailing` = `×N · <state>` (no duration); `live: false`; `command: []`;
    `output` = the bodies joined by a blank line through `outputView`; a11y
    `Read output, <label>, <note>, read N times, <state>`.
  - launch: `name = { tool: label }`, `note` = the sentence, `subline` = `$ <cmd>`
    as today, `output` = null (D10's reason).
  - control: today's view, subtitle = `job.subtitle`, `command: []`.
  `StepRowView.note: string` ("" = none) is drawn by `TranscriptRow.tsx` (`:763`)
  in `sec` after the name, one line, truncated (presentation only).
  `toolLabel("shell_output")` → `"Read output"` (`core/src/tool-labels.ts:9`), so no
  surface (permission prompt, an unprojectable read) says `BashOutput` again.
  Activity sheet: a job row's `label` and first meta part = the job label
  (`activity.ts:182-197`, today `row.id`).
- **D12 — Out of scope (stated):** a phone END row for a job's exit (the phone has
  no `background_exit` surface at all — `rg background_exit apps/mobile/src` is
  empty; that is s4 notices); the mockup's «running instead of ms» on the launch
  row (not in the owner's s3 brief); `agent_task` launch rows (D7). Pre-existing:
  `bg-N` restarts at 1 in a new process (`background.ts:164`), so a reloaded
  session can hold two `bg-1` launches; the forward-pass join binds each read to
  the latest — names do not change that.

### Load-bearing assumption

**The phone's list, steps and every consumer of `settled` are a pure function of
the rows handed to `listFacts`, keyed by `row.key` — never by position in
`s.view.rows`** — so a projected array (folded reads gone, the rest the same keys)
changes only what is drawn, exactly as s2 proved for the TUI. Cited:
`listFacts(rows, running)` derives `settled`, `liveKey`, `cells` (a `Map` by key),
`looks` from its argument only (`session-store.ts:168-179`); `stepLayout`'s cells
are by key (`tool-steps.ts:84-86`); `listData(settled, liveKey)` feeds the
`FlatList` (`SessionScreen.tsx:340`); open state is by key (`toggleOpen`/`isOpen`,
`tool-steps.ts:394-402`). The executor CONFIRMS before any edit (`rg -n
"view\.rows\[|rows\[[a-z]" apps/mobile/src` must show no positional link from a
drawn row back to `s.view.rows`), else STOP.

### Preconditions

- One projection module: `jobReadViews` / `readTarget` / `readState` /
  `stripReadHead` / `ledgerWith` (`core/src/job-reads.ts:81-351`), on a structural
  `JobReadRow` (`:15-21`) the phone row satisfies (`ToolRow.id/name/args/status`,
  `output` as `resultText`; `transcript-rows.ts:105-130`).
- The TUI adapter pattern to copy: `tui/src/job-items.ts:34-135`.
- `BackgroundJobs.start` mints `bg-${++seq}` synchronously (`exec/src/background.ts:169-209`);
  `exec` depends on `@tentacle/core` (`exec/package.json:11-13`).
- `AgentJobLedger.assignName` is private and self-contained
  (`agent-job-ledger.ts:215-236`), `isSubagentName` imported there (`:9`).
- The daemon has ONE carrier for job labels (`jobMetaWire`, `jobs-view.ts:35`);
  `jobs`/`background_exit` are `display` (`updates.ts:608,639`).
- `remoteJobsView` rebuilds the exit (`cli/src/local-runtime.ts:297-306`), dropping
  the s1 fields.
- Flow 27 already launches and approves a background shell
  (`apps/mobile/e2e/mock-model.ts:667-678`, `flows/27-activity.yaml`), and the mock
  model has the `CALL <tool> <json>` directive (`mock-model.ts:307-321`).
- No persistence format change (D8), no `PROTOCOL_VERSION` change (D4).

### Design

Data flow (one authority, both ends wired):

1. `shell{run_in_background, name?}` → `JobMeta.requestedName` → `BackgroundJobs.start`
   assigns via core `assignName` → `BackgroundJob.name`.
2. Tool result `started background job bg-2 (name: nap) (pid …): …` (+ the unused-name
   sentence when refused) → persisted as today.
3. Daemon `jobMetaWire` adds `name` (valid only) → `JobRow.name`, `background_exit.name`.
4. Client bounds/validates (`boundRow`, `gateExitMeta`) → `onJobs` rows, exit notices;
   `remoteJobsView` forwards the exit's labels.
5. Core `job-reads.ts`: `META_FIELDS` + `name`; `launchedId` → `{ kind, id, name? }`;
   label (D6) / note (D7) / launch view; `jobNaming`; `unnamedLabel`.
6. TUI: `foldReports` already passes the rows (now with `name`) — no change there;
   `foldExit` returns `jobNaming` text; `render-lines` (read note, launch view);
   dock label.
7. Phone: `job-rows.ts` projection in `listFacts`; `stepRowView` job branch; `note`
   drawn in `TranscriptRow.tsx`; Activity job label.

### Files

In dependency order:

1. `packages/protocol/src/session.ts` (`JobRowSchema.name`, validator comment), `packages/protocol/src/updates.ts` (`BackgroundExitSchema.name`), `packages/protocol/schema/protocol.json` (regenerated)
2. `packages/core/src/agent-job-ledger.ts` (extract `assignName` + `unusedNameText`, or a new `core/src/item-name.ts` exported from `index.ts`), `packages/core/src/jobs.ts` (`JobMeta.requestedName`, `BackgroundJob.name`), `packages/core/src/job-reads.ts`, `packages/core/src/tool-labels.ts`
3. `packages/exec/src/background.ts` (names set + assignment; `Job` snapshot carries `name`)
4. `packages/tools/src/builtins.ts` (schema + result), `packages/tools/src/task.ts` (call the moved `unusedNameText`)
5. `packages/daemon/src/jobs-view.ts`
6. `packages/client/src/jobs.ts`, `packages/client/src/mapping.ts`, `packages/client/src/remote-client.ts`
7. `packages/cli/src/local-runtime.ts`
8. `packages/tui/src/background-view.ts` (re-export `unnamedLabel`), `packages/tui/src/job-items.ts`, `packages/tui/src/render-lines.ts`, `packages/tui/src/background-list.ts`, `packages/tui/src/state.ts` (doc comment only if the signature holds)
9. `apps/mobile/src/job-rows.ts` (new), `apps/mobile/src/transcript-rows.ts`, `apps/mobile/src/session-store.ts`, `apps/mobile/src/tool-steps.ts`, `apps/mobile/src/tool-summary.ts` (comment), `apps/mobile/src/screens/transcript/TranscriptRow.tsx`, `apps/mobile/src/subagent-label.ts`, `apps/mobile/src/activity.ts`
10. `apps/mobile/e2e/mock-model.ts`, `apps/mobile/e2e/flows/27-activity.yaml`
11. Tests (below); `changelog.d/job-rows-s3.added.md`

### Failure modes

- **Invalid / hostile name** (`"Evil\u001b[31m"`, `bg-3`, 64 chars, unicode): the
  registry refuses it (sentence to the model, not an error); a pod daemon that
  sends one anyway is dropped by the client and again by the projection → `job #N`.
- **Duplicate request** (`nap` twice): `nap`, `nap-2`; `-99` exhausted → no name →
  `job #N`. A name is never reused after its job exits (a later read of the old
  transcript cannot be relabelled).
- **Same name for two ids in one transcript** (a restarted process re-assigning
  `nap`; a forged result): both rows show their `#N` — never two rows reading alike.
- **Older daemon** (no `name` on the wire, old result text): label `job #N` from the
  id; the old launch text still parses (the name group is optional).
- **Launch row gone** (`/clear`, jobs survive it): the ledger's `JobRow.name`
  labels it; with no live row either (job ended before this client attached and the
  launch was cleared) → `job #N`. Never the id.
- **A read still running** (`wait_s`): its own row; trailing = the group's previous
  state; on `tool_end` the group re-projects (one new object, one cache miss).
- **Interleaving** (read A, read B, read A) → three rows; text, a user turn, a
  notice or another tool between → separate rows (D4 of s2, unchanged).
- **Phone live slot**: the projection never removes the last row (a folded read
  always has a later read), so `liveRow` is unaffected; asserted by a test.
- **Perf**: projection O(rows), memoised on `(rows, running, jobs, subagents)`
  identity; per-row identity stable.
- **Phone open state** keyed by a folded read's key is lost when it folds into a
  later read — accepted, the same event as s2 D5.

### Tests

Red before green: each new assertion fails on the current code on its PROPERTY (not
an import error — stub new exports first). Non-vacuity by the mutations listed.

1. **core `job-reads.test.ts`** (extend): Repro A as a test (named agent launch ⇒
   `launchedId` `{ id: "sa-1", name: "map-auth" }`, the status row labelled
   `map-auth`) — RED today; a named shell launch; label order (ledger name > launch
   name > `job #N`/`agent #N`); duplicate name across ids ⇒ both `#N`; note chain =
   s2's old label table (re-pinned from `label` to `note`); launch view; s2's HH:MM
   tests removed with D10; `unnamedLabel` table; `toolLabel("shell_output")`.
   Mutation: drop the name group from `SHELL_LAUNCH` ⇒ red.
2. **core name assignment** (extracted fn): the ledger's existing tests stay green
   UNCHANGED (behaviour-preserving extraction); a direct table for `assignName`.
3. **exec `background` tests**: `start` with `requestedName` ⇒ `name`; twice ⇒
   `-2`; invalid / id-shaped ⇒ none; never reused after exit; `list()`/exit carry it.
4. **tools**: `shell` schema has optional `name`; background result names
   `bg-1 (name: nap)`; invalid ⇒ the sentence, `isError: false`; foreground ignores
   it. Contract `job-reads-contract.test.ts`: the REAL named shell launch, the REAL
   named `agent_task` background start AND the REAL `moved to background as` text
   (`task.ts:227`; closes s2 review nit 1) through `launchedId`.
5. **protocol**: `JobRowSchema` / `BackgroundExitSchema` keep `name`; rows without
   it parse; `json-schema.test.ts` green after `schema:export`.
6. **daemon `jobs-view`**: `name` emitted iff valid; `sameJobs` false when only
   `name` differs; the exit carries it.
7. **client**: `boundJobs` keeps a valid name, drops `"Evil\u001b[31m"`, `"bg-2"`, a
   64-char one; the exit notice likewise.
8. **cli**: `remoteJobsView` exit listener receives `description`/`callId`/`name`.
9. **TUI `job-rows.test.tsx`** (real App, `initialItems`): named launch + two reads
   + exit ⇒ `● nap  Wait a bit`, `● Read output · nap  Wait a bit ×2 · exited (code 0)`,
   `◇ background job · nap · Wait a bit · exited (code 0)`; unnamed ⇒ `job #1`; frame
   has no `bg-`, `sa-`, `BashOutput`; Ctrl+O on the launch shows no
   `shell_output({ job_id`; resume round-trip (`messagesToItems` of the persisted
   messages ⇒ the same label). Dock frame: a named job row paints `nap`, an unnamed
   `job #2`; `job_kill` still receives `bg-2` (key untouched). Mutation: App draws
   `st.items` ⇒ red.
10. **mobile `apps/mobile/test/job-rows.test.ts`** (new): `projectJobRows` +
    `stepRowView`: launch + read + reasoning + read ⇒ one read row,
    `name { server: "Read output", tool: "nap" }`, `note` intent, `trailing`
    `×2 · exited (code 0)`, no duration, a11y and every string without `bg-`/`sa-`;
    text between ⇒ two rows; `agent_control status` ⇒ `Status · agent #1`; identity
    (an unchanged row is the same object); `rows` returned as is with no job call;
    the last row is never dropped. `session-store` test: `deriveSlices` settled is
    projected and `cells` keyed by the kept keys. `activity` test: job row label
    `nap` / `job #1`. `transcript-parity.test.ts` green UNCHANGED (else STOP: the
    projection leaked into the fold). Mutation: `listFacts` uses `rows` unprojected
    ⇒ red.
11. **e2e (Maestro)**: mock model gains `JOBREADS27`: round 1 `shell{command: "sleep
    20", run_in_background: true, description: "Wait a bit", name: "nap"}`; its
    follow-up round = TWO `shell_output{job_id: <id parsed from the launch result>}`
    calls; then a short text. Flow 27 adds a step: send `JOBREADS27`, approve the
    shell ask, then `assertVisible` `Read output`, `nap`, `.*×2.*`;
    `assertNotVisible` `.*BashOutput.*`, `.*bg-1.*`. Run on the simulator before the
    next iOS build (owner: mobile goes into it).

Gate: `bun run check` green vs the baseline (AGENTS §6), `tsc -p apps/mobile`
included; the mobile tests need `@tentacle/*` resolvable from `apps/mobile` (link,
then remove, as s2 did).

## Execution

### Fix round 1

*— deepseek (fixes + tests; stopped by the watchdog at 202 tool calls) and claude-opus-5-5 (resume: verification, lint fix, mutations re-run), 2026-12-01*

All five review findings closed. Findings 1, 2, 4 changed code; 3 and 5 added the
missing tests and fragment. Red-before-green and the mutations are pasted below;
every mutation was reverted from a backup and `git status --porcelain` on those
paths was empty afterwards.

1. **HIGH, the phone imported a symbol core does not export** — FIXED.
   `apps/mobile/src/session-store.ts:171` is now a module constant
   `NO_JOBS: JobLedger = new Map()` (there is no core `emptyLedger`; the TUI's is
   its own in `job-items.ts`), fed to `ledgerWith` at `:189`. The TS2345 at
   `apps/mobile/src/job-rows.ts:81` is `views[index] ?? null` (a row with no view
   projects nothing). `apps/mobile` `tsc -p` is clean.
   RED (the bug reproduced: `emptyLedger` imported from `@tentacle/core`):
   `SyntaxError: Export named 'emptyLedger' not found in module …/core/src/index.ts
    → 0 pass, 1 fail, 1 error`; GREEN after the fix: `11 pass, 0 fail`.
2. **HIGH, the TUI launch row was dead code** — FIXED. The
   `tool.job?.kind === "launch"` branch now sits ABOVE the generic `shell`
   branch (`packages/tui/src/render-lines.ts:1012`, was `:1023` after it), so a
   named launch paints `● nap  Wait a bit` and its model-facing result is never
   drawn. New TUI tests: `packages/tui/test/job-rows.test.tsx` (named launch +
   two reads + exit ⇒ `● nap  Wait a bit`, `● Read output · nap  Wait a bit ×2 ·
   exited (code 0)`, `◇ background job · nap · Wait a bit · exited (code 0)`, no
   `bg-1`/`BashOutput`/`shell_output({`/`started background job`; unnamed ⇒
   `● job #1  Wait a bit`; Ctrl+O on a launch ⇒ no `shell_output({`, no `bg-1`).
   RED on the old order: `9 pass, 3 fail` (frame was `● Wait a bit` /
   `⎿ $ sleep 20`). Mutations: the launch branch unreachable (`false && …`) ⇒
   `9 pass, 3 fail`; `jobRowLabel` always `unnamedLabel` ⇒ dock `44 pass, 1
   fail`. Both reverted.
   Also fixed two STALE tests the plan's list would have kept honest:
   `packages/tui/test/background-list.test.ts` asserted the drawer head shows
   `bg-3` and `apps/mobile/test/activity.test.ts` asserted `bg-2 · running · 9s` —
   both contradict D10/D11; they now assert `job #3` / `job #2`. Running the
   adjacent suites (what the plan's list was for) found three more files red on
   the branch, all the same class — `packages/tui/test/render-lines.test.ts`
   (`toolLabel("shell_output")` is `Read output`, D6), and
   `packages/tui/test/shell-panel-frames.test.tsx` (10 assertions painting the
   dock row/drawer head as `◆ bg-3` / `─ bg-3 · …`, now `job #3`; every
   `api.kills`/`readsOf("bg-3")` assertion — the id IS the key — is untouched).
   Total: 12 stale assertions across 4 files, fixed by assertion only.
3. **HIGH, the plan's tests were missing** — FIXED (Tests 2–8 and 10, plus
   Test 9's named-launch/dock cases, above). New/extended files and what each
   pins: `packages/core/test/item-name.test.ts` (new; `assignName` table:
   free/duplicate `-2`/`-3`, cut-before-suffix at 17+`-2`, `-99` exhausted,
   invalid asks, `unusedNameText` quoting incl. a control-character ask) ·
   `packages/exec/test/background.test.ts` (mint with the id, `-2`, invalid/id-
   shaped ⇒ none, never reused after an exit, name on start/list/read/exit —
   plus `envEach()`, because the old `envWith` reused one fake handle whose
   streams can only be consumed once) · `packages/tools/test/builtins.test.ts`
   (`requestedName` reaches `JobMeta`, result `bg-1 (name: nap) (pid 101)`, a
   refused ask ⇒ the sentence with `isError: false`, a foreground call ignores it,
   the schema advertises an optional `name`) and
   `packages/tools/test/job-reads-contract.test.ts` (the REAL named shell launch
   through `launchedId`, a grammar-refused forged name dropped, the REAL
   `moved to background as sa-9 (name: fix-tests)` text — that literal is pinned
   against the tool's own output by `task-detach.test.ts:84`) ·
   `packages/protocol/test/job-rows.test.ts` (`name` kept on `JobRowSchema` and
   `BackgroundExitSchema`, absent when unset, lenient on the wire) ·
   `packages/daemon/test/jobs-feed.test.ts` (the name rides the jobs frame, the
   snapshot AND the exit; `jobMetaWire` drops any non-slug; `sameJobs` false when
   only `name` differs) · `packages/client/test/jobs.test.ts` (`boundJobs` keeps
   `nap`, drops `Evil\u001b[31m`, `bg-2`, `sa-2`, `Nap`, 64 chars, `""`) ·
   `packages/client/test/exit-notice-gate.test.ts` (`gateExitMeta` through the
   real `RemoteClient` exit path, same table) ·
   `packages/cli/test/local-runtime.test.ts` (`remoteJobsView`'s exit listener
   receives `description`/`callId`/`name`) · `apps/mobile/test/job-rows.test.ts`
   (new: launch + read + thought + read ⇒ one folded read row
   `{ server: "Read output", tool: "nap" }` with note/trailing and no duration,
   text between ⇒ two rows, `agent_control status` ⇒ `Status · agent #1`, per-row
   identity, no job call ⇒ the array itself, the last row never projected away,
   `deriveSlices` settled = projected + cells keyed by the kept keys, the live
   slot is never a folded row, the activity panel's `nap`/`job #2`, the ledger
   memo).
   Mutations (each ⇒ red, then reverted): exec `assignName` call dropped ⇒ 3
   fail; tools `unusedNameText` result blanked ⇒ 1 fail; `agentRef(job.id,
   job.name)` → `job.id` ⇒ 1 fail; daemon `sameJobs` name compare → `true` ⇒ 1
   fail; client `boundRow` name grammar dropped ⇒ 1 fail; `gateExitMeta` grammar
   dropped ⇒ 1 fail; cli exit `name` dropped ⇒ 1 fail; protocol `JobRowSchema.
   name` removed ⇒ 1 fail.
4. **MEDIUM, the phone's list memo never hit** — FIXED.
   `apps/mobile/src/session-store.ts:200` adds `createJobLedgerMemo()`, a
   one-entry memo keyed on the two activity reports' IDENTITY
   (`state.activity.subagents`, `state.activity.jobs?.rows` — both are the
   transport's own array references, so a keystroke or a stream delta reuses
   them); `deriveSlices` takes it as a third parameter (`:259`) and the store owns
   one (`:419`). A publish that carried no new report now returns the SAME
   `JobLedger`, so `listFacts` (and `projectJobRows` + `stepLayout` +
   `noticeLooks`) is not re-run. RED: the memo's fast path disabled (`false &&
   …`) ⇒ `10 pass, 1 fail` on `expect(memo(published)).toBe(ledger)`; reverted.
5. **MEDIUM, no changelog fragment** — FIXED: `changelog.d/job-rows-s3.added.md`
   (one bullet; `parseFragments` reads it as slug `job-rows-s3`, category
   `added`).

Drift from the Implementation: none in shape. Two things the plan does not
cover and that I did NOT change (recorded for the reviewer): (a) a launch result
whose `(name: …)` is not even grammar-shaped (`Evil\u001b[31m`) makes the whole
launch text unparsable, so the row degrades to a plain `shell` row instead of
`job #N` — D9 only promises the grammar-shaped-but-invalid case (`BG-2`), which
is tested; (b) the mobile projection now allocates a fresh array per call that
projects anything (only its ROWS keep identity) — harmless, since the memo keys
on `(rows, running, ledger)`.

Not run here (the orchestrator's gate runs it): the full `bun run check` and the
Maestro e2e flow 27. Narrow runs: the 20 touched test files are green (381
passing tests, 0 fail — the 12 above included), mobile `tsc -p apps/mobile`
clean, `biome check` clean on the 18 changed source/test files.

Resume (claude-opus-5-5), re-verified from the working tree: `tsc -p apps/mobile`
clean; `biome check` on the 18 changed files had ONE error left
(`apps/mobile/test/job-rows.test.ts` organizeImports), fixed with
`biome check --write`; the 15 touched test files `467 pass, 0 fail`. Mutations
re-run (each restored from a backup; diff stat identical afterwards):
`NO_JOBS` → `undefined` (the original finding-1 crash) + the TUI launch branch
`false && …` ⇒ `17 pass, 6 fail` (3 `deriveSlices`/memo, 3 `the App's job rows`);
the ledger memo fast path `false && …` ⇒ `10 pass, 1 fail` (`an unchanged
report keeps the ledger's identity`). The e2e gate was not run (no mobile flow
was named by the review; the gate script runs after this).

Gate fix (`fix(job-rows-s3): gate lint`, deepseek): the orchestrator's gate failed
at `biome check` with 9 errors, all formatter/organizeImports diagnostics in 7
files (`apps/mobile/src/{activity,subagent-label,tool-steps}.ts`,
`packages/core/src/{agent-job-ledger,item-name,job-reads}.ts`,
`packages/core/test/job-reads.test.ts`) — no logic. Applied with
`biome check --write`; re-check clean on the 51 changed files. Narrow re-runs:
`core/test/{job-reads,item-name}.test.ts` 38 pass and
`apps/mobile/test/{job-rows,activity}.test.ts` 40 pass, 0 fail.

### Fix round 1 (the `main` merge + review round 3)

*— executor model id not exposed by this harness (session of 2026-12-01)*

`git merge main` (`4ce5915b`) was clean textually and wrong semantically: main's
new branches (`feat/subagent-slug-model` D9+amendment 4, `fix/tui-schedule-row`,
`feat/mobile-beta-defaults`) bumped the same tests and seams, so the merge result
typechecked and linted but 9 tests were red on it. Both intents are kept
throughout: a child is `agent #N`, a job is `job #N` (D6), `shell_output` reads
`Read output`.

**A — the 9 merge-result failures** were stale expectations, not code defects:

1. `packages/tui/test/subagent-slug-model.test.ts:115` — main asserted
   `unnamedLabel("bg-3") === "bg-3"`; D6 makes it `job #3`. The test now pins the
   whole table (`sa-12`→`agent #12`, `bg-3`→`job #3`, `x-3`→`x-3`), so a
   non-child id still stays itself.
2. `apps/mobile/test/subagent-slug-model.test.ts:58` — the mobile mirror of 1.
3. `packages/core/test/tool-labels.test.ts:7` + `packages/agent/test/subagent.test.ts:708`
   — `shell_output` → `Read output` (D6: no surface says `BashOutput`).
4. `packages/tui/test/app-frames.test.tsx` — two S0 inline snapshots: the dock
   pill and a job drawer's head read `job #3`, `─ job #3 · …` (`-u`).
5. `packages/tui/test/connect-functest-a.test.tsx:34` — the drawer-head finder
   looked for `─ bg-`; the head rule is `─ job #…` (1 pass, 4 expects).
6. `apps/mobile/test/tool-rows-wiring.test.ts:29` + `apps/mobile/test/notice-row.test.ts:253`
   — source pins of the store's ONE derivation per publish, which now reads the
   job PROJECTION: the pins name `stepLayout(projected, …)` / `noticeLooks(projected, …)`
   and pin `const projected = projectJobRows(rows, ledger);` too, so they still
   go red if the projection is bypassed.

**B — review round 3's findings** (1 HIGH, 2 MEDIUM), each red-then-green:

1. **HIGH, flow 27's step never passed** — FIXED.
   `apps/mobile/e2e/mock-model.ts:713`: the read round took the FIRST
   `started background job (bg-\d+)` in the whole body, so flow 27's earlier
   `SHELLJOB27` (`bg-1`) won over `nap` (`bg-2`) and the reads targeted the wrong
   job. It now takes the LAST match (`matchAll(...).at(-1)`) — the launch result
   of that turn. e2e, same flow, same device: RED on the pre-fix tree
   (`scripts/e2e-gate.sh 0B43D716-9670-421A-BE51-9162004F2963 --only 27-activity`,
   run `1796163258845`: `GATE FAIL — 0 passed, 1 failed`, «Assertion is false:
   "Read output, nap.*" is visible» — the review's own run) → GREEN here, run
   `1796164407916`: `GATE PASS — 1 passed, 0 failed (191 s)`.
2. **MEDIUM, a resumed session relabelled an older job** — FIXED.
   `packages/core/src/job-reads.ts`: `Found` gains a `launch` snapshot
   (`:320-326`), filled at `found.push` (`:379`) and at the shell-launch push
   (`:366`) from the map AS IT STANDS at that row; `labeller` (`:448`) and both
   `resolveNote` calls (`:400`, `:431`) read the snapshot instead of the FINAL
   `launches` map, so a later launch of the same `bg-N` (D12 restarts at 1)
   cannot rename or re-intent an earlier row. RED (test first):
   `job-reads.test.ts` «a REUSED id keeps every row's own launch» — `- "nap · Wait
   a bit" ×2 / + "build · Run the build" ×2`. Mutation (re-resolve from the
   final map after the pass) reproduced exactly that: 1 fail. Reverted.
3. **MEDIUM, the read header overflowed by 2 columns** — FIXED.
   `packages/tui/src/render-lines.ts:1086`: the label's budget now counts the
   ` · ` the header prepends (main's formula):
   `cols - stringWidth(`${BULLET} ${verb} · ${trailing}`) - 1`. RED: new
   `render-lines.test.ts` «a job read's header fits the width» — 4 widths (40/50/
   55/80), one row, `stringWidth ≤ cols`. Mutation (drop the ` · ` from the
   budget) → `Expected: <= 40, Received: 42`, exactly the review's +2. Reverted.

**C — generated file.** The merge left `tools/mockup-kit/generated/*` a chimera
(main's file hashes + the branch's `StepNode.note`); `bun run mockup-kit`
regenerated it, and `scripts/test/mockup-kit.test.ts` is green (42 pass).

**Gate on the merged tree**: `bun run check` → typecheck (incl. `apps/mobile`,
`apps/relay`, `apps/apps-host`) clean, `biome check` 3083 files clean,
`23989 pass · 16 skip · 0 fail` (the 16 are the opt-in skips).
`bun test packages/{core,tui,agent}/test apps/mobile/test` earlier: 12690 pass,
0 fail. `biome check` clean on the 13 changed files.

Drift from the Implementation: none in shape — three test files in OTHER packages
were updated because their expectation pinned a pre-merge name, and no production
code changed except the three findings above.

## Review

*— claude-opus-5-5, 2026-12-01* (fresh context; the same model family as the planner, not the executor, which was DeepSeek)

**Verdict: REQUEST-CHANGES.**

Gate: `bun run typecheck` **FAILS** (2 errors, `apps/mobile`); `bun run lint` **FAILS**
(10 format/organizeImports errors in 8 files, baseline 0); the touched test files are
green (115 pass, 0 fail: core job-reads, agent-job-ledger, tui job-rows/state/auto-wake).
Full `bun run test` and the e2e gate were NOT run (the typecheck already fails; one iOS
build at a time on this Mac).

Findings:

1. **HIGH: the phone imports a symbol core does not export.** `apps/mobile/src/session-store.ts:18`
   imports `emptyLedger` from `@tentacle/core`; core has no such export (`rg emptyLedger
   packages/core/src` is empty; the TUI's `emptyLedger(owner)` is a different function).
   At runtime it is `undefined`, so `jobLedgerOf` → `ledgerWith(undefined, …)` and
   `jobReadViews(…, undefined)` → `ledger.get` throws a TypeError in `deriveSlices` as
   soon as a session has a sub-agent row, a background launch or a `shell_output`. Also
   `apps/mobile/src/job-rows.ts:94`: TS2345 (`views[index]` may be `undefined`).
2. **HIGH: the TUI launch row (D10) is dead code.** `packages/tui/src/render-lines.ts:1013-1018`
   returns for every `tool.name === "shell"` BEFORE the new `tool.job?.kind === "launch"`
   branch (`:1023`), and launch views are only made for `shell` calls. Repro
   (`.tentacle/tmp/job-rows-s3/launch.ts`, `projectJobItems` + `itemLines` on a named launch):
   the view is `{"kind":"launch","label":"nap","note":"Wait a bit"}`, but the drawn row is
   `● Wait a bit 0.0s` / `⎿ $ sleep 20`; expanded it still shows
   `started background job bg-1 (name: nap) …shell_output({ job_id: "bg-1" })…`, the
   exact text D10 says is never drawn. The name never appears on the TUI launch row.
3. **HIGH: most of the plan's tests are missing.** Plan Tests 3–8 and 10 have no file in
   the diff: no exec `background` test (assignment, `-2`, never reused), no tools test
   (schema `name`, result text, unused sentence, the contract test through `launchedId`),
   no protocol / daemon `jobs-view` (`name` iff valid, `sameJobs`) / client (`boundRow`,
   `gateExitMeta` dropping `"Evil\u001b[31m"`, `bg-2`) / cli `remoteJobsView` test, no
   `apps/mobile/test/job-rows.test.ts`, no session-store / activity test. Test 9's named
   launch (`● nap  Wait a bit`) and Ctrl+O assertions are absent, which is how finding 2
   got through. Every trust-relevant reader added (D5/D9) is untested.
4. **MEDIUM: the phone's list memo never hits while any job or sub-agent row exists.**
   `apps/mobile/src/session-store.ts:175-181` builds the ledger from `emptyLedger` on
   every `deriveSlices`; `ledgerWith` returns a NEW Map whenever its base lacks the rows,
   so `last.ledger !== ledger` (`:214`) on every publish. The plan keyed the memo on the
   `jobs`/`subagents` REFERENCES (D11, failure mode "Perf"); this one re-runs
   `projectJobRows` + `stepLayout` + `noticeLooks` on every publish (each keystroke and
   stream delta) for the whole life of a background job.
5. **MEDIUM: no changelog fragment.** The metadata names `changelog.d/job-rows-s3.added.md`
   for a user-visible change; it is not in the diff.

Mutations (non-vacuity, core): removing the duplicate-name rule in `labeller` → 1 fail;
removing the `(name: …)` group from `SHELL_LAUNCH` → 3 fails. Both reverted from a backup;
`git status --porcelain` empty afterwards.

Premises checked: `jobMetaWire` is the one carrier and validates `name` (TRUE,
`jobs-view.ts:36-50`); `sameJobs` compares `name` (TRUE); `assignName` is a behaviour-
preserving extraction (TRUE: same body, ledger tests green unchanged); `toolLabel(
"shell_output")` is `Read output` (TRUE); D6 `unnamedLabel` is in core and re-exported by
both clients (TRUE).

Attacks tried: (a) a forged `(name: BG-2)` in a launch result → dropped by `launchedId`
(holds, tested); (b) the same name on two ids → both `#N` (holds, mutation-proven);
(c) the TUI launch shape end to end → broken (finding 2); (d) the phone's ledger memo
identity → broken (finding 4); (e) the dock `job_kill` key → still `job.id` (holds, by
reading `background-list.ts:501-504`). §7: no protocol bump is needed (both fields
additive on `display` kinds), no persistence format change; the pod-supplied name is
validated by daemon, client, projection and dock (holds by reading; untested, finding 3).

Executor behaviour: the core projection is careful and well tested, but the gate was not
run (typecheck and lint red), the plan's test list was largely skipped, and the
`## Execution` section is empty: no as-built record and no drift noted.

### Round 2

*— claude-opus-5-5, 2026-12-01* (fresh context; the reviewer of round 1)

**Verdict: PASS (APPROVE).** Reviewed `483f47a7..HEAD` (fix round 1 + the gate commit).

Gate: `bun run typecheck` green, including `apps/mobile`; `bun run lint` green
(3084 files, 0 issues). The 21 touched/new test files pass: 642 pass, 0 fail. Full
`bun run test` and the e2e gate were not run (that is the orchestrator's merge gate; flow
27 is still unverified on a simulator).

Round-1 findings, each re-checked:

1. `emptyLedger` import → FIXED: `session-store.ts` uses its own `NO_JOBS` map, and
   `job-rows.ts:81` is `views[index] ?? null`. Typecheck green.
2. TUI launch row unreachable → FIXED: the launch branch now runs before `shell`
   (`render-lines.ts:1012`). The round-1 repro now draws `● nap  Wait a bit 0.0s` /
   `⎿ $ sleep 20`, and expanded it no longer shows the result text.
   Mutation (skip the launch branch for `shell`) → 3 fails in `tui/test/job-rows.test.tsx`.
3. Missing tests → FIXED: exec, tools (+ contract), protocol, daemon, client, cli,
   core `item-name`, mobile `job-rows`, and the TUI named/unnamed/Ctrl+O cases are now
   in the diff. Mutations: the daemon `jobMetaWire` and client `boundRow` name checks
   forced to accept anything → 1 fail each; `listFacts` given the rows unprojected →
   2 fails (`deriveSlices` settled/live).
4. Memo miss → FIXED: `createJobLedgerMemo` keys on the `subagents`/`jobs` report
   references. Mutation (never hit) → `the job ledger memo > an unchanged report keeps
   the ledger's identity` fails.
5. Changelog → FIXED: `changelog.d/job-rows-s3.added.md`, one bullet.

Regressions looked for in the fix diff: `deriveSlices` gains an optional `ledgerOf`
parameter whose default builds the ledger without caching. That is only the
uncached default; the store passes its memo (`createSessionStore`). The render-order move
affects only rows carrying `job.kind === "launch"`, which only background `shell` launches
get. No new HIGH or MEDIUM findings. Every mutation was reverted from a backup, and
`git status --porcelain` was empty afterwards.

Executor behaviour: addressed all five findings with tests that fail when the fix is
undone, and recorded fix round 1 under Execution.

### Round 3

*— claude-opus-5-5, 2026-12-01* (fresh context; same model family as the planner and the round 1–2 reviewer, so shared blind spots are possible)

**Verdict: REQUEST-CHANGES.** Reviewed `git diff main...HEAD`.

Gate: `bun run typecheck` green (apps included); `bun run lint` green (3084 files, 0
issues); the 21 touched test files pass: 629 pass, 0 fail. **e2e:**
`scripts/e2e-gate.sh 0B43D716-… --only 27-activity` →
`GATE FAIL — 0 passed, 1 failed` (run `1796163258845`, `Assertion is false: "Read
output, nap.*" is visible`). Red-before-green on main does not apply: the step does
not exist there.

1. **HIGH — flow 27's new step never passes; it is the mock's fault.**
   `apps/mobile/e2e/mock-model.ts:710` takes the FIRST `started background job
   (bg-\d+)` in the whole request body. Flow 27's earlier `SHELLJOB27` step already
   launched `bg-1` (`sleep 30`), so the two reads target `bg-1` instead of `nap`
   (`bg-2`). The screenshot (`…/27-activity/screenshots/step-097-…png`) shows
   `nap  Wait a bit / $ sleep 5`, then `Read output · job #1  sleep 30  ×2 · exited
   (code 0)`. The product projects this correctly; the gate is still red. Fix: take
   the LAST match (or the id from the tool result of this turn), then re-run the gate.
2. **MEDIUM — a resumed session relabels an older job.**
   `packages/core/src/job-reads.ts:387,451` (label) and `:392,423-425` (note). Label and note are
   now resolved AFTER the forward pass from the final `launches` map, so when an id
   recurs, every earlier row takes the later launch's name and intent. That happens
   whenever a resumed TUI starts a new worker, because `bg-N` restarts at 1 (D12).
   Main resolved per position, inside the loop. Repro (`.tentacle/tmp/job-rows-s3/reuse.ts`):
   the launches `bg-1 (name: nap)` "Wait a bit" (`sleep 9`) and later `bg-1 (name:
   build)` "Run the build". Both launch rows AND the first job's read come out as
   `build · Run the build`. Main gives `Wait a bit` for the first read. This breaks the
   plan's own "never two rows reading alike". Fix: snapshot the launch (name + intent)
   into each `Found` during the pass, and add a test.
3. **MEDIUM — the TUI read header overflows by 2 columns when the label is cut.**
   `packages/tui/src/render-lines.ts:1078`. The budget no longer counts the ` · `
   that `:1079` prepends. Repro (`width.ts`) with label `map-auth-service-x12` and
   `×12 · exited (code 137)`: width 40→42, 50→52, 55→57 cells, so the header wraps
   to a second row. Main's formula included ` · `.

Mutation: dropping `SHELL_LAUNCH`'s name group → 4 fails (core `job-reads` + tools
contract). Reverted from a backup; `git status --porcelain` empty.
Attacks that found nothing: pod-supplied names are validated by every reader (daemon
`jobMetaWire`, client `boundRow`/`gateExitMeta`, core labeller, TUI dock, phone
Activity). Over RPC the `applyEvent` `background_exit` path is skipped
(`remote-session.ts:2887`), so the name-less `jobNaming({command})` is not reached
there. The phone live slot is kept (the last read of a group is the drawn one).

### Round 2 (re-review of Round 3's findings, fix `1398cd3b`)

*— claude-opus-5-5, 2026-12-02* (fresh context; same model family as the planner)

**Verdict: PASS.** Reviewed `git diff HEAD~1`.

1. HIGH (flow 27) → FIXED. `mock-model.ts:713` now takes the LAST
   `started background job` match. The e2e gate re-run passes:
   `GATE PASS — 1 passed, 0 failed` (run `1796166028456`). The red run was
   `1796163258845`, `GATE FAIL — 0 passed, 1 failed`.
2. MEDIUM (a reused `bg-1` relabels the earlier job) → FIXED. Each `Found` now
   snapshots its launch during the pass, and `labeller` and `resolveNote` read that
   snapshot. Mutation: turning the snapshot into a lazy getter, which is the old
   post-pass lookup, makes `a REUSED id keeps every row's own launch` fail.
3. MEDIUM (TUI header 2 columns too wide) → FIXED (`render-lines.ts:1086`; the budget
   counts the ` · ` again). Mutation: putting the round-3 formula back makes `the
   header stays on one row, whatever the label's length` fail.

Both mutations were restored from backups, and `git status --porcelain` was empty
afterwards.

Gate: `bun run typecheck` green (apps included); `bun run lint` green (3083 files,
0 issues); the fix's 12 touched test files pass (307 pass, 0 fail). The other test
edits only update earlier expectations to this task's labels (`Read output`,
`job #N` in the dock); they add no behaviour change. The `mockup-kit` regeneration
only records the new `note` style. Full `bun run test` was not run; it is the merge
gate.
