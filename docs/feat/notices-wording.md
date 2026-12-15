# feat/notices-wording — The words, the hides and the merges of every system line

> **Status:** implementation (APPROVED by the planner under the owner's delegation, 2026-12-03; no §7 trust rule is weakened — see Owner questions)
> **Branch:** `feat/notices-wording`
> **Type:** feat · **Size:** L (≈100 wording sites over `tui`/`cli`/`mobile` + 4 behaviour changes; executed in five slices, §Files) · **Blast:** cross-module · **Suited:** strong model executes (L); Review in a fresh context (`/code-review`)
> **Changelog:** `changelog.d/notices-wording.changed.md` — one bullet: system lines read shorter and calmer (one writing style, no «daemon»/ids/«Error:»), self-evident confirmations and internal repairs are no longer printed, a cut reply says «Reply cut · asking it to continue» while it runs and removes the line when the answer completes, a discarded reply's wrong text disappears, auto-accept changed from another device shows on the phone too, and `/remote-control off` cancels a queued remote-control. Never edit `CHANGELOG.md`.

## Context

*— claude-sonnet-5-5, 2026-12-03*

Audit task 4 (`docs/eval/notices-audit.md` §8). Tasks 1–3 are merged: `fix/mobile-turn-error` (the real model error on the phone), `fix/notice-typed` (a shared typed `Notice` — `packages/core/src/notice.ts:9-44` —, `○` on every system line, «Warning · <what>» + `⎿ <why>`, failures as warnings) and `fix/job-end-parity` (one job/sub-agent end line). What is left is the one thing those three froze on purpose (`notice-typed.md` Preconditions «Out of scope»): **the words, the hides, the merges**, decided by the owner on 2026-12-02 as **D1, D7–D9, D12–D15** (audit «Owner decisions»), plus **D8** (a small `/remote-control` fix bundled here).

**Sources of truth.** The audit's inventory §1–§6 (every row has a verdict and a «Proposed» text — **that column is the wording spec**; REWORD = 86 rows, MERGE = 13, HIDE = 18 + 4 appendix hides, appendix = 119 strings by rule) and its **writing rules** (§3, quoted below). Mockups: `.tentacle/mockups/notices-audit/` (`5-pallino` = the `○` variant) and `.tentacle/mockups/notices-no-glyph/` — gitignored, not present in this worktree; the executor reads them from the main checkout's `.tentacle/mockups/`. Where D6 (○ on every line, info at column 0) and an older mockup disagree on indent, D6 wins (as `notice-typed.md` Execution, drift 2).

**Writing rules (audit §3, mandatory for every line this task touches).** 1 Capital first letter, no final period. 2 «·» joins facts; no long dash, no colon after a label. 3 One row at 100 columns; at most two on the phone. 4 Warning = something failed or was lost; a refused command is info. 5 Failures: «Couldn't <verb> · <reason>» (reason → `⎿ detail`), never «Error:». 6 Missing features, two templates only: «X isn't available in this session» and «X needs a newer tentacle on that computer». 7 No «daemon», «stream», «runtime», «kept index», «DSML»; no `bg-`, `sa-`, `sc-` ids. 8 Never repeat what the command echo, the status bar or a banner already says. 9 A shorter line must not drop a condition or claim more than we know.

**The decisions this task applies** (all quoted from the audit's «Owner decisions»):

| D | Effect |
|---|---|
| D1 | `history_repaired` → not shown (TUI, phone). The event stays for logs (`cli/log-events.ts:468`, `cli/render.ts`, `tentacle -p`). |
| D7 | «Server context is N (config says M) · using N» → not shown; the meter and `/context` keep the figures. |
| D8 | `/remote-control off` cancels a QUEUED remote-control hop; the queued line names `off`, not `cancel`; `cancel` stays a silent alias. |
| D9 | `dsml_leak`: no notice AND the wrong streamed text is removed. |
| D12 | auto-accept switched ON from another device: shown on BOTH surfaces, naming the device (resolved by the daemon from the authenticated principal — never the name the client declares); switched OFF: not shown (the asks simply come back) (owner 2026-12-15, `docs/fix/auto-accept-news-device.md`); MCP/skill/tool toggles: not shown. |
| D13 | `○ Reply cut · asking it to continue` live; removed when the reply completes; else the warning. |
| D14 | Self-evident confirmations hidden (`/copy`, «Pairing line copied» → status bar 2 s, «Deleted …»); «Renamed» and «Saved transcript to <path>» stay. |
| D15 | Container/settings lines → logs + `/settings`; the transcript keeps only their failures, as warnings. |
| REWORD / MERGE | The audit's tables, with the writing rules above. Also the stale command names and the phone queue banner's raw underscores. |

**Repro** (the feature is the missing behaviour; run from `.tentacle/tmp/notices-wording/`, imports by relative path per AGENTS §6; the executor pastes script + output into Execution). Each line below prints what the real function returns **today** and must print the new value after:

```ts
const W = "../../..";
const S = await import(`${W}/packages/tui/src/state.ts`);
const { serverWindowNotice } = await import(`${W}/packages/tui/src/context-window-view.ts`);
const { describeRepairs } = await import(`${W}/packages/core/src/history-validity.ts`); // name per rg
const { describeTruncation } = await import(`${W}/packages/core/src/truncation.ts`);
const { remoteChangeNotices } = await import(`${W}/packages/tui/src/capability-toggles.ts`);
const { parseRemoteControl, hopStep } = await import(`${W}/packages/tui/src/hop-command.ts`);
const { remoteLine } = await import(`${W}/packages/tui/src/remote-control-view.ts`);
const M = await import(`${W}/apps/mobile/src/transcript.ts`);
const { returnedNotice } = await import(`${W}/apps/mobile/src/compose-queue.ts`);
// 1 D1  history_repaired shown          → a notice item today (state.ts:~798, transcript.ts:~768)
// 2 D7  serverWindowNotice(…)           → "Server context is 32k (config says 200k) · using 32k"
// 3 D9  dsml_leak after streamed text   → notice added, the streamed text stays
// 4 D13 describeTruncation("length",{answered:true,retrying:true}) → "the reply was cut … this answer is incomplete; asking it to continue"
// 5 D12 remoteChangeNotices(...)        → "MCP server github turned off on iPhone · applies to the next model call"
// 6 D8  hopStep({parse: parseRemoteControl("/remote-control off"), hopQueued:true,…}) → {kind:"notice", text:"a move is already queued"}
//       remoteLine({kind:"queued"})     → "remote control queued · runs when this turn ends (/remote-control cancel)"
// 7     returnedNotice(1,"failed",false) (phone banner) → raw text
// 8 D14 /copy resolves                  → pushNotice(info("Copied last reply to the clipboard."))
```

Observed output: **to be pasted by the executor (red run), dated.**

## Implementation

*— claude-sonnet-5-5, 2026-12-03*

### Load-bearing assumption

**Wording and visibility are decided at the PRODUCER, now that a notice is typed — so every change is a change to a call that builds a `Notice` (or to the fold that decides whether to push one), and the only place text is still matched is the «asking it to continue» suffix.** Proof:

- A notice is a `Notice {level, text, detail?}` built by `info()`/`warning()` (`packages/core/src/notice.ts:20-30`) and drawn by one pair of renderers (`noticeLines`, the phone's `NoticeRowView`); the level and the «Warning · » word are not in the text (`notice.ts:33-36`), so a reword cannot change a level by accident.
- The ONE place that still reads a notice's TEXT is the cut-reply merge: `reaskContinueAt` matches `text.endsWith("asking it to continue")` on both surfaces (`packages/tui/src/state.ts:354-370`, `apps/mobile/src/transcript.ts:896-908`; audit §5 risk 1). Rewording that line without first adding a typed field would silently stop the merge — D13 needs that field anyway (it must find the live line to REMOVE it), so the typed field comes FIRST (Slice A) and nothing else in the task depends on text matching.
- The wire is untouched: every change is display-side. `truncated_reply`, `dsml_leak`, `history_repaired`, `auto_accept` are existing `display`-class updates (`packages/protocol/src/updates.ts:184, 397, 628, 671`), already carrying what is needed (`retrying`, `by`). **No `protocol.d/` note.**

### Preconditions

- **Typed notices are in** (`fix/notice-typed`, merged `ea38428b`): `Notice`, `pushNotice(notice)`, `pushReply`, host feed `NoticeHub.notify(notice)`, phone `local_notice {notice}` (`apps/mobile/src/transcript.ts:132, 329`). A string literal to `pushNotice` is already rejected by the compiler and a scan test (`packages/tui/test/notice-typed.test.ts`).
- **Job/sub-agent end lines** are `job-end-parity`'s; this task only restyles them if the audit's wording differs and the table row says so («Background job done · bun test» is already decided there — do not touch what that task shipped; re-read its Execution before editing `state.ts:281-288`).
- **Pod is not trusted (§7).** Hiding is display-only; no peer text gains a path to a decision. The D12 auto-accept line shows the setter's label, which is daemon-supplied untrusted text: it is passed through `oneLine` (TUI, as today at `App.tsx:~922`) and `untrustedText` (phone, `updates.ts:394-396`), never rendered raw. A hide never removes a failure that needs the person to act (writing rule 4, D15).
- **Persistence unchanged (§7).** The D9 removal edits the DISPLAY state only. The daemon never pushed the leaked round to history (`packages/agent/src/agent.ts:1897-1906`: «nothing was pushed for this round»), so a resync/reload shows the same transcript the removal leaves — state converges with no log edit. Saved sessions keep old `note` messages untouched.
- **The status bar already has a transient copy line** (`copiedNote`, `COPIED_NOTE_MS = 2000`, `packages/tui/src/App.tsx:2253-2264`, `selection.ts:91-96`; `useMouse.ts:148-152` already uses it for a mouse copy and notices only the failure). D14 reuses this seam — no new component.
- **Parity pin.** `apps/mobile/test/transcript-parity.test.ts`, `notice-group.test.ts`, `notice-row.test.ts` run the same fixtures through both frontends; both sides change in the same slice.
- The old mockups are gitignored; the mockup KIT (`tools/mockup-kit/`, generated from `scripts/mockup-kit/sources.ts`) is tracked and is regenerated by the existing generator (Slice E).

### Design

**1 · A typed «re-ask pending» field (Slice A, the base for D13).** `NoticeItem` (TUI display item) and the phone's notice `Row` get `reask?: true` — set ONLY by the `truncated_reply` fold when `retrying` is true and the reason is `length`. `reaskContinueAt` (both surfaces) matches on `reask === true` instead of the text suffix. The pure text lives in ONE new shared function, `truncationNotice(reason, ctx): Notice`, in `packages/core/src/truncation.ts` (replacing `describeTruncation`'s string and `describeEmptyTurn`'s; callers: the two folds and `cli/render.ts` / `log-events.ts` — `rg "describeTruncation|describeEmptyTurn"` first). Texts (audit §1 Proposed, D13):

| Case | Notice |
|---|---|
| cut, retry running (D13) | `info("Reply cut · asking it to continue")` + `reask` |
| cut, no retry left, answer shown | `warning("Reply cut at the output limit", "this answer is incomplete — ask it to continue")` |
| cut twice (re-ask cut again) | `warning("Reply cut twice at the output limit", "this answer is incomplete")` — replaces the live line in place (key and position kept, `reask` cleared) |
| empty, retry running | `info("Empty reply · asking it to continue")` + `reask` |
| empty, no retry | `warning("Empty reply", "output limit reached")`; twice: `…reached twice` |
| connection cut (`reason:"cut"`, merges with the turn's failure line — audit §1 MERGE) | `warning("Connection to the model dropped", "answer incomplete")`; and the turn's own failure («the model's stream was cut before the reply finished…») is not printed a second time (see Failure modes) |
| `empty_turn` | `warning("Empty reply", "retry failed")` (the advice in brackets goes to the log) |

**Settling the live line.** One pure function per surface, the same rule (`settleReask`, in `state.ts` / `transcript.ts`; unit-tested, and the pair pinned by the parity test): at the turn's end, the turn's live `reask` notice is **removed** when the turn ended `end_turn` (the reply completed), and **converted in place** to the cut warning above (`level: warn`, detail set, `reask` cleared) when the turn ended any other way (`cancelled`, error, link lost) — `turn_end` in the agent fold (`state.ts:811`), `turn_ended` on the phone (`transcript.ts:316`), and `failTurn` (the failure path never emits `turn_end`). Idempotent: a turn with no live line is untouched.

**2 · D9, discarded reply.** On `dsml_leak` both folds (a) **do not append** the event's text (`state.ts:759`, `transcript.ts:764`) and (b) **remove the leaked round's streamed text**: the trailing run of `assistant` (and phone `reasoning`) items after the last item that is not one of those. Rounds before the leaked one end in a tool call (an answer round ends the turn), so a tool/user row always separates them from the leaked text; a pure function `dropLeakedRound(items)` is the single place, tested on: text only; text after a tool row (earlier text survives); steer row between; empty (nothing streamed → no-op, no error). The event keeps its `text` (the model's re-ask note, `agent.ts:1904-1905`; `cli/render.ts:62` and `log-events.ts:448` still log it) — no wire change. See Orchestrator decision 1 for the interim line.

**3 · Hides (D1, D7, D14, D15 + the audit's HIDE rows).** A hide is the deletion of the push, never of the event:
- D1: `history_repaired` arms (`state.ts:~798`, `transcript.ts:~768`) return `state`; `describeRepairs` stays for `log-events.ts`/`render.ts`.
- D7: delete the `serverWindowNotice` call and its once-per-session bookkeeping in `App.tsx:1774-1783` (`windowNoticedRef`, `:768`) and the function (`context-window-view.ts:44-49`); `describeContextWindow` (`/context`) and `meterWindow` are untouched.
- D14: `/copy` success → `onCopied(text.length)` (status bar, `copiedLabel`), via a new optional `onCopied` on `CommandContext` (`commands/copy.ts:17-18`); «Pairing line copied» → the same status-bar seam with its own label (`App.tsx:2447`); «Deleted …» (`useDock.ts:~563`, `usePanels.ts:~389`) and the copy-link confirmations (`previews-view.ts:86`) → no line (the list/row updates under the cursor). Kept: `Renamed · <name>`, `Saved to <path>` (D14; `commands.ts:204`, `commands/save.ts:14`). Failures of all of these stay, as warnings (`Couldn't copy · no clipboard here`).
- D15: `cli/container-version.ts:153`, `cli/carried-settings.ts:438`, `cli/attach-run.ts:518` (auto-accept on at attach) → log only (`cli/log-events.ts` seam / stderr buffer per §7 «never write raw to the terminal»); the failure at `container-version.ts:146` stays a warning («Couldn't update tentacle in the container» ⎿ error). The state-file failure `attach-run.ts:488` stays log-only (audit row: nothing for the person to do) — see Orchestrator decision 3.
- Audit HIDE rows (verbatim list, one test each via the producer/view function returning `null`/no push): `resume.ts:156` (a tool result as notice), `schedule-view.ts:337`, `turn-feed.ts:133`, `send-now.ts:223`, `send-now.ts:330`, `panels/apps.ts:56`, `panels/previews.ts:40`, phone `transcript.ts:181,185` (the banner says it), `useDock.ts:419`.

**4 · D12 auto-accept from another device, both surfaces.** One shared pure function in core, `autoAcceptNotice(on, who): Notice` → `info("Auto-accept on · from <who>")` / `… off …` (audit §3 Proposed; `who` = the sanitized setter label or «another device»). TUI keeps its trigger (`App.tsx:906-926`, `autoAcceptShared.remote()`) and only swaps the text. Phone: the transcript has no producer today (`rg auto_accept apps/mobile/src` finds the link only in `session-info-controller.ts:739`). Add one in the screen controller where `local_notice` is folded (`session-screen-controller.ts:873-875`): subscribe to the session's `AutoAcceptLink.onChange` (`packages/client/src/auto-accept-link.ts:59`), keep a `seen` value initialised from `current()`; the phone's OWN `set` updates `seen` before sending, so its echo (`on === seen`) says nothing; a change from another client (`on !== seen`, `source === "update"`) pushes `autoAcceptNotice(on, untrustedText(lastBy()))`. A `snapshot` is never news. MCP/skill/tool toggles from another device: **delete `remoteChangeNotices`** (`capability-toggles.ts:~326-352`) and its caller; the panels still follow the `capabilities` update.

**5 · D8, `/remote-control off` cancels a queued hop.** Current behaviour, verified: with a hop already queued, `hopStep` refuses any second spec with «a move is already queued» (`hop-command.ts:380-381`, reworded by `remoteStepText`, `remote-control-view.ts:94-95`); it does not queue a second one (the D8 text describes an older tree — the owner's intent is unchanged: `off` while remote control is queued must cancel it). Change, in pure code: `hopStep`'s `hopQueued: boolean` becomes `queued: HopSpec | null` (callers: `useHop.ts:389, 437` pass `hopQueuedRef.current`); a new arm before the «already queued» refusal: `parse.spec.remoteOff === true && queued?.target === "daemon" && queued.detach !== true` → `{kind:"cancel"}` (the existing cancel executor, `useHop.ts:396-406`, clears the queue and says `remoteLine({kind:"cancelled"})`). Everything else is as today (`off` while idle goes local; `off` twice while an `off` is queued → «already queued»; a queued `/move` is still refused). Strings: `REMOTE_CONTROL_USAGE = "Usage: /remote-control · /remote-control off"` (`hop-command.ts:251-252`; `cancel` removed); command description «let your phones follow and drive this session (off)» (`commands/remote-control.ts:14`); queued line **«remote control queued · runs when this turn ends (/remote-control off to cancel)»** (`remote-control-view.ts:68`, exactly as D8 words it — lower-case «remote», kept literal because the owner dictated it); `parseRemoteControl` keeps `word === "cancel"` → `{kind:"cancel"}` silently (`hop-command.ts:277-282`).

**6 · The REWORD / MERGE sweep (Slices B–D).** Mechanical, from the audit's «Proposed» column, applied in place: the `info()`/`warning()` call at each cited site gets the proposed headline and (where the audit puts a reason in `⎿`) a `detail`. Rules the sweep must hold, each enforced by a test (below), not by review alone:
- the MERGE set collapses onto two shared templates in ONE pure module, `packages/tui/src/notice-templates.ts` (new, plus the phone's copy imports them from `@tentacle/core` — put them in `packages/core/src/notice.ts`, next to `info`/`warning`): `unavailableHere(what)` → «<What> isn't available in this session»; `needsNewer(what)` → «<What> needs a newer tentacle on that computer». The ~46 «not supported / older daemon / predates it» strings (audit rows `commands.ts:563`, `artifacts-panel.ts:335,57,60`, `workflow-view.ts:44,46`, `useDock.ts:413,441,507,553`, `App.tsx:1453`, `queued.ts:184`, `links.ts:361`, `browser-view.ts:26`, `commands/{apps,compact,mcp,model,previews,rename,schedule,sessions,tools}.ts`, `settings-command.ts:28`, `tools-panel.ts:170`, `capability-toggles.ts:241`, `sessions-panel.ts:386`, `send-now.ts:64`, `useTurnDriver.ts:601`, `useAttachments.ts:368`, `hooks-trust.ts:181`, `hop-command.ts:365`) call them. The two-lines-for-one-event merges (audit MERGE: `turn-feed.ts:120` + `local-runtime.ts:1471` «closed/deleted on another device»; `truncation.ts:46` + the turn failure; `permission-reply.ts:384` 7+4 variants → «Reply not delivered · it is back in the input», «Reply may not have arrived · it is back in the input», and the kept «Request approved · your reply is back in the input») are done at the producer; the permission-reply table keeps ONE function for TUI and phone.
- stale names (`retry.ts:35` `/attach` → `/attachment`; `sessions-panel.ts:370` `/close` → `/quit`; `close.ts`, `exit-gone.ts`, `attach.ts`: «/close is now /quit»), `voice-session.ts:384` (`<configDir>` printed literally → the real path or no path), the phone queue banner's raw underscores (`apps/mobile/src/compose-queue.ts` `returnedNotice` — `notice-typed.md` Execution drift 10 removed the literal `_…_` on the banner; the REWORD here is the text «Queued message is back in the input», audit row `compose-queue.ts:328`; re-check with the repro line 7 first, and fix the banner only if underscores are still drawn).
- phone/TUI shared strings go through `@tentacle/core` (one definition), so parity is by construction, as the typed notice was; where a string exists on both surfaces today (`compact`, `clear`, `closed on another device`, `unsupported`: «Something new can't be shown here · update tentacle» on the Mac, «… update the app» on the phone), the shared function takes the surface word.
- `Unsupported` update (`state.ts:888`): once per SESSION (not per kind); the kind goes to the log.

### Files

**Slice A — typed re-ask, D13, D9, D1, D7** (core → tui → mobile): `packages/core/src/truncation.ts` (`truncationNotice`), `core/src/notice.ts` only if a helper is shared; `packages/tui/src/state.ts` (`NoticeItem.reask`, folds for `truncated_reply`/`empty_turn`/`dsml_leak`/`history_repaired`, `settleReask`, `dropLeakedRound`, `failTurn`), `context-window-view.ts`, `App.tsx` (window notice removal); `apps/mobile/src/transcript.ts` (+ `transcript-rows.ts` `reask` field), `cli/render.ts`/`log-events.ts` if they used the removed strings; tests.

**Slice B — D8, D12, D14, command texts:** `hop-command.ts`, `remote-control-view.ts`, `commands/remote-control.ts`, `useHop.ts`; `core/src/notice.ts` (`autoAcceptNotice`, `unavailableHere`, `needsNewer`); `capability-toggles.ts`, `App.tsx` (auto-accept text, pairing copy flash), `commands/copy.ts`, `commands/context.ts` (`onCopied`), `useDock.ts`, `usePanels.ts`, `previews-view.ts`, `commands.ts`, `commands/*.ts`; phone `session-screen-controller.ts`.

**Slice C — TUI rewording/merging** (audit §2–§5 rows with `tui/` paths): `turn-feed.ts`, `link-status.ts`, `hop-status.ts`, `clear-command.ts`, `send-now.ts`, `queued.ts`, `permission-reply.ts`, `useTurnDriver.ts`, `attach-draft.ts`, `sessions-panel.ts`, `artifact-open.ts`, `links.ts`, `panels/*.ts`, `attach-refusal.ts`, `voice-session.ts`, `pair-view.ts`, `browser-view.ts`, `model-switch.ts`, `schedule-view.ts`, `subagent-notify.ts`, `useDock.ts`, `hop-wake.ts`, `apps-view.ts`, `detach-command.ts`, `workflow-view.ts`, … (the executor generates the list from the audit's «Where» column with `rg`, not from memory).

**Slice D — CLI producers + phone rewording:** `cli/local-runtime.ts`, `session-saver.ts`, `laptop-blobs.ts`, `session-resume.ts`, `tui-sessions.ts`, `kept-index.ts`, `shared-auto-accept.ts`, `attach-run.ts`, `container-version.ts`, `pod-resident.ts`, `workspace-mount.ts`, `carried-settings.ts`, `settings-view.ts`, `hop-targets.ts`, `attach-notice.ts`, `hooks-trust.ts`; phone `compact-slot.ts`, `compose-controller.ts`, `compose-queue.ts`, `row-guard.ts`, `session-screen-controller.ts`, `session-view.ts`, `session-feed.ts`, `transcript-history.ts`, `transcript.ts` (`unsupported`, interrupted/lost texts).

**Slice E — close:** `scripts/mockup-kit/sources.ts` (+ regenerate `tools/mockup-kit/generated` with the existing generator, `bun scripts/mockup-kit.ts`, as `notice-typed` drift 11 did); e2e flows that assert notice text — found by `rg -n "<each changed text>" apps/mobile/e2e tools scripts` (today: `apps/mobile/e2e/flows/54-turn-error.yaml`, `apps/mobile/e2e/mock-model.ts:330`, `apps/mobile/e2e/run.ts:2184` name «Warning · The model returned an error» and «stream was lost» in comments — keep the wording they assert unless a row above changes it; add a flow step for «Reply cut · asking it to continue» only if the mock model can produce a length cut, else record «not covered by e2e» in Review); `changelog.d/notices-wording.changed.md`; docs pointers one line each in `docs/feat/harness-notices.md`, `mobile-harness-notices.md`; `TODO.md` untouched (orchestrator).

### Failure modes

- **The merge key changes** (text suffix → `reask`): a resumed or resynced transcript holds no live `reask` line (display-only, never persisted), so nothing old can mis-merge. A `reask` line that never settles (turn_end lost): the link drop path settles through `failTurn`/`turn_ended{lost}`; a test pins it (otherwise a «Reply cut · asking it to continue» would stay forever — a lie).
- **Re-ask completes after tools/more rounds**: the live line is removed at `end_turn` wherever it is (found by the flag, not by position); a cut LATER in the turn is a separate fact, appended below, never rewriting the old line (the invariant `reaskContinueAt`'s «only the re-ask's own round» rule keeps).
- **Cut and the turn also fails** («the model's stream was cut…» + the failure line): the `cut` reason (no re-ask) yields the single warning «Connection to the model dropped · answer incomplete»; `failTurn` for that same turn does not add the second line when the turn already has that warning (same dedupe as `noticeSeenThisTurn`, `state.ts` / `transcript.ts`). Test: both events in one turn → one warning.
- **D9 removal removes too much / too little**: a leaked round with no streamed text (the provider buffers) → no-op; text from an earlier ROUND is never removed (a tool row separates it); a second leak (budget `MAX_DSML_REASKS`, `agent.ts:1901`) is no longer a `dsml_leak` event but a failed turn, which shows the failure — nothing is hidden that the person must see. Disconnect mid-round: history resync replaces the transcript, converging on the daemon's copy (which never held the round).
- **Hidden ≠ lost**: every hide keeps its event/log line. Test: `history_repaired` still reaches `log-events` and `tentacle -p`'s stderr; the `serverWindowNotice` removal leaves `/context` output byte-identical.
- **D12 echo/own flip**: the phone's own `set` must not announce itself (`seen` rule), a snapshot never announces, a missing `by` says «another device», a hostile `by` (control characters, 64 chars) is sanitised; two quick remote flips announce twice (one per change), never zero.
- **D8 races**: `off` while the queued hop's turn just ended and `hopIfQueued` already started it (`useHop.ts:470-491`): `hopRef` is set, `queued` null → the existing «a remote control change is already running» refusal, state converges as today. `/remote-control off` with a queued `/move` → refused as today (not ours to cancel). `cancel` typed → same as `off`-cancel semantics (`{kind:"cancel"}`), no output differences.
- **Wording can drop a condition** (writing rule 9): rows where the audit marks a long clause («keep: it warns before a deletion, with its condition» — `attach-run.ts:505`; «The mistake can cost work» — `workspace-mount.ts:1247`; `previews-view.ts:87` «Whoever has it can use the service») keep their condition; the table test pins those three by exact text.
- **Version skew**: none on the wire. A Mac and a phone on different builds differ only in wording, never meaning (shared core functions).
- **Windows console**: no new glyphs; `○`/`⎿` as in `notice-typed`. Not re-verified here.

### Tests

Red before green (§9): the executor writes each test first against the base, pastes the red run in Execution, then implements. Narrow files per slice; frames via `ink-testing-library` as in `packages/tui/test/app.test.tsx`; fakes: `FakeWS`/`until` from `packages/client/test/support/fakes.ts`; no fixed sleeps.

1. **`core/test/truncation.test.ts` (extend):** the table in Design 1, exact strings, levels, `detail`; `retrying` → info + `reask`, no retry → warning with detail. Red today: strings differ.
2. **`tui/test/truncated-reply-notice.test.tsx` + `apps/mobile/test/transcript.test.ts` (extend) + `transcript-parity.test.ts`:** (a) cut with retry → one info `○ Reply cut · asking it to continue`; (b) then `turn_end end_turn` → the item is GONE; (c) then re-cut → ONE warning «Reply cut twice…» in the same position (key kept on the phone); (d) turn ends `cancelled`/`failTurn`/phone `lost` → the line becomes the warning with detail «this answer is incomplete — ask it to continue»; (e) cut later in the turn is appended, not merged; (f) the same event sequence folds to the same text/level on TUI and phone.
3. **`dsml_leak`:** streamed text + `dsml_leak` → no notice item and the leaked assistant text absent (both surfaces); earlier-round text and its tool row survive; no-text case is a no-op. Red today: notice present, text present.
4. **D1/D7:** `history_repaired` → no item on either surface, yet `log-events` still emits its line (`cli/test/render.test.ts`, `log-events` test, kept); App with a server window smaller than config → no notice in the frame, `/context` unchanged (`app-context-window.test.tsx`, `context-window-view.test.ts` updated: `serverWindowNotice` removed).
5. **D12:** `autoAcceptNotice` strings; TUI `App`: a remote flip → `○ Auto-accept on · from iPhone`, own flip → none; phone controller (fake `AutoAcceptLink`): remote change → row, own `set` echo → none, snapshot → none; **capabilities from another device → no notice** (replaces the `remoteChangeNotices` tests in `capability-toggles` test).
6. **D8 (`hop-command.test.ts`, `remote-control-command.test.ts`, `remote-control-app.test.tsx`, `use-hop.test.tsx`):** `hopStep` with `queued = daemon spec` and `/remote-control off` → `{kind:"cancel"}` (red today: notice «already queued»); with `queued = off` → still «already queued»; with a queued `/move` → refused; idle `off` unchanged; `cancel` still cancels and prints nothing different; `REMOTE_CONTROL_USAGE`, the command description and the queued line contain `off to cancel` and no «cancel» as a command (scan the three strings). App-level: queue remote control during a turn, `/remote-control off` → queue cleared, status row gone, ONE cancelled line, and at idle no hop starts.
7. **D14/D15:** `/copy` success → no notice item, `copiedNote` set (status bar frame «Copied · N chars», cleared after `COPIED_NOTE_MS` with fake timers); failure → `○ Warning · Couldn't copy`; pairing copy → status bar; deleting a schedule/session row → no notice; `Renamed · X` and `Saved to <path>` still printed. Container update success/carried-settings → nothing in the transcript; failure → warning (`container-version` test).
8. **Sweep guard (new `packages/tui/test/notice-wording.test.ts`, like the `⚠` scan in `notice-typed.test.ts`):** (a) a source scan over every string-literal first argument of `info(`/`warning(` in `packages/{tui,cli,core}/src` and `apps/mobile/src` fails on: lower-case first letter (allowlist: a leading command name `/x`, a leading `<identifier>`), a trailing «.», a long dash «—» in a headline, «Error:», the words «daemon», «runtime», «stream», «kept index», «DSML», `bg-`/`sa-`/`sc-` ids, and the stale commands `/attach ` (as a command to type) and `/close`; each allowlist entry names its line and reason. (b) a table test of the real producers for the **three templates** (`unavailableHere`, `needsNewer`, `Couldn't <verb> · reason` = `warning(headline, detail)`): ≥ 1 representative per MERGE row, exact strings from the audit. (c) the 3 «keep the condition» rows by exact text. Red today: the scan finds the current strings (record the count).
9. **Parity (`transcript-parity.test.ts`):** the shared strings (compact/clear/closed/unsupported/permission-reply/auto-accept/truncation) come from ONE core function: the test imports it and asserts both surfaces print it.
10. **Phone banner:** `returnedNotice(1,"failed",false)` has no `_`; renders via the banner view, text «Queued message is back in the input» (`compose-queue-parity.test.ts`, extend).
11. **Frames:** the longest rewritten TUI lines fit one row at 100 columns (render `noticeLines` at width 100 and assert row count 1 for each info line in the table test); a warning with a 300-char detail still wraps, never `…` (`notice-typed` property, must stay green).

**Non-vacuity by mutation (§9), recorded in Review:** (a) match `reaskContinueAt` on the old text suffix again → test 2 fails; (b) make `settleReask` a no-op → 2(b) fails; (c) leave the dsml_leak push → 3 fails; (d) drop `seen` in the phone auto-accept → 5 fails (own echo announced); (e) remove the D8 arm → 6 fails; (f) put «.» at the end of one MERGE string → 8 fails.

**Gate:** per-slice narrow files; then `bun run check` (typecheck incl. `tsc -p apps/mobile`, lint clean baseline, full parallel test) and the mobile e2e gate flows that assert notice text (`scripts/e2e-gate.sh` affected flows) before Review.

#### Orchestrator decisions (delegated by the owner; recommended option taken)

1. **D9 interim line:** with the wrong text really removed, show **nothing** (not «○ Reply discarded · asking the model again»). The owner's D9 says «remove BOTH … until that lands, show the interim line»; the removal lands here. *(Alternative: keep the one-line interim as permanent info; if a field test shows the reply vanishing is confusing, restoring it is one `info()` call in the two folds.)*
2. **Skill and tool toggles from another device are dropped with the MCP ones** (D12 names MCP; the three kinds are one mechanism, `remoteChangeNotices`, and a per-kind carve-out would be an invented rule). Auto-accept is the only «from another device» line, because it is about safety.
3. **`attach-run.ts:488` («run's state file could not be written») stays log-only** although D15 says failures show as warnings: the audit marks it «nothing to do»; every other container/settings failure is a warning. Reversible by one `warning()` call.
4. **Wording of the auto-accept line** is the audit's «Auto-accept on · from <who>» (writing rules 1–2), not D12's illustrative «auto-accept turned on from the Mac».
5. **The re-ask marker is a typed `reask` field on the display item, not on the shared `Notice`** — it is display bookkeeping (like `host`, `hint`), and `Notice` stays the one thing producers build.
6. **Aborted/cancelled turns convert the live re-ask line to the warning, not remove it** — a cancelled turn did not complete the answer; removing would hide an incomplete reply (audit rule 9).
7. **Size recorded as L (TODO says M):** ≈100 call sites + 4 behaviours; strong model executes, fresh-context Review.
8. **Templates live in `@tentacle/core/notice.ts`** (shared by TUI/phone), not in a TUI-only module — same reasoning as `notice-typed` decision 1. (Drop the `tui/notice-templates.ts` mention in Design 6; the core file is the only home.)

### Owner questions

None. No choice here weakens an AGENTS §7 rule: no wire, persistence, pod-trust or broker change (Preconditions); hides never remove a failure the person must act on, and the pod-supplied `by`/error texts remain display-only.

## Execution

*— claude-sonnet-5-5, 2026-12-03*

**PARTIAL: Slice A done; Slice B done for D8 and D12, not D14; Slices C, D, E not started** (executor stopped at its context budget). Not ready for Review as a whole task.

Load-bearing check: holds (`reaskContinueAt` on both surfaces matched `text.endsWith("asking it to continue")`; no other notice-text match found).

Red on the base (repro `.tentacle/tmp/notices-wording/repro.ts`, 2026-12-03):

```
2 D7 "Server context is 32k (config says 200k) · using 32k"
4 D13 "the reply was cut at the model's output limit — this answer is incomplete; asking it to continue"
6 D8 {"kind":"notice","text":"a move is already queued"}
6b {"level":"info","text":"remote control queued · runs when this turn ends (/remote-control cancel)"}
7 "The turn ended early: your queued message is back in the input"
1 D1 [{"kind":"user","text":"q"},{"kind":"notice","text":"history repaired for the model: … — the saved session is unchanged"}]
3 D9 [{"kind":"user","text":"q"},{"kind":"assistant","text":"LEAK"},{"kind":"notice","text":"reply discarded"}]
```

Line 7: the banner string has no underscores today; only its wording is left (Slice D).
`apps/mobile/test/reask-parity.test.ts` on the base: 0 pass, 20 fail. `remote-off-queued.test.ts` on the base: 2 pass, 2 fail.

Done:
- A: `truncationNotice`/`cutReplyNotice`/`emptyTurnNotice` (core), typed `reask`, `settleReask`, `dropLeakedRound`, cut + failed turn = one line (both folds), D1, D7 (`serverWindowNotice` removed), `cli/render.ts`.
- B (D8): `/remote-control off` cancels a queued remote control; usage, description and queued line.
- B (D12): `autoAcceptNotice` (core), TUI text, phone producer `auto-accept-news.ts` wired in `session-screen-controller.ts`; `remoteChangeNotices` removed.
- Ahead of C/D: «unsupported» once per session on both surfaces; phone `closed`/`gone` rows hidden, `deleted` reworded; phone interrupted/lost texts. `unavailableHere`/`needsNewer` added to core, **no caller yet**.

Drift:
- `reask` is `"answered" | "empty"`, not `true`: settling needs to know which warning to leave.
- An unanswered `cut` says detail «nothing arrived» («answer incomplete» would claim an answer).
- `hopStep` keeps `hopQueued: boolean` and gains optional `hopQueuedSpec` (`queued` is already the daemon queue count; `/detach` callers unchanged).
- `core/test/truncation-again.test.ts` folded into `truncation.test.ts`.
- `bun install --frozen-lockfile` was needed in the worktree (no `node_modules`).

Mutations (applied, run, reverted):
- `settleReask` (TUI) a no-op → `reask-parity` 17 pass, 3 fail.
- D8 arm disabled → `remote-off-queued` 3 pass, 1 fail.
- phone watcher no longer updates `seen` → `auto-accept-news` 2 pass, 2 fail.
- Plan mutations (a), (c), (f) not run.

Not done:
- D14 (`/copy`, pairing copy, «Deleted …», copy-link), D15, the HIDE rows other than the two phone `closed` ones.
- The REWORD/MERGE sweep (C, D), the sweep guard and frame-width tests (tests 7, 8, 10, 11), App-level tests for the D12 phone controller wiring.
- E: mockup kit, e2e flows (not run), docs pointers. The kind of an unsupported update is not logged by the TUI/phone.
- The changelog fragment covers only what is done; extend it with the sweep.
- Whole-repo typecheck and full suite not run (orchestrator's gate).

### Fix round 2

*— claude-sonnet-5-5, 2026-12-03*

Still PARTIAL (the sweep is not done). Done this round:
- D14 (`/copy`, pairing copy): success goes to the status bar (`onCopied` on `CommandContext`, `flashCopied` in `App.tsx`; the copy-note state moved above `handleCommand` so the command context can use it); «Pairing line copied» → «Copied · pairing line». Failures are warnings: `Couldn't copy` ⎿ `no clipboard here` (`/copy`, mouse copy, pairing), `Couldn't paste` (the two paste paths). Red first: 3 tests failed on the old frames (`app-commands`, `app-command-failure-arms`, `app-keys-precedence`), green after.
- D15: a done container replace is log-only (`engine-runtime.ts`), except when two binaries now differ (`installedAt`: news, kept as a notice); «auto-accept on» at attach removed (`attach-run.ts`; the footer shows it). Red first: 4 + 1 test failures, green after (`engine-runtime` 114 pass, `attach-run` 63 pass).
- Mutations (applied, run, reverted): D1 `history_repaired` pushes a notice → `harness-lines` fails on the length assertion (1 fail); D7 notice re-added in `askContext` → `app-context-window` fails on `not.toContain` (1 fail); D14 `/copy` pushes the old notice → `app-commands` 1 fail.
- Changelog fragment extended.

Not done (unchanged): `carried-settings` «Container config» line (shared with the `/settings` view: not a plain hide), D14 «Deleted …»/copy-link lines, the other HIDE rows, the REWORD/MERGE sweep, the sweep guard and frame tests, mockup kit, e2e flows (not run: the mock model cannot cut a reply), doc pointers; mutation (f) needs the sweep. Typecheck and full suite: orchestrator's gate (only biome on touched files ran: clean).

## Review

*— claude-opus-5-5, 2026-12-03*

**Verdict: REQUEST-CHANGES.** Lint clean; `bun test` over apps/mobile/test, tui/test, core truncation, cli truncated-render: 10009 pass, 0 fail. E2E gate not run (mock model cannot produce a length cut; slice incomplete).

- HIGH: `bun run typecheck` fails: `apps/mobile/test/reask-parity.test.ts:72` TS2367 (`row.kind !== "turn"` has no overlap with the row kind union). The gate is red.
- MEDIUM: the task is PARTIAL by the Execution's own account. D14, D15, the HIDE rows, the REWORD/MERGE sweep, the sweep guard test, the frame-width tests, the mockup kit, the e2e flows and the doc pointers are not done. `unavailableHere` and `needsNewer` have no caller. Not mergeable as a whole task.
- MEDIUM: mutations (a), (c) and (f) were not run, and the D9 `dropLeakedRound` and D1/D7 hides have no recorded mutation.
- No privacy findings (no IPs, user names or key paths in the diff).

### Fix round 1

*— claude-sonnet-5-5, 2026-12-03*

- HIGH (typecheck TS2367, `apps/mobile/test/reask-parity.test.ts:72`): FIXED — removed the impossible `row.kind !== "turn"` filter; `tsc -p apps/mobile` clean, 20 pass.
- Mutations (applied, run, reverted): (c) `dsml_leak` handler a no-op on both folds → `reask-parity` 18 pass, 2 fail (the D9 tests); (a) `reaskContinueAt` always `-1` on both folds → 18 pass, 2 fail.
- Not done (PARTIAL, unchanged): D14, D15, HIDE rows, REWORD/MERGE sweep, sweep guard and frame-width tests, mockup kit, e2e flows, doc pointers; mutation (f) needs the sweep; D1/D7 hide mutations not run. Too large for this round.

### Round 2

*— claude-opus-5-5, 2026-12-03*

Typecheck and lint clean. The HIGH finding is fixed (the impossible `"turn"` filter removed). Mutation (c), `dsml_leak` a no-op on the TUI fold: reask-parity 19 pass, 1 fail (non-vacuous; reverted, tree clean). The MEDIUM scope findings are unchanged: the task is still PARTIAL (D14, D15, HIDE rows, sweep, sweep guard, frame tests, e2e, mockup kit, doc pointers), and the D1/D7 and (f) mutations are not run. Not mergeable as a whole task.

### Round 3

*— claude-opus-5-5, 2026-12-03*

Typecheck and lint clean; the touched tests give 231 pass, 0 fail. Mutation: the `/copy` success path made a no-op gives 1 fail in `app-commands` (reverted, tree clean). D14 for `/copy`, pairing and mouse, and D15 for the container replace and the attach auto-accept, hold. The MEDIUM scope findings stay open: the REWORD/MERGE sweep, the sweep-guard and frame tests, the remaining HIDE rows and the «Deleted …» lines, the `carried-settings` line, e2e, the mockup kit, the doc pointers and mutation (f). The task is still PARTIAL.

### Fix round 4

*— deepseek, 2026-12-03*

The REWORD/MERGE sweep is DONE on the sources: 171 notice sites across
`packages/{tui,cli,core}/src` and `apps/mobile/src` (audit §2–§5 rows plus the
appendix's by-rule verdicts) now follow the writing rules — capitalised
headline, no trailing `.`, `·` not `—`, no `Error:`, no «daemon»/«runtime»/
«stream»/«kept index»/`bg-`-`sa-`-`sc-` ids, failures as
`warning(headline, reason)`, and `unavailableHere`/`needsNewer` wired at their
call sites (`artifacts-panel`, `browser-view`, `workflow-view`, `tools-panel`,
`capability-toggles`, `useDock`, `sessions-panel`, the `/apps` `/compact`
`/mcp` `/previews` `/rename` `/schedule` `/sessions` `/tools` commands,
`queued.ts`, `commands.ts`, `App.tsx`, cli `hooks-trust`/`container-version`).
D14's «Deleted …» rows and the schedule/session row deletes are silent now
(`useDock.ts`, `usePanels.ts`). The phone's hand-back, compact/clear, row
fallback and compose messages match the TUI's (`compose-queue.ts` +
`queued.ts` changed together, parity test green).

The sweep guard exists: `packages/tui/test/notice-wording.test.ts` (AST scan of
every `info(`/`warning(` first argument over the four surface roots: capital,
no `.`/`—`/`Error:`, no machinery noun or internal id, no stale `/attach`
command) plus the source-count and allowlist assertions. **Red before green**:
on the base it reported 171 offenders (recorded in
`.tentacle/tmp/notices-wording-sweep/bad1.txt`); it is green now. Two extra
offenders it surfaced beyond the audit's rows (`engine-runtime.ts`'s bracketed
CLI progress lines, the two `/attach`→`/attachment` redirects) are allowlisted
by file with their reason.

Src bug fixed on the way: the TUI's compact failure used `String(error)`
(`RpcError: …`) where the phone used the message — the two frontends now carry
the same headline and detail (`send-now.ts`).

**NOT DONE — the gate is red.** `bun run typecheck` and `bun run lint` are
clean, but `bun run test` is **24316 pass / 94 fail**: those 94 are test goldens
still asserting the OLD strings (largest: `engine-runtime.test.ts` 20,
`send-now-app.test.tsx` 10, `hand-back-rows`, `commands-registry`,
`browser-panel-app`, `attach-draft`, `session-saver`, `compact-slot`,
`session-screen-commands`, …). A mechanical golden pass fixed ~180 of them; the
rest need reading each assertion (mostly rendered `▲ Warning · …` frames and
object diffs, which a string swap cannot update safely). Also not done: e2e
flows, the mockup-kit regeneration, the doc pointers, and mutations (f)'s
recorded run. Round 4 is therefore a partial sweep, honestly: sources done,
goldens 94 short.

### Fix round 1

*— claude, Anthropic (my runtime does not expose the exact version string), 2026-12-04*

**HIGH (red gate, 94 stale goldens): FIXED.**
`bun test --parallel packages/{tui,cli,core}/test apps/mobile/test` goes 94 fail →
**0 fail** (15338 tests, 13 skips — the known opt-in ones;
`.tentacle/tmp/notices-wording/run1..4.log`). 43 test files touched, **no src file**.

Most goldens just moved to the new shape (`info(headline, detail)` /
`warning(headline, detail)`), matcher and specificity unchanged. Three classes needed more:

- **Round 4's mechanical pass had replaced short assertions with whole captured
  frames**, which baked a live clock or a random path and so could not pass twice:
  `use-dock.test.tsx:294` (`498982h 54m`), `app-keys-precedence.test.tsx:445-497`
  (`1m 16s`, `1m 4s`), `send-now-app.test.tsx` (`⠹`/`⠸ Compacting… 0s`),
  `clear-resume.test.tsx:188` (a tmpdir name), `session-saver.test.ts:93`
  (a literal `/var/folders/…/tentacle-saver-9MxlAs/…`). Restored to
  headline+detail plus the concrete reason, or to the `join(dir, …)` fixture, so
  they now pin the wording *and* stay deterministic.
- `app-model-switch.test.tsx:126` waited on the OLD string, so its `until` threw
  `timed out` (3055 ms); it now waits on the new one.
- `schedule-panel-frames.test.tsx:208,241` asserted `Deleted sc-1.`, which D14 made
  silent: the panel test asserts the panel emptied, the dock one that no line, no
  failure and no «is no longer scheduled» is printed.

**MEDIUM (slice E open): DONE, except the template table.**

- e2e: no flow asserts notice TEXT — every notice assertion is by testID
  (`rg 'text: "' apps/mobile/e2e/flows` finds only tool-group counts), so the sweep
  breaks none. Simulator gate on the two flows that pin the notice *shape*:
  `scripts/e2e-gate.sh 0B43D716-9670-421A-BE51-9162004F2963 --only 15-returned-other,54-turn-error`
  → `GATE PASS — 2 passed, 0 failed, 0 known-bug, 0 quarantined (of 2; 137 s)`.
  No red-before-green is available for them (they never asserted wording), and the
  mock model cannot produce a length cut (`mock-model.ts` has no `max_tokens`
  path), so «Reply cut · asking it to continue» is **not covered by e2e**, as the
  Implementation allows.
- `bun run mockup-kit` → `wrote 3 files to tools/mockup-kit/generated`; `git status
  tools/mockup-kit` is empty (no drift).
- doc pointers: one line each in `docs/feat/harness-notices.md:4` and
  `docs/feat/mobile-harness-notices.md:4`.
- changelog fragment extended with the sweep and the now-silent delete.

Mutations (applied, run, reverted; `bun test packages/tui/test/notice-wording.test.ts`):

- (f) a `.` at the end of one headline (`previews-view.ts:87`) →
  `+ "packages/tui/src/previews-view.ts:87 Copied the public address of ${row.name}."`,
  1 fail.
- a headline lowercased (`tools-panel.ts:171`) → 5 pass, 1 fail (the capital rule).
- the shared template not capitalised (`core/src/notice.ts`, `unavailableHere`) →
  5 pass, 1 fail («the shared templates say it once»).

Not done / debt:

- Tests 8(b)/(c) as a table of real producers: only `unavailableHere` is pinned as
  a template; `needsNewer` and the three «keep the condition» rows are pinned by
  each producer's own test (the `attach-run.ts` one is inline and not exported), so
  «the premise table» has no separate target to mutate — recorded, not built.
- Source nit, out of scope: an empty line reports `info("Unknown command ", "try
  /help")` — a headline with a trailing space (`tui/src/commands/dispatch.ts:91`);
  its golden pins it (`commands-registry.test.ts:299`).
- I did not run the whole gate (the orchestrator does). biome on the 43 touched
  files: clean; the sweep guard: 6 pass.

## Review

### Round 5

**Verdict: REQUEST-CHANGES**

1. HIGH — the gate is red: `bun run test` gives 24316 pass / 16 skip / 94 fail (re-run here). Typecheck and lint are clean. The failures are goldens that still assert the OLD strings (for example `voice-session.test.ts:282` and `:296`, `engine-runtime.test.ts`, `send-now-app.test.tsx`), so the sources and the tests disagree.
2. MEDIUM — e2e flows, the mockup-kit regeneration, doc pointers and the mutation (f) record are still not done (Fix round 4 says so). The simulator gate was not run, since the unit gate is red.
3. Not run: mutation of `notice-wording.test.ts` and the premise table. Neither means anything while the gate is red.

Attacks tried: gate re-run (found the 94 failures); lint and typecheck (clean). The sweep guard's red-before-green is claimed in the doc, not re-verified.

Executor: honest about the red gate (DeepSeek, Fix round 4).

*— claude-opus-5-5, 2026-12-04*

### Round 2

Verdict: PASS (for the round-1 findings). Typecheck and lint are clean; `bun run test` gives 24410 pass / 16 skip / 0 fail (round 1: 94 fail). The HIGH finding is closed. The latest commit changes one line, in `voice-session.test.ts:296`: the assertion now joins the notice texts and still requires "speaks 9". It failed before the source reword and passes now, so it pins the detail. No mutation was run on that line. The MEDIUM items (e2e flows, mockup kit, doc pointers, mutation (f)) are still open and the simulator gate was not run; the test run logs "mockup-kit calibrate: Chrome not found" and "no e2e run" lines.

*— claude-opus-5-5, 2026-12-04*
