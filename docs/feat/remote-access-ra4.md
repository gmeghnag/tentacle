# feat/remote-access-ra4 — auto-start the project's `tentacle daemon` on a hop

> **Status:** implementation (APPROVED — orchestrator decisions delegated by the owner, none weakens an AGENTS §7 trust rule) · exec waits for feat/windows-shell (W3) to merge
> **Branch:** `feat/remote-access-ra4`
> **Type:** feat · **Size:** M · **Blast:** cross-module · **Suited:** Opus plan/review, DeepSeek exec
> **Changelog:** `none` — `/remote-control` is not reachable by a user yet (the parser is only exported, `packages/tui/src/hop-command.ts:242`, `packages/tui/src/index.ts`; the TUI command is RA5) and a model-proposed hop onto the daemon is the same code path; the feature's fragment is RA7's `changelog.d/remote-control.added.md` (`docs/feat/remote-access.md:371`).

## Context

*— claude-opus-5-5, 2026-11-30*

Row RA4 of `docs/feat/remote-access.md:368`: when a hop to the daemon finds no
`tentacle daemon` for the project, start one (detached), wait for its record,
kill our own child on timeout, log in the daemon store dir. Owner decisions:
**Q2** (`remote-access.md:463`) «START IT in the background for that project (it
stays up afterwards, like a hand-started daemon), then hop; one TUI line»;
**Q-U2** (`:602`) start it and attach on `--resume` (that wiring is RA6′; RA4
gives it the one helper). Command `tentacle daemon` (`:597`); session store
`<configDir>/sessions/<projectKey>/` (`:598`); one daemon per project through
`<configDir>/daemon/<projectKey>/.lock` (`:500`). Builds on RA1
(`packages/cli/src/serve-pick.ts`, whose `none` arm says «RA4 may start one»,
`:28-29`, and whose `refused` arm forbids starting beside a live one, `:30-34`)
and RA3′ (62f91f9e, `daemonTarget`, `packages/cli/src/hop-targets.ts:284-381`).

**Repro (2026-11-30, `main` 7f8e66b9, read from source + existing tests — the
capability is missing, not broken):** with no daemon record for the project,
`daemonTarget` returns exactly
`not moved: no tentacle daemon runs for this folder — start one: tentacle daemon`
(`packages/cli/src/hop-targets.ts:300-307`, comment «RA4 replaces this with the
auto-start»); pinned today by `packages/cli/test/session-hop-targets.test.ts:1520`
and `packages/cli/test/remote-control-hop.test.ts:494`. The executor re-runs
those two files on `main` before any edit (they pass = the refusal is current).

Exec order: after feat/windows-shell (W3) merges (both touch process spawn
sites; `feat/windows-shell` has no commits yet, it sits on 62f91f9e). If W3
lands a shared spawn/kill helper, the spawn in `serve-start.ts` uses it instead
of the `node:child_process` call below; the contract (detached, stdio on the log,
unref, `windowsHide`) does not change.

## Implementation

*— claude-opus-5-5, 2026-11-30*

### Load-bearing assumption

**The daemon's own `.lock` decides "one daemon per project", so a laptop may
spawn freely and only WAIT — it never has to elect a winner itself.** Proven for
the no-stale case: `acquireStoreLock` creates `<dir>/.lock` with `openSync(path,
"wx")` (`packages/daemon/src/session-persister.ts:807-808`); a second process
gets `EEXIST`, reads a live holder and throws «another tentacle daemon (pid N)
owns …» (`:827-830`); `startDaemon` takes it before listening
(`packages/cli/src/serve.ts:643`) and the CLI exits 1 on that throw
(`packages/cli/src/main.ts:1383-1385`). **Not proven for the stale case** — see
Design 5: the take-over of a dead holder's lock is `rmSync` then `take()`
(`session-persister.ts:832-833`), so two starters that both read the same dead
pid can both "win" (B's `rmSync` deletes A's fresh lock). Auto-start makes
exactly that (two TUIs, a daemon that crashed) plausible, so RA4 closes it.

### Preconditions

- The record is the readiness signal: `writeDaemonRecord` runs AFTER the server
  listens, with the bound port (`serve.ts:1278-1290`; `port: server.port`, the
  real port for `--port 0`, `packages/daemon/src/ws-server.ts:496-497`), to
  `<configDir>/daemons/<pid>.json` (`device-store.ts:1346`, `:1392`). It is
  written only when the device authority exists (`serve.ts:1268`), which is
  absent with an unusable identity on loopback (`serve.ts:806-820`) — see FM 7.
- The pick is RA1's, reused: `pickDaemon` over `readDaemonRecords(configDir,
  {alive: processAlive, freshWithinMs: DEFAULT_STALE_AFTER_MS})`
  (`hop-targets.ts:289-293`, `:384-389`; `serve-pick.ts:42-72`).
- Readiness wait has prior art: `launchRelay` polls with a deadline, fails on
  child exit with the log tail (`packages/cli/src/relay.ts:830-877`); the
  detached spawn is `spawnRelayProcess`: `selfCommand()`, `detached: true`,
  `stdio: ["ignore", fd, fd]` on an `"a"`/`0o600` log, `unref()`, an `exited()`
  flag from `exit`/`error` (`relay.ts:785-809`). `selfCommand` runs THIS tentacle
  (binary, or `bun <script>`) (`packages/cli/src/pod-resident.ts:84-91`).
- `tentacle daemon` flags: `--host`/`--port` beat `TENTACLE_REMOTE_HOST/PORT`
  (`main.ts:1328-1329`); the token is `--token` / token command / env
  `TENTACLE_REMOTE_TOKEN` (`packages/cli/src/flags.ts:667-678`); `daemon` takes
  `--model`/`--profile` (`flags.ts:753-755`); the config dir comes from
  `TENTACLE_CONFIG_DIR` (`packages/config/src/load.ts:571-572`); the profile
  applied is `config.profile` (`load.ts:~328`).
- The daemon logs only to stderr (`main.ts:1352-1360`, `1384`); it has no Ink
  (`serve.ts:647-648`).
- `daemonStoreDir(config)` = `<configDir>/daemon/<projectKey(cwd)>` (`serve.ts:231-232`).
- A daemon hop is never auto-accepted: a model-proposed one always goes through
  the single broker's prompt (`packages/cli/src/hop-turn.ts:237-243`), whose
  detail line for the daemon is `hop-proposal.ts:261-264`.
- TUI output from a hop goes through `deps.status` / `deps.notify`
  (`hop-targets.ts:286`, `:311`, `:350`), never the terminal.

### Design

1. **`packages/cli/src/serve-start.ts` (new)** — `ensureDaemon(input, deps)`:
   `input = {config}`; `deps = {spawn?, records?, lockHolder?, alive?, now?,
   sleep?, timeoutMs?, pollMs?, env?}` (all seams; production defaults). Result:
   `{kind: "found", pick}` (a `DaemonPick` `found`, so `daemonTarget` dials it
   unchanged) · `{kind: "started", pick, pid, logPath}` · `{kind: "failed",
   notice}`.
   - **Pre-check (refuse before spawning):** if `deps.env.TENTACLE_REMOTE_TOKEN`
     is set → `failed`: «not moved: TENTACLE_REMOTE_TOKEN is set, so a started
     daemon would require a token this hop does not carry — start one yourself:
     tentacle daemon». (Decision OD2.)
   - **Spawn:** argv `[...selfCommand(), "daemon", "--host", "127.0.0.1",
     "--port", "0", ...(config.profile ? ["--profile", p] : []), ...(config.model
     ? ["--model", m] : [])]` — no secret in argv (§7); `cwd: config.cwd`; env =
     `{...process.env, TENTACLE_CONFIG_DIR: config.configDir}` (so the record
     lands where this TUI reads); `detached: true`, `windowsHide: true`,
     `stdio: ["ignore", fd, fd]` with `fd = openSync(<daemonStoreDir>/daemon.log,
     "a", 0o600)` (dir `mkdirSync` recursive `0o700`), fd closed after spawn,
     `child.unref()`. Returns `{pid, exited(), kill()}` like `RelayChild`.
     Never `inherit`: Ink owns the terminal (§7).
   - **Wait loop** (deadline `AUTO_START_TIMEOUT_MS = 10_000`, poll 100 ms; the
     sleep is product code, tests inject `sleep`/`now`): each round re-runs
     `pickDaemon` on fresh records —
     `found` → return `started` (ANY pid: the lock's winner serves every TUI that
     raced; this refines the eval's «by its pid», FM 3);
     `refused` → return `failed` with `pick.text` (a hand-started off-loopback/TLS
     daemon won the lock); our child is not killed (it lost the lock and exits);
     `none` and `child.exited()` → read `<daemonStoreDir>/.lock`: held by a live
     pid ≠ child → another daemon is starting, keep waiting; otherwise → `failed`
     now with «not moved: the daemon did not start (log: <path>)» + the last 10
     log lines through `untrustedText` (pattern `run-state.ts:582-594`).
   - **Timeout:** if `!child.exited()` → `child.kill()` (SIGTERM; the daemon's
     handler stops it cleanly, `main.ts:1356-1359`; an un-exited child's pid
     cannot have been reused, it is unreaped — so no start-time check is needed);
     `failed` «not moved: the daemon did not become ready in 10 s — stopped it
     (log: <path>)» + tail.
2. **`hop-targets.ts`** — `HopTargetDeps.ensureDaemon?` seam (production
   `ensureDaemon`). In `daemonTarget` the `pick.kind === "none"` arm
   (`:300-307`) becomes: `deps.status("moving to the daemon — starting it")`,
   call it; `failed` → that notice; `started` → `deps.notify("started the daemon
   (pid N, port P · log <path>) — it keeps running after you quit")` and continue
   to the dial with `started.pick` (unchanged code from `:311`). The record read
   / `refused` arms are unchanged.
3. **`hop-proposal.ts:264`** — the daemon prompt line gains «(started if none runs
   for this folder; it keeps running)», so a Yes to a model-proposed move is
   consent to the start (the broker prompt is the gate; nothing new is gated
   daemon-side).
4. **Lifecycle:** the started daemon is user-level, exactly as if typed: no exit
   net, never stopped by the TUI after it became ready (owner Q2 «it stays up»).
   The ONLY kill is our own un-ready child at timeout. Ctrl+C/quit of the TUI
   during the wait: the detached child survives and finishes starting — the same
   state as a hand-started daemon (FM 8).
5. **`acquireStoreLock` stale take-over, guarded (`session-persister.ts:832-833`)**:
   before `rmSync`, take `<dir>/.lock.takeover` with `openSync(…, "wx")` holding
   our pid; inside it re-read `.lock` — if it vanished or still holds the same
   dead pid, `rmSync` + `take()`; if `take()` gets `EEXIST`, release the guard
   and re-classify once (now a live holder → the existing throw). Guard `EEXIST`
   → throw «another tentacle daemon is starting for <dir>; retry, or remove
   <guard> if none is» (the loser refuses; its laptop keeps waiting per 1). The
   guard is removed in `finally`. A guard left by a crash inside that window
   (microseconds) is named in the throw — same documented limit as the reused-pid
   case (`:800-802`). Test seam: an optional `hooks?: {afterStaleRead?(): void}`
   second parameter (production omits it).

#### Orchestrator decisions (owner delegated; recommended option taken)

- **OD1 no extra [y/N] before starting** (eval Q2 mock had one, `remote-access.md:390`):
  the owner's decision text is «START IT … then hop; one TUI line» (`:463`); a
  typed `/remote-control` is the consent, a model-proposed one gets the broker
  prompt with the line of Design 3. Not a trust weakening: the start exposes the
  session only on the hop the user/broker already approved.
- **OD2 `TENTACLE_REMOTE_TOKEN` set → refuse, do not strip it.** Stripping it
  would start a daemon weaker than the one the user's environment asks for —
  that would weaken a trust choice, so refuse with the hint instead.
  **Reversed by `docs/fix/remote-control-start.md`:** the hop now starts the
  daemon with that token (inherited through env, never argv) and presents the
  same token on its dial; a daemon wanting a different one is refused, naming
  the variable only.
- **OD3 accept the project's record from any pid**, not only our child's (FM 3).
- **OD4 timeout 10 s** (eval said «a few seconds»; a cold start reloads sessions
  and builds the MCP hub before listening, `serve.ts:643-660`); injectable.
  **Reversed by `docs/fix/remote-control-start.md`:** only 60 s with NO log
  progress ends the wait, and the progress shows on the hop's status line.
- **OD5 log `<configDir>/daemon/<projectKey>/daemon.log`, append**, daemon-only
  state dir (`remote-access.md:500`), not the session store. Rotation: debt.
- **OD6 fix the stale-lock take-over race here** (Design 5): RA4 is what makes it
  reachable.

### Files

1. `packages/daemon/src/session-persister.ts` — guarded take-over + hook seam (Design 5).
2. `packages/cli/src/serve-start.ts` (new) — `ensureDaemon`, `spawnDaemonProcess`, `AUTO_START_TIMEOUT_MS`.
3. `packages/cli/src/hop-targets.ts` — `ensureDaemon` seam; the `none` arm.
4. `packages/cli/src/hop-proposal.ts` — the prompt line.
5. Tests: `packages/daemon/test/…store-lock` (the file that tests `acquireStoreLock`; `rg acquireStoreLock packages/daemon/test`), `packages/cli/test/serve-start.test.ts` (new), `packages/cli/test/session-hop-targets.test.ts`, `packages/cli/test/remote-control-hop.test.ts`, the `hopPromptDetail` test.

### Failure modes

| # | case | convergence |
|---|---|---|
| 1 | daemon starts | record → dial (RA3′ path); one notify line; daemon stays up |
| 2 | child crashes at start (bad config, relay URL refused `serve.ts:639-641`, port bind) | `exited()` + lock not held by another live pid → `failed` at once with the log tail; session untouched (still on the worker) |
| 3 | two TUIs auto-start at once | both spawn; one daemon wins the `wx` lock, the other exits 1 (`session-persister.ts:828`); both TUIs see `.lock` held by a live pid ≠ their child, keep waiting, and pick the winner's record |
| 4 | same, after a crash left a stale `.lock` | Design 5's guard: one take-over wins, the other throws «starting» and exits; laptops as in 3. Without it: two daemons on one store (§7 single writer) — the red test |
| 5 | not ready in 10 s | our un-exited child is SIGTERMed (pid cannot be reused while unreaped); `failed` with tail; the old session untouched. A record appearing after the kill is gone with the process (exit listener `serve.ts:1300-1301`; else swept, `:1270`) |
| 6 | a live daemon appears that is off-loopback/TLS | `refused` text; we never dial it; ours exits on the lock |
| 7 | identity unusable on loopback → no device authority → no record (`serve.ts:806-820`, `:1268`) | times out → killed → the tail shows «device route disabled: … run "tentacle devices reset"»; honest refusal (a hand-started daemon is equally invisible to the pick) |
| 8 | TUI quits/crashes during the wait | detached child keeps starting and stays up = a hand-started daemon; next hop finds it |
| 9 | `TENTACLE_REMOTE_TOKEN` in env | started with it inherited (env, never argv) and dialled with it — OD2 reversed, `docs/fix/remote-control-start.md` |
| 10 | records dir unreadable | existing arm `hop-targets.ts:294-298` before any spawn |
| 11 | log file cannot be opened | `failed` «cannot open <log>: reason», nothing spawned |
| 12 | spawn throws (`selfCommand` not executable) | `failed` with the error through `untrustedText`; nothing to kill |
| 13 | version skew (older binary on PATH is irrelevant: we spawn `selfCommand`, THIS build) | `initialize` mismatch path unchanged (`hop-targets.ts:354-361`) |
| 14 | Windows | `windowsHide`; detached console/signal semantics are W3/W4's; no POSIX-only call added |

### Tests

Red on assertions, never on a missing import: the executor first adds
`serve-start.ts` with `ensureDaemon` returning `{kind:"failed", notice:"stub"}`
and the `ensureDaemon` seam unused, plus the lock hook WITHOUT the guard.

- **serve-start.test.ts** (fake spawn/records/lockHolder/now/sleep):
  (a) records empty ×2 then the record → `started`; spawn argv is exactly
  `daemon --host 127.0.0.1 --port 0 --profile p --model m` after `selfCommand`,
  env carries `TENTACLE_CONFIG_DIR`, no argv element equals any env secret;
  (b) never ready → `kill` called once, `failed` contains the tail; (b′) child
  already exited at the deadline → `kill` NOT called;
  (c) child exits, lock held by another live pid → keeps polling → the winner's
  record (other pid) → `started`, no kill (FM 3);
  (d) child exits, lock free → `failed` on that round (assert `sleep` count, not
  time); (e) token env → `failed`, spawn never called; (f) `refused` record →
  `failed` with `DAEMON_TLS_REFUSAL`/`DAEMON_TOKEN_REFUSAL`, no kill.
  (g) one REAL spawn through `spawnDaemonProcess` of a `bun -e` stand-in (the
  command is a seam) that prints to stderr and writes a record into a temp
  configDir: the log file receives the line, the record is found — wait with
  `until` (`packages/client/test/support/fakes.ts`), no fixed sleep.
- **lock test** (daemon): stale `.lock` (a dead pid), `afterStaleRead` runs a
  second `acquireStoreLock(dir)`: assert exactly ONE call succeeds and the other
  throws — red on the unguarded code (both succeed), green with the guard;
  plus guard-present → throws «starting».
- **hop-targets** (`session-hop-targets.test.ts:1520`, `remote-control-hop.test.ts:494`):
  the `none` case with an injected `ensureDaemon` → `started` → the dial seam is
  called with `started.pick.url` and the notify line is shown (red: today the
  refusal); `failed` → exactly that notice, no dial. Mutation: make the `none`
  arm skip `ensureDaemon` → the started test fails.
- **hopPromptDetail**: the daemon line contains «started if none runs».
- Gate: `bun run check` (lint baseline clean, §6).

## Execution

*— deepseek-v4.1-flash, 2026-11-30*

**Load-bearing check re-run first (passes, so the plan stands):**
`acquireStoreLock` takes `<dir>/.lock` with `openSync(path, "wx")`, a second taker
gets `EEXIST`, reads the holder and throws «another tentacle daemon (pid N) owns
…» when it is alive, and took over a dead holder with `rmSync` + `take()` (the
unguarded hole); `startDaemon` takes it before listening (`serve.ts:643`, well
before `err("daemon listening…")`), and the throw exits 1 (`main.ts:1404-1407`).
On `main` the two Context tests pass (58 pass, 0 fail), i.e. the refusal is
current.

Slices, in dependency order; each test was shown RED on the stub/unguarded code
first, then green.

1. **Lock guard** (`packages/daemon/src/session-persister.ts`): a stale take-over
   now takes `<dir>/.lock.takeover` with `wx` first, re-reads `.lock` inside it
   (a live holder there → the existing throw), `rmSync` + `take()`; guard
   `EEXIST` → «another tentacle daemon is starting for <dir>; retry, or remove
   <guard> if none is»; `take()` `EEXIST` after the `rmSync` → re-classify ONCE
   (an older build's daemon that takes no guard) and throw, never a second
   take-over. Guard removed in `finally`. Extracted `lockHolder`/`ownsError` so
   the wording is one place. New `packages/daemon/test/store-lock.test.ts`
   (3 rows).
2. **`packages/cli/src/serve-start.ts`** (new): `AUTO_START_TIMEOUT_MS`,
   `spawnDaemonProcess`, `ensureDaemon` (OD2 token pre-check → spawn → poll
   `pickDaemon` on fresh records → `found`/`refused`/child-exited-vs-lock/timeout
   with `kill` only on our own unreaped child). Log tail through `untrustedText`,
   one line each. New `packages/cli/test/serve-start.test.ts` (10 rows, incl. one
   REAL `bun -e` stand-in spawn).
3. **`hop-targets.ts`**: optional `ensureDaemon` seam and the `none` arm (status
   line → `ensureDaemon` → `failed` = its notice, `started` = one notify line +
   dial the pick unchanged). **`hop-proposal.ts`**: the daemon detail line gains
   «(started if none runs for this folder; it keeps running)».
4. **`main.ts`**: wires `ensureDaemon: (input) => ensureDaemon(input)` into
   `hopBuilder` (grep-guarded by a new test, the H6 pattern).

**Mutations run (each restored immediately, green afterwards):** drop `--port 0`
→ (a) red; ignore the other daemon's `.lock` (FM 3) → (c) red; drop the OD2
pre-check → (e) red; kill at the deadline though the child already exited → (b′)
red; `.lock.takeover` opened `"w"` instead of `"wx"` → 2 of 3 lock rows red; the
`none` arm skipping `ensureDaemon` → both new hop-targets rows + the end-to-end
RA4 row red; RA1's prompt line restored → the new `hopPromptDetail` row red.

**Drift from the Implementation (and why):**

- **The lock seam is `hooks.insideTakeover`, not `afterStaleRead`, and it fires
  INSIDE the guarded window.** Placed immediately after the stale read, the hook
  let the second starter take the guard FIRST — my first version of the test
  failed green-code (both took over), proving the seam sat in the wrong window,
  not that the guard was wrong. The guard's own placement matches the plan
  (before `rmSync`, re-read inside it).
- **`HopTargetDeps.ensureDaemon` absent ⇒ D11's refusal is kept** (the plan says
  `none` → start unconditionally). Every pre-RA4 rig injects only `daemonRecords`
  and would otherwise spawn a REAL daemon in the test suite; the seam is wired in
  production instead, and a grep-guard pins that. `main.ts` is therefore in the
  diff although the plan's Files list omits it (the plan's «production
  `ensureDaemon`» cannot happen without that one line).
- **`started.pid` is the RECORD's pid**, not our spawned child's (they differ
  after a race, FM 3/OD3): the notify line must not name a pid that is not
  serving.
- **The lock tests are a new file** — the plan's «`packages/daemon/test/…store-lock`»
  does not exist (`rg acquireStoreLock` finds only
  `packages/cli/test/serve-persistence.test.ts`, whose A12 covers the lock
  end-to-end; both that file and the new one pass).
- **A changelog fragment was added** (`changelog.d/remote-access-ra4.added.md`)
  although this doc's metadata says `none`: a model-proposed `move_session` to
  the daemon is a reachable path today, so the start IS user-visible. No
  `protocol.d/` note: no wire change (no new method, field or update kind).

**Gate status:** not run here (the orchestrator's script runs it). Pre-gate runs
below, each `| tail`, all green: `session-hop`, `hop-prompt`, `hop-prompt-facts`,
`session-hop-targets`, `remote-control-hop`, `serve-start`, `serve-pick`,
`store-lock` = 125 pass / 0 fail; `hop-prompt` = 16 pass; `session-hop-e2e` +
`hop-feed-turn` = 24 pass; `serve-persistence` = 22 pass; `bunx biome check` on
the 10 touched files = clean, no fixes.

### Fix round 1

*— claude-code 2.1.332 (the CLI did not expose an exact model id), 2026-11-30*

Fixes Review finding 1 (MEDIUM, untested in-guard re-read) and its nit.

- **A second test seam, `hooks.beforeGuard`** (`packages/daemon/src/session-persister.ts:842`,
  fired at `:865` — between the stale read and the guard's `openSync`): inert in
  production (optional, no caller passes it). It exists because the SEQUENTIAL
  interleaving cannot be staged without one: the hook has to leave a live
  `.lock` behind *as if* another starter had concluded its take-over in that
  window — a nested `acquireStoreLock` there would win the still-free guard,
  which is the race, not the test. The doc comment at `:830-839` now names both
  seams and which interleaving each covers (the old text called any
  pre-`openSync` seam wrong, which is true only for the nested one).
- **The new test** (`packages/daemon/test/store-lock.test.ts:57-80`): stale
  `.lock` with a dead pid; `beforeGuard` rewrites it to `process.ppid` (a live
  pid, deliberately not ours); asserts the call throws `(pid <ppid>) owns` AND
  that the file still names that pid afterwards (i.e. no `rmSync`) AND that the
  guard was cleaned up.
- **Nit fixed:** the nested race test now asserts the winner's `.lock` names
  this process (`:51`), as its comment already claimed.

**Mutations** (each reverted; `git diff` back to the two touched files only):
- In-guard re-read replaced by `const current = undefined` → the new test fails
  (`Expected pattern: /another tentacle daemon \(pid 97755\) owns/` — `Received
  function did not throw`, it returned a lock) while the other three still pass,
  which is exactly the gap the Review reported. Killed.
- `take()` writing `"0"` instead of the pid → 2 fail (the new "file names that
  pid" assertion and the live-holder test). Killed — the nit assertion holds.

**Gate status:** not run here (the orchestrator's script runs it). Pre-gate:
`store-lock` + `serve-persistence` = 26 pass / 0 fail; `bunx biome check` on the
two touched files = clean, no fixes. No protocol/wire change, no new changelog
fragment (test-only).

## Review

*— claude-opus-5-5, 2026-11-30* (fresh context; the same model family as the plan's author, a different one from the executor's)

**Verdict: REQUEST-CHANGES** (one MEDIUM finding, about test coverage; the code itself holds).

**Findings**
1. **MEDIUM: the in-guard re-read, which is what actually prevents two daemons, is untested.** In
   `packages/daemon/src/session-persister.ts:875-878`, replacing `lockHolder(path)` with
   `undefined` still leaves `store-lock.test.ts` at **3 pass / 0 fail**. Failure scenario
   (OD6/FM 4, with the starters one after the other instead of overlapping): A and B both read
   the same dead pid; A takes the guard, takes `.lock` and releases the guard; B then takes the
   guard. Without the re-read, B runs `rmSync(A's live .lock)` and `take()`, so two daemons share
   one store (§7: one writer). The only race test nests B *inside* A's guard, so it covers just
   the overlapping case. Fix: a test where the second starter has already read the dead pid
   (for example, a hook before the guard `openSync`, or a `.lock` rewritten to a live pid before
   the call) and the guard is free. Assert that it throws `owns` and that the winner's `.lock`
   is still there. Small (nit): the comment at `store-lock.test.ts:51` says "the file names THIS
   process", but nothing asserts it.

**Gate:** I ran only the touched files: 91 pass / 0 fail across 5 files.
`bun run lint` is clean (2944 files). `bun run typecheck` is clean. I did not run the full
`bun run check`.

**Mutations** (each one reverted afterwards; `git status` is clean):
- Guard opened `"w"` instead of `"wx"` → 2 fail (killed).
- `anotherStarting = false` → serve-start 1 fail (killed).
- Timeout `child.kill()` removed → 1 fail (killed).
- `none` arm ignores `ensureDaemon` → 3 fail (killed).
- In-guard re-read removed → **0 fail (survived)**, which is finding 1.

**Premises checked:** TRUE: the token comes only from `--token` / `--token-command` / env
(`flags.ts:677-688`), so OD2's env-only pre-check is complete for an argv with no `--token`.
TRUE: TLS comes only from the `--tls-cert` flag (`main.ts:1352`), so our child can never be the
`refused` daemon, and the "ours lost the lock" claim at `serve-start.ts` (refused arm) holds.

**Attacks tried:**
- (a) Could our own child win the lock and then be `refused` and left running? No: we force
  `--host 127.0.0.1` with no TLS or token.
- (b) A starter with no guard (`take()` after the `rmSync`) → the EEXIST arm classifies it once
  as `owns`. Only one winner.
- (c) A spawn that fails asynchronously (ENOENT) → the `error` event sets `exited`,
  `pid === undefined`, and the hop is refused at once.
- (d) Writing to the terminal under Ink: none (both stdio streams go to an fd on the log;
  notices go through `deps.notify`, and the log path is passed through `untrustedText`).
- (e) A secret in argv: none.

**Executor:** followed the plan closely, and its deviation from the plan (the hook placed
inside the guard) is documented with a sound reason. It missed the second interleaving.

### Round 2

*— claude-opus-5-5, 2026-11-30* (fresh context; reviewed `git diff HEAD~1`, commit `82321483`)

**Verdict: APPROVE.**

- **Finding 1 (MEDIUM) is fixed.** There is a new test for the sequential case (`store-lock.test.ts`):
  the `beforeGuard` hook rewrites `.lock` to a live pid that is not ours (`process.ppid`). I
  repeated the round-1 mutation (in-guard re-read set to `undefined`): it now gives
  **3 pass / 1 fail**, and the failing test is the new one. Mutation reverted; `git status` is
  clean.
- **The round-1 nit is fixed.** The winner's `.lock` is now asserted to contain `process.pid`.
- **No regressions in the source change.** It only adds an optional call,
  `hooks.beforeGuard?.()`, between the stale read and the guard's `openSync`. Production passes no
  hooks, so production behaviour is unchanged.
- **Checks:** `store-lock` + `serve-start` give 14 pass / 0 fail. `bun run lint` is clean
  (2944 files) and `bun run typecheck` is clean. I did not run the full `bun run check` in this
  round.
- **Executor:** addressed exactly the two findings, with a minimal diff and a mutation note in
  the test.
