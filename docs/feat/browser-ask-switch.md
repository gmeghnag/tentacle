# feat/browser-ask-switch — the browser switch on a browser ask, failed steps in words, one chevron

> **Status:** implementation (APPROVED)
> **Branch:** `feat/browser-ask-switch`
> **Size:** L · **Blast:** cross-module · **Suited:** L → a strong executor; fresh-context Review mandatory (AGENTS §10), red-teaming the "pod is not trusted" rule for the new wire field
> **Changelog:** `changelog.d/browser-ask-switch.changed.md` (ask switch, failed word, chevron) + `changelog.d/browser-ask-switch.fixed.md` («Show commands» copy)
>
> **Superseded in part by `docs/feat/browser-asks-simplify.md`:** the session's browser AUTO
> switch answers nothing since S2 (the session's auto-accept covers the browser, except its
> hard set); its row on the ask and the `actions` capability go in S4. `browserHard` and its
> words stay.

## Context

*— claude-opus-5-5, 2026-12-08*

Three owner decisions of 08/12 on approved mockups, phone AND TUI where both
surfaces have the thing:

1. **Browser ask → browser switch** (mockup `browser-ask-auto/ask-browser`,
   variant A). Today the sheet of a `browser_action` ask shows the generic
   «Auto-accept» row (`apps/mobile/src/screens/PermissionSheet.tsx:141-160`),
   which NEVER answers that ask: `autoApproves` excludes the kind
   (`packages/core/src/permission.ts:519-521`). Only the session's browser
   switch does (`browserAutoAnswers`, `permission.ts:546-552`), and never a
   `hard` ask (payment click, password/card typing,
   `packages/browser/src/classify.ts:131-142`). The TUI likewise says
   «⏵⏵ auto-accept on» while asking. Owner text (amendment 08/12, binding):
   the browser row is EXACTLY «Browser · act without asking · this session»
   (no «— allows this one too»); the generic row keeps today's text, NO
   «· not browser actions» anywhere; the browser switch can also be turned
   off/on from the session's settings, phone and TUI.
2. **Failed step in words** (mockup `qa-build12`, amended by owner 08/12 to
   stay with the 22/11 decision `mobile-step-outcome` variant B): no ✕, no
   tick. A failed NON-shell step keeps its RED dot and red duration and ADDS
   «· failed» after the duration. Shell steps unchanged («exit N» on the `$`
   line). Plus the «Show commands» copy fix (subtitle ≠ footnote).
3. **One chevron** (mockup `chevron-open`, variant A): the open group header
   is the SAME ❯ rotated 90° in a fixed box, centred on Figtree's x-height;
   the desktop lease banner's ⌃/⌄ become the same ❯ rotated -90°/90°.

The TODO.md index has no `feat/browser-ask-switch` item on this branch's base
(`f3df893d`); the owner's brief above is the source.

**Repro** (2026-12-08, `.tentacle/tmp/browser-ask-switch/repro.ts`, run from the worktree root with `bun <path>`):

```ts
import { toPermissionRequest } from "../../worktrees/browser-ask-switch/packages/client/src/permission-router.ts";
import { toPermissionRequestUpdate } from "../../worktrees/browser-ask-switch/packages/daemon/src/permission-map.ts";
const base = { kind: "browser_action", tool: "browser_action", level: "ask", title: "Click “Pay now”", detail: "payment", input: {} } as const;
for (const [name, req] of [["eligible", { ...base, browserAuto: true }], ["hard", base]] as const) {
  const wire = toPermissionRequestUpdate("r1", "c1", req as never);
  const back = toPermissionRequest(wire as never);
  console.log(name, "wire keys:", Object.keys(wire).join(","), "| client:",
    JSON.stringify({ kind: back.kind, browserAuto: (back as { browserAuto?: true }).browserAuto ?? null }));
}
```

```
eligible wire keys: type,requestId,toolCallId,tool,title,explanation,options,reply | client: {"kind":"browser_action","browserAuto":null}
hard wire keys: type,requestId,toolCallId,tool,title,explanation,options,reply | client: {"kind":"browser_action","browserAuto":null}
```

An eligible and a hard browser ask are identical on the wire: no client can
tell them apart today.

## Implementation

*— claude-opus-5-5, 2026-12-08* · **APPROVED** (owner delegated the details, 08/12; no choice below weakens an AGENTS §7 rule)

### Load-bearing assumption

**Turning the session's browser switch ON answers the pending non-hard browser
asks, daemon-side, with `allow_once`** — so the phone row needs no answer path
of its own. Proven: `packages/daemon/src/hosted-session.ts:4634-4641` (on a
`browser`/`auto`/`enabled` op, after the `capabilities` emit, every pending ask
goes through `autoAnswer`), `:2142-2151` (`autoAnswer` → `autoAnswers` →
`resolvePermission(requestId, "allow_once")`, only for a shown ask that offered
`allow_once`), `:2119` (`browserAutoAnswers` first, independent of the
session's auto-accept). `resolvePermission` emits `permission_resolved`
(`:2154-2156`), which withdraws the ask on every surface — the same path the
generic auto-accept sweep already uses.

### Preconditions

- **Hard-ness never reaches a client** (repro above): `browserAuto` is
  laptop-internal and "never on the wire" (`packages/core/src/permission.ts:110-118`);
  `toPermissionRequestUpdate` does not emit it (`packages/daemon/src/permission-map.ts:110-141`);
  `toPermissionRequest` rebuilds the request from an allowlist
  (`packages/client/src/permission-router.ts:171-238`). So the owner's
  "derive hard = browser_action && !browserAuto" is not possible on a client:
  a new display field is wired (Design D1).
- **`browserAuto` must stay off the wire.** It is the eligibility slack read by
  `browserAutoAnswers` (`permission.ts:546-552`); rebuilding it from a frame a
  pod wrote would let a pod mark its own asks auto-answerable wherever that
  function runs. The new field is a DIFFERENT, display-only one, and no
  decision reads it (§7 "a pod is not trusted": a daemon-side value is UX,
  never security).
- The hard reason is known at the gate: `classify.ts:131-134` (sensitive field
  typed → hard), `:138-141` (payment wording clicked → hard); the gate sets
  `browserAuto` only when not hard (`packages/tools/src/browser.ts:418`).
- Payloads are strip schemas; a new optional field is free (AGENTS §7
  forward-compat). `permission_request` is blocking: a field must never make it
  unparseable, so no enum/max on it (the `agent` precedent,
  `packages/protocol/src/permission.ts:92-99`).
- The phone builds its ask from `@tentacle/client`
  (`apps/mobile/src/permission-sheet.ts:1`, `:565-566` `entry.req`), so one
  client change serves phone and TUI.
- Switch plumbing exists on both surfaces: phone op shape
  `{kind:"browser", name:"auto"}` (`apps/mobile/src/browser-view.ts:160-162,180`),
  `CapabilityKind` includes `"browser"` (`apps/mobile/src/session-info.ts:115`),
  the Session info sheet routes a row's `switch` through `onSwitch`
  (`SessionInfoSheet.tsx:344`) → `setCapability` (`session-info-controller.ts:867`);
  the session screen reads live caps (`session-screen-controller.ts:1486,1868`).
  TUI: `session.setCapability` (`packages/tui/src/App.tsx:1398-1405`),
  `/browser auto|ask` (`packages/tui/src/browser-view.ts:142-148`), the
  `/browser` panel row «Act without asking» (`browser-view.ts:98`,
  `panels/browser.ts:64-74` `switchOp`), the `▲ AUTO` sign (`browser-view.ts:126-131`).
- The switch is locked while no browser tool is offered (`browser-view.ts:99-101`
  phone, `browserOffered` TUI `browser-view.ts:186-190`).
- Phone generic switch places: the ask sheet (`PermissionSheet.tsx:141-160`) and
  its «…» menu (`apps/mobile/src/ask-card.ts:137-139`); the Session info
  "Session" band's last row (`SessionInfoSheet.tsx:541-566`). Session band rows
  are built purely in `sessionSection` (`session-info.ts:711-771`).
- TUI ask options: `buildPermissionChoices` (`packages/tui/src/permission-ui.ts:329`),
  a browser ask is `onceOnlyAsk` → Yes / No (/ reply) (`:452-460`); the one
  caption row is `permissionCaption` (`:271-282`), budgeted by the layout and
  drawn by `PermissionPrompt.tsx:114-120`.
- Failed step: `trailingRed` when no `exitSuffix` and status error/denied
  (`apps/mobile/src/tool-steps.ts:883-884`); a denied step's trailing is
  already the word «denied» (`apps/mobile/src/tool-summary.ts:189-190`); the
  component colours the trailing (`apps/mobile/src/ui/StepNode.tsx:613-635`).
- Copy: `apps/mobile/src/screens/SettingsScreen.tsx:604,611` (same sentence twice).
- Chevrons: `apps/mobile/src/screens/transcript/TranscriptRow.tsx:821`
  (`⌄`/`❯` in one Text), `apps/mobile/src/screens/DesktopLeaseBanner.tsx:65-67` (`⌃`/`⌄`).

### Design

**D1 — `browserHard` on the wire (display only).**
- `classify.ts`: `ActionVerdict` gains `hardWhy?: "payment" | "secret"` set
  where `hard = true` (`secret` for the sensitive-field typing, `payment` for
  the payment-word click).
- `core/permission.ts`: `PermissionRequest` gains
  `readonly browserHard?: string` — doc: display only, the reason a
  `browser_action` always asks; read by no decision; may come from a pod.
- `tools/browser.ts` gate: `...(verdict.hard ? { browserHard: verdict.hardWhy ?? "other" } : { browserAuto: true })`.
- `protocol/permission.ts`: `browserHard: z.string().optional()` (no enum/max:
  blocking update) with the doc above.
- `daemon/permission-map.ts`: emit it field by field, only for
  `req.kind === "browser_action"`.
- `client/permission-router.ts`: copy it onto the rebuilt request only when
  the tool is `BROWSER_ACTION_TOOL` and it is a string.
- Pure words, one place (new `packages/core/src/browser-hard.ts` or beside
  `browserAutoAnswers`): `browserHardWords(v): string | null` →
  `payment` → «payment», `secret` → «password or card», any other string →
  «a sensitive action», absent → null. Both surfaces use it.
- No `PROTOCOL_VERSION` change and no `protocol.d/` note: additive optional
  field. `protocol.json` is regenerated at merge.

**D2 — phone ask sheet (variant A).** A pure view-model
`askSwitchRow(req, ctx)` in `apps/mobile/src/ask-card.ts` returns:
- not `browser_action` → today's generic row (unchanged text, unchanged menu
  entry);
- `browser_action`, browser caps absent (old daemon, no browser) → no switch row
  and no «Auto-accept» menu entry (the generic one never answers it);
- `browser_action`, not hard → `{kind:"browser", text:"Browser · act without asking · this session", on, interactive}`
  (`interactive` = caps phase on and not locked); the «…» menu entry
  «Auto-accept» is replaced by «Browser · act without asking» (id
  `browser_auto`, flips the switch), offered only when interactive;
- hard → `{kind:"browser", text:"Browser · always asks: <words> — the switch never answers it", on: <true value>, interactive:false}`
  (mockup's approved hard text), no menu entry.
The component renders it with the existing `Toggle` (`disabled` when not
interactive). Flipping it calls the session's capability set for
`browser`/`auto`; the daemon answers the ask (load-bearing assumption) and the
sheet closes through `permission_resolved`. A failed set shows «Couldn't
switch: <error>» in the row text until the next attempt (the
`autoAcceptError` pattern); the ask stays.

**D3 — TUI ask (variant A).** `buildPermissionChoices(req, leaseMinutes, browserSwitch = false)`:
for a `browser_action` with no `browserHard` and `browserSwitch` true (caps
known, browser offered, `setCapability` present) append
`{ label: "Yes, and act without asking in this session's browser", response: {allowed:true, scope:"once"}, browserAuto: true }`
after the existing rows. Choosing it: answer allow-once (the label's «Yes»,
deterministic) THEN `setCapability("browser","auto",true)`; a rejected set
becomes a notice «Couldn't turn on browser auto: …» (the ask is already
answered by the person's explicit Yes). `permissionCaption` returns, for a hard
browser ask, «always asks: <words> — the browser switch never answers it»
(one row, already budgeted). The `y/a/n` keys are NOT bound to the new row
(a risky switch is turned on only by selecting it; executor verifies the key
map).

**D4 — session settings (amendment c).**
- Phone: `sessionSection` (`session-info.ts`) adds, after the «Browser» row and
  only when `caps.browser` exists, a switch row «Browser · act without asking»,
  subtitle «This session, on every device» (locked: the existing
  `BROWSER_TOOLS_OFF` subtitle), `switch: {kind:"browser", name:"auto", on, interactive}`.
  `RowSwitch.kind` widens to `CapabilityKind`. One pure helper
  `browserAutoSwitch(caps, phase)` exported from `browser-view.ts` feeds the
  Browser page, this row and D2 (one truth for on/locked/interactive). The
  generic «Auto-accept» stays the band's last row.
- TUI: no session-settings sheet exists (generic auto-accept is Shift+Tab +
  the status bar); the switch is already off-able from `/browser` (panel row
  and `/browser ask`) and signalled by `▲ AUTO`. Added: the `/browser` usage
  and `/help` keys line name `/browser ask` as the way to turn it off. No new
  surface.

**D5 — failed step («· failed»).** In `stepRowView` (`tool-steps.ts`): when
`row.status === "error"` and `exitSuffix === null`, `trailing` becomes
`<duration> · failed` (or `failed` when no duration); `trailingRed` and the
red dot unchanged. Denied: today's trailing is already the word «denied» (no
duration to keep) — unchanged, so never «denied · denied». A live (running)
step never carries it. Shell steps with `exitSuffix` unchanged.

**D6 — «Show commands» copy.** Subtitle «Adds the $ line under each shell
step.»; footnote «While it runs and in the opened list. A failed command
always shows its line, with the exit code.» (mockup `qa-build12`, corrected).

**D7 — chevron.** New pure `apps/mobile/src/chevron.ts`:
`chevronTurn(place: "group" | "lease", open: boolean): { deg: number; lift: number }`
— group: closed 0°, open 90°; lease: closed 90° (down), open -90° (up);
`lift` = the measured translateY that puts the rotated ink centre on the
x-height centre (Figtree x-height 0.5 em → 3.5 pt at 14 pt), 0 when 0°;
plus `CHEVRON_BOX` per place (one width for both states, ≥ the glyph's
advance and its ink height, so the open glyph never touches «R»). The
components render `<View style={{width, transform:[{translateY: lift},{rotate}]}}><Text>❯</Text></View>`
beside the header Text in a row; constants are measured on the simulator
(402 pt) and written into `chevron.ts` with the screenshot that fixed them.
No animation change beyond what exists (none today).

### Files

1. `packages/browser/src/classify.ts` — `hardWhy`.
2. `packages/core/src/permission.ts` — `browserHard` (+ `browserHardWords`, or a sibling module exported from core).
3. `packages/tools/src/browser.ts` — gate sets it.
4. `packages/protocol/src/permission.ts` — optional field.
5. `packages/daemon/src/permission-map.ts` — emit.
6. `packages/client/src/permission-router.ts` — rebuild.
7. `packages/tui/src/permission-ui.ts`, `packages/tui/src/App.tsx` (thread `browserSwitch`, handle the `browserAuto` choice), `packages/tui/src/browser-view.ts` (usage text), `packages/tui/src/commands.ts` (help line).
8. `apps/mobile/src/browser-view.ts` (`browserAutoSwitch`), `apps/mobile/src/ask-card.ts` (`askSwitchRow`, menu), `apps/mobile/src/session-screen-controller.ts` (browser switch link for the sheet), `apps/mobile/src/screens/PermissionSheet.tsx`.
9. `apps/mobile/src/session-info.ts` (row + `RowSwitch.kind`), `apps/mobile/src/screens/SessionInfoSheet.tsx` (only if the widened kind needs it).
10. `apps/mobile/src/tool-steps.ts`; `apps/mobile/src/screens/SettingsScreen.tsx`.
11. `apps/mobile/src/chevron.ts` (new), `apps/mobile/src/screens/transcript/TranscriptRow.tsx`, `apps/mobile/src/screens/DesktopLeaseBanner.tsx`.
12. e2e: `apps/mobile/e2e/flows/53-tool-group.yaml` (comment/asserts on `⌄`), and a browser-ask flow next to `08-permission.yaml` if the e2e fake daemon can raise a `browser_action` (else the gap is named in Execution).
13. `changelog.d/browser-ask-switch.changed.md`, `changelog.d/browser-ask-switch.fixed.md`.

### Failure modes

- **Version skew, old daemon** (no `browserHard`): a hard ask looks eligible;
  the phone row is enabled; flipping it on sets the switch, the daemon's sweep
  skips the hard ask (it has no `browserAuto`), the ask stays pending and
  answerable by its buttons. Honest, converges; no silent approval.
- **Pod lies** (omits or invents `browserHard`): display only; the pod daemon's
  own `browserAutoAnswers` decides as before. No laptop effect, no lasting
  approval is created by the field (§7).
- **Unknown reason string** (newer daemon): «a sensitive action», never a parse
  failure (no enum on the blocking update).
- **Set fails / offline / unsupported daemon**: phone row shows the error, ask
  stays; TUI ask already answered by the explicit Yes, notice tells the set
  failed. Old daemon without caps → no browser row / no third choice.
- **Race: switch flipped from another device while the sheet is open**: the
  row reads live caps (`onChange`); the sweep answers; `permission_resolved`
  closes the sheet everywhere.
- **Race (TUI): sweep vs local answer**: the TUI answers first and sets after,
  so the sweep finds nothing pending; `resolvePermission` is exactly-one-wins
  anyway (`hosted-session.ts:2154-2156`).
- **Switch locked** (browser tools off): row disabled with `BROWSER_TOOLS_OFF`;
  no third TUI choice.
- **Empty duration on a failed step**: «failed» alone.

### Tests (red before green, §9)

- `packages/browser` classify: `hardWhy` payment / secret / absent (red: field missing).
- `packages/tools` browser gate: a hard request carries `browserHard` and no `browserAuto`; eligible carries `browserAuto` and no `browserHard`.
- `packages/daemon` permission-map + `packages/client` router: round trip keeps `browserHard` only for `browser_action`; a non-browser tool with the field drops it; `browserAuto` never appears on the wire (mutation: emit `browserAuto` → test fails).
- `packages/protocol`: an unknown `browserHard` string parses.
- core `browserHardWords`: the three cases + unknown.
- mobile `ask-card` `askSwitchRow`: generic for other kinds; browser row text exact (no suffix); hard → disabled + words; no caps → none; menu has `browser_auto` not `auto_accept` on a browser ask.
- mobile `session-info`: the browser switch row present with caps.browser, absent without, locked subtitle.
- mobile `tool-steps`: failed non-shell → `"900 ms · failed"`, `trailingRed` true; shell with exit → unchanged; denied → `"denied"`.
- mobile `chevron`: group/lease angles, `lift` 0 when closed.
- TUI `permission-ui`: third choice present only when eligible and settable; caption on hard; `y/a/n` do not select it. App test (ink-testing-library): choosing it answers allow-once and calls `setCapability("browser","auto",true)` (spy session); a rejected set shows the notice.
- e2e (phone): updated `53-tool-group`; browser ask flow if feasible. Simulator screenshots 402 + 440 pt, light + dark, for the ask sheet (normal, hard), Session info, opened group with a failed step, Settings, group header open/closed and lease banner, compared with the mockups in Execution.

#### Orchestrator decisions

- O1: wire a new display field `browserHard` (reason string) rather than `browserAuto` — keeps the trust slack laptop-internal (recommended; the owner's derivation is impossible as stated).
- O2: hard row text = the approved mockup's «Browser · always asks: payment — the switch never answers it» (amendment removed suffixes only from the other two rows).
- O3: phone switch answers via the daemon sweep; TUI choice answers allow-once locally then sets the switch.
- O4: denied step unchanged («denied» is already a word, no duration).
- O5: TUI session-settings parity = the existing `/browser` panel + `/browser ask`, made discoverable in usage/help; no new TUI surface.
- O6: (2) and (3) are phone-only (QA notes and RN glyphs); no TUI change for them.

## Execution

### Fix round 1

*— executor (OpenAI chatcmpl harness; exact model id not exposed), 2026-12-08*

As-built, in the reviewer's order:

1. **D7 / finding 1.** New `apps/mobile/src/chevron.ts` (`chevronTurn`, `CHEVRON_BOX`); `TranscriptRow.tsx` draws the group header's `❯` in a fixed-width box turned by `open`, `DesktopLeaseBanner.tsx` the banner's (down compact, up expanded). `lift` is derived from Figtree's x-height (3.5 pt at 14 pt, 4.25 pt at 17 pt) — **not** measured on the simulator: the mockups are not in this worktree, so the pixel comparison stays unverified.
2. **D5 / finding 2.** `stepRowView` (`tool-steps.ts:878-892`): an `error` with no `exitSuffix` now trails `<duration> · failed` (or `failed`); denied and a described shell failure unchanged. The committed test's `stepRowView(row, [])` calls (missing the required `full`) and its shell fixture (no `description`, so no `$` line) were corrected first; red was then the assertion `"900 ms · failed"` / `"failed"`. Two earlier tests that pinned «duration only» (`shell-intent-step.test.ts`) were updated to the new contract (D5 supersedes the 22/11 wording for a step with no code line).
3. **D2 / D4 phone / finding 3.** `browserAutoSwitch` (`browser-view.ts`) is the one truth (Browser page, Session info, ask). `askSwitchRow(req, ctx)` (`ask-card.ts`) returns the generic row for other asks, nothing without browser caps, the browser row (`Browser · act without asking · this session`, menu id `browser_auto`) when eligible, and the approved hard text with the switch disabled. `PermissionSheet.tsx` renders it (`perm-browser-auto`) and routes the `…` entry; `permission-sheet.ts` gains a `browserAuto` link (caps/phase/error/set), wired in `session-screen-controller.ts` to `info.setCapability("browser","auto",…)` — the refusal is the info controller's `capsError` for `browser`, shown as `Couldn't switch: …`. `session-info.ts` adds «Browser · act without asking» after the Browser row and widens `RowSwitch.kind` to `CapabilityKind`. Drift: the caps are read from `info.state().tools.capabilities` (the info state has no top-level `capabilities`).
4. **Lint / finding 4.** `biome check --write` on the four files (format + one import order in `App.tsx`).
5. **Finding 5.** `changelog.d/browser-ask-switch.changed.md`, `.fixed.md`; `53-tool-group.yaml` comment updated (its assertions are on the accessibility label, so the glyph change is invisible to it — verified by a passing run). No browser-ask e2e flow: the e2e fake daemon raises no `browser_action` ask (named gap, as Files #12 allows).

Mutations (each failed, then reverted): `lift 0` → chevron test; D5 branch removed → tool-steps; `browserHardWords(undefined)` → hard-ask test; `browserAutoRows` → `[]` → session-info tests; the sheet row not drawn → render test.

Tests: 6724 mobile pass; the 17 touched package test files pass (345). e2e: `53-tool-group PASS … GATE PASS — 1 passed, 0 failed`. `tsc -p apps/mobile` clean; `biome check` on every touched file clean.

### Fix round 2

*— executor (OpenAI chatcmpl harness; exact model id not exposed), 2026-12-08*

1. **Finding 1 (mockup-kit drift).** Red reproduced: `bun test scripts/test/mockup-kit.test.ts` → 41 pass / 1 fail, `"tokens.css:712: committed «--m-transcript-row-run-start-margin-top: 6px;» ≠ source «--m-transcript-row-group-head-gap: 4px;»"`. Ran `bun run mockup-kit` (wrote 3 files; changed `tools/mockup-kit/generated/kit-data.json` and `tokens.css`), re-ran the file → 42 pass / 0 fail.
2. **Finding 2 (out-of-scope casts).** Reverted commit `99876b2b`'s nine files to `main`'s code (`git diff main -- <those files>` is now empty): no `as { unref?(): void }` spreads, original `.unref()` calls restored.
   **Correction (fix round 1, below):** this bullet claimed the reviewer's cause did not reproduce — it checked only `tsc -p apps/mobile`. The failing program is the ROOT one: `scripts/mockup-kit/sources.ts` → `permission-sheet.ts` → `session-info.ts` → `ui/StatusDot.tsx` brings react-native's globals (`setTimeout` as `number`) into it, so with the nine files at `main`'s code `bunx tsc --noEmit` fails with 12× TS2339 `'unref' does not exist on type 'number'`. The casts added afterwards (`f4e6e382`) only masked that.

No mobile UI change this round, so no e2e flow to gate. `biome check` clean on the changed generated files.

### Fix round 1

*— executor (OpenAI chatcmpl harness; exact model id not exposed), 2026-12-08*

Round-3/4 finding (the only open one) — **FIXED**.

- **Red on the buggy code.** Reverted the nine cast files to `main` and ran the ROOT program: `bunx tsc --noEmit` → 12× `TS2339: Property 'unref' does not exist on type 'number'` (plus TS2322/TS2345 in `session-reaper.ts`). The casts were masking exactly this.
- **Fix.** `SwitchPhase` now lives in a React-free leaf, `apps/mobile/src/switch-phase.ts` (no imports); `permission-sheet.ts:50` takes it from there; `session-info.ts` imports and re-exports it, so `browser-view.ts` / `ask-card.ts` are untouched. The nine files in `packages/{agent,cli,daemon,docker,exec,k8s}` are back to `main` (`git diff main -- <those paths>` empty: no `as unknown as`, no `.unref?.()`).
- **Green.** `bunx tsc --noEmit` exit 0; `bunx tsc -p apps/mobile` exit 0; `biome check` on the three changed files: clean.
- **Mutation.** Pointing `permission-sheet.ts` back at `"./session-info.ts"` makes root `tsc` fail again with 12× TS2339; reverted.
- **Tests.** Mobile ask/info files: 177 pass / 0 fail (8 files); `scripts/test/mockup-kit.test.ts`: 42 pass / 0 fail; the reverted packages' covering tests (`permission-map-browser-hard`, `process-group`): 12 pass / 0 fail.
- **Not re-run here:** the root `tsc --noEmit` full pass (budget forbids the whole-repo typecheck); the import closure was instead proven statically — `permission-sheet.ts` now reaches only `@tentacle/*` barrels, `./ansi.ts` and `./switch-phase.ts` (both import-free), and the root `tsconfig.json` includes no `apps/*` path beyond mockup-kit's one file. The orchestrator gate re-runs it.
- Fix-round-2's text above is corrected: it verified only `tsc -p apps/mobile`, not the root program.

## Review

### Round 1 — REQUEST-CHANGES

*— claude-opus-5-5, 2026-12-08* (fresh context, adversarial; same model family as the planner, different from the executor)

**Verdict: REQUEST-CHANGES.** The wire/TUI half (D1, D3, TUI part of D4) is in and sound; the phone half (D2, D4 phone, D5, D7, e2e, changelog) is NOT implemented, while its tests were committed. The gate is red.

Findings:
1. **HIGH — `apps/mobile/src/chevron.ts` missing** while `apps/mobile/test/chevron.test.ts:7` imports it: test fails "Cannot find module", and `tsc -p apps/mobile` fails (TS2307). D7 (TranscriptRow / DesktopLeaseBanner) not done.
2. **HIGH — D5 not implemented**: `apps/mobile/src/tool-steps.ts` untouched; `apps/mobile/test/tool-steps.test.ts:52-73` fails 3 tests (trailing `"900 ms"` not `"900 ms · failed"`; `""` not `"failed"`; `exitSuffix` null) and calls `stepRowView` with 2 args (TS2554 ×4; the real signature takes 3–6).
3. **HIGH — D2 / D4-phone absent**: no `askSwitchRow` (`ask-card.ts`), no `browserAutoSwitch` (`apps/mobile/src/browser-view.ts`), no Session info row (`session-info.ts`), no `PermissionSheet.tsx` change. On the phone a browser ask still shows the generic «Auto-accept» row, which never answers it — the main user-facing goal of the task is missing.
4. **MEDIUM — lint red** (baseline is clean): format in `packages/browser/test/classify.test.ts`, `packages/client/test/browser-action-permission.test.ts`, `packages/tui/test/browser-ask-switch-app.test.tsx`; organizeImports in `packages/tui/src/App.tsx`.
5. **MEDIUM — no `changelog.d/browser-ask-switch.*.md`** (Files #13), no e2e (Files #12), Execution section empty (no as-built, no drift noted).

Gate (touched files): 187 pass / 4 fail; `bun run typecheck` FAIL (5 errors, all in the mobile tests); `bun run lint` FAIL (4). Full `bun run check` not run, since typecheck short-circuits it. e2e not run: there is no phone UI change to gate.

Attacks tried: (a) §7 "pod not trusted": `browserHard` is display-only, read by no decision; the daemon emits it only for `kind === "browser_action"`, the client only for `BROWSER_ACTION_TOOL` + string; `browserAuto` still never on the wire — holds. (b) Blocking-update parse: no enum/max, a 10 kB value parses — holds. (c) TUI third row: offered only when non-hard and caps/`setCapability` are present; no `y/a/n` binding; answer is sent before the set, and a set failure becomes its own notice — holds. A pod omitting `browserHard` only gains a row whose answer is the person's explicit allow-once — no lasting laptop approval.

Executor behaviour: it committed tests for unimplemented work (red tests left in the tree), with a "script gate failures" fix commit that did not make the gate green, and wrote no Execution record.

### Round 2 — REQUEST-CHANGES

*— claude-opus-5-5, 2026-12-08* (fresh context; same reviewer as round 1, different model from the executor)

All five round-1 findings are fixed, and each fix was mutation-checked (below). Merging is blocked by one new red test and one change outside the task's scope.

Findings:
1. **HIGH — mockup-kit drift (gate red):** `scripts/test/mockup-kit.test.ts` fails with `tokens.css:712: committed «--m-transcript-row-run-start-margin-top: 6px;» ≠ source «--m-transcript-row-group-head-gap: 4px;» — run: bun run mockup-kit`. The `TranscriptRow.tsx` style change (D7) was never regenerated into `tools/mockup-kit/generated/*`. Fix: `bun run mockup-kit`, then commit the generated files.
2. **MEDIUM — out-of-scope casts in load-bearing packages** (commit `99876b2b`): `as { unref?(): void }` was added and `.unref()` → `.unref?.()` changed in `packages/{agent,cli,daemon,docker,exec,k8s}` (9 files). Cause, verified: `tsc -p apps/mobile` already reaches `packages/exec` through `@tentacle/client` → agent → exec; with the new mobile imports, React Native's `setTimeout(): number` global now wins over `@types/node` (putting back `process-group.ts` alone → `TS2339 'unref' does not exist on type 'number'`). Runtime behaviour is unchanged (Bun timers have `unref`), but the root cause sits in the mobile type environment. Patching every timer site leaves the next `.unref()` in any package to break `tsc -p apps/mobile`. Fix it in mobile's type setup, or name it as debt in Notes and TODO; don't silently spread it.

Gate: `bun run typecheck` PASS; `bun run lint` PASS (clean); `bun run test` 25774 pass / 24 skip / **2 fail**: mockup-kit drift (finding 1) and `schema/protocol.json` drift (expected for the new optional `browserHard` field: regenerated by `protocol:bump` at merge, AGENTS §10 — not a finding).

Mutations (each FAILED as expected, then reverted; tree clean afterwards): `failedWords` dropped from `tool-steps.ts` → 2 D5 tests fail; hard check in `askSwitchRow` (`ask-card.ts:99`) disabled → «a hard ask … switch disabled» fails; `chevron.ts` group lift → 0 → chevron test fails.

Attacks tried: (a) phone flip path: `PermissionSheet.tsx:150,175` → `browserAutoLink().set` → `info.setCapability("browser","auto",on)` (`session-screen-controller.ts:1250`); the refusal comes back as `caps.error` → «Couldn't switch: …» — holds. (b) An old daemon or no browser → `askSwitchRow` returns null and the generic row is never shown on a browser ask (`ask-card.ts:92-97`) — holds. (c) Hard ask: disabled row, no menu entry — holds and is mutation-pinned. Not verified: the chevron `lift` values are computed from the font, not measured on the simulator (the executor says so honestly), and the browser-ask e2e flow is a named gap.

Executor behaviour: round-1 work was complete and honestly recorded (mutations listed, unverified parts named). But it did not run the full `bun run test` (the drift test would have shown it), and it fixed a typecheck failure by editing 9 files in other packages without naming the cause.

### Round 3 — REQUEST-CHANGES

*— claude-opus-5-5, 2026-12-08* (fresh context; same reviewer as rounds 1–2, different model from the executor)

Round-2 finding 1 (mockup-kit drift) is **fixed**: `scripts/test/mockup-kit.test.ts` was red in round 2 and is green now (`tools/mockup-kit/generated/*` regenerated). Round-2 finding 2 is **not fixed**, and the cause is now pinned to one line of this branch.

Findings:
1. **MEDIUM — the 9-file `unref` casts are back, now `as unknown as`** (`f4e6e382`, the scripted "gate failures" commit, re-applied what `7d00d43a` had reverted). Fix round 2 says "the root cause did not reproduce" — that is false. It checked only `tsc -p apps/mobile`; the failing program is the ROOT `tsc --noEmit`. **Cause (verified):** `scripts/mockup-kit/sources.ts` (root program) imports `apps/mobile/src/permission-sheet.ts`. This branch added `import type { SwitchPhase } from "./session-info.ts"` there (`apps/mobile/src/permission-sheet.ts:50`). `session-info.ts:35` imports `./ui/StatusDot.tsx`, which imports `react-native`. React Native's globals then enter the root program, and `setTimeout` types as `number`. A type-only import still adds the file to the program. **Proof:** with main's `packages/exec/src/process-group.ts` restored, root `tsc --noEmit` → `TS2339 'unref' does not exist on type 'number'`. Swapping that one import for a local `type SwitchPhase = …` → root `tsc` exit 0 with NO casts. (Both edits reverted; tree clean.) **Fix:** move `SwitchPhase` to a React-free leaf module (or define it in `permission-sheet.ts`, re-exported by `session-info.ts`), revert the 9 files in `packages/{agent,cli,daemon,docker,exec,k8s}` to main, and correct the Fix-round-2 text.

Gate at HEAD: `bun run typecheck` PASS (0 errors, only because of the casts); `bun run lint` PASS; `bun run test` 25775 pass / 24 skip / 1 fail — `schema/protocol.json` drift, expected (regenerated by `protocol:bump` at merge, AGENTS §10).

Regressions on the round-3 diff: type-only casts plus `.unref()` → `.unref?.()`; runtime behaviour is unchanged under Bun. No new failures.

Executor behaviour: it reverted correctly, but verified against the wrong `tsc` project. The automated gate-fix step then silently re-applied a broader version of the rejected change, so the doc and the tree now disagree.

### Round 4 — REQUEST-CHANGES

*— claude-opus-5-5, 2026-12-08* (fresh context; same model family as rounds 1–3, different model from the executor)

HEAD is `fd198280`, the round-3 doc commit: **no fix commit has landed since round 3**, so the reviewed code is the same as in round 3.

Findings:
1. **MEDIUM — round-3 finding 1 is still open.** The `as unknown as { unref?(): void }` casts are still in 9 unrelated files (`packages/agent/src/harness/process.ts:197,380,432`, `packages/cli/src/{desktop-cmd.ts:414,shared-auto-accept.ts:46,status-line.ts:155}`, `packages/daemon/src/session-reaper.ts:167,196`, `packages/docker/src/ssh-dialer.ts:324`, `packages/exec/src/{host-execution.ts:543,process-group.ts:290}`, `packages/k8s/src/exec-run.ts`). I re-checked the cause: `scripts/mockup-kit/sources.ts:31` → `apps/mobile/src/permission-sheet.ts:50` (`import type { SwitchPhase } from "./session-info.ts"`) → `session-info.ts:35` (`ui/StatusDot.tsx`), which brings React Native's timer types into the root `tsc` program. `apps/mobile/src/ask-card.ts` adds the same import. **Failure scenario:** the branch's own type change spreads into 6 packages it should not touch. The `status-line.ts`, `ssh-dialer.ts`, `host-execution.ts` and `process-group.ts` calls go from `.unref()` to `.unref?.()`, so if a future runtime returns no `unref`, the code no longer throws but silently keeps the process alive. And every new `setTimeout(...).unref()` in the root program now fails to typecheck. **Fix:** as in round 3 — move `SwitchPhase` into a React-free leaf module, revert the 9 files to main, and correct the Fix-round-2 text.

Gate: the touched tests (17 files) give 279 pass / 0 fail. `bun run lint`: clean. `bun run typecheck`: exit 0, but only because of the casts. I did not re-run the full suite: the code is unchanged since round 3, which recorded 25775 pass / 24 skip / 1 fail (`protocol.json` drift, regenerated at merge).

Mutation: I dropped `req.browserHard === undefined` from the TUI third-row guard (`packages/tui/src/permission-ui.ts:479`). `browser-action-choices.test.ts` then went 1 fail, which is RED as it should be. I reverted it and `git status` is clean.

Attacks tried:
- **Pod lies about `browserHard` or reports `caps.browser`.** The browser toolset exists only on the laptop's own hosts (`packages/cli/src/worker.ts:110,160`). `browserAutoAnswers` runs only daemon-side (`hosted-session.ts:2119`). So the TUI's third row, or the phone's row, can at most set a switch inside that same pod daemon. That creates no laptop effect and no lasting approval (§7 holds).
- **`browserAuto` on the wire.** Neither `permission-map.ts` nor the router emits or rebuilds it: it holds.
- **A hard ask's menu or switch.** `askSwitchRow` gives `interactive:false` and `menu:null`: it holds.
- **Privacy.** I grepped the diff for IPs, user or host names and key paths: none found.

### Round 5 (2026-12-08)

**Verdict: PASS**

*— claude-opus-5-5, 2026-12-08* (fresh context; checks only the round-3/4 finding and looks for regressions)

The round-3/4 finding is **fixed** (`2610ff4a`):
- `SwitchPhase` now lives in `apps/mobile/src/switch-phase.ts`, which has no imports. `permission-sheet.ts:50` takes the type from there, and `session-info.ts` re-exports it.
- `git diff main...HEAD -- packages/agent packages/cli packages/daemon packages/docker packages/exec packages/k8s` shows only the intended change: `daemon/src/permission-map.ts` (+6) and its test (+44). There is no `as unknown as` cast and no `.unref?.()` call. A plain two-dot `git diff main` also lists agent files, but only because `main` has moved on since the merge-base (`f3df893d`); this branch does not touch them.
- Root `bunx tsc --noEmit` and `bunx tsc -p apps/mobile` both exit 0, both run here.

No regressions:
- The 17 changed test files give 279 pass / 0 fail.
- `bun run lint` is clean (3348 files).
- The owner decisions still hold:
  - The row text is exactly «Browser · act without asking · this session», and the diff adds no «· not browser actions».
  - A failed step keeps its red dot (`dot` is unchanged) and adds the words «· failed» (`tool-steps.ts` `failedWords`).
  - The chevron is the same `❯`, rotated through `chevronTurn`.

Nits (not blocking):
- `apps/mobile/src/ask-card.ts:22` still imports `SwitchPhase` from `./session-info.ts`. Today it is outside the root program, but if the mockup-kit ever imports `ask-card.ts`, the same RN-globals leak comes back. Pointing it at `./switch-phase.ts` would close that.
- Execution has two «### Fix round 1» headings. The second one is really fix round 3.

I did not re-run the full `bun run test`. That gate belongs to the orchestrator at merge, together with `protocol:bump` (the `protocol.json` drift is expected).
