# fix/desktop-setup-enable — `desktop setup` offers to turn the desktop tools on

> **Status:** execution
> **Branch:** `fix/desktop-setup-enable`
> **Size:** S · **Blast:** contained · **Suited:** any model; standard in-context Review
> **Changelog:** `changelog.d/desktop-setup-enable.changed.md`

## Context

*— claude-sonnet-5-5, 2026-12-26*

After a fresh install + `tentacle desktop setup` with all grants, the `desktop_*` tools are NOT offered: `desktopDefaultOff` (`packages/core/src/tool-groups.ts:93-98`, applied at `packages/cli/src/wiring.ts:1717`) keeps the group off unless `tools.enabled` names `desktop`. Setup never says so (`desktop-setup-view.ts:19`) and `key-docs.ts` did not list `desktop`/`browser` among the `tools.enabled` groups. Evidence: `.tentacle/tmp/desktop-fresh-signing/REPORT.md` Q1 (27 tools with `tools.enabled.desktop: true`, 16 without).

**Owner decision 26/12 (binding):** keep the tools OFF by default; at the end of a successful `desktop setup` (macOS and Windows, also on the already-set-up path while still off) ask `Turn on the desktop tools? [y/N]`; yes → write `tools.enabled.desktop = true` through the comment-preserving config editor and say a new session / restarted daemon picks it up; no/empty/EOF → write nothing, print the command; `--yes` = yes; no TTY → never write, print the command; already enabled → do not ask. `desktop status` gains one line.

**Repro (before):** `tentacle desktop setup` / `status` on a ready helper print no word about the switch; `bun test packages/cli/test/desktop-enable.test.ts` on the old `desktop-cmd.ts`: 3 pass / 14 fail (assertions).

## Implementation

*— claude-sonnet-5-5, 2026-12-26*

**Load-bearing assumption:** the write goes through `runConfig` (the editor behind `tentacle config set`, `config-run.ts:1029`, validate-before-write, atomic, comments kept) — no second writer.

**Design.**
- New `packages/cli/src/desktop-enable.ts`: `desktopToolsOn`, `desktopEnableTarget`, `enableDesktopTools` (calls `runConfig` `set tools.enabled.desktop true`), `desktopEnableCommand`.
- `desktopCommand` (`desktop-cmd.ts`) gets `configPath`, `profile`, `toolsEnabled` (effective, profile merged), `configFs`. `offerEnable` runs after a successful setup on the three success paths (already set up, Windows guide, macOS wait). `status` prints `desktop tools: on` / `off — turn them on with: <cmd>`.
- `--yes` answers yes **even without a terminal** (explicit consent); without `--yes`, no `ask` (main supplies one only on a terminal) → never writes.
- **Where the key goes with profiles:** TOP LEVEL by default. The helper and the daemon belong to the machine, a daemon may start without the profile, and a profile's map merges per key over the base's, so a top-level `true` serves every profile. Only when the ACTIVE profile's own `tools.enabled` already names `desktop` (e.g. `false`) would the top level be shadowed, so the edit goes into `profiles.<p>.tools.enabled.desktop` (and the printed command carries `--profile <p>`). Already enabled = the effective `tools.enabled.desktop === true` (top level or active profile).
- `key-docs.ts` `tools.enabled`: adds `desktop` and `browser` groups. `docs:config` regenerated: the table was already up to date (it holds summaries only).

**Files:** `packages/cli/src/desktop-enable.ts` (new), `desktop-cmd.ts`, `main.ts` (wiring), `packages/config/src/key-docs.ts`, `packages/cli/test/desktop-enable.test.ts` (new), changelog fragment.

**Failure modes:** editor refuses (bad JSON, unwritable) → nothing written, error + command on stderr, exit stays 0 (setup itself succeeded); ask throws/EOF → no; file missing → created by the editor; setup not successful → no question.

**Tests:** `desktop-enable.test.ts`: yes (comments kept, top level), no / empty / EOF, `--yes`, no-ask, already enabled, already-set-up path, Windows, profile override vs plain profile, no file, refused config, failed setup, status on/off/no side effects.

## Execution

*— claude-sonnet-5-5, 2026-12-26*

1. Wrote the tests; ran on the old `desktop-cmd.ts` (`git checkout`): **3 pass / 14 fail**, all assertion failures (missing substring / file unchanged). With the change: **17 pass / 0 fail**.
2. Non-vacuity by mutation (each → red, then reverted): answer ignored (always yes) → 3 fail (no/empty/EOF); effective-on check removed → 1 fail; profile targeting removed → 1 fail; no-ask treated as yes → 1 fail.
3. Before/after output of status: before, no line; after, `desktop tools: off — turn them on with: tentacle config set tools.enabled.desktop true`.
4. Never run against the real HOME/config: tests use temp dirs and injected probe/ask; no TCC, no windows.
5. Gate in this worktree: `bun run lint` clean; `tsc --noEmit` shows no error in touched files (the rest is env noise: this worktree was installed with `--filter '!@tentacle/mobile'`, so `apps/mobile`/`apps/web` deps and some DOM types are missing); `bun run test`: 25823 pass / 29 skip, the 294 fails + 291 errors are ALL `Cannot find module/package` in `apps/mobile`, `apps/web`, `scripts/test/mockup-kit*` (missing deps), none in `packages/*`. Not a fully green `bun run check`: re-run it where mobile deps are installed.

Live use on the real target: not done (needs the owner's Mac with grants); task stays in `execution`.

## Review

*— claude-sonnet-5-5 (same model family as the executor: shared blind spots possible; fresh context), 2026-12-26*

**VERDICT: APPROVE**

Findings (none blocking):
1. (nit) `desktop-cmd.ts` `finish`: the `desktop tools:` line is printed only for `status`; setup prints the offer line instead. Intended, just noting that the line is absent from the setup output.
2. (nit) Gate not fully green in this worktree (env: mobile/web deps missing) — see counts; re-run where installed. Live use on a real Mac with grants still pending → task stays in `execution`.

**Gate:** `bun run lint` clean (4057 files). `tsc --noEmit`: no error in touched files (only env noise: `BufferSource`/mobile deps). `bun run test`: 26146 tests / 2163 files, 29 skip, 294 fail + 291 errors, none under `packages/*` (same as Execution; all missing-module in apps/mobile, apps/web, mockup-kit). `desktop-enable.test.ts`: 17 pass.

**Mutations (each reverted, `desktop-cmd.ts` hash identical afterwards):** answer always yes → 3 fail; offer also after a failed setup (`code === 0` guard dropped) → 1 fail. Red-first claim (3 pass / 14 fail on old code) consistent with the test shapes.

**Premises:** `tool-groups.ts:93-98` `desktopDefaultOff` / `wiring.ts:1717` TRUE; `runConfig` is the one writer (no second writer) TRUE; `ask` only supplied on a terminal (`main.ts:1705`) TRUE.

**Attacks tried:**
- End-to-end through real `main.ts` with temp HOME + `TENTACLE_CONFIG_DIR` under `.tentacle/tmp/rv-dse/` and a fake helper script: status → `off — …command`; `setup </dev/null` → file byte-identical, command printed; `setup --yes` → key written at top level, comment kept, message says new session/restarted daemon; status → `on`. Real HOME/TCC untouched.
- No/empty/EOF/no-TTY write nothing (tests + e2e). Already enabled → no question (test + mutation of effective-on check per Execution).
- Profile: top level by default; profile only when its own map names `desktop`; printed command carries `--profile`. Unreadable/invalid config → `desktopEnableProfile` falls back to top level and the editor refuses, nothing written, error on stderr, exit 0. Nothing found.
- Docs: `key-docs.ts` lists `desktop`/`browser`; changelog fragment present and category right.

**Holds:** user config never written unasked; write goes only through `runConfig`; scope separation with the browser respected (browser only documented, no shared state).

**Executor:** disciplined, honest about the non-green gate and the missing live use.
