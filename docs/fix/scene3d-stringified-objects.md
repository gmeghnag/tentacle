# fix/scene3d-stringified-objects — scene3d `objects` arriving as a JSON string

> **Status:** implementation (APPROVED, see Orchestrator decisions)
> **Branch:** `fix/scene3d-stringified-objects`
> **Type:** fix · **Size:** S · **Blast:** contained · **Suited:** Sonnet exec + standard Review
> **Changelog:** `changelog.d/scene3d-stringified-objects.fixed.md` — «scene3d: when the model sends `objects` as a JSON string, the scene is now recovered (or the error says exactly what to resend)».

## Context

*— claude-sonnet-5-5, 2026-12-12*

Filed by `docs/eval/scene3d-motion.md` (branch `eval/scene3d-motion`, Q3 + «Follow-up filed»), owner 2026-12-12 «Si». Qwen4-35B-A3B often sends the scene3d `objects` field as a JSON-encoded STRING, and that string also swallows the rest of the scene. The tool then answers with the generic `objects: a non-empty array of objects` (`packages/core/src/scene3d/validate.ts:227`), which does not say what happened, so the retry often repeats it.

**Evidence (raw samples, scratch only):** 19 failing calls in the motion bench, 4 of them static (`fail-static-desk-r1/r3`, `fail-static-shelf-r2-t1/t2`); 3/30 static first tries. Every one has top-level keys exactly `v,title,units,objects`, and `objects` is a string like `[{…},…], "materials": {…}, "lights": …, "variants": […]}` — i.e. the model closed the string late: the string is the *rest of the object body*, ending with the outer `}`.
- Decoding the string once (`JSON.parse(objects)`): **0/19** parse (analysis of the eval, re-run today).
- Re-wrapping it, `JSON.parse('{"objects":' + objects)`: **19/19 parse**, and merged with the outer `v/title/units` **19/19 pass `validateScene` in tool mode** (the 15 with a `motion` block are checked without it: `motion` is not a key on this branch). Script: `rewrap.ts` below.

**Repro (re-runnable, from `.tentacle/tmp/scene3d-stringified-objects/`):**

```ts
// rewrap.ts — the core of it
const tail = JSON.parse(`{"objects":${a.objects}`);        // a = a failing call's arguments
const r = validateScene({ v: a.v, title: a.title, units: a.units, ...tail }, { mode: "tool" });
// → 19 of 19: parses, r.ok === true
```
Output 2026-12-12: `{ n: 19, parsed: 19, valid: 19 }`; `JSON.parse(a.objects)` alone: `stringified objects: 19, valid after one decode: 0`.

**Live bench (static, 10 S0 prompts × 3, Qwen4-35B-A3B on the gab profile, T 0.7, one retry, prototype of the fix inside the bench script):**

| arm | first-try valid | after one retry | first try string-shaped | server errors (503 queue timeout) |
|---|---|---|---|---|
| before (today's errors) | 20/30 | 21/30 | 4 | 7 |
| repair (decode + precise error) | 20/30 | 21/30 | 0 | 9 |

**Inconclusive, and I say so:** the two arms ran in parallel and overloaded the endpoint (7 and 9 of 30 rows died on 503s, counted as failures), and the repair arm happened not to produce a single string-shaped call (0 vs 4), so the live bench cannot show the effect. Excluding server errors: before 20/23, repair 20/21 first-try. The decision therefore rests on the offline 19/19 recovery above, not on the live bench. The executor re-runs both arms sequentially (`bench-static.ts before|repair`, never in parallel) after the fix and records the numbers in Execution.

## Implementation

*— claude-sonnet-5-5, 2026-12-12*

### Load-bearing assumption

The tool's input is the model's own arguments, validated in `tool` mode and re-serialized to canonical bytes before anything else sees it: `packages/tools/src/scene3d.ts:61` (`validateScene(input, { mode: "tool" })`) and `:86` (`canonicalSceneJson(spec)` is what the artifact store gets, never the model's text). So decoding in the tool path changes nothing a client or a pod receives, and `client` mode (`validate.ts:82` `strict = mode === "tool"`; callers `packages/tui/src/scene3d-row.ts:180`, `packages/core/scene3d-viewer/driver.ts:114`) is untouched. No AGENTS §7 trust rule is involved (no pod, no wire, no persistence format).

### Preconditions

- `description` and `inputSchema` stay byte-identical: pinned by sha in `packages/tools/test/scene3d.test.ts:194-203`. Nothing in the fix touches `DESCRIPTION` (`scene3d.ts:35`) or `SCENE3D_JSON_SCHEMA`.
- `notes` already ride the result line: `scene3d.ts:66` → `summarizeScene(..., { notes })` → `. Notes: …` (`summary.ts:46-47`). So a decoded call can tell the model what it did wrong with no new channel.
- The top-level key list is `TOP` (`validate.ts:~60-70`, includes `objects`, `variants`); unknown keys are errors in tool mode (`validate.ts:105-111`).

### Design

Decision (evidence: 19/19 recovered, none lossy): **do both — recover, and say so; and give the precise error where recovery is impossible.**

1. **Pure decode, new `packages/core/src/scene3d/destring.ts`** (exported from `index.ts`): `decodeStringifiedFields(input: Record<string, unknown>): { input: Record<string, unknown>; notes: string[] }`.
   - Only acts when `input.objects` is a string (also `input.variants`, plain case only), and only if its length ≤ `CAP.maxBytes`.
   - (a) `JSON.parse(s)` → an array ⇒ use it (plain stringified array). Note: `objects arrived as a string and was decoded — send the array itself next time`.
   - (b) else `JSON.parse('{"objects":' + s)` → an object whose `objects` is an array ⇒ merge its other keys into the input **only for keys the outer input does not already have** (a collision ⇒ no recovery). Note: `objects arrived as a string that also held materials/lights/…: decoded — send the array itself and keep title, materials, lights, camera, variants as top-level fields`.
   - (c) neither ⇒ unchanged input (the validator then gives the precise error).
   - Variants: `variants` as a string whose `JSON.parse` is an array ⇒ decoded with a note; otherwise left alone.
   - Never throws; never touches arrays/objects; one level only.
2. **Precise error in `validate.ts`, tool mode only** (`strict`): in `walk` (`:226`) when `path === "objects"` and `list` is a string, and in the variants check (`:661`) when `raw.variants` is a string, emit instead of the generic line:
   `objects: arrived as a string — send the array itself ([{…},…], not "[{…}]"), and keep title, materials, lights, camera, variants… as top-level fields beside it, never inside the string` (same for `variants`). Client mode keeps today's text.
3. **Tool wiring `packages/tools/src/scene3d.ts:61`**: `const d = decodeStringifiedFields(input); validateScene(d.input, …)`; on success `notes = [...d.notes, ...validation.notes, …]`; on failure `errors` is prefixed with `d.notes` (so the model also learns the decode happened when another error remains).

#### Orchestrator decisions

1. Lenient decode in the tool, or error-text-only? **Recommended and chosen: decode + precise error.** Evidence 19/19; the model is told through a note so it is not taught to keep doing it; the artifact is the canonical re-serialization either way.
2. Variants: decode only the plain stringified array (no sample of a swallowing `variants` exists). Chosen.
3. Collision (outer already has a key the tail repeats): do not recover, give the precise error. Chosen.
4. `motion` key: out of scope (lives on `eval/scene3d-motion`); the decode is key-agnostic, so once `motion` is in `TOP` a swallowed `motion` is recovered with no change here.

**Status: Implementation APPROVED** (no §7 rule is weakened).

### Files

1. `packages/core/src/scene3d/destring.ts` (new, pure) + `index.ts` export.
2. `packages/core/src/scene3d/validate.ts` (the two tool-mode messages).
3. `packages/tools/src/scene3d.ts` (wiring, ~8 lines).
4. Tests: `packages/core/test/scene3d-destring.test.ts` (new), additions to `scene3d-validate.test.ts` and `packages/tools/test/scene3d.test.ts`.
5. `changelog.d/scene3d-stringified-objects.fixed.md`.

### Failure modes

- Unparseable string (truncated, bad escapes) ⇒ no recovery ⇒ precise error with the fix; the retry now knows what to change.
- String parses but is not an array (`"{}"`, `"5"`) ⇒ treated as unrecoverable, precise error.
- Collision of keys, or wrong-typed `objects` inside the re-wrap ⇒ unrecoverable, precise error.
- Huge string ⇒ length guard before any parse (the 64 KiB scene cap would reject it anyway).
- Decoded scene with other errors ⇒ the errors list carries the decode note too (no silent repair).
- Client mode ⇒ unchanged (a viewer never repairs a stored scene).

### Tests

Red before green (the executor shows each failing on the unfixed code on its assertion):
- `destring`: fixture = a real sample shape (the static desk failure, trimmed to 2 objects + materials + variants, kept as `fixtures/scene3d/stringified/*.json`): swallowing string ⇒ decoded input equals the intended scene and has the note; plain stringified array ⇒ decoded; unparseable ⇒ unchanged; key collision ⇒ unchanged; non-array JSON ⇒ unchanged; oversized ⇒ unchanged; arrays are never touched.
- `validate` (tool mode): string `objects` ⇒ exactly the new message (contains «arrived as a string» and «top-level»); string `variants` ⇒ its message; **client mode** with a string `objects` keeps the generic line (pins "never in client mode").
- `tool`: real-shape swallowing call ⇒ not an error, result line contains the note, the artifact bytes are canonical (equal to the decoded valid scene's); an unrecoverable string ⇒ `isError` with the precise text; the sha pins at `scene3d.test.ts:194-203` still pass unchanged (description/schema byte-identical).
- Non-vacuity by mutation: make the decode return its input unchanged ⇒ the recovery tests fail; revert the message ⇒ the message tests fail.
- No journey test: a single tool, no second client/principal.

## Execution

*— claude-sonnet-5-5, 2026-12-12*

- **Load-bearing check re-run:** `rewrap.ts` → `{ n: 19, parsed: 19, valid: 19 }` (holds).
- **As built (plan order):**
  1. `packages/core/src/scene3d/destring.ts` (new, pure) + export in `index.ts`. Stub first (returns input), tests RED on assertions (3 of 9: swallowing, plain array, variants), then implemented → 9/9.
  2. `validate.ts`: `stringifiedMessage()` helper; tool-mode message for `path === "objects"` string and `raw.variants` string; client mode and group `children` keep the generic line. Tests RED (2) → green.
  3. `packages/tools/src/scene3d.ts`: `decodeStringifiedFields` before `validateScene`; notes on success, decode notes prefixed to errors on failure. Tool test RED (swallowing call was an error) → green.
  4. Fixture `packages/core/test/fixtures/scene3d/stringified/swallowing.json` (a trimmed real shape: keys `v,title,units,objects`, string = rest of the body; built, not copied from raw samples). Changelog fragment `changelog.d/scene3d-stringified-objects.fixed.md`.
- **Drift:** fixture lives under `packages/core/test/fixtures/scene3d/` (the existing fixtures dir), not repo-root `fixtures/`. Description/schema sha pins pass unchanged.
- **Mutations (pasted):** (1) decode returns input unchanged → 4 FAIL (tool swallowing + 3 destring); (2) `strict &&` → `false &&` in both validate sites → 3 FAIL (tool unrecoverable + 2 validate messages). Both reverted; 74/74 green on the three touched test files.
- **Not done:** the sequential live bench (`bench-static.ts before|repair`) needs the model endpoint; not run. Verify by running it sequentially once the endpoint is idle.
- **Gate:** only touched files tested/linted (biome clean after `--write`); full gate left to the script.

## Review

*— (reviewer)*

**Verdict: APPROVE** (no HIGH/MEDIUM findings)

- Gate (touched): destring+validate+tools scene3d 74 pass/0 fail; renderer/CSP/harden tests 51 pass/0 fail; `bun run lint` clean; `bun run typecheck` clean. Full `bun run check` not re-run.
- Privacy scan of the diff (paths, user/host names, IPs): none.
- Premise: decode runs only in `packages/tools/src/scene3d.ts` before `validateScene(tool)`; client mode untouched (`strict` gating in validate.ts). TRUE.
- Attacks tried: collision of keys (no recovery, precise error); non-array JSON / unparseable (unchanged); oversize guard before parse; `variants` string with a differing existing `variants` (not overwritten); client mode keeps the generic line. All hold.
- Nit (low, not blocking): a swallowed key named `__proto__` would be assigned via `out[key]=` and set the prototype instead of an own key; the validator then ignores it, so effect is nil.
- Mutations: executor's two mutations recorded; not re-run by me.
- Renderer.html/CSP hash regenerated; their tests are green.

*— claude-opus-5-5, 2026-12-12*
