# feat/web-grant-core — Daemon-side web grants: the `web` principal (web client S2)

> **Status:** implementation (APPROVED — orchestrator, delegated by the owner)
> **Branch:** `feat/web-grant-core`
> **Size:** L · **Blast:** load-bearing · **Suited:** strong model executes; mandatory fresh-context Review red-teaming §7 single-broker, pod-not-trusted (browser = untrusted client), don't-serialize-the-peer, persistence (sidecar format)
> **Changelog:** none — S2 adds no way to mint a grant (no protocol method until S3), so nothing changes for a user yet; S3 ships the fragment.

Decision record: `docs/eval/web-client.md` (D1 threat model, D4 path B, D6 slice table, owner Q1–Q5 + mockup decisions). This task is slice **S2** only.

## Context

*— claude-opus-5-5, 2026-12-09*

The owner approved a browser client reached through the paired phone (path B,
`docs/eval/web-client.md` D4): the phone scans the browser's QR, the **daemon**
issues a short-lived, scoped grant, and the browser dials the existing `/e2e`
route as an ordinary Noise IK initiator. S2 is the security core of that
design and is testable alone: the daemon must be able to **hold** a grant,
**admit** a key that matches one, **restrict** what that connection may do, and
**end** it on revoke/expiry. Minting a grant from the phone (`device/web_grant`)
is S3; the relay mailbox S4; `apps/web` S5; attachments a later slice (owner
2026-12-08: "a slice of its own right after the first chat slice").

Owner constraints this slice implements (eval, Owner decisions Q2/Q4):
- Grant: scope **Chat** (Read-only selectable), **8 h** absolute default
  (1 / 8 / 24 h; daemon cap **24 h**) **+ 30 min idle**, **memory only**.
- Approvals are **phone only**; the browser is the least trusted client — the
  pod rule applies: the daemon enforces, the phone approves, the browser is UX
  (eval D1).
- Attachments later: S2 refuses blob upload for `web`, but the allowlist is
  shaped so that slice only adds methods.

**Repro** (capability missing, 2026-12-09, `5d386655`): a ripgrep for
`"web"|kind: "web"|WebGrant` over `packages/daemon/src` → `No matches found`.
`ConnectionPrincipal` is `token | device | pairing` (`connection.ts:228-232`);
`DeviceVerdict` is `device | pairing | false` (`device-authority.ts:49-65`);
`device-accept.ts:256-277` builds only those two principals. There is no store
a daemon may write that admits a key (`device-store.ts:8-11`).

## Implementation

*— claude-opus-5-5, 2026-12-09* · **APPROVED** (orchestrator decisions below; none weakens an AGENTS §7 trust rule)

### Load-bearing assumption

**A turn's tool calls are auto-answered only through `HostedSession.autoAnswers`,
and every caller passes it the turn the ask belongs to — so a per-turn
"untrusted" mark checked there closes the auto-accept bypass for every ask path.**
Proof:
- `autoAnswers(req, turnId)` is the single decision: browser AUTO mode, then
  `answersAutoAccept && autoAccept && autoApproves(req, ownRequest(turnId, () => true))`
  (`hosted-session.ts:2114-2129`). `ownRequest(turnId, () => true)` is true for
  ANY defined turn id (`core/src/permission.ts:606-614`) — today every turn is
  "own" on `serve`, which is the bypass (eval Review "Auto-accept bypass").
- Its callers, each with the ask's turn: the raise of an own-turn ask
  (`hosted-session.ts:1802`, `this.activeTurnId`), the re-check when shown
  (`:1854`, `ask.turnId`), a sub-agent's ask (`:1987`, `spawnTurn` from
  `spawnTurns`, set at `:1656`/`:3140`), the unsupported sweep (`:2099`) and the
  auto-answer itself (`:2147`). No other path answers as the computer.
- A resumed turn re-enters with `activeTurnId = resume.turnId`
  (`hosted-session.ts:1713-1730`, `ResumedTurn` `persisted-session.ts:438-452`),
  so the mark must survive a restart for that turn (see Design §5).

### Preconditions

- **Restricted-principal pattern:** `pairing` is gated in `Connection.onRequest`
  after `initialize`, "on the daemon's own side" (`connection.ts:478-501`); a
  principal is fixed at the handshake, never upgraded (`connection.ts:224-227`).
- **Notifications are a second door:** `onNotification` handles `Cancel` and
  `BlobClose` for every principal ("uploads are not device-only") before its
  device-only gate (`connection.ts:1643-1668`).
- **Verdict → principal → registration:** `device-accept.ts` captures the
  verdict of the completed handshake (`:157-160`, `:207-216`), builds the
  principal (`:256-277`) and the `Connection` (`:281-285`), and registers ONE
  close handle with the authority (`:291-307`); teardown unregisters it
  (`:171-177`). Revoke-closes-socket is the authority's poll
  (`device-authority.ts:15-19`, `:515-566`).
- **`authorize` is cheap and side-effect free** (`device-authority.ts:8-14`,
  `:221-271`); a known key needs its pinned ML-DSA fp (`:230-248`,
  `samePqId`).
- **The registry is not ours to write** (`device-store.ts:8-11`): grants live
  in a separate in-memory store.
- **`own` (desktop lending) already exists per accepted turn:** `prompt`/`sendNow`
  take `own` and mark `ownerTurns` only at acceptance (`hosted-session.ts:1103-1118`,
  `:4049-4098`, `:4156-4192`); `Connection.own` = `!external`
  (`connection.ts:1614-1623`); a steer never marks (`connection.ts:1027-1036`).
- **Reverse requests to the client:** the only one a non-model connection makes
  is `hooks/trust` — "the PROMPTING client decides" (`connection.ts:1625-1640`).
  The model link is a constructor option (`servesModel`, `connection.ts:333`),
  never set by `device-accept` (`:281-285`) — a browser cannot become it.
- **Blocking updates are per declared client** (`connection.ts:1155-1158`,
  `:1421`; `hosted-session.ts:2051`), AGENTS §7 forward-compat.
- **Peer concurrency:** `Connection` handlers are dispatched concurrently
  (AGENTS §7 "Don't serialize the RPC peer"); every new check below is a
  synchronous predicate — no await, no lock.
- **Sidecar versioning precedent:** a field an older build would drop is written
  only when present and stamped a new `DAEMON_STATE_VERSION_*` so that build
  refuses the one session loudly (`daemon-state-file.ts:74-114`, v2–v5).

### Design

**1. `WebGrantStore` — `packages/daemon/src/web-grants.ts` (new, pure, memory only).**
One per `serve` daemon, injected clock. A grant:
`{ id, issuerDeviceId, browserKey (X25519 pub), browserPqId, sessionId, scope: "chat" | "read", label, issuedAt, expiresAt, idleSince: number | undefined }`.
- `issue(input)` → grant | refusal: `ttlMs` ∈ {1 h, 8 h, 24 h} default 8 h,
  `> 0` and `≤ WEB_GRANT_MAX_TTL_MS` (24 h) else refused; `≤ 4` live grants per
  issuer (eval D4 step 5); a duplicate `browserKey` replaces nothing (refused).
  The "key is not a registry key / session is daemon-hosted / issuer is a
  device of this project" checks belong to the caller (S3) — S2 tests call
  `issue` directly (the fake grant).
- `match(key, pqId, now)` → grant | `"pq-mismatch"` | undefined — only a LIVE
  grant (not expired, not idle-expired, not revoked).
- `revoke(id)`, `revokeIssuer(deviceId)`, `clear()`; `expired(now)` → ids past
  `expiresAt`, or idle `≥ WEB_GRANT_IDLE_MS` (30 min) with no live connection.
- Idle: `idleSince` is set when a grant's live-connection count drops to 0
  (and at issue), cleared while ≥ 1 is live (eval D1 "no live connection").
- Never on disk: a daemon restart ends every grant (fail closed, nothing to
  sweep — owner Q2).

**2. `DeviceAuthority` — a third verdict, `web`.**
- Option `webGrants?: WebGrantStore`. `DeviceAllow` gains
  `{ kind: "web"; grantId; sessionId; scope; allow: true; maxMessageBytes: WEB_MAX_MESSAGE_BYTES }`
  (1 MiB: no blob upload in S2; the attachments slice revisits it).
- In `authorize`, AFTER the registry branches (a registry key is always a
  device, never a grant) and BEFORE the pairing fallback: `match` → `web`
  verdict; `"pq-mismatch"` → deny with one audit line (`web-pq-mismatch <id8>`),
  no pairing fallback; no match → today's path. Still side-effect free.
- Live tracking: web connections register under the key `web:<grantId>` (the
  same `live` map, so `liveCount` and teardown are unchanged); register/
  unregister also feed the store's idle clock.
- The poll (same tick, `:515`) additionally: (a) `revokeIssuer` for every id in
  `removed` (revoking the phone revokes its grants, eval D1) and `clear()` on
  `reset`; (b) for every `web:<id>` live set whose grant is no longer live
  (revoked, expired, idle-expired, issuer gone) → audit
  `web-grant-ended <id8> reason=<…> closed=<n>`, then close each handle; (c)
  drop expired grants from the store. `authorize` also reads liveness, so a
  revoked/expired grant is denied on the very next handshake (as F8).
- `revokeWebGrant(id)` on the authority: revoke in the store, close its sockets
  NOW (not at the next tick) — the API S3/S6 call.

**3. `device-accept.ts` — the `web` principal.**
`verdict.kind === "web"` → `principal = { kind: "web", grantId, sessionId, scope }`,
`authority.register("web:" + grantId, handle)`, audit `web-open <id8>`; no
`touchSeen` (not a registry device). `deps.pairingOnly` refuses it like a
device. `ConnectionPrincipal` (`connection.ts:228-232`) gains that member.

**4. `Connection` — the method allowlist (daemon-side, the pairing pattern).**
Right after the `initialized` check and BEFORE `DevicePair` (`connection.ts:485-489`):
`if (principal.kind === "web") assertWebAllowed(principal, method, params)`,
a pure function in `packages/daemon/src/web-allowlist.ts`:
- `WEB_READ_METHODS` = `session/open`, `session/detach`, `session/snapshot`,
  `session/log`, `session/watch`, `session/watch_next`, `session/unwatch`;
  `WEB_CHAT_METHODS` = read + `session/prompt`, `session/enqueue`,
  `session/unqueue`, `session/send_now`. (`initialize` is handled earlier.)
  The attachments slice adds `blob/*` to `WEB_CHAT_METHODS` and nothing else.
- Every allowed method must name `sessionId === principal.sessionId`
  (`session/open` additionally refuses `reopen`, `adopt` and an absent id =
  create). Anything else → `Unauthorized` ("a web connection may not call <m>").
  Denied by construction: `resolve_permission`, `answer_question`,
  `set_auto_accept`, settings/model/profile, hooks, workflow, schedule, desktop,
  preview, artifact, sensor, `device/*`, `blob/*`, close/delete/release/clear/
  compact/rename/pin/list (eval D1 table).
- Notifications: a `web` principal may send `Cancel` (chat scope, granted
  session) only; `BlobClose` and tunnel frames are ignored for it.
- `own` = `!external && principal.kind !== "web"` — a web turn is never lent
  the desktop (`desktopAuto`).
- `prompt` / `sendNow` pass `untrusted: true` for a web principal;
  `enqueue` passes it too (a steer from the browser taints the running turn).
- `askHooksTrust`: for a web principal, the host's precheck only; `ask` →
  `false` — the browser is never asked (it would otherwise make a lasting
  folder-trust decision, AGENTS §7 "never a lasting approval for pod-supplied
  input").
- `initialize`: for a web principal, blocking kinds are removed from its
  declared `updates`, so a browser never counts as a client that can answer
  an ask (asks reach it as display). Its attachment is also `displayOnly`, so
  it does not count for the no-client fallback either: with only the browser
  attached the ask WAITS for the phone (corrected by
  `docs/fix/web-asks-wait-phone.md`; the earlier "the fallback still fires"
  contradicted eval D1).

**5. `HostedSession` — untrusted turns are never auto-answered.**
- `untrustedTurns: Set<string>` (memory) and `untrustedChain: boolean`.
- `prompt` / `sendNow(…, untrusted?)` add the turn at ACCEPTANCE (the same
  point `ownerTurns` is marked, `:4098`, `:4192`, `:4217`), and set
  `untrustedChain = true`; a turn accepted WITHOUT `untrusted` sets it false.
- `enqueue(…, untrusted?)`: when the steer is accepted, add `activeTurnId`.
- Wake turns (`maybeWake`, `fireSchedule`, `:4944-4957`, `:5429-5434`): marked
  untrusted while `untrustedChain` is true — a wake following a web turn (its
  children's exits, its background jobs) inherits the taint until a person's
  turn starts.
- `autoAnswers`: `if (turnId !== undefined && this.untrustedTurns.has(turnId)) return false;`
  FIRST — before browser AUTO mode too. Entries are NOT dropped at turn end
  (unlike `ownerTurns`): a detached child's later ask carries its spawn turn
  (`:1987`); the set dies with the session.
- Persistence (`serve` only, through the existing persister): the sidecar
  gains `untrusted: { turns: string[]; chain: boolean }` holding the OPEN
  turn's mark (the only one a reload can resume) and the chain flag, written
  only when non-empty, stamped `DAEMON_STATE_VERSION_UNTRUSTED = 7` (added to
  `DAEMON_STATE_VERSIONS`; an older build refuses that one session, never
  half-loads it). `RestoredSessionState` carries it; the constructor seeds
  the set before the resumed turn runs (`:1713`). Unknown/absent → empty.
  Ownership marker v6 is untouched.

### Orchestrator decisions

Each the recommended option; none weakens a §7 trust rule.
1. **Browser AUTO mode is excluded for web turns too** (checked first in
   `autoAnswers`). Alternative (leave it): rejected — it is still the computer
   answering for a browser-started turn.
2. **Taint scope:** the web turn, any turn a web steer entered, and the wake
   chain until a non-web turn. History-level taint (every later turn has the
   web prompt in context) is not tracked: it is the same exposure as a typed
   prompt, and the person's own turns stay theirs (eval D1 residual risk).
3. **The mark survives a restart** via the sidecar (v7, written only when
   present). Alternative "never auto-answer any resumed turn" changes
   `suspended-turn-resume` behaviour for everyone; alternative "memory only"
   fails open after a restart. Rejected.
4. **Hooks trust is never asked of a browser** (precheck, else decline).
5. **A browser's declared blocking updates are ignored.**
6. **A grant key with the wrong ML-DSA fp is denied**, not downgraded to
   pairing.
7. **Inbound cap 1 MiB** for `web` (S2 has no uploads).

### Files

Dependency order (no protocol change — S3 adds `device/web_grant…`):
1. `packages/daemon/src/web-grants.ts` (new) — store + constants.
2. `packages/daemon/src/web-allowlist.ts` (new) — pure `assertWebAllowed`, method sets.
3. `packages/daemon/src/device-authority.ts` — `web` verdict, poll close, `revokeWebGrant`, issuer/reset cascade.
4. `packages/daemon/src/device-accept.ts` — principal + registration.
5. `packages/daemon/src/connection.ts` — principal type, gate (request + notification), `own`, `untrusted` pass-through, hooks trust, declared updates.
6. `packages/daemon/src/hosted-session.ts` — `untrustedTurns`, chain, `autoAnswers`, restore seed.
7. `packages/daemon/src/daemon-state-file.ts`, `persisted-session.ts` (+ the session-host restore plumbing it feeds) — the v7 field.
8. `startDaemon` wiring: one `WebGrantStore` per serve, passed to its `DeviceAuthority` (exposed for S3; nothing mints in S2).
9. Tests (below). No changelog fragment.

### Failure modes

| Case | Convergence |
|---|---|
| Grant revoked / expired while a turn runs | Poll (≤ 1 tick) closes the socket; the turn keeps running daemon-side (the browser only detaches, like any client); its asks still wait for the phone. Next handshake denied. |
| Idle 30 min with no connection | Dropped at the tick; a later dial is denied (authenticated `denied`, `noise.ts:51-57`). |
| Issuer phone revoked / `devices reset` | `revokeIssuer` / `clear()` in the same tick, sockets closed. |
| Revoke races a handshake | The verdict is captured (`device-accept.ts:157-160`); the registered handle is closed by the next tick or by `revokeWebGrant` directly. |
| Daemon restart | All grants gone (memory); the browser is denied. A resumed web turn keeps its mark (v7), its re-asks go to the phone. |
| Browser sends a privileged method / another session id / `reopen` | `Unauthorized`, nothing recorded, connection stays. |
| Browser declares `permission_request` | Stripped: it never receives a mandatory ask. Being `displayOnly`, it never counts for the no-client fallback (neither suppresses nor triggers it): an ask with only the browser attached waits for the phone (`docs/fix/web-asks-wait-phone.md`). |
| Browser steers into the phone's auto-accepted turn | That turn is marked: its remaining asks go to the phone. |
| Web turn spawns a detached child / background job | Child asks carry the spawn turn (marked, never pruned); the wake chain is marked until a person's turn. |
| Older build reads a v7 sidecar (downgrade) | Refuses that session loudly, files untouched (the v2–v5 precedent). |
| Concurrency | Every check is synchronous; no lock added to `Connection` (§7). |
| Two brokers | Not touched: S2 adds no `PermissionBroker`; the browser has none that can answer (`resolve_permission` refused). |

### Tests

All red first (on the property's assertion, not an import error); non-vacuity
by mutation noted per test.
- **`packages/daemon/test/web-autoaccept.test.ts` (MANDATORY red test)** —
  pattern `serve-autoaccept-unattended.test.ts` U1 (`answersAutoAccept`,
  auto-accept ON): (W1) a turn prompted through a `web` principal raises an ask
  → it is NOT auto-answered and a phone (`device` principal declaring
  `permission_request`) receives the `permission_request`; the tool runs only
  after the phone's answer. Red today: the daemon auto-answers it. Mutation:
  delete the `autoAnswers` check → fails. (W2) the same turn via a `device`
  principal is still auto-answered (no regression). (W3) a web steer into a
  phone turn → the next ask goes to the phone. (W4) browser AUTO mode does not
  answer a web turn. (W5) a wake after a web turn asks; after a later phone
  turn, a wake is answered again. (W6) a sub-agent of a web turn asks after
  the turn ended. (W7) reload of a suspended web turn (v7 sidecar) re-asks;
  mutation: drop the seed → auto-answered.
- **`web-grants.test.ts`** — ttl bounds (0, 24 h + 1 ms refused; 1/8/24 h ok),
  4-per-issuer cap, absolute expiry, idle only while 0 live, `revokeIssuer`,
  `clear`, pq mismatch.
- **`web-allowlist.test.ts`** — every allowed method passes only with the granted
  session id; read scope refuses prompt/enqueue/unqueue/send_now; a table of
  denied methods incl. `resolve_permission`, `set_auto_accept`, `blob/open`,
  `device/pair`, `session/list`, `session/open{reopen|adopt|no id}`.
- **`device-authority.test.ts`** (extend) — `web` verdict for a live grant;
  registry key wins over a grant; expired/revoked → `false` on the next
  `authorize`; the poll closes `web:` handles on revoke, expiry, idle, issuer
  removal, reset (injected timers + clock, as the existing tests).
- **`device-accept.test.ts`** (extend) — a grant key builds a `web` principal,
  registers `web:<id>`, a privileged call over it gets `Unauthorized`, the
  `hooks/trust` request is never sent to it, a declared `permission_request`
  is ignored.
- **`daemon-state-file` tests** (extend) — v7 written only with a mark; round
  trip; v6/v5 unchanged when no mark.
- Sync: `until`/`untilAsync` (`packages/client/test/support/fakes.ts`), no sleeps.

## Execution

*— claude-opus-5-5, 2026-12-09*

**Load-bearing check (re-run, holds):** `autoAnswers` is the single
answer-as-computer decision (`hosted-session.ts`, `private autoAnswers`); its
five callers (raise, shown re-check, sub-agent ask with `spawnTurn`,
unsupported sweep, `autoAnswer`) all pass the ask's turn. **Repro:** `rg
'"web"|WebGrant' packages/daemon/src` → no matches on `3c95eea1` (capability
missing).

**As built, in plan order:**
1. `web-grants.ts` (new): `WebGrantStore` (memory only, injected clock/id):
   `issue` (ttl `(0, 24 h]`, default 8 h; ≤ 4 live per issuer; duplicate live
   key refused), `match` (live only; `"pq-mismatch"`), `status`
   (`live|revoked|expired|idle`), `revoke`, `revokeIssuer`, `clear`,
   `expired`, `sweep`, `connected`/`disconnected` (idle clock).
2. `web-allowlist.ts` (new): `WebPrincipal`, `WEB_READ_METHODS`,
   `WEB_CHAT_METHODS`, `assertWebAllowed`, `webNotificationAllowed`.
3. `device-authority.ts`: `DeviceAllow` `web` member, `WEB_MAX_MESSAGE_BYTES`
   (1 MiB), `WEB_LIVE_PREFIX`; `authorize` checks grants after the registry,
   before pairing (`web-pq-mismatch` → deny + one audit line); `register`/
   `unregister` feed the idle clock; the poll revokes removed issuers' grants,
   clears all on reset, closes `web:<id>` sets whose grant is not live
   (`web-grant-ended <id8> reason=… closed=n`), sweeps; `revokeWebGrant(id)`
   closes at once.
4. `device-accept.ts`: `web` verdict → `web` principal, `register("web:"+id)`,
   `web-open <id8>`, no `touchSeen`; refused on a pairing-only responder.
5. `connection.ts`: principal union; allowlist gate after `initialized`, before
   `DevicePair`; notification gate; `own` false for web; `untrusted` passed to
   `prompt`/`promptWithDocuments`/`sendNow`/`enqueue`; `askHooksTrust` →
   precheck else `false` for web; `initialize` strips blocking kinds for web
   (from the declared list, or from `KNOWN_UPDATE_TYPES` when absent).
6. `hosted-session.ts`: `untrustedTurns`, `untrustedChain`, `markOrigin`/
   `taint`, check FIRST in `autoAnswers`; `prompt`/`sendNow` take `untrusted`
   (marked at acceptance next to `ownerTurns`); `enqueue` taints the turn it
   enters (running turn or reserved successor); `maybeWake`/`fireSchedule`
   pass `this.untrustedChain`; constructor seeds from `restored.untrusted`;
   `persistedState` adds `untrustedCapture()` (open turn's mark + chain).
7. `persisted-session.ts` (`UntrustedMark`, `hasUntrusted`, field on state and
   record), `session-persister.ts` (`toRecord`), `daemon-state-file.ts`
   (`DAEMON_STATE_VERSION_UNTRUSTED = 7` in `DAEMON_STATE_VERSIONS`; written
   only with a mark; v7 also admits schedules/workflow targets/apps; strict
   parse of the field, refused on any other version), `session-host.ts`
   (restore passes it through).
8. `cli/src/serve.ts`: one `new WebGrantStore()` per serve into its
   `DeviceAuthority`; `daemon/src/index.ts` exports `web-grants.ts`.

**Drift from the Implementation (and why):**
- `session/watch_next` / `session/unwatch` carry a `watchId`, not a
  `sessionId` (`protocol/src/watch.ts`): the allowlist lets them through on the
  watch id — it is in the connection's own map, reachable only through a
  `session/watch` the gate checked.
- `session/open` also refuses `create` and `messages` (the plan named
  `reopen`/`adopt`/no id): either would let a browser create or seed the
  granted id with its own history, persisted by the trusted daemon. Stricter.
- `authorize` also requires the grant's issuer to still be a device of this
  project, so a revoked phone's grants are denied on the next handshake, not
  only at the tick; the poll closes such connections as `issuer-gone`.
- Tests went into new files (`device-authority-web.test.ts`,
  `device-accept-web.test.ts`, `daemon-state-untrusted.test.ts`) rather than
  extending the existing ones; same harness patterns.
- Four existing tests used `schemaVersion: 7` as their "unknown future
  version" fixture (`session-owner`, `persistence`, `schedules`,
  `cli/serve-persistence`): bumped to 8, expected text now `… or 7`.
- No changelog fragment: the plan's header decision (no user-visible change
  until S3 mints grants) wins over the generic spawn instruction. No protocol
  schema change, so `protocol.json` is untouched.

**Tests (all new, all green):** `web-grants` 8, `web-allowlist` 6,
`device-authority-web` 13, `device-accept-web` 4 (real Noise handshake),
`web-autoaccept` W1–W7, `daemon-state-untrusted` 4. Covering suites re-run
(25 files incl. `serve-autoaccept-unattended`, `device-authority`,
`device-accept`, `persistence`, `session-owner`, `cli/serve-persistence`):
**465 pass, 0 fail**. Biome on the 22 changed files: clean. `tsc -p
packages/daemon`: no error in a changed file (only the pre-existing
`pq-bun.ts` / `a2a-map.ts` / `session-host-models.test.ts` environment ones).

**Mutations (each reverted; `git diff` shows no leftover):**
| Mutation | Red |
|---|---|
| M1 drop the `untrustedTurns` check in `autoAnswers` | W1, W3, W4, W5, W6, W7 (W2 guard stays green) |
| M2 drop the constructor seed from `restored.untrusted` | W7 |
| M3 drop the `taint` on a running-turn steer | W3 |
| M4 `fireSchedule` passes `false` instead of the chain | W5 |
| M5 check moved after `browserAutoAnswers` | W4 |
| M6 no `web:` branch in the poll | 4 `device-authority-web` tests (live survives, revoke, expiry, issuer-gone) |
| M7 web verdict builds a `device` principal | `device-accept-web` privileged-calls test |
| M8 no web branch in `askHooksTrust` | hooks-trust test |
| M9 no blocking-kind strip in `initialize` | declared-updates test |

The red-before-green for the load-bearing property is M1 (the plan's
"red today": with the principal wired but the check absent, the daemon
auto-answers the browser's ask).

**Unverified:** the full gate (`bun run check`) — left to the orchestrator's
script per the run's budget.

## Review

*— claude-opus-5-5, 2026-12-09* · fresh context; a different model family from the executor (deepseek), but the SAME model as the plan author — shared blind spots with the plan survive.

**Verdict: APPROVE-WITH-NITS** — no HIGH/MEDIUM finding.

**Gate:** `bun run test` 25942 pass / 24 skip / 0 fail (1796 files; no new skip in the diff — the skips are the opt-in files' tests); `bun run lint` clean; `bun run typecheck` clean. Touched files: 233 pass / 0 fail.

**Mutation (all reverted, `git status` clean after):**
- M1 `autoAnswers` untrusted check disabled → W1, W3, W4, W5, W6, W7 FAIL (W2 the no-regression guard passes, as it should).
- M2 restore seed dropped → W7 FAIL.
- M3 browser blocking-kind strip in `initialize` disabled → "a declared permission_request is dropped" FAIL.
- M4 hooks-trust decline for `web` disabled → "hooks trust is never asked of a browser" FAIL.

**Attacks tried:**
1. Allowlist vs real schemas (`protocol/src/session.ts`, `watch.ts`): every allowed method names `sessionId`; `session/open` refuses `create`/`messages`/`reopen`/`adopt`, so no create/seed on a non-live id; `watch_next`/`unwatch` are keyed by the connection-local `watches` map (`connection.ts:270`). Holds.
2. Other doors: notifications (`Cancel` chat+session only; `BlobClose`/tunnel dropped, `connection.ts:1683`); model link never set by `device-accept`; prompt `document`/`media` need a blob the browser cannot upload (store lookup by sha256). Holds.
3. Revoke/handshake race + idle accounting: `closeWeb` deletes the live set before teardown's `unregister`, so `forget` never double-decrements; a handle registered for an already revoked grant is closed at the next tick (`webStatus` → revoked). Holds.
4. Wake chain: only `maybeWake`/`fireSchedule` and client paths call `prompt`; a person's turn (or an MCP/external caller) clears the chain — orchestrator decision 2, accepted residual.
5. Sidecar: v7 only when a mark exists; v7 may carry schedules/apps; owner marker v6 untouched; a v7 `untrusted` on another version or malformed refuses the file. Holds.
6. Privacy scan of the diff (IPs, user/host names, key paths): none.

**Nits (no change required):**
- `hosted-session.ts:2139` — `markOrigin`/`taint`/`untrustedCapture` were inserted between `autoAnswers`' JSDoc and `autoAnswers`, so that doc now attaches to `markOrigin`; likewise `persisted-session.ts:89` (`UntrustedMark` sits under `DaemonSessionState`'s one-line doc).
- `web-autoaccept.test.ts:43` `settle()` is a fixed-tick wait — used only to give a WRONG auto-answer time to show (absence check), each positive sync is `until`; acceptable but tick-count dependent.

**Executor behaviour:** followed the plan's files and order; tests are red-capable (mutations above); no scope creep, no protocol change, no changelog (as planned).
