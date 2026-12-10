# fix/device-refused-log — one explicit audit line when a device key is refused

> **Status:** implementation (APPROVED — owner delegated the details 2026-12-10, low priority)
> **Branch:** `fix/device-refused-log`
> **Type:** fix · **Size:** S · **Blast:** contained (one daemon log line) · **Suited:** Sonnet plan/review, DeepSeek exec
> **Changelog:** `changelog.d/device-refused-log.fixed.md`

## Context

*— claude-sonnet-5-5, 2026-12-10*

The owner's connect-via-relay e2e (2026-11-26) showed that a daemon refusing a
paired device's key (revoked or unknown) leaves a bare `relay-open` in the
serve log and no line naming the refusal. A stolen laptop retrying afterwards
is therefore not visible.

What the code does today (read, not assumed): the handshake rejection branch
emits only the bare `device-denied` (or `e2e-violation <kind>`) —
`packages/daemon/src/device-accept.ts:367-372` — with no key id and no reason.
It is the same path for the relay leg and the direct route (`relay-link.ts:957`
`relay-open` precedes it; its `onAudit` is the same sink, `relay-link.ts:86`,
`cli/src/serve.ts:509`). The rejection error carries only `kind`, never the key,
so the line cannot name who was refused. `authorize` returns `false` for every
refusal (`device-authority.ts:293-365`) and does not say why; a revoke deletes
the registry entry, so a revoked key and a never-paired key are
indistinguishable on disk. Other refusals (`device-needs-repair`,
`device-pq-mismatch`) already log once per key with the id8
(`device-authority.ts:614-624`).

**Repro (executor re-runs on current `main` first):**
`bun test packages/daemon/test/device-accept.test.ts -t "unknown key is denied"`
passes today with `h.audit` containing only `"device-denied"` (test line 229);
the new test asserts the id8 + reason and fails on this code.

## Implementation

*— claude-sonnet-5-5, 2026-12-10*

**Status: APPROVED** (owner delegated; no §7 trust rule is weakened — a log line
only, no key material, no change to who is admitted).

### Load-bearing assumption

The refusal is decided in exactly one place, the `authorize` callback handed to
`noiseResponder` (`device-accept.ts:211-215`), and the same closure sees
`remoteStatic`, so the id (`deviceIdOf`, `device-store.ts:152`) can be derived
there with no protocol change. Both the relay leg and the direct route call
this one function, so one line covers phone and laptop alike.

### Preconditions

- `authorize` is side-effect free (`device-authority.ts:8, 283-292`); the new
  reason lookup must be too (read-only, no store writes).
- The audit sink never carries payloads or secrets (`relay-link.ts:113`): only
  the 8-char id prefix, as `device-open` does (`device-accept.ts:335`).
- No wire/persistence/§7 change: no `protocol.d/` note, no on-disk format.

### Design (recommended options, decided by the planner)

#### Orchestrator decisions

1. **Line shape:** `device-refused <id8> <reason>`, replacing the bare
   `device-denied` for the `denied` kind (a bare line next to it would be noise).
   `e2e-violation <kind>` stays as is.
2. **Reasons:** `revoked | unknown | mismatch | unavailable`.
   - `mismatch`: id is in the registry/adoptable set but pinned-fp refused
     (existing `device-needs-repair`/`device-pq-mismatch` lines stay).
   - `unavailable`: authority stopped or store broken (`device-authority.ts:294-300`).
   - `revoked`: the id left the registry **during this process's lifetime** —
     the authority keeps a bounded in-memory set (cap 256, oldest dropped)
     filled where `removed` ids are collected (`device-authority.ts:~690`).
     After a daemon restart a revoked key reads `unknown`. **Recommended over a
     disk tombstone**, which would be a persisted-format change (not contained)
     and over dropping the distinction (the spec asks for it). Stated honestly
     in the changelog and the code comment.
   - `unknown`: everything else.
3. **Rate:** at most one line per `<id8> <reason>` per 60 s (injected `now`,
   bounded map of 256), so a replayed message 1 cannot flood the log but a
   stolen laptop retrying across minutes stays visible. (The existing
   once-per-key dedupe is forever, which would hide later attempts.)

Mechanics: new `DeviceAuthority.refusalOf(remoteStatic): {id, reason}` (pure
read; reuses `snapshot`, `deviceIdOf`). In `device-accept.ts` the `authorize`
closure stores `refused = authority.refusalOf(remoteStatic)` when the verdict is
`false`; the rejection branch emits `device-refused …` through a small
`authority.auditRefusal(refused)` (does the rate limit) and falls back to
`e2e-violation` for other kinds. No change to who is admitted.

### Files

1. `packages/daemon/src/device-authority.ts` — `revokedIds` bounded set, `refusalOf`, `auditRefusal` with rate limit.
2. `packages/daemon/src/device-accept.ts` — capture in `authorize`, emit in the rejection branch (`:367-372`).
3. `packages/daemon/test/device-accept.test.ts`, `packages/daemon/test/relay-link.test.ts` (the relay path: test at `:834`).
4. `changelog.d/device-refused-log.fixed.md` — one bullet.
5. Docs: update the audit-vocabulary mention in `docs/feat/device-pairing.md:426` (`device-denied <fp8>` → `device-refused <id8> <reason>`).

### Failure modes

- **Replay / flood of message 1:** rate-limited per id+reason; map bounded →
  memory capped; oldest evicted (worst case: one extra line).
- **Revoke between two attempts / restart:** `revoked` only within process
  lifetime; after restart the same key logs `unknown` — documented, never wrong
  in the dangerous direction (it is still refused and logged).
- **Pairing window open:** an unknown key is admitted as pairing
  (`device-authority.ts:361`), not refused — no refused line, correct.
- **Store broken / authority stopped:** `unavailable`, id still derivable from
  the key; no throw (derivation is hashing of a 32-byte key).
- **Error with no authorize call** (violation before auth): no `refused` captured → falls back to the existing `e2e-violation <kind>` line, unchanged.
- **No key material:** only `id.slice(0, 8)` is logged.

### Tests

Red before green (§9), on the property's assertion, not an import error:

1. `device-accept.test.ts`: unknown key → audit contains `device-refused <id8> unknown` and not bare `device-denied` (red today: only `device-denied`).
2. Same file: device added, then removed (revoke) → next dial logs `… revoked`; mismatched pq fp on a known id → `… mismatch`; broken store → `… unavailable`.
3. Rate limit: two refusals within 60 s of the injected clock → one line; after 60 s → two; 300 distinct ids → map stays ≤ 256.
4. `relay-link.test.ts`: the relay path emits the same line after `relay-open`.
5. Non-vacuity by mutation: make `refusalOf` always return `unknown` → test 2 fails; drop the rate limit → test 3 fails.
6. Assert the line contains no more than the 8-char prefix of the id.

## Execution

*— claude-sonnet-5-5, 2026-12-10*

**Load-bearing check:** held. `authorize` closure (`device-accept.ts:~211`) is the one refusal site for relay and direct route; the id derives from `remoteStatic` there.

**Repro / red:** before the change, the two new `device-accept.test.ts` e2e tests failed on the assertion (`Received: ["device-denied"]`, and `["device-pq-mismatch cfa570c6","device-denied"]`); the authority-level tests failed too (no `refusalOf`).

**As built:**
- `device-authority.ts`: `DeviceRefusal` type, `revokedIds` (cap 256, filled in `adopt` where `removed` is collected), `refusalOf` (read-only), `auditRefusal` (one line per `<id8> <reason>` per 60 s via injected `now`, map cap 256), `refusalTrackedCount` (test hook).
- `device-accept.ts`: `authorize` stores `refused` on a false verdict; the rejection branch emits it through `auditRefusal` for `denied`, else the old `e2e-violation <kind>` (a `denied` with no captured refusal still falls back to bare `device-denied`).
- Tests: `device-accept.test.ts` (unknown, mismatch, revoked/unknown, unavailable, rate limit + bound, id8-only), `relay-link.test.ts` (same line after `relay-open`).
- `changelog.d/device-refused-log.fixed.md`; `docs/feat/device-pairing.md:426` vocabulary.

**Drift:** none in design. The existing `device-pq-mismatch <id8>` line is kept next to the new `device-refused … mismatch`. A web-grant pq mismatch reads `unknown` (its key is not in the registry).

**Mutations (run, then reverted):** `refusalOf` always `unknown` → the revoked test fails (1 fail); rate limit disabled → the rate-limit test fails (1 fail).

**Gate (narrow):** device-accept, device-authority, relay-link, ws-device-route: 89 pass, 0 fail. Biome clean on the 4 changed files. `tsc --noEmit` shows no errors in `packages/daemon` (pre-existing `BufferSource` errors in `packages/transport`, unrelated). No schema change. Full gate left to the script.

## Review

## Review

*— (reviewer)*

## Review

**Verdict: APPROVE** (no HIGH/MEDIUM findings)

Gate: `device-accept` + `relay-link` tests 35 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean. I did not run the full `bun run check`.
Mutation: replacing `revokedIds.has(id) ? "revoked" : "unknown"` with `"unknown"` fails the revoked test; reverted, tree clean.
Attacks tried: (1) the id appears only as an 8-char prefix, and the test asserts the full id is absent. (2) The rate-limit map and `revokedIds` are both capped at 256 and the test pins the cap. (3) `refusalOf` is read-only and works with a broken store (`unavailable`). (4) A pq-id mismatch reads `mismatch`. (5) The relay route emits the same line after `relay-open`. (6) No owner IP, user or host name, or key path in the diff.
Low note: `revoked` is lost after a restart (documented in the changelog).
Premises: the `authorize` refusal path and the settle error handler match the diff. The executor stayed in scope.

*— claude-opus-5-5, 2026-12-10*
