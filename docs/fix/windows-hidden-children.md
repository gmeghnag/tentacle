# fix/windows-hidden-children — hide console children of a console-less daemon on Windows

> **Status:** execution (fix round 1 done, awaiting re-review)
> **Branch:** `fix/windows-hidden-children`
> **Size:** S · **Blast:** cross-module · **Suited:** ergo — standard Review
> **Changelog:** `changelog.d/windows-hidden-children.fixed.md`

## Context

*— ergo, 2026-12-23*

A daemon started without a console (`/remote-control`, `serve-start.ts:126-131`:
`detached: true` + `windowsHide: true`) starts MCP stdio servers without
`windowsHide`. On Windows a console-less parent's console child allocates a NEW
VISIBLE console; an MCP server lives as long as the daemon and waits on piped
stdin, so the window stays open and blank. macOS has no console windows, so the
same child is invisible there.

**Repro** (Windows test PC, 2026-12-23; release v0.15.2 and main
`0.15.2+9fbbddcf6815`, same spawn code; Windows 11, Windows Terminal as default
terminal, Bun 1.4.5). Config with one stdio MCP server, the usual `npx`-shim
shape:

```jsonc
{"mcpServers":{"fake":{"command":"cmd.exe","args":["/c","bun","fake-mcp.ts"]}}}
```

`tentacle.exe --remote-control` in a scratch git project with an isolated
`TENTACLE_CONFIG_DIR`: a NEW Windows Terminal window titled `fake-mcp`, blank
with a cursor, appears and stays open (screenshot in the report). Process tree:

```
tentacle --remote-control            (TUI)
  └ tentacle daemon --host 127.0.0.1 --port 0 --model default
      └ cmd.exe /c bun fake-mcp.ts   + its own conhost   ← the new window
          └ bun fake-mcp.ts
```

With an empty config no window appears (the daemon itself has no console). The
mechanism was isolated: a `detached` process spawning `cmd /c "title X & ping …"`
shows a visible window with `Bun.spawn`/`child_process.spawn` without
`windowsHide`, and none with `windowsHide: true`. The report is at
`.tentacle/tmp/remote-control-win/REPORT.md` (gitignored; the PC address, user
and host name are deliberately not reproduced here).

## Implementation

*— ergo, 2026-12-23*

### Load-bearing assumption

`windowsHide: true` on a `Bun.spawn` options object is honoured on Windows and
ignored on macOS/Linux, so adding it cannot change POSIX behaviour and no
platform branch or `detached`/stdio change is needed. Proven by the report's
`grandchild.ts` probe (visible without, invisible with) and by Bun's documented
`windowsHide` option.

### Preconditions

- The daemon is the console-less process: `serve-start.ts:126-131` spawns it
  `detached: true, windowsHide: true`.
- Every caller below can import `@tentacle/core` without a new cycle: `mcp`,
  `cli`, `agent` and `config` already depend on it (`packages/*/package.json`);
  `core` depends only on `protocol` and `zod`.
- `exec/host-execution.ts:580`, `exec/win-job.ts:292`,
  `cli/browser-install.ts:84` and `cli/serve-start.ts:130` already pass
  `windowsHide`; they are the pattern, not the change.

### Design

One pure options builder in the lowest shared package, `core/src/spawn.ts`:
`withHiddenWindow(options)` returns `{ ...options, windowsHide: true }` (a `const`
type parameter preserves the literal `"pipe"` types Bun's overloads need). Every
daemon-reachable spawn that lacked it now wraps its options. No `detached`,
stdio, env or argv semantics change.

Audit of `rg "Bun\.spawn|spawn\(" packages/` for daemon reachability:

- Fixed: `mcp/src/transport.ts:32` (MCP stdio), `core/src/git.ts:234` (own git),
  `cli/src/flags.ts:729` (`--token-command` / `--a2a-token-command` /
  `--mcp-token-command`, all through the one `runCommand`),
  `agent/src/harness/process.ts:98` (local harness CLI),
  `agent/src/harness/a2a.ts:82` (A2A token command),
  `config/src/load.ts:869` (`apiKeyCommand`; the daemon loads config with
  `usesModel`, so it runs there), `cli/src/desktop-link.ts:581` (the daemon's
  long-lived desktop helper, spawned by `serve.ts`).
- Not changed, with reason: see the full re-scan in «Fix round 1» (Execution).
  The first version of this list claimed `k8s/*` and `docker/*` are not run by
  the daemon; that was false (`serve.ts:365` registers `workload_shell`, which
  builds the k8s/docker engine host on demand) and is corrected there.

### Files

- `packages/core/src/spawn.ts` (new), exported from `packages/core/src/index.ts`.
- `packages/core/src/git.ts`, `packages/mcp/src/transport.ts`,
  `packages/cli/src/flags.ts`, `packages/cli/src/desktop-link.ts`,
  `packages/agent/src/harness/a2a.ts`, `packages/agent/src/harness/process.ts`,
  `packages/config/src/load.ts` — wrap the spawn options.
- Tests: `packages/core/test/spawn-hidden.test.ts`,
  `packages/mcp/test/transport-spawn.test.ts`,
  `packages/cli/test/windows-hidden-spawn.test.ts`,
  `packages/agent/test/harness-spawn-hidden.test.ts`,
  `packages/config/test/load-spawn-hidden.test.ts`,
  `packages/cli/test/desktop-link.test.ts`, plus
  `scripts/test/support/fake-bun-spawn.ts`.
- `changelog.d/windows-hidden-children.fixed.md`.

### Failure modes

- A missed spawn site: each fixed site has a test asserting the options it hands
  `Bun.spawn`; the audit above is the checklist. A new daemon-reachable spawn
  must add the same assertion.
- Type widening: a plain generic would widen `"pipe"` to `string` and break
  Bun's overloads; the `const` type parameter keeps literals (`bun run
  typecheck` green).
- POSIX behaviour: the flag is inert there; no stdio/detached semantics changed.
- A fake child in tests hides a real spawn failure: the fakes only capture
  options, and the existing real-child suites (`desktop-link`, harness) still
  run.

### Tests

Red-before-green, one assertion per site: `recordBunSpawn` replaces `Bun.spawn`,
the real entry point runs, and the captured options must contain
`windowsHide: true`. All seven site tests were red on the buggy code (the
`windowsHide` assertion), then green after the fix. Non-vacuity: replacing the
helper body with `return { ...options }` turned all seven red again (plus the
pure helper test); restored. The desktop-link test uses the real fixture child
behind a capturing spawner, so it also proves the helper still connects.

## Execution

*— ergo, 2026-12-23*

As-built, in order:

1. Wrote the seven spawn-option regression tests and the fake `Bun.spawn`
   helper; ran them on the buggy code: 7 failures, each on the
   `windowsHide: true` assertion.
2. Added `withHiddenWindow` in `core/src/spawn.ts`, exported it, and wrapped the
   seven spawn sites. `git.ts` needed its own import (it has no imports);
   `desktop-link.ts` gained the `windowsHide: true` member in its `DesktopSpawner`
   options type.
3. Green: 40 tests across the six touched test files. Mutation check: helper
   body `return { ...options }` → 8 failures (7 sites + the pure helper test);
   restored → green.
4. `bun run typecheck` green. `biome check --write` on the touched files (7
   reformatted), then the focused tests again green.
5. Full gate `bun run check` (typecheck → `biome check .` → parallel tests):
   typecheck green, lint `Checked 3939 files … No fixes applied` (0 errors, 0
   warnings), tests `30175 pass / 28 skip / 0 fail`, `359568 expect() calls`,
   `30203 tests across 2096 files`, 90.41 s. The 28 skips are the suite's
   existing platform/opt-in skips; this change adds none.

Drift from Implementation: none. The audit added two sites the report had not
listed (`config/src/load.ts` `apiKeyCommand` and `cli/src/desktop-link.ts`'s
daemon helper); both are daemon-reachable on Windows and are covered.

Live use on the real target: not run by the agent (no Windows host here). The
report's live repro is the before-evidence; the after-check is to rerun its
`task-tui.sh` with the fake-MCP config on the Windows test PC and confirm no
`fake-mcp` window appears while `mcp__fake__*` still connects.

### Fix round 1

*— claude-sonnet-5-5, 2026-12-23*

Addresses Review round 2 (REQUEST-CHANGES). Red-first: each new test failed on
the unwrapped code (docker/k8s on the missing `windowsHide`; the relay test on
a missing injection seam, then on the flag), then green.

Changes:
- `k8s/src/kube-auth.ts` (`runExecPlugin` `Bun.spawnSync`, `runExecPluginAsync`
  `Bun.spawn`) and `docker/src/ssh-dialer.ts` (`DEFAULT_SSH_SPAWNER`, keeps
  `detached: true`) wrapped with `withHiddenWindow`. `k8s/package.json` gained
  `@tentacle/core` (`core` depends only on `protocol` + `zod`: no cycle;
  `bun install` only touched `bun.lock`).
- `cli/src/relay.ts` `spawnRelayProcess`: `windowsHide: true` on the detached
  node `spawn`, plus an injectable `spawnChild` last parameter (default `spawn`)
  so the options are testable.
- Tests: `packages/k8s/test/exec-plugin-hidden.test.ts` (sync + async),
  `packages/docker/test/ssh-dialer.test.ts` (`DEFAULT_SSH_SPAWNER`),
  `packages/cli/test/relay-spawn-hidden.test.ts`; `fakeChild` gained
  `signalCode: null` (the async exec plugin reads it).
- Non-vacuity: helper body → `return { ...options }`: the 3 helper-based tests
  (k8s sync, k8s async, ssh) fail; removing `windowsHide: true` from the relay
  spawn: the relay test fails. Restored.

**Re-scan** (`rg` of every `Bun.spawn`/`spawnSync`/`spawn`/`execFile` in
`packages/` + `apps/`, non-test). W = wrapped/hidden; the daemon is console-less
on Windows, the TUI/CLI have a console.

| Site | Runs where | Verdict |
|---|---|---|
| `mcp/transport.ts:32`, `core/git.ts:234`, `cli/flags.ts:729`, `agent/harness/process.ts:98`, `agent/harness/a2a.ts:82`, `config/load.ts:869`, `cli/desktop-link.ts:383` | daemon | W (round 0) |
| `k8s/kube-auth.ts:79,108` | daemon via `workload_shell` (`serve.ts:365`) | W (this round) |
| `docker/ssh-dialer.ts:76` | daemon via `workload_shell`, long-lived | W (this round) |
| `cli/relay.ts:833` | `run --detach`, started from the TUI, detached | W (this round) |
| `exec/host-execution.ts:569`, `exec/win-job.ts:287`, `cli/browser-install.ts:79`, `cli/serve-start.ts:126` | daemon/CLI | already `windowsHide` |
| `k8s/pod-cleanup.ts:168,201`, `docker/container-cleanup.ts:92,105` | exit net of `run`, detached child spawned by the CLI/TUI (console parent) | NOT wrapped: not the daemon, and their option types/tests pin `{detached, stdio}` exactly. Same class as the relay on Windows (a detached bun child may allocate a console): candidate follow-up, not done here |
| `cli/pod-resident.ts:528` | inside the pod (`setsid`, Linux) | not Windows |
| `tools/heic-child.ts:84`, `tools/heic-convert*.ts` | heic: darwin/linux only (`undefined` on Windows) | not Windows |
| `daemon/device-store.ts:796`, `cli/ps-cmd.ts:327`, `cli/run-state.ts:392` (`ps`) | POSIX-only | not Windows |
| `cli/keep-awake.ts`, `cli/voice-cmd.ts`, `cli/desktop-cmd.ts`, `cli/browser-link.ts` (`open`), `cli/browser-status.ts` (`pgrep`), `cli/connect-keys.ts` (`security`, Keychain) | macOS-only helpers | not Windows |
| `cli/update.ts:168` (`--version` of the new binary) | the `update` command, foreground in a console | not wrapped: has a console |
| `tui/clipboard.ts`, `tui/os-open.ts`, `tui/voice-spawn.ts`, `tui/useVoice.ts` | the TUI process (console) | not wrapped: has a console |
| `tools/pdf/extract.ts:231` | a Worker, not a process | n/a |
| `apps/mobile/e2e/*` | dev/e2e tooling on the owner's Mac | n/a |

Gate: `bun run check` green — typecheck green, `biome check .` no fixes/errors/warnings, tests `30179 pass / 28 skip / 0 fail`, `359576 expect()`, `30207 tests / 2098 files`, 90.43 s (+4 tests vs round 0, no new skip).

Live use: still not run by the agent (no Windows host); the `workload_shell` and `run --detach` paths are unverified on a real Windows desktop.

## Review

### Review — round 2

*— claude-opus-5-5, 2026-12-23 (fresh context; same model as the previous
reviewer, a different family from the executor)*

**VERDICT: APPROVE.** Fix round 1 closes finding 1 of the previous round, and
the nit is fixed (the fragment now ends in a newline).

**Gate (re-run):** `bun run check` exit 0. Typecheck green, `biome check .`
3941 files with no fixes, tests `30179 pass / 28 skip / 0 fail`, `359576
expect()`, `30207 tests / 2098 files`, 90.22 s. These match Execution. The new
test files contain no skips. No `bun test` process is left, the tree is clean,
and `main..HEAD` has no trailers.

**Red-first / mutation (re-run):** with `kube-auth.ts` and `ssh-dialer.ts` reset
to `a1d72cfe4` and `windowsHide` removed from `relay.ts`, the 4 new tests fail
(k8s sync, k8s async, ssh, relay) and the other 24 pass. With the helper mutated
to `return { ...options }`, the 3 helper-based tests fail. After restoring,
`git status` is clean.

**Premise table**

| Premise | Verdict |
|---|---|
| `kube-auth.ts:79,108` and `ssh-dialer.ts:76` are wrapped | TRUE |
| `k8s` → `core` adds no cycle (`core` depends only on `protocol` and `zod`; nothing in core/transport/protocol imports k8s) | TRUE |
| `relay.ts` relay spawn has `detached` + `windowsHide`, with an injectable seam | TRUE (the call is now at `:838`, not `:833`) |
| Re-scan table is complete | TRUE: my `rg` of `Bun.spawn`/`spawn`/`spawnSync`/`execFile`/`child_process` imports in `packages`+`apps` (non-test) finds no site missing from it. `apps/mobile/assets/diagram/renderer.html` matches are WebView JS, n/a |
| `workload_shell` never reaches the cleanup nets | TRUE: `workload-shell-backend.ts` never calls `removeBestEffort` |

**Attacks tried**

1. A full spawn inventory re-scan, including aliased spawners and `node:child_process` imports. No site is missed.
2. The `run --detach --rm` relay is console-less and fires `armExitNet` → `removeBestEffort` → `pod-cleanup.ts:201` / `container-cleanup.ts:105` (`engine-runtime.ts:450-465`). Those spawns lack `windowsHide`. They are `detached`, which libuv maps to `DETACHED_PROCESS` (no console at all), and the delete child's own console grandchildren (exec plugin, ssh) are now wrapped. So I expect no window. This is not verified live → **nit**: the table's reason for those rows ("console parent") is wrong for the relay. The real reason is `detached`.
3. Cycle and type widening through the new k8s import: typecheck green, no cycle.
4. Fake-child vacuity: `signalCode: null` is the only change to `fakeChild`, and existing users are unaffected (gate green).

**What holds:** all 4 new sites, their tests, the doc inventory and the gate.
Not verified live: `workload_shell` and `run --detach` on Windows, as declared.

**How the executor behaved:** precise and honest. The red-first and mutation
claims reproduce exactly, the gate numbers match to the test, and the false
premise was corrected openly. Only weakness: one row of the reasoning was
inferred rather than traced (attack 2).

### Round 2 — fresh-context adversarial review

*— claude-opus-5-5, 2026-12-23 (different model family from the executor)*

**VERDICT: REQUEST-CHANGES.** The fix is correct and proven live for the
reported site (MCP stdio), but the audit missed daemon-reachable spawns on
Windows, so the task's own claim ("every daemon-reachable spawn") is false.

**Findings**

1. **Missed sites: `workload_shell` on a `serve` daemon.** `serve.ts:365`
   registers `LaptopWorkloadShellBackend` in the daemon, which builds the
   k8s/docker engine host on demand (`workload-shell-backend.ts:1-16`). That
   reaches, without `windowsHide`:
   - `k8s/src/kube-auth.ts:78` (`Bun.spawnSync`) and `:104` (`Bun.spawn`) — the
     kubeconfig exec credential plugin (`kubelogin`, `gke-gcloud-auth-plugin`,
     `aws eks get-token`: console programs; the file is explicitly
     win32-aware, feat/windows-k8s). Effect: a console window flashes on every
     token fetch from the console-less daemon.
   - `docker/src/ssh-dialer.ts:76` — `ssh … dial-stdio` for an `ssh://`
     docker endpoint (`engine-dialer.ts:13`), a long-lived console child: the
     same persistent blank window as the reported MCP bug.
   The Implementation's "`k8s/*`, `docker/*` … are CLI/engine paths the daemon
   does not run" is a **false premise**. Fix: wrap the three options with
   `withHiddenWindow` (`docker` already depends on `@tentacle/core`; `k8s` does
   not — add the dependency, no cycle: `core` depends only on `protocol`+`zod`),
   with one red-first options test each, and correct the audit text.
2. (nit) `changelog.d/windows-hidden-children.fixed.md` has no trailing newline.

Out of scope, noted only: `cli/src/relay.ts:833` (`run --detach` relay, node
`spawn` with `detached: true`, no `windowsHide`) is launched from a console
TUI, not the daemon; on Windows a detached node-style child gets its own
console — worth a separate check if `run --detach` is supported there.

**Gate (re-run by the reviewer):** `bun run check` exit 0 — typecheck green;
`biome check .` 3939 files, no fixes; tests `30175 pass / 28 skip / 0 fail`,
`359568 expect()`, `30203 tests / 2096 files`, 90.66 s. New test files contain
no skips. No `bun test` process left. Tree clean; commit `a1d72cfe4` has no
trailers.

**Red-first / mutation (re-run):** the 6 touched test files: green 40/0. Site
sources reset to `main` → 7 fail (exactly the 7 site tests). Helper mutated to
`return { ...options }` → 8 fail (7 sites + pure helper test). Restored,
`git status` clean.

**Premise table**

| Premise | Verdict |
|---|---|
| Symptom: `--remote-control` + `cmd /c bun fake-mcp.ts` MCP opens a `fake-mcp` window (release v0.15.2) | TRUE — re-run live (below) |
| `serve-start.ts:126-131` spawns the daemon `detached` + `windowsHide` | TRUE |
| `mcp`, `cli`, `agent`, `config` already depend on `@tentacle/core`; `core` → `protocol`, `zod` only | TRUE (no cycle) |
| `exec/host-execution.ts`, `exec/win-job.ts`, `cli/browser-install.ts` already pass `windowsHide` | TRUE |
| `daemon/device-store.ts:796` POSIX-only; `heic-*` not on Windows; `pdf/extract.ts` is a Worker | TRUE |
| `k8s/*`, `docker/*` not run by the daemon | **FALSE** (finding 1) |

**Live use (Windows test PC, Windows 11 + Windows Terminal, Bun 1.4.5).**
`TARGET=bun-windows-x64 bun run compile` on this branch (`0.15.2+b89e2fc65493`,
the release's `scripts/build.ts` path). Same repro as the report: scheduled
task with interactive logon in the desktop session, isolated
`TENTACLE_CONFIG_DIR`, scratch git project, config
`{"mcpServers":{"fake":{"command":"cmd.exe","args":["/c","bun","<dir>\\fake-mcp.ts"]}}}`,
`tentacle.exe --remote-control`, 25 s, then EnumWindows + screenshot +
process tree.
- Control, release v0.15.2: visible windows include `WindowsTerminal  fake-mcp`
  (screenshot: blank `fake-mcp` tab); tree `daemon → cmd.exe /c bun fake-mcp.ts
  (+conhost) → bun`, plus an extra `OpenConsole.exe`. **Reproduced.**
- This branch: same tree (`daemon → cmd.exe → bun fake-mcp.ts`, hidden
  conhost), **no `fake-mcp` window**, no extra `OpenConsole.exe`; the screenshot
  shows only the TUI ("Background service started"). `daemon.log` shows
  `building the MCP hub (1 servers)` and no MCP error. Not proven: that
  `mcp__fake__*` tools were listed (the fake server does not log).
- Clean-up: every started process killed (count 0 after), scheduled task
  unregistered (0 left), work dir deleted.

**Attacks tried**

1. Grep of every `Bun.spawn`/`spawnSync`/node `spawn`/`execFile`/`spawnSync`
   in `packages`+`apps` source, each checked for daemon reachability on
   win32 → finding 1 (3 sites); the rest are TUI/CLI-only, POSIX/macOS-only,
   already hidden, or Workers.
2. `detached`/stdio semantics: the diff only wraps the options object; the
   `detached: true` cast in `harness/process.ts` and the `stderr: logFd` in
   `desktop-link.ts` survive the spread unchanged → holds.
3. Type widening of `"pipe"` literals through the helper → `const T` keeps
   them; typecheck green → holds.
4. Test vacuity (fake `Bun.spawn` returning a fake child): red on `main`
   sources and under mutation → non-vacuous.
5. Privacy: doc and fragment contain no PC address, user or host name → holds
   (the screenshots are not committed: they show the owner's desktop).

**What holds:** the helper, the seven wrapped sites, their tests, the gate, and
the live fix of the reported symptom.

**How the executor behaved:** disciplined and honest — red-first and mutation
claims reproduce exactly, gate numbers match, live use correctly declared as
not run. Weakness: the reachability audit was asserted from file names rather
than traced from `serve.ts`, which is how `workload_shell`'s engine layer was
missed; its own self-review rubber-stamped the audit.

### Round 1 — executor self-review

*— ergo, 2026-12-23*

Adversarial pass:

- The property under test is exactly the one that fixes the bug: the options
  handed to `Bun.spawn` at each daemon-reachable site, not a correlate. The
  mutation check proves the suite is non-vacuous.
- `detached`/stdio/env/argv are untouched; the diff only wraps options. The
  `desktop-link` type change is additive.
- Cross-cutting: no protocol/wire change, no permission/broker path, no
  persistence. The helper lives in `core`, which every caller already depends
  on, so no new dependency edge.
- Residual risk: a future daemon-reachable spawn added without the helper. The
  audit list and per-site tests are the guard; a source-scanning lint rule was
  considered out of scope for this S fix.
- Gate: `bun run check` green — typecheck green, `biome check .` 3939 files
  with no fixes/errors/warnings, `30175 pass / 28 skip / 0 fail` (30203 tests,
  2096 files, 359568 assertions, 90.41 s). No new skip.