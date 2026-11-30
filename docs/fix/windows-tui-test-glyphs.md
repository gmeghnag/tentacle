# fix/windows-tui-test-glyphs — TUI tests render the Unicode glyph set on every host

> **Status:** done (pending review)
> **Branch:** `fix/windows-tui-test-glyphs`
> **Type:** fix · **Size:** S · **Blast:** contained · **Suited:** any
> **Changelog:** none (test-only)

## Context

*— claude-sonnet-5-5, 2026-11-30*

Since windows-tui-keys (cbe0fa74) `packages/tui/src/glyphs.ts:43` returns the ASCII set on `win32` when `WT_SESSION` is unset. The TUI tests assert the Unicode glyphs, so the native runner (ssh, no `WT_SESSION`) fails them. The product behaviour is right; only the tests were host-dependent.

**Repro** (Windows PC, PowerShell 5.1, `WT_SESSION` removed, each `packages/tui/test` file in its own `bun test` process, counts summed), 2026-11-30, on main e6270f95:

```
TOTAL pass=3277 fail=96     (input-view, mcp-panel, sessions-panel, skills-panel, ... "Expected "› " Received "> "")
```

## Implementation

*— claude-sonnet-5-5, 2026-11-30*

### Load-bearing assumption
`glyphs()` reads `process.env` at call time when no override is set (`glyphs.ts:57-59`), so setting `WT_SESSION` before any test loads is enough.

### Preconditions
`bunfig.toml` preloads `scripts/test-preload.ts` → `applyTestEnvGuard` (`scripts/test-env-guard.ts`) before every file, which already normalises the env for tests.

### Design
The env guard sets `WT_SESSION="tentacle-test-guard"`: the smallest seam (one line, applies to all TUI tests, no per-file edits). `glyphs.test.tsx` pins the ASCII fallback with `setGlyphHost({platform:"win32", env:{}})` and `glyphSet()` tables, which never read the process env, so win32-without-WT → ASCII is still proven.

### Files
`scripts/test-env-guard.ts`, `packages/cli/test/test-env-guard.test.ts` (new test), `packages/tui/test/glyphs.test.tsx` (path-separator fix in the scan non-vacuity assert).

### Failure modes
A real user `WT_SESSION` is overwritten in tests only (intended). Tests that want ASCII use `setGlyphHost`.

### Tests
`test-env-guard.test.ts`: the guard sets a truthy `WT_SESSION` whether it was unset, empty or set; and a win32 host built from `process.env` yields `UNICODE_GLYPHS`. Red: with the guard line removed it fails on Mac (1 fail); green with it.

## Execution

*— claude-sonnet-5-5, 2026-11-30*

Done as planned. Native, no `WT_SESSION`, same method as the repro:

| | pass | fail |
|---|---|---|
| red (main e6270f95) | 3277 | 96 |
| green (guard commit) | 3368 | 5 |

The 5 left, triaged (all test-only, none about glyphs):
- `glyphs.test.tsx` "scan is not vacuous": `Bun.Glob` returns `\` paths on win32, `endsWith("components/StatusBar.tsx")` misses → fixed here (normalise separators); passes on Mac, expected 0 natively.
- `attach-connect.e2e` T9: the pasted PNG path is a Windows path (`C:\...\shot.png` is not turned into `[image: shot.png]`) — a path-handling question, not fixed here.
- `connect-functest-a` A and `connect-functest-b` B: shell-job drawer/pill; they spawn `sh` (shell tool is W3) — candidates for `posixOnly`, not changed here.
- `app-panels-structure`: chart artifact line `━━ deals  min €11.8k` not in the frame natively (artifact render/width on win32) — not diagnosed.

Gate: see Review.

## Review

*— claude-sonnet-5-5, 2026-11-30*

Self-review only (XS/contained). Non-vacuity: red/green shown above (native 96→5; guard test fails without the line). Unverified: the final native count after the glyphs.test.tsx separator fix (expected 4) — re-run recorded in the report.
