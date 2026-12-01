# feat/desktop-control-d4b — desktop asks: Deny · Allow once · Allow 10 min

> **Status:** implementation (APPROVED — orchestrator decisions below; no owner question)
> **Branch:** `feat/desktop-control-d4b`
> **Type:** feat · **Size:** M · **Blast:** load-bearing · **Suited:** Opus plan · strong-model exec (Opus or Sonnet; load-bearing, AGENTS §10) · mandatory fresh-context Opus review (§7 single broker + lease invariants)
> **Changelog:** `changelog.d/desktop-control-d4b.changed.md` — `- **Desktop control: «Allow once» or «Allow 10 min».** When tentacle asks to act on a window of your computer, «Allow once» now allows only that one action; «Allow 10 min» lends the window for up to ten minutes of this turn, as before. Asks that are never covered by the 10 minutes (paste, copy, close, quit, …) offer only Deny and Allow once — on the phone and in the terminal.`

## Context

*— claude-opus-5-5, 2026-12-01*

**Owner decision (30/11 23:10, mockups `.tentacle/mockups/desktop-phone/` shots 1b + 1c):**
a desktop-control ask that `grants: true` gets THREE answers, on the phone AND
in the PC TUI: **Deny · Allow once** (this action only, NO lease) **· Allow 10
min** (opens the lease, as today). A «hard» ask (`grants: false`: the D3 O10
chords paste/copy/close/hide/quit/logout, and every other hard rule) shows only
**Deny · Allow once** (frame 1c). Caption under the buttons (1b): «10 min = only
this window, only this turn. Stop it from here or the PC.» The owner is
colour-blind: the primary button is told apart by FILL, not hue alone.

**Problem.** Today every approval of a grant ask opens the lease: the daemon
offers only `allow_once` / `reject_once` for any `desktop_action`
(`packages/daemon/src/permission-map.ts:48-53`, via `onceOnlyAsk`,
`packages/core/src/permission.ts:502-511`), and the tool opens a lease whenever
the decision `grants` and the answer is an approval
(`packages/tools/src/desktop.ts:612-615`). A person who wants "just this
keystroke" has no way to say it.

**Repro** (`.tentacle/tmp/desktop-control-d4b/repro.ts`, run from the worktree
root, 2026-12-01, on `main` 307a6716):

```ts
// Repro (feat d4b): what a desktop grant ask offers today, and what allow_once does.
import { decideDesktopAction, desktopAskRequest, grantLease } from "@tentacle/core";
import {
  outcomeToResponse,
  permissionOptions,
} from "../../worktrees/desktop-control-d4b/packages/daemon/src/permission-map.ts";

const notes = { app: "Notes", id: "w1", title: "Notes" };
const ctx = { sessionId: "s", turnId: "t1", now: 1_000, neverCapture: [] };
const actions = [
  { op: "type", window: notes },
  { op: "keys", window: notes, hard: true },
] as const;
for (const action of actions) {
  const d = decideDesktopAction(null, action as never, ctx);
  if (d.verdict !== "ask") throw new Error("expected ask");
  const req = desktopAskRequest(d, action as never);
  console.log(JSON.stringify({ hard: d.hard, grants: d.grants, title: req.title,
    options: permissionOptions(req).map((o) => o.optionId) }));
}
const typeAction = { op: "type", window: notes } as const;
const d = decideDesktopAction(null, typeAction, ctx);
console.log("allow_once ->", JSON.stringify(outcomeToResponse({ outcome: "selected", optionId: "allow_once" })),
  "-> armFor opens a lease (grantLease non-null):", grantLease(d, typeAction, ctx) !== null);
```

```
{"hard":false,"grants":true,"title":"Type into “Notes” — control this window for up to 10 minutes, this turn only","options":["allow_once","reject_once"]}
{"hard":true,"grants":false,"title":"Press keys in “Notes” — asked every time: that key chord","options":["allow_once","reject_once"]}
allow_once -> {"allowed":true,"scope":"once"} -> armFor opens a lease (grantLease non-null): true
```

Same two options for both asks; the grant ask's only approval opens the lease.

**Out of scope.** D4's O8 (a lease ends when the granting device detaches,
`docs/feat/desktop-control-d4.md:205-212`) was also labelled "d4b" there; the
TODO item and the owner decision scope THIS task to the three answers. O8 needs
the answering principal threaded through the broker — a separate load-bearing
change; the orchestrator should track it under its own slug.

## Implementation

*— claude-opus-5-5, 2026-12-01*

### Load-bearing assumption

**The person's chosen option reaches the tool's `gate` intact through the ONE
broker, so the tool can tell «Allow once» from «Allow 10 min» without any new
approval path.** Proven by the `container_share` precedent, which already
carries a two-approval choice end to end:
- the daemon offers per-kind option ids (`permission-map.ts:34-43`) and maps the
  selected id back to a `PermissionResponse` with `choice`
  (`permission-map.ts:178-197`);
- the daemon accepts only an OFFERED id (`packages/daemon/src/hosted-session.ts:1802-1806`
  records `offered`; `:2050` refuses any other) and hands `outcomeToResponse(outcome)`
  to the asking tool (`hosted-session.ts:1774-1775`);
- the client turns a surface's `choice` into that option id and refuses an
  unoffered one (`packages/client/src/permission-router.ts:344-351`);
- the tool reads `answer.choice` (`packages/tools/src/container-share.ts:117-118`);
- `PermissionResponse.choice` exists today (`packages/core/src/permission.ts:206-211`).

### Preconditions

- **Single broker (§7).** The desktop tool asks through the `ask` requester it is
  handed (`desktop.ts:514-519`); nothing here touches broker construction or
  `runEngineTui`. Every surface answers through the client router's one
  `decide` (`permission-router.ts:320-382`), used by the prompt (`answered`,
  `:243-250`) and by notifications (`answerById`, `:286-311`).
- **Only one lease opener.** `leases.open` is called only from `armFor`
  (`desktop.ts:612-615`); `DesktopLeases.open` → `grantLease`
  (`packages/tools/src/desktop-leases.ts:192-218`), which returns null unless
  `grants` (`packages/core/src/desktop-lease.ts:243-245`). A lease is EXTENDED
  only by `extendLease` from a person's channel (`desktop-lease.ts:277-304`),
  never on an approval path.
- **The non-lease path exists.** An approved ask that opens no lease arms a
  window-scoped ONE-SHOT token (`desktop.ts:616-622`, `DESKTOP_ONCE_MS = 60_000`
  at `:114`), disarmed after the op (`done`, `:630-632`). «Allow once» reuses it.
- **`grants` is the only switch.** Every hard rule returns `grants: false`
  (`desktop-lease.ts:182-218`, `:229-232`); only rule 9 grants (`:233-234`).
  The tool further downgrades `grants` when there is no turn id or no lease
  store (`desktop.ts:508-509`).
- **Desktop asks are owner-only and never auto-answered**:
  `EXTERNAL_ANSWER.desktop_action = "owner-only"` (`permission.ts:185-187`),
  excluded from `autoApproves` (`permission.ts:471-473`); an external caller
  never sees one (`packages/daemon/src/external/asks.ts:90-91`).
- **Lock-screen surfaces cannot pick the lease.** The Live Activity's Approve is
  the FIRST `allow_once`-kind option (`apps/mobile/src/la-render.ts:124-139`); a
  notification's Approve sends `{allowed:true, scope:"once"}` with no choice
  (`apps/mobile/src/notification-action.ts:331-337`) → `allow_once` in `decide`.
- **The client rebuilds a request from an allowlist** (`permission-router.ts:148-190`);
  a planted `lease` field never survives (`packages/client/test/desktop-action-permission.test.ts:34-46`).
- **No on-disk change.** The sidecar's pending ask keeps no options
  (`packages/daemon/src/daemon-state-file.ts:277-286`); a reloaded turn re-runs
  and re-asks.
- **TUI primary is not hue-only:** the selected row has the pointer glyph and
  bold (`packages/tui/src/components/PermissionPrompt.tsx:94-101`). **Phone:**
  the allow capsule is `accentFill` with `onAccent` text vs `fill` with `label`
  text (`apps/mobile/src/ui/AskCard.tsx:162-172`) — a fill difference; but the
  decision "which is primary" is in the component today (`allow = optionId !==
  "reject_once"`, `:150`), which would make BOTH allow buttons primary.

### Design

One new option id, one new response choice, one process-internal request flag;
every surface keeps its one existing path.

1. **Protocol:** `DESKTOP_LEASE_OPTION = "desktop_lease"` in
   `packages/protocol/src/desktop.ts` (exported via `index.ts:42`), wire kind
   `allow_once` (like `SHARE_PUBLIC_OPTION`, `preview.ts:15-22`): the lease is
   turn-bound, never a session rule. **Breaking (a changed meaning):** `allow_once`
   on a desktop grant ask used to open the lease; now it never does. An OLD
   daemon + NEW client would show «Allow once» while the daemon opens a 10-min
   lease — the unsafe direction. So a `protocol.d/desktop-control-d4b.md` note
   (AGENTS §7; never edit `PROTOCOL_VERSION`), and mixed versions fail at
   `initialize`. No compat shim (pre-public).
2. **Core:** `PermissionRequest.desktopLease?: true` — process-internal, never on
   the wire: "this `desktop_action` ask offers the 10-minute lease". Set by
   `desktopAskRequest` iff `decision.grants` (daemon side), and by
   `toPermissionRequest` iff `tool === DESKTOP_ACTION_TOOL` AND the update's
   `options` contain `DESKTOP_LEASE_OPTION` (client side) — the offered option is
   the one source of truth. `PermissionResponse.choice` widens to
   `"public" | "lease"`. The grant ask's title drops the «control this window
   for up to 10 minutes» clause (now it is one of two approvals): `${base}`; the
   hard title is unchanged (`— asked every time: <reason>`).
3. **Daemon (`permission-map.ts`):** a `desktop_action` branch BEFORE
   `onceOnlyAsk`: `[allow_once «Allow once», desktop_lease «Allow 10 min»
   (only if req.desktopLease), reject_once «Deny»]`. `allow_once` stays FIRST so
   the Live Activity's Approve is always the narrow one.
   `outcomeToResponse(desktop_lease) = {allowed:true, scope:"once", choice:"lease"}`.
4. **Tool (`desktop.ts`):** `gate` returns, on an approval, whether a lease was
   chosen: `lease = askable.grants && answer.choice === "lease"` (defence in
   depth: a `lease` choice on a non-grant ask opens nothing). `targetOf` carries
   it in `Targeted`; `armFor` opens the lease ONLY when that flag is true, else
   the existing one-shot. The non-`targetOf` callers (`:723-726`, `:1145-1157`,
   `:1217-1223`) are hard asks: they pass `false`.
5. **Client router (`decide`):** `if (update.tool === DESKTOP_ACTION_TOOL &&
   response.allowed && response.choice === "lease") optionId = DESKTOP_LEASE_OPTION`;
   the existing unoffered check then refuses it on a hard ask (nothing sent).
   Any other approval (no choice, `public`) stays `allow_once` — the narrow one.
6. **TUI (`permission-ui.ts`, pure):** a `desktop_action` branch in
   `buildPermissionChoices`: `Allow once` (row 0, pre-selected) · `Allow 10 min`
   (`choice:"lease"`, only with `desktopLease`) · `Deny` · reply row. A pure
   `permissionCaption(req)` → the caption string or null. `PermissionPrompt`
   renders it as one dim `wrap="truncate-end"` row under the options (not in
   reply mode); `permissionPromptRows` gets a `captionRow` flag and
   `app-layout.ts:441-449` passes it. Quick keys are unchanged: `y` = Allow
   once; `a` does nothing on a lease ask (its row 1 has a `choice`,
   `permission-reply.ts:171-176`) — the lease is chosen only by arrow + Enter.
7. **Phone (pure `permission-sheet.ts` + `ask-card.ts`):** `SheetOptionId` gains
   `"desktop_lease"`; a `desktop_action` branch in `sheetOptions`;
   `responseFor("desktop_lease") = {allowed:true, scope:"once", choice:"lease"}`.
   `askCard` builds desktop actions `Deny · Allow once · Allow 10 min` (left to
   right, 1b), adds `AskAction.primary` (exactly one: the LAST action; Deny never)
   and `caption: string | null`. `AskCard.tsx` reads `action.primary` instead of
   deciding it, and renders the caption as a footnote under the actions.

#### Orchestrator decisions

(Owner delegated the details; none weakens a §7 trust rule.)

- **D1 — wire shape:** a new option id + `choice:"lease"`, the `container_share`
  pattern; rejected alternatives: a new update field (more wire) or overloading
  `allow_always` (it means "session rule" to every generic consumer).
- **D2 — breaking, with a `protocol.d` note** (the meaning of `allow_once`
  narrows; skew would mislabel a lease as «Allow once»).
- **D3 — TUI order:** Allow once · Allow 10 min · Deny, Allow once pre-selected —
  the TUI's approve-first convention, and Enter (the reflex) is the narrow
  answer, as the secret link is for shares. The phone row is the owner's 1b
  order. The lease has no quick key.
- **D4 — TUI caption:** «10 min = only this window, only this turn. Stop it from
  the PC.» The TUI has no Stop (D4 O9, `desktop-control-d4.md:213-215`), so
  «from here» would be false there. The phone uses the owner's text verbatim
  (its banner has Stop).
- **D5 — no 1c caption:** a hard ask's title already says «asked every time:
  <reason>»; frame 1c's two buttons are honoured.
- **D6 — Safari in the mockups:** 1b shows three buttons on Safari, but a browser
  window is always a hard ask (rule 5, `desktop-lease.ts:195-198`). Rule 5 stands
  (changing it would weaken a D0 trust rule); a real Safari ask shows 1c's two
  buttons. Noted for the owner's device test.

### Files

In dependency order:
1. `packages/protocol/src/desktop.ts` — `DESKTOP_LEASE_OPTION`. `protocol.d/desktop-control-d4b.md` (new).
2. `packages/core/src/permission.ts` — `desktopLease?`, `choice` widened. `packages/core/src/desktop-lease.ts` — `desktopAskRequest` flag + grant title; header comment.
3. `packages/daemon/src/permission-map.ts` — desktop branch, `outcomeToResponse`.
4. `packages/tools/src/desktop.ts` — `gate` / `Targeted` / `armFor`.
5. `packages/client/src/permission-router.ts` — `toPermissionRequest` flag, `decide` mapping.
6. `packages/tui/src/permission-ui.ts`, `packages/tui/src/components/PermissionPrompt.tsx`, `packages/tui/src/app-layout.ts`.
7. `apps/mobile/src/permission-sheet.ts`, `apps/mobile/src/ask-card.ts`, `apps/mobile/src/ui/AskCard.tsx`.
8. `changelog.d/desktop-control-d4b.changed.md`.

### Failure modes

- **Hard ask answered «lease»** (forged frame, buggy surface): client → `unoffered`,
  nothing sent; daemon → refused (`hosted-session.ts:2050`); tool → no lease
  (`askable.grants` false). Three independent stops.
- **No turn id / no lease store:** `grantable` false (`desktop.ts:508`) → no
  `desktopLease` → two buttons; the title promises nothing.
- **Allow once then the next action:** no lease → rule 9 asks again (three
  buttons). Intended; the one-shot is disarmed after the op either way.
- **Lease arm fails (`busy`, another session):** unchanged — `open` throws,
  nothing stored (`desktop-leases.ts:199-207`).
- **Notification / Live Activity approve:** always `allow_once` (order pinned) —
  never a lease from the lock screen.
- **Answered elsewhere / withdrawn / dismissed:** unchanged router paths; a
  dismissed prompt sends nothing (`permission-router.ts:323-325`).
- **Pod-originated desktop ask:** a pod may offer `desktop_lease`; the laptop
  shows the third button only for `tool === desktop_action` and sends back an
  option id. The lease is the ASKING daemon's in-memory, turn-bound, ≤ 10 min
  state; the laptop records nothing, so no lasting approval is created on the
  laptop (§7). Pods have no desktop helper anyway (the link is probed locally,
  `packages/cli/src/serve.ts:673-680`, `worker.ts:454-458`).
- **Version skew:** refused at `initialize` by the bump (D2).
- **Narrow terminal:** the caption row truncates (`truncate-end`), so the row
  count stays exact.

### Tests

Red before green on the property; mutation notes per test.
- `packages/core/test/desktop-lease.test.ts`: a grant ask's request has
  `desktopLease: true` and a title without «10 minutes»; a hard ask (O10 chord,
  password, browser, another window) has none. Red today (field absent).
- `packages/daemon/test/desktop-permission-map.test.ts`: grant →
  `["allow_once","desktop_lease","reject_once"]` (order pinned: mutation "lease
  first" → red); hard → `["allow_once","reject_once"]`;
  `outcomeToResponse(desktop_lease)` → `choice:"lease"`; `allow_once` → no choice.
- `packages/tools/test/desktop-actions.test.ts` (harness answers per request;
  default picks the lease when offered, so the D3 lease tests keep their meaning):
  **Allow once types once on a one-shot token, opens NO lease (no `kind:"lease"`
  arm, no lease notice) and the next action asks again** — red today
  (mutation: drop the `choice` check in `armFor` → red); `choice:"lease"` →
  lease, next action unasked; `choice:"lease"` on a hard ask → no lease (the
  property is pinned; `gate`'s `askable.grants` guard is redundant defence in
  depth — see Review 2 and `### Fix round 1`); no turn id → no `desktopLease`.
- `packages/client/test/desktop-action-permission.test.ts`: `desktopLease` iff
  desktop tool AND option offered (not for another tool offering it; not from a
  planted field); `decide`: `choice:"lease"` → `desktop_lease`; on a hard ask →
  `unoffered`, nothing sent; `{allowed, once}` and `answerById` approve →
  `allow_once`.
- `packages/daemon/test/` (new, modelled on `desktop-lease-rpc.test.ts`): through
  a real `Connection` + `SessionHost`, a raw `resolve_permission` with
  `desktop_lease` reaches the asking tool as `choice:"lease"`; `allow_once`
  reaches it without; `desktop_lease` on a hard ask is refused.
- `packages/tui/test/desktop-action-choices.test.ts`: choices/labels/order for
  both asks; `a` on a lease ask answers nothing, `y` answers allow once without
  choice; `permissionCaption`. One ink-testing-library frame: the caption row is
  drawn and the dialog's height equals `permissionPromptRows(...)` (mutation:
  forget `captionRow` → red).
- `apps/mobile/test/permission-sheet-desktop.test.ts`: `sheetOptions`,
  `responseFor("desktop_lease")`, `askCard` actions `[reject_once, allow_once,
  desktop_lease]` with exactly one `primary` (the last) and the caption; hard
  ask: `[reject_once, allow_once]`, primary `allow_once`, no caption.
- Gate: `bun run check` (lint baseline clean). Simulator check of 1b/1c light +
  dark before the review (owner rule: pixels verified).

## Execution

*— claude-opus-5-5, 2026-12-01*

**As built, in the plan's dependency order.** No drift from Implementation except
the two additions called out below.

1. **Protocol.** `packages/protocol/src/desktop.ts` — `DESKTOP_LEASE_OPTION =
   "desktop_lease"` (wire kind `allow_once`, like `SHARE_PUBLIC_OPTION`),
   exported through `index.ts`'s `export *`. `protocol.d/desktop-control-d4b.md`
   written (`allow_once` on a desktop grant ask no longer opens the lease);
   `PROTOCOL_VERSION` untouched (AGENTS §7 — the orchestrator's
   `bun run protocol:bump` assigns the number at merge).
2. **Core.** `permission.ts` — `PermissionRequest.desktopLease?: true`
   (process-internal, documented as never on the wire) and
   `PermissionResponse.choice?: "public" | "lease"`. `desktop-lease.ts` —
   `desktopAskRequest` spreads the flag iff `decision.grants`; the grant title is
   `${base}` again (the «control this window for up to ten minutes» clause moved
   to the new button), the hard title unchanged.
3. **Daemon.** `permission-map.ts` — a `desktop_action` branch BEFORE
   `onceOnlyAsk`: `allow_once` «Allow once» · `DESKTOP_LEASE_OPTION` «Allow 10
   min» (only when `req.desktopLease === true`) · `reject_once` «Deny»;
   `outcomeToResponse(DESKTOP_LEASE_OPTION)` → `{allowed:true, scope:"once",
   choice:"lease"}`.
4. **Tool.** `tools/src/desktop.ts` — `gate` returns `{error}` | `{lease}` with
   `lease = askable.grants && answer.choice === "lease"`; `Targeted.lease`
   carries it (the local decision's own lease flag renamed `liveLease`);
   `armFor(ctx, action, decision, decided, window, lease)` opens a lease only
   when `decision.grants && lease && turnId`, else the one-shot; `armedFor` passes
   `t.lease`; the non-`targetOf` callers (launch, clipboard) pass `false` and read
   `"error" in gated`. The `desktop_type` description says «this ONE action, or
   lends that ONE window for up to 10 minutes».
5. **Client router.** `toPermissionRequest` sets `desktopLease: true` iff
   `update.tool === DESKTOP_ACTION_TOOL && update.options` contain the lease
   option; `decide` maps `allowed && choice === "lease"` → `desktop_lease`
   BEFORE the unoffered check (so a hard ask is still `unoffered`, nothing sent).
6. **TUI.** `permission-ui.ts` — the `desktop_action` branch in
   `buildPermissionChoices` (Allow once · Allow 10 min · Deny, reply row last)
   and the pure `permissionCaption(req)` (D4's sentence, `null` for a hard ask —
   D5). `PermissionPrompt.tsx` — `permissionPromptRows`' sixth parameter
   `captionRow`, and the caption drawn as ONE dim `wrap="truncate-end"` row under
   the options, never in reply mode; the component derives it from the same pure
   function the layout counts with (`permissionCaption(req)`, the existing
   single-decision pattern of `permissionView`/`permissionShowsCwd`), so
   `AppView.tsx` needed no new prop. `app-layout.ts:441-449` passes
   `permissionCaption(permission.pending) !== null`.
7. **Phone.** `permission-sheet.ts` — `SheetOptionId` gains `"desktop_lease"`, a
   `desktop_action` branch in `sheetOptions`, and
   `responseFor("desktop_lease") = {allowed:true, scope:"once", choice:"lease"}`.
   `ask-card.ts` — `AskAction` gains `primary` (exactly one, the LAST action,
   never Deny/Skip; the view-model decides it, so two approving buttons no longer
   both look primary) and the view gains `caption` (the owner's 1b text verbatim:
   «… Stop it from here or the PC.», `null` without the lease row).
   `ui/AskCard.tsx:150-172` reads `action.primary` and draws the caption as one
   footnote row (`testID="perm-caption"`); its header comment updated.
8. **Changelog.** `changelog.d/desktop-control-d4b.changed.md` — one bullet, the
   header's text verbatim. `CHANGELOG.md`/`TODO.md` untouched.

**Drift (2 additions, both from the code, not from taste).**
- A **layout** test was added to `packages/tui/test/app-layout.test.ts` (not in
  the plan's test list): the plan's `captionRow` mutation actually bites in
  `app-layout.ts`, which the component-level frame test cannot reach (it calls
  `permissionPromptRows` with `captionRow: true` explicitly). The new test drives
  `frameLayout` with the same three options twice, `desktopLease` on and off, and
  asserts `activeRows` differs by exactly 1. Without it, "app-layout forgets the
  flag" would have shipped green.
- Mobile's `apps/mobile/node_modules/@tentacle/{client,core,protocol}` did not
  exist in this worktree, so no mobile test could even import `@tentacle/client`.
  Three **gitignored** symlinks were added (nothing tracked) to run the pure
  suites: `mkdir -p apps/mobile/node_modules/@tentacle && ln -s
  ../../../../packages/{client,core,protocol} apps/mobile/node_modules/@tentacle/`.
  They are kept so the next reader can re-run the same files.

**Repro** (captured before the reset; `.tentacle/tmp/desktop-control-d4b/repro.ts`
in the main checkout, `bun repro.ts` from the repo root on the pre-fix code):
both a GRANT and a HARD desktop ask printed the daemon's option list as
`["allow_once","reject_once"]` (indistinguishable, so «just this once» had no
way to be said), and `armFor opens a lease on an approved grant ask: true` — an
approval always lent the window for 10 minutes.

**Mutations run (red shown before/independently of the green).**
- core: drop the `desktopLease` spread → 1 red; set it unconditionally → 2 red
  («hard ask offers none», «no hard ask offers the lease»).
- tools: `armFor` armed on any grant approval (dropping the `lease` flag) → 1
  red. The «lease choice on a hard ask» test is masked by THREE layered guards —
  `gate`'s `askable.grants`, `armFor`'s `decision.grants`, and core's
  `grantLease` — so it cannot be made red alone; the layered-guard note is in the
  test comment.
- TUI: `permissionPromptRows` ignoring `captionRow` → 1 red (8 vs 7 rows);
  `PermissionPrompt` not drawing the caption → 1 red; `app-layout.ts` not passing
  the flag → 1 red (delta 0, not 1).
- mobile: every action `primary: true` → 3 red; the `desktop_action` branch
  removed from `sheetOptions` → 4 red.
- daemon (new file): `outcomeToResponse(desktop_lease)` without the choice → 1
  red; the lease offered on every desktop ask (`req.desktopLease` check dropped)
  → 1 red (the hard ask grows a third option and stops refusing it).

**Verified (narrow, per file).** `bun test` on: `core/test/desktop-lease` 30,
`daemon/test/desktop-permission-map` 5, `daemon/test/desktop-lease-rpc` 6,
`daemon/test/desktop-lease-choice-rpc` 4 (new), `tools/test/desktop-actions` 35,
`client/test/desktop-action-permission` 9, `tui/test/desktop-action-choices` 12,
`tui/test/app-layout` 23, mobile `permission-sheet-desktop` 9 + `ask-card` 10 +
the 12 sheet-related mobile files 277. `bunx biome check` clean on all 20 changed
TS/TSX files: 6 of them needed the formatter (2 of mine — `ask-card.ts`,
`tui/test/app-layout.test.ts` — and 4 carried in from the earlier slices:
`tools/src/desktop.ts`, `client/src/permission-router.ts`, two test files); all
were `--write`-only, no semantic change, and their suites re-run green after.

**Not verified here.** (a) `apps/mobile/src/ui/AskCard.tsx` — the React Native
component cannot be rendered in this worktree (no `react-native`/`expo`
install, so `tsc -p apps/mobile` cannot even resolve its base config), so its
`action.primary` / `perm-caption` rows are type-checked only;
the pure view-model beneath it is fully tested. (b) The owner's pixels rule
(simulator, 1b/1c light + dark) is a device check the orchestrator/reviewer must
run. (c) `tsc`/the full gate were deliberately not run (orchestrator's). A narrow
probe, `tsc --noEmit -p packages/tui/tsconfig.json`, reports only pre-existing
artifacts of that per-package invocation (`@tentacle/protocol` has no `paths`
entry there) and nothing in the four touched TUI files.

### Gate follow-up (5 reds, all tests/generated, no production code)

*— deepseek, 2026-12-01*

The orchestrator's gate found five reds; none needed a source change — the
Implementation above is what they pin.

1. **Two stale d3b harnesses** (`packages/cli/test/desktop-actions-e2e.test.ts`,
   `packages/cli/test/desktop-tools-wiring.test.ts`) answered a grant ask with a
   bare `{allowed: true}` — the «Allow once» answer, which by design (Tools step
   4) now lends nothing, so the lease cases went red (2nd type re-asked, only 1
   arm, no `busy` for the other session, no change announced). Fixed exactly as
   the plan's Tools test note says a harness must answer: take the lease when it
   is offered (`req.desktopLease === true` → `choice: "lease"`), so those cases
   keep their D3 meaning. Red shown first, then green.
2. **One test read the helper's op log too early.** The `extend` event's re-arm
   is a second round trip (the fake helper delivers the person's +10 min on the
   first non-`arm` request), so `arms.length === 2` raced it: green alone, red in
   the file. Now polls that very line with the file's existing `until` (AGENTS
   §9 — never a fixed sleep).
3. **`tools/mockup-kit/generated/kit-data.json` was stale** — `apps/mobile/src/ui/
   AskCard.tsx` changed in this task, and the source-hash map is generated.
   Regenerated with `bun run mockup-kit` (one hash line; `tokens.css` /
   `tui-tokens.css` unchanged).

Green after the fix: `cli/test/desktop-actions-e2e` 7 (3 consecutive runs),
`cli/test/desktop-tools-wiring` 13, `scripts/test/mockup-kit` 42;
`bunx biome check` clean on both test files.

### Fix round 1

*— claude-opus-5-5, 2026-12-01* (fixing Review round 1)

**1 (HIGH) — mobile e2e flow 51, now on the d4b behaviour.** The flow answered a
grant ask with «Allow once», which by design opens NO lease, and then waited for
`desktop-banner`. Rewritten in four files:

- `apps/mobile/e2e/flows/51-desktop-control.yaml:100-107` — the ask now asserts ALL
  THREE rows and the caption (`perm-allow_once`, `perm-desktop_lease`,
  `perm-reject_once`, `perm-caption`); «Allow once» is tapped FIRST and the flow
  then waits for `turn-idle` (that answer ends the turn: the plan's step 4) and
  asserts `desktop-banner` is absent (`:116-121`); a SECOND prompt (`:124`) proves
  the next action asks again, and only its «Allow 10 min» opens the lease. The
  banner steps below are untouched.
- `apps/mobile/e2e/flows/51-desktop-once.js` (new) — the first ask's prompt, NO
  `HOLD`, so its turn really ends (a `HOLD` would keep it open and swallow the
  second prompt); `51-desktop-prompt.js` keeps `HOLD` for the lease turn and its
  comment now says it is the second ask.
- `apps/mobile/e2e/flows/51-desktop-ops.js` — the computer-side proof, updated to
  the two-answer reality: TWO inputs, THREE arms (the one-shot's, the lease's, and
  the +10 min re-arm of the SAME lease token), the one-shot token ≠ the lease
  token, each input on the token of its own arm, and ≥2 disarms (Stop reaching the
  helper, plus the one-shot's own end).

Red before green, both on the simulator (`scripts/e2e-gate.sh 0B43D716-… --only
51-desktop-control`):
- pre-fix flow, this branch: `GATE FAIL — 0 passed, 1 failed (of 1; 103 s)`, run
  1796088124058, `[Failed] 51-desktop-control (Assertion is false: id:
  desktop-banner is visible)`.
- fixed flow: `GATE PASS — 1 passed, 0 failed (of 1; 122 s)`, run 1796088672962 —
  re-run once for flake at the same tree: `GATE PASS — 1 passed, 0 failed (of 1;
  190 s)`, run 1796089469278 (the ops check's 3-arm read is the flake-prone step:
  the +10 min re-arm of the lease token landed both times).

Mutation (non-vacuity of the new ask assertions, then reverted — `permission-sheet.ts`
sha1 back to `f6a03bd3…`): drop the `req.desktopLease === true` spread in
`apps/mobile/src/permission-sheet.ts:349-357` (no «Allow 10 min» row) → `GATE FAIL
— 0 passed, 1 failed (of 1; 98 s)`, run 1796088849345, `[Failed] … (Assertion is
false: id: perm-desktop_lease is visible)`. The «no banner after Allow once»
step is NOT pinned by a mutation of its own: every code path that would arm a
lease on an «Allow once» answer (`gate`'s `askable.grants`, `armFor`'s `lease`,
core's `grantLease`) is layered behind another, and the lease ends with its turn
anyway — that property is pinned by `tools/test/desktop-actions.test.ts` (its
`armFor` mutation is red, Review round 1), not by the flow.

Narrow re-check after the edits: `bun test apps/mobile/test/e2e-flows.test.ts
apps/mobile/test/e2e-gate.test.ts` → 122 pass / 0 fail; `bunx biome check` on the
three flow scripts → clean. No production code changed in this round.

**2 (low) — the false mutation claim.** The Tests list said "drop
`askable.grants` → red". It is not red and cannot be: `armFor` already requires
`decision.grants && lease && decided.turnId !== ""` (`packages/tools/src/desktop.ts:642`)
and, with no lease store, refuses outright (`:634`) — so the `gate` guard
(`:535`) is unreachable defence in depth, exactly as Review 2 says. The claim is
corrected in place (no test invented for a guard no caller can observe); the
observable property — a hard ask never opens a lease — stays pinned where it
bites (`armFor`, core's `grantLease`, the daemon's option list).

## Review

*— claude-opus-5-5, 2026-12-01* (fresh context; same model family as the planner, different from the executor deepseek)

**Verdict: REQUEST-CHANGES**

1. **HIGH — mobile e2e flow 51 broken, not updated.** `apps/mobile/e2e/flows/51-desktop-control.yaml:103-108` taps `perm-allow_once` and then waits for `desktop-banner`; with d4b «Allow once» opens no lease (intended, `packages/tools/src/desktop.ts:642`), so there is no banner. Ran `scripts/e2e-gate.sh 0B43D716-… --only 51-desktop-control` on this branch: `GATE FAIL — 0 passed, 1 failed` (`Assertion is false: id: desktop-banner is visible`, run 1796087324822). Fix: tap `perm-desktop_lease` there, assert `perm-allow_once` + `perm-desktop_lease` + `perm-caption` on the ask, and add an «Allow once» → no banner → re-ask step. The plan's "simulator check of 1b/1c" was evidently not done.
2. low — the plan's mutation "drop `askable.grants` in `gate` → red" SURVIVES (35/35 green): `armFor`'s own `decision.grants` (`desktop.ts:642`) covers the hard-ask case, so the `gate` guard is untested defence in depth. Not a bug; fix the claim or add a no-lease-store test.

**Gate (touched files):** 147 pass / 0 fail across 10 files; `bun run lint` clean; `bun run typecheck` clean. Full `bun run test` not run (simulator build had the disk).
**Mutations:** drop `lease &&` in `armFor` → red (Allow-once test); `captionRow` forced false in `app-layout.ts` → red; both reverted, tree byte-identical.
**Attacks tried:** forged `lease` on a hard ask (client `unoffered` + daemon offered-check + tool guard — holds); Live Activity / notification approve (always `allow_once`, order pinned — holds); single broker (no broker construction touched — holds); pod-originated `desktop_lease` (laptop only maps a choice to an option id, records nothing — holds); e2e flow 51 — **fails** (finding 1).

### Round 2

*— claude-opus-5-5, 2026-12-01*

**Verdict: APPROVE-WITH-NITS.**
- **Finding 1 fixed.** I ran `scripts/e2e-gate.sh 0B43D716-… --only 51-desktop-control` at 27e2c5ea: `GATE PASS — 1 passed, 0 failed (of 1; 132 s)`, run 1796090614251. The red is round 1's `GATE FAIL` on this branch, run 1796087324822. The new assertions for `perm-desktop_lease` and `perm-caption` pass, and the executor's mutation of `sheetOptions` turned the gate red.
- **Finding 2 settled.** The doc now calls the guard redundant defence in depth.
- **nit, the flow's «Allow once → no banner» step proves nothing on its own.** I mutated `armFor` so it ignores `lease` (`desktop.ts:642`) and re-ran the flow: `GATE PASS — 1 passed (of 1; 118 s)`, run 1796090771205. The flow still passes because turn 1 has no `HOLD`, so a wrongly opened lease dies with the turn before `turn-idle`, and the turn-2 re-ask is a new turn anyway. The executor disclosed this, and the unit test is red under the same mutation, so the property is pinned. Still, `51-desktop-control.yaml:114-122` and `51-desktop-once.js` claim more than they prove. Making it real needs `HOLD` on the first ask plus a second action in the SAME turn that must be asked again.
- `bun run lint` clean; `bun run typecheck` clean; tools and mobile desktop tests 44/0. Mutation reverted; `cmp` shows `desktop.ts` byte-identical and `git status` is clean.
