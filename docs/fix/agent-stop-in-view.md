# fix/agent-stop-in-view — Stop must not scroll away when a message is sent

Type: fix · Size: S · Blast: contained · Suited: any

## Context
*— claude-opus-5-5, 2026-12-20*

Found by the full app gate on the second test Mac (flow 27, 440 pt phone, main
`db7501bb5`), before iOS build 21. Since `fix/agent-message-below-fold` a message
sent to a running agent scrolls the list to its end. `Stop` was the list's first
row, so it scrolled out with the steps, under the fixed "‹ Activity" line: the
flow's tap on it went BACK to the list of agents, with no "Stop agent" question.
For a person: after a message, Stop is gone until they scroll up.

## Implementation
*— claude-opus-5-5, 2026-12-20*

`SubagentDetail.tsx`, running half: the line with "LATEST STEPS" and Stop moves out
of the `ScrollView`, above it, exactly as the Finished half already has its line
("REPORT", "Show in chat", "Copy"). Nothing else moves; the scroll rule is the same.

Failure modes: many steps or a short sheet (the line takes its own height, the
list shrinks and scrolls); the agent ends while the person looks (the half is
replaced, as before).

## Execution
*— claude-opus-5-5, 2026-12-20*

- Test `subagent-detail-scroll.test.ts` «Stop stays above the list»: red on the old
  component, green on the new one.
- Flow 27: steps unchanged (it was right), the reason written next to the tap. Green on iOS 26.5 at 440 pt and at 402 pt;
  flow 52 green at 402 pt too. The detail looked at in light at 402 pt.

## Review
