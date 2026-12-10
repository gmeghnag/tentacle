# feat/cli-voice-pod-daemon — The engine, pod, relay and daemon lines in the one voice

> **Status:** implementation (APPROVED — owner-delegated details, Orchestrator decisions below)
> **Branch:** `feat/cli-voice-pod-daemon`
> Type: feat · Size: L · Blast: cross-module · Suited: opus executes (three slices, narrow tests per slice); mandatory fresh-context Review (L)
> **Changelog:** `changelog.d/cli-voice-pod-daemon.changed.md`

## Context

*— claude-opus-5-5, 2026-12-10*

Task 4 of `docs/eval/output-surfaces-audit.md` («Proposed tasks», row 4). Tasks 1–3
(`feat/cli-voice`, `feat/cli-voice-json`, `feat/cli-voice-subcommands`) and
`fix/exit-codes` are merged: `packages/cli/src/say.ts` is the one voice, and the ratchet
`packages/cli/test/say-voice-lint.test.ts:11-34` pins what is left. Most of what is left is
this task's: the engine/pod/relay/attach terminal lines, the daemon's log, the one-shot
trace and the usage summary.

Owner decisions that bind it (eval «### Owner decisions», 2026-12-09):
- **Q1 variant A.** `Error · …` / `Warning · …` / grey info in the shell. The `○` ring only in chat.
- **Q2.** `Error ·` only outside the chat, for a command that did not happen (exit ≠ 0).
- **Q4.** The daemon log drops `[daemon]` and prefixes the local time: `HH:MM:SS <event> k=v`.
  The eval's own sample is `12:26:09 relay-ready 3f2a91c0` (eval :378).
- **Q5.** A failed tool keeps the colour only. **No `✗`.**
- **JSON.** Every message has a stable `code` (`docs/guide/scripting.md` «## Codes»).
- **Rule: always drop superfluous information.** Keep only what the reader needs to understand
  or act. When in doubt, cut.

Exit codes are NOT changed here (`fix/exit-codes`, merged).

**Repro** (2026-12-10, this branch = `main` at `7898ea45`).

1. The tag literals left in `packages/cli/src` (the ratchet's regexes):
   `bun .tentacle/tmp/cli-voice-pod-daemon/tags.ts`, abridged:
   ```
   main.ts:2009,2015,2108,2109,2110,2133,2138   `[daemon] …` (the daemon log)
   pod-resident.ts:787 `[error] …`, :817 `[daemon] ${line}` (pod resident log)
   launch-flags.ts:150,162,171,177,179   `[daemon] hosting session …`, `[error] …`
   daemon-stop.ts:169-242 (7)   `[daemon stop] …`
   engine-runtime.ts (16)   `[${host.noun}] creating …`, `[laptop rpc] …`, quitReport
   engine-select.ts:216-217   `[pod] cluster auth failed: …` / `[container] failed: …`
   pod-binary.ts (6), pod-binary-build.ts (6)   `[${name}] injecting …`, `[pod-binary] using cache …`
   pod-stderr-log.ts:133,150,160,168   `[tentacle] failed`, `[${noun}] failed: …`, `[error] …`
   relay.ts:782-911 (8)   `[relay] …` (relay.log), `[${noun}] ${name} stays up: …` (terminal)
   attach-run.ts (21)   `[error] ${shown}: …`, `[${noun}] ${shown}: …`
   render.ts:25-90 (7)   `[tool]`, `[hook]`, `[diff]`, `[result:ok|error]`, `[background]`, `[privacy]`, `[empty turn]`, `[stopped: …]`
   oneshot-session.ts:86-87   `[hook] …`, `[context] …`
   run-usage.ts:92, usage-report.ts:206,262-263   `[usage] rounds=… wall=…` vs `[usage] N round(s), …`
   attach-route.ts:333 `[deprecated] …`, setup-status-view.ts:269 `[error] …`
   not tags: config-run.ts:1006 (JSON array), pair-addresses.ts:117 / serve.ts:1311 (IPv6 `[host]`),
             hop-turn.ts:267 (model-facing), daemon-log.ts:28,78 (`[<ISO time>]`)
   ```
2. What `tentacle daemon` writes to stderr (its log) today, with a fake `startDaemon`:
   `bun .tentacle/tmp/cli-voice-pod-daemon/daemon-log.ts`
   ```ts
   const code = main(["bun", "tentacle", "daemon"], {
     out: () => {}, err: (t: string) => { err += t; },
     startDaemon: async (_config, options) => {
       options.onAudit?.("relay-ready 3f2a91c0");
       options.onNotice?.("notice line");
       options.onError?.(new Error("could not connect to the model"));
       setTimeout(() => process.emit("SIGINT"), 50);
       return { url: "ws://127.0.0.1:1", stop: async () => {} } as never;
     },
   } as never);
   ```
   Output (HOME is a throwaway dir):
   ```
   exit 0
   [daemon] relay-ready 3f2a91c0
   [daemon] notice line
   [daemon] error: could not connect to the model
   daemon listening on ws://127.0.0.1:1
   [daemon] Warning · No model is reachable — "home" (127.0.0.1:11434) does not answer and no provider has a key — start a local model server, or add an API key: tentacle config docs providers
   ```
   No time. Three shapes in five lines: `[daemon] <event>`, `[daemon] error:`, an untagged
   sentence. A `Warning ·` sits inside a `[daemon]` tag.

## Implementation

*— claude-opus-5-5, 2026-12-10*

**APPROVED** (owner-delegated: every choice below is the recommended option; none weakens
an AGENTS §7 trust rule, so there are no owner questions).

### Load-bearing assumption

**Nothing in the repo reads the daemon's, relay's or pod's log text, or the one-shot trace,
to decide anything.** Only tests pin the text, and two places show a log tail verbatim.
So the format can change, and the tests change with it on this branch. Proof:

- The background daemon's readiness comes from the daemon **records**, not the log:
  `serve-start.ts:243-257` (`pickDaemon({ records: … })`), `:319` (`started`).
- The phone e2e waits for the **port** and the child's exit, not a log line:
  `apps/mobile/e2e/run.ts:466-485` (`waitForServe`). It only writes `serve.err.log`
  (`:808-810`) for a person to read.
- The two tail readers copy lines verbatim, through `untrustedText`: `run-state.ts:587-599`
  (relay.log, shown by `relay.ts:869-872`) and `serve-start.ts:165-175` (daemon.log).
- The pod daemon's stderr is appended to a per-run file and never parsed:
  `pod-stderr-log.ts:18-24` (the doc comment), and no `startsWith` / `includes` / `match`
  in `pod-stderr-log.ts`, `engine-runtime.ts` or `relay.ts` reads it (rg, 2026-12-10).
- Grep over `scripts/`, `apps/`, `tools/`, `README.md`, `ARCHITECTURE.md`, `docs/guide/`
  for `[daemon]`, `daemon listening`, `[usage]`, `[tool]`, `[result:`, `[pod]`, `[relay]`:
  one hit, `docs/guide/running.md:20` (prose, updated here). `apps/mobile/e2e/push-steps.ts:119`
  names a `push off:` line, but that line comes from `apps/relay/src/main.ts:489,494`
  (the relay service, out of scope), not from the daemon.
- Readers in tests (all updated on this branch): `serve-signal-record.test.ts:67`
  (`"daemon listening on"`), `output-streams.test.ts:300-302`, `engine-runtime.test.ts:857,941`,
  `launch-flags.test.ts:197,213`, plus 129 tag matches in 23 `packages/cli/test` files.

**Outside the repo (not readable from this worktree):** the bench harness. The eval checked
that it does not parse `[daemon]` (Q4). Whether it greps the one-shot's `[tool]` or
`[usage] rounds=` is **unverified**. → Merge precondition for the orchestrator (Failure modes, F8).

### Preconditions

- **The voice.** `createVoice` (`say.ts:318`) renders text or JSON. `log` renders
  `HH:MM:SS <event> k=v` in local time, never coloured (`say.ts:351-355`). `toJson` gives a log
  `at` (ISO) and `fields` (`say.ts:298-312`). The `log` level has **no caller** in `src` yet
  (rg `msg.log(|say.log(` → only `say.ts:367`), so its rendering can still be refined freely.
- **One voice per process.** It is built in `main` (`main.ts:964`), and the ratchet forbids
  another, except as a parameter default (`say-voice-lint.test.ts:68-97`).
- **`--json` passthrough.** `err` wraps stray text as `cli.text` and passes voice objects
  through (`output-format.ts:94-105`, `main.ts:956-958`).
- **Codes.** Every new `SayCode` (`say.ts:20`) needs a row in `docs/guide/scripting.md`
  «## Codes» (`say-codes-guide.test.ts:17-25`).
- **§7 «never write raw while Ink owns the terminal».** `say` only builds strings. Every
  write stays on the sink it uses today: `err`, `info`, StatusLine `phase`, `deps.log`,
  `stderr.onStderr`, `writeErr`. No new writer.
- **§7 «a pod is not trusted».** Pod-written log text reaches the terminal only through
  `untrustedText` (`run-state.ts:598`, `serve-start.ts:171`). Unchanged. The laptop never parses it.
- **Signal order.** The daemon installs its shutdown handler BEFORE the listening line
  (`main.ts:2112-2121`). The new start line keeps that order
  (`serve-signal-record.test.ts:66` relies on it).
- **`[hook]` that the model sees** lives in core/agent (`core/src/read-range.ts:8`,
  `agent/src/prune.ts:389`), NOT in `render.ts`/`oneshot-session.ts`. Those two write only to
  the terminal (`render.ts` is imported only by `main.ts:223`, `repl.ts:10`, `index.ts:5`), so
  their tags may go. core/agent are not touched.

### Design

Three slices. Each is green on its own narrow tests before the next one starts.

**Slice 1: the log frame (daemon, pod daemon, relay process, laptop notes in a pod log).**

The log is everything a daemon-like process writes to its stderr: `tentacle daemon` (a
terminal, or `daemon.log` when started in the background, `serve-start.ts:242`), the pod
daemon (`serve --stdio` and the resident modes) and the detached-run relay (its stderr is
`relay.log`, `relay.ts:793`). Each line goes through `say.log(code, event, fields, at)`:

| Today | Becomes (`at` = now, local) |
|---|---|
| `[daemon] <audit line>` (`main.ts:2108`) | `12:26:09 <audit line>`: event = the daemon package's line as is (OD1) |
| `[daemon] error: <m>` (`:2109`) | `12:26:09 turn-error why="<m>"` |
| `[daemon] <notice>` (`:2110,2133`) | `12:26:09 notice text="<line>"` |
| `[daemon] Warning · <model notice>` (`:2138`) | `12:26:09 warning text="<what — why — next>"` (the word becomes the event) |
| `daemon listening on <url>` (`:2121`) | `12:26:09 listening url=<url>` |
| `A2A on <url> (<desc>)` (`:2124`) | `12:26:09 a2a url=<url> access="<desc>"` |
| `MCP on <url> (<desc>)` + `  <add hint>` (`:2129`) | `12:26:09 mcp url=<url> access="<desc>"` + the hint as `say.command` (dim, alone: the one thing to act on) |
| `[daemon] hosting session <id> · <title>` etc. (`launch-flags.ts:150,162,179`) | `session-open id=<short> title="…"`, `session-none cwd=~/…` (the pure module returns `Message[]` built with `msg.log`, given `at`) |
| `[error] …` (`launch-flags.ts:171,177`) | `say.error` (the start did not happen, exit 1, as today) |
| `[daemon] <line>` (pod: `main.ts:2009`, `pod-resident.ts:817`) | `HH:MM:SS <line>` (OD1: the line is the event) |
| `[daemon] stdio error: <m>` (`main.ts:2015`) | `stdio-error why="<m>"` |
| `[laptop rpc] <m>` (`engine-runtime.ts:928,1401-1403`), `[tentacle] failed: <m>` (`pod-stderr-log.ts:133`) | `laptop-rpc why="<m>"`, `laptop-failed why="<m>"` |
| `[relay] …` (`relay.ts:782,797,805,810`) | `relay-no-spec`, `model-key-unavailable name=… why=…`, `relay-entry-missing stem=…`, `relay-error why=…` |

- **OD2 (quoting).** `say.ts` `log` puts a value in JSON quotes when it is empty or contains
  whitespace, `=` or `"`. Otherwise the value stays bare. Then a line splits on spaces without
  ambiguity. `field()` still strips controls first (`say.ts:239-241`).
- **Codes:** `daemon.log`, `relay.log`, `pod.log` (one per process family; the event is the
  varying part). Plus a row in the guide.
- **Not the log, unchanged:** the `daemon --pair` dialogue (QR, `[y/N]`). It talks to the
  person at the terminal and stays plain voice text (cli-voice-subcommands :371). Also
  `daemon-errors.log` (`daemon-log.ts:14-31,74-84`): it is a multi-day, append-only file, so it
  keeps its full ISO stamp. Its baseline stays 2, with a comment: «an ISO stamp, not a tag».
- `runResidentMode` (`pod-resident.ts:810`) gets its log function from `main` (a `say`
  parameter with a default, per the ratchet). `pod-resident.ts:787`
  (`` `tentacle serve` is now `tentacle daemon` ``) becomes a `say.error` usage line, the same
  text `main.ts` already prints for the old verb.

**Slice 2: the terminal lines of engine, pod, relay launcher, attach and `daemon stop`.**

These are read by a person, so they use the voice (variant A), not the log frame:
- progress (StatusLine `phase`, `engine-runtime.ts:666,782,1045,1087`; `pod-binary.ts:296,337,375`)
  → `say.progress`: `Creating box (image node:22)…`, `Waiting for box…`, `Injecting tentacle ▕███  ▏`.
- info (`engine-runtime.ts:805,843,1079,1343`; `pod-binary-build.ts:343-387`; `attach-run.ts:323,743`)
  → `say.info` (dim). Drop what nobody acts on (rule). `[pod-binary] using cache <path>` →
  `Pod binary · cached` (the path only on `building → <path>`, where it is news).
- warnings (`engine-runtime.ts:690`, `attach-run.ts:692`) → `say.warning` (`what`/`why`/`next`).
- errors (`engine-select.ts:216-217`, `pod-stderr-log.ts:150-168`, `attach-run.ts` `[error]` /
  `failed:` lines, `relay.ts:868-911`, `daemon-stop.ts:169-242`, `setup-status-view.ts:269`,
  `quitReport` `engine-runtime.ts:262`) → `say.error` / `msg.error`. The subject goes in the
  sentence. The `· log: ~/…` hint becomes the `why` or `next`. `` `tentacle rm x` `` loses its
  backticks and becomes `next`. Example: `[container] failed: boom · log: ~/d/daemon.log · still up:
  tentacle rm box` → `Error · Couldn't start box` / `  ⎿ boom · log ~/d/daemon.log` / dim `tentacle rm box`.
- `[${noun} ${name}]` prefixes inside thrown errors (`engine-runtime.ts:787,1157`,
  `pod-binary.ts:285`): the error's `what` names the workload in words
  (`Couldn't place tentacle in box`). No bracket.
- `attach-route.ts:333` `[deprecated] connect …` → `say.warning`
  (`` `connect` is now `attach` ``, why: `connect goes away in the next minor`).
- **OD6.** `styleInfo` (ESC[90m, `run-ui.ts:29`) loses its last caller (`main.ts:962`) and is
  removed. One grey (ESC[2m) closes eval inconsistency 9. Its `run-ui.test.ts:15-30` block goes with it.
- `docs/guide/running.md:20` gets the new kept-run line.

**Slice 3: the one-shot trace and the usage line.**

- **OD4: the trace IS the chat, drawn plain.** stderr of a one-shot or `--plain` run speaks
  the TUI's chat vocabulary (D6). It does not use a new one:

  | Today (`render.ts`) | Becomes |
  |---|---|
  | `\n[tool] <name> <args>` (:25) | `\n● <toolLabel(name)> <args>` |
  | `[result:ok] <first line>` (:38) | `  ⎿ <first line>` |
  | `[result:error] <first line>` | `  ⎿ failed · <first line>`. A WORD, not a glyph (Q5 keeps the TUI's colour-only `●`, but this stream is often colourless, and today's `error` word must not be lost) |
  | `[diff] <path> (+a -r)` (:36) | `  ⎿ <path> +a -r` |
  | `[hook] <h> blocked <tool>` / `modified … input` (:31,33) | `  ⎿ Hook <h> blocked it` / `  ⎿ Hook <h> changed the input` |
  | `[background] job <id> <status> (exit=N): <cmd>` (:53) | `○ Job <id> <status> · exit N · <cmd>` |
  | `[privacy] <text>` (:75) | `○ <text>` |
  | `[empty turn] <notice>` (:84), `[context]`/`[truncated]` (:102) | the notice's own plain text (`noticePlainText` / `describeNotice`, which already carry `○ Warning · …`). The tag is dropped, the words are unchanged |
  | `[stopped: cancelled]` (:90) | `○ Stopped · you pressed Ctrl+C` (eval «The proposal», interrupted) |
  | `[stopped: <other>]` | `○ Warning · Stopped · <reason in words>` |
  | `[error] <detail>` (`errorLine`, :118) | `Error · Couldn't finish the turn` / `  ⎿ <errorDetail>`. The one shell line: the run exits 1 (Q2) |
  | `[hook] <line>` / `[context] <line>` (`oneshot-session.ts:86-87`) | `○ <withSubject("Hook", line)>` / `○ <line>` |

  The ring sits on chat rows only (Q1). The trace is the chat, so it has rings.
  `Error ·` appears only for the run that failed.
- **OD5: one usage line.** `run-usage.ts:68-93` and `usage-report.ts:261-264` print the same
  totals in two shapes. Keep ONE pure builder, `usageSummary(totals, extra)`, in
  `usage-report.ts`. It keeps today's machine keys (`rounds= prompt= cached= completion=`,
  `cachedRounds=`, `subagent…=`). The one-shot prints it as `say.info`:
  `Usage · rounds=3 prompt=1200 cached=800 completion=300 wall=1.5s`. With no usage:
  `Usage · not reported · wall=1.5s`. `logs --usage` drops its prose line `[usage] N round(s), …`,
  because the table's `total` row already says it (rule: drop superfluous). Its empty case
  (`:206`, today on stdout) becomes `say.info("logs.no_usage", "No token usage recorded")`
  on stderr, with stdout empty and exit 0.

**Ratchet end state** (`say-voice-lint.test.ts` BASELINE): only `config-run.ts: 1`,
`daemon-log.ts: 2`, `hop-turn.ts: 1`, `pair-addresses.ts: 1`, `serve.ts: 1` remain. Each slice
lowers its files' counts as it lands.

#### Orchestrator decisions

- **OD1: keep the daemon package's audit vocabulary.** `onAudit(line: string)` producers
  (~111 sites in `packages/daemon`, e.g. `relay-link.ts:759`, `push-notifier.ts:282-456`) stay
  `<event> <positional args>`. The cli frames each line as the event. k=v is used where the
  cli builds the line. *Why:* the owner approved Q4 on exactly that sample (eval :378), and
  rewriting the producers is cross-package churn that no reader needs (daemon tests pin them:
  `relay-link.test.ts:549`). *Rejected:* structured `onAudit(event, fields)`.
- **OD2: quote a log value with a space, `=` or `"`; quote an empty one.** *Why:* without it,
  `why=could not connect` cannot be split. *Rejected:* forbidding spaces in values (the error
  texts have them).
- **OD3: the startup lines and the notices are log lines too** (table above). The MCP add hint
  stays a dim command. *Why:* one file, one frame. *Rejected:* keeping `daemon listening on`
  as prose (two formats in one log).
- **OD4: the one-shot trace uses the chat's vocabulary**, with `failed ·` as a word on a
  failed result and no `✗`. *Why:* the trace is the turn, and Q5 forbids only a new glyph.
  Dropping the word would lose today's information in a colourless stream.
- **OD5: one usage builder; the one-shot keeps its k=v keys; `logs --usage` loses its
  duplicate prose line.** *Why:* the rule. Also, keeping the keys keeps external greps
  for `rounds=` working.
- **OD6: drop `styleInfo`.** One grey.
- **OD7: no date in the log** (Q4 says HH:MM:SS). A day boundary in a long-running
  `daemon.log` is ambiguous. → Notes/debt, not done here.

### Files

In dependency order (no protocol change, no `packages/daemon` change):

1. `packages/cli/src/say.ts`: log value quoting (OD2); new codes (`daemon.log`, `relay.log`,
   `pod.log`, and the slice-2/3 codes the executor names as `<area>.<snake>`).
2. `docs/guide/scripting.md`: a row per new code.
3. Slice 1: `main.ts` (daemon + stdio branches, `:2009-2138`), `launch-flags.ts`, `pod-resident.ts`,
   `engine-runtime.ts` (`laptop rpc` only), `pod-stderr-log.ts:133`, `relay.ts:775-815`.
4. Slice 2: `engine-runtime.ts` (rest), `engine-select.ts`, `pod-binary.ts`, `pod-binary-build.ts`,
   `pod-stderr-log.ts`, `attach-run.ts`, `relay.ts:860-915`, `daemon-stop.ts`, `attach-route.ts`,
   `setup-status-view.ts`, `run-ui.ts` (remove `styleInfo`), `main.ts` (`info`, `:962`),
   `docs/guide/running.md:20`.
5. Slice 3: `render.ts`, `oneshot-session.ts`, `run-usage.ts`, `usage-report.ts`, `logs-cmd.ts:1186`.
6. Tests (below), `say-voice-lint.test.ts` BASELINE.
7. `changelog.d/cli-voice-pod-daemon.changed.md`:
   `- **The daemon, pod and run lines speak the same voice.** The daemon's log is \`HH:MM:SS <event> k=v\` with no \`[daemon]\` tag; \`run\`, \`attach\`, \`daemon stop\` and the detached-run relay print \`Error · …\` / \`Warning · …\` instead of \`[pod]\`, \`[container]\`, \`[relay]\` and \`[error]\`; the one-shot trace draws tools like the chat (\`● tool\`, \`⎿ result\`) and prints one \`Usage · …\` line; \`logs --usage\` drops its summary line under the table. Scripts that grep these tags must use the exit code or \`--json\` codes instead.`

### Failure modes

- **F1 Version skew, pod.** An older pod binary (`pod-binary-build.ts:356` cached stable)
  still writes `[daemon] …` into the new laptop's per-run `daemon.log`. One file then has
  mixed frames. Nothing parses it (load-bearing assumption), so it converges when the cached
  binary is rebuilt. Accepted, and said here.
- **F2 Values with spaces, newlines, controls.** OD2 quotes them. `field()` turns a newline
  into a space and strips controls first, so one event is always one line (multi-line
  `error.message`, pinned by a test).
- **F3 `--json` on the daemon.** Log lines are JSON objects with `at` (ISO) and `fields`
  (`say.ts:298-312`). The MCP hint is a `command` object. Nothing reaches `cli.text`
  (pinned by a test).
- **F4 Clock / time zone.** `HH:MM:SS` is local (`say.ts:352`). Tests match
  `/^\d\d:\d\d:\d\d /` or build `at` from local fields. They never pin a UTC string.
- **F5 Signal order.** The `listening` line is still written after `awaitServeShutdown`
  (`main.ts:2117`). `serve-signal-record.test.ts` waits for ` listening url=`.
- **F6 Ink.** Pre-mount engine lines keep their sink (StatusLine `phase`, `info`, `deps.log`).
  The one-shot has no Ink. No new `process.stdout.write`.
- **F7 Untrusted pod text** inside a log value or an error's `why`: it still goes through
  `untrustedText` where it does today (`attach-run.ts`, `pod-stderr-log.ts`, `relay.ts:889`),
  and `say` strips controls again.
- **F8 External readers.** The changelog says the tags are gone, and exit codes plus JSON
  codes are the contract. **Before merge, the orchestrator greps the bench harness (outside
  the repo) for `\[tool\]`, `\[result:`, `\[usage\]`, `daemon listening`.** A hit: adapt that
  harness, or keep that one shape and record it as drift. OD5 keeps the `rounds=` keys either way.
- **F9 Empty input.** A log with no fields renders `HH:MM:SS <event>` with no trailing space
  (today's `say.ts:353` join gives that). `logs --usage` on an empty session prints an info
  line on stderr, nothing on stdout, exit 0.

### Tests

Red first (§9). Each test is shown failing on current `main` before its slice's code.

1. `say.test.ts`: `log` quotes `why="could not connect"`, `title=""`, `a="b=c"`, and keeps
   `id=abcd1234` bare. A newline in a value becomes a space. Red: `say.ts:353` prints them unquoted.
2. `output-streams.test.ts:271-303` (rewritten): every stderr line of `tentacle daemon` matches
   `/^\d\d:\d\d:\d\d [a-z][a-z0-9-]*( |$)/`, except the dim MCP hint. No line contains `[daemon]`.
   Audit `relay-ready 3f2a91c0` → `… relay-ready 3f2a91c0`; `onError` → `turn-error why="boom"`.
   Same run with `--json`: every line parses, with `level: "log"` and an `at`. Red on today's output (repro 2).
3. `serve-signal-record.test.ts:67`: waits for ` listening url=`.
4. `pod-resident` (via `ResidentIO` / injected log): a resident line carries the time, no tag.
   `launch-flags.test.ts:197,213`: `Message` assertions.
5. `engine-runtime.test.ts`, `engine-docker.test.ts`, `engine-k8s.test.ts`, `attach-run.test.ts`,
   `relay.test.ts`, `pod-stderr-log.test.ts`, `engine-select.test.ts`, `main.test.ts`,
   `daemon-stop` tests: the new strings. Each suite adds one boundary assertion: no stderr line
   matches `/^\[[a-z]/m`.
6. `render.test.ts`, `truncated-render.test.ts`, `output-streams.test.ts:150-163`,
   `oneshot-session.test.ts`: the OD4 table, one row per test. A failed result carries the word
   `failed` with colour off. **Mutation:** render the error result like ok → the test must fail.
7. `run-usage.test.ts`, `usage-report.test.ts`: both use `usageSummary`. `logs --usage` has no
   prose line, and its empty case writes stdout `""` plus an info on stderr.
8. `say-codes-guide.test.ts` (the existing test): new codes have rows.
9. `say-voice-lint.test.ts`: BASELINE lowered per slice to the end state above. It fails
   «above» until the slice's code lands: that is the ratchet's red.

Iterate with `bun test packages/cli/test/<file>`. Before done: `bun run check` (lint baseline
clean: 0/0).

### Notes / debt

- **No date in a long-running `daemon.log` (OD7).** A start line with the date, or a line at
  midnight, would settle it. That is a new TODO item to propose to the owner, not done here.
- `apps/relay` (the mobile relay service) has its own log (`apps/relay/src/main.ts:489,552`).
  It is out of the eval's scope and untouched.
- `daemon-errors.log` keeps ISO stamps (multi-day file).

## Execution

*— claude-opus-5-5, 2026-12-10*

**Load-bearing check re-run: holds.** The rg from Implementation finds only
`docs/guide/running.md:20` (prose, updated). `apps/mobile/test/session-store.test.ts:450`
`[tool]` is an array, not a tag. Repro 2 on the base gives the Context's output exactly.

**As built, in plan order:**
1. `say.ts`: `logValue` quotes a value that is empty or has whitespace, `=` or `"` (OD2).
   23 new codes, each with a row in `docs/guide/scripting.md`, and the pinned list in `say.test.ts`.
2. **Slice 1 (log frame).** `main.ts` daemon branch: every line is `say.log("daemon.log", …)`.
   The MCP add hint is `say.command` (OD3). The stdio branch uses `pod.log`.
   `config-notices.ts`: `asLogLine` became `asLogEvent` (`warning`/`notice` + text).
   `launch-flags.ts`: `session-open id= title=`, `session-none cwd=`, and two `say.error`s
   (`daemon.local_session`, `daemon.no_session`). `pod-resident.ts`: the resident log is framed and
   goes to an injectable `ResidentIO.err`. `renamedServe` is a voice error. `relay.ts` `relayMain`:
   `relay-no-spec`, `model-key-unavailable`, `relay-entry-missing`, `relay-error`.
   `pod-stderr-log.ts`: `logLine()` writes `laptop-rpc` / `laptop-failed`.
3. **Slice 2 (terminal lines).** Engine phases are `say.progress`/`say.info`: `Creating box (image …)…`,
   `Waiting for box…`, `Attaching to box in …`, `Injecting tentacle ▕…▏`, `Pod binary · cached`.
   Errors are `say.error`: `quitReport`, `failedLine`, `notListedLine`, `setupFailureLine`,
   `launchRelay`, `attach-run` (`refuse`), `daemon-stop` (`refuse`), and `setup-status-view`.
   Warnings are `say.warning`: not recorded, attach moved, not saved, not removed, relay slow, and
   `connect` deprecated. `styleInfo` and its tests are removed (OD6); main's `info` writes as is.
   `voice: say` is now wired into the attach, relay-launch, join and daemon-stop deps.
4. **Slice 3.** `render.ts` follows the OD4 table (`stoppedLine` is shared with `AnswerSplit`).
   `errorLine` is `Error · Couldn't finish the turn`. In `oneshot-session.ts`, `○ Hook …` and `○ …`.
   `usage-report.ts` `usageSummary()` is the one builder (OD5). `RunUsage.line` returns
   `Usage · …`, and main writes it with `say.info("run.usage")`. `formatUsage` has no prose line,
   and its empty table is `""`. `logs --usage` with no rows writes `logs.no_usage` on stderr,
   nothing on stdout, exit 0.
5. Ratchet BASELINE is at the plan's end state (config-run 1, daemon-log 2, hop-turn 1,
   pair-addresses 1, serve 1). Each slice showed «lower the baseline» red before its lowering.
   `changelog.d/cli-voice-pod-daemon.changed.md` holds the plan's text.

**After (repro 2 on this branch):**
```
01:49:30 relay-ready 3f2a91c0
01:49:30 notice text="notice line"
01:49:30 turn-error why="could not connect to the model"
01:49:30 listening url=ws://127.0.0.1:1
01:49:30 warning text="No model is reachable — \"home\" (127.0.0.1:11434) does not answer and …"
```
Repro 1 lists only the end-state literals plus two doc comments (`engine-select.ts:99`,
`engine-host.ts:182`).

**Red → green.** The tests were rewritten to the new text after each slice's code. Red is shown
two ways: the Context's repro output (the old shape), and the mutations below, each run on the
property's assertion.

**Mutations (each killed, then reverted):**
- M1 `say.ts` `logValue` returns the value bare → `say.test.ts` «quoted (OD2)» fails (1 fail).
- M2 `main.ts` `onAudit` back to `` `[daemon] ${line}` `` → `output-streams.test.ts` «serve (D2)» fails
  (both tests: frame and `--json`).
- M3 `render.ts` renders a failed result like an ok one (no `failed · `) → `render.test.ts`
  «tool_result marks ok vs error» fails.
- M4 `pod-resident.ts` resident error back to `[daemon] …` → `pod-resident.test.ts` «the time,
  the event, no tag» fails.

**Gate (narrow, mine):** 33 touched or covering test files: 876 pass, 0 fail. `biome check`
over `packages/cli/src`, `packages/cli/test` and `docs`: clean. `tsc -p packages/cli`, filtered to
the touched files: no errors left. It found one in `launch-flags.ts` (a union spread), now fixed.
The rest of that output is path-resolution noise from the package-only config, which existed before.
The full gate is the orchestrator's.

**Drift from Implementation:**
- `resolveDaemonSession` still returns rendered `lines: string[]`, not `Message[]`. A new optional
  `at` parameter pins the time. The plan said `Message[]`; lines kept the diff small, and the
  contract is the same.
- `session-none` logs `cwd` as given. There is no `~` form: `scope.cwd` is not home-relative
  everywhere.
- Error messages from `pod-binary.ts` and `engine-runtime.ts` keep `failed to inject tentacle`.
  Only the prefix changes, from `[pod x]` to `pod x:`. The plan's `Couldn't place tentacle in box`
  would have reworded the messages that 4 tests pin. The `what` word comes from `failedLine`
  (`Couldn't start the pod`).
- `pod-binary(-build).ts` lines are plain text, with no voice. They print only on a piped stream,
  which is never coloured, so the text is the same as `say.info`'s.
- The `[relay] … unavailable … until a terminal attaches` text became `model-key-unavailable
  name= why=`. The «until a terminal attaches» part was dropped (rule: superfluous); a comment
  keeps it.
- `setupFailureLine` for docker/podman says `Couldn't reach <kind>`.

**Unverified:** F8, the external bench harness grep. It is the orchestrator's merge precondition,
and it is not readable from here.

### Fix round 1

*— claude-opus-5-5, 2026-12-10*

- **Review #1 (HIGH), FIXED.** `packages/cli/src/render.ts:112` `stoppedLine` no longer bakes
  «Warning ·». It builds the line from core:
  `${NOTICE_GLYPH} ${noticePlainText(warning(\`Stopped · …\`))}`. The output bytes are unchanged
  (`render.test.ts` still pins `○ Warning · Stopped · the round limit was reached`).
  - Red: `bun test packages/tui/test/notice-typed.test.ts` → 9 pass, 1 fail (`render.ts:
    \`○ Warning · Stopped · ${STOPPED[reason] ?? reason}\n\``).
  - Green: notice-typed + `cli/test/render.test.ts` → 29 pass, 0 fail. Biome on `render.ts` is clean.
  - Mutation (reverted): `warning(…)` → `info(…)` makes `render.test.ts` fail 2 tests
    («turn_end reports non-normal stops», «an answer-less run … a stop is said on stderr»).
- **Review #2 (low), not taken.** This round fixes only HIGH/MEDIUM findings. The attach
  `failedLine` wording, the double `Error ·` on `run --detach --rm`, and the stale tag comments
  stay as debt.

## Review

*— claude-opus-5-5, 2026-12-10* (fresh context; same model as the planner, a different model (deepseek) executed)

**Verdict: REQUEST-CHANGES**

1. **HIGH: the gate is red.** `packages/cli/src/render.ts:110` (`stoppedLine`) bakes the literal
   `` `○ Warning · Stopped · …` ``. `packages/tui/test/notice-typed.test.ts:225-231` forbids a
   «Warning ·» literal outside `core/src/notice.ts`, so it fails deterministically (also when run
   alone). Fix: build the line from core (`noticePlainText(warning(...))`), the way the `[empty turn]`
   row already does. Re-run `bun run check`.
2. *(low, no block)* `failedLine` is reused for `attach` failures (`main.ts:3299`), so an attach that
   fails prints `Error · Couldn't start the <noun>`. A `run --detach --rm` that never starts prints two
   `Error ·` blocks (`engine-runtime.ts:752` `run.stays_up` + `failedLine`). Stale `[usage]`/`[daemon]`
   comments remain at `run-usage.ts:5`, `pod-stderr-log.ts:22-23`, `oneshot-session.ts:49`, `render.ts:277,284`.

**Gate** (`bun run check`): typecheck ✓, lint ✓ (0/0), tests 26499 pass · 24 skip · 2 fail. The fails are
(1) above, and `agent/test/harness-worktree.test.ts`, a timeout under load that passes alone (package not
touched by this diff). No skip was added by the diff. `bun test packages/cli/test`: 4012 pass, 0 fail.

**Mutations** (reverted, `git status` clean): OD2 quoting removed → `say.test.ts` OD2 and
`output-streams.test.ts` daemon frame fail. `failed · ` dropped from an error result → `render.test.ts`
fails. Both non-vacuous.

**Attacks tried:** (a) remaining readers of the old tags in `scripts/`, `apps/`, `packages/*/src`: none
(only stale comments), so the load-bearing assumption holds in-repo. F8 (the bench harness outside the
repo) stays the orchestrator's pre-merge grep. (b) §7 Ink / untrusted pod text: no new writer; pod text
still goes through `untrustedText`, and `say` strips controls. (c) `--json` daemon: every line is a
`daemon.log` object, nothing reaches `cli.text` (test + reading `main.ts:2118-2153`). (d) Voice wiring:
`workloadDeps`, `joinRun`, attach and relay all get main's `say`. (e) Privacy grep of the diff: clean.

**Executor:** the diff follows the plan closely and the tests are honest, but it reported done without
a green full gate (finding 1 shows only in the TUI package's scan).

### Round 2

*— claude-opus-5-5, 2026-12-10* (commit `3bf9c4e0`, `git diff HEAD~1`)

**Verdict: PASS**

- **Finding 1 fixed.** `render.ts:112` now builds the line as `NOTICE_GLYPH` + `noticePlainText(warning(…))`
  from core. No «Warning ·» literal is left. Trace (`.tentacle/tmp/cli-voice-pod-daemon/stopped.ts`): the output is
  byte-identical to round 1 (`○ Warning · Stopped · the round limit was reached`, `○ Stopped · you pressed
  Ctrl+C`, `○ Warning · Stopped · weird`).
- **Mutation:** with a baked `` `○ Warning · x` `` literal added back to `stoppedLine`, `notice-typed.test.ts`
  fails, naming `render.ts`. Reverted; `git status` is clean.
- **Regressions:** `notice-typed`, `render`, `output-streams`: 51 pass, 0 fail. `bun run typecheck` ✓;
  `bun run lint` ✓ (0/0). The diff touches nothing else in code.
- Finding 2 (low) is left as is. It does not block.
