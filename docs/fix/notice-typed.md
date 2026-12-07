# fix/notice-typed — One typed notice call, with a level, for every system line

> **Status:** implementation (APPROVED by the orchestrator under the owner's delegation, 2026-12-02; no §7 trust rule is weakened — see Owner questions)
> **Branch:** `fix/notice-typed`
> **Size:** L (effort: ~170 TUI call sites + 13 host producers + the phone; executed in three slices, §Files) · **Blast:** cross-module · **Suited:** strong model executes; Review in a fresh context (`/code-review`), because L
> **Changelog:** `changelog.d/notice-typed.changed.md` — one bullet: system lines now carry a `○` (the model keeps `●`), warnings read `○ Warning · <what>` with the reason under `⎿`, failures are warnings, no system line is drawn as a model reply. Never edit `CHANGELOG.md`.

## Context

*— claude-sonnet-5-5, 2026-12-02*

Audit task 2 (`docs/eval/notices-audit.md` §8, defects 2 and 4; owner decisions D1–D15, esp. **D3–D6** for the look and **D2/D5** for «the word, in full»). Task 1 (`fix/mobile-turn-error`) is merged; tasks 3 (`job-end-parity`) and 4 (`notices-wording`) come after and lean on this one.

**Problem, with evidence** (audit repro, 2026-12-02, all still true on this branch):

1. **A system line is drawn as the model.** `pushNoticeItem` (`packages/tui/src/state.ts:593-608`) takes a bare string and decides «system or model?» by SYNTAX: a text wholly wrapped in `_…_` is a harness line (`harnessNoticeOf`, `state.ts:573-591`); any other text becomes `{kind:"assistant", notice:true}` (`state.ts:607`) — drawn with `●` like a model reply, and its `"warn"` level is dropped. ~15 Mac lines go this way (`App.tsx:1769` «Server context…», `capability-toggles` «MCP server … turned off», `links.ts`, `artifact-open.ts`, `attach-refusal.ts`, `voice-session.ts`, `model-switch.ts` …). A failed turn takes another path to the same look: `failTurn` (`state.ts:464-474`) appends `{kind:"assistant", text:"⚠ <message>"}`.
2. **Failures are grey.** The producer says nothing about level, so «Rename failed», «Link stopped», a failed job are info.
3. **The host feed has no level at all.** `NoticeFeed.onNotice(listener(text, hint?))` (`packages/tui/src/app-types.ts:542-544`), `NoticeHub.notify(text, hint?)` (`packages/cli/src/notice-hub.ts:15-37`) and the App listener (`App.tsx:933-940`, `appendNotice(…, {host:true, hint})`) carry no level — that is why 13 producers bake a typed `⚠` into the text (`local-runtime.ts:583,1449,1471-1472`, `session-saver.ts:60,172,263`, `laptop-blobs.ts:84,89`, `kept-index.ts:138`, `shared-auto-accept.ts:125`, `session-resume.ts:148`, `tui-sessions.ts:106`, `container-version.ts:146`, `pod-resident.ts:746`, `attach-run.ts:488`).
4. **The look is the old one.** Info `◇`, warning `▲`, ring `○` (`render-lines.ts:1436`); the phone prints `◇`/`▲` too (`apps/mobile/src/notice-group.ts:34`) and shows no «Warning» word — `fix/mobile-turn-error` had to BAKE «Warning · The model returned an error» into the text (`apps/mobile/src/transcript.ts:191`) to get it. The owner (colour-blind) decided: `○` on EVERY system line, `●` stays the model; the WORD «Warning» tells warning from info; the reason sits under `⎿`, always in full (D3–D6).

**Repro** (red-first; re-run on current `main` before any edit, from `.tentacle/tmp/notice-typed/`, import by relative path per AGENTS §6). Observed 2026-12-02 on this branch:

```
pushNoticeItem(st, "Server context is 32k (config says 200k)", "warn") → kind=assistant notice=true (level dropped)
failTurn(st, "boom", 0)                                               → {"kind":"assistant","text":"⚠ boom"}
pushNoticeItem(st, "No link opener in this session.")                 → kind=assistant notice=true
```

The executor pastes the full script + output here (Execution) — the `.tentacle/tmp` copy does not survive.

## Implementation

*— claude-sonnet-5-5, 2026-12-02*

### Load-bearing assumption

**A notice is decided by its CALLER, not guessed from its text, and the guess today is the only thing that routes a bare string to the model's look.** Proof: the only classifier is `harnessNoticeOf` (`state.ts:573`, syntactic, narrow by design: «a misclassified reply would repaint a whole panel», `state.ts:565-567`), called from exactly one place, `pushNoticeItem` (`state.ts:603`), whose only caller is the App's `pushNotice` (`App.tsx:1311-1317`; `rg pushNoticeItem` outside tests = those two). Every TUI hook gets `pushNotice` through the one prop type `(text: string, level?: "warn"|"ring") => void` (`useMouse.ts:62`, `useSessionLink.ts:175`, `useTurnDriver.ts:330`, `commands/context.ts:39`, `useAttachments.ts:91`, `usePanels.ts:85`, `useQuitClear.ts:138`, `useHop.ts:139`). Changing that ONE type makes the compiler list every producer: nothing can keep the string path by accident. (The executor's first act: confirm that `rg "pushNotice\b" packages/tui/src` finds no other declaration of the prop; if one exists, add it to the list.)

The second leg the change stands on: **the phone's notice row already has `level` and `detail`** (`apps/mobile/src/transcript-rows.ts:172-192`, drawn at `TranscriptRow.tsx:1202-1263`), and `@tentacle/core` is importable by both frontends (`apps/mobile/src/artifact-gallery.ts:22`; `compaction-view.ts` is the precedent for a shared pure view module). So ONE definition of the notice and of its headline can live in core.

### Preconditions

- **No wire change.** The host feed is in-process (`NoticeHub` → TUI listener; `relay.ts:380` is its plain-text sink). `session/update` and `@tentacle/protocol` are untouched: no `protocol.d/` note. Core agent events already carry a level (`truncated_reply`/`empty_turn` are warns, `state.ts:797-840`); they only change how the level is DRAWN. Re-check before editing: if `rg "type: \"notice\"" packages/protocol` finds a notice-bearing update, STOP and fix this plan (the audit's `turn_notice` is only a proposal, `docs/eval/context-exhaustion.md:143`, and `rg turn_notice` finds no code).
- **Pod is not trusted (§7).** A pod/daemon-supplied string (an error message, a tool name) can still appear as the `detail` of a notice. That is display only: level and glyph are chosen on the laptop by the producer, never read from a peer payload, and no notice creates an approval. Nothing here adds a pod→laptop capability.
- **Persistence unchanged (§7).** Notices are display items; resumed `note` messages keep their current `messagesToItems` mapping (default info). On-disk format untouched.
- **Parity pin.** `apps/mobile/test/transcript-parity.test.ts` and `notice-group.test.ts` run the same fixtures through both frontends; both sides change together (audit §5).
- **Out of scope (other tasks).** New wording, hides, merges, D1/D7–D9/D12–D15 (`feat/notices-wording`); one line for job/sub-agent end (`fix/job-end-parity`: `state.ts:281-288` keep today's text, only their LEVEL becomes warning on failure, since failure-as-grey is defect 4). The typed call must not reword anything beyond what a split into headline/detail forces.

### Design

**1 · One shared pure module, `packages/core/src/notice.ts`** (exported from `core/src/index.ts`; React-free, unit-tested):

```ts
export type NoticeLevel = "info" | "warning";
export interface Notice {
  readonly level: NoticeLevel;
  readonly text: string;      // the headline: what happened. Plain text; no glyph, no «Warning ·», no «⚠», no «Error:»
  readonly detail?: string;   // the reason: shown under ⎿, always in full
}
export const NOTICE_GLYPH = "○";       // tentacle speaking; the model is ●
export const NOTICE_CONNECTOR = "⎿";   // same as the tool group's (render-lines.ts:137)
export const info = (text: string, detail?: string): Notice => …;
export const warning = (text: string, detail?: string): Notice => …;
export function noticeHeadline(n: Notice): string; // info → text; warning → `Warning · ${text}`
```

The word «Warning · » lives ONLY in `noticeHeadline` (so it cannot be mistyped or baked, and TUI and phone cannot differ). `info`/`warning` normalise nothing and throw nothing; the baked-⚠ ban is a TEST (below), not runtime magic.

**2 · TUI: the model is `Notice`, the transport is typed.**
- `pushNotice(notice: Notice)` replaces `(text, level?)`. A command's multi-line ANSWER (`/help`, `/model`, `/mcp`, `/tokens`, `/context`: audit «answers to a question», `state.ts:565`) goes through a NEW explicit `pushReply(text: string)` that appends the `{kind:"assistant", notice:true}` item — the only path to that look. `pushNoticeItem` stops calling `harnessNoticeOf`; `harnessNoticeOf` and the `_…_` convention are **deleted** (the `_` wrappers on the ~170 sites go with the call conversion; `stripInlineMarkdown` stays for what still needs it, e.g. a hint).
- `NoticeItem` gains `detail?: string` (its own field, like `hint`; never parsed from `text`). `level?: "warn"` stays the item's internal absent-means-info field (the Notice's `"warning"` maps to it in ONE function, `noticeItemOf(n)`, in `state.ts`): fewer renames across the existing 100+ assertions. `mark?: "ring"` is **removed**: `/remote-control` lines become plain info (D6: the ring is now every line's glyph) — `useHop.ts:401,411` and `remote-control-view.ts` build `info(...)`.
- `failTurn(state, message, now)` appends a **warning notice** (`text` = the failure headline, `detail` = `message`), never an `assistant` item. Headline: «The model returned an error» (the phone's D10 wording, `transcript.ts:191` minus the baked prefix); `message` is passed unchanged (dropping «Error:» is `notices-wording`).
- **Host feed:** `NoticeFeed.onNotice(listener: (notice: Notice) => void)`, `NoticeHub.notify(notice: Notice)` (the `hint` argument goes: the two hint producers pass it as `detail`; check `rg "notify\(.*,.*\)" packages/cli/src` and `keptSessionNotice` at `main.ts:2499,2916`). The App listener appends `{host:true, …noticeItemOf(n)}`. `relay.ts:380`'s plain sink prints `noticeHeadline(n)` + ` — ${detail}` (plain text, no ○, as today).
- The 13 baked-⚠ producers become `warning(<headline>, <detail>)` with today's words minus the `⚠ ` (the reason clause, where the producer has it as a value — error text, path — is the `detail`; where it is one sentence it stays in `text`). The two «deleted from another device» texts (`local-runtime.ts:1471-1472`) are `warning`. «Rename failed», «Link stopped», «Save failed», «Compact failed», «Clipboard unavailable», background-job exit ≠ 0 (`state.ts:288`) and sub-agent failure are `warning`s (audit §2 defect 4 + inventory «Level» column); their success twins and refused/unsupported commands stay `info` (writing rule 4).
- **Look (pure, `render-lines.ts` + `harness-group.ts`):** every harness line opens with `○` (grey for info; amber only as an extra cue on a warning, never the signal); a warning's first row is `○ Warning · <text>`, then `  ⎿ <detail>` hung under the headline's text column, wrapping with continuation rows hung at the same indent, **never truncated at any width**. `HARNESS_GLYPHS`'s `◇`/`▲`/`ring` collapse to the one `NOTICE_GLYPH`; `showsGlyph`/`harnessKey`/`hangRows` (`harness-group.ts`, `render-lines.ts:1924`) lose their per-level reopening: with `○` on every line there is nothing to reopen (executor: keep `joinsPrevious` — consecutive notices stay one block, no blank row between, as today — and delete the dead glyph-decision code and its tests in the same slice; `layoutTranscript`/`transcriptLines` must still agree, per the parity test in `harness-group.test.ts`). The ASCII fallback (`glyphs.ts`, Windows conhost) needs `○` and `⎿`: check both against `glyphs.ts` and add table rows if the legacy console lacks them (the `win32` set exists for `⏵`/`❯`, `glyphs.ts:35-50`).

**3 · Phone, same contract:**
- `Row` notice keeps `text`/`level?:"warn"`/`detail?`; `TURN_FAILED_HEADLINE` becomes «The model returned an error» **without** the baked «Warning · » (`transcript.ts:191`; its 5 test assertions, `turn-error.test.ts:23`, `transcript.test.ts:302,714,927`, `session-feed.test.ts:537`, move to the new split).
- `local_notice` input carries a `Notice` (`transcript.ts:124,319-320`, `session-screen-controller.ts:869-874`): `{type:"local_notice", notice}`; every producer of it (`compact-slot.ts`, `compose-controller.ts`, `compose-queue.ts`, `row-guard.ts`, …; `rg '"local_notice"|level: "warn"' apps/mobile/src`) passes `info(…)`/`warning(…)`, so the phone's failures («Couldn't clear», «Compact failed», lost-stream, row guard) are warnings by construction.
- `NoticeRowView` (`TranscriptRow.tsx:1202-1263`) draws `○` on every row (the `NoticeLook.glyph` column and `NOTICE_GLYPHS` `◇/▲` go; `notice-group.ts` keeps `joinsPrevious`/`noticeLooks` for the no-blank-row grouping, mirroring the TUI), the headline through `noticeHeadline` (so «Warning · » is visible and the colour-blind owner reads the word; the VoiceOver label hack at `:1236` goes — the word is in the text now), `⎿ detail` always in full (already there). **Info longer than 2 lines truncates to 2 with a tap to open (D5):** a pure `noticeClamp(text, maxLines)` view-model in `notice-group.ts` decides (info only; warnings never), `numberOfLines`+`onPress` in the component, the open sheet reuses the row's existing detail-sheet seam if one exists (executor: `rg "expanded|Sheet" TranscriptRow.tsx`) — if none exists, show the full text inline on tap (toggle), do not build a new modal.

### Files (dependency order; three slices, each ends green on its own narrow tests)

**Slice A — core + TUI model + producers (protocol untouched):**
1. `packages/core/src/notice.ts` (new), `core/src/index.ts`, `core/test/notice.test.ts` (new).
2. `packages/tui/src/state.ts` (`NoticeItem.detail`, drop `mark`, `noticeItemOf`, `pushNoticeItem(state, notice)`, new `pushReply`, delete `harnessNoticeOf`, `failTurn`, `appendNotice` signature, `backgroundExitNotice` level, `WARN`), `app-types.ts` (`NoticeFeed`), `App.tsx` (`pushNotice`/`pushReply`, host listener, `:1769` window notice → `info`, `:922` auto-accept), the 8 hook prop types, `commands/context.ts`, and every `pushNotice(` producer module the compiler flags (view-model files such as `commands.ts`, `links.ts`, `artifact-open.ts`, `attach-refusal.ts`, `voice-session.ts`, `model-switch.ts`, `capability-toggles.ts`, `turn-feed.ts`, `link-status.ts`, `queued.ts`, `send-now.ts`, `clear-command.ts`, `permission-reply.ts`, `useDock.ts`, `usePanels.ts`, `useTurnDriver.ts`, `useHop.ts`, `commands/*.ts`). Their notice-returning functions return `Notice` instead of `string`.
3. `packages/cli/src/notice-hub.ts`, `relay.ts:380`, `main.ts:2499,2916`, and the 13 producers listed in Context §3 (+ every other `notify(` caller: `rg "\.notify\(" packages/cli/src`, 40 sites).
4. `packages/tui/src/harness-group.ts`, `render-lines.ts` (`noticeLines`, `headGlyph`, `HARNESS_GLYPHS`, `:1924` hang), `glyphs.ts` if the ASCII table needs `○`/`⎿`.

**Slice B — phone:** `apps/mobile/src/transcript.ts`, `transcript-rows.ts` (doc comments), `notice-group.ts`, `session-screen-controller.ts`, the `local_notice` producers, `screens/transcript/TranscriptRow.tsx`, mobile tests.

**Slice C — close:** `changelog.d/notice-typed.changed.md`; update `docs/feat/harness-notices.md`/`mobile-harness-notices.md` one-line pointers («look superseded by fix/notice-typed»); `TODO.md` mark; mockup-kit regeneration only if `bun run protocol:bump`-style tooling asks (orchestrator at merge).

### Failure modes

- **A producer left on the old string path** — impossible to compile (the prop type changed); the source-scan test below also forbids a string literal as `pushNotice`'s argument.
- **A multi-line command answer turned into a one-line notice** (repainting `/help`) — `pushReply` is the explicit, separate path; tests pin `/help`, `/model`, `/mcp`, `/tokens`, `/context` outputs still render as model-styled replies (`assistant`, `notice:true`), not `○`. If a call site's text is multi-line, the compiler cannot tell: the executor reviews each by hand against audit §5 («answers to a question») and the test list.
- **Resumed sessions** hold old `note` messages and `⚠`-prefixed text already persisted as assistant text (`failTurn` output is a display item, not persisted — executor confirms with `rg failTurn` that it never reaches `session/log`; if it does, STOP). Old notes keep rendering via `messagesToItems` as info, unchanged.
- **`reaskContinueAt` (TUI `state.ts`, phone `transcript.ts`) matches a notice by its ending «asking it to continue»** (audit §5): this task does NOT change that text, but the merge keys on `text` — keep `text` carrying that suffix exactly, with no `detail` split on those two lines; the test below pins it. A typed field for it is `notices-wording` (D13).
- **Width/wrap:** a 300-char detail at 40 columns must wrap, never clip; an empty `detail` (`""`) draws no `⎿` row (an empty `<Text>` collapses, AGENTS §6 Ink gotcha); a warning with no detail is just the headline row.
- **Race / ordering:** `host: true` notices raised before the history arrives keep surviving a history replace (`state.ts:95-100`, `detach-live.md A6`) — the flag moves with `noticeItemOf` unchanged; test pinned.
- **Version skew:** none — no wire change; the phone and the Mac render from the same core module, so a Mac and a phone on different builds differ only in look, never in meaning.
- **Colour-blind check:** every warning row contains the literal word «Warning» (asserted on the stripped frame, where SGR is gone: this is the proof that no meaning is carried by hue alone).
- **Windows conhost:** if `○`/`⎿` are missing from that font, the ASCII set substitutes (`o`/`|_`); the glyph scan test (`test/glyphs.test.tsx`) must stay green.

### Tests (red before green, §9; each pins one property; the red run is pasted in Execution)

`core/test/notice.test.ts` (new):
- `noticeHeadline(warning("Rename failed"))` = `"Warning · Rename failed"`, `info("x")` = `"x"` (red: module absent → write the failing import FIRST, then the assertion red on a stub returning text).
- constructors keep `detail` verbatim and omit it when undefined.

`packages/tui/test/state.test.ts` (extend) + new `notice-typed.test.ts`:
1. `pushNotice(state, warning("Server context is 32k", "config says 200k"))` → `{kind:"notice", level:"warn", detail}`, **never** `kind:"assistant"` (red today: `assistant`, level dropped — repro lines 1 and 3).
2. `failTurn(...)` → last item is `notice` with `level:"warn"` and `detail === message`; its rendered rows contain no `⚠` and no `●` (red today: `{kind:"assistant", text:"⚠ boom"}`).
3. `pushReply("a\nb")` → `assistant`, `notice:true` (the `/help` look survives).
4. Host feed: `NoticeHub.notify(warning(...))` before and after a subscriber → the listener receives the typed `Notice` (buffered delivery keeps level + detail); the App-level append sets `host:true`, `level`, `detail`.
5. **Source scan (like `test/glyphs.test.tsx`):** (a) no `pushNotice(` call in `packages/tui/src` has a string/template literal as its first argument; (b) no producer file in `packages/{cli,tui,core}/src` contains `⚠` inside a notice text — allowlist by exact line for the non-notice uses (`workspace-mount.ts:1073` prompt, `background-list.ts:215` row status, comments); (c) no `Warning ·` literal outside `core/src/notice.ts` (and tests); (d) no `_…_`-wrapped literal reaches `pushNotice`. Red today: ≥13 hits for (b).
6. Level table (the audit's defect 4), table-driven with the real producer functions: `renameFailedNotice`, `stoppedNotice`/link-stopped, save failure, compact failure, clipboard failure, failed background job, failed sub-agent → `warning`; their success/refused twins → `info`. Red: each is grey today.
7. Pin: the «asking it to continue» line keeps its suffix so `reaskContinueAt` still merges (no regression on truncated-reply tests: `truncated-reply-notice.test.tsx` stays green unchanged).

`packages/tui/test/harness-render.test.ts` / `harness-lines.test.ts` / `harness-group.test.ts` (extend, frames via `ink-testing-library` as in `app.test.tsx`):
8. Info → `○ <text>`; warning → `○ Warning · <text>` then `  ⎿ <detail>`; model reply stays `●`. No `◇`, no `▲`, no `mark:"ring"` line anywhere (`/remote-control` outcome is `○ remote control on · …`, grey info).
9. Detail wrap: 300-char detail at width 40 → all of it present across rows, continuation rows start at the `⎿` text indent; none ends in `…`.
10. `transcriptLines` vs `layoutTranscript` agree on a run `info, warning, info` (the existing row-count parity, now without per-level glyph reopening).
11. App-level: the window notice (`App.tsx:1769`) renders as `○ …`, not `●`; MCP-toggle-from-another-device likewise.

`apps/mobile/test` (extend; pure modules, no device):
12. `notice-row.test.ts`: a warning row's visible text starts with «Warning · » and its glyph is `○`; an info row `○`; `⎿ detail` present and unclamped; a 5-line info text is clamped to 2 lines (`noticeClamp`) while a 5-line warning is not; the old VoiceOver label hack is gone.
13. `transcript.test.ts`, `session-feed.test.ts`, `turn-error.test.ts`: the failed-turn row is `{text:"The model returned an error", level:"warn", detail}`; `noticeHeadline` of it = the old string (parity).
14. `transcript-parity.test.ts`: the same Notice fixtures through the TUI and the phone give the same headline + detail strings (one shared source: the core module).
15. `local_notice` producers: «Couldn't clear», «Compact failed», lost-stream, row guard are `warning`; «chat cleared»-class lines `info`.

**Non-vacuity by mutation (§9), recorded in Review:** (a) make `failTurn` push `assistant` again → tests 2 fails; (b) let `pushNotice` accept a string and route non-`_` text to `assistant` → scan 5(a) and test 1 fail; (c) drop the `Warning · ` prefix from `noticeHeadline` → 8 and 12 fail; (d) truncate detail in `noticeLines` → 9 fails.

**Gate:** narrow files per slice; then `bun run check` (typecheck incl. `tsc -p apps/mobile`, lint clean baseline, full parallel test).

#### Orchestrator decisions (delegated by the owner; recommended option taken)

1. **Where the notice type lives:** a shared `@tentacle/core` module (not a TUI type mirrored on the phone) — one definition, one headline function, so parity is by construction. *(Alternative: duplicate in tui and mobile with a parity test — rejected: two sources of truth is how the baked «Warning ·» got into the phone.)*
2. **Level vocabulary:** public typed API `"info" | "warning"` (what the task asks); the display items keep their internal `level?: "warn"` (absent = info), mapped in one function — avoids renaming ~100 existing assertions with no behaviour gain.
3. **`○` on every line, no per-level glyph reopening** (D6 «○ on EVERY system line»); consecutive notices stay one block with no blank row between. The executor checks this against `.tentacle/mockups/notices-audit/5-pallino` (info lines not indented); if the mockup shows a different grouping, the mockup wins and this item is corrected in the doc first.
4. **Multi-line command answers get their own explicit path** (`pushReply`), not a flag on `pushNotice`: the model look is reachable only on purpose.
5. **`/remote-control`'s `mark:"ring"` is deleted**, its lines become plain info (D6 supersedes D4).
6. **Wording is frozen** except the forced headline/detail split and dropping the typed `⚠ `; «Error:», long dashes, ids, stale command names are `feat/notices-wording`. Job/sub-agent success lines keep today's text (`job-end-parity`); only a FAILED end becomes a warning now.
7. **Phone info clamp (D5) is in this task** (2 lines, tap to open, info only), because it is part of the same row and the same `Notice`; if the existing row has no expand seam, a simple inline toggle, no new modal.
8. **Size L, three slices**, so each stays one legible commit range; strong model executes; Review is mandatory fresh-context and must red-team the `/help`-class answers and the host-feed buffering.

### Owner questions

None. No choice here weakens an AGENTS §7 rule: no wire, persistence, pod-trust or broker change (Preconditions).

## Execution

*— claude-sonnet-5-5, 2026-12-03*

### Load-bearing check (re-run first: it holds)

`harnessNoticeOf` had one caller, `pushNoticeItem`, whose only caller was the
App's `pushNotice`. Besides the 8 listed prop types, two other string-typed
declarations of the channel existed (`useDock`'s `pushNoticeRef`, `useVoice`'s
`notice`); both were added to the list. No notice update exists in the protocol,
and `failTurn` only builds display state (its one caller is `useTurnDriver`), so
nothing of it reaches `session/log`.

### Repro (base code)

`.tentacle/tmp/notice-typed/repro.ts` (gitignored):

```ts
const s = await import("../../../packages/tui/src/state.ts");
const st = s.initialState;
const show = (n, r) => console.log(n, "→", JSON.stringify(r.items.at(-1)));
show("pushNoticeItem(warn)", s.pushNoticeItem(st, "Server context is 32k (config says 200k)", "warn"));
show("failTurn", s.failTurn(st, "boom", 0));
show("pushNoticeItem(bare)", s.pushNoticeItem(st, "No link opener in this session."));
```

```
pushNoticeItem(warn) → {"kind":"assistant","text":"Server context is 32k (config says 200k)","notice":true}
failTurn → {"kind":"assistant","text":"⚠ boom"}
pushNoticeItem(bare) → {"kind":"assistant","text":"No link opener in this session.","notice":true}
```

Other red runs:

- `core/test/notice.test.ts` against a stub whose headline returned the text:
  `Expected "Warning · Rename failed" Received "Rename failed"` (2 pass, 2 fail),
  then 4 pass.
- The `⚠` scan over the base commit (`git show HEAD:<file>`): 17 literal lines
  with a baked `⚠` (16 in `packages/cli/src`, 1 in `tui/src/state.ts`).
- Phone: the updated tests before the source change, 7 files: 67 pass, 23 fail,
  3 errors (missing exports).
- The TUI tests of `notice-typed.test.ts` were not run on the base commit (their
  imports do not exist there); the repro above and the mutations below stand for it.

### As built

**Slice A.** `core/src/notice.ts` (`Notice`, `info`, `warning`, `noticeHeadline`,
`noticePlainText` for plain sinks). TUI: `pushNotice(notice)`, `pushReply(text)`,
`appendHostNotice`, `NoticeItem.detail`, `mark` removed, `harnessNoticeOf` and the
`_…_` convention removed, `failTurn` is a warning with the error as its reason;
every producer and view-model returns `Notice`; `noticeLines` draws `○`,
«Warning · », `⎿` wrapped. CLI: `NoticeHub.notify(notice)`, the producers typed,
plain sinks print `noticePlainText`.

**Slice B.** `local_notice` carries a `Notice`; `TURN_FAILED_HEADLINE` lost the
baked «Warning · »; `NoticeRowView` draws `○`, `noticeHeadline`, `⎿ detail`;
`noticeClamp` + the cell's existing `open`/`onToggle` seam give D5 (no new modal);
the `◇`/`▲` look and the VoiceOver label hack are gone.

**Slice C.** `changelog.d/notice-typed.changed.md`; pointers in
`docs/feat/harness-notices.md` and `docs/feat/mobile-harness-notices.md`.

### Drift from Implementation

1. A bug found while converting: a `Notice` interpolated into a template string
   compiles silently (`[resume] [object Object]` on stderr, `session-resume.ts`,
   `tui-sessions.ts`). Fixed, and a type-checker scan of `tui`/`cli` sources for a
   `Notice` in a template span, `+` or `String()` then found nothing else. The scan
   is a scratch script, **not** a committed test: a future one would not be caught
   by the compiler.
2. Mockup `5-pallino` predates D6 on indent and on info without `○`; D6 and the
   plan win: `○ text` at column 0, grouping unchanged.
3. `glyphs.ts` got no ASCII rows (`⎿` was already drawn unconditionally by tool
   groups; `○` is in WGL4). **Not verified on a Windows console.**
4. Deleted as unused: `tui/src/harness-text.ts` (and its test), the hop
   `noticeText` helper.
5. Levels: the window notice, auto-accept and «N background jobs ended while you
   were away» are info; a few lines that were grey and report a loss are warnings
   (audit writing rule 4).
6. Forced by the split: backticks dropped from a few notice texts; where a
   producer's reason became `detail`, `: ` or `(why)` now reads as the `⎿` row
   (plain sinks: ` — `). Stderr and the relay log say «Warning · » where they said `⚠`.
7. Only the reason hangs under `⎿`; a headline that wraps is not indented.
8. `truncated-reply-notice.test.tsx` did **not** stay unchanged (the plan said it
   would): the line now wraps at 100 columns and `⚠` is gone.
9. `noticeClamp(notice, maxLines)` takes the level too, and decides from an
   estimate (32 characters a line, below any phone's width): it may make a line
   that fits in two tappable, never cut one that has no tap.
10. Phone `compose-queue.ts` `returnedNotice` (a composer banner drawn as plain
    text) lost its literal `_…_`, which parity with the TUI now requires.
11. `scripts/mockup-kit/sources.ts` imported the removed glyph tables; it now
    reads core's two glyphs, and `tools/mockup-kit/generated` was regenerated.
12. `TODO.md` untouched (orchestrator's instruction).

### Mutations (each applied alone, then restored)

| mutation | result |
|---|---|
| a. `failTurn` pushes `assistant` again | 25 pass, 2 fail |
| b1. an info line goes back to the model look | 25 pass, 2 fail |
| b2. a string literal passed to `pushNotice` | 9 pass, 1 fail (scan) |
| c. `noticeHeadline` drops «Warning · » (TUI + core) | 20 pass, 7 fail |
| c'. the same, phone tests | 88 pass, 6 fail |
| d. `noticeLines` truncates the detail | 26 pass, 1 fail |
| e. a warning is clamped on the phone | 92 pass, 2 fail |
| f. `local_notice` loses the level | 93 pass, 1 fail |
| g. an `_wrapped_` literal given to `warning()` | 9 pass, 1 fail (scan) |

### Checks run here (not the gate)

- `bun test --parallel packages/cli packages/tui packages/core packages/client
  apps/mobile scripts`: 16713 pass, 13 skip, 0 fail.
- `tsc -p apps/mobile`: clean. A scoped `tsc` over `tui`/`cli`/`core` tests (and
  one over `scripts`): only errors that come from the scoped config itself
  (`a2a-map.ts`, `a2a-wiring`/`serve-mcp-e2e` tests, `marked-terminal` types).
- `biome check` on the changed files: clean.
- `bun install --frozen-lockfile` was needed once in this worktree (the phone's
  sources did not resolve `@tentacle/core`).
- **Not run:** the full `bun run check` (the orchestrator's gate) and the iOS
  simulator gate, so the phone row has not been seen on a device: the `○` column,
  the two-line clamp and its tap are proven only by the render tests.

## Review

**Verdict: APPROVE** (no HIGH or MEDIUM finding).

*— claude-sonnet-5-5, 2026-12-03* (fresh context). The review brief asked for a
`claude-opus-5-5` signature; the running model is Sonnet, so it is signed as such.
It is the model Execution is signed with: shared blind spots may survive.

**Gate.** `bun run typecheck` and `bun run lint` clean. `bun test --parallel
packages/core packages/tui packages/cli apps/mobile scripts`: 16713 pass, 13 skip,
0 fail. Full `bun run check` not run. Simulator, this branch only:
`GATE PASS — 1 passed, 0 failed, 0 known-bug, 0 quarantined (of 1; 85 s)`
(`54-turn-error`). It is a regression check, not a red-before-green for this change;
the `○` column, the info clamp and its tap have no e2e proof.

**Premises.** TRUE: a bare string took the model's look and lost `warn`, and
`failTurn` appended an assistant `⚠` item (removed lines of the diff, pasted base
repro; not re-run on `main`). TRUE: the phone cell passes `step` (the clamp's
toggle) to every row, notices included (`TranscriptCell.tsx`). TRUE: no protocol
file in the diff.

**Mutations** (each reverted, tree clean after): `/help` sent as a notice → 1 fail;
host listener loses `host` → 2 D15 tests fail (plus the unused-import pin);
`noticeHeadline` without «Warning · » → 13 fail; detail cut to 2 rows → 1 fail.

**Attacks tried.** Type-checker scan of core/tui/cli sources for a `Notice` in a
template, `+`, `String`, `JSON.stringify`, `write`/`console` or `===`: 0 hits.
Temporary probe on `noticeItemOf` over the tui+cli tests for newlines or leftover
markdown: one multi-line line (the ambiguous-session refusal), drawn hung, fine.
Former `"warn"` producers: the server-window line is now info, as the plan says.
Added lines searched for owner names, hosts, addresses, key paths: none.

**Nits (not blocking).** A failed turn's raw message keeps `\r` in the detail rows
(the old assistant path broke a lone CR into a new line); escape bytes pass through
both before and after. The `⚠` scan allowlists whole files, not exact lines as
planned. The `[object Object]` scan is still not a committed test.
