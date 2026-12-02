# fix/e2e-27-group-tap

> Type: fix · Size: S · Blast: contained (one Maestro flow, no product code) · Suited: any model

## Context

After fix/tool-group-e2e-flows, `27-activity` still failed on the 402 pt
iPhone 17 Pro sim (build-6 gate 03:48 + QA 04:42, 2 of 2), passing on 440 pt.
Maestro log: the tap hit `group-group:r17` (bounds [0,696][402,730],
`Ran 1 tool · 1 command, collapsed`) yet the group stayed closed. While job #1
runs, the hub rests at the screen's centre (docs/feat/mobile-hub-center.md)
and at 402 pt sits over that row's centre, where Maestro taps.

*— claude-opus-5-5, 2026-12-02*

## Implementation

Before the tap, wait for `session-activity` to disappear (the job ends, the hub
returns to its corner); tap by id + label. The same wait already followed the
assertions, and nothing between them clears the pill, so no assertion changes.

*— claude-opus-5-5, 2026-12-02*

## Execution

Red: id+label tap alone (no wait) still FAILS at 402 pt (232 s), which rules
out the selector. Green with the wait: 402 pt PASS (212 s), 440 pt PASS (194 s).
No changelog (test-only).

*— claude-opus-5-5, 2026-12-02*

## Review

In-context (contained, S). Debt for the owner: the centred hub can cover a
transcript row and swallow its tap on a 402 pt phone while something runs.
That is a design question (mobile-hub-center), not changed here.

*— claude-opus-5-5, 2026-12-02*
