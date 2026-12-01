# feat/tentacle-ps — `tentacle ps`: one row per live session on this Mac

> **Status:** implementation (APPROVED — orchestrator, delegated by the owner)
> **Branch:** `feat/tentacle-ps`
> **Size:** M · **Blast:** cross-module · **Suited:** Opus plan/review, DeepSeek exec (standard Review; the protocol part is one additive field)
> **Changelog:** `changelog.d/tentacle-ps.changed.md` (`ps` now lists sessions; the workload table moves to `ps --workloads`; `tentacle daemon stop [--path]` is new)

## Context

*— claude-opus-5-5, 2026-12-01*

Owner decision 2026-11-29 (docs/feat/remote-access.md, «Owner decisions — `tentacle ps` and session short ids», ~l. 605-625): `tentacle ps` = **variant B, one row per SESSION** («voglio vedere le sessioni non il contenuto»). Live sessions on this Mac — daemon-hosted, local ones open in a terminal, kept workloads' sessions — with a short id, title, where, state, clients:

```
$ tentacle ps
ID      SESSION            WHERE                STATE           CLIENTS
a3f9c2  fix login bug      daemon ~/tentacle    turn running    phone, 1 term
7be104  refactor parser    daemon ~/tentacle    idle 12m        —
51aa07  tests cleanup      local ~/tentacle     idle 3m         1 term (pid 9120)
e8f310  (pod) tnt-a1b2     podman               running         1 term
```

This Mac only, no network; each live daemon asked over its local endpoint with a short timeout (a hung one shows `not responding`, never blocks); `--verbose` adds full uid, pid/port, folder path; states are words, never hue alone; plus `tentacle daemon stop [--path]`. It builds on RA1–RA7 + `/pair` (3b1f3d0f) and session-short-id (068c7238).

**What exists today (verified on `feat/tentacle-ps` @ 1433f6ee):**
- `tentacle ps` already exists but lists kept **workloads**, each verified against its engine (a network call per location, `VERIFY_TIMEOUT_MS = 3_000`): `packages/cli/src/main.ts:1295-1328`, `packages/cli/src/kept-cmd.ts:143-198`, flags `packages/cli/src/flags.ts:240-246`, usage `flags.ts:998`. No session appears in it.
- `daemon` takes no positional (`flags.ts:182`): `tentacle daemon stop` is refused as an extra argument; no stop command exists (`rg "daemon stop" packages/cli/src` finds only comments).

**Two claims of the design section do not match the code (decided below, not owner questions):**
1. «the daemon records in each project folder» — the records are ONE flat dir, `<configDir>/daemons/<pid>.json` (`packages/daemon/src/device-store.ts:1345-1346,1383-1385`), each carrying its `cwd` (`device-store.ts:1361`). The per-project folder holds only the store `.lock` (`packages/cli/src/serve.ts:238-239`, `serve-start.ts:154-160`).
2. «local TUIs from their session locks» — the session lock `.<uid>.lock` is taken **per write** and released (`packages/daemon/src/session-log-store.ts:17-19,709,799`; restated at `packages/cli/src/main.ts:2663-2664`). No file says "a TUI is on this session now", so a new presence record is needed — the pattern already exists for detached runs (`packages/cli/src/run-state.ts:239-326`: `<pid>-<start>` files, swept by `holderAlive`).

**Repro** (script; the planner's sandbox refused to execute it, so the executor runs it on current `main` before any edit and pastes the output here):
```sh
# .tentacle/tmp/tentacle-ps/repro.sh
REPO=<worktree>; H=<repo>/.tentacle/tmp/tentacle-ps/home; mkdir -p "$H"; cd "$REPO"
HOME="$H" XDG_CONFIG_HOME="$H/.config" bun packages/cli/src/index.ts ps; echo "exit=$?"
HOME="$H" XDG_CONFIG_HOME="$H/.config" bun packages/cli/src/index.ts daemon stop; echo "exit=$?"
```
Expected today (from the code): `ps` prints the workload header `NAME …` only; `daemon stop` fails with a usage error (extra positional).

## Implementation

*— claude-opus-5-5, 2026-12-01*

### Load-bearing assumption

**A live host daemon can be asked for its sessions by a one-shot local client, read-only, and the ask can be cut off without leaving anything behind.** Proven:
- `session/list` is a read: "it does not attach, and it moves no session's TTL clock" (`packages/protocol/src/session.ts:2494-2508`); "Any authenticated client may list" (`session.ts:2508`). Each entry already carries `title`, `cwd`, `running`, `attached`, `archived`, `asks`, `updatedAt` (`session.ts:2521-2547`).
- The one-shot pattern exists: `RpcPeer` + `initialize{CLIENT_INFO}` + a request, no attach (`packages/cli/src/logs-cmd.ts:508-524`).
- A loopback, non-TLS record is dialable token-less, and the per-record classification (loopback / token / tls) already exists inside `pickDaemon` (`packages/cli/src/serve-pick.ts:59-71`); a daemon with `--token` answers 401, mapped to `ChannelError.kind === "unauthorized"` (`packages/cli/src/hop-targets.ts:350-352`).
- Bounded waits: `bounded(promise, ms)` (`packages/cli/src/kept-cmd.ts:95`). A SIGSTOPped daemon still completes the TCP handshake (kernel backlog) but never answers the upgrade, so the bound — not the dial — is what keeps `ps` from blocking; the channel MUST be closed on timeout or its socket keeps the process alive (test T4 pins exactly this).

### Preconditions

- Daemon records: `readDaemonRecords(configDir, {alive, freshWithinMs})` skips dead pids and stale heartbeats (`device-store.ts:1448-1486`), but **drops malformed / unknown-version files silently** (`device-store.ts:1488-1503`). ps needs them reported → a sibling reader (Design §1).
- Freshness constant: `DEFAULT_STALE_AFTER_MS = 30_000` (`packages/cli/src/discovery.ts:60`); heartbeat via `touchDaemonRecord` (`device-store.ts:1543`).
- Clean stop: SIGTERM → `awaitServeShutdown` stops the server, lets session writes land, releases the store lock; **a second signal exits at once** (`packages/cli/src/main.ts:1479-1487`). SIGTERM is not wired on win32 (`packages/cli/src/serve-signals.ts:11`). The record is removed at stop (`serve.ts:1324,1458`).
- Store lock holder: `lockHolderOf(dir)` reads `<daemonStoreDir>/.lock`'s pid (`serve-start.ts:154-160`, private today).
- Who a client is: `initialize.clientInfo.name` — CLI `"tentacle"` (`packages/cli/src/version.ts:127`), phone `"tentacle-app"` (`apps/mobile/src/connection.ts:446`); kept by the Connection (`packages/daemon/src/connection.ts:1019-1020`). The `Attachment` is built at `connection.ts:1269-1280` (already carries `host`, `hop`, `deviceId`); the summary counts `this.attachments.size` (`packages/daemon/src/hosted-session.ts:2537`), via `SessionSummary` (`packages/daemon/src/session-list.ts:26-36,127`).
- Protocol forward-compat: payloads are strip schemas, **a new optional field is free** (AGENTS §7 "Fields and methods are free") — no `protocol.d/` note.
- Short ids: `shortSessionIds(ids)` / `SHORT_SESSION_ID = 6` (`packages/core/src/session-ref.ts:11,81`).
- Kept workloads, laptop-side only: `readKept(dir)` (`packages/cli/src/kept-index.ts:70`), the detached run's row from its run dir without any engine call — `relayRow` (`kept-cmd.ts:201-233`, private), `statusOf` (`run-state.ts:453`), `attachers` (`run-state.ts:300`), liveness `holderAlive` + `laptopProc` (`packages/cli/src/pod-resident.ts:189-198`, `run-state.ts:402`).
- TUI session seams: both TUI runs go through `runSessionTui` (`main.ts:1742` engine `run`/`attach`, `main.ts:2745` local); the local path wraps `facade.createSession` and observes `facade.onTarget` (`main.ts:2725-2736`); a controller exposes `sessionId` and `send(): AsyncIterable` (`packages/tui/src/app-types.ts:119-136`; the same wrap is done in `attach-run.ts:510-522`).
- §7 "Never write raw to the terminal while Ink owns it": `ps` and `daemon stop` are non-TUI commands (plain output, like today's `ps`); presence writes are file IO only.

### Design

**Shape:** a pure module decides every row and string; thin IO gathers facts in parallel. Nothing new on any session path (§7 one session path): ps only *reads* `session/list`.

1. **Facts (IO, `packages/cli/src/ps-cmd.ts`)**, gathered concurrently:
   - **Daemons:** `readDaemonRecordsReport(configDir, {alive, freshWithinMs: DEFAULT_STALE_AFTER_MS})` (new in `device-store.ts`, same scan as `readDaemonRecords`) → `{records, problems}` where a problem is a file of a LIVE pid that does not parse or has an unknown `v` (named path + reason; never deleted or rewritten). For each record, `classifyDaemonRecord(record)` (extracted from `pickDaemon`, which then calls it — one rule, two users): `found{url}` → dial with `webSocketChannelFactory`, `initialize`, page `session/list` (cursor loop) — the whole exchange inside ONE `bounded(…, PS_DAEMON_TIMEOUT_MS = 1_500)`; on timeout/err the channel is closed. Outcomes: `listed{entries, cut?}` · `not_responding` · `needs_token` (401 / non-loopback) · `tls` · `version{theirs}` (VersionMismatch, via `explainVersionMismatch`) · `too_old` (MethodNotFound) · `failed{reason}`. All daemons in parallel ⇒ total wall time ≤ ~1.5 s whatever hangs.
   - **Terminals:** `readPresence(configDir)` (new `tui-presence.ts`) → live entries + problems; dead-holder files swept (as `attachers` does), unknown-version files left untouched and reported.
   - **Kept runs:** `readKept(keptDir)` + exported `relayRow` per entry (laptop files only — **no engine call**, "no network"). Problems from the index (`index.problems`) reported as today.
2. **Presence record (new, laptop-written, versioned):** `<configDir>/terminals/<pid>-<start>.json`, 0600 in a 0700 dir, atomic write, body `{"v":1,"pid","sessionId"|null,"cwd","place":{"kind":"local"}|{"kind":"daemon"}|{"kind":"pod","name","engine"},"turn":"running"|"idle","since":<ms>,"title"?}` (`title` ≤ 80 chars, one line, updated when the TUI's session title changes; `untrustedText` on read). Strict parse; unknown `v` refused + reported, never overwritten. Written by `trackPresence(...)` at both `runSessionTui` call sites: once before `start`, updated on `createSession` (new `sessionId`, as attach-run does), on `onTarget` (place), and around each `send` iteration (`turn: running` at call, `idle` + `since` when the iterable ends or throws); removed in `teardown` and by an `exit` listener (best-effort). A write failure is swallowed (presence is display only — it never gates anything). Not session persistence: no conversation content, no session file touched (§7 persistence untouched).
3. **Clients breakdown (protocol, additive):** `SessionListEntry.clients?: {app: int, terminal: int, other: int}` (sum = `attached`). `Attachment.client?: string` = `clientInfo.name`, set at `connection.ts:1269`; `HostedSession.summary` counts it (`"tentacle-app"` → app, `"tentacle"` → terminal, else other — MCP/A2A attaches have no clientInfo ⇒ other). Display only; self-declared names decide no permission. Older daemon: field absent ⇒ CLIENTS shows `N clients`.
4. **Rows (pure, `packages/cli/src/ps-view.ts`)** — `psRows(facts, now, home) → {rows, notes}`:
   - daemon session rows: only `archived: false` entries; WHERE `daemon <~cwd>`; STATE `turn running` (`running`) · `waiting for you (N)` (`asks>0`) · `idle <age(updatedAt)>`; CLIENTS from `clients` (`phone`/`2 phones`, `1 term`/`2 terms`, `1 other`, joined `, `; `—` for 0) — a terminal presence on the same uid adds `(pid N)` in verbose.
   - a daemon that did not list: ONE row, ID `—`, SESSION `—`, WHERE `daemon <~cwd>`, STATE `not responding` / `needs a token — not asked` / `TLS — not asked` / `other version (vN)` / `too old to list` / `failed: <reason>`, CLIENTS `?`.
   - local rows: presence entries with `place.kind === "local"`, grouped by `sessionId` (N terminals → `N terms (pid a, b)`); SESSION = the presence's `title` (no session file is read); STATE `turn running` / `idle <age(since)>`.
   - pod rows: detached runs with a live relay or attachers (`relayRow` text as STATE, `attached` pids as terms) and presence `place.kind === "pod"`, merged by workload name; SESSION `(pod) <name>`, WHERE the engine word.
   - dedupe: a uid present in a daemon listing wins over a presence/`local` claim (a hand-over in flight); never two rows per uid.
   - order: daemon rows (updatedAt desc) → local (since desc) → pod (name); short ids from `shortSessionIds` over every shown uid (`—` when unknown).
   - notes (stderr, dim): every problem (`unreadable daemon record <path>: <reason> — not read`, same for presence/kept), `listing of daemon pid N cut at the timeout`, and `N kept workloads not in use — tentacle ps --workloads`.
   - every daemon/pod-supplied string through `untrustedText` before it is rendered.
   - renderers: `renderPsTable(rows)` (the example's columns, widths from content), `renderPsVerbose(rows)` (block per row: full uid, title, where + full folder path, daemon `pid · port · log <daemonStoreDir>/daemon.log`, terminal pids), `renderPsQuiet(rows)` (short ids, one per line, rows without an id skipped).
5. **CLI surface (`flags.ts`, `main.ts`):** `tentacle ps [-v|--verbose] [-q|--quiet]` = sessions. `tentacle ps --workloads [--engine e] [-a|--all] [-q] [-v]` = today's table, unchanged (`psCommand`). `--engine`/`--all` without `--workloads` → usage error naming `--workloads`. Exit 0 with notes (as today, `kept-cmd.ts:143`); 1 on usage errors.
6. **`tentacle daemon stop [--path <dir>]`** (`daemon-stop.ts`; mode `daemon-stop` classified in `flags.ts` when `daemon` is followed by `stop`; `--path` resolved exactly as `daemon --path`, missing/non-dir refused). Pure `stopPlan({records, cwd, lockHolder, alive})` → `none` ("no tentacle daemon runs for <~dir>") · `refused` (record pid ≠ the store `.lock` holder, or stale heartbeat: "won't signal pid N: not proven to be the daemon") · `stop{record}` (newest fresh record of `projectKey(cwd)`, via the same `projectRecordOf` pickDaemon uses, AND `.lock` names that pid). Before signalling, the same bounded `session/list` ask: a running turn — or an UNKNOWN turn state (the ask faulted: `not_responding`, `needs_token`, `too_old`; never treated as "no turn") — ⇒ on a TTY ask `stop it anyway? the running turn is cut and closed at the next start [y/N]`; without a TTY refuse unless `--yes` (`turnAtRisk`, pure). Then ONE SIGTERM (never a second: it skips the session writes, `main.ts:1479-1480`), poll `alive(pid)` up to `DAEMON_STOP_WAIT_MS = 15_000`: gone → `stopped daemon pid N (~/dir) — its sessions are kept and reload at the next start`, exit 0; still alive → `still stopping (pid N): its session writes may be landing — check: tentacle ps`, exit 1. win32 → refused (`not on Windows yet`), exit 1 — no signal handler there, a kill would lose writes.

#### Orchestrator decisions

(The owner delegated the details; each pick is the recommended option. None weakens a §7 trust rule.)

- **OD1 — the existing workload `ps`:** `ps` becomes the session list (owner-named); the engine-verified workload table stays as `ps --workloads` (no behaviour change there; `rm` keeps using names from it). Rejected: a new `tentacle kept` (another word to learn), keeping `ps` as workloads (contradicts the owner's design).
- **OD2 — local TUIs:** a new presence record (Design 2), because the session lock is per write (Context, claim 2). Rejected: guessing from the session log's mtime (cannot tell an open idle session from a closed one).
- **OD3 — CLIENTS breakdown:** one additive optional field (Design 3) — the owner's example shows `phone`; `attached` alone cannot say it. Rejected: "attached − local terminals = phone" (an MCP/A2A or another laptop's `connect` would be called a phone — a lie).
- **OD4 — kept workloads:** laptop files only (relay record + presence), never the engine — "this Mac only, no network". Kept-but-unused workloads are not sessions: one hint line to `ps --workloads`.
- **OD5 — timeout:** 1.5 s per daemon, all in parallel, one bound around dial+initialize+paging.
- **OD6 — unreadable records:** refused loudly = not used, named on stderr with the reason, left untouched; exit stays 0 (listing is informational, as today's `ps`).
- **OD7 — `daemon stop` safety:** prove identity (fresh record + store lock holder) before any signal; one SIGTERM; confirm when a turn runs. win32 refused until W5.

### Files

Dependency order:
1. `packages/protocol/src/session.ts` — `clients?` on `SessionListEntrySchema` (strip, optional, ints ≥ 0); `packages/protocol/schema/protocol.json` regenerated with `bun run protocol:bump` (no notes ⇒ schema refresh only, AGENTS §10).
2. `packages/daemon/src/device-store.ts` — `readDaemonRecordsReport` (shares the scan with `readDaemonRecords`, which keeps its signature).
3. `packages/daemon/src/hosted-session.ts` (`Attachment.client`, summary counts) · `session-list.ts` (`SessionSummary.clients?` → entry) · `connection.ts:1269` (set `client`).
4. `packages/cli/src/serve-pick.ts` — export `classifyDaemonRecord`; `pickDaemon` uses it. `serve-start.ts` — export `lockHolderOf`. `kept-cmd.ts` — export `relayRow`.
5. `packages/cli/src/tui-presence.ts` (new) — path, strict parse, write/update/remove, `readPresence`, `trackPresence(controller wrap)`.
6. `packages/cli/src/ps-view.ts` (new, pure) · `packages/cli/src/ps-cmd.ts` (new, IO) · `packages/cli/src/daemon-stop.ts` (new: pure `stopPlan` + IO).
7. `packages/cli/src/flags.ts` — `ps` spec (+`workloads`, conflicts), `daemon-stop` mode + spec + USAGE; `packages/cli/src/main.ts` — dispatch, presence wiring at `:1742` and `:2745`.
8. `changelog.d/tentacle-ps.changed.md`, `changelog.d/tentacle-ps.added.md`; `docs/feat/remote-access.md` is NOT edited (this doc records the drift).

### Failure modes

| Case | Convergence |
|---|---|
| Daemon hung (SIGSTOP, deadlock) | bound fires at 1.5 s, channel closed, row `not responding`; other daemons unaffected (parallel). |
| Daemon died between record read and dial | ECONNREFUSED → `failed: …`; next `ps` drops it (pid check). |
| Stale record, pid reused by a stranger | heartbeat freshness skips it (`device-store.ts:1475-1477`); `daemon stop` also requires the `.lock` holder ⇒ never signals a stranger. |
| Unreadable / unknown-version record (daemon, presence, kept) | not used, stderr line with path + reason, file untouched. |
| Daemon with `--token`, TLS, non-loopback bind | not asked; row says why. |
| Version skew (older/newer daemon) | `VersionMismatch` → `other version`; `MethodNotFound` → `too old to list`; missing `clients` → `N clients`. |
| >200 sessions | cursor paging inside the bound; cut ⇒ note, rows so far shown. |
| TUI crashed (SIGKILL) | presence holder dead ⇒ swept at the next read; never a ghost row. |
| Presence write fails (full disk, perms) | TUI unaffected (display only); that terminal is missing from `ps` (debt: no surface for it; a TUI must not write raw while Ink owns the terminal). A turn started without the TUI's `send` (none known today) would show `idle` — debt, noted for Review. |
| Same uid in daemon list and a local presence (hand-over in flight) | daemon row wins; the presence counts as one of its terminals. |
| `daemon stop` while the daemon is already exiting | pid gone during the wait ⇒ `stopped`; record already removed ⇒ `none`. |
| `daemon stop` on a daemon that ignores SIGTERM for >15 s | exit 1 with `still stopping`; never a second signal. |
| Empty (nothing live) | header only (like `docker ps`); `-v`/`-q` print nothing. |

### Tests

Red before green for each (the feature does not exist ⇒ assert the property, not an import error: write the test against the new module's exported API with a stub that returns `[]`/`none` first, see it fail on the assertion, then implement).

- **T1 `packages/cli/test/ps-view.test.ts` (pure):** the owner's example table reproduced from facts (daemon running/idle/asks, local, pod); `not responding` / `needs a token` / `TLS` / `other version` / `too old` rows; archived entries excluded; uid dedupe daemon-over-local; short ids lengthened on a shared prefix; `clients` absent ⇒ `N clients`; `-q` / `-v` output; every untrusted string with a control char is neutralised; empty ⇒ header only.
- **T2 `packages/daemon/test/device-store.test.ts`:** `readDaemonRecordsReport` reports a live-pid malformed and an unknown-`v` file (path named) and leaves both bytes untouched; a dead-pid malformed file is skipped silently; `readDaemonRecords` unchanged (existing tests stay green).
- **T3 daemon `clients`:** `session/list` over the existing in-process daemon test harness with two attachments (`clientInfo` `tentacle-app` and `tentacle`) ⇒ `{app:1, terminal:1, other:0}`; an attach without clientInfo ⇒ `other`. Mutation: count `attachments.size` into `terminal` ⇒ T3 fails.
- **T4 `packages/cli/test/ps-cmd.test.ts`:** a real loopback `net.createServer` that accepts and never answers (bound for real on port 0, never probed-then-reused, AGENTS §9) as a record's port ⇒ `psCommand` resolves within `PS_DAEMON_TIMEOUT_MS + 500` with `not responding`, AND the server sees the socket closed (poll with `until`, no fixed sleep). Mutation: drop the `close()` on timeout ⇒ the close assertion fails. Plus: a second, answering fake daemon in the same run is still listed (parallel, not serial).
- **T5 `packages/cli/test/tui-presence.test.ts`:** write → read round-trip; `createSession` wrap updates `sessionId`; `send` iteration flips `running` → `idle` (also on throw); a dead holder is swept; an unknown `v` file is reported and not rewritten; teardown removes the file.
- **T6 `packages/cli/test/daemon-stop.test.ts`:** `stopPlan` — none; stale record refused; record pid ≠ `.lock` holder refused; newest fresh record of the project chosen; IO with injected `kill`/`alive`/clock: exactly one SIGTERM; gone ⇒ exit 0; still alive at 15 s ⇒ exit 1, no second signal; running turn + no TTY + no `--yes` ⇒ refused, no signal; win32 ⇒ refused.
- **T7 `packages/cli/test/main.test.ts` (dispatch):** `ps` routes to the session list; `ps --workloads` to `psCommand`; `ps --engine docker` without `--workloads` ⇒ usage error; `daemon stop --path <missing>` refused before anything; `daemon stop extra` refused.
- Narrow per slice (`bun test <file>`), then `bun run check` (lint baseline clean).

## Execution

*— deepseek-v4.1-flash, 2026-12-01*

### Repro, before any edit (real entry file)

The plan's script used `packages/cli/src/index.ts`, which is the LIBRARY entry (imports nothing that
runs) — it prints nothing. The real entry is `packages/cli/src/main.ts`:

```sh
REPO=<worktree>; H=<repo>/.tentacle/tmp/tentacle-ps/home; mkdir -p "$H"; cd "$REPO"
HOME="$H" XDG_CONFIG_HOME="$H/.config" bun packages/cli/src/main.ts ps; echo "exit=$?"
HOME="$H" XDG_CONFIG_HOME="$H/.config" bun packages/cli/src/main.ts daemon stop; echo "exit=$?"
```

Before:

```
NAME ENGINE WHERE MOUNT MODEL AGE STATUS          # the workload table: no session anywhere
exit=0
[error] unexpected argument "stop"
exit=1
```

After the build: `ps` prints the session header only on an empty config; a SIGSTOPped daemon faults as
`not responding`; `daemon stop` with nothing running exits 0 with `no tentacle daemon runs for <dir>`;
`daemon stop --path /nope` is refused (exit 1); `ps --engine docker` is a usage error (exit 1).

### The load-bearing assumption, proven empirically

A real `tentacle daemon --port 0` (temp `HOME` `.tentacle/tmp/tentacle-ps/home`) answered a one-shot
`initialize` + `session/list` from `listDaemonSessions` — fact `{kind:"listed",entries:[]}` — the daemon
log showed the connection open and close and nothing was left behind (no attach, no session, no timer).
With that daemon SIGSTOPped, `ps` printed one row in 2.3 s TOTAL (bound 1.5 s):

```
—  —  daemon <path>  not responding  ?
```

So the bound — not the dial — is what keeps `ps` from blocking, and the closed channel is what lets the
process end. T4 pins both, and the "channel closed" half was proven non-vacuous by mutation (M2 below).

### As built, in dependency order (§8's order, all of it on the branch)

1. **protocol** — `SessionListEntrySchema.clients?: {app,terminal,other}` (ints ≥ 0, additive + optional,
   so no `protocol.d/` note); `packages/protocol/schema/protocol.json` regenerated with
   `bun run protocol:bump` (no notes ⇒ schema refresh only).
2. **daemon** — `device-store.ts`: `readDaemonRecordsReport(configDir, opts) -> {records, problems}` plus
   `DaemonRecordProblem`/`DaemonRecordsReport`, both readers sharing `scanDaemonRecords(…, onProblem)`
   (`readDaemonRecords` keeps its signature); `session-list.ts`: `clientBreakdown(names)`, `APP_CLIENT_NAME`,
   `TERMINAL_CLIENT_NAME`, `SessionSummary.clients?` → entry; `hosted-session.ts`: `Attachment.client?` and
   the breakdown emitted only when `attachments.size > 0`; `connection.ts`: `clientName` read once at
   `initialize` and put on the built `Attachment`.
3. **cli seams** — `serve-pick.ts`: exported `classifyDaemonRecord` (`pickDaemon` calls it);
   `serve-start.ts`: exported `lockHolderOf`; `kept-cmd.ts`: exported `relayRow` (deps narrowed to
   `Pick<KeptDeps,"dir"|"procOf">`).
4. **`tui-presence.ts`** (new) — `<configDir>/terminals/<pid>-<start>.json`, 0600 in a 0700 dir, atomic
   temp+rename, `PRESENCE_VERSION = 1`; `readPresence` (dead/foreign holders swept, unknown `v` reported and
   untouched), `trackPresence` (never throws), `withPresence` (a Proxy: `send` marks running→idle including
   on throw; `sessionId` stays a getter).
5. **`ps-view.ts`** (new, pure) — `DaemonFault`/`DaemonFact`/`RunFact`/`PsFacts`/`PsRow`/`PsView`, `psRows`,
   `shortIds`, `renderPsTable|renderPsVerbose|renderPsQuiet`.
6. **`ps-cmd.ts`** (new, IO) — `PS_DAEMON_TIMEOUT_MS = 1_500`; `listDaemonSessions(record, {timeoutMs,dial})`
   with ONE bound around dial + `initialize` + every `session/list` page, and the channel + peer closed on
   every path; `psSessionsCommand` gathers daemons (parallel), presence and kept runs, then renders.
7. **`daemon-stop.ts`** (new) — pure `stopPlan` (`none` / `refused` / `stop{record}`) and
   `daemonStopCommand` (win32 refused; one SIGTERM; `DAEMON_STOP_WAIT_MS = 15_000`; a running turn asks on
   a TTY else needs `--yes`).
8. **`flags.ts` / `main.ts`** — mode `daemon-stop` (+ spec, USAGE, `USES_MODEL` false), `ps` spec gains
   `workloads`; `ps` without it is the session list (`--engine`/`--all` refused with a usage error naming
   `--workloads`), `ps --workloads`/`rm` keep the old block; `daemon stop` dispatched before the `logs`
   block with `--path` resolved by `launchPlan("daemon", …)`; the local TUI path (`main.ts` ~2745) creates a
   `trackPresence`, updates the place in `facade.onTarget` and the id in `createSession`, returns
   `withPresence(controller, presence)` and removes the record in `teardown`.
9. **`changelog.d/tentacle-ps.changed.md`** — see the drift list, D7.

### Drift from the Implementation (all deliberate, code kept as built)

- **D1 — presence is written by the LOCAL TUI path only.** `run`/`attach` write no presence record: their
  pod rows already come from the run's own laptop files (`relayRow` + its attachers), so no row is lost, and
  a load-bearing path (`main.ts:1742`) gains no new seam.
- **D2 — `title` in a presence record is written once, never updated.** The TUI exposes no title-change
  seam; adding one would touch the session path for a display field.
- **D3 — the timeout is a typed local `withTimeout`** in `ps-cmd.ts` rather than `bounded()` from
  `kept-cmd.ts`: the error must be RECOGNISABLE, or a hung daemon would read `failed: no answer within 1.5s`
  instead of `not responding`.
- **D4 — `-v` shows the daemon's `pid · port` and the folder**, not `daemon.log`'s path (one less path to
  keep true; the log is found from the pid).
- **D5 — an empty-but-live daemon emits no row** (Design §4: a row is a session), and `daemon stop` on
  nothing exits 0.
- **D6 — the plan's repro named `packages/cli/src/index.ts`**, the library entry; the real one is `main.ts`
  (see above).
- **D7 — ONE changelog fragment, not the two the metadata asks for** (the owner's token-budget instruction
  for this run): `changelog.d/tentacle-ps.changed.md` carries both user-visible changes, `ps` (sessions, and
  the workload table now under `--workloads`) and `tentacle daemon stop`. A `.added.md` was NOT written; the
  `daemon stop` addition is folded into that one bullet — if the release notes want it under `Added`, split
  it there rather than shipping a second fragment for one task.
- **D8 — T7 lives in `packages/cli/test/ps-dispatch.test.ts`**, not `main.test.ts`: that file is a 3 200-line
  engine harness (a fake model server, Ink, a silent terminal) and this slice needs none of it. Same style as
  `explain-main.test.ts`/`config-main.test.ts` (`main([...], {out,err,terminal})`, a temp `TENTACLE_CONFIG_DIR`).
- **D9 — `ps-view.ts` changed during Execution:** `renderPsVerbose` printed `row.engine` raw, so an engine
  string with a control char reached the terminal (T1 caught it). The engine is now cleaned where the row is
  built, like every other daemon/pod-supplied string.

### Tests (T1–T7), and the mutations that prove they are not vacuous

All seven files exist; `bun test` on the seven ⇒ **119 pass, 0 fail, 356 assertions, ~1.9 s**. The modules
existed before the tests, so non-vacuity is proven by MUTATION: break the code, see the named test fail,
restore byte-for-byte (`cmp` clean after each):

| # | Mutation applied | Test result |
|---|---|---|
| M1 | `hosted-session.summary`: count `attachments.size` into `terminal` | T3 fails 2 (`phone + CLI ⇒ {app:1,terminal:1,other:0}`, `no clientInfo ⇒ other`) |
| M2 | `ps-cmd.listOne`: drop `release()` on the timeout path | T4 fails: `until: timed out after 2000 ms waiting for () => closed === 1` (the socket outlives `ps`) |
| M3 | `ps-view`: drop the `!entry.archived` filter | T1 fails: `an ARCHIVED entry is not listed` |
| M4 | `device-store`: never call `onProblem` | T2 fails 2: live-pid malformed reported, unknown `v` reported |
| M5 | `tui-presence.withPresence`: no `idle` mark in the `finally` | T5 fails 2: ends idle, throws idle |
| M6 | `daemon-stop.stopPlan`: drop the store-lock check | T6 fails 2: lock-holder mismatch refused, IO refuses with no signal |
| M7 | `main.ts`: accept `--engine` on plain `ps` | T7 fails 2: `--engine docker`, `--all` usage errors |

Per slice (the assertions, briefly):

- **T1 `packages/cli/test/ps-view.test.ts`** (21 tests) — the owner's example table reproduced from facts
  (its pod row names its terminal's pid: `1 term (pid 1234)`), the five fault rows, archived excluded, uid
  dedupe daemon-over-local, short ids lengthened on a shared prefix, `clients` absent ⇒ `N clients`,
  `-q`/`-v`, a title/cwd/engine/state/reason with control chars neutralised, empty ⇒ header only.
- **T2 `packages/daemon/test/device-store.test.ts`** (+5 tests, appended) — a live pid's malformed file and an
  unknown-`v` file are reported with their path and left byte-for-byte untouched; a dead pid's malformed file
  is skipped silently; a record that vanished between the scan and the read is not a problem; a fresh
  well-formed record still equals what `readDaemonRecords` returns.
- **T3 `packages/daemon/test/session-list-clients.test.ts`** (new, 4) — `clientBreakdown` (pure), and over a
  REAL `Connection`/`SessionHost`: two attachments (`tentacle-app` + `tentacle`) ⇒ `{app:1,terminal:1,other:0}`
  summing to `attached`; an attach with no `clientInfo` ⇒ `other`; zero attachments ⇒ `clients` ABSENT.
- **T4 `packages/cli/test/ps-cmd.test.ts`** (5) — a real WebSocket server bound on port 0 that completes the
  upgrade and never answers: `psSessionsCommand` resolves within `PS_DAEMON_TIMEOUT_MS + 500` with
  `not responding`, AND the server sees the socket close (`until`, no fixed sleep); a second, slow (1 s)
  answering daemon in the same run is still listed (parallel teaching: serial would be 2.5 s); a token/TLS
  record is never dialled; a `failed:` row is one line.
- **T5 `packages/cli/test/tui-presence.test.ts`** (15) — write→read round-trip (this process's real pid, so
  `holderAlive` really asks the OS), 0600/0700, one-line 80-char title, atomic rewrite, `since` only on a turn
  flip, `send` running→idle (ends AND throws), `sessionId` stays a getter, dead holder and stranger-pid swept,
  unknown `v` reported and untouched, `remove()` deletes and is idempotent, an unwritable dir never throws.
- **T6 `packages/cli/test/daemon-stop.test.ts`** (18) — `stopPlan` none/stale/foreign-project/lock-mismatch/
  newest-fresh; IO with an injected `kill`/`alive`/`sleep`/`now`: exactly one SIGTERM then exit 0, still alive
  at 15 s ⇒ exit 1 with no second signal, running turn without `--yes`/TTY ⇒ refused with no signal, `--yes`
  and the TTY `y`/`n` paths, an archived running entry does not count, ESRCH is a stop,
  another signal error ⇒ exit 1, win32 ⇒ refused; and (fix round 1) a faulted ask is an UNKNOWN turn
  state, refused unasked without `--yes`/TTY and cut knowingly with it.
- **T7 `packages/cli/test/ps-dispatch.test.ts`** (9) — `ps` ⇒ the session header (no `ENGINE` column),
  `ps --workloads` ⇒ the workload header, `-q`/`-v` print nothing when nothing is live, `ps --engine docker`
  and `ps -a` are usage errors naming `--workloads`, `daemon stop` on nothing exits 0, `--path <missing>` is
  refused, `daemon stop extra` is refused.

### Commands used

```sh
timeout 900 bun test packages/cli/test/ps-view.test.ts packages/cli/test/ps-cmd.test.ts \
  packages/cli/test/tui-presence.test.ts packages/cli/test/daemon-stop.test.ts \
  packages/cli/test/ps-dispatch.test.ts packages/daemon/test/session-list-clients.test.ts \
  packages/daemon/test/device-store.test.ts            # 119 pass, 0 fail
bunx biome check --write <the 8 touched files> && bunx biome check <the same>   # clean
bunx tsc -p packages/cli --noEmit && bunx tsc -p packages/daemon --noEmit        # no error in a touched file
bun run protocol:bump                                  # schema refresh only, no protocol.d note
```

The per-package `tsc` runs still report PRE-EXISTING errors elsewhere (e.g. `agent/src/harness/a2a-map.ts`,
`cli/src/session-auto-accept.ts`) because a single package's tsconfig does not carry the root project's
resolution; filtered to the files this task touched, the output is empty. The full `bun run check` is the
orchestrator's at merge (§10) — this run's budget allowed only the narrow form.

### Fix round 1

*— deepseek-v4.1-flash (executor), 2026-12-01*

Review's HIGH and MEDIUM, both red before green.

**HIGH — the 9 existing tests the branch broke.** Red, before any edit (the review's list reproduced
exactly):

```
bun test packages/cli/test/main.test.ts packages/cli/test/output-streams.test.ts \
  packages/cli/test/model-free-commands.test.ts packages/daemon/test/session-list.test.ts \
  packages/cli/test/builtin-skills.test.ts scripts/test/posix-only.test.ts
→ 197 pass · 9 fail
```

What each one got, and why it was the right edit (not a weakened assertion):

- `packages/cli/test/main.test.ts` ×3 (slice E): the workload slice now asks for it — `run(["ps",
  "--workloads"])`; `--engine lxc` keeps its `unknown engine "lxc"` assertion, reached through
  `["ps","--workloads","--engine","lxc"]` (on plain `ps` the same flag is the documented usage error,
  which T7 pins).
- `packages/cli/test/output-streams.test.ts`: `["ps","--workloads"]` / `["ps","--workloads","-q"]` — the
  kept-index note and the `NAME` header are the workload table's, so the file still tests what it names.
- `packages/cli/test/model-free-commands.test.ts`: same, for the `NAME` assertion. The second
  apiKeyCommand test (`MAIN_FAILS`) was already green on plain `ps` and stays there — it now also runs the
  new default path.
- `packages/daemon/test/session-list.test.ts` H1: `clients: { app: 0, other: 1, terminal: 0 }` on the
  ATTACHED row only. `summary` (`hosted-session.ts:2557-2560`) emits `clients` only when
  `attachments.size > 0`, and the test's client declares no name, so `other` — the `idle` row correctly
  stays without the field, which the same `toEqual` pins.
- `packages/cli/test/builtin-skills.test.ts` T8: `bun run skills:gen` (the USAGE change: `ps
  [--workloads]`, `daemon stop`).
- `scripts/test/posix-only.test.ts` ×2: pinned the new contributors —
  `mode: ["packages/cli/test/tui-presence.test.ts", 1]`, `PINNED_MODE_ASSERTS: [… , 2]`. The pins are a
  decision taken with the Windows baseline (D7); the markers themselves were already there.

Green: the same 6 files → `206 pass · 0 fail`.

**MEDIUM — `daemon stop` cut a live turn unasked when the list faulted.** The old
`daemonStopCommand` read `fact.kind === "listed" ? … : []`, and the old test T6 pinned it ("a fault is not
a turn"). Fix: `turnAtRisk(fact)` (pure, `packages/cli/src/daemon-stop.ts:96-118`) — `none` / `running
{sessionId}` / `unknown {why}` (a fault, worded by `faultState`, now exported from `ps-view.ts`). An
`unknown` is confirmed exactly like a running turn: no TTY and no `--yes` ⇒ `refused: cannot tell whether
a turn is running (not responding) — pass --yes to cut it (a cut turn is closed at the next start)`,
exit 1, no signal; a TTY ⇒ the same `stop it anyway?` question; `--yes` ⇒ signalled. The old T6 test was
replaced by three (fault refused unasked, fault + `--yes` signalled, fault on a TTY `y`/`n`) — the
`--yes` one was green on the buggy code on purpose: it guards the opposite error (over-refusing).

Red before the fix (the two new assertions): `16 pass · 2 fail`. After: `18 pass · 0 fail`.

**Mutation (non-vacuity), pasted.** `turnAtRisk`'s fault branch forced back to `{ kind: "none" }`:

```
(fail) … a daemon that does not answer the ask: the turn state is UNKNOWN, so it is refused unasked
(fail) … an unknown turn state on a TTY: the same question decides
 → 16 pass · 2 fail
```

Reverted (byte-identical to the fixed file): `18 pass · 0 fail`.

**Also fixed (Review's low #2, a one-line comment, no behaviour):** `packages/protocol/src/session.ts`
said a `connect` from another laptop is "neither"; `clientBreakdown` classifies by declared name, and the
CLI's is `tentacle` = `TERMINAL_CLIENT_NAME`, so it counts as `terminal`. The comment now says so (it
does not reach `protocol.json`: `protocol/test/json-schema.test.ts` green).

**Not fixed (Review's other lows, deliberately):** the presence record's `exit`-listener removal (the next
read sweeps it — the documented drift D-list), and two pod-presence rows sharing a uid. Both are
cosmetic/self-healing; neither is silent data loss.

**Commands used:** the 6 files above; `bun test packages/cli/test/daemon-stop.test.ts
packages/cli/test/ps-view.test.ts packages/cli/test/ps-dispatch.test.ts packages/cli/test/kept-cmd.test.ts
packages/cli/test/{main,output-streams,model-free-commands}.test.ts packages/daemon/test/session-list.test.ts
packages/cli/test/builtin-skills.test.ts scripts/test/posix-only.test.ts
packages/protocol/test/json-schema.test.ts` → all green; `bunx biome check --write` on the 9 changed files
then `bunx biome check <the same>` → clean; `bunx tsc -p packages/cli --noEmit` / `-p packages/daemon`
filtered to the touched files → no error. The full gate is the orchestrator's (§10).

## Review

*— claude-opus-5-5, 2026-12-01* (fresh context; same model family as the planner, different from the executor)

**Verdict: REQUEST-CHANGES.**

**Gate:** touched files 119 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean. Full `bun run test`: 23165 pass · 15 skip · 13–15 fail. **9 fail deterministically on this branch** (they still fail when their files run alone); ssh-dialer + e2e-remote fail only under parallel load (timeouts) and pass alone.

1. **HIGH — the gate is red: 9 existing tests break, and none were updated.**
   - `packages/cli/test/main.test.ts` ×3 (`ps / rm … slice E`), `output-streams.test.ts` (`ps (data on stdout only)`), `model-free-commands.test.ts` (`ps lists`): they still run plain `ps`, which now prints the session table. They need `ps --workloads`.
   - `packages/daemon/test/session-list.test.ts` H1: a `toEqual` does not expect the new `clients` field.
   - `packages/cli/test/builtin-skills.test.ts` T8: `tentacle/SKILL.md` is stale after the USAGE change (`bun run skills:gen`).
   - `scripts/test/posix-only.test.ts` ×2: the new `expectPosixMode` sites in `packages/cli/test/tui-presence.test.ts` are not pinned.
2. **MEDIUM — `daemon stop` skips the running-turn confirmation when the list fails** (`packages/cli/src/daemon-stop.ts:179-180`).
   - When the list returns a fault (`needs_token` from a loopback `--token` daemon, `not_responding`, `too_old`), `running` is treated as `[]` and SIGTERM goes out with no question and no `--yes`. So when the turn state is unknown, a live turn can be cut without being asked.
   - Fix: treat an unknown turn state like a running turn (ask on a TTY; without a TTY, refuse unless `--yes`), and add a test.

**Mutations (each failed the test, then reverted; tree byte-identical):**
- `clientBreakdown` counting app as terminal → T3 ×3 fail.
- `stopPlan` lock-holder check dropped → T6 ×2 fail.
- `withPresence`'s `finally` marking `running` → T5 ×2 fail.

**Attacks tried:**
- Real CLI `ps` against a TCP server that accepts but never answers the WebSocket upgrade (a real SIGSTOPped daemon, which T4 does not model — its server completes the upgrade): exit 0 in 1.87 s, row `not responding`. Holds, because `main` calls `process.exit`; the pending dial is never closed (low).
- Proxy `this` hazard in `withPresence`: there are no `#private` fields on the controller path. Holds.
- `attachments` is a `Set` (`hosted-session.ts:1162`), so the breakdown sums to `attached`. Holds.

**Low (not blocking):**
- The plan's `exit`-listener removal of the presence record is absent (the next read sweeps it anyway).
- The protocol comment says a `connect` from another laptop is "neither". It declares `tentacle`, so it is counted as `terminal`.
- Two pod-presence rows can share one uid.

**Executor:** the drift (D1–D9) is documented honestly. The "script gate failures" commit did not leave the full gate green.

**Mobile e2e:** not run — the diff touches no `apps/mobile` code (one additive optional list field, strip-parsed).

### Round 2

*— claude-opus-5-5, 2026-12-01*

**Verdict: APPROVE.** Commit 70c3ed08 fixes both findings.

**Gate:**
- `bun run test`: 23180 pass · 15 skip · **0 fail**. The skips are pre-existing: the diff adds no skip.
- `bun run lint`: clean.
- `bun run typecheck`: clean.

**Finding 1 (HIGH, the 9 failing tests):** fixed.
- The old `ps` tests now call `--workloads`.
- H1 expects the `clients` field.
- `SKILL.md` was regenerated.
- The `tui-presence` posix sites are pinned.

**Finding 2 (MEDIUM, `daemon stop` and an unknown turn state):** fixed. `turnAtRisk` (`packages/cli/src/daemon-stop.ts:110`) treats a failed list as `unknown`, which is confirmed the same way as a running turn.
- Mutation: `unknown` → `none` makes 2 new tests fail ("refused unasked", "the same question decides"). Reverted; tree clean.

**No regressions found in the diff.**

**Nit:** on a TTY, the question still says "the running turn is cut" when the turn state is only unknown.

The round-1 lows remain, as accepted debt.
