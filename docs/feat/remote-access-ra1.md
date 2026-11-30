# feat/remote-access-ra1 — `/remote-control` pure modules: parser, daemon place, plan refusals, daemon pick

> **Status:** implementation (APPROVED)
> **Branch:** `feat/remote-access-ra1`
> **Size:** S · **Blast:** contained · **Suited:** DeepSeek executes; standard Review
> **Changelog:** none (nothing a user can reach: the command is registered in RA5, and nothing builds a daemon spec or place yet)

## Context

*— claude-sonnet-5-5, 2026-11-30*

Slice RA1 of `docs/feat/remote-access.md` (row at line 365; execution order at the end of the doc). `/remote-control` is a hop of the live session to the project's `tentacle daemon`. U0a–c are merged: one store, ownership in the sidecar, `session/release` and `session/open{adopt}`. RA1 adds only the pure decisions that RA3′, RA4 and RA5 will wire:

- the `/remote-control [off]` parser → `HopSpec`;
- the daemon place in `HopPlace`;
- the plan refusals;
- the pure daemon pick from the daemon records.

Constraints: no IO, no protocol or persisted-format change, no command registration. Where the design doc says `serve`, the user-facing word is `tentacle daemon`; the file name `serve-pick.ts` stays, as the row names it. Design A's laptop copy, RA2 and `off --force` predate the unified store; the "Unified session store" section wins.

**Repro** (the capability is missing; HEAD `8250722c`, 2026-11-30). Search of `packages/` for `parseRemoteControl|pickDaemon|target: "daemon"|hopPlan\(`:

```
cli/src/hop-plan.ts:92:export function hopPlan(input: HopPlanInput): HopPlan {
cli/test/hop-plan.test.ts:31:const plan = (over: Partial<HopPlanInput>) => hopPlan({ ...base, ...over });
```

No parser, no daemon target, no pick, and no `packages/cli/src/serve-pick.ts`. The same output shows that `hopPlan` has **no production caller** (see Notes/debt).

## Implementation

*— claude-sonnet-5-5, 2026-11-30* · **APPROVED** (details delegated by the owner; no choice below weakens an AGENTS §7 trust rule)

### Load-bearing assumption

Widening `HopSpec` and `HopPlace` changes no behaviour today, because nothing can produce a daemon value:

- The typed grammar `parseHopCommand` (`packages/tui/src/hop-command.ts:171`) gains no daemon target. The new parser is not registered as a command.
- A model cannot propose one. The tool schema allows only `local|container|attach` (`packages/tools/src/move-session.ts:108`), and so does the laptop's re-parse (`packages/cli/src/hop-proposal.ts:38`).
- No target factory returns a daemon place: `createHopTargets` builds only local, attach and container (`packages/cli/src/hop-targets.ts:202-209`).

The one hazard is a **silent fall-through** that typecheck cannot see: `createHopTargets` sends every spec that is neither `local` nor `attach` to `containerTarget` (`hop-targets.ts:209`). It gets an explicit branch and a test.

### Preconditions

- `HopSpec` is the one shape for typed and proposed moves (`hop-command.ts:45-55`). `HopParse` already has `spec | cancel | error` (`:57`).
- `hopPlan` is pure and ordered: facts, same place, jobs and sub-agents, queue, hop (`hop-plan.ts:92-128`).
- A daemon record carries `pid, host, port, tls, cwd, startedAt` and **no token fact** (`packages/daemon/src/device-store.ts:1356`). `readDaemonRecords` skips dead pids and, with `freshWithinMs`, stale heartbeats (`:1448`).
- `projectRecordOf` already matches records by `projectKey(cwd)`, newest start first (`packages/cli/src/pair.ts:187`).
- The daemon's loopback rule is the exact set `127.0.0.1`, `::1`, `localhost` (`packages/daemon/src/ws-server.ts:208-210`), exported by `@tentacle/daemon` (`daemon/src/index.ts:37`). On any other bind the plain route needs the token (`ws-server.ts:319-325`).
- The daemon is the authority on release. It refuses on turn, queued, attached, children, jobs and schedules (`packages/daemon/src/session-release.ts`, `session-host.ts:1413-1430`). The plan's checks are early UX (§7).

### Orchestrator decisions

| # | question | picked (recommended) | rejected |
|---|---|---|---|
| D1 | Shape of `off` | `{target: "local", keep: true, remoteOff: true}`. It builds like `/move local`, and the plan can still tell them apart, even after queuing (only the spec is queued) | a third target: more branches for the same build. A flag on `HopParse`: lost when queued |
| D2 | `off` when not on the daemon (incl. from a pod) | refuse `remote control is not on`. `off` never moves a pod session | treat as `/move local` |
| D3 | `/move local` while on the daemon | the same hop back, with the same refusals | refuse it: a second spelling that only errors |
| D4 | `/move container`/`attach` while on the daemon | refuse: `/remote-control off` first | release and move in one step (unplanned two-step hop) |
| D5 | `/remote-control cancel` | `{kind: "cancel"}` (owner Q3 queues the command, so it needs a cancel) | usage error |
| D6 | `--force`, `--keep`, `--rm`, extra words | usage error. `--force` has no stale copy to resume from under one store | accept and ignore |
| D7 | Where "token-only daemon" is decided | in the pick: a non-loopback record is refused. A loopback daemon started with `--token` looks identical in the record, so RA3′ maps the dial's 401 to the same exported text | add a field to the persisted record: not contained |
| D8 | Loopback daemon with TLS | refused: the laptop does not know its CA | dial `wss` unverified: weakens TLS |
| D9 | Which loopback predicate | the daemon's strict set. The CLI's looser one (`pair-addresses.ts:85`, any `127.` prefix) would accept a host name like `127.example.org` | the CLI one |
| D10 | Unknown attached count on `off` | refuse (a doubt is a refusal, as `ownUidVerdict`) | assume 0 |
| D11 | Auto-accept on a daemon spec or origin | `hopAutoAcceptable` is true for `local` only from `local` (a workload or daemon origin asks), and never for `target: "daemon"`. Stricter, unreachable today | leave daemon cases auto-answerable |

### Design

**Parser** (`hop-command.ts`):

```ts
export type HopSpec =
  | { readonly target: "local"; readonly keep: boolean; readonly remoteOff?: true }
  | { readonly target: "daemon"; readonly keep: true }
  | /* container, attach: unchanged */;
export const REMOTE_CONTROL_USAGE =
  "Usage: /remote-control · /remote-control off · /remote-control cancel";
export function parseRemoteControl(raw: string): HopParse;
```

Tokens are split as in `parseHopCommand`, and the first one (the command) is dropped. `[]` → daemon spec. `["off"]` → local spec with `remoteOff`. `["cancel"]` → cancel. Anything else → error with the usage. Matching is exact and lower-case.

**Place:** `HopPlace` and its structural twin `HopPlaceView` gain `{ readonly kind: "daemon" }`. It has no fields: the record and URL belong to the target (RA3′). Both `placeText` and `hopPlaceText` print `daemon`.

**Plan** (`hop-plan.ts`): `HopPlanInput` gains `readonly attachedOthers: number | null`, the clients on the daemon session other than this TUI. It is read only for the hop back; other callers pass 0. RA3′ measures it as own `attached - 1` from `ownUseOf` (`cli/src/relay-state.ts`).

Order (new rows marked *):

| # | condition | result |
|---|---|---|
| 1 | capable, hopping, link, switching, compacting | unchanged |
| 2* | `remoteOff` and current ≠ daemon | notice `remote control is not on` |
| 3* | spec `daemon`, current `daemon` | notice `remote control is already on` |
| 4 | same place | unchanged |
| 5* | spec `daemon`, current workload | notice `can't use remote control from <place>: /move local first` |
| 6* | current `daemon`, spec `container` or `attach` | notice `can't move from the daemon: /remote-control off first` |
| 7* | current `daemon`, spec `local`, `attachedOthers === null` | notice `can't tell whether another client is attached — staying on the daemon` |
| 8* | current `daemon`, spec `local`, `attachedOthers > 0` | notice `another client is attached — close it, or quit (the session stays on the daemon)` |
| 9 | jobs, then sub-agents | unchanged text, both directions |
| 10 | running or queued | `queue` |
| 11 | otherwise | `hop` |

Row 2 must precede row 4, or `off` from local would read `already local`.

**Daemon pick** (`cli/src/serve-pick.ts`, new):

```ts
export const DAEMON_TOKEN_REFUSAL =
  "the daemon requires a token — start it on loopback without --token, or use tentacle connect";
export const DAEMON_TLS_REFUSAL =
  "the daemon serves TLS — remote control dials plain loopback only; use tentacle connect";
export type DaemonPick =
  | { readonly kind: "found"; readonly record: DaemonRecord; readonly url: string }
  | { readonly kind: "none" }
  | { readonly kind: "refused"; readonly reason: "token" | "tls"; readonly text: string };
export function pickDaemon(input: {
  readonly records: readonly DaemonRecord[];
  readonly cwd: string;
  readonly alive: (pid: number) => boolean;
}): DaemonPick;
```

Steps: keep the alive records; `projectRecordOf` (reused, not copied); no match → `none`. Then classify **that one** record: non-loopback → `token`; else `tls` → `tls`; else `ws://<host>:<port>`, with `::1` bracketed. There is no fall-back to an older twin. `refused` differs from `none` so that RA4 never auto-starts beside a live daemon. Freshness stays with the reader: RA3′ passes records read with `freshWithinMs: DEFAULT_STALE_AFTER_MS`, as `pairTargetOf` does (`pair.ts:210-220`), and `processAlive` as `alive`. The only IO reachable is `projectKey`'s realpath, which falls back for a missing path (`agent/src/session-store.ts:151`).

**Type fall-out** (smallest explicit branch each; none is reachable yet):

| file:line | change |
|---|---|
| `tui/src/app-types.ts:561` | the daemon member of `HopPlaceView` |
| `tui/src/hop-status.ts:47` | `hopPlaceText` → `daemon` |
| `cli/src/hop-runtime.ts:249` | `badgeOf`: any non-workload → `null` (RA5 adds the badge) |
| `cli/src/hop-targets.ts:202` | `daemon` → `{kind: "failed", notice: "not moved: remote control is not available yet"}`, **before** the container fall-through (RA3′ replaces it) |
| `cli/src/hop-targets.ts:773` | `folderFate`: daemon → `local` (same host, same folder) |
| `cli/src/hop-feed.ts:275`, `:287` | `hopLabel` and `hopPlaceLabel` → `daemon` |
| `cli/src/session-hop.ts:312` | `targetText` → `daemon` |
| `cli/src/hop-proposal.ts:185`, `:244` | `proposalNotice`: `the daemon`; `hopPromptDetail`: `the daemon — paired devices can follow and drive this session` |
| `cli/src/hop-turn.ts:178`, `:230` | the origin type admits `daemon`; the D11 rule |
| `cli/src/hop-leave.ts:53`, `:71`, `:92` | guards become `place.kind !== "workload"` (nothing to tidy) |

This list comes from reading the source, not from a compile. `bun run typecheck` is the check; any further site it reports gets the same kind of inert branch and a line in Execution.

### Files

1. `packages/tui/src/hop-command.ts`, `app-types.ts`, `hop-status.ts`, `index.ts` (export `parseRemoteControl`, `REMOTE_CONTROL_USAGE`)
2. `packages/cli/src/serve-pick.ts` (new)
3. `packages/cli/src/hop-plan.ts`, then `hop-targets.ts`, `hop-runtime.ts`, `hop-feed.ts`, `session-hop.ts`, `hop-proposal.ts`, `hop-turn.ts`, `hop-leave.ts`
4. Tests: `packages/tui/test/remote-control-command.test.ts` (new), `packages/tui/test/hop-status.test.ts`, `packages/cli/test/serve-pick.test.ts` (new), `hop-plan.test.ts` (add `attachedOthers: 0` to `base`), `hop-turn.test.ts`, `session-hop-targets.test.ts`

No `protocol.d/` note, no changelog fragment, no `App.tsx` or command-registry change.

### Failure modes

| case | convergence |
|---|---|
| empty or unknown argument | usage line; nothing built |
| no record, or only dead pids | `none` |
| records of other projects only | `none` (another project's daemon is never picked) |
| symlink or trailing slash in `cwd` | same `projectKey`, matches |
| two live records of one project | newest `startedAt`; if it is refused, the older one is not used |
| `0.0.0.0`, `::`, LAN or tailnet bind, `127.0.0.2` | refused `token` |
| loopback + TLS | refused `tls` |
| loopback + `--token` | `found`; RA3′ turns the 401 into `DAEMON_TOKEN_REFUSAL` |
| daemon with no device authority writes no record (`serve.ts:1242`) | `none`; RA4's auto-start then meets the store lock (`serve.ts:636`) and must surface that refusal |
| record goes stale between pick and dial | RA3′'s build fails; the old session is untouched |
| client attaches between plan and release | the daemon refuses `attached`; nothing changes on disk |
| state changes while queued | the caller re-plans at the boundary (a RA3′/RA5 obligation, below) |
| a daemon spec reaches the factory before RA3′ | explicit `failed`; **never** a container build |

### Tests

Red first, on assertions and not on import errors: add the types and stubs (the parser returns the usage error, `pickDaemon` returns `none`, `hopPlan` unchanged, the factory without its daemon branch), run, record the failures, then implement. All are table tests with no real daemon.

- **Parser:** the three accepted forms, with extra whitespace; each D6 rejection (`on`, `OFF`, `off --force`, `--keep`, `cancel now`). `/move daemon` and `/move remote-control` stay the `HOP_USAGE` error.
- **`hopPlaceText`:** daemon → `daemon`.
- **`hopPlan`:** one row per new table line, plus: local→daemon idle → `hop`; running or queued → `queue`; jobs and sub-agents refuse both directions; `/move local` from daemon equals `off`; `off` from local and from a pod → row 2; `attachedOthers: 0` → `hop`; rows 7/8 win over `queue`; a link-down refusal still wins.
- **`pickDaemon`:** every pick row above, injected `alive`, `::1` URL bracketed, `localhost` accepted.
- **`hopAutoAcceptable`:** daemon target false from every origin; local from daemon false; existing rows unchanged.
- **Factory:** a daemon spec returns `failed` and the fake engine host saw no call.
- **Mutations** (each must turn a test red, then revert): swap rows 2 and 4; drop the `alive` filter; drop the loopback check; remove the factory's daemon branch.

### Validation

Narrow files while iterating, then `bun run check` against the clean lint baseline.

### Notes/debt

- **Pre-existing, found while planning: `hopPlan` is not wired.** Only its test calls it, although `session-hop.ts:159-161` says the caller "already decided the hop may run (`hopPlan`)". So today these refusals, including the jobs and sub-agents ones for `/move`, do not run through it; its refusal text appears nowhere else in `src`. Not verified: whether `/move` with a running job really loses it (verify with a repro). RA1 does not fix this. **RA3′ must call `hopPlan` before any daemon hop**, or open a separate `fix` task first. Without it, local → daemon could dispose a worker that holds jobs.
- Schedules are not a plan input: the daemon's `schedules` refusal covers `off`; RA3′ surfaces its text.
- `hopStep` and `HOP_QUEUED_NOTICE` say "move"; RA5 gives remote control its own words ("remote-control queued · runs at turn end").
- Version mismatch, the dial, the 401 mapping and the `⇄ remote` badge belong to RA3′/RA5.

## Execution

*— claude (Claude Code CLI 2.1.332; exact model id not exposed in-session), 2026-11-30*

### Load-bearing check re-run (first thing)

`rg -n 'parseRemoteControl|pickDaemon|target: "daemon"|hopPlan\(' packages/` on `645bff43`:

```
packages/cli/src/hop-plan.ts:92:export function hopPlan(input: HopPlanInput): HopPlan {
packages/cli/test/hop-plan.test.ts:31:const plan = (over: Partial<HopPlanInput>) => hopPlan({ ...base, ...over });
```

It holds: no parser, no daemon target, no pick, no `packages/cli/src/serve-pick.ts`. The
one hazard the plan names is real — `createHopTargets` sent every spec that was neither
`local` nor `attach` to `containerTarget` (mutation M4 below reproduces it).

### As built, in order

1. **Types and stubs** (so the red run fails on ASSERTIONS, not imports): `HopSpec` daemon
   member + `REMOTE_CONTROL_USAGE` + `parseRemoteControl` stub (usage error) in
   `hop-command.ts`; `HopPlaceView` daemon member (`app-types.ts`); `HopPlace` daemon member
   and the required `HopPlanInput.attachedOthers` (`hop-plan.ts`, `hop-plan.test.ts` base);
   `serve-pick.ts` with the two refusal texts, `DaemonPick` and `pickDaemon` returning
   `none`; the factory left as the container fall-through (with a cast, i.e. today's
   behaviour — that is the bug being pinned).
2. **Red**, 6 files: 13 fail (`remote-control-command` 4, `hop-plan` daemon rows 7, factory
   1) + `serve-pick` 8 assertion fails (its 3 `none` rows pass against the stub, by
   construction). `hop-status`/`hop-turn` had no red run — see drift (e).
3. **Implement**: the parser (empty → daemon spec, `off` → local+`remoteOff`, `cancel`,
   anything else → usage); plan rows 2, 3, 5, 6, 7/8 in the table's order; `pickDaemon`
   (alive filter → `projectRecordOf` reused → one record classified: non-loopback `token`,
   else `tls`, else `ws://<host>:<port>` with `::1` bracketed); the factory's explicit
   daemon `failed` branch.
4. **Green**: 125 pass / 0 fail (the 6 files), then 158 / 0 over the neighbouring hop files
   (`hop-feed`, `hop-feed-turn`, `hop-leave`, `hop-live-line`, `hop-prompt-facts`,
   `hop-prompt`, `hop-proposal`, `session-hop`, `app-hop-structure`, `hop-command`,
   `hop-ready`, `hop-wake`) and 41 / 0 over the three Ink views
   (`hop-proposal-app`, `session-hop.tsx`, `use-hop`).

### Mutations (each red, then reverted)

| # | mutation | result |
|---|---|---|
| M1 | plan row 2 moved after row 4 | 1 fail: `off` from local (D2) |
| M2 | `serve-pick`: `alive` filter dropped | 1 fail: dead pids are skipped |
| M3 | `serve-pick`: loopback check dropped | 3 fail: non-loopback, TLS, "an older twin is NOT used" |
| M4 | factory's daemon branch removed (falls into `containerTarget`) | 1 fail: the RA1 factory row |
| M5 | `hopPlaceText`: daemon branch removed | 1 fail: `hopPlaceText` daemon row |
| M6 | `hopAutoAcceptable`: daemon rule dropped | 1 fail: the D11 row |

`bunx biome check --write` over the 19 touched files: "Checked 19 files… Fixed 3 files",
0 errors/warnings afterwards.

### Drift from the Implementation

- **(a) Line numbers only.** Every site the fall-out table names exists; some moved by one
  to five lines: `hop-runtime.ts:253` (not 249), `hop-feed.ts:276/289` (275/287),
  `session-hop.ts:313-321` (312), `hop-proposal.ts:187/248/261` (185/244),
  `hop-turn.ts:166/187/237` (178/230), `hop-leave.ts:58/72/93` (53/71/92),
  `hop-targets.ts:211/775` (202/773). Same change each.
- **(b) A site the table did not list: `hop-feed.ts:213`** (`before.kind !== "local"`) still
  calls `deps.leave` for a non-local place. Left alone on purpose: `createHopLeave` now
  answers `null` for every non-workload place, which IS the table's `hop-leave` guard, so a
  daemon place has nothing to tidy and no further branch is needed. No typecheck error.
- **(c) `badgeOf` and `folderFate` written as their final inert forms in step 1**, not as
  stubs: they are type fall-out, not deliverables under test.
- **(d) The red-phase factory stub deliberately KEPT the container fall-through** (behind a
  `(spec as { image?: string })` cast) instead of getting an inert branch: that made the
  red test reproduce the real hazard the plan calls out, rather than a wrong message.
- **(e) No red run for `hopPlaceText`'s daemon branch and `hopAutoAcceptable`'s D11 rule.**
  Both were implemented together with their type change in step 1, so their tests were red
  once only as part of the 13. Compensated by M5/M6: each branch's removal turns its row
  red, so the rows are non-vacuous. This is the one §9 gap, stated rather than papered over.
- **(f) No changelog fragment and no `protocol.d/` note**, per the approved plan's own
  metadata ("Changelog: none") and AGENTS §10 (`changelog-fragments.md:223`: internal work
  adds none) — nothing here is reachable by a user: the command is registered in RA5,
  `parseRemoteControl` and `pickDaemon` have no production caller, and `hopPlan` still has
  none (Notes/debt). The spawn prompt asked for one fragment; this is the only instruction it
  gave that I did not follow, and the reason is that a bullet about unreachable code would
  be a false release note. No schema changed, so `protocol.json` is untouched.

### Not verified here

`bun run check` is the orchestrator's; I ran only the narrow files above (green) and lint on
the 19 touched files (clean). The type-level claim rests on the per-site branches being
explicit narrowings, plus the neighbouring tests compiling — one whole-repo `tsc` is still
the check that closes it.

## Review

**Verdict: APPROVE (PASS).** No HIGH or MEDIUM finding in `git diff main...HEAD`.

**Gate:** the 6 touched test files give 125 pass, 0 fail (322 expects). `bun run lint` is clean (2907 files) and `bun run typecheck` is clean. The full `bun run test` was not run (outside this review's brief), so it is still due before merge.

**Mutations (all red, all reverted; tree clean before this section):** row 6 without `attach`; TLS check off; `hopAutoAcceptable` testing `workload` only; `cancel` accepting extra words; `attachedOthers === null` ignored; loopback widened to the `127.` prefix. The executor's own four mutations were not repeated.

**Premises checked:** the Repro on `main` (`git grep`) is TRUE. These are TRUE too: the tool schema and the laptop re-parse list only `local|container|attach`; `projectRecordOf`; the strict `isLoopbackHost` set and the plain-route token rule (`ws-server.ts`); `DaemonRecord` has no token fact; `hopPlan` has no production caller. The other cited lines were not opened.

**Attacks tried:**
- Silent fall-through: searched `packages/*/src` for `target`/`kind` branches on specs and places. The only one found is the factory's, now guarded. Nothing builds a daemon spec outside the unregistered parser.
- §7 pod trust (D11): the model cannot name `daemon`. A daemon target is never auto-answered, and neither is `local` from a daemon origin.
- Leave/tidy with a daemon origin (`hop-feed.ts:213`): `createHopLeave` returns `null`, so nothing is removed.
- Daemon pick: a dead newest record is filtered out; a refused newest one has no fall-back; this change adds no dial or other write. No protocol, persistence, broker or lifecycle change.

**Carry-over (pre-existing, not a finding here):** `hopPlan` is unwired, so none of the new refusals runs in production. RA3′ must call it before any daemon hop, as Notes/debt says. Without that, D10 and the jobs refusal protect nothing.

**Executor:** the diff matches the Implementation and stays within this task. The reviewer is a fresh context, but it is the same model as the plan's author (`claude-sonnet-5-5`), so blind spots may be shared. The commit names DeepSeek as executor.

**Signature note:** the spawn brief asked for `claude-opus-5-5`. This session reports `claude-sonnet-5-5`, so it is signed as that. If an Opus review is required, this one does not count as it.

*— claude-sonnet-5-5, 2026-11-30*
