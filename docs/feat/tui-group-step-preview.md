# feat/tui-group-step-preview — a running group shows its last step; a lone call groups; failures and asks stay open

> **Status:** implementation (APPROVED — orchestrator, delegated by the owner 2026-12-05)
> **Branch:** `feat/tui-group-step-preview`
> **Size:** M · **Blast:** cross-module · **Suited:** Sonnet executes; standard Review (fresh context preferred: test fallout is wide)
> **Changelog:** `changelog.d/tui-group-step-preview.changed.md`

## Context

*— claude-opus-5-5, 2026-12-05*

The owner picked mockups B + C1 plus two exceptions on 2026-12-05 («B+C1 + le due eccezioni»). The mockups are in `.tentacle/mockups/tui-group-step-preview/`: `index.html` = B, `single.html` = C1, and their rows come from the real renderer.

- **(B) The running step's body.** While a tool group is RUNNING (open) and COLLAPSED, its most recent finished step shows its body exactly as a lone call would. For an `fs_read` that means the 6-line preview + `… +N more lines · ctrl+o to expand`, under the range header from feat/tui-read-range. When the next step starts, the row goes back to header-only. A running shell step keeps today's `⎿ $ cmd` row.
- **(C1) A lone call groups.** A run of ONE tool between model texts forms a group like any other run. Once the run closes, it collapses to `❯ Ran 1 tool`, or `❯ Ran 1 command` for a shell, using the same summary rule. A click, ctrl+o or expandAll reopens it as today.
- **Exceptions: never folded.**
  - A call waiting on a permission ask.
  - A FAILED call: its row and error body stay visible outside the group summary.

**Today's behaviour.** Repro on 2026-12-05 at branch base `2c4cdba5`, 80 columns, ANSI stripped. The pipeline is the real one, the same as `App.tsx`: `applyEvent` → `projectJobItems` → `projectToolGroups` → `transcriptRows`. Script: `.tentacle/tmp/tui-group-step-preview/repro.ts` (pattern: `.tentacle/tmp/read-row/gen.ts`).

```ts
const W = "<worktree>/packages/tui/src";
const { emptyLedger, projectJobItems } = await import(`${W}/job-items.ts`);
const { transcriptRows } = await import(`${W}/render-lines.ts`);
const { applyEvent } = await import(`${W}/state.ts`);
const { projectToolGroups } = await import(`${W}/tool-group-items.ts`);
// events → st via applyEvent (tool_start / tool_result{content,isError?} / text);
// shown = projectToolGroups(projectJobItems(st.items, emptyLedger({}).ledger),
//   { running, expandedIds: [], expandAll: false, now: 0, stepSince: new Map() });
// print transcriptRows(shown, { width: 80 }) without SGR. Read body = 12 numbered lines.
```

```
==== B: run of 2, last Read settled, turn running (open)
kinds=group
|● Read src/a.ts 0.0s                        ← B wants the 6-line preview here
==== B: run of 2, next step running
kinds=group
|● Read src/b.ts
==== C1: lone Read then text (closed)
kinds=tool,assistant
|● Read src/a.ts 0.0s
|⎿      1    line 1
|  …(6 rows)… +6 more lines · ctrl+o to expand  ← C1 wants `❯ Ran 1 tool`
|● Done.
==== C1: lone shell then text (closed)
|● Bash ls 0.0s                              ← C1 wants `❯ Ran 1 command`
==== C1: lone Read, turn ended (replay)
kinds=tool                                   ← same preview; C1 wants `❯ Ran 1 tool`
==== ERR: failed call inside a closed group
kinds=group,assistant
|❯ Ran 3 tools · 1 error                     ← the failed call and its error are HIDDEN (bug)
|● Done.
==== ERR: lone failed call (closed)
|● Read nope.ts 0.0s
|⎿ ENOENT: no such file                     ← must stay like this
==== lone running shell (turn running)
|● Run the tests
|⎿ $ bun test
==== group: running shell current
|● Run the tests
|⎿ $ bun test                               ← identical: a running shell keeps `$ cmd`
==== lone settled Read, turn running (open tail)
kinds=tool  (header + 6-line preview + hint)
```

**What the repro shows:**

- **A failed call is hidden today.** It disappears inside a closed group of 2 or more calls, and only the word `1 error` in the summary says so. This task fixes that too.
- **The permission exception is not met today.** A call waiting on an ask is NOT drawn alone in the TUI, despite the original D3. `App.tsx:1203-1206` deliberately stopped feeding `askedCallId` (docs/feat/mobile-tool-group-live.md D6), because the id was always null over RPC then. That is no longer true: `remote-client.ts:5722` now passes `toolCallId`, and `permission-ui.ts:782`/`:811` keep it as `pendingCallId`. So the asked call is today the folded "current step" of an open group. This task fixes that too.

## Implementation

*— claude-opus-5-5, 2026-12-05* — **APPROVED** (orchestrator, owner-delegated; no AGENTS §7 trust rule weakened, see Preconditions)

### Load-bearing assumption

`projectToolGroups` is the ONLY place that decides what the transcript folds. The group row is re-laid whenever its shown step settles.

- **Every tool row goes through the projection.** `App.tsx:1203` (shown view) and `:1255` (idle warm) both call `projectToolGroups`, the only callers outside tests. Its result is what `layoutTranscript`/`transcriptRows` lay out (`render-lines.ts:1912-1947`).
- **The row cache is keyed on the item OBJECT** (`render-lines.ts:1820`).
  - A group object is reused only while `sameGroup` holds, which compares `current` by identity (`tool-group-items.ts:69-80`).
  - Settling a call creates a NEW `ToolItem`. Proven: `.tentacle/tmp/tui-group-step-preview/ident.ts` prints `new object on settle: true running -> ok`.
  - So running→settled (B shows the body) and the next `tool_start` (back to the header) each produce a new group object and a fresh layout. No stale cached row.

### Preconditions

- **The rule is core's, the minimum run is a parameter.** `toolRunGroups(rows, running, { minRun })` (`core/src/tool-run-groups.ts:53-77`) has a default of 2 (`:42-43`). The phone already passes `minRun: 1` (`apps/mobile/src/tool-steps.ts:306`). C1 is therefore one argument on the TUI side, with no change to core.
- **A `solo` input never joins a run.** It flushes the run before it (`tool-run-groups.ts:69-72`), so a solo call is drawn as its own item: it is not in any group's `members` (`tool-group-items.ts:132-149`). This is the single seam for both exceptions.
- **What `current` points at.** It is the last live member, else the last member, which is the most recent finished step (`tool-run-groups.ts:84-95`). An open + collapsed group draws `current` cut to its toggle rows (`render-lines.ts:1036-1041`). That cut is exactly what hides the Read preview.
- **Status values.**
  - TUI: `"queued" | "running" | "ok" | "error"` (`state.ts:43`); a denial is `"error"`.
  - Replay maps a denial-with-reply or `isError` to `"error"` (`resume.ts:158`).
  - Phone: also has `"denied"` (`tool-steps.ts:155`).
  - Shell exit ≠ 0 ⇒ `isError` ⇒ `"error"` (`tools/src/builtins.ts:682`).
- **Trust (§7, «a pod is not trusted»).** The call id, names and statuses are model-/pod-supplied and display-only (`tool-run-groups.ts:7-8`). Feeding `pendingCallId` back as `askedCallId` only picks which row is drawn alone. It never feeds a permission, an allowlist or a laptop effect, and the ask dialog is unchanged. No trust rule is weakened. No protocol, persistence or log change.

### Design

**Orchestrator decisions** (owner-delegated; recommended option taken):

1. **C1 = `minRun: 1` in the TUI adapter.** In `projectToolGroups` (`tool-group-items.ts:125-128`), pass `{ minRun: 1 }` to `toolRunGroups`: the same line the phone has.
   - Core's default and `minRun` option are left untouched. Debt: both callers now pass 1, so the default is dead code. Left for a later core tidy-up, to avoid a core-wide test churn here.
   - Update the `ToolGroupItem` doc comment (`:21`, "≥ 2" → "≥ 1").
2. **B = do not cut a SETTLED current step.** In `groupLines` (`render-lines.ts:1036-1041`):
   - When `group.current.status` is `"running"` or `"queued"`, keep today's `slice(0, toggleRowsOf(…))`.
   - Otherwise draw the FULL `toolLines(group.current, collapsedOpts(opts))`, which is exactly the lone-call collapsed shape (Read preview + hint + range header; a settled shell = its header, output only under ctrl+o).
   - The `doneNote` is attached to the first row as today; it is `""` anyway when nothing is live (`tool-group-items.ts:104`).
   - Put the decision in the pure projection: add `readonly showBody: boolean` to `ToolGroupItem`, computed in `build` (`open && current settled`) and compared in `sameGroup`. `groupLines` only reads it (AGENTS §7: logic in the pure module; render-lines maps it).
3. **Failed call = `solo`.** In `inputOf` (`tool-group-items.ts:52-62`), add `|| item.status === "error"`.
   - A failed call is never a member, so it is drawn alone with its error body. The run before it closes into its own group, and the run after it starts a new one: chronological, never duplicated, never folded.
   - Rejected alternative: pull failed members out after the summary. It duplicates the row when the failed step is the open group's `current` (B draws it), and puts the live row above an older failure.
   - Consequences:
     - A failing `rg`/`test` (exit ≠ 0) stays visible too. That is the owner's literal rule (error status).
     - The summary's `· N error` part can no longer appear in the TUI. `groupSummary` is unchanged.
4. **Permission-pending call = `solo` again.** Feed `askedCallId: permission.pendingCallId ?? undefined` at `App.tsx:1203` AND the warm projection at `:1255`, so the warm builds the same groups. Rewrite the comment at `:1205-1206`. This restores tool-group D3: once the ask is answered the call rejoins the run (one reflow, accepted in D3).
5. **Cache validity.** A group's rows now depend on `previewLines`/`collapseThreshold`. In `itemRows` (`render-lines.ts:1809-1824`), add `item.kind === "group"` to the `threshold`/`preview` validity check (not to the slot choice). This is latent today, since `App.tsx` sets neither option, but it would be a stale row the day one is set.
6. **Links.** The group row stays `NO_URLS` (`render-lines.ts:1835`): a URL inside a transient B preview is not clickable. Accepted debt; the same call reopened, or a closed run expanded, has links.

**Phone parity** (`apps/mobile/src/tool-steps.ts`):

- **C1:** already holds (`:304-306`, `minRun: 1`). No change.
- **Permission:** already holds; the asked call is `solo` (`:465`, mobile-tool-group-live D5). No change.
- **Failed:** add `|| row.status === "error" || row.status === "denied"` to `solo` in `groupInputOf` (`:461-466`). The phone's `"denied"` is the TUI's `"error"`.
- **B:** NO phone counterpart. A phone step has no inline body: its output is on tap. The open group's slot is defined as ONE row, the live call while it runs, else the footer «Thinking» (`:553-570`, mobile-tool-group-live D2, owner-approved). Say so in Execution; no change.

### Files

1. `packages/tui/src/tool-group-items.ts`: `inputOf` error ⇒ solo; `minRun: 1`; `showBody` on `ToolGroupItem` + `sameGroup`; doc comments.
2. `packages/tui/src/render-lines.ts`: `groupLines` honours `showBody`; `itemRows` cache validity for groups; `groupLines` doc comment.
3. `packages/tui/src/App.tsx`: `askedCallId` at `:1203` and `:1255`; comment.
4. `apps/mobile/src/tool-steps.ts`: `groupInputOf` failed ⇒ solo.
5. Tests (below) + fallout in existing TUI/phone tests and `tools/mockup-kit` calibration, if any fails.
6. `changelog.d/tui-group-step-preview.changed.md`, one bullet:
   `- **Tool groups.** A lone tool call now folds into «Ran 1 tool» once the model moves on; a running group shows the step that just finished (a Read's preview) until the next one starts; a failed call or one waiting for your permission is never folded (a failure inside a group used to be hidden).`

No protocol, daemon, client, cli or core change.

### Failure modes

- **Running → settled → next step.** Each transition is a new `current` object, so a new group and fresh rows (load-bearing proof above). Converges every frame.
- **Parallel calls.** `current` = the last live member (`tool-run-groups.ts:95`), so `showBody` is false while any member runs. No body flicker between parallel results.
- **The current step fails while open.** It becomes solo: the earlier members close into `❯ Ran N tools` (same `group:<first id>`, so expansion state is kept), the failed call is drawn alone, and the next call opens a new group. A failed FIRST call of a run leaves no group before it.
- **Ask pending → answered (allow or deny).** Solo while pending. Once answered it rejoins the run; a denial becomes `"error"` and stays solo. One reflow (D3). On disconnect with an ask pending, `pendingCallId` is cleared with `pending` (`permission-ui.ts:811`), so the call rejoins.
- **Turn ends with a lone call last** (no text after). `running` false ⇒ the run is closed ⇒ `❯ Ran 1 tool`. The same on resume/replay (`resume.ts` items, `running` false): the projection is history-blind, so a reopened session folds exactly like the live one did after the turn.
- **expandAll / ctrl+o.** A lone call shows `⌄ Ran 1 tool` + the call expanded: one extra header row compared with today. This is the C1 consequence the owner accepted ("reopen as today").
- **Empty / non-tool items.** `inputOf` is unchanged for gaps and transparent thinking.
- **Version skew.** None: projection only, nothing on the wire or on disk.

### Tests

Red first on current code; show each failing on its assertion. Then confirm non-vacuity by mutation: revert each source line and the matching test must fail.

`packages/tui/test/tool-group-items.test.ts` (pure projection):

1. A lone call followed by text projects to ONE `group` with `summary` `Ran 1 tool` (Read) / `Ran 1 command` (shell) / `Ran 1 tool` (an `fs_edit`), collapsed, the call hidden.
2. A lone call as the tail of a running turn is an OPEN group with `current` = the call. With `running: false` (replay) it is closed.
3. A failed call inside a run of 3: the result is group(c1) · tool(c2 error) · group(c3) when closed. A failed lone call: a `tool`, not a group. A failed first call: tool, then group.
4. `askedCallId` = the running c2 of an open run: group(c1) · tool(c2); after the ask clears, one open group again.
5. `showBody`: open + current settled ⇒ true; next call running ⇒ false; closed ⇒ false. Identity: an unchanged projection returns the same group object (existing pattern).
6. `expandAll: true`: the lone call projects as a group header followed by the call.

`packages/tui/test/render-lines.test.ts` (rows, SGR stripped):

7. B: an open, collapsed group whose current Read settled draws header + 6 preview rows + `… +N more lines · ctrl+o to expand`. The SAME rows as that Read drawn alone (assert equality with `transcriptRows([read])`, not a copy of the text). With the next call running: header only. A running shell current still draws `● …` + `⎿ $ cmd`.
8. Cache: the same group object laid out with two different `previewLines` gives different row counts.

`packages/tui/test/tool-group-app.test.tsx` (ink-testing-library frames, the existing pattern):

9. A turn of one Read then text: the frame shows `❯ Ran 1 tool` and no preview. A click on it shows `⌄ Ran 1 tool` + the preview.
10. A permission ask on the 2nd call of a run: the frame shows `❯ Ran 1 tool` above the asked call's own row while the dialog is up. Use the existing fake permission request path in that file / `app.test.tsx`.
11. A resumed session (history items, `running` false) with a lone Read and a failed Read in a run. The frame shows `❯ Ran 1 tool` and the failed call's error row.

`apps/mobile/test/tool-steps.test.ts`:

12. A failed (`error`) and a `denied` step inside a run are not group members and draw as their own step. The steps around them form separate groups.

**Fallout.** Existing TUI tests that draw a lone call followed by text, or end a turn on one, will now see `❯ Ran 1 tool`. Run `bun test packages/tui` once before editing to list them. Change each only when the new frame is the C1/B/exception consequence; give it a text-less expansion (click or `expandedIds`) where the test is about the call's own rows. Never weaken an assertion to pass. The same applies to phone tests and e2e flows that assert a failing step only after tapping its group: `rg -n 'error' apps/mobile/e2e/flows`. Mobile e2e cannot run in this chain: list any affected flow under Execution as unverified.

Gate: `bun run check` green (lint baseline clean).

## Execution

*— claude-sonnet-5-5, 2026-12-05*

**Load-bearing check re-run:** `ident.ts` → `new object on settle: true running -> ok`. Holds. Baseline before edits: `bun test packages/tui` 3594 pass / 0 fail.

**As built (dependency order):**

1. `packages/tui/src/tool-group-items.ts`: `inputOf` solo on `status === "error"`; `{ minRun: 1 }`; `showBody` on `ToolGroupItem` (`build`: `g.open && current` not running/queued) and in `sameGroup`; doc comments "≥ 1".
2. `packages/tui/src/render-lines.ts`: `groupLines` draws the full `toolLines(current)` when `showBody`, else the old `slice(0, toggleRowsOf)`; `itemRows` cache validity also checks threshold/preview for `group`.
3. `packages/tui/src/App.tsx`: `askedCallId: permission.pendingCallId ?? undefined` at the shown projection, and in the idle-warm projection (plus its `useMemo` dep).
4. `apps/mobile/src/tool-steps.ts`: `groupInputOf` solo on `error`/`denied`.
5. `changelog.d/tui-group-step-preview.changed.md`.

**Tests, red first.** New tests in `tool-group-items.test.ts` (1–6) were red on the assertion (6 fail, 12 pass). `group-step-preview.test.ts` (7, 8) was red too. App tests 9–11 are in `tool-group-app.test.tsx`; the old D6 test is inverted into test 10.

**Drift:**

- Tests 7–8 live in the new `packages/tui/test/group-step-preview.test.ts`, not `render-lines.test.ts`, which is 2.6k lines.
- Test 8 uses `layoutTranscript`, which goes through the row cache. `transcriptLines` does not, so the first version was vacuous (mutation M5 survived); fixed.
- **Fallout fixed** (each is the C1/B/exception consequence; no assertion weakened):
  - `tool-group-items.test.ts`: the old fixtures' failing call (`nine`'s `s2`, `running`'s `c3`) became `ok`, because `· N error` can no longer appear in the TUI. The "nothing groups" and "never members" tests now use `agent_task`/`chart` as the solo calls.
  - `returned.test.tsx`: `● Bash` became `❯ Ran 1 command`.
  - `job-rows.test.tsx`: `openGroups` now waits 60 ms after each click, and 2 tests call it.
  - `app-mouse-layer.test.tsx`: the click targets the group row.
  - `app.test.tsx`:
    - The blink tests press ctrl+o to see the folded call, and match `● Bash …` rows rather than `⌄ Bash` headers.
    - The 79-column test's `AFTER-TOOL` text row (it would fold the lone call) became the live `Working…` row.
    - The spilled-result test clicks the group open first.
    - The click-to-expand describe got an `unfold()` helper. The running-call test needs two clicks: the group, then the call.
- Phone `tool-steps.test.ts`: the failed-step summary tests are updated and test 12 is added, plus the `"· 1 error"` summary in the first group test removed. **UNVERIFIED:** `apps/mobile` tests cannot run in this worktree (`Cannot find module 'highlight.js/lib/core'`, mobile deps are not installed). Verify with `bun test apps/mobile/test/tool-steps.test.ts` on a checkout with mobile deps.
- Mobile e2e flow 53 and `mock-model.ts` comments updated to the new shape (`Ran 5 tools · 2 commands` + the failed step visible). **NOT RUN (UNVERIFIED).** Also possibly affected, not edited: flows 29 (`29-tool-rows`) and `_runrow-turn` (an error step previously inside a group). Run with `scripts/e2e-gate.sh <sim> --only 53-tool-group` (and 29).
- **B has no phone counterpart**, as planned: a phone step has no inline body, and the open group's slot is the live call, else the «Thinking» footer (mobile-tool-group-live D2).

**Observed, left as is:** a call still RUNNING when text arrives after it (synthetic in tests; parallel streams only) sits in a closed `Ran 1 command` group, because the run is closed by the text. Pre-existing core rule for runs ≥ 2.

**Mutations** (each reverted; source diff restored from backups):

- M1 error⇒solo off → red: test 3 + resumed-session test.
- M2 `minRun: 1` removed → 9 fail (tests 1, 2, 3, 4, 6, 9, 10, 11, "never members").
- M3 `showBody: false` → red: tests 5, 7, 8.
- M4 `askedCallId` not fed → red: test 10.
- M5 group dropped from the cache validity check → red: test 8.
- Phone solo mutation: not runnable (deps).

**Gate (partial, by instruction):** `bun test packages/tui` 3605 pass / 0 fail; `bunx biome check` on changed files clean. Full `bun run check` is left to the orchestrator's script.

### Fix round 1

*— claude-sonnet-5-5, 2026-12-05*

**Finding 1 (MEDIUM, phone test red): FIXED.** Footer shape after a failed or denied step: it **threads under it** (`up: true`, the step `down: true`). The failed step is a plain solo step, not a group's slot, so the generic `tailJoins` rule applies (`tool-steps.ts:401`). No production change. In `apps/mobile/test/tool-steps.test.ts` the old loop now keeps only `ok`, with the same assertions, and a new test pins `error`/`denied`, both lone and after a run.

- Red (before): `(fail) … on: the last row is a finished tool — the footer IS the slot, unthreaded` — `"up": false` expected, `true` received; `79 pass 1 fail`.
- Green: `81 pass 0 fail`. `bunx biome check` on the file: clean.
- M1 (drop `error`/`denied` from `solo`): `78 pass 3 fail`, including `on: the last row failed or was denied — …`. Reverted.
- M2 (`tailJoins = false`): `79 pass 2 fail`, including the same new test. Reverted; `tool-steps.ts` has no diff.

The earlier note that phone tests cannot run in this worktree no longer holds: they run now.

**Flow 53 on the simulator** (edited in the exec, never run until now): `53-tool-group  PASS  105  1` / `GATE PASS — 1 passed, 0 failed, 0 known-bug, 0 quarantined (of 1; 105 s)`. This run only verifies the flow; it was not run on the base commit. Flow 29 and `_runrow-turn` were not run.

## Review

*— claude-opus-5-5, 2026-12-05* (fresh context; same model as the planner, a different model from the executor)

**Verdict: REQUEST-CHANGES**

1. **MEDIUM. The gate is red: an existing phone test now fails.** `apps/mobile/test/tool-steps.test.ts:162` ("on: the last row is a finished tool — the footer IS the slot, unthreaded") loops over `ok`/`error`/`denied` and expects `tail.up === false`. With `error`/`denied` ⇒ solo (`apps/mobile/src/tool-steps.ts:470-471`), a lone failed last call is a plain step instead of an open group, so the «Thinking» footer threads under it: `up: true`. Proven: with main's `tool-steps.ts` and this branch's tests, that test passes (and the 2 new tests fail, which is the red); with this branch it fails. The executor ran only `bun test packages/tui`. Fix: decide the footer shape after a failed step (threaded under the solo step seems consistent with mobile-tool-group-live D2) and update the test for `error`/`denied`. Do NOT weaken the `ok` case.

**Gate (this review):** touched files `bun test` (8 files): 250 pass / 1 fail (the finding above). `bun run lint`: clean. `bun run typecheck`: clean. Full `bun run check` not re-run: already red on the touched files.

**Attacks tried:**
- Stale cached group row on settle: `sameGroup` compares `showBody` and `current` by identity (`tool-group-items.ts:81-82`), and the `itemRows` validity check covers groups (`render-lines.ts:1827`). Holds.
- §7 trust (`askedCallId` from `pendingCallId`): display-only. It picks a row and feeds no broker or allowlist. Holds.
- Warm projection skew: `askedCallId` is passed, and `pendingCallId` is in the deps (`App.tsx:1259,1265`). Holds.
- `doneNote` while `showBody`: nothing is live, so it is `""`. Holds.

**Mutation:** phone: main's source makes the new phone tests fail (shown). TUI mutations (showBody, error ⇒ solo, minRun, askedCallId) were NOT run here: the permission sandbox blocked them. The executor's Execution reports them; that report is unverified by this review.

**Mobile e2e:** flow 53 was edited, but the simulator gate was not run in this review. Unverified.

**Privacy:** no IP address, user name, host name or key path in the diff.

**Executor behaviour:** the code is careful and matches the plan. But the phone source was changed without running its test file, and the doc reports "partial gate" as if it were enough.

### Round 2

*— claude-opus-5-5, 2026-12-05*

**Verdict: APPROVE** (scope: `git diff HEAD~1`, test-only)

- **Finding 1: fixed.** The `ok` case keeps its unthreaded assertion, unweakened (`tool-steps.test.ts:157-162`). `error`/`denied` now get their own test: the step is drawn alone, the footer threads under it (`up: true`), and the same holds after a run, where the preceding group is closed (`:165-178`). That matches the source rule.
- **Mutation:** main's `tool-steps.ts` against this branch's tests gives 3 fails, the new footer test among them. After restoring the branch source: 81 pass / 0 fail. The tree is clean after the restore.
- **Gate:** `bun run test`: 24999 pass / 16 skip / 0 fail. The diff adds no `.skip`, `skipIf` or `.todo`. `bun run lint`: clean. `bun run typecheck`: clean.
- **Still unverified (unchanged from Round 1):** the TUI mutations (blocked by the sandbox) and the e2e flow 53 simulator run.
