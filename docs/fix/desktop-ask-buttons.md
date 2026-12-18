# fix/desktop-ask-buttons — «Allow once» means once; the session grant is its own option

> **Status:** implementation (APPROVED — orchestrator decisions below; owner delegated the details)
> **Branch:** `fix/desktop-ask-buttons`
> **Size:** M · **Blast:** cross-module · **Suited:** Sonnet executes; standard Review, red-teaming «can a quick answer still grant the app?»
> **Changelog:** `changelog.d/desktop-ask-buttons.fixed.md`

Type: fix · Size: M · Blast: cross-module · Suited: Sonnet

## Context

*— claude-opus-5-5, 2026-12-18*

**Owner decision (2026-12-17, «Sì, tre bottoni»).** The desktop app-control ask offers three options:

- **Deny**
- **Allow once**: this action only, no app grant; the next action on that app asks again.
- **Allow for this session**: the app grant.

A lock-screen Approve sends `allow_once`, so it must never grant the app for the session.

**Today.** Under the session's auto-accept, the first contact with an app has one narrow option,
`allow_once`, relabelled «Allow for this session» (`packages/core/src/ask-choices.ts:137-144`). The
gate then remembers the app on ANY `answer.allowed` (`packages/tools/src/desktop.ts:1397-1403`). So:

1. There is no way to allow a single action.
2. `allow_once` is the `quick` option, the one a notification, a Live Activity or the `y` key sends.
   A lock-screen Approve therefore lends the app for the whole session.
3. The two once-per-session disclosures (whole screen, clipboard read) go through the same code and
   have the same fault.

**Also:** the every-time launch ask reads «Launch an app — asked every time: launching an app». It
repeats itself and never names the app (`packages/core/src/desktop-lease.ts:255`, `:238`, `:679-686`).

The TODO item cites `permission-map.ts:55` and `desktop.ts:1115-1121`. Those lines moved: the option
sets now live in core `ask-choices.ts` (generic-ask S1), the gate at `desktop.ts:1363-1424`.

**Repro** (2026-12-18, branch at `ba56b8d81`; `.tentacle/tmp/desktop-ask-buttons/repro.test.ts`, run
from the worktree with `bun test ../../tmp/desktop-ask-buttons/repro.test.ts`). It drives the real
toolset and lease store with a fake helper, and answers through the daemon's own lookup:

```ts
import { expect, test } from "bun:test";
import type { PermissionRequest, PermissionRequester, ToolContext } from "<worktree>/packages/core/src/index.ts";
import { choicesOf, permissionOptions, responseFor } from "<worktree>/packages/daemon/src/permission-map.ts";
import { DesktopLeases } from "<worktree>/packages/tools/src/desktop-leases.ts";
import { createDesktopToolset } from "<worktree>/packages/tools/src/desktop.ts";

const bounds = { x: 0, y: 0, w: 800, h: 600 };
const textedit = { id: "w1", app: "TextEdit", title: "Untitled", bounds, focused: true, minimized: false };

function rig(auto: boolean, optionId: string) {
  const asked: PermissionRequest[] = [];
  let n = 0;
  const backend = {
    call: async (op: string) =>
      op === "windows" ? { windows: [textedit], displays: [] } : op === "clipboard_read" ? { text: "x" } : {},
    now: () => 0,
  };
  const ask: PermissionRequester = async (req) => {
    asked.push(req);
    return responseFor(choicesOf(req), { outcome: "selected", optionId });
  };
  const leases = new DesktopLeases({ now: () => 0, arm: () => backend.call("arm") as never, disarm: () => {},
    token: () => `tok-${++n}`, schedule: () => 1, unschedule: () => {} });
  const tools = createDesktopToolset({ backend: backend as never, neverCapture: [], leases, actions: true,
    now: () => 0, textNet: (t: string) => t }).tools({ maxEdge: 1568, maxImageBytes: 5_000_000, ask,
    ...(auto ? { auto: () => true, autoEpoch: () => 1 } : {}) });
  const run = (name: string, input: unknown) =>
    (tools.find((t) => t.name === name) as never as { execute: (i: unknown, c: ToolContext) => Promise<unknown> })
      .execute(input, { sessionId: "s", signal: new AbortController().signal, env: {}, toolCallId: "c", turnId: "t1" } as never);
  const show = () => asked.map((r) => ({ title: r.title, detail: r.detail,
    options: permissionOptions(r).map((o) => `${o.optionId}=${o.name}${o.quick ? " quick" : ""}${o.lasting ? " lasting" : ""}`) }));
  return { asked, leases, run, show };
}

test("A: allow_once on the first contact, then a second action", async () => {
  const r = rig(true, "allow_once");
  await r.run("desktop_type", { window: "w1", text: "one" });
  await r.run("desktop_type", { window: "w1", text: "two" });
  console.log("A", JSON.stringify({ grants: r.leases.grantView("s") ?? null, asks: r.show() }, null, 1));
  expect(r.asked.length).toBe(2);
});
test("B: allow_once on a clipboard read, then a second read", async () => {
  const r = rig(true, "allow_once");
  await r.run("desktop_clipboard", { action: "read" });
  await r.run("desktop_clipboard", { action: "read" });
  console.log("B", JSON.stringify({ grants: r.leases.grantView("s") ?? null, asks: r.show() }, null, 1));
  expect(r.asked.length).toBe(2);
});
test("C: the launch title (auto-accept off)", async () => {
  const r = rig(false, "allow_once");
  await r.run("desktop_launch", { app: "TextEdit" });
  console.log("C", JSON.stringify(r.show(), null, 1));
  expect(r.asked[0]?.title).toBe("Launch “TextEdit” · asked every time");
});
```

Output (whitespace condensed):

```
A grants: { apps: ["textedit"] }, 1 ask:
  title  "Let tentacle control “TextEdit” for this session?"
  detail "TextEdit · w1 · type \"one\""
  allow_once=Allow for this session quick | desktop_lease=Allow 10 min | reject_once=Deny quick | reply=…
(fail) A — Expected: 2, Received: 1
B grants: { clipboardRead: true }, 1 ask:
  title  "Read the clipboard — asked once per session: reading the clipboard"
  allow_once=Allow for this session quick | reject_once=Deny quick | reply=…
(fail) B — Expected: 2, Received: 1
C title  "Launch an app — asked every time: launching an app", detail "launch TextEdit"
(fail) C — Expected: "Launch “TextEdit” · asked every time"
0 pass, 3 fail
```

## Implementation

*— claude-opus-5-5, 2026-12-18*

**APPROVED.** The change narrows what an approval does and touches no AGENTS §7 trust rule.

### Load-bearing assumption

**The gate can tell the two approvals apart from the answer alone, with no wire change.** Proven:

- An option declares its own `response` (`packages/core/src/ask-choices.ts:53-69`). The daemon
  returns the chosen option's response by lookup, and refuses an id the ask did not offer
  (`packages/daemon/src/permission-map.ts:182-210`).
- The desktop gate reads that response as is: its tools are `permission: "none"` and call the broker
  themselves (`packages/tools/src/desktop.ts:1392-1397`). The generic gate, which would turn
  `scope: "session"` into a tool rule, is not on this path (`packages/agent/src/permission-gate.ts:214-216`, `:233-235`).

So an option with `response: { allowed: true, scope: "session" }` reaches `gate` as
`answer.scope === "session"`, and `allow_once` reaches it as `scope: "once"`.

### Preconditions

- **A lasting option is never quick.** `validateAskChoices` refuses `quick` + `lasting` and requires
  `lasting` ⇔ a session response (`ask-choices.ts:287-303`). Clients re-check it
  (`isQuickAnswer`, `packages/protocol/src/permission.ts:104-112`). So notification, Live Activity,
  remote caller and `y` can only send `allow_once`.
- **Clients draw by fields.** TUI: every safe option is a row, `y` = the quick allow, `a` = the
  lasting allow, the preselected row is `y` (`packages/tui/src/ask-menu.ts:238-251`). Phone: a lasting
  allow goes behind «…» (`apps/mobile/src/ask-options.ts:107-143`). No client code is needed.
- **`remember` exists only under auto-accept**, on a first contact or a once-per-session disclosure
  (`desktop-lease.ts:318-499`). Terminal, password-field and after-web asks carry none.
- **Auto-accept never answers a `desktop_action`** (`packages/core/src/permission.ts:609-611`).
- **«Allow once» already runs on a one-shot**: with no lease chosen, `armFor` arms one token for this
  op (`desktop.ts:1643-1653`). Only the `remember` call makes it lasting.
- **A launch alias needs an existing grant** (`desktop-leases.ts:317-325`), so a launch allowed once
  aliases nothing.

### Design

**D1. The option set (core `ask-choices.ts`, the `desktop_action` branch).** One new id,
`DESKTOP_SESSION_OPTION = "desktop_session"`.

| Ask | Options, in order |
|---|---|
| remembers (`desktopSession`) | `allow_once` «Allow once» quick · `desktop_session` «Allow for this session» lasting, `{allowed, scope: "session"}` · Deny · reply |
| grants a lease, no remember (auto-accept off) | unchanged: Allow once · Allow 10 min · Deny · reply |
| hard | unchanged: Allow once · Deny · reply |

`allow_once` is always «Allow once». `DESKTOP_SESSION_ALLOW_NAME` becomes the new option's label. If a
request carries both flags, the session row wins and the lease is not offered.

**D2. The gate (`desktop.ts:1397-1414`).**

- Remember only when `askable.remember !== undefined && answer.scope === "session"`.
- `lease` also requires `askable.remember === undefined`: an ask that did not offer the lease cannot
  open one, even from a forged answer.

After «Allow for this session» the first action runs on a one-shot and the next is lent through the
existing `grant` verdict. This is what that button does today.

**D3. The request (`desktopAskRequest`, `desktop-lease.ts:667-706`).**

- `desktopLease` is set only when `decision.grants && decision.remember === undefined`.
- **Titles** (the scope now belongs to the answer, as D4b did for the ten minutes):

| Case | Title |
|---|---|
| remembers an app | `Let tentacle control “TextEdit”?` |
| remembers a disclosure | `Read the clipboard` / `Capture the whole screen` |
| grants a lease | unchanged (`Type into “Untitled”`) |
| every time, the reason only restates the op | `Launch “TextEdit” · asked every time` |
| every time, the reason adds something | `Launch “Terminal” · asked every time: a terminal or an editor can answer tentacle's own prompts (Terminal)` |
| every time, after a web read | `Launch “TextEdit” · asked every time: after reading evil.example` |

- One pure helper returns what the reason adds. It compares the reason with the op's own constant
  (`HARD_REASONS[op]`, and «the whole screen» for `display_capture`), bare or in its
  `firstContact(…, app)` form. Equal → nothing; followed by ` — ` → the rest; anything else → the
  whole reason. The decision object and its `reason` do not change.
- `launch` with a non-blank app gives the base `Launch “<app>”`; blank keeps «Launch an app». The name
  is written by the model, so for display it becomes one line (control characters and whitespace runs →
  a space) of at most 80 characters, ending in «…» when cut. The same display form is used in the
  «Let tentacle control» title when it comes from `action.app`. Grants keep using the raw name.
- **Detail:** an app first contact on a window starts with the action, `Close “Untitled”`, before
  `TextEdit · w1`. «Allow once» approves one action, so the person must see which one. A launch
  already says it (`launch TextEdit`).

**D4. Client mapping.** Delete the branch that derives `desktopSession` from the NAME of `allow_once`
(`packages/client/src/permission-router.ts:335-342`): that name no longer occurs there and nothing on
a client reads the flag.

**No protocol change.** Option ids are opaque and `lasting` is already on the wire: no `protocol.d/`
note. An older client draws the new option by its fields.

#### Orchestrator decisions

- **OD1 — no «Allow 10 min» on a remembering ask.** The owner asked for three options. Under
  auto-accept that choice already granted the app too, so its label was not true. It stays when
  auto-accept is off.
- **OD2 — the disclosures get the same split.** Whole screen and clipboard read share the code and the
  lock-screen fault.
- **OD3 — «for this session?» leaves the title.** A lock screen shows the title beside an Approve that
  now means once.
- **OD4 — the title fix covers every restated reason** (close, list, clipboard, whole screen), not
  only launch: one rule, same defect. Reasons that inform are kept, the after-web one above all.
- **OD5 — no phone layout change.** On the phone «Allow for this session» sits behind «…», where the
  approved generic-ask D3 puts every lasting option; the card shows Deny · Allow once. The TUI shows
  all three as rows. A visible third capsule would change every shell ask, or need a kind check in the
  client. If the owner wants it on the card, that is a separate layout task.

### Files

1. `packages/core/src/ask-choices.ts` — D1.
2. `packages/core/src/desktop-lease.ts` — D3 and its doc comment.
3. `packages/core/src/permission.ts` — comments only: `desktopLease`, `desktopSession` (`:149-166`),
   `DESKTOP_SESSION_ALLOW_NAME` (`:229-237`).
4. `packages/tools/src/desktop.ts` — D2 and the gate's comments. The tool descriptions stay true and
   do not change.
5. `packages/client/src/permission-router.ts` — D4 and the unused import.
6. Tests below.
7. `changelog.d/desktop-ask-buttons.fixed.md`:
   `- **Desktop control: «Allow once» is really once.** With auto-accept on, the first ask for an app now offers Deny, Allow once (this action only; the next one asks again) and Allow for this session. Approving from the lock screen allows one action and no longer lends the app for the session; the whole screen and the clipboard work the same way. The launch ask names the app: «Launch “TextEdit” · asked every time».`

### Failure modes

| Case | Result |
|---|---|
| Lock screen, notification, Live Activity, `y`, Enter on the preselected row | `allow_once`: one action, no grant |
| `desktop_session` sent for an ask that did not offer it (hard, auto-accept off) | Not offered → refused by the daemon's lookup |
| `scope: "session"` reaching the gate on an ask with no `remember` | Nothing remembered (D2 needs both) |
| A `lease` answer on a remembering ask | No lease; a one-shot for this action |
| Auto-accept switched while the ask is pending, then «Allow for this session» | The action runs; the next decision sees the new generation or the switch off and voids the grant (`desktop-leases.ts:339-351`, `desktop.ts:681-697`) → asks again |
| A person's stop, then an ask in the same turn | No `remember` in a revoked turn: the lease set, as today |
| After a web read | Hard, no `remember`: two options, the title names the page |
| `desktop_do` allowed once | One call is one action: its steps run, the next call asks |
| Launch allowed once, then typing in that app | Asks again (no grant, so no alias) |
| Deny, cancel, dismissed, no one to ask | Unchanged: nothing is done |
| Older phone or TUI | Draws the lasting option by its fields |

### Tests

Each one red first. The mutation that must turn it red is in brackets.

**Tools** (`packages/tools/test/desktop-actions.test.ts`, auto-accept block):

- T1 `allow_once` on a first contact: the action runs on a one-shot, `grantView` is undefined, the
  next action asks again. [remember on any allow]
- T2 `scope: "session"`: one ask, then another window of that app runs unasked. [never remember]
- T3 the same pair for `clipboard_read`. [remember disclosures on any allow]
- T4 a launch allowed once, with a reply naming the app: a later `desktop_type` in it asks.
- T5 a forged `lease` on a remembering ask opens no lease. [drop the new guard]
- T6 a session answer on a hard ask (terminal) remembers nothing.

**Core:**

- `ask-choices.test.ts`: the D1 rows exactly, the session row's response, `validateAskChoices` → null,
  and `quickOf(…, "allow")` is `allow_once`. [mark the session option quick; offer the lease too]
- `desktop-lease.test.ts`: every D3 title as an exact string, including the after-web one [return no
  extra reason → the page name is lost]; a multi-line and a 200-character app name; a remembering ask
  has no `desktopLease`; the detail names the action.

**Daemon** (`desktop-permission-map.test.ts`): replace the «names it» case with the three options;
`desktop_session` → `{ allowed: true, scope: "session" }`, `allow_once` → `{ allowed: true, scope: "once" }`;
`pushAskOptions` + `quickOf` and `liveActivityAskOptions` give `allow_once`.

**Clients, no source change:**

- TUI `desktop-action-choices.test.ts`: the three rows; `y` → `allow_once`, `a` → `desktop_session`.
- Phone `ask-options.test.ts`: capsules Deny · Allow once*, «Allow for this session» in the menu.
- Update `permission-sheet-desktop.test.ts`; delete the `desktopSession` case in
  `packages/client/test/desktop-action-permission.test.ts:122-137`.

**Journey** (`packages/daemon/test/desktop-ask-buttons-journey.test.ts`, the rig of
`desktop-pause-journey.test.ts:60-190`: real daemon, real toolset and lease store, a phone with its real
`initialize` capabilities). *The person approves from the lock screen → that one action runs → the next
action on the app asks again → «Allow for this session» in the app → the third action runs unasked.*
The first answer is picked with `quickOf` from the received options, the second by its `lasting` flag.
Rules crossed: single broker, auto-accept, quick answers. Red today at the second ask. Poll with
`until`, never a sleep.

**Existing harnesses.** Those that answer a bare `{ allowed: true }` or take the lease to lend an app
must answer `scope: "session"` when `req.desktopSession` is set: `desktop-actions.test.ts:127-143`,
`turn-taint-journey.test.ts` (its `ask`), `desktop-pause-tools.test.ts:73`, and any other that turns
red. Expected new pins, not regressions: the first arm of a lent app is `once` instead of `lease`, and
T3/T3c/T3d, which stop the app's LEASE, need one more lent action to open it. The two
`toContain("for this session")` title checks (`desktop-actions.test.ts:974`,
`turn-taint-journey.test.ts:150`) and the two exact titles in `desktop-lease.test.ts:594`
and `:648` (the separator is now ` · `) move to D3's strings.
Never weaken a «how many asks» count to make a test pass.

**Order:** tools T1–T6 red → core D1 + D3 → gate D2 → client D4 → harness updates → journey →
`bun run check`.

**Live use** (AGENTS §10): on the owner's Mac with the phone, auto-accept on — Approve from the lock
screen, then a second action on the same app must ask again. Not reachable by the agent: the
orchestrator asks the owner.

### Debt (not in this task)

- The launch ask never shows the `args` it will pass: the payload is only `launch <app>`
  (`desktop.ts:2768`). The person approves an argv they cannot see.

## Execution

*— claude-sonnet-5-5, 2026-12-18*

**Load-bearing check: holds.** `responseFor` returns the chosen option's own `response`, and the desktop
gate reads the broker's answer directly. No wire or schema change, so no `protocol.d/` note and no
`protocol.json` change.

**Repro** before the change: 0 pass, 3 fail (as in Context). After: 3 pass, 0 fail.

**Done (D1–D4, OD1–OD5):**

- D1 `ask-choices.ts`: `DESKTOP_SESSION_OPTION`; a remembering ask offers once · session · deny.
- D2 `desktop.ts`: remember only on `scope: "session"`; no lease on a remembering ask.
- D3 `desktop-lease.ts`: titles, `reasonAdds`, `displayName`, the action in the detail, `desktopLease`
  only without `remember`. Comments in `permission.ts`.
- D4 `permission-router.ts`: the name-derived `desktopSession` branch is gone.
- Changelog fragment.

**Red first:** tools 5 fail (four of the six new cases and the title); core 6 fail. Green after.

**Mutations (each red, then reverted):**

| Mutation | Red |
|---|---|
| remember on any allow | AB1, AB3, AB4, journey (second ask never arrives) |
| never remember | AB2, journey, others (16 fail) |
| drop the `remember === undefined` lease guard | AB5 |
| mark the session option quick | `ask-choices` D1 rows |
| offer a second narrow option on a remembering ask | `ask-choices` D1 rows |
| `reasonAdds` returns "" | exact titles, rule 5b title, turn-taint journey |

**Drift from Implementation:**

- The new tools cases are `AB1`–`AB6` (the plan's T1–T6): `T2`, `T3` were already taken in that block.
- The journey test was written after the code, so its red is the first mutation above, not a run on
  the base commit.
- AB2 and AB6 are guards: green before and after.
- Expected new pins in `desktop-actions.test.ts`: the first action on a lent app arms `once`; T3, T3c,
  T3d and R2 take one more lent action to open the lease they stop. No ask count changed.
- `desktop-pause-tools.test.ts` needed no change (auto-accept off).
- `bun install --frozen-lockfile` was run in the worktree so the phone tests could resolve.

**Checked:** 11 touched test files, 268 pass, 0 fail; `biome check` on the changed files; `tsc -p
apps/mobile`. The full gate is the orchestrator's. No simulator e2e run (no phone source change).

**Live use: not done** (needs the owner's Mac and phone; see Tests). The task stays in `execution`.

### Fix round 1

*— claude-sonnet-5-5, 2026-12-18*

- **Finding 1 (MEDIUM): fixed.** `desktop-lease.ts`: the window title inside an app first contact's
  detail is one line of at most 40 characters (`DETAIL_TITLE_MAX`), so what follows it survives the
  lock screen's 160-character cut. The ask's title is unchanged.
- **Red first:** «a long window title never hides what will be typed», 70 pass, 1 fail (the payload was
  not in the first 160 characters). Green after.
- **Mutation:** the uncapped title back in the detail → the same test red (70 pass, 1 fail); reverted.
- **Checked:** `desktop-lease`, the journey, `desktop-permission-map`, `desktop-actions` and
  `turn-taint-journey` tests; `biome check` on the two changed files. No simulator run (no phone source
  change).

## Review

*— claude-opus-5-5, 2026-12-18* (fresh context; the planner was the same model, the executor was not)

**Verdict: REQUEST-CHANGES** (one MEDIUM; the grant logic itself holds).

1. **MEDIUM — a long window title hides what «Approve» will type.** `packages/core/src/desktop-lease.ts`,
   the `detail` array of `desktopAskRequest`: an app's first contact now puts `Type into “<title>”`
   BEFORE the payload, with the title uncapped. The Live Activity shows only this detail (never the
   ask's title) and clips it at 160 characters (`ACTIVITY_PREVIEW_MAX`,
   `packages/daemon/src/live-activity-notifier.ts:694`). Measured with a 150-character title: the lock
   screen shows `Type into “xxx…` and none of `type "rm -rf ~/work"`, beside Approve. With auto-accept
   off (the old detail shape) the payload is visible. The title belongs to the app (a document, a mail
   subject), so this breaks O6, «a person approving must see the text».
   Fix: cap the title in the detail, or put the payload first. Test: a 200-character title → the
   payload is inside the first 160 characters.

**Gate:** `bun run test` 28403 pass, 24 skip, 0 fail (the diff adds no skip); lint and typecheck clean.
Touched files: 261 pass, 0 fail.

**Mutations (all RED, files restored, tree clean):** remember on any allow (4, journey included) ·
never remember (18) · drop the lease guard (AB5) · session option answers `once` (4, journey included) ·
`desktopLease` on a remembering ask · drop the action from the detail · drop the web source · raw
launch name.

**Attacks tried:**

- A quick answer that still grants the app: none found. Push, Live Activity, `y` and notifications use
  `quickOf`, which refuses `lasting`; the gate needs `scope: "session"`.
- `scope: "session"` becoming a tool rule: no, the desktop tools do not pass through the generic gate.
- Forged `lease` / `session` answers on an ask that did not offer them: nothing opened or remembered.
- Launch allowed once, then the alias: no grant, so no alias.
- Long title against the lock-screen clip: finding 1.

**Not done:** no simulator run (no phone source in the diff; no e2e flow names this ask). Live use is
still pending the owner. The base-commit repro was not re-run; the «remember on any allow» mutation
restores that behaviour and turns the journey red.

**Executor:** followed the plan and declared its drift honestly. Finding 1 is in the approved plan (D3,
«Detail»), not an executor error.

### Round 2

*— claude-opus-5-5, 2026-12-18* (commit `07bf39593`)

**Verdict: PASS.** No new findings.

- **Finding 1: fixed.** The window title in the detail is one line of at most 40 characters. The same
  probe with a 150-character title now shows the whole `type "rm -rf ~/work"` inside the lock screen's
  160 characters (detail 198 → 88). The ask's own title is unchanged.
- **Mutations (all RED, files restored):** uncapped title in the detail · cap widened to 140 · the cap
  ignored in `displayName` · the action dropped from the detail. The round 1 mutations are still RED.
- **Regressions:** none. The app-name cap stays at 80 and its test still pins it.
- **Gate:** `bun run test` 28404 pass, 24 skip, 0 fail; lint and typecheck clean.
- **Still open:** live use on the owner's Mac and phone. No simulator run (no phone source changed).
