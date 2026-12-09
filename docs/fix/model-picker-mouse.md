# fix/model-picker-mouse — a click in a picker never types into its filter; ←/→ switch Model/Profile

> **Status:** done
> **Branch:** `fix/model-picker-mouse`
> **Type:** fix · **Size:** S · **Blast:** cross-module (the panel key dispatch, every panel) · **Suited:** any
> **Changelog:** `changelog.d/model-picker-mouse.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-09*

Owner 2026-12-09 (screenshot): in `/model`, clicking/dragging over the picker filled the filter with
`[<0;101;54M[<0;101;54m[<32;3;55M…` («no model matches …»), and → did not move to the Profile tab.
Trigger: SGR mouse reports while a panel is open. Magnitude: every report becomes filter text.

## Implementation

*— claude-opus-5-5, 2026-12-09*

- Cause 1: the panel layers run BEFORE the mouse layer (`keys/layers.ts`; the mouse layer is the
  router's continuation), and `panelStep` (`panels/registry.ts`) handed a chunk holding a complete
  SGR report to the panel, whose filter took it as letters. Fix: the Model picker's key handler (`panels/model.ts`) passes any chunk with a
  complete report (`splitMouseReports`), so the mouse layer swallows it behind the panel — for EVERY
  panel, not only `/model`.
- Cause 2: only Tab switched tabs. Fix: → on the Model tab (`model-picker.ts`) and ← on the Profile
  tab (`profile-picker.ts`) map to the existing `tab` action.
- Not covered: a report split by the pty into `[` + `<…M` while a panel is open still types `[`
  (the hold lives in the mouse layer, after the panels); rare, and a typed `[` must stay typeable.

## Execution

*— claude-opus-5-5, 2026-12-09*

Mutation (per-panel guard disabled) → 1 fail; restored. Two App-level tests in `packages/tui/test/app-profile.test.tsx` (real App, ink-testing-library, SGR
press/drag/release): red on main (2 fail), green after (5/5). Mutation: guard disabled → the mouse
test fails again; restored.

## Review

*— claude-opus-5-5, 2026-12-09*

In-context (S). The guard only passes chunks that hold a COMPLETE report, so a typed `[` or `<`
still reaches a filter; arrows keep their meaning in every other panel; `panelStep` is untouched.
Gate: typecheck + lint clean; 26274 pass / 6 fail, the 6 = ssh-dialer, terminal-exit-net, serve-start
(real processes/signals) under load ~20 (the iOS e2e gate was running on the simulators): the same
three files pass 41/0 alone on this branch AND on main — load flakes, not this change.
