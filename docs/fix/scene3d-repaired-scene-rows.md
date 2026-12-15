# fix/scene3d-repaired-scene-rows — A scene the tool repaired opens in every client row

> **Status:** implementation (APPROVED)
> **Branch:** `fix/scene3d-repaired-scene-rows`
> **Size:** M · **Blast:** cross-module · **Suited:** DeepSeek executes + Sonnet standard Review
> **Changelog:** `changelog.d/scene3d-repaired-scene-rows.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-16*

The `scene3d` tool repairs two known model mistakes before validating:
`"v":"1"` → `1` (fix/scene3d-version-string) and `objects`/`variants` sent as a
JSON string (fix/scene3d-stringified-objects), both in the pure seam
`decodeStringifiedFields` (`packages/core/src/scene3d/destring.ts:30`), called
only by the tool (`packages/tools/src/scene3d.ts:64-65`). The tool then reports
success and presents the CANONICAL scene as an artifact
(`packages/tools/src/scene3d.ts:88-90`).

The rows do not draw from the tool's output: they re-validate the **raw
tool-call arguments** (`tool.args`, the model's own text, stored as-is in the
transcript and the session log) in strict `client` mode, with no repair:

- TUI: `sceneRowView` → `scenePayload(tool.args)` →
  `validateScene(raw, { mode: "client" })` (`packages/tui/src/scene3d-row.ts:164-182`);
  the `^X^O` browser page goes through the same `scenePayload`
  (`packages/tui/src/App.tsx:2471`, `:2733`).
- Phone: `scene3dRowView` → `scene3dSceneView(tool.args)` → `check(args)` →
  `validateScene(raw, { mode: "client" })` (`apps/mobile/src/scene3d-row.ts:104-117`, `:138-151`).
- Web: renders the phone's `scene3dRowView` unchanged
  (`apps/web/src/scene3d-web.ts:19`), so it has the same gap and the same fix.

So a scene the tool ACCEPTED after a repair is drawn by no client: the user sees
the tool succeed (with its "Notes: v arrived as the string…" line) and a generic
tool row instead of the scene. Found by the post-fix DeepSeek V6 re-run
(`.tentacle/tmp/qwen-v6-3d/RESULTS.md`, deepseekfix1-3).

Not affected: everything that reads the CANONICAL bytes (already repaired,
`"v":1`): the WebView driver (`packages/core/scene3d-viewer/driver.ts:122`), the
gallery thumb (`apps/mobile/src/scene3d-thumb.ts:71`) and the artifact viewer
(`apps/mobile/src/screens/artifacts/ArtifactViewerModal.tsx:160`).

**Repro** (2026-12-16, `.tentacle/tmp/scene3d-repaired-scene-rows/repro.ts`, run
as `bun repro.ts <checkout>` — the worktree has no `node_modules`, so it ran
against the main checkout at the same code). It feeds both fixtures to the real
tool, the TUI row and the phone row, then tries the candidate fix:

```ts
import { readFileSync } from "node:fs";
const W = process.argv[2];
const { scene3dTool } = await import(`${W}/packages/tools/src/scene3d.ts`);
const { scenePayload } = await import(`${W}/packages/tui/src/scene3d-row.ts`);
const { scene3dSceneView } = await import(`${W}/apps/mobile/src/scene3d-row.ts`);
const { lightPalette } = await import(`${W}/apps/mobile/src/theme.ts`);
const { validateScene } = await import(`${W}/packages/core/src/scene3d/validate.ts`);
for (const f of ["string-version.json", "swallowing.json"]) {
  const args = readFileSync(`${W}/packages/core/test/fixtures/scene3d/stringified/${f}`, "utf8");
  const raw = JSON.parse(args);
  const res = await scene3dTool.execute(raw, {} as never);
  const c = validateScene(raw, { mode: "client" });
  const phone = scene3dSceneView(args, { palette: lightPalette, width: 360, pixelRatio: 2, locale: "en", selected: null });
  console.log(f, "| tool isError:", res.isError === true, "|", String(res.content).slice(0, 70).replace(/\n/g, " "));
  console.log("   client validate:", c.ok ? "ok" : `refused reason=${(c as { reason?: string }).reason}`,
    "| TUI row:", scenePayload(args) === undefined ? "NONE" : "drawn",
    "| phone row:", phone === null ? "null (generic row)" : phone.kind);
  // Candidate fix: the SAME core repair, then strict client validation.
  const { decodeStringifiedFields } = await import(`${W}/packages/core/src/scene3d/destring.ts`);
  const { canonicalSceneJson } = await import(`${W}/packages/core/src/scene3d/canonical.ts`);
  let presented = "";
  await scene3dTool.execute(raw, { toolCallId: "c1", artifacts: { present: async (a: { bytes: Uint8Array }) => { presented = new TextDecoder().decode(a.bytes); } } } as never);
  const fixed = validateScene(decodeStringifiedFields(raw).input, { mode: "client" });
  console.log("   repaired+client:", fixed.ok ? "ok" : "refused",
    "| canonical === tool artifact:", fixed.ok && canonicalSceneJson(fixed.spec) === presented);
}
```

Output:

```
string-version.json | tool isError: false | Scene "Block": 1 object, 1 × 1 × 1 m. Notes: v arrived as the string "
   client validate: refused reason=undefined | TUI row: NONE | phone row: null (generic row)
   repaired+client: ok | canonical === tool artifact: true
swallowing.json | tool isError: false | Scene "Desk": 2 objects, 1 variant, 1.4 × 0.74 × 0.7 m. Notes: objects
   client validate: refused reason=undefined | TUI row: NONE | phone row: null (generic row)
   repaired+client: ok | canonical === tool artifact: true
```

Red: the tool accepts both, both rows refuse both. The last line of each pair
shows the chosen fix yields byte-for-byte the canonical scene the tool presented.

## Implementation

*— claude-opus-5-5, 2026-12-16*

### Load-bearing assumption

**The rows can reproduce the tool's repaired scene exactly from the stored raw
args, because the repair is a pure, deterministic function of the args alone.**
`decodeStringifiedFields(input)` reads only `input` and `SCENE3D_CAPS`
(`packages/core/src/scene3d/destring.ts:30-80`; no clock, no context, never
throws), and the tool validates exactly its output
(`packages/tools/src/scene3d.ts:64-65`). Proven empirically by the repro: for
both fixtures `canonicalSceneJson(validateScene(decode(raw), client).spec)` is
byte-identical to the artifact the tool presented. So "the scene the tool
produced" and "the scene a row derives" are the same value, from ONE function —
with no wire field and no stored-format change.

### Preconditions

- Rows read the raw args, not the result or the artifact
  (`packages/tui/src/scene3d-row.ts:171,175-182`; `apps/mobile/src/scene3d-row.ts:143,151-152,112-115`).
- The repair is exported from core (`packages/core/src/scene3d/index.ts:17`
  `export * from "./destring.ts"`), which the TUI and the phone already import
  (`packages/tui/src/scene3d-row.ts:24`, `apps/mobile/src/scene3d-row.ts:10-19`).
- Client mode is a separate switch inside `validateScene`
  (`packages/core/src/scene3d/validate.ts:81-85`, `strict = opts.mode === "tool"`);
  this fix does not touch it.
- The artifact meta reaches a row only as `detail.kind === "artifact"` without
  bytes (`packages/client/src/mapping.ts:365`, `packages/tui/src/artifacts-panel.ts:190`);
  bytes need an async blob read — see OD1.
- §7 "a pod is not trusted": a scene3d call is `permission: "none"` and the
  client re-validates because a pod can forge the args
  (`packages/tools/src/scene3d.ts:12-13`). Kept: the repaired value still goes
  through full client validation.

### Design

#### Orchestrator decisions

- **OD1 — source of the rendered scene. Recommended & chosen: (a).**
  (a) One core helper, `validateSceneCall(raw: unknown)`, in
  `packages/core/src/scene3d/destring.ts`: if `raw` is a plain object, apply
  `decodeStringifiedFields` and validate its `input` with
  `validateScene(…, { mode: "client" })`; else validate `raw` as is. Every row
  calls it instead of `validateScene(raw, { mode: "client" })`. One truth: the
  same function the tool calls, so the row's scene is the tool's canonical scene
  (load-bearing assumption).
  (b) Rows render the presented artifact's bytes: rejected — async blob read in
  every row, absent when there is no artifact store (sub-agent, one-shot,
  `packages/tools/src/scene3d.ts:76-79`), absent for a failed present, and
  `newestOpenable` treats an artifact-detail row as an artifact, not a scene
  (`packages/tui/src/scene3d-row.ts:215-219`).
  (c) Daemon puts the canonical scene into the tool result / a new update
  field: rejected — a wire change (protocol.d note, forward-compat class) and a
  second copy of up to 64 KiB per call, for a value the client can derive.
- **OD2 — client mode stays strict.** `validateScene`'s `client` mode is not
  changed; the helper is a pre-step limited to the two repairs the tool already
  makes (`"1"`/`"1.0"` only; `objects`/`variants` strings only). `"v":"2"`,
  `"v":" 1"`, a non-array decoded string, anything else ⇒ refused exactly as
  today.
- **OD3 — the "viewer never repairs" note is revised, not the trust rule.**
  `destring.ts:1-8` says the repair «only runs in the tool path, a viewer never
  repairs a stored scene» (also `docs/fix/scene3d-stringified-objects.md:90`,
  `docs/fix/scene3d-version-string.md:22`). That was a scope choice, not a §7
  rule: a pod could already send `"v":1` and real arrays, so accepting their
  string forms adds no capability, and the result is still fully client
  validated. Update the header comment to: the repair runs in the tool AND in
  every row, through `validateSceneCall`, so a row draws what the tool accepted;
  it never accepts anything wider than those two repairs. No §7 trust rule is
  weakened ⇒ approved without owner questions.
- **OD4 — persisted sessions.** No wire or stored format changes: the session
  log keeps the raw args it always kept. An old session whose log holds a raw
  `"v":"1"` (or stringified `objects`) call now **renders** on open, because the
  row derives the scene from those args with the same repair the tool applied
  when it accepted the call — the honest outcome (the tool said "drawn"). A raw
  call the tool REFUSED keeps today's behaviour on the phone/web (the row needs
  the success prefix, `apps/mobile/src/scene3d-row.ts:89-94`) and stays the
  generic row there.

Canonical hand-off is unchanged in shape: TUI `scenePayload.canonical` and the
phone's `c.canonical` are `canonicalSceneJson(spec)` of the REPAIRED spec
(`packages/tui/src/scene3d-row.ts:196`, `apps/mobile/src/scene3d-row.ts:116`),
so the browser page and the WebView driver receive `"v":1` and pass their own
client validation (`driver.ts:122`).

### Files

1. `packages/core/src/scene3d/destring.ts` — add `validateSceneCall(raw: unknown)`
   (returns `ReturnType<typeof validateScene>`), import `validateScene` from
   `./validate.ts` (check no import cycle: `validate.ts` must not import
   `destring.ts`); revise the header comment (OD3). Exported through
   `index.ts:17` already.
2. `packages/tui/src/scene3d-row.ts:182` — `validateSceneCall(raw)`.
3. `apps/mobile/src/scene3d-row.ts:115` — `validateSceneCall(raw)` (the `Checked`
   type at `:102` keeps `ReturnType<typeof validateScene>`; same type).
4. Web: no code change (uses the phone module); covered by a test.
5. `changelog.d/scene3d-repaired-scene-rows.fixed.md` — one bullet, e.g.
   `- **A 3D scene the tool repaired now opens.** When a model sent a scene's version as "1" or its objects as a quoted string, the tool fixed and accepted it but the TUI, phone and web rows showed a plain tool row; they now draw the scene.`
6. This doc.

Do NOT change `validate.ts`, `driver.ts`, `scene3d-thumb.ts`, the tool, the protocol.

### Failure modes

- **Invalid after repair** (e.g. `"v":"1"` plus a box with no `size`): the tool
  refused it with its errors; rows: helper returns `ok:false` ⇒ TUI no scene,
  phone/web generic row — the existing clear refusal, unchanged.
- **Unrepairable version string** (`"v":"2"`, `"01"`): untouched by the repair ⇒
  refused as today; not reported as "newer" (no change to `reason`).
- **Non-object JSON args** (array, string, number): helper skips the repair ⇒
  `validateScene` refuses as today; never throws.
- **Repair note in the tool's text but no artifact store**: irrelevant to rows
  now (they never needed the artifact).
- **TUI draws a scene for a call whose tool status is `error`** (TUI checks only
  running/queued, `packages/tui/src/scene3d-row.ts:168`): PRE-EXISTING for any
  client-lenient scene; this fix does not widen it beyond the two repairs.
  Out of scope; noted for Review.
- **Version skew**: none — no wire field, no stored format; an older client
  simply keeps not drawing these scenes.
- **Cache key** (phone `checked` map keyed by raw args, `:105-121`): still
  correct, the result is a pure function of the args.

### Tests

All red on current `main` (rows refuse), green after; repo style (no `!`).

- `packages/core/test/scene3d-destring.test.ts`: `validateSceneCall` on both
  fixtures (`stringified/string-version.json`, `stringified/swallowing.json`) is
  `ok`, and `canonicalSceneJson(spec)` equals the bytes `scene3dTool.execute`
  presents through a fake `artifacts.present` sink (the one-truth property);
  `{"v":"2",…}` and a repaired-but-invalid scene (string version + box without
  `size`) are refused; a non-object (`[]`, `"x"`) is refused without throwing.
- `packages/tui/test/scene3d-row.test.ts`: `sceneRowView` / `scenePayload` draw
  both fixtures (title, object count) and `canonical` has `"v":1`; the
  invalid-after-repair scene ⇒ `undefined`.
- `apps/mobile/test/scene3d-row.test.ts`: `scene3dRowView` of a settled call with
  the success prefix draws both fixtures (`kind` is the drawn kind, chip/caption
  from the title); invalid-after-repair ⇒ `null`.
- Web: one case in the web scene3d test that a fixture row is recognised as a
  scene (through `scene3d-web.ts`), so the web is pinned too.
- **Mutation check**: revert the rows to `validateScene(raw, { mode: "client" })`
  ⇒ the TUI/phone/web cases go red; make `validateSceneCall` skip the repair ⇒
  the core cases go red. Record both in Execution.
- Narrow runs per slice (`bun test packages/core/test/scene3d-destring.test.ts`,
  `packages/tui/test/scene3d-row.test.ts`, `apps/mobile/test/scene3d-row.test.ts`),
  then `bun run check`.

No journey test: single-principal rendering fix, no cross-client flow (§8).

## Execution

*— deepseek, 2026-12-16*

**Load-bearing check re-run first** (`.tentacle/tmp/scene3d-repaired-scene-rows/repro.ts`,
`bun repro.ts <checkout>` — run against the main checkout at the same code, this
worktree's `apps/mobile` had no workspace links): identical to the Repro above —
tool `isError: false` on both fixtures, client validation refused, TUI row `NONE`,
phone row `null`, and `repaired+client: ok | canonical === tool artifact: true`
for both. The assumption holds; proceeded.

**As built, in order.**

1. `packages/core/src/scene3d/destring.ts` — added `validateSceneCall(raw)`
   (`:99`): a plain object goes through `decodeStringifiedFields` then
   `validateScene(…, { mode: "client" })`; anything else is validated as is.
   Imports `SceneValidation` (type) from `./spec.ts` and `validateScene` from
   `./validate.ts` — no cycle (`validate.ts` imports neither). Header comment
   revised per OD3: the repair runs in the tool AND in every row; nothing wider
   than the two repairs is accepted.
2. `packages/tui/src/scene3d-row.ts:182` — `scenePayload` now calls
   `validateSceneCall(raw)`; `validateScene` dropped from the import. The `^X^O`
   page needs no change: it goes through the same `scenePayload`.
3. `apps/mobile/src/scene3d-row.ts:115` — `check()` calls `validateSceneCall(raw)`;
   the `Checked` type (`:102`) now reads `ReturnType<typeof validateSceneCall>`
   (same `SceneValidation` type — `validateScene` was no longer imported, so the
   old spelling would not compile). Web needs no change: it renders the phone's
   `scene3dRowView`.
4. Tests (red first, then green): `packages/tui/test/scene3d-row.test.ts`,
   `apps/mobile/test/scene3d-row.test.ts`, `apps/web/test/scene3d-web.test.ts`
   (both fixtures draw; a scene invalid after the repair stays the generic row),
   `packages/core/test/scene3d-destring.test.ts` (`validateSceneCall`: both
   fixtures, unrepairable versions refused without `reason: "newer"`,
   invalid-after-repair, non-objects never throw) and
   `packages/tools/test/scene3d.test.ts` (the one-truth property: the row's
   canonical bytes ARE the artifact the tool presented, for both fixtures).
5. `changelog.d/scene3d-repaired-scene-rows.fixed.md`.

**Drift from the Implementation.** Two, both small:
- The one-truth (`canonical === tool artifact`) case lives in
  `packages/tools/test/scene3d.test.ts` instead of the core test: it needs the
  tool and its `artifacts.present` spy, and the core test package never imports
  `@tentacle/tools` (only `@tentacle/core`), so the core test would have needed a
  cross-package relative import and a second module instance. The property is the
  same; the core test still covers `validateSceneCall` itself.
- The `Checked` type spelling in the phone row (above): type-only, same type.

**Red before green.** On the base code the three row cases failed on the
assertion (`expected "Block", received undefined` / `expected true, received
false` / phone `undefined`), 1 fail each in the TUI, phone and web files.

**Mutation checks** (both pasted from the run):

- Helper skips the repair (`validateSceneCall` → `validateScene(raw, client)`):
  `103 pass / 5 fail` — the core, TUI, phone, web AND tools cases all red
  (`both repaired fixtures validate…`, `a scene the tool repaired still draws…`
  ×2, `a scene the tool repaired is a block too…`, `a repaired call: the row's
  scene IS the presented bytes`).
- Rows bypass the helper (both rows back to `validateScene(raw, client)`, helper
  intact): `66 pass / 3 fail` — only the three row cases red, core + tools green.
  Reverted; both files restored.

**Narrow runs** (all green): `packages/core/test/scene3d{,-destring}.test.ts`,
`packages/tui/test/scene3d-row.test.ts`, `packages/tui/test/app-scene3d.test.tsx`,
`packages/tools/test/scene3d{,-physics,-motion}.test.ts` → 90 pass; phone/web
`scene3d-row/thumb/wiring/web/render` → 56 pass. `biome check` on the 8 changed
files: clean.

**Unverified here:** the whole-repo gate (`bun run check`) is the orchestrator's;
`tsc -p apps/mobile` / `tsc -p apps/web` were not run locally (the gate runs
them). Live use: rendering already validated by the pure-row tests + the repro
against the real tool; no device run done (a rendering fix with no wire change —
verify by opening an old session holding a repaired call on the phone/web/TUI).

## Review

*— claude-opus-5-5, 2026-12-16*

**Verdict: PASS** (fresh-context adversarial review of `git diff main...HEAD`).

- **Gate (narrow + static):** the 5 touched test files → 108 pass / 0 fail;
  `bun run lint` clean; `bun run typecheck` (incl. `apps/mobile`, `apps/web`,
  scene3d-viewer) clean. Full `bun run test` left to the merge gate. Mobile e2e
  not run: pure row-decision change, pinned by unit tests at the row boundary.
- **Non-vacuity by mutation:** `validateSceneCall` made to skip the repair →
  5 red (core ×1, tools one-truth ×1, TUI ×1, phone ×1, web ×1); reverted, tree
  clean. A row-level revert to `validateScene(raw, client)` is the same function,
  so it is covered by the same mutation.
- **§7 "pod not trusted":** holds. The row repair is exactly the tool's
  (`"1"`/`"1.0"`, array-decoding of `objects`/`variants`), then full `client`
  validation. The swallowing branch can lift extra top-level keys out of the
  string, but only keys absent from `input`; `__proto__`/`constructor` are
  blocked by the `in` check (inherited), and every lifted key is still
  validated. A pod could already send these values in their plain form ⇒ no
  new capability.
- **Failure modes:** invalid-after-repair, `"v":"2"`/`"01"`/`" 1"` (refused,
  `reason` undefined, not "newer"), non-object args (no throw) — each pinned.
  No import cycle (`validate.ts` does not import `destring.ts`). Cache key on the
  phone stays correct (pure in the args). No wire/persisted-format change, no
  protocol note needed.
- **Pre-existing, out of scope (noted, not blocking):** TUI draws any
  client-valid scene whose call status is `error` (`packages/tui/src/scene3d-row.ts`
  checks running/queued only).
- **Drift:** `Checked` typed with `ReturnType<typeof validateSceneCall>` instead
  of `validateScene` — same type, harmless. Privacy scan of the diff: clean.
- **Executor behaviour:** followed the plan file-for-file, recorded its
  mutations honestly, and flagged the unverified device run. Live use on a
  device is still owed (open an old session holding a repaired call).
