# fix/gallery-english-local-time — «Charts» chip in English; gallery times on the phone's clock

> Type: fix · Size: S · Blast: contained (one pure module + one call site) · Suited: any model
> Changelog: none (the app is not published yet)

## Context

*— claude-opus-5-5, 2026-11-29*

The second simulator QA before the first external TestFlight build (`.tentacle/tmp/qa-2811-testflight-b/REPORT.md`, main b2bdbcc6) failed on two findings:

1. **Blocker.** The Artifacts gallery's filter chip reads «Grafici · 6», an Italian word in the English app (`apps/mobile/src/artifact-gallery.ts:237`).
2. **Also flagged.** Artifact times are in UTC: an artifact made at 00:29 in Rome shows as 23:29 (`artifact-gallery.ts:65-68`). Day sections are cut at UTC midnight too.

The other Italian strings in `apps/mobile/src` (`diagram-display.ts`, `chart-hero.ts`, `chart-interact.ts`) are locale tables, chosen by the device language, so they are not defects.

## Implementation

*— claude-opus-5-5, 2026-11-29*

- **Load-bearing assumption:** `galleryView` is the only producer of the gallery's `time` and `day`. Its one caller is `screens/ArtifactGallery.tsx:145`, verified with `rg galleryView|artifactDay apps/mobile/src`.
- **Design:**
  - A timezone becomes an INPUT, `UtcOffset = (at) => ms east of UTC`, evaluated at each instant so DST holds. The default is `UTC`, so the pure module stays deterministic and the old tests are unchanged.
  - `deviceOffset` (`-getTimezoneOffset()`) is what the screen passes.
  - Days are cut at local midnight, and the date of an older day is the local date.
  - `CHART_FILTER_LABEL` becomes «Charts».
- **Files:**
  - `artifact-gallery.ts`;
  - `screens/ArtifactGallery.tsx`, the call site;
  - the tests `artifact-gallery.test.ts` and `artifact-gallery-wiring.test.ts`.
- **Failure modes:**
  - A caller that passes no offset silently shows UTC. The wiring test pins that the screen passes `deviceOffset`.
  - `now` and `createdAt` come from two machines. Both are cut with the same zone, and the clamp of a daemon clock ahead of the phone to «Today» is kept.
- **Tests:**
  - local time;
  - local midnight;
  - a local date west of UTC;
  - `deviceOffset` is the platform offset at that instant;
  - the label;
  - the wiring.

## Execution

*— claude-opus-5-5, 2026-11-29*

As planned.
- Red: the test file did not load, because `deviceOffset` was not exported. Non-vacuity was then shown by mutation: with the offset forced to 0, the 3 timezone tests fail.
- Green: `artifact-gallery.test.ts` + `artifact-gallery-wiring.test.ts` 39 pass / 0 fail.

The testID constant `GRAFICI_CHIP` keeps its internal name, since no user sees it.

## Review

*— claude-opus-5-5, 2026-11-29 (in-context: contained, S)*

No wire, persistence or invariant is touched. The next simulator QA re-checks the chip and the times on screen.
