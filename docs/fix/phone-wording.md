# fix/phone-wording — Phone strings onto one voice

> **Status:** implementation (APPROVED — orchestrator decisions below, delegated by the owner)
> **Branch:** `fix/phone-wording`
> **Size:** S · **Blast:** contained · **Suited:** any (a weaker model may execute; standard in-context Review). Type: fix
> **Changelog:** `changelog.d/phone-wording.changed.md` — «- **The phone app speaks in one voice.** Offline is always «Offline · reconnecting…», a failure reads «Couldn't <verb> · <why>», facts are joined with «·», no full stops, no extra words.»

## Context

*— claude-sonnet-5-5, 2026-12-09*

Task 7 of `docs/eval/output-surfaces-audit.md` (§5 «Phone app», inconsistency 11).
Owner decision Q6 (2026-12-09): the §5 strings go onto the rules — `·` joins
facts, `Couldn't <verb> · <why>`, ONE `Offline · reconnecting…`, no full stop,
icons kept — plus the owner RULE «always drop superfluous information»: each
message keeps only what the reader needs to understand or act.

Evidence (today): the same state reads six ways (`Reconnecting to that
computer…`, `Offline — reconnecting…`, `Offline — reconnecting`, `Offline —
showing nothing until reconnected`, `Offline — the switches can't be changed
until reconnected`, `Offline — reconnect to see its artifacts`:
`session-view.ts:439`, `workflow-landing.ts:68`, `project-new-session.ts:16`,
`session-info.ts:1406`, `browser-view.ts:154`, `ArtifactGallery.tsx:105`); a
failure reads `Couldn't switch: …` / `Could not read the output: …` / `The start
failed (…)` / `The review did not answer (…)` / `Turn failed: …`; two lines end
in a full stop (`session-info.ts:608`, `browser-view.ts:150`).

Out of scope: `transcript.ts` (chat notices, shared with the TUI fold and pinned
by transcript-parity), `Warning ·` rows, header state words (`Loading…`,
`Closed`, `Reconnecting…`), `session-info.ts` empty titles (`Couldn't load …`,
already in form), all CLI/TUI strings.

**Repro:** `grep -nE "Offline —|Could not|The start failed|did not answer|can't .* — update it\.|Turn failed:" apps/mobile/src -r` on current `main` shows the mixed forms listed above (run by the executor before any edit, output pasted in Execution).

## Implementation

*— claude-sonnet-5-5, 2026-12-09*

### Load-bearing assumption

Every string changed is display-only: no code compares a phone string to
decide behaviour. Proof: the offline strings are exported constants used only
as banner/reason text (`LANDING_OFFLINE` `workflow-landing.ts:68`,
`OFFLINE_REASON` `project-new-session.ts:16`, `EDIT_OFFLINE`
`workflow-edit-controller.ts:71`); the other strings are built inline and are
asserted only in tests (grep of `apps/mobile/test`: `tool-toggles`,
`browser-view`, `session-view`, `push-render`, …). The executor re-greps `src/`
for each OLD literal after the edit (zero hits) and for string comparisons
(`=== "…"`/`.includes("Offline")`) before starting; any hit is a behavioural
dependency → STOP and amend this plan.

### Preconditions

- Transcript parity compares the TUI fold and `transcript.ts`
  (`apps/mobile/test/transcript-parity.test.ts:1-30`); this task does not touch
  `transcript.ts`, `notice-group.ts` or `@tentacle/core` headlines, so it stays
  green by construction — still run it.
- `push-render.ts` is ported to Swift (`targets/notification-service/PushCore/PushRender.swift:237`,
  `body: why.isEmpty ? "Turn failed" : "Turn failed: \(why)"`) and both are
  pinned by the golden `test/fixtures/push-render-v1.json:408,445`, read by
  `push-render.test.ts:108,114` and `native-tests/PushCoreTests`. TS, Swift and
  fixture MUST change together (the Swift side cannot run in this repo's gate).
- No AGENTS §7 invariant is touched (no protocol, persistence, pod/laptop
  trust, daemon or terminal path): pure phone display text. Blast contained.

### Design

New pure module `apps/mobile/src/phone-wording.ts` (React-free, AGENTS §7) — the
single source of the phrases; components and controllers only import:

- `OFFLINE = "Offline · reconnecting…"` — the ONE offline string.
- `couldnt(verb: string, why?: string): string` → `Couldn't <verb> · <why>`
  (no `why` → `Couldn't <verb>`); `cant(verb, why)` → `Can't <verb> · <why>`
  (fatal banners, needs-update).
- `joinFacts(...facts: string[]): string` → joins non-empty facts with ` · `,
  strips a trailing full stop from each.

Decisions (old → new; `<why>` is the existing detail text, unchanged):

| Where | Old | New |
|---|---|---|
| `session-view.ts:439` banner | `Reconnecting to that computer…` | `OFFLINE` |
| `workflow-landing.ts:68` | `Offline — reconnecting…` | `OFFLINE` |
| `project-new-session.ts:16` | `Offline — reconnecting` | `OFFLINE` |
| `session-info.ts:1406` | `Offline — showing nothing until reconnected` | `OFFLINE` |
| `browser-view.ts:154` | `Offline — the switches can't be changed until reconnected` | `OFFLINE` |
| `ArtifactGallery.tsx:105` | `Offline — reconnect to see its artifacts` | `OFFLINE` |
| `workflow-edit-controller.ts:71` | `Offline — your draft stays on this phone` | `Offline · your draft stays on this phone` (the extra fact is what the person acts on) |
| `session-view.ts:332` | `That computer lost this session — reconnecting…` | `Session lost · reconnecting…` |
| `session-view.ts:291` | `Can't connect — the computer is unreachable or refused this app` | `Can't connect · computer unreachable or refused this app` |
| `:290` | `That computer did not answer in time` | `Can't connect · no answer in time` |
| `:289` | `That computer has too many sessions open — close one there and try again` | `Can't open · too many sessions on that computer, close one` |
| `:288` | `This session is gone from that computer` | `Can't open · session gone from that computer` |
| `:286`/`:287` | `This session is archived` / `…was deleted` | `Session archived` / `Session deleted` |
| `:330`/`:334` | `This session was deleted/closed from another device` | `Deleted from another device` / `Closed from another device` |
| `:420` | `Not connected — tap Retry` | `Not connected · tap Retry` |
| `:432`, `ComposerPane.tsx:192`, `workflow-run-controller.ts:41` `SESSION_ENDED` | `This session has ended` | `Session ended` |
| `session-info.ts:625`, `browser-view.ts:146` | `Couldn't switch: <why>` | `couldnt("switch", why)` |
| `session-screen-controller.ts:1623` | `Could not read the output: <why>` | `couldnt("read the output", why)` |
| `workflow-start-controller.ts:416,515,668` | `Could not read the workflows (<why>)` / `The start failed (<why>)` / `Could not open the session (<why>)` | `couldnt("read the workflows"/"start"/"open the session", why)` |
| `workflow-edit-controller.ts:598,600,676,810,1098` | `Could not read the workflow (…)` / `The review did not answer (…)` / `Could not open the session (…)` / `Could not check the save (…)` | `couldnt("read the workflow"/"review"/"open the session"/"check the save", why)` |
| `dictation.ts:223,230` | `Couldn't download the <locale> speech model — tap the mic to retry` / `Dictation couldn't start — tap the mic to retry` | `Couldn't download the <locale> speech model · tap the mic to retry` / `Couldn't start dictation · tap the mic to retry` |
| `session-info.ts:608` | `The tentacle on <C> can't turn <x> off — update it.` | `Can't turn <x> off · update the tentacle on <C>` |
| `browser-view.ts:150` | `The tentacle on <C> can't switch the browser — update it.` | `Can't switch the browser · update the tentacle on <C>` |
| `pq-select.ts:189` | `Update the app — this build can’t sign in to tentacle (post-quantum)` | `Update the app · this build can't sign in` (drops the jargon) |
| `push-render.ts:205` + `PushRender.swift:237` | `Turn failed` / `Turn failed: <why>` | `Turn failed` / `Turn failed · <why>` |
| `session-screen-controller.ts:2569` | `Not connected to that session.` | `Not connected to that session` (no full stop) |

Icons (triangle, wifi-slash, archive, trash, check) are untouched: they are
chosen by `kind`, not by text.

### Orchestrator decisions

Delegated by the owner; none weakens an AGENTS §7 trust rule (pure display text).

1. **Collapse every offline variant to ONE string** (recommended) vs keep the
   «why» tails: picked collapse — the banner/inline position already says what
   is affected (owner RULE: drop superfluous). Exception `EDIT_OFFLINE`, whose
   tail is the reassurance the person acts on.
2. **Needs-update lines lead with the blocked action** (`Can't turn tools off ·
   update the tentacle on <C>`) vs an `Update …` lead: picked the action lead,
   same shape as every other `Can't/Couldn't … · <why/next>`.
3. **Push body uses `·`** (`Turn failed · <why>`) and the Swift port changes in
   lockstep, vs leaving push out: picked in, because §5 lists `push-render` and
   the iOS lock screen is where the old colon form is most visible.
4. **`Session ended` / `Session archived` / `Session deleted`** drop the
   «This session» subject — the screen already is that session.

### Files

In dependency order:

1. `apps/mobile/src/phone-wording.ts` (new) + `apps/mobile/test/phone-wording.test.ts` (new).
2. `apps/mobile/src/`: `session-view.ts`, `workflow-landing.ts`, `project-new-session.ts`, `session-info.ts`, `browser-view.ts`, `session-screen-controller.ts`, `workflow-start-controller.ts`, `workflow-edit-controller.ts`, `workflow-run-controller.ts` (`SESSION_ENDED` only), `dictation.ts`, `push-render.ts`, `pq-select.ts`, `screens/ArtifactGallery.tsx`, `screens/session/ComposerPane.tsx`.
3. `apps/mobile/targets/notification-service/PushCore/PushRender.swift` (one line) + `apps/mobile/test/fixtures/push-render-v1.json` (two bodies).
4. Existing test expectations updated to the new text: `tool-toggles`, `session-info`, `session-info-controller`, `tools-view`, `browser-view`, `session-view`, `session-screen-activity-actions`, `project-new-session`, `push-render` tests; `changelog.d/phone-wording.changed.md`.

### Failure modes

- **A string compared in code** — see the load-bearing assumption (grep before and after).
- **Swift/TS/fixture drift** — the fixture is the shared golden; `push-render.test.ts` fails if TS differs; the Swift test (`PushCoreTests`) can only run on a Mac with Xcode: the executor edits all three and states the Swift run as unverified (how to verify: `swift test` in `native-tests/PushCoreTests`).
- **Empty `<why>`** — `couldnt(verb)` with no/blank why yields `Couldn't <verb>` (no trailing ` · `): pinned by a test.
- **A `<why>` ending with a full stop or holding a newline** — `joinFacts`/`couldnt` strip one trailing stop; display sanitising stays the callers' (`oneLine`, `sanitizeDisplay`, unchanged).
- **Transcript parity** — untouched files; run the file.

### Tests

Red first (write, run, see them fail on the assertion, then edit the sources):

- `phone-wording.test.ts`: `OFFLINE` equals `Offline · reconnecting…`; `couldnt("switch","no")` → `Couldn't switch · no`; no `why`/blank → no ` · `; trailing full stop stripped; `joinFacts` skips empties.
- **One-offline pin**: `LANDING_OFFLINE`, `OFFLINE_REASON` and the banner text from `sessionView` (link down), `browser-view` (offline phase), `ArtifactGallery`'s offline text and `session-info`'s offline banner are all `=== OFFLINE` (fails today: five distinct strings).
- **Rule guard**: for every exported constant and the view outputs above, assert no `—`, no trailing `.`, no `Could not`. Non-vacuity by mutation: put `—` back in one constant, the guard must fail, revert.
- Updated existing expectations (listed in Files 4) are the red: they fail on the old strings first.
- `push-render.test.ts:108,114` + fixture: `Turn failed · model 500`; bare stays `Turn failed`.
- Run `apps/mobile/test/transcript-parity.test.ts` and the narrow files; then `bun run check` (typecheck includes `tsc -p apps/mobile`).

## Execution

*— claude-sonnet-5-5, 2026-12-09*

1. Load-bearing check: grep of `apps/mobile/src` for string comparisons against the old literals — zero hits (display-only). Repro grep on the base showed the mixed forms listed in Context (pasted output not kept; the list matched the plan's lines).
2. Slice 1: `src/phone-wording.ts` + `test/phone-wording.test.ts`. RED: 2 fail on the assertion (`Offline — reconnecting…` vs `Offline · reconnecting…`).
3. Slice 2: existing expectations updated first → 18 fail (RED), then the sources edited per the table (session-view, session-info, browser-view, session-screen-controller, workflow-start/edit/run controllers, workflow-landing, project-new-session, dictation, push-render, pq-select, ArtifactGallery, ComposerPane) → 0 fail.
4. Slice 3: `PushRender.swift:237` + fixture `push-render-v1.json` + `push-render.test.ts` in lockstep. Swift run UNVERIFIED (verify: `swift test` in `native-tests/PushCoreTests` on a Mac with Xcode).
5. Pins added: session-view link-down banner text and browser-view offline note equal the one string.
6. Mutation: `OFFLINE` set back to `Offline — …` → 4 fail (phone-wording ×2, session-view, browser-view); reverted.
7. Narrow run: 17 files, 477 pass / 0 fail (incl. `transcript-parity`); `biome check` clean on touched dirs; `tsc -p apps/mobile` clean. Changelog fragment `changelog.d/phone-wording.changed.md`.

Drift: (a) `ask-card.ts:114` (`Couldn't switch: …`, the same row family as `browser-ask-switch.test`) also moved to `couldnt("switch", …)` — not in the plan table. (b) NOT changed, outside the plan: `workflow-runs-controller.ts:25` `WORKFLOWS_OFFLINE = "Offline — showing the last list"`, `profile-picker.ts:54`, `model-picker.ts:216`, `push-registration.ts:229` (other `Could not …` / `—` strings) — candidates for a follow-up. (c) `bun install --frozen-lockfile` was needed in the worktree (no node_modules). No e2e gate run (text-only).

## Review

*— claude-sonnet-5-5, 2026-12-09*

(empty — plan only)

## Review

*— claude-opus-5-5, 2026-12-09*

**Verdict: PASS (no HIGH/MEDIUM).** Reviewed `git diff main...HEAD`.

- Gate subset: phone-wording, push-render, session-view, browser-view, transcript-parity → 83 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean (all tsc projects).
- Load-bearing assumption holds: grep of the old literals across the repo (excluding docs) finds no mobile hit, no e2e flow or native test referencing a changed string, so no e2e run was needed. The only remaining old-voice string is `tools/mockup-kit/index.html:131`, a mockup, not product code.
- TS / Swift / fixture move together: `push-render.ts:205`, `PushRender.swift:237`, fixture line 408 (`Turn failed · model 500`); the bare body at line 445 is unchanged by design.
- Low: the "one-offline pin" in the plan checks only constants; the session-view, browser-view, gallery and info offline outputs are pinned only by their own updated expectations. Acceptable.
- Privacy: no IPs, user names, hosts or key paths added.
- Mutation not run (display-only strings, updated expectations are the red).
