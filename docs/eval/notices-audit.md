# eval/notices-audit — Every system line tentacle writes: keep, hide, reword, merge

> **Status:** context · review (verdict) — waiting for the owner's answers
> **Branch:** none (an eval, committed directly to `main` on the owner's OK)
> **Size:** — · **Blast:** nil (no code) · **Suited:** —
> **Changelog:** none

## Context

*— claude-opus-5-5, 2026-12-02*

**The question.** A "system line" is text that tentacle itself writes in the
chat (not the person, not the model). Which ones should stay, which should go,
and how should the rest read? The owner wants less clutter.

**Already decided** (`.tentacle/mockups/notices-no-glyph/OWNER-DECISIONS.md`):

- **D1:** «history repaired for the model…» is not shown.
- **D2:** info = grey text with no `◇`; warning = `Warning · <text>` with no `▲`.
  D2 arrived after this task was written. So the mockup uses variant A as final,
  and B, C and D are no longer open.

**Assumption.** Two words in the request were blank. I read them as `dsml_leak`
(in the hide list) and `unsupported` (the «update tentacle» notice).

**What was read.** Line numbers are found by a script at `ca499ebf`, not typed.

| | Count |
|---|---|
| Rows judged by hand (tables below) | 121 |
| — KEEP as is, or nearly | 4 |
| — REWORD (kept, new words or new level) | 86 |
| — MERGE (several lines become one) | 13 |
| — HIDE | 18 |
| Other strings, classified by a rule (appendix) | 119 |

A hand row can stand for several variants (for example, 7 permission replies).
The sweep reads string literals only. A text built in another function can
escape it, so the appendix is near-complete, not proven complete.

**Mockup:** `.tentacle/mockups/notices-audit/index.html` (gitignored).

### Repro

`bun .tentacle/tmp/notices-audit/repro.ts` from the repo root, 2026-12-02.

```ts
// notices-audit repro: each claim of the eval, proved by the real functions.
const W = "../../..";
const S = await import(`${W}/packages/tui/src/state.ts`);
const { serverWindowNotice } = await import(`${W}/packages/tui/src/context-window-view.ts`);
const { remoteChangeNotices } = await import(`${W}/packages/tui/src/capability-toggles.ts`);
const { messagesToItems } = await import(`${W}/packages/tui/src/resume.ts`);
const { WORKFLOW_DETAIL_UNSUPPORTED } = await import(`${W}/packages/tui/src/workflow-view.ts`);
const { linkOpenStep } = await import(`${W}/packages/tui/src/links.ts`);
const { closedNotice } = await import(`${W}/packages/tui/src/turn-feed.ts`);
const { renameFailedNotice } = await import(`${W}/packages/tui/src/commands.ts`);
const { stoppedNotice } = await import(`${W}/packages/tui/src/link-status.ts`);
const { DSML_REASK_NOTE } = await import(`${W}/packages/core/src/dsml.ts`);
const M = await import(`${W}/apps/mobile/src/transcript.ts`);
const { turnOutcome } = await import(`${W}/apps/mobile/src/session-feed.ts`);
const { returnedNotice } = await import(`${W}/apps/mobile/src/compose-queue.ts`);

const st = { items: [], running: false } as never;
const kind = (t: string, l?: "warn" | "ring") => {
  const it = S.pushNoticeItem(st, t, l).items.at(-1) as { kind: string; level?: string; notice?: boolean };
  return `${it.kind}${it.notice ? "(command reply, drawn like the model)" : ""}${it.level ? ` level=${it.level}` : ""}`;
};
console.log("1 window, pushed as warn →", kind(serverWindowNotice({ configured: 200000, server: 32000, effective: 32000 }), "warn"));
console.log("2 failed turn →", JSON.stringify(S.failTurn(st, "Error: boom", 0).items.at(-1)));
console.log("3 dsml_leak shown to the person →", DSML_REASK_NOTE);
const caps = (off: string[]) => ({ disabledMcp: off, disabledSkills: [], disabledTools: [] }) as never;
for (const t of remoteChangeNotices(caps([]), caps(["github"]), "iPhone", [])) console.log("4 caps change →", kind(t), "·", t);
console.log("5 workflow detail unsupported →", kind(WORKFLOW_DETAIL_UNSUPPORTED));
const link = linkOpenStep("https://x.dev", undefined);
console.log("6 link, no opener →", kind(link.text), "·", link.text);
console.log("7 levels: rename failed →", kind(renameFailedNotice(new Error("x"))), "· link stopped →", stoppedNotice({ state: "stopped", reason: "version skew" } as never));
console.log("8 closed, session row →", S.harnessNoticeOf(closedNotice("closed", true)));
const note = {
  role: "user",
  content: '[background] job bg-3 (`bun test`) exited with exit code 0. Read its output with shell_output({ job_id: "bg-3" }) if relevant.',
  note: { kind: "background_exit", id: "bg-3" },
};
console.log("9 job end, TUI live →", S.backgroundExitNotice("bg-3", { label: "tests", note: "Run the tests" }, "exited", 0).text);
console.log("  job end, TUI after --resume →", (messagesToItems([note] as never)[0] as { text: string }).text);
const ev = M.apply(M.initialState, { type: "background_exit", jobId: "bg-3", command: "bun test", status: "exited", exitCode: 0 } as never);
console.log("  job end, phone live → rows:", ev.rows.length);
const re = M.apply(M.initialState, { type: "history", reason: null, messages: [note] } as never);
console.log("  job end, phone after reload →", (re.rows[0] as { text: string }).text);
console.log("10 phone outcomes a stream can produce →", turnOutcome({ ended: false, threw: true }), turnOutcome({ ended: false }), turnOutcome({ ended: true, reason: "end_turn" }), turnOutcome({ ended: true, reason: "cancelled" }), turnOutcome({ ended: true, reason: "error" } as never));
const lost = M.apply(M.apply(M.initialState, { type: "turn_started", turnId: "t", own: true } as never), { type: "turn_ended", outcome: turnOutcome({ ended: false, threw: true }) } as never);
console.log("   so a model error on the phone reads →", (lost.rows[0] as { text: string }).text);
console.log("11 phone banner, raw →", returnedNotice(1, "failed", false));
console.log("12 TUI bare text twins →", kind("Nothing on that row."), "|", kind("That one has no web link: paired devices only."), "|", kind("No app on that row."));
```

Output:

```
1 window, pushed as warn → assistant(command reply, drawn like the model)
2 failed turn → {"kind":"assistant","text":"⚠ Error: boom"}
3 dsml_leak shown to the person → Your reply was not an answer: it contained a tool call written as DSML text, which cannot be executed. Use the tool-calling mechanism, or answer in prose.
4 caps change → assistant(command reply, drawn like the model) · MCP server github turned off on iPhone · applies to the next model call
5 workflow detail unsupported → assistant(command reply, drawn like the model)
6 link, no opener → assistant(command reply, drawn like the model) · No link opener in this session.
7 levels: rename failed → notice · link stopped → Link stopped: version skew
8 closed, session row → this session was closed on another device — what you type next starts a new session (/sessions to reopen it)
9 job end, TUI live → background job · tests · Run the tests · exited (code 0)
  job end, TUI after --resume → [background] job bg-3 (`bun test`) exited with exit code 0. Read its output with shell_output({ job_id: "bg-3" }) if relevant.
  job end, phone live → rows: 0
  job end, phone after reload → [background] job bg-3 (`bun test`) exited with exit code 0. Read its output with shell_output({ job_id: "bg-3" }) if relevant.
10 phone outcomes a stream can produce → lost interrupted ended cancelled ended
   so a model error on the phone reads → that turn's stream was lost — what reached the phone is shown
11 phone banner, raw → _The turn ended early: your queued message is back in the input_
12 TUI bare text twins → assistant(command reply, drawn like the model) | assistant(command reply, drawn like the model) | assistant(command reply, drawn like the model)
```

### Inventory

How to read it. **Level** is what the code does today. «as a model reply ●»
means the line looks as if the model wrote it. «info + baked ⚠» means a grey
line with a ⚠ typed inside its text. A proposed line that starts with
**Warning** is a warning; the others are info. «Mac» = terminal.

#### 1 · The model and the turn

| Where | Text today | Trigger | Level | Seen on | Verdict | Proposed | Note |
|---|---|---|---|---|---|---|---|
| `core/truncation.ts:55` | the reply was cut at the model's output limit — this answer is incomplete | reply hit the output limit, no retry left | warn | both, same | **REWORD** | **Warning** · Reply cut at the output limit · answer incomplete |  |
| `core/truncation.ts:57` | …the same + «; asking it to continue» | same, a retry is running | warn | both, same | **REWORD** | Reply cut at the output limit · asking it to continue | It says «incomplete» while it is still being completed. `reaskContinueAt` (tui/state.ts, mobile/transcript.ts) matches this suffix: replace it with a typed field first |
| `core/truncation.ts:51` | the reply was cut … — asked it to continue, cut again; this answer is incomplete | the retry was cut too | warn | both, same | **REWORD** | **Warning** · Reply cut twice at the output limit · answer incomplete |  |
| `core/truncation.ts:56` | the model returned nothing: it hit its output limit before writing anything | all the output went to thinking | warn | both, same | **REWORD** | **Warning** · Empty reply · output limit reached |  |
| `core/truncation.ts:52` | …and was cut again when asked to continue — nothing was produced | same, after the retry | warn | both, same | **REWORD** | **Warning** · Empty reply · output limit reached twice |  |
| `core/truncation.ts:46` | the model's stream was cut before it finished — this answer is incomplete | the connection to the model dropped | warn | both, same | **MERGE** | **Warning** · Connection to the model dropped · answer incomplete | The same turn then also fails with «the model's stream was cut before the reply finished…»: one event, two lines |
| `core/truncation.ts:63` | the model returned an empty reply and did not continue when asked — nothing was produced for this turn (check the model's context window and the server's logs) | empty reply after the retry | warn | both, same | **REWORD** | **Warning** · Empty reply · retry failed | The advice in brackets goes to the full text on tap / logs |
| `core/history-validity.ts:300` | history repaired for the model: 1 unanswered tool call — the saved session is unchanged | a broken history was fixed before sending | info | both, same | **HIDE** | — | Owner D1. Keep the event; `tentacle -p` (cli/render.ts) still prints it on stderr |
| `core/dsml.ts:52` | Your reply was not an answer: it contained a tool call written as DSML text… | the model wrote a tool call as text | info | both, same | **HIDE** | — | The text is written FOR the model. Hide it only together with the leaked text, which has already streamed (Q3). Until then: «Reply discarded · asking the model again» |
| `agent/hooks.ts:273` | [hook turn_start] update the changelog | a user hook injected a note | info | both, same | **REWORD** | Hook · update the changelog | Visible by owner R1. Only the display changes; the model keeps the bracketed prefix |
| `tui/state.ts:888` | the daemon uses features newer than this client (`kind`): update tentacle | unknown update kind, once per kind | info | Mac | **REWORD** | Something new can't be shown here · update tentacle | Once per SESSION, not per kind; the kind goes to the log |
| `mobile/transcript.ts:169` | …the same text | same | info | phone | **REWORD** | Something new can't be shown here · update the app | «update tentacle» is wrong on a phone |
| `tui/state.ts:468` | ● ⚠ Error: could not connect to the model endpoint (ECONNREFUSED) | the turn failed | **as a model reply ●** | Mac | **REWORD** | **Warning** · Could not connect to the model endpoint (ECONNREFUSED) | Drawn like a sentence of the model (●). Drop «⚠» and «Error:» |
| `mobile/session-feed.ts:65` | that turn's stream was lost — what reached the phone is shown | ANY failed turn, also a plain model error | warn | phone | **REWORD** | **Warning** · Could not connect to the model endpoint (ECONNREFUSED) | BUG: the real error is thrown away; `failed` is never produced |
| `mobile/transcript.ts:176` | that turn's stream was lost — what reached the phone is shown | the link really dropped mid-turn | warn | phone | **REWORD** | **Warning** · Connection lost mid-reply · showing what arrived |  |
| `mobile/transcript.ts:173` | that turn was interrupted before it finished | turn cut short, seen after reload | info | phone | **REWORD** | Stopped before it finished |  |
| `core/compaction-view.ts:41` | ── compacted · ctx 182k → ~9k ── | compaction done | separator | both, same | **KEEP** | ── compacted · ctx 182k → ~9k ── | Already one voice on both |
| `tui/resume.ts:22` | ↻ context reset by the model | the model reset its own context | separator | both, same | **KEEP** | ↻ context reset by the model |  |
| `tui/hop-wake.ts:35` | auto-continue paused after 3 moves — send a message to continue | 3 moves with no human message | info | Mac | **REWORD** | Paused after 3 moves · send a message to continue |  |

#### 2 · Background work and sub-agents

| Where | Text today | Trigger | Level | Seen on | Verdict | Proposed | Note |
|---|---|---|---|---|---|---|---|
| `tui/state.ts:288` | background job · job #3 · bun test · exited (code 1) | a background job ended (live) | info | Mac | **REWORD** | **Warning** · Background job failed (code 1) · bun test | Success: «Background job done · bun test» (info). Failure is info today |
| `tui/state.ts:281` | sub-agent · agent #1 · fix-tests · finished · 6 tool uses — the agent gets its report at its next step | a sub-agent ended (live) | info | Mac | **REWORD** | Sub-agent finished · fix-tests | Failure: «Sub-agent failed · fix-tests» (warn). The tail explains our plumbing |
| `tui/resume.ts:48` | [background] job bg-3 (`bun test`) exited with exit code 0. Read its output with shell_output({ job_id: "bg-3" }) if relevant. | the same end, after a reload | info | Mac | **MERGE** | Background job done · bun test | A prompt for the model, with an id. Must read like the live line |
| `mobile/transcript-history.ts:80` | …the same raw text; LIVE the phone shows nothing | same | info | phone | **MERGE** | Background job done · bun test | One event, three stories today |
| `tui/resume.ts:156` | (a whole tool result, as a notice) | a result whose call is missing | info | both, same | **HIDE** | — | Goes to logs; nothing to do |
| `tui/subagent-notify.ts:38` | fix-tests → agent: … | a sub-agent wrote to the agent | info | Mac | **REWORD** | fix-tests to agent · … |  |
| `tui/subagent-notify.ts:61` | → fix-tests  …  · fix-tests reads it at its next step · the agent is told next turn | you wrote to a sub-agent | info | Mac | **REWORD** | You to fix-tests · … |  |
| `tui/useDock.ts:474` | Nothing is running in the background. | the stop key with no job | info | Mac | **KEEP** | Nothing is running in the background | Only the final period goes |
| `tui/useDock.ts:507` | this session's runtime cannot write to sub-agents | write refused | info | Mac | **MERGE** | Writing to sub-agents isn't available here |  |
| `tui/App.tsx:1453` | this session cannot show a job's output (older daemon) | refused | info | Mac | **MERGE** | Job output needs a newer tentacle on that computer |  |
| `tui/schedule-view.ts:337` | Schedule sc-1 is no longer scheduled. | a schedule left the list: also when a one-shot simply ran | info | Mac | **HIDE** | — | The fired-wake row (◷) already says it; shows an id |
| `tui/schedule-view.ts:335` | Schedule sc-1 expired. | a schedule expired | info | Mac | **REWORD** | Schedule expired · &lt;its text&gt; | Id out, what it was in |
| `tui/useDock.ts:563` | Deleted sc-1. | you deleted a schedule | info | Mac | **HIDE** | — | The row disappears under your cursor |
| `cli/attach-notice.ts:27` | 2 background jobs ended while you were away. | attach | info | Mac | **REWORD** | 2 background jobs ended while you were away |  |
| `tui/workflow-view.ts:46` | this daemon cannot show a step's prompt (update tentacle) | older computer | **as a model reply ●** | Mac | **MERGE** | Step details need a newer tentacle on that computer |  |

#### 3 · Session, link, other devices

| Where | Text today | Trigger | Level | Seen on | Verdict | Proposed | Note |
|---|---|---|---|---|---|---|---|
| `tui/context-window-view.ts:48` | ● Server context is 32k (config says 200k) · using 32k | server window smaller than config; once per session | **as a model reply ●** | Mac | **HIDE** | — | /context already says it and the meter shows /32k. Reverses owner Q3 of context-exhaustion (Q2) |
| `tui/App.tsx:922` | auto-accept turned on from iPhone | another device flipped it | info | Mac | **REWORD** | Auto-accept on · from iPhone | Phone shows nothing (Q6) |
| `tui/capability-toggles.ts:350` | ● MCP server github turned off on iPhone · applies to the next model call | another device flipped a switch | **as a model reply ●** | Mac | **REWORD** | MCP server github off · from iPhone | Drawn as a model reply today |
| `tui/link-status.ts:74` | Link stopped: version skew | the link gave up | info | Mac | **REWORD** | **Warning** · Connection stopped · different tentacle versions | A failure, and info today |
| `tui/turn-feed.ts:120` | this session was closed on another device — what you type next starts a new session (/sessions to reopen it) | closed elsewhere | info | Mac | **REWORD** | Closed on another device · your next message starts a new session | «deleted» and «gone» follow the same shape |
| `cli/local-runtime.ts:1471` | ⚠ …deleted from another device… | deleted elsewhere | info + baked ⚠ | Mac | **MERGE** | Deleted on another device · your next message starts a new session | turn-feed.ts says the same event again: two lines |
| `mobile/transcript.ts:185` | this session was closed on another device | same | info | phone | **HIDE** | — | The banner (session-view.ts) already says it, and it stays in view |
| `mobile/transcript.ts:181` | this session ended on the daemon while the link was down | same | info | phone | **HIDE** | — | Banner |
| `tui/turn-feed.ts:125` | another device started a turn — your message is back in the input (Enter now queues it) | lost the race | info | Mac | **REWORD** | Another device started a turn · your message is back in the input |  |
| `tui/turn-feed.ts:133` | a background layout failed: … | internal error | info | Mac | **HIDE** | — | Nothing to do: log |
| `cli/local-runtime.ts:1449` | ⚠ The daemon lost the session while the link was down; it was restored without your last turn (no longer in the model's context, and not saved). | daemon restarted mid-turn | info + baked ⚠ | Mac | **REWORD** | **Warning** · Your last turn was lost · tentacle restarted while it ran |  |
| `cli/session-saver.ts:60` | ⚠ Session 3f2a91c0 not saved — no space left on device. The conversation continues; tentacle retries after the next turn. | save failed | info + baked ⚠ | Mac | **REWORD** | **Warning** · Session not saved · no space left on device · retrying after the next turn |  |
| `cli/session-saver.ts:53` | Session 3f2a91c0 saved again. | save works again | info | Mac | **REWORD** | Session saved again |  |
| `cli/session-saver.ts:172` | ⚠ Session 3f2a91c0: the daemon's history diverged from this copy (…) — this copy saved aside in &lt;file&gt; | two copies differ | info + baked ⚠ | Mac | **REWORD** | **Warning** · Two copies of this session differed · the other is kept in &lt;file&gt; |  |
| `cli/local-runtime.ts:583` | ⚠ the artifacts this session presents are not being saved on this laptop (…) | save failed | info + baked ⚠ | Mac | **REWORD** | **Warning** · Artifacts not saved · &lt;error&gt; |  |
| `cli/laptop-blobs.ts:89` | ⚠ image … could not be saved on this laptop — after a restart the model will see it as unavailable (…) | save failed | info + baked ⚠ | Mac | **REWORD** | **Warning** · Image not saved · &lt;error&gt; |  |
| `cli/session-resume.ts:148` | ⚠ Skipped 2 unreadable session file(s): … | start of --resume | info + baked ⚠ | Mac | **REWORD** | **Warning** · Skipped 2 session files that could not be read |  |
| `cli/tui-sessions.ts:106` | ⚠ Session 3f2a91c0: … — that content was saved aside in &lt;file&gt; | unreadable file | info + baked ⚠ | Mac | **REWORD** | **Warning** · Part of this session is kept in &lt;file&gt; · &lt;reason&gt; |  |
| `cli/kept-index.ts:138` | ⚠ Could not record this conversation in the kept index (…): a later attach will start a new one. | index write failed | info + baked ⚠ | Mac | **REWORD** | **Warning** · A later attach won't find this chat · &lt;error&gt; | Never say «kept index» |
| `cli/shared-auto-accept.ts:125` | ⚠ auto-accept on only in this terminal: the shared state could not be written (…) | write failed | info + baked ⚠ | Mac | **REWORD** | **Warning** · Auto-accept changed only in this terminal · &lt;error&gt; |  |
| `cli/attach-run.ts:488` | ⚠ The run's state file could not be written; `tentacle ps` may show it wrong. | write failed | info + baked ⚠ | Mac | **HIDE** | — | Nothing to do: log |
| `cli/attach-run.ts:518` | auto-accept on (Shift+Tab to turn it off) | attach | info | Mac | **HIDE** | — | The status bar says it on the same screen |
| `cli/attach-run.ts:505` | Quitting removes the pod if no other session is in use, a running turn stops. | attach of a --rm run | info | Mac | **REWORD** | Quitting deletes this pod, unless another session uses it | Keep: it warns before a deletion, with its condition |
| `cli/attach-run.ts:454` | The pod no longer has session X… | attach | info | Mac | **REWORD** | That session is gone from the pod · starting a new one |  |
| `cli/container-version.ts:153` | replaced the container's tentacle X with Y… | tentacle updated itself in the container | info | Mac | **HIDE** | — | It worked: log only |
| `cli/container-version.ts:146` | ⚠ the container has tentacle 0.11, this laptop 0.12; replacing it failed: … — continuing with… | that update failed | info + baked ⚠ | Mac | **REWORD** | **Warning** · Couldn't update tentacle in the container · &lt;error&gt; |  |
| `cli/pod-resident.ts:746` | ⚠ X already runs a tentacle resident 0.11…: this attach joins it (a protocol mismatch is still refused). If it runs from… | attach, pod on another version | info + baked ⚠ | Mac | **REWORD** | This pod runs tentacle 0.11, this computer 0.12 | The flag advice goes to the docs |
| `cli/workspace-mount.ts:1247` | This container mounts X; you are in Y. | wrong folder | info | Mac | **REWORD** | **Warning** · This container works on X, not on this folder | The mistake can cost work: warn |
| `cli/carried-settings.ts:438` | Container config: … / Session settings: {…} | run/attach | info | Mac | **HIDE** | — | To /settings |
| `cli/settings-view.ts:231` | Session settings changed by another terminal: … | other terminal | info | Mac | **REWORD** | Settings changed in another terminal |  |
| `cli/hop-targets.ts:353` | started the daemon (pid 4242, port 4001 · log …) — it keeps running after you quit | first /remote-control | info | Mac | **REWORD** | Background service started · it keeps running after you quit | pid, port and log go to `tentacle status` |
| `tui/remote-control-view.ts:56` | ○ remote control on · live on your phone | /remote-control | ring ○ | Mac | **REWORD** | Remote control on · live on your phone | No ring (asked in notices-no-glyph) |
| `tui/remote-control-view.ts:61` | ○ off · local again | /remote-control off | ring ○ | Mac | **REWORD** | Remote control off · local again |  |
| `tui/hop-status.ts:86` | Moved to X — continuing (auto-accept on). | move done | info | Mac | **REWORD** | Moved to X · continuing | Second form: «Moved to X · send a message to continue» |
| `tui/hop-status.ts:108` | not moved: … | move failed | info | Mac | **REWORD** | **Warning** · Not moved · &lt;reason&gt; |  |
| `tui/hop-command.ts:393` | Move queued: it starts when the turn ends and the queued messages have run. | /move in a turn | info | Mac | **REWORD** | Move queued · starts when this turn ends |  |
| `mobile/session-view.ts:334` | This session was closed from another device (banner) | closed elsewhere | banner | phone | **REWORD** | Closed on another device | Banner: same words as the terminal («on», not «from») |

#### 4 · Clear, compact, queue, send now

| Where | Text today | Trigger | Level | Seen on | Verdict | Proposed | Note |
|---|---|---|---|---|---|---|---|
| `tui/clear-command.ts:87` | Conversation cleared — a fresh chat in this session | /clear | info | Mac | **REWORD** | Chat cleared | Same words as the phone |
| `mobile/compact-slot.ts:119` | chat cleared — the earlier chat is kept as an archived session | Clear | info | phone | **REWORD** | Chat cleared · the earlier one is in Archived |  |
| `tui/clear-command.ts:77` | the conversation was cleared on another device | other device | info | Mac | **REWORD** | Chat cleared on another device |  |
| `tui/clear-command.ts:47` | /clear did nothing: the daemon held no chat for this session to reset — your messages are unchanged | nothing there | info | Mac | **REWORD** | Nothing to clear |  |
| `tui/clear-command.ts:61` | /clear failed: … — still in this session | failed | info | Mac | **REWORD** | **Warning** · Couldn't clear · &lt;error&gt; |  |
| `tui/clear-command.ts:72` | /clear: no answer — the screen follows the daemon when the link is back | link down | info | Mac | **REWORD** | **Warning** · Couldn't clear · no connection |  |
| `mobile/compact-slot.ts:114` | Couldn't clear: … | failed | warn | phone | **REWORD** | **Warning** · Couldn't clear · &lt;error&gt; |  |
| `tui/send-now.ts:169` | Compact failed: Error: … | failed | warn | Mac | **REWORD** | **Warning** · Couldn't compact · &lt;error&gt; | `String(error)` adds «Error: » to the text |
| `mobile/compact-slot.ts:49` | Compact failed: another device is compacting | failed | warn | phone | **REWORD** | **Warning** · Couldn't compact · another device is compacting |  |
| `mobile/compact-slot.ts:50` | compaction cancelled | you cancelled | info | phone | **REWORD** | Compaction cancelled |  |
| `tui/send-now.ts:168` | Compaction cancelled — sending now. | send now | info | Mac | **REWORD** | Compaction cancelled · sending now |  |
| `tui/send-now.ts:223` | send-now: nothing to send — the daemon already has your queued messages | send now, empty | info | Mac | **HIDE** | — | Nothing changed for the person |
| `tui/send-now.ts:330` | this daemon can't send-now atomically — stopping the turn, then sending | older daemon | info | Mac | **HIDE** | — | The result is the same |
| `tui/useTurnDriver.ts:1242` | your queued messages are back in the input | turn cancelled | info | Mac | **KEEP** | Queued messages are back in the input |  |
| `tui/useTurnDriver.ts:1396` | message not queued: … | failed | info | Mac | **REWORD** | **Warning** · Message not queued · &lt;error&gt; |  |
| `tui/queued.ts:193` | already sent to the model — not taken back | ↑ too late | info | Mac | **REWORD** | Already sent · can't take it back |  |
| `tui/queued.ts:184` | this daemon can't cancel queued messages (older version) | older daemon | info | Mac | **MERGE** | Taking back messages needs a newer tentacle on that computer |  |
| `mobile/compose-queue.ts:328` | _The turn ended early: your queued message is back in the input_ (banner) | turn ended early | banner | phone | **REWORD** | Queued message is back in the input | BUG: the underscores are drawn |
| `mobile/session-screen-controller.ts:685` | the photos were not re-sent | retry with photos | info | phone | **REWORD** | **Warning** · Photos not sent again · attach them again | The message left without them |
| `tui/permission-reply.ts:384` | your reply … it is back in the input (7 variants) | reply to a permission not delivered | info | both, differ | **MERGE** | Reply not delivered · it is back in the input | Two lines, not one: where delivery is unknown, «Reply may not have arrived · it is back in the input». And «Request approved · your reply is back in the input» stays. The phone has 4 more variants |

#### 5 · Commands and panels (the answer to a key you pressed)

| Where | Text today | Trigger | Level | Seen on | Verdict | Proposed | Note |
|---|---|---|---|---|---|---|---|
| `tui/commands.ts:204` | Renamed: TEST | /rename | info | Mac | **REWORD** | Renamed · TEST |  |
| `tui/commands.ts:210` | Rename failed: … | failed | info | Mac | **REWORD** | **Warning** · Couldn't rename · &lt;error&gt; |  |
| `tui/commands/copy.ts:17` | Copied last reply to the clipboard. | /copy | info | Mac | **HIDE** | — | Status bar, like a mouse copy |
| `tui/commands/copy.ts:18` | Clipboard unavailable. | /copy failed | info | Mac | **REWORD** | **Warning** · Couldn't copy · no clipboard here |  |
| `tui/commands/save.ts:15` | Save failed: … | /save failed | info | Mac | **REWORD** | **Warning** · Couldn't save · &lt;error&gt; |  |
| `tui/commands/save.ts:14` | Saved transcript to &lt;path&gt; | /save | info | Mac | **REWORD** | Saved to &lt;path&gt; |  |
| `tui/model-switch.ts:76` | ● Model: `a` → `b` (for this session) | /model | **as a model reply ●** | Mac | **REWORD** | Model · b, for this session | Drawn as a model reply |
| `tui/commands/close.ts:15` | ▲ /close is now /quit: it ends this session and leaves | old command | warn | Mac | **REWORD** | /close is now /quit | /attach uses info, /exit and /close warn: one rule |
| `tui/commands/exit-gone.ts:14` | ▲ /exit is now /quit: it ends this session and leaves | old command | warn | Mac | **REWORD** | /exit is now /quit |  |
| `tui/commands/attach.ts:16` | /attach is now /attachment: … | old command | info | Mac | **REWORD** | /attach is now /attachment |  |
| `tui/commands/retry.ts:35` | retry sends the text only: attach the image again with /attach | /retry with an image | info | Mac | **REWORD** | Retry sends the text only · attach the image again with /attachment | Stale name: the command it suggests is gone |
| `tui/sessions-panel.ts:370` | This is the session you are in — /close it first. | delete on the current row | info | Mac | **REWORD** | You are in this session · /quit it first | Stale name |
| `tui/commands/dispatch.ts:90` | Unknown command: /x | typo | info | Mac | **REWORD** | Unknown command /x · try /help |  |
| `tui/commands/dispatch.ts:39` | Can't run /x while a turn is running — stop it first (esc). | busy | info | Mac | **REWORD** | /x can't run during a turn · stop it with esc |  |
| `tui/commands.ts:563` | This daemon doesn't support X (it predates it). | older computer | info | Mac | **MERGE** | X needs a newer tentacle on that computer | ~46 strings in ~10 phrasings become two templates: this one, and «X isn't available in this session» |
| `tui/artifacts-panel.ts:335` | This daemon can't show artifacts — it needs a newer tentacle. | older computer | info | Mac | **MERGE** | Artifacts need a newer tentacle on that computer |  |
| `tui/artifact-open.ts:244` | No artifact in this transcript — /artifacts lists the session's. | Ctrl+X Ctrl+O | **as a model reply ●** | Mac | **REWORD** | No artifact here · /artifacts lists them all | Drawn as a model reply |
| `tui/artifact-open.ts:250` | ● Couldn't open "title": … | open failed | **as a model reply ●** | Mac | **REWORD** | **Warning** · Couldn't open &lt;title&gt; · &lt;error&gt; | Drawn as a model reply |
| `tui/links.ts:361` | ● No link opener in this session. | link click | **as a model reply ●** | Mac | **MERGE** | Opening links isn't available in this session | Drawn as a model reply |
| `tui/links.ts:381` | ● Couldn't open &lt;url&gt;: … | link failed | **as a model reply ●** | Mac | **REWORD** | **Warning** · Couldn't open &lt;url&gt; · &lt;error&gt; | Drawn as a model reply |
| `tui/panels/apps.ts:56` | ● No app on that row. | key on an empty row | **as a model reply ●** | Mac | **HIDE** | — | Dimmed row is enough |
| `tui/panels/previews.ts:40` | ● Nothing on that row. | key on an empty row | **as a model reply ●** | Mac | **HIDE** | — | Same |
| `tui/panels/previews.ts:44` | ● That one has no web link: paired devices only. | open | **as a model reply ●** | Mac | **REWORD** | No web link · open it on a paired device | Drawn as a model reply |
| `tui/attach-refusal.ts:42` | ● cannot attach X: … | attachment refused | **as a model reply ●** | Mac | **REWORD** | **Warning** · Couldn't attach X · &lt;reason&gt; | Drawn as a model reply |
| `tui/voice-session.ts:384` | ● voice helper stopped (code 1); this dictation was lost — see &lt;configDir&gt;/voice/helper.log | helper crashed | **as a model reply ●** | Mac | **REWORD** | **Warning** · Dictation lost · the voice helper stopped | Prints «&lt;configDir&gt;» literally |
| `tui/voice-session.ts:624` | ● didn't catch anything — try again | empty dictation | **as a model reply ●** | Mac | **REWORD** | Didn't catch that · try again | Drawn as a model reply |
| `tui/pair-view.ts:135` | /pair is not available here — run `tentacle pair` in the project's folder on the computer that hosts it | /pair | info | Mac | **REWORD** | /pair isn't available here · run tentacle pair on the host computer |  |
| `tui/browser-view.ts:26` | No browser in this session. | /browser | info | Mac | **MERGE** | The browser isn't available in this session |  |
| `mobile/row-guard.ts:10` | couldn't display this item | a row crashed | info | phone | **REWORD** | **Warning** · Couldn't show this item |  |
| `tui/commands/copy.ts:13` | No assistant reply to copy. | /copy, nothing there | info | Mac | **REWORD** | No reply to copy |  |

**Not transcript lines, checked and left alone:** «Reconnecting…» (status bar on
the Mac, banner on the phone); a sub-agent's end inside its own tool row
(`subagent_end`); mouse copy (status bar); multi-line answers such as `/help`,
`/context`, `/model` and `/tokens`, which are answers to a question.

## Implementation

*(empty: an eval has no plan until it is promoted)*

## Execution

*(empty)*

## Review

*— claude-opus-5-5, 2026-12-02*

### Verdict

**Simplify, in this order: fix the bugs, then change the words.** Five defects
hide or distort real information. New words on top of them would not help.

### 1. The first pass, checked against the code

| Claim | Result |
|---|---|
| Hide «Server context is N…» | **Right, with three corrections.** It is Mac-only. `/context` already shows it (`context-window-view.ts:28`), so nothing has to move there. `tentacle doctor` does not exist (`TODO.md:39`). Hiding it reverses the owner's Q3 (`context-exhaustion.md:265`): question 2 |
| Hide `dsml_leak` | **Half right.** The text is a prompt for the model, so a person should not see it. But the wrong reply has already streamed to the screen (`openai-provider.ts`, the text goes out before the check). Hiding the line alone leaves gibberish unexplained: question 3 |
| Keep `truncated_reply`, `empty_turn` | **Confirmed.** Shorter words |
| Keep sub-agent failures | **Confirmed, wrong level.** Today info, on the Mac only, live only |
| Keep interrupted turn | **Confirmed** (phone) |
| Keep closed elsewhere | **Mac yes.** On the phone, hide the row: the banner already says it |
| Keep auto-accept from another device | **Confirmed.** Today Mac-only: question 6 |
| Keep hook notes | **Confirmed** (owner R1). The `[hook …]` prefix becomes «Hook ·» on screen only |
| Keep remote-control lines | **Confirmed.** The `○` goes if the owner agrees: question 10 |
| Reword `unsupported` | **Confirmed.** On the phone «update tentacle» is also wrong: it must say «update the app» |

### 2. Defects found

1. **The phone loses the real error.** A model error always reads «that turn's
   stream was lost» (repro 10). The `failed` result is never produced
   (`mobile/session-feed.ts:65`).
2. **At least 15 lines look like the model wrote them.** `pushNoticeItem`
   (`tui/state.ts:593`) recognises a system line only if it is wrapped in `_…_`.
   Any other text becomes a reply with ●, and its warning level is dropped
   (repro 1, 4, 5, 6, 12). A failed turn has the same look by another path
   (`state.ts:468`). The cure is a typed call, not more underscores.
3. **One job end, three stories** (repro 9): a line on the Mac live, a prompt for
   the model after a resume, nothing on the phone live.
4. **Failures are grey.** Failed jobs and sub-agents, rename, save, clipboard,
   «Link stopped». The host feed has no level at all, which is why 13 lines
   carry a typed ⚠.
5. **The phone banner shows literal underscores** (repro 11).

Smaller: two hints name commands that changed (`retry.ts:35` `/attach`,
`sessions-panel.ts:370` `/close`); `voice-session.ts:384` prints `<configDir>`;
the window line appears above the person's first message; «deleted elsewhere»,
a cut stream and «auto-accept on» are each said twice; «asking it to continue»
says «incomplete» while the answer is still being completed.

### 3. Writing rules for what stays

1. Capital first letter. No period at the end.
2. «·» joins facts. No long dash, no colon after a label.
3. One row at 100 columns; at most two rows on the phone (402 pt). Checked: every
   proposed line fits. A long error message or path can still wrap.
4. Warning = something failed or was lost. A refused command is info.
5. Failures: «Couldn't <verb> · <reason>», without «Error:».
6. Missing features, two templates only: «X isn't available in this session» and
   «X needs a newer tentacle on that computer».
7. No «daemon», «stream», «runtime», «kept index», «DSML»; no `bg-`, `sa-`, `sc-` ids.
8. Never repeat what the command echo, the status bar or a banner already says.
9. A shorter line must not drop a condition or claim more than we know.

### 4. Earlier notice work

**Done, not proposed again:** one grey voice, glyphs and grouping
(`harness-notices`, `mobile-harness-notices`); `tui-notice-palette`;
`tui-bullet-glyph`; visible cut replies (`truncated-reply-silent`); visible leak
(`deepseek-dsml-leak`); `history-validity-invariant`; repeated «stream lost»
(`mobile-stream-lost-repeat`); one live line per move; ring and command echo
(`remote-access-ra5`); `session-verbs` (`/quit`); job rows s1–s3.

**Still open:** the typed notice (`context-exhaustion.md:143`), which is the right
base for defects 2 and 4; and NA (`TODO.md:38`), which now conflicts with D2.

### 5. Risks if this is built

- `reaskContinueAt` (Mac and phone) finds a line by its ending «asking it to
  continue». Changing the words without a typed field breaks the merge of the
  two «cut» lines, silently.
- `apps/mobile/test/transcript-parity.test.ts` pins shared words: change both sides.
- Sessions already saved hold the old notes, so the job-end fix must translate on display.
- D1 must hide the line only, and keep the event for logs.

### 6. Not verified

The mockup shows proposed text on real Mac frames and kit iPhone frames. No new
words ran in the app. Phone behaviour comes from its pure modules and from
reading the code, not from a device. Kit gaps to report: no builder for notice
rows or for the «❯ Ran …» group.

### 7. Owner questions (one at a time)

1. **NA or D2?** On 28/11 you chose a symbol on the step rail, with the full text
   on tap. On 02/12 you chose no symbols. → **Recommend D2; keep only «full text
   on tap» from NA.**
2. **Hide the server-window line?** It reverses your Q3. Consequence: someone
   whose server is smaller than the config sees it only in the meter and in
   `/context`. → **Recommend yes.**
3. **A discarded reply (`dsml_leak`):** hide the line and remove the wrong text
   too? → **Recommend yes, together. Until then show «Reply discarded · asking
   the model again».**
4. **Show the real model error on the phone?** → **Recommend yes: it is a bug.**
5. **Job and sub-agent ends:** the same one line on Mac and phone, live and after
   a resume, as a warning on failure? Successes too? → **Recommend yes to all;
   successes as grey info.**
6. **Phone: show changes made on another device?** → **Recommend auto-accept yes
   (it is about safety), MCP switches no.**
7. **«Asking it to continue»:** show it while it runs, and remove it if the answer
   completes? → **Recommend yes.**
8. **Success messages you can already see** (`/copy`, «Deleted …»)? →
   **Recommend hide; copy goes to the status bar. Keep «Renamed» and «Saved to».**
9. **Container and settings lines** (updated container, «Container config»,
   state file)? → **Recommend logs and `/settings`; keep only failures.**
10. **The `○` of `/remote-control`** (also asked in notices-no-glyph)? →
    **Recommend remove it.**

### 8. Tasks to propose (nothing added to `TODO.md`)

| Order | Task | Size · Blast |
|---|---|---|
| 1 | `fix/mobile-turn-error`: the real error on the phone | S · contained |
| 2 | `fix/notice-typed`: one typed call with a level, host feed included (defects 2 and 4) | M · cross-module |
| 3 | `fix/job-end-parity`: one line everywhere (defect 3) | M · cross-module |
| 4 | `feat/notices-wording`: words, hides, merges, D1 and D2; also the stale names and the banner | M · cross-module |

## Appendix — the other 119 strings, classified by rule

Not judged one by one. The rule reads the words: «not available / older» → merge
into the two templates; «couldn't / failed» → warning template; everything else
→ the writing rules above. It can be wrong on single lines. Example:
`tui/previews-view.ts:87` must keep «Whoever has it can use the service».

| Where | Text today | Verdict by rule |
|---|---|---|
| `mobile/compose-controller.ts:643` | a message carries at most ${pickRoom([])} attachments | REWORD (style only) |
| `mobile/compose-controller.ts:782` | that message was not sent — it is back in the field | REWORD (Couldn't… · reason, warn) |
| `mobile/compose-controller.ts:806` | no connection — it will be queued when the phone is back online | REWORD (style only) |
| `mobile/compose-controller.ts:818` | that message was not queued — it is back in the field | REWORD (style only) |
| `mobile/compose-controller.ts:1184` | not queued again — the link is down: your message is in the field | REWORD (style only) |
| `mobile/compose-controller.ts:1205` | that message could not be queued again — it is in your field | REWORD (Couldn't… · reason, warn) |
| `cli/hooks-trust.ts:181` | project hooks of ${p.folder} not run: no one to ask (non-interactive) | MERGE (not available / needs newer) |
| `cli/hop-plan.ts:205` | no move is running | REWORD (style only) |
| `cli/hop-targets.ts:403` | the daemon link failed | REWORD (Couldn't… · reason, warn) |
| `tui/App.tsx:2433` | Pairing line copied. | HIDE (you see it happen) |
| `tui/App.tsx:2434` | Clipboard unavailable. | REWORD (style only) |
| `tui/App.tsx:2689` | not taken back: ${error instanceof Error ? error.message : String(error)} | REWORD (Couldn't… · reason, warn) |
| `tui/apps-view.ts:74` | This app is not kept updated. | REWORD (style only) |
| `tui/apps-view.ts:79` | Only an offline app can be republished. | REWORD (style only) |
| `tui/apps-view.ts:92` | Republished ${result.row?.url ?? app}. | REWORD (style only) |
| `tui/apps-view.ts:101` | ${app} is no longer kept updated. | REWORD (style only) |
| `tui/apps-view.ts:111` | Stopped ${app} (${result.reason}). | REWORD (style only) |
| `tui/artifacts-panel.ts:57` | Artifacts aren't available on this runtime. | MERGE (not available / needs newer) |
| `tui/artifacts-panel.ts:60` | Opening artifacts isn't available on this runtime. | MERGE (not available / needs newer) |
| `tui/artifacts-panel.ts:338` | Couldn't list artifacts: ${text} | REWORD (Couldn't… · reason, warn) |
| `tui/attach-draft.ts:141` | images are off: ${reason} | REWORD (style only) |
| `tui/attach-draft.ts:144` | PDFs are off: ${reason} | REWORD (style only) |
| `tui/attach-draft.ts:269` | an image is still uploading — wait for it to finish, or press Esc to cancel | REWORD (style only) |
| `tui/attach-draft.ts:277` | that is not an image — the text is kept; Enter again sends it as a message | REWORD (style only) |
| `tui/attach-draft.ts:313` | can't send an attachment while a turn runs — the message is kept here (stop it first) | REWORD (style only) |
| `tui/attach-draft.ts:474` | the image could not be attached | REWORD (Couldn't… · reason, warn) |
| `tui/attach-draft.ts:475` | attachment failed: ${String(error)} | REWORD (Couldn't… · reason, warn) |
| `tui/attach-draft.ts:482` | upload cancelled | REWORD (style only) |
| `tui/attach-draft.ts:486` | the daemon no longer has these bytes — press Enter to upload them again | REWORD (style only) |
| `tui/attach-draft.ts:489` | images are off for this session — nothing was sent | REWORD (style only) |
| `tui/browser-view.ts:28` | The browser applies to a started session: send a first message, then try again. | REWORD (style only) |
| `tui/capability-toggles.ts:239` | On/off applies to a started session: send a first message, then try again. | REWORD (style only) |
| `tui/capability-toggles.ts:241` | MCP/skill on/off is not supported by this computer. | MERGE (not available / needs newer) |
| `tui/capability-toggles.ts:269` | Message not sent: a switch could not be applied (above). The session has started: the panels now show its real switches. Enter sends it as it is. | REWORD (Couldn't… · reason, warn) |
| `tui/commands/apps.ts:13` | Published apps are not supported by this session. | MERGE (not available / needs newer) |
| `tui/commands/compact.ts:21` | Compaction isn't available for this session. | MERGE (not available / needs newer) |
| `tui/commands/compact.ts:25` | Can't compact while a turn is running. | REWORD (style only) |
| `tui/commands/compact.ts:29` | A compaction is already running. | REWORD (style only) |
| `tui/commands/dispatch.ts:72` | Can't run ${cmd} while a turn is running — stop it first (esc). | REWORD (style only) |
| `tui/commands/mcp.ts:14` | MCP status isn't available on this runtime. | MERGE (not available / needs newer) |
| `tui/commands/model.ts:21` | Model: ${ctx.shownModel} — switching isn't available on this runtime. | MERGE (not available / needs newer) |
| `tui/commands/previews.ts:12` | Shared containers are not supported by this session. | MERGE (not available / needs newer) |
| `tui/commands/rename.ts:13` | Renaming isn't available on this runtime. | MERGE (not available / needs newer) |
| `tui/commands/retry.ts:19` | Nothing to retry yet. | REWORD (style only) |
| `tui/commands/retry.ts:26` | Can't retry: ${plan.command} is no longer available. | REWORD (style only) |
| `tui/commands/schedule.ts:13` | Scheduled wakes are not supported by this session. | MERGE (not available / needs newer) |
| `tui/commands/sessions.ts:35` | Sessions aren't available on this runtime. | MERGE (not available / needs newer) |
| `tui/commands/sessions.ts:66` | Already in that session. | REWORD (style only) |
| `tui/commands/tokens.ts:11` | Tokens — prompt ${t.prompt}, completion ${t.completion}, total ${t.prompt + t.completion} | REWORD (style only) |
| `tui/commands/tools.ts:14` | The tool list isn't available on this runtime. | MERGE (not available / needs newer) |
| `tui/commands/workflow.ts:63` | ${oneLine(name)} needs input — fill in the values and press enter | REWORD (style only) |
| `tui/detach-command.ts:100` | Detaching after this turn — /detach cancel. | REWORD (style only) |
| `tui/detach-command.ts:103` | Detach cancelled — the session stays here. | REWORD (style only) |
| `tui/detach-command.ts:174` | nothing to cancel | REWORD (style only) |
| `tui/hop-command.ts:365` | not available here | MERGE (not available / needs newer) |
| `tui/hop-command.ts:374` | no move is running | REWORD (style only) |
| `tui/hop-command.ts:377` | a move is already running | REWORD (style only) |
| `tui/hop-command.ts:380` | a move is already queued | REWORD (style only) |
| `tui/panels/workflow.ts:119` | No workflow step to act on. | REWORD (style only) |
| `tui/permission-reply.ts:382` | auto-accept on: the request was approved; your reply is back in the input | REWORD (style only) |
| `tui/permission-reply.ts:386` | your reply did not reach the agent (the request was already settled): it is back in the input | REWORD (style only) |
| `tui/permission-reply.ts:388` | your reply may not have reached the agent (the session was lost): it is back in the input | REWORD (Couldn't… · reason, warn) |
| `tui/permission-reply.ts:390` | your reply could not be sent (the send failed): it is back in the input | REWORD (Couldn't… · reason, warn) |
| `tui/permission-reply.ts:392` | your reply was not sent (this agent does not take a reply): it is back in the input | REWORD (Couldn't… · reason, warn) |
| `tui/permission-reply.ts:394` | your reply was not sent (the request was withdrawn): it is back in the input | REWORD (Couldn't… · reason, warn) |
| `tui/previews-view.ts:84` | The link of ${row.name} was not copied: ${failed} | REWORD (Couldn't… · reason, warn) |
| `tui/previews-view.ts:86` | Copied the public address of ${row.name}. | HIDE (you see it happen) |
| `tui/previews-view.ts:87` | Copied the secret link of ${row.name}. Whoever has it can use the service. | REWORD (style only) |
| `tui/previews-view.ts:96` | Stopped sharing ${name}. | REWORD (style only) |
| `tui/queued.ts:219` | The turn ended early: ${rows} | REWORD (style only) |
| `tui/queued.ts:221` | The session ended: ${rows} | REWORD (style only) |
| `tui/send-now.ts:64` | this daemon can't cancel a compaction to send now — your queued messages go out when it ends | MERGE (not available / needs newer) |
| `tui/send-now.ts:200` | A compaction is running — wait for it to end (Enter queues a message meanwhile). | REWORD (style only) |
| `tui/send-now.ts:272` | send-now failed: ${reasonOf(error)} — the daemon holds your queued messages | REWORD (Couldn't… · reason, warn) |
| `tui/send-now.ts:273` | send-now failed: ${reasonOf(error)} — your queued messages are back in the input | REWORD (Couldn't… · reason, warn) |
| `tui/send-now.ts:302` | send-now cancelled before it started — your queued messages are back in the input | REWORD (style only) |
| `tui/sessions-panel.ts:100` | Can't switch while a turn is running — stop it (esc), or wait. | REWORD (style only) |
| `tui/sessions-panel.ts:102` | A session switch is in progress — wait until it finishes. | REWORD (style only) |
| `tui/sessions-panel.ts:105` | A session switch is in progress — your message is back in the input; send it once the switch finishes. | REWORD (style only) |
| `tui/sessions-panel.ts:354` | Give at least ${MIN_SESSION_REF} characters of the session id. | REWORD (style only) |
| `tui/sessions-panel.ts:357` | No session matches "${shown}" on this daemon. | REWORD (style only) |
| `tui/sessions-panel.ts:386` | This daemon is too old to list sessions. | MERGE (not available / needs newer) |
| `tui/sessions-panel.ts:388` | Couldn't list sessions: ${oneLine(error instanceof Error ? error.message : String(error))} | REWORD (Couldn't… · reason, warn) |
| `tui/sessions-panel.ts:393` | Couldn't delete the session: ${oneLine(error instanceof Error ? error.message : String(error))} | REWORD (Couldn't… · reason, warn) |
| `tui/sessions-panel.ts:409` | could not open the session: it was ended meanwhile — /sessions to reopen it | REWORD (Couldn't… · reason, warn) |
| `tui/sessions-panel.ts:411` | could not open the session: ${oneLine(error instanceof Error ? error.message : String(error))} | REWORD (Couldn't… · reason, warn) |
| `tui/settings-command.ts:28` | /settings isn't available for this session. | MERGE (not available / needs newer) |
| `tui/settings-command.ts:37` | Already syncing this terminal's settings… | REWORD (style only) |
| `tui/settings-command.ts:40` | Can't sync settings while a turn is running. | REWORD (style only) |
| `tui/settings-command.ts:43` | Can't sync settings while a compaction is running. | REWORD (style only) |
| `tui/tools-panel.ts:168` | On/off applies to a started session: send a first message, then try again. | REWORD (style only) |
| `tui/tools-panel.ts:170` | Tool on/off needs a newer tentacle on this computer. | MERGE (not available / needs newer) |
| `tui/turn-feed.ts:116` | this session ended on the daemon while the link was down — ${next} | REWORD (style only) |
| `tui/useAttachments.ts:256` | Usage: `/attachment &lt;path&gt;` (a path may be dragged into the terminal) | KEEP (usage) |
| `tui/useAttachments.ts:327` | attached ${routed.draft.chips.length} image${routed.draft.chips.length === 1 ? "" : "s"} — type your message and press Enter | REWORD (style only) |
| `tui/useAttachments.ts:368` | images are off: this session does not take images | MERGE (not available / needs newer) |
| `tui/useDock.ts:413` | this session cannot stop background sub-agents: no agent kill here | MERGE (not available / needs newer) |
| `tui/useDock.ts:419` | ${id} was not running any more: nothing was stopped | HIDE (you see it happen) |
| `tui/useDock.ts:423` | ${id} was not stopped: ${error instanceof Error ? error.message : String(error)} | REWORD (Couldn't… · reason, warn) |
| `tui/useDock.ts:441` | this session cannot stop background jobs: no job kill here | MERGE (not available / needs newer) |
| `tui/useDock.ts:519` | not sent to ${agentLabel(id, subagentsRef.current)}: ${reason} | REWORD (Couldn't… · reason, warn) |
| `tui/useDock.ts:523` | not sent to ${agentLabel(id, subagentsRef.current)}: ${reason} — kept as a draft: ${value} | REWORD (Couldn't… · reason, warn) |
| `tui/useDock.ts:553` | this session cannot delete scheduled wakes: none are reported here | MERGE (not available / needs newer) |
| `tui/useDock.ts:566` | ${id} was not deleted: ${result.reason ?? "the daemon no longer has it"} | REWORD (Couldn't… · reason, warn) |
| `tui/useDock.ts:569` | ${id} was not deleted: ${error instanceof Error ? error.message : String(error)} | REWORD (Couldn't… · reason, warn) |
| `tui/useHop.ts:403` | Move cancelled. | REWORD (style only) |
| `tui/useMouse.ts:151` | Clipboard unavailable. | REWORD (style only) |
| `tui/usePanels.ts:317` | Could not read ${stepIdText(stepId)}: ${oneLine(String(e))} | REWORD (Couldn't… · reason, warn) |
| `tui/usePanels.ts:338` | Re-running ${stepIdText(stepId)}. | REWORD (style only) |
| `tui/usePanels.ts:389` | Deleted ${id}. | HIDE (you see it happen) |
| `tui/usePanels.ts:392` | ${id} was not deleted: ${result.reason ?? "the daemon no longer has it"} | REWORD (Couldn't… · reason, warn) |
| `tui/useQuitClear.ts:257` | Stopping the turn so it is saved before exiting — /quit or Ctrl+C again to quit now. | REWORD (style only) |
| `tui/useQuitClear.ts:444` | A /clear is already running. | REWORD (style only) |
| `tui/useQuitClear.ts:446` | Can't clear while a compaction is running. | REWORD (style only) |
| `tui/useSessionLink.ts:664` | your queued messages are back in the input | REWORD (style only) |
| `tui/useTurnDriver.ts:601` | send-now (older daemon): the transcript was resynced — your queued messages are back in the input; check them before sending | MERGE (not available / needs newer) |
| `tui/useTurnDriver.ts:828` | /clear not run: a send-now started a new turn — run /clear again | REWORD (style only) |
| `tui/voice-session.ts:491` | voice helper: ${event.message} | REWORD (style only) |
| `tui/workflow-view.ts:44` | Workflows are not supported by this session. | MERGE (not available / needs newer) |

## Owner decisions (2026-12-02, 12:25–14:27)

Recorded in conversation with the orchestrator; source of truth for the four tasks below.

- D1 (~12:25): «history repaired for the model: N unanswered tool call(s) — the saved session is unchanged» (`history_repaired`, info) → NOT SHOWN at all, TUI and phone (nothing for the user to do). Keep the event (logs/diagnostics), drop the transcript notice.
- D2 (~12:50): warnings = variant A «the word»: `Warning · <text>` (no ▲, no hue-only cue), TUI and phone. Info = grey text flush like a model reply, no ◇.
- D3 (~13:10): TERMINAL warnings get a hollow ring before the word: `○ Warning · <text>` (shape differs from the model's ●; colour-blind safe). Info lines stay grey, no glyph. (Phone: still the word only, per D2, unless the owner extends it.)
- D4 (~13:15): the hollow ring applies on the PHONE too: `○ Warning · <text>` on both surfaces (parity). Alignment as in notices-audit/5-pallino (info lines not indented). `/remote-control` lines lose their ○ (would clash with the warning ring) → plain grey info.
- D5 (~13:30, audit Q1): warnings are ALWAYS shown in full, never truncated, on both surfaces: headline on the first line (`○ Warning · <what>`), the detail/reason under the connector on the next line(s) (`  ⎿ <why>`, same connector as the tool group's `⎿ $ cmd`), wrapping as needed. Info lines (grey) stay short; on the phone one longer than 2 lines is truncated and a tap opens it (rare). Replaces the 28/11 «full text on tap» for warnings.
- D6 (~13:35): ○ on EVERY system line, info AND warning, both surfaces: ○ now means «tentacle is speaking, not the model» (model = ● filled). Info: `○ <text>` grey. Warning: `○ Warning · <what>` + `  ⎿ <why>`. The word «Warning» is what marks a warning (shape tells system vs model, the word tells info vs warning; colour-blind safe). Supersedes D2's «info without glyph» and D4's «/remote-control loses its ○» (its ○ simply stays, now as every info line).
- D7 (~13:45, audit Q2): hide «Server context is N (config says M) · using N» from the transcript (meter + /context keep it).
- D8 (~13:50): `/remote-control off` while a remote-control hop is QUEUED cancels it (today it queues a second hop back: hop-command.ts:270); when on, it goes local as today. Queued line becomes «remote control queued · runs when this turn ends (/remote-control off to cancel)». `cancel` keeps working but is no longer named in hints/usage/help. Small fix bundled with the notices tasks.
- D9 (~14:15, audit Q3): `dsml_leak` (model wrote tool-call markup as text): remove BOTH the notice and the wrong streamed text from the transcript; until that lands, show `○ Reply discarded · asking the model again` instead of today's technical line.
- D10 (~14:17, audit Q4): the phone shows the REAL model error (not «that turn's stream was lost»), as «○ Warning · The model returned an error» + «  ⎿ <error>». Task fix/mobile-turn-error first.
- D11 (~14:19, audit Q5): job and sub-agent ends = ONE line, same on Mac and phone, live and after a resume; success = grey info «○ job #2 finished · …», failure = «○ Warning · agent #1 failed» + «  ⎿ <why>». Task fix/job-end-parity.
- D12 (~14:21, audit Q6): changes made from ANOTHER device: auto-accept on/off shown on both surfaces («○ auto-accept turned on from the Mac»); MCP server toggles not shown in the transcript.
- D13 (~14:23, audit Q7): truncated reply: show «○ Reply cut · asking it to continue» while the auto-continue runs; REMOVE it if the reply completes; if it cannot, it becomes «○ Warning · The reply was cut at the output limit» + «  ⎿ this answer is incomplete — ask it to continue».
- D14 (~14:25, audit Q8): hide self-evident confirmations from the transcript (/copy «Copied last reply…», «Pairing line copied» → 2 s in the status bar; «Deleted …» → the list updates); keep «Renamed: …» and «Saved transcript to <path>».
- D15 (~14:27, audit Q9): container/settings lines («Container config loaded…», «container updated», state file) → logs + /settings; transcript shows only their FAILURES as warnings.

*— claude-opus-5-5 (orchestrator), 2026-12-02*
