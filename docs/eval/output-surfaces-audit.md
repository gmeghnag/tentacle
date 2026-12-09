# eval/output-surfaces-audit — Every way tentacle says «failed», «ended» or «look here», outside the chat

> **Status:** context · review (verdict) — waiting for the owner's answers
> **Branch:** none (an eval, committed directly to `main` on the owner's OK)
> **Size:** — · **Blast:** nil (no code) · **Suited:** —
> **Changelog:** none

## Context

*— claude-opus-5-5, 2026-12-07*

**The question (owner, 2026-12-07).** «Voglio sapere ogni modo in cui tentacle
esce o segnala errori ecc, sono troppo diversi oggi; voglio controllare come
sono e capire se dare una svecchiata per uniformità.» Decide: do we give every
out-of-chat surface one voice, and which one?

**Trigger.** `[attach] left session 61709e on the daemon — resume: tentacle
attach <daemon> --resume <uid>`. The owner wants only the dim command.
`fix/exit-resume-line` did that: **merged on `main` at `bb1dfce0`** (`quit-exit.ts:11`,
`connect.ts:489`). It is a finding here only for the four exit lines it did not
touch (Inventory §5).

**Scope.** Out of chat only. The in-chat system lines are `docs/eval/notices-audit.md`
(D1–D15) and are not redone here. They are the target: info = `○ <text>` grey;
warning = `○ Warning · <what>` + `  ⎿ <why>` (D6, D5).

**Fact the backlog does not show.** The four notices-audit tasks are merged:
`fix/mobile-turn-error` (`49e95e67`), `fix/notice-typed` (`ea38428b`),
`fix/job-end-parity` (`8fe15c0f`), `feat/notices-wording` (`e98ef9e9`). So is
`fix/exit-resume-line` (`bb1dfce0`). `TODO.md:34,51,53,55,57` still show `[ ]`.
Nothing in `TODO.md` was edited here.

**What was read.** Everything was read at `e355a47c`. Counts come from a script,
not by hand (Repro). Exit codes and texts marked *run* were captured by running
`packages/cli/src/main.ts` against a throwaway config dir.

**Visual catalogue (Italian, for the owner):** `.tentacle/mockups/output-surfaces/index.html`
(inlined kit snapshot) and `tutto.static.html` (no script, CSS inlined: for the
phone). Each kind shows today next to proposal A. Every sample is in both themes.
The TUI samples are real Ink frames.

### Repro

From the repo root: `bun .tentacle/tmp/output-surfaces/inventory.ts --rows` (the
sweep), `bun .tentacle/tmp/output-surfaces/samples.ts` (20 real runs),
`bun .tentacle/tmp/output-surfaces/frame.ts` (real TUI frames). The sweep, in
short (816 source files under `packages/*/src`, `apps/relay`, `apps/apps-host`,
tests excluded):

```ts
const tagRe = /["'`](\[[a-z][a-z -]*\])/g;              // every bracket-tag literal
const EXTRA_TAGS = /\\n\[(attach error|pair error|config error|daemon error|empty turn)\]|`\[\$\{(host\.)?noun\}\] /;
// minus model-facing / placeholder tags ([background], [truncated], [noun], …) and comments;
// sink = the nearest err(/log(/process.stderr.write/fatal( within 3 lines;
// kind = a word rule (failed|cannot|unknown|… → error; `return 1`/`fatal(` within 5 lines → fatal)
```

Output (abridged):

```
bracket-tag literals: 407 (terminal-facing: 321, model/placeholder: 86)
 108 [error]   42 [<noun>]=[pod]/[container]   35 [logs]   25 [resume]   15 [pair]
  11 [daemon]   9 [docker]   7 [daemon stop]   7 [attach]   6 [hook]   6 [pod-binary]
   5 [session]  4 [usage]   4 [relay]   4 [update error]   3 [config error]   3 [remote]
   3 [mcp]   3 [laptop rpc]   2 [hooks] [packages] [agents] [config] [attach error] [daemon error]
   1 [warn] [warning] [skills] [pod] [container] [tentacle] [update] [pair error] [empty turn]
by kind: fatal 118 · recoverable 71 · warning 7 · info 106 · how-to-resume 3 · progress 16
exit calls: return 1 / code: 1 → 211 sites · 2 → 4 · 130 → 3 (+ config cancel) · 129/143 → exec net
```

Samples run (selected; `exit` is the real code):

```
tentacle --bogus                → 1  [error] unknown option --bogus\nusage: tentacle [-i] …
tentacle serve                  → 2  [error] `tentacle serve` is now `tentacle daemon` (same flags)
tentacle pair --forget xyz      → 1  \n[pair error] no paired computer named 'xyz' — none yet: run `tentacle pair` …
tentacle attach nosuch          → 1  [pod] cluster auth failed: kubeconfig has no current-context …
tentacle daemon stop (none)     → 0  [daemon stop] no tentacle daemon runs for ~/project
tentacle update (from source)   → 1  [update] this tentacle runs from source …          (not [update error])
tentacle ps (empty)             → 0  stdout «No TUIs, daemons or workloads.» + DIM hint (ESC[2m)
config dir is a file → ps       → 1  \n[config error] EEXIST: file already exists, mkdir '~/.config/tentacle'
one-shot, model down            → 1  DIM «tentacle --resume <uid>» / [error] ModelConnectionError: could not connect … / [usage] rounds=0 (…) wall=1.5s
```

The script finds string literals only. A text built in another function can
escape it, as `[daemon error]` did until the `\n[` pattern was added. So the
counts are near-complete, not proven complete. The kind split is a word rule;
single rows can be wrong.

## Inventory

*— claude-opus-5-5, 2026-12-07*

Columns: **where** = `file:line`; **text** = exact text or template; **when**; **look** =
colour, glyph, prefix; **exit** = exit code. Unless a row says otherwise,
terminal lines go to **stderr** (`docs/fix/cli-output-streams.md` D2, D5, D6). They
are **unstyled**. Only three helpers add style: `styleInfo` (`run-ui.ts:29`, ESC[90m grey,
used for `[pod]`/`[container]` info), `dimIf` (`streams.ts:49`, ESC[2m, used for the
exit commands and `ps` hints), and the pair QR's bold cyan (`pair-layout.ts:108`). No terminal
line outside Ink uses red or yellow. That is colour-blind safe, but nothing marks an
error, not even a bold word.

### Counts by surface × kind (script)

| Surface | fatal | recoverable | warning | info | how-to-resume | progress |
|---|---|---|---|---|---|---|
| main / TUI pre-mount & exit | 42 | 21 | 4 | 42 | 2 | 4 |
| subcommands (config, explain, logs, rm, devices, pair, update, voice, desktop, packages, hooks) | 61 | 33 | 2 | 29 | 0 | 3 |
| pod / container (engine-*, attach-run, pod-stderr-log, docker) | 9 | 15 | 1 | 22 | 1 | 8 |
| daemon / relay | 6 | 2 | 0 | 8 | 0 | 1 |
| one-shot / plain trace | 0 | 0 | 0 | 5 | 0 | 0 |
| **total (321 tagged)** | **118** | **71** | **7** | **106** | **3** | **16** |

Not in the table (not bracket-tagged), counted by hand:
- 4 dim exit commands: `quit-exit.ts:11`, `connect.ts:490`, `main.ts:3430`, `main.ts:3464`.
- 7 `packages: …` lines (`packages-cmd.ts:244-390`).
- 4 `usage: …` lines with no error before them.
- 4 `error: …` lines in the daemon log (`pod-resident.ts:315,352`, `serve.ts:1701,1771`).
- 3 start-up lines: `daemon listening on …`, `A2A on …`, `MCP on …` (`main.ts:1882-1890`).
- 1 `detached · …` line (`detach-line.ts:90,94`).
- ~111 daemon audit/notice call sites, all `[daemon] <kebab-event> …` (§3).
- 23 `not done: …` tool results (`tools/desktop.ts`, `tools/browser.ts`).
- ~50 user-facing phone strings (§5).

### 1 · Terminal before Ink mounts / after it unmounts (hand-judged)

| Kind | Where | Text (template) | When | Look | Exit |
|---|---|---|---|---|---|
| fatal | `main.ts:902,1010,1033,…` (~50) | `[error] <problem>\nusage: <USAGE>` | bad flag or argument | plain | **1** |
| fatal | `main.ts:941` / `pod-resident.ts:787` | `` [error] `tentacle serve` is now `tentacle daemon` (same flags) `` | old verb | plain | **2** |
| fatal | `main.ts:1427` | `[error] --model X is a model alias, and run cannot record one…` | `run --model <alias>` | plain | **2** |
| fatal | `main.ts:1409` | `\n[config error] <raw message>` (e.g. `EEXIST: file already exists, mkdir '…'`) *run* | config load fails | blank line first | 1 |
| fatal | `main.ts:1102,1142` | `\n[attach error] <cleaned>` | attach link fails | blank line first | 1 |
| fatal | `main.ts:1329` | `\n[pair error] <message>` *run* | `pair` fails | blank line first | 1 |
| fatal | `main.ts:1841,1933` | `\n[daemon error] <message>` | daemon cannot start | blank line first | 1 |
| fatal | `main.ts:2683,2711` | `[config error] <name> was started with profile …` | attach to a run | plain | 1 |
| fatal | `session-resume.ts:121-318` (11) | `[resume] session "<id>" is unreadable: …; not starting — fix or remove the file, or run without --resume` | `--resume` | plain, **full id in quotes** | 1 |
| fatal | `tui-sessions.ts:179` | `[resume] session <uid> is hosted by tentacle daemon — resume it with: tentacle --resume <uid>` | `--resume` of a daemon session | plain | 1 |
| fatal | `local-runtime.ts:1940` | `[error] the local agent could not start (worker <phase>: <reason>)` | worker start | plain | 1 |
| fatal | `engine-select.ts:216` | `[pod] cluster auth failed: <message>` *run* / `[container] failed: <message>` | engine auth | plain | 1 |
| recoverable | `session-saver.ts:352,358` | `[session] not saved: <id10> — <error> (any file on disk is from an earlier save)` | exit, save failed | plain | unchanged |
| recoverable | `main.ts:3468` | `[mcp] server "<name>" failed to connect: <message>` | MCP start | plain | — |
| warning | `connect.ts:302` | `[attach] warning: --insecure-skip-tls-verify skips TLS certificate verification (dev-only)…` | attach | plain | — |
| warning | `engine-runtime.ts:687` | ``[pod] warning: <name> is not in `tentacle ps` (could not record it: …) — remove it yourself when done`` | run | plain | — |
| warning | `attach-route.ts:333` | `` [deprecated] `tentacle connect` is now `tentacle attach` (…) — `connect` goes away in the next minor`` | `connect` alias | plain | continues |
| warning | `connect.ts:171,230` | `[config] <message> — using tui.theme auto` | bad theme or voice config | plain | — |
| info | `session-resume.ts:328` | `[resume] <full uid> — <title>` | `--resume` | plain | — |
| info | `session-resume.ts:131,189` | `[resume] no session "<id>"; starting fresh` | `--resume` | plain | — |
| info | `connect-resume.ts:167,198` | `[resume] <shortId> — <title>` | attach `--resume` | plain, **short id** | — |
| info | `main.ts:3154` | `[remote] session on the daemon` | `--remote-control` | plain | — |
| info | `main.ts:1733-1758` | `[skills]` / `[hooks]` / `[packages]` / `[agents] <line>` | pod session start | plain | — |
| progress | `engine-runtime.ts:663,772,1035` | `⠋ [pod] creating <name> (image <img>)…` (StatusLine, `status-line.ts:75`); non-TTY: grey line per phase | `run` / `attach` | spinner; grey | — |
| progress | `main.ts:3118,3140` | `[remote] <phase>` (`hop-targets.ts:270-581`, `resume-hosted.ts:52,96`) | open on the daemon | plain | — |
| progress | `main.ts:3124,3175`, `tui-sessions.ts:231` | `[session] still saving <ids>…` | slow exit save | plain | — |
| progress | `pod-binary-build.ts:343-387` | `[pod-binary] using cache <path>` / `building → <path>` | `run` | plain | — |

**Crash, Ctrl+C, signals.**
- `main.ts:3522` `process.exit(await main(argv))`, with **no** `uncaughtException` or
  `unhandledRejection` handler in `packages/*/src`. An error that escapes `main`
  prints Bun's own trace. *Unverified (I could not trigger one cheaply):* expect
  `error: <message>` plus stack, exit 1.
- TUI `/quit` exits 0 (`main.ts:3433`).
- Pod `run` Ctrl+C before mount: `process.exit(130)` (`k8s/pod-cleanup.ts:6`). Relay: 130 (`relay.ts:117`).
- The exec net exits 129 on SIGHUP and 143 on SIGTERM (`exec/process-group.ts:209-212`).
- Daemon: the first Ctrl+C stops it and exits 0 (`main.ts:1873-1931`).

### 2 · One-shot and `--plain`

stdout carries the model's answer only. Everything else goes to stderr: `AnswerSplit`, `render.ts:139`.

| Kind | Where | Text | Look | Exit |
|---|---|---|---|---|
| how-to-resume | `main.ts:3464` | `tentacle --resume <uid>` — **first** line, on purpose (`main.ts:3449`: a killed run still leaves it) | dim | — |
| trace | `render.ts:24,37,52` | `[tool] <name> <json args>` · `[result:ok\|error] <first line>` · `[diff] <path> (+a -r)` · `[background] job <id> <status> (exit=N): <cmd>` | plain | — |
| trace | `render.ts:81` | `[stopped: cancelled]` / `[stopped: max_iterations]` | plain | **0** on Ctrl+C (by reading: `agent.ts:1769` yields `turn_end`, `main.ts:3491` returns 0) |
| fatal | `render.ts:118` | `[error] ${String(error)}`, so `[error] Error: boom` and *run* `[error] ModelConnectionError: could not connect…` | plain, **class name shown** | 1 |
| info | `run-usage.ts:92` | *run* `[usage] rounds=0 (the provider reported no usage) wall=1.5s` (key=value) | plain | — |
| info | `usage-report.ts:262` | `[usage] 3 round(s), 1200 in / 300 out, …` (prose, `logs --usage`) | plain | — |
| warning | `render.ts:71,75` | `[truncated] …`, `[empty turn] …` | plain | — |

Machine-readable: `--json` only on `logs`, `explain`, `config get/list`. No `--json` on the one-shot,
`ps` or errors. Errors are never machine-readable; scripts get the exit code only.

### 3 · The daemon (`tentacle daemon`)

| Kind | Where | Text | Exit |
|---|---|---|---|
| info | `main.ts:1882-1890` | `daemon listening on <url>` · `A2A on …` · `MCP on …\n  <hint>` (no tag) | — |
| info | `main.ts:1894,1899` | `[daemon] <config notice>` · `[daemon] <model notice>` | — |
| log | `main.ts:1869` + ~111 `onAudit` sites (`relay-link.ts`, `push-notifier.ts`, `device-accept.ts`, `ws-server.ts`, `session-host.ts`, …) | `[daemon] relay-ready 3f2a91c0` · `[daemon] push-dropped link-down` · `[daemon] session-refused sessions 8/8`: kebab event + args, **no time** | — |
| recoverable | `main.ts:1870` | `[daemon] error: <message>` (a turn's error) | — |
| fatal | `main.ts:1841,1933` | `\n[daemon error] <message>` | 1 |
| pod log | `pod-resident.ts:315,352` · `serve.ts:1701,1771` | `error: <message>` (no tag; inside `[daemon] …` on the pod stream) | — |
| exit report | `engine-runtime.ts:262` | `[container] <name>: daemon stopped unexpectedly · log: ~/…/daemon.log` | — |
| `daemon stop` | `daemon-stop.ts:168-241` | `[daemon stop] no tentacle daemon runs for <cwd>` *run* (**0**) · `refused: … — pass --yes` (1) · `refused: nothing was signalled` (**1**, the answer was «no») · `still stopping (pid N) … — check: tentacle ps` (1) | as listed |
| relay | `relay.ts:782-880` | `[relay] …` · `[<noun>] <name> stays up: \`<attach>\`… (log: <path>)` | 1 |

### 4 · Subcommands: errors and successes

| Command | Error shape | Success shape | Notes |
|---|---|---|---|
| `config get/set/unset/list/migrate` (`config-run.ts`, 27× `code: 1`) | `[error] …` + hint line *run* | `key = value  # default` on stdout | `[warning] … chmod 600 it` (`:793`); «no» to a y/N → `cancelled`, **130** (`:649`); `config list` with no file → `[error] no config file …` but **exit 0** (`:911`) |
| `explain` (`explain.ts:448`) | `[error] unknown config key "k"` + 2 hint lines *run* | prose on stdout | its hint: «run `tentacle explain` **for** the top-level keys»; `config`'s: «… **to see** the top-level keys» |
| `logs` (`logs-cmd.ts`, 35 `[logs]` lines) | `[logs] cannot reach …` / `[error] … is not a valid session id` | events on stdout; the file path as `[logs] <path>` on stderr | the watch overflow → **2** (`:639`), a runtime fault, not usage |
| `ps` | `[error] only -o wide, …` + usage *run* | table on stdout; dim hint *run* | `-q` for scripts |
| `rm` (`kept-cmd.ts`) | `` [error] no kept container or pod named "x" — see `tentacle ps` `` *run* | name on stdout | `[warn] its entry … was not dropped` (`:491`) |
| `attach` | `[error] <name>: …; retry in a moment` (`attach-run.ts`) · `[<noun>] failed: …` | the TUI | |
| `pair` (`pair.ts`, 15 `[pair]`) | `[error] …` *and* `[pair] …` *and* `\n[pair error] …` | QR + `[pair] removed the old entry …` on **stdout** (`:880`) | «cancelled.» / «not added.» end in a **full stop**, unlike every other line; cancelled → **1** |
| `devices` (`devices-cmd.ts`) | `[error] …` + a sentence on a 2nd line | list on stdout | |
| `update` (`update.ts`) | `[update error] …` (4) **and** `[update] … runs from source` (exit 1) *run* | result on stdout | |
| `voice` / `desktop` | `[error] missing/unknown argument` + usage *run* | status on stdout | |
| `packages` (`packages-cmd.ts`) | `packages: <error>` (colon form, the only one) | stdout | |
| `hooks trust` | `usage: …` with no error line before it | `revoked: …` on stdout | |

### 5 · Phone app (only what the person sees)

| Kind | Where | Text | Look |
|---|---|---|---|
| fatal (attach) | `session-view.ts:285-312` | `Can't connect — the computer is unreachable or refused this app` · `That computer did not answer in time` · `That computer has too many sessions open — close one there and try again` · `This session is gone from that computer` | banner, triangle icon, tone error, Retry (`HeaderPane.tsx:29-43`) |
| ended | `session-view.ts:327-336` | `This session was closed from another device` · `…deleted from another device` · `That computer lost this session — reconnecting…` | banner: check / trash / wifi-slash |
| info | `session-view.ts:286` | `This session is archived` + Reopen | banner, archive box |
| offline | `session-view.ts:439`, `workflow-landing.ts:68`, `project-new-session.ts:16`, `session-info.ts:1375`, `browser-view.ts:127`, `ArtifactGallery.tsx:105` | `Reconnecting to that computer…` · `Offline — reconnecting…` · `Offline — reconnecting` · `Offline — showing nothing until reconnected` · `Offline — the switches can't be changed until reconnected` · `Offline — reconnect to see its artifacts` | banner / inline grey |
| placeholder | `session-view.ts:420,432`, `ComposerPane.tsx:192` | `Not connected — tap Retry` · `Session closed` · `This session has ended` | composer |
| state | `session-view.ts:388-438` | `Loading…` · `Closed` · `Reopening…` · `Ended` · `Reconnecting…` | header |
| recoverable | `session-info.ts:627`, `browser-view.ts:119`, `session-screen-controller.ts:1501`, `workflow-start-controller.ts:515-613`, `workflow-edit-controller.ts:676,1098`, `dictation.ts:230` | `Couldn't switch: <why>` · `Could not read the output: <why>` · `The start failed (<why>)` · `The review did not answer (<why>)` · `Could not check the save (<why>)` · `Dictation couldn't start — tap the mic to retry` | inline / toast |
| needs update | `session-info.ts:610`, `browser-view.ts:123`, `pq-select.ts:189` | `The tentacle on <computer> can't … — update it.` (**full stop**) · `Update the app — this build can't sign in…` | inline |
| push | `push-render.ts:205` | `Turn failed` / `Turn failed: <why>` | iOS notification |
| in chat | `transcript.ts:190,199` | `○ Warning · The model returned an error` + `⎿ <why>` (D10) · `Connection lost mid-reply · showing what arrived` | notice rows (notices-audit) |

### 6 · In the TUI, not notices (real frame, `frame.ts`)

| Kind | Where | What is drawn | Look |
|---|---|---|---|
| model error | `tui/state.ts:504,515` | `○ Warning · The model returned an error` / `  ⎿ Error: could not connect …` | amber ○, grey text; the **detail repeats «Error:»** (`String(error)` upstream) |
| tool error | `tui/render-lines.ts:737,697` | `● <tool>` + `⎿ <result>` | **the same ● as success, red vs green only.** The body is red. A `shell` row adds `exit=1`; a desktop/browser one adds `not done: …` (23 texts); other tools may show only a red body |
| refused call | `permission-reply.ts:357`, `render-lines.ts:686` | `✗ Denied · <reply>` | red ✗ plus a word (shape and word: fine) |
| sub-agent / job end | `subagent-view.ts:148`, `job-drawer.ts:159-167`, `background-list.ts:609` | `✗ cancelled` · `✗ exited (2) · 4s` · `✗ stopped` · `✓ exited (0)` | glyph plus word: fine |
| MCP panel | `mcp-panel.ts:33` | `✗ failed` | glyph plus word |

## Implementation

*(empty: an eval. Filled only if promoted.)*

## Execution

*(empty.)*

## Review

*— claude-opus-5-5, 2026-12-07*

### Verdict

**Yes, worth a refresh. Use one voice taken from the chat, not a new one.** The chat
already has a settled vocabulary (D2/D5/D6), and the out-of-chat world matches none of
it. The work is mechanical and wide: ~320 call sites across ~35 files. There is no
design risk if the sites go through ONE pure module, and a test that forbids a new
`[tag]` literal.

### Inconsistencies (concrete)

1. **Eleven ways to say «error».** `[error]`, `[config error]`, `[attach error]`,
   `[pair error]`, `[daemon error]`, `[update error]`, `[daemon] error:`,
   `[attach] error:` (`connect.ts:111`), `[<noun>] failed:`, `error:` (daemon log),
   `packages: …`. One command (`pair`) uses three of them. `update` uses
   `[update error]` and `[update]` for two failures with the same exit code.
2. **Four ways to say «warning».** `[warn]` (`kept-cmd.ts:491`), `[warning]`
   (`config-run.ts:793`), `[attach] warning:`, `[<noun>] warning:`. The chat says
   `○ Warning · …`. Many real warnings carry no word at all (`[mcp] … failed to connect`,
   `[session] not saved:`, `[deprecated]`).
3. **A blank line before some errors.** The five `\n[x error]` prefixes and the
   one-shot `errorLine`. Every other error is flush.
4. **Class names and doubled «Error».** `[error] Error: boom` (`render.ts:119`),
   *run* `[error] ModelConnectionError: …`, a raw errno as the whole message
   (`[config error] EEXIST: file already exists, mkdir …`), and in the TUI
   `⎿ Error: could not connect…`.
5. **Exit codes say different things for the same event.**
   - Usage errors exit 1 in ~50 places and 2 in 3 (serve rename, model alias,
     `pair --forget <line>`).
   - The `logs -f` overflow exits 2 but is not a usage error.
   - Cancelling exits 0 for a one-shot Ctrl+C (by reading), 1 for `pair` and for a
     «no» to `daemon stop`, and 130 for `config`, pod `run` and relay.
   - «Nothing to do» exits 0 for `daemon stop` and `logs`, yet `config list` exits 0
     while printing `[error] no config file`.
6. **How-to-resume has five forms.** The bare dim command (`/quit`, attach, one-shot;
   already the owner's choice) sits beside:
   - `detached · session <uid> runs in the daemon for … · back: tentacle attach <uid> · …` (one long line);
   - `[pod] <name> still running · tentacle attach <name>` (grey, tagged);
   - `[resume] … — resume it with: tentacle --resume <uid>` (inside an error);
   - `[attach] N queued messages stay … in session <short>` (dim, tagged).
7. **Commands are written three ways.** In backticks (25 sites, e.g. ``see `tentacle ps` ``),
   bare after a label (54: `check: tentacle ps`, `back: tentacle attach …`,
   `resume it with: …`), and the bare dim line (4).
8. **Ids are written three ways.** Full uid in quotes (`[resume] session "<uuid>"`), the
   10-character id (`[session] not saved: 3f2a91c07d`), and the 8-character short id
   (`shortId`, audit lines). Hints mix «(or /sessions)», «— see …», «; not starting».
9. **Two greys.** ESC[90m (`styleInfo`) and ESC[2m (`dimIf`) both mean «quiet», and are
   chosen by file, not by kind. Errors and warnings are never marked: no bold word, no hue.
10. **Colour-blind gap in the TUI.** A failed tool's `●` differs from a successful one
    by hue only (`render-lines.ts:737`). The words in the body often save it, but not
    always.
11. **The phone mixes separators and verbs.** `—` vs `·`; «Couldn't X:» / «Could not X:» /
    «The X failed (…)» / «Turn failed: …»; «Offline — reconnecting…» with and without the
    ellipsis; two lines end in a full stop.
12. **Two usage summaries.** `[usage] rounds=0 … wall=1.5s` (one-shot) and `[usage] N round(s), …` (`logs --usage`).

### The proposal: kinds → one form each

**Variant A (recommended): the chat's words, no ring in the shell.**

| Kind | Terminal (outside Ink) | TUI chat (D6, unchanged) | Phone | Exit |
|---|---|---|---|---|
| fatal | `Error · Couldn't <verb> <what>` / `  ⎿ <why>` / dim `<next command>` | a turn that fails is a warning (the session goes on) | banner: icon (shape) + `Can't <verb> · <why>` + Retry | 1 |
| usage | `Error · <problem>` / dim `usage: …` | — | — | **2** |
| warning / recoverable | `Warning · <what>` / `  ⎿ <why>` | `○ Warning · <what>` / `  ⎿ <why>` | `○ Warning · …` in chat; inline `Couldn't <verb> · <why>` | unchanged |
| info | grey sentence, no prefix | `○ <text>` grey | grey | — |
| how-to-resume | the bare command, dim, alone; last line (one-shot: first, as today) | — | — | — |
| progress | TTY: `⠋ <Doing X>…` (StatusLine); non-TTY: one grey line per phase | — | `Doing X…` | — |
| log (daemon, relay, pod files) | `HH:MM:SS <event> k=v`, no `[daemon]` | never shown | — | — |
| interrupted | grey `Stopped · you pressed Ctrl+C` | — | — | **130** |

- The word carries the kind: `Error`/`Warning` in bold. Hue only reinforces it
  (red/yellow on the word only), so the owner reads it without colour, as D2 says.
- Tool failures in the TUI draw `✗`, a shape like `✗ Denied`, not a red `●`.
- Wording rules (extend notices-audit §3):
  - No `[tag]`: the subject goes in the sentence.
  - `«·»` joins facts. Capital first letter, no full stop.
  - No class names and no `Error:` in a detail. An errno goes in parentheses after the human sentence.
  - Commands are bare, never in backticks. A command alone on its line is dim.
  - The short id (8) goes in prose. The full uid appears only inside a command.
  - Paths are shown with `~`.

**Variant B:** A plus the `○` ring on every terminal line (`○ Error · …`). Full parity,
but in the shell only tentacle speaks, so the ring tells nothing apart. It costs two
columns and makes grep harder. Not recommended.

**Exit-code table (both variants).** 0 done, including nothing to do · 1 failed ·
2 usage · 130 interrupted or declined · 129/143 HUP/TERM (exec net, unchanged). No other codes.

### Risks

- **Tests pin today's strings.** `main.test.ts`, the pod/relay tests, `transcript-parity.test.ts`
  (phone) and `scripts/test/*` grep for `[error]`, `[pod]`, `[daemon]`. The migration is
  mostly test churn, so it needs one helper and a codemod-style pass per package, not a
  hand edit.
- **Scripts that parse stderr.** Public users may grep `[error]`. The exit code is the
  contract. A changelog `changed` fragment must say so, since v0.11 is public.
- **Exit 1 → 2 for usage** is user-visible for anyone checking `$? -eq 1`. Same changelog line.
- **`[hook]` and `[background]` reach the model** (`agent.ts:3641`, `render.ts:52`, prune's
  `startsWith("[hook]")`, `prune.ts:389`). They are not terminal lines and must not be
  renamed by a blind replace.
- **The daemon log format.** `tentacle logs` reads the session log, not the daemon's
  stderr, so it is unaffected. Bench and orchestration scripts may grep
  `daemon listening on`: check them before changing it.
- **§7 «never write raw to the terminal while Ink owns it».** The new helper must stay a
  string builder. Writing stays with the existing sinks (`err`, `createStderrSink`,
  StatusLine). No new writer.

### Not verified

- What an uncaught exception prints (no cheap trigger found). The one-shot's Ctrl+C exit 0
  comes from reading `agent.ts:1769` and `main.ts:3491`, not from a run.
- The phone texts come from the pure modules, not from a device.
- The proposal's lines are drawn, not produced by code.
- Kit gap to report (MOCKUP-BRIEF rule 9): `K.banner` (`kit.js:525`) draws text only. The
  real banner has a tone and an SF Symbol (`HeaderPane.tsx:29-43`), so the catalogue's
  phone banners lack their icon.

### Owner questions (one at a time)

1. **Variant A or B?** A = `Error · …` / `Warning · …` / grey info in the shell, ring only
   in chat. B = the ring everywhere. → **Recommend A.**
2. **Add `Error ·` as a third word, used only outside the chat** (a command that did not
   happen, exit ≠ 0)? In chat a failure stays `Warning`, because the session goes on.
   → **Recommend yes.**
3. **Exit codes: usage → 2 everywhere, Ctrl+C or a «no» → 130 everywhere**, the logs
   overflow → 1? It is visible to scripts, so it gets a changelog line. → **Recommend yes.**
4. **The daemon's log: drop `[daemon]`, add the time** (`12:26:09 relay-ready 3f2a91c0`)?
   → **Recommend yes.** Check the bench scripts first.
5. **A failed tool in the TUI gets `✗` instead of a red `●`?** → **Recommend yes**
   (colour-blind; `✗ Denied` already exists).
6. **Phone: apply the wording rules** (`·`, «Couldn't <verb> · <why>», one «Offline ·
   reconnecting…»), keeping the icons? → **Recommend yes.**

### Owner decisions

- **Q1 — Variant A** (owner 2026-12-09): `Error · …` / `Warning · …` / grey info in the shell, the `○` ring only in chat.
- **Machine-readable output** (owner 2026-12-09, «sì aggiungi json»): `say.ts` gets a second renderer — one JSON object per message on stderr (`--json` / an env switch), fields `level`, `code` (a STABLE id, e.g. `config.not_a_folder`; the words may change, the code may not), `what`, `why`, `errno` (when there is one), `next` (the command, or null), `exit`. New task **`feat/cli-voice-json`**, right after `feat/cli-voice` (same module).
- **Q2 — `Error ·` only outside the chat: yes** (owner 2026-12-09). Shell: a command that did not happen, exit ≠ 0. Chat: a failure stays `Warning` (the session goes on).
- **Rule: always drop superfluous information** (owner 2026-12-09, «cerchiamo di togliere sempre informazioni superflue»). Every message is checked against it: keep only what the reader needs to understand or act; no repeated subject, no internal ids/paths/class names unless they are the thing to act on, no «please», no restating the command just typed. When in doubt, cut. Applies to every task of this eval (and to the JSON `what`/`why`).
- **Q3 — exit codes: yes** (owner 2026-12-09): 0 done (incl. nothing to do) · 1 real failures only · 2 EVERY usage error · 130 every interruption (Ctrl+C, a «no» to a confirm; the one-shot included) · 129/143 unchanged. Script-visible → a changelog fragment (`fix/exit-codes`).
- **Q4 — daemon log: yes** (owner 2026-12-09): drop `[daemon]`, prefix the local time — `HH:MM:SS <event> k=v`. Checked: no bench (harness-compare) or orchestration script parses `[daemon]`.
- **Q5 — failed tool glyph: NO for now** (owner 2026-12-09, «per ora teniamo solo il colore»): the TUI keeps the same `●`, red vs green. Task 6 `fix/tool-fail-glyph` is dropped; reopen only on the owner's word.
- **Q6 — phone wording: yes** (owner 2026-12-09): the §5 strings onto the rules (`·` joins facts, «Couldn't <verb> · <why>», ONE «Offline · reconnecting…», no full stop, no superfluous info), icons kept.
- **Go** (owner 2026-12-09): all answered; the tasks below are queued (task 6 dropped by Q5; `feat/cli-voice-json` added).

*— claude-opus-5-5, 2026-12-09 (orchestrator, recording the owner's answers)*

### Proposed tasks (nothing added to `TODO.md`)

| Order | Task | Size · Blast | Suited |
|---|---|---|---|
| 0 | docs: mark the 5 merged items in `TODO.md` (`:34,51,53,55,57`) done (direct to `main`) | — | any |
| 1 | `feat/cli-voice`: one pure module (`cli/src/say.ts`: `error/warning/info/command/progress/log` → string, colour by the stream's `termOf`) + a lint test that fails on a new `"[tag] "` stderr literal in `cli/src`; migrate `main.ts` pre-mount/exit lines and the exit-line family (detach-line, kept line, `[resume]`, `[attach]`) | M · cross-module | strong |
| 2 | `fix/exit-codes`: the table above, pinned by one `main` dispatch test per code | S · cross-module | Sonnet |
| 3 | `feat/cli-voice-subcommands`: config, explain, logs, rm, devices, pair, update, voice, desktop, packages, hooks onto `say.ts` | M · cross-module | Sonnet |
| 4 | `feat/cli-voice-pod-daemon`: engine/pod/relay/daemon lines; daemon log `HH:MM:SS event`; one-shot trace and one usage format | M · cross-module | strong (touches the daemon's stderr contract) |
| 5 | `fix/error-detail-clean`: no class name or `Error:` in any detail (`render.ts:119`, `tui/state.ts:515` input, `[config error]` errno) | S · contained | any |
| 6 | `fix/tool-fail-glyph`: `✗` for a failed tool row (`render-lines.ts:737`) | S · contained | any |
| 7 | `fix/phone-wording`: the phone strings in §5 onto the rules; `transcript-parity` kept green | S · contained | any |

Tasks 1, 3 and 4 share `say.ts`. 1 goes first, then 3 and 4 can run in parallel (disjoint
files). 2, 5, 6 and 7 are independent.
