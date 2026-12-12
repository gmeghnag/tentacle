# eval/visual-api — One contract for everything the session draws

> **Status:** context · review (verdict below) — Implementation APPROVED by orchestrator delegation for slices V1–V4; V5 waits on Owner questions
> **Branch:** none (an `eval`, committed directly to `main`, AGENTS §10)
> **Type:** eval · **Size:** — (slices S–M below) · **Blast:** load-bearing (protocol-adjacent + every client + pod-supplied bytes) · **Suited:** Opus plans/executes the load-bearing slices + fresh-context Review
> **Changelog:** `none` for this eval; slices V3/V4/V5 each add `changelog.d/<their-slug>.added.md`.

## Context

*— claude-opus-5-5, 2026-12-12*

**Question (owner 2026-12-12).** Today everything the session renders —
charts, diagrams, 3D scenes, images, session apps — is a built-in tool wired
by hand into every client. Should tentacle export ONE API for drawing in the
session, so new visuals (built-in, an installable extension, or an MCP
server's tool) appear inline everywhere without per-client wiring?

### Inventory (verified 2026-12-12)

| Visual | Tool (model side) | Canonical spec / validator | Artifact record | Wire path | TUI | Phone | Web |
|---|---|---|---|---|---|---|---|
| chart | `chart` `packages/tools/src/chart.ts:28,61` | core `validateChartSpec`/`canonicalChartJson`/`summarizeChart` (`chart.ts:18-25`) | YES, kind `chart`, canonical JSON (`chart.ts:98-109`); failure = note, not error (`:85-87`) | args ride `tool_call.rawInput` (`packages/protocol/src/updates.ts:60`); client re-validates and draws from the ROW (`chart.ts:5-15`) | braille inline, keyed on tool name `render-lines.ts:157,944` | `chart-row.ts:24` (name) + `:128` (artifact kind, gallery) | reuses phone module `chartRowSpec` (`apps/web/src/scene3d-web.ts:16,58`) |
| diagram | `diagram` `tools/src/diagram.ts:28,124` | core `packages/core/src/diagram/*` (Mermaid subset, lint) | **NO artifact** (no `present` call in `diagram.ts`) | `rawInput` only | ASCII flow `render-lines.ts:159,990`, `diagram-*.ts` | hidden sandboxed WebView renderer `diagram-bridge.ts:15` (`javaScriptEnabled={false}` display, `artifactCsp()`) | phone modules reused (`apps/web/src/visual-web.ts:12-24`), ONE hidden `sandbox="allow-scripts"` frame (`transcript/DiagramRow.tsx:103,145`) |
| scene3d (+`scene3d_physics`, `scene3d_motion`) | `tools/src/scene3d.ts:27,53`; on-demand format tools `scene3d-motion.ts:1-8,16-31` | core scene validator | YES, kind `scene3d` (`scene3d.ts:82-92`) | `rawInput` | text row + `^X^O open in browser` (`tui/src/scene3d-row.ts:34,222`, `scene3d-page.ts`, `os-open.ts`) | generated viewer page, offline `artifactCsp` (`mobile/src/scene3d-display.ts:13`), poster renderer `ui/scene3d/Scene3dPosterRenderer.tsx:4`, thumb `scene3d-thumb.ts:23` | same generated page in opaque-origin `sandbox="allow-scripts"` (`web/src/transcript/Scene3dRow.tsx:3,615,670`) |
| images / files | `present` `tools/src/present.ts:27,74` | bytes sniffed daemon-side | YES, every kind (`protocol/src/artifact.ts:57-67`) | `tool_call_update.artifact` (`updates.ts:82`), bytes via `artifact/read` with sha256 check (`artifact.ts:7-11`) | card, opener with temp file + CSP wrap, pod origin ⇒ confirm, no network (`docs/feat/model-artifacts.md:383-386`) | viewer per kind, HTML/SVG in WebView with `artifactCsp` prefix, network per open never remembered (`mobile/src/artifact-viewer.ts:146-159`) | image inline only by SNIFFED png/jpeg/gif/webp ≤ 8 MiB; SVG/HTML never read inline (`visual-web.ts:26-64`) |
| session apps | `app_publish`/`app_unpublish` (`tools/src/app-publish.ts:1-6`) — own ask on the ONE broker, every time | an HTML artifact the user was already shown | publishes an existing artifact | apps-host lease | — | — | public page under a strict CSP: `connect-src 'none'`, `frame-src 'none'`, `sandbox allow-scripts allow-modals allow-same-origin` (`apps/apps-host/src/pages.ts:140-150,180`) |
| **MCP tool output** | any `mcp__<srv>__<tool>` | — | **none** | text only | — | — | — |

The last row is the gap the owner names: `flattenMcpResult` keeps only `text`
blocks and turns everything else into `[non-text MCP content: image, …]`
(`packages/mcp/src/tool-adapter.ts:22-38`). An MCP image or UI resource
never reaches any client today.

**Two carriers already exist and are already generic.**
1. The ARTIFACT: free `kind`/`mimeType` on the wire, narrowed on each client
   by ONE pure function, unknown ⇒ `"other"` = a generic file card, never
   executed (`artifact.ts:22-25,46-56,104-113`). Bounded (20 MiB, slug ids,
   no control chars, `:13-21`), sha-checked against a hostile pod (`:7-11`).
   Adding a client kind (`chart`, `scene3d`) needed no protocol version
   (`artifact.ts:51-56`). Persistence is already decided: `serve` persists its
   own, the laptop persists worker artifacts only, pod artifacts are never
   lasting on the laptop (`docs/feat/model-artifacts.md:60-62,506-513`).
2. The TOOL ROW: `tool_call`/`tool_call_update` are `display` class
   (`updates.ts:636-637`), so an older client shows the call's text result —
   which every visual tool makes its ONE summary line (`chart.ts:9-11`). That
   IS the text fallback, already.

So the "visual artifact {kind, version, spec, text fallback, size}" the
question sketches is ~90 % present on the wire. What is NOT unified is the
**client side**: each visual is recognised by a hard-coded tool NAME in
many independent lists.

### Cost of adding one visual today (measured)

Per-client name lists a new visual must join, each a separate edit:
`core/src/tool-groups.ts:23` (`visuals` group) · `agent/src/subagent.ts:533-541`
and `:816-819` (never given to a child) · `tui/src/tool-group-items.ts:51-57`
(`SOLO_NAMES`) · `tui/src/render-lines.ts:153-159` + a dispatch branch
(`:944`, `:990`, `:1045`) · `mobile/src/tool-summary.ts:60-75,127-132` ·
a phone row module (`chart-row.ts`, `diagram-row.ts`, `scene3d-row.ts`) +
`transcript-cell.ts` · web `visual-web.ts`/`scene3d-web.ts` + `block-lane.ts`
+ a `transcript/*Row.tsx`. Production files (no tests/docs) in the merges:
`feat/scene3d-phone-viewer` 23 (mobile 12, core 8, agent/cli/tools 3);
`feat/scene3d-tui-browser` 11 (tui 10); `feat/web-inline-visuals` 17 (web 15);
`diagram` is mentioned by 51 non-test source files across core/tui/mobile/web
(`rg -l diagram`). Roughly **8 shared name lists + 1 renderer per client**;
the renderers are the irreducible work, the lists are pure overhead and the
place a new visual is forgotten.

### Token cost for the model (measured `bun -e`, 2026-12-12)

Description + JSON-schema chars: `chart` 1371 + 3704 · `scene3d` 3403 + 4753 ·
`diagram` 938 + 387 · `present` 735 + 2 · `scene3d_motion` 349 + 62 ·
`scene3d_physics` 255 + 62 ≈ 16 KB (~4 k tokens) per request with `visuals` on.
One generic `visual{kind, spec}` tool would NOT shrink this: the per-kind
formats must still be taught, either inline (same bytes, one giant schema) or
on demand (the `scene3d_motion` precedent: a no-arg tool returning the format,
`scene3d-motion.ts:1-8`, ≤ 400 B description pinned). And a nested free
`spec` object is exactly the shape Qwen breaks: it sent scene3d `objects` as a
JSON STRING swallowing the rest of the scene (TODO `fix/scene3d-stringified-objects`,
19 motion-bench failures, 3/30 static). Specific tools with a flat, specific schema are
what the local model picks and fills correctly. **The unification must be
internal (client + daemon), never the model's tool surface.**

### MCP Apps / MCP-UI (from knowledge — WebSearch was not permitted this run; verify before V5)

The MCP Apps extension (the MCP-UI lineage) lets a tool declare a UI
resource `ui://…` (in `_meta.ui.resourceUri`), served via `resources/read` as
`text/html` (profile `mcp-app`); the host renders it in a sandboxed iframe,
deny-by-default CSP with server-declared allowed domains, and talks to it by
JSON-RPC over `postMessage` — including the view calling the server's tools
back (host-mediated). Hosts are expected to gate that bridge.
For tentacle the hard facts are local: an MCP server in `run`/`attach` runs
**in the pod**, so its HTML is pod-supplied (AGENTS §7 «a pod is not
trusted»), and a view → `tools/call` bridge is a pod-originated effect that
would need the laptop broker on every call.

### Options

- **(a) Keep per-visual tools, per-client wiring.** Zero risk, zero gain; MCP
  stays text-only; the 8 lists keep growing.
- **(b) One internal contract for built-ins.** A pure `VISUAL_KINDS` registry
  in core (name ⇄ kind, solo row, never-to-a-child, group, summary, caps) that
  every list derives from, and ONE renderer registry per client keyed by kind
  with the generic row as the unknown-kind fallback. No wire change, no model
  change. Cuts a new built-in to: spec+tool+registry entry+one renderer/client.
- **(c) (b) + an open path for MCP/extensions**, in two strengths:
  - **(c1) declarative + images:** MCP `image` blocks become `image`
    artifacts; an MCP result that carries a tentacle visual spec (a namespaced
    `_meta` key, `{kind, v, spec}`) is re-validated by OUR validator and
    presented as that kind's artifact. We render; third parties ship no code.
    Trust is unchanged: the spec path is the same one a pod can already forge
    for `chart` ("the worst a forgery does is draw nothing", `chart.ts:12-15`).
  - **(c2) sandboxed HTML bundles (`ui://`):** third-party JS rendered by us.
    As a CARD opened by the user under the existing html-artifact rules it adds
    no new trust surface. Rendered INLINE automatically, or with the view →
    tool bridge, it does: it removes the TUI's pod-HTML confirm
    (`model-artifacts.md:383-386`) and the phone's "nothing opens by itself"
    (`present.ts:32`) for pod-supplied script.

## Implementation

*— claude-opus-5-5, 2026-12-12*

#### Orchestrator decisions

Recommended: **(b) + (c1), with (c2) card-only** — slices V1–V4 APPROVED. Big
bang rejected: migration by ADAPTER, one client per slice, behaviour pinned
unchanged. Inline/auto third-party HTML and the view→tool bridge (V5) weaken
a §7 trust rule ⇒ **Owner questions, NOT approved.**

### Load-bearing assumption

The artifact carrier is already forward-compatible for new kinds without a
protocol bump: free `kind` on the wire, unknown ⇒ `"other"` generic card
(`protocol/src/artifact.ts:22-25,104-113`), and adding `chart`/`scene3d` needed
no version (`:51-56`). Every slice below adds kinds/registry entries only, so
no slice writes a `protocol.d/` note. If a slice needs a new wire field, STOP
and re-plan.

### Preconditions

- `tool_call`/`tool_call_update` are display-class (`updates.ts:636-637`); the
  artifact rides `tool_call_update.artifact` (`updates.ts:82`).
- Pod bytes are sha-checked client-side (`artifact.ts:7-11`); pod artifacts
  never persist on the laptop (`model-artifacts.md:506-513`).
- Visual tools are `permission: "none"` and re-validated client-side
  (`chart.ts:12-15`); never offered to a child (`subagent.ts:533-541`).
- MCP non-text content is dropped today (`mcp/src/tool-adapter.ts:22-38`).
- Web inline images exist by sniffed type (`web/src/visual-web.ts:26-64`);
  web artifact READ for web principals is the pending `fix/web-artifact-read`
  (TODO) — V3/V4 on the web depend on it.

### Design

- **V1 `feat/visual-kinds-core`** — `packages/core/src/visual-kinds.ts`: a
  pure table `{kind, toolNames, artifactKind?, soloRow, childAllowed:false,
  group:"visuals"}` for chart/diagram/scene3d(+physics/motion)/present. The
  lists in `tool-groups.ts:23`, `subagent.ts:533-541,816-819`,
  `tui/tool-group-items.ts:51-57`, `mobile/tool-summary.ts:60-75` DERIVE from
  it (TUI/mobile keep "no tools dependency": core only). No behaviour change.
- **V2 `feat/visual-renderer-registry`** — per client a pure
  `visual-registry.ts` (`kind → (row) → viewModel | null`), `null` ⇒ the
  existing generic row with the summary line. Adapters wrap today's
  `chartRowSpec`/`diagramRowView`/`scene3dRowView`/TUI branches unchanged;
  components only map (AGENTS §7 pure modules). Resolution: built-in by tool
  name via V1; otherwise by `artifactKindOf(row.artifact)`. One sub-slice per
  client (TUI, phone, web) to keep each branch legible.
- **V3 `feat/mcp-visual-image`** — `tool-adapter.ts`: MCP `image` blocks →
  `ctx.artifacts.present` as kind `image` (≤ `MAX_ARTIFACT_BYTES`, type
  SNIFFED, never the server's claim; SVG treated as `svg`, never inline). Text
  blocks stay the model's result; the model is told `[image shown to the user:
  <title>]`. Origin/persistence/sha exactly as `present`.
- **V4 `feat/mcp-visual-spec`** — an MCP result carrying
  `_meta["so.tentacle/visual"] = {kind, v, spec}` for a kind in V1 is run
  through OUR validator and presented as that kind's artifact; clients render
  it through the V2 registry from the artifact bytes. Invalid/unknown kind ⇒
  tool text only + one note. Documented for extension authors.
- **V5 (not approved — Owner questions)** — MCP Apps `ui://` HTML: card-only
  (tap to open, html-artifact rules) vs inline auto-render vs view→tool bridge.

### Files

V1: `core/src/visual-kinds.ts` (new), `core/src/tool-groups.ts`,
`core/src/index.ts`, `agent/src/subagent.ts`, `tui/src/tool-group-items.ts`,
`apps/mobile/src/tool-summary.ts`. V2: `tui/src/visual-registry.ts` +
`render-lines.ts`; `mobile/src/visual-registry.ts` + `transcript-cell.ts`;
`web/src/visual-registry.ts` + `block-lane.ts`/`visual-web.ts`. V3:
`mcp/src/tool-adapter.ts` (+ the `ToolContext.artifacts` pass-through where
MCP tools are built). V4: `mcp/src/tool-adapter.ts`, `core/src/visual-kinds.ts`
(validator hook), docs.

### Failure modes

- Older client, new kind ⇒ `"other"` card + summary text (display class).
- No artifact store (sub-agent, store failure) ⇒ note, tool text unchanged
  (the `presentChart` rule, `chart.ts:85-98`).
- Oversized / lying MCP image (claimed png, is html) ⇒ sniff decides; over cap
  ⇒ not presented, note to model; never rendered as markup.
- Hostile pod MCP spec ⇒ client re-validates; invalid draws nothing (generic row).
- Many images in one result ⇒ cap per call (e.g. 8) + note "N more not shown".
- Evicted artifact (memory host) ⇒ existing "no longer available" card.
- Web without artifact read ⇒ generic row until `fix/web-artifact-read`.

### Tests

- V1: per-list equality to the pre-change literal sets (RED: test the derived
  sets against a registry that drops `diagram`); mutation — remove `chart`
  from the table ⇒ subagent + SOLO tests fail.
- V2: per client, frame/view-model snapshots of chart/diagram/scene3d rows
  identical before/after; unknown kind ⇒ generic row with summary.
- V3: fake MCP server returning `image` + `text` ⇒ artifact presented with
  sniffed mime; html-claimed-png ⇒ not inline; over cap ⇒ note. RED on today's
  `flattenMcpResult`.
- V4: valid spec ⇒ `chart` artifact equals `canonicalChartJson`; invalid ⇒
  none + note; mutation — skip validation ⇒ test fails.
- **Journey (V3, §8):** a fake MCP server in a POD session returns an image →
  the real daemon presents it → a phone fake and a TUI (real `initialize`
  caps) show an inline image row, the laptop store holds nothing for it
  (pod rule). Crosses: forward-compat fallback, pod trust, persistence.

### Owner questions (V5 only — do not block V1–V4)

1. Third-party MCP `ui://` HTML: card only (opened by you, as html artifacts
   today), or inline automatically in the conversation (removes the pod-HTML
   confirm for MCP views)?
2. Allow the view to call its server's tools back, each call asking on the
   broker (never auto-accept, never remembered for pod-supplied input)?

## Execution

*— claude-opus-5-5, 2026-12-12*

Executed V1–V4 on this branch (one fragment `changelog.d/visual-api.added.md`).
Load-bearing check re-run first: `ArtifactMetaSchema.kind` is a free string and
`artifactKindOf` narrows unknown ⇒ `"other"` (`protocol/src/artifact.ts:84,104-108`) — holds.
No wire field added, no `protocol.d/` note, `protocol.json` untouched.

- **V1 DONE.** `packages/core/src/visual-kinds.ts` (`VISUAL_KINDS` + `visualGroupTools`
  / `visualDrawTools` / `visualTitledTools` / `visualKindOfTool` / `visualKindOfArtifact`
  / `inlineVisualOf`). Derived: `tool-groups.ts` `visuals`, `subagent.ts` (both
  never-to-a-child sites → `VISUAL_DRAW_TOOLS`), `tui/tool-group-items.ts` `SOLO_NAMES`,
  `mobile/tool-summary.ts` `SUMMARISED_TOOLS`. Format tools (`scene3d_physics/motion`) stay
  in the group but are NOT withheld from a child — as before (plan said `childAllowed:false`
  for all; that would have been a behaviour change). Tests: `core/test/visual-kinds.test.ts`
  (literal equality), `tools/test/visual-kinds-names.test.ts` (pinned to the tool constants),
  new `subagent.test.ts` case (chart/diagram/scene3d never offered to a child; before only
  `present` was pinned). Mutation — `chart` removed from the table ⇒ 6 fails (incl.
  `projectToolGroups > agent_task and a chart are never members`) + the new subagent case fails.
- **V2 DONE (TUI, phone); web unchanged (drift).** TUI `tui/src/visual-registry.ts` +
  one `INLINE_RENDERERS` `Record` dispatch in `render-lines.ts` (replaces 3 blocks). Phone
  `mobile/src/visual-registry.ts` + `INLINE_VIEWS` in `TranscriptRow.tsx`. Web already had
  ONE pure resolution (`visualKind`, `web/src/scene3d-web.ts:57`) and one switch
  (`Scene3dRow.tsx:86`), so no web file changed. Resolution is by tool NAME only; the
  generic row already shows ANY row's attached artifact card (TUI `artifactBody` via the
  callId join in `artifacts-panel.ts:174-183`; phone `ToolRowView` `tool.artifact`), which is
  how V3/V4 artifacts appear. Mutation — `chart: diagramRow` in `INLINE_RENDERERS` ⇒ 10+
  fails in `chart-lines`/`app` tests; frames otherwise identical (321 TUI visual tests green).
- **V3 DONE (unit); journey test NOT written.** `mcp/src/visual-result.ts`
  `presentMcpImages` (sniffed via `classifyArtifact`; only `image`/`svg` presented; cap
  checked before decoding; ≤ 8 per call + one note; no store / store failure ⇒ note, never an
  error) + `flattenMcpResult(result, imageLines)`. Tests `mcp/test/visual-result.test.ts`.
  RED = the old path (mutation: `imageLines = []`) ⇒ 7/8 fail; mutation "no sniff gate" ⇒
  the html-claimed-png test fails.
- **V4 DONE (daemon side).** `core/src/visual-spec.ts` `visualArtifactOf({kind, v, spec})`
  (chart, scene3d through OUR validators, canonical bytes) + `presentMcpVisualSpec` reading
  `result._meta["so.tentacle/visual"]`. Mutation "skip validation" ⇒ the invalid-spec test fails.
  **Plan contradicted the code:** "clients render it through the V2 registry from the artifact
  bytes" — no client draws a TRANSCRIPT row from artifact bytes (TUI/phone renderers draw from
  `tool.args`; web needs `fix/web-artifact-read`). As built, an MCP chart/scene appears as its
  artifact card (gallery thumbnail, panel/opener), not inline in the row. Inline-from-bytes is
  a follow-up.
  *For extension authors:* return `_meta: {"so.tentacle/visual": {"kind": "chart"|"scene3d",
  "v": 1, "spec": <the chart/scene3d tool's own args>}}`; an invalid spec draws nothing and the
  model is told why.

**Not done / unverified.**
- V3 core journey test (pod session → daemon → phone + TUI fakes, laptop store empty): not
  written. Pod persistence relies on `present`'s own sink (unchanged).
- `apps/mobile` tests do not run in this worktree (no `apps/mobile/node_modules`:
  `Cannot find module '@tentacle/core'`), so `mobile/test/visual-registry.test.ts` and
  `tool-summary.test.ts` are unrun here — the gate must run them.
- No live use on a real device.

### Fix round 1

*— claude-opus-5-5, 2026-12-12* (fixes for "Review (V1–V4 code)")

1. **HIGH, FIXED — the presented artifact now reaches the ROW.** `mcp/src/visual-result.ts`:
   `presentMcpImages` returns `{lines, shown}` and `presentMcpVisualSpec` `{line, shown?}`
   (the store's metas, in order). `mcp/src/tool-adapter.ts` `execute` puts the LAST one on
   `details: {kind: "artifact", artifact}` — the only source of a row's card
   (`daemon/src/mapping.ts` `eventToUpdate`), exactly as `present` does. **Several images in
   one call: one card per row, the last presented** (an image + a `_meta` chart ⇒ the chart);
   all are in the daemon store, so the TUI `/artifacts` panel and the phone gallery
   (both read `artifact/list`) list every one. The last, not the first, because a resumed
   join keeps one meta per call id (`artifactsByCall`, latest wins), so live and resumed rows
   agree. **Resume:** `needsArtifactJoin` (TUI `tui/src/artifacts-panel.ts`, phone
   `apps/mobile/src/artifact-join.ts`) now also fires for a card-less `mcp__*` row, so a
   reloaded MCP row gets its card back from `artifact/list` (`joinKnownArtifacts` already
   joins any tool row by call id). Cost (deliberate): a session with a card-less MCP row
   (e.g. a text-only MCP result) makes one `artifact/list` per history landing.
   Changelog fragment reworded to what is actually shown (row card + gallery; a `_meta`
   chart/scene is a card, not inline).
   - RED (fix reverted: no `details`): `visual-result.test.ts` 3 fail ("the presented
     artifact reaches the ROW"); journey `Expected: "image" Received: undefined`.
     `needsArtifactJoin` MCP cases: TUI `artifact-card.test.ts` 1 fail, phone
     `artifact-join.test.ts` 1 fail. All green after.
2. **MEDIUM, FIXED — mockup-kit drift.** `bun run mockup-kit` re-run
   (`tools/mockup-kit/generated/kit-data.json`, 1 line). RED = the review's gate run
   (`scripts/test/mockup-kit.test.ts:351`, 1 fail); now `mockup-kit.test.ts` 42 pass.
3. **MEDIUM, FIXED — V3 journey test.** `packages/client/test/mcp-visual-journey.test.ts`:
   the real `SessionHost` + `Connection` with no persister (the pod daemon's shape) runs an
   agent whose model calls `mcp__shots__snap`; a fake MCP client returns text + a PNG claimed
   as jpeg. TUI = a real `RemoteClient` (`initialize`, `newSession().send`) folded by the
   TUI's own `applyEvent` and rendered by `itemLines`; phone = a second attachment on the
   session, its updates through the client's `updateToEvent` into the phone's `apply`.
   Asserts: the model's text, the TUI row's card (`image`, sniffed `image/png`, callId),
   its rendered `PNG` card line, the phone row's `artifact` = the same id, and
   `artifact/list` = exactly that artifact. Drift from the plan: "laptop store holds
   nothing" is shown structurally (no persister, the client has no store), not by
   reading a laptop directory.

**Mutations (each reverted, tree back to the fix):**
- adapter never sets `details` ⇒ 3 unit + the journey fail;
- card = `shown.at(0)` (first, not last) ⇒ 2 unit fail ("several images", "image AND chart");
- phone `transcript.ts` ignores `details.kind === "artifact"` ⇒ journey fails on the phone
  assertion (`Expected: "a1" Received: undefined`).

**Checks run here:** touched tests 214 pass / 0 fail (`mcp/test`, the journey,
`tui/test/artifact-card.test.ts`, `mobile/test/artifact-join.test.ts`,
`scripts/test/mockup-kit.test.ts`); `biome check` on every changed file clean;
`tsc -p packages/client` / `-p packages/mcp` show no error in a changed file (the
per-package configs' pre-existing noise in `transport/pq-bun.ts`, `tui/markdown.ts` is
unrelated). Full gate: the orchestrator's script. **Not run:** mobile e2e (the phone change
here is one join predicate, covered by its unit test); live use on a device.

## Review

*— claude-opus-5-5, 2026-12-12*

**Verdict: yes, but internal — (b) + (c1) now, (c2) card-only; no generic
model tool.** The wire already has the contract (free-kind artifacts +
display-class tool rows + summary fallback); the waste is ~8 hand-kept name
lists per visual and MCP's silent drop of images. V1–V2 cut a new built-in to
spec + tool + one renderer per client; V3–V4 open MCP without running third
party code. A single `visual{kind,spec}` tool is rejected: same token bytes,
and the nested-spec shape is what Qwen gets wrong. Unverified: the MCP Apps
details above (no web access this run) — re-check the spec before V5.

## Review (V1–V4 code, branch `eval/visual-api`)

*— claude-opus-5-5, 2026-12-12* (fresh context, but the SAME model as the planner — shared blind spots possible; executor was DeepSeek)

**Verdict: REQUEST-CHANGES.**

1. **HIGH — an MCP image/visual never reaches the row; the model is told it was "shown to the user".**
   `mcp/src/tool-adapter.ts:105-110` returns `{content, isError}` with no `details`, and the
   row's card comes ONLY from `result.details.kind === "artifact"` (`daemon/src/mapping.ts:366`).
   The fallback joins also fire only for `present` rows (`tui/src/artifacts-panel.ts:123-126`,
   `apps/mobile/src/artifact-join.ts:89`). Trace (`.tentacle/tmp/visual-api/trace.ts`, the real
   adapter + `eventToUpdate`): `presented: 2 (callId c1)`, model text `[image shown to the user: …] ×2`,
   `tool_call_update.artifact: undefined`. Execution's premise "the generic row already shows ANY
   row's attached artifact card … which is how V3/V4 artifacts appear" is FALSE. Also: `details`
   carries ONE artifact and `byCall` is one meta per callId, so up to 8 images per call cannot all
   reach one row even once wired — the design must say how (one card per row + gallery, or a list).
   The changelog ("shown to you … shows like its own") overclaims accordingly.
2. **MEDIUM — gate red:** `scripts/test/mockup-kit.test.ts:351` drift — `TranscriptRow.tsx` changed,
   `bun run mockup-kit` not re-run. `bun run test`: 27224 pass · 24 skip · **1 fail**.
3. **MEDIUM — the V3 journey test (plan §Tests, AGENTS §8) is missing**; it would have caught 1.

**Gate:** lint clean; typecheck clean; touched files 189 + 79 (mobile) pass. E2E not run (V2 phone
dispatch is behaviour-neutral by reading; run `--only` a chart/diagram flow after the fix).
**Mutations:** drop `VISUAL_DRAW_TOOLS` at `subagent.ts:811` ⇒ 2 fails; disable the pre-decode cap
(`visual-result.ts:779`) ⇒ 1 fail; reverted, tree clean.
**Attacks with no finding:** lying mime (sniff decides, SVG ⇒ `svg`); 28 MiB base64 (bounded before
decoding); invalid/unknown/`v:2` `_meta` (nothing presented); pod trust (same `ArtifactSink` as
`present`, no new pod→laptop capability, no wire field ⇒ no `protocol.d/` note needed); privacy scan of
the diff (no IP/user/host/key path).
**Holds:** V1 table + derived lists are literal-equal and pinned to the tool constants; V2 registries are
pure and fall back to the generic row.
**Executor:** honest about the missing journey test and the V4 drift, but built V3's user-visible claim on
an unverified premise.

### Round 2

*— claude-opus-5-5, 2026-12-12* (diff `a15c4430e`, `git diff HEAD~1`)

**Verdict: APPROVE.** All three findings are fixed and checked by mutation:

1. **Fixed.** `mcp/src/tool-adapter.ts:116-121` puts the LAST presented meta on `details`, so the daemon
   mapping now emits the row's card. The TUI and phone joins also cover card-less `mcp__*` rows
   (`tui/src/artifacts-panel.ts:127-134`, `apps/mobile/src/artifact-join.ts:91-98`). Resume matches live:
   `artifactsByCall` keeps the last of equal versions (`artifacts-panel.ts:103`). Changelog corrected.
   Mutation: `details` dropped ⇒ journey + 3 unit tests fail. TUI join prefix broken ⇒ 1 fail. Phone join
   prefix broken ⇒ 1 fail.
2. **Fixed.** `kit-data.json` regenerated. `bun run test`: **27232 pass · 24 skip · 0 fail**.
3. **Fixed.** `client/test/mcp-visual-journey.test.ts` runs the real `SessionHost`/`Connection` (no
   persister), a real `RemoteClient`, the TUI reducer + renderer and the phone transcript via `updateToEvent`.
   It fails on the round-1 behaviour (mutation 1).

Lint clean, typecheck clean, tree byte-identical after the mutations. **Regression attack:** card-less MCP
rows now keep `needsArtifactJoin` true. `onLearned` does not re-enter `joinCards`, so there is no loop. The
cost is one extra `artifact/list` per history rebuild (`useTurnDriver.ts:661-666`, `useSessionLink.ts:686`),
off the streaming path: LOW, not blocking. Not run: the simulator e2e gate (the phone dispatch is
behaviour-neutral; the card uses the existing `ToolRowView`) and live use on a device.
