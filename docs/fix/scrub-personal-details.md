# fix/scrub-personal-details — Remove the owner's private details from tracked files

> **Status:** implementation (APPROVED) — execution next
> **Branch:** `fix/scrub-personal-details`
> **Size:** M · **Blast:** cross-module · **Suited:** Sonnet executes; standard review
> **Changelog:** none (docs, tests, two code comments; nothing a user sees)

**Privacy rule for this doc, the commits and all pasted output:** never write a
removed value or a denylist word. Write «a LAN address», «the tailnet address»,
«the computer name», «denylist entry #n», and give `file:line`.

## Context

*— claude-opus-5-5, 2026-12-02*

Tracked files contain private details of the owner: home LAN addresses, a
tailnet address and a computer name. The owner asked (02/12) to remove them and
to make the gate stop new ones. Git history stays as it is.

Measured on `1036e564` (which is also `main`):

| What | Found |
|---|---|
| Addresses in 192.168/16 or 100.64/10 | 163 hits in 58 files |
| The computer name (a denylist entry) | 12 lines in 7 files |
| The other four denylist entries | 0 hits |
| The public address of a server | 1 line: `apps/relay/test/client-ip.test.ts:101` |

**Repro** (2026-12-02): `bun .tentacle/tmp/scrub-personal-details/scan.ts <worktree>`.
It lists the files from `git ls-files -z --cached --others --exclude-standard`,
skips binary files, and counts matches of this pattern without printing them:

```ts
/(?<![\d.])(?:192\.168|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}(?!\d|\.\d)/g
```

Output (last line): `files=4160 scanned=3998 hits=163 ms=189`. The network
addresses that only name a range (ending `.0.0`) are not counted.
The per-file list is under *Files*.

## Implementation

*— claude-opus-5-5, 2026-12-02*

**APPROVED** (the owner delegated the details; no AGENTS §7 rule changes).

### Load-bearing assumption

Changing these values changes no test's meaning. A value matters only where code
treats address ranges differently. Two functions in the product do that:

- `isLocalURL`, `packages/core/src/local-url.ts:19`. It is used by
  `config/src/load.ts:1288`, `config/src/migrate.ts:174` and, through
  `localServerKey`, `providers/src/local-gate.ts:242`.
- `classifyAddress`, `packages/agent/src/harness/a2a-map.ts:431`.

A third, `isCarrierGradeNat` (`packages/cli/src/pair-addresses.ts:102`), has no
caller in `src/`; only its test uses it. All other tests treat the address as
plain text.

### Preconditions

- `.tentacle/*` is ignored by git, so the denylist is not in a worktree. It
  exists only in the main checkout. `git rev-parse --git-common-dir` gives the
  main checkout's `.git` from a worktree (checked here).
- CI runs `bun run check` (`.github/workflows/test.yml:44`) with no denylist.
- `scripts/coverage-badges.ts:142` already lists files with `git ls-files`.
- The new values are unused in the files that change, so none will collide.
- Test output prints file paths and titles, so failure messages could leak
  values into a doc. The design below prevents that.

### Design

**1. Replacement values.** Keep the last number of each LAN address, so that
different addresses stay different and the same machine stays the same machine.

| Old value | New value |
|---|---|
| LAN address, range not important | `203.0.113.N` |
| LAN address of a model server or homelab box, or where the test needs a private address | `10.0.0.N` |
| Tailnet address in docs | `198.51.100.7` |
| Invented CGNAT address in `mobile-relay.md` and `pairing-payload.test.ts:93` | `198.51.100.2` |
| Container VM gateway in `caddy-memory.md` | `192.0.2.254` |
| The public server address (`client-ip.test.ts:101`) | `203.0.113.22` |
| The computer name | `my-mac` |

`203.0.113.N` has the same length as the old LAN values, so layout and QR tests
do not move.

**2. Values that must stay in their range.** These tests check the range itself:

| File and lines | Kept values |
|---|---|
| `packages/agent/test/harness-a2a-map.test.ts:542,547,548` | first host of 192.168/16; both edges of 100.64/10 |
| `packages/agent/test/harness-a2a-registry.test.ts:46` | first host of 100.64/10 |
| `packages/core/test/local-url.test.ts:11` | first host of 192.168/16 |
| `packages/cli/test/pair-addresses.test.ts` (interface list, lines 293, 294) | both edges of 100.64/10 |

«First host» of 192.168/16 means third number 0, last number 1. In 100.64/10
the edges are the first host and the last address. The current tailnet-class
interface value in `pair-addresses.test.ts` becomes the first host everywhere in
that file.

**3. The gate test.** `scripts/test/support/personal-details.ts` is a pure
function: `scan(path, text, words)` returns a list of `{ line, kind, value }`.
`scripts/test/no-personal-details.test.ts` runs it on the repo:

- **Files:** tracked files plus new files git does not ignore, so a problem shows
  up before the commit. Skip symlinks, deleted files and binary files (a zero
  byte in the first 8000). If `git` fails, the test fails.
- **Addresses:** the pattern above. The two range names (192.168/16 and
  100.64/10 written with `.0.0`) always pass, because they cannot be a host.
- **Allowlist:** exact `(file, value)` pairs from table 2, each with a comment.
  The whole file is never allowed. A pair that no longer occurs fails the test.
- **Denylist:** read from `<main checkout>/.tentacle/private/scrub-denylist.txt`,
  found through `--git-common-dir`. One word per line; blank lines are ignored.
  Match text and file paths, ignoring case, only when the word is not part of a
  longer run of letters or digits.
- **No denylist file:** use `test.skipIf`. The test name ends with «(skipped when
  the private denylist is absent, e.g. on CI)».
- **Denylist file present but unreadable or empty:** fail.
- **Messages:** print `file:line` and `address` or `denylist entry #n`. Never
  print the value.
- The test and its helper build their sample values with `[..].join(".")`, so
  they do not match themselves.

#### Orchestrator decisions

1. Allow exact values per file, not whole files: a whole-file pass would let a
   real address in later.
2. Denylist matches whole words, so a short entry does not hit ordinary words.
3. CI shows one more skipped test. Locally there is none. Hiding the skip as a
   pass would be dishonest. `AGENTS.md` §6 is not edited here.
4. Replace the public server address in the test too. The denylist should also
   get it; that file is edited by the orchestrator, not by this branch.
5. Out of scope: git history, `docs/eval/task-board.md:162` (a partial prefix
   inside a list of things to hide), the owner's public account name in paths,
   and the random computer id in `mobile-pairing-screen.md`.
6. Changelog: none.

### Files

Order: gate test first (red), then replacements (green).

1. New: `scripts/test/support/personal-details.ts`,
   `scripts/test/no-personal-details.test.ts`.
2. Comments in code, no behaviour: `packages/cli/src/pair-addresses.ts:19`,
   `packages/protocol/src/relay.ts:131`. The `192.168.x.y` placeholders in
   `packages/client/src/address-dial.ts:11` and `pairing.ts:154` are not real
   addresses and stay.
3. Tests that become `10.0.0.N`:
   - `packages/agent/test/`: `harness-a2a-registry.test.ts:43`, `harness-a2a.test.ts:390`
   - `packages/config/test/`: `harness-keys.test.ts:104`, `migrate.test.ts:18,48,84`
   - `packages/daemon/test/share-gate.test.ts:83`
   - `packages/providers/test/connect-timeout.test.ts:66,97,214,228`
   - `packages/client/test/remote.test.ts:239,274,277,279`
4. Tests that become `203.0.113.N`, except the kept values in table 2 and
   `pairing-payload.test.ts:93`:
   - `apps/mobile/test/`: `computer-store` (439), `connection` (61),
     `discover-fold` (9, 10), `pairing-e2e` (77), `pairing-flow-per-project` (59)
   - `packages/cli/test/`: `discovery`, `pair-addresses`, `pair-e2e`,
     `pair-offline`, `pair`, `serve-address-flag`, `serve-devices`,
     `serve-mcp-e2e`, `serve-pick`, `serve-relay`
   - `packages/client/test/pairing.test.ts`
   - `packages/daemon/test/`: `device-store`, `project-pairing`,
     `ws-device-route`, `ws-device-slot-once`, `ws-server`
   - `packages/docker/test/preview-target.test.ts`
   - `packages/protocol/test/`: `daemon-discovery`, `json-schema`,
     `pairing-payload`, `relay`
   - `packages/tui/test/pair-app.test.tsx`
5. Computer name: `apps/mobile/test/pair-copy.test.ts:3,22,25`,
   `apps/mobile/test/pairing-e2e.test.ts:144,741`,
   `packages/client/test/session-auto-accept.test.ts:178,182,188`,
   `docs/feat/mobile-pairing-screen.md:606`,
   `docs/fix/mobile-e2e-push-permission-regression.md:24`,
   `docs/fix/relay-pairing.md:101`, `docs/fix/workload-shell-live.md:847`.
6. Public server address: `apps/relay/test/client-ip.test.ts:101`.
7. Docs, addresses only:
   - to `10.0.0.N`: `architecture/F3-remote-control`,
     `feat/model-connection-resilience`, `feat/parallel-agents`,
     `feat/session-apps-container-ports`, `fix/connect-model-error-drops-connection`,
     `fix/dev-build-version-skew`, `fix/model-connect-timeout`,
     `fix/model-stream-error`, `fix/pod-model-streaming`, `fix/think-tag-leak`
   - to `203.0.113.N` (tailnet addresses as in the table above):
     `eval/mobile-app`, `feat/a2a`, `feat/device-pairing`,
     `feat/mobile-pairing-screen`, `feat/mobile-projects`, `feat/mobile-relay`,
     `fix/mobile-probe-dead-project`, `fix/relay-pairing`, `fix/serve-mcp-polish`
   - to `192.0.2.254`: `eval/caddy-memory`

Replace by value, not by line. Do not touch any other text in a doc; signature
lines in `mobile-pairing-screen.md` are tested by
`scripts/test/task-doc-signatures.test.ts`.

### Failure modes

| Problem | What happens |
|---|---|
| `git` missing or failing | The gate test fails with a clear message. It never passes on an empty list. |
| Scan finds too few files | A floor assertion (at least 1000 files scanned) fails. |
| A new test needs a range value | It fails until someone adds a commented `(file, value)` pair. |
| An allowlisted value is removed | The stale pair fails the test. |
| Denylist missing | Only that part is skipped, and the name says so. Addresses are still checked. |
| Branch worktree | The denylist is found through the main checkout. |
| Two addresses become one | Keeping the last number prevents it; check it in review. |
| A fixture address sorts differently | `203.0.113.N` still sorts after `100.x` and `127.x`, as before. The full suite proves it. |
| Another branch adds an address before merge | The gate on `main` fails at merge, which is wanted. |

### Tests

Record all results as counts and `file:line` only.

1. **Baseline:** before any edit, run `bun run test` and write down pass, skip
   and fail counts.
2. **Red:** add the gate test. The address part must fail with 58 files
   (the allowlisted values are not yet in place, so stale pairs also fail).
   The denylist part must fail with 7 files. Run `bun test scripts/test/no-personal-details.test.ts`.
3. **Helper cases** (samples built with `join`): a host in each range is found;
   the neighbours just outside 100.64/10 are not; the range names pass; a 5-part
   number is not a match; an address with a port or inside a URL is found; a word
   in a longer word is not found; case is ignored; a message has no value in it.
4. **Green:** do the replacements and rerun the same file.
5. **Mutations, each must go red and then be reverted:** put a range address in a
   new untracked doc; add a second range value to an allowlisted file; remove one
   allowlisted value from its file; put a denylist word in a scratch tracked file
   (locally only); make the file list empty.
6. **Skip path:** the path to the denylist is an argument of the loader, so a
   unit test can pass a missing path (result: skip) and an empty file (result:
   fail).
7. **Same behaviour:** `bun run check` is green. Test counts equal the baseline
   plus the new tests in `no-personal-details.test.ts`. `git diff` on
   `packages/*/src` and `apps/*/src` shows comments only, and
   `bun run schema:export` gives no diff.

## Execution

## Review

*— claude-sonnet-5-5, 2026-12-02*

**Load-bearing check:** re-run. `isLocalURL` (`packages/core/src/local-url.ts:6`) and `classifyAddress` (`packages/agent/src/harness/a2a-map.ts:498`) are the only range-aware code (line numbers drifted from the plan, behaviour as described). Holds.

**Done, in order:**
1. Added `scripts/test/support/personal-details.ts` (`scan`, `loadDenylist`) and `scripts/test/no-personal-details.test.ts` (file-floor, address, denylist-readable, denylist-skipIf, 8 helper cases, allowlist of 7 `(file, value)` pairs).
2. Red: `bun test scripts/test/no-personal-details.test.ts` → 2 fail: addresses in 58 files, denylist in 7 files (matches the plan).
3. Replacements by a scratch script (not in the repo) over the plan's tables: 63 files changed. Comments only in `packages/cli/src/pair-addresses.ts` and `packages/protocol/src/relay.ts`; no other `src` change.
4. Green: same file, 12 pass, 0 fail.

**Drift:**
- `scan` skips range names (`.0.0`) in the helper, not only in the pattern, as the plan said.
- Kept values: two home-LAN test hosts were replaced by a neutral first host (a2a-map:542, local-url:11).
- Tailnet addresses in docs became `198.51.100.7` (table 1), in tests `203.0.113.N`.
- Biome reformatted 3 test files after the shorter `10.0.0.N` values.
- No changelog fragment (plan decision 6).

**Mutations (each red, then reverted):** an untracked doc with a range address → address test fails (`docs/mut1.md:1`); a second range value in `local-url.test.ts` → fails at the new line; the allowlisted value changed in `local-url.test.ts:11` → fails; a denylist word in an untracked doc → denylist test fails (`entry #1`); the file list emptied → floor test and address test fail.

**Tests:** 725 pass / 1 skip in the touched non-mobile files + `task-doc-signatures`. The 5 touched `apps/mobile/test` files cannot run in this worktree (`Cannot find module '@tentacle/agent'`, `@noble/hashes`: dependencies not installed here); the orchestrator gate must run them. Biome clean on `apps packages scripts`. No protocol schema changed. The full suite, typecheck and baseline counts were not run (budget rule).

## Review

*— claude-opus-5-5, 2026-12-02*

**Verdict: PASS.** No HIGH or MEDIUM findings. Fresh context; not the model that
executed.

| Check | Result |
|---|---|
| Full suite | 24296 pass, 16 skip, 0 fail |
| Touched non-mobile tests | 729 pass, 1 skip, 0 fail |
| Touched mobile tests (not run by the executor) | 86 pass, 0 fail |
| Gate test alone | 12 pass, 0 skip: the denylist part ran |
| Typecheck, lint | clean |

The 16 skips were not compared with `main`. Run alone, the new file has none.

**Mutations:** 15 of 15 went red, then restored; `git status` was clean. They
covered both range edges, range names, 5-part numbers, letter case, word edges,
paths, empty and missing denylist, empty file list, exact allowlist pairs, stale
pairs, a value in a message, a tracked address and an untracked one.

**Premises:** TRUE, with drifted line numbers: `isLocalURL`
(`packages/core/src/local-url.ts:6`), `classifyAddress`
(`packages/agent/src/harness/a2a-map.ts:498`). `isCarrierGradeNat` has no caller
in product `src`. Only comments changed in product code.

**Attacks tried:**
1. Do the new values change what a test proves? No. Mixed public and private
   cases still use a private address; range tests keep both edges.
2. Other known private values in files Grep reads, and in the branch's commit
   messages: none. One match, `docs/ops/relay-deploy.md:273`, is a placeholder.
3. Address forms the gate misses: three dots right before the address, dashes
   instead of dots, an address in a file name, and 100.64/10 values ending `.0.0`.
   A search for dashed, escaped and dot-prefixed forms found none here. LOW.

**LOW:**
- The executor's report is under the first `## Review`; `## Execution` is empty.
- `docs/feat/mobile-relay.md:2353` uses `198.51.100.7`; the plan said
  `198.51.100.2`. The addresses stay distinct, so the meaning holds.

**Executor:** scope kept; untested parts stated honestly.

**Not checked:** the simulator flows (no product code changed) and `main`'s test
counts.
