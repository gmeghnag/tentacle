# fix/e2e-video-share-type — e2e flow 62 asserts a share-sheet text iOS 26 never shows

> **Status:** review
> **Branch:** `fix/e2e-video-share-type`
> **Size:** S · **Blast:** contained · **Suited:** any model + standard Review (test-only: one Maestro flow)
> **Changelog:** none (test-only)

## Context

*— claude-opus-5-5, 2026-12-13*

Build 17 (owner asked for it on 13/12, after fix/ask-flash and
fix/browser-ask-banner) did not start: the full mobile e2e gate on `main`
91a9455ad was red on two flows, and red again on the one rerun of each.

- **60-sessions-swipe** — `No visible element found: id: session-359ad665-…`
  in the full run; the rerun alone PASSED (`[Passed] 60-sessions-swipe (1m 40s)`).
  A flake under load, not this task.
- **62-video-artifact** — deterministic, both runs:
  `Assertion is false: ".*(MPEG-4|\.mp4).*" is visible`, right after the tap on
  the viewer's Share.

**Repro** (2026-12-13, iPhone 17 Pro Max 0B43D716, iOS 26.5, `main` 91a9455ad):
`scripts/e2e-gate.sh 0B43D716-… --only 62-video-artifact` → FAIL at the
share-sheet step. The failure screenshot shows the iOS share sheet reading
«V8 animation · **Video · 72 KB**» with the actions Copy · **Save Video** ·
Add to Shared Album · Save to Files. The view hierarchy's only matching texts:

```
"accessibilityText" : "Save Video"
"accessibilityText" : "Video · 72 KB"
```

No element carries «MPEG-4» or «.mp4»: iOS 26's sheet shows the title without
the extension and the type as «Video». The app is right (the shared copy is
`V8 animation.mp4`, `artifact-cache-store.ts:118` maps `video/mp4` → `mp4`); the
flow's assertion is stale. The session-video Execution itself records the sheet
as «V8 animation · Video · 72 KB» with **Save Video**
(`docs/feat/session-video.md` §Execution) — the assertion written below it never
matched that screen.

## Implementation

*— claude-opus-5-5, 2026-12-13*

### Load-bearing assumption

iOS offers «Save Video» in the share sheet only when the shared file is typed as
a movie; a `.bin` (or extensionless) copy is a generic document without it. So
«Save Video» visible ⇔ the file went out as a real video — the exact property
the step exists for (never `.bin`). Proved by mutation below, not assumed.

### Preconditions

- The share copy is named `<title>.<ext>` from the MIME map
  (`apps/mobile/src/artifact-cache-store.ts:118`, `ArtifactViewerModal.tsx:142-149`).

### Design

Replace the `extendedWaitUntil text ".*(MPEG-4|\.mp4).*"` with
`extendedWaitUntil text "Save Video"`; keep `assertNotVisible ".*\.bin.*"`.

### Files

- `apps/mobile/e2e/flows/62-video-artifact.yaml` (the one step + its comment).

### Failure modes

- A future iOS renames «Save Video» → the flow goes red loudly (not silently
  green); the fix is the label.
- Vacuity: «Save Video» could appear for a non-movie → ruled out by the mutation
  (a `.bin` copy makes the step red).

### Tests

- Red: the current flow on `main` (Repro above, 2/2 runs).
- Green: the fixed flow on `main`'s app.
- Non-vacuity: a mutation that makes ONLY the share copy a `.bin` → the fixed
  flow must FAIL at the «Save Video» step; reverted after.

## Execution

*— claude-opus-5-5, 2026-12-13*

All runs on iPhone 17 Pro Max 0B43D716 (iOS 26.5), `scripts/e2e-gate.sh <sim> --only 62-video-artifact`,
on `main` 91a9455ad's app (the branch changes no app code).

1. **Red** (before): the old step, `main` 91a9455ad, two runs (the build-17 full
   gate 05:42 and its rerun 06:06): `Assertion is false: ".*(MPEG-4|\.mp4).*" is visible`.
2. **Green** (after): the new «Save Video» step → `GATE PASS — 1 passed … (62 s)`
   (`.tentacle/tmp/e2e-video-share-type/green.log`).
3. **Mutation A — rejected as the proof:** `"video/mp4": "bin"` in the MIME map
   (`artifact-cache-store.ts:118`) → red, but EARLIER (`id: artifact-card-play is
   visible`): that map also names the cached copy, so the card itself breaks. It does
   not isolate the share step; the Implementation's planned mutation was the wrong one.
4. **Mutation B — the proof:** only the share copy renamed `.bin`
   (`shareCopy`: `shareName(meta.title, "bin")`) → red at exactly the new step:
   `Assertion is false: "Save Video" is visible`; the sheet's texts are only
   Copy · Save to Files (no «Video», no «Save Video»). Reverted; tree clean.

Drift: the first draft of Tests named mutation A; it now names B, the one that isolates the property.

Not in scope: flow 60-sessions-swipe failed once in the full gate and passed alone
(`[Passed] 60-sessions-swipe (1m 40s)`) — a load flake, left as is.

## Review

### Round 1

*— claude-opus-5-5, 2026-12-13*

Verdict: PASS. Diff is test-only (one Maestro step + comment, plus this doc); no §7 invariant touched.
- Green re-run here: `GATE PASS — 1 passed, 0 failed, 0 known-bug, 0 quarantined (of 1; 60 s)` (62-video-artifact, iOS 26, run 1797142057831).
- Red on main: documented in Execution (2/2 runs, `".*(MPEG-4|\.mp4).*" is visible` false); not re-run.
- Non-vacuity: mutation B (share copy as `.bin` → red at «Save Video») is recorded in Execution; not re-run by me. `assertNotVisible .bin` kept.
- Privacy grep of the diff: no IPs, user/host names or key paths. No HIGH/MEDIUM findings.
- Residual risk (low): «Save Video» is an iOS-26 English label; an OS/locale change turns the flow red, not silently green.
