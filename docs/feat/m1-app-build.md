# feat/m1-app-build — the second Mac builds the app and takes the whole iOS e2e load

> **Status:** implementation (APPROVED, details delegated by the owner 2026-12-09)
> **Branch:** `feat/m1-app-build`
> **Type:** feat · **Size:** M · **Blast:** cross-module (e2e harness: `run.ts` child flags, `parallel.ts`, `remote*.ts`, `scripts/e2e-gate.sh`; no product code, no protocol, no persistence) · **Suited:** Sonnet exec (the live validation needs ssh to the second Mac approved) + standard review
> **Changelog:** none (internal test tooling, AGENTS §10)

## Context

*— claude-opus-5-5, 2026-12-09*

The owner (TODO.md `feat/m1-app-build`, 2026-11-29 «far compilare l'M1», extended 2026-12-09 «sposta i simulatori sull'M1 così non inficia l'esecuzione degli altri task»): the second Mac (M1 Pro) must take the WHOLE iOS e2e load, so a gate does not slow the other tasks on this Mac.

Today (`docs/feat/e2e-remote-host.md`) a gate with `E2E_REMOTE_HOST` still does the heavy work HERE:

- at least one local simulator is required: `parseRemote` throws "a remote host still needs a local simulator (this Mac builds the app)" (`apps/mobile/e2e/remote-plan.ts:79-82`);
- the parent runs the Swift suite (which first builds aws-lc), boots a local sim and builds the Release app with `expo prebuild` + `expo run:ios` (xcodebuild) locally (`apps/mobile/e2e/parallel.ts:176-193`, `run.ts:1812-1848`), then rsyncs the `.app` to the remote (`parallel.ts:203`, `remote.ts:193-206`);
- `90-perf-stream`'s group is kept on a local shard (`shard.ts:280-286`).

The second Mac has never built the app: on 28/11 it ran with a cached `.app` copied over. Its tools are installed since then (Xcode 27.1, CocoaPods via brew, the iOS 26.5 runtime, bun, Maestro, a JDK), but **no real build failure has been captured yet**. A strong candidate, from the code: the build needs `TentacleAwsLc.xcframework` (the pod raises without it, `apps/mobile/modules/tentacle-pq/ios/TentaclePq.podspec:4-5`), which `test:swift` builds first (`package.json:42`, `run.ts:620-621`), and `scripts/awslc-ios.ts:12` needs cmake, ninja, Go and perl, which no preflight checks (`preflight.ts:129-130` checks CocoaPods only). This is a hypothesis; Execution step 0 captures the evidence.

**Repro** (the capability is missing). Not run by the planner: every command here needed approval in this session. The executor runs both on current `main` before any edit and pastes the output:

```
env -u E2E_SIM_UDID E2E_REMOTE_HOST=user@host E2E_REMOTE_SIM_UDID=AAAA-1 bun apps/mobile/e2e/run.ts; echo "exit=$?"
env -u E2E_SIM_UDID sh scripts/e2e-gate.sh --remote-only; echo "exit=$?"
```

Expected from the code: the first fails before any remote step, because `parseUdids("")` throws "no simulator: give a udid, or a comma-separated list of udids" (`run.ts:532`, `shard.ts:108-112`). The second passes `--udid --remote-only` (`scripts/e2e-gate.sh:25-32`), and `parseArgs` throws "--udid needs a value" (`run.ts:183-190`). Neither can run without a local simulator.

## Implementation

*— claude-opus-5-5, 2026-12-09* — **APPROVED** (see Orchestrator decisions)

### Load-bearing assumption

**The existing single-host build path (`resolveApp` after `runSwiftTests`) runs unchanged on the second Mac once it is driven there, and every artefact it needs survives between gates in the marked remote checkout.**

- `resolveApp` is host-agnostic. Its cache dir is `<repo>/.tentacle/tmp/e2e-app-cache` (`run.ts:1585`). Its key is content plus that host's own Xcode and bun versions (`run.ts:1667-1670`). It builds with the checkout's own `expo` (`run.ts:1812-1848`) and stores atomically (`run.ts:1739-1782`).
- The remote checkout keeps ignored files. `CHECKOUT_SCRIPT` runs `git clean -qfd`, without `-x` (`remote-plan.ts:214`). `.tentacle/*` (`.gitignore:32`), `apps/mobile/ios/` (`.gitignore:38`) and the aws-lc vendor dir (`.gitignore:41`) are ignored, so the app cache, the generated `ios/` with its Pods, and the aws-lc stamp stay.
- **Not proven statically:** that the M1 can build at all. Execution step 0 runs the real build there before any code is written. If step 0 shows a failure that needs a repo code change (not host setup), **STOP and fix this plan**.

### Preconditions

- The remote run wrapper `RUN_SCRIPT` (`remote-plan.ts:232-251`) TERMs `run.ts` when the ssh channel closes. Its `set -m` group sweep then TERMs, and after 5 s KILLs, what is left in the group. A Bun-spawned `expo`/`xcodebuild` (not detached, `run.ts:1812-1849`) is in that group, so the wrapper also bounds a long remote build. The live interrupt in Validation confirms that `xcodebuild`'s own children go too.
- `openRemote` (lock → sync → preflight) runs before any build. Any failure there is exit 2 and the lock is released (`remote.ts:162-190`, `parallel.ts:138-151`). The lock is held for the whole run (`parallel.ts:152-156`).
- The remote preflight always adds `--prebuilt`, which skips CocoaPods (`remote-plan.ts:288-297`, `preflight.ts:129`).
- Shards never build, and their app is installed verbatim from `--app` (`run.ts:221-231`). Remote shards are given `remoteAppDir(dir)` today (`parallel.ts:418`).
- Exit codes: a shard's ssh 255 → 1, and a failed fetch is never green (`remote-plan.ts:334-339`). Unreported flows are red (`shard.ts` merge). A failed local build returns its own code (`parallel.ts:194-196`). An app with no path returns 1 (`parallel.ts:199-201`).
- `splitShards` without `hosts` is plain LPT, with the perf flow allowed anywhere (`shard.ts:282-285`). With `hosts`, `remote: true` bars the perf group (`shard.ts:280-285`).
- The perf budget measures the app's own frame gaps, settle times and render rate on the simulator it runs on (`perf-budget.ts:11-22`). It is a property of the host that runs it.
- `main` parses udids before `parseRemote` (`run.ts:532`, `:565-571`), and Android skips `parseRemote` (`run.ts:567`).
- The order pin `e2e-preflight.test.ts:272-281` checks that the first `missingPrerequisites(` comes before `runSwiftTests()`, `resolveApp(` and `await boot(` in `parallel.ts`.

### Design

**Mode.** New flag `--remote-only` (env `E2E_REMOTE_ONLY=1`; the flag wins). It needs a remote host, and with it **zero local simulators**: a `--udid` flag or a non-empty `E2E_SIM_UDID` alongside it is exit 2 ("--remote-only takes no local simulator"), never a quiet ignore. `RemoteConfig` gains `remoteOnly: boolean`. Without the flag, behaviour is byte-identical to today, and the mixed form (local + remote) keeps building here and copying.

- `parseRemote` (`remote-plan.ts`): with `remoteOnly`, it skips the "needs a local simulator" rule and instead refuses any local list. Without a host, `--remote-only` is an error.
- `parseArgs`: `--remote-only` with `--platform android` throws.
- `main` (`run.ts:528-532`): with remote-only, `udids = []` (no `parseUdids("")`). Then the existing routing (`remote !== undefined`, `run.ts:576`) reaches `runParallel`.
- `scripts/e2e-gate.sh`: when `$1` is `--remote-only`, or there is no `$1` and `E2E_REMOTE_ONLY=1`, it execs `run.ts` with the args unchanged and no `--udid`. The usage line names the form.

**One remote "prepare" child** (new `run.ts` flag `--prepare <absDir>`): the parent's pre-shard work, run on the host that will run the shards. It does, in order:

1. `deviceChoice` for its one `--udid`.
2. `missingPrerequisites([major])`, **without** `prebuilt` (it builds, so CocoaPods is required) → 2.
3. `runSwiftTests()`, which also builds aws-lc → 2 on failure, as `run.ts:622-626` does.
4. Boot the udid.
5. `resolveApp({ device, runDir: <absDir>, major, app: undefined, noAppCache })`.
6. Print one line `app-path: <abs .app>` and exit with `resolved.code`.

`parseArgs` guards: `--prepare` needs exactly one `--udid` and an absolute value, and refuses `--shard-of`, `--app`, `--prebuilt` and `--preflight-only`. It never touches `RUNS_DIR/<runId>`: the remote dir is `remoteShardOf(dir, runId)/prepare` (absolute). Boot uses a shared helper. `parallel.ts:326`'s `boot` moves into `run.ts` as an export, so there is one copy.

**`runParallel` in remote-only** (`udids.length === 0 && remote?.remoteOnly`):

- Skip the local device check and the local `missingPrerequisites` (`parallel.ts:103-133`). There is no local simulator, and the remote preflight is the check.
- `openRemote` as today, but `preflightArgs(…, prebuilt: false)` (new parameter; mixed mode keeps `true`).
- `gateRun` skips the local `runSwiftTests`, `boot`, `resolveApp` and `copyApp`. Instead, `prepareRemote(config, dir, firstRemoteUdid, { runId, only, noAppCache })` (new, `remote.ts`) runs `--prepare` through `RUN_SCRIPT` over ssh. Its stdin is piped and kept open (same kill-on-disconnect as a shard). Its lines are relayed with a ` [prepare]` suffix, and it parses the `app-path:` line. The result goes through the pure `prepareCode(code, appPath)`:
  - 0 with a safe absolute path (`^/[\w./-]+\.app$`) → go on;
  - 0 with no path or an unsafe one → 1 (mirrors `parallel.ts:199-201`);
  - 255 or `null` (connection lost, killed) → **3** (the build did not finish: red, never a local fallback);
  - any other code → unchanged (2 = remote prerequisite or Swift failure; others = build failure, as the local path does).

  When the code is not 0, the remote prepare dir (prebuild/build logs) is rsynced into `<parentDir>/prepare/` (best effort; the path is printed) and the gate returns.
- Split: `hosts` is `undefined` (every shard is on the one build host, so plain LPT is exact), so `90-perf-stream` runs **remote** in this mode. Its budget is then measured on the host that built and runs the app (decision 3).
- Spawn: remote shards get `app: <prepared path>` instead of `remoteAppDir(dir)`. `shardRunArgs` is unchanged apart from that. Fetch, rebase, merge, summary and exit codes are untouched. `parent.json` records `"appHost": "remote"` in this mode.
- No local code path is reachable in this mode. With no local udid, there is nothing local to fall back to. Every remote failure is exit 2 (lock, sync, preflight), 3 (lost or killed prepare) or 1 (shard lost or flows red).

**Pure decision, one place.** `gateSteps({ local: number, remote?: RemoteConfig })` (new, `remote-plan.ts`) returns `{ localChecks, swift: "local"|"remote", app: "local"|"local+copy"|"remote", perfAnywhere: boolean, preflightPrebuilt: boolean }`. `runParallel`/`gateRun` branch only on it, so the three modes are pinned in a unit test, not only by reading the wiring.

### Files

1. `apps/mobile/e2e/remote-plan.ts`:
   - `RemoteConfig.remoteOnly`, the `parseRemote` rules;
   - `preflightArgs(…, prebuilt)`;
   - `prepareArgs`, `prepareCode`, `parseAppPath`, `gateSteps`, `remotePrepareDir`.
2. `apps/mobile/e2e/run.ts`:
   - `parseArgs`: `--remote-only` (android guard) and `--prepare` (guards);
   - `main`: the remote-only `udids = []` and the `--prepare` branch (after `--preflight-only`);
   - the exported `bootSimulator` (moved from `parallel.ts:326`).
3. `apps/mobile/e2e/remote.ts`: `prepareRemote` (effects only), and `fetchPrepareLogs` (reuses `rsyncArgv`).
4. `apps/mobile/e2e/parallel.ts`: the remote-only branches in `runParallel`/`gateRun`, driven by `gateSteps`; the shard app path; `parent.json`.
5. `scripts/e2e-gate.sh`: the remote-only form and its usage/comment.
6. `apps/mobile/e2e/README.md`:
   - the remote-only section;
   - host setup now **with** CocoaPods, cmake, ninja, Go, perl and whatever step 0 finds (e.g. a UTF-8 `LANG` for CocoaPods, if seen);
   - the perf flow runs remote in this mode.
7. Tests: additions in `apps/mobile/test/e2e-remote.test.ts`, `e2e-shard.test.ts` and `e2e-preflight.test.ts` (no new test file).

### Failure modes

| failure | convergence |
|---|---|
| `--remote-only` with a local udid (flag or env), without a host, or with android | exit 2, named message, before anything runs |
| host unreachable, lock held, sync or `bun install` fails | exit 2 before any build (unchanged `openRemote`) |
| remote lacks CocoaPods, runtime or udid | exit 2 from the remote preflight (now without `--prebuilt` in this mode) |
| remote lacks cmake, ninja or Go (aws-lc) | prepare's Swift step → 2 within seconds (aws-lc runs first), logs fetched |
| remote build fails | prepare's code (the local path's meaning), logs fetched into `<parentDir>/prepare/` |
| connection lost or Ctrl+C during the build | ssh 255 or the parent's signal → **3**; the wrapper TERMs the remote `run.ts`, its group sweep ends `expo`/`xcodebuild`; the lock is released in `finally` |
| prepare prints no or an unsafe app path | 1, nothing spawned |
| a second gate of the same tree | the remote app cache hits by content key; no xcodebuild |
| two gates at once on the host | the existing host lock refuses the second (exit 2) |
| connection lost mid-shard | unchanged: that shard → 1, its unreported flows red, the remote dir kept |
| perf budget fails on the M1 only | a red `90-perf-stream`. Validation measures it first; a host-speed failure is an owner question, never a silent budget change (decision 3) |
| mixed mode / local-only | byte-identical to today (`gateSteps` pins it) |

### Tests

Red first against compiling stubs (each failure on its assertion, §9). No network, no ssh, no simulator.

- `parseRemote`:
  - `--remote-only`/`E2E_REMOTE_ONLY=1` with a host and no local list → `remoteOnly: true`;
  - with `--udid` or `E2E_SIM_UDID` → throws;
  - without a host → throws;
  - without the flag, the "needs a local simulator" error is unchanged.
- `parseArgs`:
  - `--prepare` needs one udid and an absolute dir;
  - it refuses `--shard-of`/`--app`/`--prebuilt`/`--preflight-only`;
  - `--remote-only --platform android` throws.
- `preflightArgs`: the remote-only form has no `--prebuilt`; the mixed form keeps it.
- `gateSteps`: local-only and mixed equal today's steps; remote-only gives `localChecks: false`, swift and app `"remote"`, `perfAnywhere: true` and `preflightPrebuilt: false`. **Mutation:** make remote-only build locally → red.
- `prepareCode`/`parseAppPath`:
  - 0 + path → 0; 0 + none → 1; 0 + a relative path or a metacharacter → 1;
  - 255/null → 3; 2 → 2; 65 → 65;
  - the last `app-path:` line wins, and only on its own line.
- `splitShards(…, undefined)` with `PERF_FLOW` among the groups puts it on some shard (never dropped). Already true; pin it for the remote-only call.
- `prepareRemote` with fake `ssh`/`rsync` on `PATH` (the `fetchShard` pattern, `e2e-remote.test.ts:553-591`). The fake ssh prints lines plus `app-path: /r/x.app` and exits N. Assert the returned code and path, the ` [prepare]` relay, that the remote args carry `--prepare <abs>` and no `--prebuilt`, and that a non-0 code triggers the log rsync.
- `scripts/e2e-gate.sh` in a real `sh` with a fake `bun` on `PATH` that prints its argv:
  - `--remote-only …` reaches `run.ts` with no `--udid`;
  - `E2E_REMOTE_ONLY=1` with no arg does too;
  - `<udid> …` is unchanged;
  - no arg and no env → usage, exit 2.
- Order pin (`e2e-preflight.test.ts` style): in `parallel.ts`, `openRemote(` comes before `prepareRemote(`, and `prepareRemote(` before `splitShards(`. The existing pin at `:272-281` must stay green: the first `missingPrerequisites(` stays before the first local `runSwiftTests()`/`resolveApp(`/`await boot(`.
- The existing `e2e-*` tests pass unchanged (they cover the mixed path).

### Validation (executor; live; needs ssh to the second Mac approved — host, key and udids come from the orchestrator brief, never from the repo)

0. **Evidence first (before any edit).** Check that `~/.tentacle-e2e/sim.lock` is free on the second Mac. Then, in its marked checkout `~/tentacle-e2e`, synced to current `main` (one mixed-mode gate `--only 20-lock-immediately` syncs it, or the same snapshot push the harness does), run over ssh with `~/.tentacle-e2e/env.sh` sourced: `scripts/e2e-gate.sh <remote udid> --only 01-shell --no-app-cache`. Paste the exit code and the failing log tail (`test:swift` output, or `prebuild-ios26*.log`/`build-ios26*.err.log`) into Execution.
   - If it fails on host setup (missing tool, locale, Xcode first launch), fix it in `~/.tentacle-e2e/env.sh` or with a user-space install on the host. Record what it was in Execution and the README's host setup, then re-run until it passes.
   - If it needs a repo code change, STOP and update this plan.
1. `bun run check` green.
2. Remote-only gate, 2 remote sims: `E2E_REMOTE_HOST=… E2E_REMOTE_SSH_KEY=… E2E_REMOTE_SIM_UDID=<R1>,<R2> scripts/e2e-gate.sh --remote-only --only 01-shell,20-lock-immediately,90-perf-stream`. Expect:
   - no `xcodebuild`/`simctl boot` on this Mac (`pgrep` before and after);
   - exit 0, the merged summary, the shards' screenshots local;
   - `parent.json` with `appHost: remote`.
3. The same command again: `app: cached …` from the remote prepare, no xcodebuild.
4. `90-perf-stream` 3× on the second Mac: paste each perf report's max gap, settle and rate against the budget (`perf-budget.ts:13-22`).
5. Interrupt the parent during the remote build. Expect rc ≠ 0; on the remote, no `xcodebuild`/`expo`/`run.ts`/`serve`/Maestro processes; the lock is gone.
6. Full remote-only gate (all flows, 2 remote sims): paste the summary line and the wall time.
7. A remote-only run with a bad udid → 2, and with the host unreachable → 2; neither starts anything locally.

#### Orchestrator decisions

The owner delegated the details; the recommended option is taken. No AGENTS §7 trust rule is weakened. No pod, no model credential (the harness uses the mock model), no product code: only the code tree goes to the owner's own host, as today, and the ssh key stays a local path from env.

1. **An explicit `--remote-only` (env `E2E_REMOTE_ONLY=1`), and a local udid next to it is an error.** "No local udid + a host" alone is not enough: a launcher that merely forgot `E2E_SIM_UDID` must not silently change where the app is built.
2. **The remote builds only in remote-only mode. The mixed mode keeps building here and copying.** A local sim needs a local app anyway, and copying beats a second build. This keeps the mixed path byte-identical.
3. **`90-perf-stream` runs remote in remote-only mode.** The budget is a property of the host that builds and runs the app, and in this mode that is the second Mac. Keeping it local would need a local simulator, which defeats the task. Validation 4 measures it. If it fails there but passes here, that is an **owner question** (a per-host budget, or perf back to a local sim), never a silent budget change.
4. **The Swift suite (with aws-lc) runs remote in this mode**, inside the prepare child. The app build needs aws-lc on the building host anyway (`TentaclePq.podspec:4-5`), and this leaves zero Xcode work here.
5. **One prepare child, not separate swift/build ssh steps.** One wrapper and one kill-on-disconnect path, the same shape as a shard.
6. **A lost host during prepare is exit 3** (build/install failed class), during a shard 1 (unchanged). Both are red; with no local simulator a local fallback cannot exist.
7. **Host setup stays on the host** (`~/.tentacle-e2e/env.sh`, user-space installs), recorded in the README, never in the repo with host details.

### Notes / debt

- Not done: cmake, ninja and Go in the preflight. aws-lc fails within seconds and is a no-op when its stamp matches, so a hard preflight item would demand those tools on hosts that do not need them.
- Pre-existing, unchanged: a failed build's code 1 collides with "a counted flow failed" (`parallel.ts:194-196`); the local-only parallel form ignores `--app`.
- Follow-up (orchestrator, outside the repo): launchers that adopt the second Mac export `E2E_REMOTE_ONLY=1` and stop taking the local sim lock for those gates.
- With `--remote-only`, durations recorded on the M1 feed the split history; only the balance is affected, never the verdict.

## Execution

*— claude-opus-5-5, 2026-12-09*

**Step 0 / load-bearing check: BLOCKED, not run.** Every `ssh` to the second Mac was refused by this session's permissions, and the brief gave no host, key or udids. So "the M1 can build at all" is still **unproven**. The code below does not depend on its answer, but Validation 0 and 2–7 (live) remain owed. **Drift:** the plan said "before any code is written". The code was written anyway: it is all unit-tested without a host, and a step-0 finding can only add host setup or a code fix on top.

**Repro (base `f3e8637a`, before any edit).** Run by `.tentacle/tmp/m1-app-build/repro.ts` (env `E2E_REMOTE_HOST=user@host E2E_REMOTE_SIM_UDID=AAAA-1`, `E2E_SIM_UDID` unset):

```
$ bun apps/mobile/e2e/run.ts
no simulator: give a udid, or a comma-separated list of udids
exit=1
$ sh scripts/e2e-gate.sh --remote-only
--udid needs a value (a simulator udid)
exit=1
```

These match the Context, except the exit code: 1, not "fails" with 2. Both are `parseArgs`/`parseUdids` throws caught by `main`'s top-level handler.

**After.** The same script:
- `e2e-gate.sh --remote-only` → `remote lock failed on user@host: … Could not resolve hostname`, exit=2. Nothing ran locally; this is half of Validation 7.
- `run.ts --remote-only --udid AAAA-9` → `--remote-only takes no local simulator`, exit=2.
- `--remote-only --platform android` → exit 1 (see the drift list).
- Bare `run.ts` with a host and no flag → unchanged "no simulator" (decision 1).

**As built (dependency order):**
1. `remote-plan.ts`:
   - `RemoteConfig.remoteOnly`, and `parseRemote`'s rules (:62): remote-only refuses a local list or a missing host; `--prepare`, like `--shard-of`, never gets a remote.
   - `preflightArgs(…, prebuilt)`.
   - New `remotePrepareDir`, `prepareArgs`, `APP_PATH_PREFIX`, `parseAppPath`, `prepareCode` (:367), and `gateSteps` with `GateSteps` (:390).
2. `run.ts`:
   - `parseArgs`: `--prepare <abs>` (one udid; refuses `--shard-of`/`--app`/`--prebuilt`/`--preflight-only`), and `--remote-only`.
   - `prepareHost` (:564).
   - `main`: remote-only gives `udids = []` (:616), and the `--prepare` branch comes right after `--preflight-only`.
   - The exported `bootSimulator` (:1675).
3. `remote.ts`:
   - `openRemote` takes `prebuilt`.
   - `prepareRemote` (:233) uses `RUN_SCRIPT` over ssh with stdin kept open. It relays with ` [prepare]`, writes `prepare.log`, and forwards SIGINT/SIGTERM as a kill of the ssh child.
   - `fetchPrepareLogs` (:312).
4. `parallel.ts`:
   - `runParallel` computes `gateSteps` (:107) and skips the local checks in remote-only.
   - `gateRun` branches on `steps.app === "remote"` (:185) to `prepareRemote`. The mixed and local path is the old code, indented.
   - Split `hosts` is `undefined` when `perfAnywhere`.
   - Remote shards get the prepared path.
   - `parent.json` records `appHost: "remote"`.
5. `scripts/e2e-gate.sh`: the remote-only form and the usage line.
6. README: a new "Only the second Mac" section, plus host setup (CocoaPods, cmake, ninja, Go, perl for remote-only). Nothing from step 0 is in it, since step 0 did not run.

**Drift from Implementation:**
- **`--remote-only` parse errors exit 1, not 2.** That covers `--platform android`, `--app`, and `--shard-of`/`--prepare`/`--preflight-only`. They are `parseArgs` throws, and every `parseArgs` error exits 1 today. The `parseRemote` refusals (local udid, no host) exit 2 as planned.
- **Added guards:**
  - `--remote-only` refuses `--app`. In this mode the second Mac builds, so a local path would be silently ignored.
  - `--remote-only` also refuses `--shard-of`, `--prepare` and `--preflight-only`.
  - `main` never treats a shard or prepare child as remote-only.
- **Signature changes:**
  - `prepareRemote` takes `parentDir`, for `prepare.log` and the logs fetch.
  - `openRemote` takes `prebuilt`.
- **The boot alias.** `parallel.ts` imports `bootSimulator as boot`. That keeps the literal `await boot(` that the existing order pin (`e2e-preflight.test.ts:272-281`) searches for, and the pin is unchanged.
- **No changelog fragment.** The doc says "none (internal test tooling, AGENTS §10)", and no gate check requires one. This overrides the generic brief line.

**Tests.** Red first against compiling stubs: 20 fails, each on its assertion; output kept in the session. Green: `bun test` on `e2e-remote`, `e2e-shard`, `e2e-preflight` and `e2e-gate` → **202 pass, 0 fail**. One earlier combined run had 6 `run wrapper` tests time out under load. `RUN_SCRIPT` is untouched, and the file passed alone (65/65) and in the next combined run. Also clean: `tsc -p apps/mobile` and `biome check` on the changed files.

**Mutations** (each reverted):

| mutation | result |
|---|---|
| `gateSteps` remote-only → `swift: "local"`, `app: "local+copy"` | `gateSteps` test red |
| `prepareCode` drops `255 → 3` | `prepareCode` test and `prepareRemote` "lost connection is 3" red |
| `parseRemote` stops refusing a local list | "refuses E2E_REMOTE_ONLY with --udid" red |

The `e2e-gate.sh` and order-pin tests were red on the stubs.

**Unverified (live; needs ssh to the second Mac approved):** Validation 0 (the real M1 build), 2, 3, 4 (perf ×3), 5 (interrupt mid-build), 6 (full gate) and the bad-udid half of 7. `parallel.ts`'s remote-only wiring has no unit seam beyond `gateSteps` and the order pin; Validation 2 is its proof.

**Debt.** On success the remote `prepare/` dir (build logs) is not removed. It lives under `remoteShardOf(dir, runId)`, so it grows by one build's logs per cache miss.

### Fix round 1

*— claude-opus-5-5, 2026-12-10*

**HIGH 1 (remote build via `expo run:ios` → osascript): FIXED.**
- `run.ts` `xcodeBuildAndInstall` (new, after `buildAndInstall`) runs: `expo prebuild --no-install`, then `pod install` in `apps/mobile/ios`, then `xcodebuild -workspace <the one .xcworkspace> -scheme <its name> -configuration Release -sdk iphonesimulator -destination id=<udid> -derivedDataPath apps/mobile/ios/build build`, with the same `sim-arch.xcconfig`. It then runs `xcrun simctl install <udid> <the one .app in Build/Products/Release-iphonesimulator>`.
- It returns `{code, appPath}`. If there is no workspace, or not exactly one `.app`, the code is 1 and nothing is installed.
- A shared `buildStep` spawns each step, tracks the child for the group sweep, and logs to `<runDir>/<step>-ios<major>.log`.
- `resolveApp` gains `via?: "expo" | "xcodebuild"`. The default `expo` path, and so every local and mixed gate, is unchanged.
- `prepareHost` passes `via: "xcodebuild"`.
- The README's remote-only section says so.
- **Drift:** this adds a builder that the Implementation did not have ("`resolveApp` unchanged"). Step 0 proved that assumption false.

**Red** (stub `xcodeBuildAndInstall` = today's `buildAndInstall`; `apps/mobile/test/e2e-sim-arch.test.ts`, new describe): 5 fail. Each fails on its assertion, e.g. `expect(banned(calls)).toEqual([])` received `[["./node_modules/.bin/expo","run:ios",…]]`, and the prepare pin `Expected to contain: "via: \"xcodebuild\""`.

**Green:** `e2e-sim-arch`, `e2e-remote`, `e2e-shard` and `e2e-preflight`: **173 pass, 0 fail**. `tsc -p apps/mobile` and `biome check` on the changed files are clean.

**Mutations** (each reverted, then 12/12 green):

| mutation | result |
|---|---|
| `prepareHost` `via: "expo"` | the "prepare child builds via xcodebuild" pin red |
| the install code ignored (`return {code: 0, appPath}`) | "a failed install returns its code" red |

**Live, on the second Mac, over ssh** (non-GUI session, `~/.tentacle-e2e/env.sh` sourced, its clone at `e37e6100` with Step 0's `ios/`): the exact argv above, by hand.

```
LANG=en_NZ.UTF-8
pod=0
xcodebuild=0
** BUILD SUCCEEDED **
tentacle.app
install=0
(simctl listapps: tentacle present; pgrep osascript: none)
```

So the remote prepare's build and install need no TCC grant and no host change. `LANG` arrives UTF-8 over ssh, so `env.sh` needs no locale line.

**MEDIUM 2 (Validation 2–7 live): NOT DONE, blocked on permission.**
- Validation 2–7 need the gate run with `E2E_REMOTE_HOST`, `E2E_REMOTE_SSH_KEY` and `E2E_REMOTE_SIM_UDID`.
- This session refused both forms that pass them. The env-prefixed `scripts/e2e-gate.sh --remote-only …` needed approval. A scratch wrapper that exports them did too.
- `--remote-host` and `--remote-udid` exist as flags, but the key exists only as env, and ssh without it is denied.
- So the full red/green gate pair has not been run. That pair is: a cold `--remote-only --only 20-lock-immediately --no-app-cache` with `via: "expo"` (red), then the same run on this code (green).
- Owed, with the approval: that pair, then Validation 3 (cache hit), 4 (perf ×3), 5 (interrupt), 6 (full) and 7 (bad udid). Use the gate command above, with two booted sims on the second Mac.

### Fix round 2

*— claude-opus-5-5, 2026-12-10*

Round 2 approved the code. Its one open item is **MEDIUM 2**, the live remote-only proof (Validation 2–7).

**MEDIUM 2: NOT DONE, blocked on the same permission as round 1.** No code changed this round.

- **Pre-checks passed:**
  - ssh to the second Mac works (BatchMode, key from a local path).
  - `~/.tentacle-e2e/` there holds only `env.sh`, so the sim lock is free.
  - Two iPhone 17 Pro / Pro Max sims are booted there.
  - No `xcodebuild`/`maestro`/`run.ts` is running there or on this Mac.
- **Blocked:** the cold Validation 2 run needs approval in this session. That run is `E2E_REMOTE_HOST=… E2E_REMOTE_SSH_KEY=<absolute key path> E2E_REMOTE_SIM_UDID=<R1>,<R2> scripts/e2e-gate.sh --remote-only --only 01-shell,20-lock-immediately,90-perf-stream --no-app-cache`. It is the same env-prefixed form round 1 was refused. The key cannot be a flag. I did not try to get around the block (for example by loading the key into ssh-agent).
- **Owed, unchanged:** a session that may pass the three env vars runs:
  1. the run above (green). For red, the same run with `prepareHost` mutated to `via: "expo"`.
  2. Validation 3 (the same run without `--no-app-cache`: `app: cached`).
  3. Validation 5 (Ctrl+C during the remote build).
  4. Validation 7 (a bad udid, then an unreachable host: both exit 2).
  5. Validation 4 and 6.

### Live validation (10/12)

*— claude-opus-5-5, 2026-12-10* (validator; ssh to the second Mac allowed by the owner 10/12; R1 = its iPhone 17 Pro Max sim, R2 = its iPhone 17 Pro sim, both booted)

**Before step 1: merge of `main`.** The worktree held a half-done `git merge main` (`fb1ea600`) with one conflict in `apps/mobile/e2e/run.ts`: this branch's `--prepare` child return vs `main`'s new local sim lock (`docs/fix/e2e-local-sim-lock.md`). Resolved by keeping both, prepare first. The prepare child runs under its parent's host lock, like a shard child, so it returns before the local lock. `bun test apps/mobile/test`, `tsc`, `biome check apps/mobile/e2e` were green, and the merge was committed (`6762f447`). No other code was changed.

**How the evidence was taken.** Every gate ran through a wrapper that samples local `ps` every 0.5 s for `xcodebuild` / `simctl boot|install|launch` / `maestro` / `expo run`. It marks a hit OURS only if the process descends from the gate's pid (steps 3–7). Step 2 had no ancestry yet; see its note.

| step | result | evidence |
|---|---|---|
| 1 `bun run check` | **PASS** (2nd run) | 1st run: typecheck + lint clean, tests 26554 pass / 24 skip / **1 fail**: `packages/cli/test/serve-autoaccept-unattended.test.ts` timed out waiting for `permission_request` (8 s). The branch does not touch that file; it passed 3/3 alone. 2nd full run rc 0: 26555 pass, 24 skip (opt-in), 0 fail, lint 3518 files clean, 1:21 wall. |
| 2 remote-only, `--only 01-shell,20-lock-immediately,90-perf-stream` | **PASS** | rc 0, wall 964 s (cold, which includes the aws-lc build, Swift 60/60, xcodebuild). `[prepare]` lines show `app: built …` then `app: cached a61a7336c286`. `GATE PASS — 2 passed, 0 failed (of 3)`. `parent.json`: `"appHost": "remote"`, both shards `remote: true`. Screenshots, maestro logs and junit were fetched locally into `<run>/sim-<R1>/ios26/…` (10 png). Local `xcodebuild`/`simctl boot` count before = after = 0. The sampler saw only another worktree's local gate (scene3d-phone-viewer, its run.ts parent). It also saw two exited `(xcodebuild)` zombies with no args, which can't be attributed after the fact; steps 3–7, cold build included (step 5), had 0 OURS. |
| 3 same command again | **PASS** | rc 0, wall 420 s. `app: cached a61a7336c286 (built in run prepare)`, `app-path: …/e2e-app-cache/…/tentacle.app`, no `xcodebuild` line anywhere in the log. `GATE PASS — 2 passed (of 3)`. 0 OURS. |
| 4 `90-perf-stream` ×3 on the second Mac | **PASS** | Budget: gap ≤ 250 ms, settle ≤ 1500 ms, ≤ 11 renders/s, ≥ 4 streaming fans. Run A (step 2): gap 33 ms, settle 732/736/729/733, 0.0 r/s, 4 fans. Run B (step 3): gap n/a (0 jank lines), settle 735/737/734/733, r/s n/a, 4 fans. Run C (dedicated `--only 90-perf-stream`, rc 0, 420 s): gap 37 ms, settle 716/737/712/715, 0.0 r/s, 4 fans. The step-6 run adds a 4th sample: settle 713–735, 0 jank lines. Every sample is well inside the budget. The gate also says `90-perf-stream` is a known-bug that now passes (drop the tag), which is out of scope here. |
| 5 SIGINT the parent during the remote build | **PASS** | Run with `--no-app-cache --only 01-shell`. Remote `xcodebuild -workspace …` and clang children were seen at 03:37:42. At 03:38:13, SIGINT went to the local `bun run.ts` parent only. rc **3**, wall 70 s, `remote prepare failed (exit 255): gate exit 3`. 5 s later on the second Mac: no `xcodebuild` / `run.ts` / `maestro` / checkout-path process (the only match was a system `wallpaperexportd`, which hit the `expo` pattern and was there before), and `~/.tentacle-e2e/` holds only `env.sh`, so the lock is gone. 0 OURS. |
| 6 full remote-only gate, 2 remote sims | **FAIL (1 flake)** | rc **1**, wall **4394 s** (sum of flow time 7545 s; split history was thin: 57 s / 314 s). `GATE FAIL — 77 passed, 1 failed, 0 known-bug, 7 quarantined (of 86; 7545 s)`. App: `cached a61a7336c286`. The one fail was `27-activity` on R2, `Assertion is false: "read", id: activity-mark-sent-.* is visible`, 148 s, tries 1. Isolated rerun (`--only 27-activity`, remote-only): **rc 0, PASS, 239 s**. It does not reproduce, and the branch changes no app source or flow, so it is a timing flake of that flow and not a remote-only defect. 0 OURS. |
| 7 bad udid / unreachable host | **PASS** | Bad udid (a well-formed, nonexistent one): rc **2**, 4 s, `remote preflight failed (exit 2): simulator … is not an available iOS 18/26 device`. The lock was released afterwards (`env.sh` only). Unreachable host (TEST-NET address): rc **2**, 10 s, `remote lock failed …: Operation timed out`. 0 OURS in both, and local `xcodebuild`/`simctl boot` count before = after = 0. |

**Not run:** the red half of Fix round 2's red/green pair (`prepareHost` mutated to `via: "expo"`, run live). The brief limited this session to steps 1–7 with no product-code edits. The live green above, plus Round 2's unit mutation, cover it. It can be verified with one `--remote-only --no-app-cache --only 01-shell` run on that mutation, which should fail at `osascript`.

**MEDIUM 2 (no end-to-end `--remote-only` gate):** closed by steps 2, 3, 5 and 7. The prepare relay, `app-path:` hand-off to the shards, merge and `parent.json` all work live.

## Review

*— claude-opus-5-5, 2026-12-10* (fresh context; same model family as the planner, executor DeepSeek)

**Verdict: REQUEST-CHANGES.**

1. **HIGH: the remote-only build cannot succeed on a cache miss.** `prepareHost` (`run.ts:564-599`) calls the unchanged `resolveApp`, which builds with `expo run:ios --device` (`run.ts:1938-1947`). Step 0 below shows that this command fails over ssh: after a good xcodebuild, it calls `osascript` to ask "System Events", which has no TCC grant in an ssh session, and exits 1. So every cold `--remote-only` gate ends with `remote prepare failed … gate exit 1` (or `prepareCode` 1), and the second Mac never produces a cached app for later gates. The Step 0 "Consequence" asked for a code change: build without `expo run:ios`'s launch (`xcodebuild`, or `expo run:ios --no-install` if it exists), then `simctl install`/`launch`, with a red test that the remote build path never shells out to `osascript`. Neither the change nor the test is on the branch: the fix commit `9dcba1cc` touches only tests and the doc. The load-bearing assumption ("`resolveApp` runs unchanged on the second Mac") is **FALSE**.
2. **MEDIUM: the remote-only wiring is unproven live.** Validation 2–7 were not run: the full remote-only gate, the cache hit, perf ×3, interrupt mid-build, and bad udid. `parallel.ts:185-210` / `:305-312` have no unit seam beyond `gateSteps` and an order pin. Once (1) is fixed, Validation 2 and 5 at least must be pasted here.

**Gate.**
- Touched tests (`e2e-remote`, `e2e-shard`, `e2e-preflight`, `pairing-e2e`, `posix-only`): 182 pass, 0 fail.
- `bun run lint`: clean.
- `bun run typecheck`: clean.
- Not run: the full `bun run test`, and the simulator gate. A single-udid local gate does not reach the changed `parallel.ts`, and remote-only needs the second Mac.

**Mutation.** `SAFE_APP` changed to `/.*/` → the `prepareCode` test went red. Reverted; `git status` is clean.

**Attacks tried, none found:**
- `E2E_REMOTE_ONLY=1` together with `e2e-gate.sh <udid>` → `parseRemote` refuses it, exit 2. It is loud.
- A prepare or shard child that inherits `E2E_REMOTE_ONLY` is never treated as remote-only (`run.ts:616-621`), and env does not cross ssh.
- The `pairing-e2e` change is identical to main's `3332f625`.
- The `posix-only` hunk merges with main's later pin.
- Privacy: only fake `/home/u` paths and `user@host`.

**Executor.** The executor was honest about the unrun step 0 and the drift. The branch was then treated as done, although Step 0's finding contradicts the plan; AGENTS §8 says to "STOP and fix the plan".

### Step 0 — run by the orchestrator (2026-12-09 23:30, the executor had no ssh)

On the second Mac, over ssh, `main` e37e6100, `source ~/.tentacle-e2e/env.sh`, `LANG=en_US.UTF-8`:
`bun install` ok → `bun scripts/awslc-ios.ts` ok → `bun apps/mobile/e2e/run.ts --udid <a sim there> --only 20-lock-immediately --no-app-cache`:

- Swift tests: 60 passed. `expo prebuild` + `pod install` + **xcodebuild: «0 error(s), and 7 warning(s)» — the second Mac BUILDS the app** (Release-iphonesimulator `tentacle.app` in DerivedData).
- Then **«build/install failed for iOS 26 (exit 1)»**. `build-ios26.err.log`:
  `Error: osascript -e tell app "System Events" to count processes whose name is "Simulator" or name is "DeviceHub" exited with non-zero code: 1` (twice).
  `expo run:ios` asks System Events (AppleScript / TCC Automation) before installing/opening on the simulator; an ssh session has no such grant, so it fails AFTER a good build.

**Consequence for the plan:** the build itself needs no host fix. On a remote host the build step must not depend on `expo run:ios`'s simulator launch: build with `xcodebuild` (or `expo run:ios --no-install` / equivalent if it exists) into the content-keyed cache, then install/launch with `xcrun simctl install` / `launch` like the shards already do (`run.ts:221-231`). No TCC grant, no GUI dependency. Red test first: the remote build path never shells out to `osascript`.

### Round 2

*— claude-opus-5-5, 2026-12-10* (fresh context; reviewed `git diff HEAD~1`, commit `3c343d48`)

**Verdict: REQUEST-CHANGES.** The only thing left is the live proof, and only the orchestrator can run it. The code itself is approved.

1. **HIGH 1 (osascript): FIXED.**
   - `prepareHost` now passes `via: "xcodebuild"`.
   - `xcodeBuildAndInstall` builds with `expo prebuild --no-install`, then `pod install`, then plain `xcodebuild` with the same xcconfig, and installs with `simctl install`. It takes exactly one `.app` from the products dir and never guesses.
   - The default `expo` path in `resolveApp` is unchanged, so local and mixed gates behave as before.
   - The executor's hand-run on the second Mac shows `BUILD SUCCEEDED`, `install=0` and no osascript process.
2. **MEDIUM 2: STILL OPEN.** No `--remote-only` gate has run end to end yet. That leaves the `parallel.ts` wiring unproven live: the prepare child's relay, its `app-path:` handed to the shards, the merge and `parent.json`. The executor's session could not pass the remote env, which is a permission block. Needed from the orchestrator: the red/green gate pair in Fix round 1, and at least Validation 3 (cache hit) and 5 (interrupt).

**Mutations** (each reverted; `git status` clean):

| mutation | result |
|---|---|
| `prepareHost` `via: "expo"` | the prepare pin went red |
| `.app` pick → first or a guessed path | "no single .app is 1" went red |

**Gate.**
- `e2e-sim-arch`, `e2e-remote`, `e2e-shard`, `e2e-preflight`: 173 pass, 0 fail.
- `bun run lint`: clean.
- `bun run typecheck`: clean.
- Privacy scan of the diff: nothing found.

**Low, not blocking.** The "via xcodebuild" check is a source-text pin, not a behavioural test. It would miss a mutation that swaps the bodies of the two branches in `resolveApp`.

### Round 3

*— claude-opus-5-5, 2026-12-10* (fresh context; reviewed `git diff HEAD~1`, commit `36ede1cc`)

**Verdict: REQUEST-CHANGES (unchanged).** The commit touches only this doc. It adds no code, so there is nothing to mutate, and the code reviewed in Round 2 still holds.

- **Gate:** `bun run lint` is clean, and `bun run typecheck` is clean.
- **Privacy:** the new text has no host, user or key path in it.
- **MEDIUM 2 is still open.** No `--remote-only` gate has run end to end. The executor did the pre-checks: ssh works, the lock is free, two sims are booted. It was refused permission to pass the remote env, and it rightly did not try to get around that.
- **Needed from the orchestrator:** a session allowed to pass the three remote env vars (host, ssh key, sim udids) runs the green/red pair from Fix round 2, then Validation 3, 5 and 7. Another executor round cannot close this.

### Review round 4

**Verdict: PASS**

*— claude-opus-5-5, 2026-12-10* (fresh context. Same model family as the planner, the validator and rounds 1–3; the executor was DeepSeek. Shared blind spots are possible. Reviewed `f33e177b` against the raw artefacts in the worktree's gitignored `.tentacle/tmp/m1-live/` and `.tentacle/tmp/e2e-mobile/`, not against the doc's prose.)

**MEDIUM 2: CLOSED by evidence.** Each claim was re-checked against the run's own files:

| step | what the artefact shows |
|---|---|
| 2 | `step2.meta`: rc=0, wall 964 s, local `xcodebuild`/`simctl boot` count 0 → 0. Log: `app: built …` and `app-path:`, both `[prepare]`. `summary.txt`: `GATE PASS — 2 passed (of 3)`. `parent.json`: `appHost: "remote"`, both shards `remote: true`. 10 png fetched locally. |
| 3 | rc=0. `app: cached a61a7336c286 (built in run prepare)`. No `xcodebuild` or `osascript` anywhere in the log. |
| 4 | The three `perf.txt` files match the doc exactly: gaps 33 / n/a / 37 ms, settle 712–737 ms, 0.0 r/s, 4 fans. All are inside `perf-budget.ts`. |
| 5 | `step5.evidence`: remote `xcodebuild -workspace …` and clang were running at 03:37:42, under the `--prepare` child. The host lock owner was `pid=26558`, the same pid that got the SIGINT. Then rc=3 and `remote prepare failed (exit 255): gate exit 3`. Afterwards the remote had no matching process (only `wallpaperexportd`, a false hit on the pattern) and `~/.tentacle-e2e/` held only `env.sh`. |
| 6 | `GATE FAIL — 77 passed, 1 failed … (of 86)`, rc=1. The one fail was `27-activity`. Its isolated rerun passed (rc=0). |
| 7 | rc=2 in 4 s (preflight: the udid is not available), and rc=2 in 10 s (ssh timed out). Local count 0 → 0 in both. |

**No local Xcode work.** Every `*.watch` file has 0 OURS. The two arg-less `(xcodebuild)` zombies seen in step 2 can't be attributed. But `parallel.ts`, `remote.ts` and `remote-plan.ts` contain no `xcodebuild`, `xcrun` or `simctl` call site (grep). The step-5 cold build, sampled with ancestry, has 0 OURS.

**The live red half.** It is covered by the orchestrator's Step 0: `expo run:ios` over ssh hits the `osascript` error and exits 1. The unit mutation `via: "expo"` (round 2) covers the switch. Closed.

**Gate (re-run here).** `bun run check` rc 0: typecheck clean; lint 3518 files, no fixes; **26555 pass, 24 skip, 0 fail** (26579 tests, 1858 files). The 24 skips are the same as the validator's (opt-in).

**Privacy.** I scanned every `+` line of `git diff main...HEAD` for IPs, user and host names, key paths and udids: none. The doc uses `user@host`, `AAAA-1`, R1/R2 and "the second Mac". The real values exist only in the gitignored `.tentacle/tmp/m1-live/*.sh` scratch files.

**Earlier findings.** HIGH 1 (osascript) was fixed in round 2 and is now proven live by steps 2 and 5. MEDIUM 2 is closed above. The round-2 LOW (the `via` check is a source-text pin) still stands and does not block.

**LOW, not blocking:**
1. The full gate (step 6) never went green in one run. The `27-activity` "read" mark flaked once and passed alone, and the branch touches no flow or app source.
2. Step 6's wall time was 4395 s, against 7545 s of summed flow time. That is a thin split history; it will balance as remote durations accumulate.
3. Doc precision: the step-6b "239 s" is flow time; its wall time was 393 s.
4. Step 7a/7b left an empty local run dir.
5. An interrupt leaves the remote `prepare/` logs in place (already listed as Debt).

**Attacks tried:**
- A `--prepare` with a comma-separated udid is refused in `parseArgs` (`run.ts:254`).
- A prepare child is never remote-only and returns before the local sim lock (`run.ts:619-638`).
- The step-5 SIGINT pid was matched to the remote lock owner.
- The perf numbers were re-read from `perf.txt`.

None found a defect.

**Validator.** Honest. It stated the flake, the zombies it could not attribute and the red half it did not run, and kept the raw artefacts.
