# feat/remote-access-u0a — session ownership in the state file (pure modules)

Type: feat · Size: S · Blast: contained · Suited: Sonnet plan, DeepSeek exec, Opus review (persisted format)

> **Status:** executed (U0a) — awaiting Review
> **Branch:** `feat/remote-access-u0a`
> **Changelog:** `none` (nothing writes the new file shape yet; no user-visible behaviour)

## Context

*— claude-sonnet-5-5, 2026-11-30*

Slice U0a of `docs/feat/remote-access.md` ("Slices" table and "Execution order"). The local TUI and `tentacle daemon` are to share `<configDir>/sessions/<projectKey>/` (Q-U3). One writer class per session needs a marker on disk:

| on disk, beside `<uid>.jsonl` | owner |
|---|---|
| no `<uid>.state.json` | laptop (every file there today) |
| state file, `host: "daemon"` | daemon |
| state file, `host: "laptop"` | laptop (handed back by the daemon) |

The `host` field was only a plan; no code has it. U0a adds the schema and three pure decisions: `ownerOf`, the reload filter and the laptop write refusal. Nothing calls them yet. The store move is U0b; `session/release` and `session/open{adopt}` are U0c.

Constraint (AGENTS §7): an unknown state-file version is refused and the files are left untouched. No build may half-load a file.

**Repro** (`.tentacle/tmp/remote-access-u0a/repro.ts`, run from the worktree, 2026-11-30):

```ts
import { parseSidecar } from "/Users/gmeghnag/tentacle/.tentacle/worktrees/remote-access-u0a/packages/daemon/src/daemon-state-file.ts";

const logHead = { seq: 1, id: "e1" };
const marker = { format: "tentacle-daemon-state", schemaVersion: 6, id: "s", host: "laptop", logHead };
const full = {
  format: "tentacle-daemon-state", schemaVersion: 1, id: "s", logHead, k: 0, tail: [],
  lastActiveAt: 1, updatedAt: 1, title: "t", turns: [], enqueueIds: [], returned: [],
};
const show = (name: string, v: unknown) => {
  const p = parseSidecar(JSON.stringify(v), "s");
  console.log(name, p.ok ? `ok, host=${String((p.value as { host?: string }).host)}` : p.reason);
};
show("v6 laptop marker :", marker);
show("v1 + host=laptop :", { ...full, host: "laptop" });
```

```
v6 laptop marker : state file schemaVersion 6 is not 1 or 2 or 3 or 4 or 5 (written by another tentacle version): update tentacle
v1 + host=laptop : ok, host=undefined
```

The second line is the hazard: today a `host` in a v1–v5 file is silently dropped and the session loads as the daemon's.

## Implementation

*— claude-sonnet-5-5, 2026-11-30* · **APPROVED** (owner delegated the details; no AGENTS §7 trust rule is weakened; no new session-log entry type, so no `critical: true` question)

### Load-bearing assumption

**Only the daemon writes `<uid>.state.json` today**, so "no state file" means laptop-written and "a v1–v5 state file" means daemon-written.

- The only places that build state-file text are the persister's `fork`, `writeState` and `unit` (`packages/daemon/src/session-persister.ts:250`, `:313`, `:347`), through `encodeSidecar` (`daemon-state-file.ts:198`). A search of `packages/*/src` for `sidecar:`, `writeState(` and `encodeSidecar(` finds no laptop writer.
- The store writes the file only when the caller passes it (`packages/daemon/src/session-log-store.ts:621-622`, `:702`) or calls `writeState` (`:370`).
- `sidecarOf` writes no `host` key (`daemon-state-file.ts:163-194`).

### Preconditions

- An unknown version is refused with a reason (`daemon-state-file.ts:339-344`); `serve` then blocks the id and leaves both files (`packages/cli/src/serve.ts:1011-1014`; `session-persister.ts:155`). An older build therefore refuses a v6 file loudly.
- Versions are content-derived: a file takes a newer version only when it carries what an older build would drop (`daemon-state-file.ts:165-176`). A newer-version-only key in an older file is refused (`:373-381`, `:428-437`, `:452-457`).
- `parseSidecar` returns a full `DaemonSidecar` that `rebuild` consumes (`session-persister.ts:415-423`, `:454-479`). `tentacle logs` also calls it (`packages/cli/src/logs-cmd.ts:200-208`).
- The state file is written atomically (`session-log-store.ts:742-749`), so a torn file is not an expected state.
- A failed read is already distinct from an absent file (`session-log-store.ts:1265-1284`).
- The daemon package exports its modules from `index.ts` (`:40`), and the laptop imports `LogSessionStore` from it (`packages/cli/src/tui-sessions.ts:11`), so U0b can use the predicates on both sides.

### Design

**1. Version 6 = ownership marker** (`daemon-state-file.ts`).

```ts
export const DAEMON_STATE_VERSION_OWNER = 6; // added to DAEMON_STATE_VERSIONS
export type SessionOwner = "daemon" | "laptop";
export interface OwnerMarker {
  readonly format: typeof DAEMON_STATE_FORMAT;
  readonly schemaVersion: typeof DAEMON_STATE_VERSION_OWNER;
  readonly id: string;
  readonly host: SessionOwner;
  readonly logHead: LogCursor;
  readonly title?: string | RecordTitle;
}
export type StateFile =
  | { readonly kind: "unit"; readonly sidecar: DaemonSidecar } // v1–v5
  | { readonly kind: "marker"; readonly marker: OwnerMarker };  // v6
```

- `parseStateFile(text, id): Result<StateFile>`. The shared checks (JSON, `format`, known version, `id`, `logHead`) keep their order and reason strings. Then it branches on the version.
- v6 accepts exactly `format, schemaVersion, id, host, logHead, title?`. Any other key refuses the file (`a schemaVersion 6 state file carries unknown key "<key>"`). `host` must be `"daemon"` or `"laptop"`. `title`, when present, passes the existing `titleProblem`.
- v1–v5: a `host` key refuses the file (`a schemaVersion N state file carries "host" (it must be 6)`). Everything else is unchanged.
- `parseSidecar` keeps its signature. It calls `parseStateFile` and refuses a marker: `the state file is an ownership marker (host "<host>"), not a daemon session state`. So the persister and `logs` need no edit.
- `encodeOwnerMarker({ id, host, logHead, title? }): string`: compact JSON plus newline, like `encodeSidecar`. It omits an absent `title`.
- `sidecarOf`, `DaemonSidecar` and `rebuild` do not change. Update the module comment and add the "6:" version comment.

**2. New pure module `packages/daemon/src/session-owner.ts`** (no I/O).

```ts
/** What a caller found at `<uid>.state.json`. A failed read is never "absent". */
export type SidecarRead =
  | { readonly status: "absent" }
  | { readonly status: "text"; readonly text: string }
  | { readonly status: "unreadable"; readonly reason: string };

export function ownerOf(file: StateFile | null): SessionOwner;
// null → "laptop"; unit → "daemon"; marker → marker.host

export function reloadDecision(read: SidecarRead, id: string):
  | { readonly action: "load"; readonly file: StateFile }
  | { readonly action: "ignore" }
  | { readonly action: "refuse"; readonly reason: string };

export function laptopWriteRefusal(read: SidecarRead, id: string):
  | null // may write
  | { readonly cause: "daemon-owned" }
  | { readonly cause: "unreadable"; readonly reason: string };
```

Both predicates go through one private classifier (`laptop` / `daemon` / `unknown`), so they cannot disagree:

| read | reload | laptop write |
|---|---|---|
| absent | ignore | allowed |
| unit v1–v5 | load | refused: daemon-owned |
| marker `daemon` | load | refused: daemon-owned |
| marker `laptop` | ignore | allowed |
| unreadable, or does not parse | refuse | refused: unreadable |

Invariant: for no read may both sides write. An unknown file lets neither write.

`session-owner.ts` imports `daemon-state-file.ts` only. Export it from `index.ts`.

### Files

1. `packages/daemon/src/daemon-state-file.ts`: version 6, marker types, `parseStateFile`, `encodeOwnerMarker`, `parseSidecar` as a wrapper, the `host` refusal.
2. `packages/daemon/src/session-owner.ts`: new.
3. `packages/daemon/src/index.ts`: one export line.
4. `packages/daemon/test/session-owner.test.ts`: new.
5. Existing tests that use 6 as "unknown" move to 7:
   - `packages/daemon/test/persistence.test.ts:1342-1343` (message gains `or 6`)
   - `packages/daemon/test/schedules.test.ts:679` (would otherwise pass for the wrong reason)
   - `packages/cli/test/serve-persistence.test.ts:428-449` (comment, fixture, message). Also add a laptop marker to its `bad` table (count 6 → 7) with a reason assertion.
   - `persistence.test.ts:2720` is a fixture field the file builder ignores (`:68`); leave it.

No change to `serve.ts`, `session-persister.ts`, `session-log-store.ts`, protocol, client, TUI or AGENTS.md. No `protocol.d/` note.

### Failure modes

| case | how it converges |
|---|---|
| future version (7+) | both sides refuse; files untouched |
| empty / non-JSON / foreign `format` / wrong `id` | same |
| read error (permissions, I/O) | `unreadable` → both refuse; never treated as absent |
| `host` in a v1–v5 file | refused, not silently dropped |
| v6 carrying daemon state (`turn`, `schedules`, `archivedAt`, …) | refused, so no field is dropped by a rewrite |
| older build reads a v6 file with its log | refused as unknown, left as is |
| older build, state file with **no** log | removed whatever its version (`serve.ts:984-987`); pre-existing. A marker is only ever written beside a log |
| a laptop marker in today's daemon store (nobody writes one) | blocked with a notice, files untouched (pinned by the `serve-persistence` row) |
| check-then-write race | not solvable in a pure function: U0b evaluates it under `.<uid>.lock` |

### Tests

Red first on assertions, not on a missing import (§4): add `session-owner.ts` and the new exports as naive stubs (`ownerOf` → `"laptop"`, predicates allow and ignore, `parseStateFile` wrapping today's `parseSidecar`), run, paste the failures, then implement.

`session-owner.test.ts`:
- **One table, each row asserting reload and laptop write together:** absent; a full unit for each of v1–v5; markers `daemon` and `laptop`; v7; `""`; truncated JSON; wrong format; id mismatch; v1 + `host: "laptop"`; v6 with missing or other `host`; v6 with `turn`, with `schedules`, with `archivedAt`; v6 bad `logHead`; v6 bad `title`; `unreadable`.
- **Invariant over all rows:** allowed ⇔ `ignore`; `load` ⇒ `daemon-owned`; `refuse` ⇔ `unreadable`.
- `ownerOf`: null, unit, both markers.
- `encodeOwnerMarker` → `parseStateFile` round trip: both hosts; no title, string title, chosen title; no `title` key when absent.
- `parseSidecar` refuses both markers with the named reason.
- `encodeSidecar(sidecarOf(record))` has no `host` key and parses as `kind: "unit"`.

Mutations, each must turn a row red, then revert: (a) `unreadable` treated as absent; (b) drop the v1–v5 `host` refusal; (c) unknown classified as laptop; (d) drop the v6 key check.

Iterate with `bun test packages/daemon/test/session-owner.test.ts`; finish with `bun run check`.

#### Orchestrator decisions

1. **Only markers carry `host`; full daemon units stay v1–v5 and mean "daemon".** Recommended and chosen. It follows the content-derived ladder, rewrites nothing in the owner's live `<configDir>/daemon/` store, and keeps a binary rollback loading it. This narrows the parent doc's wording ("A new sidecar field: `host`"): the daemon's normal write gets no field, and `ownerOf` supplies the value. Rejected: stamping every daemon write v6 + `host`, which makes an older build refuse every session the new one touched, for no change of meaning.
2. **The marker keeps `format` and `id`** beside the parent doc's `{version, host, logHead, title?}`, as every state file does; the version key is `schemaVersion`.
3. **The marker allows both hosts.** The parent doc's hop table has the laptop write `{host: "daemon", logHead}` on hand-over and flip it back if adopt fails. Loading a daemon marker is U0c; until then `parseSidecar` refuses it.
4. **Exact key set for v6.** A later field needs a new version (the next free one is 7).

### Notes / debt for the next slices

- **U0b, must fix:** an id the reload ignores must never be written by the daemon. `persistable` checks only the blocked set and the name (`session-persister.ts:518-533`), so a `session/open` reusing a laptop session's id must be refused before any write.
- **U0b:** apply `laptopWriteRefusal` under `.<uid>.lock`, on writes and on laptop deletes (`remove` also deletes the state file, `session-log-store.ts:405`).
- **U0b:** `tentacle logs` must treat a laptop marker as a laptop log: whole segment, no notice, never cut at its `logHead` (stale once the laptop appends).
- **U0b:** a pre-unification laptop build ignores state files, so no version protects a shared folder from it. State this in the U0b failure modes.
- **U0b:** update the parent doc and AGENTS §7 text to decision 1.
- **U0c:** load a daemon marker (history through `logHead`; choose `updatedAt` / `lastActiveAt`).
- **U0c:** the marker carries no `schedules`, `apps`, `autoAccept`, `pinnedAt` or `archivedAt` (`daemon-state-file.ts:128-146`). An idle session can hold them, so `session/release` must refuse or preserve them, never drop them silently. The parent doc also says the daemon "keeps the stamp (title, archive)", while its marker schema has no archive stamp.

## Execution

*— claude-opus-5-5, 2026-11-30*

**Load-bearing check re-run first (it holds).** `rg -n "encodeSidecar\(|writeState\(|sidecar:" packages/*/src` → the only builders are `session-persister.ts:250`, `:313`, `:347` (the store writes what it is given, `session-log-store.ts:370`); no laptop writer. `sidecarOf` emits no `host`. The Context repro still prints the hazard:

```
v6 laptop marker : state file schemaVersion 6 is not 1 or 2 or 3 or 4 or 5 (written by another tentacle version): update tentacle
v1 + host=laptop : ok, host=undefined
```

**As built, in plan order.**

1. `daemon-state-file.ts`: `DAEMON_STATE_VERSION_OWNER = 6` (added to `DAEMON_STATE_VERSIONS`, so the unknown-version reason now reads `… 1 or 2 or 3 or 4 or 5 or 6`), `SessionOwner`, `OwnerMarker`, `StateFile`, `encodeOwnerMarker`, `parseStateFile`; `parseSidecar` is now the v1–v5 wrapper that refuses a marker (`the state file is an ownership marker (host "<host>"), not a daemon session state`). The old body moved into `parseStateFile` (shared JSON/format/version/id/`logHead` checks, then the v6 branch, then the v1–v5 `host` refusal, then the unchanged unit checks — whose result object became a `const sidecar` only to avoid re-indenting it). `sidecarOf`, `DaemonSidecar`, `rebuild` untouched; module comment extended.
2. `session-owner.ts` (new, imports `daemon-state-file.ts` only): `SidecarRead`, `ownerOf`, `reloadDecision`, `laptopWriteRefusal`, both predicates over one private `classify` (`laptop` / `daemon` / `unknown`).
3. `index.ts`: `export * from "./session-owner.ts";`.
4. `test/session-owner.test.ts` (new): one 23-row table asserting reload + laptop write + reason per row, the invariant over all rows, the encoder round trip, `parseSidecar`'s marker refusal, and that a real `sidecarOf` unit carries no `host` and is `kind: "unit"` for v1–v5.
5. Existing tests where 6 meant "unknown" moved to 7: `persistence.test.ts:1342-1345`, `schedules.test.ts:677-679`, `cli/test/serve-persistence.test.ts:427-468` (comment, `newer` → 7, count 6 → 7, plus a new `laptop-marker` row whose reason is the marker refusal). `persistence.test.ts:2720` left as is (a record fixture field the file builder ignores).

**Red before green.** With the stubs in place (`ownerOf` → `"laptop"`, predicates ignore/allow, `parseStateFile` wrapping yesterday's `parseSidecar`): `bun test packages/daemon/test/session-owner.test.ts` → **3 pass, 26 fail, 81 expect calls**, every failure on an assertion (e.g. `Expected: "daemon" Received: "laptop"`), none on an import. After implementing: **29 pass, 0 fail**. The new `serve-persistence` row is red on the old code too (its `newer` fixture was 6, and a marker was unknown-version, not `ownership marker`).

**Mutations (each red, then reverted).**

| mutation | result |
|---|---|
| (a) `unreadable` classified as `absent` (laptop) | 2 fail — the unreadable row + the `unreadable is never absent` test |
| (b) drop the v1–v5 `host` refusal | 2 fail — the v1 and v5 + `host` rows |
| (c) an unparseable text classified as laptop | 14 fail — every `refuse` row |
| (d) drop the v6 unknown-key check | 3 fail — `turn`, `schedules`, `archivedAt` rows |

**Drift from Implementation.**

- `encodeOwnerMarker`'s parameter is `Omit<OwnerMarker, "format" | "schemaVersion">` (the plan spelled `{ id, host, logHead, title? }`): same shape, one less type to keep in sync.
- The plan did not fix the refusal strings for a v6 file's `host`/unknown keys; chosen and pinned by tests: `a schemaVersion 6 state file has no "host"` / `has "host" <json>, not "daemon" or "laptop"` / `carries unknown key "<key>"`.
- `DAEMON_STATE_VERSION_OWNER` is declared above `DAEMON_STATE_VERSIONS` (it was first below, which is a `ReferenceError` at module init).
- **No changelog fragment: the plan says `none` and nothing writes the new shape yet** — internal-only work (AGENTS §10; `docs/feat/changelog-fragments.md:223`). Likewise no `protocol.d/` note: no wire change, no schema.

**Verified.** `bun test` per slice: `session-owner` 29 pass; `persistence`+`schedules`+`attachments-store`+`apps-session`+`schedule-workflow` 169 pass; `session-pin`+`send-now`+`workflow-load`+`serve-log-store`+`serve-subagent-reload`+`session-auto-accept-persist` 96 pass; `cli/test/serve-persistence` 18 pass. `bunx biome check` on the touched files: clean. `bunx tsc --noEmit -p packages/daemon/tsconfig.json`: only the pre-existing `packages/agent/src/harness/a2a-map.ts(520)` DOM-lib error (that package tsconfig lacks the root's `types`; it is not part of this change). The orchestrator's full `bun run check` is the gate.

**Not done here (by design):** nothing calls the predicates; `daemon-state-file.ts`'s `parseSidecar` still means "the daemon's state", so `tentacle logs` reports a laptop marker as a marker (U0b's item). The U0b/U0c debts in Notes stand unchanged.


## Review

*— claude-opus-5-5, 2026-11-30* (fresh context; a different model family from the executor, DeepSeek)

**Verdict: APPROVE-WITH-NITS.** No HIGH or MEDIUM findings.

- **Gate (narrow):** 7 touched or neighbouring test files (session-owner, persistence, schedules, serve-persistence, attachments-store, apps-session, schedule-workflow): 216 pass, 0 fail. `bun run lint`: clean. `bun run typecheck`: clean. The full `bun run test` was not re-run by this review.
- **Mutations** (each reverted; `git status` clean afterwards):
  - (a) unreadable treated as absent → 2 rows fail.
  - (b) the v1–v5 `host` refusal dropped → the v1 and v5 host rows fail.
  - (c) unknown classified as laptop → 14 rows fail.
  - (d) the v6 key check dropped → the turn, schedules and archive rows fail.
- **Attacks tried:**
  - Does any writer derive its version from `DAEMON_STATE_VERSIONS` and so now write 6? No: `sidecarOf` still picks 1–5 by content (`daemon-state-file.ts:198-207`).
  - Can a laptop marker in today's daemon store load as the daemon's? No: `parseSidecar` refuses it, pinned end to end by the `serve-persistence` row.
  - Is there a v6 file with extra state that both sides could write? No: the exact key set is enforced.
  - Can the two predicates disagree? No: they share one classifier.
- **Nit:** `daemon-state-file.ts:355-359`: the old JSDoc of `parseSidecar` is orphaned above `encodeOwnerMarker`, so that function now has two doc comments. Delete the stale one.
- **Executor:** stayed inside the planned files. The Implementation's premises hold where this review checked them.
