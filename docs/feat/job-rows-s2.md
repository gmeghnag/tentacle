# feat/job-rows-s2 — TUI timeline rows for background jobs and sub-agent reads

> **Status:** implementation (APPROVED)
> **Branch:** `feat/job-rows-s2`
> **Size:** M · **Blast:** cross-module · **Suited:** Sonnet executes; Opus plans/reviews — `App.tsx` gains a projection step in FRONT of `layoutTranscript` (the transcript layout's input, not its height maths or key routing): flag for the Opus review window
> **Changelog:** `changelog.d/job-rows-s2.changed.md` — one bullet: background-job reads and sub-agent status checks are compact rows named by the job's intent, consecutive reads fold into one (×N, last state), and `bg-N`/`sa-N` no longer appear in the timeline

## Context

*— claude-opus-5-5, 2026-11-29*

Slice 2 of `feat/job-rows-and-notices` (TODO.md). Slice 1 (merged `43185cf1`,
`docs/feat/job-rows-s1.md`) put each background job's `description` + launching
`callId` on the wire; this slice spends it in the **TUI timeline**. Phone rows
are s3, notices s4.

Owner decisions (TODO.md `feat/job-rows-and-notices`, 2026-11-28), quoted:

1. «`shell_output` reads = **B4** (B + I1): compact rows "Read output · <intent>", state trailing, no ms, output collapsed»
2. «`agent_status` = "Status · <intent>"»
3. «**consecutive reads aggregated** (×N, last state), for job AND agent reads»
4. «job/agent ids (bg-N, sa-N) **never shown** in the UI (phone + TUI dock; reverses the earlier Q5(b)); the model keeps bg-N (no wire rename); label = intent, fallback = abbreviated command, duplicate intents → start time»

Mockup: `.tentacle/mockups/bg-job-rows/snapshot.html`, phone `B4`
(`snapshot.html:2801-2805`): the read row is `Read output · <job intent>`, trailing
`running` / `exited (code 0)`, no ms, no body. The snapshot draws it on the phone
only (no `k-tui` frame exists in it); the TUI takes the same row grammar in its
own `● <label> <subtitle>` header.

Today (repro below): the read row is `● BashOutput bg-2` with the raw
`[bg-2 · running]` result open under it and (live) the read's own `· 0 ms`; a
status read is `● agent_control status sa-1` with `sa-1 · …` open under it; the
exit notice is `background job bg-2 exited (exit=0): <command>`; a sub-agent
that moved says `→ background as sa-2 · …`. Ids everywhere, no intent on a read,
no folding.

**Repro** (2026-11-29, branch `feat/job-rows-s2` = main `9f3578eb`,
`.tentacle/tmp/job-rows-s2/repro.ts`, run `bun repro.ts` from that folder):

```ts
// feat/job-rows-s2 repro: how the TUI timeline paints a background job's
// launch, two consecutive shell_output reads, a sub-agent status read and the
// exit notice today (resume path: messagesToItems → App initialItems).
const W = "../../worktrees/job-rows-s2/packages";
const { createElement: h } = await import(`${W}/tui/node_modules/react/index.js`);
const { render } = await import(`${W}/tui/node_modules/ink-testing-library/build/index.js`);
const { App } = await import(`${W}/tui/src/App.tsx`);
const { messagesToItems } = await import(`${W}/tui/src/resume.ts`);
const { backgroundExitNotice } = await import(`${W}/tui/src/state.ts`);
const { Agent } = await import(`${W}/agent/src/index.ts`);
const { ToolRegistry } = await import(`${W}/tools/src/index.ts`);

const call = (id: string, name: string, args: unknown) => ({
  id,
  name,
  arguments: JSON.stringify(args),
});
const history = [
  { role: "user", content: "check the filings" },
  {
    role: "assistant",
    content: "",
    toolCalls: [
      call("c1", "shell", {
        command: "./edgar.sh 8-K TTWO --since 2026-09-01",
        description: "Status 8-K TTWO e MRVL",
        run_in_background: true,
      }),
    ],
  },
  {
    role: "tool",
    toolCallId: "c1",
    content:
      'started background job bg-2: `./edgar.sh 8-K TTWO --since 2026-09-01`\nRead output with shell_output({ job_id: "bg-2" }); stop it with shell_kill({ job_id: "bg-2" }).',
  },
  { role: "assistant", content: "", toolCalls: [call("c2", "shell_output", { job_id: "bg-2" })] },
  { role: "tool", toolCallId: "c2", content: "[bg-2 · running]\nTTWO: exit 0" },
  { role: "assistant", content: "", toolCalls: [call("c3", "shell_output", { job_id: "bg-2" })] },
  { role: "tool", toolCallId: "c3", content: "[bg-2 · exited (exit=0)]\nMRVL: exit 0" },
  {
    role: "assistant",
    content: "",
    toolCalls: [call("c4", "agent_control", { action: "status", agent_id: "sa-1" })],
  },
  {
    role: "tool",
    toolCallId: "c4",
    content: "sa-1 · explore · Map the auth flow · running 12s · 3 tools · 1.2k tokens · 0 unread\n  last 1: Read",
  },
];
const items = [
  ...messagesToItems(history as never),
  backgroundExitNotice("bg-2", "./edgar.sh 8-K TTWO --since 2026-09-01", "exited", 0),
];
const agent = new Agent({ model: { id: "x", stream: async function* () {} } as never, tools: new ToolRegistry(), env: {} as never });
const r = render(h(App, { agent, model: "qwen3", cwd: "/tmp/work", initialItems: items }));
await new Promise((res) => setTimeout(res, 60));
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
console.log(
  strip(r.lastFrame() ?? "")
    .split("\n")
    .filter((l) => /bg-|sa-|Bash|agent_control|edgar|exit|TTWO|MRVL|Map the/.test(l))
    .join("\n"),
);
r.unmount();
process.exit(0);
```

```
● Status 8-K TTWO e MRVL
⎿ $ ./edgar.sh 8-K TTWO --since 2026-09-01
● BashOutput bg-2
⎿ [bg-2 · running]
  TTWO: exit 0
● BashOutput bg-2
⎿ [bg-2 · exited (exit=0)]
  MRVL: exit 0
● agent_control status sa-1
⎿ sa-1 · explore · Map the auth flow · running 12s · 3 tools · 1.2k tokens · 0 unread
◇ background job bg-2 exited (exit=0): ./edgar.sh 8-K TTWO --since 2026-09-01
```

(Resumed items carry no `durationMs`; a live read also shows `· 0 ms`,
`render-lines.ts:1010`.) After this task the same frame reads:

```
● Status 8-K TTWO e MRVL
⎿ $ ./edgar.sh 8-K TTWO --since 2026-09-01
● Read output · Status 8-K TTWO e MRVL ×2 · exited (code 0)
● Status · Map the auth flow · running
◇ background job · Status 8-K TTWO e MRVL · exited (code 0)
```

## Implementation

*— claude-opus-5-5, 2026-11-29*

**APPROVED** (owner delegated the details; decisions below; none weakens an
AGENTS §7 trust rule — every label stays display-only, see D9).

#### Orchestrator decisions

- **D1 — the logic lives in a NEW pure module `packages/core/src/job-reads.ts`**
  (recommended; picked), beside its precedent `packages/core/src/shell-intent.ts`
  — the ONE module both clients project the shell row from (`shell-intent.ts:3-9`,
  exported `core/src/index.ts:34`, imported by the phone, e.g.
  `apps/mobile/src/tool-steps.ts`). It works on a minimal structural row
  (`{ id, name, args, status, resultText? }`), so s3 reuses it unchanged.
  The TUI keeps only an identity-caching adapter and the rendering (AGENTS §7
  "logic in pure modules"). Rejected: a `packages/tui` module (s3 would copy it).
- **D2 — project at RENDER time, never in the fold.** `state.ts` keeps one
  `ToolItem` per call (the transcript-parity fold, `apps/mobile/test/transcript-parity.test.ts:1-10`,
  stays untouched); App projects `st.items` → shown items right before
  `blinkState`/`layoutTranscript` (`App.tsx:1123-1124`). Safe because nothing maps
  `st.items` positions to laid rows: the hit-test carries the call id in
  `LaidItem.id` (`render-lines.ts:1723-1732`, `tool-hit.ts:61-69`), selection
  reads `snapshot.laid` (`useMouse.ts:229`), and `artifactOf` looks up by id
  (`App.tsx:2519-2520`).
- **D3 — the join: structured first, transcript second.** For a target id
  (`job_id` / `agent_id` of the read) the label is the FIRST of:
  1. the **ledger** (s1's structured metadata: `JobRow.description`/`command`/`startedAt`
     from `onJobs`, `BackgroundAgentRow.description`/`startedAt` from `onSubagents`,
     and each exit's `BackgroundJob.description`/`command`, `core/src/jobs.ts:29-41`);
  2. the **launch row in the transcript**: a `shell` call whose result begins
     `started background job <id>` (`tools/src/builtins.ts:626`) → `shellIntent(args)`
     (`shell-intent.ts:46-58`); an `agent_task` call whose result begins
     `started in background as <id>:` (`tools/src/task.ts:506`) or
     `moved to background as <id>:` (`task.ts:221-223`) → its args `description`;
  3. the **abbreviated command** (ledger `command` ?? the launch's `shellCommand(args)`,
     `shell-intent.ts:61-64`), first line, cut to `INTENT_MAX` (`shell-intent.ts:13`) + `…`;
  4. none → the bare verb (`Read output` / `Status`), never the id.
  The ledger covers a launch row `/clear` removed (jobs survive `/clear`,
  `docs/feat/clear-keeps-jobs.md`); the transcript covers resumed sessions and
  jobs that ended before this TUI attached. The two result formats are our own
  tools'; a contract test in `packages/tools/test` (which depends on core, not
  the reverse) feeds the REAL tool outputs to core's parsers so a format change
  fails a test, not a row.
- **D4 — "consecutive" = adjacent in the transcript.** Read R joins the group of
  the read just before it iff both read the SAME target (same verb, same id; an
  `agent_control status` without `agent_id` is the target "all") and every item
  between them is an assistant item whose `text.trim()` is `""`. Anything else
  (text, another tool, a notice, a user turn) closes the group. The TUI has no
  separate reasoning item (`DisplayItem` = user|assistant|tool|notice|header,
  `state.ts:177`), so a model that polls with no words between reads folds.
- **D5 — the folded row sits at the LAST read's position** and carries its
  state ("last state", decision 3); the earlier reads are not drawn. The
  newest read is where the model last looked; scrolling is offset-from-bottom
  (`setScrollOffset(0)` follows new rows, `App.tsx:839`), so removing a row
  above a pinned viewport is the same event as today's row growth. `×N` only
  when N ≥ 2.
- **D6 — the row.** Header `● <verb> · <label>` + dim trailing
  ` ×N · <state>`, no duration (decision 1). Body: **none** collapsed
  (decision 1, "output collapsed"); expanded (click on the row / Ctrl+O, the
  existing `expandedIds`/`expandAll`, `render-lines.ts:96-103`, `:1017`) shows
  each folded read's output in order with the id removed from its structured
  head: a `shell_output` result's first line `[<id> · a · b]` becomes `[a · b]`
  (`tools/src/background.ts:43`); a status result's leading `<id> · ` on a child's
  facts line is dropped (`tools/src/agent-status.ts:134-142`).
  Bullet/blink follow the LAST read's status as today (`render-lines.ts:703-711`).
- **D7 — state text** (the trailing word), parsed by core:
  - `shell_output`: the bracket's second field (`statusText`, `background.ts:19-24`):
    `running` → `running`; `<s> (exit=N)` → `<s> (code N)` (mockup wording
    `exited (code 0)`); any other bare status as is; the `waited…`/`capped` notes
    are dropped.
  - `agent_control status` with `agent_id`: `running` when the child's facts line
    says `running <elapsed>` (`agent-status.ts:138`); the ended record's word
    (`failed` / `ended (…)`) for `formatEndedAgent` (`agent-control.ts:153-155`);
    `not found` for the isError `no such background sub-agent` (`agent-control.ts:157-160`).
    Without `agent_id`: no trailing.
  - A running (waiting) read: the group's previous state, else none. Any other
    isError read: `error`. Unparseable: no trailing — never a guess.
- **D8 — ids leave every TIMELINE row; vocabulary changes only where the owner
  decided it.** Also in scope (decision 4, same resolver): `shell_kill` and
  `agent_control` `kill`/`message` keep their label but the subtitle is the
  target's label instead of the id (`render-lines.ts:756-773`), and their body is
  collapsed like a read's (their results name the id); the exit notice
  becomes `background job · <label> · <state>` / `sub-agent · <label> · <how> ·
  N tool uses — <gets>` (`state.ts:212-240`, label = `description ?? command`, the
  latter cut); the moved row drops ` as sa-N` (`subagent-view.ts:148-150`).
  `toolLabel` (`core/src/tool-labels.ts:9`, `BashOutput`) is NOT changed: the
  phone and the permission prompt still use it (s3 decides the phone).
- **D9 — trust (§7 "a pod is not trusted").** The labels, states and the
  result-text join are pod/model-supplied text: display-only, never an input to
  a permission, allowlist or laptop effect. Every label goes through the same
  cleaner as `shellIntent` (ANSI, controls, invisibles, whitespace, cap;
  `shell-intent.ts:20-26,46-58`) — export it from `shell-intent.ts`, do not copy
  it. A forged `started background job bg-3` can only mislabel a display row,
  exactly the s1 D7 bound on a forged `callId`. This keeps the rule.
- **D10 — duplicate intents → start time.** Two DIFFERENT targets of the same
  kind whose resolved label is equal: each with a known `startedAt` gets
  ` · <HH:MM>` from `wakeTimeText(startedAt, startedAt)`
  (`core/src/scheduled-fire.ts:94-97`, reused: same-day ⇒ `HH:MM`, pure). Unknown
  `startedAt` (transcript-only join) → no suffix; accepted (see Failure modes).
- **D11 — out of this slice (follow-up `feat/job-rows-s2b`, for the
  orchestrator to index):** the ids on the OTHER TUI surfaces decision 4 also
  covers — the dock's id column and drawer head (`background-list.ts:45,309,659,685,751`),
  the status pill's `sa-2 asks` (`status-view.ts:66`), the sub-agent message
  notice `sa-1 → agent:` (`subagent-notify.ts:23`) and `/agents` (`commands.ts:321`).
  They are column/key-routing code with their own height maths; the brief keeps
  this slice to the timeline. Not a reinterpretation: a split.

### Load-bearing assumption

**The transcript layout is a pure function of the items array handed to
`layoutTranscript`, and every per-item consumer keys by item identity or call
id, never by position in `st.items`** — so substituting a projected array (some
reads hidden, the rest replaced by objects with the SAME `id`) changes only
what is drawn. Proven: `layoutTranscript(items, opts)` walks its argument and
caches rows per item identity (`render-lines.ts:1546`, `:1765-1779`); the
click hit-test resolves the call by `LaidItem.id` (`render-lines.ts:1723-1732`,
`tool-hit.ts:61-69`, `mouse-stream.ts:322`); selection extracts from the laid
layout (`useMouse.ts:229`); expansion is keyed by call id (`render-lines.ts:96-103`,
`:1017`); `artifactOf` looks up by id (`App.tsx:2520`). The rows cache is a
`WeakMap<DisplayItem>` (`render-lines.ts:1546`), so the adapter MUST return the
same projected object while its inputs are unchanged, or every frame misses.

### Preconditions

- s1 is in: `BackgroundJob.description?`/`callId?` (`core/src/jobs.ts:29-41`),
  `BackgroundExitNotice.description?`/`callId?` (`client/src/remote-client.ts:415-416`);
  the `onJobs` rows are the wire's `JobRow` (`tui/src/app-types.ts:481-482`,
  subscribed at `useSessionLink.ts:493`), the sub-agent rows carry
  `description?`/`startedAt?` (`tui/src/background-view.ts:16-27`).
- Exits reach the TUI through `jobs.onExit` (`App.tsx:827-841`, builds
  `backgroundExitNotice(job.id, job.command, …)`) and the local fold
  (`state.ts:697-701`).
- `ToolItem` has `id`, `name`, `args`, `status`, `resultText?`
  (`state.ts:134-152`); resumed items come from `messagesToItems`
  (`tui/src/resume.ts`), live ones from the fold — same shape.
- The tool texts the join/state parse: `started background job ${job.id}${pid}:`
  (`builtins.ts:626`), `[${[id, status, ...notes].join(" · ")}]` (`background.ts:43`),
  `started in background as ${agentId}:` (`task.ts:506`), `moved to background as ${agentId}:`
  (`task.ts:221-223`), the child facts line `id · type · description · running …`
  (`agent-status.ts:134-142`).
- App accepts `initialItems` (`tui/test/app.test.tsx:1351-1373`): a test seeds a
  transcript and reads the REAL App's frame.
- No persistence, protocol or wire change: nothing new is stored or sent (§7
  persistence/protocol untouched; no `protocol.d/` note).
- Parallel task (`feat/windows-platform-core` line): the only shared file is
  `core/src/index.ts` (one added `export *` line).

### Design

1. **core `job-reads.ts`** (pure, no React, no clock):
   - `export interface JobReadRow { id; name; args; status; resultText? }` and
     `export interface JobMetaEntry { kind: "job" | "agent"; description?; command?; startedAt? }`,
     `export type JobLedger = ReadonlyMap<string, JobMetaEntry>`.
   - `ledgerWith(prev, kind, rows)`: merges by id, field-wise (a later defined
     field wins, never erased by an absent one), never deletes; returns `prev`
     itself when nothing changed (identity = memo key).
   - `launchedId(row)` → `{ kind, id } | null` (D3.2); `readTarget(row)` →
     `{ verb: "Read output" | "Status" | "control", kind, id }` for
     `shell_output`, `agent_control{status}` (+ legacy `agent_status`,
     `render-lines.ts:768-773`), `shell_kill`, `agent_control{kill|message}`.
   - `readState(row)` (D7); `stripReadHead(row, id)` (D6 body).
   - `jobReadViews(rows, ledger)` → an array aligned to `rows`, each entry
     `null` (not a job row), `"folded"` (drawn by a later read), or
     `{ kind: "read", verb, label, state, count, bodies }` /
     `{ kind: "control", subtitle }`. It builds the launch index once, resolves
     labels (D3), disambiguates (D10), folds (D4/D5). Rows that are not
     `ToolItem`-like are passed as `null` placeholders by the adapter so D4's
     "empty assistant is transparent" rule is decided here: the input is
     `readonly (JobReadRow | "gap" | "transparent")[]`.
   - Label cleaner: export the `shellIntent` cleaning steps from
     `shell-intent.ts` as `displayLine(text, max = INTENT_MAX)` and have
     `shellIntent` call it (no behaviour change; its tests stay green).
2. **tui `job-items.ts`** (pure adapter): `projectJobItems(items, ledger)` maps
   `DisplayItem[]` → `DisplayItem[]`: folded reads dropped, job rows replaced by
   `{ ...tool, job: view }`. A `WeakMap<ToolItem, { key: string; out: ToolItem }>`
   returns the SAME object while `JSON`-stable `key` (the view) is unchanged; a
   one-slot memo returns the same ARRAY for the same `(items, ledger)` pair, and
   `items` itself when nothing is projected.
3. **tui `state.ts`**: `ToolItem.job?: JobRowView` (type only, set ONLY by the
   adapter — never by the fold, never persisted). `backgroundExitNotice` takes
   the label instead of building from the id (D8); its two callers pass
   `jobLabel(job)` (core helper: `displayLine(description) ?? cut(command)`).
4. **tui `render-lines.ts`**: in the tool branch, BEFORE the queued check
   (`render-lines.ts:1006`), `if (tool.job?.kind === "read") return jobReadLines(…)`
   (D6; reuses `bullet`, `fitSubtitle`, `isExpanded`, `bodyRows`). `toolSubtitle`
   returns `tool.job.subtitle` for `kind: "control"`, and the control row's body
   is collapsed unless expanded.
5. **tui `subagent-view.ts`**: `closingRow` drops `as ${movedTo}` (D8).
6. **tui `App.tsx`**: a `jobLedgerRef` folded in render from `jobRows` and the
   sub-agent rows (`ledgerWith` is identity-stable, so the fold is idempotent),
   and in the `jobs.onExit` handler (`App.tsx:827`) from the exit's job; reset
   when the session changes. Then
   `const shown = projectJobItems(st.items, jobLedgerRef.current)` feeds
   `blinkState` and `layoutTranscript` (`App.tsx:1123-1124`) and the
   `artifactOf` comment's "items the laid frame was built from".
   The warm paths (`App.tsx:948`, `useTurnDriver.ts:545`, `idle-warm.ts:78`) keep
   `st.items`: a projected item misses the cache once, then hits (accepted;
   executor may route them through `projectJobItems` if it is a one-liner).

### Files

In dependency order:

1. `packages/core/src/shell-intent.ts` (export `displayLine`), `packages/core/src/job-reads.ts` (new), `packages/core/src/index.ts` (one export)
2. `packages/tui/src/state.ts`, `packages/tui/src/job-items.ts` (new), `packages/tui/src/render-lines.ts`, `packages/tui/src/subagent-view.ts`, `packages/tui/src/App.tsx`
3. Tests: `packages/core/test/job-reads.test.ts` (new), `packages/tools/test/job-reads-contract.test.ts` (new), `packages/tui/test/job-rows.test.tsx` (new, real App), existing pins updated where they assert the old texts (`packages/tui/test/render-lines.test.ts`, `state.test.ts`, `subagent-view.test.ts` — `rg "BashOutput|background job bg-|as sa-"`)
4. `changelog.d/job-rows-s2.changed.md`

No `protocol`, `daemon`, `client`, `cli`, `apps/mobile` file.

### Failure modes

- **No intent, no command known** (resume of a session whose launch row a
  `/clear` dropped, job long gone): bare `Read output` / `Status` — never the id.
- **Hostile label** (ESC, newlines, bidi, 1 MB from a pod/model): cleaned and
  capped by `displayLine` before it reaches a row; the trailing state is one of
  a fixed vocabulary or the cut status word.
- **Forged launch text / forged id** in a pod result: mislabels one display row;
  authorises nothing (D9).
- **Tool text format drifts** (someone edits `builtins.ts:626`): the contract
  test fails; at runtime the join misses → fallback label, never a crash.
- **Duplicate intent, unknown start time** (both jobs only in the transcript):
  two rows with the same label. Accepted: the owner's rule needs a start time
  and a resumed transcript has none; the ledger has it for every job seen live.
- **A read still running** (`wait_s`): its own row, bullet blinking, trailing =
  the group's previous state; on its `tool_end` the group re-projects (new view
  key ⇒ new object ⇒ one cache miss).
- **Interleaved jobs** (read A, read B, read A): three rows (not consecutive).
- **Session switch**: the ledger resets with the session; a stale ledger can at
  worst label a row with another session's intent — reset closes it.
- **Perf**: projection is O(items) per frame, memoised on `(items, ledger)`
  identity; per-row identity stable ⇒ the row cache keeps hitting.
- **Version skew**: an older daemon (no s1 fields) ⇒ ledger lacks description ⇒
  the transcript join or the command fallback. No wire change, nothing to skew.

### Tests

Red before green (the TUI test and the core tests fail on their property on
the current code, not on an import error: stub the new module first or write
the frame test against the App before adding the code). Non-vacuity by
mutation noted per test.

1. **core `job-reads.test.ts`** — label order D3 (ledger > launch > command >
   bare, each case); fold D4 (same target adjacent ⇒ one view ×N with the last
   state; an empty assistant between folds; text/another tool/notice between
   ⇒ two rows; A,B,A ⇒ three); state D7 table (every branch incl. `not found`,
   `error`, unparseable ⇒ `""`); duplicates D10 (two ids, same label, startedAt
   known ⇒ both suffixed; unknown ⇒ none); hostile label cleaned; `ledgerWith`
   returns `prev` on a no-op merge. Mutation: make the fold ignore the target id
   ⇒ the A,B,A case fails.
2. **tools `job-reads-contract.test.ts`** — run the REAL `shellTool`
   (`run_in_background`, fake `jobs` as in the s1 repro), `shell_output` (fake
   `jobs.read`), the `agent_task` background start and `agent_control status`
   (reuse the fakes of `task-background.test.ts` / `agent-control.test.ts`) and
   assert `launchedId`/`readState` on their actual outputs. Mutation: change one
   format literal ⇒ red.
3. **tui `job-rows.test.tsx`** — the REAL App (`ink-testing-library`, the
   `initialItems` pattern of `app.test.tsx:1351-1373`), frames stripped of SGR:
   - the repro transcript ⇒ `Read output · Status 8-K TTWO e MRVL ×2 · exited (code 0)`,
     `Status · Map the auth flow · running`, `background job · Status 8-K … · exited (code 0)`;
     the frame contains NO `bg-` and NO `sa-` and no `BashOutput`, and no read
     output line (`TTWO: exit 0`) collapsed;
   - Ctrl+O ⇒ both reads' outputs in order, `[exited (code 0)]` with no id;
   - two reads separated by assistant text ⇒ two rows;
   - live: an `onJobs` row with `description` for a job whose launch row is NOT
     in the transcript ⇒ the read row is labelled from the ledger; two such
     jobs with the same description ⇒ each with its `HH:MM` (expected value via
     `wakeTimeText`, so TZ-independent);
   - row identity: two consecutive frames with no change return the same
     projected object (spy on `itemRows` cache via `renderLines` exports, or
     assert `projectJobItems` identity in a unit test of `job-items.ts`).
   Mutation: drop the projection call in `App.tsx` ⇒ every assertion above red.
4. Existing pins updated to the new texts (exit notice, moved row, read
   subtitles); `apps/mobile/test/transcript-parity.test.ts` must stay green
   UNCHANGED (the fold is untouched, D2) — if it needs an edit, STOP: the
   projection leaked into the fold.

Gate: `bun run check` (typecheck, lint, test) green vs the baseline (AGENTS §6).

### Plan corrections found in execution

*— claude-sonnet-5-5, 2026-11-29*

1. **D6/D7: a live status answer does not start with the facts line.** It opens
   with `N background sub-agents (of M allowed)` (`agent-status.ts:113-116`), so
   the child's line is found at ANY line start (state and head strip). The
   contract test caught it; the Context's repro transcript omits that header.
2. **D7 `failed`:** `formatEndedAgent` always writes `ended (<reason>)`
   (`agent-status.ts:158`); `failed` is only in the `recently ended:` listing.
   Core maps `ended (error)` → `failed`, as the exit notice does.
3. **Precondition "each exit's `BackgroundJob.description`" is FALSE in the
   shipped TUI.** `cli/src/local-runtime.ts:272-279` rebuilds the job from the
   notice, dropping `description`/`callId` and stamping `startedAt: Date.now()`.
   `cli` is outside the approved files, so it is unchanged. Instead
   (`job-items.ts` `foldExit`) the notice is labelled from the ledger entry (the
   `onJobs` description survives an exit without one) and an exit's `startedAt`
   is never folded.
4. **D6 vs Tests:** Tests want `[exited (code 0)]` expanded, so the head strip
   also applies D7's wording; it is not only the id removal. An ended child's
   leading `<id> ` is stripped too.
5. **The Context's "after" frame** shows `Status · Map the auth flow` for a
   transcript with no `agent_task` and no ledger. D3 gives a bare `Status` there;
   the label needs the launch row or the live `onSubagents` row.

## Execution

*— claude-sonnet-5-5, 2026-11-29*

**Load-bearing check:** holds. `layoutTranscript` walks only its argument; the
hit-test uses `LaidItem.id`; selection reads `snapshot.laid`; `artifactOf` looks
up by id; the indexed `items[..]` uses are in the fold/resume, not on laid rows.

**Repro** (before, branch = plan commit): same frame as the Context's. The same
script after (it still passes the command as the exit label, and has no source
for `sa-1`'s intent, so its filter drops the bare `● Status` row):

```
● Status 8-K TTWO e MRVL
⎿ $ ./edgar.sh 8-K TTWO --since 2026-09-01
● Read output · Status 8-K TTWO e MRVL ×2 · exited (code 0)
◇ background job · ./edgar.sh 8-K TTWO --since 2026-09-01 · exited (code 0)
```

**As built, in order:** `displayLine` exported (`shell-intent.ts`) →
`core/src/job-reads.ts` (+ index export) → `state.ts` (`ToolItem.job`, exit
notice takes a label), `subagent-view.ts` (moved row), new `tui/src/job-items.ts`
(projection + the ledger rules, kept out of `App.tsx`), `render-lines.ts`
(`jobReadLines`, control subtitle/collapsed body), `App.tsx` (ledger +
projection). Warm paths keep `st.items` (the plan's accepted miss). No
protocol/daemon/client/cli/mobile file; no schema change.

**Drift** (besides the corrections above): `stripReadHead` takes the verb, so a
job's own output is never searched; `JobReadBody` carries its source index (the
adapter's identity check; no `JSON` of the bodies per frame). The fold-path
`background_exit` event has no `description` (`agent.ts:564-572`), so a notice
it creates first is labelled by the command (the live feed normally wins).

**Red/green:** the 20 core tests then written failed on assertions against a stub.
The TUI red is mutation M3 (projection removed). Old text pins updated in
`state.test.ts`, `subagent-view.test.ts`, `render-lines.test.ts`,
`auto-wake.test.tsx`.

**Mutations** (each reverted):

| # | mutation | red |
|---|---|---|
| M1 | fold key ignores the target id | 3: `A, B, A are three rows`; `'all' is its own target`; `duplicate intents` |
| M2 | `builtins.ts` launch literal → `started a background job` | contract `a background shell launch` |
| M3 | App draws `st.items` (no projection) | 5 App tests (repro, Ctrl+O, two rows, live duplicates, kill row) |
| M4 | `foldExit` labels from the exit alone | `an exit with no description takes the report's intent` |
| M5 | adapter drops its identity cache hit | `an unchanged row stays the same object` |

**Checks:** the 8 covering files 274 pass / 0 fail. Also run once: shell-row,
shell-panel, tools-panel, connect-functest, app, key-precedence, sub-agent panel,
resume, tool-hit, idle-warm and two CLI App tests (their only failures were the 2
old `auto-wake` pins, fixed). `transcript-parity` is green UNCHANGED (10/10); this
worktree has no `apps/mobile/node_modules`, so it ran with a temporary
`@tentacle` → `packages` link, since removed. `biome check packages/core
packages/tools packages/tui` clean. A `tsc` scoped to the touched files reports
nothing in them (two errors in untouched files come from the narrowed include).
Full `bun run check`: not run by the executor (the orchestrator's script).

**Left over (for the orchestrator, with s2b/D11):**
- A background `agent_task` LAUNCH row still prints `started in background as
  sa-N: …` (or `moved to background as sa-N: …` where no sub-agent tree is
  drawn, e.g. resume). D8 does not list it.
- Expanded only: a kill/message result, an ended/not-found status answer's prose
  and a `recently ended:` line still name ids. A collapsed control row also hides
  a hook line or a denial reply until expanded.
- `cli/local-runtime.ts` should pass `description`/`callId` through (correction
  3). Until then, an exit of a job never seen in a live report is labelled by its
  command.
- Not verified in a real terminal against a live daemon.

## Review

*— claude-opus-5-5, 2026-11-29* (fresh context; same model as the planner, different from the executor)

**Verdict: APPROVE-WITH-NITS** — no HIGH/MEDIUM finding.

- **Gate (touched files):** 9 files (core job-reads + shell-intent, tools contract,
  tui job-rows/render-lines/state/subagent-view/auto-wake, mobile
  transcript-parity UNCHANGED) → 284 pass / 0 fail. `bun run lint` clean (2876
  files), `bun run typecheck` clean. The full parallel suite was not re-run here.
- **Mutations (each reverted; `git status` clean afterwards):** App uses `st.items`
  instead of the projection → 5 App-frame tests red; fold key without the id →
  A,B,A + agent-fold red; adapter returns a fresh object → the identity test red;
  the agent-launch regex without `moved to` → core test red.
- **§7 attacks:** *logic in pure modules* holds (rules in `core/job-reads.ts`,
  the TUI keeps an identity adapter + rendering). *Pod not trusted* holds: every
  label/state goes through `displayLine` (32-cap states), and labels are used
  only for display. *Persistence/protocol*: `ToolItem.job` is set only by the
  render-time projection; the fold and parity test are untouched, no wire change.
  *Hit-test/expansion* key by call id (the drawn row keeps the last read's id).
- **Attacks that found nothing:** `sa-1` vs `sa-10` prefix collisions in the
  facts-line match; a session switch (the ledger resets on `sessionRef` owner);
  the `background_exit` event path labelling with the command (it loses the dedupe
  race to the immediate `jobs.onExit`, which consults the ledger).
- **Nits:** (1) `tools/test/job-reads-contract.test.ts` does not feed the REAL
  `moved to background as` text (`task.ts:221-223`) to the parser. Only a core
  literal pins it, so a format change there would not fail a test. (2) The expanded
  bodies all take the LAST read's ok/error status (`render-lines.ts:1078`).
  (3) The warm paths still warm `st.items` (accepted in the plan).
- **Executor:** followed the plan and recorded 5 honest plan corrections (the
  `local-runtime` dropping `description` was real and is out of scope).
