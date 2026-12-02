# fix/tool-group-e2e-flows

> Type: fix · Size: S · Blast: contained (two Maestro flows, no product code) · Suited: any model

## Context

Build 6's full e2e gate (main e6aae980, 02/12 03:03) failed `27-activity` and
`41-file-view-shots` twice. Failure screenshots show a closed group row
(`❯ Ran 1 tool · 1 command`, `❯ Ran 4 tools`): since feat/tool-group (rule 1,
≥ 2 consecutive calls → one closed group) the steps the flows assert on are
inside the closed group. Review round 1 of tool-group adapted `29`/`38` and
added `53`, not these two. Not a product bug.

*— claude-opus-5-5, 2026-12-02*

## Implementation

Same pattern as `29-tool-rows.yaml:70-72`: tap `group-group:.*` before the
step assertions. `27`: wait for the group row and `turn-idle`, then open it.
`41`: open it after the `41-collapsed` shot.

*— claude-opus-5-5, 2026-12-02*

## Execution

Red: both flows FAIL on main e6aae980 (`e2e-gate-0212-tf.log` + rerun:
`Assertion is false: "Read output, nap.*" is visible`;
`Element not found: Id matching regex: tool-mocked-.*-ok`). Green on this
branch: `scripts/e2e-gate.sh <sim> --only 27-activity` PASS (201 s),
`--only 41-file-view-shots` PASS (109 s). No changelog (test-only).

*— claude-opus-5-5, 2026-12-02*

## Review

In-context (contained, S). The diff only adds a tap (and in `27` two waits),
so no assertion was weakened: every original assertion still runs, on the
opened steps. `27` still checks the merged-read label and that no raw
`BashOutput` shows.

*— claude-opus-5-5, 2026-12-02*
