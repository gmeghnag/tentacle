# feat/desktop-control-d4c — The person picks the lease duration (10 min default, up to 4 h)

> **Status:** implementation (APPROVED — orchestrator, under the owner's delegation of 2026-12-01)
> **Branch:** `feat/desktop-control-d4c`
> **Type:** feat · **Size:** M · **Blast:** load-bearing · **Suited:** Opus executes; mandatory fresh-context Opus review red-teaming the §7 single broker + pod-not-trusted + lease invariants
> **Changelog:** `changelog.d/desktop-control-d4c.changed.md`

## Context

*— claude-opus-5-5, 2026-12-01*

Owner decision 2026-12-01 01:25, confirmed 01:35 («sì»): the person who grants
desktop control may set the lease DURATION by hand — free minutes, default 10,
hard cap 240 (4 h) — on the phone AND the PC TUI, next to D4b's three answers
(Deny / Allow once / Allow … min). The phone banner's extend adds time the same
way. Unchanged: a person only (never the model, never a tool input;
`extendLease` keeps its `PersonOrigin` check), ONE window, and every D3/D4 end
reason (Stop, kill switch, any physical input of the user, window closed, focus
lost, turn end, detach). A pod-originated ask can never get a lease longer than
the default (AGENTS §7 "a pod is not trusted"). Owner is colour-blind: the
duration is always shown as text.

Today the duration is a constant: `LEASE_MAX_MS = 10 * 60_000`
(`packages/core/src/desktop-lease.ts:26`), `grantLease` takes no duration
(`:238-254`, `expiresAt: ctx.now + LEASE_MAX_MS` at `:251`) and `extendLease`
adds a fixed `LEASE_EXTEND_MS` (`:28`, `:300`). Neither wire answer carries a
duration (`ResolvePermissionParamsSchema`, `packages/protocol/src/permission.ts:148-154`;
`DesktopLeaseExtendParamsSchema`, `packages/protocol/src/desktop.ts:63-67`).

**Repro** (2026-12-01, `.tentacle/tmp/desktop-control-d4c/repro.ts`, run with `bun repro.ts` from that folder):

```ts
import { LEASE_MAX_MS, decideDesktopAction, grantLease } from "@tentacle/core";
import { DesktopLeaseExtendParamsSchema, ResolvePermissionParamsSchema } from "@tentacle/protocol";

const ctx = { sessionId: "s", turnId: "t", now: 1_000, neverCapture: [] };
const action = { op: "type" as const, window: { app: "Notes", id: "1", title: "n" } };
const lease = grantLease(decideDesktopAction(null, action, ctx), action, ctx);
console.log("grant minutes =", lease ? (lease.expiresAt - lease.grantedAt) / 60_000 : null,
  "| LEASE_MAX_MS minutes =", LEASE_MAX_MS / 60_000, "| grantLease arity =", grantLease.length);
const r = ResolvePermissionParamsSchema.parse({ sessionId: "s", requestId: "r", optionId: "desktop_lease", leaseMinutes: 60 });
console.log("resolve_permission keeps leaseMinutes:", "leaseMinutes" in r);
const e = DesktopLeaseExtendParamsSchema.parse({ sessionId: "s", leaseId: "l", seen: 0, minutes: 30 });
console.log("desktop_lease_extend keeps minutes:", "minutes" in e);
```

```
grant minutes = 10 | LEASE_MAX_MS minutes = 10 | grantLease arity = 3
resolve_permission keeps leaseMinutes: false
desktop_lease_extend keeps minutes: false
```

## Implementation

*— claude-opus-5-5, 2026-12-01*

**APPROVED** (orchestrator decisions below; none weakens a §7 trust rule).

#### Orchestrator decisions

- **OD1 — wire shape: two optional fields + a `protocol.d` note.** `session/resolve_permission` gains `leaseMinutes?: int 1..240`; `session/desktop_lease_extend` gains `minutes?: int 1..240`. Absent = the default 10. A field is "free" (§7), but an older daemon would silently DROP the person's choice (strip schema) and grant 10 — a silent drop (§8). Pre-public a bump costs nothing, so `protocol.d/desktop-control-d4c.md` makes a mixed pair fail at `initialize`. (Rejected: encoding minutes in the option id, `desktop_lease:60` — breaks the "offered option is the one source of truth" check, `permission-router.ts:361`, `hosted-session.ts:2057`.)
- **OD2 — the pod rule is enforced ON THE LAPTOP by a new fail-closed trust bit `hostDesktop`** on `RemoteClientOptions`, set exactly where the existing host-daemon trust bits are (`connect.ts:311`, `WORKER_TRUST` `local-runtime.ts:1872`, `hop-targets.ts:380`, mobile `APP_CLIENT_OPTIONS` `apps/mobile/src/connection.ts:75`) and nowhere else (pod `run`/`attach`, the relay). Without it the client (a) shows the plain D4b «Allow 10 min» button — no field — and (b) never puts `leaseMinutes` on the wire, whatever a surface returned. A daemon-side check would be UX only (§7). (Rejected: reusing `daemonWakes` — a different trust question; coupling them would let a future change to one silently move the other.)
- **OD3 — the cap bounds the time AHEAD, not the lease's lifetime.** A grant is `now + clamp(minutes)`; an extend is `min(expiresAt + clamp(minutes), now + 240 min)`. So no lease is ever more than 4 h from its end, and every extra hour is a fresh person's act — the same "unbounded only by repeated person clicks" D3/D4 already have, now with a ceiling on each step.
- **OD4 — the PC side.** The TUI prompt gets the minutes field. The PC's *extend* is the native helper indicator (`desktop-leases.ts:291`, `onHelperEvent` → `INDICATOR`), not the TUI: it stays +10 (the default). Changing the Swift/Win32 indicator UI is out of scope (debt, below). The phone banner gets the minutes field for extend.
- **OD5 — field UX.** Prefilled `10`; digits and Backspace edit it; valid = integer 1..240 (`parseLeaseMinutes`, one pure function in core shared by TUI and phone); invalid/empty → the lease answer is disabled and the caption says `1–240 min` (text, not colour). Label always spells the number: `Allow 45 min`. «Allow once» stays FIRST and pre-selected (D4b), and the lock-screen / Live Activity approve stays `allow_once` (`permission-map.ts:47-50`) — never a lease, never minutes.
- **OD6 — `leaseMinutes` with any option other than `desktop_lease` is `InvalidParams`** and the ask stays pending (the same rule as a `message` with a non-reject option, `hosted-session.ts:2060-2063`). The repeat key of a settled answer includes it (`hosted-session.ts:2044`, `settled-answers.ts:47`), so a `keyed` re-send with different minutes is `PermissionNotPending`, not a silent success.

### Load-bearing assumption

**The duration the person chose reaches `grantLease` only through the laptop/phone client's answer frame, and the lease lives in the ASKING daemon's memory — so a laptop-side clamp is sufficient to bound what any daemon can be told.** Proof: the only approval that opens a lease is `choice === "lease"` (`packages/tools/src/desktop.ts:535`), set only from the `DESKTOP_LEASE_OPTION` outcome (`packages/daemon/src/permission-map.ts:214-216`), which arrives only via `session/resolve_permission` (`connection.ts:946-949` → `hosted-session.ts:2041`); the client builds that frame in ONE place (`remote-client.ts:5449-5455`) from the router's `send` (`permission-router.ts:356-385`). The lease is opened in-process by `DesktopLeases.open` (`desktop-leases.ts:189-201`), a store that exists only where a desktop link is probed locally — `serve` (`cli/src/serve.ts:677-680`) and the in-process worker (`cli/src/worker.ts:454-458`), never a pod daemon.

### Preconditions

- **Single broker** (§7): every desktop ask goes through the session's ONE broker (`desktop.ts:500-530`, `ask(request, …)`); this change adds no broker and no prompt path, only a field on the existing answer.
- **Person-only extend**: `extendLease` refuses a non-`PersonOrigin` at runtime (`desktop-lease.ts:293-295`); the daemon names the person from the SOCKET's device, never the frame (`connection.ts:626-631`); the indicator origin is the helper's own click (`desktop-leases.ts:291`). No tool reaches `extend` (no tool input carries a duration — `DesktopAction`, `desktop-lease.ts:63-73`, has none, and none is added).
- **Defence in depth on the grant**: a `lease` choice on an ask that grants nothing opens none (`desktop.ts:532-535`); the daemon refuses an option it did not offer (`hosted-session.ts:2057-2059`); the client refuses `unoffered` (`permission-router.ts:361-363`).
- **End reasons are independent of duration**: `leaseStatus` checks `ended`, turn identity, then `expiresAt` (`desktop-lease.ts:149-168`); stop/close/user-input/focus/detach go through `endLease` (`:257-259`) and `DesktopLeases.close` — none reads the duration.
- **Trust-bit pattern** exists and fails closed: `daemonWakes` / `sharedAutoAccept` (`remote-client.ts:624-645`), set only by host-daemon runtimes (sites in OD2).
- **Client request shape**: `toPermissionRequest` sets `desktopLease` iff the update offered `DESKTOP_LEASE_OPTION` (`permission-router.ts:184-188`); the TUI and phone show the lease row iff `req.desktopLease === true` (`tui/src/permission-ui.ts:354-367`, `apps/mobile/src/permission-sheet.ts:348-355`).
- **TUI key logic is pure**: `stepPermissionKey` (`tui/src/permission-reply.ts:124`) already runs a text-field mode for the reply; the minutes field is a second field mode there, not logic in `PermissionPrompt.tsx`.

### Design

1. **core** (`desktop-lease.ts`): rename `LEASE_MAX_MS` → `LEASE_DEFAULT_MS` (10 min); delete `LEASE_EXTEND_MS`; add `LEASE_DEFAULT_MINUTES = 10`, `LEASE_CAP_MINUTES = 240`, `LEASE_CAP_MS`. Add pure `leaseDurationMs(minutes?: number): number` (undefined / non-finite → default; else `Math.trunc`, clamped to [1, 240] min) and `parseLeaseMinutes(text: string): number | null` (`/^\d{1,3}$/`, 1..240, else `null`). `grantLease(decision, action, ctx, minutes?)` → `expiresAt = now + leaseDurationMs(minutes)`. `extendLease(lease, by, ctx, minutes?)` → `expiresAt = min(expiresAt + leaseDurationMs(minutes), ctx.now + LEASE_CAP_MS)`; still `not-live` / `not-a-person` checks first, unchanged order. `PermissionResponse` (`core/src/permission.ts:224`) gains `leaseMinutes?: number` (meaningful only with `choice: "lease"`); `PermissionRequest` (`:127`) gains laptop-internal `desktopLeaseMinutes?: true` — "this surface may offer the minutes field" (never on the wire).
2. **protocol**: `leaseMinutes: z.number().int().min(1).max(240).optional()` on `ResolvePermissionParamsSchema`; `minutes` likewise on `DesktopLeaseExtendParamsSchema`; export `LEASE_CAP_MINUTES` is core's (protocol keeps its literal 240 with a test pinning equality). `protocol.d/desktop-control-d4c.md`. Doc comments at `desktop.ts:8-15, 58-62` updated ("up to the chosen minutes").
3. **daemon**: `resolvePermission(requestId, optionId, message, leaseMinutes)` — OD6 check; carries `leaseMinutes` to the settle so `outcomeToResponse` + the gate get `{ allowed, choice: "lease", leaseMinutes }` (`hosted-session.ts:1781-1782`, same for `:1899`). `desktopExtend(leaseId, by, seen, minutes)` (`hosted-session.ts:4766-4768`, `connection.ts:626-631`). Option NAME stays «Allow 10 min» (`permission-map.ts:55-58`): it is the default a client without the field sends.
4. **tools**: `gate` returns `{ lease: boolean; leaseMinutes?: number }` (`desktop.ts:535`, only when `lease`); `DesktopLeases.open(decision, action, ctx, minutes?)` → `grantLease(…, minutes)` (`desktop-leases.ts:189-197`, call site `desktop.ts:643`); `extend(sessionId, leaseId, by, seen?, minutes?)` (`desktop-leases.ts:154-160`) and the `extend` facade (`desktop.ts:1294-1295`). The helper `arm` already takes the new `expiresAt` (`armOf`, `desktop-leases.ts:317`).
5. **client**: `RemoteClientOptions.hostDesktop?: boolean` (default false, doc comment like `daemonWakes`). `PermissionRouter` takes it (constructed at `remote-client.ts:1121`). `toPermissionRequest` adds `desktopLeaseMinutes: true` only when `desktopLease` AND `hostDesktop`. In the answer path (`permission-router.ts:360`): when `optionId === DESKTOP_LEASE_OPTION` and `hostDesktop`, `send.leaseMinutes = response.leaseMinutes` if it is an integer 1..240 (else omitted = default); without `hostDesktop` it is NEVER set. `remote-client.ts:5450-5455` forwards it. `desktopLeaseExtend(sessionId, leaseId, seen, minutes?)` (`remote-client.ts:1826-1832`, `remote-session.ts:1199-1200`) — sent only with `hostDesktop` (a pod has no device route anyway; this keeps one rule).
6. **cli**: `hostDesktop: true` beside `daemonWakes` at the four OD2 sites (incl. `WORKER_TRUST`) and nowhere else.
7. **tui**: `permission-ui.ts` — the lease choice carries `leaseMinutes` from the field; label `Allow ${n} min`; when `desktopLeaseMinutes` is absent the row is the fixed D4b «Allow 10 min». `permission-reply.ts` — `stepPermissionKey` gets a `minutes` field mode active while the lease row is selected (digits append up to 3, Backspace deletes, Enter answers only if `parseLeaseMinutes` is non-null). Caption (`permissionCaption`, `:244-247`): `${n} min = only this window, only this turn. Stop it from the PC.`; invalid → `Type 1–240 min.` `PermissionPrompt.tsx` only renders the precomputed label/field.
8. **mobile**: `permission-sheet.ts` — the `desktop_lease` row carries a minutes field when `desktopLeaseMinutes`; `responseFor("desktop_lease", …, minutes)` → `{ allowed: true, scope: "once", choice: "lease", leaseMinutes }`; disabled + `1–240 min` text when invalid. `desktop-lease-view.ts:292-293` — `extend(shown, minutes)`; the banner's «+10 min» becomes «Add [10] min» with the same field. `connection.ts` `APP_CLIENT_OPTIONS.hostDesktop: true`. The banner keeps showing remaining time as text (`expiresInMs`).

### Files

1. `packages/core/src/desktop-lease.ts`, `packages/core/src/permission.ts`
2. `packages/protocol/src/permission.ts`, `packages/protocol/src/desktop.ts`, `protocol.d/desktop-control-d4c.md`
3. `packages/tools/src/desktop.ts`, `packages/tools/src/desktop-leases.ts`
4. `packages/daemon/src/connection.ts`, `packages/daemon/src/hosted-session.ts`, `packages/daemon/src/permission-map.ts` (comment only), `packages/daemon/src/settled-answers.ts` (repeat key)
5. `packages/client/src/permission-router.ts`, `packages/client/src/remote-client.ts`, `packages/client/src/remote-session.ts`
6. `packages/cli/src/connect.ts`, `packages/cli/src/local-runtime.ts`, `packages/cli/src/hop-targets.ts`
7. `packages/tui/src/permission-ui.ts`, `packages/tui/src/permission-reply.ts`, `packages/tui/src/components/PermissionPrompt.tsx`, `packages/tui/src/App.tsx` (wire the new step only)
8. `apps/mobile/src/permission-sheet.ts`, `apps/mobile/src/desktop-lease-view.ts`, `apps/mobile/src/connection.ts`, the sheet/banner components that render the field
9. `changelog.d/desktop-control-d4c.changed.md`; this doc. Every existing reference to `LEASE_MAX_MS` / `LEASE_EXTEND_MS` (tests listed under Tests).

### Failure modes

- **Hostile pod offers `desktop_lease` and hopes for 240 min:** the `run`/`attach` client has no `hostDesktop` → no field shown, `leaseMinutes` never sent; the pod gets the plain D4b answer (default). The pod holds no desktop anyway. Converges: ≤ default by construction on the laptop.
- **Forged / out-of-range minutes from a trusted client** (0, 241, 1.5, "60"): schema `InvalidParams`, ask stays pending (never a denial, never a grant); core clamps again (`leaseDurationMs`) as defence in depth.
- **`leaseMinutes` with `allow_once` / `reject_once` / on a hard ask:** `InvalidParams` (OD6) / `unoffered` client-side; `desktop.ts:535` still opens nothing on a non-grant ask.
- **Re-send after a link drop with different minutes:** repeat key mismatch → `PermissionNotPending`; same minutes → idempotent success.
- **Two devices answer at once:** first wins (unchanged synchronous settle, `hosted-session.ts:2030-2040`); the loser's minutes are not applied.
- **Extend replayed / double tap / two phones:** `seen` stale check unchanged (`desktop-leases.ts:156-158`); a replay with other minutes is still one extend.
- **Extend past the cap:** `min(…, now + 240 min)` — succeeds but may add less; the banner shows the real remaining time (no silent lie: `expiresInMs` is truth).
- **Clock backwards:** `now < grantedAt` → not live (`desktop-lease.ts:164`); the cap uses `ctx.now`, so a backwards clock can't push `expiresAt` further than `grantedAt`-relative bounds already allow — tested.
- **Long lease vs. end reasons:** Stop / kill switch / user input / window closed / focus lost / turn end / detach end it at any time (none reads the duration) — tested with a 240-min lease.
- **Version skew:** `protocol.d` bump → `VersionMismatch` at `initialize`; no silent drop of the choice.
- **Empty / invalid field:** lease answer disabled, caption text says why; Enter does nothing (TUI), button disabled (phone).
- **Lock screen / Live Activity:** still `allow_once` (order pinned, unchanged).

### Tests

Red before green for each (§9); mutation-check the two trust tests.

- `packages/core/test/desktop-lease.test.ts`: grant with 1/10/45/240/undefined/NaN/0/241/1.5 → exact `expiresAt`; extend adds the chosen minutes; extend capped at `now + 240 min`; extend still refuses non-person and not-live; a 240-min lease still ends on every `LeaseEndReason` and on turn mismatch; `parseLeaseMinutes` table ("", "0", "1", "240", "241", "007", "1.5", "abc", "9999").
- `packages/protocol/test/desktop-wire-d4.test.ts` (+ permission schema test): `leaseMinutes` / `minutes` kept when 1..240, rejected otherwise; protocol literal 240 === `LEASE_CAP_MINUTES`.
- **Pod rule (load-bearing, §7)** — `packages/client/test/desktop-action-permission.test.ts`: a `RemoteClient` WITHOUT `hostDesktop` against a fake daemon that offers `desktop_lease`; the surface answers `{choice:"lease", leaseMinutes: 240}` → the `session/resolve_permission` frame on the wire has NO `leaseMinutes`, and the `PermissionRequest` handed to the broker has no `desktopLeaseMinutes`. Same client WITH `hostDesktop` → frame carries 240. Mutation: drop the `hostDesktop` guard → test red. Plus a cli test pinning that pod `run`/`attach` runtimes never pass `hostDesktop` (alongside the existing trust-bit pins of `WORKER_TRUST`).
- `packages/daemon/test/desktop-lease-choice-rpc.test.ts`: `leaseMinutes: 60` with `desktop_lease` → lease `expiresAt = now + 60 min`; with `allow_once` → `InvalidParams`, still pending; repeat with different minutes → `PermissionNotPending`.
- `packages/daemon/test/desktop-lease-rpc.test.ts`: extend `minutes: 30` from a device → +30; capped; `seen` stale unchanged.
- `packages/tools/test/desktop-actions.test.ts`: a grant ask answered with `leaseMinutes: 120` arms the helper with that expiry; a hard ask answered `lease`+minutes opens nothing.
- **Single broker** (§7): `packages/cli/test/desktop-actions-e2e.test.ts` — the existing separate daemon-side broker spy still sees zero auto-approvals with the minutes path.
- `packages/tui/test/desktop-action-choices.test.ts` + `permission-reply` tests: label `Allow 45 min` after typing; invalid disables Enter; without `desktopLeaseMinutes` the row is the fixed «Allow 10 min»; frame test (ink-testing-library) of the field row and caption text; row count stays exact (`app-layout.test.ts`).
- `apps/mobile/test/permission-sheet-desktop.test.ts`, `desktop-lease-view.test.ts`: `responseFor` with minutes; disabled when invalid; banner extend forwards minutes.

### Debt (deliberate)

- The native helper indicator's extend stays +10 (OD4): giving it a minutes field means Swift + Win32 UI work; a follow-up item if the owner wants it.

## Execution

*— claude-opus-5-5, 2026-12-01 (resumed after a DeepSeek run stopped by the watchdog; its partial edits were reviewed and kept where correct)*

**Load-bearing check.** Re-verified: the only lease-opening path is `choice === "lease"` → `gate` (`tools/src/desktop.ts` `gate`) ← `outcomeToResponse(DESKTOP_LEASE_OPTION)` ← `HostedSession.resolvePermission` ← the ONE client frame in `remote-client.ts` built from `PermissionRouter.answer`. The laptop clamp (`hostDesktop`) therefore bounds every daemon. Holds.

**As built, in plan order.**
1. core — `LEASE_DEFAULT_MINUTES/_MS`, `LEASE_CAP_MINUTES/_MS`, `leaseDurationMs`, `parseLeaseMinutes`; `grantLease(…, minutes?)`, `extendLease(…, minutes?)` capped at `now + 240 min`; `PermissionResponse.leaseMinutes`, `PermissionRequest.desktopLeaseMinutes`. `LEASE_MAX_MS`/`LEASE_EXTEND_MS` removed (no references left).
2. protocol — `leaseMinutes` / `minutes` (int 1..240, optional); `protocol.d/desktop-control-d4c.md`; `protocol.json` regenerated (`json-schema.test.ts` green).
3. tools / daemon — minutes threaded `resolvePermission → settle → outcomeToResponse → gate → armFor → DesktopLeases.open → grantLease`, and `desktopExtend → DesktopPort.extend → DesktopLeases.extend → extendLease`. OD6 `InvalidParams` check; `SettledAnswers` repeat key includes `leaseMinutes`.
4. client / cli — `RemoteClientOptions.hostDesktop` → `PermissionRouter({hostDesktop})`: `desktopLeaseMinutes` only with the bit; `leaseMinutes` put on the wire only with the bit, the lease option, and an integer 1..240; `desktopLeaseExtend` forwards `minutes` only with the bit. Set at `connect.ts`, `WORKER_TRUST`, `hop-targets.ts` daemon target, mobile `APP_CLIENT_OPTIONS`; nowhere else (pinned by `worker-daemon-wakes.test.ts`).
5. tui — `ReplyMode` gains `minutes`; `stepPermissionKey` opens it on a digit typed on the lease row (only when the row has `minutesField`); Enter answers only for `parseLeaseMinutes` ≠ null and armed. Label `Allow ${n} min`, caption `${n} min = …` / `Type 1–240 min.`.
6. mobile — sheet state `leaseMinutes?` (present only with `desktopLeaseMinutes`, prefilled "10"), `setLeaseMinutes`, `sheetResponse` (invalid → `null` → tap ignored); `askCard` `leaseField`, `disabled`, caption; `AskCard.tsx` renders the field (`perm-lease-minutes`); banner `setExtendMinutes`, `extendMinutes`/`extendLabel` («Add n min»), `extend` sends the typed minutes and nothing when invalid; `DesktopLeaseBanner.tsx` field (`desktop-banner-minutes`). The e2e test IDs are unchanged.

**Drift from Implementation (and why).**
- OD5 "prefilled 10, digits and Backspace edit it" (TUI): the row shows `Allow 10 min` and a digit REPLACES the prefill (opens the field with that digit); Backspace on the last digit closes the field (back to the default), so the label never names a number Enter would not send. Invalid text is spelled as typed (`Allow 0 min`) with the `Type 1–240 min.` caption and Enter inert, never relabelled as the default.
- The pod-rule client test lives in `packages/client/test/remote-client-answer.test.ts` (not a new `desktop-action-permission.test.ts`); the protocol↔core cap equality is pinned in `packages/core/test/desktop-lease.test.ts` (protocol does not depend on core).
- `App.tsx` needed no change: the key layer already passes the mode through `stepPermissionKey`.
- The TUI controller test used fixed sleeps and a default (`allowAll`) broker, so it never saw the ask; fixed with `holdUntilSet` and a throwing `until` (AGENTS §9).

**Mutation checks (each reverted, then green again).**
| Mutation | Red test |
|---|---|
| router: drop `this.hostDesktop &&` on `leaseMinutes` | `without hostDesktop the frame carries NO duration…` |
| router: `desktopLeaseMinutes` always set | same test |
| core: extend without the `now + 240 min` cap | `caps the result at now + 240 min`, `repeated extends cannot add up past…` |
| daemon: OD6 check disabled | `leaseMinutes with allow_once is InvalidParams…` |
| daemon: repeat key ignores `leaseMinutes` | same test (`permission request not pending` assertion) |
| tools: `leases.open` without minutes | `the answer's minutes arm the helper with exactly that expiry` |

**Tests run (narrow).** core desktop-lease, protocol desktop-wire-d4 + json-schema, tools desktop-actions + desktop, daemon desktop-lease-choice-rpc + desktop-lease-rpc, client remote-client-answer, cli worker-daemon-wakes + desktop-actions-e2e (single broker), tui desktop-action-choices + app-layout: **223 pass, 0 fail**. Biome on every changed file: clean.

**Not verified here.** `apps/mobile` is not installed in this worktree (`@tentacle/client` does not resolve), so the mobile tests (`permission-sheet-desktop.test.ts`, `desktop-lease-view.test.ts`, new cases written), `tsc -p apps/mobile` and `scripts/e2e-gate.sh … --only 51-desktop-control` (fails at module resolution) could not run. The orchestrator's gate, run with mobile installed, has to verify them.

### Fix round 1

*— deepseek, 2026-12-01 (executor of fix round 1; model id from the launching process: `tentacle --model deepseek`)*

**F1 (MEDIUM, repeat-key test) — FIXED, and the finding's premise was false.**
The property was already pinned, but *inside* the OD6 test: the tail of
`packages/daemon/test/desktop-lease-choice-rpc.test.ts` › "`leaseMinutes` with
`allow_once` is InvalidParams…" re-sent the same answer (success) and then the
same option with other minutes, expecting `/permission request not pending/`.
So the reviewer's mutation did **not** survive — re-run verbatim on the reviewed
tree (only `settled.leaseMinutes === answer.leaseMinutes` removed from
`isRepeat`, `settled-answers.ts:58`):

```
(fail) the lease duration on the answer (d4c) > `leaseMinutes` with `allow_once`
       is InvalidParams, and the ask stays pending
  error: expect(received).rejects.toThrow(expected)
  Expected promise that rejects
  Received promise that resolved: Promise { <resolved> }
 6 pass / 1 fail
```

What was genuinely missing is legibility: no test was *named* for the repeat key,
which is why a grep for it found nothing and why its failure mode would surface
under a test about the OD6 invalid-params rule. Extracted into its own test —
"a keyed re-send with OTHER minutes is PermissionNotPending, never a silent
success" (same describe) — asserting both halves and the sharper property: same
minutes twice = success, other minutes = `DomainErrorCode.PermissionNotPending`,
and `r.answers` still exactly the one answer at 10 min (nothing reached the
tool). No production code changed; `git diff --stat` = that test file only.

**Mutation checks (each applied, shown red, reverted).**

| Mutation | Result |
|---|---|
| `isRepeat`: drop `settled.leaseMinutes === answer.leaseMinutes` | `(fail) a keyed re-send with OTHER minutes is PermissionNotPending…` — "Expected promise that rejects / Received promise that resolved"; 7 pass / 1 fail |
| `remember`: stop storing `leaseMinutes` | same test red (the *same*-minutes re-send now refuses too); 7 pass / 1 fail |
| reverted | 8 pass / 0 fail, 19 expect() calls; `bunx biome check` on both files clean |

**Mobile e2e — NOT RUN, blocked by a concurrent gate (evidence, not a guess).**
`--only 51-desktop-control` could not be started: the Mac already had an official
post-merge gate in flight on **both** simulators including mine —
`bun apps/mobile/e2e/run.ts --udid 0B43D716-…,0FA4B51F-…` (main-ro worktree,
runId 1796096712740), with `51-desktop-control` in its own shard's flow list. AGENTS §7 /
the owner's one-build-at-a-time rule forbids a second run, so I waited ~25 min
for it and stopped (it was still on flow `34-hub-new`). Two runs on one simulator
is also the most likely cause of the reviewer's two `DeviceUnreachableException`
failures: that pair (1796096809502 / 1796097210895) started *after* 1796096712740
on the same UDID. So the code is neither blamed nor cleared by them; it needs one
quiet-Mac run, which the orchestrator (or fix round 2) can do.
What I could verify without the simulator — the JS the flow drives — is green:
`bun test apps/mobile/test/permission-sheet-desktop.test.ts apps/mobile/test/desktop-lease-view.test.ts`
→ **38 pass, 0 fail**.

**Tests run (narrow).** `packages/daemon/test/desktop-lease-choice-rpc.test.ts`
(8 pass); with its siblings `desktop-lease-rpc.test.ts` + `permission-events.test.ts`
→ **40 pass, 0 fail**; the two mobile desktop test files → **38 pass, 0 fail**.
Full gate not run here (the orchestrator's script does it).

### Fix round 2 — the orchestrator's gate failures

Two failures, both real, neither in the feature's production code.

**1. `drift: committed tools/mockup-kit/generated/* === regenerated from source`.**
The kit was never regenerated after this branch's two mobile edits
(`apps/mobile/src/ui/AskCard.tsx`, `apps/mobile/src/screens/PermissionSheet.tsx`),
so the committed tokens/`kit-data` described the old AskCard. Red:
`committed «--m-ask-slim-row-gap: 10px;» ≠ source «--m-ask-card-minutes-row-gap: 8px;»`.
Fix = `bun run mockup-kit` (its own instruction): `tokens.css` +5
`--m-ask-card-minutes-*` lines, `kit-data.json` + the two styles and the two
`sha`s. Green: `bun test scripts/test/mockup-kit.test.ts` → 42 pass, 0 fail.

**2. `sshDialer: …` (4 fails + 3 "Unhandled error between tests") in
`packages/docker/test/ssh-dialer.test.ts` — a leaked-child hang, not a feature
regression** (`packages/docker` is byte-identical to `main`). Every argv/env test
calls `await dial()` and nothing else: the fake `ssh` child stays alive with its
stdio piped in the test process, and Bun 1.4.3's `spawn` then stalls — measured
in `.tentacle/tmp/desktop-control-d4c/probe4.test.ts`: 0 leaks → the next child
runs in 1.2 s, 3 detached leaks → 2.4 s, 5 → it never runs at all (its marker
file stays empty, `exitCode` null). That is exactly the observed shape: the
"failing ssh" test's child was SIGTERMed by bun's dangling-process cleanup
before writing its stderr (exit 143, empty stderr), and the bridge children died
at `Bun.connect`. Fix, test-only: `withFakeSsh` records the duplexes it hands
out, `afterEach` `close()`s them (idempotent; fires the end cleanly, so nothing
surfaces in the next test). Red before: 4 fail / 20 pass / 3 unhandled + "killed
6 dangling processes"; green after: **24 pass, 0 fail, 0 dangling**. No
production file changed, so nothing to re-verify beyond the file itself;
`bunx biome check` on the changed files is clean.

### Fix round 2 — review 2: the `ssh-dialer` flake

Round-2's MEDIUM: `packages/docker/test/ssh-dialer.test.ts` was still unstable
after `8ff178e2`; the review measured fail / pass / fail on three serial runs.
Test-only work again — no production file changed (`packages/docker/src` is
byte-identical to `main`).

**Red before (the `8ff178e2` tree).** Six serial runs of
`bun test packages/docker/test/ssh-dialer.test.ts`: **3 red, 3 green** —
run 1: 21 pass / 3 fail, run 3: 22/2, run 5: 23/1. Two shapes, one cause:
(a) event-driven tests timing out at Bun's 5 s default (e.g. "exit 0 BEFORE any
response …" at 5000.76 ms, `duplex.setOnEnd` never called); (b) the fake `ssh`
child dying before it relayed anything —
`ssh to remote.example failed … last stderr: 45 | return applyHandlers(handlers, emitter, args), !0; 46 | } 47 | let er;`,
i.e. a crash inside Bun's own event code, `received === 0`.

**Root cause (one sentence).** `8ff178e2`'s `afterEach` `close()`d the duplex —
which SIGTERMs the child and fires the end — but never waited for the process to
exit, so three live piped children per test accumulated in the test process,
Bun's next `spawn` stalled (round 1 measured: 3 leaked → 2.4 s, 5 → never), and
because every assertion here is event-driven against Bun's 5 s default, a stall
was reported as a behaviour failure.

**Fixes (`packages/docker/test/ssh-dialer.test.ts`, test-only).**
1. `withFakeSsh`'s spawner records each `Subprocess` in `children`; `afterEach`
   is `async`, SIGKILLs them and `await`s `exited` — the count at each test's
   start is now zero.
2. `setDefaultTimeout(30_000)`, with the comment and the precedent of
   `scripts/test/release.test.ts:18`: real children + event-driven assertions
   means the 5 s default is not a behaviour budget (a real hang still fails,
   just later).

**Green after.** 8/8 serial runs green (24 pass, 0 fail each, ~34 s); the whole
`packages/docker/test/` — 15 files in parallel, the gate's shape for this
package — **3/3 green, 206 pass / 0 fail** (and 3/3 again with the drift below
reverted).

**Mutation check (honest).** Reap disabled, timeout kept → 4/4 green. Timeout
removed, reap kept → 6/6 green. Both absent (the `8ff178e2` tree) → 3/6 red. So
these are two complementary mitigations of ONE mechanism, not two independent
bugs: each alone sufficed in every run, so neither is individually *proven
necessary*; I kept both because the reap removes the actual leak and the budget
stops a stalled scheduler from being read as a behaviour change. Recording the
weakness rather than claiming two fixes.

**Drift — tried and dropped.** One fresh fake engine per test (a `Bun.listen`
unix server dies if it lives the whole file): observed ONCE in
`.tentacle/tmp/desktop-control-d4c/bridge-probe3.ts` — 8 bridges per round,
rounds 8-11 (≈64 connections) all `saw101=false` with a clean exit 0; a second
run of the same probe was clean 96/96, and a third probe (300 sequential
`/_ping`s to one engine) never failed. Whole-`packages/docker/test` runs were 3/3
green both with and without the per-test engine, at 24 more spawns, so I
reverted it. The long-lived-listener death stays an unproven hypothesis — debt,
not a fix.

**Mobile e2e flow 51 — still blocked by the simulator, not by the code.**
GATE FAIL ×2 this round: `DeviceUnreachableException: Device became unreachable
during viewHierarchy`, at the flow's first `viewHierarchy`, 22 s, runs
1796102946442 and 1796103014348 (the second after shutting down a second booted
simulator — two devices were Booted, the only environmental lever available).
There is **no app crash report** (`~/Library/Logs/DiagnosticReports`' newest
entry is an unrelated Chrome crash), so this is the Maestro iOS driver losing
the device, not an app crash — the same signature as round 1's two runs (4
identical failures now). Stopped there per AGENTS §0. **Unverified:** that the
flow passes on a healthy driver; it needs the owner's machine or a fresh Maestro
driver.

**Gate.** Not run here (the orchestrator's script runs it after this round).
`bunx biome check packages/docker/test/ssh-dialer.test.ts`: clean.
`git status`: only that file, plus this doc.

*— deepseek, 2026-12-01*

## Review

**Verdict: REQUEST-CHANGES** (one MEDIUM test gap; the code itself holds).

**Findings.**
1. **MEDIUM — the planned repeat-key test is missing; its mutation survives.** Implementation › Tests / OD6 require "repeat with different minutes → `PermissionNotPending`" in `packages/daemon/test/desktop-lease-choice-rpc.test.ts`; there is no such test anywhere (grep). Mutation: drop `settled.leaseMinutes === answer.leaseMinutes` from `packages/daemon/src/settled-answers.ts:58` → the 56 daemon/core desktop-lease tests stay green. Failure scenario this leaves unpinned: a `keyed` re-send after a link drop with other minutes would be a silent success (the person thinks 240 was taken, 10 was granted). Fix: add the test (same minutes → `{}`; different minutes → `PermissionNotPending`), show it red under the mutation.

**Gate (narrow).** 12 touched files incl. mobile + json-schema: **231 pass, 0 fail**. `bun run lint`: clean. `bun run typecheck` (incl. `tsc -p apps/mobile`): clean. Full `bun run test` not run by this reviewer.

**Mobile e2e** `--only 51-desktop-control`: **GATE FAIL ×2, both `maestro.DeviceUnreachableException … viewHierarchy`** (runs 1796096809502, 1796097210895; 28 s / 16 s, before the lease steps). Looks like simulator trouble, but an app crash would show up the same way, so this run neither passes nor fails the code. Stopped after two tries (AGENTS §0). Needs a re-run on a working simulator before merge.

**Mutations (all reverted, `git status` clean):** drop `this.hostDesktop &&` in `permission-router.ts` → pod-rule test RED ✓; drop the cap in `extendLease` → 2 core tests RED ✓; disable OD6 check in `hosted-session.ts` → RED ✓; settled-answers key → **survives** (finding 1).

**Attacks tried.** (a) Pod path: `hostDesktop` set only at `connect.ts`, `hop-targets.ts:383`, `WORKER_TRUST` and mobile `APP_CLIENT_OPTIONS`. A cli test pins that no other `cli/src` site sets it. With the bit off the router never sends minutes and the extend never sends `minutes` → holds. (b) Single broker: no new broker or prompt path; minutes ride the existing `PermissionResponse` → holds. (c) Forged minutes: schema int 1..240, the router re-checks it, core `leaseDurationMs` clamps it again, and `desktop.ts` opens a lease only on `grants && choice==="lease"` → holds. (d) TUI stale field across requests: `setMode(MENU)` on every new request and on answer → holds. (e) Lock screen still sends `allow_once` → unchanged.

**Premises spot-checked TRUE:** `desktop.ts` gate/lease choice, `permission-map.ts` lease option, `settled-answers.ts` key, `desktop-leases.ts` extend/open. Execution's "mobile not verifiable" is stale: the mobile tests ran green here.

**Executor behaviour:** followed the plan closely, with good trust-bit pinning. It skipped one planned test, and its Execution section doesn't say so.

*— claude-opus-5-5, 2026-12-01 (same model family as the planner; executor was deepseek)*

### Round 2

**Verdict: REQUEST-CHANGES** (round-1 finding fixed; the gate fix in `8ff178e2` doesn't hold yet).

- **Round-1 finding 1 — FIXED, checked by mutation.** The new test "a keyed re-send with OTHER minutes is PermissionNotPending" (`packages/daemon/test/desktop-lease-choice-rpc.test.ts`, commit `7e14ade1`): with `settled.leaseMinutes === answer.leaseMinutes` removed from `settled-answers.ts`, it goes RED (7 pass / 1 fail). Mutation reverted; `git status` clean.
- **MEDIUM — the `ssh-dialer` fix in `8ff178e2` doesn't make the file stable.** `bun test packages/docker/test/ssh-dialer.test.ts`, three runs: **fail / pass / fail**. The test that fails is "sshDialer: half-close … after end() the engine's echo and its EOF-triggered close still arrive, with no close()" (~5.4 s, a timeout). The `afterEach` that closes leaked duplexes doesn't help this test, which never gets its own EOF close. The parallel gate will hit it about as often. It's not from the d4c code, and I didn't check whether `main` fails the same way. Next step: make that test deterministic, or show it fails the same on `main` and put it on record as an existing flaky test instead of claiming a fix.
- `bun run lint`: clean. `bun run typecheck` (all four projects): clean. Daemon choice-rpc file: 8/8 pass.
- Mobile e2e flow 51: not re-run this round. The round-1 `DeviceUnreachable` runs still need a re-run on a working simulator.

*— claude-opus-5-5, 2026-12-01*

### Round 3

**Verdict: APPROVE** (code). Mobile e2e flow 51 is still unconfirmed (see below).

- **Round-2 finding (ssh-dialer flaky) — FIXED as far as can be seen here.** Commit `b312796a` raises the file's timeout to 30 s (`setDefaultTimeout`, the same choice as `scripts/test/release.test.ts`) and reaps every fake `ssh` child after each test (SIGKILL, then await its exit). `bun test packages/docker/test/ssh-dialer.test.ts`: **3/3 green** (24 pass each, 24–28 s; round 2 was fail/pass/fail). Mutation (reaping off, timeout kept): 1 run, still green. So the reaping can't be shown to matter in one run, and the stability may come mostly from the timeout. That's acceptable: the assertions still wait on events, so a real hang still fails, just at 30 s. Reverted; `git status` clean.
- Test-only diff: no product code, no §7 surface touched.
- `bun run lint`: clean. `bun run typecheck` (all four projects): clean.
- **Still open, before merge:** e2e `--only 51-desktop-control` failed twice in round 1 because the simulator stopped responding (`DeviceUnreachable`), before the lease steps. It needs one run on a working simulator with a GATE PASS.

*— claude-opus-5-5, 2026-12-01*
