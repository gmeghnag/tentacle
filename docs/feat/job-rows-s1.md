# feat/job-rows-s1 — a background job's launch metadata on the wire

> **Status:** implementation (APPROVED)
> **Branch:** `feat/job-rows-s1`
> **Size:** M · **Blast:** cross-module · **Suited:** DeepSeek executes; standard Review (Sonnet), fresh context preferred
> **Changelog:** none — metadata only, nothing the user sees changes in this slice (slices 2–4 add the fragment)

## Context

*— claude-opus-5-5, 2026-11-29*

Slice 1 of `feat/job-rows-and-notices` (TODO.md). The owner's decisions for the
timeline rows (mockup `.tentacle/mockups/bg-job-rows/snapshot.html`, choice
**B4**): a `shell_output` read is a compact row «Read output · <intent>», a
sub-agent read «Status · <intent>», consecutive reads aggregate, and the ids
`bg-N` / `sa-N` are **never shown** — the label is the job's intent, falling
back to the abbreviated command. The «↑ … exited (code 0)» end row points back
to the job's launch row. So slices 2–4 (TUI rows, phone rows, notices) need,
for every background job, **structured on the wire**:

- its **intent** — the `description` the model gave the launching call;
- its **launching `callId`** — to join a read row / the end row to the launch row.

Today:

- A **sub-agent** already has both on its row: `SubagentRowSchema.callId` /
  `.description` (`packages/protocol/src/session.ts:731,733`). Its exit frame
  does not carry the callId: `background_exit` is built from `jobId`,
  `command: wireLine(exit.description, 512)`, … (`packages/daemon/src/hosted-session.ts:1536-1543`),
  and the schema has no such field (`packages/protocol/src/updates.ts:109-117`).
- A **shell job** has neither. The `shell` tool receives `description`
  (`packages/tools/src/builtins.ts:579-584`) and its ctx has the call id
  (`ToolContext.toolCallId`, `packages/core/src/tool.ts:205`), but it calls
  `ctx.jobs.start(input.command, options)` (`builtins.ts:613`); the registry
  keeps only id/command/pid (`packages/exec/src/background.ts:130-145`); the row
  is `{id, command, startedAt, status}` (`packages/daemon/src/jobs-view.ts:24-33`,
  `packages/protocol/src/session.ts:1348-1361`); the exit frame likewise
  (`hosted-session.ts:1494-1500`). Once a job exits its row leaves the list
  (`jobs-view.ts:26`), so the exit frame is the only carrier left for the end row.

No UI change here. The ids stay on the wire and in every tool text: the model
addresses jobs by `bg-N` / `sa-N`.

**Repro** (2026-11-29, main `fd2487c0`, `.tentacle/tmp/job-rows-s1/repro.ts`):

```ts
// feat/job-rows-s1 repro: a background shell job's launch description and
// callId never reach the wire (row, exit), and the schema strips them.
import { jobRows } from "../../worktrees/job-rows-s1/packages/daemon/src/jobs-view.ts";
import { BackgroundExitSchema, JobRowSchema } from "../../worktrees/job-rows-s1/packages/protocol/src/index.ts";
import { shellTool } from "../../worktrees/job-rows-s1/packages/tools/src/builtins.ts";

const seen: unknown[][] = [];
const jobs = {
  start: (...args: unknown[]) => {
    seen.push(args);
    return { id: "bg-1", command: String(args[0]), startedAt: 1, status: "running", exitCode: null } as const;
  },
} as never;
await shellTool.execute(
  { command: "sleep 100", description: "Wait for the build", run_in_background: true },
  { sessionId: "s", signal: new AbortController().signal, env: {} as never, jobs, toolCallId: "call_7" },
);
console.log("start() args:", JSON.stringify(seen[0]));
console.log("jobRows:", JSON.stringify(jobRows([{ id: "bg-1", command: "sleep 100", startedAt: 1, status: "running", exitCode: null }])));
console.log(
  "JobRowSchema strips:",
  JSON.stringify(JobRowSchema.parse({ id: "bg-1", command: "c", startedAt: 1, status: "running", description: "d", callId: "call_7" })),
);
console.log(
  "BackgroundExitSchema strips:",
  JSON.stringify(
    BackgroundExitSchema.parse({ type: "background_exit", jobId: "bg-1", command: "c", status: "exited", exitCode: 0, description: "d", callId: "call_7" }),
  ),
);
```

```
start() args: ["sleep 100",{}]
jobRows: [{"id":"bg-1","command":"sleep 100","startedAt":1,"status":"running"}]
JobRowSchema strips: {"id":"bg-1","command":"c","startedAt":1,"status":"running"}
BackgroundExitSchema strips: {"type":"background_exit","jobId":"bg-1","command":"c","status":"exited","exitCode":0}
```

After this task: `start()` gets a third argument `{"description":"Wait for the
build","callId":"call_7"}`, and the other three lines carry both fields (the
`jobRows` line once its input job has them).

## Implementation

*— claude-opus-5-5, 2026-11-29*

**APPROVED** (owner delegated the details; decisions below; none weakens an
AGENTS §7 trust rule).

#### Orchestrator decisions

- **D1 — how the metadata reaches the registry: an optional third argument
  `meta?: JobMeta` on `JobController.start`** (recommended; picked). One seam,
  additive: every other implementation stays valid (`remoteJobsView.start`
  throws, `packages/cli/src/local-runtime.ts:260`; `hop-runtime` forwards
  `...args`, `packages/cli/src/hop-runtime.ts:156`). Rejected: wrapping
  `ctx.jobs` per call (a second registry view to keep in sync).
- **D2 — names and optionality: `description?` and `callId?` on `JobRow`**,
  the same names `SubagentRow` already uses (`session.ts:731,733`). Optional,
  absent when unknown (the model may omit `description`, `builtins.ts:581`;
  `toolCallId` is absent outside the agent loop, `tool.ts:201-205`). Never an
  empty-string placeholder.
- **D3 — `background_exit` also carries `description?` + `callId?`**, for
  shell jobs AND sub-agents: after the exit the job's row is gone, and the end
  row must still join to its launch. A sub-agent's `command` keeps carrying its
  description as today (no meaning change); `description` is the explicit copy.
- **D4 — no `protocol.d/` note.** Both carriers are `display` updates
  (`updates.ts:585` `background_exit`, `:616` `jobs`), and the snapshot's
  `jobs` is the same `JobRowSchema` (`session.ts:1617`); strip schemas drop an
  unknown field on an older peer (AGENTS §7 forward-compat: fields are free).
  Nothing changes meaning.
- **D5 — the agent loop's own `background_exit` `AgentEvent`
  (`packages/agent/src/agent.ts:3283,3363`) is NOT extended**: it never reaches
  the wire (`packages/daemon/src/mapping.ts:406` maps it to `null`); only
  `HostedSession`'s direct emits do. Smallest diff.
- **D6 — the model sees nothing new**: the `shell` result text, `shell_output`
  text and the `[background]` note are unchanged (0 tokens).
- **D7 — trust**: `description` and `callId` from a pod are pod-supplied labels
  (§7 "a pod is not trusted"). They are display-only and a UI join key, never an
  input to any permission, allowlist or laptop effect; both are cut daemon-side
  (`wireLine`) and sanitised again client-side, exactly like `command`
  (`packages/client/src/jobs.ts:51-58`, `mapping.ts:142-153`). This keeps, not
  weakens, the rule.

### Load-bearing assumption

**The launching call's id is in the `shell` tool's ctx when it starts a
background job, and that id is the one the parent transcript shows for the
launch.** Proven: every executed call gets a fresh ctx with
`toolCallId: call.id` (`packages/agent/src/agent.ts:2617-2621` concurrent batch,
`:2753-2757` the serial path), passed to `executeCall` → `tools.execute(…, ctx)`
(`agent.ts:2637`, `:3543`); the same `call.id` is the `tool_start` id the
clients render (`agent.ts:2613`). A sub-agent cannot start a shell job: its
`Agent` is built without `jobs` (`packages/agent/src/subagent.ts:609-621`), so
a `callId` on a job row always names a parent-transcript call.

### Preconditions

- `JobController.start(command, options?)` is the one start seam
  (`packages/core/src/jobs.ts:57`); the only caller is the `shell` tool
  (`builtins.ts:613`; `rg "jobs\.start"` has no other hit).
- `BackgroundJob` is the shape every listener and `list()` hand out
  (`jobs.ts:18-28`); exec builds it in ONE place, `Job.snapshot()`
  (`packages/exec/src/background.ts:136-145`), which `start`, `read`, `list`,
  `tail` and the exit path all use (`background.ts:179,198,216,230,284`).
- The wire row is ONE projection, `jobRows` (`jobs-view.ts:24-33`), used for
  the `jobs` update (`hosted-session.ts:2384-2390`) and, through `lastJobs`, the
  snapshot cut (`hosted-session.ts:2678,2727,5502`). So one change covers
  snapshot + updates.
- Both hosts consume the SAME client code: the TUI through `RemoteClient`
  (`remote-client.ts:4430` snapshot, `:4639` update → `boundJobs`), the phone
  through `RemoteSession.onJobs` over that same `RemoteClient`
  (`packages/client/src/remote-session.ts:1264-1268`;
  `apps/mobile/src/session-screen-controller.ts:1317`). So `boundRow` is the
  one client gate (`packages/client/src/jobs.ts:51-58`).
- Exits reach clients only via `RemoteClient`'s `BackgroundExitNotice`
  (`remote-client.ts:405-412`, built `:4593-4608`); `RemoteSession` leaves
  `background_exit` to it (`remote-session.ts:2786`).
- `AgentJobExit` already carries `callId` and `description`
  (`packages/core/src/agent-jobs.ts:24-28,128-130,141`).
- Jobs are not persisted (no `session/log` entry for a shell job), and
  `cli/src/log-events.ts:435` is the `--json` event stream, not the store: no
  on-disk format changes (§7 persistence untouched).

### Design

1. **core** (`jobs.ts`): `export interface JobMeta { readonly description?: string; readonly callId?: string }`;
   `start(command, options?, meta?: JobMeta)`; `BackgroundJob` gains
   `readonly description?: string; readonly callId?: string` (doc: set from the
   launch; never on a sub-agent exit event built by core).
2. **tools** (`builtins.ts:613`): pass
   `{ ...(input.description ? { description: input.description } : {}), ...(ctx.toolCallId ? { callId: ctx.toolCallId } : {}) }`.
   Raw: cutting is the daemon's job (it is the wire).
3. **exec** (`background.ts`): `Job` stores `meta`; `snapshot()` spreads
   `description` / `callId` only when present. Nothing else.
4. **protocol**: `JobRowSchema` += `description: z.string().optional()`,
   `callId: z.string().optional()` (unbounded, like `command`: "the client
   cuts", `session.ts:1342-1343`); `BackgroundExitSchema` += the same two.
   Regenerate `packages/protocol/schema/protocol.json` with
   `bun run schema:export` (`package.json:20`) so the branch gate's drift test
   (`packages/protocol/test/json-schema.test.ts:39`) passes; the merge's
   `protocol:bump` regenerates it again anyway.
5. **daemon**: `jobs-view.ts` — `JOB_DESCRIPTION_MAX = 200`,
   `JOB_CALL_ID_MAX = 128`; `jobRows` adds `description: wireLine(…, 200)` and
   `callId: wireLine(…, 128)` only when present AND non-empty after `wireLine`;
   `sameJobs` compares both too. `hosted-session.ts` shell exit (`:1494`): add
   the same two (via one exported helper `jobMetaWire(job)` in `jobs-view.ts`,
   so row and exit cannot drift); sub-agent exit (`:1536`): add
   `callId: wireLine(exit.callId, 128)` and `description: wireLine(exit.description, 512)`
   (same cap as its `command`), each only when non-empty.
6. **client**: `jobs.ts` `boundRow` keeps them —
   `description: sanitizeJobText(row.description, JOB_COMMAND_MAX).trim()`,
   `callId: progressText(row.callId).trim()` capped at 128 — only when present
   and non-empty after sanitising. `remote-client.ts`: `BackgroundExitNotice`
   += `description?`, `callId?`; at `:4603` gate them with the same `gateLabel`
   rule (export a `gateExitMeta(description?, callId?)` beside `gateExitText`
   in `mapping.ts:142`, so the two doors agree — the Review 5 rule quoted at
   `remote-client.ts:4597-4601`).

### Files

In dependency order (lines against main `fd2487c0`; `feat/shell-wait-and-usage`
lands first and touches `tools/src/background.ts` + `exec/src/background.ts`,
so expect small shifts — this diff only ADDS):

1. `packages/core/src/jobs.ts`
2. `packages/protocol/src/session.ts` (`JobRowSchema`), `packages/protocol/src/updates.ts` (`BackgroundExitSchema`), `packages/protocol/schema/protocol.json` (generated)
3. `packages/exec/src/background.ts`
4. `packages/tools/src/builtins.ts`
5. `packages/daemon/src/jobs-view.ts`, `packages/daemon/src/hosted-session.ts`
6. `packages/client/src/jobs.ts`, `packages/client/src/mapping.ts`, `packages/client/src/remote-client.ts`

No `tui`, no `apps/mobile` file (no UI; the phone's types come from
`@tentacle/protocol`).

### Failure modes

- **No description / outside the loop**: field absent end to end (never `""`);
  slices 2–4 fall back to the command (owner decision 4).
- **Hostile/huge pod text** (`description` with ESC, newlines, 1 MB): one line
  and ≤ 200 daemon-side, sanitised + capped again client-side; a pod that skips
  the daemon cut is still bounded by the client gate.
- **Forged `callId`** from a pod: it can only mis-join a display row (or match
  nothing → fallback). It authorises nothing (D7).
- **Version skew**: new daemon → older client: strip schemas drop the fields
  (display updates, nothing waits). Older daemon (or an older pod image) → new
  client: fields absent → fallback. No bump needed (D4).
- **Exit before any `jobs` frame / lost frame**: the exit itself carries the
  metadata (D3), and the snapshot's first page carries the running rows, so a
  reconnecting client converges.
- **`/clear` keeps jobs** (`docs/feat/clear-keeps-jobs.md`): the row keeps its
  `callId`, which now names a cleared transcript row → no join → fallback. Accepted.
- **Duplicate intents** (two jobs, same description): metadata is per job id;
  disambiguation by start time is slice 2's.
- **Sub-agent exit**: `callId` from `AgentJobExit` — present by type
  (`agent-jobs.ts:25`); an empty one is omitted, not sent.

### Tests

Each RED on main (assertion failure on the property, not an import error),
GREEN after; non-vacuity by mutation noted.

1. `packages/tools/test/builtins.test.ts` — `shell{run_in_background, description}`
   with a fake `jobs` and `toolCallId: "call_7"` passes
   `{ description, callId: "call_7" }` as `start`'s third argument; without
   both → the third argument has no keys. (Mutation: drop the arg → red.)
2. `packages/exec/test/background.test.ts` — `start(cmd, {}, meta)`: `meta`
   is on the returned job, `list()`, `read().job`, the `onStart` and the
   `onExit` job; `start(cmd)` → neither key present.
3. `packages/daemon/test/jobs-feed.test.ts` — through the real `HostedSession`
   + `BackgroundJobs` as that file already does: the `jobs` frame, the
   snapshot's first-page `jobs`, and the shell `background_exit` frame carry
   `description` (a `"a\nb\u001b[31m"` + 300-char input → one line, ≤ 200) and
   `callId`; a job started without meta → keys absent in all three.
   `packages/daemon/test/subagent-background.test.ts` — a background child's
   `background_exit` carries its `callId` and `description`.
4. Protocol: `JobRowSchema` / `BackgroundExitSchema` parse keeps both fields and
   accepts frames without them (add to the existing test that covers these
   schemas, or `packages/protocol/test/job-rows.test.ts`); the json-schema drift
   test stays green after `schema:export`.
5. `packages/client/test/jobs.test.ts` — `boundJobs` keeps, sanitises and caps
   `description` / `callId`; absent stays absent; a field that sanitises to
   empty is dropped. `packages/client/test/exit-notice-gate.test.ts` — the
   `BackgroundExitNotice` carries the gated `description` / `callId`
   (control chars stripped), absent when the frame has none.
6. Phone path: one assertion that `RemoteSession.onJobs` rows carry the fields
   (in the client test that already drives `onJobs`), proving the phone host.

Gate: `bun run check` green vs the clean lint baseline (AGENTS §4/§6).

## Execution

*— claude-opus-5-5, 2026-11-29* (resumed a DeepSeek run stopped by the
watchdog; its production edits for steps 1, 3–6 and the tools test were in the
tree and were kept after review against the Design)

**Load-bearing check** re-verified: the Context repro (run by the planner on
main `fd2487c0`, output above) shows `start()` got no meta; on the partial tree
it still printed `start() args: ["sleep 100",{}]` because `builtins.ts` built
`meta` but did not pass it. After the fix:

```
start() args: ["sleep 100",{},{"description":"Wait for the build","callId":"call_7"}]
jobRows: [{"id":"bg-1","command":"sleep 100","startedAt":1,"status":"running"}]   (input job has no meta — expected)
JobRowSchema strips: {…,"status":"running","description":"d","callId":"call_7"}
BackgroundExitSchema strips: {…,"exitCode":0,"description":"d","callId":"call_7"}
```

As built, in plan order:

1. core `jobs.ts`: `JobMeta`, `BackgroundJob.description?/callId?`, `start(…, meta?)`.
2. protocol: both fields on `JobRowSchema` and `BackgroundExitSchema`;
   `protocol.json` regenerated (drift test green). No `protocol.d/` note (D4).
3. exec `background.ts`: `Job` keeps `meta`; `snapshot()` spreads each only when non-empty.
4. tools `builtins.ts`: `ctx.jobs.start(input.command, options, meta)` (the one
   missing line — RED shown first: 2 fails in `builtins.test.ts`, `[undefined]`).
5. daemon `jobs-view.ts`: `JOB_DESCRIPTION_MAX=200`, `JOB_CALL_ID_MAX=128`,
   `jobMetaWire()` used by `jobRows` AND the shell exit in `hosted-session.ts`;
   `sameJobs` compares both; sub-agent exit adds `description`/`callId` when non-empty.
6. client: `boundRow` keeps both (dropped when empty after sanitising);
   `gateExitMeta()` in `mapping.ts`; `BackgroundExitNotice` += both, gated at the
   `RemoteClient` door.

**Drift from Implementation (minor):**
- Client `callId` is sanitised with `sanitizeJobText(…, 128)` rather than
  `progressText(…)` + a 128 cap — same effect (one line, control chars gone,
  bounded), one helper for both labels.
- `gateExitMeta` caps `description` at `PROGRESS_TEXT_MAX` (the cap `gateLabel`
  already uses for the exit's `command`), not `JOB_COMMAND_MAX`; both are ≤ 200.
- The second door (`updateToEvent` → core `AgentEvent`) is not extended (D5).
- Changelog: none, per this doc's header (metadata only; AGENTS §10 "internal
  work adds no fragment"), although the executor prompt asked for one — slices 2–4 add it.

**Tests added** (Tests 1–6): `tools/test/builtins.test.ts` (2), `exec/test/background.test.ts` (2),
`protocol/test/job-rows.test.ts` (new, 5), `daemon/test/jobs-feed.test.ts` (4: row +
snapshot + exit with a hostile 300-char multi-line ESC description; no-meta → absent
in all three; cut-to-empty → absent; `sameJobs`), `daemon/test/subagent-background.test.ts`
(T19 asserts `description:"map repo", callId:"c1"`), `client/test/jobs.test.ts`
(`boundJobs` unit + `RemoteSession.onJobs` = phone path), `client/test/exit-notice-gate.test.ts`
(gated, absent, empty-dropped).

**Mutation check** (all sites broken at once, then each test file run):
drop the `meta` arg (tools) · `new Job(…)` without meta (exec) · remove the two
fields from `BackgroundExitSchema` and `callId` from `JobRowSchema` · drop
`...jobMetaWire` from `jobRows` and the `description` compare in `sameJobs` ·
drop the sub-agent `callId` · drop the spreads in `boundRow` · drop
`gateExitMeta` at the exit door → **12 fail / 87 pass**, every new test red
(incl. T19 and the phone-path test). Separately, dropping only the shell exit's
`...jobMetaWire(job)` in `hosted-session.ts` → the jobs-feed row/snapshot/exit
test red (1 fail). All reverted; prod diff identical to before.

**Gate (narrow):** the 8 touched/covering test files → 121 pass, 0 fail;
`biome check` on the 18 changed files clean. Full `bun run check` left to the
orchestrator's gate (per the run's budget rule).

## Review

*— claude-opus-5-5, 2026-11-29*

**Verdict: APPROVE.** No HIGH/MEDIUM findings. Scope: `git diff main...HEAD` only.

- **Gate (what I ran):** the 8 touched test files (client jobs + exit-notice-gate, daemon
  jobs-feed + subagent-background, exec background, protocol job-rows + json-schema,
  tools builtins) → 121 pass / 0 fail; `bun run lint` clean (2853 files); `bun run
  typecheck` clean (all 4 projects). I did not run the full `bun run check`: that is left
  to the merge gate.
- **Mutations (all red, then reverted; `git status` clean afterwards):** drop
  `jobMetaWire` on the shell exit → jobs-feed 1 fail; drop `meta` in `shell` start →
  builtins 2 fail; drop `gateExitMeta` in `RemoteClient` → exit-notice-gate 1 fail; drop the
  sub-agent exit `callId` → subagent-background 1 fail; drop `meta` in `new Job` → exec
  background 1 fail.
- **Attacks tried:** (1) other `JobController` implementations that drop `meta`: the only
  production one is `BackgroundJobs`, and `hop-runtime.ts:156` forwards `...args`, so
  nothing is dropped. (2) Protocol bump (D4): `background_exit` and `jobs` are `display`
  (`updates.ts:593,624`), and the new fields are optional on strip schemas, so no note is
  needed. (3) §7 "a pod is not trusted": both labels are cut daemon-side (`jobMetaWire`)
  AND gated client-side (`boundRow`, `gateExitMeta`), and they feed no permission or
  allowlist. (4) A label that is empty, or empty after sanitising, is absent in all
  three carriers (row, snapshot, exit), and tests pin it. (5) `sameJobs` compares both
  new fields, so a changed label is not deduplicated away. (6) The phone path:
  `RemoteSession.onJobs` is asserted. All six held.
- **Executor:** followed the plan without drift. Its tests pin the exact properties in
  the plan.
- **Model note:** the reviewer (Opus) is a different model family from the executor
  (DeepSeek), and ran in a fresh context.
