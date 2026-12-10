# fix/process-tests-parallel-flake — child-process tests stall because every child boots under a 2.4 M-entry `$TMPDIR`

> **Status:** done (Review PASS)
> **Branch:** `fix/process-tests-parallel-flake`
> **Type:** fix · **Size:** S · **Blast:** cross-module (the test preload runs before EVERY test file) · **Suited:** strong model executes; standard Review + the concurrency proof below
> **Changelog:** none (test harness only — no product behaviour change)

## Context

*— claude-opus-5-5, 2026-12-10*

Owner 2026-12-10 ~00:50, top priority: tests that drive REAL child processes fail under
`bun test --parallel` load and pass alone; on 09/12 they reverted several good merges and
are now papered over by the orchestrator's `gate-flake-retry.zsh`, which must become
unnecessary. Files: `packages/docker/test/ssh-dialer.test.ts`,
`packages/cli/test/serve-start.test.ts` (RA4 (g)), `packages/tui/test/terminal-exit-net.test.ts`
(SIGHUP → 129), `packages/cli/test/signal-owner.test.ts` (SIGTERM).

**Root cause (measured, not inferred).** On this Mac the per-user `$TMPDIR`
(`os.tmpdir()`, under `/var/folders/…/T`) holds **2 471 404 entries**; one `readdir` of it
takes **19 s**. Bun reads the entries of EVERY ancestor directory of a script it runs, and
of its cwd, while booting (module-resolution dir info). So any `bun <script>` whose script
or cwd is under `$TMPDIR` spends 40–77 s before running its first line. All four files put
their child's script (or cwd) in `mkdtempSync(join(tmpdir(), …))`:
`ssh-dialer.test.ts:47`, `serve-start.test.ts:41` (the `bun -e` stand-in's cwd),
`terminal-exit-net.test.ts:47,94,158`, `signal-owner.test.ts:57`. Alone, the page cache
sometimes hides it (the ssh-dialer file still takes **65 s** alone for 24 tests); with
6 processes reading the same 2.4 M-entry directory, every child misses its deadline
(20 s pid polls, a 15 s `ensureDaemon` budget, 30 s `runExec`, the 60 s test timeout). It
is not CPU starvation and not an EPIPE: the children are alive, in state `U`/`R`, growing
from 44 MB to 180 MB RSS, and have not yet run line 1.

**Who fills `$TMPDIR`: the suite itself.** By prefix: `tentacle*` 1 504 832 (sample of
4 000: 89 % `tentacle-test-home-*`), `relay*` 177 310, `kept*` 146 665, `attach*` 112 171,
`device*` 106 645, … The test guard creates `tentacle-test-home-*` with
`mkdtempSync(join(tmpdir(), "tentacle-test-home-"))` (`scripts/test-env-guard.ts:61`) and
nothing ever removes it; under `--parallel` the preload runs once PER FILE (probe below), so
every gate run leaks one dir per test file, plus whatever each test's own `mkdtemp` leaks.
The gate gets slower every day until children miss their deadlines — "flaky under load".

**The orchestrator's `applyHandlers` stderr** («ssh to remote.example failed … last stderr:
45 | return applyHandlers…») is consistent with a consequence, not the cause: a bridge child
that boots 60 s late, after its test timed out and `afterAll` removed `engine.sock`, gets
`net.connect`'s ENOENT as an `'error'` event with no listener, which Bun throws from
`node:events`. Not separately reproduced; it disappears with the boot delay.

**Side finding — leaked grandchildren.** `ps` shows six `bun …/tdk-ssh-*/gc-*.ts` processes
alive since 27/11 and 01/12 (1:40–2:34 CPU each): the process-group test's grandchild
(`ssh-dialer.test.ts:357`, `setInterval` forever) survives when the test fails before its
`close()` (the slow boot again). It needs a self-destruct, like the serve-start stand-in
already has (`serve-start.test.ts:444`).

**Repro** (2026-12-10, this worktree = `main` 3f40b6ad, Bun 1.4.5; scripts in
`.tentacle/tmp/process-tests-parallel-flake/`):

```ts
// conc.ts — N concurrent `bun test <file>`, one log each
const [nArg, file, tag = "run"] = process.argv.slice(2);
const root = "<this worktree>";
const runs = Array.from({ length: Number(nArg) }, async (_, i) => {
  const p = Bun.spawn(["bun", "test", file], { cwd: root, stdout: "pipe", stderr: "pipe" });
  const [o, e, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  const log = o + e;
  await Bun.write(`${import.meta.dir}/out/${tag}${i + 1}.log`, log);
  return `== ${tag}${i + 1} exit ${code}: ${(log.match(/^\s*\d+ (pass|fail)$/gm) ?? []).map((s) => s.trim()).join(" ")}\n${(log.match(/^\(fail\).*$/gm) ?? []).join("\n")}`;
});
for (const r of await Promise.all(runs)) console.log(r);
```

```
$ bun conc.ts 6 packages/docker/test/ssh-dialer.test.ts a      # twice (a, b): identical
== a1 exit 1: 17 pass 7 fail
(fail) … ping + container verbs + an exec hijack round-trip … [60005.76ms]   timed out
(fail) … close() kills a child the ssh spawned …              [20029.11ms]   childPid: Received 0
(fail) … exit 0 after the engine answered → onEnd without an error [60020.83ms]  got: Received 0
(fail) … runExec through a bridge that exits 0 …               [30012.22ms]   exec timed out after 30000ms
(fail) … writes to a dead child: … the channel errors once     [20014.19ms]   ends: Received 0
(fail) … an 8 MiB write to a slow reader is buffered, then drains … [20604.99ms]  drains: Received 0
(fail) … after end() the engine's echo … still arrive …        [60000.45ms]   timed out
== a2..a6: 16–17 pass, 7–8 fail, same tests            wall 434 s
$ bun test packages/docker/test/ssh-dialer.test.ts     # alone
 24 pass  0 fail  Ran 24 tests across 1 file. [65.10s]
```

```
# while the runs hang (ps aux): six fake ssh children, 0.3 s → 2.0 s CPU, 44 → 180 MB, state U/R
84804 30.5 0.4 … 182336 ?? UNs 12:42AM 0:02.08 bun /var/folders/…/T/tdk-ssh-v3DQjc/ssh-y3c6azr42b.ts -T -o BatchMode=yes …

# tmpcount.ts: readdirSync(tmpdir())
/var/folders/…/T entries 2471404 readdir 19170ms
# startup.ts / probe2.ts / probe3.ts: Bun.spawnSync([bun, <script>]) wall time
$TMPDIR child ts 50718ms      $TMPDIR child js 77456ms      small dir ts 84ms   small dir js 126ms
deep script under $TMPDIR (T/pf-probe-x/a/b/s.js)  57231ms   ← every ancestor is read
bun -e, cwd under $TMPDIR 40379ms                  bun -e, cwd small 37ms   ← the serve-start shape
/tmp entries 191 0ms       script under /tmp/<root>/tmp/<dir> 24ms      socket path len 46
tmpdir() before /var/folders/…/T   after process.env.TMPDIR = "/private/tmp/x"   /private/tmp/x
```

```
# par/setup.ts: a tiny bun-test project, preload logs + afterAll + exit, 8 files
$ bun test --parallel=3     → workers pid 2572/2573/2574; "preload" logged ONCE PER FILE, each
                              with the ORIGINAL TMPDIR (env is fresh per file); "afterAll" after
                              EACH file; "exit" never logged.
$ bun test (serial)         → one "preload", one "afterAll" at the end; "exit" never logged.
```

## Implementation

*— claude-opus-5-5, 2026-12-10*

### Load-bearing assumption

**A Bun child boots in milliseconds once neither its script's ancestors nor its cwd's
ancestors include the polluted system `$TMPDIR`, and every one of the four tests derives
those paths from `os.tmpdir()`, which follows `process.env.TMPDIR` at call time.** Proven
above: `/tmp/<root>/tmp/<dir>/s.ts` boots in 24 ms vs 50–77 s under `T`; `tmpdir()` returned
the runtime-changed value (probe2); the four tests' paths: `ssh-dialer.test.ts:47`,
`serve-start.test.ts:41`, `terminal-exit-net.test.ts:47,94,158`, `signal-owner.test.ts:57`.

### Preconditions

- The preload runs before every test file: `bunfig.toml` `[test] preload =
  ["./scripts/test-preload.ts"]`, which calls `applyTestEnvGuard(process.env)`
  (`scripts/test-preload.ts:4`).
- Under `--parallel` the preload runs once per file with a fresh `process.env`; a
  preload-level `afterAll` fires after each file (serial: once, at the end); `exit`
  handlers never fire (probe `par/setup.ts`, above). So cleanup hangs off `afterAll`, never
  `process.on("exit")`.
- The guard's scratch dir today: `mkdtempSync(join(tmpdir(), "tentacle-test-home-"))`
  (`scripts/test-env-guard.ts:61`), used as `HOME`/`USERPROFILE`/`DOCKER_CONFIG`/`XDG_*`
  (`:92-105`); never removed (no `rmSync` in either script).
- The children inherit `TMPDIR`: the ssh dialer passes `scrubSensitiveEnv(base)` plus
  overrides (`packages/docker/src/ssh-dialer.ts:113-123`), and the other three spawn with
  the test process's env.
- Existing guard tests pin `HOME === scratch` (`packages/cli/test/test-env-guard.test.ts:33-34`)
  and `HOME` containing `tentacle-test-home-` (`:103`): the design keeps both.
- macOS caps a unix socket path at 104 bytes (`ssh-dialer.test.ts:46`): the new base is
  shorter (46 bytes measured for the ssh-dialer socket).

### Design

One change in the guard, so every test (these four and any future one) gets a small,
private, self-cleaning temp dir:

1. **A per-file scratch root outside the system temp dir.** `scripts/test-env-guard.ts`
   exports `testScratchBase(platform)`: `"/tmp"` on POSIX (191 entries here; on Linux it IS
   the default), `os.tmpdir()` on win32 (no evidence of the problem there; keep it). The
   preload creates `scratch = mkdtempSync(join(testScratchBase(process.platform),
   "tentacle-test-home-"))` — same prefix, so `:103` still holds — and `mkdirSync(join(scratch,
   "tmp"))`.
2. **`applyTestEnvGuard` redirects the temp dir** (always, also under the live-docker
   opt-in, which only concerns the docker env/HOME): `TMPDIR = join(scratch, "tmp")` on
   POSIX; `TEMP` and `TMP` on win32 (what `os.tmpdir()` reads there). The `scratch`
   parameter loses its `mkdtemp` default (the preload owns creation), so the function stays
   pure and unit-testable with `"/scratch"`.
3. **The preload removes it**: `afterAll(() => rmSync(scratch, { recursive: true, force:
   true }))` imported from `bun:test`. Per file under `--parallel`, once under serial.
4. **ssh-dialer's grandchild self-destructs**: `ssh-dialer.test.ts:357` script gains
   `setTimeout(() => process.exit(0), 60_000);` so a failed run cannot leak it for weeks.
   (The group-kill assertion still runs within the test's own ≤15 s deadline, so the
   self-destruct cannot make it vacuous.)

Rejected: raising timeouts (the boot cost grows with the leak — no timeout is enough);
serialising (the same `readdir` cost, just later); per-test cleanup in the four files only
(every other test's `mkdtemp` would keep filling the system temp dir and its children would
slow down next); a startup sweep of stale `/tmp/tentacle-test-home-*` dirs (a crashed worker
leaks one small dir in `/tmp`, which does not slow anything; a sweep risks deleting a live
parallel run's dir).

### Files

1. `scripts/test-env-guard.ts` — `testScratchBase`; `TMPDIR` / `TEMP`+`TMP`; drop the
   `mkdtemp` default of `scratch`.
2. `scripts/test-preload.ts` — create `scratch` + `scratch/tmp`, pass it, `afterAll` rm.
3. `packages/cli/test/test-env-guard.test.ts` — T1, T2 (below).
4. `scripts/test/env-guard.test.ts` + `scripts/test/fixtures/env-guard/scratch.fixture.ts`
   — T3 (a `*.fixture.ts` is never discovered, `scripts/test/test-gate.test.ts:12`).
5. `packages/docker/test/ssh-dialer.test.ts:357` — the grandchild's self-destruct.

No product file changes; no change to the four flaky tests' assertions or timeouts.

### Failure modes

- **A test assumes `tmpdir()` is the OS one** (a `/var/folders` path check, a realpath
  comparison): `/tmp` is a symlink to `/private/tmp` on macOS, as `/var` already is, so
  realpath-aware tests are unaffected; anything else shows up in the full gate run and is
  fixed in that test (record it under Execution).
- **A detached child outlives its file** (serve-start's stand-in lives ≤20 s,
  `serve-start.test.ts:444`) and the dir is removed under it: the child gets ENOENT on a
  late write; no test reads it any more. Converges.
- **A worker crashes / is SIGKILLed**: `afterAll` does not run, one `tentacle-test-home-*`
  dir stays in `/tmp`. Bounded (one per crash), outside every child's ancestor chain of a
  later run (each run has its own fresh root); the gate already counts the crash as a fail.
- **`/tmp` missing or not writable**: `mkdtempSync` throws in the preload and every file
  fails loudly — no silent fallback to the polluted dir.
- **Serial `bun test`** (bisect mode): one scratch for the whole run, removed at the end
  (probed). Fine.
- **win32**: base unchanged (`tmpdir()`), `TEMP`/`TMP` set so children inherit the private
  dir. Unverified on the Windows test PC; the unit test T1 pins the env shape.
- **The existing 2.47 M entries in the system temp dir** stay until someone deletes them;
  after this fix nothing in the suite boots under it, so they no longer matter to the gate
  (a one-off cleanup is an orchestrator chore, not part of this branch).

### Tests

Red on `main` first (§9), each on its own assertion:

- **T1 (pure, `packages/cli/test/test-env-guard.test.ts`)**: `applyTestEnvGuard(env,
  "/scratch", "linux")` → `env.TMPDIR === "/scratch/tmp"`; with `"win32"` → `env.TEMP` and
  `env.TMP` `=== join("/scratch", "tmp")`; under `TENTACLE_DOCKER_TESTS=1` `TMPDIR` is still
  redirected. Red: undefined on main.
- **T2 (live, same file, next to `:103`)**: in this test process, POSIX only,
  `realpathSync(tmpdir())` starts with `realpathSync("/tmp") + "/tentacle-test-home-"` and
  equals `realpathSync(join(process.env.HOME, "tmp"))`. This is the exact property that kills
  the bug (no child path under the system temp dir). Red on main: `/var/folders/…/T`.
- **T3 (subprocess, `scripts/test/env-guard.test.ts`)**: spawn `bun test --parallel` on the
  fixture (copy `runGate`'s shape, `scripts/test/test-gate.test.ts:41`) whose test prints
  `tmpdir()` and `HOME` and asserts the dir exists; after the run, assert both printed paths
  no longer exist. Red on main: the `tentacle-test-home-*` HOME is still there.
- **Mutations** (non-vacuity, record in Execution): drop the `afterAll` → T3 red; base back
  to `tmpdir()` → T2 red.
- **Proof of done** (the owner's): `conc.ts 10 <file>` for each of the four files, all
  green, on THIS machine (the polluted one); then `bun run test` green twice in a row; then
  `bun run typecheck` + `bun run lint` clean. Also re-time `bun test
  packages/docker/test/ssh-dialer.test.ts` alone (was 65 s) and record it.

#### Orchestrator decisions

- **Base dir: `/tmp` on POSIX** (recommended, taken) over a repo-local `.tentacle/tmp`
  (worktree paths are long: the 104-byte socket cap) or keeping `os.tmpdir()` with cleanup
  only (an already-polluted machine stays slow until manually cleaned).
- **Cleanup via a preload `afterAll`, no stale sweep** (recommended, taken) — see Design.
- **No §7 trust rule is touched** (test harness only): APPROVED.

Follow-ups outside this branch (orchestrator chores, not blockers): kill the six leaked
`gc-*.ts` processes from 27/11–01/12; optionally delete the leaked test dirs in the system
temp dir; retire `gate-flake-retry.zsh` once the proof of done is green.

## Execution

*— claude-opus-5-5, 2026-12-10*

**Load-bearing re-check (before any edit)** — `.tentacle/tmp/process-tests-parallel-flake/lb.ts`
(`Bun.spawnSync([bun, s.ts])`, then `process.env.TMPDIR = …; tmpdir()`):

```
system $TMPDIR 6045ms hi 0            ← warm page cache this time; still 200× slower
/tmp/<root>/tmp/<dir> 31ms hi 0
tmpdir before /var/folders after /tmp/pf-lb-u5NlH2/tmp
```

Holds. As built, in the plan's order:

1. `scripts/test-env-guard.ts` — `testScratchBase(platform)` (`"/tmp"`, win32 `tmpdir()`);
   `applyTestEnvGuard` sets `TMPDIR = scratch/tmp` (win32: `TEMP` + `TMP`) unconditionally,
   also under live-docker; `scratch` is now a required parameter (the `mkdtemp` default and
   the `mkdtempSync` import are gone). Every other caller already passed `"/scratch"`.
2. `scripts/test-preload.ts` — `mkdtempSync(join(testScratchBase(…), "tentacle-test-home-"))`,
   `mkdirSync(scratch/tmp)`, `applyTestEnvGuard(process.env, scratch)`,
   `afterAll(() => rmSync(scratch, { recursive, force }))`.
3. `packages/cli/test/test-env-guard.test.ts` — T1 (`redirects the temp dir…`: linux
   `TMPDIR`, win32 `TEMP`/`TMP`, live-docker still redirected with HOME kept) + a pin of
   `testScratchBase`; T2 (`tmpdir() is the scratch's own tmp under /tmp…`).
4. `scripts/test/env-guard.test.ts` (existing file, new `describe`) +
   `scripts/test/fixtures/env-guard/scratch.fixture.ts` — T3 spawns `bun run test -- <fixture>`
   (the gate's own script, `--parallel`), parses the fixture's `SCRATCH-SEEN {tmp, home}`
   line, asserts HOME (unless live-docker), `tmp` and its parent no longer exist.
5. `packages/docker/test/ssh-dialer.test.ts` — the grandchild script gains
   `setTimeout(() => process.exit(0), 60_000)`.

**Drift:** none in the design. `testScratchBase` was added before the red run so the test
file could import it (red is then on the property assertions, not an import error). No
changelog fragment, per the Context's metadata and AGENTS §10 (test-harness only).

**Red on the unfixed guard** (`bun test packages/cli/test/test-env-guard.test.ts scripts/test/env-guard.test.ts`):

```
Expected: false  Received: true          (fail) … a file's tmpdir() and HOME … are gone after   ← T3
Expected: "/scratch/tmp"  Received: undefined   (fail) … redirects the temp dir …              ← T1
Expected to start with: "/private/tmp/tentacle-test-home-"
Received: "/private/var/folders/…/T"     (fail) … tmpdir() is the scratch's own tmp …           ← T2
 15 pass  3 fail
```

Green after: `18 pass 0 fail` (209 ms).

**Mutations** (each reverted):
- drop the preload `afterAll` → `Expected: false Received: true` (T3) — `17 pass 1 fail`.
- scratch base back to `os.tmpdir()` → `Expected to start with "/private/tmp/tentacle-test-home-"
  Received "/private/var/folders/…/T/tentacle-test-home-xASviC/tmp"` (T2) — `17 pass 1 fail`.

**Proof of done** (`conc.ts 10 <file>` on this machine, system temp dir still 2.4 M entries):

```
ssh-dialer.test.ts        10× exit 0, 24 pass 0 fail   wall 2.858s   (before: 6× 7–8 fail, 434 s)
serve-start.test.ts       10× exit 0, 15 pass 0 fail   wall 0.711s
terminal-exit-net.test.ts 10× exit 0,  3 pass 0 fail   wall 1.769s
signal-owner.test.ts      10× exit 0,  6 pass 0 fail   wall 2.464s
bun test packages/docker/test/ssh-dialer.test.ts (alone): 24 pass [1278ms]   (before: 65.10 s)
```

`bunx biome check` on the six changed files: clean.

**Unverified here:** the full `bun run test` twice + `typecheck` + `lint` (the orchestrator's
gate runs them); win32 (`TEMP`/`TMP` shape pinned by T1 only — verify with one
`bun run test` on the Windows test PC). The mutation runs leaked a couple of
`tentacle-test-home-*` dirs in `/tmp` (tiny; harmless).

## Review

**Fix round (orchestrator, after the first full gates).** Full `bun run check` on the
branch (main merged in, b3c34f23): the four target files green, wall **96 s** (was 405 s),
but two consistent reds, both from this design:

- `tool-output-wiring.test.ts` — «a session whose cwd IS the home spills outside it»: the
  temp dir was `HOME/tmp`, so the product's "outside the home" tmp fallback landed IN the
  home. **Drift:** the temp dir is now the scratch's SIBLING, `testTmpDir(scratch) =
  <scratch>-tmp` (`scripts/test-env-guard.ts`); the preload creates and removes both. T1
  pins `/scratch-tmp`; T2 asserts `tmpdir() === <HOME>-tmp` and NOT under `HOME/`; T3 no
  longer checks the parent dir (it is `/tmp`).
- `posix-only.test.ts` — T2's inline `if (process.platform === "win32") return` is a
  win32 skip outside the helper: T2 is now `posixOnly("os")`, pinned in `PINS.os` with
  its reason.

Mutations (each reverted): `testTmpDir` back to `<scratch>/tmp` → 3 red (tool-output
wiring, T1, T2); the preload's `rmSync(tmp)` dropped → T3 red.

## Execution — gate

`bun run check` twice in a row on 18eb66ef, the machine otherwise idle, the system temp
dir still at 2.47 M entries: **26 425 pass, 24 skip (= main's), 0 fail, TS 0, lint clean,
90 s each**, no flake-retry. A one-off red in an earlier run — `attach-run.test.ts` «H15
rm=true, two TUIs» timed out at 5 s — is a different class (in-process, no child; ~200 ms
of real timer per `finish` alone, 10× concurrent runs green): not this fix, not seen in
the two final runs; left for its own task.

*— claude-opus-5-5, 2026-12-10 (orchestrator)*

## Review

*— claude-opus-5-5, 2026-12-10 (orchestrator, in-context; cross-module → standard Review)*

**Verdict: PASS.**

- Gate: above (two consecutive full greens, no retry). The owner's proof (`conc.ts 10` on
  each of the four files) is in Execution.
- Load-bearing property proven, not a correlate: T2 asserts the exact path property
  (`tmpdir()` under `/tmp`, not the system temp dir, not under HOME); mutations show T1/T2/T3
  are not vacuous.
- Failure modes red-teamed: serial `bun test` (one scratch pair, removed at the end);
  a crashed worker (two small dirs in `/tmp`, outside any later run's ancestor chain); a
  detached child outliving its file (ENOENT on a late write, nothing reads it); unix socket
  length (the `-tmp` suffix adds 4 bytes; ssh-dialer green 10× concurrent and in both gates);
  win32 (TEMP/TMP shape pinned by T1, unverified on the Windows test PC — one `bun run test`
  there is the check).
- §7: no invariant touched (test harness only; no product file).
- Executor behaviour: plan source-verified with a measured root cause; it missed the
  HOME-containment interaction and the posixOnly pin (both caught only by the full gate it
  was not allowed to run).
