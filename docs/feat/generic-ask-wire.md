# feat/generic-ask-wire — The generic ask on the wire (slice S1 of generic-ask)

> **Status:** implementation (APPROVED — owner delegated the details 2026-12-17)
> **Branch:** `feat/generic-ask-wire`
> **Type:** feat · **Size:** L · **Blast:** load-bearing (protocol schema, the daemon's ask table, the client router: every client's answer path) · **Suited:** a strong model executes; fresh-context Review is mandatory
> **Changelog:** none. S1 changes no word or button any person sees (the TUI and the phone keep their own tables until S3/S4, which carry the fragment). The wire break is the `protocol.d/` note.
> **Parent:** `docs/feat/generic-ask.md` — the shared design (D1–D9), the owner's answers (Q1–Q5), the slices and the failure modes. This doc does NOT re-decide anything there; it plans S1 = D1–D4 against the code.

## Context

*— claude-opus-5-5, 2026-12-17*

The owner promoted `eval/generic-ask` on 2026-12-17 (all of Q1–Q5 answered). S1
is the first slice: the daemon sends each option's MEANING as typed fields
(`role`, `lasting`, `quick`, `danger`, `field`, `requires`) and maps the chosen
id back to a decision itself, so later slices can draw and pick by fields
instead of by tool name, option order or label.

Evidence that the meaning lives in three places today (verified 2026-12-17):
- The wire option is `{optionId, name, kind}` with `kind` one of four
  `*_once`/`*_always` values (`packages/protocol/src/permission.ts:36-49`).
  `share_link`, `share_public`, `desktop_lease` and `app_sync` all carry
  `kind: "allow_once"` (`packages/daemon/src/permission-map.ts:39-44,64,71,83`),
  so `kind` cannot tell them apart.
- The daemon maps the id back by a fixed switch (`permission-map.ts:231-265`).
- The client rebuilds the ask's kind from the TOOL NAME
  (`packages/client/src/permission-router.ts:171-245`) and rewrites the answer's
  id per tool (`:414-431`); a reply rides a `reject_*` option
  (`packages/daemon/src/hosted-session.ts:2102-2108`).
- Five daemon readers pick options by `kind` (`hosted-session.ts:2106`,
  `live-activity-notifier.ts:697`, `external/asks.ts:108-116`,
  `a2a/mapping.ts:166`, `mcp/tools.ts:966`), one more copies it into the push
  payload (`push-notifier.ts:317-321`).

**Repro (the capability is missing), 2026-12-17:** a declared option set (D2)
has nowhere to go — `PermissionRequest` has no `options` member (only the
requester's `PermissionRequestOptions` argument, `packages/core/src/permission.ts:425,457`),
`permissionOptions` is a fixed table keyed on `req.kind` (`permission-map.ts:31-101`),
and an answer with any id outside that table is `InvalidParams`
(`hosted-session.ts:2446-2448`). The journey test below is the executable
repro: on `main` it fails at step 4 («option not offered»). The executor runs
it on `main` before any edit and pastes the output in Execution.

## Implementation

*— claude-opus-5-5, 2026-12-17*

### Load-bearing assumption

**Every client decision about an option reaches the daemon through ONE
function, `PermissionRouter.decide`, which turns a core `PermissionResponse`
into an `optionId`** (`permission-router.ts:391-479`; used by both `answered`
and `answerById`, `:357-365`). The TUI (`packages/tui/src/permission-ui.ts:460`,
`permission-reply.ts:283`) and the phone (`apps/mobile/src/permission-sheet.ts`)
answer with a `PermissionResponse`, never with a wire id — verified: no file in
`apps/mobile/src` or `packages/tui/src` imports `SHARE_*`, `APP_SYNC_OPTION` or
`DESKTOP_LEASE_OPTION` (grep, 2026-12-17). So the wire option shape can change
in S1 with the UIs untouched: only `decide` (and `toPermissionRequest`, which
derives the old core flags) must learn the new shape.

Second, the daemon side: every answer is checked and turned into a decision in
`HostedSession.resolvePermission` (`hosted-session.ts:2426-2465`) and the
`settle` callbacks (`:2063`, `:2191`, both `outcomeToResponse`). That is where
the id table goes.

### Preconditions

- **P1 — payloads are strip schemas.** `PermissionRequestUpdateSchema` is a
  plain `z.object` (`protocol/src/permission.ts:82`); an unknown field is
  dropped. So a future option field is silently LOST on an older client — the
  reason D4's `requires` exists.
- **P2 — `permission_request` is blocking with a fallback** (AGENTS §7
  protocol; `UPDATE_CLASS` in `protocol/src/updates.ts`). S1 keeps the class.
- **P3 — the sidecar holds no options.** A persisted pending ask is
  `{toolCallId, tool, resumable, requestedAt, groupStart?}`
  (`daemon/src/daemon-state-file.ts:343-352`); a reload re-runs the call, which
  raises the ask again. **No on-disk format changes.**
- **P4 — single broker.** The answer flows broker → router → `session/resolve_permission`
  (`client/src/remote-client.ts:6102` sends it). S1 adds no path around it.
- **P5 — the push and Live Activity payloads are separate schemas** with their
  own `kind` (`protocol/src/push.ts:205-210`, `live-activity.ts:159-163`), read
  by native code (`apps/mobile/targets/live-activity/LACore/LACore.swift`,
  `targets/notification-service/PushCore/PushRender.swift`). Changing them is
  S2 (D6) and needs a native rebuild; S1 does not touch them.
- **P6 — the daemon's auto-answer sends the literal id `allow_once`**
  (`hosted-session.ts:2330,2394,2405`). S1 keeps that id, so auto-accept
  behaves exactly as today; D5 (pick `quick`) is S2.
- **P7 — the ACP editor bridge is not affected:** its `PermissionOption` comes
  from `@agentclientprotocol/sdk` (`cli/src/acp-map.ts:13-31,990-994`).
- **P8 — a version bump fails a mixed pair cleanly** at `initialize`
  (`protocol/src/version.ts:185`, bumped only at merge from `protocol.d/`,
  `scripts/protocol-bump.ts:28`).

### Design

All of it is the parent's D1–D4; below is only how it lands on this code.

**1. Wire (D1), `protocol/src/permission.ts`.**
- `PermissionOptionSchema` becomes the parent's `AskOptionSchema` (keep the
  export name `PermissionOptionSchema` as an alias so call sites only change
  where they read `kind`): `optionId`, `name`, `role: z.string()` (required,
  NOT an enum), optional `lasting`, `quick`, `primary`,
  `danger {risk, confirm?}`, `field {kind, min, max, default, unit}`,
  `requires: string[]`. `kind` is removed. No `.max()` anywhere (blocking update).
- `PermissionRequestUpdateSchema` gains optional `kind: string`, `human: boolean`,
  `format: string`; `reply` gains optional `placeholder`, `send` (strings).
- `ResolvePermissionParamsSchema`: `leaseMinutes` → `value: z.number().optional()`
  (bounds move to the option's `field`, checked by the daemon).
- `PermissionOptionKindSchema` STAYS, used only by the push and Live Activity
  payloads (P5) until S2.
- The module comment states the D4 rule: a new option field that changes what
  an answer DOES must be named in `requires`.
- Constants `SHARE_LINK_OPTION`, `SHARE_PUBLIC_OPTION` (`preview.ts:21-22`),
  `APP_SYNC_OPTION` (`session.ts:1689`), `DESKTOP_LEASE_OPTION` (`desktop.ts:16`)
  leave `@tentacle/protocol` and move to core (see OD2).

**2. Core (D2), `core/src/permission.ts` (+ a new `core/src/ask-choices.ts`).**
- `AskChoice = {id, label, role: "allow"|"deny"|"reply", lasting?, quick?,
  primary?, danger?, field?, response: PermissionResponse}`.
- `PermissionRequest` gains `options?: readonly AskChoice[]`;
  `PermissionResponse` gains `optionId?: string` (process-internal: the id a
  surface chose; the router sends it as is).
- `standardOptions(req, replyable)` reproduces today's six sets EXACTLY (ids,
  English labels, order — Q2: one wording, the daemon's) from the existing
  request flags (`permission-map.ts:31-101`), adds the reply-role option `reply`
  («No, let's talk about it», `response {allowed:false}`) when the daemon takes
  a reply, and marks the flags:
  `quick` on `allow_once`, `share_link` (owner Q5: quick for a normal
  container) and `reject_once`; `lasting` on `allow_always` and `app_sync`;
  `field {kind:"minutes", min:1, max:240, default:10, unit:"min"}` on
  `desktop_lease`. Responses are today's switch (`permission-map.ts:240-264`).
- `askOptions(req) = req.options ?? standardOptions(req)`.
- `validateAskChoices(choices): string | null` — the D2 raise-time rules:
  unique non-empty ids; at least one `deny`; `danger` ⇒ not lasting, not quick,
  not primary; at most one `quick` per role; `quick` ⇒ allow/deny, no field;
  `field` only on an allow; `lasting` ⇔ `response.scope === "session"` or
  `response.choice === "sync"`; a reply-role option's response is a refusal.

**3. Daemon (D2), `daemon/src/permission-map.ts`, `hosted-session.ts`.**
- `toPermissionRequestUpdate` emits `askOptions(req)` as wire options (no
  `response`), `kind: req.kind` when set, `human: true` when
  `!autoApproves(req)` (`core/src/permission.ts:546`). An invalid set
  (`validateAskChoices` ≠ null) is NOT raised: the gate gets
  `{allowed:false, reason:"invalid ask options: …"}` (OD5).
- The held ask (`hosted-session.ts:2091-2120`) keeps `choices: Map<id, AskChoice>`
  instead of the `offered`/`replyable` sets; `offered` = its keys (P6 keeps
  `has("allow_once")` working); `replyable` = role `reply`.
- `outcomeToResponse` becomes `responseFor(ask, outcome, value)`: a lookup in
  that map; `cancelled` → `{allowed:false}`; a `field` option merges `value` as
  `leaseMinutes` (OD4). Questions keep `QUESTION_OPTIONS` (S6 folds them).
- `resolvePermission(requestId, optionId, message?, value?)`: unknown id,
  `message` on a non-reply option, `value` on a non-field option, or `value`
  not an integer in `[field.min, field.max]` → `InvalidParams`, ask stays
  pending (as `:2446-2462` today). `SettledAnswers` (`settled-answers.ts`) and
  `connection.ts:1391-1398` rename `leaseMinutes` → `value`.
- `legacyOptionKind(option)` — ONE helper, for the P5 payloads and the external
  callers only, until S2: role `deny` → `reject_once`; `allow` + lasting →
  `allow_always`; `allow` + danger → none; other `allow` → `allow_once`; `reply`
  or unknown → none. Used at `push-notifier.ts:319`,
  `live-activity-notifier.ts:697`, `external/asks.ts:108-116`,
  `a2a/mapping.ts:166`, `mcp/tools.ts:966`. Same output as today for every
  existing set; a danger option is never on a lock screen or offered to a
  caller.

**4. Client (D3/D4 groundwork), `client/src/permission-router.ts`, `permission-map.ts`.**
- `drawable(option)`: role ∈ {allow, deny, reply} and every `requires` entry in
  `KNOWN_REQUIRES` (empty in S1). The router never sends a non-drawable id.
- `decide`: `response.optionId` set → that id, if drawable and offered;
  otherwise the TEMPORARY derivation (deleted in S5), over drawable options
  only, never a `danger` one: refusal + message → the reply-role option;
  refusal → the quick deny; `scope:"session"` → the lasting allow with
  `response.choice` absent; `choice` `public`/`sync`/`lease` → the tool-private
  ids from core; else → the quick allow. No target → `unoffered` (nothing sent,
  the ask stays held — the existing convergence, D4 «nothing drawable»).
  The per-tool rewriting `:414-431` goes. `value` = today's `leaseMinutes`
  gate (`hostDesktop` + 1..240, `:438-447`), sent only to a `field` option.
- `toPermissionRequest` keeps deriving `appSync`/`desktopLease`/`desktopSession`
  (`:202-236`) from the ids now exported by core; `reply` unchanged.
- `client/src/permission-map.ts:78-86` `responseToOutcome` is folded into
  `decide` (it is the derivation).

#### Orchestrator decisions

The owner delegated the details; each pick is the recommended one and none
weakens an AGENTS §7 trust rule (each keeps today's behaviour or is stricter).

- **OD1 — the push / Live Activity / A2A / MCP payloads keep their legacy
  `kind` in S1** via `legacyOptionKind` (recommended), vs changing those
  schemas now (needs a native rebuild and is S2's D6). Stricter than today in
  one way only: a danger option is dropped.
- **OD2 — standard ids stay the same strings** (`allow_once`, `allow_always`,
  `reject_once`, `share_link`, `share_public`, `app_sync`, `desktop_lease`;
  new: `reply`), exported from core, not protocol. Ids are opaque to clients
  (D1); keeping them keeps P6 and the old UIs working until S2–S5.
- **OD3 — S1 moves today's table into core `standardOptions` keyed on the
  existing flags; no tool declares `options` in S1** (recommended: the slice is
  the wire + one table). `req.options` is honoured; D9 is its first real user.
- **OD4 — core keeps `PermissionResponse.leaseMinutes` in-process until S5**;
  the wire says `value`. Renaming it now would touch the TUI, the phone and the
  desktop tool for no wire gain.
- **OD5 — an invalid declared set is refused loudly** (the call is denied
  with a `reason` the model sees), never raised and never silently trimmed.
- **OD6 — `human` is emitted in S1, read by client auto-accept in S2 (D5).**
  Today's client rule (`permission-router.ts:186-216` → `autoApproves`) stays
  in force meanwhile: no trust rule is relaxed.
- **OD7 — `format`, `reply.placeholder`, `reply.send` are schema-only in S1**;
  the daemon fills them when a client reads them (S3/S4).
- **OD8 — the desktop lease option is `field`, not `lasting`** (it is one
  bounded grant chosen now; `field` already excludes it from `quick`, D6).

### Files

Dependency order:
1. `packages/protocol/src/permission.ts` — D1 shape, module-comment rule.
   `preview.ts`, `session.ts`, `desktop.ts` — drop the four id constants.
   `packages/protocol/schema/protocol.json` — `bun run schema:export`.
2. `protocol.d/generic-ask-wire.md` — the note: option `kind` removed, `role`
   required, `session/resolve_permission` `leaseMinutes` → `value`, the reply
   rides the `reply`-role option (no longer `reject_once`).
3. `packages/core/src/ask-choices.ts` (new) + `permission.ts` (`options`,
   `optionId`), core `index.ts` exports.
4. `packages/daemon/src/permission-map.ts`, `hosted-session.ts`,
   `connection.ts`, `settled-answers.ts`, `push-notifier.ts`,
   `live-activity-notifier.ts`, `external/asks.ts`, `a2a/mapping.ts`,
   `mcp/tools.ts`.
5. `packages/client/src/permission-router.ts`, `permission-map.ts`,
   `remote-client.ts` (`value` on the send).
6. Tests listed below; existing tests that build wire options with `kind`
   (e.g. `daemon/test/desktop-permission-map.test.ts`,
   `permission-map-apps.test.ts`, `share-secret-hygiene.test.ts`,
   `desktop-lease-choice-rpc.test.ts`, `client/test/desktop-action-permission.test.ts`,
   `remote-client-answer.test.ts`, `protocol/test/desktop-wire-d4.test.ts`,
   `apps-publish-wire.test.ts`) move to `role`/`value` — fixtures only, never a
   weakened assertion.

No change to `apps/mobile`, `packages/tui`, native code or on-disk formats.

### Failure modes

| Case | Convergence |
|---|---|
| Older phone / TUI / pod daemon vs this build | `PROTOCOL_VERSION` bump (merge) → `VersionMismatch` at `initialize` (P8). Operationally the owner's phone needs a build with S1 to connect: the orchestrator ships S1 together with a phone build (or S1–S3 in one build). |
| Option with an unknown `role` or unknown `requires` | Not drawable; the router never sends its id; derivation skips it. |
| Nothing drawable for the person's answer | `unoffered` → nothing sent, ask stays held and pending (another device can answer). |
| Answer names a danger option without an explicit id | Impossible: the derivation never targets `danger`; only `response.optionId` can (S3/S4's danger step). |
| Daemon declares a bad set (danger+quick, no deny, …) | Not raised; the call is denied with `reason` (OD5); a test pins each rule. |
| `value` on a non-field option, out of range, non-integer; `message` on a non-reply option; unknown id | `InvalidParams`, ask stays pending (never a denial, never a silent default). |
| Lock screen / push / A2A / MCP caller | Same options as today via `legacyOptionKind`; a danger option is never among them. |
| Auto-accept (daemon or client) | Unchanged (P6, OD6): needs `allow_once`, which a danger-only set lacks. |
| Re-send after a link drop | `SettledAnswers` compares `{optionId, message, value}`: same → success, other → `PermissionNotPending` (as today). |
| Reload with a pending ask | Re-run re-raises with the same table (P3). |
| Pod writes misleading labels / omits `human` | Words only; effect inside the pod (parent D8). No laptop effect is built from a pod option in S1 (the lease `value` stays behind `hostDesktop`). |

### Tests

Red before green on every new test; iterate per file.

- `packages/protocol/test/permission.test.ts`: an option without `role` fails;
  an unknown `role` string parses; an option's `kind` is stripped; `danger`,
  `field`, `requires` round-trip; `value` parses and `leaseMinutes` is
  stripped. **Tripwire (D4):** the option schema's key set equals a frozen
  list, with the message «a field that changes what an answer DOES goes in
  `requires`» — mutation: add a key, the test fails.
- `packages/core/test/ask-choices.test.ts`: `standardOptions` for each of the
  six sets = today's ids, labels and order (from the current
  `permission-map.ts:31-101`) + the flags above; every `validateAskChoices`
  rule rejects its counter-example and accepts the parent's D9 set.
- `packages/daemon/test/generic-ask-wire.test.ts`: every standard id → today's
  response (the old `outcomeToResponse` table); a declared set is served and
  its id maps to its declared response; `message`/`value`/unknown-id each
  `InvalidParams` and still pending; an invalid set denies with `reason` and
  emits no update; `human` iff `!autoApproves`; `legacyOptionKind` table.
- `packages/client/test/permission-router-generic.test.ts`: each legacy
  response → the same id as today (once, session, public, sync, lease with and
  without `hostDesktop`, deny, deny+message → `reply`); `optionId` pass-through;
  a non-drawable or danger target → `unoffered`, nothing sent.

**Core journey (AGENTS §8), `packages/daemon/test/generic-ask-journey.test.ts`**
— *a tool asks to share a risky container on the computer → the phone sees it,
the lock screen and auto-accept cannot answer it → the person confirms on the
phone by id → the tool runs; the terminal's prompt closes.* Real `SessionHost`
+ `Connection`; the phone a real `RemoteClient` with a device principal
(`DeviceAuthority` + `principalOf`, as `auto-accept-news-device-journey.test.ts:115-146`)
and its real `initialize` capabilities; the terminal a token `RemoteClient`.
A test-only tool raises `kind: "container_share"` with the parent's D9 option
set (`deny` quick, `talk` reply, `link-risky` danger), since D9 itself is
built later. Steps:
1. both clients receive the ask; `human: true`; no `autoAnswer` marker;
2. the real Live Activity and push projections for it carry no allow option;
3. session auto-accept ON: the ask stays pending (polled with `untilAsync`,
   never a sleep);
4. the phone's broker answers `{allowed:true, optionId:"link-risky"}` →
   `session/resolve_permission {optionId:"link-risky"}`;
5. the tool receives `{allowed:true, scope:"once"}`;
6. the terminal's router holds nothing for the session (`heldIds` empty).
Red on `main` at step 4 (option not offered). Mutations, each must fail:
`legacyOptionKind` keeps danger → step 2; the daemon ignores `req.options` →
step 4; the router drops `optionId` pass-through → step 4; mark `link-risky`
`quick` → the ask is refused at raise (step 1).
Cross-cutting rules crossed: blocking-update fallback (class unchanged),
permission routing / single broker (P4), auto-accept (P6, OD6).

Gate before done: `bun run check` (typecheck, lint, test) vs the clean lint
baseline and the five opt-in skips.

**Live use:** S1 changes nothing a person sees, but its break needs a phone
build. Record in Execution one real approval from the phone and one from the
TUI against a daemon built from this branch (owner's devices; the agent cannot
reach them — the orchestrator asks the owner).

## Execution

*— (pending)*

## Review

*— (pending: mandatory fresh-context, load-bearing)*
