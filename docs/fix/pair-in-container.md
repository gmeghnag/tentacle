# fix/pair-in-container — `pair` behaves inside a container exactly as on a PC

> **Status:** implementation (APPROVED — owner delegated the details, 2026-12-15)
> **Branch:** `fix/pair-in-container`
> **Size:** S · **Blast:** load-bearing (pairing trust) · **Suited:** strong model executes; mandatory fresh-context Review (Opus)
> **Changelog:** `changelog.d/pair-in-container.changed.md`

## Context

*— claude-opus-5-5, 2026-12-15*

`tentacle pair`, `tentacle daemon --pair` and the in-TUI pair all refuse to run
inside Docker, Podman or Kubernetes. They print `pair refuses to run inside a
container/pod: pair from your own computer` and exit 1. The refusal came from
orchestrator decision **OD5** of `docs/feat/pair-offline.md:192` (2026-11-30). The
owner never approved it.

**Owner decision, 2026-12-15 (verbatim):** «senza avviso alcuno, il comportamento
deve essere lo stesso di un tentacle eseguito su pc» — no warning at all; it must
behave the same as tentacle running on a PC. So:

- the refusal is removed **entirely**: the detector, both refusal strings, the
  check and its injection seam;
- **no warning, no new flag**. The `--container-host` plan of
  `docs/eval/daemon-in-container.md` is dropped. That eval doc is NOT touched on
  this branch (it is on its own branch; the orchestrator updates it);
- the human `[y/N]` compare-code gate and «no terminal → never auto-accept» stay
  byte-for-byte. They are the real control.

**Repro (2026-12-15, on this branch = `main` @ bae8cd029, before any edit).**
The refusal tests pass, which shows that the refusal is live. This includes the
test that uses the REAL detector with only `KUBERNETES_SERVICE_HOST` set:

```
$ bun test packages/cli/test/pair-offline.test.ts -t "workload"
bun test v1.4.5 (a7733435c)

 3 pass
 10 filtered out
 0 fail
 11 expect() calls
Ran 3 tests across 1 file. [295.00ms]
```

(The three tests are `inside a workload (OD5)`, at
`packages/cli/test/pair-offline.test.ts:360-413`: offline path refused, live path
refused, and the default detector wired through the env.)

## Implementation

*— claude-opus-5-5, 2026-12-15* — **APPROVED** (owner delegated the details; no
choice below weakens an AGENTS §7 trust rule, see Preconditions 3)

### Load-bearing assumption

**The container check is the ONLY thing that makes `pair` behave differently
inside a workload.** Delete it and every pair path runs the PC code unchanged.
Verified:

- The one call site is `packages/cli/src/pair.ts:506`. It runs `options.workload
  ?? insideWorkload(process.env, existsSync)` before `loadOrCreateIdentity`
  (`pair.ts:516`).
- `insideWorkload` (`packages/cli/src/workload.ts:14-25`) reads only
  `KUBERNETES_SERVICE_HOST`, `/.dockerenv` and `/run/.containerenv`. No other
  file under `packages/` or `apps/` imports `workload.ts`, `insideWorkload`,
  `INSIDE_WORKLOAD_REFUSAL` or `WORKLOAD_REFUSAL`. The only other references are
  its own test (`packages/cli/test/workload.test.ts`) and
  `packages/cli/test/pair-offline.test.ts:56,365,384,401`. Checked with `rg`
  over `packages apps scripts`.
- All three entry points go through `pairCommand`, so all three get the fix at
  once:
  - `tentacle pair` (`packages/cli/src/main.ts:327`);
  - `daemon --pair` (`main.ts:2160`);
  - the in-TUI pair (`packages/cli/src/pair-feed.ts:46`).
- No caller in `src` passes `workload:`. The only explicit `workload: false` is
  test-only, at `pair-offline.test.ts:605` and in the helper at `:123-124,138`.

### Preconditions

1. **The `[y/N]` gate is unchanged and still the control.** With no `ask` (no
   terminal), a claim is refused and the decision is written
   (`pair.ts:886-897`, `pair.no_terminal`). `tentacle pair` gets `ask` only from
   its io (`main.ts:345`). This fix touches neither path.
2. **`existsSync` in `pair.ts` is used only by the check.** Its import at
   `pair.ts:22` has one use, at `:506`. It is removed with the check, or Biome
   flags an unused import.
3. **No §7 trust rule is weakened.** The §7 rule «a pod is not trusted /
   identity with the user» covers what a pod REQUESTS of the laptop during
   `run`/`attach`. `pair` run inside a container mints and writes the identity
   only in THAT process's own `configDir` (`loadOrCreateIdentity(configDir, …)`,
   `pair.ts:516`), exactly as on any computer. It cannot reach the laptop's
   identity or device registry: no RPC path to them exists, and none is added.
   A phone accepts it only after the human compares the code and answers
   `[y/N]` on that terminal. This is the same trust as pairing a second
   computer. A user who bind-mounts their own laptop config into a container
   gets their own config written, by their own explicit choice. On a PC this is
   the same as running `pair` there.

### Design

This is pure deletion. Nothing is added.

#### Orchestrator decisions

- **OD1 — delete `workload.ts` and its test outright.** (Recommended, chosen.)
  The alternative, keeping the detector «for later», is dead code with no
  caller. The owner asked for the refusal to be removed entirely.
- **OD2 — remove the `PairOptions.workload` seam** (`pair.ts:178-183`).
  (Chosen.) Nothing in `src` uses it, and keeping it would keep the concept.
- **OD3 — the red test fakes the container with `KUBERNETES_SERVICE_HOST`.**
  (Chosen.) This is the only marker a test can set without root: `/.dockerenv`
  and `/run/.containerenv` cannot be created by an unprivileged test, and after
  the fix no seam exists to inject them. Those two markers are covered
  structurally: after the fix, no code reads them. The executor records
  `rg -n 'dockerenv|containerenv|KUBERNETES_SERVICE_HOST' packages/cli/src`
  (expected: empty) in Execution. Re-adding an `exists` seam only so a test
  could inject it would contradict OD2.
- **OD4 — `CHANGELOG.md` is not edited.** The line at `CHANGELOG.md:148`
  («`pair` refuses inside a container or pod») is in released `[0.11.1]`
  history. The new fragment supersedes it (AGENTS §10: never edit
  `CHANGELOG.md`).
- **OD5 — fix the user-facing doc text, and leave the old design history in
  place.** Edit `docs/guide/relay.md:37-38`, which is the live guide. In
  `docs/feat/pair-offline.md`, add ONE line at OD5 (`:192`). Its other mentions
  (`:126,208,231,257,291,309,349`) are the as-built record of that task and stay
  as they are. The grep turned up no other text in the repo or the site
  (`apps/web`, `apps/mobile`, `SECURITY.md`). `SECURITY.md:13,40,55` is about
  the `run`/`attach` pod boundary, which is unchanged.

### Files

1. `packages/cli/src/workload.ts`: **delete**.
2. `packages/cli/test/workload.test.ts`: **delete**.
3. `packages/cli/src/pair.ts`:
   - remove the `import { insideWorkload }` (`:73`) and the `existsSync` import
     (`:22`);
   - remove the `workload?` option and its doc comment (`:178-183`);
   - remove `WORKLOAD_REFUSAL` and its doc comment (`:360-367`);
   - remove the comment and the `if` block at `:503-514`. `const identity = …`
     then directly follows `computerName`.
4. `packages/cli/test/pair-offline.test.ts`:
   - remove `WORKLOAD_REFUSAL` from the import (`:56`);
   - remove the `workload` and `realDetector` helper options and their spread
     (`:123-124,138`);
   - remove `workload: false` (`:605`);
   - **`packages/cli/test/pair.test.ts` (missed by the approved list; found in Execution):** the helper
     (`:141-142`) and four direct `pairCommand` calls (`:924,965,1015,1054`) pass `workload: false`;
     after the option's removal they fail typecheck. Removed, no behaviour change;
   - replace the `inside a workload (OD5)` describe (`:360-413`) with the tests
     below.
5. `docs/guide/relay.md:37-38`: drop the sentence «`pair` refuses inside a
   container or pod: trust is the computer's, not a build sandbox's.» Replace it
   with nothing. The behaviour is now the PC's, so there is nothing to say.
6. `docs/feat/pair-offline.md:192`: append to the OD5 bullet:
   ` **Superseded by the owner, 2026-12-15:** no refusal, no warning; pair behaves as on a PC (docs/fix/pair-in-container.md).`
7. `changelog.d/pair-in-container.changed.md` (new), one bullet:
   `- **\`tentacle pair\` works inside a container or pod.** \`tentacle pair\`, \`tentacle daemon --pair\` and pairing from the TUI no longer refuse inside Docker, Podman or Kubernetes: they pair exactly as on a computer, with the same code to compare and the same \`[y/N]\` confirmation — with no terminal to confirm on, no device is accepted.`

No protocol, daemon, client or TUI change, and no `protocol.d/` note.

### Failure modes

- **A container with no TTY** (`docker run` without `-t`, `kubectl exec`
  without `-t`, an agent's shell inside a `tentacle run` pod): `ask` is absent,
  so the claim is refused and the decision written (`pair.ts:886-897`). This is
  the same as a PC with no terminal. Nothing is auto-accepted.
- **A `tentacle run` pod's agent runs `tentacle pair`**: this writes the POD's
  own `configDir`, never the laptop's. It has no TTY, so it is declined as
  above. It cannot reach the laptop's identity or device registry (Precondition
  3).
- **An ephemeral container filesystem** loses its identity on restart. The
  phone's entry then names a computer that no longer exists. This is the same as
  a PC whose config directory was deleted. The phone shows it offline, and the
  user removes it there or with `tentacle devices`. No special handling: the
  owner wants PC behaviour.
- **Relay off / bad relay URL / unknown `relay.json` version / store lock
  held**: the existing refusals apply unchanged
  (`pair-offline.test.ts:271-358`).
- **Version skew**: none. No wire or on-disk format changes.

### Tests

All in `packages/cli/test/pair-offline.test.ts`, as a new describe: `inside a
container, pair behaves as on a PC (owner 2026-12-15)`. Each test sets
`process.env.KUBERNETES_SERVICE_HOST = "10.0.0.1"` with NO injection, and
restores it in `finally` the way the current `:388-413` test does.

1. **Offline path proceeds** (copy the happy-path test,
   `pair-offline.test.ts:200-233`). Expect:
   - `code` 0;
   - `Paired 'iPhone'` in the output;
   - the identity exists (`existsSync(join(configDir, "devices"))`);
   - the registry entry names `PROJECT_KEY`;
   - `responder.started` has length 1;
   - `responder.stops()` is 1;
   - no `container/pod` text anywhere in `err`.
2. **Live path proceeds.** Write a live daemon record (as at `:373-380`).
   Expect the run NOT to refuse with a container message, and to reach the same
   live-path outcome as the same run without the env var. The executor picks the
   cheapest observable that the existing live-path tests in `pair.test.ts`
   already use. Exact equality of `code` and `err` between the marked and the
   unmarked run is acceptable and preferred.
3. **The decline is unchanged inside a container.** Run with `ask: async () =>
   "n"` and the env var set. Expect exit 130 and no registry entry, as at
   `:431`. Also run with `ask` absent (no terminal). Expect the claim to be
   refused, with `pair.no_terminal` (`no terminal to confirm it`). This pins that
   the real control holds inside a container.

**Red first:** on the unfixed code, 1 and 2 fail with exit 1 and
`WORKLOAD_REFUSAL`. Record the output in Execution. 3 also fails on the unfixed
code, because the run is refused before the window opens. That is acceptable:
it is a guard test, and goes green with the fix.

**Mutation (§9):** after green, temporarily restore `if
(process.env.KUBERNETES_SERVICE_HOST) return EXIT.failed` before the identity
in `pairCommand`. Tests 1 and 2 must go red. Revert, and record both runs.

No journey test: this is a single-client CLI path with no new cross-client
behaviour (§8). The existing `pair-e2e.test.ts` and `pair-offline.test.ts:592`
real-responder test already cover the journey, and now drop the `workload:
false` injection.

Gate: `bun test packages/cli/test/pair-offline.test.ts` while iterating, then
`bun run check` (lint baseline clean, §6).

## Execution

*— deepseek, 2026-12-15* (the model id the orchestrator spawned; the CLI exposes
no finer name. Blast is `load-bearing`, so Review stays mandatory fresh-context.)

As-built, in order:

1. **Load-bearing check re-run** (before any edit), same as the Context's Repro:
   `bun test packages/cli/test/pair-offline.test.ts -t workload` → `3 pass` — the
   refusal is live on the base commit `bcc0313e1` (plan commit; `main` @
   `bae8cd029`).
2. **Red.** The new describe was written first, against the unfixed source:
   `bun test packages/cli/test/pair-offline.test.ts -t container` → `0 pass,
   3 fail` — offline path `Expected: 0, Received: 1` (`:386`), live path
   `Expected: 0, Received: 1` (`:419`), decline `Expected: 130, Received: 1`
   (`:434`). The cause, captured with a throwaway script in
   `.tentacle/tmp/pair-in-container/refusal.ts` (env marker only, no seam):

   ```
   code: 1
   err: "Error · Couldn't pair\n  ⎿ pair refuses to run inside a container/pod: pair from your own computer\n"
   ```

   Red on the property's assertion (the exit code), not on a compile error.
3. **Deletion** exactly as the Design: `packages/cli/src/workload.ts` and
   `packages/cli/test/workload.test.ts` removed; `pair.ts` lost the `existsSync`
   import, the `insideWorkload` import, `PairOptions.workload`, `WORKLOAD_REFUSAL`
   and the `if` block — `const identity = …` now follows `computerName`
   directly (`pair.ts:486-487`).
4. **Green.** `bun test packages/cli/test/pair-offline.test.ts` → `13 pass, 0 fail`;
   `bun test packages/cli/test/pair.test.ts` → `34 pass, 0 fail`; both files
   together → `47 pass, 0 fail`.
5. **Mutation (§9).** Temporarily restored
   `if (process.env.KUBERNETES_SERVICE_HOST) return EXIT.failed;` before the
   identity: `bun test … -t container` → `0 pass, 3 fail` (all three new tests),
   reverted, `13 pass` again. So the new tests do pin the removal.
6. **Structural check (OD3).**
   `rg -n 'dockerenv|containerenv|KUBERNETES_SERVICE_HOST' packages/cli/src` →
   empty (the only remaining mentions are the new test's own doc comment and the
   env writes). `rg -n 'insideWorkload|WORKLOAD_REFUSAL|INSIDE_WORKLOAD_REFUSAL'
   packages apps scripts` → nothing.
7. **Docs + changelog:** `docs/guide/relay.md` (the container sentence dropped),
   `docs/feat/pair-offline.md` OD5 marked superseded, and
   `changelog.d/pair-in-container.changed.md` (one bullet). `CHANGELOG.md` and
   `TODO.md` untouched.

**Drift from the Implementation.** One omission, no design change: the approved
Files list did not name `packages/cli/test/pair.test.ts`, which passes
`workload: false` at five sites (the `runPair` helper and four direct
`pairCommand` calls). With the option removed they fail typecheck
(`TS2353 … 'workload' does not exist in type 'PairOptions'`), so they were
removed too; the Files section now records it. `bunx tsc --noEmit -p packages/cli`
reports no error mentioning `pair`.

**Verification left to the gate/reviewer.** The full `bun run check` is the
orchestrator script's, not run here. Local: the two pair test files green,
`bunx biome check` on the three touched TS files clean. `tsc -p packages/cli` run
from this worktree reports pre-existing errors in other packages (unresolved
`@tentacle/protocol`, missing `--jsx`) — none in `pair`.

**Live use (AGENTS §10) — not reachable from this agent.** The real target is a
terminal inside the container, e.g.
`docker run -it --rm -v <config>:/root/.config/tentacle <image> tentacle pair`:
it must print the QR and the compare code, and a phone's claim must be answered
by the `[y/N]` prompt. The user-facing behaviour is proven at unit level and by
the two-path tests above; the owner's single real run is still owed.

### Fix round 1

*— claude-opus-5-5, 2026-12-15*

**F1 (HIGH, privacy) — FIXED.** The fixture's device name (`packages/cli/test/pair-offline.test.ts:180`)
and the three new container-path assertions (`:387,391,421`, plus the pre-existing happy-path pair)
now use the repo's neutral `"iPhone"`; Implementation Tests 1 too. Red before green, as a grep guard
over every file the diff touches:

```
$ git show HEAD:packages/cli/test/pair-offline.test.ts | rg -c "iPhone di [A-Z]"   # 6
$ git show HEAD:docs/fix/pair-in-container.md        | rg -c "iPhone di [A-Z]"   # 2
$ rg -c "iPhone di [A-Z]" packages/cli/test/pair-offline.test.ts docs/fix/pair-in-container.md
$ echo $?   # 1  (no match)
```

Mutation: re-adding the name to the fixture line → `rg -c` prints `1` again (guard red); reverted,
`rc=1`. No behaviour change: `bun test packages/cli/test/pair-offline.test.ts
packages/cli/test/pair.test.ts` → `47 pass, 0 fail` before and after; `bunx biome check` on the test
file clean. The ≈35 pre-existing hits on `main` in 12 other files (`packages/*/test`, a few
`docs/`) are a repo-wide sweep the orchestrator owns; this branch adds none (no line it touches
contains the name).

### Fix round 2

*— claude-sonnet-5-5, 2026-12-15*

**R2-1 (HIGH, privacy) — FIXED.** The Fix round 1 evidence block (`docs/fix/pair-in-container.md:303-305`)
quoted the owner's name in its `rg` commands; the patterns are now the neutral `iPhone di [A-Z]`.
Red before green: before the edit, `rg -n` for the owner's first name over this doc and
`pair-offline.test.ts` hit the 3 doc lines, and `git diff main...HEAD` showed 3 `+` lines carrying it.
After: `rg` exits 1 (no match) on both files, and `git diff` of the working tree adds 0 such lines
(the 3 committed `+` lines are removed by the next commit). Mutation: restoring the name in one of the
lines makes the same `rg` hit again (this is the red state above); reverted. The regex does not match
its own text (`[A-Z]` is a class), so the guard cannot self-trigger. Docs-only; no code or mobile change,
so no tests or e2e run.


## Review

*— claude-opus-5-5, 2026-12-15* (fresh context; same model family as the plan author, different from the executor)

**Verdict: REQUEST-CHANGES** (one privacy finding; the code change itself holds).

1. **HIGH (privacy)** — `packages/cli/test/pair-offline.test.ts:387,391,421` (fixture `:180`) and this doc
   (Implementation, Tests 1) add new occurrences of the owner's first name in a device name.
   Pre-existing fixture (≈40 hits on `main`), but the diff writes more. Fix: use a neutral device name
   in the new lines (the fixture's source too, or leave a repo-wide sweep to the orchestrator).

**Gate:** touched files `pair-offline` + `pair` + `say` tests 74 pass / 0 fail; `bun run lint` clean;
`bun run typecheck` clean. Mobile e2e not run: no mobile/protocol change.
**Mutation:** re-adding `if (process.env.KUBERNETES_SERVICE_HOST) return EXIT.failed` before the
identity → all 3 new tests FAIL (exit 1 vs 0/0/130); reverted, `git status` clean.
**Premises:** single call site, no other reader of `insideWorkload`/`KUBERNETES_SERVICE_HOST`/
`dockerenv`/`containerenv` in `packages apps` — TRUE (grep). `pair.refused` still used by other
refusals (`pair.ts:555,568,588`) — the say key stays valid. TRUE.
**Attacks tried:** (a) another reader of the faked env var (k8s in-cluster config) that would make
the test pass for the wrong reason — none; (b) no-TTY in a pod auto-accepting — pinned by test 3
(`no terminal to confirm it`, empty registry); (c) env leak across tests — restored to `""`, which
nothing reads now; (d) §7 "pod not trusted": `pair` writes only its own process's `configDir`, no new
RPC path — holds.
**Executor:** followed the plan, caught and recorded the missed `pair.test.ts` sites; live use owed.

### Round 2

*— claude-opus-5-5, 2026-12-15*

**Verdict: REQUEST-CHANGES.**

1. **HIGH (privacy) — F1 fixed in code, re-introduced in this doc.** The test file is clean: the
   fixture and the assertions now use `"iPhone"`. But the "Fix round 1" evidence block
   (`docs/fix/pair-in-container.md:303-305`) writes the owner's name three times inside its `rg`
   commands, so the branch still ADDS it to a repo file (`git diff main...HEAD`: 3 `+` lines). Fix:
   use a neutral pattern in that block (e.g. `rg -c "iPhone di "`) and do not quote the name.

**Mutation:** fixture name changed to `"iPhone X"` → `pair-offline` 3 fail (the `Paired 'iPhone'`
assertions catch it); reverted, `git status` clean. **Gate:** `pair-offline` + `pair` 47 pass / 0 fail;
`bun run lint` clean; `bun run typecheck` clean. No regression in the HEAD~1 diff (test strings only).

### Round 3

*— claude-opus-5-5, 2026-12-15*

**Verdict: APPROVE.** R2-1 fixed: `git grep` finds no occurrence of the owner's name in this doc or in
`pair-offline.test.ts`, and `git diff main...HEAD` adds no line carrying it. The guard is not vacuous:
`iPhone di [A-Z]` matches 3 lines of `main`'s test file. The HEAD~1 diff is docs-only, so there is
nothing in it to regress. Gate: `pair-offline` 13 pass / 0 fail; `bun run lint` and
`bun run typecheck` clean. Still owed: the owner's one live `tentacle pair` run inside a container
(AGENTS §10).
