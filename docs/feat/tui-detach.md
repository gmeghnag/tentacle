# feat/tui-detach — `/detach`: leave the session working in the background

> **Status:** implementation — APPROVED (orchestrator, delegated by the owner 01/12)
> **Branch:** `feat/tui-detach`
> **Type:** feat · **Size:** M · **Blast:** load-bearing (session hand-over, writer class, TUI teardown) · **Suited:** Opus executes; mandatory fresh-context Review red-teaming "one session path", "single broker", "one writer class per session", the pod lifecycle `--rm` net
> **Changelog:** `changelog.d/tui-detach.added.md`

> **OWNER AMENDMENT (01/12 19:25 — in scope of THIS task):** «oggi con /remote-control se poi fai quit lo manda in bg il daemon, invece se faccio /quit devo uscire, solo /detach deve uscire mandando in bg».
> - `/quit` ALWAYS means «end it»: in a local TUI that did `/remote-control` (session now hosted by the daemon), `/quit` must CLOSE the session (the daemon ends it → archived, as `session/close` does), not leave it running in the background as today. If another client is attached (the phone, a `connect`), ask once in the TUI («the phone is on this session — end it for everyone? y/N»); N = stay.
> - `/detach` is the ONLY command that leaves the session running in the background and exits.
> - On `connect`: `/quit` keeps today's meaning ONLY if the owner's nomenclature eval (docs/eval/session-verbs.md, running) does not change it — implement the local/remote-control case now; leave `connect` as is and note it in Notes/debt.
> - Tests: red first for «remote-control then /quit → the daemon session is closed (archived)», and «… with the phone attached → asks; N keeps it».

## Context

*— claude-opus-5-5, 2026-12-01*

**The ask (owner, 01/12 18:35):** «mettiamo a lavorare detach che fa come il
remote-control + quit ma senza controllo remoto, semplicemente lascia lavorare il
daemon in background». A new TUI command `/detach`:

- **Local TUI** (in-process worker): hand the session to the project's `tentacle
  daemon` through the SAME hand-over `/remote-control` uses, then exit. No daemon
  running → start one **local-only** (no relay, no pairing; `127.0.0.1`, port 0).
  One running (with or without relay) → reuse it as is. The exit line says where
  the session lives and how to come back.
- **`connect`:** `/detach` = today's quit (which only detaches), by name.
- **Pod/container (`run`/`attach`):** close the TUI keeping workload and session
  (today's no-`--rm` window close). `--rm`: never silently delete (below).
- Refuse with one clear line where it cannot apply.

**History.** Branch `archive/tui-detach-1411`, `docs/feat/tui-detach.md`
(revision 4, 14/11, never merged). It predates the daemon hand-over
(`/remote-control`, session-hop) and chose «the TUI process itself goes headless,
no second process». The owner's 01/12 direction SUPERSEDES that mechanism. What
still holds from it, carried here:

- **User contract:** the shell prompt comes back clean like `/quit`; nothing is
  lost (turn, background jobs, sub-agents, queued messages, permission policy);
  the session is findable in `tentacle ps`; `--rm` is refused with one clear line;
  another TUI on the session → just leave it to that TUI.
- **H0 terminal probes** (archive, 14/11): a process that handles SIGHUP survives
  tmux `kill-pane`, Terminal.app and iTerm2 window closes (one SIGHUP + stdin
  end, no SIGTERM/SIGKILL); piped children in the same process group DIE at the
  hangup. **Consequence here:** keeping the TUI process alive headless is fragile
  (MCP children die with the window). This plan needs none of it: the session's
  work moves to the daemon, its own session, separate and detached from the
  terminal (`serve-start.ts:99-104`), and the TUI exits normally.

What does NOT carry over: the round-boundary `session/yield` (no such request
exists: `rg "session/yield" packages/protocol/src` → none), the headless process,
the `local-<uid8>` record, `attach local-…`.

**Repro (the capability is missing), 2026-12-01, base `c6c15ef2`:**

```
$ rg -c '"/detach"' packages/tui/src
(no output, exit 1)
$ ls packages/tui/src/commands/
agents.ts apps.ts artifacts.ts attach.ts browser.ts clear.ts close.ts compact.ts context-window.ts context.ts copy.ts dispatch.ts exit.ts help.ts mcp.ts model.ts move.ts pair.ts previews.ts registry.ts remote-control.ts rename.ts retry.ts save.ts schedule.ts sessions.ts settings.ts skills.ts tokens.ts tools.ts workflow.ts
```

No `detach.ts`. And an auto-started daemon always comes up WITH the relay: its
argv has no `--no-relay` (`serve-start.ts:225-236`), and `relayChoice` defaults to
the relay being on (`serve-relay.ts:67-73`).

## Implementation

*— claude-opus-5-5, 2026-12-01*

### Load-bearing assumption

**Quitting a TUI whose session is on the daemon DETACHES; it never closes the
session.** `/detach` on a local TUI is then just "the `/remote-control` hop, then
the normal exit".

- `hop-runtime.ts:256-262`: the facade's `dispose`, at the daemon place, calls
  `current.release()`, never `dispose()`, because a close would ARCHIVE the
  session (RA3 design 8).
- `local-runtime.ts:1659-1668`: `release` flushes (`allFlushed`), seals the
  controllers, `detachAll()`, closes the client. No `session/close`.
- `main.ts:2982-2996`: the worker TUI's teardown is `facade.dispose()`. After it,
  at the daemon place, main already prints
  `[remote] session <uid> stays on the daemon — resume: tentacle --resume <uid>`.
- `resume-hosted.ts:1-5,57-70`: `tentacle --resume <uid>` of a daemon-held
  session attaches to it (`attachTo … {reopen}` then `{adopt}`), and starts the
  daemon if none runs. **This is the real "come back" command today**, and it is
  clean. (`connect` also works but needs a URL; we print `--resume`.)

The executor proves this FIRST with test T1 (below) before writing the command.

### Preconditions

- **The hand-over is one path.** `/remote-control` is `requestHop(raw,
  "remote-control")` (`commands/remote-control.ts:15`). It parses to
  `{target:"daemon", keep:true}` (`hop-command.ts:251-255`) and goes through
  `hopStep` (`hop-command.ts:344-378`), `useHop.startHop` (`useHop.ts:189-325`),
  the feed, `hopPlan` (`hop-plan.ts:125-196`) and `daemonTarget`
  (`hop-targets.ts:301-360`). Writer-class marker and `session/open{adopt}`
  belong to `session-hop.ts` (`:127-132`). `/detach` reuses all of it, no copy.
- **Turn boundary.** A hop starts only at a true idle: no turn running and the
  daemon queue empty (`hopReady`, `hop-command.ts:336-338`). Typed mid-turn, it is
  QUEUED and started from App's idle effect (`useHop.ts:390-405`). `hopPlan`
  REFUSES running background jobs and sub-agents (`hop-plan.ts:182-189`, hop Q2:
  "refused, never killed").
- **Daemon auto-start.** `daemonTarget` calls `ensureDaemon({config})` when no
  daemon runs (`hop-targets.ts:317-341`). `ensureDaemon` spawns `tentacle daemon
  --host 127.0.0.1 --port 0 [--profile] [--model]`, detached, logging to
  `<daemonStoreDir>/daemon.log`, and waits for its record (`serve-start.ts:182-294`).
  `serve --no-relay` exists (`flags.ts:160`) and wins over config
  (`serve-relay.ts:53-55`).
- **Hop availability.** The TUI gets a `hop` feed only on a hop-capable origin
  (local worker or a hop target). `run`/`attach`/`connect` get none, and
  `hopStep` answers "not available here" (`hop-command.ts:355-357`). The live
  place is `targetFeed.current().place`: `local | workload | daemon`
  (`app-types.ts:547-589`).
- **`connect` quit only detaches:** `detachOnQuit: true` (`connect.ts:411`), and
  `/exit` leaves at once even mid-turn (`run.tsx:78-79`, `useQuitClear.ts:162-208`).
- **Pod TUI.** Its `dispose` closes the sessions (`local-runtime.ts:1649-1657`
  `closeSessions`). `release` detaches (above). The pod daemon is resident and the
  pod stays up: "closing the TUI detaches — the pod stays up"
  (`engine-runtime.ts:1317`, `:1347-1349`). Engine TUI teardown:
  `finish ? finish(inkRan) : runtime.dispose()` (`main.ts:1948`). A detached run's
  TUI has `finish` (`attach-run.ts:571-600`); its branch 1 is "release, leave,
  nothing ends".
- **Single broker:** unchanged. The hop builds the daemon runtime on the ONE
  `HopShared` broker (`resume-hosted.ts:38-39`). `/detach` adds no runtime and
  no broker.

### Design

A pure decision plus three thin executors. No new protocol, no new on-disk
format, no new runtime.

**D1 — pure `detachStep` (`packages/tui/src/detach-command.ts`, new).** Inputs:
`mode` (from the CLI, below), the live `place`, `hopping`, `hopQueued`, `running`,
`queued`, the parse (`/detach`, `/detach cancel`, anything else = usage).
Output: one of `hop{spec}` | `queue{spec}` | `cancel` | `leave` | `notice{text}`.

| mode (CLI) | place | → |
|---|---|---|
| `hop` (local worker) | `local` | the `hopStep` result for spec `{target:"daemon", keep:true, detach:true}` (start / queue / its notices) |
| `hop` | `daemon` (after `/remote-control`, or `--resume` of a daemon session) | `leave` |
| `hop` | `workload` (reached by `/move`) | notice `can't detach from <workload>: /move local first` (as RA1 row 5, `hop-plan.ts:83-84`) |
| `leave` (`connect`, `run`/`attach` without `--rm`) | — | `leave` |
| `refuse:<text>` (`run --rm`, or a detached run with `rm: true`) | — | notice `<text>` |
| absent (`--plain`, one-shot) | — | notice `not available here` |

`/detach cancel` maps to the hop cancel (`useHop.ts:362-372`). Usage line:
`Usage: /detach · /detach cancel`.

**D2 — hop spec flag.** The daemon arm of `HopSpec` gets an optional
`detach?: true` (`hop-command.ts:63`). It survives queuing, as `remoteOff` does
(`:56-61`). Downstream:

- `daemonTarget` passes `relay: spec.detach !== true` to `ensureDaemon`. When
  `false`, `ensureDaemon` adds `--no-relay` to the argv. A daemon that is already
  running is reused as is, relay or not.
- The "started the daemon" notify is unchanged; it is lost with the exit anyway,
  and the exit line names the daemon.
- `remoteSide(spec)` (`remote-control-view.ts:22`) returns `null` for a detach
  spec. No "remote control" wording, no `/pair` hint.
- The queued notice says `detaching after this turn — /detach cancel`.

**D3 — after the hop, exit (`useHop.ts`).** On `moved` for a spec with
`detach: true`: no wake (`hopWakeStep` is skipped; a wake would start an unasked
turn on the daemon), no moved notice, and call the host's `exitDetached()`. That
is the quit path's `exit()` (`useQuitClear.ts:115`), behind a ref so the quit
confirmation is never asked. Teardown is the existing one: `facade.dispose()`
releases at the daemon place. On `failed`: one notice, the TUI stays where it was
(the hop's own rollback, unchanged).

**D4 — `leave` executor.** The TUI calls `detach.leave()` (the CLI's callback,
which marks "detached") and then `exit()`. Per CLI:

- `connect`: no-op mark (its quit already detaches).
- `run`/`attach`: the teardown at `main.ts:1948` becomes
  `detached ? runtime.release() : …`.
- Detached run without `--rm`: `finish` gets a `detached` branch equal to its
  branch 1 (`attach-run.ts:574-580`: disarm, release, leave) plus `lastOut()`.

**D5 — `--rm` (pod lifecycle, AGENTS §7).** `/detach` never deletes and never
leaves a delete net armed behind a detach:

- Plain `run --rm`: its exit net deletes unconditionally (§7). So
  `refuse:"started with --rm: /detach would delete the workload — /quit ends it; run without --rm to detach"`.
- TUI of a detached run with record `rm: true`: it owns the net, and a detach of
  the last TUI would delete it. So
  `refuse:"this run was started with --rm — /quit ends it; close the window to leave it to another terminal"`.

Both are decided by the CLI, which already knows the run's `rm` (`engine-runtime.ts:274`,
`attach-run.ts` plan `rm`), and passed in `mode`.

**D6 — exit line (pure, `cli/src/detach-line.ts`, new).**
`detachedLine({uid, cwd, pid?, relay})` returns:

```
detached · session <uid> runs in the daemon for <~cwd> (pid N) · back: tentacle --resume <uid>
```

The pid comes from `pickDaemon` over the records at exit, and is omitted when
not found. If the daemon has a relay: `· paired phones can follow it`. On a pod:
`detached · <engine>:<name> stays · back: tentacle attach <name>` — "stays",
not "keeps running": the workload and its resident daemon stay, but a pod daemon
takes its model from the window that just left, so nothing runs in there. On
`connect`: the existing quit line, unchanged. It is printed after Ink unmounts
(AGENTS §7, as `main.ts:2990`), and it replaces the `[remote] … stays on the
daemon` line only when `/detach` asked for the exit.

#### Orchestrator decisions

1. **A running turn: QUEUE to the turn boundary, as `/remote-control` does.**
   `/detach` typed mid-turn says `detaching after this turn — /detach cancel`;
   the turn and the queued messages run to the end locally, then the hand-over
   runs and the TUI exits. The turn is never cut and nothing is lost. The owner
   said «come il remote-control», and that is its behaviour (`hop-plan.ts:191-194`).
   Rejected: moving a turn mid-flight (needs a new `session/yield` primitive
   plus a continuation, which is the archive's L-size design) and a headless
   wait (H0: MCP children die at the hangup). Gap from the literal «a running
   turn keeps running there»: it finishes HERE, then the session continues
   THERE. Recorded as a known limit; a follow-up can add a round-boundary yield.
   **One host cannot queue: a pod.** Its daemon gets the model through this
   window (`--model-proxy`) and cancels the hosted turn when its last client
   leaves (`daemon/src/connection.ts` `hosted.cancel()`), so a `leave` mid-turn
   would CUT the turn. There is no hop to queue (the session is already where it
   stays), so `/detach` answers ONE line (`DETACH_TURN_LINK_NOTICE`) and does not
   exit; the boundary is `hopReady`, the same rule. A `connect` keeps its turn
   (the host daemon dials its own model) and leaves at once — `keepsTurn` on the
   feed is that one fact, required so no host can forget to answer it.
2. **Background jobs / sub-agents: REFUSE** with the hop's own lines
   (`can't move: a background job is still running`). They live in the worker
   and would die with the TUI. "Nothing lost" holds by refusal, never by killing.
3. **Local-only start = `--no-relay` on the auto-started daemon, nothing else.**
   A running daemon with a relay is reused (owner). Phone visibility therefore
   follows the daemon's existing relay rule, unchanged.
4. **Come back with `tentacle --resume <uid>`** (RA6). Also listed by `tentacle
   ps` (daemon sessions) and `/sessions`.
5. **`--rm`: refuse** (D5). No deletion, no armed net left behind.
6. **Another TUI on the session:** local worker sessions have only one TUI. At
   the daemon place `leave` only detaches this client, and the others stay.
   On a detached run, `leave` releases this TUI only (`lastOut` keeps the
   record right).

None of these weakens a §7 trust rule. The writer-class hand-over is the hop's,
untouched. Hence APPROVED.

### Files

1. `packages/cli/src/serve-start.ts`: `ensureDaemon` input `relay?: boolean`
   (default true) → `--no-relay` in argv when false.
2. `packages/cli/src/hop-targets.ts`: `ensureDaemon` seam type gains `relay`.
   `daemonTarget` passes `relay: spec.detach !== true`.
3. `packages/tui/src/hop-command.ts`: `detach?: true` on the daemon arm.
4. `packages/tui/src/detach-command.ts` (new, pure): `parseDetach`, `detachStep`,
   `DETACH_USAGE`, texts.
5. `packages/tui/src/remote-control-view.ts`: `remoteSide` → `null` for detach.
6. `packages/tui/src/useHop.ts`: a detach spec's `moved` → `exitDetached()`, no
   wake or notice. `requestDetach` wired through `detachStep`.
7. `packages/tui/src/commands/detach.ts` (new) + registry entry. Description:
   `leave this session behind, without ending it (cancel)` — true at every place
   (a pod's window leaves the workload; it never keeps the turn alive).
8. `packages/tui/src/app-types.ts`, `run.tsx`, `commands/context.ts`, `App.tsx`:
   the option `detach?: DetachFeed` (`{mode:"hop"} | {mode:"leave"; leave():void; keepsTurn:boolean} | {mode:"refuse"; text:string}`),
   passed through (wiring only).
9. `packages/cli/src/detach-line.ts` (new, pure).
10. `packages/cli/src/main.ts`: worker TUI `detach:{mode:"hop"}` + exit line.
    Engine TUI `leave`/`refuse` + teardown `release`. `connect.ts`: `leave`.
11. `packages/cli/src/attach-run.ts`: `finish` detached branch.
12. Help (`main.ts` HELP slash-command list, if commands are listed there),
    `docs/guide/remote.md` (a `/detach` section), `changelog.d/tui-detach.added.md`.

### Failure modes

| Case | Convergence |
|---|---|
| Daemon cannot start (bad config, token in env, timeout) | `ensureDaemon`'s `failed` notice (`serve-start.ts:203-208,271-293`). The hop fails and the TUI stays local, session untouched. |
| `TENTACLE_REMOTE_TOKEN` set | Same refusal as `/remote-control` (`serve-start.ts:203-208`). The TUI stays. |
| Running daemon is off-loopback/TLS (`refused` pick) | `not moved: <reason>` (`hop-targets.ts:343-345`). The TUI stays. |
| Turn running / queue non-empty | Queued (Decision 1). `/detach cancel` drops it. A second `/detach` says "a move is already queued". |
| Jobs / sub-agents running | Refused (Decision 2). The TUI stays. |
| Link drops mid-hop | The hop's rollback detaches, never closes (`hop-targets.ts:297-299`). No exit. |
| Hop succeeds, exit's `release` fails or races a turn | No turn runs (the hop needs idle). `release` flushes first. The daemon owns the session (writer class flipped by the hop). |
| Daemon dies after detach | The session is persisted daemon-side. `--resume` restarts a daemon (RA6). That restart uses the DEFAULT relay choice: known debt, noted. |
| Hop target is a workload (`/move docker`) | Refused (D1 table). Never a detach of a laptop-saved session into an unsaved place. |
| `--rm` | Refused (D5). |
| Pod `leave` mid-turn | REFUSED, one line (`DETACH_TURN_LINK_NOTICE`): the pod daemon cancels the hosted turn when its last client goes (`--model-proxy`), so leaving would cut it. Idle, the workload stays and `tentacle attach` comes back — but nothing runs in there without a window. |
| `/detach` with extra words | Usage line. Never accepted and ignored. |

### Tests

Red first, each on its property's assertion (§9). Fakes: the `use-hop.test.tsx` /
`remote-control-app.test.tsx` rigs, `serve-start.test.ts` (fake spawn), the
`hop-feed` stubs.

- **T1 (load-bearing, cli)** `remote-control-hop.test.ts`-style: after a daemon
  hop, the facade's dispose sends NO `session/close` (only detach). Spy on the
  daemon side. Proven by mutation: swap `release` for `dispose` → red.
- **T2** `serve-start.test.ts`: `relay:false` → argv contains `--no-relay`;
  default → it does not. A record that appears from another pid is reused, with
  no spawn.
- **T3** `session-hop-targets.test.ts`: a `detach:true` daemon spec calls
  `ensureDaemon` with `relay:false`; plain `/remote-control` with `relay:true`.
- **T4** `detach-command.test.ts` (new, pure): every row of the D1 table, the
  cancel paths, the usage line, and refuse texts passed through verbatim.
- **T5** App (`ink-testing-library`): idle `/detach` → hop started with the detach
  spec → on `moved` the App exits (Ink unmounted), no wake prompt sent. Mid-turn
  `/detach` → queued notice, then exit after the turn settles. Failed hop → one
  notice, still mounted.
- **T6** engine TUI: `/detach` → `release` called, `dispose` NOT called. With rm →
  the refusal line, still mounted, no release.
- **T7** `attach-run` `finish(detached)`: release + lastOut, no delete, net
  disarmed. With `rm: true` this path is unreachable (refused earlier; assert
  the mode).
- **T8** `detach-line.test.ts`: pid present/absent, relay suffix, pod form.
- Help/registry test (`commands-registry.test.ts`) lists `/detach`.

## Execution

*— claude-opus-5-5, 2026-12-01 (finishing a DeepSeek run stopped by the watchdog; its partial edits were kept where right)*

**Repro (missing at base, `HEAD` eb4afa91):** `git grep -c '"/detach"' HEAD -- packages/tui/src`
→ no output; `git grep -c no-relay HEAD -- packages/cli/src/serve-start.ts` → no
output; `git cat-file -e HEAD:packages/tui/src/commands/detach.ts` → `fatal: … not in 'HEAD'`.

**Load-bearing check (T1), first:** `remote-control-hop.test.ts` "feat/tui-detach
T1": hop with `{target:"daemon", keep:true, detach:true}`, then `facade.dispose()`
→ the daemon row is live, `archived:false`, `attached:0`. Green on the code as is.
So the assumption holds.

**As built (plan order):**
1. `serve-start.ts` `ensureDaemon` input `relay?: boolean` → `--no-relay` when
   `false`. (The DeepSeek draft compared `=== null`, so it never added the flag.
   T2 was red on that, then fixed.)
2. `hop-targets.ts` seam type `relay?`; `daemonTarget(deps, id, spec)` passes
   `relay: spec.detach !== true`.
3. `hop-command.ts` `detach?: true` on the daemon arm.
4. `detach-command.ts` (new, pure): `parseDetach`, `DETACH_SPEC`, `detachModeOf`,
   `detachStep` (D1 table; the `local` row delegates to `hopStep` and rewords its
   `/move` refusals), texts.
5. `remote-control-view.ts` `remoteSide` → `null` for a detach spec;
   `HopCommandKind` gains `"detach"`.
6. `useHop.ts`: `moved` + detach spec → `onDetached()` + `exitDetached()` (no wake,
   no moved notice); `requestDetach` executes `detachStep`'s one arm.
7. `commands/detach.ts` + registry entry (after `/remote-control`).
8. `DetachFeed` in `app-types.ts`, threaded through `run.tsx`, `index.ts`,
   `commands/context.ts`, `App.tsx` (`exitDetached` = Ink's `exit`, no quit dialog).
9. `cli/src/detach-line.ts` (new, pure): `detachedLine` (daemon/pod forms),
   `workloadDetachMode` + the two D5 refusal texts.
10. `main.ts`: worker TUI `detach:{mode:"hop", onDetached}`; exit line from
    `pickDaemon` over live records (pid omitted when not found). Engine TUI gets
    `workloadDetachMode` (rm from `run.rm` on a detached run, the `--rm` flag on
    a plain run); teardown `release()` when detached; pod exit line.
    `connect.ts`: `{mode:"leave", leave: no-op}`.
11. `attach-run.ts`: `finish(inkRan, detached)`. Detached → branch 1 + `lastOut()`;
    `Joined.rm` exposed.
12. `docs/guide/remote.md` `/detach` section; `changelog.d/tui-detach.added.md`.
    `main.ts` HELP lists no slash commands (the TUI's `/help` is the registry),
    so nothing changed there.

**Drift from Implementation:**
- `DetachFeed`'s `hop` arm carries `onDetached()` (the CLI's exit-line marker),
  where the plan's sketch had `{mode:"hop"}`. A pure table cannot own the
  callback.
- The exit line's relay suffix: on a daemon we STARTED it is exact (`relay:false`
  → no suffix). On a REUSED daemon it is read from the config's `relayChoice`,
  because `DaemonRecord` has no relay field. A daemon started earlier with
  `--no-relay` (a previous `/detach`, or by hand) can then be wrongly said to
  have "paired phones can follow it". This is debt. The exact fix is a relay
  bit in the daemon record (an on-disk format change, out of this plan).
- T5 uses the repo's existing fixed-`delay` App-rig pattern, not `until`.

**Tests (all green):** 12 files, `356 pass, 0 fail` (detach-app, detach-command,
detach-line, commands-registry, serve-start, session-hop-targets, attach-run,
resume-hosted, remote-control-hop, main, use-hop, remote-control-app).
`bunx biome check` on all 27 touched files: clean.

**Mutations (each red, then reverted):**
| Target | Mutation | Red test |
|---|---|---|
| `hop-runtime.ts` dispose @daemon | `release()` → `dispose()` | T1 (`archived` true) |
| `serve-start.ts` | `=== null` (the draft bug) | T2 (h) |
| `hop-targets.ts` | `relay: true` always | T3 |
| `useHop.ts` detach-exit branch | disabled | T5 idle + mid-turn |
| `main.ts` engine teardown | always `dispose()` | T6 |
| `attach-run.ts` finish | `detached` ignored | T7 |

**Gate:** not run here (the orchestrator's script runs it). Per-package `tsc -p
packages/cli|tui` is broken in this environment (no jsx/paths), so the root
typecheck is unverified until the gate.

### Fix round 1

*— claude-code_2-1-332_agent (Anthropic; the harness exports no model id), 2026-12-01*

Round 2's merge was reverted on three deterministic main-gate fails, plus one
MEDIUM finding. All four are fixed in the working tree (nothing committed here:
the executor is not allowed to commit).

1. **T8 "every generated block is current" (gate).** `/detach`'s row was missing
   from `packages/config/builtin-skills/tentacle/SKILL.md`. Ran
   `bun run skills:gen` (twice: once for the row, once after the description
   change below); `packages/cli/test/builtin-skills.test.ts` green.
2. **S0 command smoke (gate).** `SLASH_COMMANDS` gained `/detach` but
   `app-commands.test.tsx`'s registry list was not updated: red as reported
   (`@@ -10,2 +10,3 @@ … + "/detach"`). Added the name AND a real case —
   `/detach` on a host with no `DetachFeed` shows `detaching isn't available
   here`, and `/detach nope` shows `Usage: /detach · /detach cancel`.
   Mutation: `detach` dropped from `commands/registry.ts` → that case red.
3. **S11 `useHop.ts` guard (gate).** The three drivers never left
   `useHop.ts`; the *guard* was red because an earlier edit had folded
   `const hopIfQueued = useCallback(` onto two lines (a doc comment sharing the
   line). Reflowed to the one-line form — no behaviour change, `/detach` still
   calls `startHop` through `startHopRef`. Mutation: rename `hopIfQueued` →
   `hopIfQueuedX` in `useHop.ts` → guard red.
4. **Review Finding 1 (MEDIUM) — a pod `/detach` mid-turn CUT the turn.** True as
   reported: the pod daemon gets the model through the TUI (`--model-proxy`) and
   `connection.ts:361-365` cancels the hosted turn when the last serving client
   releases. `leave` mode had no boundary at all.
   - `DetachFeed`'s `leave` arm gains a REQUIRED `keepsTurn: boolean`
     (`app-types.ts`), so no host can forget to answer it: `connect.ts` → `true`
     (the host daemon dials its own model), `workloadDetachMode` in
     `detach-line.ts` → `false` (a pod).
   - `detachStep` (pure) refuses mid-turn when `!mode.keepsTurn &&
     !hopReady(input)` — the SAME boundary rule the hop uses, not a second copy —
     with `DETACH_TURN_LINK_NOTICE` ("can't detach mid-turn: the model runs
     through this window, so leaving would cut the turn — /detach once it ends").
     Idle, it still leaves. No queue: the session is already where it stays.
   - Wording: the pod exit line is now
     `detached · <engine>:<name> stays · back: tentacle attach <name>` (the
     workload stays, nothing runs in there), `/detach`'s description is now
     `leave this session behind, without ending it (cancel)` — true in every
     place — and `docs/guide/remote.md`, D6, Decision 1 and this doc's failure
     -mode row (which stated the false premise) are corrected,
     `changelog.d/tui-detach.added.md` with them.
   - Red first (pasted evidence): the new `detach-app.test.tsx` case failed on
     `expect(frame).toContain("the model runs through this window")` with the
     frame showing the App already gone (`❯ /detach` submitted, no notice).
     New `detach-command.test.ts` rows: refuse mid-turn / `queued: 1`, leave
     idle, and `connect` (`keepsTurn:true`) leaves mid-turn.

**Mutations (each reverted with `cp`, `git status` verified):**
| Mutation | Red |
|---|---|
| `detach` removed from `commands/registry.ts` | the new S0 `/detach` case |
| `hopIfQueued` renamed in `useHop.ts` | S11 guard |
| `!mode.keepsTurn` → `mode.keepsTurn` (ignored) | detach-app + detach-command pod rows (2) |
| boundary dropped (`if (!mode.keepsTurn)`) — refuse idle too | same 2 |
| pod exit line back to `keeps running` | `detach-line.test.ts` (2) |

**Tests (green):** detach-app, detach-command, app-commands, app-hop-structure,
detach-line, main (193 pass / 0 fail), plus the neighbouring hop set
(attach-run, detached-run-of, hop-leave, remote-control-hop, session-hop-targets,
use-hop, session-hop, builtin-skills: 204 pass / 0 fail). `bunx biome check` on
the 11 touched TS/TSX files: clean.

**Gate:** still the orchestrator's to run; `bun run check` was NOT run here (the
executor brief forbids the whole-repo gate and per-package `tsc` is broken in
this environment). The three reverting fails are green as individual files.

## Review

*— claude-opus-5-5, 2026-12-01* (fresh context; same model family as the planner, different from the executor)

**Verdict: APPROVE-WITH-NITS.** No HIGH/MEDIUM finding.

**Gate (touched files):** 11 test files, 341 pass / 0 fail; `bun run lint` clean;
`bun run typecheck` clean. Full `bun run check` not re-run here.

**Mutations (each reverted, `git status` clean after):**
- `main.ts:1985` engine teardown `release()` → `dispose()`: T6 goes red.
- `useHop.ts` detach early-return disabled: T5 (idle and queued) goes red (2 fail).

**Attacks tried:**
1. Single broker / one session path: `/detach` adds no runtime or broker; the
   local path is `startHopRef` with `DETACH_SPEC` → the same `hopPlan`/`daemonTarget`. Holds.
2. Writer class: the hand-over is the hop's own; the exit is `facade.dispose()` →
   `release` at the daemon place (T1 shows the session is live, not archived). Holds.
3. `--rm` net: plain `run --rm` and detached runs with `rm: true` get `refuse`
   (`main.ts` `removesWorkload = run?.rm ?? removes`); the `finish(…, detached)`
   branch disarms and never deletes (T7). `attach` defaults to `leave`, never deletes. Holds.
4. Skipping `after()` on a detach `moved`: only the wake and the notice are skipped;
   `settle()` + `swapSession` still run. Holds.

**Nits (LOW):**
- `main.ts` `daemonRelays`: when an already running daemon is reused, the relay
  suffix comes from config, not from that daemon. So a daemon an earlier `/detach`
  started with `--no-relay` can be described as "paired phones can follow it".
- A refused hop (jobs/sub-agents, failed start) answers with `/move` wording
  ("can't move: …"). `/detach cancel` also cancels an in-flight `/move`, because
  it uses the shared `hop.cancel`.

**Executor:** followed the plan's file list and tests. Mutation comments in the tests
are accurate.

## Review

*— claude-opus-5-5, 2026-12-01* (fresh context, round 2; same model family as the planner and round 1, different from the executor: shared blind spots possible)

**Verdict: REQUEST-CHANGES.**

**Gate (touched files):** 11 test files, 341 pass / 0 fail; `bun run lint` clean
(3063 files); `bun run typecheck` clean. Full `bun run check` not re-run.

**Mutations (each reverted, `git status` clean):** `serve-start.ts` `--no-relay`
condition flipped → `serve-start.test.ts` 1 fail; `detachStep` daemon-place `leave`
→ notice → `detach-command`/`detach-app` 2 fail.

**Finding 1 (MEDIUM) — false premise: a pod `/detach` mid-turn CANCELS the turn.**
Failure mode row "Pod leave mid-turn: the resident keeps the turn" is FALSE.
The pod daemon gets the model only through the laptop (`--model-proxy`). On release,
`daemon/src/connection.ts:363-365` calls `hosted.cancel()` when no serving client is
left (also `docs/feat/detached-runs.md:654`: "last model link gone → turn
cancelled"). The `leave` mode (`detach-command.ts:784-790`, `main.ts:1951-1965`) is not
queued to the turn boundary, unlike the local hop. So in `run`/`attach`, or in the
TUI of a detached run whose relay already handed over, a `/detach` typed during a
turn exits at once and cuts the turn. The exit line says
`… keeps running`, and the command says "leave this session working in the
background", which is wrong here. That contradicts Decision 1 ("the turn is never cut")
and the guide/changelog. Fix: in `leave` mode on a model-proxy (pod) host, either
queue to the boundary or refuse mid-turn. Also reword the pod line and the guide:
the workload stays, but nothing runs without a TUI. Add a test that is red today.

**Attacks tried:** single broker / one session path (no new runtime or broker;
the hop reuses `startHopRef`): holds. Writer class: the hand-over is the hop's own,
and the exit releases at the daemon place: holds. `--rm` net (plain and detached
`rm:true` refuse; `finish(…, true)` disarms, never deletes): holds. `connect`/daemon-place
mid-turn leave (the daemon serves its own model, so nothing is cancelled): holds.
Pod mid-turn leave: Finding 1.

Round-1 nits (relay suffix from config, `/move` wording on refusals and cancel) still apply.

**Executor:** clean, plan-faithful. Finding 1 is a plan error that the executor carried through.

### Round 2

*— claude-opus-5-5, 2026-12-01* (fresh context; reviewed fix `f22ee92a` and the docs-only `HEAD`)

**Verdict: PASS (Finding 1 fixed).**

- **Finding 1 (pod mid-turn cancel): FIXED.** `DetachFeed.leave` now has a required
  `keepsTurn` field. A pod passes `false` (`detach-line.ts` `workloadDetachMode`), and
  `connect` passes `true`. `detachStep` refuses with `DETACH_TURN_LINK_NOTICE` while
  `!keepsTurn && !hopReady` (`detach-command.ts:179-181`), and an idle pod still leaves.
  The exit line now says `stays`, not `keeps running`, and the description and guide were reworded.
- **Mutation:** I disabled the `keepsTurn` guard. `detach-command.test.ts` and
  `detach-app.test.tsx` then fail 2 tests (the table row and the App row). After reverting, the tree is clean.
- **Regressions:** none found. The `useHop.ts` hunk is formatting only. With
  `connect`, leaving mid-turn still works (pinned). 6 touched/related test files:
  203 pass / 0 fail. `bun run lint` and `bun run typecheck` are clean.
- **Not reviewed: the OWNER AMENDMENT (`/quit` after `/remote-control` must close
  the session, and ask when a phone is attached).** It is in scope of this task, but
  the code does not implement it yet: `HEAD` is docs-only. It needs its own Execution
  round and a Review before merge.
