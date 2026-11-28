# feat/e2e-remote-host — run the mobile e2e gate on a second Mac too

> **Status:** implementation (APPROVED, delegated by the owner 2026-11-28)
> **Branch:** `feat/e2e-remote-host`
> **Type:** feat · **Size:** M · **Blast:** contained (test harness only; no app or runtime code) · **Suited:** Sonnet exec (needs `ssh`/`rsync`) + standard review
> **Changelog:** none (internal test tooling, AGENTS §10)

## Context

*— claude-sonnet-5-5, 2026-11-28*

The gate on the M4 runs on 2 simulators and takes about 1 h for 77 flows. The sims also cost 23 GB of disk there. A second Mac (M1 Pro) is ready (TODO.md item `feat/e2e-remote-host`): Xcode, iOS 26.5 sims, Maestro, bun, a JDK, and a trial `scripts/e2e-gate.sh <sim> --only 20-lock-immediately` that passed with a cached app (110 s). Goal: split one gate over local and remote sims (target about ½ wall time), keeping the same PASS/FAIL contract. The TODO asks for: (1) a remote-host option, (2) a per-host sim lock, (3) no CocoaPods in the preflight when the app is already built, (4) the flow split.

Constraints: without a remote host the behaviour is byte-identical to today. The host, key and sims come from env or flags, never from the repo.

**Repro** (2026-11-28, the capability is missing):

```
rg -i "ssh|rsync|remote" apps/mobile/e2e/{run,parallel,shard,preflight}.ts
```

Only 4 hits, all in `run.ts` and unrelated (`RemoteClient` import and use, one `readdirSync` line and its import). `parseArgs` reads flags by `indexOf` (`apps/mobile/e2e/run.ts:88-189`), so a `--remote…` flag is silently ignored today.

## Implementation

*— claude-sonnet-5-5, 2026-11-28* — **APPROVED** (see Orchestrator decisions)

### Load-bearing assumption

The existing **shard child** runs unchanged on another Mac: given a synced checkout, an absolute `--app` and an absolute `--shard-of`, all it needs is local to that host and all it produces is under the shard dir.

- `--shard-of` requires `--app` and exactly one udid (`run.ts:159-168`). It skips the Swift suite (`run.ts:476`) and never builds (`run.ts:974`; `--app` is installed verbatim, `run.ts:1289-1290`).
- Its run dir is `<shardOf>/<shardLabel(udid)>` (`run.ts:485-491`). It starts its own serve, mock, relay and hooks there (`run.ts:618` for the config dir) and writes `summary.json` there (`run.ts:1087-1088`).
- **Paths must be absolute:** `serve` runs with `cwd` = the run dir and `TENTACLE_CONFIG_DIR: join(runDir, "config")` (`run.ts:618`), so a relative `--shard-of` would resolve twice.
- The single-sim form already passed on the M1 (TODO trial). The live validation below proves the shard form.

### Preconditions

- With 2+ udids `main` delegates to `runParallel` (`run.ts:440-453`). Its order is: devices → `missingPrerequisites` (`parallel.ts:105`) → Swift (`:112`) → boot (`:122`) → one build (`:123-129`) → split (`:154`) → spawn (`:186-187`) → merge (`:191`). `apps/mobile/test/e2e-preflight.test.ts:230-258` pins part of that order by source text; keep it true.
- Flows sharing a seeded session stay in one group (`shard.ts:137`), and each child seeds its own sessions, so a group can run on either host.
- A flow that a shard never reports is a red row (`shard.ts:293-333`); child codes outside {0,1} win the exit code (`shard.ts:343-353`).
- Child lines are relayed with a label suffix (`parallel.ts` `runChildren`); today the child's stdin is `"ignore"` (`parallel.ts:296`).
- The split is LPT, ties to the lowest index (`shard.ts:254-281`, `:272`).
- CocoaPods is required unconditionally (`preflight.ts:124-126`), via `missingPrerequisites` (`run.ts:229-262`). Maestro takes `JAVA_HOME`/`PATH` from the env (`run.ts:309-319`).
- The app cache key excludes `apps/mobile/e2e/` and the tests (`shard.ts:403-409`).

### Design

**Configuration** (pure `parseRemote(argv, env, home)`; flag wins over env):

| flag | env | |
|---|---|---|
| `--remote-host` | `E2E_REMOTE_HOST` | `user@host`. Absent ⇒ no remote, other `E2E_REMOTE_*` vars ignored |
| `--remote-udid` | `E2E_REMOTE_SIM_UDID` | comma list, required with a host |
| — | `E2E_REMOTE_SSH_KEY` | optional (else ssh config/agent); leading `~/` expanded; no whitespace |
| — | `E2E_REMOTE_DIR` | home-relative checkout, default `tentacle-e2e` |
| — | `E2E_REMOTE_SLOWDOWN` | number > 0, default 1: how much slower a remote sim is |

- `--shard-of` ⇒ always `undefined` (local children inherit the env and must not recurse).
- Errors (exit **2**, named message): a `--remote-udid` flag with no host; a host with no udid; `--hold`/`E2E_HOLD` with a host; a udid in both lists, or two with the same `shardLabel`; host, dir or udid outside a safe charset (no leading `-`, no spaces or shell metacharacters; dir relative, no `..`).
- At least one local udid stays required: the M4 builds the app and runs the Swift suite.
- With a host, `main` takes the parallel path even with one local udid.

**Order in `runParallel`** (every remote step is skipped when `remote` is undefined):

1. Existing local checks.
2. **Remote lock**, then **code sync**, then **remote preflight**. All before the Swift suite and the build, so a bad host costs seconds. Any failure: message, exit **2**. No silent fallback to local-only.
3. Swift, boot, build as today. With a remote host, `--app` is passed through to `resolveApp`.
4. **App copy**: `rsync -a --delete <app>/` to `<remoteDir>/.tentacle/tmp/e2e-remote/tentacle.app/` (`mkdir -p` first). Failure: exit **3** ("build/install failed" class).
5. **Split** over local udids first, then remote.
6. **Spawn**: local shards as today; a remote shard is `ssh … <wrapper> <absDir> --udid R --app <abs> --only … --shard-of <absDir>/.tentacle/tmp/e2e-mobile/<runId> --prebuilt [--flow-timeout n]`, stdin **piped and kept open**. The parent resolves the timeout (flag, else `E2E_FLOW_TIMEOUT_S`) because env does not cross ssh. Relay and `<label>.log` are reused.
7. **Fetch**: after the child closes, `rsync -a <remoteShardDir>/ <parentDir>/<label>/`. Rewrite each result's `outDir` from the remote prefix to the local one, then merge as today. After a successful fetch remove that remote shard dir; on failure keep it and print its path.
8. `finally`: release the lock.

**Remote lock** (per host): `$HOME/.tentacle-e2e/sim.lock` on the remote, outside any checkout. A dedicated long-lived ssh session ("holder") does `mkdir` (atomic), writes `owner` (local hostname, pid, runId, time), prints `locked`, then blocks on `cat`. A trap removes the dir on EOF, HUP, INT or TERM. It also runs `caffeinate -i -w $$ &` if present. Busy ⇒ print the owner and the exact removal command, exit 2. No automatic stealing. The holder is spawned `detached` (a terminal Ctrl+C must not release the lock before the run clients close); the parent releases by ending its stdin and awaiting exit. The **local** lock stays the launcher's job, unchanged.

**Code sync** (the exact local tree, dirty or not, without touching the local index, branch or refs):

- Snapshot: temp `GIT_INDEX_FILE` in the parent run dir; `read-tree HEAD`, `add -A`, `write-tree`, `commit-tree -p HEAD`.
- Remote init: if the dir is absent, `git init` and create the marker `.git/tentacle-e2e`. If it exists **without** the marker, refuse (so `E2E_REMOTE_DIR=tentacle` cannot wipe a person's clone). Print `pwd -P` (the absolute dir used above).
- `git push -f <host>:<dir> <sha>:refs/e2e/snapshot` with `GIT_SSH_COMMAND`.
- Remote: `git checkout -qf --detach <sha> && git clean -qfd` (no `-x`: `node_modules` and `.tentacle/` stay), then `bun install --frozen-lockfile`.

**Remote shell.** Scripts are strings built by the pure module and sent as `sh -c '<script>' sh <quoted args>`; every argument goes through one `shellQuote`. Each script that needs tools first sources `$HOME/.tentacle-e2e/env.sh` if present. Host-specific PATH/`JAVA_HOME` live on the host, not in the repo. ssh options: `BatchMode=yes`, `ConnectTimeout=10`, `ServerAliveInterval=15`, `ServerAliveCountMax=4`, plus `-i key -o IdentitiesOnly=yes` when a key is set.

**Run wrapper** (kills the remote run when the ssh channel goes away). A background job's stdin is `/dev/null` in `sh`, so duplicate it first:

```sh
cd "$1" || exit 2; shift
exec 3<&0
bun apps/mobile/e2e/run.ts "$@" </dev/null 3<&- &
run=$!
( cat <&3 >/dev/null; kill -TERM "$run" ) >/dev/null 2>&1 &
watch=$!
wait "$run"; code=$?
kill "$watch" 2>/dev/null
exit "$code"
```

The session must also end when the run ends while stdin is still open (the test pins this).

**Two new child flags** in `parseArgs`:

- `--prebuilt`: this host will not build, so the preflight does not require CocoaPods. Needs `--app` unless `--preflight-only`.
- `--preflight-only`: handled before the `udids.length > 1` branch. Validates each udid (`deviceChoice`, honouring `--ios`), runs `missingPrerequisites(majors, { prebuilt })`, exits 0/2. Used for the remote preflight.

`preflight(input, only?, { prebuilt }?)` skips only the CocoaPods item.

**Split.** `splitShards` gets an optional fifth argument `hosts: { remote, slowdown }[]` (one per shard). A group goes to the allowed shard with the lowest `(load + cost) × slowdown`, ties to the lowest index. A group containing `PERF_FLOW` is allowed on local shards only (its budget is a timing measured on the build Mac). Without the argument the code path is today's. `parent.json` marks remote shards (key absent for local ones).

**Exit codes.** Unchanged meanings. A remote shard's ssh code 255 (connection lost) maps to 1; its unreported flows are red. A failed fetch discards that shard's results (all red), whatever its exit code.

### Files

1. `apps/mobile/e2e/remote-plan.ts` — **new, pure**: `parseRemote`, `shellQuote`, ssh/rsync/push argv, lock path and owner line, the remote scripts, remote paths, shard argv, `rebaseResults`, `remoteChildCode`.
2. `apps/mobile/e2e/shard.ts` — `splitShards` `hosts` argument.
3. `apps/mobile/e2e/preflight.ts` — `prebuilt` option.
4. `apps/mobile/e2e/remote.ts` — **new, effectful only**: holder, snapshot/push, preflight, app copy, fetch.
5. `apps/mobile/e2e/parallel.ts` — `ParallelOptions.remote?`/`app?`, steps 2–8.
6. `apps/mobile/e2e/run.ts` — the two flags, `missingPrerequisites` option, `parseRemote` (error ⇒ 2), routing.
7. `scripts/e2e-gate.sh` (comment only) and `apps/mobile/e2e/README.md` (remote form, env, one-time host setup, stale lock).
8. Tests: `apps/mobile/test/e2e-remote.test.ts` **new**; additions in `e2e-shard.test.ts`, `e2e-preflight.test.ts`, `e2e-gate.test.ts`.

### Failure modes

| failure | convergence |
|---|---|
| host unreachable / bad key / unknown host key | exit 2 before the build, ssh's stderr shown |
| lock held | exit 2, owner and removal command |
| dir exists without marker; push, checkout or install fails | exit 2, lock released |
| missing remote tool, runtime or udid | exit 2 with `missingText` / the device message |
| app copy fails | exit 3, no shard spawned |
| remote child exits 2 or other | wins the exit code (`parallelExitCode`) |
| connection lost mid-run / host asleep | ssh keepalive ends it in about 60 s → code 1, flows red |
| local Ctrl+C or killed parent | run ssh closes → remote watcher sends TERM; holder stdin closes → lock released |
| network drop the remote sshd does not notice | the remote run may continue under its flow timeouts, and its dir is kept. The parent releases the lock; if that does not reach the remote holder, the lock stays and the next gate refuses and says how to remove it. If it does, the next gate may start beside that run (see Notes) |
| holder dies mid-run | warning printed; the run continues (the lock protects only against a second gate) |
| fetch fails | shard red, remote dir kept and named |
| remote shard gets no flows | not spawned (existing filter, `parallel.ts:186`) |

### Tests

Red first, against stubs that compile, so each failure is on the assertion. No network and no ssh in tests.

- `parseRemote`: no host ⇒ `undefined` even with the other vars set; flag beats env; defaults; `~/` expansion; `--shard-of` ⇒ `undefined`; every error case above.
- `shellQuote`: round-trip through a real `sh -c` for spaces, quotes, `$`, `;`.
- Lock path and ssh/rsync/push/shard argv: lock is under the remote `$HOME`, not the checkout; shard paths are absolute; `--prebuilt` and the timeout present.
- Lock script in a real `sh` with a temp `HOME`: first prints `locked`; second is refused and shows the owner; closing the first's stdin removes the lock; a later acquire succeeds; TERM removes it too.
- Wrapper in a real `sh` with a fake `apps/mobile/e2e/run.ts`: exit code passes through with stdin still open; closing stdin TERMs the child. Poll with a throwing timeout, no fixed sleeps.
- Init script: absent dir created with marker; existing dir without marker refused and untouched.
- Snapshot in a temp repo: includes a modified, an untracked and a deleted file, excludes an ignored one; local index, HEAD and refs unchanged.
- `splitShards`: without `hosts` equal to today; all-local slowdown 1 equal to it; slowdown 2 gives the remote shard less; `PERF_FLOW`'s group stays local; groups never split.
- `rebaseResults`, `remoteChildCode`.
- `preflight`: `prebuilt` drops only CocoaPods. `parseArgs`: `--prebuilt` without `--app` throws unless `--preflight-only`.
- The existing `e2e-*` tests, including the quarantine pins, pass unchanged.

### Validation (executor)

1. `bun run check` green (lint baseline clean).
2. One-time host setup: if absent, create `~/.tentacle-e2e/env.sh` on the remote with the brew shellenv, `PATH` and `JAVA_HOME` lines from the orchestrator brief. Get full udids with `xcrun simctl list devices` there.
3. Take the **local** sim lock (`.tentacle/tmp/orchestration/sim.lock` in the main checkout; wait if held; remove after).
4. Live run, one local and one remote sim (pass `--app` with a cached `.app` whose app inputs match this branch, else let it build):
   `E2E_REMOTE_HOST=… E2E_REMOTE_SSH_KEY=… E2E_REMOTE_SIM_UDID=… scripts/e2e-gate.sh <local> --only 01-shell,20-lock-immediately`
   Expect: `parent.json` shows one flow on the remote shard (if both land locally, pick another pair); exit 0; the merged summary; the remote shard's screenshots and `maestro.log` locally; afterwards no lock and no leftover `run.ts`/`serve`/Maestro process on the remote.
5. While the lock is held by hand, the same command exits 2 naming the owner.
6. Interrupt one run mid-flow (SIGINT to the process group): remote run gone, lock removed.
7. Record the local and remote seconds for the same flow (input for `E2E_REMOTE_SLOWDOWN`).

#### Orchestrator decisions

Details delegated by the owner; the recommended option is taken. No AGENTS §7 trust rule is weakened: no pod, no model credential (the harness uses the mock model), only the code tree and the built app go to the owner's own host, and the key stays a local path from env.

1. **Sync by snapshot ref into a dedicated, marked checkout**, not `push main:main` into `~/tentacle`: it tests branches and dirty trees, handles deletions, and leaves the person's clone alone.
2. **Remote failure is a red gate, never a silent local-only run.**
3. **Lock held by an ssh session, no auto-steal**; the local lock is not moved into the gate.
4. **Host setup in `~/.tentacle-e2e/env.sh` on the remote** (the executor may create it).
5. **CocoaPods skip only on the `--prebuilt` remote path**, to keep local behaviour identical. The remote always receives a built app, so this covers TODO (3).
6. **`PERF_FLOW` local only; `E2E_REMOTE_SLOWDOWN` default 1**, set after measuring.
7. Remote shard dirs are deleted after a successful fetch (disk); failed ones are kept.

### Notes / debt

- Pre-existing, not fixed: the local-only parallel form ignores `--app` (`parallel.ts:127`).
- A child's own `summary.txt`/logs keep remote paths; only the merged summary is rebased.
- Duration history mixes hosts (newest run wins), so with a slowdown the estimates drift somewhat. It affects balance only, never the verdict.
- A hand run directly on the remote host does not take the gate's lock.
- On the remote, the wrapper ends what is left in the run's process group (including `serve` between flow attempts); a flow attempt has its own group and relies on `run.ts` `installSignalReap`. Check both in validation step 6.
- The lock is released after ssh 255 too (Design step 8), possibly while the remote run is still alive, so a second gate could run beside it. Keeping the lock then would be a design change.
- Follow-up (orchestrator): launchers export the `E2E_REMOTE_*` env to adopt the remote host; TODO.md tick at merge.

## Execution

*— claude-sonnet-5-5, 2026-11-28*

**Load-bearing re-check: holds, statically.** The cited `run.ts` sites match (shard guards, Swift skip, run dir, `serve` cwd and config dir, `--app` verbatim, `summary.json`). The Context repro gave the same 4 unrelated hits in `run.ts` and none in the other three files. The **shard form has not run on the second Mac** (see Not done).

**As built**, in order. `remote-plan.ts` (pure) and `remote.ts` (effects); `splitShards(…, hosts?)`; `preflight(…, { prebuilt })`; `--prebuilt` and `--preflight-only`; `parseRemote` routing in `run.ts`; steps 2–8 in `parallel.ts` (`runParallel` → `gateRun`, lock released in `finally`); README, `e2e-gate.sh` comment, changelog fragment. No protocol schema change.

**Red first**, against compiling stubs: `e2e-remote.test.ts` 40 fail / 2 pass (the 2 assert "no remote", which a stub satisfies). The 4 new shard and preflight tests were red (87 pass / 4 fail).

**Green:** `bun test apps/mobile/test/e2e-` 310 pass / 0 fail (16 files); `biome check apps/mobile/e2e apps/mobile/test` clean; `tsc -p apps/mobile` clean. The full gate was not run (the orchestrator's). The worktree first needed `bun install --frozen-lockfile`.

**Mutations** (scratch `mutate.ts`: apply, run the test file, restore):

```
killed   init: no marker refusal: 1 fail
killed   lock: mkdir -p (not atomic): 1 fail
killed   lock: no EXIT cleanup: 1 fail
killed   wrapper: watcher reads fd 0 (no dup): 3 fail
killed   wrapper: no watcher kill on EOF: 1 fail
killed   parseRemote: --shard-of recurses: 1 fail
killed   remoteChildCode: unfetched 0 stays green: 1 fail
killed   shellQuote: no quote escaping: 1 fail
killed   snapshot: add -u drops untracked: 1 fail
killed   split: perf flow may go remote: 1 fail
killed   split: slowdown ignored: 1 fail
killed   preflight: prebuilt ignored: 1 fail
```

**No automated test** covers the effects in `remote.ts` or their wiring in `parallel.ts`: openRemote's exit 2, app copy → exit 3, holder death, fetch failure → discarded rows. Their pure decisions and the remote scripts are tested. The reviewer should read this wiring.

**Drift from Implementation:**
- Changelog: the header says none, but the executor brief asked for a fragment, so `changelog.d/e2e-remote-host.added.md` exists. Delete it if the header should win.
- Added check: the absolute dir printed by the init script must match `^/[\w./-]+$`, else exit 2 (`rsync` hands paths to the remote shell). A remote home with spaces is refused.
- The lock script runs `cat` in the background and `wait`s, so the TERM trap fires at once.

**Validation.**
- Step 1: left to the orchestrator.
- Step 2, done: created `~/.tentacle-e2e/env.sh` on the second Mac (it was absent): brew shellenv, `JAVA_HOME=$HOME/.local/jdk-17.0.21.1+2/Contents/Home` (written expanded), and a `PATH` with bun, maestro and Java. Through it: bun 1.4.3, maestro 2.12.1. Read-only probe: no gate running, no `tentacle-e2e` checkout yet.
- Step 3: took the local sim lock and released it unused.
- **Not done: steps 4–7.** The harness required approval for the live gate command (also in its single-command form), so it never started. Nothing was synced or run remotely. So real ssh, push, rsync, the holder, the shard form, interrupt cleanup (including the orphan note on a TERM between attempts) and the timing for `E2E_REMOTE_SLOWDOWN` are **unverified**.
- To verify, from this worktree (host, key and udids are in the TODO entry): `E2E_REMOTE_HOST=… E2E_REMOTE_SSH_KEY=… E2E_REMOTE_SIM_UDID=122F620A-C74D-4F5D-A2D3-B0F6ABC5A2BC scripts/e2e-gate.sh <local> --only 01-shell,20-lock-immediately`, then steps 5–7. No cached app matched this tree (key `42b9716e…`), so expect a build. `122F620A` was shut down at probe time; two other sims there were booted.

### Fix round 1

*— claude-sonnet-5-5, 2026-11-28*

**1, orphaned remote `serve` — fixed** (`remote-plan.ts`, `RUN_SCRIPT`). `set -m` makes the run lead a process group. However the run ends, the wrapper TERMs what is left in that group and KILLs it after 5 s, before it exits. The watcher still TERMs only `run.ts`. A flow attempt leads its own group and is still left to `run.ts`'s reap handler. `orphan.ts`: before `serveLikeChildAlive: true`, after `{ code: 143, serveLikeChildAlive: false }`.
- Drift: `dash` turns job control off without a tty (tried on this Mac). The remote is a Mac (`sh` = bash), so the wrapper tests now run under `bash`.

**2, remote dir deleted under a live run — fixed for the dir.** `fetchShard` now takes the child's raw exit code. It removes the remote dir only for 0, 1 or 2 (`childEndedNormally`). Otherwise (255, killed, interrupted, install failure) it still fetches, keeps the dir and prints its path.
- Not changed: the lock is still released in `finally` (Design step 8). So after a network drop that the remote sshd missed, a run may still be alive when the next gate takes the lock. The failure table's "the lock may stay" holds only if the holder cannot be reached either. Keeping the lock deliberately would be a design change.

**Red first:** on the unfixed code, 44 pass / 4 fail: the 3 child-survival tests ("timed out waiting for the child to die") and "the remote dir stays". `fetchShard` ignored the extra argument then.

**Green:** `bun test apps/mobile/test/e2e-` 316 pass / 0 fail (16 files). After a format-only `biome check --write` on the test file: `e2e-remote.test.ts` 48 / 0, `biome check apps/mobile/e2e apps/mobile/test` clean. `tsc -p apps/mobile` printed nothing.

**Mutations** (scratch `mutate-r1.ts`: apply, run `e2e-remote.test.ts`, restore):

```
killed   wrapper: no `set -m`: 3 fail
killed   wrapper: no group sweep: 3 fail
killed   wrapper: no KILL escalation: 1 fail
killed   wrapper: no wait before KILL (break at once): 1 fail
killed   fetch: always removes: 1 fail
killed   ended: 255 counts as normal: 1 fail
killed   ended: killed (null) counts as normal: 1 fail
killed   ended: 2 not normal: 1 fail
```

No test covers `parallel.ts` passing the raw code (not `remoteChildCode`'s result, which turns 255 into 1 and would delete the dir).

**3, live validation — NOT done.** The local sim lock was free; I took it, tried the Validation 4 command once (local `0FA4B51F`, remote `122F620A`), the harness required approval, and I released the lock. No other way was tried. Steps 4–7 stay **unverified**, as do the `remote.ts` effects other than the snapshot and `fetchShard` (tested with fake `ssh`/`rsync`). Someone who can approve it must run steps 4–6, including an interrupt between attempts.

### Fix round 2

*— claude-sonnet-5-5, 2026-11-28*

**3, live validation — still NOT done.** I took the local sim lock and tried the Validation 4 command in the foreground. The first form (quoted `~/` key path) was stopped by a tilde-expansion check. With the absolute key path, the harness required approval. Neither started, and I tried no wrapper or other way round. I released the lock. Steps 4–7 stay **unverified**.

To run it, from this worktree:

`E2E_REMOTE_HOST=<user>@<m1-host> E2E_REMOTE_SSH_KEY=<key path> E2E_REMOTE_SIM_UDID=122F620A-C74D-4F5D-A2D3-B0F6ABC5A2BC scripts/e2e-gate.sh 0FA4B51F-A0E3-421B-BE66-CE29EF45213D --only 01-shell,20-lock-immediately`

Take the local sim lock first. Then run steps 5–7, with interrupts both mid-flow and between attempts.

**2, residual (not blocking):** corrected the network-drop row of the failure table and recorded the lock release in Notes. Also updated the orphan note, which round 1 had made out of date.

Docs only: no code or test change, so no new red/green or mutation run. `bun test apps/mobile/test/e2e-`: 316 pass / 0 fail (16 files). The full gate was not run (the orchestrator's).

## Review

*— claude-opus-5-5, 2026-11-28*

**Verdict: REQUEST-CHANGES.** Scope: `git diff main...HEAD`. No §7 trust or runtime invariant is touched (harness only).

1. **MEDIUM — interrupt can orphan the remote `serve`** (`apps/mobile/e2e/remote-plan.ts:232`). The watcher TERMs only `run.ts`. The reap handler exists only during a flow attempt (`run.ts:2189`). A Ctrl+C or lost channel during setup, seeding or between attempts therefore kills Bun by default. `serve` (`run.ts:644`, not detached) survives, while the lock is released and the next gate starts beside it. This is not "as locally" (Notes): a terminal SIGINT also reaches the local process group. Repro (`.tentacle/tmp/e2e-remote-host/orphan.ts`: real `RUN_SCRIPT`, fake `run.ts` with a `sleep` child and no handler, close stdin): `{ code: 143, serveLikeChildAlive: true }`. The wrapper test only covers a fake that handles TERM. Needs a whole-run reap in the shard child, or a group kill, plus a test.
2. **MEDIUM — a lost or interrupted shard's dir can be deleted under a live run** (static analysis; `parallel.ts:279`, `remote.ts:221`). On ssh 255 the remote sshd may not have noticed, so the run continues. If the network is back, `rsync` of the partial dir succeeds, then `rm -rf` removes the run dir (config, logs, screenshots) while it is in use, and the lock is released (`parallel.ts:155`). The failure table says that run finishes and the lock may stay. After Ctrl+C the parent survives (forward handlers) and takes the same path while the TERMed run may still be tearing down. Keep the remote dir unless the child ended normally.
3. **MEDIUM — acceptance not met:** Validation 4–7 never ran. Real ssh, push, rsync, holder, remote shard and interrupt cleanup are unverified. `remote.ts` effects other than the snapshot, and their `parallel.ts` wiring, have no test. Run 4–6 after fixing 1 and 2, interrupting between attempts too.

**Checks:** `bun test apps/mobile/test/e2e-*.test.ts`: 310 pass, 0 fail (16 files). `bun run lint` clean; `bun run typecheck` printed no errors. Full `bun run check`, premise table and the `main` Repro not run (outside the requested scope).

**Mutations:** disabled the watcher TERM, the marker refusal, the failed-fetch ⇒ red rule and perf-local: each failed its own test (100 pass, 4 fail). Reverted; `git diff` was empty before this section.

**Read, nothing found:** without a host the local path is unchanged; shard children cannot recurse; a failed fetch discards partial results. **Executor:** reported the unrun validation honestly; the orphan risk was noted but understated.

### Round 2

*— claude-opus-5-5, 2026-11-28*

**Verdict: REQUEST-CHANGES**, only because finding 3 is open. No new code change requested and no regression found in `git diff HEAD~1`.

1. **Fixed.** `orphan.ts` (macOS `sh`) now gives `serveLikeChildAlive: false`. Without `set -m`, 3 tests fail. Without the KILL escalation, the ignore-TERM test fails.
2. **Deletion fixed.** With removal made unconditional, the "remote dir stays" test fails. Read only: `parallel.ts:279-282` passes the raw child code; no test covers that wiring. **Residual (not blocking):** the lock is still released after ssh 255 (`parallel.ts:155`), possibly while a run is alive. The executor discloses this; correct the failure table or record it in Notes.
3. **Open:** Validation 4–7 still not run. Someone who can approve the live command must run 4–6, including an interrupt between attempts.

**Checks:** `e2e-*` tests 316 pass, 0 fail; `bun run typecheck` and `bun run lint` clean. Full `bun run check` not run. Mutations reverted; `git diff` was empty before this note.

### Round 3

*— claude-opus-5-5, 2026-11-28*

**Verdict: REQUEST-CHANGES**, only because finding 3 is open. `git diff HEAD~1` changes this doc only: no new mutation applies, and I found no code regression.

- **2, residual: closed.** The network-drop row and Notes now match the code (the lock is released in `finally`; a run may still be alive). The updated orphan note matches `RUN_SCRIPT`.
- **3: open.** Validation 4–7 still not run. The blocker is command approval, which another code or doc round will not remove: someone with that approval must run 4–6 (interrupts mid-flow and between attempts) and record the results, plus the step 7 timings. Otherwise the owner must explicitly waive it.
- **Nit:** Fix round 2 writes the real `user@IP` and SSH key path (not the key) into this doc. Context says host and key never come from the repo. `TODO.md` on `main` already has a match for these, so prefer placeholders here and clean that entry before any publication.

**Checks:** `e2e-*` tests 316 pass, 0 fail; `bun run typecheck` and `bun run lint` clean. Full `bun run check` not run.

### Live validation (orchestrator)

*— claude-opus-5-5, 2026-11-28 (run by the orchestrator: the executor could not get the live gate command approved)*

Host `<user>@<m1-host>`, key via `E2E_REMOTE_SSH_KEY`, local sim 0FA4B51F, remote sim 122F620A.

- **Step 4, PASS.** `01-shell` ran on the local sim, `20-lock-immediately` on the remote sim. Result: `GATE PASS — 2 passed, 0 failed (of 2; 104 s)`. Wall time was 567 s, most of it the app build (no cached app matched the branch; it is cached now: `42b9716e…`). Remote results were fetched and merged into the local run dir.
- **Step 5, PASS.** With `~/.tentacle-e2e/sim.lock` created by hand on the remote, the same command exited **2** with "the sim lock on <host> is held by manual-test orchestrator …" and printed the exact `rm -rf` command to clear it.
- **Step 6, PASS, with one deviation.** The SIGINT went to the gate's parent process, not to its process group, because zsh job control was unavailable in the script.
  - Before the interrupt (75 s in): 19 remote processes, remote lock held.
  - After: rc 143, **0 remote processes** (`maestro|tentacle serve|run.ts`), **remote lock gone**.
  - The interrupted local flow is reported as failed, which is expected.
  - Not covered: an interrupt between two attempts of one flow.
- **Step 7.** `20-lock-immediately` took 50 s locally (cached app) and 61 s remotely (step 4), a slowdown of about 1.2. `E2E_REMOTE_SLOWDOWN` stays at the default of 1, because the difference is small. Revisit it with full-gate timings.

Review finding 3 (live validation 4–7) is closed by the above. The residual from round 2 (the lock is released after ssh 255) is unchanged and not blocking.
