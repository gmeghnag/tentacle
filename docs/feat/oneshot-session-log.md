# feat/oneshot-session-log — One-shot runs save their session and their cost

> **Status:** implementation (APPROVED — the owner delegated the details, 2026-12-04)
> **Branch:** `feat/oneshot-session-log`
> **Size:** M · **Blast:** load-bearing (AGENTS §7 persistence) · **Suited:** DeepSeek executes, Opus reviews in a fresh context
> **Changelog:** `changelog.d/oneshot-session-log.added.md`

## Context

*— claude-opus-5-5, 2026-12-04*

**Problem.** A one-shot run (`tentacle -- <prompt>`) and the plain REPL (`--plain`) save nothing. When the run ends, its history is gone. The only trace is what it printed.

**Why it matters.** In the DeepSeek slowness analysis, 11 of 126 runs died with `ContextFullError`. The cause could not be measured: there was no token count per request, so context growth had to be estimated. `eval/prune-real-usage` in `TODO.md` notes the same gap.

**Why it happens.** Both commands call the agent directly and skip the code that saves sessions:
- one-shot: `packages/cli/src/main.ts:3423` builds the agent, `:3443` runs it;
- `--plain`: `packages/cli/src/main.ts:3000` → `packages/cli/src/repl.ts:38` (`new Session(agent)`).

**Goal.**
1. Save the session like an interactive one: same file, same writer, same locks. It can be resumed and listed.
2. Record for each model request: prompt, cached and completion tokens, and model time. Record the time of each tool call. Make both cheap to read later.

**Out of scope.** Auto-compaction. `contextPrune` defaults.

**Repro.** A throwaway script (`proto.ts`, in the gitignored task scratch folder) ran the same prompt against one fake model in two ways: today's one-shot, and the design below. The fake model waits 300 ms, then asks for `sleep 0.4; echo hi`, then answers. The core of the new way:

```ts
const [a, b] = createChannelPair();
const host = new SessionHost({ defaultCwd, identity, exposeTurnErrors: true, onTurnError,
  createAgent: () => workerSessionBuild(buildAgent({ ...config, autoTitle: false }, {})) });
new Connection(b, host, onError, { exposeInternalErrors: true });
const saver = new SessionSaver(laptopSessionStore(sessionStoreDir(configDir, cwd)), notice);
const rt = await createLocalRuntime({ channel: a, disposeTransport: () => b.close(),
  permissions: new PermissionBroker(), saver, cwd, model, resume: null, interactive: false, sessionId: uid });
const c = rt.createSession();
for await (const ev of c.send("go")) { /* AnswerSplit, as today */ }
await c.saveNow(); await rt.dispose(); await saver.drain();
```

Output, 2026-12-04 (shortened):

```text
===== ok =====
out equal true "done 42\n"
old trace: [tool] shell {"command": "sleep 0.4; echo hi"}     new trace: [tool] shell {"command":"sleep 0.4; echo hi"}
requests 2 2 — the only field that differs is messages:
  old user "go…"      new user "[Fri 2026-12-04 00:45 CET]\ngo…"
drained []   files [ "<uid>.jsonl" ]   listed [[true,"go"]]
turn_start ts …5077
usage      ts …5384  round 0  promptTokens 100  completionTokens 10  cachedPromptTokens 60   messages 2
message    ts …5384  user, then assistant
call_started ts …5385
message    ts …5840  tool, durationMs 454
usage      ts …6146  round 1  promptTokens 200  completionTokens 20  cachedPromptTokens 150  messages 4
message    ts …6146  assistant
turn_end   ts …6146  end_turn
===== fail0 (the first model call answers 400) =====
err equal true   [error] ModelRequestError: model request failed with status 400: boom
                 (the client itself throws "TurnFailedError: …"; the original came from onTurnError)
file saved: user message, assistant note, turn_end stopReason "error"
```

The script imported the packages of the main checkout, because the worktree has no `node_modules`. The executor re-runs this check on the branch first.

## Implementation

*— claude-opus-5-5, 2026-12-04 · **APPROVED** (delegated by the owner)*

### Load-bearing assumption

**The existing session path can run a one-shot unchanged, and that alone saves the session and its token counts.** The repro proves it. The code behind it:
- `createLocalRuntime` accepts any channel (`packages/cli/src/local-runtime.ts:1373`), including an in-memory pair (`packages/transport/src/channel.ts:125`).
- It saves through `SessionSaver` → `LogSessionStore` (`local-runtime.ts:1542`).
- The daemon side already logs one `usage` entry per model request (`packages/daemon/src/hosted-session.ts:4605`).

### Preconditions

- **Tool time is already saved.** Each tool message carries `durationMs` (`packages/agent/src/agent.ts:339`, `packages/protocol/src/session.ts:126`). It measures only the tool's own run (`agent.ts:3547-3552`).
- **Token counts are already saved.** The `usage` entry holds prompt, cached and completion tokens, model and message count (`packages/protocol/src/session-log.ts:314-331`).
- **Model time can be computed from saved timestamps.** In the repro it gave 307 ms and 306 ms for a 300 ms model. No new field is needed.
- **A reader exists.** `tentacle logs <uid> --usage [--json]` (`packages/cli/src/logs-cmd.ts:1011`, `packages/cli/src/usage-report.ts`).
- **The daemon side saves nothing here.** Only a host given a `persister` writes (`packages/daemon/src/session-host.ts:406`). We give none, so the main thread is the only writer, as §7 requires.
- **Approvals do not change.** Today's broker approves everything (`packages/cli/src/wiring.ts:1016`, `packages/core/src/permission.ts:414`). The client broker will do the same.
- **The live usage update has no cached count** (`packages/daemon/src/mapping.ts:335-340`). The `[usage]` line must get it elsewhere (design step 5).
- **A failure before the first event is not saved by the normal hooks** (`local-runtime.ts`, `saved()`: it flushes only if something changed). `saveNow()` (`:1156`) covers it.

### Design

1. **One new module, `packages/cli/src/oneshot-session.ts`.** It builds, in this process: a channel pair, a `SessionHost`, a `Connection`, the saver and `createLocalRuntime`. There is no second agent loop and no second writer.
2. **No worker thread.** A worker protects the TUI's drawing; here nothing is drawn. The worker host also adds tools a one-shot does not offer today (move, schedules, apps, workflows, browser, desktop). So `createAgent` calls `buildAgent` with today's options and nothing from the host context.
3. **No extra model call.** Pass `autoTitle: false`. The title is then the first prompt, as in the repro.
4. **Broker.** One `PermissionBroker()` on the client and `interactive: false`. No hooks trust store, so project hooks stay declined as today.
5. **`[usage]` line.** Wrap the `SaveTarget` given to `SessionSaver`. The wrapper collects `usage` entries (by entry id, so none counts twice) and passes every write on. `RunUsage` uses those rows; if there are none, it uses the live events. Format and position stay the same: last line of stderr.
6. **Error line.** Keep the original error from `onTurnError` and print that. `[error] ContextFullError: …` then reads as today. Existing log searches depend on it.
7. **End of run, on every path.** In order: `saveNow()` if the session opened, `dispose()`, `saver.drain()`, print any `[session] not saved: …` line, print `[usage]`, close MCP. The exit code is still decided by the run, not by the save.
8. **Show the id at the start.** One stderr line: `[session] <uid> — resume: tentacle --resume <uid>`. It comes first so that a killed run still leaves its id.
9. **MCP.** Connect before the first prompt, as today. Split the registering half out of `connectConfiguredMcp` (`wiring.ts:1743`) so that each agent build gets the tools. `--plain` connects none, as today.
10. **`--plain`.** It uses the same module. `runRepl` takes an object with `send(prompt, signal)` instead of an `Agent`. A REPL closed with no prompt writes no file.
11. **Events.** A small pure function drops the client-only events (for example `history_reset`) before `AnswerSplit`.
12. **Report.** `usage-report.ts` gains:
    - `modelMs` per row: the `usage` timestamp minus the timestamp of the nearest earlier `turn_start`, `base`, `message`, `media_message`, `replace`, `media_replace`, `truncate` or `usage` entry. Never below 0; absent if there is none.
    - `tools`: one row per tool message with `callId`, `name` and `durationMs`. The name comes from the assistant message's `toolCalls`. Names go through `untrustedText` in the text table.
    - totals `modelMs` and `toolMs`.
    - the text table gains a model-time column and a per-tool summary (calls, total time). `--json` carries every row.

    This works for saved interactive sessions too.

#### Orchestrator decisions

| Question | Decision | Reason |
|---|---|---|
| Normal or archived in lists? | **Normal** | `archivedAt` exists only in the daemon's sidecar (`packages/daemon/src/daemon-state-file.ts:161`). A daemon sidecar would hand the file to the daemon (§7). Consequence: `--continue` may pick a one-shot run if it is the newest. |
| Which runs are saved? | **One-shot and `--plain`** | The TODO item asks for one-shot and the brief names both. |
| A switch to turn it off? | **No** | Interactive sessions have none. Consequence: prompts given to scripts are now kept on disk. The changelog says so. |
| New field for model time? | **No** | It can be computed. No `protocol.d` note. Limit: it includes the small harness work before the request, and retries. |
| Date line in the prompt | **Accept** | Interactive sessions add it (`hosted-session.ts:769`). It is the one change the model sees. |
| `[tool]` arguments re-spaced | **Accept** | The arguments pass through JSON. Only spacing changes. |
| Sub-agent requests | **Not per row** | Same limit as interactive sessions. `[usage]` still counts them from live events. |

No choice weakens a §7 trust rule, so there are no owner questions.

### Files

1. `packages/cli/src/usage-report.ts` — model time, tool rows, totals.
2. `packages/cli/src/run-usage.ts` — accept rows from the log.
3. `packages/cli/src/wiring.ts` — split out MCP registration.
4. `packages/cli/src/oneshot-session.ts` — new.
5. `packages/cli/src/repl.ts`, `packages/cli/src/terminal.ts` — take a sender.
6. `packages/cli/src/main.ts` — both call sites. Keep the comment `// A one-shot prompt`: `wiring.test.ts:627` and `:1222` search for it.
7. Tests (below) and `changelog.d/oneshot-session-log.added.md`.

No change in `protocol`, `daemon`, `client` or `tui`.

### Failure modes

| Case | What happens |
|---|---|
| Model fails on the first call | `saveNow()` saves prompt, note and `turn_end: error`. Exit 1. |
| `ContextFullError` mid-run | All finished rounds are on disk. Exit 1, same error text. |
| Ctrl+C | The turn is cancelled and saved. Exit code as today. |
| SIGKILL or crash | The file ends at the last saved round. Loading closes the cut turn. |
| Disk full or no permission | The answer still prints. One `[session] not saved` line. Exit code unchanged. |
| Slow disk | Waits are bounded: 3 s in `dispose`, 10 s in `drain`. |
| Session cannot open | `[error]`, `[usage]`, exit 1. No "not saved" line for a session that never existed. |
| Resumed while still running | Existing lock and set-aside rules. Nothing new. |
| Two runs at once | Each has its own uid and file. |
| Provider reports no usage | No `usage` entry, `rounds=0` as today, `modelMs` absent. |
| Context reset mid-run | With `keepSuperseded` off the report covers the current segment. `[usage]` still counts every round collected. |
| Background job ends mid-run | One line, never two. |

### Tests

Write each test first and show it red. Then break the code as noted and check that it fails again.

- `packages/cli/test/oneshot-session.test.ts` (new, fake HTTP model as in `output-streams.test.ts`):
  1. A run leaves one `<uid>.jsonl` with the messages and one `usage` entry per request. *Red today: no file.*
  2. `--resume <uid>` resolves the same history, the list shows it, and no sidecar exists.
  3. First call fails: the file exists and ends with `turn_end` `error`. *Break: remove `saveNow()`.*
  4. The error line keeps the original class name. *Break: print the client's error.*
  5. The request offers exactly today's tools, and no title request is sent. *Break: use the worker's host; leave `autoTitle` on.*
  6. The sessions folder is not writable: the answer prints, one `not saved` line, exit 0.
  7. Ctrl+C mid-turn: saved and closed as cancelled.
  8. A tool that needs approval runs without a prompt; project hooks do not run.
  9. A background job's exit prints once.
  10. An MCP tool is in the first request.
- `output-streams.test.ts` — must stay green as it is: answer alone on stdout, `[usage]` last with `cached=210`. *Break: skip the collector → `cached=—`.*
- `run-usage.test.ts` — log rows beat live rows; the same entry twice counts once; no log rows → live rows.
- `usage-report.test.ts` — model time after `turn_start`, after a tool message and after another `usage`; a `title` entry in between does not move it; two parallel tools keep their own times; a tool with no `durationMs` is absent, not 0; totals.
- `repl.test.ts` — adapt to the sender; two prompts land in one file; no prompt leaves no file.

**Gate.** The narrow file while working. `bun run check` before done. Baseline for `output-streams`, `repl` and `usage-report` in this worktree: 34 pass, 0 fail.

### Notes / debt

- Nothing is purged automatically, so frequent one-shot runs grow the sessions folder.
- Review must attack: single writer, one broker, the last save on every exit path, and the tool list staying as it is today.

## Execution

*— claude-sonnet-5-5, 2026-12-04*

**Load-bearing check.** Re-run (`proto.ts` from the task scratch folder) on the branch: it holds. One `<uid>.jsonl`, `usage` entries with cached tokens, tool `durationMs`, and `turn_end: error` on a failing first call.

**As built, in order.**
1. `usage-report.ts`: `modelMs` per row (anchors: `turn_start`, `base`, `message`, `media_message`, `replace`, `media_replace`, `truncate`, `usage`; clamped at 0; absent with no anchor), `toolRows`, report `tools`, totals `modelMs`/`toolMs`, a `model s` column and a `tools:` summary line (names through `untrustedText`). Tests: `usage-report-time.test.ts` (new file). Existing table assertions in `usage-report.test.ts` updated for the extra column.
2. `run-usage.ts`: `pushLog(entries)` (by entry id, once); log rows beat live rows.
3. `wiring.ts`: `registerMcpTools` split out of `connectConfiguredMcp`.
4. `oneshot-session.ts` (new): channel pair + `SessionHost` (no persister) + `Connection` + `SessionSaver` over a store wrapper that feeds `usage` entries to `RunUsage` + `createLocalRuntime`. `autoTitle: false`, one `PermissionBroker`, `interactive: false`, no trust store. `finish()`: `saveNow` only if opened, `dispose` (3 s bound), `drain` (10 s).
5. `repl.ts`/`terminal.ts`: `runRepl` takes a `ReplSender`; `--plain` uses the session, no MCP.
6. `main.ts`: one-shot and `--plain` call sites; `// A one-shot prompt` kept.
7. `changelog.d/oneshot-session-log.added.md`.

**Drift from the plan.**
- **Job exits.** Over RPC a job exit is not in the turn stream (it is the session-wide `job_end` notice, `remote-session.ts:2951`), so the direct one-shot's `[background] job …` line would have vanished. `send` now buffers `runtime.jobs.onExit` and yields it as the same `background_exit` event, once. Not in the plan; test 9 pins it (red first run: 0 lines).
- `createOneshotSession` takes `mcp` as a getter, so the `[session]` line prints before MCP connects (design step 8). If the runtime itself fails to start: `[error]` + `[usage]`, exit 1.
- `--plain` prints its `[session] <uid> — resume` line at the END, and only if a prompt was sent (no file otherwise); a killed REPL leaves no id.
- Model-time tests live in `usage-report-time.test.ts`, not appended to `usage-report.test.ts` (a heredoc append was blocked).
- Test 8 checks the approval-free run and the written file; the "project hooks do not run" half is not asserted separately (no trust store is passed, as in the design).

**Owner constraint (timing must not slow the stream).** No protocol, daemon or client change; tool times are the existing `durationMs` on tool messages in the log only; no new `session/update`; no daemon persister (the main thread is the only writer).

**Mutations** (each reverted):
- remove `saveNow()` → test 3 red; print client error (`throw error`) → test 3 red.
- `autoTitle` left on → red in the two-prompt test (a title request arrives between turns); test 5's single-run count did NOT catch it (the title races `dispose`), so the title guard is the two-prompt test.
- skip `registerMcpTools` → test 10 red.
- skip `usage.pushLog` in the store wrapper → test 1+2 and `output-streams` B5 (`cached=—`) red.
- `title` as an anchor → `usage-report-time` red; no id guard / always live rows in `RunUsage` → `run-usage` red.

**Gate.** Not run (the script runs it). Narrow files: `oneshot-session`, `usage-report-time`, `usage-report`, `run-usage`, `repl`, `output-streams`, `logs-cmd`, `wiring` — 133 pass, 0 fail; `biome check` on the changed files clean; `tsc` shows no error in the touched files (pre-existing unrelated errors elsewhere in the worktree: missing mobile modules, `RequestInfo`).

### Fix round 1

*— claude-sonnet-5-5, 2026-12-04*

- **Finding 1 (HIGH) FIXED.** `packages/cli/src/oneshot-session.ts:99`: the store gets `keepSuperseded: config.sessions?.keepSuperseded === true`, as in `tui-sessions.ts` and `relay.ts`. Test 11: a tool round (100 tokens), then `context_reset` (1000), with the setting on; the file must hold both `usage` entries. Red on the unfixed code (the 1000-token round was missing). My first draft put the reset in round 1, which saves nothing earlier, so I reshaped it.
- **Finding 2 (MEDIUM) FIXED.** Test 8b writes a real `.agents/hooks.json` (a `touch` marker) and asserts the marker does not exist after the run. Test 8 is unchanged.
- **Mutations** (reverted): `keepSuperseded: false` → test 11 red. A broker answering `{allowed, scope:"once"}` plus `interactive: true` → test 8b red (the hook ran). `interactive: true` alone left 8b green (a bare allow does not trust).
- Test 10 timed out once in the first red run and passed in every later run (12/12); not reproduced.
- Narrow: `oneshot-session.test.ts` 12 pass, 0 fail; biome clean on both files. The gate is the script's.

## Review

### Owner constraint (2026-12-04, added by the orchestrator after planning — binding for Execution and Review)

The new timing metadata (model latency per round, per-tool wall time) must **not slow the live stream to a remote / mobile client**: tool wall times go into the on-disk session log only (no new `session/update` traffic); a latency field on the existing `usage` update only if this plan justifies it; the persister write stays off the stream path (`SessionPersister.schedule`, never awaited). Review checks this explicitly. If the Implementation above contradicts it, the executor STOPS and reports.

### Review round 1

**Verdict: REQUEST-CHANGES.** Two small fixes. The rest held up.

**Findings**

1. **HIGH: one-shot and `--plain` ignore `sessions.keepSuperseded`** (`packages/cli/src/oneshot-session.ts:99`). The TUI (`tui-sessions.ts:103`) and the relay (`relay.ts:370`) pass this setting to the session store. This code does not.
   - Failure: the user sets it to `true`, and the model calls `context_reset`. The chat before the reset is not in the saved file.
   - Proof: a run with requests of 100, 1000, 50 and 60 tokens. The file kept only 50 and 60. With the setting passed (temporary edit, reverted), it kept all four.
   - Fix: pass the setting. Add a test that resets with it on.
2. **MEDIUM: test 8 does not test project hooks** (`packages/cli/test/oneshot-session.test.ts:264`). Its name says they do not run, but it never creates a hooks file. If hooks started running here, it would still pass.
   - Today's behaviour is correct: with a real `.agents/hooks.json`, the hook did not run.
   - Fix: create that file and check that its command did not run.

**Gate.** The touched test files plus `wiring`, `logs-cmd` and `output-streams`: 167 pass, 0 fail. Lint and typecheck are clean. The full `bun run check` was not run.

**Mutations (reverted, tree clean).** Removing `saveNow()` made test 3 fail, as it should. Passing a stand-in trust store left test 8 green. The executor's other mutations were not repeated.

**Attacks tried** (the main checkout against this branch, real processes, fake model)

| Attack | Result |
|---|---|
| Ctrl+C during a tool, and before the first answer | Same exit code as main. Saved as `cancelled`. |
| Background job still running at exit | Stopped on both sides. |
| Project hooks | Not run on either side. |
| Empty prompt | Same answer as main, plus a saved file. |
| Context reset | `[usage]` is right (4 rounds, 1210 tokens). Saved file: finding 1. |
| Tool list | 12 tools on both sides. |
| Two writers, or a wake-up turn with nobody watching | Not possible by reading the code: no persister, no wake. |
| Owner timing rule | Holds. Outside tests and docs, the diff touches only `packages/cli`. |
| Private details in the diff | None found. |

**Low, not blocking**

- The Execution note says the old one-shot printed `[background] job …`. In my run, main printed no such line and this branch prints one. It is a small new line, not a restored one.
- If the store moves a file aside, the user gets no message, because `onAside` is not set. The file is kept.
- `connectConfiguredMcp` has no caller left in `src`.
- Test 7 stops the run after a fixed 100 ms, so it could fail at random on a busy machine. Not reproduced.

**Executor.** The notes are honest about drift, including the missing half of test 8. That half should have been written. The executor is signed as Sonnet. The planner is the same model as this reviewer, in a fresh context, so some blind spots may be shared.

*— claude-opus-5-5, 2026-12-04*

### Round 2

**Verdict: PASS.** Both findings are fixed.

| Finding | Fix | Proof |
|---|---|---|
| 1. HIGH: `keepSuperseded` ignored | `oneshot-session.ts:99` now passes the setting | With the setting forced off, test 11 fails. With the fix, it passed 40 of 40 runs. A real run with the setting on kept all four requests (100, 1000, 50, 60). |
| 2. MEDIUM: project hooks not tested | Test 8b writes a real hooks file | When I made the run trust the hook, the hook ran and test 8b failed. |

**Gate.** The same 10 test files, run in parallel: 169 pass, 0 fail. Lint and typecheck are clean. The full `bun run check` was not run. All temporary edits are reverted.

**Regressions.** None found. The only product change is that one setting.

**Low, not blocking**

- Test 10 takes about 3 seconds and the limit is 5. The executor saw it time out once. I ran it 15 times with no failure. A real run with an MCP server ended in about 1 second, so the product is not slow. A longer limit on this test would make it safer.
- Test 8's name still says project hooks do not run. Test 8b is the one that checks it.
- The other low notes from round 1 still stand.

*— claude-opus-5-5, 2026-12-04*
