# fix/e2e-local-sim-lock — A per-simulator lock for local e2e runs

> **Status:** implementation (APPROVED — orchestrator decisions below, owner delegated the details 10/12)
> **Branch:** `fix/e2e-local-sim-lock`
> **Type:** fix · **Size:** S · **Blast:** contained (test harness only) · **Suited:** Sonnet, standard in-context Review
> **Changelog:** none (dev/test-harness only)

## Context

*— claude-sonnet-5-5, 2026-12-10*

`scripts/e2e-gate.sh` ends in `exec bun apps/mobile/e2e/run.ts --udid "$udid" …` (`scripts/e2e-gate.sh:32`). Nothing in `run.ts` serialises two runs on the same LOCAL simulator: `main()` (`apps/mobile/e2e/run.ts:514`) parses the udids (`:528-533`) and goes straight to build/install/drive. Only the REMOTE host has a lock (`LOCK_SCRIPT`, `apps/mobile/e2e/remote-plan.ts:176`, dir `$HOME/.tentacle-e2e/sim.lock`, `:157`), and the README says a hand run does not take it (`apps/mobile/e2e/README.md:122`). The orchestrator's own `sim.lock` is advisory.

Evidence (29/11): a chain reviewer ran `--only <flow>` on the udid a TestFlight gate was holding; the restarted gate then failed 4 times in a row on that sim (cause unconfirmed, but two drivers on one simulator — install, `simctl`, Maestro — is the obvious suspect).

**Repro (executor re-runs on current `main`):** start `scripts/e2e-gate.sh <udid> --hold` in one shell and `scripts/e2e-gate.sh <udid> --only <flow>` in another; both proceed and drive the same simulator. Expected after the fix: the second exits `2` at once, naming the holder.

## Implementation

*— claude-sonnet-5-5, 2026-12-10*

#### Orchestrator decisions (delegated by the owner, 10/12)

1. **Fail fast, not wait.** Exit `2` (the harness's prerequisite-failure code, `run.ts:508`, `:537`) with the holder and the removal command. Same behaviour as the remote lock (`remote.ts:131-136`). A bounded wait would hide a 20+ min gate behind the caller's own timeouts and chain budgets; the caller can retry or pick another udid. No wait flag now.
2. **Lock lives outside any checkout**, `<home>/.tentacle-e2e/local/<udid>.lock/` (a directory, `mkdir` = atomic), beside the remote's `~/.tentacle-e2e` — worktrees of the same repo and different clones must exclude each other, as the remote lock does (`remote-plan.ts:156`).
3. **Stale takeover by pid**: the owner file records `host pid run at`; same hostname and `process.kill(pid, 0)` throws `ESRCH` ⇒ the holder is dead, take over (also covers SIGKILL / power loss, which no exit handler can). Different hostname or alive pid ⇒ busy.
4. None of this touches a §7 invariant (test tooling only; no persistence, protocol, trust or terminal path), so no owner question.

### Load-bearing assumption

All simulator-driving entries pass through `main()` after `udids` is known and before any device work, so ONE acquisition point covers every caller. Proven: `e2e-gate.sh` is a thin `exec` of `run.ts` (`scripts/e2e-gate.sh:32`); `udids` is computed at `run.ts:528-533`; the first device work (`simctlDevices`, prerequisites, build) comes after (`:575+`, parallel branch `:576`). Parallel children are spawned by the parent with `--shard-of` (`parallel.ts:400`), so they can be told apart from a top-level run by `args.shardOf` (`run.ts:635`).

### Preconditions

- `--preflight-only` returns at `run.ts:534-536` and drives nothing ⇒ lock AFTER it (a preflight must not be blocked by, nor block, a gate).
- Android uses an adb serial, not a simulator (`run.ts:527-532`); out of scope (`android` ⇒ no lock; one emulator, separate concern).
- The remote half keeps its own host lock (`remote.ts:106`); this fix only adds the LOCAL udids of the same run.
- Test env guard points `HOME` at a temp dir (AGENTS §6), so the module takes `home` as a parameter (callers pass `homedir()`, as `run.ts:567` does for `parseRemote`) and tests pass a temp dir.

### Design

New `apps/mobile/e2e/sim-lock.ts` (pure decision + thin fs effects, injectable `home`, `pid`, `hostname`, `isAlive`, `now`):

- `lockPath(home, udid)`; `lockOwner({hostname,pid,runId,at})` — reuse the remote's `lockOwner` (`remote-plan.ts:163`) rather than a second format (export-only change if not already exported).
- `acquireSimLocks(udids, opts): { ok: true; release(): void } | { ok: false; message: string }` — udids sorted and de-duplicated (a fixed order so two parents with overlapping sets cannot deadlock; fail-fast makes deadlock impossible anyway), all-or-nothing: on the first busy udid, release those already taken and return the message `e2e:mobile: simulator <udid> is in use by <owner line>\n  if no gate is running, remove it: rm -rf <path>`. Per udid: `mkdir`; on `EEXIST` read `owner`, apply decision 3 (stale ⇒ `rm -rf` + retry once); unreadable/missing owner file ⇒ treat as busy `unknown` (the holder may be between `mkdir` and writing `owner`) — same as the remote script (`remote-plan.ts:180`).
- `release()` is idempotent and synchronous (`rmSync`), removes only dirs whose `owner` still names this pid.

Wiring in `run.ts`, right after the `preflightOnly` early return (`:536`): `if (!android && args.shardOf === undefined && udids.length > 0)` acquire; on `!ok` print message, return `2`. Rename the rest of `main` into `runLocked(...)`/wrap in `try { … } finally { release() }`, plus `process.once("exit", release)` because the file ends in `process.exit(code)` (`:2850`, `:2733`) and signal paths exit through it. Children (`--shard-of`) never lock: the parent holds all its udids for the whole run (it awaits the children in `runParallel`, `:582`). README: replace "A hand run on that Mac does not take the lock" scope note with a short «Local simulators» paragraph (path, fail-fast, stale pid takeover, removal command).

### Files

1. `apps/mobile/e2e/sim-lock.ts` (new)
2. `apps/mobile/e2e/remote-plan.ts` (export `lockOwner` only if needed — already `export` at `:163`, so likely no change)
3. `apps/mobile/e2e/run.ts` (acquire/release wiring, ~15 lines)
4. `apps/mobile/e2e/README.md` (paragraph)
5. `apps/mobile/test/e2e-sim-lock.test.ts` (new; style of `apps/mobile/test/e2e-remote.test.ts`)

### Failure modes

- **Second run, same udid** → exit 2 + holder + rm command; first run untouched.
- **Holder crashed (SIGKILL/power)** → dir remains, pid dead, same host ⇒ next run takes over; message line `stale lock from pid N taken over`.
- **PID reuse** by an unrelated live process ⇒ reported busy with the rm command (safe side; operator clears).
- **Holder on another hostname** (shared/synced home) ⇒ never taken over automatically (busy).
- **Parallel parent, one of N udids busy** → nothing kept: the already-taken ones are released, exit 2.
- **Same udid twice in the list** → de-duplicated, not self-deadlocked.
- **Normal exit / thrown error / `process.exit` / SIGINT** → `finally` + `exit` hook release; double release is a no-op.
- **`mkdir` fails for another reason** (EACCES, read-only home) → exit 2 with the fs error; never silently runs unlocked.
- **Child shards** → skip locking, so they don't collide with their parent.
- **Race between two starters** → `mkdir` is atomic; exactly one wins.

### Tests

`apps/mobile/test/e2e-sim-lock.test.ts`, temp `home`, injected `isAlive`/`pid`/`hostname`, no real simulator. Red first: write them against a stub `acquireSimLocks` (or before the module exists, asserting the behaviour via the import) and show them failing on the assertions, then implement.

1. acquire free udid → ok, dir + owner file exist; release removes it.
2. second acquire of the same udid → `ok:false`, message contains the owner line, the udid and the exact `rm -rf <path>`; first lock still present.
3. stale: owner pid dead, same host → takeover ok, owner now names the new pid.
4. alive pid → busy; different hostname with dead pid → busy.
5. multi-udid all-or-nothing: A free, B busy → fails AND A's dir is gone.
6. duplicate udid in the list → ok once.
7. `release()` twice is safe; release does not remove a dir whose owner names another pid.
8. owner file missing (mid-creation) → busy `unknown`, not a takeover.
9. wiring pin: a run.ts-level test of the gate decision is not worth a simulator; instead export a tiny `shouldLock({android, shardOf, udids})` from `sim-lock.ts` and test it (false for android, for shard children, for empty udids; true otherwise).

Non-vacuity by mutation: make stale-takeover unconditional (test 4 must fail); drop the rollback (test 5 must fail). Gate: `bun test apps/mobile/test/e2e-sim-lock.test.ts` while iterating; before done `bun run check` against the clean lint baseline.

## Execution

*— claude-sonnet-5-5, 2026-12-10*

- Load-bearing check re-run: `e2e-gate.sh` execs `run.ts`; `udids` computed before any device work; `--shard-of` is `args.shardOf` — holds. `lockOwner` already exported (`remote-plan.ts:163`), no change.
- Red: tests written first against a stub module → 10/10 failing on assertions. Green: `bun test apps/mobile/test/e2e-sim-lock.test.ts` → 10 pass / 0 fail.
- Built: `apps/mobile/e2e/sim-lock.ts` (`acquireSimLocks`, `shouldLock`, `lockPath`); `run.ts` wiring right after the `--preflight-only` return (acquire, exit `2` on busy, `process.once("exit", release)`); README «Local simulators» paragraph; 10 tests (the 9 planned + a mkdir-failure test).
- Mutations: unconditional takeover → tests 2, 4, 5 fail; dropped rollback in `busy()` → test 5 fails; both reverted, 10/10 green.
- Drift: no `try/finally` around `main` — every exit path ends in `process.exit` (`run.ts` bottom), so the `exit` hook alone releases; a SIGKILL is covered by the stale takeover. Removal-by-owner check also compares the hostname.
- Not verified: the run.ts wiring at runtime (no simulator gate run; the live repro of two gates was not done), whole-repo typecheck and `bun run check` (left to the orchestrator's gate). Verify: hold a lock dir with a live pid and run `scripts/e2e-gate.sh <udid> --only <flow>` → exit 2 at once.
- No changelog fragment (harness-only).

## Review

*— (reviewer)*

### Round 1

Verdict: PASS. Tests 10/10, `bun run lint` clean, `bun run typecheck` clean. No owner IPs, host names or key paths in the diff.
- Not run: the full simulator gate, and mutation re-runs (the executor's mutations are in Execution).
- Wiring: the lock is taken after the `--preflight-only` return and skipped for shard children and Android. `process.exit` ends `main`, so the `exit` hook releases.
- Low (not blocking): a SIGINT/SIGTERM outside a flow attempt (e.g. during the build) has no handler (`run.ts:2738` installs them only during an attempt), so the lock stays. The stale-pid takeover covers it.
- Low: a `writeFileSync` failure after `mkdir` leaves an owner-less dir, which then reads as busy `unknown`, with the rm hint printed.
- Unverified live: the exit 2 on a held udid. I could not stage a live-holder repro with the permitted single commands.

*— claude-opus-5-5, 2026-12-10*
