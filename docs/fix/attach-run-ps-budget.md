# fix/attach-run-ps-budget — `attach-run.test.ts` cut at 5 s under the parallel gate

> **Status:** done (Review PASS)
> **Branch:** `fix/attach-run-ps-budget`
> **Size:** S · **Blast:** contained (one test file's timeout; no product code) · **Suited:** any model; standard Review
> **Changelog:** none (test-only)

## Context

*— claude-opus-5-5, 2026-12-10*

After `fix/process-tests-parallel-flake` (the 2.47 M-entry temp dir), the full gate was
green twice, but «H15 rm=true, two TUIs» (`packages/cli/test/attach-run.test.ts`) timed
out at the default 5 s in 2 of 6 full `bun run check` runs (logs: the orchestrator's
`flake-gate1.log`, `main-gate3.log`, 10/12). Alone it passes in ~0.49 s; 10 concurrent
runs of the file: 10× green.

**Repro / measurement** (`.tentacle/tmp/h15/`): instrumenting `laptopProc`
(`packages/cli/src/run-state.ts:403-409`) during H15 alone:

```
PS calls 29 ms 381        ← of ~450 ms for the whole test
laptopProc avg ms 13.3    ← one probe, at load average ~15
```

On macOS there is no `/proc`, so each probe is a synchronous `ps` spawn
(`parsePsStat(psLine(pid))`). The rig passes the real `laptopProc` as `procOf`
(`attach-run.test.ts` rig, `held()` and `deps.procOf`). Per-step timing of the two
`finish(true)` calls showed no single timer: the ~450 ms is spread over `runtime.quit`,
the saver drain, the relay probe and the removal, each 40–105 ms of probes. Under the
parallel gate every core is spawning; each `ps` slows ~10×, and 29 of them cross 5 s.

## Implementation

*— claude-opus-5-5, 2026-12-10*

- **Load-bearing assumption:** the cost is bounded (a fixed number of probes per test,
  29 for H15), so a budget sized to it cannot hide a growing cost the way a timeout did for
  the temp-dir class. Proven by the count above (same count every run: the path is
  deterministic).
- **Design:** `setDefaultTimeout(30_000)` at the top of `attach-run.test.ts`, with the
  measurement in a comment. Precedent: `packages/docker/test/npipe-engine.test.ts:22`,
  `ssh-dialer.test.ts`. No product change: making `laptopProc` cheaper (no `ps` for a live
  pid's start time) is a product question, not this flake.
- **Rejected:** a fake `procOf` in the rig (the 63 tests pin REAL liveness, e.g. the killed
  sleeper at `:1298`); a sleep or retry (AGENTS §9).
- **Failure modes:** a real hang now fails at 30 s instead of 5 s (slower signal, same red).
- **Tests:** no new test; the proof is the gate under load (below).

## Execution

*— claude-opus-5-5, 2026-12-10*

As planned, one edit. Gate: see the merge.

## Review

*— claude-opus-5-5, 2026-12-10 (orchestrator, in-context; contained)*

**Verdict: PASS.** The measured property (29 synchronous `ps` probes, 85 % of the test's
time) explains the 5 s cut under load; the change is the file's budget only, sized to
bounded work, with precedent. Not done: a cheaper `laptopProc` on macOS (`kill(pid, 0)`
before `ps`) — a separate product idea, not filed.
