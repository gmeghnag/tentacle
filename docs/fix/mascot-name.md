# fix/mascot-name — the mascot is called tentacle everywhere public

> **Status:** done
> **Branch:** `fix/mascot-name`
> **Type:** fix · **Size:** S · **Blast:** cross-module · **Suited:** any
> **Changelog:** none (internal naming)

## Context

*— claude-sonnet-5-5, 2026-11-30*

Owner rule (30/11, binding): the mascot's old name must not appear anywhere public (the GitHub repo, the site). From today the mascot is always called "tentacle"; in code identifiers, "mascot".

## Implementation

*— claude-sonnet-5-5, 2026-11-30*

Rename map (done by the orchestrator, uncommitted before this pass):

- Files: `apps/mobile/src/polpetto-glyph.ts` → `mascot-glyph.ts`, `ui/PolpettoGlyph.tsx` → `ui/MascotGlyph.tsx`, `test/polpetto-glyph.test.ts` → `mascot-glyph.test.ts`, `art/polpetto.svg` → `art/mascot.svg`, `docs/feat/app-icon-polpetto.md` → `app-icon-mascot.md`.
- Identifiers: `K.polpetto` → `K.mascot`, `polpettoMask` → `mascotMask`, `PolpettoGlyph` → `MascotGlyph`, glyph kind `"polpetto"` → `"mascot"`.
- Prose: the old name → "tentacle"; Italian owner quotes → "la mascotte".
- `tools/mockup-kit/generated` regenerated with `bun run mockup-kit`.

## Execution

*— claude-sonnet-5-5, 2026-11-30*

- Fixed the 2 Biome `organizeImports` errors (import order after the rename).
- Renamed the test type alias `tentacle` → `MascotFn` in `scripts/test/mockup-kit.test.ts`.
- Fixed two historical claims in `docs/feat/mobile-mascot-scenes.md` that the rename made false: `rg 'mascot' apps/mobile/src → no hits` now reads "no hits before this feature".
- Grepped for the old file names in scripts, docs links, maestro flows, package.json and .github: no references left.

## Review

*— claude-sonnet-5-5, 2026-11-30*

Proof: `git grep -i -E 'polpett|polip'` → 0 hits. Gate: see the commit message and the report (`bun run check`).
