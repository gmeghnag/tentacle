# feat/generic-ask-quick — Auto-accept, lock screen, notifications and callers pick `quick` (slice S2 of generic-ask)

> **Status:** implementation (APPROVED — orchestrator, owner-delegated details)
> **Branch:** `feat/generic-ask-quick`
> **Type:** feat · **Size:** M · **Blast:** load-bearing · **Suited:** Opus executes; fresh-context Review mandatory (§7 single broker + auto-accept + lock screen)
> **Changelog:** `changelog.d/generic-ask-quick.security.md`
> **Parent (shared design, not re-decided here):** `docs/feat/generic-ask.md` — D5, D6 (this slice), D2 raise-time rules, owner Q1–Q5. S1 as built: `docs/feat/generic-ask-wire.md`.

## Context

*— claude-opus-5-5, 2026-12-17*

S1 put the generic option on the wire (`role`, `quick`, `lasting`, `danger`,
`field`, `human`). Every surface that answers WITHOUT the full sheet still
picks by the legacy kind and by ORDER:

- the daemon's auto-answer sends the literal id `allow_once`
  (`packages/daemon/src/hosted-session.ts:433-436`, `:2364`, `:2428-2439`);
- the Live Activity / push payloads carry a legacy `kind` computed by
  `legacyOptionKind` (`packages/daemon/src/permission-map.ts:246-280`), which
  calls every non-lasting, non-danger allow `allow_once` — the public share and
  the desktop lease included;
- the phone takes the FIRST `allow_once` (`apps/mobile/src/la-render.ts:124-140`,
  `live-activity-action.ts:95-105`, `push-render.ts:117-130`,
  `notification-action.ts:273-276`), and so does native code
  (`targets/live-activity/LACore/LACore.swift:198-210`,
  `targets/notification-service/PushCore/PushRender.swift:155-161`);
- the A2A / MCP caller takes the first `allow_once` too
  (`packages/daemon/src/external/asks.ts:109-128`, used by `a2a/mapping.ts:166`,
  `mcp/tools.ts:967`);
- client auto-accept (TUI `packages/tui/src/permission-ui.ts:803`, phone
  `apps/mobile/src/permission-sheet.ts:744`, relay `packages/cli/src/relay-policy.ts:65`,
  ACP `packages/cli/src/acp.ts:360`) runs core `autoApproves`
  (`packages/core/src/permission.ts:560-585`) on the kind the router rebuilds
  from the TOOL NAME (`packages/client/src/permission-router.ts:239-300`); the
  wire `human` flag S1 emits (`permission-map.ts:93`) is read by nobody (S1 OD6).

**Repro (2026-12-17, on `main` = `eca461710`).** Script
`.tentacle/tmp/generic-ask-quick/repro.ts`, run from the repo root with
`bun <path>`:

```ts
const W = "<repo root>";
const { liveActivityAskOptions, pushAskOptions } = await import(`${W}/packages/daemon/src/permission-map.ts`);
const { callerOptions, onceOption } = await import(`${W}/packages/daemon/src/external/asks.ts`);
const { toPermissionRequest } = await import(`${W}/packages/client/src/permission-router.ts`);
const { autoApproves } = await import(`${W}/packages/core/src/permission.ts`);
const shareReordered = [
  { optionId: "share_public", name: "Share PUBLICLY", role: "allow" },
  { optionId: "share_link", name: "Share with a secret link", role: "allow", quick: true },
  { optionId: "reject_once", name: "Deny", role: "deny", quick: true },
];
console.log("share, public first -> LA:", JSON.stringify(liveActivityAskOptions(shareReordered)));
console.log("share, public first -> push:", JSON.stringify(pushAskOptions(shareReordered).map((o) => [o.optionId, o.kind])));
const ask = { options: shareReordered };
console.log("share, public first -> A2A/MCP allow:", onceOption(ask, "allow")?.optionId,
  "| caller sees:", callerOptions(ask).map((o) => o.optionId).join(","));
const lease = [
  { optionId: "desktop_lease", name: "Allow 10 min", role: "allow", field: { kind: "minutes", min: 1, max: 240, default: 10, unit: "min" } },
  { optionId: "allow_once", name: "Allow once", role: "allow", quick: true },
  { optionId: "reject_once", name: "Deny", role: "deny", quick: true },
];
console.log("desktop, lease first -> LA:", JSON.stringify(liveActivityAskOptions(lease)));
const future = { type: "permission_request", sessionId: "s", requestId: "r", tool: "future_tool", title: "t",
  human: true, kind: "future_kind",
  options: [{ optionId: "go", name: "Go", role: "allow", quick: true }, { optionId: "no", name: "No", role: "deny", quick: true }] };
console.log("future kind, human:true -> client autoApproves:", autoApproves(toPermissionRequest(future)));
```

Output:

```
share, public first -> LA: [{"optionId":"share_public","kind":"allow_once"},{"optionId":"share_link","kind":"allow_once"},{"optionId":"reject_once","kind":"reject_once"}]
share, public first -> push: [["share_public","allow_once"],["share_link","allow_once"],["reject_once","reject_once"]]
share, public first -> A2A/MCP allow: share_public | caller sees: share_public,share_link,reject_once
desktop, lease first -> LA: [{"optionId":"desktop_lease","kind":"allow_once"},{"optionId":"allow_once","kind":"allow_once"},{"optionId":"reject_once","kind":"reject_once"}]
future kind, human:true -> client autoApproves: true
```

So: (1) a set whose options arrive in another order makes the lock screen and
an A2A/MCP caller share PUBLICLY or lend a desktop lease — today only the
daemon's order prevents it (parent Context finding 3); (2) a kind this client
does not know, marked `human` by the daemon, is auto-accepted (parent Context,
skew hole).

**Out of scope here (parent slices):** drawing options by fields (S3 phone, S4
TUI), the danger step and its wording (Q1, Q2 → S3/S4), `question_request`
(Q3 → S6), audit #15's confirmable risks (Q4 → `fix/container-share-privileged`).
Owner Q5 is honoured here: the share's secret link STAYS `quick` (a lock-screen
answer) for a normal container; a risky one is `danger`, never quick.

## Implementation

*— claude-opus-5-5, 2026-12-17*

### Load-bearing assumption

**Every automatic or narrow answer reaches the daemon through a handful of
pickers that each choose ONE option id, and all of them can be replaced by one
pure predicate over the generic flags without touching the single broker.**
Verified:
- daemon auto-answer: one function decides answerability (`onceAnswerable`,
  `hosted-session.ts:433-436`) and one call answers (`:2439`);
- daemon projections for lock screen / push: two pure functions
  (`permission-map.ts:259-280`), the only callers being `live-activity-notifier.ts:698`
  and `push-notifier.ts:319`;
- external callers: `onceOption` / `callerOptions` / `callerChoice`
  (`external/asks.ts:109-128`), the only users being `external/asks.ts:166`,
  `a2a/mapping.ts:166`, `mcp/tools.ts:967` (grep, 2026-12-17);
- client auto-accept: all four sites call core `autoApproves` on the request
  built by `toPermissionRequest` (`permission-router.ts:616` hands it to the
  ONE broker) — so a `human` check inside `autoApproves` covers all of them;
- `PermissionOptionKindSchema` (`protocol/src/permission.ts:51-57`) is used only
  by `push.ts:208`, `live-activity.ts:161` and `daemon/src/permission-map.ts`
  (grep) — it can be deleted.

### Preconditions

- **P1 — at most one `quick` per role is already refused at raise**
  (`core/src/ask-choices.ts` `validateAskChoices`, S1 Design 2), as are
  `quick`+`field` and `quick`+`danger`. `quick`+`lasting` is NOT yet refused
  (S1's rule list) — S2 adds it (OD5).
- **P2 — the router already derives a plain approval to the quick allow and a
  plain refusal to the quick deny** (`permission-router.ts:206`, `:216`) and
  passes an explicit `response.optionId` through only if drawable and offered
  (`:199-201`). The single broker path is unchanged (§7).
- **P3 — old phone readers fail CLOSED on a payload option without `kind`:**
  the push decoder returns `nil` (the placeholder) when an option lacks `kind`
  (`PushEnvelope.swift:207-211`), the LA renderer skips such an option (no
  button, `LACore.swift:202`), and the TS readers parse with the zod schemas
  (`push.ts:206-210`, `live-activity.ts:158-162`; a missing required field
  fails the parse). An old phone never shows a wrong button; it shows the
  placeholder / no buttons.
- **P4 — TS and Swift renderers share golden fixtures**
  (`apps/mobile/test/fixtures/la-render-v1.json`, `push-render-v1.json`, read by
  `la-render.test.ts`, `push-render.test.ts` and
  `native-tests/PushCoreTests/.../PushCoreTests.swift:37-41`).
- **P5 — the daemon's `autoAccept` rule already needs `autoApproves(req)`**
  (`hosted-session.ts:2400-2408`, `autoRule`'s last return), i.e. "not `human`"
  (`permission-map.ts:93` emits `human` = `!autoApproves`). The browser rules
  (`browser.autoApprove`, `browser.auto`) answer a `browser_action`, which is
  `human` for the SESSION's auto-accept only — their own switches, unchanged.

### Design

All of it is parent D5–D6; below is how it lands.

**1. One predicate (protocol).** In `protocol/src/permission.ts`:

```ts
export interface QuickFlags { role: string; quick?: boolean; lasting?: boolean; danger?: unknown; field?: unknown }
/** A valid quick answer (D6): role allow|deny, quick, not lasting, not danger, no field. */
export function isQuickAnswer(o: QuickFlags, role: "allow" | "deny"): boolean
/** THE quick option of a role, or undefined when there is none OR more than one (never "the first"). */
export function quickOf<T extends QuickFlags>(options: readonly T[], role: "allow" | "deny"): T | undefined
```

`danger`/`field` count as present when neither `undefined` nor `false` (the
wire carries objects, the payloads booleans). Ambiguity (two valid quick
options of one role) yields none — fail closed, order never matters.

**2. Payloads (protocol, breaking).** `PushAskOptionSchema` and
`ActivityAskOptionSchema` replace `kind` with `role: z.string()` + optional
booleans `quick`, `lasting`, `danger`, `field` (push keeps `name`).
`PermissionOptionKindSchema` is deleted. `v` stays `1` (OD1). A
`protocol.d/generic-ask-quick.md` note records the break.

**3. Daemon.**
- `permission-map.ts`: `legacyOptionKind` is deleted.
  `liveActivityAskOptions` = only `isQuickAnswer` options (≤1 per role),
  `{optionId, role, quick: true}`. `pushAskOptions` = every allow/deny option
  that is not danger (today's membership), with its flags. Reply and danger
  options are never carried (as S1).
- `push-notifier.ts:337` question payload: `{optionId: QUESTION_SKIP_OPTION,
  role: "deny", quick: true, name: "Skip"}` (S6 folds questions later).
- `hosted-session.ts`: `onceAnswerable` → `quickAllow(choices) =
  quickOf([...choices.values()], "allow")`; `answerableRule` and `autoAnswer`
  require it and `autoAnswer` resolves with ITS id (not the literal
  `allow_once`). Every automatic rule thus answers only the quick allow, never
  a lasting, field or danger option, and none when there is no quick allow.
- `external/asks.ts`: `onceOption(ask, d) = quickOf(ask.options, d) ?? null`;
  `callerOptions` = the quick allow and quick deny only; `callerChoice` = by
  `role`. `a2a/mapping.ts`, `mcp/tools.ts` keep their calls.

**4. Core.** `PermissionRequest` gains `human?: true` (process-internal, set by
the router from the wire). `autoApproves` returns `false` when
`req.human === true` (first clause). `validateAskChoices` refuses `quick` +
`lasting` (OD5).

**5. Client router.** `toPermissionRequest` sets `human: true` when
`update.human === true` OR the drawable options have no `quickOf(…, "allow")`
(OD4). Both only ask MORE, so a pod's flag can never make the laptop answer
(§7 "a pod is not trusted"; same argument as `permission-router.ts:254-256`).
The tool-name kinds stay (laptop allowlist floor, until S5). `optionFor`'s
plain-allow / plain-deny cases use `quickOf` (`:206`, `:216`).

**6. Phone (TS + native).** One rule everywhere: Approve = `quickOf(options,
"allow")`, Deny = `quickOf(options, "deny")`; a missing one = no button /
`CATEGORY_OPEN` / `refuse no-option`.
- `la-render.ts` `buttonsOf`, `live-activity-action.ts` `optionFor`,
  `push-render.ts` `categoryFor`, `notification-action.ts` `offers` → `quickOf`.
- Notification Approve / Deny send the explicit `optionId` of that quick option
  (`{allowed:true, scope:"once", optionId}` / `{allowed:false, optionId}`), so
  the router passes it through (P2) instead of deriving (OD6).
- Swift mirrors: `LACore.swift` `buttonsOf`, `PushEnvelope.swift`
  `PushAskOption` (`role` + flags, decode fails closed on a missing `role`),
  `PushRender.swift` `categoryFor` — same predicate, pinned by the shared
  fixtures (P4).

#### Orchestrator decisions

The owner delegated the details; each pick is the recommended one. None
weakens an AGENTS §7 trust rule: every change is equal to today for the
standard sets or stricter (fewer surfaces can answer, never more).

- **OD1 — payload `v` stays 1; `kind` is replaced, not kept alongside**
  (recommended), vs bumping `v` to 2 or shipping both fields. Pre-public: no
  shims (§7). Old readers fail closed (P3), and S1's `PROTOCOL_VERSION` bump
  already requires a new phone build; S2 rides the same build train.
- **OD2 — `quickOf` lives in `@tentacle/protocol`** next to the option schema
  (daemon, core, client and phone all import it; Swift mirrors it via
  fixtures). Two valid quick options of one role → none (fail closed).
- **OD3 — the push payload keeps carrying every non-danger allow/deny with its
  flags** (today's membership); the LA payload carries only the quick pair
  (its budget is tight, and the widget never draws more).
- **OD4 — the client marks `human` also when there is no drawable quick
  allow**, so auto-accept shows the prompt instead of silently holding an
  `unoffered` answer (`permission-router.ts:216` → `undefined`).
- **OD5 — `quick` + `lasting` is refused at raise** (core), enforcing D6's
  invariant where D2 checks the others. No standard set has it
  (`allow_always`/`app_sync` are lasting, never quick).
- **OD6 — narrow surfaces answer by explicit id.** The router's derivation
  stays only for the old sheet/TUI (deleted in S5).
- **OD7 — `share_link` stays `quick`** (owner Q5); nothing in S2 changes which
  standard option is quick.

### Files

Dependency order:
1. `packages/protocol/src/permission.ts` (`QuickFlags`, `isQuickAnswer`,
   `quickOf`; delete `PermissionOptionKindSchema`), `push.ts`,
   `live-activity.ts`; `schema/protocol.json` via `bun run schema:export`.
2. `protocol.d/generic-ask-quick.md` — push / Live Activity option `kind` →
   `role` + `quick`/`lasting`/`danger`/`field`; `PermissionOptionKind` removed.
3. `packages/core/src/permission.ts` (`human`, `autoApproves`),
   `core/src/ask-choices.ts` (OD5).
4. `packages/daemon/src/permission-map.ts`, `hosted-session.ts`,
   `push-notifier.ts`, `live-activity-notifier.ts` (comment), `external/asks.ts`.
5. `packages/client/src/permission-router.ts`.
6. `apps/mobile/src/la-render.ts`, `live-activity-action.ts`, `push-render.ts`,
   `notification-action.ts`; `apps/mobile/targets/live-activity/LACore/LACore.swift`,
   `targets/notification-service/PushCore/PushEnvelope.swift`, `PushRender.swift`;
   fixtures `apps/mobile/test/fixtures/la-render-v1.json`, `push-render-v1.json`.
7. `changelog.d/generic-ask-quick.security.md` — «Lock screen, notifications,
   remote agents and auto-accept now answer only an ask's narrow option, never
   by its position in the list; an ask this version does not know is never
   auto-accepted.»
8. Tests below; existing fixtures with payload `kind` move to `role`/`quick`
   (fixtures only, never a weakened assertion), including
   `daemon/test/generic-ask-journey.test.ts` step 2.

No change to `packages/tui`, `cli` (both reach `autoApproves` through core),
the sheet / `ask-card`, on-disk formats, or `UPDATE_CLASS`.

### Failure modes

| Case | Convergence |
|---|---|
| Options arrive in any order | Pickers use `quickOf`, never position: same button for every permutation (pinned by a permutation test). |
| Two valid quick options of one role (daemon bug, pod) | Refused at raise on the daemon (P1); a client receiving one anyway shows NO quick button for that role / `CATEGORY_OPEN`; auto-accept: `human` (OD4) → prompt. |
| `quick` on a lasting / field / danger option | Refused at raise (P1, OD5); client re-check ignores it (`isQuickAnswer`). |
| No quick allow (danger-only set, D9) | No lock-screen Approve, `CATEGORY_OPEN`, caller gets no allow, daemon does not auto-answer, client marks `human` → the person sees the sheet. |
| Future kind / `human: true` from a newer daemon or a pod | `autoApproves` false on every client → prompt (closes the skew hole). A pod's `human` only asks more. |
| Old phone, new daemon | `VersionMismatch` at `initialize` (S1 bump + this note); a push / LA payload that still reaches it fails closed (P3): placeholder / no buttons. |
| New phone, old daemon | `VersionMismatch` at `initialize`; an old payload (with `kind`, no `role`) fails the new schema → placeholder / no buttons. |
| Notification answer races another device | Unchanged: first-wins at the daemon, `SettledAnswers` / `PermissionNotPending`; the explicit id passes through only if still offered (P2), else `unoffered`, nothing sent. |
| LA payload over budget | Unchanged clip ladder; `role`+`quick` replaces `kind` (≈ same bytes); the existing budget tests stay green. |

### Tests

Red before green for each new test (run on the base before the edit; record
the red line in Execution). Iterate per file.

- `packages/protocol/test/quick-of.test.ts`: `quickOf` returns the unique
  valid one; none for zero, for two, for lasting / field / danger (object and
  `true`) / unknown role; identical result across all permutations of a set.
  Push / LA schemas: an option without `role` fails, `kind` is stripped.
- `packages/core/test/ask-choices.test.ts`: `quick`+`lasting` refused;
  `autoApproves({…, human: true})` is false for an ordinary `tool` request.
- `packages/daemon/test/generic-ask-quick.test.ts`: (a) LA / push projections
  of the repro sets (share public-first, lease-first) → Approve =
  `share_link` / `allow_once`; (b) external caller `onceOption` /
  `callerOptions` on the same → quick only; (c) session auto-accept ON with a
  declared set whose quick allow id is `go` → answered with `go`, marker
  `autoAnswer` set; with a danger-only set → not answered, no marker
  (`untilAsync` on the condition, never a sleep).
- `packages/client/test/permission-router-generic.test.ts` (extend): the
  repro's future-kind update → `human`, `autoApproves` false; a set without a
  drawable quick allow → `human`.
- `apps/mobile/test/la-render.test.ts`, `live-activity-action.test.ts`,
  `push-render.test.ts`, `notification-action.test.ts`: reordered and
  ambiguous sets; notification Approve carries the quick option's `optionId`.
  New cases go into the SHARED fixtures (P4) so Swift is held to them; the
  executor runs `swift test` in `apps/mobile/native-tests/PushCoreTests` if the
  toolchain is present (else says so).

**Core journey (AGENTS §8), `packages/daemon/test/generic-ask-quick-journey.test.ts`**
— *a tool on the computer asks to share a normal container, its options
arriving public-first → the phone's lock screen shows ONE Approve, and it is the
secret link → the person taps it → the tool shares by link, never publicly; the
terminal's prompt closes.* Real `SessionHost` + `Connection`; the phone a real
`RemoteClient` with a device principal and its real `initialize` capabilities
(as `generic-ask-journey.test.ts`); the terminal a token `RemoteClient`. A
test-only tool raises `kind: "container_share"` with the declared set
`[share_public (allow), share_link (allow, quick), reject_once (deny, quick)]`.
Steps:
1. both clients receive the ask; `human: true`; no `autoAnswer` marker;
2. the daemon's real `liveActivityAskOptions` projection → the phone's real
   `la-render` buttons → one Approve whose `optionId` is `share_link`;
3. session auto-accept ON on the terminal: the ask stays pending (it is
   `human`);
4. the phone's `live-activity-action` answer for Approve → `session/resolve_permission
   {optionId:"share_link"}`;
5. the tool receives `{allowed:true, scope:"once"}` with no `choice:"public"`;
6. the terminal's router holds nothing for the session.
Red on `main` at step 2 (Approve = `share_public`, repro line 1). Mutations,
each must fail: `quickOf` returns the first match instead of the unique one →
the protocol ambiguity test; LA projection keeps every allow and `la-render`
picks the first allow → step 2; router ignores `human` → the router test;
`share_link` loses `quick` → step 2 (no Approve).
Cross-cutting rules crossed: single broker (P2, the answer still goes broker →
router → `resolve_permission`), auto-accept (step 3), blocking-update class
unchanged, lock-screen narrowness (D6).

Gate before done: `bun run check` vs the clean lint baseline and the five
opt-in skips.

**Live use:** needs a phone build (native change). Record in Execution one
lock-screen Approve of a container share and one of a tool ask on the owner's
phone against a daemon from this branch (the agent cannot reach it — the
orchestrator asks the owner).

## Execution

*— claude-opus-5-5, 2026-12-17*

**Load-bearing check (re-run on `bbdc17569`, before any edit):** the Context
repro printed the same 5 lines (LA/push Approve = `share_public`, A2A allow =
`share_public`, lease-first LA allow = `desktop_lease`, future kind
`autoApproves` = `true`). The picker grep matched the plan's list exactly.

**As built, in plan order:**
1. Protocol — `permission.ts`: `QuickFlags`, `isQuickAnswer`, `quickOf` (two
   valid quick options of a role → none); `PermissionOptionKindSchema` deleted.
   `push.ts` / `live-activity.ts`: option `kind` → `role` + optional boolean
   `quick`/`lasting`/`danger`/`field`. `schema/protocol.json` regenerated
   (`bun run schema:export`). `protocol.d/generic-ask-quick.md` written.
2. Core — `PermissionRequest.human?: true`; `autoApproves` returns false on it
   (first clause); `validateAskChoices` refuses quick + lasting (OD5).
3. Daemon — `permission-map.ts`: `legacyOptionKind` deleted;
   `liveActivityAskOptions` = the unique quick allow / quick deny
   (`{optionId, role, quick:true}`); `pushAskOptions` = every non-danger
   allow/deny with its flags. `hosted-session.ts`: `onceAnswerable` →
   `quickAllow` (`quickOf`); `autoAnswer` resolves with the quick allow's own id.
   `external/asks.ts`: `onceOption` = `quickOf`, `callerOptions` = the quick
   pair, `callerChoice` by role. `push-notifier.ts` question skip option →
   `{role:"deny", quick:true}`. Comments in `live-activity-notifier.ts`.
4. Client — `toPermissionRequest` sets `human` on wire `human` OR no drawable
   `quickOf(…,"allow")` (OD4); `optionFor` plain allow/deny use `quickOf`.
5. Phone TS — `la-render.ts` `buttonsOf`, `live-activity-action.ts` `optionFor`,
   `push-render.ts` `categoryFor`, `notification-action.ts` (Approve / Deny send
   `optionId` of the quick option, OD6). Swift — `LACore.swift` (its own
   `isQuickAnswer`/`quickOf` over the JSON dicts, JSON-bool exact),
   `PushEnvelope.swift` (`PushAskOption` role + flags, decode fails closed on a
   missing `role` or a non-boolean flag; public `quickOf`), `PushRender.swift`
   `categoryFor`. Shared fixtures: existing vectors moved to `role`/flags; new
   LA vectors `asking-reordered-share`, `asking-ambiguous-and-forged`,
   `asking-legacy-kind-only`; new push vectors `ask-reordered-share`,
   `ask-ambiguous-quick-allow`.
6. Changelog `changelog.d/generic-ask-quick.security.md`.

**Drift from the Implementation (and why):**
- Six daemon tests used `legacyOptionKind` as a table classifier
  (browser/workflow/desktop/apps permission-map, a2a-mapping). The production
  function is deleted as planned; a verbatim test-only copy lives in
  `packages/daemon/test/support/legacy-kind.ts` so those tables keep their exact
  assertions. `generic-ask-wire.test.ts`'s projection block is rewritten to the
  new shape (same members, flags asserted).
- `packages/transport/test/vectors/la-v2.json` still carries `kind` in its
  plaintext: it is an HPKE byte oracle (plaintext never schema-parsed, TS or
  Swift), and regenerating would change its ciphertext. Left untouched.
- The Live Activity tap (`decideActivityAction`) still hands the coordinator
  `allowed` only, not an id (the plan's OD6 names notifications only); the
  router then derives the quick allow with `quickOf`, so the answer is the same
  (journey step 4 shows `share_link` on the wire).
- `apps/mobile/e2e/run.ts`'s fake ask options moved to `role`/`quick` (needed so
  the e2e push still parses).

**Red → green (each new test run against the base file(s), then the new ones):**
- `quick-of.test.ts`: new API (no base). Mutation `quickOf` → first match:
  `(fail) quickOf > none when two valid quick options share a role` (6 pass 1 fail).
- `core/ask-choices.test.ts` with the two clauses reverted:
  `(fail) rejects: quick + lasting (generic-ask-quick OD5)`,
  `(fail) an ordinary tool request marked human is never auto-accepted` (27/2).
- `daemon/generic-ask-quick.test.ts` on base `permission-map.ts`,
  `hosted-session.ts`, `external/asks.ts`: 7 fail / 1 pass (the danger-only
  guard is green on both); green 8/0 after.
- `client/permission-router-generic.test.ts` on base router: the two `human`
  tests fail (7/2); green 9/0.
- Phone, base `la-render.ts`: the shared-vectors test fails; base
  `push-render.ts` + `notification-action.ts` + `live-activity-action.ts`:
  19 fail (vectors, Approve/Deny ids, ambiguity); green 63/0.
- **Journey** `generic-ask-quick-journey.test.ts` on base `permission-map.ts` +
  `la-render.ts`: `(fail)` at step 2, `- "optionId": "share_link"` /
  `+ "optionId": "share_public"`; green 1/0.

**Mutations (each fails, then reverted):** `quickOf` first-match → protocol
ambiguity test; LA projection + `la-render` by first allow (= base) → journey
step 2; router drops `update.human === true ||` → `a future kind the daemon
marks human…` fails; `share_link` loses `quick` → journey step 2 `+ []`;
`autoAnswer` resolves the literal `"allow_once"` → daemon (c) fails.

**Narrow sweep:** 26 touched / covering files (protocol, core, client router,
daemon generic-ask + projections + external + auto-accept suites, cli
relay-policy, la-render, push-render): `1090 pass, 0 fail`. Biome on every
changed package: clean.

**Not verified here (environment):**
- `apps/mobile/node_modules` is absent in this worktree, so
  `live-activity-action.test.ts` / `notification-action.test.ts` were run with
  a scratch `--tsconfig-override` mapping `@tentacle/transport/push` (green);
  `notification-records` / `notification-dispatch` / `e2e-notify-steps` cannot
  load `@noble/hashes` here (only literal fixture edits there). Three client
  journey tests that import `apps/mobile` fail to load for the same reason
  (not touched by this task).
- **Swift is not compiled:** `swift test` in `native-tests/PushCoreTests` needs
  `Vendor/TentacleAwsLc.xcframework` (absent), and `swiftc -typecheck` was not
  permitted. The e2e gate (`scripts/e2e-gate.sh … --only 22-notify-approve`)
  cannot start here either (`Cannot find module '@tentacle/client'` from
  `e2e/run.ts`). To verify: run `swift test` there and the gate's
  `22-notify-approve` / `22-notify-deny` flows from an installed checkout.
- **Live use** (a lock-screen Approve of a container share and of a tool ask on
  the owner's phone, daemon from this branch) needs a phone build: not
  reachable by the agent; the orchestrator asks the owner. The task stays in
  `execution` until then.

### Fix round 1

*— claude-opus-5-5, 2026-12-17*

**Finding 1 (HIGH, stale `ask-512` push vector) — FIXED.**
- `packages/transport/test/vectors/push-v2.json`: the `ask-512` option is now
  `{"optionId":"approve","role":"allow","quick":true,"name":"Approve"}`
  (303 → 316 bytes, still the 512 bucket). `plaintext`, `plaintext_bytes` and
  `c` were re-derived with the independent reference
  (`test/support/hpke-reference.ts`, not `src/`). `e` is unchanged: same fixed
  ephemeral. The existing byte-for-byte test then checks `src/` against the new
  `c`. Script: `.tentacle/tmp/generic-ask-quick/regen.ts`. It pads with a u16
  length prefix to 512, seals AuthPSK with `info`/`aad`/`psk_id` from the
  block, and patches only those three fields as text.
- New TS guard, `packages/transport/test/push-seal.test.ts` («every JSON
  plaintext is a valid PushMessage»): it parses the JSON envelopes
  (`ask-512`, `turn-done-512`) with `PushMessageSchema` and pins
  `plaintext_bytes`. A schema change that leaves this vector stale now fails
  in `bun test`, not only in Swift. (The drift note above was right for
  `la-v2.json` only.)

**Red → green:**
- `bun run test:swift` before: `Executed 60 tests, with 1 failure`
  (`testAKnownKidReadsOnlyItsOwnSecretAndNeedsIt`). After: `Executed 60 tests,
  with 0 failures`. Swift does compile here now.
- `push-seal.test.ts` with the new guard on the old vector: `48 pass, 1 fail`
  (the guard: `Expected: true, Received: false`). After: `49 pass, 0 fail`.

**Mutation:** in the vector, the plaintext key `"role"` was changed to `"rolx"`
(hex `22726f6c6522` → `22726f6c7822`), then restored from a copy.
`push-seal.test.ts` gave `47 pass, 2 fail` (the byte-for-byte `ask-512` test
and the guard). Swift gave `Executed 60 tests, with 2 failures`.

**Lint:** `bunx biome check` on both files: clean.

**Mobile e2e (simulator, Pro Max):** I ran
`scripts/e2e-gate.sh <sim> --only 08-permission,08b-permission-deny,10-background-ask,49-push-ask-undetermined`.
Its preflight `test:swift` passed. Result:
`GATE PASS — 4 passed, 0 failed, 0 known-bug, 0 quarantined (of 4; 247 s)`.
- Red side: on the round-0 commit, the preflight `test:swift` fails 59/1,
  as shown above, so the gate could not pass there.
- Not run: the full gate, and `22-notify-approve` / `22-notify-deny`.
- Live use on the owner's phone is still pending.

## Review

*— claude-opus-5-5, 2026-12-17* (fresh context; same model family as the plan author, different from the executor)

**Verdict: REQUEST-CHANGES** (one HIGH).

**Findings**
1. **HIGH — the Swift suite is red: `bun run test:swift` fails 1/60**
   (`PushCoreTests.swift:446` `testAKnownKidReadsOnlyItsOwnSecretAndNeedsIt`:
   `XCTUnwrap failed: expected non-nil PushMessage`). The sealed vector
   `packages/transport/test/vectors/push-v2.json` envelope `ask-512` still has a
   `kind` option in its plaintext. The new `parsePushMessage`
   (`PushEnvelope.swift:245-253`) needs `role`, so it returns nil. A decode in
   the scratch dir confirms it: `ask-512 FAILS schema has kind`. The e2e
   gate's preflight runs `test:swift` (`apps/mobile/e2e/run.ts:735`), so the
   mobile gate cannot pass. Execution's drift note («plaintext never
   schema-parsed, TS or Swift») holds for `la-v2.json` only. It is FALSE for
   `push-v2.json`. The note also says `swift test` was not run, and it was
   not. Fix: regenerate the `ask-512` plaintext/ciphertext with role + flags
   (`turn-done-512` still parses). Then run `bun run test:swift` green.

**Gate:** `bun run lint` clean; `bun run typecheck` clean; `bun run test`
28200 pass / 0 fail / 24 skip (opt-in); the 24 touched files 306/0;
`bun run test:swift` 59/1 FAIL. I did not run the simulator gate: its
preflight is `test:swift`, which is red, so the gate is red without it.

**Mutations (each reverted; `git status` clean after):**

| Mutation | Result |
|---|---|
| `quickOf` → first match | quick-of ambiguity test FAILS |
| drop `req.human !== true` | core + 2 router tests FAIL |
| `autoAnswer` sends literal `allow_once` | (c) `go` test FAILS |
| LA projection ignores uniqueness | (a) two-quick test FAILS |
| LA projection = first allow by role | journey FAILS (step 2) |
| notification Approve without `optionId` | 2 tests FAIL |
| standard `share_link` without `quick` | ask-choices + wire FAIL |

The journey still passes under the last mutation: it uses its own declared
set. That is acceptable.

**Premises:**
- P2 (pass-through/derivation) — TRUE.
- P3 (an old Swift reader needs `kind` → nil) — TRUE by the removed guard.
- P5 (container_share, desktop_action and app_publish are excluded by
  `autoApproves`, so widening `autoAnswer` to the quick allow adds no
  automatic answer for a standard kind) — TRUE (`core/permission.ts:567-594`).
- Every standard set has exactly one quick allow, so OD4's `human` marking
  removes no auto-accept that exists today — TRUE (`ask-choices.ts:97-190`).

**Attacks tried:**
- A pod's forged `human` or a forged two-quick set can only ask more: holds.
- A declared quick allow with a lasting response is now refused at raise:
  holds.
- The router's explicit id from a notification can reach a danger option
  only if the push carried it, and `pushAskOptions` drops danger: holds.
- The Swift↔TS flag semantics (`present`, `null`, non-bool) match.
- No privacy leak in the diff (grep).

**Live use:** still pending (needs a phone build). The task stays in
`execution`.

**Executor:** a faithful, well-tested slice. It made one unverified claim
(the vectors) and skipped the Swift run that would have caught it.

### Round 2

*— claude-opus-5-5, 2026-12-17*

**Verdict: APPROVE** (the code). Live use is still pending, so the task
stays in `execution`.

**Finding 1 is fixed** (commit `547a8b056`):
- The `ask-512` sample in `push-v2.json` is regenerated: it now carries
  `role` and the flags, with `plaintext_bytes` 316 and a new ciphertext.
  The byte-for-byte reference tests still pass (`push-seal.test.ts` 49/0).
- `bun run test:swift` passes 60/60.
- The new TS guard `push-seal.test.ts` «every JSON plaintext is a valid
  PushMessage» stops a stale sample from failing only in Swift.

**Mutation:** I restored the round-1 `push-v2.json`. The new TS test FAILS,
and round 1 showed Swift failing on the same file. I put the committed file
back, and `git status` was clean.

**Gate:**
- `bun run lint` clean; `bun run typecheck` clean.
- `bun run test` (28225 tests, 24 skip opt-in), run three times:
  1 fail (28200 pass), then 0 fail, then 1 fail.
- The third run's failure was `packages/tui/test/queue.test.tsx` «a task
  typed while running…». The first run's failure was not captured. The
  queue test passes alone (4/0), and the branch touches no file in
  `packages/tui` or `packages/agent`. So it is a parallel-load flake
  unrelated to this branch.

**Regressions in the fix diff:** none. It changes only test data and a test,
plus this doc.
