# fix/ci-browser-journey-linux — the browser-asks worker journey test fails on Linux

> **Status:** execution
> **Branch:** `fix/ci-browser-journey-linux`
> **Size:** S · **Blast:** contained · **Suited:** a weaker model, standard Review
> **Changelog:** none (test-only)

## Context

*— claude-sonnet-5-5, 2026-12-23*

CI `test` run 51287717601 (23/12): `packages/cli/test/browser-asks-worker-journey.test.tsx` fails on
Linux, 2× `(fail) (unnamed)` (`beforeAll` + `afterAll`). Cause (`.tentacle/tmp/ci-red/REPORT.md` §2a):
`beforeAll` calls `installBrowser` (test:220); on Linux `browserTargets`
(`packages/cli/src/browser-install.ts:211-222`) marks a browser `present` only if its profile
root exists, and `installBrowser` throws `BrowserInstallError: no supported browser found`
(`:296`). The test-env guard points `XDG_CONFIG_HOME` at an empty dir
(`scripts/test-env-guard.ts:142`). On macOS the target is `present: true` unconditionally
(`:205-209`), so it passes on the laptop. `afterAll` then dies on `hub.stop` (hub never set).
Test-only fix: no product change (the product rule «we never create a browser's profile root» is right).

**Repro (RED).** No Linux container was available (Docker daemon down, no podman machine), so the
platform is forced on the mac: preload `Object.defineProperty(process, "platform", {value: "linux"})`.

```
bun test --preload .tentacle/tmp/ci-browser-journey-linux/force-linux.ts packages/cli/test/browser-asks-worker-journey.test.tsx
BrowserInstallError: no supported browser found (looked for /tmp/tentacle-test-home-…/config/google-chrome, …)
  at browser-asks-worker-journey.test.tsx:220:3        (fail) (unnamed)
TypeError: undefined is not an object (evaluating 'hub.stop')   (fail) (unnamed)
 0 pass · 2 fail
```
Same two errors as the CI log. Without the preload (macOS): `3 pass 0 fail`.

## Implementation

*— claude-sonnet-5-5, 2026-12-23*

- **Assumption:** on Linux the only gate is the profile root existing (`browser-install.ts:226-228`).
- **Design:** in `beforeAll`, on Linux only, `mkdir -p $XDG_CONFIG_HOME/google-chrome` (what a Chrome that
  has run once leaves) before `installBrowser`; the real platform path runs, no `platform:` override
  (the worker's own manifest lookup would still read the Linux path). `afterAll`: `hub?.stop()`,
  `server?.stop(true)`, so a setup failure reports once, with its cause.
- **Files:** `packages/cli/test/browser-asks-worker-journey.test.tsx`.
- **Failure modes:** none new; macOS path untouched.

## Execution

*— claude-sonnet-5-5, 2026-12-23*

Edited the test as above. With the forced-linux preload `beforeAll` now passes (`1 pass`), the
`BrowserInstallError` and the `hub.stop` TypeError are gone. The other 2 tests still fail under
the forced platform on the mac: expected artifact — the hub/native-host probes
(`browser-status.ts` `probeHub(configDir, process.platform)`, Linux socket semantics) cannot behave
as on a real Linux kernel. So the full Linux green is **unverified locally**: verify on the CI
Linux job of this branch. macOS: `3 pass 0 fail`.

Scan of the other new tests (browser-asks-simplify, desktop-browser-capability-groups,
windows-hidden-children): the same 23/12 Linux run failed only this file (+ the Bun-runtime flaky
spawn tests, `fix/ci-flaky-linux-spawn`), so no other test of those tasks shows the platform
assumption on Linux; the other `installBrowser` callers (`browser-install`, `browser-setup`,
`desktop-page-hosts`) pass an explicit `platform`/`env` or build their own profile dirs.

Gate: `bun run check` EXIT 0 — typecheck clean, biome 3941 files no issues, tests 30179 pass, 28 skip (opt-in), 0 fail (2098 files).

## Review

*— claude-opus-5-5 (fresh context; a different model family from the executor), 2026-12-23*

**Verdict: APPROVE-WITH-NITS.** It is a test-only change and it does not weaken the
journey. The real worker, hub and fake extension still run, and no assertion changed.
The one open condition: this branch is not pushed (there is no CI run, Docker and podman
are down), so the real-Linux green still has to be seen on the CI `test` job after the push.

**Gate (re-run by the reviewer).** The first run, at load average 31 from other sessions, gave
EXIT 1: 30170 pass / 28 skip / 9 fail, in `args.test.ts` and `connect-model-error.test.ts`.
Neither file is touched by this diff, and together they pass alone (32 pass, 0 fail), so these
are load flakes. The second run gave EXIT 0: typecheck clean, biome 3941 files with no issues,
**30179 pass / 28 skip (opt-in) / 0 fail, 30207 tests, 2098 files**. That matches Execution.

**Premises.**
| Premise | Verdict |
|---|---|
| Symptom: on Linux `installBrowser` throws and `afterAll` hits `hub.stop` | TRUE. `main`'s test under the forced-linux preload gives `BrowserInstallError: no supported browser found` + `TypeError … hub.stop`, 0 pass / 2 fail |
| Linux `present` = profile root exists (`browser-install.ts:211-223`) | TRUE |
| macOS `present: true` unconditionally (`:205-209`) | TRUE |
| Guard sets `XDG_CONFIG_HOME` (`test-env-guard.ts:142`) | TRUE |
| Residual forced-linux failures come from «Linux socket semantics» | **FALSE**, see finding 2 |

**Mutation / red.** The red is the fix reverted: `main`'s test → 0/2 under forced linux. The
branch → `beforeAll` passes. Non-vacuity of the journey's other 2 tests on the Linux install
path: a temporary second `installBrowser({…, platform: "darwin"})` → **3 pass / 0 fail** under
forced linux. Reverted, and `git status` is clean.

**Findings.**
1. (nit) `browser-asks-worker-journey.test.tsx:223-226` rebuilds the path by hand. It reads
   `XDG_CONFIG_HOME ?? ~/.config`, but the product reads `CHROME_CONFIG_HOME` first
   (`browser-install.ts:175-178`). The guard does not strip `CHROME_CONFIG_HOME`, so on a runner
   that sets it the mkdir lands in the wrong place and the test goes red again.
   `desktop-page-hosts.test.ts:192-195` uses `browserTargets(at)[0].dir`, the single source of
   truth. Prefer that.
2. (doc) The Execution text blames the 2 residual forced-platform failures on the hub probe and
   socket semantics. They actually come from the in-process **Worker**, which does not inherit
   the preload's `process.platform`. It looks for the macOS manifest and does not offer the
   browser group. The «artifact» conclusion stands, and the evidence is the 3/3 above.

**Attacks tried.**
(a) Forced-linux red/green: confirmed.
(b) Cause of the residual failures: found finding 2.
(c) A wrong path from `CHROME_CONFIG_HOME`: found finding 1.
(d) Does `hub?.stop()` hide a setup failure? No: the `beforeAll` error is still reported, once.
(e) Other `installBrowser`/`browserOffer` callers (`browser-install`, `browser-setup`,
`browser-tools-need-extension`, `desktop-page-hosts`, `browser-install-windows`): all pass an
explicit `platform`/`env` or create the profile dir. No other test makes this assumption.
(f) Product code: unchanged (the diff is 1 test + this doc).
(g) Commits: no trailers.

**Executor.** It was honest about what it left unverified on real Linux. The only part it got
wrong is its explanation of the residual failures.
