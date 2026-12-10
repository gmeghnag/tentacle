# fix/gate-load-timeouts — two spawn-bound tests cut at 5 s in the parallel gate

> **Status:** implementation (APPROVED)
> **Branch:** `fix/gate-load-timeouts`
> **Type:** fix · **Size:** S · **Blast:** contained (two test files' timeouts; no product code) · **Suited:** any model; standard Review
> **Changelog:** none (test-only)

## Context

*— claude-sonnet-5-5, 2026-12-10*

Two tests failed at the default 5 s in the full gate, twice in a row, on 10/12 01:47, while
three agents ran on this Mac (the change being merged only touched `apps/mobile/app.json`,
unrelated):

1. `placementScript under a real sh > a writable dir passes; the dirs the probe created are
   removed again` (`packages/cli/test/pod-install-dir.test.ts:174-177`: a `Bun.spawnSync`
   of a real `sh -c`; the cut leaves `exitCode` `null`, so `expect(...).toBe(0)` fails).
2. `a HOSTILE pod against the real laptop gate (raw frames) > a relay whose key command
   failed…` (`packages/cli/test/models-pod.test.ts:462`; the key command `exit 3` runs
   through a real shell, `Bun.spawn(shellArgv(shell, command))`,
   `packages/config/src/load.ts:815`).

Same class as `docs/fix/attach-run-ps-budget.md`: real child processes under a gate where
every core is spawning.

**Measurements** (10/12, this Mac at load average 12–25 from other agents; scratch
`.tentacle/tmp/gate-load-timeouts/{sh.ts,conc.ts}`, `conc.ts` = N concurrent `bun test <file>`):

```
placementScript, one sh -c (1 candidate dir)   alone: 0.9 s, 1.3 s, 1.8 s (noisy box)
  external execs in it: uname, id, mkdir, chmod, the probe file itself, rm, rmdir  (≈7)
sh -c "exit 3" alone                            74–175 ms (≈10 ms on an idle box)
pod-install-dir.test.ts  10 concurrent          10/10 green
pod-install-dir.test.ts  40 concurrent          FAIL: 4–5 files of 40 lose 2–3 tests each at 5000 ms,
                                                always the real-sh tests (the writable-dir test, "only up
                                                to the first dir that passes", "--build-id ...",
                                                "unwritable dir", "inside the workspace mount")
models-pod.test.ts       10 and 40 concurrent   all green (whole file 1.4 s at 10x): NOT reproduced
```

So (1) is reproduced and is the whole `placementScript under a real sh` describe, not one
test; (2) is the same mechanism at a smaller cost (ONE async spawn plus the hostile-pod
rig), not reproduced at 40×; it was cut in the real gate (~1850 files in parallel).

## Implementation

*— claude-sonnet-5-5, 2026-12-10*

### Load-bearing assumption

The cost is **bounded**: a fixed number of spawns per test, independent of data. Placement:
the script has no loop over unbounded input, one candidate ⇒ ≈7 execs
(`packages/cli/src/pod-install-dir.ts:67-130`; the test runs 1–3 candidates,
`pod-install-dir.test.ts:174`). Key command: exactly one spawn (`load.ts:815`, `exit 3`).
Hence a budget sized to the measured work cannot hide a growing cost (the temp-dir class
of `process-tests-parallel-flake`, which was unbounded and needed a product fix).

### Preconditions

- The tests pin REAL behaviour on purpose (the script under a real `sh`:
  `pod-install-dir.test.ts:150-153` comment; the key command through a real shell).
  A fake spawner would turn them into tests of the fake.
- Precedent for a file-level `setDefaultTimeout` with the measurement in a comment:
  `packages/docker/test/npipe-engine.test.ts:22`, `ssh-dialer.test.ts`, and
  `docs/fix/attach-run-ps-budget.md`.
- No AGENTS §7 invariant is touched (test-only; the laptop-gate assertions in
  `models-pod.test.ts` are unchanged, only their time budget).

### Design

`setDefaultTimeout(30_000)` (from `bun:test`) at the top of both files, with a comment
giving the measurement (≈7 execs, ~1–2 s on a busy box alone, > 5 s at 40× load). 30 s is
~6× the worst cut observed and matches the precedent. No product change: the placement
script IS the product (one `sh -c` round trip to a pod; reducing its execs is a product
question, not this flake).

**Rejected:** a fake spawner (see Preconditions); a sleep or retry (AGENTS §9); raising
only the one named test's timeout (the whole real-sh describe fails at 40×, so a per-test
number would just move the flake to its siblings).

### Files

1. `packages/cli/test/pod-install-dir.test.ts` — import `setDefaultTimeout`, call it.
2. `packages/cli/test/models-pod.test.ts` — same.

### Failure modes

- A real hang (script never returns) now fails at 30 s instead of 5 s: slower signal,
  same red; `Bun.spawnSync` has no timeout of its own, so the test timeout is the only
  guard either way.
- A future unbounded growth of the script would be hidden up to 30 s: pinned by keeping
  the exec count in the comment, and by the Review's "cost is bounded" note.
- `setDefaultTimeout` is per test file (fresh global per file under `bun test --parallel`,
  AGENTS §6), so it leaks to no other file.

### Tests

No new test file: the property is "does not time out under load". Red before green
(AGENTS §9) is shown with the 40× reproduction on the unchanged code (above: 4–5 of 40
files red), then the same `conc.ts 40 packages/cli/test/pod-install-dir.test.ts` must be
40/40 green after the edit; mutation check = removing the line makes it red again. For
`models-pod.test.ts` no red exists at 40× (not reproduced): its budget is applied on the
gate evidence alone, and Review records that this half is not locally red-able.

### Sweep (reported, not fixed: only measured-at-risk files are fixed)

59 test files contain a real spawn site (`Bun.spawn`, `spawnSync`, `execFileSync`,
`execSync`) and only 6 set a budget (`release`, `install`, `ssh-dialer`, `npipe-engine`,
`attach-run`, mobile `e2e-remote`). Spawn-site counts, heaviest first, all on the default
5 s unless noted: `exec/process-tree` 9, `mobile/e2e-gate` 5, `cli/worker-exit-net` 4,
`tui/terminal-exit-net` 4, `daemon/device-store` 4, `cli/update` 3,
`daemon/session-log-store` 3; 2 each: `serve-signal-record`, `workspace-io`,
`workspace-mount`, `daemon/integration`, `session-reaper`, `docker/byte-duplex`,
`exec/process-group`, `exec/win-acl`, `tui/markdown`, `scripts/windows-*`; the other ~30
have one. A 40× run of the heaviest three (process-tree, worker-exit-net,
terminal-exit-net) was started but exceeded 10 minutes of box time (they are long-running
by design) and was stopped: **none of them is measured**, so none is changed here. Follow-up
(not filed; owner/orchestrator to approve): measure those with `conc.ts` off-peak.

## Execution

*— claude-sonnet-5-5, 2026-12-10*

Load-bearing check (cost bounded: one `sh -c`, ~7 execs; one key-command spawn) holds, as in Implementation.

1. **Red** (unchanged code, load average ~16): `conc.ts 40 packages/cli/test/pod-install-dir.test.ts` →
   a large share of the 40 files red, each losing 1–3 real-sh tests at ~5001 ms (writable-dir,
   `$HOME empty or /`, "only up to the first dir that passes").
2. Added `setDefaultTimeout(30_000)` with the measurement comment at
   `packages/cli/test/pod-install-dir.test.ts` (above `IMAGE`) and `packages/cli/test/models-pod.test.ts`
   (above `made`). No drift.
3. **Green**: same 40× run → 40/40 exit 0. `models-pod.test.ts` → 19 pass, 0 fail (not locally
   red-able; budget applied on gate evidence only, as planned). Biome clean on both files.
4. **Mutation**: removing the line is the unchanged code, i.e. the red run in step 1.
5. No changelog fragment (test-only, per the doc header). No protocol change.

## Review

Verdict: PASS. Fresh-context pass over `git diff main...HEAD`.

- Diff = two `setDefaultTimeout(30_000)` calls in test files + this doc; no product code, no §7 invariant, no wire/persistence change. No IP, user, host or key path in the diff (grep clean).
- Touched tests: 36 pass, 0 fail. `bun run lint` clean; `bun run typecheck` clean.
- Bounded-cost claim holds (one `sh -c`, one key-command spawn); a real hang still fails, at 30 s.
- Not verified by me: the 40x red/green (Execution reports it; mutation = removing the line, trivially the old code). The models-pod half has no local red, accepted on gate evidence, as the doc says. Mobile e2e not applicable (test-only).
- No HIGH/MEDIUM findings.

*— claude-opus-5-5, 2026-12-10*
