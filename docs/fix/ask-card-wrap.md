# fix: the permission sheet's actions wrap on narrow iPhones

Type: fix · Size: S · Blast: contained · Suited: any

## Context

The simulator QA for TestFlight build 5 (01/12) failed on an iPhone 17 Pro
(402 pt). A desktop ask has four actions: `…`, Deny, Allow once and Allow 10 min.
They did not fit in one row, and the primary, «Allow 10 min», ran off the right
edge. The QA screenshots `CLIPPED-iphone17pro-402pt-{light,dark}.png` show it in
both light and dark. Build 4's QA used a 440 pt screen, so this went unseen there.

*— claude-opus-5-5, 2026-12-01*

## Implementation

- **Load-bearing assumption:** the row is `styles.actions` in
  `apps/mobile/src/ui/AskCard.tsx`. It is `flexDirection: "row"` with no wrap,
  and its children are fixed-size capsules.
- **Design:** add `flexWrap: "wrap"`. With `justifyContent: "flex-end"`, the
  `gap: 10` spacing and the `…` button's `marginRight: "auto"`, the actions that
  do not fit drop to a second, right-aligned line. Every action stays reachable.
  A row that fits looks the same as before.
- **Files:** `apps/mobile/src/ui/AskCard.tsx` (one style line),
  `apps/mobile/test/ask-card-wrap.test.ts`.
- **Failure modes:** a wider screen, or an ask with fewer actions, fits in one
  row, so nothing changes there.
- **Tests:** a source-pin test, in the same style as
  `workflow-start-wiring.test.ts`. The real check is the e2e flow
  `51-desktop-control` on the 402 pt simulator.

*— claude-opus-5-5, 2026-12-01*

## Execution

The fix is as planned. The test was red on the unfixed code (0 pass, 1 fail)
and green after the fix (1 pass, 0 fail).

*— claude-opus-5-5, 2026-12-01*

## Review

*(pending)*
