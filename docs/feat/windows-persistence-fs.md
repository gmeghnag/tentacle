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
| F8 | Retry while holding the session lock | ≤ 1 s < `lockWaitMs` 2 s: a waiting writer is not timed out by it |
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

*(empty until executed)*

## Review

*(empty until reviewed)*
