# feat/devices-web-grants — `/devices` and `tentacle devices` list and disconnect browsers

> **Status:** implementation (APPROVED — orchestrator, delegated by the owner)
> **Branch:** `feat/devices-web-grants`
> **Type:** feat · **Size:** M · **Blast:** cross-module · **Suited:** a strong model executes (the daemon's principal gate is touched); fresh-context Review that red-teams the gate
> **Changelog:** `changelog.d/devices-web-grants.added.md`

## Context

*— claude-opus-5-5, 2026-12-09*

Slice S6 of `docs/eval/web-client.md` (table row at `:333`; revocation design at
`:172`: «phone / TUI / CLI … each through the daemon»). S3
(`feat/web-grant-pairing`, merged 0070d90f) gave a paired PHONE
`device/web_grants` and `device/web_revoke`. The laptop has no way to see
which browsers hold a grant on its daemon, or to cut one off: the TUI has no
`/devices` command, and `tentacle devices` reads only the phone registry
on disk (`packages/cli/src/devices-cmd.ts:1-17`).

The obstacle is on the daemon. Both methods admit only a `device` principal
(`packages/daemon/src/connection.ts:995-1001`). The issuer is wired only into
device-route connections (`packages/daemon/src/device-accept.ts:305-310`), never
into the plain route the laptop dials (`packages/daemon/src/ws-server.ts:483-489`).
So "reuse the client calls, no new protocol" holds for the wire, but it needs a
**daemon admission change**. The schemas and method names stay the same, so no
`protocol.d/` note is needed.

Grants live in memory only (`packages/daemon/src/web-grants.ts:6-10`). Only a
running daemon can list them, and only it can close the browser socket
(`device-authority.ts:442-446`). When no daemon runs, there are no grants. That
is the true answer, not an error.

**Repro** (2026-12-09, this worktree at 0070d90f):

```
$ bun test packages/daemon/test/web-grant-rpc.test.ts -t "G2"
 1 pass   6 filtered out   0 fail   4 expect() calls
   # G2 pins: a token principal (the plain route the laptop uses), even with an
   # issuer present, gets Unauthorized on all three device/web_* methods.
$ ls packages/tui/src/commands | grep -c devices
0
$ grep -c "web_grants\|webGrants" packages/cli/src/devices-cmd.ts
0
```

## Implementation

*— claude-opus-5-5, 2026-12-09*

**APPROVED** (orchestrator, delegated). No choice below weakens an AGENTS §7
trust rule (argued under Preconditions P2).

#### Orchestrator decisions

- **D1 — how the laptop gets in.** Recommended, and chosen: a separate, narrow
  capability `webGrantAdmin` (list + revoke, **no mint**). It is wired ONLY
  into the host `serve` daemon's plain-route connections. A `token` principal
  may use it for `device/web_grants` and `device/web_revoke`. `device/web_grant`
  (mint) stays device-only. Rejected: opening `webGrants` (the whole issuer) to
  `token`. That would let a laptop/`connect` client mint browser access, which
  the eval keeps phone-only (D4 step 5), and it would flip G2 wholesale.
- **D2 — the verb.** `disconnect`, not `revoke`: `tentacle devices revoke` already
  removes a PHONE from the registry (`flags.ts:309-317`, `devices-cmd.ts:263`).
  Mixing the two would make one word mean two things of different weight. The verb
  mirrors the phone's «Disconnetti» (eval `:365-369`). CLI:
  `tentacle devices disconnect <grant-id-prefix>`. TUI: `/devices disconnect <grant-id-prefix>`.
- **D3 — which browser a word names.** A grant-id prefix (ids are 32 hex,
  `web-grants.ts:83`), at least 4 characters, resolved against a FRESH
  `device/web_grants` read at the moment of the disconnect. Not a row number from an
  older listing, which goes stale between list and act. Zero matches → a refusal.
  Two or more → a refusal that lists the candidates. Nothing is revoked on a guess.
- **D4 — which daemon.** The project's running `serve` daemon, found by
  `pickDaemon` over `readDaemonRecords` (`serve-pick.ts:66`, the same pick
  `/remote-control` and `pair` use). It is **never started** for this:
  `none` → "no tentacle daemon runs for this folder — no browser is connected".
  On `connect` (a remote `serve`), the TUI host offers no capability, and `/devices`
  says to run `tentacle devices` on that computer.
- **D5 — scope of the listing.** Browsers only, plus the existing paired-phone
  count line in the TUI (`app-types.ts:664`, already a host read). The CLI
  keeps its phone table unchanged and adds a `browsers` section after it. A row:
  `<id8>  <label> · <origin> · <scope> · <session title|id8> · expires in 3h 12m[ · connected]`.
  For a `token` caller, `mine` is always false, and the row does not show it.

### Load-bearing assumption

**A revoke issued through the authority closes the browser's live socket,
whoever calls it.** `revokeWebGrant(grantId)` does not depend on the caller: it
revokes the store entry and closes `web:<grantId>`
(`packages/daemon/src/device-authority.ts:442-446`). The existing end-to-end
test proves the socket closes when a phone revokes
(`packages/daemon/test/device-accept-web-grant.test.ts:206-210`). S6 only adds a
second caller of the same method, so this property carries over. The new
end-to-end test (T3) pins it again for the `token` caller.

### Preconditions

- **P1 — wire unchanged.** `device/web_grants` / `device/web_revoke` and their
  schemas already exist (`packages/protocol/src/web-grant.ts:75-101`,
  `methods.ts:418-422,629-639`). The client calls exist too
  (`packages/client/src/remote-client.ts:1512-1530`). Results are validated
  against the schema on receipt (`packages/transport/src/peer.ts:519`), so
  `label`/`origin` arrive as single, control-free lines
  (`protocol/src/text-line.ts:11`, `web-grant.ts:82-83`).
- **P2 — the plain route is the owner.** It admits only loopback callers, or
  callers with the daemon's token. A non-loopback daemon with the device route
  and no token 401s everyone on it (`ws-server.ts:370-394`). It already lets its
  caller drive every session and its tools, which is far more than reading
  browser labels or *removing* an access. A revoke only takes privilege away.
  Pods and the worker build `token` connections too
  (`connection.ts:361`), but they are separate `Connection`s that never get
  `webGrantAdmin`: it is wired only at `ws-server.ts:483`, and only when that
  server has `devices`, which a pod's `serve --stdio` / the worker do not. So
  a pod still cannot reach the capability, and there is no new pod→laptop effect.
  §7 "pod is not trusted" is untouched.
- **P3 — gates stay in order.** A `web` principal is stopped by its allowlist
  before the switch, and a `pairing` one by the gate after it
  (`connection.ts:519-535`). The new `token` branch sits inside the same
  `case`s (`connection.ts:960-969`).
- **P4 — handlers are synchronous.** List and revoke are plain calls with no
  `await` and no lock (`connection.ts:955-969`, `1037-1050`). §7 "don't serialize
  the peer" holds.
- **P5 — TUI seam.** Host capabilities reach commands as optional `StartTui`
  options, read through `CommandContext`, like `pairedPhones`
  (`app-types.ts:658-664`, wired at `cli/src/main.ts:3291`) and `/pair`
  (`tui/src/commands/pair.ts`, `commands/context.ts:119-127`). Commands are
  registered in `commands/registry.ts:31,75`.
- **P6 — CLI seams.** `devices` parsing: `flags.ts:313-317` (positional ≤ 2). Dispatch:
  `main.ts:1396-1406` → `runDeviceCommands` (`main.ts:292`). Dial pieces:
  `pickDaemon` (`serve-pick.ts:66`) → `webSocketChannelFactory`
  (`client/src/ws-channel.ts:331`) → `new RemoteClient(…)` + `initialize()`
  (`remote-client.ts:1356`), as `connect.ts:279-305` does.

### Design

1. **daemon — `connection.ts`.** Add the option
   `webGrantAdmin?: Pick<WebGrantIssuer, "listWebGrants" | "revokeWebGrant">`
   (doc comment: host plain route only). Rewrite `webGrantCaller` as two
   helpers with the same order of checks:
   - `webGrantCaller()` (mint): unchanged, device only.
   - `webGrantManager()` (list/revoke): a `device` principal + `webGrants` →
     as today, with `callerId` = the device id. A `token` principal +
     `webGrantAdmin` → `callerId = ""` (matches no issuer, so `mine: false`).
     Any other principal → `Unauthorized`. A `token` principal without admin →
     `Unauthorized`, the same as today, so G2 still holds where nothing is wired.
     A device without `webGrants` → `MethodNotFound`, as today.
   `webGrantList` and the `DeviceWebRevoke` case call `webGrantManager()`.
2. **daemon — `ws-server.ts:483`.** The plain-route `Connection` gets
   `webGrantAdmin: devices.authority` when `devices` is set (the
   `DeviceAuthority` implements both methods, `device-authority.ts:176-180`).
3. **client — new pure module `packages/client/src/web-grants-view.ts`**
   (React-free, Node-free: the client package is in the phone bundle).
   - `webGrantRows(grants, now): WebGrantRow[]`: sorted by `expiresAt`, with
     `id8`, label, origin, scope, `session` (title, or the first 8 chars of the id),
     `expires` (`expiresIn(now, at)`: `in 3h 12m` / `in 45s` / `expired`) and
     `connected`.
   - `resolveGrant(grants, word)`: `{kind:"one", grant} | {kind:"none"} |
     {kind:"many", ids} | {kind:"short"}` (fewer than 4 characters, or not hex).
   - `webGrantErrorLine(error)`: `Unauthorized` (-32001) → "this daemon is
     older than this tentacle — restart it: tentacle daemon stop && tentacle
     daemon". `MethodNotFound` → "browser access is off on this daemon". Anything
     else → "the daemon could not be read: <message>".
   - `revokeOutcomeLine(row, revoked)`: `disconnected <label> (<id8>)` or
     `<id8> was already gone`.
   Exported from the client index.
4. **cli — new `packages/cli/src/web-grants-admin.ts`.** One function,
   `withProjectDaemon(config, fn, deps)`, takes the `pickDaemon` result and
   returns `{kind:"none"} | {kind:"refused", text} | {kind:"ok", value}`.
   `found` → it dials once (no redial), `initialize`s, runs `fn(client)`, and
   always closes. Its permission requester is `denyAll`
   (`core/src/permission.ts:407`): this client opens no session, so nothing is
   ever asked. It is not a session runtime, so the single-broker invariant does
   not apply. A dial or initialize failure becomes one `error` line. The
   `records`/`dial` deps are injectable for tests.
5. **cli — `devices-cmd.ts` / `main.ts` / `flags.ts`.**
   - `tentacle devices` prints the phone table (unchanged), then `browsers:`
     with the rows, the `none` line, or the refusal/error line on stderr. Exit
     stays 0 when the daemon is absent.
   - `tentacle devices disconnect <prefix>` lists fresh, resolves, then revokes.
     Exit 0 on `disconnected` / `already gone`, 1 on none/many/short/no daemon/error.
   - The flags entry gains `disconnect` as a valid first word, and the usage line
     (`flags.ts:1054-1055`) adds `| disconnect <grant-id-prefix>`.
6. **cli — TUI host wiring (`main.ts`, beside `pairedPhones`).**
   `webGrants: { list, disconnect }` is a closure over `withProjectDaemon(config, …)`.
   It is absent on `connect` (D4).
7. **tui — `app-types.ts`** gets an optional `webGrants?: WebGrantsAccess`
   (`list(): Promise<WebGrantsAnswer>`, `disconnect(word): Promise<string>`;
   the answer is the CLI-side union from step 4 with the rows already built).
   **`commands/devices.ts`** is a dumb command: it parses `raw` into `list | disconnect <w> | usage`
   (`parseDevicesArgs` in the pure module) and pushes one notice per line.
   It is NOT session-mutating, so it is allowed mid-turn (like `/pair`). It is
   registered in `registry.ts`. No new Ink component: notices are the existing
   render path (React 18 / Ink unchanged).

### Files

1. `packages/daemon/src/connection.ts` — option + `webGrantManager`.
2. `packages/daemon/src/ws-server.ts` — wire `webGrantAdmin` on the plain route.
3. `packages/client/src/web-grants-view.ts` (new) + `packages/client/src/index.ts` export.
4. `packages/cli/src/web-grants-admin.ts` (new).
5. `packages/cli/src/devices-cmd.ts`, `packages/cli/src/flags.ts`, `packages/cli/src/main.ts`.
6. `packages/tui/src/app-types.ts`, `packages/tui/src/commands/context.ts`,
   `packages/tui/src/commands/devices.ts` (new), `packages/tui/src/commands/registry.ts`.
7. `changelog.d/devices-web-grants.added.md`: `- **See and disconnect browsers from
   the laptop.** \`/devices\` and \`tentacle devices\` list the browsers holding
   a grant on this project's daemon (label, origin, scope, expiry), and
   \`disconnect <id>\` cuts one off at once.`
8. Tests (below).

### Failure modes

| Case | Convergence |
|---|---|
| No daemon running | "no tentacle daemon runs for this folder — no browser is connected" (true: grants are memory only). Nothing is started. |
| Daemon needs a token / TLS (`pick.kind === "refused"`) | The pick's own text (`serve-pick.ts:20`), one line, exit 1 for `disconnect`. |
| Older daemon (gate refuses `token`) | `Unauthorized` → "restart the daemon" line. Never a loop, never a fallback. |
| Daemon without the device route | No `webGrantAdmin` → `Unauthorized` (corrected in Execution; the row said `MethodNotFound`) → the `Unauthorized` line, which names both causes. |
| Grant expires/revoked between list and disconnect | The disconnect re-lists first (D3). If it vanishes after that, `revoked:false` → "already gone", exit 0. |
| Ambiguous / short / unknown prefix | A refusal naming the candidates. Nothing is revoked. |
| Dial drops mid-call | The call rejects → one error line. The client is closed in `finally`. No retry, so no double revoke. A revoke is idempotent anyway. |
| Empty list | "no browser is connected to this project". |
| A `web` / `pairing` / pod / worker connection calls list or revoke | Still refused (allowlist / pairing gate / no `webGrantAdmin` → `Unauthorized`). T1 pins it. |
| A token client tries to MINT | `Unauthorized`, unchanged (D1). T1 pins it. |
| Hostile label/origin | Schema-validated control-free lines (P1), bounded at 64/200. Rendered as text, never interpreted. |

### Tests

Each test is shown RED before its code exists (AGENTS §9).

- **T1 `packages/daemon/test/web-grant-rpc.test.ts`** (extend; reuse `setup`/`SpyIssuer`):
  G2 keeps its assertion for a token principal with `webGrants` and NO admin.
  New G7: token + `webGrantAdmin` → `device/web_grants` returns the spy's rows
  with `mine:false` (the spy saw `callerId ""`), and `device/web_revoke` calls
  `revokeWebGrant("g1")`. `device/web_grant` is still `Unauthorized`, and the
  issuer is never called. New G8: `web` and `pairing` principals with admin
  wired are still refused all three. Mutation check: drop the
  `principal.kind === "token"` condition → G8 fails. Make mint accept admin →
  G7's mint assertion fails.
- **T2 `packages/daemon/test/ws-server.test.ts`** (the existing plain-route
  harness): with `devices` set, a plain-route client lists `[]` instead of getting
  `Unauthorized`. Without `devices` → `Unauthorized`.
- **T3 `packages/daemon/test/device-accept-web-grant.test.ts`** (end to end,
  real Noise, existing `world()` + fake browser card): the phone grants, and the
  browser connects. A `Connection` with a `token` principal and
  `webGrantAdmin: w.authority` (over the in-memory channel pair the RPC test
  uses) lists the grant as `connected:true, mine:false`, then revokes it →
  `await until(() => browser.isClosed())`, the browser is refused on re-auth,
  and the phone stays open. This pins the load-bearing assumption for the new
  caller.
- **T4 `packages/client/test/web-grants-view.test.ts`** (new, pure): row
  projection and sort, `expiresIn` boundaries (0, 59 s, 1 h, already past →
  `expired`), title fallback to id8, `resolveGrant` one/none/many/short and
  non-hex, `webGrantErrorLine` per code, `parseDevicesArgs`.
- **T5 `packages/cli/test/web-grants-admin.test.ts`** (new; injected `records`
  + a fake `dial` returning an in-memory channel to a fake peer): none / refused
  / ok, the client is closed on success AND on a throw, and nothing is started
  (no spawn dep exists to call).
- **T6 `packages/cli/test/devices-cmd.test.ts`** (extend): the `browsers:`
  section after the phone table, and `disconnect` exit codes (0 disconnected / 0
  already gone / 1 ambiguous, none, no daemon). Every revoke is preceded by a
  fresh list (call order recorded by the fake).
- **T7 `packages/tui/test/devices-command.test.ts`** (new; the
  `ink-testing-library` pattern of `app.test.tsx`): `/devices` with a fake
  `webGrants` prints the rows. `/devices disconnect ab12` prints the outcome
  line. With no `webGrants` (connect), it prints the "run `tentacle devices` on
  that computer" line. It works mid-turn.

Before done: `bun run check` (lint baseline clean, AGENTS §6).

## Execution

*— claude-sonnet-5-5, 2026-12-09*

**Load-bearing check:** holds. `revokeWebGrant` takes no caller
(`device-authority.ts:442-446`); the two web-grant test files were 9/9 before any
edit, and T3 now pins the close for the `token` caller. "Capability missing" is
the Context's Repro; it was not re-run beyond those tests (G2 among them).

**As built**, in plan order:

1. daemon: `webGrantAdmin` + `webGrantManager` (`connection.ts`), wired on the
   plain route (`ws-server.ts`). T1 (G7, G8), T2, T3.
2. client: `web-grants-view.ts` + export. T4.
3. cli: `web-grants-admin.ts` (also holds `listProjectWebGrants` and
   `disconnectProjectWebGrant`, shared by the CLI verb and the TUI host),
   `devices-cmd.ts`, `flags.ts` usage, `main.ts` dispatch, help and TUI wiring.
   T5, T6, and a shared fake in `cli/test/support/web-grant-daemon.ts`.
4. tui: `WebGrantsAccess`, `/devices`, context, registry, `App.tsx`, `run.tsx`,
   index export. T7. The two literal command lists gained `/devices`.
5. `changelog.d/devices-web-grants.added.md`. No schema changed, so
   `protocol.json` is untouched.

**Drift from Implementation:**

- **A daemon without the device route answers `Unauthorized`, not
  `MethodNotFound`**: Design step 1 and T2 give it no admin, while the failure
  table said otherwise. The gate follows the Design; the `Unauthorized` line now
  says "older than this tentacle, or its browser access is off". Table row fixed.
- **G8 gained a `device` + admin-only case.** The planned mutation (drop the
  `token` condition) cannot fail on `web`/`pairing`, which earlier gates stop.
- **`tentacle devices` stdout stays data only:** `browsers:` is printed there
  only with rows; no daemon / empty / error is `browsers: <line>` on stderr
  (`pair-dispatch.test.ts` pins an empty stdout on a fresh config).
- T7 is `devices-command.test.tsx` (JSX), not `.ts`.
- Added one test not planned: the default WebSocket dial against a real
  `startWsServer` (`web-grants-admin.test.ts`).

**Red / non-vacuity:**

- Red before code: G7, T2 (with device route), T3; the six T7 cases were re-shown
  red by unregistering `/devices` (their first red came from a broken typing
  helper, so it does not count): `0 pass, 6 fail`.
- T4, T5, T6 were not shown red before their code (new modules); covered by the
  `resolveGrant` mutation below.

| Mutation | Result |
|---|---|
| drop `principal.kind === "token"` in `webGrantManager` | G8 fails (8 pass, 1 fail) |
| mint goes through `webGrantManager` / accepts admin | G7 fails (8 pass, 1 fail) |
| `resolveGrant`: `matches.length === 1` → `>= 1` | T4 one/none/many and T6 "NOTHING is revoked" fail (45 pass, 2 fail) |

**Checks:** `bunx biome check` clean on the touched packages' `src`/`test`.
Targeted run (all of `packages/tui` plus the touched and neighbouring files):
3818 pass, 1 skip, 1 fail: `queue-unqueue-app.test.tsx` "delivered: the row
stays", which passed alone twice (4/4) and in the earlier TUI run. One CLI test
was added after that run (that file: 6/6). Typecheck, full suite and full lint
were not run: the orchestrator's gate does.

**Notes/debt:**

- The dial has no timeout (the plan names none): a daemon that accepts and never
  answers would hang `tentacle devices` after the phone table. `ps` bounds its
  own at 1.5 s (`ps-cmd.ts`).
- An unreadable phone registry still exits 1 before the browsers are read.
- The `webGrants` closure in `main.ts` has no test of its own; verify by hand
  with `/devices` in a local TUI beside a running daemon.

### Fix round 1

*— claude-sonnet-5-5, 2026-12-09*

**Finding 1 (MEDIUM, hung daemon): fixed.** `withProjectDaemon` puts dial,
`initialize` and `fn` under one bound (`bounded`, `PS_DAEMON_TIMEOUT_MS` 1.5 s,
injectable `timeoutMs`). On timeout it returns `refused` with
`the daemon could not be read: no answer within 1.5s` and closes the client. A
channel that opens after the bound is closed and `fn` never runs. This replaces
the "dial has no timeout" debt note above, and adds the failure mode the table
missed (daemon hung). A `disconnect` that times out after the revoke was sent has
an unknown outcome: listing again shows it. The two LOW notes are not addressed.

- Red before the fix: the three new cases in `web-grants-admin.test.ts` got
  `"pending"` (6 pass, 3 fail).
- Reviewer's `hang.ts`, after: refused at 1516 ms.

| Mutation | Result |
|---|---|
| `await exchange()` without `bounded` | the 3 new cases fail (6 pass, 3 fail) |
| drop `channel.close()` for a late dial | "opens too late" fails (8 pass, 1 fail) |
| drop `client?.close()` | 4 cases fail, 2 of them new (5 pass, 4 fail) |

**Checks:** `web-grants-admin`, `devices-cmd`, `devices-command` tests: 54 pass,
0 fail. `bunx biome check` on the two changed files: clean. Typecheck, full suite
and full lint: left to the orchestrator's gate.

## Review

*— claude-opus-5-5, 2026-12-09* (fresh context; same model as the planner,
different from the executor — DeepSeek)

**Verdict: REQUEST-CHANGES** (one MEDIUM).

**Findings**

1. **MEDIUM — the daemon exchange is unbounded; `tentacle devices` can hang
   forever.** `packages/cli/src/web-grants-admin.ts:58-63` dials, `initialize`s
   and calls with no deadline (no `requestTimeoutMs`, no race). `tentacle
   devices` was a purely local registry read; it now waits on the daemon
   (`devices-cmd.ts:389`), and `/devices` in the TUI pushes nothing until the
   promise settles. Repro (`.tentacle/tmp/devices-web-grants/hang.ts`: a WS
   server that upgrades but never answers, injected as the picked record) →
   `STILL PENDING after 5s`. Scenario: a wedged / SIGSTOPped / busy daemon
   makes `tentacle devices` hang and `/devices` silently never answer. The
   Failure-modes table misses "daemon hung". Prior art: `ps` bounds the same
   dial+initialize+calls at `PS_ENGINE_TIMEOUT_MS` (`ps-cmd.ts:53-56,92-102`).
   Fix: bound `withProjectDaemon`'s whole exchange the same way (timeout →
   `refused` with one line; client closed in `finally`), plus a T5 case with a
   never-answering fake shown red first.

LOW (not blocking): label/origin are printed raw (`web-grants-view.ts:66-70`);
the schema strips only C0/C1, so bidi controls (U+202E) pass — the phone list
uses `untrustedText` for this. On a pod `run`/`attach` TUI, `/devices` says
"run `tentacle devices` on that computer", which is the same computer.

**Premises:** P1 TRUE (schemas, client calls exist). P2 TRUE —
`webGrantAdmin` is wired only at `ws-server.ts:490` (grep: no other
`new Connection(` site sets it; pod `serve.ts:1838`, worker, `device-accept`,
external `session-driver` don't). P3/P4 TRUE (gate inside the same `case`s;
synchronous). Load-bearing assumption TRUE (`device-authority.ts:442-446`
closes `web:<id>` regardless of caller; T3 pins it for the token caller).
`connect.ts:373` passes no `webGrants` (D4 holds).

**Gate (touched files only, as asked):** 9 files, 139 pass / 1 skip (opt-in
`SLOW` keepalive) / 0 fail; `bun run typecheck` clean; `bun run lint` clean
(3393 files). Full `bun run test` not run.

**Mutations (all reverted, `git status` clean):** drop `principal.kind ===
"token"` in `webGrantManager` → G8 fails; drop the `ws-server` wiring → T2
fails; drop `client?.close()` → 2 T5 cases fail; ambiguous prefix resolves to
one → `resolveGrant` + `devices-cmd` "NOTHING is revoked" fail.

**Attacks tried:** (a) a non-token principal reaching admin (web, pairing,
device, pod, worker, external) — refused, holds; (b) mint via the admin path —
`webGrant` still goes through `webGrantCaller` (device only), holds; (c) stale
prefix → fresh re-list before revoke, holds; (d) hung daemon — FAILS (finding 1);
(e) privacy scan of the diff — only `127.0.0.1` and TEST-NET `192.0.2.1`, holds.

**Executor:** followed the plan closely, honest drift note on the
`Unauthorized` row; tests are non-vacuous.

### Round 2

*— claude-opus-5-5, 2026-12-09*

**Verdict: APPROVE** (finding 1 fixed; LOWs left as noted).

- **Finding 1 fixed.** `web-grants-admin.ts:59-77` wraps dial + `initialize`
  + `fn` in `bounded(…, PS_DAEMON_TIMEOUT_MS)` (1.5 s, `ps`'s bound). The
  `finally` closes the client. A dial that resolves after the timeout is closed
  through the `over` flag. The round-1 repro (`hang.ts`) now settles:
  `{"kind":"refused","text":"the daemon could not be read: no answer within
  1.5s"}` in 1517 ms. `Promise.race` handles the losing promise's rejection,
  so nothing is left unhandled.
- **Mutations (reverted, `git status` clean):** removing `bounded` → all 3 new
  "never answers" tests fail. Removing the late-dial `channel.close()` → the
  "dial that opens too late" test fails.
- **Gate:** `web-grants-admin`, `devices-cmd`, `devices-command` give 54 pass,
  0 fail. `bun run typecheck` is clean. `bun run lint` is clean (3393 files).
- **LOW (new, not blocking):** in `disconnect`, the 1.5 s bound covers the
  re-list AND the revoke. If it fires after `web_revoke` was sent, the line says
  "could not be read" even though the browser may already be cut off. That is
  loud and safe (a re-list shows the truth). Round-1 LOWs (bidi in label/origin,
  pod-run wording) are unchanged.
