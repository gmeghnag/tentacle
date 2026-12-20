# fix/desktop-flows-after-merge — Three flows red on the 402 pt simulator after the merges

> **Status:** review
> **Branch:** `fix/desktop-flows-after-merge`
> **Size:** S · **Blast:** contained (e2e flows, the mock model, the tests' fake helper; no product file) · **Suited:** Opus, as two of the three touch consent and privacy
> **Changelog:** none (test only: users see no change)

## Context

*— claude-opus-5-5, 2026-12-20*

The mobile gate of build 21 (run 1797774599198, main `46b22067f`, simulator `0FA4B51F`, 402×874 pt) had three red flows besides 27 and 52 (`fix/agent-message-below-fold`). 63 and 51c are about what the person sees of the control of the whole computer, and which windows may be looked at, so they were taken as product defects until shown otherwise. None is one.

| Flow | Seen | What it is | Brought by |
|---|---|---|---|
| 63-desktop-whole-pc | `Paused · N min` never shows | The flow. The pause lasts as long as the phone's turn; that turn lasted 130 ms | `caea5403e`, a wanted rule |
| 51c-desktop-view | Notes only, `3 not shown` | The fake helper. It named three windows without saying which app they are | `bcd29e591`, a wanted rule |
| 60-sessions-swipe | `section-active` not on the screen | The flow. It asked where the list was scrolled | none: `95af4ba61` wrote it so |

**63.** The rule: `docs/feat/desktop-whole-pc.md`, «The owner's three points», 1 «True between two actions»: the state follows a turn that «starts, ends, or is steered from elsewhere». D5: a suspended consent «comes back by itself within the duration». Before `caea5403e` only a desktop action judged the state, so `Paused` stayed on after the turn was over.
- The app's log: `turn-start` 15:22:51.352, `turn-end` 15:22:51.485.
- The gate's `failure-screen.png` has no banner, but it is taken after `onFlowComplete`, which restarts `serve` without the helper. Maestro's own picture at the failing step (`screenshots/step-121-…png`) shows `Whole computer · 60 min`, `Browsers and terminals ask`, `■ Stop`.
- `tellTurnOrigin` made a no-op: the journey «a phone turn with no desktop step pauses it on both clients, and its end brings it back» goes red. As it is: 9 pass.

**51c.** The rule: `docs/fix/desktop-app-identity.md` D3: «A MISSING identity is the same as `{}`», so the window is withheld. The real helper always sends it (`testEveryReplyCarriesTheIdentity`). `bcd29e591` (18/12 17:32, ten minutes after the flow's last green) gave the fake's Notes and Chrome an identity; the three windows of the person's view (Mail twice, Terminal) came from another branch and got none when the two met. The product did the safe thing.

**60.** The unarchive worked: the row left Archived. The list stays where it was, and Maestro leaves out of its tree an element with less than a tenth of it on the screen: 170 pt of the active section showed, so a section over 1700 pt (25 rows and more, left by 84 flows) is «not there», though its last rows are. The count stays 20 because the detached cap archived another session in its place (`docs/feat/sessions-swipe.md`, review finding 1). Every green of this flow in a long run was on the 440 pt simulator; on 402 pt it had passed only in a run of 3 flows (1797311890060). This was the first long run of it on 402 pt.

**Two more of the same kind**, met while making the three green on this simulator; neither is a product defect:
- **60, the drifting swipe** started at 29 % of the height: 253.5 pt here, and the list's first row begins at 254 (run 1797782648203). It hit only when a long list had scrolled by a few points. The same red, on this simulator, in three runs of 14 and 15/12. In the flow since `64ad3e87e`.
- **51c, the two shots of a picture** were 348 ms apart, not «a whole second»: `waitForAnimationToEnd` ends as soon as two looks are equal. In landscape the bar had not stepped, and a live picture read as frozen (run 1797783589908). The same check between those shots and the flow's next one, 184 ms later: 1536 points moved. In the flow since `854e8d77c`.

**Repro** (51c; the two others are above), the new test on the code before the fix:

```
$ bun test apps/mobile/test/e2e-desktop.test.ts
    "hiddenCount": 1,
-   "notShownCount": 0,
+   "notShownCount": 3,
+   "windows": [ { "app": "Notes", "id": "w-notes", … } ]
(fail) flow 51c's list > the phone is offered every window the flow taps, none withheld
```

## Implementation

*— claude-opus-5-5, 2026-12-20*

**Load-bearing assumption:** the daemon's rules are as decided, and only what feeds or reads them is behind. Shown above by running each.

- **63** holds the phone's turn (`GATED`) after its desktop step, sees `Paused` and why, Stop in reach, then lets the turn end and checks the new half of the rule: the same consent is back, with no question. Then Stop, as before. It checks more than it did. The mock takes `GATED CALL <tool> {…}` on one line, as Return sends in the phone's composer.
- **51c**: the fake helper says what Mail and Terminal are. The two shots of a picture are a second apart, always: a wait that only the picture going away can cut short (and then the second shot fails).
- **60**: the row's own label (`Archived` / `Idle`) says which list it is in, not a section that may be off the screen. It also ties the row to the list, which `section-active` did not. The drifting swipe starts at 31 %, inside the row on both phones, with the same drift.

**Files:** `apps/mobile/e2e/flows/63-desktop-whole-pc.yaml`, `apps/mobile/e2e/flows/60-sessions-swipe.yaml`, `apps/mobile/e2e/flows/51c-desktop-view.yaml`, `apps/mobile/e2e/mock-model.ts`, `packages/cli/test/fixtures/fake-desktop-helper.ts`; tests `apps/mobile/test/e2e-{desktop,flows,mock-gated}.test.ts`.

**Tests, red first:** `flow 51c's list` (the fake helper through the real link and the daemon's own wiring, `desktopToolsetOf`; without that wiring it is green on the old fixture); `flow 60 knows an unarchived row by its own label` (against the app's `sessionMeta`); `flow 63 looks at the pause while the phone's turn is HELD` (against the app's `wholePcText`); the one-line `GATED CALL`; `flow 60's drifting swipe starts inside the list's first row`; `flow 51c's two shots of a picture are a whole second apart`.

## Execution

*— claude-opus-5-5, 2026-12-20*

On `0FA4B51F`, the lock `sim.lock` held, only the three flows (`scripts/e2e-gate.sh <udid> --only 63-desktop-whole-pc,51c-desktop-view,60-sessions-swipe`):

| Run | 63 | 51c | 60 | |
|---|---|---|---|---|
| 1797782648203 | pass | pass | fail | the drifting swipe, half a point above the row |
| 1797783589908 | pass | fail | pass | the two shots 348 ms apart |
| 1797784207872 | pass | pass | pass | `GATE PASS — 3 passed, 0 failed` |
| 1797784770218 | pass | pass | pass | `GATE PASS — 3 passed, 0 failed` |

In `63-banner-paused-light.png` the phone shows `⏸ Paused · 60 min`, `Started elsewhere: every app asks`, `■ Stop`, while its turn runs.

**60 on a long list.** The two runs above have 8 active rows. On the gate's own recorded tree of the failing step: `section-active` is not in it (the old check, red), and the unarchived row is no longer labelled `Archived`, while 10 others are (the new check, green). With 25 active and 20 archived sessions (a temporary seed, not committed) the flow passes on the simulator: run 1797786435326, `GATE PASS — 1 passed`.

**Gate:** the first full `bun run test`: 30285 pass, 29 skip, 1 fail, mine (the new test's Windows skip was not declared in `scripts/test/posix-only.test.ts`). Declared; run again: 30286 pass, 29 skip, 0 fail. Typecheck and lint clean.

**Drift:** the two extra causes (Context) came up in runs 1 and 2. They are in the same two flows and were fixed here.

**Not verified:** the whole suite of flows on this simulator, and any of the three on the 440 pt one, after the change.

## Review

