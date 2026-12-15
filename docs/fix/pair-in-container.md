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
   - `Paired 'iPhone di Gabriel'` in the output;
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

*— (executor), (date)*

## Review

*— (reviewer), (date)*
