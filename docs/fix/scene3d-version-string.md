# fix/scene3d-version-string — scene3d `"v":"1"` (version sent as a string)

> **Status:** implementation (APPROVED, see Orchestrator decisions)
> **Branch:** `fix/scene3d-version-string`
> **Type:** fix · **Size:** S · **Blast:** contained · **Suited:** DeepSeek exec + Sonnet standard Review
> **Changelog:** `changelog.d/scene3d-version-string.fixed.md` — «scene3d: a version sent as the string "1" or "1.0" is accepted instead of refusing the whole scene».

## Context

*— claude-sonnet-5-5, 2026-12-15*

Owner «ok» 2026-12-15, from the V6 3D engine experiment (`.tentacle/tmp/qwen-v6-3d/RESULTS.md`, runs deepseek1–3). DeepSeek V4.1 Flash sends the scene version as a string — `"v":"1"` (once `"1.0"`) — in **all 15** scene3d calls. `packages/core/src/scene3d/validate.ts:116` (`if (raw.v !== 1) err('v: must be the number 1 ("v":1)')`) refuses the whole scene, and the JSON schema offered to the model says `v: { const: 1, … }` with **no `type`** (`packages/core/src/scene3d/json-schema.ts:15`), so nothing steers a model away from the string. Everything else in those scenes was valid; with `v` fixed they would score 14–17/25.

**Repro (the executor re-runs it on current `main` from `.tentacle/tmp/scene3d-version-string/`):** `validateScene({ ...scene, v: "1" }, { mode: "tool" })` with the minimal scene in *Files* → `ok: false`, errors include `v: must be the number 1 ("v":1)`; same for `"1.0"`. The deepseek1 scene with its `v` set to `"1"` fails the same way, and that line is its only error (executor confirms).

## Implementation

*— claude-sonnet-5-5, 2026-12-15*

### Load-bearing assumption

The tool's input is the model's own arguments, repaired and then validated in `tool` mode, and the artifact is the canonical re-serialization, never the model's text. Already established by the sibling fix (`docs/fix/scene3d-stringified-objects.md`, merged): `packages/tools/src/scene3d.ts:66-67` (`decodeStringifiedFields(input)` → `validateScene(decoded.input, { mode: "tool" })`), the pure seam `packages/core/src/scene3d/destring.ts:30` (header: «only runs in the tool path, a viewer never repairs a stored scene»). The validated spec is what `canonicalSceneJson(spec)` serializes, so a repaired `"1"` is stored as the number `1`. Client mode (`strict = mode === "tool"`) never goes through the repair, so a stored scene with `"v":"1"` is still refused there. No AGENTS §7 rule is involved (no pod, wire, persistence format or permission).

### Preconditions

- `validate.ts:116` is the only `v` check of the base scene; `validate.ts:100-105` (`typeof raw.v === "number" && raw.v > 1` → `newer`) is unchanged, so the number `2` keeps its `newer` result and the string `"2"` is not repaired and falls to line 116's error.
- `motion.ts:148` and `physics.ts:74` check their own `v` for the separate motion/physics formats: **out of scope**, not touched (no sample of a string version there).
- The schema is pinned by size/sha in `packages/tools/test/scene3d.test.ts:200-204` (4755 B), the S5 constraint «physics never grows the base surface» (`docs/feat/scene3d-physics.md:24`). This fix changes the schema on purpose by one keyword; the pin is updated with the new size/sha. The description pin (`:195-199`, 3431 B) is unchanged.

### Design

1. **Repair in the existing seam** (`destring.ts`, `decodeStringifiedFields`): if `input.v` is a string matching exactly `/^1(\.0+)?$/` (no trimming: `" 1"`, `"01"`, `"1e0"`, `"1.5"`, `"one"`, `""` do not match), replace it with the number `1` (copy-on-write via the existing `set`) and push the note `v arrived as the string "<s>" and was normalised to the number 1 — send "v":1 (a number) next time`. Nothing else is loosened: no other numeric strings, no booleans, no other types.
2. **Schema** (`json-schema.ts:15`): `v: { type: "integer", const: 1, description: "Format version, always the number 1 (not a string)." }`.
3. **No validator change**: the repair runs before `validateScene`, so `"2"`, `"one"`, `2`, `null`, missing reach `validate.ts:100`/`:116` and are refused exactly as today.

#### Orchestrator decisions

1. Repair in the tool-path seam (`destring.ts`), not in `validateScene`? **Chosen**: reuses the merged seam, tells the model via a note, keeps client mode and the stored format strict. A validator-level accept would loosen the viewer too.
2. Accept only `"1"` / `"1.0…"` strings (regex `^1(\.0+)?$`)? **Chosen**: «exactly the supported version», nothing wider.
3. `type: "integer"` in the schema, and update the pinned size/sha? **Chosen**: the owner asked for it; one keyword, and the pin's purpose (no physics text in the base surface) is unaffected.
4. motion/physics `v`: out of scope. **Chosen.**

**Status: Implementation APPROVED** (no §7 rule is weakened).

### Files

1. `packages/core/src/scene3d/destring.ts` (the `v` repair; update the header comment).
2. `packages/core/src/scene3d/json-schema.ts:15` (`type: "integer"`).
3. Tests: `packages/core/test/scene3d-destring.test.ts`, `packages/tools/test/scene3d.test.ts` (tool cases + new schema pin), `packages/core/test/scene3d-validate.test.ts` (client-mode pin), fixture `packages/core/test/fixtures/scene3d/stringified/string-version.json`.
4. `changelog.d/scene3d-version-string.fixed.md` (one bullet).

Minimal fixture (generic, built for the test, no personal data): `{"v":"1","title":"Block","units":"m","objects":[{"type":"box", …}]}` — the executor fills the object keys per the real object schema until it validates once `v` is `1`.

### Failure modes

- `"2"`, `"one"`, `"1.5"`, `" 1"`, `"01"`, `""` → untouched → refused with the clear `v: must be the number 1` error.
- `2` (number) → `newer` as today; `null`, `true`, `[1]`, `{}`, missing → refused as today.
- `"1"` repaired but another error remains → the errors carry the repair note first (existing wiring `[...decoded.notes, ...validation.errors]`), so no silent repair.
- Client mode with a stored `"v":"1"` → still refused.
- Together with a stringified `objects` → both repairs apply, notes accumulate.
- The input object is never mutated (copy on first write).

### Tests

Red before green (each shown failing on the unfixed code, on its assertion):
- `destring`: `v:"1"` → `input.v === 1` plus the note; `"1.0"` → `1`; original input not mutated; `"2"`, `"one"`, `"1.5"`, `" 1"`, `""` unchanged with no note; number `1` unchanged with no note; with a stringified `objects`, both notes present.
- `tool`: the fixture (`"v":"1"`) → not an error, result line contains the note, the artifact bytes are canonical and carry `"v":1`; `"1.0"` likewise; `"2"`, `"one"`, `2`, `null` → `isError` containing `v:` (`2` → the `newer` message as today).
- `validate` client mode: `v:"1"` stays refused (pins «never in client mode»).
- Schema: `properties.v.type === "integer"`; size/sha pin updated (new numbers recorded in Execution); description pin unchanged.
- Non-vacuity by mutation: repair returns the input unchanged → the accept tests fail; widen the regex to any numeric string → the `"1.5"` / `" 1"` refusal tests fail.
- No journey test: a single tool, no second client or principal.

## Execution

*— deepseek-v4.1-flash (executor), 2026-12-15*

Load-bearing check re-run first (`.tentacle/tmp/scene3d-version-string/repro.ts`):
`{"v":1}` → `ok: true`; `{"v":"1"}` and `{"v":"1.0"}` → `ok: false`, `["v: must be the number 1 (\"v\":1)"]`;
client mode `"1"` → refused. Reproduces as Context states. The deepseek1 sample
is not available on this branch (`.tentacle/tmp/qwen-v6-3d/` did not survive), so
that specific scene was not re-run; the minimal scene and fixture cover the same error.

As built, in the Implementation's order:

1. `packages/core/src/scene3d/destring.ts:40-47` — `input.v` a string matching
   `/^1(\.0+)?$/` is replaced with the number `1` (existing copy-on-write `set`)
   and pushes the note `v arrived as the string "<s>" and was normalised to the
   number 1 — send "v":1 (a number) next time`; runs before the `objects` /
   `variants` repairs so its note comes first in `[...notes, ...errors]`. Header
   comment updated to name the second repair.
2. `packages/core/src/scene3d/json-schema.ts:15-16` — `v: { type: "integer", const: 1,
   description: "Format version, always the number 1 (not a string)." }`.
3. No validator change (`validate.ts` untouched). New schema pins: **4798 bytes**,
   sha256 `dcfe1f1911b7986a8469edf0c6214ec6bacd16d659aaaf67638154349cd6e2bb`
   (description pin 3431 B unchanged). No `packages/protocol` regeneration: the
   scene3d JSON schema is not part of `protocol.json` (grep: 0 matches).
4. `changelog.d/scene3d-version-string.fixed.md` — one bullet.
5. Fixture `packages/core/test/fixtures/scene3d/stringified/string-version.json`
   (`"v":"1"`, one box, one material; tool test reads it from
   `../../core/test/fixtures/…`, the existing cross-package fixture pattern).

Tests (red first, all six failing on the unfixed code; sibling tests green):
`scene3d-destring.test.ts` (repair for `"1"`/`"1.0"`/`"1.000"`, no mutation of the
input, everything else untouched, both repairs together), `scene3d-validate.test.ts`
(client mode refuses a stored `"v":"1"`), `tools/test/scene3d.test.ts` (fixture → no
error + note on the line + artifact bytes `"v":1`; `"1.0"` likewise; `"2"`, `"one"`,
`"1.5"`, `" 1"`, `""`, `null` → `v:` error; `2` → `newer`; note precedes the
remaining errors; `properties.v.type === "integer"`; new size/sha pin).

Mutation checks (each reverted after): repair disabled (`typeof … && /^NEVER1/`) →
5 tests fail (destring normalise, both-repairs, all three tool accept/order tests);
regex widened to `^[0-9.]+$` → 2 fail (`"1.5"`/`" 1"` refusal, destring
"anything else untouched").

Tool-path evidence after the fix: `"1"` → `Scene "Block": 1 object, 1 × 1 × 1 m.
Notes: v arrived as the string "1" and was normalised to the number 1 — send "v":1
(a number) next time`; artifact `{"v":1,…}`. Client-mode repro still refuses `"1"`.

Narrow run: 82 pass / 0 fail across the three files. `biome check` on the five
changed files: clean. Full gate left to the orchestrator's script.

Drift: none.

## Review

**Verdict: APPROVE.** No HIGH/MEDIUM findings.

- Gate (narrow): destring/validate/tools scene3d tests 82 pass, 0 fail; `bun run lint` clean; `bun run typecheck` clean. Full `bun run check` not run.
- Mutation: widened regex → 2 tests fail; repair disabled → 5 fail. Reverted, tree clean.
- Attacks: client mode stays strict (pinned); input not mutated (pinned); `2` still `newer`; `"2"`, `" 1"`, `"01"`, `""` refused; both repairs accumulate notes; repair note comes first in errors. Schema pin updated (4798 B). No privacy strings in the diff.

*— claude-opus-5-5, 2026-12-15*
