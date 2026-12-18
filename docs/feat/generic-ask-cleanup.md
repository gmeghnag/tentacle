# feat/generic-ask-cleanup — Remove the old option tables left after S1–S4 (S5)

> **Status:** execution (built; live use pending). Plan APPROVED under the owner's delegation, see Orchestrator decisions
> **Branch:** `feat/generic-ask-cleanup`
> **Type:** feat · **Size:** S (upper end: small edits in six packages) · **Blast:** cross-module · **Suited:** Sonnet executes, standard Review
> **Changelog:** `changelog.d/generic-ask-cleanup.changed.md`
> **Parent:** `docs/feat/generic-ask.md` (D1–D9, owner answers Q1–Q5, failure modes). Nothing decided there is re-decided here.

## Context

*— claude-opus-5-5, 2026-12-18*

S1–S4 made the daemon, the lock screen, the phone and the TUI work from an
option's typed fields. The parent's Migration table gives S5 what is left:

- the router's TEMPORARY derivation (an answer without an option id → an id);
- the kind flags the client rebuilds from option ids and names (`appSync`,
  `desktopLease`, `desktopSession`, `desktopLeaseMinutes`);
- the lease minutes, still a special case instead of a generic `field`.

**What the source shows today:**

1. **One surface still has its own label table: the editor (`tentacle acp`).**
   `packages/cli/src/acp-map.ts:990-994` `PERMISSION_OPTIONS` is a fixed
   «Allow once / Allow for this session / Deny» for every ask, and `:997-1009`
   `permissionOutcome` answers without an option id. The parent's inventory did
   not list it. It is the only surface that needs the derivation's
   `scope: "session"` branch.
2. **Two of the rebuilt flags have no reader on a client.** `appSync` and
   `desktopSession` (`packages/client/src/permission-router.ts:311-314`,
   `:339-342`) are read only by core's `standardOptions`
   (`packages/core/src/ask-choices.ts:143,164`), which runs where the ask is
   built. `desktopSession` is the flag decided from an option's NAME.
3. **Two are read for the minutes field only:** `desktopLease` and
   `desktopLeaseMinutes` (`packages/tui/src/ask-menu.ts:155`,
   `packages/tui/src/permission-ui.ts:252,255`,
   `apps/mobile/src/permission-sheet.ts:357`, `apps/mobile/src/ask-card.ts:257`).
4. **The tool → kind table exists twice:** `permission-router.ts:295-322` and
   `packages/daemon/src/external/asks.ts:76-92`.

**Repro** (2026-12-18, on `ba56b8d81`), `.tentacle/tmp/generic-ask-cleanup/acp-drops.ts`:
for each ask, the daemon's real update, the editor's real frame, and what the
real `PermissionRouter` does with each button.

```ts
// imports: PermissionRouter (client/src/permission-router.ts), permissionOutcome and
// permissionRequest (cli/src/acp-map.ts), toPermissionRequestUpdate (daemon/src/permission-map.ts)
const update = toPermissionRequestUpdate("r1", "c1", req);
const frame = permissionRequest("s", req, "c1", new Map());
for (const { optionId } of frame.options) {
  const router = new PermissionRouter({});
  router.request("s", update, "t");
  const out = router.answered("s", "r1", permissionOutcome({ outcome: { outcome: "selected", optionId } }));
  // print each action's kind + optionId, and router.heldIds("s").length
}
```

```
shell
  daemon: allow_once="Allow once" | allow_always="Allow `npm run` commands for this session" | reject_once="Deny" | reply="No, let's talk about it"
  editor: once="Allow once" | session="Allow for this session" | deny="Deny"
    press session -> send allow_always; still held: 0
container_share
  daemon: share_link="Share with a secret link" | share_public="Share PUBLICLY: anyone with the address" | reject_once="Deny" | reply="No, let's talk about it"
  editor: once="Allow once" | session="Allow for this session" | deny="Deny"
    press once -> send share_link; still held: 0
    press session -> unoffered allow_always; still held: 0
```

`app_publish` (first publish), `desktop_action` (lease) and `workflow_approve`
print the same `press session -> unoffered allow_always; still held: 0`.

So in an editor:
- the words are wrong: «Allow once» opens a secret link;
- «Share PUBLICLY», «Allow & keep updated» and «Allow 10 min» are never shown;
- «Allow for this session» on a once-only ask **sends nothing and the ask is no
  longer held**. The editor's dialog is gone, and the turn waits until another
  device answers or the turn is cancelled.

**Not in this slice:** folding `question_request` (S6), the web client (S7),
`fix/desktop-ask-buttons`, and a risky container's danger option (parent D9).

## Implementation

*— claude-opus-5-5, 2026-12-18*

**APPROVED** (the owner delegated the details; see Orchestrator decisions).

### Load-bearing assumption

**After the editor is moved to option ids, every answer that reaches the router
without an id means only «the quick allow», «the quick deny» or «a refusal with
words».** Then the `choice` and `scope: "session"` branches can go.

Every producer of an answer in `packages/*/src` and `apps/*/src`:

| Producer | Carries an id? |
|---|---|
| Phone taps, danger, reply: `apps/mobile/src/permission-sheet.ts:367,373,380,875` | yes |
| Notification Approve / Deny: `apps/mobile/src/notification-action.ts:350,359` | yes |
| Notification Reply: `notification-action.ts:377` | **no**: a refusal with words (a push carries no reply option, `packages/daemon/src/permission-map.ts:226-231`) |
| TUI menu: `packages/tui/src/ask-menu.ts:126-134` | yes |
| TUI auto-accept: `packages/tui/src/permission-ui.ts:268-275` | yes; its fallback is a bare allow-once |
| Phone auto-accept: `permission-sheet.ts:265` | may be bare: allow-once |
| Detached relay: `packages/cli/src/relay-policy.ts:70` | **no**: allow-once |
| Editor auto-accept: `packages/cli/src/acp.ts:365` | **no**: allow-once |
| Broker defaults `allowAll` / `denyAll`: `packages/core/src/permission.ts:469,472` | **no**: allow / deny |
| **Editor's person: `acp-map.ts:1003-1007`** | **no, with `scope: "session"`** → fixed here |

`choice` is never set by a client surface. Only the gate side uses it:
`ask-choices.ts:128,154,172` declare it and the tools read it
(`packages/tools/src/desktop.ts:1408`).

The executor re-runs this check first: grep `allowed: (true|false)` and
`scope: "session"` under `*/src`. A producer missing from the table stops the
work and goes back to this plan.

### Preconditions

- **P1.** Every ask from a daemon reaches a surface with its options:
  `ask: action.ask` (`packages/client/src/remote-client.ts`, the `prompt` branch
  of `runPermissionActions`), built by `askViewOf`
  (`permission-router.ts:184-211`).
- **P2.** An explicit id goes through only if it is offered and drawable
  (`permission-router.ts:238-240`). It is the only way to a danger option.
- **P3. §7 trust bit:** a `value` is sent only with `hostDesktop`
  (`permission-router.ts:556-566`), and only the laptop's own wiring sets that
  bit (`connect.ts:340`, `daemon-dial.ts:205`, `local-runtime.ts:2091`). The
  check stays exactly where it is.
- **P4. The laptop's allowlist floor (parent D5):** `autoApproves` reads `kind`
  (`core/src/permission.ts:586-618`), and the router sets it from the TOOL
  name, never from the wire's `kind`. This stays.
- **P5.** The daemon checks a `value` against the field's bounds and looks the
  answer up by id (`daemon/src/permission-map.ts:194-210`).
- **P6.** An editor's hooks-trust ask has no session and is declined before any
  frame is built (`acp.ts:340-350`). Every ask an editor draws is a daemon's.

### Design

**1. One tool → kind table (core).** New `packages/core/src/ask-kind.ts`:

```ts
/** The laptop's own floor (generic-ask D5): these tools' asks are always a person's. */
export function kindOfTool(tool: string): PermissionKind | undefined
```

It covers the seven tools the router names today, via a `Map` so a tool called
`constructor` is not a hit. The router and `external/asks.ts` both call it
(`asks.ts`: not the task's own → no kind, as today; otherwise
`kindOfTool(u.tool) ?? "tool"`). It never reads `update.kind`.

**2. `toPermissionRequest` loses its per-tool branches.**
- `kind` comes from `kindOfTool`. `browserHard` stays, for a browser ask only.
- `appSync`, `desktopLease`, `desktopLeaseMinutes` and `desktopSession` are no
  longer rebuilt, and the `hostDesktop` parameter goes.
- `human`, `suggestion` and `reply` are unchanged.
- In core, `desktopLeaseMinutes` is deleted from `PermissionRequest`. The other
  three stay: the requester sets them and `standardOptions` reads them. Their
  comments stop describing the client.

**3. The field, generic.**
- `AskView` (process-internal, never on the wire) gains `fieldEditable?: true`:
  «this laptop lets the person change an option's number».
- `askViewOf` sets it only when `hostDesktop` is true AND every offered field is
  well formed: integers, `0 <= min <= default <= max <= 9999`.
- The option keeps its `field` either way. Stripping it would turn a field
  option into a plain one for `quickOf`.
- Core gets one parser, in `ask-choices.ts`:
  - `parseFieldValue(field, text): number | null`: digits only, no longer than
    `max`'s digits, inside the bounds;
  - `fieldDigits(field)`: how many digits may be typed.
- `parseLeaseMinutes(text)` becomes `parseFieldValue(LEASE_MINUTES_FIELD, text)`,
  one rule. It stays for the phone's «+N min» control.
- `PermissionResponse.leaseMinutes` is renamed `value` (S1's OD4 debt): set by
  the surfaces, read by the router, set by the daemon's `responseFor`, read by
  the desktop gate (`tools/src/desktop.ts:1411-1413`). The tool's own
  `leaseMinutes` variables after the gate keep their name.

**4. The surfaces read the field, not the kind flags.**
- **TUI:**
  - `AskSource` carries `fieldEditable` from the view; `askMenu` uses it
    instead of `req.desktopLeaseMinutes`.
  - The row's default, unit and digit limit come from `option.field`.
  - `AskMenu` gains `field?` (the first safe allow's field). `permissionCaption`
    takes the menu instead of the two flags. Both callers already hold the menu
    (`app-layout.ts:528`, `PermissionPrompt.tsx:81`), so the row count and the
    paint stay equal.
- **Phone:**
  - `leaseFieldOffered` is deleted. `fieldDrawn` = `view.fieldEditable` and a
    safe option with a field.
  - The prefilled text, the bounds and the digit limit come from that field.
- **Captions keep the owner's words** («10 min = only this window, only this
  turn…», «Type 1–240 min.»), drawn only for a `desktop_action` whose options
  carry a field. The numbers and unit come from the field; the unit is
  sanitized like any label.

**5. The router's permanent rule.** `optionFor` becomes:
- `optionId` set → that option, if offered and drawable (unchanged);
- no id, but `choice` or `scope: "session"` set on an allow → nothing
  (`unoffered`). It is never turned into another approval;
- no id, refusal with words → the safe reply option;
- no id otherwise → `quickOf` of the role.

This is parent D5/D6's rule for a surface that draws nothing (auto-accept, the
relay, a notification's Reply, a broker default), so its comment stops saying
TEMPORARY. `CHOICE_OPTION`, `CHOICE_IDS` and the four core option-id imports go.
`intentOf` names `optionId`, else `allow` / `deny`.

**6. The editor draws the ask's own options (`acp-map.ts`, `acp.ts`).**
- `PERMISSION_OPTIONS` is deleted. `editorOptions(view)` maps each safe option,
  with its own id and the daemon's words (`untrustedText`, at most 80
  characters, duplicates numbered):

  | Option | ACP `kind` |
  |---|---|
  | allow | `allow_once` |
  | allow + lasting | `allow_always` |
  | deny | `reject_once` |
  | deny + lasting | `reject_always` |
  | reply | not drawn: ACP's permission dialog has no text field |
  | danger | not drawn: it has no second step (OD3) |

- The quick allow is listed first, then the daemon's order. An editor that picks
  «the first `allow_once`» by itself then gets the narrow answer.
- `permissionOutcome(view, response)`:
  - `cancelled` → `DISMISSED`, as today;
  - an id we listed → `{allowed, scope: "once" on an allow, optionId}` by role;
  - any other id → `{allowed: false}`, as today's `default` branch.
- **Nothing to list** → no frame; one stderr line says to answer on another
  device; `DISMISSED`. The ask stays pending daemon-side.
- **Something left out because it is risky** → one stderr line says so. The
  drawn options stay answerable.
- **No view** (cannot happen, P1 and P6) → declined aloud, like an unknown
  session.

#### Orchestrator decisions

The owner delegated the details; each pick is the recommended one. None weakens
an AGENTS §7 rule: the `hostDesktop` gate, the tool-name floor and the single
broker stay where they are.

- **OD1 — the editor is in this slice.** It is an old label table, which is what
  S5 removes, and the derivation cannot go while it stands.
- **OD2 — a bare answer keeps a meaning** (Design 5). Requiring an id everywhere
  would make the relay and the broker defaults read options only to say «the
  quick one», which the router already computes.
- **OD3 — an editor does not draw a danger option.** This is today's behaviour
  (the derivation never reaches one), so nothing is taken away. Q1's variant A
  needs a second step that ACP's dialog does not have. Approving a risky ask
  from an editor, for example through a second dialog, would be a new feature
  for the owner to decide.
- **OD4 — no shared phone/TUI layout classifier** (S4's OD1 debt). The shared
  truths are already shared (`quickOf`, `drawable`, `AskView`, now
  `parseFieldValue`). What remains is placement, which differs by design.
- **OD5 — internal names that say «lease minutes» stay** (the phone's
  `setLeaseMinutes` and `SheetState.leaseMinutes`, the TUI's `"minutes"` mode).
  Renaming them is churn with no behaviour.
- **OD6 — no protocol note.** No schema, field or method changes: `value` is
  already the wire's name, and `fieldEditable` is process-internal.

### Files

In dependency order:

1. `packages/core/src/ask-kind.ts` (new) and `index.ts`; `permission.ts`
   (`value`, `desktopLeaseMinutes` removed, `AskView.fieldEditable`, comments);
   `ask-choices.ts` (`parseFieldValue`, `fieldDigits`); `desktop-lease.ts`
   (`parseLeaseMinutes`).
2. `packages/daemon/src/permission-map.ts` (`responseFor`);
   `packages/daemon/src/external/asks.ts` (`askOf`).
3. `packages/tools/src/desktop.ts` (the gate reads `answer.value`).
4. `packages/cli/src/acp-map.ts`, `packages/cli/src/acp.ts`. **Before** step 5,
   so no commit leaves the editor's session button dead.
5. `packages/client/src/permission-router.ts`.
6. `packages/tui/src/ask-menu.ts`, `permission-reply.ts`, `permission-ui.ts`,
   `app-layout.ts`, `components/PermissionPrompt.tsx`.
7. `apps/mobile/src/permission-sheet.ts`, `ask-card.ts`.
8. `changelog.d/generic-ask-cleanup.changed.md`:
   `- **Editors show each approval's own options.** With \`tentacle acp\`, an approval lists the same choices and words as the phone and the terminal, instead of a fixed «Allow once / Allow for this session / Deny»; a choice the ask did not offer can no longer leave the turn waiting.`

### Failure modes

The parent's table holds. Specific to this slice:

| Case | How it converges |
|---|---|
| A producer of id-less `scope: "session"` / `choice` was missed | `unoffered`: reported through `onError`, nothing sent, never another approval. The producer grep and the router tests catch it before merge. |
| An editor returns an id it was not shown | A plain refusal, as today. |
| An editor gets an ask with only a danger allow | It shows «Deny»; stderr says a risky choice needs another device. |
| An editor gets a remote agent's question | It shows «Skip» only (today: an «Allow once» that skipped). Answering needs text, on another device. |
| Nothing drawable in an editor | No frame, a stderr line, `DISMISSED`; the ask stays pending for another client. |
| The ask is answered elsewhere while the editor's dialog is open | Unchanged: the request is cancelled and `DISMISSED` is returned (`acp.ts:382-386`). |
| A pod's client with a field option | `fieldEditable` is unset: the fixed row, and the router drops any `value` (P3). Two independent checks. |
| A malformed field (min > max, not integers, huge) | Not editable: the fixed row, no `value`, the daemon's default. |
| A number outside the bounds | The surface does not send; a forged one is left off by the router, as today. |
| Version skew | None: the wire does not change. |

### Tests

Red first, on the property's own assertion.

**Journey (AGENTS §8): editor → daemon → phone.** *The agent asks to share a
container's port in a session open in an editor and on a second device → the
editor shows the daemon's own choices → the person picks «Share PUBLICLY» in the
editor → the tool gets exactly that answer and the other device's ask closes.*

New `packages/cli/test/generic-ask-cleanup-journey.test.ts`, on the existing
`startAcpRig` (real `SessionHost`, real adapter) and `secondClient`
(`acp-rig.ts:200`). The tool is a fake that raises a `container_share` ask and
records the response.

1. The editor's frame lists `share_link`, `share_public`, `reject_once`, with
   the daemon's words. **Red today:** `once`, `session`, `deny`.
2. The editor picks `share_public` → the tool receives
   `{allowed: true, scope: "once", choice: "public"}`, and the turn ends.
3. The second client's broker sees its request aborted; it sends nothing.
4. Second case, the parent's danger set (deny, reply, one danger allow) with
   auto-accept ON: nobody answers automatically, the editor's frame has no
   danger option, and the second client confirms it by id → the tool gets
   `{allowed: true, scope: "once"}`.

Cross-cutting rules it crosses: single broker, auto-accept, first answer wins.

Mutations, each alone, then reverted: `editorOptions` also lists danger → red at
4; `permissionOutcome` drops the `optionId` → red at 2.

**Unit:**
- `cli/test/acp-map.test.ts`: replaces «the three permission options». Every
  standard set → ids, words, ACP kinds; quick allow first when the daemon lists
  it last; reply and danger left out; hostile labels cleaned, bounded, numbered;
  an unknown id → refusal; `cancelled` → `DISMISSED`; nothing to list.
- `cli/test/acp-rig.ts`: `allowOnce` answers `allow_once`.
- `client/test/permission-router-generic.test.ts`: a bare allow / deny / refusal
  with words; a bare `scope: "session"` and each bare `choice` → `unoffered`;
  `fieldEditable` only with `hostDesktop` and a well-formed field.
- `client/test/remote-client-answer.test.ts:698-760`: the pod / laptop pair now
  reads `ask.fieldEditable` and answers by id with `value`. Its mutations stay:
  drop the router's `hostDesktop` guard → the pod case is red.
- `core/test/ask-kind.test.ts` (new): the seven tools; an ordinary tool and
  `constructor` → `undefined`; for every mapped kind `autoApproves` is false
  (the floor). Mutation: drop one row → red.
- `core/test/ask-choices.test.ts`: `parseFieldValue` (empty, 0, min, max,
  max + 1, non-digits, a field with other bounds) and parity with
  `parseLeaseMinutes`.
- TUI `ask-menu`, `desktop-action-choices`, `permission-reply`; phone
  `permission-sheet-desktop`: the same expectations as today, built from a view
  with `fieldEditable`. Plus one field that is not the lease (5..30, default 15,
  `sec`), to prove it is generic. The TUI caption's row count equals its paint.

Existing client tests that send a bare `choice` or `scope: "session"` move to
`optionId`. **Each keeps its assertion on what is sent:** a test that only
passes after its expected frame is changed is a finding, not a migration.

**Must stay green untouched:** the four journeys of S1–S4
(`packages/daemon/test/generic-ask-{journey,quick-journey,phone-journey}.test.ts`,
`packages/tui/test/generic-ask-tui-journey.test.tsx`). The one allowed edit is
`leaseMinutes` → `value`.

**Done means:**
- `rg "desktopLeaseMinutes|PERMISSION_OPTIONS|CHOICE_OPTION|leaseFieldOffered"`
  over `packages/*/src apps/*/src` is empty;
- `rg "DESKTOP_SESSION_ALLOW_NAME|APP_SYNC_OPTION|DESKTOP_LEASE_OPTION|SHARE_PUBLIC_OPTION"`
  over `packages/client packages/tui/src packages/cli/src apps/*/src` is empty;
- `bun run check` is green.

**Live use** (AGENTS §10): one ordinary ask answered in a real editor through
`tentacle acp`, and one desktop ask whose minutes are changed in the TUI. Not
reachable by the agent: the task stays in `execution` until the owner does it.
The phone change ships with the next build, after its simulator sweep.

## Execution

*— claude-sonnet-5-5, 2026-12-18*

**Load-bearing check: holds.** The producer grep found no answer outside the
plan's table; the other hits are gate results or options declared by a
requester.

**Repro on the base commit** (`acp-drops.ts`, ids only):
`press session -> unoffered allow_always held: 0` on `container_share`.

**Red first:** the new journey failed on its own assertion (the editor listed
`once, session, deny`): `0 pass, 2 fail`. Now `2 pass`.

**As built,** in the Files order 1–8. Steps 1–3 core, daemon, tools; 4 editor;
5 router; 6 TUI; 7 phone; 8 changelog. No wire or schema change.

**Drift from Implementation:**
- `askViewOf` sets `fieldEditable` only when at least one field is offered.
- The `unoffered` report for a bare deny now names `deny`, not `reject_once`
  (Design 5's `intentOf`); one router assertion follows. No sent frame changed.
- The d4b «flags come from the offered options» tests and the `appSync`
  assertion were replaced: those flags are no longer rebuilt.
- The second «Done means» grep is empty over every `src`; a client test still
  imports `DESKTOP_LEASE_OPTION`, as before this slice.
- `apps/mobile/src/ui/AskCard.tsx` is not in Files and is unchanged: its
  accessibility label still says «1 to 240», `maxLength` 3. The digit limit is
  applied from the field by `setLeaseMinutes`.
- The four S1–S4 journeys pass with no edit.
- Setup: the worktree had no `apps/mobile/node_modules`
  (`bun install --frozen-lockfile`, lockfile unchanged).

**Mutations,** each alone, then reverted:

| Mutation | Red |
|---|---|
| `editorOptions` also lists danger | journey: danger-only case |
| `permissionOutcome` drops `optionId` | journey: «Share PUBLICLY» case |
| router drops the `hostDesktop` guard | `remote-client-answer`: the pod case |
| `kindOfTool` loses `container_share` | `ask-kind` |

**Tests** (the directories touched, parallel): core + daemon + tools + cli
10224 pass, 15 skip, 0 fail; tui 3844 pass; client 1213 pass; apps/mobile 7119
pass. Biome over the changed packages: clean. **Not run here:** `bun run check`
(typecheck included), the simulator gate.

**Not done:** the live use (one ask in a real editor, one desktop ask with
changed minutes in the TUI) needs the owner; the task stays in `execution`.

### Merge of main (`fix/desktop-ask-buttons`, `1136a5ab6`)

*— claude-opus-5-5, 2026-12-18*

Drift: four files conflicted. Each resolution is mechanical; no design choice.

- `packages/client/src/permission-router.ts` (imports, `toPermissionRequest`): this
  branch's side. Main only dropped the name-derived `desktopSession` branch there,
  and this slice drops every rebuilt flag.
- `packages/client/test/desktop-action-permission.test.ts`: this branch's side. Main's
  `desktopLease` cases test a flag no client rebuilds any more.
- `packages/core/src/permission.ts` (the `desktopLease` comment): both. Set iff the
  decision `grants` and `remember`s nothing; read by `standardOptions`.
- `packages/core/test/ask-choices.test.ts` (imports): both.

Main's three options (Deny · Allow once · «Allow for this session») come through
unchanged as declared options: `desktop_session` is `lasting`, so never quick, and
the gate remembers only on its `scope: "session"`.

## Review

*— claude-opus-5-5, 2026-12-18* (fresh context; same model as the planner, not
the executor)

**Verdict: PASS.** No HIGH or MEDIUM finding.

**Gate:** `bun run test` 28403 pass, 24 skip, 0 fail; typecheck and lint clean.
Simulator (iOS 26): `08-permission` and `51-desktop-control` pass, «GATE PASS —
2 passed, 0 failed, 0 known-bug, 0 quarantined (of 2; 200 s)». No flow types
other minutes: that part is covered by unit tests only. The live use in
Execution is still open (owner).

**Premises** (all TRUE): the editor's fixed table and its bare
`scope: "session"` on `main`; the producer table (grep re-run, no other bare
`session` / `choice` producer reaches the router); `hostDesktop` is set only by
the laptop's own wiring and the phone's daemon link, never by the web client or
a pod; a push carries no reply option.

**Mutations:** 13, each alone, all red, tree clean after. Editor: danger listed,
id dropped, quick not first. Router: `value` without `hostDesktop`,
`fieldEditable` without `hostDesktop`, malformed field editable, bare
`session` / `choice` turned into the quick allow. Core: kind row dropped, `max`
ignored. Daemon and tool: `value` dropped. TUI and phone: `fieldEditable`
ignored.

**Attacks that found nothing:**
- A pod forging a number: two independent checks (view and router), each red alone.
- Auto-accept in an editor on an ask with no quick allow: the router marks it
  `human` (`permission-router.ts:297`), so it is never answered with a bare
  allow that selects nothing.
- An editor returning an id it was not shown (reply, danger): a plain refusal.
- The wire's `kind` cannot lower the floor: the kind comes from the tool name.
- Migrated tests: sent frames unchanged; only the `unoffered` label moved.
- Privacy: no address, user name, host or key path in the diff.

**LOW:** `apps/mobile/src/ui/AskCard.tsx:231,233` still fixes «1 to 240» and
three digits. Right for the only field today; wrong for a future one.

**Executor:** followed the plan; the drift it lists is accurate.
