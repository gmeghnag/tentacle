# feat/remote-access-u0c — hand a session over: `session/release` and `session/open{adopt}`

Type: feat · Size: M · Blast: load-bearing · Suited: Opus plan + fresh-context Opus review, DeepSeek exec

> **Status:** implementation (APPROVED — owner delegated the details, 2026-11-30)
> **Branch:** `feat/remote-access-u0c`
> **Changelog:** `changelog.d/remote-access-u0c.changed.md` (the version bump: upgrade laptop + daemon together; Execution D-d). The hand-over itself: no user path calls the new method or field until RA3′ (`/remote-control`), which owns the user-visible fragment. The protocol break is recorded by `protocol.d/remote-access-u0c.md`.

## Context

*— claude-opus-5-5, 2026-11-30*

Slice U0c of `docs/feat/remote-access.md` (Slices table `:581`, Execution order `:604`). It builds on:
- U0a (`f868e470`): the v6 ownership marker `{host, logHead, title?}` (`daemon-state-file.ts:104`, `:119-126`, `encodeOwnerMarker` `:361`) and the classifier `daemon/src/session-owner.ts`.
- U0b (`0d9356be`): one store per project, `<configDir>/sessions/<projectKey>/`; a laptop-view store refuses every write of a daemon-owned uid under `.<uid>.lock`; the daemon reload ignores laptop sessions and BLOCKS a `host: "daemon"` marker with a notice (`packages/cli/src/serve.ts:1048-1056`, U0b D7: "U0c teaches the adopt path").

U0c adds the hand-over itself, as the doc's adopt/release table specifies (`remote-access.md:525-533`): the SAME file changes owner, with one uid and one copy, and `messages` never cross the wire. U0c is the daemon + protocol half, plus the laptop store's two flip primitives that the crash table needs. RA3′ wires them into the TUI hop.

**Repro** (`.tentacle/tmp/remote-access-u0c/repro.ts`, run from the worktree at `d859b3f1`, 2026-11-30):

```ts
import { Method, OpenParamsSchema } from "../../worktrees/remote-access-u0c/packages/protocol/src/index.ts";
import {
  encodeOwnerMarker,
  parseSidecar,
} from "../../worktrees/remote-access-u0c/packages/daemon/src/daemon-state-file.ts";

console.log("session/release method:", Object.values(Method).includes("session/release" as never));
console.log("open{adopt} parsed:", JSON.stringify(OpenParamsSchema.parse({ sessionId: "s1", adopt: true })));
const marker = encodeOwnerMarker({ id: "s1", host: "daemon", logHead: { seq: 3, id: "e3" } });
const p = parseSidecar(marker, "s1");
console.log("persister.load of a host:daemon marker:", p.ok ? "ok" : p.reason);
```

```
session/release method: false
open{adopt} parsed: {"sessionId":"s1"}
persister.load of a host:daemon marker: the state file is an ownership marker (host "daemon"), not a daemon session state
```

There is no release method, `adopt` is stripped, and the daemon's loader (`session-persister.ts:445`) refuses a marker.

## Implementation

*— claude-opus-5-5, 2026-11-30* · **APPROVED** (owner delegated the details. No AGENTS §7 trust rule is weakened: the daemon adopts only a uid whose sidecar the LAPTOP flipped to `host: "daemon"`, so it never loads a laptop session by itself. No new session-log entry type, so there is no `critical: true` question.)

### Load-bearing assumption

**Every write of one uid, by the laptop or by the daemon, AND every ownership flip runs under the same cross-process `.<uid>.lock`. So a compare-and-swap of `<uid>.state.json` made under that lock leaves exactly one owner, even when the laptop and the daemon race.**

- `run()` takes `this.lock(id)` before every op except `fork` (`session-log-store.ts:633`), and the state op writes under it (`:647`).
- The lock is a file per uid in the store dir, `.<uid>.lock` (`:371-372`), taken with an exclusive create, `open(path, "wx")` (`:1110-1117`). Two processes and two store instances therefore exclude each other through the file, not through a shared in-memory queue.
- Since U0b both sides share one directory (`remote-access-u0b.md` D1), so they share one lock per uid.
- The state file is written atomically: temp, fsync, rename (`writeStateLocked`, `:769-778`). A reader sees the old owner or the new one, never a torn file.

The new ops below (`handToDaemon`, `takeBack`, `claim`) are new `Op` kinds run by `run()`, so they inherit the lock.

### Preconditions

- **The classifier** (`session-owner.ts:33-49`): no sidecar or a `host: "laptop"` marker → laptop; a v1–v5 unit or a `host: "daemon"` marker → daemon; unreadable → nobody. `laptopWriteRefusal` (`:89-105`) is the laptop's write gate. `refuseUnwritable` applies it in `run()` for every op except `forget` (`session-log-store.ts:638`).
- **The marker schema exists and is strict.** v6 carries exactly `format, schemaVersion, id, host, logHead, title?`, and an extra key refuses the file (`daemon-state-file.ts:560-584`). Only a newer build writes v6; an older build refuses it loudly (U0a).
- **The daemon's one-session load is `persister.load(id)`** (`session-persister.ts:419-455`): flush, `readRaw`, header, `parseSidecar`, `parseLogFile`, then `rebuild`. `rebuild` folds the log THROUGH `logHead` (`foldThrough`, `session-log-file.ts:361-376`). When paired, the history is `through[0..k] + tail` (`daemon-state-file.ts:651-738`). It checks `sameProject(header.cwd)`.
- **`SessionHost.restore(record)`** is the reload path, used at start (`serve.ts:1080`) and by a reopen (`session-host.ts:1256`). It continues the log lineage when `record.paired` (`:1654`), is synchronous, and is never refused by the limits (`:1612`). It throws when the id is already known (`:1616`).
- **`prepareOpen` is the one async pre-step of an open**, and it dedupes concurrent loads through `this.loads` (`session-host.ts:1150-1208`). `open` is synchronous, and it checks deleted → live → archived → create in that order (`:1221-1300`).
- **The connection dispatches requests concurrently** (AGENTS §7 "Don't serialize the RPC peer"). `open` awaits only `prepareOpen` (`connection.ts:1192-1193`).
- **Release eligibility can be read off the session.** `running` (`hosted-session.ts:2488`), `attachedCount` (`:2510`), `liveness().busy` = running ‖ background children ‖ armed schedules (`:2541-2556`), the shell jobs (`this.jobs?.list()`, `:2527`) and the queue the `queued` update publishes (`:2314`).
- **A close emits `session_closed`, detaches everyone and ends jobs, apps and previews** (`hosted-session.ts:5578-5663`). `archive(after)` captures the state around that close (`:5666-5685`). `persister.archive` → `capture` → `unit` writes the log tail, then the sidecar, as ONE store `write` op (`session-persister.ts:216-236`, `:357-397`).
- **The start-up reload already routes a `host: "daemon"` marker to one branch** (`serve.ts:1048`), which U0c replaces.
- **Version skew without a bump:** `OpenParamsSchema` is a strip object (`session.ts:1852`), so an older daemon drops `adopt`. Then a sidecar-less open is `UnknownSession` (`session-host.ts:1267`), and `session/release` is `MethodNotFound`. Both are definite errors, so no silent drop is possible. D5 bumps anyway, for a clean message.

### Design

**1. Protocol** (`@tentacle/protocol`).
- `OpenParams.adopt?: boolean`: "take over `sessionId`, which the laptop handed to this daemon". With `adopt: true`:
  - live → attach, as today. This makes a retried adopt idempotent.
  - deleted → `SessionDeleted`.
  - archived → `SessionArchived`, as today.
  - otherwise → the adopt path (design 4).
  - `create`, `messages`, `title`, `settings`, `logBase`, `autoAccept` and `capabilities` are IGNORED: the file is the truth. The comment block at `session.ts:1667-1718` gains this case.
- `Method.Release = "session/release"`. Params `{ sessionId }`, result `{}`, a strip object. Registered in `methods.ts` next to `SessionDelete` (`:376-379`).
- `DomainErrorCode.ReleaseRefused` = the next free code (`-32023` today, `jsonrpc.ts:97`). Its `data` is `{ reason: ReleaseRefusedReason }`, where the reason is `"turn" | "queued" | "attached" | "children" | "jobs" | "schedules"`. It follows the `PairingRefusedReason` pattern (`device.ts:94-128`): the reasons list plus an `is…` guard, and an unknown reason reads as a generic refusal.
- No new `session/update` kind. A release ends the session with the existing `session_closed{reason:"closed"}` (`updates.ts:336-338`). So `client/mapping.ts` is NOT touched (§7 "wire both ends" applies to updates; here the two ends are the request schema + the daemon handler + the client call).
- `protocol.d/remote-access-u0c.md` (D5). `packages/protocol/schema/protocol.json` is regenerated with `bun run schema:export`, and again by the orchestrator at merge.

**2. Pure: `rebuildFromMarker`** (`daemon-state-file.ts`, beside `rebuild`). Input: a `ParsedLogFile`, a `host: "daemon"` marker, `sameProject` and `now`. It refuses, with a reason, unless ALL of these hold:
- the marker's `logHead` is the LAST entry of the log's current segment (the laptop wrote it at the tip under the lock, and laptop writes refuse after it);
- `foldThrough` is non-null;
- the segment has no open turn (`openTurns.length === 0`; a hand-over happens only at an idle boundary, `session-hop.md` D4).

Otherwise it builds the minimal v1 sidecar:
- `{id, logHead, k: through.length, tail: [], turns: [], enqueueIds: [], returned: []}`;
- `lastActiveAt = updatedAt = now`;
- `title` = the segment's last title entry, encoded as the laptop store's `titleOf` does (`session-log-store.ts:290-296`; export or share it, do not copy).

It then returns `rebuild(parsed, thatSidecar, sameProject)`. A marker therefore loads through the SAME projection as a unit, with `paired: true`.

**3. Store** (`session-log-store.ts`): three new `Op` kinds, each run by `run()` under the lock. They bypass the generic `refuseUnwritable` and do their own check.
- **`handToDaemon(id): Promise<LogCursor>`** (laptop view only; it throws if `!laptop`):
  - the sidecar must pass `laptopWriteRefusal === null`, else `OwnerRefusedError`;
  - no fork may be pending (`writers.get(id)?.forks`);
  - the log must parse, its current segment must have ≥ 1 entry and no open turn, else a refusal with a reason.
  - It then writes `encodeOwnerMarker({id, host:"daemon", logHead: <last entry>})` and drops the writer state (`writers.delete(id)`). It returns the head.
- **`takeBack(id, logHead)`** (laptop view only): this is the rollback.
  - The sidecar must parse as a `host: "daemon"` MARKER whose `logHead` equals the argument. Else `OwnerRefusedError("the daemon has taken session <8>")`. A unit means the daemon claimed it.
  - It then writes `encodeOwnerMarker({id, host:"laptop", logHead})`.
- **`claim(id, expect, sidecarText)`** (daemon view only; it throws if `laptop`):
  - The sidecar must be a `host: "daemon"` marker with `logHead === expect`, else `OwnerRefusedError`.
  - It then writes `sidecarText` (a unit). The log is untouched: it already holds everything through `expect`.

**4. Persister + host: adopt = ONE one-session reload path.**
- `persister.load(id)` uses `parseStateFile` instead of `parseSidecar`:
  - a unit → `rebuild`, as today;
  - a `host: "daemon"` marker → `rebuildFromMarker`, returning `{ok, record, marker: logHead}`;
  - a `host: "laptop"` marker → `{ok:false, reason:"it is a laptop session"}`.
- New `persister.adopt(id): Promise<LoadedRecord>` = `load(id)`, which must come back via a marker, then `store.claim(id, marker.logHead, encodeSidecar(sidecarOf(record)))`, then return the record. A refused claim returns `{ok:false, reason:"taken back by the laptop", takenBack:true}`.
- **The start-up reload** (`serve.ts:1048-1056`, the D7 block): a daemon marker → `persister.adopt(id)` → `sessionHost.restore(record)`, counted as restored.
  - `takenBack` → `continue` with no notice: it is the laptop's now.
  - Any other failure → `block` plus the existing "skipped … (left as is)" notice.
- **`SessionHost.prepareOpen`** with `adopt: true`, an id that is not live, archived or deleted, and a persister:
  1. `admitLive()` FIRST. The refusal (`TooManySessions`) happens before anything is written, so a rollback is clean.
  2. `persister.adopt(id)`, shared through `this.loads`.
  3. A failure → `RpcError(InvalidParams, "session <id> was not handed to the daemon: <reason>")`. The files are untouched, and the id is NOT blocked: it may be the laptop's.
- **`open`** with `adopt: true` and a prepared record → `restore(prepared)`, then attach, `created: false`. The limits are not re-checked (restore semantics). With no persister (a pod or the worker), adopt → `UnknownSession`.

**5. Release** (`SessionHost.release(id, requester)` + `Connection.releaseSession`).
1. **Refusals**, from a NEW pure module `daemon/src/session-release.ts`: `releaseRefusal({running, queued, others, children, jobs, schedules}) → ReleaseRefusedReason | null`.
   - `others` = `attachedCount` minus the requester's own attachment (the D7c rule, `session-hop.md:275-290`).
   - The session must be live on this connection; else `UnknownSession`.
   - A refusal → `ReleaseRefused{reason}`, with nothing changed.
2. **Seal and capture:** `persister.release(id, (after) => hosted.archive(after))`. It is a sibling of `persister.archive` with no `archivedAt`. Its unit's sidecar is `encodeOwnerMarker({id, host:"laptop", logHead: record.logHead, title: record.title})` instead of `sidecarOf(record)`: ONE store `write` op, so the log tail lands first and the marker is its commit.
   - The session leaves `sessions` at once: not archived, not reaped, not listed.
3. **Write landed** → `persister.forget(id)`, then answer `{}`.
4. **Write failed** → re-read the sidecar.
   - A `host: "laptop"` marker → answer `{}`: it landed.
   - Otherwise → `restore(record)` as a live DETACHED session (still the daemon's: its old unit is on disk), then answer an `InternalError`: "release failed: <reason> — the session stays on the daemon".

Ordering: `close` emits `session_closed` to the requester BEFORE the response. The client routes until it gets the answer (design 6).

**6. Client** (`remote-client.ts`).
- `adoptSession(sessionId, listener?)`: it registers an entry with an empty seed and opens it through `openOn` with `{sessionId, adopt: true}` only (no `create`, no `messages`). It awaits `whenLive`.
  - A reconnect re-opens it as a plain attach (`adopt` is not sticky). After a daemon restart the uid is a claimed unit, so the reload already made it live.
  - On error it drops the entry, like the create path (`:2287-2294`).
- `releaseSession(sessionId): Promise<void>`: like `endSession` (`:2333-2345`), it routes until the answer and forgets the entry on success.
  - Unlike `endSession`, it REJECTS: the `RpcError` (with `ReleaseRefused` data), or a link-down error.
  - The caller (RA3′) must tell "refused" (still the daemon's) from "unknown" (re-read the sidecar).

#### Orchestrator decisions

- **D1 — U0c ships the laptop store's flip primitives** (`handToDaemon`, `takeBack`), not only the daemon half. **Why:** the TODO's done-criterion is "a crash at every step of the table converges (in-memory rig + a real store)", and half the table's steps are laptop writes. RA3′ then only calls them. **Rejected:** leaving them to RA3′, which would leave U0c's crash tests half-real.
- **D2 — both reverse flips are compare-and-swaps under the lock** (`claim` expects the daemon marker; `takeBack` expects the same marker). **Why:** a lost `open{adopt}` response is ambiguous. With unconditional writes, a laptop rollback racing a daemon that did adopt leaves two writers (the daemon's store has no owner check). With CAS exactly one wins (load-bearing assumption). **Rejected:** "rollback only on a definite error". That is necessary but not sufficient (an error after the claim, e.g. a send failure), and it is untestable as a property.
- **D3 — the adopt claims (marker → unit) BEFORE `restore` and before the answer**, in the one path shared with the start-up reload. **Why:** while the marker is still on disk, a `takeBack` could flip a session the daemon already holds live. **Rejected:** keeping the marker until the session's first natural unit write.
- **D4 — release is ONE store write: the log tail plus the `host: "laptop"` marker as its sidecar.** **Why:** it reuses the existing write-then-sidecar commit order (§7: "a write lands when its sidecar does"). A crash before the sidecar leaves the old unit, so the session is still the daemon's (table row "crash before the flip"). **Rejected:** a unit then a separate marker op, which adds a window and an op for no gain.
- **D5 — breaking note `protocol.d/remote-access-u0c.md`.** This is a drift from `remote-access.md:558` ("no bump is needed"): the brief asks for the note, and it is the cleaner shape. Skew without the bump IS safe (Preconditions), but it surfaces mid-hop as an opaque `UnknownSession` / `MethodNotFound`. The bump makes a laptop on this build fail at `initialize` with `VersionMismatch` against an older `tentacle daemon` (e.g. the owner's `~/assistant` daemon before its restart). Note text: "session/release (new method), session/open{adopt} (new field), ReleaseRefused (new error code): an older daemon would refuse a hand-over mid-hop as UnknownSession/MethodNotFound; the bump makes the mismatch a clean VersionMismatch at initialize". Pre-public, no compat shim (§7).
- **D6 — a typed `ReleaseRefused{reason}`**, not `InvalidParams` plus a string. RA3′ shows a different line per reason ("a turn is running" vs "the phone is attached"). If `feat/desktop-control-d0` lands `-32023` first, take the next free code. A merge conflict in `jsonrpc.ts` is textual and visible.
- **D7 — release refusals = the `session-hop.md` D7c set (turn, jobs, another client attached) + D4's queue + background children + armed schedules.** **Why:** `close` kills jobs and children (`hosted-session.ts:5578-5663`), and a laptop session has no scheduler. Silently dropping any of them is a bug.
- **D8 — an adopted session starts with auto-accept OFF; its capabilities come from the log** (`rebuild`'s `lastCapabilities`). It is the reopen rule (owner Q3, `session-host.ts:1252`): a switch never comes back on silently. RA3′ may carry the person's current switch with `session/set_auto_accept` after the adopt.
- **D9 — no AGENTS.md edit in U0c.** The §7 persistence text (rewritten by U0b) stays true: the owner is named by the sidecar, and the daemon never loads a laptop session by itself. The adopt needs a sidecar the laptop flipped. The sentence describing the hand-over lands with RA3′, which adds the user-visible path. **Flag for the orchestrator:** if you read that sentence as a §7 rule change, it is a `feat` text edit, not a weakening.

### Files

In dependency order:
1. `packages/protocol/src/session.ts`: `adopt` plus its comment; `ReleaseParamsSchema`, `ReleaseResultSchema`, `ReleaseRefusedReason` (+ list + guard).
2. `packages/protocol/src/jsonrpc.ts`: `ReleaseRefused`.
3. `packages/protocol/src/methods.ts`: `Method.Release` plus the registry row.
4. `packages/protocol/schema/protocol.json` (`bun run schema:export`) and `protocol.d/remote-access-u0c.md` (D5).
5. `packages/daemon/src/daemon-state-file.ts`: `rebuildFromMarker`.
6. `packages/daemon/src/session-log-store.ts`: `handToDaemon`, `takeBack`, `claim` (`Op` kinds, `run()` branches); `titleOf` shared with item 5.
7. `packages/daemon/src/session-persister.ts`: the `load` marker branch, `adopt`, `release`.
8. `packages/daemon/src/session-release.ts` (new, pure): `releaseRefusal`.
9. `packages/daemon/src/hosted-session.ts`: a read-only `releaseFacts()` (the six inputs).
10. `packages/daemon/src/session-host.ts`: `prepareOpen`/`open` adopt; `release`.
11. `packages/daemon/src/connection.ts`: `Method.Release` → `releaseSession`.
12. `packages/cli/src/serve.ts`: the reload's marker branch (design 4).
13. `packages/client/src/remote-client.ts`: `adoptSession`, `releaseSession`.

**Not touched:** `client/mapping.ts` (no new update); `packages/*/src/permission-router.ts` and `external/asks.ts` (the parallel D0 task); TUI and `hop-*` (RA3′); AGENTS.md (D9).

### Failure modes

Local → daemon:

| step / event | on disk | converges to |
|---|---|---|
| crash before `handToDaemon` lands | no sidecar (or a laptop marker) | laptop session. The daemon reload ignores it; an `adopt` is refused with `InvalidParams`, files byte-identical |
| `handToDaemon` refused (daemon-owned, open turn, pending fork, empty log) | unchanged | laptop session, plus a reason; nothing written |
| crash after the flip, before any adopt | `host: "daemon"` marker | the next daemon start runs `adopt` → claim → restore (live, detached). Laptop writes and `load` refuse (U0b) |
| adopt refused definitely (`InvalidParams`, `TooManySessions`, `UnknownSession` from a daemon without a persister) | marker unchanged | the laptop's `takeBack` CAS → `host: "laptop"` → the laptop writes again |
| adopt claimed, the response lost (link drop) | a unit | `takeBack` → `OwnerRefusedError`. The session is the daemon's; a retried `open{adopt}` attaches (live) |
| `takeBack` races `claim` | either | the lock serializes them; exactly one CAS succeeds and the loser gets `OwnerRefusedError` (test S5) |
| two concurrent adopts of one id | — | `this.loads` shares one load + claim; `open` finds the first's live session |
| the marker's head is not the log tip / an open turn / another project | marker unchanged | `adopt` refused with the reason, id NOT blocked, so the laptop can `takeBack` |
| a paired device sends `open{adopt}` for a laptop uid | no sidecar / laptop marker | refused: `adopt` requires a `host: "daemon"` marker, which only the laptop writes (Q-U1 guard intact) |
| an older daemon | — | `VersionMismatch` at `initialize` (D5) |

Daemon → local:

| step / event | on disk | converges to |
|---|---|---|
| release refused (turn, queued, attached, children, jobs, schedules) | unchanged | live, untouched; `ReleaseRefused{reason}` |
| crash after the log tail, before the marker | the old unit | the daemon's: the reload pairs at the old `logHead`, and the extra tail is ignored (FM 17). The TUI says "daemon gone mid-release — retry" (RA3′) |
| the release write fails | the old unit, or the marker if the rename landed | re-read: marker → success; else restored live + `InternalError`. Never two owners |
| release landed, the response lost | `host: "laptop"` marker | the client's `releaseSession` rejects with a link error; RA3′ re-reads the sidecar and finds `laptop` |
| a stale `connect` TUI or phone opens the uid after release | laptop marker | `UnknownSession`, and `create` is refused by U0b design 5 (`laptopOwned`) |
| the daemon restarts after release | laptop marker | ignored by the reload (U0b) |

### Tests

New behaviour, so "red" = the method or field is absent, shown first on the branch's base for each property. Each guard gets a mutation check (§9). Use real temp stores (`session-log-store.test.ts`, `serve-persistence.test.ts` patterns), the in-memory host/connection rigs of `persistence.test.ts`, and the client fakes in `packages/client/test/support/fakes.ts` (`until`/`untilAsync`, never a fixed sleep).

- **T1 `rebuildFromMarker`** (`daemon/test/daemon-state-file*.test.ts` or a new `adopt-rebuild.test.ts`): tip marker → the record equals the log's projection (`paired`, `k = n`, empty tail, the log's title). Each of these is refused with its reason: a non-tip head, an open turn, another cwd, an absent head.
- **T2 store CAS** (`session-log-store.test.ts`; two `LogSessionStore` instances on ONE temp dir, a laptop view and a daemon view):
  - `handToDaemon` on a laptop log → marker at the tip; a laptop `write` then rejects with `OwnerRefusedError`;
  - `handToDaemon` refuses a daemon unit, an open turn and an empty log, and writes no byte;
  - `takeBack` after `claim` → refused, sidecar unchanged;
  - **S5 race:** `Promise.allSettled([laptop.takeBack(id, h), daemon.claim(id, h, unit)])`, repeated 20×. Exactly one is fulfilled each time, and the sidecar names its owner. **Mutation:** drop `claim`'s marker check → both fulfil → red.
- **T3 crash table, local → daemon** (`cli/test/serve-persistence.test.ts`, real temp store plus a `startDaemon`/`reloadedHost` restart):
  - a marker left by a flip → after the restart, live and restored, and the sidecar is now a unit. RED on base: the U0b D7 "newer step" notice;
  - a sidecar-less log → ignored, byte-identical;
  - after `takeBack` → ignored.
- **T4 adopt over the wire** (connection rig with a persister on a temp dir):
  - `open{adopt}` → `created:false`, the history equals the log, `session/list` shows it, a prompt writes a unit continuing the lineage (the same file, no new segment);
  - a retried `open{adopt}` attaches;
  - `adopt` on a laptop uid → `InvalidParams`, files byte-identical, and a later `takeBack` works (not blocked);
  - at `maxSessions` → `TooManySessions`, marker unchanged.
  - **Mutation:** skip the claim → the T2/S5-style race against `takeBack` goes red.
- **T5 release** (connection rig):
  - one table-driven case per `ReleaseRefusedReason`: a refusal, still live;
  - success: `session_closed` before the response, the sidecar is a laptop marker whose `logHead` is the log tip, the session is gone from `session/list` and from the archive, a laptop-view `load` returns the full history (incl. the daemon's last turn) and a laptop write lands;
  - an injected state-write failure (store `io`) → restored live + error, then a second release succeeds.
  - **Mutation:** drop the `others` refusal → the "another client attached" case goes red.
- **T6 round trip** (real store): laptop log → `handToDaemon` → `adopt` → one prompt → `release` → laptop `load`. One file, one uid, messages = the original + the daemon's turn, and no aside file.
- **T7 client** (`client/test/remote-client-*.test.ts`):
  - `adoptSession` sends exactly `{sessionId, adopt:true}`, with no `create`/`messages`;
  - a reconnect re-opens without `adopt`;
  - `releaseSession` rejects with the `ReleaseRefused` data on refusal, and forgets the entry on success.
- **T8 protocol** (`packages/protocol/test/methods.test.ts`, `jsonrpc.test.ts`, `json-schema.test.ts`): the method is registered, `adopt` is no longer stripped, the reason guard works, and the schema has no drift after `schema:export`.

Gate before done: `bun run check` (typecheck, lint, test) green against the §6 baseline.

## Execution

*— deepseek-v4-flash, 2026-11-30 (slices 1–3; stopped by the watchdog mid-slice 7)*

Load-bearing check **holds** (re-run, not trusted): `session-log-store.ts:633`
takes `this.lock(id)` before every op but `fork`; the lock is a per-uid file
taken with an exclusive `open(path,"wx",0o600)` (`:1110-1117`); the state file
lands through `writeWhole` (temp+fsync+rename). Repro reproduced verbatim on
`ac2d757e`: `session/release method: false`, `open{adopt} parsed:
{"sessionId":"s1"}`, `load` of a `host: "daemon"` marker refused.

As-built so far (dependency order):

1. **Protocol** — `OpenParams.adopt` (+ its comment case), `ReleaseParamsSchema`/
   `ReleaseResultSchema`, `ReleaseRefusedReason` + `RELEASE_REFUSED_REASONS` +
   `isReleaseRefusedReason` (`session.ts`), `DomainErrorCode.ReleaseRefused =
   -32023` (`jsonrpc.ts`), `Method.Release` + its `RequestSchemas` row
   (`methods.ts`), regenerated `schema/protocol.json`, `protocol.d/remote-access-u0c.md`.
2. **Pure** — `session-log-file.ts` gained `titleOf` (moved out of the store, so
   the store and the marker rebuild share ONE title rule) and `tipEntry`;
   `daemon-state-file.ts` gained `rebuildFromMarker`.
3. **Store** — `handToDaemon` / `takeBack` / `claim` as three new `Op` kinds in
   `session-log-store.ts`, each run by `run()` under the lock. Only `takeBack`
   is exempt from the generic `refuseUnwritable` gate (its own CAS *is* the
   check: a daemon marker must not read as "daemon-owned, refuse"). `enqueue`
   became generic so `handToDaemon` can resolve the head; every refusal is an
   `OwnerRefusedError` (the one category `run()` rethrows un-wrapped, so a
   refused flip never reads as `couldn't write <path>: …`).

Tests so far, all green:
- `packages/protocol/test/release.test.ts` (T8/R1–R4) — `json-schema.test.ts`
  gained the two `session~1release` fixtures.
- `packages/daemon/test/adopt-rebuild.test.ts` (T1/A1–A6).
- `packages/daemon/test/adopt-store.test.ts` (T2/S1–S6), two store instances on
  ONE temp dir, the S5 race 20×.

Mutations (each reverted):
- `rebuildFromMarker`: tip check + open-turn check disabled → A2, A3, A5 red.
- `claimLocked`: marker check disabled → **S6** red (S5 stayed green: the file
  lock orders `claim` ahead of `takeBack` in this rig, so the race has one
  winner either way — see drift D-a below).
- `takeBackLocked`: marker check disabled → **S3** red.
- Protocol: `adopt` removed from `OpenParamsSchema` → R2 red.

**Drift D-a (plan, Tests/S5):** the plan predicts "drop `claim`'s marker check →
both fulfil → red". Not what happens: the two stores race for the same file
lock and `claim` won it in all 20 rounds, so `takeBack` was still refused (by
the unit it found) and exactly one op fulfilled. S5 is a lock-*serialization*
check, not a check on either CAS. Non-vacuity of the two CAS checks is proven by
S6 (claim) and S3 (takeBack), which are the mutations above. No code change
implied.

*— claude-opus-5-5, 2026-11-30 (resumed after DeepSeek was stopped by the watchdog; slices 4–7 completed)*

DeepSeek's working tree already held slices 4–7 in code; I verified each against
the Design, fixed one wrong test, added T7, ran the mutations and wrote the
fragment. No production logic was changed beyond Biome formatting and one
`noUnusedTemplateLiteral` fix (`session-host.ts`, the release `InternalError` text).

4. **Persister** (`session-persister.ts`): `load` parses with `parseStateFile`
   (unit → `rebuild`; `host: "daemon"` marker → `rebuildFromMarker`, returns
   `marker: logHead`; a `host: "laptop"` marker is refused by
   `rebuildFromMarker`'s host check); `adopt(id)` = `load` + `store.claim` CAS,
   an `OwnerRefusedError` → `takenBack: true`; `release(id, build)` = `archive`'s
   sibling, whose `unit()` gets the `host: "laptop"` marker as its sidecar text
   (one store write, D4). `DaemonStore` gained `claim` (+ the spy).
5. **Release** — `session-release.ts` (pure `releaseRefusal` + `releaseRefusedText`),
   `HostedSession.releaseFacts(own)`, `SessionHost.release(id, own)` (refuse →
   `ReleaseRefused{reason}`; no file → `InvalidParams`; failed write → re-read
   the sidecar, a laptop marker = success, else `restore` + `InternalError`),
   `Connection.releaseSession` (`own = 1`: the requester's attachment).
6. **Adopt** — `SessionHost.prepareOpen{adopt}`: `admitLive()` first, then
   `persister.adopt` shared through `this.loads`, a failure →
   `InvalidParams("session <id> was not handed to the daemon: …")`, nothing
   blocked; `open{adopt}` → `restore(prepared)` + attach, `created: false`; no
   prepared record → `UnknownSession`. `serve.ts` reload: a daemon marker →
   `persister.adopt` → `restore`; `takenBack` → silent `continue`; other failure
   → `block` + "skipped … (left as is)".
7. **Client** (`remote-client.ts`): `adoptSession` (opens with exactly
   `{sessionId, adopt: true}`, drops a never-live entry on error);
   `releaseSession` (rejects; a refusal/`UnknownSession`/`InvalidParams` keeps
   the entry following, success forgets it; link down → rejects at once).

Tests added since slice 3, all green:
- `daemon/test/session-release.test.ts` (pure `releaseRefusal`, every reason).
- `daemon/test/release-adopt.test.ts` — T4 A1–A5, T5 R1–R5, T6 round trip
  (host-level rig over a real temp store, laptop + daemon views on one dir).
- `cli/test/serve-persistence.test.ts` T6 (T3): the reload's three classes; the
  daemon marker is now ADOPTED (unit on disk, listed, `restored 2 sessions`).
- `client/test/adopt-release.test.ts` (T7, new): the adopt frame is exactly
  `{sessionId, adopt: true}`; a reconnect re-opens without `adopt`; an id never
  handed over rejects and leaves no entry; `releaseSession` rejects with
  `ReleaseRefused{attached}` while another client is attached, then lands
  (laptop marker on disk, not listed) and the entry is forgotten (a reconnect
  re-opens nothing). Through the real `Connection`.

Red: every property is new (no method, `adopt` stripped, marker refused — the
Repro above). The T3 case was the U0b D7 "newer step (U0c)" skip notice on base.

Mutations (each applied by hand, run, reverted; the files re-checked clean):
| mutation | red |
|---|---|
| `persister.adopt` skips `store.claim` | T4 A1, A3, A4 |
| `releaseRefusal` drops the `others` check | T5 R2, T7 release |
| `serve.ts` reload never adopts | serve-persistence T6 |
| `adoptSession` also sends `create: true` | T7 adopt frame |
| `release` ignores the sidecar re-read | T5 R5 |
| `prepareOpen{adopt}` skips `admitLive()` | T4 A5 |

**Drift D-b (test bug, fixed):** DeepSeek's T3 edit marked `class-daemon` with
`class-laptop`'s `logHead`. That isn't the tip of `class-daemon`'s log, so the adopt
refused it, which is correct per design 2, and the test failed. The test now marks
the session's OWN tip. It also asserted the log was byte-identical after the
reload. That's wrong: `restore` of a paired record starts a `reload` base whose `prev`
is the marker's head (`hosted-session.ts:1459-1463`, the same as every unit reload),
so the test now asserts exactly that lineage (`seq = head.seq + 1`, `prev = head.id`).

**Drift D-c (T4/T5 rig level):** T4/T5 run on the `SessionHost` (prepareOpen/
open/release), not over a `Connection`. The `Connection` path (`releaseSession`,
`open{adopt}` dispatch) is covered by T7, which goes through the real
`Connection`. "A prompt writes a unit continuing the lineage" is A2.

**Drift D-d (changelog):** the plan said `Changelog: none`. The owner's brief asks
for one fragment, and the `PROTOCOL_VERSION` bump is user-visible (a laptop on this
build refuses an older running daemon at `initialize`). So
`changelog.d/remote-access-u0c.changed.md` says to upgrade both together. RA3′
still owns the hand-over's own fragment.

Verification: the narrow set (daemon persistence/store/log-file/owner + the new
adopt/release files, `packages/protocol/test`, serve-persistence, client
adopt-release + reattach, changelog tests) is 960 + 21 pass, 0 fail. `biome check`
of the 23 changed files is clean. `json-schema.test.ts` shows no `protocol.json` drift.
**Not run here (per the brief): the whole-repo `bun run typecheck` and the full
suite.** The orchestrator's gate runs them.

## Review

*— claude-opus-5-5, 2026-11-30* (fresh context; same model as the planner, different from the executor — DeepSeek)

**Verdict: REQUEST-CHANGES**

**Gate:** `bun run test` 22348 pass / 5 skip / 0 fail (no skip in this diff's files); `bun run typecheck` clean; `bun run lint` clean (2898 files). Touched files: 82 pass / 0 fail.

**Findings**

1. **HIGH — a dropped `adoptSession` recreates an EMPTY session over the handed-over uid.** `remote-client.ts:2310` registers the adopt entry with `attach: undefined`; if the link drops before the daemon answers (`openOn` `:4181` returns silently), `recover` (`:4137-4152`) re-sends the never-live entry as `{sessionId, create: true}` (no `adopt`, empty seed). The daemon accepts it: `session-host.ts:1211-1218` refuses a create only when `laptopOwned`, and a `host: "daemon"` marker classifies as daemon-owned. Repro (`.tentacle/tmp/remote-access-u0c/hijack.test.ts`, real stores, laptop log `hi/ok` → `handToDaemon` → `open{create}`): `CREATE ACCEPTED, created=true`; the log is rewritten to an empty `base{create}` + `title "(empty)"`, the laptop history goes to `s1.stale-….aside`, the sidecar becomes a daemon unit, and `takeBack` is refused. The person ends up with an empty session under their uid. The same applies to any paired device that sends `open{create}` for that uid between the flip and the adopt (a hole in the Q-U1 guard's window). Fix both ends: (a) the daemon refuses a create, or a seeded open, on a uid that carries a `host: "daemon"` marker (only `adopt` may take it); (b) the adopt entry recovers with `{sessionId, adopt: true}` and never with `create` (mark it like `attach`). Test: drop the link before the first answer → no `create` on the wire, and a daemon-side create on a marker uid → `InvalidParams`, files byte-identical.
2. **MEDIUM (plausible, not reproduced) — the release window.** `session-host.ts:458` removes the session before `await written`. During that window an `open{create}` of the id passes the `laptopOwned` check, because the old unit is still on disk. If the release then lands, a daemon session writes over the laptop marker (the daemon-view store has no owner check). If it fails, `restore(record)` (`:473`) throws "already known". Consider blocking the id (or keeping a "releasing" tombstone) until the write settles.

**Mutations** (all reverted, `git status` clean): `claimLocked` CAS disabled → S4 and S5 red; `others > 0` → `> 99` → R2 plus 2 unit cases red. Non-vacuous.

**Attacks tried:** a watcher-only connection releasing (`lookup` requires attachment, holds); concurrent adopts (`this.loads` shared, the second opener finds it live, holds); the CAS race takeBack vs claim (holds, S5); a create on a marker uid (**fails**, F1); a never-live adopt reconnect (**fails**, F1).

**Executor behaviour:** clean, plan-faithful code, with tests named after their mutations. It missed the recovery path of the client it added (T7 covers only an ever-live reconnect).

### Fix round 1

*— claude-opus-5-5, 2026-11-30 (executing the Review's REQUEST-CHANGES; model id
is the CLI's family name, no env exposes the exact version)*

**Finding 1 (HIGH) — FIXED, both ends.**
- (a) daemon: `daemonMarker(read, id)` (`session-owner.ts:76`) classifies a
  `host: "daemon"` MARKER through the same `classify` as its two siblings (a
  v1–v5 daemon UNIT is untouched, so the documented "blocked file keeps today's
  path" is preserved). `prepareOpen`'s create-check (`session-host.ts:1240`)
  throws `InvalidParams` "was handed to the daemon: only a hand-over may take
  it" for a create OR a seeded open on such a uid.
- (b) client: `SessionEntry.adopt` (`remote-client.ts:970`) is set by
  `adoptSession` (`:2322`) while it is never live; `recover` (`:4156`) re-sends
  `{sessionId, adopt:true}` instead of `create`, and `openOn` (`:4215`) no longer
  recreates a never-live adopt on `UnknownSession` (the attach rule, extended).
- Tests: `release-adopt.test.ts` **A6**; `adopt-release.test.ts` **2 new** ("a
  drop before the first answer recovers the ADOPT…", "an adopt the daemon does
  not have fails, and never becomes a create over the uid").

**Finding 2 (MEDIUM, was "plausible") — REPRODUCED, FIXED.**
`SessionHost.releasing` (`session-host.ts:724`) holds the id from
`sessions.delete` (`:1436`) until the release's write settles — a `try/finally`
around the whole outcome, so the failed-write `restore` path is covered too.
`prepareOpen` (`:1177`) refuses BOTH a create and an adopt for it (`InvalidParams`
"is being handed back to the laptop"). Test **R6** (`release-adopt.test.ts`, a
`SlowStore` that gates the write) proves the window exists and is closed: before
the fix the create in the window was ACCEPTED (a daemon unit means `laptopOwned`
is false, and no marker exists yet to hit A6's guard).

**Mutations (each applied, run, reverted by hand; `git status` shows only the
intended edits):**

| mutation | red |
|---|---|
| `if (daemonMarker(read, id) && false)` | A6 (`errorOf` got `null`: the create was accepted) |
| client `recover`: adopt branch deleted | the drop test — and note *why*: with (a) in place that `create` frame is refused ("only a hand-over may take it"), so the entry FAILS loudly; on the pre-fix daemon the same frame created the empty session of the Review's repro. (b) is what makes it recover at all. |
| client `openOn`: rule reverted to `(entry.attach === undefined \|\| entry.everLive)` | the no-persister adopt test (it recreated and RESOLVED instead of rejecting) |
| daemon `releasing` guard disabled (`&& false`) | R6 at the create (accepted in the window, still a unit on disk) |

Verification: the 7 covering files (daemon session-owner, session-release,
adopt-rebuild, adopt-store, release-adopt; client adopt-release; cli
serve-persistence) = **89 pass / 0 fail**; the client recovery set (reattach,
reattach-resume, remote-session-attach, hand-back, attach-timeout, clear-attach,
foreign-turns) = **118 pass / 0 fail**. `biome check` of the 5 changed files
clean; `tsc -p packages/daemon` and `-p packages/client` show only the
pre-existing `packages/agent/src/harness/a2a-map.ts(520,5)` URL error. The full
`bun run check` gate is the orchestrator's (not run here, per the brief).

### Round 2

*— claude-opus-5-5, 2026-11-30* (fresh context; same model as the planner, not the executor)

**Verdict: PASS**

- **F1 (HIGH) fixed, on both ends.** The daemon refuses a create or a seeded open on a `host: "daemon"` marker (`session-owner.ts` `daemonMarker`, `session-host.ts` `prepareOpen`). A never-live adopt entry recovers with `{sessionId, adopt: true}` (`remote-client.ts` `recover`), and an `UnknownSession` no longer recreates it. The round-1 repro (`.tentacle/tmp/remote-access-u0c/hijack.test.ts`) now prints `create refused: … only a hand-over may take it`.
- **F2 (MEDIUM) fixed.** A `releasing` set blocks create/adopt in `prepareOpen` until the release write settles, and is cleared in a `finally`.
- **Mutations** (each reverted, `git status` clean): drop the `daemonMarker` check → A6 red; drop the `releasing` check → R6 red; drop the client adopt branch in `recover` → the T7 "drop before the first answer" case red.
- **Regressions:** a blocked or failed marker now refuses a recreate loudly (`InvalidParams` → `failSession`), where before it built an in-memory session. That is the intended behaviour, not a regression. HEAD's own commit only changes the type of a test literal.
- **Gate:** `bun run test` 22352 pass / 5 skip / 0 fail; `bun run typecheck` clean; `bun run lint` clean (2898 files).
