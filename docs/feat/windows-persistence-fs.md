# feat/windows-persistence-fs — Persistence fs semantics on win32: atomic rename with retry, liveness, locks verified natively

> **Status:** implementation (APPROVED — see Orchestrator decisions)
> **Branch:** `feat/windows-persistence-fs`
> **Type:** feat · **Size:** M · **Blast:** load-bearing · **Suited:** Opus executes (native red/green on the Windows PC); mandatory fresh-context Opus Review red-teaming §7 persistence (lock held, atomic rewrite, set-aside never loses content)
> **Changelog:** `changelog.d/windows-persistence-fs.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-01*

Slice W7 of `docs/eval/windows-support.md` (slice table, row W7). Every §7
persistence write that replaces a file is temp + fsync + `rename(temp, final)`.
On POSIX a rename over a file another process has open just works. On win32 it
fails with `EPERM` while ANY handle on the target is open (a laptop `list` /
`load`, the daemon's reads, an antivirus or indexer scan). The write then fails,
so the session is not saved.

**Evidence (native, Bun 1.4.5 win32, 2026-12-01 06:53, probe
`.tentacle/tmp/windows-persistence-fs/probe.ts`, raw `probe-win.json`):**

| Probe | Result |
|---|---|
| B: rename over a file a 2nd process holds open | `EPERM`; target still `old`; temp still there; after the holder closes the same rename gives `ok:new` |
| B: `rm` while held, then `open(wx)` on the same name | `rm` ok, `wx` ok (POSIX delete semantics) |
| A: 300 renames vs a `readFileSync` loop in a 2nd process | 1498 `EPERM`, max 15 retries / 24 ms, 0 gave up (1 ms sleeps) |
| A: 300 renames vs an async `readFile` loop | 323 `EPERM`, max 12 retries / 23 ms, 0 gave up |
| C: `process.kill(pid, 0)` | exited child `ESRCH` (awaited or not); pid 4 `EPERM`; self: no throw |

The repo's own probe (`scripts/windows-probe.ts:336-338`) agrees on the W1/W5
native run: `kill0-live` and `kill0-dead` PASS, and `rename-over-open` FAILs
with `EPERM` (`.tentacle/tmp/windows-recount/new/scripts__test__windows-probe.test.ts.err:28`).
The native recount puts 8 failures in the W7 bucket (`TRIAGE.md` row 10). One is
`serve-log-store` S11 (`loads 0` over 200 kill/reload rounds,
`packages/daemon/test/serve-log-store.test.ts:949`). Its cause is **inferred**:
the fixture swallows `onError`
(`packages/daemon/test/fixtures/serve-crash-child.ts:53`).

**Repro:** the probe above. Its output is in the table. The script is
`.tentacle/tmp/windows-persistence-fs/probe.ts`, 188 lines. It uses only Node
builtins: role children `hold` / `readsync` / `readasync`, sections A (rename
storm), B (held open) and C (`kill(pid,0)`). Before any edit, the executor
re-runs it and `bun scripts/windows-probe.ts` natively.

**Decision served:** the §7 persistence rules must hold on native Windows,
red/green natively: one writer class, the lock file held for every write, atomic
rewrite, set-aside that never loses content.

## Implementation

*— claude-opus-5-5, 2026-12-01*

### Load-bearing assumption

**On win32 a failed rename over a held target changes nothing, and the same
rename succeeds once the handle closes. So a bounded retry is a clean
re-attempt with no partial state.** Proven natively by probe B: `targetAfter:
"old"`, `tempStillThere: true`, `renameAfterClose: "ok:new"`. Reader contention
is short. Probe A gave max 24 ms under a tight read loop in another process,
with 0 give-ups. Every §7 replace goes through one of five call sites, so one
helper covers them all:
`packages/daemon/src/session-log-store.ts:1155` (`writeWhole`: the log
rewrite AND the state sidecar, via `writeStateLocked` `:852-861`), `:1168`
(`writeAside`), `packages/daemon/src/session-blobs.ts:219` (blob write),
`:256` (blob copy fallback) and `packages/daemon/src/session-artifacts.ts:205`
(manifest). Laptop and daemon use the same class:
`packages/cli/src/session-dirs.ts:37` (`laptop: true`) and
`packages/cli/src/serve.ts:708`.

### Preconditions

- **Lock: exclusive create, a live-holder wait, takeover of a dead holder.**
  `session-log-store.ts:1192-1246`: `open(path, "wx")` (`:1199`), `EEXIST` →
  read the holder → `processAlive(pid)` or the stamp age (`:1231-1233`) →
  `rm` + retry (`:1235`). Natively `wx` is exclusive, and `rm`-then-`wx` works
  even while a reader holds the old lock file (probe B). The release
  (`:1205-1212`) is `readFile` then `rm`, which also works while held. **No
  change.**
- **Liveness has the same meaning on win32.** `processAlive`
  (`session-log-store.ts:263-270`, copies at `session-persister.ts:788-795`,
  `session-blobs.ts:62-69`, `device-store.ts:518-525`) treats a throw-free call
  or `EPERM` as alive and anything else (`ESRCH`) as dead. Probe C and
  `kill0-live`/`kill0-dead` give exactly that natively. **No semantic change.**
- **A failed replace leaves the writer state alone, so the next save retries.**
  In `replace`, `writeWhole` comes before `remember`
  (`session-log-store.ts:1062-1063`). A throw skips `remember`. The old file is
  intact (probe B), and the temp is removed by the existing catch (`:1156-1158`).
- **Writes are never awaited in a turn.** Daemon writes are
  `SessionPersister.schedule` (AGENTS §7). An async retry sleeps without
  blocking the event loop or the steering window.
- **The lock wait is 2 s** (`session-log-store.ts:357`). A retry budget under it
  means a second writer that waits on our lock does not time out because of
  our retry.
- **`@tentacle/core` must stay Node-free.** The mobile app imports it
  (`packages/core/src/platform/paths.ts:10-12`), so the pure policy lives in
  core and the fs effect lives in daemon (which depends on core:
  `packages/daemon/package.json:13`).
- **Silent-loss path found while verifying (hardening, in scope).**
  `session-log-store.ts:1002` does `readFile(path).catch(() => null)` after
  `readTail` saw the file exist. Any read error other than `ENOENT` (on win32 a
  transient sharing violation, or a scanner) makes `text === null`. The rewrite
  at `:1062` then writes only this writer's segment and drops the file's other
  segments or entries, **with no aside**. That is a §7 breach ("content it would
  drop … set aside first") which POSIX almost never reaches and win32 can.

### Design

1. **Pure policy:** `packages/core/src/platform/fs-atomic.ts`, Node-free with
   `platform` as a parameter, the same pattern as `paths.ts`:
   - `renameRetryable(code, platform)`: `true` only on `win32` and only for
     `EPERM`, `EACCES` or `EBUSY` (libuv maps a sharing violation to `EBUSY` and
     access denied to `EPERM`). POSIX: always `false`.
   - `renameBackoffMs(attempt)`: 1, 2, 4, 8, 16, 32, 64, then 100 per attempt.
     `RENAME_RETRY_BUDGET_MS = 1000`, which is 40× the observed max and below the
     2 s lock wait. Exported from `packages/core/src/index.ts` beside
     `paths`/`signals` (`:43-44`).
2. **Effect:** `packages/daemon/src/fs-atomic.ts` provides
   `renameReplacing(from, to, deps?)`.
   - `deps` = `{ platform, rename, sleep, now }`, defaulting to
     `process.platform`, `node:fs/promises` `rename`, a timer, and `Date.now`.
   - It retries while `renameRetryable` holds and elapsed + next delay ≤ budget.
     Otherwise it rethrows the **last error unchanged**, so `describeFsError`
     and `StateWriteError` messages stay the same.
   - On POSIX it is one `rename` call: byte-for-byte today's behaviour.
3. **Wire the five sites** (listed above) to `renameReplacing`. No other change
   to those functions. The lock, the aside order and the sidecar-after-log order
   stay as they are, and every await stays sequential.
4. **Liveness, one copy for persistence:** move `processAlive` into
   `packages/daemon/src/process-alive.ts`. `session-log-store`,
   `session-persister` and `session-blobs` import it. `device-store` re-exports
   it (`export { processAlive } from "./process-alive.ts"`), so its public name
   is unchanged. The semantics stay the same and are pinned by a test that also
   runs natively.
5. **`:1002` hardening:** only `ENOENT` reads as `null` (the file went away
   after `readTail`, the same as absent). Any other error is rethrown, so the
   save fails loudly, the file is left untouched, and the writer retries next
   time. The read goes through a new **optional** `LogStoreIo.read?(path)`,
   defaulting to `readFile(path, "utf8")`. It is optional so the existing test
   `io` objects (`session-log-store.test.ts:52`, `:767`) still type-check.
6. **`scripts/windows-probe.ts` `rename-over-open`** asserts the platform truth.
   - On win32: a raw `renameSync` over the held file throws `EPERM`, and the
     target is unchanged.
   - On every platform: `renameReplacing` lands once the holder is told to
     close.
   - On POSIX: the raw rename still lands at once.

   This turns the known native FAIL into a PASS that documents the behaviour
   instead of hiding it.

#### Orchestrator decisions

- **D1 — bounded retry (recommended, chosen)** vs POSIX-semantics rename via
  `bun:ffi` `SetFileInformationByHandle(FileRenameInfoEx,
  FILE_RENAME_FLAG_POSIX_SEMANTICS)`. The ffi route replaces even a target that
  stays held. But it is FFI in the hottest §7 path, it needs NTFS on Win10
  1607+, and it hides long holders. The retry is the libuv / graceful-fs
  convention and is proven natively. Write in place was rejected: it breaks
  "old or new, never half". **Does not weaken §7.**
- **D2 — retry on win32 only.** POSIX keeps one `rename` call (a retryable
  `EPERM` there is a real permission error).
- **D3 — budget 1 s, codes `EPERM`/`EACCES`/`EBUSY`.** A genuine permission
  error on win32 (read-only target, ACL) costs ≤ 1 s of delay and then the same
  loud error.
- **D4 — scope: the 5 §7 persistence sites only.** The other ~14
  temp-then-rename writers are not session persistence and are left for a
  proposed follow-up (`W7b`, owner to OK a TODO item): `cli/src/tui-presence.ts:221`,
  `cli/src/kept-index.ts:61`, `cli/src/connect-store.ts:244`,
  `cli/src/workflow-*.ts`, `cli/src/config-run.ts:478`,
  `daemon/src/device-store.ts:246`, `daemon/src/push-store.ts:95`,
  `daemon/src/live-store.ts:105`, `config/src/skills-scan.ts:131`. The last one
  is the `skills-builtin` native fail, which looks like a read-only target, so
  a retry would not fix it.
- **D5 — the `ps`-based start-time probes** (`daemon/src/device-store.ts:545`,
  `cli/src/run-state.ts:391`; pid-reuse guards for daemon records and run
  presence) are **out of scope**. They serve the §7 lifecycle, not persistence,
  and need a win32 process-start-time source (ffi `GetProcessTimes`). Proposed
  follow-up with D4.
- **D6 — the `:1002` rethrow is in scope.** It strictly strengthens §7
  (no silent drop) and is one line plus an optional seam.

### Files

1. `packages/core/src/platform/fs-atomic.ts` (new) + export in `packages/core/src/index.ts`
2. `packages/daemon/src/fs-atomic.ts` (new), `packages/daemon/src/process-alive.ts` (new)
3. `packages/daemon/src/session-log-store.ts` (`:37` import, `:149-175` optional `read`, `:263-270` removed → import, `:1002`, `:1155`, `:1168`)
4. `packages/daemon/src/session-blobs.ts` (`:62-69` → import, `:219`, `:256`)
5. `packages/daemon/src/session-artifacts.ts` (`:205`)
6. `packages/daemon/src/session-persister.ts` (`:788-795` → import)
7. `packages/daemon/src/device-store.ts` (`:518-525` → re-export)
8. `scripts/windows-probe.ts` (`probeRenameOverOpen` `:274-293`)
9. Tests (below), `changelog.d/windows-persistence-fs.fixed.md`

### Failure modes

| # | Case | Converges how |
|---|---|---|
| F1 | A reader holds the target briefly (≤ budget) | The retry lands. Same result as POSIX |
| F2 | A holder keeps it past 1 s (editor tail, a stuck scanner) | The last `EPERM` is thrown. The old file is byte-identical and the temp removed (`:1156-1158`). The writer state is not advanced, so the next save retries. The failure is surfaced through the existing `onError` / "not saved", never silently |
| F3 | Rewrite after an aside, then the rename exhausts | The aside is durable, the main file unchanged. The next save may set the same bytes aside again: a duplicate, never a loss |
| F4 | The sidecar rename fails after the log landed | Same as today's crash between log and sidecar: the reload reads the log only up to the sidecar's entry (AGENTS §7). Retry makes it rarer |
| F5 | A process is killed mid-retry | A temp is left with its pid in the name, and `sweep` removes it (`processAlive` → `ESRCH`, `:1262-1266`) |
| F6 | A read error other than `ENOENT` before a rewrite (`:1002`) | **Fixed:** rethrown, save fails loudly, nothing dropped |
| F7 | A reader's own `readFile` fails during a rename (win32) | Loud (`load` → error/unreadable), never treated as absent: only `ENOENT` is absent (`:1296`, `:1361`, `:1381`, `:1399`, `:1591`). The executor counts read fails in the native storm test and records the number. A non-zero count goes to Review as debt (a read retry), not into this slice |
| F8 | Retry while holding the session lock | ≤ 1 s < `lockWaitMs` 2 s: a waiting writer is not timed out by it. One hold replaces several files (aside, rewrite, sidecar; a fork's log and sidecar), so the budget is **per hold**, not per rename (`RenameHold`, one `renameHold()` after each `lock(id)`) — otherwise N renames cost N × 1 s |
| F9 | A pid reused by an unrelated live process (win32 reuses pids sooner) | Same as POSIX: the session lock converges after the 30 s stamp (`:1232`). The store lock names the file to remove (`session-persister.ts:814-820`, documented limit). Recorded as debt |
| F10 | Not NTFS (FAT or network share, no POSIX delete): `rm` of a held lock gives "delete pending", and `wx` then answers `EPERM` | `lock` throws (`:1215`), so the save fails loudly. Out of scope: the config dir is under the user profile, which is NTFS |
| F11 | POSIX | One `rename`, no sleep: unchanged, pinned by test |

### Tests

Red before green (§9). Iterate per file on macOS, then **natively** on the
Windows PC (clean clone from a git bundle, method in
`.tentacle/tmp/windows-recount/run-suite.ps1`).

- **Step 0 (repro, native, before any edit):** run `probe.ts`,
  `bun scripts/windows-probe.ts` and S11 with the fixture's `onError` printing
  to stderr (a scratch copy only, not committed). Record S11's real cause. If it
  is NOT a rename `EPERM`/`EBUSY`/`EACCES`, **STOP and fix this plan** before
  coding.
- `packages/core/test/platform-fs-atomic.test.ts`: retryable codes are win32
  only; POSIX is always `false`; `ENOENT`/`EXDEV` are never retried; the
  schedule's cumulative sum within the budget; monotone and capped at 100.
- `packages/daemon/test/fs-atomic.test.ts` (fake `rename` + fake clock):
  - win32, `EPERM` ×3 then ok → resolves, 4 calls, 3 sleeps;
  - POSIX `EPERM` → thrown after 1 call;
  - win32 always `EBUSY` → throws THAT error, the fake elapsed time ≤ budget;
  - `ENOENT` → 1 call.

  Red: the module does not exist yet, so red comes from the store-level tests
  below.
- `packages/daemon/test/session-log-store-held.test.ts` (real fs, every
  platform; holder = a `FileHandle` held in-process, or the child holder of
  `probe.ts` if the in-process handle does not block natively):
  - (a) a state-file write while the file is held and released mid-retry → it
    lands, new bytes;
  - (b) a log REPLACE (a compaction rewrite) while the `.jsonl` is held and
    released mid-retry → it lands, the containment and aside rules hold;
  - (c) held past the budget → on win32 it rejects with `EPERM`, the old bytes
    are identical, no `.tmp-` is left; on POSIX it lands at once.

  **Native red** on (a)/(b) before wiring, **green** after. Release the holder by
  polling for the first failed attempt (`until`), not with a fixed sleep (§9).
- `session-log-store.test.ts`, new case for `:1002`. Inject `io.read` failing
  once with `EBUSY` on a file that holds another writer's segment. The save
  must reject, the file bytes must be unchanged, and the next save must keep
  that content (carried or set aside). **Red on macOS** with the seam wired but
  `.catch(() => null)` still in place: content dropped. Green after the rethrow.
- `packages/daemon/test/process-alive.test.ts`: a live child → `true`; a
  killed and awaited child → `false`; self → `true`. Mutation check: an
  always-`true` body fails the exited case. It runs natively too.
- `scripts/test/windows-probe.test.ts`: `rename-over-open` turns from **native
  FAIL to PASS** (the existing "every probe that applies passes" test).
- `serve-log-store.test.ts` S11: from **native `loads 0` to ≥ 180**, if step 0
  confirms the cause.
- A source pin (`packages/daemon/test/fs-atomic.test.ts`): the three
  persistence modules import no bare `rename` from `node:fs/promises`, so the
  class stays closed.
- **Gate:**
  - macOS: `bun run check` green against the lint baseline (clean).
  - Native: the narrow files above green, plus a full-suite recount compared
    with the latest native baseline. The W7 bucket's persistence items go down
    and there is no new fail. The `ps`/mode items stay, because they are W6 or
    the D5 follow-up.

## Execution

*— claude-code 2.1.332 executor (the harness exposes no model id; plan author was claude-opus-5-5), 2026-12-06*

**Load-bearing check (re-run).** `probe.ts` re-run on darwin (`/Users/gmeghnag/tentacle/.tentacle/tmp/windows-persistence-fs/probe-darwin.json`,
`TMPDIR` inside the scratch dir): B-held-open `renameWhileHeld: "ok"`, `targetAfter: "new"`;
A sections 0 failures / 0 retries. That is the POSIX row the plan predicts, so the harness
is intact and the win32 row it was built to measure is the recorded native one
(`probe-win.json`, win32 bun 1.4.5: `EPERM`, `targetAfter: "old"`, `tempStillThere: true`,
`renameAfterClose: "ok:new"`, max 24 ms / 15 retries, 0 give-ups). **No Windows host is
reachable from this sandbox**, so "re-run it natively" was not possible here; the native
`probe-win.json` and `scripts/windows-probe.ts`'s W1/W5 record are unchanged and stand.
The assumption holds; the native red/green on (a)/(b) of `session-log-store-held` and the
S11 recount stay owner-side (see Drift 3).

**As built, in dependency order (all slices DONE):**

1. `packages/core/src/platform/fs-atomic.ts` (new) — `renameRetryable(code, platform)`
   (win32 only, `EPERM`/`EACCES`/`EBUSY`), `renameBackoffMs(attempt)` (1,2,4,8,16,32,64 then
   100), `RENAME_RETRY_BUDGET_MS = 1000`. Exported from `packages/core/src/index.ts:44`
   beside `paths`/`signals`. `packages/core/test/platform-fs-atomic.test.ts`: 9 green.
2. `packages/daemon/src/fs-atomic.ts` (new) — `renameReplacing(from, to, deps?)` with
   `{platform, rename, sleep, now}` seams; retries while `renameRetryable` holds and
   `elapsed + delay ≤ budget`; rethrows the LAST error unchanged; POSIX = one `rename`.
   `packages/daemon/test/fs-atomic.test.ts`: 7 green (incl. the source pin).
3. `packages/daemon/src/process-alive.ts` (new) — the one `processAlive`. `session-log-store`,
   `session-persister` and `session-blobs` import it, their private copies are gone
   (`session-log-store.ts:270`, `session-persister.ts:789`, `session-blobs.ts:63` removed);
   `device-store.ts:524` re-exports it. `packages/daemon/test/process-alive.test.ts`: 9 green.
4. The five §7 sites now call `renameReplacing`: `session-log-store.ts:1172` (`writeWhole`,
   i.e. the log rewrite and the state sidecar via `writeStateLocked`), `:1185` (`writeAside`),
   `session-blobs.ts:219`, `:256`, `session-artifacts.ts:205`. `rename` is no longer imported
   from `node:fs/promises` by any of the three (pinned by test).
5. `session-log-store.ts:1145-1163` `readForReplace` + the optional `LogStoreIo.read`
   (`:156-160`): only `ENOENT` reads as absent, any other error is rethrown (F6).
6. `scripts/windows-probe.ts` `probeRenameOverOpen` now asserts the platform truth (see Drift 1).

**Red → green.**
- Source pins in `daemon/test/fs-atomic.test.ts` and `daemon/test/process-alive.test.ts` were
  RED before the wiring (`10 pass / 9 fail`, `rename` still imported, four `processAlive`
  definitions) and green after.
- F6 (`session-log-store.test.ts`, "a read error before a rewrite…"): **red on macOS** with the
  old swallow-all body (`Received promise that resolved` instead of a rejection), green after
  restoring the `ENOENT`-only rule.
- The win32 retry path itself is only reachable natively: on macOS a rename over an open file
  just lands, so `session-log-store-held` (a)/(b)/(c) exercise the POSIX row here and are the
  plan's native red/green.

**Mutation checks (pasted, restored after each).**
- daemon `renameReplacing` never retries → `4 fail` (`EPERM ×3 then ok`, `a retry that meets a
  real error`, `held past the budget`, `EBUSY is a sharing violation`).
- `renameRetryable` without the win32 guard → `2 fail` (`POSIX never retries`, `POSIX: one
  EPERM …`).
- `processAlive` always `true` → `2 fail` (`a killed-and-awaited child is dead`, `an exit
  already reaped…`).
- `readForReplace` swallowing every error (the old `.catch(() => null)`) → `1 fail` (the F6
  save resolved instead of rejecting).

**Narrow files run here (all green):** `packages/core/test/platform-fs-atomic.test.ts`,
`packages/daemon/test/{fs-atomic,process-alive,session-log-store,session-log-store-held,
session-blobs,artifact-store,artifact-manifest,device-store,serve-log-store,clear-fork,
session-owner}.test.ts` — 221 pass / 0 fail. `scripts/test/windows-probe.test.ts` 19 pass.
`bunx biome check` clean on all 15 touched TypeScript files. `bun run check` itself is the
orchestrator's (not run here, per the executor budget).

**Drift from the Implementation (and why).**
1. **Step 6, the probe cannot call `renameReplacing`.** `scripts/test/windows-probe.test.ts`
   pins the script to `node:`/`bun:` builtins only (so `bun scripts/windows-probe.ts` works on a
   fresh clone with no `bun install`), so importing the daemon helper would break that test and
   the property. Implemented the same assertion with the raw `renameSync`: POSIX lands at once
   (and a throw is a FAIL); win32 must throw `EPERM`/`EACCES`/`EBUSY` with the target still
   `old content` and the staged temp present, then the SAME rename lands once the holder exits.
   The native FAIL becomes a PASS that documents the truth, which was the step's intent.
2. **`device-store.ts` imports `processAlive` as well as re-exporting it.** The plan wrote
   `export { processAlive } from "./process-alive.ts"`, but the module also CALLS it in six
   places (`:589`, `:1153`, `:1185`, `:1224`, `:1333`, `:1485`, `:1643`), and a re-export does
   not bind the name in module scope — `device-store.test.ts` went to 16 fails with
   `ReferenceError: processAlive is not defined`. It is now
   `import { processAlive } from "./process-alive.ts"` plus `export { processAlive };`; the
   public name is unchanged and the pin asserts both lines.
3. **S11 (`serve-log-store` `loads 0`) deferred.** The plan makes it conditional on step 0
   confirming the cause NATIVELY, and no Windows host is reachable from here. The fixture's
   silent `onError` was not changed; the item stays with the owner's native run.
4. `process-alive.test.ts` drops an "impossible pid" `-1` case: `process.kill(-1, 0)` means
   "any process in the group" on POSIX and answers alive, so it asserted nothing. It uses
   `2 ** 31 - 1` (ESRCH) instead.

**Unverified here (one line each).** The win32 retry landing under a real held handle
(`session-log-store-held` (a)/(b)), the exhausted-budget `EPERM` row (c), the probe's new win32
branch, and the native recount — all need the Windows PC. Verify with
`bun test packages/daemon/test/session-log-store-held.test.ts packages/daemon/test/process-alive.test.ts`
+ `bun scripts/windows-probe.ts` there.

### Fix round 1

*— claude-code 2.1.332 (the harness exposes no model id: `AI_AGENT=claude-code_2-1-332_agent`), 2026-12-01*

**Review #1 — MEDIUM: the held test could not reliably go red natively → FIXED.**
The stager and the renamer are two calls: `writeDurable` opens/writes/fsyncs the temp
(`session-log-store.ts:1222`), and only then does the replace run. Releasing the holder
on "the temp exists" therefore closes it BEFORE the first attempt, so on win32 attempt 1
lands and (a)/(b) pass with the retry unwired. Demonstrated
(`.tentacle/tmp/windows-persistence-fs/held-race.ts`, a win32-attempt model, staged temp
at t=0, 50 ms of fsync, both release rules × retry wired/unwired):
```
staged          retries=false -> LANDED (test green) failedAttempts=0 52ms
failed-attempt  retries=false -> FAILED EPERM: rename (test RED) failedAttempts=1 50ms
staged          retries=true  -> LANDED (test green) failedAttempts=0 50ms
failed-attempt  retries=true  -> LANDED (test green) failedAttempts=1 56ms
```
So the staged rule was VACUOUS and the failed-attempt rule is not.
Fix: `LogStoreIo` gained the rename seam the Review asked for —
`rename?(from, to, hold?)` (`:169`), used by every replace through
`replaceFile` (`:1203`) — and the held test now injects an io whose attempt function is
counted (`session-log-store-held.test.ts:60`), releasing the holder only once a rename
attempt has actually FAILED (`writeWhileHeld`, `:88`). The retry policy stays production
code (`renameReplacing`), only the attempt is wrapped. (a)/(b) now also assert the
outcome (`expect(outcome).toBeNull()`), so the red on unwired win32 is an assertion, not
a thrown EPERM.
Consequence of the seam: `append`/`writeDurable` became optional on `LogStoreIo`
(default = the real file, `defaultIo` now `satisfies LogStoreIo`, `:191`), so a test may
inject ONE seam instead of a whole io. The `??` call pattern keeps `this` on an
injected class instance's method (a plain `(a ?? b)(...)` broke `serve-log-store`'s
`CrashIo`: `this.calls` undefined — caught by S1 and fixed).

**Review #1 — MEDIUM: F8's premise was false per lock hold → FIXED (shared deadline).**
One `lock(id)` hold can replace several files: the aside, the rewrite and the sidecar
(`:720`), a fork's log and its sidecar (`:811`). Each got its own 1 s budget, so a hold
could stall a second writer of the same uid for ~3 s, past `lockWaitMs` 2 s (`:364`).
Fix, the Review's first option: `RenameHold` + `renameHold()` (`fs-atomic.ts:29,35`) —
one deadline per hold, and `renameReplacing` honours it instead of starting its own
(`:75,88`). The store takes one hold right after each lock (`:720`, `:811`) and threads
it through every write of that hold (`writeLocked`, `writeStateLocked`, `asideLocked`,
`replace`, `settleLast`, `asideRaw`, `writeAside`, `writeWhole`, `handOverLocked`,
`takeBackLocked`, `claimLocked`). A hold's replaces now cost ≤ 1 s in total < 2 s, so the
"≤ 1 s < 2 s" claim in F8 holds again. `saveAside` (no lock) keeps a per-call budget.

**Red → green, mutations (pasted, restored after each).**
- fs-atomic unit tests (`test/fs-atomic.test.ts:144`): with `deps.hold` ignored
  (`stop = now() + budget`) → `2 fail` ("two replaces in one hold cost the budget in
  TOTAL", "a hold whose budget is spent: one attempt, no sleep"); restored → `12 pass`.
- Store pin (`session-log-store-held.test.ts:186`, a compaction's rewrite + its sidecar
  in one hold must receive the SAME hold): with `writeStateLocked` not passing the hold →
  `1 fail` (`Expected: {deadline: …} Received: undefined`); restored → `4 pass`.
- The held file's (a)/(b)/(c)/(d) and the new fs-atomic rows are green here; the native
  win32 row of (a)/(b) is still the owner's (Review #1 finding 3, unchanged).

**Narrow files run here (all green):** `packages/daemon/test/{session-log-store,
session-log-store-held,fs-atomic,clear-fork,session-owner,serve-log-store,device-store,
session-blobs,adopt-store,clear-reload,attachments-store}.test.ts` — 218 pass / 0 fail.
`bunx biome check` clean on the four touched files; a targeted `tsc --noEmit` over them
(a temp project extending the root tsconfig) is clean. `bun run check` is the
orchestrator's.

**Unverified here (one line).** Nothing native: the win32 landing under a real held
handle, the exhausted-budget row (c) and the probe's win32 branch still need the Windows
PC (`bun test packages/daemon/test/session-log-store-held.test.ts
packages/daemon/test/process-alive.test.ts` + `bun scripts/windows-probe.ts`).

### Fix round 2 — the D7 pin refused the new win32 gate

*— deepseek, 2026-12-01*

**Finding (gate):** `scripts/test/posix-only.test.ts` — "no test writes a win32 skip of its
own, outside the helper" was RED after fix round 1. The pin's scan found one unpinned gate:

```
@@ -6,2 +6,6 @@
    [
+     "packages/daemon/test/session-log-store-held.test.ts",
+     1,
+   ],
```

`session-log-store-held.test.ts:171` (`test (c)`) branches on `process.platform === "win32"`:
the win32 row asserts the exhausted-budget `EPERM` (old bytes kept, no temp), the POSIX row
asserts the write lands at once. That is the INVERSE of a marker — one branch per platform,
both asserting, nothing skipped — the same shape `PINNED_GATES` already carries for
`session-store.test.ts` and `windows-probe.test.ts`. It was added without the pin entry.

**Decision:** pin the site (a count of one, with the reason it cannot hide a win32 red), NOT
rename or restructure it to dodge the scan — the pin exists so the set of win32 conditionals
is a decision, and hiding the branch behind a differently-named helper would be exactly the
bypass it refuses. `PINNED_GATES` gains
`["packages/daemon/test/session-log-store-held.test.ts", 1]`, and both the file header and the
list's docstring now say the pinned shapes are inverses (three, not two).

**Red → green:** `bun test scripts/test/posix-only.test.ts` — before: `6 pass / 1 fail` (the
diff above); after: `7 pass / 0 fail`. The pin stays exact-count per file, so a second gate in
the held test, or a gate anywhere else, is still red. Production code untouched (the test is
deliberate and its win32 row is the owner's native red). `bunx biome check
scripts/test/posix-only.test.ts` clean.

## Review

*— claude-opus-5-5, 2026-12-01* (fresh context; same model as the planner, a different
model than the executor)

**Verdict: REQUEST-CHANGES.**

**Findings**
1. **MEDIUM: the held test cannot reliably go red natively.**
   `packages/daemon/test/session-log-store-held.test.ts:62-66` releases the holder once the
   temp is *staged*. `writeWhole` stages the temp before it writes, fsyncs and renames, so on
   win32 the holder often closes BEFORE the first rename. Then (a)/(b) pass on the unwired
   code too, which makes the planned "native red" flaky or vacuous. The plan (§Tests) said to
   poll for the first *failed attempt*. Fix: give `LogStoreIo` a rename seam, or make the
   release wait for an observed failed attempt (for example a spy `rename` that counts
   calls).
2. **MEDIUM: F8's premise is false per lock hold.** One `lock(id)` hold can do several
   retried renames: forks, the aside (`session-log-store.ts:1179`), the rewrite (`:1060`) and
   the sidecar (`:853`). That is up to about 3 s with the lock held, against
   `lockWaitMs` 2 s (`:355`). A second writer of the same uid then times out. It fails
   loudly and converges on the next save, so nothing is lost, but the doc's
   "≤ 1 s < 2 s" claim is wrong. Fix: share one deadline across the hold, or correct
   F8 and justify it.
3. **Outstanding (owner-side, not a code finding):** none of the native red/green has run.
   That covers held (a)/(b)/(c), the probe's win32 branch and the S11 recount
   (Execution, Drift 3). Under "Suited", the load-bearing win32 behaviour is unverified until
   that run happens.

**Gate (macOS):** the touched files (core fs-atomic, daemon
fs-atomic/process-alive/session-log-store/-held/session-blobs/device-store/serve-log-store,
scripts windows-probe) give **180 pass / 0 fail**. `bun run lint` is clean.
`bun run typecheck` is clean. I did not run the full `bun run check`.

**Mutation:** my mutation script (`.tentacle/tmp/windows-persistence-fs/mut.sh`) was
blocked by a permission prompt, so I did not re-run the mutations. By reading the code: the
F6 test does pin the ENOENT-only rule (with swallow-all, the save resolves). The
fake-clock "held past the budget" test pins the budget check (without it, the fake landing
at attempt 201 resolves). On POSIX, the held test is green with the wiring removed, so it
is vacuous here, as Execution admits.

**Premises:** five rename sites → TRUE (now `:1172`/`:1185`, blobs, artifacts).
`writeWhole` before `remember` → TRUE. The `:1002` silent-drop path → TRUE, and it is
fixed (no other `.catch(() => null)` on the replace path). The lock wait of 2 s → TRUE.
`@tentacle/core` stays Node-free → TRUE (the new core module has no imports).

**Attacks tried:**
- A non-ENOENT read before a rewrite: it now rejects with the file untouched. Holds.
- POSIX regression: `platform !== win32` gives one call and no sleep. Holds.
- Exhaustion: the last error is rethrown unchanged, the temp is removed by the existing
  catch, and `remember` is skipped. Holds.
- Budget against the lock: fails per hold (finding 2).
- Native non-vacuity of the held test: fails (finding 1).

**Executor behaviour:** it reported its drift honestly (the probe uses raw `renameSync`,
`device-store` both imports and re-exports, S11 is deferred) and stated plainly what is
unverified. Scope stayed within D4/D5.

### Round 2

*— claude-opus-5-5, 2026-12-01* (fresh context; diff `14e3c712..HEAD`)

**Verdict: APPROVE** (the native red/green stays owner-side).

- **F1 (held-test release): fixed.** `session-log-store-held.test.ts` now releases on
  `attempts.failed > 0`. That is a counted real-fs rename failure, seen through the new
  `LogStoreIo.rename` seam, not the staged temp. On win32 it therefore sees a real failed
  attempt before the release. On POSIX it waits for the write to settle.
- **F8 (budget per hold): fixed.** `renameHold()` is taken once per `lock(id)` hold
  (`session-log-store.ts`, write path and `writeFork`). It is threaded to every
  aside/rewrite/sidecar replace, and `renameReplacing` stops at the hold's absolute
  deadline.
- **Mutations (reverted; `git status` clean afterwards):**
  - A: the sidecar gets its own `renameHold()`. Held test (d) fails.
  - B: `renameReplacing` ignores `hold`. Both new fs-atomic F8 tests fail.
- **Gate:** the touched files (fs-atomic, held, session-log-store, serve-log-store,
  clear-fork, session-owner, posix-only) give **133 pass / 0 fail**. `bun run lint` is
  clean, and `bun run typecheck` is clean.
- **Low, not blocking:**
  1. The held tests inject their own `io.rename`, which wraps `renameReplacing`. The
     production default wiring is therefore pinned only by the source pin.
  2. Blob and artifact renames inside a fork hold keep their own budget.
  3. A pending fork's lock hold has its own budget, nested inside the writer's hold. Its
     window overlaps the outer deadline, so this is bounded at about 1 s plus the fork's
     I/O.
- **Regressions:** `append` and `writeDurable` became optional seams, with `?.() ??`
  defaults. The existing `io` fakes still type-check and pass. The new `PINNED_GATES`
  entry is justified: (c) asserts on both platforms.
