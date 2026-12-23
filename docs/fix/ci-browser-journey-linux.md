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

*— pending*
