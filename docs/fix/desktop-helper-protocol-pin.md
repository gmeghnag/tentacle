# fix: every helper protocol pin follows DESKTOP_HELPER_PROTOCOL

Type: fix · Size: S · Blast: contained · Suited: any

## Context

The v0.11.0 tag build failed in `tentacle-desktop-darwin`, at «Check slices,
signature and smoke», with `unexpected protocol: tentacle-desktop 0.11.0 protocol 2`.
The helper moved to protocol 2 (`packages/tools/src/desktop-wire.ts:29`), but two
places still pinned 1:
- `.github/workflows/build.yml:159`, the macOS smoke, so the release job was
  skipped;
- `scripts/install.sh:139`, the «kept» case, so an up-to-date helper was never
  kept. It was replaced on every install, and a replaced ad-hoc-signed helper
  loses its two TCC grants.

The Windows smoke and `install.ps1` already said 2.

*— claude-opus-5-5, 2026-12-01*

## Implementation

- **Fix:** both pins now say 2. The install test's desktop stub reports
  `DESKTOP_HELPER_PROTOCOL` instead of a literal.
- **Test:** `scripts/test/desktop-helper-protocol-pin.test.ts` reads
  `build.yml`, `install.sh` and `install.ps1`, and asserts every helper protocol
  pin equals `DESKTOP_HELPER_PROTOCOL`. It also asserts that each file has at
  least one pin, so the test cannot pass by matching nothing.

*— claude-opus-5-5, 2026-12-01*

## Execution

The new test was red without the fix, at `pin: 1` against 2, and green with it.
`install.test.ts`, `ci-workflow.test.ts` and the new file give 47 pass, 0 fail.

*— claude-opus-5-5, 2026-12-01*

## Review

The next protocol bump now fails the gate instead of the release job. This is
an in-context review, which is enough for an S task with a contained blast.

*— claude-opus-5-5, 2026-12-01*
