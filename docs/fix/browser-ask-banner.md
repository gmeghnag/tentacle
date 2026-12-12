# fix/browser-ask-banner — the ask's hand row missing after reopening the app on a browser ask

> **Status:** context (Implementation NOT approved: the simulator repro is still missing, see Owner questions)
> **Branch:** `fix/browser-ask-banner`
> **Size:** S–M · **Blast:** cross-module · **Suited:** Opus executes; standard Review (fresh context if the fix touches the sheet stack in `SessionScreen.tsx`)
> **Changelog:** `changelog.d/browser-ask-banner.fixed.md` (once the root cause is known)

Type: fix · Size: S–M · Blast: cross-module · Suited: Opus

## Context

*— claude-opus-5-5, 2026-12-13*

**Report (owner, 2026-12-13):** «quando il browser chiede di aprire il browser non
vedo il banner in alto con la manina». Characterized with the owner: the app was
closed or in the background when the browser tool's ask arrived (a
`browser_action` ask: open/navigate to a new domain); the owner opened the app
from there; the row with the hand did not show. The owner does not remember
whether a shell ask behaves the same in that situation.

**Which surface has the hand.** `AskSlim` draws `hand.raised`
(`apps/mobile/src/ui/AskSlim.tsx:40`). It is used in two places:
- the banner under the session header, `AskBanner` (`apps/mobile/src/ui/AskBanner.tsx:22`,
  mounted at `apps/mobile/src/screens/session/HeaderPane.tsx:191`), shown ONLY for a
  PARKED ask: `askBanner` returns `null` unless `state.parked`
  (`apps/mobile/src/ask-park.ts:80`);
- the ask sheet's peek detent (`apps/mobile/src/screens/PermissionSheet.tsx:102`,
  `askSurface(0) === "slim"`, `ask-park.ts:125`). A new ask opens at the card
  detent (1), not the peek (`SessionScreen.tsx:1654`, `createAskDetentFeed(initial = 1)`).

So by design an ask that is NOT parked shows as the sheet (the card with
Allow/Deny), never as the hand banner. "No banner" alone is expected for an ask
the person never swiped away; it is a bug only if NOTHING showed (neither the sheet
nor the banner), or if the ask had been parked before and came back unparked.

**What is ruled out (empirical + source), 2026-12-13:**

1. *The phone's ask path does not depend on the kind.* Scratch repro through the
   real sheet controller (`createPermissionSheet`) and the pure surface rules
   (`askPresented`, `askBanner`, `askSurface`), shell vs `browser_action`, a fresh
   ask and a re-delivered parked one (`wasParked`):

   ```ts
   // .tentacle/tmp/browser-ask-banner/repro.test.ts (run with `bun test <file>` from the worktree)
   import { expect, test } from "bun:test";
   import { BROWSER_ACTION_TOOL, type PermissionRequest } from "@tentacle/core";
   import { askBanner, askPresented, askSurface } from "<worktree>/apps/mobile/src/ask-park.ts";
   import { createPermissionSheet } from "<worktree>/apps/mobile/src/permission-sheet.ts";
   const shell: PermissionRequest = { tool: "shell", level: "ask", title: "Run a command",
     detail: "ls", input: { command: "ls" }, reply: { maxChars: 2000 } };
   const browser: PermissionRequest = { kind: "browser_action", tool: BROWSER_ACTION_TOOL,
     level: "ask", title: "Open example.com", detail: "a new domain", input: {}, browserAuto: true };
   for (const [name, req] of [["shell", shell], ["browser_action", browser]] as const) {
     for (const parkedBefore of [false, true]) {
       test(`${name} · wasParked=${parkedBefore}`, async () => {
         const sheet = createPermissionSheet({ now: () => 1000, wasParked: () => parkedBefore });
         void sheet.requester(req, { requestId: "r1", signal: new AbortController().signal });
         await Promise.resolve();
         const v = sheet.view();
         const asking = v.kind === "asking";
         const parked = v.kind === "asking" && v.parked;
         console.log(JSON.stringify({ name, parkedBefore, kind: v.kind, parked,
           sheetPresented: askPresented({ asking, parked, drawerOpen: false, presentable: true }),
           peekSurface: askSurface(0), banner: askBanner(v, sheet.queued, { kind: "main" }) }));
         expect(asking).toBe(true);
       });
     }
   }
   ```

   Output:

   ```
   {"name":"shell","parkedBefore":false,"kind":"asking","parked":false,"sheetPresented":true,"peekSurface":"slim","banner":null}
   {"name":"shell","parkedBefore":true,"kind":"asking","parked":true,"sheetPresented":false,"peekSurface":"slim","banner":{"title":"Run a command","originShort":"Main agent","more":0}}
   {"name":"browser_action","parkedBefore":false,"kind":"asking","parked":false,"sheetPresented":true,"peekSurface":"slim","banner":null}
   {"name":"browser_action","parkedBefore":true,"kind":"asking","parked":true,"sheetPresented":false,"peekSurface":"slim","banner":{"title":"Open example.com","originShort":"Main agent","more":0}}
    4 pass
   ```

   Identical for both kinds. The client maps the kind only from the tool name
   (`packages/client/src/permission-router.ts:192`); the only kind branch on the
   phone's ask is the switch row (`apps/mobile/src/ask-card.ts:80`), which draws no
   surface decision.
2. *The push is sent for a `browser_action` ask as for any other.* The notifier
   feeds the rules on every `permission_request` update, with no kind test
   (`packages/daemon/src/push-notifier.ts:576-578`), and builds the ask payload
   from the held update's tool, title and offered options, again with no kind test
   (`push-notifier.ts:305-324`). The rules carry no kind at all
   (`packages/daemon/src/push-rules.ts:122`). Not confirmed on a device.
3. *The tool raises it through the single broker like any ask:* `gate` calls the
   session's one requester with `kind: "browser_action"`, `origin: "call"`
   (`packages/tools/src/browser.ts:523-545`). The daemon answers it itself only
   when the session's browser switch is on and the ask is not hard
   (`packages/daemon/src/hosted-session.ts:2208`) — then no ask is shown anywhere,
   by design.

**Not yet reproduced:** the simulator matrix (AGENTS §1). In this chain both
`xcrun simctl …` and `scripts/e2e-gate.sh <sim> --only …` stopped at a permission
prompt nobody could answer, so no frame was captured. The e2e harness also has no
`browser_action` trigger: the mock model never calls a browser tool
(`apps/mobile/e2e/mock-model.ts`, no `browser_open`), and the real tool needs Chrome
plus the extension. Because 1–3 show the phone, the push and the broker do not
depend on the kind, the next repro does not need a browser ask: the same matrix
with the existing `EDIT` ask (flow 10's `10-laptop-edit.js`) decides whether the
bug is about the SITUATION (resume / cold start from a push), which is where every
remaining hypothesis lives.

**Repro to run next (executor, on the simulator from the task brief):**

| # | ask | situation | frames to capture |
|---|-----|-----------|-------------------|
| A1 | `EDIT` (laptop-raised, flow 10) | app foreground, in the session | `perm-sheet` up at the card |
| A2 | same | sheet up → Home → back **without** relaunch (`xcrun simctl launch` on the running app) | sheet re-presented? banner? nothing? |
| A3 | same | sheet swiped down (parked) → Home → back | `ask-banner` visible? |
| A4 | same | app killed → ask raised → open from the push (or cold launch + `_unlock` + open the session) | sheet / banner / nothing |
| A5 | same | another screen (sessions list / another session) when it arrives | what shows, and after opening the session |

Hypotheses, each falsified by one row:
- **H1 (resume, A2):** backgrounding drains the sheet as a PLANNED pop
  (`SessionScreen.tsx:1766-1771`, `sheetHidden` = not `active`,
  `apps/mobile/src/sheet-plan.ts:885`), so the ask stays not-parked; on return,
  if the re-push does not happen, neither the sheet nor the banner is drawn.
- **H2 (cold start, A4):** the session opens under the lock / before it is in
  front; the push is skipped while `!inFront` (`SessionScreen.tsx:1787`) and must
  be retried when it comes in front (the effect lists `inFront`, :1808 — check it
  actually changes).
- **H3 (expectation only):** everything works and the owner saw the card, not the
  banner — then the fix is a decision (show the hand row when an ask arrives while
  away?), which is the owner's.

### Owner questions

1. When you opened the app on that browser ask, did you see the ask card coming
   up from the bottom (with Allow / Deny), or nothing at all? (The hand row only
   shows for an ask you had swiped down; a new ask opens as the card.)
2. Did you open the app by tapping the notification, or from its icon?

### Orchestrator decisions

- None taken: AGENTS §1 forbids a fix before a repro, and the simulator steps need
  a permission this chain does not have. The orchestrator (or an executor with
  simulator access) runs the matrix above; the plan is written from its frames.

## Implementation

*— claude-opus-5-5, 2026-12-13*

**Not approved — blocked on the repro.** Every layer that could depend on the
ask's kind has been shown not to (Context 1–3), so the root cause is in the
resume / cold-start presentation path or in the expectation. The plan's shape once
A1–A5 name the failing row:

- **Load-bearing assumption:** the failing row is kind-independent (reproduces
  with the `EDIT` ask). If it reproduces ONLY with a `browser_action` ask, stop
  and re-plan: then a browser-only difference exists outside the modules above.
- **Design (H1/H2):** the decision "an asking, unparked ask on a session in front
  and active must be presented — else parked and bannered" moves into a pure
  function in `apps/mobile/src/ask-park.ts` (AGENTS §7: logic in pure modules),
  read by `SessionScreen.tsx`'s loop; a component change is render-only.
- **Design (H3):** owner decision; no code before it.
- **Tests:** a red-first unit test on the pure function for the failing situation
  (`apps/mobile/test/ask-park.test.ts`), plus an e2e step in
  `apps/mobile/e2e/flows/10-background-ask.yaml` asserting `perm-sheet` or
  `ask-banner` after the return, with a screenshot before/after.
- **Failure modes to cover:** the ask settled elsewhere while away (nothing
  shown, no stale banner); two asks queued (banner `+1`); the lock covering the
  session at return; a re-delivered ask with a park note (opens parked).

## Execution

## Review
