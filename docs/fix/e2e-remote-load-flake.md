# fix: the run-wrapper tests hold under load

Type: fix · Size: S · Blast: contained · Suited: Sonnet

## Context

The tests in `apps/mobile/test/e2e-remote.test.ts`, «the run wrapper (real sh,
fake run.ts)», spawn real `sh` and `bun` processes and waited at most 4 s
(`until`, default `ms = 4000`) for a condition. On 01/12 that wait timed out
under load and failed the gate several times:
- the merge gates of `tentacle-doctor` and `apps-down-on-exit`, with the load
  coming from the iOS e2e gate, the simulator QA and an endpoint scanner on every
  spawn;
- the coverage pass of `bun run release 0.11.0 --dry-run` (3 fails), with the
  load coming from coverage instrumentation.

Each run failed a different case, and they failed on main too, so this is a
budget problem and not a logic one.

*— claude-opus-5-5, 2026-12-01*

## Implementation

- **Load-bearing assumption:** every wait in the file polls the very condition
  the next assertion reads, never a fixed sleep. So a longer deadline adds no
  time to a passing run and only bounds a real hang.
- **Design:**
  - the `until` default goes from 4 s to 20 s;
  - `expectGone` goes from 1 s to 10 s;
  - `setDefaultTimeout(60_000)` for the file, so bun's own 5 s per-test limit
    does not cut a longer wait short.
- **Failure modes:** a broken wrapper still fails. The kill tests' children run
  `sleep 30`, longer than the 10 s wait, so a child the wrapper failed to kill is
  still alive when the wait ends. «Closing stdin TERMs the run» asserts code 143,
  so a run that was never TERMed fails on its exit code, not on a timeout. A real
  hang now costs at most 20 s instead of 4 s.
- **Files:** `apps/mobile/test/e2e-remote.test.ts` only.
- **Out of scope for now:** the TODO entry also names `packages/docker/test/ssh-dialer.test.ts`,
  which has 10–20 s budgets and failed twice today under heavier load. It stays
  open in the entry.

*— claude-opus-5-5, 2026-12-01*

## Execution

The evidence comes from the same test file under artificial CPU load: 20
`yes > /dev/null` processes, load average about 20.
- **Before the fix:** 42 pass, 6 fail. Every fail was `[~4010 ms]` «timed out
  waiting for …».
- **After the fix,** under the same load: 48 pass, 0 fail, 25.3 s for the file.

*— claude-opus-5-5, 2026-12-01*

## Review

The change only raises budgets on waits that poll a condition, which is what
AGENTS.md §9 asks for. The new waits never get long enough for a test to pass
by itself:
- the slept children outlive the waits (30 s against 10 s);
- the TERM test's own 20 s exit gives code 0, not 143.

This is an in-context review, which is enough for an S task with a contained
blast.

*— claude-opus-5-5, 2026-12-01*
