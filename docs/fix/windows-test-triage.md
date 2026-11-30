# fix/windows-test-triage — triage the native-Windows test failures after W3

> **Status:** implementation (APPROVED)
> **Branch:** `fix/windows-test-triage`
> **Type:** fix · **Size:** M (TODO says S; ~18 test files) · **Blast:** contained · **Suited:** Sonnet exec + standard review; native check on the Windows PC
> **Changelog:** `none` — tests and test pins only, nothing user-visible.

## Context

*— claude-sonnet-5-5, 2026-12-01*

After W3, the native Windows run still has fails that mix two things: tests that
assume POSIX, and real Windows product gaps. This task fixes or honestly gates
the first kind and lists the second. No product code changes.

### Evidence, and its limit

**The planned re-run after W4 was NOT done by the planner:** `ssh` to the PC
needed an approval this session could not get. It is Execution step 0.

Sources used:

- main 954a1e6c, after W3
  (`.tentacle/tmp/windows-recount/summary-w3.txt`, per-file counts only):
  `files=1187 pass=16369 fail=117 skip=92 timeouts=0 secs=1320`.
- the W4 branch run (`docs/feat/windows-signals.md:353-362`):
  `pass=16384 fail=112 skip=95`; `pod-cleanup` −1 and `serve-signal-record` −3.
  117 − 4 = 113, not 112: **one fail is unaccounted for** (step 0 settles it).
- error texts only from the older run on d251b1c8
  (`.tentacle/tmp/windows-recount/new/*.err`) and its `TRIAGE.md`. They predate
  test-hygiene, paths-2 and W3.

So the table is **V** (saved error + current source agree) or **H**
(hypothesis from source or the old log; step 0 must confirm before editing).

### Classification (117 = 42 a + 57 b + 4 env + 10 open + 4 fixed by W4)

**(a) The test assumes POSIX or this machine — fix here: 42**

| File | n | Cause (evidence) | Action | |
|---|--:|---|---|---|
| `cli/desktop-cmd` | 11 | the test injects `platform: "darwin"` (`:42`) but pins `HELPER="/opt/bin/tentacle-desktop"` (`:9`, `:41`, `:74-75`); the source builds candidates with `resolve` (`src/desktop-link.ts:97-100`) → drive + `\`, so the helper is "missing". The 11 tests that need those paths = the 11 fails | `resolve(...)` the literals; **no skip** | H |
| `cli/desktop-link` | 1 | same literals, `:74-75` | same | H |
| `exec/process-group` | 7 | `/bin/sh` spawns (`:77-78`, `:126`); the rest pin "ref == pgid" (`:50-57`), false on win32 by design (`src/process-group.ts:47-51`, `:129-134`; `windows-signals.md:299-305`); `.pathname` at `:61` | see O3 | H |
| `cli/serve-hooks-trust` | 3 | hook is `touch ${marker}` unquoted (`:254`, `:336`, `:378`); Git Bash eats the `\`. T13c (`:293`, `:317`) passes vacuously on win32 for the same reason | single-quote a `/`-separated marker at every site, `:293` too | H |
| `cli/relay` | 1 | same unquoted `touch ${marker}` (`:2131`, `:2149`) | same | H |
| `cli/worker-exit-net` | 3 | `.pathname` as a script path (`:49`, `:68`); `pgrep`/`pkill` (`:16`, `:38`) | `fileURLToPath` both; `posixOnly("bin")` on the looped pair; test 1 stays | H |
| `cli/engine-select` | 3 | fake `readFile` keyed `"/home/u/.kube/config"` (`:107`, `:136`, `:142`); source uses host `join` (`src/engine-select.ts:544`) | build the key with `join` | V |
| `cli/workspace-io` | 2 | the two `chmod 000` tests (`:197`, `:232`); NTFS denies nothing; `getuid` is absent so `asUser` is true (`:195`) | `posixOnly("mode")` (O4) | V |
| `tools/heic-convert` | 2 | macOS `sips`/`sandbox-exec`; asserts raw `/` paths (`:129-134`) | `posixOnly("os")` on `:114`, `:201` | V / H (`:201`) |
| `cli/pod-binary-build` | 2 | host-target compile writes `tentacle.exe`; test opens `tentacle` (`:339`, `:352`) | outfile `join(dir, "tentacle.exe")` on every OS | V |
| `cli/connect-keys` | 1 | spawns `/bin/cat`, `/usr/bin/false` (`:164-168`) | `process.execPath -e` children | V |
| `cli/update` | 1 | sudo chown case (`:307`) | `posixOnly("os")` | V |
| `agent/explore-search` | 1 | the test's own env spawns `/bin/sh` (`:60`) | `shellArgv(requirePosixShell(), command)` (`exec/src/shell.ts:192`, `:220`) | H |
| `agent/resume` | 1 | history differs only in `durationMs` 1 vs 0 | normalise `durationMs` before comparing | V |
| `daemon/session-reaper` | 1 | `pgrep`/`pkill` (`:248`, `:268`) | `posixOnly("bin")` | V |
| `daemon/integration` | 1 | `pgrep`/`pkill` (`:652`, `:712`) | `posixOnly("bin")` | V |
| `tui/app-panels-structure` | 1 | host locale (`tui/src/chart-lines.ts:1060-1062`); it-IT prints `min 11,8k…` against `min €11.8k` (`:286-287`) | locale-tolerant regex for both lines (separator and € position) | V |

**(b) Real product gap on Windows — stays RED, proposed as follow-ups: 57**

| Proposal (owner approves any TODO item) | n | Files | Product site |
|---|--:|---|---|
| W8 workspace-mount gate is POSIX-only (a security gate; load-bearing) | 32 | `cli/main` 24, `cli/workspace-io` 7 (`:47`, `:105`, `:144`, `:173`, `:183`, `:221`, `:284`), `cli/hop-prompt-facts` 1 | `cli/src/workspace-mount.ts:598-600`, `:672`; `cli/src/engine-select.ts:420` |
| W7 no `ps` for process identity; rename over a contended file | 9 | `cli/run-state` 3, `cli/engine-keep` 1 (waits on `laptopProc`, `:92`; `sleep` already replaced), `cli/discovery` 1, `config/skills-builtin` 1, `daemon/serve-log-store` 1 (**inferred**), `scripts/windows-probe` 2 (`rename-over-open` FAIL) | `cli/src/run-state.ts:391`, `daemon/src/device-store.ts:545` |
| W6 private tmp root rejected on a POSIX mode check (spills lost) | 3 | `agent/tool-output` 1, `tool-output-round2` 1, `cli/tool-output-wiring` 1 | `agent/src/tool-output.ts:107` |
| WS close 1006 on Bun/win32: bad token / TLS read as transient | 3 | `client/tls-trust` 2, `client/ws-factory` 1 | `client/src/ws-channel.ts:242`, `:254` |
| W5 unix control/hub sockets | 3 | `cli/control-socket` 2, `cli/browser-host` 1 | `cli/src/control-socket.ts:153`, `:232` |
| W12 browser wrapper/manifest | 2 | `cli/browser-install` 2 | `cli/src/browser-install.ts:181` |
| W8 docker dial error texts | 2 | `docker/byte-duplex` 2 | dialer error mapping |
| W11 no win32 release asset | 1 | `cli/update` (`:149`) | `cli/src/update-plan.ts` |
| W10 pasted Windows path loses `\` | 1 | `tui/attach-connect.e2e` | `tui/src/attach-candidates.ts` |
| W3 leftover: case variant of a writable dir refused (fails closed) | 1 | `exec/confinement` (`:172-185`) | `exec` confinement |

**(env) Not Windows: 4** — `scripts/mockup-kit` ×3 and
`client/chart-args-roundtrip` import `apps/mobile`, whose dependencies the PC's
filtered install omits (`.github/workflows/test.yml:5-8`). Fix is the PC's
install, not code.

**(open) No usable error text: 10** — `desktop-link` 2, `desktop-actions-e2e` 1,
`tools/builtins` 2, `serve-resident` 2 (probably the real-process pair
`:519`, `:537`: signal / unix socket), `workflow-wiring` 1, `packages-cmd` 1
(N2 symlink), `daemon/ws-server` 1 (backpressure). Classified in step 0.

**(fixed by W4): 4** — `k8s/pod-cleanup` 1, `serve-signal-record` 3.

## Implementation

*— claude-sonnet-5-5, 2026-12-01*

**APPROVED** (owner delegated the details; no AGENTS §7 rule is weakened).

### Load-bearing assumption

A (a) row fails because of the test, not the product. For `desktop-cmd`: the
platform is injected (`desktop-cmd.test.ts:42`, read at
`src/desktop-cmd.ts:172`) and candidates come from `resolve`
(`src/desktop-link.ts:97-100`). Every **H** row is proven only by step 0's log
and the green native run. A row whose log shows a product cause moves to (b):
record it, do not edit the test.

### Preconditions

- `posixOnly("bin"|"mode"|"os")` is the only allowed win32 skip, used inline or
  as a called alias (`scripts/test/support/posix-only.ts:31-42`); per-file counts
  and hand-written win32 gates are pinned
  (`scripts/test/posix-only.test.ts:162-238`, `:263-272`).
- No marker hides a failure caused by **source** code
  (`posix-only.ts:9-12`).
- win32 kill-unit behaviour has its own tests: `packages/exec/test/win-job.test.ts`,
  `process-tree.test.ts` (`windows-shell.md:412-426`).

### Design

#### Orchestrator decisions

- **O1** Portable beats skip. A skip only when the test's subject or fixture is
  POSIX/macOS itself.
- **O2** `desktop-cmd`: **no win32 gate**, against the TODO's hint: the logic is
  pure and injected, so a skip would hide 11 runnable tests. If step 0 shows
  another cause, gate only those tests with `posixOnly("os")` and record why.
- **O3** `process-group`: the two `/bin/sh` tests → `posixOnly("bin")`; each
  other failing test that pins pgid == ref → `posixOnly("os")`. A failing test
  whose log shows something else (in particular Worker forwarding, `:151`) is not
  skipped: make it portable, or move it to (b).
- **O4** `workspace-io` `:197`, `:232`: replace `test.if(asUser)` with
  `posixOnly("mode")` and start the body with `if (!asUser) { return; }`.
- **O5** (b) tests stay red: no skip, no workaround (no injected POSIX cwd in
  `main.test`).
- **O6** The 4 env fails: full `bun install --frozen-lockfile` on the PC if disk
  allows (13.8 GiB free on 29/11); otherwise report them as env. No code.
- **O7** Open rows: apply the same rule (test cause → fix here under O1; product
  cause → (b); unclear after one log read → list as unclassified, leave red).

#### Order

0. Native run on current main (c1fd25d5 or later) **before any edit**: bundle,
   clone on the PC with `core.autocrlf=false`, install (O6),
   `.tentacle/tmp/windows-signals/run-suite.ps1 -Repo … -Out …`. Copy
   `SUMMARY.txt` and the `.err` of every failing file to
   `.tentacle/tmp/windows-test-triage/before/`. Correct the tables from it.
   **If the PC cannot be reached, STOP and report**; do not edit from H rows.
1. Update the pins in `posix-only.test.ts`; run it on macOS → red.
2. Add the markers → green.
3. Portable edits, one file at a time, running that file on macOS.
4. macOS `bun run check`; native run of the branch; report before/after
   (total and per file) in Execution.

### Files

- `packages/cli/test/`: `desktop-cmd`, `desktop-link`, `serve-hooks-trust`,
  `relay`, `worker-exit-net`, `engine-select`, `workspace-io`,
  `pod-binary-build`, `connect-keys`, `update` (`.test.ts`)
- `packages/exec/test/process-group.test.ts`
- `packages/tools/test/heic-convert.test.ts`
- `packages/agent/test/`: `explore-search.test.ts`, `resume.test.ts`
- `packages/daemon/test/`: `session-reaper.test.ts`, `integration.test.ts`
- `packages/tui/test/app-panels-structure.test.tsx`
- `scripts/test/posix-only.test.ts` — expected pin deltas (call sites, not test
  cases): `bin` + process-group 2, worker-exit-net 1 (loop), session-reaper 1,
  integration 1; `os` + heic 2, update +1, process-group = what O3 yields;
  `mode` workspace-io 1 → 3.
- open-row files only as O7 allows. Nothing under any `src/`.

### Failure modes

- PC unreachable, disk full, or install fails → STOP at step 0 with the output.
- A file stays red after its fix (second blocker) → read the new error once;
  test cause: fix; product cause: (b). Two strikes → leave red and list it.
- A marker with unpinned or uncountable form → `posix-only.test.ts` red on macOS.
- macOS skip count changes → a bug in the edit: every marker is `skipIf(false)`
  on POSIX; the baseline stays the 5 opt-in skips.
- A loosened assertion becomes vacuous → mutation check below.
- A flaky native fail (counts move on untouched files) → re-run that file alone,
  report it as flaky.

### Tests

- **Red:** step 0's per-file native fails; the pin test red in step 1.
- **Green:** native: every (a) file at 0 fail except its listed (b) rows
  (`workspace-io` 7, `update` 1). Expected total ≈ 112 − 42 = **≈ 70**, ≈ 66 with
  a full install, minus open rows fixed. macOS `bun run check` green, lint 0/0.
- **Non-vacuity** (macOS, then revert): `resume` — change a history field other
  than `durationMs` → red; `app-panels` — expect `12[.,]8k` → red;
  `serve-hooks-trust` — don't trust the folder in T13d → red; `explore-search` —
  wrong needle → red. Natively: T13c must still pass with the marker now
  writable.

## Execution

*— claude-sonnet-5-5, 2026-12-01*

**STOPPED at step 0: no native run. No test, pin or source file was edited.**

- **Load-bearing check (static only): holds.** `desktop-cmd.test.ts:9` pins
  `HELPER` as a POSIX literal, `:41` matches it exactly, `:42` injects
  `platform: "darwin"`; `src/desktop-cmd.ts:172` reads the injected value;
  `src/desktop-link.ts:97-100` builds the candidates with `resolve`. That this
  is the cause of the 11 native fails is still **H**.
- **Step 0:** `ssh -i ~/.ssh/win-pc-key -o BatchMode=yes giuli@192.168.1.2 …`
  (read-only: hostname, versions, free disk) returned
  `This command requires approval`; this session cannot grant it. The PC itself
  was therefore not probed. Per *Order* 0 and *Failure modes*: STOP, no edits,
  V rows included.
- Not run: steps 1–4, mutations, any `bun test`. No changelog fragment
  (header: `none`).

**To resume** (one of):

1. Start the executor with `ssh` / `scp` to `giuli@192.168.1.2` allowed.
2. Someone with access does step 0: `git bundle` of this branch (it differs
   from main c1fd25d5 only by this doc), clone on the PC with
   `core.autocrlf=false`, `bun install --frozen-lockfile` (O6), run
   `.tentacle/tmp/windows-signals/run-suite.ps1 -Repo <clone> -Out <out>`, and
   copy `SUMMARY.txt` + every failing file's `.err` to
   `.tentacle/tmp/windows-test-triage/before/`. The final native run (step 4)
   needs the same access.

## Review

*(reviewer)*
