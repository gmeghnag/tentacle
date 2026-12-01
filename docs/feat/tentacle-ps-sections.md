# feat/tentacle-ps-sections — `tentacle ps`: SESSIONS · DAEMONS · WORKLOADS

> **Superseded for plain `ps`** by `docs/feat/ps-how-to-reach.md`: one table replaces the sections.

> **Status:** implementation (APPROVED — planner, decisions delegated by the owner)
> **Branch:** `feat/tentacle-ps-sections`
> **Size:** S · **Blast:** contained (CLI listing; one additive export in `@tentacle/k8s`, OD10) · **Suited:** Sonnet, standard Review
> **Changelog:** the unreleased `tentacle-ps.changed.md` bullet, rewritten and renamed `changelog.d/tentacle-ps-sections.changed.md`; **no second fragment** (OD12, amended in Execution)

## Context

*— claude-sonnet-5-5, 2026-12-01*

Follow-up of the merged `docs/feat/tentacle-ps.md`. Owner 01/12 («Sì, lancialo»): `tentacle ps` with no flags prints up to three sections, like `kubectl get pod,svc`, each only when it has rows. Owner-approved mockup:

```
$ tentacle ps
SESSIONS
ID       SESSION     WHERE    STATE   CLIENTS
dcc0ce   (pod) ssa   docker   idle    —

DAEMONS
FOLDER        PID     PORT   SESSIONS   RELAY   STATE
~/assistant   41210   4001   3          on      needs a token

WORKLOADS
NAME                ENGINE   WHERE   MOUNT        AGE   STATUS
tentacle-c219402f   podman   local   ~/tentacle   25d   unreachable
podman local: not reachable — run podman machine start
```

Requirements: one blank line between sections; nothing at all → `No sessions, daemons or workloads.`; `--sessions` / `--daemons` / `--workloads` print only that table (`--engine`/`--all` keep working with `--workloads`); `-q` stays session ids; `-v` as today; engines queried in parallel under a short bound; an unreachable or slow engine is ONE note line, never a block or a failure; the footer «N kept workloads not in use» is removed.

Today (this branch @ 81cffb62): plain `ps` prints only the session table and never dials an engine (`packages/cli/src/main.ts:1352-1372`, `ps-cmd.ts:231-239`); the engine table needs `--workloads` (`main.ts:1375-1410`); `--sessions` / `--daemons` do not exist (`flags.ts:242-252`).

**Repro** (why a timer alone cannot bound the engine query), run 2026-12-01 from `.tentacle/tmp/tentacle-ps-sections/block.ts`:

```ts
import { writeFileSync } from "node:fs";
import { loadKubeClientOptions } from "<worktree>/packages/k8s/src/kube-auth.ts";

const path = `${import.meta.dir}/kubeconfig`;
const plugin = { command: "sh", args: ["-c", 'sleep 2; echo "{}"'] };
writeFileSync(path, JSON.stringify({
  apiVersion: "v1", kind: "Config", "current-context": "c",
  contexts: [{ name: "c", context: { cluster: "x", user: "u" } }],
  clusters: [{ name: "x", cluster: { server: "https://127.0.0.1:1" } }],
  users: [{ name: "u", user: { exec: plugin } }],
}));
const t0 = Date.now();
setTimeout(() => console.log(`300 ms timer fired after ${Date.now() - t0} ms`), 300);
loadKubeClientOptions({ path });
console.log(`loadKubeClientOptions returned after ${Date.now() - t0} ms`);
```

```
loadKubeClientOptions returned after 2057 ms
300 ms timer fired after 2058 ms
```

## Implementation

*— claude-sonnet-5-5, 2026-12-01* · **APPROVED**

### Load-bearing assumption

**Building an engine host and asking it can both sit under one timer without blocking the event loop.** It is FALSE today for one path, and the change must fix it:

- `verify` calls `deps.hostFor(entry)` synchronously and bounds only `describe` (`kept-cmd.ts:105-116`).
- For a k8s entry without a `server` override, `buildEngineHost` calls `loadKubeClientOptions` (`engine-select.ts:607-628`), which runs the kubeconfig exec plugin with `Bun.spawnSync` and no timeout (`kube-auth.ts:59-68`, `129-130`). The Repro shows the loop frozen: a slow plugin would delay `ps`, and the daemons' timers with it, without limit.

The other paths hold: docker/podman host construction is endpoint resolution plus a lazy client (`engine-select.ts:637-661`); the dial happens inside `describe`; `ssh` is an async child (`ssh-dialer.ts:75-76`) killed by the exit net (`packages/exec/src/process-group.ts:166-207`); the CLI ends with `process.exit(await main(...))` (`main.ts:2972-2973`), so an abandoned socket or request cannot keep `ps` alive.

### Preconditions

- Entries are already verified in parallel (`kept-cmd.ts:168-174`); `bounded` rejects past `ms` (`kept-cmd.ts:96-102`); today's bound is 3 s (`kept-cmd.ts:54`).
- Daemons are asked in parallel under `PS_DAEMON_TIMEOUT_MS` = 1500 (`ps-cmd.ts:43`, `241`); faults come back as `DaemonFact`, never a throw.
- The workload table, `gone` hiding and notes are pure (`kept.ts:363`, `396-425`, `537-550`).
- A daemon record carries pid, port, cwd, `addresses`, `serveId` (`device-store.ts:1355-1377`) but no relay flag. `serve` appends `<relay>/d/<serveId>/e2e` to `addresses` exactly when the relay is on (`serve.ts:1224`, `1282-1312`; format `protocol/src/relay.ts:542`). The list is cut to `MAX_PAIRING_ADDRESSES` = 8 with the relay LAST (`device-store.ts:1422-1427`, `pairing.ts:50`).
- A daemon that needs a token or uses TLS is not listed, so its session count is unknown (`serve-pick.ts:50-63`, `ps-cmd.ts:89-95`, `111-118`).
- §7: WHERE to dial still comes only from the laptop index; `hostFor` is built from the entry (`main.ts:1391`). Exec plugins come from the user's own kubeconfig. Nothing pod-originated gains an effect. No trust rule changes.

#### Orchestrator decisions

| # | Question | Decision (recommended, taken) |
|---|---|---|
| OD1 | «minus the daemon rows» | The rows that describe a DAEMON (fault rows: no id, session `—`) move to DAEMONS. Daemon-hosted SESSION rows (`daemon ~/x`) stay in SESSIONS. |
| OD2 | MODEL column | One workload table, as in the mockup (no MODEL), in plain `ps` and `--workloads`. `-v` still shows the model. |
| OD3 | Headers when filtered | Section titles only in the plain view. A filter prints the bare table; empty → header row only (today's `--workloads`). |
| OD4 | Combining flags | `--sessions`, `--daemons`, `--workloads` are pairwise exclusive. `--engine`/`--all` only with `--workloads` (refused otherwise, as today). |
| OD5 | `-q` / `-v` | `-q` and `--sessions -q`: session short ids. `-v` and `--sessions -v`: today's blocks, daemon fault blocks included. Neither queries an engine. `--daemons -q`: pids; `--daemons -v`: one block per daemon. `--workloads -q`/`-v`: as today. |
| OD6 | SESSIONS count | Non-archived entries listed; `N+` when the listing was cut; `?` when the daemon was not listed (the mockup's `3` beside `needs a token` cannot be known without reading the daemon's files — never guessed). |
| OD7 | RELAY cell | From the record, no format change: `on` if an address ends `/d/<serveId>/e2e`; else `?` if there is no `serveId` or the list holds 8 entries (the relay one may be cut off); else `off`. It means "this daemon runs with the relay enabled", not "connected now". |
| OD8 | STATE words | `ok` for a listed daemon; otherwise `faultState`, with `needs a token — not asked` shortened to `needs a token` (the mockup). |
| OD9 | Bounds | Plain `ps`: `PS_ENGINE_TIMEOUT_MS` = 1500. `--workloads` and `rm` keep 3 s and the synchronous kubeconfig loader, so a slow or browser-based login keeps working there. |
| OD10 | Exec plugin | Additive `loadKubeClientOptionsAsync` in `@tentacle/k8s`, used only by plain `ps`. Rejected: `spawnSync` with a timeout (still blocks, once per entry); skipping k8s in plain `ps` (hides rows). |
| OD11 | Note | `<engine> <where>: not reachable — <cause>`; the missing-socket causes are `run podman machine start` / `is Docker Desktop running?`. One per engine+where. Dim, STDERR (`docs/fix/cli-output-streams.md`), written after the table, so it sits under WORKLOADS; engine notes come first. Same text for `--workloads`. |
| OD12 | Changelog | Rewrite `changelog.d/tentacle-ps.changed.md`. |

### Design

1. **`@tentacle/k8s` `kube-auth.ts`.** Split `loadKubeClientOptions` into two private steps (resolve the context from the file; assemble the options from `ctx` + exec status). The sync function keeps its behaviour. Add `loadKubeClientOptionsAsync(options & { execTimeoutMs })`: the plugin runs with `Bun.spawn` (`stdin: "ignore"`, piped output, `timeout: execTimeoutMs`, `killSignal: "SIGKILL"`). Decide the timeout from `proc.exited`/`signalCode` and do **not** await the streams after a kill (a grandchild may hold the pipe). Start draining both streams before awaiting exit. Errors name the plugin, as the sync path does.
2. **`engine-select.ts`.** `EngineHostIO` gains the kube loader (default: the sync one), used at the `loadKubeClientOptions` call. Add `buildEngineHostBounded(kind, options, execTimeoutMs, io)`: non-k8s or a `server` override → `buildEngineHost` unchanged; else preload with the async loader (same namespace/context rule) and call `buildEngineHost` with a loader returning the preloaded options. One namespace/context rule, not two. The async loader is injectable for tests.
3. **`kept.ts`.** `renderTable` drops MODEL. `unreachableNote` per OD11.
4. **`kept-cmd.ts`.** `KeptDeps.hostFor` may return `EngineHost | Promise<EngineHost>`. `verify` puts build + `describe` inside one `bounded` call (an async closure, so a synchronous builder still runs before the timer starts: unchanged for `rm`). Export `verifyKept(entries, { all }, deps)` → `{ rows, notes, kube }` (verify in parallel, `relayRow`, sort, `shownInPs`, notes deduped by engine+where); `psCommand` uses it.
5. **`ps-view.ts` (all branching and strings).**
   - `PsRow` gains `fault?: true`; `renderPsTable` omits those rows; `renderPsVerbose` keeps them.
   - `PsView` gains `daemons: PsDaemonRow[]` (folder via `untrustedText(formatMount(...))`, pid, port, sessions, relay, state), in record order. `relayWord(record)` implements OD7.
   - `renderDaemonTable`, `renderDaemonVerbose`, `renderDaemonQuiet`; one shared column-padding helper.
   - `renderPsOverview({ sessions, daemons, workloads })` (`workloads` = table lines, empty when there are no rows): title + table for each non-empty section, `""` between them; all empty → `["No sessions, daemons or workloads."]`. "Non-empty sessions" is judged after removing fault rows.
   - Delete `keptIdle` and its footer.
6. **`ps-cmd.ts` (gather + print only).** Options gain `only?: "sessions" | "daemons"`. `PsDeps` gains a **required** `workloads: Pick<KeptDeps, "hostFor" | "kubeconfig" | "timeoutMs">` (`timeoutMs` defaults to `PS_ENGINE_TIMEOUT_MS`). Only the plain view (no `only`, no `-q`/`-v`) calls `verifyKept`, in one `Promise.all` with the daemon asks; the index is read once and its problems reported once. `-q`/`-v` and the filtered views never touch an engine; `--sessions` and `-q` still ask the daemons (they hold the sessions).
7. **`flags.ts`.** `ps` bools `sessions`, `daemons`; the three pairwise conflicts. Usage: `tentacle ps [--sessions|--daemons|--workloads] [-q|--quiet] [-v|--verbose] [--engine kubernetes|docker|podman] [-a|--all] (--engine/--all need --workloads)`.
8. **`main.ts`.** Pass `only` and the workload deps: `hostFor` = `buildEngineHostBounded(..., PS_ENGINE_TIMEOUT_MS - 200)` so the plugin is killed before `ps` exits. Refusal text: `--engine and --all filter workloads: add --workloads`. Replace the stale `ps` help block (`main.ts:379-382`).

### Files

1. `packages/k8s/src/kube-auth.ts` (+ new `packages/k8s/test/kube-auth.test.ts`)
2. `packages/cli/src/engine-select.ts`
3. `packages/cli/src/kept.ts`
4. `packages/cli/src/kept-cmd.ts`
5. `packages/cli/src/ps-view.ts`
6. `packages/cli/src/ps-cmd.ts`
7. `packages/cli/src/flags.ts`
8. `packages/cli/src/main.ts`
9. `docs/guide/running.md` (~l.188-213: the three sections, no MODEL column, new note text), `changelog.d/tentacle-ps.changed.md`
10. Tests that pin changed behaviour: `ps-view`, `ps-cmd`, `ps-dispatch`, `kept-cmd`, `kept-where` (`.test.ts`), `main.test.ts:2544`, any other table pin the run reveals.

`daemon-stop.ts:112` reuses `faultState` and picks up the shorter word; no edit.

### Failure modes

| Case | Convergence |
|---|---|
| Engine hangs (build or `describe`) | `unreachable` row + one note after 1.5 s; sessions and daemons printed; exit 0 |
| Exec plugin slow or waiting for a login | Killed at 1.3 s; same note. `ps --workloads` still waits for it. A plugin may open a browser before the kill (as pre-`tentacle-ps` `ps` did) |
| Host cannot be built / plugin fails / rejects after the bound | `unreachable` note; the late rejection is already handled by the race |
| Several entries on one dead location | Rows all listed, one note |
| Only `gone` workloads | Hidden → section omitted (`--workloads -a` lists them) |
| Daemon hung / token / TLS / other version | One DAEMONS row with the word, SESSIONS `?`; no session row |
| Listing cut with partial pages | Session rows shown, count `N+`, existing cut note |
| Broken daemon, presence or kept file | STDERR note as today; with no other rows, STDOUT still says `No sessions, daemons or workloads.` |
| Older record without `serveId`, or 8 addresses without a relay match | RELAY `?` |
| Untrusted folder / engine text | `untrustedText` on every cell |

### Tests

Red first on the current code (an assertion, not an import error: write dispatch/cmd tests against existing entry points before adding new exports; for new pure functions add a stub returning `[]`). Fake engines as in `kept-cmd.test.ts`, fake daemons as in `ps-cmd.test.ts`; no real engine.

- **`ps-view`:** all 8 empty/non-empty combinations (titles, one blank line, the nothing line); fault rows absent from the session table and present in `-v`; a daemon with only a fault yields no SESSIONS section; the mockup's rows; count with archived entries, `N+`, `?`; relay `on`/`off`/`?` (no `serveId`; 8 addresses; another id's `/d/` path → `off`); control characters in a folder; no footer.
- **`ps-cmd`, parallel:** the fake daemon answers `session/list` only after the fake `describe` was called (serial gathering times it out → red); no fixed sleep as a sync point.
- **`ps-cmd`, bound:** a `describe` that never settles and, separately, an async `hostFor` that never settles, with a small `timeoutMs` → sessions printed, one note, exit 0, row `unreachable`. Mutation: leave the build outside `bounded` → red.
- **`ps-cmd`:** `-q`, `-v`, `--sessions`, `--daemons` call `hostFor` zero times; plain `ps` omits a `gone` row; two entries on one dead location → one note.
- **`k8s`:** temp kubeconfig whose plugin is `sh -c 'sleep 5; echo {}'`, `execTimeoutMs` 200 → rejects naming the plugin well before 5 s and a timer armed before the call fires meanwhile (skip on win32); a fast plugin yields the same token as the sync loader; a non-zero exit carries stderr. Mutation: `spawnSync` → red.
- **`engine-select`:** `buildEngineHostBounded` preloads with the entry's context and namespace; a `server` override never calls the loader.
- **`ps-dispatch`:** empty config → the nothing line; a kept docker entry at a nonexistent socket → `WORKLOADS`, `unreachable`, one note; each filter prints only its header; each pair of filters is a usage error; `--engine` without `--workloads` refused.
- **`kept` / `kept-where`:** no MODEL column; the note strings.

### Validation

`bun test packages/cli/test/ps-view.test.ts` (and each touched file) per slice, then `bun run check` against the clean lint baseline.

### Notes / debt

- A daemon whose heartbeat is over 30 s stale is skipped (`ps-cmd.ts:227`), so a long-stopped one is in no section. Unchanged.
- N entries on one exec-auth context start N plugins at once; no per-context cache.
- A reachable but slow (cold `ssh`) engine can read `unreachable` in plain `ps`; the note says `no answer within 1.5s`, and `--workloads` allows 3 s.

## Execution

*— claude-sonnet-5-5, 2026-12-01*

**Load-bearing check re-run** (`.tentacle/tmp/tentacle-ps-sections/block.ts`, before any edit): `loadKubeClientOptions returned after 2060 ms`, `300 ms timer fired after 2063 ms`. The assumption is false on that path, as planned.

**Done, in the Files order**, each red (on an assertion; new exports stubbed first) before green:

| Slice | As built | Red on the old code |
|---|---|---|
| 1 `kube-auth.ts` | `readKubeContext` + `assembleKubeOptions`; `loadKubeClientOptionsAsync` | 1 fail (timer never fired) |
| 2 `engine-select.ts` | `kubeTarget`, `buildEngineHostBounded`, optional `loadKube` / `loadKubeAsync` on `EngineHostIO` | 2 fail |
| 3 `kept.ts` | no MODEL, new note, `padColumns` | 10 fail (3 files, shared pins) |
| 4 `kept-cmd.ts` | build + `describe` in one bound; `verifyKept` | 2 fail |
| 5 `ps-view.ts` | DAEMONS rows and renderers, `renderPsOverview`, footer gone | 9 fail |
| 6 `ps-cmd.ts` | `only`, required `workloads`, one `Promise.all` | 12 fail |
| 7–8 `flags.ts`, `main.ts` | filters, conflicts, bounded `hostFor`, help | 6 fail |
| 9 docs | `running.md`, changelog fragment, generated `SKILL.md` | — |

**Drift from Implementation**
- `padColumns` (the shared padding helper) lives in `kept.ts`: `ps-view.ts` already imports from it, and all three tables use it.
- `verifyKept` takes `KeptEntry[]`.
- `scripts/test/posix-only.test.ts`: pin for the 3 win32 skips of the new `kube-auth.test.ts` (the gate pins every skip).
- `packages/config/builtin-skills/tentacle/SKILL.md` regenerated with `bun run skills:gen` (it embeds the `ps` usage line).
- Changelog: the executor brief asked for a fragment named after this slug, OD12 for one rewritten bullet and no second: the rewritten fragment was **renamed** `tentacle-ps-sections.changed.md`.
- No schema change: `protocol.json` untouched.

**Mutations** (applied, run, reverted by hand)

| Mutation | Result |
|---|---|
| async loader uses `spawnSync` | `a slow plugin is killed…` fail (5064 ms) |
| host built outside `bounded` | `ps-cmd` and `kept-cmd` never-settling builder tests time out |
| daemons gathered before engines | `parallel: …` fail (`not responding`) |
| every view asks the engines | `never ask an engine` fail |
| sessions section judged with fault rows | `only a fault yields no SESSIONS section` fail |
| relay: any `/d/` address | `RELAY: …` fail |
| archived entries counted | 4 `DAEMONS` / overview tests fail |
| `buildEngineHostBounded` = sync build | 2 fail |
| `daemons`/`workloads` conflict dropped | `two filters are a usage error` fail |

**Acceptance, real CLI** (isolated HOME/config; `.tentacle/tmp/tentacle-ps-sections/e2e.ts`: a kept pod whose exec plugin is `sleep 8`, a kept docker entry on a missing socket):

```
$ tentacle ps   (exit 0, 1690 ms)
WORKLOADS
NAME    ENGINE       WHERE      MOUNT   AGE   STATUS
box     docker       local      —       now   unreachable
pod-a   kubernetes   x/agents   —       now   unreachable
--- stderr ---
docker local: not reachable — is Docker Desktop running?
kubernetes x/agents: not reachable — exec credential plugin "sh" failed: no answer within 1.3s
```

**Gate:** touched and covering test files, 26 files: 607 pass, 1 skip, 0 fail; `biome check` on `packages/cli`, `packages/k8s` (src/test) and `posix-only.test.ts`: clean. Full suite, typecheck and repo lint are the orchestrator's; not run here.

### Fix round 1

*— claude-sonnet-5-5, 2026-12-01* (review round 1)

| # | Fix | Red before |
|---|---|---|
| 1 HIGH | `kept-cmd.ts` `verify`: a ready host is `describe`d in the same tick; only a promise from `hostFor` is awaited. New `kept-cmd` test: a synchronous builder that blocks past the bound on the second entry | `a … unreachable — no answer within 0.05s` |
| 2 MEDIUM | `ps-view.ts` `unlistedNotes`; `ps-cmd.ts` writes one STDERR note per unlisted daemon in `--sessions`, `-q`, `--sessions -q` only (plain, `-v`, `--daemons*` already show the fault). `running.md` says so | STDERR `[]` |
| 3 MEDIUM | `ps-dispatch` test: kept k8s entry, plugin `exec sleep 8`, plain `ps` → the 1.3 s note. No production change; `posix-only.test.ts` pins its win32 skip | wiring already right: red by mutation only |

**Drift from Implementation:** the stderr note of finding 2 is not in the Design; it closes the silent drop the review found.

**Mutations** (applied by hand, test file run, reverted by hand)

| Mutation | Result |
|---|---|
| `verify` awaits every host | `a synchronous builder: …` fail (62 pass, 1 fail) |
| no unlisted notes | `--sessions, -q, --sessions -q: one note…` fail (15/1) |
| note every view | `a view that SHOWS the daemon's fault gets no note` + the parallel-daemons test fail (14/2) |
| listed daemons noted too | `…one note per unlisted daemon` fail (15/1) |
| plain-`ps` `hostFor` = sync `buildEngineHost` | `ps kills a slow kubeconfig exec plugin…` fail, `JSON Parse error` after 8054 ms (11/1) |

**Review repro** (`review-slow.ts`, real `psCommand` + exec plugin): 6 entries at 0.8 s: main 6/6, branch 6/6 answered; 2 entries at 4 s: main 2/2, branch 2/2.

**Gate:** 10 test files (`kept-cmd`, `ps-cmd`, `ps-dispatch`, `ps-view`, `kept-where`, `main`, `engine-select`, `daemon-stop`, `posix-only`, `kube-auth`): 308 pass, 0 fail; `biome check packages/cli/src packages/cli/test scripts/test/posix-only.test.ts`: clean. Full suite, typecheck and repo lint not run here.

### Fix round 1

*— claude-sonnet-5-5, 2026-12-01* (second chain, after review round 3)

The latest review (round 3) is PASS with no HIGH/MEDIUM: **no code or test changed**, so no new red test or mutation; no tests run.

**Open, not done:** `runs/tentacle-ps-sections-chain.log` (11:29) says this loop was forced because the merge into `main` conflicts in `packages/k8s/src/kube-auth.ts` (W9, `feat/windows-k8s`; `git log HEAD..main` lists 3 commits on that file and `posix-only.test.ts`). It asks to merge `main`, build the async plugin run on W9's `runExecPlugin`/`execPluginEnv`, run the full gate and commit. That note was not part of this executor's brief, which forbids commits and the full suite; the orchestrator has to assign it. The conflict itself was not re-checked here.

## Review

*— claude-sonnet-5-5, 2026-12-01* (fresh context). The spawn prompt asked for the signature `claude-opus-5-5`; the session reports `claude-sonnet-5-5`, so that is what is signed. Same model as planner and executor: shared blind spots are possible.

**Verdict: REQUEST-CHANGES**

1. **HIGH — `ps --workloads` reports healthy clusters `unreachable`** (`packages/cli/src/kept-cmd.ts:116-121`). `describe` now starts one microtask after `hostFor`, so every synchronous build of the later entries (`spawnSync` exec plugin) runs first, while earlier entries' 3 s timers are already ticking. On main `describe` started before the next build. Real `psCommand` + `buildEngineHost` + exec plugin + local API server in its own process (`.tentacle/tmp/tentacle-ps-sections/review-slow.ts`, `review-server.ts`):
   - 6 entries, plugin 0.8 s: main 6/6 answered; branch `pod-4`, `pod-5` `unreachable — no answer within 3s`.
   - 2 entries, plugin 4 s: main 2/2 answered; branch `pod-0` `unreachable`.

   Breaks OD9 («a slow or browser-based login keeps working there») and Design 4 («unchanged»). Suggested: for a non-promise `hostFor` result call `describe` in the same tick; red test: two entries, a synchronous builder that blocks longer than `timeoutMs` on the second, an immediately resolving `describe`.
2. **MEDIUM — `ps --sessions` is silent about a daemon that did not list** (`packages/cli/src/ps-view.ts:384`, `ps-cmd.ts:299-313`). Hung daemon: stdout is the header only (`-q`: nothing), stderr empty, exit 0. On main that table carried the fault row. DAEMONS is not printed in this view, so the daemon's sessions vanish without a word (AGENTS §8: no silent drop). Suggested: one STDERR note per fault in `--sessions` / `-q`.
3. **MEDIUM — the OD10 wiring is unpinned** (`packages/cli/src/main.ts:1377-1384`). Mutation: `hostFor` back to the synchronous `buildEngineHost` → `ps-view`, `ps-cmd`, `ps-dispatch`, `kept-cmd`, `main`, `engine-select` tests show no failure from it. That restores the unbounded freeze of the Repro. Needs a dispatch test: kept k8s entry with a slow exec plugin, plain `ps` returns the 1.3 s note.

**Gate:** 10 touched test files: 306 pass, 0 fail. `bun run lint` clean, `bun run typecheck` clean. Full suite not run.

**Mutations** (each reverted; `git status` clean before this section):

| Mutation | Result |
|---|---|
| async loader uses the sync plugin run | killed (`kube-auth`) |
| note dedup keyed per entry | killed (2 tests) |
| full address list → `off` | killed |
| cut listing loses `+` | killed |
| plain `ps` default bound removed | killed |
| `main.ts` `hostFor` synchronous | **survived** (finding 3) |

**Premises:** old `verify` bounded only `describe`, sync `spawnSync` loader, parallel verify, `PS_DAEMON_TIMEOUT_MS`, `ssh` `BatchMode` async child, relay address `<relay>/d/<serveId>/e2e` appended last (`serveId` = `relayIdOf(secret)`, `serve.ts:1224`, `1282-1312`), cap 8 (`pairing.ts:50`): TRUE. «A synchronous builder runs before the timer starts: unchanged» holds for sequential `rm`, FALSE for parallel `--workloads` (finding 1). The Repro was not re-run as a script; the first mutation shows the same freeze.

**Attacks that found nothing:** `ssh` prompting on the TTY during plain `ps` (`BatchMode=yes`); another `spawnSync` on the plain-`ps` host path beyond the `ps` process probe; relay cell with a mismatched id; WHERE/trust (still from the laptop index only); late rejection after the bound (handled by the race).

**Executor:** drift and mutations reported plainly; the shared-pin and gate scope are stated. The ordering change in `verify` was not tested with a blocking synchronous builder.

### Round 2

*— claude-sonnet-5-5, 2026-12-01* (same session as round 1; diff `5fd8bf5f..62559135`)

**Verdict: PASS**

| Finding | Check | Mutation (reverted) |
|---|---|---|
| 1 HIGH | fixed: `review-slow.ts` re-run, 6 × 0.8 s: main 6/6, branch 6/6 answered; 2 × 4 s: 2/2 and 2/2. A synchronous throw from builder or `describe` stays inside `verify`'s `try` | `verify` awaits every host → new `kept-cmd` test fails |
| 2 MEDIUM | fixed: notes only in `--sessions`, `-q`, `--sessions -q`; `running.md` updated | notes dropped → `ps-cmd` test fails |
| 3 MEDIUM | pinned by `ps-dispatch` | `main.ts` synchronous `hostFor` → test fails |

`62559135` touches only `ssh-dialer.test.ts` (waits for the `101` instead of 2 s of sleeps): outside the task's feature, test-only; passes here. No new HIGH/MEDIUM.

**Gate:** 12 test files: 352 pass, 0 fail; `bun run typecheck` and `bun run lint` clean. Full suite not run. Tree clean before this section.

## Review

*— claude-sonnet-5-5, 2026-12-01* (round 3, fresh context). The spawn prompt asked for the signature `claude-opus-5-5`; the session reports `claude-sonnet-5-5`, so that is what is signed. Same model as planner and executor: shared blind spots are possible.

**Verdict: PASS** (`main...a48ecf7d`; no new HIGH/MEDIUM)

**Gate:** the touched test files plus `daemon-stop` and `packages/config/test`: 903 pass, 0 fail (52 files); `bun run typecheck` and `bun run lint` clean. Full suite not run.

**Mutations** (`.tentacle/tmp/tentacle-ps-sections/r3-mut.ts`, file restored after each; 14/14 killed): fault-only SESSIONS section; archived counted; no `serveId` → `off`; fault rows in the table; raw folder; streams awaited after kill; server override loads the kubeconfig; context dropped; build outside the bound; long exec timeout; filter conflict removed; `-q` asks engines; filtered view asks engines; `gone` shown.

**Real CLI process** (`r3-e2e.ts`, temp config and HOME, local fake API):

| Case | Result |
|---|---|
| nothing | the nothing line, exit 0 |
| plugin `sleep 8`, grandchild holds the pipe, 3 entries | exit at 1.6 s, one note |
| plugin exits 0, background child holds stdout | exit at 1.8 s, `unreachable` |
| 8 entries, 0.6 s plugin, plain `ps` | all answered (`gone`, hidden) |
| same, `--workloads -a` | all 8 answered, none `unreachable` |

**§7:** WHERE still comes from the laptop index (`hostOptionsFor(entry)`); engine and plugin text is sanitised; no secret in argv; no new pod-to-laptop effect.

**Not covered:** a plugin prompting on `/dev/tty` and killed at 1.3 s was not tried. Plugins slower than about 1.3 s read `unreachable` in plain `ps` (documented debt).
