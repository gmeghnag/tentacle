# feat/remote-access-pair — `/pair` in the TUI, and the launch flags

Type: feat · Size: M ×2 (slices S1, S2) · Blast: load-bearing · Suited: Opus plan + fresh-context Opus review, DeepSeek exec

> **Status:** implementation (APPROVED — orchestrator decisions below, owner delegated)
> **Branch:** `feat/remote-access-pair`
> **Size:** M ×2 (S1 `/pair`, S2 flags; each reviewable alone) · **Blast:** load-bearing (AGENTS §7: never write raw while Ink owns the terminal; persistence writer class; the pairing trust decision) · **Suited:** DeepSeek executes, fresh-context Opus Review mandatory
> **Changelog:** `changelog.d/remote-access-pair.added.md`

## Context

*— claude-opus-5-5, 2026-12-01*

Slice (4) of `docs/feat/remote-access.md` (Execution order, `:604`), the last one of the remote-access queue. The owner's decisions it serves:
- **Q5 (`remote-access.md:466`)**: `/remote-control` with no phone paired still exposes the session and hints `/pair`. `/pair` is the in-TUI equivalent of `tentacle pair`: QR, paste text, the 6-digit compare code and the `[y/N]`, all inside the TUI. The pairing security is unchanged (SAS, option A).
- **Flags (`remote-access.md:597-601`)**, on BOTH `tentacle` and `tentacle daemon`: `--remote-control`, `--pair`, `--continue` / `--resume` (over the unified store, so they include daemon-hosted sessions), and `--path <dir>` (exactly `cd <dir> && tentacle …`; a missing or non-directory path is refused before anything starts). The flags combine (`tentacle --continue --remote-control`). This plan defines what each one means on `tentacle daemon` and refuses meaningless combinations loudly.

**What exists today (verified):**
- `tentacle pair` is `pairCommand` (`packages/cli/src/pair.ts:439`). It is a plain stdout/stderr program, and it says so (`:19-20`). Its I/O is already injected: `out`/`err` (`:96-99`), `ask` for the `[y/N]` (`:100-101`), `qr` (`:94-95`), `exitHooks` (`:155`). It has no cancel input: `waitForClaim` loops until a claim arrives or the window expires (`:596-607`).
- pair-offline (merged 30a708be) is `openOfflinePairing` (`pair.ts:330`). With no daemon in the folder it takes the project's store `.lock` for the window (`:347-354`).
- RA5's hint is ONE constant, `NO_PHONE_YET = "(no phone yet)"` (`packages/tui/src/remote-control-view.ts:19-20`). Its header says RA5b edits it when `/pair` lands (`:9-11`). Two tests pin that `/pair` is NOT named today: `packages/tui/test/remote-control-view.test.ts:39-42` and `packages/tui/test/remote-control-app.test.tsx:202-215`.
- The flag tables: `ARGS.tui` takes only `--model/--profile/-i/--continue/--resume` (`packages/cli/src/flags.ts:213-219`). `ARGS.daemon` (`:120-171`) has none of the new flags. An unknown option is an error, never ignored (`main.ts:817-820`, docs/fix/cli-strict-args.md).
- `--continue` is laptop-only by RA6′'s D4 (`docs/feat/remote-access-ra6.md:94`, "belongs to the flags slice"; code `packages/cli/src/session-resume.ts:129-132`, `:158-170`). `--resume <id>` of a daemon-owned session already attaches (`session-resume.ts:97-100` → `main.ts:2477-2501`, `openHosted`).

**Repro** (a feat: the capability is missing). Script `.tentacle/tmp/remote-access-pair/repro.sh`, run from the worktree root (it could not be run in the planner's sandbox, so the executor pastes its output here at Step 0):
```zsh
#!/bin/zsh
export HOME=/Users/gmeghnag/tentacle/.tentacle/tmp/remote-access-pair/home
mkdir -p "$HOME"
run() { print -r -- "\$ tentacle $*"; bun packages/cli/src/index.ts "$@" 2>&1 | head -2 }
run --pair; run --remote-control; run --path .
run daemon --pair; run daemon --continue; run daemon --path .
grep -rn '"/pair"' packages/tui/src || print -r -- "(none)"
```
Expected on `main` c1fd25d5, from the tables above: every line is `[error] unknown option --<flag>` plus the usage line, and `(none)`.

QR size, measured (`.tentacle/tmp/remote-access-pair/qr-size.ts`, `renderUnicodeCompact` on a real `formatPairingPayload`, 2026-12-01):
```
addresses=1 payload=201 qrRows=28 qrCols=55
addresses=3 payload=379 qrRows=36 qrCols=71
```
This rules out the panel slot: `panelMaxBody(rows) = floor(rows/2) - 2` (`packages/tui/src/tree-panel.ts:233`), which is 28 rows even on a 60-row terminal.

## Implementation

*— claude-opus-5-5, 2026-12-01* · **APPROVED** (orchestrator decisions below; the owner delegated the details, and no choice weakens an AGENTS §7 trust rule)

### Load-bearing assumption

**S1: the TUI can drive `pairCommand` as it is, through its injected I/O, without re-implementing any pairing step.** Every security decision lives inside `pairCommand`:
- the workload refusal before any identity exists (`pair.ts:449-453`);
- the target-or-offline choice (`:470-523`);
- the one-time code and the window (`:526-545`);
- the claim watch (`:596-607`);
- the SAS question, worded by `pairPrompt` (`:296-298`), raced against the window (`:653-670`), and re-checked after the answer (`:667-669`);
- registry FIRST, decision second (F3, `:676-688`);
- a decline when nobody can answer (`:640-646`).

The only inputs a host supplies are `out`, `err`, `ask`, `qr` and `exitHooks` (`:96-101`, `:155`). The TUI supplies those as an Ink view and a keypress, and adds the two seams below (`signal` to cancel, `show` for structured output). It never reaches inside.

**S2: `process.chdir(dir)` before `loadConfig` is exactly `cd dir`.** In `main`, the launch folder is read once, as `loadConfig({cwd: process.cwd()})` (`main.ts:1072-1073`). Every other reader defaults to `process.cwd()` AT CALL TIME, never at module load:
- `config/src/load.ts:802`;
- `exec/src/host-execution.ts:380` (the tools);
- `tui/src/App.tsx:185-187`;
- `cli/src/serve.ts:1165`;
- `cli/src/pair.ts:251`.

These are all the `process.cwd()` reads under `packages/*/src` (one grep, 9 hits). The worker thread, MCP servers and the daemon that `ensureDaemon` spawns all start after `main` has run, so they inherit the new cwd.

### Preconditions

- **P1, never write raw while Ink owns the terminal (§7).** In a TUI, `pairCommand`'s `out`/`err` must reach Ink state, never `process.stdout`/`stderr`. Its default `exitHooks` in `main` re-raises SIGINT/SIGTERM (`main.ts:257-276`). That is fine for the plain command and wrong in a TUI or a daemon, which own their signals (W4, merged c7926d26). The TUI and the daemon therefore pass an `exit`-only hook.
- **P2, the pairing confirm is a human act on THIS computer (§7 "identity with the user"; `pair.ts:8-12` decision 2).** The `[y/N]` must never go through the `PermissionBroker`. Auto-accept answers broker requests (docs/feat/session-auto-accept.md), so routing the confirm through it would let auto-accept add devices. A phone or `connect` client on the same session must not be able to answer it, and nothing a session update carries may open it. The commands dispatcher runs only on text typed in THIS TUI (`packages/tui/src/commands/dispatch.ts:31`).
- **P3, one hop path.** `/remote-control` is `ctx.requestHop(raw, "remote-control")` (`packages/tui/src/commands/remote-control.ts:15`). Every typed command goes through `dispatchCommand` (`dispatch.ts:31`, `App.tsx:1992-2001`), which echoes `› /cmd` (`dispatch.ts:53-58`). A command run at startup MUST use that same function, so it gets the same guards and the same words.
- **P4, a fresh session already has its uid.** `createSession` mints `crypto.randomUUID()` when nothing is resumed (`packages/cli/src/local-runtime.ts:1556-1559`). `hopSession` refuses only `sessionId === null` (`session-hop.ts:258-260`). Whether RA3′'s `toDaemon` accepts a session with NO log file yet is NOT verified. That is Step 0's check, with a decided fallback (Design S2.2).
- **P5, the store lock.** An offline `/pair` holds the project's store `.lock` for its window (`pair.ts:347-354`). A daemon needs the same lock (`serve.ts:605`, "one daemon per project"). So a daemon cannot start while an offline `/pair` window is open in the same folder.
- **P6, the writer class changes only by a hand-over at an idle boundary (§7 persistence).** No lock tells whether a laptop TUI has a session open: the lock is taken per write (`session-log-store.ts` header `:16-21`). So a headless process (`tentacle daemon`) cannot know a laptop session is idle, and must never hand one over. That rules out D-alt in OD9.
- **P7, keys.** The key router is one ordered list of pure layers (`packages/tui/src/keys/contract.ts:59-75`, `keys/layers.ts`, pinned by `route.test.ts`). A modal view is one more layer.

### Design

#### Orchestrator decisions (recommended options, taken; the owner delegated the details)

- **OD1 — `/pair` renders as a modal dock view, not a panel.** The panel slot is `floor(rows/2) - 2` rows (`tree-panel.ts:233`), and the QR needs 28–36 rows by 55–71 columns (measured above).
  - The view takes the rows it needs above the input.
  - It shows the QR WHOLE, or not at all. If the terminal is too small, it shows one note in its place: `terminal too small for the QR (needs 71×36) — enlarge it, or press c to copy the line`. The view is recomputed on resize.
  - The paste line is always shown, and `c` copies it to the clipboard through the TUI's existing `clipboard` seam (`commands/copy.ts:5,16`). An Ink-wrapped long line copies with hard newlines, so the copy is the reliable path.
- **OD2 — Where `/pair` exists.** It exists in the worker-origin TUI: a local session, the same TUI after `/remote-control`, and a hosted `--resume`. It does NOT exist in `connect` (another computer: pairing here would pair THIS machine) or in `run`/`attach` (a pod place). There the feed is absent, and `/pair` says in one line: `/pair is not available here — run \`tentacle pair\` in <folder> on the computer that hosts it`.
- **OD3 — The confirm.** `y` answers yes. `n`, `Enter` and `Esc` answer no (`[y/N]`, as `isYes`, `pair.ts:671`). `Esc` before a claim cancels the window. Keys pressed before the question appears are swallowed, never queued into it. The confirm never goes through the broker (P2).
- **OD4 — `/pair` is refused while a hop is in flight or queued** (P5: an offline window would take the lock that `ensureDaemon` needs). The line: `/pair waits for the move to finish — run it again then`. The view is modal, so `/remote-control` cannot be typed while it is open. A model-PROPOSED hop that the owner approves during a window fails loudly at `ensureDaemon` (lock held), and the session stays local. That outcome is accepted and named in Failure modes.
- **OD5 — `tentacle --remote-control` = `/remote-control` dispatched once at mount, through `dispatchCommand`.**
  - It is the same path, words and outcome line as a typed one (P3): RA3′ hop, RA4 `ensureDaemon`, RA5 line.
  - If the session STARTS on the daemon (a hosted `--resume`/`--continue`, `main.ts:2477`), the flag is already satisfied and nothing is dispatched.
  - With `--continue`/`--resume` of a laptop session, the session is resumed in the worker and then hopped. That is the owner's `tentacle --continue --remote-control`.
- **OD6 — `tentacle --pair` = `/pair` dispatched at mount.** With `--remote-control` too, `/pair` is dispatched AFTER the hop settles, whether it succeeded or failed. Pairing then takes the live path when the daemon started, and P5's race cannot happen.
- **OD7 — `--continue` over the unified store.** "Newest" is the newest across the laptop's sessions and the daemon-owned ones (`hostedChoices`, `session-resume.ts:203-213`), by `updatedAt`. A daemon-owned winner attaches (RA6′ D1). This reverses RA6′ D4, as D4 itself scheduled. It applies only where the caller attaches (`hosted: "attach"`: the TUI and the daemon flags below). `run`/`attach --continue` stay laptop-only, because a pod is never a daemon session's home (RA6′ D5, `main.ts:1566-1568`).
- **OD8 — `--path <dir>`** exists on `tentacle` (TUI) and `tentacle daemon`.
  - It is resolved against the launch cwd and checked with `statSync().isDirectory()`. Then `chdir(dir)` runs, and `PWD` is set to it, before `loadConfig` (`main.ts:1072`). That is all of S2's load-bearing assumption.
  - It is refused BEFORE config, model or daemon with one of: `[error] --path <dir>: no such directory`, `… is not a directory`, `… cannot be entered: <reason>`.
  - It is NOT added to `run`/`attach`/`connect`/`pair` (`pair` has `--project`) or to a one-shot prompt. A prompt reaches the TUI spec and is refused as `unexpected argument`, as any stray word is today (debt, below).
- **OD9 — What each flag means on `tentacle daemon`.**
  - `daemon --pair` = start the daemon, then pair in-process on the LIVE path (its own record; see `requireLive` below). The `[y/N]` is on stdin/stderr, which a foreground daemon owns (no Ink). It is refused before start without a terminal (`--pair needs a terminal to confirm the phone`), the same `canAsk` rule as `main.ts:750`. The daemon keeps running after any pairing outcome.
  - `daemon --continue` / `daemon --resume [id]` = start the daemon with THAT session live on it.
    - **A daemon-owned session** is made live at start: an archived one is reloaded as if reopened (a new `reopen` start option, below). An already-live one needs nothing. One line: `[daemon] hosting session <id6> · <title>`.
    - **A laptop-owned session is refused before start** (P6): `[error] session <id6> is a local session — a daemon never takes a session a terminal may still have open; expose it from a TUI: tentacle --resume <id6> --remote-control`.
    - **No session** → `[daemon] no session to continue in <cwd>`, and the daemon starts anyway, as `tentacle --continue` starts fresh.
    - **`daemon --resume` with no id:** the pre-start picker (Ink, unmounted before the daemon logs anything) lists the daemon-owned sessions only. Without a terminal it is refused (`--resume needs an id here`).
  - `daemon --remote-control` → refused: `--remote-control is a TUI flag — the daemon IS what remote control connects to; to expose a session: tentacle --remote-control`. A no-op flag silently accepted is the class cli-strict-args forbids.
  - Every new flag (`--pair`, `--continue`, `--resume`, `--path`, `--remote-control`) is refused together with a pod-daemon mode (`POD_DAEMON_MODES`: `--stdio`, `--bridge`, `--resident*`; `main.ts:1062-1063`): `--<flag> is not for a pod daemon`.
  - `--continue` together with `--resume` is refused (the existing `RESUME_CONFLICTS`, `flags.ts:93`).
- **OD10 — Rejected (recorded): a headless hand-over for `daemon --continue` of a laptop session.** It would weaken §7's "writer class changes only at an idle boundary" (P6): a TUI with the session open would be sealed mid-use and its later turns not saved. That is the owner-question class, so it was not chosen. The safe path is one command away (`tentacle --continue --remote-control`). It can come back after `tentacle ps` adds a TUI occupancy lock (`remote-access.md` "tentacle ps" decision).

#### S1 — `/pair` in the TUI

1. **`pairCommand` gets two optional seams, and nothing else changes** (`pair.ts`):
   - **`signal?: AbortSignal`.** It is checked in `waitForClaim`'s loop and raced in `answerClaim`'s `ask`, exactly where the window timer races today (`:653-660`).
     - Aborted before a claim: `[pair] cancelled.`, return 1.
     - Aborted during the question: the decline is written (`refuse(writes, false)`), then return 1.
     - The `finally` (`:576-585`) already closes the window, stops the responder and releases the lock.
   - **`show?: (view: PairShow) => void`.** `PairShow = { payload, qr, label, cwd, expiresAt, offlineRelay?: string }`. When it is given, the QR, the payload line and the two instruction lines (`:556-572`) go to `show` INSTEAD of `out`/`err`, as data. Errors, the question and the outcome stay on `err`/`out`/`ask`, which are one-liners the TUI shows as notices. The CLI path does not pass `show`, so `tentacle pair` is byte-identical.
   - **`requireLive?: true`** (used by `daemon --pair`). With no live record, refuse with `this daemon's record is not readable — pair from another terminal: tentacle pair`, instead of taking the offline path. The offline path would try the lock this very daemon holds.
2. **`PairFeed`, the host seam** (`packages/tui/src/app-types.ts`, beside `HopFeed` `:613`; passed through `run.tsx` like `hop`, `:103`):
   ```ts
   interface PairFeed {
     start(sink: PairSink): PairRun; // one window
   }
   interface PairSink {
     show(view: PairShow): void;
     line(text: string): void; // notice
     ask(prompt: string): Promise<boolean>;
   }
   interface PairRun {
     cancel(): void;
     done: Promise<number>;
   }
   ```
   The CLI implements it in `packages/cli/src/pair-feed.ts` (new):
   - it calls `pairCommand` with `configDir`, `projectDir: config.cwd`, `relay` (the TUI's loaded `config.relay`), `qr: true` and `show`;
   - `out`/`err` go to `sink.line` (one notice per line, `[pair] `/`[error] ` kept);
   - `ask` resolves from `sink.ask` (`true` → `"y"`);
   - `signal` comes from `cancel`;
   - `exitHooks` registers an `exit`-only listener and returns its disposer (P1; no signal handler, so W4 is untouched).
3. **Pure view-model** `packages/tui/src/pair-view.ts` (new, React-free, §7 "logic in pure modules"):
   - the state machine `opening → showing{PairShow} → asking{prompt, show} → done`;
   - `pairLines(state, columns, rows)`: the QR whole or OD1's note, the paste line, `project <label> (<cwd>) · expires in N min`, the offline line, then `asking`'s prompt, which is exactly `pairPrompt`'s text with the SAS and is never reworded;
   - `pairKey(state, key)` → `yes | no | cancel | copy | swallow | pass`: Ctrl+C passes, so the TUI's own quit still works.
4. **Keys:** a `pair` layer (`packages/tui/src/keys/layer-pair.ts`, new) between `ctrlC` and `paste` in `KeyLayerName` and `layers.ts`. While the view is open it consumes everything except Ctrl+C.
5. **Command** `packages/tui/src/commands/pair.ts` (new) plus one line in `commands/registry.ts`.
   - With no feed: OD2's line.
   - During a hop: OD4's line.
   - Otherwise it opens the view.
   - When the run ends, the view closes and its outcome lines stay as notices.
   - It is not session-mutating: it is allowed mid-turn.
6. **Component** `packages/tui/src/PairView.tsx` (new, dumb): it maps `pairLines` to `<Text>` rows, with blank rows as `" "` (Ink gotcha, §6). It is mounted in the dock by `App.tsx` and `app-layout.ts`, a few lines.
7. **RA5b:** `NO_PHONE_YET = "(no phone yet: /pair)"` (`remote-control-view.ts:20`). Its header comment and the two absence tests flip (Tests).
8. **Wiring** (`main.ts`, worker TUI only, beside `hop: hopView` in the `startTui` options): `pair: createPairFeed({config})` (the `c` copy uses the TUI's own `clipboard`, so the feed needs none). The feed is NOT passed in `connect.ts` or `runEngineTui`. On unmount, a live run is cancelled, and the TUI's exit awaits `done`, bounded at 2 s.

#### S2 — the flags

1. **`flags.ts`:**
   - `ARGS.tui` gets `values.path` and `bools["remote-control"]`, `bools.pair`.
   - `ARGS.daemon` gets `values.path`, `bools["remote-control"]`, `bools.pair`, `bools.continue`, `optional: RESUME` and `conflicts` (keeping `relay`/`no-relay`) `+ RESUME_CONFLICTS`.
   - The `USAGE.tui`/`USAGE.daemon` lines and `HELP` (`main.ts:320`) are updated.
2. **`packages/cli/src/launch-flags.ts` (new, pure):** `launchPlan(mode, parsed, {terminal, stat})` returns one of:
   - `{ ok: false, error }`, which carries every OD8/OD9 refusal;
   - `{ ok: true, path?, startup: {remoteControl, pair}, daemon?: {pair, select?: {latest} | {id} | {pick}} }`.

   `stat` is injected, so the table test needs no filesystem.
3. **`main.ts`:**
   - (a) Right after `parsed` (before `isStdioDaemon`/`loadConfig`, `main.ts:1062`): `launchPlan`. On a refusal: `[error] …` and the usage line, exit 1. Otherwise `(io.chdir ?? defaultChdir)(path)`, where `defaultChdir` = `process.chdir` + `process.env.PWD = path`. `io.chdir` is the test seam, so a test never moves the runner's cwd.
   - (b) TUI branch: `initialCommands: startupCommands(plan.startup, startup.place)` goes to `startTui`.
   - (c) Daemon branch:
     - before `startDaemon`, resolve `select` through `resolveResume(…, {includeHosted: true})` over the same laptop view of the store `openSessions` builds (`main.ts:1569-1574`), and apply OD9's outcomes;
     - pass `reopen: id`;
     - after `daemon listening` (`main.ts:1394`), when `pair` is set, run `pairCommand({…, requireLive: true, ask: askStdin, exitHooks: exit-only, signal})`;
     - the shutdown callback becomes `() => { pairAbort.abort(); return server.stop(); }`. That is a lambda at the call site, and `awaitServeShutdown` itself is untouched (W4).
4. **`packages/tui/src/startup-commands.ts` (new, pure):**
   - `startupCommands({remoteControl, pair}, place)` → an ordered list (`/remote-control` dropped when the place is `daemon`);
   - `nextStartup(queue, {hopBusy, pairOpen})` → the next command or null.

   `App.tsx` has one effect: it dispatches the head through `dispatchCommand` when `nextStartup` says so. A new `initialCommands?: readonly string[]` option sits beside `initialPrompt` (`app-types.ts:837`). It is sent once (a ref, like `sentFirstRef`, `App.tsx:1659`).
5. **`session-resume.ts`:** `resolveResume(store, uid, scope, pick, {includeHosted})`. With it set, the no-picker "newest" path compares `records[0]` with the newest of `hostedChoices` and returns `hosted(id)` when the hosted one is newer. `tui-sessions.ts` passes it only when `hosted === "attach"` (`:174`).
6. **`serve.ts`:** a `reopen?: string` start option. In the reload loop, an archived sidecar whose id is `reopen` falls through to `load` + `restore` instead of `addArchived` (`serve.ts:1101-1104`). An id that is not daemon-owned, or is unreadable, surfaces the existing `notice` and the daemon still starts. The executor must check that the first persist after the restore clears `archivedAt`. If it does not, write the un-archive explicitly through the persister and say so in Execution.

**S2.2 — P4 fallback** (Step 0 decides). If RA3′'s `toDaemon` refuses a fresh session with no log yet, a FRESH `tentacle --remote-control` (no `--continue`/`--resume`) starts ON the daemon before mount instead. It uses the same `hopBuilder(hopDeps)` target as `openHosted` (`resume-hosted.ts:51`) without an attach, so the TUI's `createSession` mints the uid there. The startup `/remote-control` is then dropped (place = daemon), and one pre-mount line says `[remote] session on the daemon`. If NEITHER works, STOP and report (§0).

### Files

In dependency order (no protocol change: no new method, field or update kind):
- **daemon/cli core:**
  - `packages/cli/src/pair.ts`: `signal`, `show`, `requireLive`
  - `packages/cli/src/serve.ts`: `reopen`
  - `packages/cli/src/session-resume.ts`, `packages/cli/src/tui-sessions.ts`: `includeHosted`
- **cli:**
  - `packages/cli/src/pair-feed.ts` (new)
  - `packages/cli/src/launch-flags.ts` (new)
  - `packages/cli/src/flags.ts`
  - `packages/cli/src/main.ts`: three small hunks (launch plan + chdir; the worker `startTui` options; the daemon branch). Small and rebase-friendly.
- **tui:**
  - `packages/tui/src/app-types.ts`, `packages/tui/src/run.tsx`: `PairFeed`, `initialCommands`
  - `packages/tui/src/pair-view.ts` (new), `packages/tui/src/PairView.tsx` (new)
  - `packages/tui/src/keys/layer-pair.ts` (new), `packages/tui/src/keys/contract.ts`, `packages/tui/src/keys/layers.ts`
  - `packages/tui/src/commands/pair.ts` (new), `packages/tui/src/commands/registry.ts`
  - `packages/tui/src/startup-commands.ts` (new)
  - `packages/tui/src/App.tsx`, `packages/tui/src/app-layout.ts`: mount + one effect
  - `packages/tui/src/remote-control-view.ts`
- **docs:**
  - `README.md` (the usage line at `:61` + the new flags)
  - `docs/guide/remote.md` (a `/pair` + flags section)
  - `changelog.d/remote-access-pair.added.md`
  - this doc

S1 = pair.ts, pair-feed.ts, the tui pair files, remote-control-view.ts, the worker wiring in main.ts. S2 = the rest. S1 merges cleanly alone.

### Failure modes

| case | how it converges |
|---|---|
| Esc / `n` / Enter at the question | decline written, window closed, lock released (`finally`), notice `[pair] not added.` |
| Esc before any claim | `signal` → `[pair] cancelled.`, window closed, responder stopped, lock released |
| TUI quits (or SIGHUP/SIGTERM → W4 exit) with a window open | unmount cancels and awaits `done` (≤ 2 s); the `exit` hook closes the window as the net; a SIGKILL leaves files that the pid check and the sweep already refuse (`pair.ts:142-144`) |
| window expires while asking | existing `expiredBeforeAnswer` (`pair.ts:713-717`), shown as a notice |
| claim arrives but no `ask` | impossible in the TUI (the sink always asks); the CLI path is unchanged |
| auto-accept ON | the confirm is not a broker request (P2), so it still waits for `y` |
| phone/`connect` client types `/pair` into the session | it is a message, never dispatched on this laptop (P2) |
| terminal too small / resized | OD1's note ↔ QR, recomputed from `(columns, rows)` |
| `/pair` during a hop | refused (OD4) |
| proposed hop approved during an offline window | `ensureDaemon` fails on the held lock → the hop's own failure line; the session stays local; `/remote-control` again after the window |
| `/pair` in a container | `pairCommand` refuses (`WORKLOAD_REFUSAL`) → notice |
| `--path` missing / file / EACCES | refused before config (exit 1); nothing written |
| `--path` + `daemon --stdio` etc. | refused |
| `--remote-control` and the hop fails (daemon cannot start, version) | RA3′'s rollback: the session stays local, the line says why; `--pair` then still runs (OD6) |
| `--continue` newest is daemon-owned, daemon down | `openHosted` starts it (Q-U2) |
| `daemon --continue`, newest laptop-owned | refused before start, with the exact TUI command (OD9) |
| `daemon --pair`, record write failed | `requireLive` refuses with the hint; the daemon keeps running |
| `daemon --pair`, Ctrl+C during the question | shutdown aborts the pair (decline written), then the daemon stops as today |
| `daemon --resume <id>` of an unknown / unreadable id | the existing `resolveResume` fatal lines, before start |
| `daemon` already running for that folder | the existing lock refusal, unchanged |
| version skew | none: no wire change |

### Tests

Red first on `main` for every one (§9). The mutation named in each must turn it red.

**S1:**
- `packages/cli/test/pair.test.ts` (existing file, its fakes: `writes`, `responder`, `timer`, `sleep`):
  - (a) `signal` aborted during the wait → exit 1, the window file is gone, the injected `responder.stop` was called. Mutation: ignore `signal` → the test times out on its `until`.
  - (b) aborted during `ask` → `writes.decide(false)` called, `writes.add` NOT called. Mutation: skip `refuse`.
  - (c) `show` given → `out`/`err` receive no QR, payload or instruction text, and `show` got the payload once. Mutation: also write to `err`.
  - (d) without `show`, the existing byte-for-byte expectations still pass (no regression).
  - (e) `requireLive` with no record → refusal, and `acquireStoreLock` is not taken (spy `storeDir` untouched).
- `packages/tui/test/pair-view.test.ts` (new, pure):
  - QR whole when it fits (71×36 with 71 columns and enough rows) and the note when one column or one row short (boundary);
  - the prompt line equals `pairPrompt` output verbatim;
  - `pairKey`: `y` → yes only in `asking`; `y` in `showing` → swallow (type-ahead, mutation: accept `y` in `showing`); Enter → no; Ctrl+C → pass.
- `packages/tui/test/pair-app.test.tsx` (new, the `ink-testing-library` rig of `remote-control-app.test.tsx`, with a fake `PairFeed`):
  - `/pair` echoes and shows the payload line;
  - `y` resolves the sink's `ask` true;
  - Esc cancels;
  - with auto-accept ON the ask stays pending until `y` (P2; mutation: route through the broker → resolves without a key);
  - no feed → OD2's line;
  - during a held hop → OD4's line;
  - `process.stdout.write`/`stderr.write` spies see ZERO calls during the whole run (P1; mutation: the feed writes `err` to stderr).
- RA5b flips:
  - `remote-control-view.test.ts:39-42` → `toContain("/pair")`;
  - `remote-control-app.test.tsx:202-215` → the frame contains `(no phone yet: /pair)`.

  Red until the constant changes.

**S2:**
- `packages/cli/test/launch-flags.test.ts` (new, table):
  - every OD8/OD9 refusal (missing / file `--path`; each new flag × each pod mode; `daemon --remote-control`; `daemon --pair` without a terminal; `daemon --resume` without an id and without a terminal; `--continue` + `--resume`);
  - the accepted combinations: `--continue --remote-control`, `--remote-control --pair`, `daemon --pair --continue --path d`.
- `packages/cli/test/main.test.ts` (existing):
  - `--path <tmpdir>` calls the injected `io.chdir` with its realpath BEFORE the injected config load runs (order spy). Mutation: chdir after `loadConfig` → red.
  - `--path /nope` → exit 1, `chdir` never called.
- `packages/tui/test/startup-commands.test.ts` (new, pure):
  - `/remote-control` dropped on a daemon start;
  - `/pair` only after `hopBusy` turns false. Mutation: dispatch both at once.
- `packages/tui/test/pair-app.test.tsx` or `remote-control-app.test.tsx`: `initialCommands: ["/remote-control"]` → `hop.started` has one spec and the `›` echo, exactly as typed.
- `packages/cli/test/session-resume.test.ts` (existing, RA6′ T3 family):
  - `includeHosted` + a hosted session newer than the laptop's → `hosted`;
  - older → the laptop record;
  - without `includeHosted` → the laptop record (the `run --continue` guard; mutation: default it on).
- `serve` reload test (the existing temp-store rig of the U0b/U0c tests):
  - an archived daemon session plus `reopen: id` → live in `session/list` after start, and its sidecar no longer archived after the first write;
  - without `reopen` → still archived;
  - `reopen` of a laptop (sidecar-less) id → untouched byte-for-byte (§7: the daemon never loads a laptop session).
- Step 0's P4 check, as a test in `remote-control-hop.test.ts`: a fresh worker session (no message) hopped to the daemon. Its result decides S2.2 and is recorded in Execution.

**Gate:** `bun run check` green against the §6 baseline. Live check (orchestrator, after merge; agents have no phone): `tentacle --remote-control --pair` in a scratch folder, scan the TUI QR with the phone, compare the code, `y`.

### Debt (deliberate)

- `--path` on a one-shot prompt (`tentacle --path d "do x"`) is not supported. It is refused as an unexpected argument. Adding it means teaching `extractSessionFlags` (`flags.ts:798`) a third lead flag; do it when someone asks.
- `daemon --continue` of a laptop session waits for an occupancy lock (OD10).

### Owner questions

None. Every choice above keeps the §7 trust rules as they are. OD10 is the one that would not, and it was rejected.

## Execution

*— deepseek-v4.1-flash, 2026-12-02*

### Step 0 — the load-bearing checks

**The Repro, run from the worktree root** (`.tentacle/tmp/remote-access-pair/repro.sh`). One
drift: the plan's script calls `packages/cli/src/index.ts`, which exports the library and
has no `import.meta.main` guard, so every line printed nothing. Pointed at the real entry
(`packages/cli/src/main.ts`, `:2713`), the output is exactly the plan's expectation:

```
$ tentacle --pair            → [error] unknown option --pair            + usage: tentacle [-i] …
$ tentacle --remote-control  → [error] unknown option --remote-control  + usage
$ tentacle --path .          → [error] unknown option --path            + usage
$ tentacle daemon --pair     → [error] unknown option --pair            + usage: tentacle daemon …
$ tentacle daemon --continue → [error] unknown option --continue        + usage
$ tentacle daemon --path .   → [error] unknown option --path            + usage
grep -rn '"/pair"' packages/tui/src → (none)
```

**P4 (does `toDaemon` accept a session with no log file yet?) — NO.** A fresh worker
session (a controller, no message sent) hopped to a real daemon ends `failed`: the freeze
runs, then `handToDaemon` throws on the absent/empty log (`ENOENT … not handed over`), the
target is rolled back and NOTHING is written (no log, no daemon sidecar, no marker). Pinned
as a test in `packages/cli/test/remote-control-hop.test.ts` ("P4 …"), so a later change to
that step goes red here. **⇒ S2.2 is taken**: a fresh `tentacle --remote-control` starts ON
the daemon before mount.

### S1 — `/pair` in the TUI (DONE)

As built, in the plan's order:
- `cli/src/pair.ts`: `PairShow` (exported) + `signal?`, `show?`, `requireLive?`. `signal`
  is checked at the top of `waitForClaim`'s loop and raced in `answerClaim`'s `ask`
  (a sentinel `ABORTED`, listener removed after the race); aborted ⇒ `[pair] cancelled.`,
  the decline written when a claim was already being asked, exit 1. With `show` the QR,
  the payload and the two fact lines go over as DATA and `out`/`err` see none of them —
  without it the CLI path is byte-identical (the existing 34 `pair.test.ts` expectations
  still pass). `requireLive` refuses with `this daemon's record is not readable — pair from
  another terminal: tentacle pair` instead of the offline path.
- `cli/src/pair-feed.ts` (new): `createPairFeed({config})`, `out`/`err` split into
  `sink.line`s, `ask` = `sink.ask` → `"y"`/`"n"`, `signal` from `cancel`, and an
  **`exit`-only** hook (P1: no SIGINT/SIGTERM handler, so W4 is untouched).
- `tui/src/pair-view.ts` (new, pure): `PairState`, `pairLines` (the QR WHOLE or the note
  with the real size, the payload, the project line, the offline line, the prompt verbatim),
  `pairKey`, `pairRequestStep` + the two OD2/OD4 lines.
- `tui/src/keys/layer-pair.ts` (new) between `ctrlC` and `paste`; `KeySnapshot.pair`,
  `KeyEffect.pairAnswer|pairCancel|pairCopy`, the executor's three cases, `LAYER_ORDER`
  17 (walk 16).
- `tui/src/commands/pair.ts` (new) + the registry line; `CommandContext.pairAvailable`
  (a value), `hopBusy()` and `requestPair()`.
- `tui/src/app-layout.ts`: `FrameInput.pair`, `pairBlock` (rows = `pairLines(...)`), the
  input box's rows replaced while it is open, palette/dock/rail suppressed, `statusRowY`
  follows; `AppView` paints `<PairView>` where the input box would be.
- `tui/src/App.tsx`: pair state above `frameLayout` (it budgets the rows), the three
  drivers, the unmount `cancel()`, the key-host cases, `PairFeed` passed in `run.tsx`, and
  `pair: createPairFeed({ config })` in the worker TUI of `main.ts` only (never `connect`,
  never `runEngineTui`).
- `remote-control-view.ts`: `NO_PHONE_YET = "(no phone yet: /pair)"`, its header, and the
  two RA5 pins flipped.

Drift from the Implementation (each deliberate):
1. `PairView.tsx` is `components/PairView.tsx` — every other component of this tree lives
   in that folder.
2. `pairKey(state, char, key)` — the snapshot carries `char` and Ink's `key` separately;
   the plan's one-argument signature would have had to re-derive them.
3. `pairLines(state, columns, rows, now = Date.now())` — the "expires in N min" cell needs
   a clock, and a pure module must not read one; the default keeps the plan's call shape.
4. OD2's line says "in the project's folder" where the plan had `<folder>`: a `connect`/pod
   TUI does not know the host's folder, and naming this machine's would be a lie.
5. The App's unmount cancel is a 23rd `useEffect`; `app-tidy-structure.test.ts`'s pin moved
   22 → 23 (the test exists for exactly this).
6. **No 2 s await of `done` on exit.** The plan wanted the TUI's exit to await the run,
   bounded at 2 s; nothing in `run.tsx` holds the handle, and the run is created inside
   `App`. The net is the feed's `exit`-only hook (`pair.ts`'s `finally` closes the window),
   plus the unmount `cancel()`; a SIGKILL leaves only what the pid check and the sweep
   already refuse (`pair.ts:142-144`). Named as debt, not proved by a test.
7. `hopBusy`/`pairAvailable` reach `handleCommand` through live refs: `useHop`'s values
   change every render, and `biome`'s `useExhaustiveDependencies` (rightly) refuses them in
   a `useCallback` that must stay stable.

Tests, and the mutation that turns each red (all run; results pasted from the runs):

| test | mutation | red? |
|---|---|---|
| `pair.test.ts` "a signal aborted during the wait cancels" | the `signal` check in `waitForClaim` made unreachable | ✓ |
| `pair.test.ts` "aborted WHILE asking writes the decline" | `refuse(writes, false)` dropped on the abort path | ✓ |
| `pair.test.ts` "`show` takes the QR … out/err get none" | the payload also written to `err` in the `show` branch | ✓ |
| `pair.test.ts` "`requireLive` with no live record refuses" | `requireLive` branch made unreachable | ✓ |
| `pair-view.test.ts` "`y` answers yes ONLY while the question is up" | `y` accepted in `showing` | ✓ |
| `pair-view.test.ts` "no feed: the one line naming `tentacle pair`" | the `!hasFeed` refusal removed | ✓ |
| `pair-app.test.tsx` "NOTHING is written to the terminal" | the sink's `line` → `process.stderr.write` | ✓ |
| `remote-control-app.test.tsx` "while a hop is in flight `/pair` waits" | `hopBusy: () => false` | ✓ |

`pair-app.test.tsx`'s other cases (the echo + payload + QR on screen, `y` → the sink's
`ask` resolves `true`, the type-ahead swallow, `Esc` → `cancel`, auto-accept ON still
waiting for `n`, no feed, the hop wait) are the S1 acceptance cases; they are green and
the three mutations above cover their load-bearing parts. The RA5b flips
(`remote-control-view.test.ts`, `remote-control-app.test.tsx`) are green with the constant
and would be red without it.

### S1 fix-ups, and S2 — the flags (DONE)

*— claude-opus-5-5, 2026-12-01* (resumed after the DeepSeek run was stopped by the
watchdog; S1 above is DeepSeek's, S2 below is mine; DeepSeek had left only the flag
tables and the help text of S2).

S1 fix-ups found on the resume (each would have failed the gate):
- `App.tsx` imported `pairLines` unused (`app-tidy-structure` S14 red) → dropped.
- `PairSink` was not re-exported from `App.tsx` and `pair-app.test.tsx`'s session stub had
  no `send` (two `tsc` errors) → re-exported; the stub got a one-event `send`.
- the help line said "in-process" (`args.test.ts` forbids the word) → reworded.
- `ARGS.daemon` had `path` under `optional` (no `accepts`: a type error) → moved to `values`.

S2, as built, in dependency order:
- `serve.ts`: `ServeOptions.reopen`. In the reload loop an archived sidecar whose id is
  `reopen` falls through to `load` + `restore({...record, autoAccept: undefined})` (the
  host's own reopen rule, owner Q3). Checked: the first live write clears `archivedAt`
  (`capture` stamps it only for an archive) — pinned by the test, no explicit un-archive.
  A laptop id goes through `reloadDecision` first, so `reopen` never touches it.
- `session-resume.ts`: `resolveResume(…, opts: {includeHosted})`; the no-picker newest
  compares `records[0]` with the newest `hostedChoices` (strictly newer wins; also when
  the laptop has none). `tui-sessions.ts` passes it only for `hosted === "attach"`.
- `launch-flags.ts` (new): `launchPlan` (every OD8/OD9 refusal, `stat` injected) and
  `resolveDaemonSession` (OD9's outcomes over an injected store and picker).
- `resume-hosted.ts`: `openOnDaemon` — S2.2 (Step 0 said NO): the same `build` with no
  attach; the TUI's `createSession` mints the uid ON the daemon.
- `main.ts`: (a) `launchPlan` right after the parse, then `(io.chdir ?? defaultChdir)` —
  before `isStdioDaemon`/`loadConfig`; (b) TUI: a fresh `--remote-control` (no resumed
  record) → `openOnDaemon`, `[remote] session on the daemon`; on failure the session stays
  local with one in-TUI notice and the startup `/remote-control` is NOT dispatched (it
  would fail again on P4); `initialCommands: startupCommands(launch.startup, place)`;
  (c) daemon: `resolveDaemonSession` before start → `reopen`; `--pair` after the
  listening line (`requireLive`, `askStdin`, an `exit`-only hook, `signal`); the shutdown
  lambda aborts it first. `awaitServeShutdown` untouched (W4).
- `tui`: `startup-commands.ts` (new, pure), exported; `App.tsx` one effect (24th; the
  tidy pin moved 23 → 24): it dispatches the queue head through `handleCommandRef` (the
  same `dispatchCommand`, echo included) when `nextStartup` allows, with a tick state so a
  command that changes no state (a refused `/remote-control`) does not stall `/pair`.
- docs: `README.md`, `docs/guide/remote.md` (a `/pair` + flags paragraph),
  `changelog.d/remote-access-pair.added.md`.

Drift from the Implementation (each deliberate):
1. `--path` hands `chdir` the RESOLVED path (`resolve(cwd, dir)`, logical, as `cd` keeps
   `PWD`), not its realpath; the test asserts `config.cwd === realpath(dir)` — what
   `process.cwd()` returns after the `cd`.
2. `resolveDaemonSession` lives in `launch-flags.ts` (testable with a real temp store),
   not inline in `main.ts`: `main` has no seam to drive OD9's branches through.
3. `daemon --resume <id>` of an id that does not exist is REFUSED (`[error] no session
   "<id>" in <cwd>`, exit 1). `resolveResume` treats it as "starting fresh", which for a
   daemon would silently start with nothing for a typo — the cli-strict-args class.
4. `daemon --resume` (picker) wraps the picker to show the daemon's sessions only; with
   none, `[daemon] no daemon session to resume in <cwd>` and the daemon starts. With ONE
   session in all, `resolveResume` never calls the picker: the newest rule applies (a
   lone laptop session is then refused with the TUI command).
5. The App test of "`/remote-control` that starts no hop" uses `/remote-control bogus`
   (a parse refusal): with `place: DAEMON` the target feed is read after mount, so a hop
   still starts in the rig — that case is covered in production by `startupCommands`
   dropping `/remote-control` for a daemon start.
6. `--path` is NOT re-checked for `daemon --stdio`-style modes at the stat: the pod-mode
   refusal runs first, so a pod daemon never touches the filesystem (pinned: the stat
   throws in that test).

Not done: the plan's live check (phone scan) is the orchestrator's; a real-entry smoke of
the refusals (`bun packages/cli/src/main.ts --path /nope`) needed a permission this run
did not have — the same code path is covered by `main.test.ts`.

Tests (all run here, green), and the mutation that turned each red:

| test | mutation | red? |
|---|---|---|
| `session-resume.test.ts` "a daemon-owned session newer … resolves hosted" (+ "alone") | the `includeHosted` newest branch made unreachable | ✓ (2 fail) |
| `session-resume.test.ts` "without includeHosted … the run --continue guard" | `opts` defaulted to `{includeHosted: true}` | ✓ |
| `serve-persistence.test.ts` "OD9 `reopen: id` …" | `options.reopen === id` never true | ✓ |
| `launch-flags.test.ts` "each new flag × each pod-daemon mode" | the pod check made unreachable | ✓ |
| `launch-flags.test.ts` "--continue, the newest is laptop-owned → refused" | the laptop-record refusal made unreachable | ✓ |
| `main.test.ts` "`daemon --path <dir>`: chdir runs first, config loaded IN <dir>" | the `chdir` call skipped | ✓ |
| `remote-control-app.test.tsx` "`/remote-control` at mount = a typed one; `/pair` only after it settles" | `hopBusy` forced false in the effect | ✓ |
| `remote-control-app.test.tsx` "a `/remote-control` that starts no hop does not stall `/pair`" | the tick not advanced (`t + 0`) | ✓ |

Also green, no mutation (pins/boundaries): the `launchPlan` refusal and acceptance table,
`resolveDaemonSession`'s hosted/none/unknown-id/picker cases, `--path /nope` (exit 1, no
chdir, no config dir created), `reopen` of a laptop id (bytes untouched, not listed),
`startup-commands.test.ts`, `openOnDaemon` opened/failed (`resume-hosted.test.ts`).

Narrow runs: cli — `launch-flags`, `session-resume`, `pair`, `remote-control-hop`,
`resume-hosted`, `serve-persistence`, `main`, `args`, `serve-limits` + `scripts/test/
changelog*`: all pass. tui — `pair-app`, `pair-view`, `remote-control-app`,
`remote-control-view`, `startup-commands`, `keys-layers`, `keys-route`,
`commands-registry`, `app-commands`, `app-tidy-structure`: 149 pass, 0 fail. `biome
check` on the 46 changed `.ts/.tsx` files: clean. `tsc -p packages/cli|tui` shows no error
in a changed file (the per-package configs have pre-existing resolution noise; the root
`bun run typecheck` is the gate's). Full gate: the orchestrator's script.

### Gate fix-ups (the orchestrator's run after exec)

*— (gate fix), 2026-12-01*

The gate was red on nine pins plus the generated skill. All were STALE PINS, not code:
nothing in `src` changed here except comments.

- **The effect count, in every file that pins it.** Exec moved `app-tidy-structure.test.ts`
  22 → 24 and missed the eight decomposition pins of the same number (`app-attachments`,
  `app-hop`, `app-panels`, `app-quit-clear`, `app-session-link`, `app-turn-driver`,
  `app-view`, `use-dock`), which are all now 24 ("the original 20 + session-hop's 2 +
  pair's 2"). `app-attachments` also pinned `effectBody(app, 22)` as the first out-of-range
  index — 24 now. The prose in `App.tsx`, `useAttachments.ts`, `useQuitClear.ts`,
  `usePanels.ts` and `app-structural-order.test.tsx` said "the 22 effects"; it says 24
  (the tidy S14 scan only catches a claim of 20, so those lines were silently stale).
- **`app-view-structure`'s `statusRowY` pin.** Its regex was the pre-pair arithmetic
  (`… + dockHeight + inputBoxRows + 1`). The pair window replaces the input box's rows, so
  the pin is now `… + dockHeight + (pairBlock !== null ? pairBlock.length : inputBoxRows)
  + 1` — the substitution the plan's own `app-layout.ts` bullet names, still one
  arithmetic in the pure module.
- **`tentacle/SKILL.md`.** Regenerated with `bun run skills:gen`: `--path`, `--pair`,
  `--remote-control` in the two usage lines, `/pair` in the slash list.

Green after the fix (narrow runs only): the 11 structure/builtin-skills files, 85 pass;
`pair-app` + `app-residue-structure`, 10 pass; `biome check` on the 14 changed files,
clean. No behavioural test changed.

### Fix round 1

*— claude (this harness exposes no model id), 2026-12-01*

Review round 1's one MEDIUM, fixed. No production code changed (the only edit is the
test that was supposed to pin the property): `git diff --stat` after the round is
`packages/cli/test/pair.test.ts | 14 +++++++++++---`.

- **Finding 1 (MEDIUM) — `packages/cli/test/pair.test.ts:891` ("aborted WHILE
  asking") did not catch its own mutation.** Drift: none in the code; the DEFECT was
  in the test's oracle. With `aborted.promise` dropped from the race, the never-answered
  `ask` runs to the window, and `expiredBeforeAnswer` writes the same `decide(false)`
  and returns 1 — so `decided`/`code`/`added` matched either way. Changed the test to
  capture `err` (`err: (text) => err.push(text)`) and assert the *cancel* line is the
  last thing said (`err.at(-1)` = `"[pair] cancelled.\n"`, and no
  `"expired before you answered"` line), plus `ttlMs` 5 000 → 500 so that mutant ENDS
  inside the test instead of hanging on a long window. The property pinned is the one
  the review named: a cancel ends the question NOW, not at the window's expiry.
- Red before green: mutation A (`aborted.promise` removed from `Promise.race`,
  `pair.ts:820`) → `expect(err.at(-1)).toBe("[pair] cancelled.\n")` red in 502 ms
  (`Received: "[pair] the code expired before you answered, so the device was not
  added."`), 33 pass / 1 fail. Mutation B (the test's own documented mutant: skip
  `refuse(writes, false)` on the `answer === ABORTED` path) → red on
  `expect(spy.decided).toEqual([false])`, 33 pass / 1 fail. Both reverted; `pair.ts`
  is byte-identical to the branch (`git diff --stat` shows the test file only).
- Green after: `bun test packages/cli/test/pair.test.ts` 34 pass, 0 fail; the
  neighbouring pair files (`pair-offline`, `tui/pair-app`) 20 pass, 0 fail;
  `bunx biome check` on the two files clean. Full `check` is the orchestrator's gate
  after this round (AGENTS §4 delegation in the spawn brief).

## Review

*— claude-opus-5-5, 2026-12-01* · fresh context. Same model family as the planner, different from the executor (DeepSeek).

**Verdict: REQUEST-CHANGES** (one MEDIUM: a test that does not hold).

**Findings**
1. **MEDIUM — `packages/cli/test/pair.test.ts:891` ("aborted WHILE asking") does not catch its own mutation.** I removed `aborted.promise` from the race (`pair.ts:820`): all 34 tests still pass. With that mutant, the never-answered `ask` runs until the 5 s `ttlMs`. `expiredBeforeAnswer` then writes the same `decide(false)` and returns 1, so `decided` and `code` match either way. So nothing pins the property this test is for: a cancel ends the question NOW, not at the window's expiry. The cost of a regression: a TUI quit or a `daemon --pair` Ctrl+C would leave the phone `waiting` for the rest of the window. **Fix:** assert that `err` holds `[pair] cancelled.`, and/or use a long `ttlMs` (e.g. 600 000) so the mutant times out.

**Gate** (touched files only, not the full parallel suite). 14 pair/launch/resume/serve/keys files: 239 pass, 0 fail. `main.test` plus the 11 structure/dock/commands files: 240 pass, 0 fail. `bun run typecheck` clean; `bun run lint` clean (0/0).

**Mutations** (each reverted; `git status` clean afterwards):

| mutation | result |
|---|---|
| `y` accepted in `showing` | red (`pair-view`) |
| `nextStartup` ignores `hopBusy` | red ×2 (`startup-commands`, `remote-control-app`) |
| serve `reopen` disabled | red (`serve-persistence`) |
| `includeHosted` forced on | red (`session-resume`) |
| abort not raced | **survived** (finding 1) |

**Attacks tried**
- *P2: the broker or auto-accept answering the SAS.* The answer reaches `pairAnswerRef` only through the `pair` key layer. `pair-feed.ts` never touches the broker, and the auto-accept test holds. Nothing found.
- *Dialogs over the window.* `permission`, `quitConfirm` and `artifactConfirm` sit above `pair` in both the layers and the AppView render, so each owns its keys and its screen, and the window comes back after it. Nothing found.
- *Startup race.* `setHopRun` is synchronous in `startHop`, and `sessionRef` is set at render time, so `/pair` cannot slip in before the hop. Mutation-pinned. Nothing found.
- *Reopen vs `SessionHost.open{reopen}`.* At start there is no `reclaimed`/`renamed`/`pinnedAt` overlay, and auto-accept is dropped. Equivalent. Nothing found.
- *§7 writer class.* A laptop-owned id is refused before the daemon starts (`launch-flags.ts:151`). `hostedChoices` reads `ownerOf === "daemon"` only. Nothing found.

**Low / not blocking**
- The TUI exit does not await `done` (the plan said ≤ 2 s); the `exit` hook closes the window instead, so it still converges.
- The `PairShow` `label`/`cwd` reach Ink without `untrustedText`; both are local sources.
- A chord-opened panel would hide the window while `pair` still owns the keys.

**Executor:** the plan was followed closely, and the drift is recorded (S2.2 was taken on Step 0's evidence). The gate miss was stale pins only, fixed by the orchestrator.

### Round 2

*— claude-opus-5-5, 2026-12-01* · **Verdict: PASS.**

- **Finding 1 is fixed** (`packages/cli/test/pair.test.ts:891`). The test now checks that the last `err` line is `[pair] cancelled.` and that no expiry line appeared. It also uses `ttlMs: 500`.
  - Mutation: drop `aborted.promise` from the race (`pair.ts:820`) → the test goes red (it receives the expiry line). Reverted; `git status` is clean.
- **Regression check:** the latest commit changes only this test and the doc, no `src`. `pair.test.ts` was run 5 times in a row (`--rerun-each 5`): 170 pass, 0 fail, so the shorter 500 ms window did not make it flaky. `bun run typecheck` and `bun run lint` are both clean.
- **Round-1 LOW items** are left as recorded (not blocking).
