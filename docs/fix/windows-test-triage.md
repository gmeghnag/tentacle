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

### Classification (117 = 38 a + 61 b + 4 env + 10 open + 4 fixed by W4)

*Corrected in fix round 1 (claude-sonnet-5-5, 2026-12-01) from the old log
(d251b1c8); step 0 still has to confirm it.*

**(a) The test assumes POSIX or this machine — fix here: 38**

| File | n | Cause (evidence) | Action | |
|---|--:|---|---|---|
| `cli/desktop-cmd` | 11 | the test injects `platform: "darwin"` (`:42`) but pins `HELPER="/opt/bin/tentacle-desktop"` (`:9`, `:41`, `:74-75`); the source builds candidates with `resolve` (`src/desktop-link.ts:97-100`) → drive + `\`, so the helper is "missing". The 11 tests that need those paths = the 11 fails | `resolve(...)` the literals; **no skip** | H |
| `cli/desktop-link` | 1 | same literals, `:74-75` | same | H |
| `exec/process-group` | 7 | `/bin/sh` spawns (`:77-78`, `:126`); the rest pin "ref == pgid" (`:50-57`), false on win32 by design (`src/process-group.ts:47-51`, `:129-134`; `windows-signals.md:299-305`); `.pathname` at `:61` | see O3 | H |
| `cli/serve-hooks-trust` | 3 | hook is `touch ${marker}` unquoted (`:254`, `:336`, `:378`); Git Bash eats the `\`. T13c (`:293`, `:317`) passes vacuously on win32 for the same reason | single-quote a `/`-separated marker at every site, `:293` too | H |
| `cli/relay` | 1 | same unquoted `touch ${marker}` (`:2131`, `:2149`) | same | H |
| `cli/worker-exit-net` | 3 | `.pathname` as a script path (`:49`, `:68`); `pgrep`/`pkill` (`:16`, `:38`) | `fileURLToPath` both; `posixOnly("bin")` on the looped pair; test 1 stays | H |
| `cli/engine-select` | 3 | fake `readFile` keyed `"/home/u/.kube/config"` (`:107`, `:136`, `:142`); source uses host `join` (`src/engine-select.ts:544`) | build the key with `join` | V |
| `tools/heic-convert` | 1 | macOS `sips`/`sandbox-exec`; `:114` asserts raw `/` paths (`:129-134`) | `posixOnly("os")` on `:114` only (`:201` is (b)) | V |
| `cli/pod-binary-build` | 2 | host-target compile writes `tentacle.exe`; test opens `tentacle` (`:339`, `:352`) | outfile `join(dir, "tentacle.exe")` on every OS | V |
| `cli/connect-keys` | 1 | spawns `/bin/cat`, `/usr/bin/false` (`:164-168`) | `process.execPath -e` children | V |
| `agent/explore-search` | 1 | the test's own env spawns `/bin/sh` (`:60`) | `shellArgv(requirePosixShell(), command)` (`exec/src/shell.ts:192`, `:220`) | H |
| `agent/resume` | 1 | history differs only in `durationMs` 1 vs 0 | normalise `durationMs` before comparing | V |
| `daemon/session-reaper` | 1 | `pgrep`/`pkill` (`:248`, `:268`) | `posixOnly("bin")` | V |
| `daemon/integration` | 1 | `pgrep`/`pkill` (`:652`, `:712`) | `posixOnly("bin")` | V |
| `tui/app-panels-structure` | 1 | host locale (`tui/src/chart-lines.ts:1060-1062`); it-IT prints `min 11,8k…` against `min €11.8k` (`:286-287`) | locale-tolerant regex for both lines (separator and € position) | V |

**(b) Real product gap on Windows — stays RED, proposed as follow-ups: 61**

| Proposal (owner approves any TODO item) | n | Files | Product site |
|---|--:|---|---|
| W8 workspace-mount gate is POSIX-only (a security gate; load-bearing) | 34 | `cli/main` 24, `cli/workspace-io` 9 (`:47`, `:105`, `:144`, `:173`, `:183`, `:197`, `:221`, `:232`, `:284`; `:197` prints the "links outside" refusal, `:232`'s link to it is **inferred**), `cli/hop-prompt-facts` 1 | `cli/src/workspace-mount.ts:297-298`, `:598-600`, `:672`; `cli/src/engine-select.ts:420` |
| W7 no `ps` for process identity; rename over a contended file | 9 | `cli/run-state` 3, `cli/engine-keep` 1 (waits on `laptopProc`, `:92`; `sleep` already replaced), `cli/discovery` 1, `config/skills-builtin` 1, `daemon/serve-log-store` 1 (**inferred**), `scripts/windows-probe` 2 (`rename-over-open` FAIL) | `cli/src/run-state.ts:391`, `daemon/src/device-store.ts:545` |
| W6 private tmp root rejected on a POSIX mode check (spills lost) | 3 | `agent/tool-output` 1, `tool-output-round2` 1, `cli/tool-output-wiring` 1 | `agent/src/tool-output.ts:107` |
| WS close 1006 on Bun/win32: bad token / TLS read as transient | 3 | `client/tls-trust` 2, `client/ws-factory` 1 | `client/src/ws-channel.ts:242`, `:254` |
| W5 unix control/hub sockets | 3 | `cli/control-socket` 2, `cli/browser-host` 1 | `cli/src/control-socket.ts:153`, `:232` |
| W12 browser wrapper/manifest | 2 | `cli/browser-install` 2 | `cli/src/browser-install.ts:181` |
| W8 docker dial error texts | 2 | `docker/byte-duplex` 2 | dialer error mapping |
| W11 no win32 release asset | 1 | `cli/update` (`:149`) | `cli/src/update-plan.ts` |
| W10 pasted Windows path loses `\` | 1 | `tui/attach-connect.e2e` | `tui/src/attach-candidates.ts` |
| W3 leftover: case variant of a writable dir refused (fails closed) | 1 | `exec/confinement` (`:172-185`) | `exec` confinement |
| sudo chown walk mis-splits a `\\?\` path (not reachable by users: `defaultSudoOwner`, `update.ts:81-90`, needs `getuid`) | 1 | `cli/update` (`:307`) | `cli/src/update.ts:311` |
| `O_NOFOLLOW` is absent on win32: a symlinked sips output is believed (HEIC itself is darwin-only, `:237`). Same flag at `exec/src/host-execution.ts:272-276`, `cli/src/engine-select.ts:498`: win32 reach **unverified**, needs its own check | 1 | `tools/heic-convert` (`:201`) | `tools/src/heic-convert.ts:180` |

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
- win32 kill units (`WinJobRegistry`, process trees) have their own tests:
  `packages/exec/test/win-job.test.ts`, `process-tree.test.ts`
  (`windows-shell.md:412-426`). They do **not** cover the `process-group`
  registry (O3).

### Design

#### Orchestrator decisions

- **O1** Portable beats skip. A skip only when the test's subject or fixture is
  POSIX/macOS itself.
- **O2** `desktop-cmd`: **no win32 gate**, against the TODO's hint: the logic is
  pure and injected, so a skip would hide 11 runnable tests. If step 0 shows
  another cause, gate only those tests with `posixOnly("os")` and record why.
- **O3** `process-group` (revised, fix round 1). On win32 `trackGroup` returns an
  opaque ref (`WinJobRegistry.track`), so:
  - **portable** (use the returned ref, no marker): `:42-48` and `:116-121`
    (today vacuous on win32: `releaseGroup` refuses a non-ref). No `!`; each
    `untrackGroup(ref)` in a `finally`. `afterEach` untracks pids, which win32
    refuses: a leaked ref is the **H** cause of a 7th fail at `:95` (ref 1 is in
    its `bad` list) and would be `taskkill`ed at exit. `freePgid` must also
    require `process.kill(pid, 0)` → `ESRCH`, or a job could be armed on a live
    unrelated process.
  - `:59`, `:126` (`/bin/sh`) → `posixOnly("bin")`.
  - `:50-57` → `posixOnly("os")`: pid == ref is its only property beyond `:42`.
  - `:86-92` → `posixOnly("os")`: `applyGroupMessage` discards the ref
    (`process-group.ts:305-309`) and win32 never posts the message (D8).
  - `:151` Worker forwarding → `posixOnly("os")`: win32 does not forward by
    design (D8, `trackGroup` returns before `forwarder`). Not a product gap.
    Untested: the win32 Worker path through the registry (neither
    `win-job.test.ts` nor `process-tree.test.ts` names it).
- **O4** withdrawn (fix round 1): `workspace-io` `:197`, `:232` fail on the W8
  mount gate, a source cause. No marker; they stay red under O5.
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
  `relay`, `worker-exit-net`, `engine-select`, `pod-binary-build`,
  `connect-keys` (`.test.ts`)
- `packages/exec/test/process-group.test.ts`
- `packages/tools/test/heic-convert.test.ts`
- `packages/agent/test/`: `explore-search.test.ts`, `resume.test.ts`
- `packages/daemon/test/`: `session-reaper.test.ts`, `integration.test.ts`
- `packages/tui/test/app-panels-structure.test.tsx`
- `scripts/test/posix-only.test.ts` — expected pin deltas (call sites, not test
  cases): `bin` + process-group 2, worker-exit-net 1 (loop), session-reaper 1,
  integration 1; `os` + heic 1, process-group 3; `mode` unchanged.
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
  (`heic-convert` 1). `workspace-io` and `update` are not edited. Expected total
  ≈ 112 − 38 = **≈ 74**, ≈ 70 with a full install, minus open rows fixed. macOS
  `bun run check` green, lint 0/0.
- **Non-vacuity** (macOS, then revert): `resume` — change a history field other
  than `durationMs` → red; `app-panels` — expect `12[.,]8k` → red;
  `serve-hooks-trust` — don't trust the folder in T13d → red; `explore-search` —
  wrong needle → red.
- **Non-vacuity, native** (after the quoting fix, then revert). A passing
  negative marker assertion proves nothing; each must go red **on its
  `existsSync(marker)` line**: T13c — answer `{ trusted: true }`; `relay`
  "nothing publishes" — add `subagents: { selectableModels: ["claude"] }` **and
  move the marker assertion above the two `err` ones** (otherwise
  `not.toContain("models.claude")` fails first and the marker is never read).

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

### Fix round 1

*— claude-sonnet-5-5, 2026-12-01*

**Plan corrected; no test, pin or source change.** Step 0 is still open.

| Review finding | | |
|---|---|---|
| 1 nothing delivered | **PARTIAL** (open) | `ssh` from this session: `This command requires approval`. No edits from hypotheses (*Order* 0) |
| 2 `workspace-io` | FIXED in plan | old `.err`: `:197` receives "links outside the mounted folder", `:232` `hideWarnings` undefined. Both (b), W8 = 34; O4 withdrawn |
| 3 `update` sudo | FIXED in plan | old `.err`: chowned paths start `\\?\`. (b) |
| 4 `heic` `:201` | FIXED in plan | old `.err`: image bytes where a refusal was expected. (b), follow-up proposed |
| 5 O3 registry | FIXED in plan | portable by ref for `:42`, `:116`. **Differs from the review:** `:86-92` cannot use a return value (`applyGroupMessage` discards it) → `os` |
| 6 Worker forwarding | FIXED in plan | `posixOnly("os")`, gap stated |
| 7 T13c vacuity | FIXED in plan | native mutations named; proven on macOS below |

New totals: a = 38, b = 61. All win32 behaviour in O3 is read from source
(**H**): the saved `process-group` log predates W3 (2 fails, not 7).

**Mutations** (macOS, temporary test edits, reverted by hand):

```
T13c, trusted: true
  Expected: false  Received: true   serve-hooks-trust.test.ts:317   (fail)
T13c, trusted: true + unwritable marker (`touch ${marker}/no/dir`)
  1 pass 0 fail        <- the vacuous outcome
relay "nothing publishes", entry published
  Expected to not contain: "models.claude"  relay.test.ts:2154      (fail)
relay, published + marker assertion moved first
  Expected: false  Received: true   relay.test.ts:2153              (fail)
```

**Gate** (after revert): `posix-only` + `serve-hooks-trust` + `relay`: 117 pass,
0 fail. Full gate: the orchestrator's. No lintable file changed.

**Step 0 is running elsewhere.** At 00:46–00:49 a process this session did not
start (`ssh … step0.ps1`) was running main c1fd25d5 on the PC; it writes to
`.tentacle/tmp/windows-test-triage/before/`, which held only `RUN.txt`. Do not
start a second run. **Next:** when `SUMMARY.txt` and the `.err` files are there,
run steps 1–4; the branch's native run (step 4) needs `ssh` access too.

### Fix round 2

*— claude-sonnet-5-5, 2026-12-01*

**Finding 1 (HIGH): PARTIAL.** Steps 1–3 done from the `before/` logs
(c1fd25d5). **Step 4's native run is not done:** `ssh` returned
`This command requires approval`. Every win32 result below is unproven.
18 test files changed; no `src/`, no changelog.

- **Pins red** before any marker: `posix-only` 5 pass, 2 fail (`bin`, `os`).
  Green after: 7 pass.
- **Markers:** `bin` +5 (`process-group` 2, `worker-exit-net` 1,
  `session-reaper` 1, `integration` 1); `os` +4 (`process-group` 3,
  `heic-convert` 1).
- **Portable:** every other (a) row as tabled. `process-group` `:42`, `:116` use
  the ref (O3); `:95` now expects `[]` (Round 2 LOW), replacing the weaker
  integer check.
- **Open rows (O7).** Fixed, test cause (log: Git Bash prints `$0` as
  `/usr/bin/bash`): `tools/builtins` 2, `workflow-wiring` 1. They now compare
  with `$0` of the same shell spawned directly. **Unclassified, left red (7):**
  `desktop-link` 2 and `desktop-actions-e2e` 1 (a call after the fake's crash
  times out at 5 s), `serve-resident` 2 (no lock / no resident on the socket),
  `packages-cmd` 1 (symlink install exits 1), `ws-server` 1 (frozen socket not
  detached in 3 s).
- **Predicted still red (H):** `worker-exit-net` test 1. Its fixture calls
  `pgrep` in every form, and win32 does not forward to the main thread (D8), so
  `main tracked while running: 1` should fail. No marker without a native log.

**Mutations** (macOS, temporary, reverted by hand; one run: 240 pass, 37 fail):

| Mutation | Red |
|---|---|
| `untrackGroup` returns early | `process-group` `:42`, empty-group release (+4) |
| helper candidate path gains `x/` | `desktop-cmd` 11, `desktop-link` order |
| kubeconfig `config` → `cfg` | `engine-select` 3 |
| `spawnRun` ignores stdin | `connect-keys` spawn case |
| `readBinaryVersion` → `undefined` | `pod-binary-build` compiled 2 |
| `HostExecution` spawns `/bin/sh` | `builtins` 2, `workflow-wiring` 1 |
| other history content / `12[.,]8k` / other needle | `resume`, `app-panels`, `explore-search` |
| T13c trusted; T13d not trusted | T13c `existsSync` line; T13d |
| entry published, marker assertion first | `relay` `existsSync` line |

Marker-only files (`session-reaper`, `integration`, `heic-convert`,
`worker-exit-net`) are covered by the red pin run.

**Gate** (after revert): the 18 changed files 372 pass, 0 fail; `biome check`
on them clean. Full gate: the orchestrator's. No e2e (no mobile change).

**Next:** native run of this branch. Expected from 112: −38 (a) −3 (open) = 71,
+1 if the prediction holds; 4 fewer with a full install.

### Gate fix

*— claude-sonnet-5-5, 2026-12-01*

The script gate (serial full `bun test`) after fix round 2: 22970 pass, 2 fail.

- `exec/process-group` (this task's regression): `toEqual([])` assumed an empty
  registry, but a serial run shares it with earlier files (4 pids left
  tracked). It now compares with a snapshot taken before. Red then green with a
  scratch file that leaves one group tracked. Which file leaves the 4 was not
  looked for.
- `daemon/serve-log-store` S11 (**drift:** outside the plan's files;
  pre-existing, `fix/serve-log-store-s11-env-leak`): a SIGKILL between the
  lock's `open(wx)` and its write leaves an empty `.s.lock`, live for 30 s
  (`session-log-store.ts`, `lock`); if no capture landed yet, none ever does.
  Writing that file before the loop gives the gate's exact message (`loads 0; `,
  ~20 s). The test now ages a leftover lock after each kill; green with the
  injected file. That the gate's run hit this window is inferred from the
  matching message, not observed. No env leak is needed to explain it. No
  production change.

## Review

### Round 1 — **REQUEST-CHANGES**

*— claude-sonnet-5-5, 2026-12-01* (the brief asked for an `claude-opus-5-5`
signature; this session runs Sonnet 5.5, the same model that signed plan and
Execution: fresh context only, shared blind spots possible)

"Old log" = `.tentacle/tmp/windows-recount/new/<file>.err` (main d251b1c8);
`git log d251b1c8..main` is empty for `workspace-mount`, `update`,
`heic-convert` sources.

1. **HIGH — nothing delivered.** The diff is this doc only: no test, pin, native
   run or before/after count. Stopping at step 0 was correct.
2. **HIGH — `workspace-io` `:197`, `:232` are not (a).** Old log: `:197` gets
   `.tentacle/hide links outside the mounted folder`; `:232` gets
   `hideWarnings` undefined. Cause: `workspace-mount.ts:297-298` →
   `isInside` `:598-599` (`${parent}/`). O4's `posixOnly("mode")` would hide the
   W8 red of a security gate, against `posix-only.ts:9-12` and O5. Both are (b);
   `:232`'s link to the same refusal is inferred (`:197`'s is printed).
3. **MEDIUM — `update` sudo case is not (a).** Old log: chowned paths are
   `\\?\C:\…\config` and `…\config\C:\…\config\bin`: `update.ts:311`
   `relative(…).split("/")` on the `\\?\` path `mkdir` returned. Marked "V";
   the saved error shows a source cause. Unreachable for users
   (`defaultSudoOwner` `:81-90` needs `getuid`), but a marker hides it: (b), or
   record why not.
4. **MEDIUM — `heic-convert` `:201` is a source cause.** Old log: bytes returned
   where "no output" was expected, so the symlinked output was believed;
   `heic-convert.ts:180` relies on `O_NOFOLLOW`, absent on win32. HEIC is
   darwin-only (`:237`), but the same flag guards `host-execution.ts:272-276`
   and `engine-select.ts:498` (reach there **unverified**): propose a follow-up,
   do not skip silently.
   With 2–4: a = 38, b = 61 (W8 = 34), before any new log.
5. **MEDIUM — O3 skips tentacle's own registry as `os`.** `win-job.ts:208-212`
   always returns a ref, so `process-group.test.ts` `:42-57`, `:86-92` can
   assert on `trackGroup`'s return (O1). `win-job.test.ts` /
   `process-tree.test.ts` never import `process-group`'s registry by name, so the
   cited precondition does not cover it. `:116-121` already passes vacuously on
   win32 (`releaseGroup` `:249` refuses a non-ref).
6. **MEDIUM — O3 misroutes Worker forwarding (`:151`).** Win32 does not forward
   by design (D8: `process-group.ts:37-40`; `trackGroup` `:187-202` returns
   before `forwarder`). "Portable or (b)" files a non-gap; state the win32
   expectation or mark it.
7. **MEDIUM — non-vacuity for T13c proves nothing.** "T13c must still pass" is
   also the vacuous outcome (`serve-hooks-trust.test.ts:317`; same shape
   `relay.test.ts:2149`). Require a native mutation: trust the folder / publish
   the entry → red.

**Gate:** `bun run lint` clean (2970 files); `bun run typecheck` clean;
`posix-only.test.ts` 7 pass / 0 fail. Full `bun run test` not run (no code
changed). No e2e (no mobile change). No native run.

**Mutation:** no new tests. Premise probe on `desktop-cmd`: `exists` never
matching → 5 pass / 10 fail on macOS; plus the path-text test (`:74-75`) = 11,
consistent with the plan. Reverted; tree clean before this section.

| Premise | |
|---|---|
| Symptom (117 fails on main) | `summary-w3.txt` TRUE; not re-run natively |
| 42+57+4+10+4 = 117 | TRUE (sum) |
| `desktop-cmd` / `desktop-link` literals, `resolve` | TRUE (static) |
| `engine-select`, `connect-keys`, `pod-binary-build`, `explore-search`, hook `touch`, `.pathname`, locale lines | TRUE (lines match) |
| `workspace-io` `:197`/`:232` = chmod | **FALSE** (2) |
| `update` `:307` = test assumption | **FALSE** (3) |
| `heic` `:201` = OS-only | **FALSE** (4) |
| win32 kill units covered elsewhere | PARTLY (5) |
| (b) sites `workspace-mount`, `tool-output.ts:107`, `engine-select.ts:420` | TRUE |

**Attacks:** markers hiding source causes (2–4 found); vacuous passes (5, 7);
count arithmetic (holds); pin deltas against `PINS` (consistent with the plan as
written, must change with 2–4); scope (only this task).

**Executor:** honest stop, no edits from hypotheses. Commit says
`exec (deepseek)`, the section is signed Sonnet: fix the attribution.
`before/RUN.txt` (00:35, main c1fd25d5) exists with no logs: step 0 may have
been started elsewhere; check before re-running.

### Round 2 — **REQUEST-CHANGES**

*— claude-sonnet-5-5, 2026-12-01* (same model as plan and fix round)

**Plan findings 2–7: closed.** Finding 1 stays **open (HIGH)**: 9b1ae04c edits
this doc only; no test or pin change, no branch native run.

Step 0 has since landed in `.tentacle/tmp/windows-test-triage/before/`
(`SUMMARY.txt`, main c1fd25d5): `files=1197 pass=16477 fail=112 skip=97
timeouts=0`.

| # | Native log (c1fd25d5) | macOS mutation (reverted) |
|---|---|---|
| 2 | 9 fails; `:197` prints "links outside", `:232` undefined | `isInside` with `\`: `:232` red. `:197` stays green here (never shows the refusal on macOS); the native log is its proof |
| 3 | `\\?\` paths in the chown list | — |
| 4 | `:201` fails | `O_NOFOLLOW` removed → `:201` red |
| 5, 6 | 7 fails = `:42 :50 :59 :86 :95 :126 :151`; `:95` receives refs `[1,2,3]`, as O3 predicts | — (win32 branch; the rewrite is unexecuted) |
| 7 | — | T13c trusted → red `:317`; entry published, assertion moved first → red `:2153` |

For Execution (no plan block):

- 112 = 38 a + **60** b + 4 env + 10 open: `skills-builtin` (W7) did not fail in
  this run (treat as flaky). Expected after the edits ≈ 74 still holds.
- **LOW:** after O3, `:95` cannot catch a registered bad pgid on win32 (it
  compares pgids with opaque refs); `expect(tracked).toEqual([])` would.
- **Nit:** `:197` will still need a `mode` marker once W8 is fixed (`chmod`).

**Gate:** `bun run typecheck` and `bun run lint` clean; `posix-only`,
`serve-hooks-trust`, `relay`, `workspace-io`, `heic-convert`: 147 pass, 0 fail.
Full suite and e2e not run (doc-only diff). Mutations reverted.

**Next:** Execution steps 1–4 from the `before/` logs; step 4 needs `ssh`.

### Round 3 — **REQUEST-CHANGES**

*— claude-sonnet-5-5, 2026-12-01* (same model as the executor)

Reviewed `main...HEAD` (b00967e5, 2ffc5ba0): tests, pins and this doc; no
`src/`.

1. **HIGH — no native run of the branch** (step 4, *Tests* "Green", the TODO's
   before/after count). `before/` is the red (112 fails); no `after/` exists, so
   no win32 fix is shown green: quoting, `shellArgv` with a PATH-only env, the
   `.exe` outfile, the Bun echo child, the ref-based registry tests.
2. **MEDIUM — `worker-exit-net` test 1 cannot pass on win32**, yet counts in
   a = 38. The fixture calls `pgrep` for every form
   (`fixtures/worker-exit-net.ts:100`, `:103-120`), and win32 does not forward
   to the main thread (D8), which the test asserts. Same cause as `:151` of
   `process-group`: mark it `posixOnly("os")` with its pin, or record it as red
   in the plan. Confirm on the same native run.

**Round 2 items:** `:95` now compares with a snapshot (closed; mutation below).
`:197` note stands (nit).

**Mutations** (temporary, reverted; tree clean before this section):

| Mutation | Red |
|---|---|
| empty `.s.lock` before the S11 loop | green with the aging; aging disabled → `loads 0; ` |
| bad pgid registers another unit | `process-group.test.ts:133` only |
| `untrackGroup` returns early | `:42`, `:116` (+3) |
| helper candidate gains `x/` | `desktop-cmd` 11, `desktop-link` 1 |
| kubeconfig `config` → `cfg` | `engine-select` 3 |
| `HostExecution` spawns `/bin/sh` | `builtins` 2, `workflow-wiring` 1 |

S11 does not mask the dead-holder takeover: a readable lock is judged by its
pid and body stamp, not mtime (`session-log-store.ts:1229-1233`).
`app-panels` regex matches the native it-IT output (`11,8k €`, `22k €`).

**Gate:** `typecheck`, `lint` clean; 19 touched files 394 pass, 0 fail. Full
`bun run test`: 22968 pass, 15 skip, **4 fail**, all `docker` `ssh-dialer`
(untouched; alone 24 pass, 0 fail; load average 8: flaky under load, inferred).
No e2e (no mobile change).

**Next:** native run into `.tentacle/tmp/windows-test-triage/after/` (needs
`ssh`), fix finding 2, report before/after per file.

### Orchestrator: native runs on the Windows PC (2026-12-01)

*— claude-opus-5-5, 2026-12-01* (orchestrator; method `.tentacle/tmp/windows-recount/run-suite.ps1`, one `bun test <file>` per file, 120 s each)

- **before** (main c1fd25d5, after W4): `files=1197 pass=16477 fail=112 skip=97` — logs in `.tentacle/tmp/windows-test-triage/before/`.
- **after** (this branch 82a19239): `files=1197 pass=16503 fail=76 skip=107` — logs (SUMMARY.txt + each failing file's .out/.err) in `.tentacle/tmp/windows-test-triage/after/`.
- Still failing on the branch: cli/test/main.test.ts 24 · cli/test/workspace-io.test.ts 9 · cli/test/run-state.test.ts 3 · docker/test/byte-duplex.test.ts 2 · cli/test/serve-resident.test.ts 2 · client/test/tls-trust.test.ts 2 · scripts/test/windows-probe.test.ts 2 · cli/test/desktop-link.test.ts 2 · cli/test/browser-install.test.ts 2 · cli/test/update.test.ts 2 · cli/test/control-socket.test.ts 2 · daemon/test/serve-log-store.test.ts 1 · exec/test/confinement.test.ts 1 · core/test/project-paths.test.ts 1 · config/test/skills-builtin.test.ts 1 · daemon/test/ws-server.test.ts 1 · scripts/test/mockup-kit-components.test.ts 1 · scripts/test/mockup-kit-png.test.ts 1 · scripts/test/mockup-kit.test.ts 1 · agent/test/explore-search.test.ts 1 · tools/test/heic-convert.test.ts 1 · tui/test/attach-connect.e2e.test.tsx 1 · client/test/ws-factory.test.ts 1 · cli/test/hop-prompt-facts.test.ts 1 · cli/test/desktop-actions-e2e.test.ts 1 · cli/test/packages-cmd.test.ts 1 · cli/test/diagram-wiring.test.ts 1 · cli/test/discovery.test.ts 1 · cli/test/engine-keep.test.ts 1 · agent/test/tool-output.test.ts 1 · client/test/chart-args-roundtrip.test.ts 1 · agent/test/tool-output-round2.test.ts 1 · cli/test/tool-output-wiring.test.ts 1 · cli/test/browser-host.test.ts 1 · cli/test/worker-exit-net.test.ts 1 · 
- The executor now HAS ssh/scp to the PC (EXTRA_TOOLS) for the next native re-run: `ssh -i ~/.ssh/win-pc-key giuli@192.168.1.2`, then `powershell -NoProfile -ExecutionPolicy Bypass -File C:\Users\giuli\step-after.ps1` after copying a fresh `git bundle create main.bundle fix/windows-test-triage` + `.tentacle/tmp/windows-recount/step-after.ps1` to `C:/Users/giuli/` (~23 min; results in `C:\Users\giuli\suite-out-triage\SUMMARY.txt`, UTF-16).

### Fix round 3

*— claude-sonnet-5-5, 2026-12-01*

Source: orchestrator's native `after/` run (82a19239: 76 fails). Tests and one pin
only; no `src/`, no changelog (`none`).

- **Review R3 finding 2 — DONE.** `worker-exit-net` test 1 →
  `posixOnly("os")` (`worker-exit-net.test.ts:51`); pin `os` + worker-exit-net 1
  (`posix-only.test.ts`). The `after/` log confirms it: `main tracked… Expected: 0
  Received: 1`. `bin` pin unchanged (looped pair).
- **`explore-search` (the one (a) row still red in `after/`) — DONE.** Cause
  (measured on the PC, `dbg.ts`): with `env: { PATH }` only, Git Bash resolves
  `find` to `C:\WINDOWS\system32\find.exe` (`FIND: formato del parametro non
  corretto`, no `rg`/`grep`), so `search` printed nothing. The test env now uses
  `shellEnv(shell, { PATH })` (`exec/src/shell.ts:245`), as `HostExecution` does
  (`explore-search.test.ts:62-67`). Test cause, as the plan's `H` row said.
- **Native check** (files copied onto the PC clone `tentacle-w2`, 82a19239 +
  these three files): `explore-search` + `worker-exit-net` + `posix-only`:
  14 pass, 3 skip (worker-exit-net, as marked), 0 fail. macOS: `posix-only` +
  `worker-exit-net` 10 pass; `explore-search` 7 pass; `biome check` clean on the 3
  files.
- **Not done:** a full native re-run of the branch (≈ 23 min; the orchestrator's
  step-4 script). Expected from 76: −2 (`explore-search`, `worker-exit-net`) = 74.
  Red-before for the marker is the `after/` log, not a macOS run; no new mutation
  (marker-only edit, covered by the pin test, which fails if the marker or pin is
  removed).
- Still red, unchanged: the (b) rows, env ×4, and the unclassified open rows
  (`desktop-link` 2, `desktop-actions-e2e` 1, `serve-resident` 2, `packages-cmd`
  1, `ws-server` 1). New in `after/` and not in the plan: `diagram-wiring` 1,
  `core/project-paths` 1 (not looked at).

### Round 4 — **PASS**

*— claude-opus-5-5, 2026-12-01* (reviewed `main...HEAD`, focus 778e27a4; tests/pins only, no `src/`)

No HIGH/MEDIUM findings. R3 finding 2 closed: `worker-exit-net` test 1 is `posixOnly("os")` with its pin (`posix-only.test.ts`); the justification (D8 no win32 forward, fixture `pgrep`) matches the doc. `explore-search` now uses `shellEnv(shell, {PATH})` like `HostExecution`; the assertions are unchanged, so not loosened.

Gate: 19 touched files 394 pass, 0 fail; `bun run lint` clean; `bun run typecheck` clean. No mobile change, e2e not run. Not verified by me: a full native re-run of the branch (expected 74 fails per Fix round 3).

Attacks: marker-only edit covered by the pin test (red if marker/pin removed); `shellEnv` is the production env path (no weaker test env); no `src/` touched, so no §7 invariant. Same model family as the executor's plan author: shared blind spots possible.
