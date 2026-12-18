# feat/generic-ask-phone — The phone draws every ask by its fields; the danger step (slice S3 of generic-ask)

> **Status:** implementation (APPROVED — orchestrator, owner-delegated details 2026-12-17)
> **Branch:** `feat/generic-ask-phone`
> **Type:** feat · **Size:** M · **Blast:** cross-module · **Suited:** Opus plans, Sonnet executes; standard Review + simulator QA + App Store build
> **Changelog:** `changelog.d/generic-ask-phone.changed.md`
> **Parent (shared design, not re-decided here):** `docs/feat/generic-ask.md` — D3 and D7 (this slice), D4, D8, owner Q1–Q5. As built before this slice: `docs/feat/generic-ask-wire.md` (S1) and `docs/feat/generic-ask-quick.md` (S2).

## Context

*— claude-opus-5-5, 2026-12-17*

S1 put the generic option shape on the wire. S2 moved the lock screen, the
notifications, the callers and auto-accept to `quick`. The phone's ask SHEET
still rebuilds its buttons from a per-kind table, so:

- it never draws an option the daemon declares (the parent's D9 danger option,
  or any future one);
- it still never draws «Share PUBLICLY» or «Allow & keep updated» (parent
  Context, finding 1);
- it uses its own words («No», «Publish once», «Show once») where the daemon
  says «Deny», «Allow once» (owner Q2: one English wording, the daemon's).

S3 makes the sheet draw the daemon's options as they come (parent D3), and adds
the danger step (parent D7, owner Q1 = variant A). The risk sentence is the
daemon's `danger.risk`, which the tool builds from the facts it inspected
(owner Q1). The phone never writes a risk text. Its only fixed words are the
three always-true lines of D7.

Not in this slice:
- the TUI (S4);
- the router's temporary derivation and the client-side kind flags (S5);
- folding `question_request` in (S6, owner Q3);
- the first real danger ask (`fix/container-share-privileged`, which builds the
  owner's Q4 scope: everything confirmable, no public option);
- the lock screen (S2 already made it `quick`-only; owner Q5 is already honoured
  there).

**Repro (2026-12-17, this branch = `main` at `73889e1ea`).** The sheet is given
the parent's D9 set as a declared `options`, exactly as a tool would declare it.
`.tentacle/tmp/generic-ask-phone/today.ts`:

```ts
import type { PermissionRequest } from "@tentacle/core";
import { askCard } from "../../worktrees/generic-ask-phone/apps/mobile/src/ask-card.ts";
import { createPermissionSheet } from "../../worktrees/generic-ask-phone/apps/mobile/src/permission-sheet.ts";

const req: PermissionRequest = {
  kind: "container_share", tool: "container_share", level: "ask",
  title: "Share port 80?", input: {}, reply: { maxChars: 2000 },
  options: [
    { id: "deny", role: "deny", label: "Don't share", quick: true, response: { allowed: false } },
    { id: "talk", role: "reply", label: "No, let's talk about it", response: { allowed: false } },
    { id: "link-risky", role: "allow", label: "Share anyway with a secret link…",
      danger: { risk: "This container is privileged" }, response: { allowed: true, scope: "once" } },
  ],
};
const sheet = createPermissionSheet({ now: () => 0, armMs: 0 });
void sheet.requester(req, { requestId: "r1" });
const s = sheet.view(0);
if (s.kind !== "asking") throw new Error("not asking");
console.log("state.options:", s.options.map((o) => `${o.optionId}=${o.label}`).join(" | "));
const v = askCard(s, { origin: { kind: "main" }, cols: 40, ageMs: null, othersExist: false,
  switches: { caps: undefined, phase: "unsupported", hasAutoAccept: false,
              autoAcceptShared: false, autoAcceptOn: false, error: null } } as never);
if (v?.kind === "asking") {
  console.log("capsules:", v.actions.map((a) => `${a.optionId}=${a.label}${a.primary ? "*" : ""}`).join(" | "));
  console.log("menu:", (v.menu ?? []).map((m) => `${m.id}=${m.label}`).join(" | "));
}
console.log("answer(allow_once) →", sheet.answer("allow_once", 1));
```

```
state.options: allow_once=Share with a secret link | share_public=Share PUBLICLY: anyone with the address | reject_once=No | reply=No, let's talk about it
capsules: reject_once=No | allow_once=Share with a secret link*
menu: reply=No, let's talk about it
answer(allow_once) → sent
```

What it shows:
- The declared set is ignored. The sheet offers a secret link the daemon never
  offered, and the router would drop that answer as `unoffered`.
- The danger option is not drawn at all.
- `share_public` is in the state but has no button.

(Run from the worktree after `bun install --frozen-lockfile`.)

## Implementation

*— claude-opus-5-5, 2026-12-17*

### Load-bearing assumption

**Today the sheet never sees the wire options, so S3 must carry them to it.
The explicit `optionId` it then sends is honoured as is.** Both halves are
verified:

- The requester gets a `PermissionRequest` rebuilt from the update WITHOUT its
  options. `toPermissionRequest`
  (`packages/client/src/permission-router.ts:239-320`) copies the tool, title,
  detail, suggestion, reply and `human`, and derives kind flags from the tool
  name. It never copies `update.options`.
- The prompt action (`permission-router.ts:618-660`) adds display fields only.
  So does the broker call (`packages/client/src/remote-client.ts:6154-6169`).
- `PermissionBroker.request` hands `PermissionRequestOptions` to the requester
  untouched (`packages/core/src/permission.ts:519-521`), and holds them beside a
  held ask. A new process-internal field there reaches the sheet with no other
  seam (same path as `askedOn` and `preview`, `permission.ts:385,391`).
- An explicit `response.optionId` is sent as is when that option is offered and
  drawable (`permission-router.ts:200-201`). It is the only path to a danger
  option: the derivation filters danger out (`:203`). S1's journey step 4 runs
  this path (`packages/daemon/test/generic-ask-journey.test.ts:302-304`).

### Preconditions

- **Wire shape (S1):** `PermissionOptionSchema`
  (`packages/protocol/src/permission.ts:51-77`) has `role`, `lasting`, `quick`,
  `primary`, `danger {risk, confirm?}`, `field`, `requires`. The update
  (`:172-210`) has `kind`, `human`, `format`, and `reply {maxChars,
  placeholder?, send?}`.
- **Reply words not yet filled:** the daemon emits `reply` with `maxChars` only
  (`packages/daemon/src/permission-map.ts:108-111`). S1's OD7 left
  `placeholder` / `send` for the client slice to fill.
- **`drawable(option)`** (`permission-router.ts:171-173`): a known role, and
  every name in `requires` known. `KNOWN_REQUIRES` is empty.
- **`quickOf(options, role)`** (`protocol/src/permission.ts:118`): THE quick
  option of a role. Ambiguity returns none (S2).
- **Raise-time rules** (`packages/core/src/ask-choices.ts:203-`): danger is
  never lasting, quick or primary (`:217-218`). So a well-formed set never puts
  a danger option on a quick or accent surface. The client still defends (see
  Failure modes).
- **Router question path:** `question_request` carries no options
  (`packages/protocol/src/question.ts:46-70`). The router's question branch
  decides by `allowed` + `message` (`permission-router.ts:476-484`).
- **Router reply path:** a permission reply goes only with `!allowed`, on a
  reply-role option (`:488-508`). A field `value` is built only with the
  laptop's `hostDesktop` bit (`:515-525`).
- **Standard sets** live in core `standardOptions`
  (`ask-choices.ts:97-190`), in the daemon's English words.
  `wireOption` (`daemon/src/permission-map.ts:61-63`) projects them for the
  wire.
- **The phone's per-kind code to replace:**
  - `apps/mobile/src/permission-sheet.ts`: `SheetOptionId` `:60-74`,
    `sheetOptions` `:340-436`, `replyCopy` `:439-443`, `sheetResponse` /
    `responseFor` `:469-510`, `OPTION_STYLE` / `optionStyle` `:919-935`
    (no component imports `optionStyle`: dead code);
  - `apps/mobile/src/ask-card.ts`: fixed `AskAction.optionId` `:128`, the fixed
    capsule list and menu `:206-255`;
  - the screen reads `replyCopy` (`screens/PermissionSheet.tsx:30,202-221`).
- **Workflow cards** answer with literal ids
  (`apps/mobile/src/workflow-run-controller.ts:105,155,355,609,622`) through
  `answerFor`.
- **Logic stays in pure modules** (AGENTS §7): the sheet and `askCard` are
  already pure. The screen and `ui/AskCard.tsx` only render.
- **Single broker:** unchanged. The sheet stays the ONE broker's requester. An
  answer still flows broker → router → `session/resolve_permission`.

### Design

All of it is the parent's D3 + D7 (and D4/D8 for what the phone must refuse to
draw). Below is how it lands.

**1. The options reach the sheet (client + core).**
- Core `PermissionRequestOptions` gains a process-internal `ask?: AskView`:
  ```ts
  { options: readonly PermissionOption[];   // the DRAWABLE ones, daemon order
    undrawn: number;                        // options this build cannot draw (D4)
    reply?: { placeholder?: string; send?: string } }
  ```
- The router's prompt action fills it: `update.options.filter(drawable)`, the
  count of the rest, and `update.reply`'s words.
  - For a `question_request` (until S6), the router builds the view itself
    (OD2).
  - `remote-client.ts` passes `ask` into the broker call, beside `askedOn`.
- Every option field is display for a person: role, placement, flags and words.
  It decides nothing laptop-side that the router does not re-check (D8.1).

**2. The phone's view-model (new pure `apps/mobile/src/ask-options.ts`).**
`askLayout(view, { leaseField })` returns:
- `capsules`, in this order:
  1. the quick deny (none if there is no single quick deny);
  2. the non-lasting, non-danger allows, in the daemon's order, at most 2;
  3. the accent last (OD3).
  If there is no drawable allow, the reply option takes the capsule place as
  the accent (OD4). This is today's question, made generic.
- `menu` («…»), holding:
  - lasting allows;
  - allows beyond the 2 capsules;
  - the reply option (unless it is a capsule);
  - any other non-quick deny.
- `danger`: every danger option, each on its own row below a separator. It is
  never a capsule and never in the menu.
- `undrawnNote`: «1 more option needs a newer tentacle» («N more options…»), or
  null.
- `nothingDrawable`: true when no allow and no deny can be drawn. The card then
  shows «Answer this on another device» and no capsules.

Label hygiene (D8.3):
- `sanitizeDisplay` (`display-text.ts:12`), then a bound of 80 characters with
  «…».
- A duplicate label gets « (2)», « (3)» appended.
- The risk sentence: `sanitizeDisplay` (300).
- The confirm word: 80 characters; absent → «Hold to confirm».

The client re-checks the flags it draws by:
- a `danger` option is drawn ONLY as danger, whatever else it carries (a
  danger + quick or danger + lasting set);
- `quick` counts only through `quickOf`.

**3. The sheet (`permission-sheet.ts`).**
- `SheetState.asking.options` becomes the `AskView`. Without `options.ask` (a
  local caller, tests), the sheet uses `askOptions(req).map(wireOption)`, with
  `wireOption` moved to core (one projection).
- **The answer is built by role.** `answer(optionId)` and `answerFor` send:
  - an allow → `{allowed:true, scope:"once", optionId}`, plus `leaseMinutes`
    for a field option whose field is drawn (OD5);
  - a deny → `{allowed:false, optionId}`;
  - a reply option → opens the field. `sendReply` sends
    `{allowed:false, message, optionId}`.
  `responseFor` and `sheetResponse` go. The router passes the id through
  (`:200-201`). The daemon maps it back (S1).
- `answer` on a danger id, an undrawn id or an unknown id → `"ignored"`.
- `answerFor(requestId, pick)`, where `pick` is `"allow" | "deny" | "reply"`
  (OD7): the quick allow, the quick deny or the reply option. It never reaches
  a danger option, and a missing one → `"ignored"`.
- **The danger step (D7, variant A).** Three calls:
  - `openDanger(optionId, at)`: guarded by `ARM_MS`, sends nothing. It sets
    `danger: { optionId, label, risk, confirm, armedAt }`. `ARM_MS` re-arms
    from this moment.
  - `closeDanger()` («Back»).
  - `confirmDanger(pressedAt, at)` sends
    `{allowed:true, scope:"once", optionId}` only when ALL of these hold:
    1. step 2 is open on the ask on screen;
    2. `pressedAt − armedAt ≥ ARM_MS`, so the press STARTED after step 2
       armed and a thumb still down from step 1 cannot carry over (OD8);
    3. `at − pressedAt ≥ DANGER_HOLD_MS` (1500);
    4. the option is still in the ask's view and still danger.
    Otherwise → `"ignored"`, nothing sent.
- What closes step 2:
  - a withdrawal, the next ask in the queue, and `dismiss` (all through
    `present`);
  - `park()` also closes it (OD8).
- `DANGER_LINES` is a client constant:
  - «Asked every time, never remembered»;
  - «Never auto-accepted, never from the lock screen»;
  - «Release to cancel».
- **Auto-accept** (`eligible`, `:731-745`) is unchanged: the router already
  marks `human` when there is no quick allow (`:316-318`). An automatic answer
  now carries the quick allow's explicit id when the view has one (OD9).

**4. The card (`ask-card.ts`) and the components.**
- `askCard` maps `askLayout` into `actions` (`optionId: string`, `primary` =
  the accent), `menu` (`{kind:"option", optionId, label} | {kind:"auto_accept"}
  | {kind:"browser_auto"}`), `danger` rows, `dangerStep` (risk, the three lines,
  the confirm word, armed), `undrawnNote` and `nothingDrawable`.
- The lease caption and field stay as they are, keyed on an option that has a
  `field` (OD5).
- `ui/AskCard.tsx` and `screens/PermissionSheet.tsx` only render:
  - the danger row: the ⚠ SF Symbol (thin), the word RISK and the label, below
    a hairline;
  - step 2: the risk sentence, the three lines, a hold button (Pressable
    `delayLongPress={DANGER_HOLD_MS}`, which records `pressIn` time and calls
    `confirmDanger`), and «Back»;
  - the reply placeholder / send words from the view.
- No hue carries meaning: glyph, word, position and the second step do (owner
  colour-blind). The `testID`s stay `perm-<optionId>`. The standard ids are
  unchanged (S1 OD2), so the e2e flows keep their selectors.

**5. Daemon + core words.**
- `toPermissionRequestUpdate` emits `reply: { maxChars, placeholder, send }`
  from core `REPLY_COPY` = «Tell it what to do instead» / «Send reply». These
  are today's phone words (`permission-sheet.ts:442`), now in one place.
- Core `standardOptions` marks `desktop_lease` `primary: true` (OD3). This keeps
  the owner's 1b look (Deny · Allow once · Allow 10 min, accent on the lease;
  `ask-card.ts:163-167`).

#### Orchestrator decisions

The owner delegated the details; each pick is the recommended one. None weakens
an AGENTS §7 trust rule:
- no new pod → laptop effect;
- every automatic rule stays at S2 or stricter;
- the lease value is still gated by `hostDesktop` in the router.

- **OD1:** the wire options reach the sheet as `PermissionRequestOptions.ask`
  (process-internal, display), NOT as `PermissionRequest.options`.
  - That field is the requester-side declaration, with responses.
  - Filling it from the wire would let a daemon-written set pose as a
    laptop-declared one.
- **OD2:** until S6, the router builds a `question_request`'s view:
  - options `skip` («Skip», deny, quick) and `answer` («Answer…», reply; only
    with `maxChars`);
  - the words «Your answer» / «Send answer» (today's,
    `permission-sheet.ts:441`);
  - the question branch (`permission-router.ts:476-484`) also takes
    `optionId: "answer"` + a message as the answer, so the sheet sends one
    reply shape for every ask.
  S6 deletes this.
- **OD3:** the accent is the `primary` option; with none, the quick allow; with
  no quick allow, no accent. It is drawn last.
  - Core marks `desktop_lease` `primary` so the owner's 1b look is unchanged.
  - Every other standard set keeps today's accent («Allow once» / the secret
    link).
- **OD4:** an ask with no drawable allow draws its reply option as the accent
  capsule. This is today's question layout, decided by fields, not by kind.
- **OD5:** the lease minutes field and its caption stay as they are, drawn only
  on an option with `field` AND the laptop's `desktopLeaseMinutes` bit
  (`permission-sheet.ts:460-462`; the router sets it only with `hostDesktop`,
  `:294`). S5 makes the field generic (parent Migration). S3 does not
  re-design it.
- **OD6:** the reply words come from the daemon (core `REPLY_COPY`). The phone
  falls back to the same constant when the update has none (a local ask).
- **OD7:** workflow cards answer by role (`"allow" | "deny" | "reply"`), resolved
  by `quickOf` / the reply option. Never a literal id, never a danger option.
- **OD8:**
  - The hold must START after step 2 armed.
  - `park()` closes step 2 back to step 1. A swiped-down sheet never comes back
    mid-confirmation.
- **OD9:** auto-accept sends the quick allow's id explicitly when the view has
  one. With no view, it falls back to today's `{allowed:true, scope:"once"}`.
- **OD10:** no `protocol.d/` note. No schema changes: the daemon fills two
  optional display fields that already exist, and `ask` never leaves the
  process.

### Files

Dependency order:
1. `packages/core/src/ask-choices.ts`:
   - move `wireOption` here from `daemon/src/permission-map.ts`;
   - add `REPLY_COPY`;
   - mark `desktop_lease` `primary: true`.
2. `packages/core/src/permission.ts`: `PermissionRequestOptions.ask?: AskView`
   (+ the `AskView` type); export from `core/src/index.ts`.
3. `packages/daemon/src/permission-map.ts`: import `wireOption` from core; fill
   `reply.placeholder` / `reply.send`.
4. `packages/client/src/permission-router.ts`:
   - the prompt action carries `ask`;
   - the question view (OD2);
   - the question branch honours `optionId: "answer"`.
5. `packages/client/src/remote-client.ts` (`:6154-6169`): pass `ask` to the
   broker call.
6. `apps/mobile/src/ask-options.ts` (new, pure): `askLayout`, label hygiene,
   `DANGER_LINES`, `DANGER_HOLD_MS`.
7. `apps/mobile/src/permission-sheet.ts`:
   - state from `AskView`;
   - answers by role;
   - the danger step;
   - delete `SheetOptionId`, `sheetOptions`, `replyCopy`, `sheetResponse`,
     `responseFor`, `OPTION_STYLE` / `optionStyle`;
   - `answerFor` takes a role pick.
8. `apps/mobile/src/ask-card.ts`: the view from `askLayout` (danger rows, step
   2, the undrawn note, nothing-drawable).
9. `apps/mobile/src/ui/AskCard.tsx` and `apps/mobile/src/screens/PermissionSheet.tsx`:
   render only.
10. `apps/mobile/src/workflow-run-controller.ts` and `apps/mobile/App.tsx`
    (`:2479`, `:2603`): the role pick.
11. Tests (below). Update the existing phone tests that import the deleted
    names:
    - `permission-sheet*.test.ts`;
    - `ask-card.test.ts`, `browser-ask-switch.test.ts`,
      `native-sheets-wiring.test.ts`;
    - `session-info-apps.test.ts`, `workflow-approve-sheet.test.ts`.
    Expected label changes are Q2's: daemon words.
12. `changelog.d/generic-ask-phone.changed.md`.

### Failure modes

| Case | How it converges |
|---|---|
| A danger option arrives also `quick` / `lasting` / `primary` (a daemon bug past D2) | Drawn ONLY as a danger row; never a capsule, menu item, accent or auto answer. |
| `answer(dangerId)` / `answerFor` / a workflow card / auto-accept aimed at a danger option | `"ignored"`; only `confirmDanger` sends it. |
| Stray tap: the ask appears under a thumb; a double tap from step 1 into step 2 | `ARM_MS` on step 1. In step 2, a press that started before step 2 armed never counts (OD8). A hold shorter than 1.5 s sends nothing. |
| Ask withdrawn (answered on the Mac, turn cancelled, detach) during step 2 | `onAbort` → `present(next)`: step 2 closes and nothing is sent (`DISMISSED`). The next ask opens at step 1, freshly armed. |
| Sheet swiped down during step 2 | `park()` closes step 2 back to step 1 (OD8). The banner brings back step 1. |
| Option gone or changed between step 1 and confirm (a re-delivered ask with a new set) | `confirmDanger` re-reads the view on screen. The id must still be there and still danger, else `"ignored"`. |
| Unknown role / unknown `requires` (version skew after S1) | Not drawn. «N more options need a newer tentacle». The rest are answerable. |
| Nothing drawable | «Answer this on another device»; nothing sent; the ask stays pending for another client (D4). |
| Two quick allows (ambiguous) | `quickOf` → none. No quick capsule; the allows go in daemon order; auto-accept does not answer (router `human`, `:316`). |
| Long / bidi / control-laden / duplicate labels or risk (a pod daemon's words, D8) | Sanitized, bounded (80 / 300), duplicates numbered. Words only: placement and flags are typed. |
| A pod's ask with a `field` | Field drawn only with the laptop's `desktopLeaseMinutes` bit. The router builds `value` only with `hostDesktop` (`:515-525`). |
| Reply typed, ask settled elsewhere before send | Unchanged: `onAnswerLost` hands the words back (`returnedNotice`). |
| Update without `reply.placeholder` / `send` (an S1/S2-era daemon) | Fallback `REPLY_COPY`: the same words. |
| Version skew in general | No wire change in S3. An older peer is already `VersionMismatch` from S1's bump. |

### Tests

Red before green (§9). Each new test is shown failing on `main` on its own
property assertion, not on an import or type error. Where a test is written
after its code, its red is shown by mutation.

**Core journey (AGENTS §8): «a tool asks something risky → the person confirms
it on the phone in two steps → the tool runs; the terminal's prompt closes»**,
`packages/daemon/test/generic-ask-phone-journey.test.ts`.
- Copy S1's rig (`generic-ask-journey.test.ts`): a real `SessionHost` +
  `Connection`, the phone a real `RemoteClient` with its real principal and
  `initialize`, the TUI a token `RemoteClient`, and the same `RISKY_SHARE` set.
- The phone's ONE broker's requester is the REAL
  `createPermissionSheet({ now, armMs, schedule })` from `apps/mobile/src`. The
  daemon tests already import phone modules:
  `generic-ask-quick-journey.test.ts:40-41`.
- `askCard` draws its view.
- Cross-cutting rules crossed: single broker, auto-accept (ON, set from the
  phone), the blocking-update class (unchanged), and permission routing by
  explicit id.

Steps:
1. The phone's card:
   - capsules = [«Don't share»];
   - the menu has the reply and nothing else;
   - exactly one danger row (`link-risky`) with the daemon's risk sentence.
   **Red on `main`:** no `danger` in the view.
2. Auto-accept is ON and nothing was answered. `sheet.answer("link-risky")` and
   `answerFor(id, "allow")` → `"ignored"`. The daemon has no answer.
3. `openDanger` before `ARM_MS` → ignored. After it, the step-2 view shows the
   risk sentence and the three `DANGER_LINES`.
4. Three `confirmDanger` attempts are ignored:
   - a press that started before step 2 armed;
   - a press held 1.4 s;
   - a step-2 call on an ask that is no longer on screen.
   The daemon still has no answer (`until` on the wire, never a sleep).
5. A valid 1.5 s hold → the tool gets `{allowed:true, scope:"once"}`, and the
   TUI's ask closes on `permission_resolved`.

Second case in the same file: while the phone is in step 2, the TUI answers
«Don't share». The phone's sheet goes idle and sends nothing. The tool got
exactly one answer, the deny.

Non-vacuity by mutation:
- danger options drawn as capsules → red at step 1;
- the hold check removed → red at step 4;
- the step-2 re-arm removed → red at step 4;
- `present` keeps the step → red in the second case.

**Unit tests:**
- `apps/mobile/test/ask-options.test.ts` (pure):
  - the layout of every standard set and the D9 set: capsules, accent, menu,
    danger;
  - the question view: Skip · Answer…, the accent;
  - ≤ 2 approval capsules, the rest in «…»;
  - an unknown role / unknown `requires` → the undrawn note;
  - nothing drawable;
  - danger + quick and danger + lasting → danger only;
  - two quick allows → no quick capsule;
  - label hygiene: bidi, controls, 80-character bound, duplicates.
- `apps/mobile/test/permission-sheet-danger.test.ts`:
  - step 2 arm and hold;
  - press-before-arm;
  - Back;
  - park closes step 2;
  - withdrawal and next ask (no carry-over);
  - `answer` / `answerFor` never reach danger;
  - auto-accept never answers a `human` ask and sends the quick id (OD9).
- Existing phone tests move to the daemon's words (Q2), and to the explicit
  `optionId` in the response they assert.
- `packages/client/test/permission-router-generic.test.ts`:
  - the prompt action carries `ask` (drawable only, `undrawn` counted, reply
    words);
  - the question view;
  - `optionId: "answer"` + message → `session/answer_question` answer;
  - skip → skip.
- `packages/daemon/test/generic-ask-wire.test.ts`: `reply.placeholder` / `send`
  emitted; `desktop_lease` is `primary`; `validateAskChoices` still accepts
  every standard set.

**Gate:**
- narrow runs per slice step;
- then `bun run check`: all pass except the opt-in skips; lint clean;
  `tsc -p apps/mobile` included.

**Simulator QA** (parent: S3 needs it; memory rule: screenshots before any
build), on the narrow 402 pt simulator:
- the standard ask;
- the share ask, with «Share PUBLICLY» visible;
- the app publish with «Allow & keep updated» in «…»;
- the desktop lease with its field;
- a question;
- the D9 set at step 1 and step 2. (Plan corrected at execution: the e2e runs a
  real `serve` and had no ask fixture that can declare options, so the harness
  starts `serve` with a preload, `apps/mobile/e2e/risky-ask-preload.ts`, which
  gives the D9 set to the write of `risky-share.txt`; flow
  `08d-permission-danger` drives it.)
Also run the affected e2e flows (those selecting `perm-*`).

Then the App Store build. Live use: the owner answers one ask on the phone.
That is recorded in Execution, or the task stays in `execution`.

## Execution

*— claude-sonnet-5-5, 2026-12-17*

**Load-bearing check.** The Context repro, re-run on this branch before any edit,
printed the same four lines (declared set ignored, no danger option, `sent`).

**As built, in order.**
1. core + daemon: `wireOption` moved to core, `REPLY_COPY`, `desktop_lease` is
   `primary`, `AskView`; the update carries `placeholder` / `send`. Red first
   (reply words; the accent), then 12/12.
2. client: the prompt action carries `ask`; the question view; `optionId:
   "answer"` in the router and in `remote-client`'s "these were words" test. Red
   first (4 new tests failing on their assertions).
3. phone: `ask-options.ts`, the sheet, `ask-card.ts`, the two components, the
   workflow cards by role. The journey was red first at step 1 (no `danger` in
   the view; its second case on the missing `openDanger`). The unit tests of
   `ask-options` and the danger step were written with or after their code; their
   properties are held by the journey's mutations below.
4. e2e: flow `08d-permission-danger` + the preload that declares the D9 set.

**Drift.**
- The e2e had no ask fixture that can declare options: a `--preload` on the
  harness's `serve` (Simulator QA, corrected above). No production code for it.
- `App.tsx` changed only in two parameter names; the role type flows through.
- The lease caption is keyed on a `field` option AND `request.desktopLease`: its
  words are about lending a window and would be false under another field.
- `answer` also ignores a reply option when nothing is drawable (the card shows
  no options then).
- Existing phone tests beyond the ones listed needed the same two changes
  (explicit `optionId`, the view's shape): `permission-sheet-auto-accept`,
  `session-screen`, `sheet-head-render`, `workflow-run-controller`. The
  `optionStyle` tests went with the dead code.
- No schema change; `protocol.json` untouched.

**Mutations** (each applied alone, journey run, reverted):

| Mutation | Result |
|---|---|
| danger options laid out as safe options | red, step 1 (`actions`) |
| hold check removed | red, step 4 (1.4 s press sent) |
| step-2 re-arm removed | red, step 4 (press from before the arm sent) |
| `present` keeps the step | red, second case (`dangerStep` not null on the next ask) |

**Narrow runs, final code.** `apps/mobile/test` + the four generic-ask daemon
tests + the two router test files: 7172 pass, 0 fail. Biome on the changed
files: clean. The full gate is the orchestrator's.

**Simulator** (`0B43D716`, iOS 26).
- Red, flow 08d with the danger rows not drawn (one-line mutation of `ask-card.ts`,
  reverted; run `1797507455583`):
  `08d-permission-danger  FAIL    83       1` ·
  `GATE FAIL — 0 passed, 1 failed, 0 known-bug, 0 quarantined (of 1; 83 s)`
  (`No visible element found: id: perm-link-risky`).
- Green, final code (run `1797507866670`):

```
flow                   result  seconds  tries
---------------------  ------  -------  -----
08-permission          PASS    75       1
08b-permission-deny    PASS    56       1
08c-permission-reply   PASS    65       1
08d-permission-danger  PASS    73       1
10-background-ask      PASS    67       1
51-desktop-control     PASS    141      1

GATE PASS — 6 passed, 0 failed, 0 known-bug, 0 quarantined (of 6; 477 s)
```

Screenshots of step 1 and step 2 (light + dark) are in that run's
`ios26/08d-permission-danger/…/takeScreenshot/`; the light ones were looked at.

**Not done here.**
- The plan's screenshot sweep on the 402 pt simulator (share with PUBLIC, publish
  with «keep updated», lease with its field, a question): this run used the 440 pt
  simulator and only shot 08's sheet and 08d. Those layouts are pinned by unit
  tests; their pixels are unverified.
- App Store build and the owner's live use: the task stays in `execution`.

**Noticed, not changed** (outside this plan): `remote-client.ts` builds the broker
call without the prompt action's `askedOn`, so the sheet's «Also asked on …» line
has no source on the remote path.

### Fix round 1

*— claude-sonnet-5-5, 2026-12-17*

- **Finding 1:** R1 (`permission-events.test.ts`) now expects `reply` with the
  daemon's `placeholder` and `send`. It was red before this change (Review).
- **Finding 2:** `bun run mockup-kit` regenerated `tokens.css` and
  `kit-data.json` for the new `AskCard.tsx` styles. No production code changed.

Mutations (each applied alone, then restored):

| Mutation | Result |
|---|---|
| daemon drops `...REPLY_COPY` | R1 red (23 pass, 1 fail) |
| one token edited in `tokens.css` | `drift … > no drift` red (41 pass, 1 fail) |

Both files on the final code: 66 pass, 0 fail. Biome on them: clean. No mobile
source changed, so the simulator gate was not re-run. The full gate is the
orchestrator's.

## Review

*— claude-opus-5-5, 2026-12-17* (fresh context; same model family as the planner, different from the executor)

**Verdict: REQUEST-CHANGES** — the design and its safety properties hold, but the gate is red on two failures this branch causes.

**Findings**
1. **MEDIUM — `packages/daemon/test/permission-events.test.ts:533`** fails: R1 still expects `reply` to equal `{ maxChars: 2000 }`, but `permission-map.ts:82` now emits `...REPLY_COPY`. Update R1 to the new shape (keeping its mutation (d) meaning).
2. **MEDIUM — `scripts/test/mockup-kit.test.ts` (drift)** fails: `tokens.css:825` committed «--m-ask-card-minutes-row-gap» ≠ source «--m-ask-card-separator-height» — the new `AskCard.tsx` styles were not regenerated. Run `bun run mockup-kit` and commit `tools/mockup-kit/generated/*`.

**Gate:** `bun run test` → 28246 pass · 24 skip · 6 fail. Two are #1/#2. Four are `packages/agent/test/history-validity-e2e.test.ts` T3a–T3d: green when re-run alone and the branch does not touch the agent package, so they look like parallel-load flakes (not this branch's). Lint clean; typecheck clean. Touched files (19): 301 pass, 0 fail.
**e2e:** `scripts/e2e-gate.sh … --only 08d-permission-danger` → `GATE PASS — 1 passed, 0 failed, 0 known-bug, 0 quarantined (of 1; 85 s)` (run 1797514417246). The flow does not exist on `main`. Its red is Execution's mutation run (`GATE FAIL — 0 passed, 1 failed`), which I did not re-run.

**Mutations (each reverted; `git status` clean afterwards):**
- `confirmDanger` without the hold-duration check → 2 red (the danger unit test and the journey).
- `confirmDanger` without the "press started after arm" check → 2 red.
- `drawnOption` letting `answer()` reach a danger id → 3 red.

**Attacks tried:**
- Could auto-accept or `answerFor` reach a danger option? No: `quickOf` → `isQuickAnswer` drops `danger`/`field`/`lasting` (`protocol/permission.ts:104-111`), so a forged danger+quick option cannot be the quick allow.
- Single broker: unchanged. `ask` is passed beside `askedOn` into the one broker call (`remote-client.ts:6168`), and the router still re-checks the answer by id.
- Question path: answering with `optionId:"answer"` and words → answer; blank words → skip (tested). `returned` in `remote-client.ts:6138` is consistent with this.
- Clocks: the hold button's `Date.now()` and the sheet's `deps.now` are the same clock in the app (`session-screen-controller.ts:982`).
- Privacy scan of the diff: no host or user name, IP, or key path. The e2e preload matches only `risky-share.txt`.

**Executor:** the code is careful and well-pinned. Its claim of a green gate was not true for the full suite (#1, #2).

### Round 2

*— claude-opus-5-5, 2026-12-17* (same reviewer context as round 1)

**Verdict: APPROVE.** Checked the fix commits `f038325bc` and `322ac52b9`.

- **#1 fixed.** R1 now expects `{maxChars, placeholder, send}` (`permission-events.test.ts:533-538`). Mutation: the daemon drops `REPLY_COPY` → R1 red; reverted.
- **#2 fixed.** `tools/mockup-kit/generated/{tokens.css,kit-data.json}` were regenerated. Mutation: an `AskCard.tsx` style changed → the drift test is red; reverted.
- **Extra change:** `review-pairing-journey.test.ts:157-160` (test only) now waits for the real `relay-ready` audit line (`relay-link.ts:761`) before dialing. This follows §9 (it polls a condition and throws on timeout; no sleep). No production code changed.
- **Gate:** `bun run test` → 28252 pass · 24 skip · **0 fail** (the round-1 T3 flakes did not recur). Lint and typecheck clean. Tree byte-clean after the mutations.
