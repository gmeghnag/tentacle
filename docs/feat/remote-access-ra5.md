# feat/remote-access-ra5 — `/remote-control` in the TUI, the `⇄ remote` badge, and an echo for every slash command

> **Status:** implementation (APPROVED)
> **Branch:** `feat/remote-access-ra5`
> **Size:** M · **Blast:** cross-module · **Suited:** Opus plan/review, DeepSeek exec + TUI frame tests
> **Changelog:** `changelog.d/remote-access-ra5.added.md`

## Context

*— claude-opus-5-5, 2026-11-30*

This is row RA5 of `docs/feat/remote-access.md:369`, with the owner's TUI decisions of 30/11 (TODO.md:81). Those decisions are binding. The mockup README section «Owner decisions» is the visual truth: `.tentacle/mockups/remote-control-tui/README.md:49-55`. Its frames still show `◇` and the old wording, and the README decisions win over them.

RA1 already landed the pure grammar: `parseRemoteControl` and `REMOTE_CONTROL_USAGE` (`packages/tui/src/hop-command.ts:239-276`). The cli side also exists:
- the plan rules for `target: "daemon"` and `remoteOff` (`packages/cli/src/hop-plan.ts:144-172`);
- the label (`packages/cli/src/hop-feed.ts:279`);
- the daemon target factory (RA3′);
- `ensureDaemon` (`packages/cli/src/main.ts:2481`, RA4).

The command itself is missing from the TUI. Nothing in the TUI calls `parseRemoteControl`: only tests and `index.ts` reference it. The badge for the daemon place is an inert `null` today: «the daemon's own (`⇄ remote`) is RA5's» (`packages/cli/src/hop-runtime.ts:263-274`).

Owner decisions (binding):
- **Outcome lines** are one line each, behind the grey ring of «Thought» (`○`), not `◇`:
  - on: `○ remote control on · live on your phone`;
  - on with no phone paired: `(no phone yet: /pair)`;
  - off: `○ remote control off · local again`;
  - queued: `○ remote control queued · runs when this turn ends (/remote-control cancel)`.
- **Badge** A, `⇄ remote`, in the status bar's left slot, where `docker:box` appears today.
- **Echo EVERY slash command** the user runs into the transcript as `› /cmd`, before its outcome. This is new TUI behaviour and covers all commands.
- **Never hint at a missing command.** The TUI has no `/pair`: see the repro.

**Repro** (2026-11-30, `.tentacle/tmp/remote-access-ra5/repro.ts`, run with `bun repro.ts`):
```ts
import { findCommand } from "../../worktrees/remote-access-ra5/packages/tui/src/commands/registry.ts";
import { HARNESS_GLYPHS } from "../../worktrees/remote-access-ra5/packages/tui/src/render-lines.ts";
for (const c of ["/remote-control", "/pair", "/move"]) {
  console.log(c, findCommand(c) ? "registered" : "UNKNOWN");
}
console.log("harness glyphs", JSON.stringify(HARNESS_GLYPHS));
```
```
/remote-control UNKNOWN
/pair UNKNOWN
/move registered
harness glyphs {"info":"◇","warn":"▲"}
```
So `/remote-control` prints `Unknown command` today (`commands/dispatch.ts:83`), and there is no ring glyph yet.

## Implementation

*— claude-opus-5-5, 2026-11-30* — **APPROVED** (orchestrator, owner-delegated details; no choice below weakens an AGENTS §7 trust rule)

### Orchestrator decisions

- **OD1 — `/pair` is split into `feat/remote-access-ra5b`. It is not part of this slice.**
  - A TUI `/pair` needs the pair flow's I/O seams. `pairCommand` (`packages/cli/src/pair.ts:267`) writes the QR and the prompt to the terminal and asks for a confirmation. Inside Ink this is forbidden (AGENTS §7 «never write raw to the terminal while Ink owns it»). So the seams would have to be cut inside `pair.ts`, which `feat/pair-offline` is editing in parallel.
  - Pairing is also the trust ceremony that grants a device access. It deserves its own reviewed slice.
- **Consequence for the no-phone line:** RA5 prints `○ remote control on · (no phone yet)`, with no command named. That honours «never hint at a missing command». RA5b changes ONE constant to `(no phone yet: /pair)` when `/pair` lands.
- The orchestrator adds the TODO item `feat/remote-access-ra5b`. This planner writes only this doc.
- **OD2 — The echo is a new `DisplayItem` kind, `{ kind: "command"; text }`.** It is not a `UserItem`. The reasons, all in today's code:
  - `lastUserText` (`commands.ts:582-590`) feeds `/retry`, so an echo there would be retried as a prompt.
  - `turnNotices` (`state.ts:289-293`) and `turnHasAnswerText` (`state.ts:355-362`) scope "this turn" by the last `user` item. An echo typed mid-turn would cut the turn in two.
  - The echo is painted like a prompt row: the same `userLines` (`render-lines.ts:151`), with the `› ` marker (`message-row.ts:23`).
  - `/save` (`transcriptToMarkdown`, `commands.ts:593-606`) is an if-chain on known kinds, so it skips the echo by construction.
- **OD3 — What gets an echo:** every built-in command, unknown commands and refused commands. The echo comes first and the refusal is its outcome. One echo per typed line:
  - the re-resolve pass (`again === true`, `dispatch.ts:75-81`) never echoes again;
  - a skill activation gets no echo, because it already shows as the prompt it runs (`ctx.run`, `dispatch.ts:48`).
- **OD4 — `/clear` keeps its echo.** An own clear's history replaces the transcript (`useSessionLink.ts:355-383` → `resetHistory`, `state.ts:860-867`), which would wipe the `› /clear` echo pushed before it. When `ownClear` (`useSessionLink.ts:356`) applies a `replace`, the echo is appended after the reset.
- **Other resyncs** (reconnect, attach) drop echoes, just as they drop command replies today: only `host` notices survive (`state.ts:865`).
- **OD5 — The ring is a notice mark, not a level.** `NoticeItem` gets `mark?: "ring"`. `HARNESS_GLYPHS` gets `ring: "○"`, painted `theme.harness` (grey). The harness grouping key (`harness-group.ts:36-60`) becomes `warn | ring | info`, so a ring line opens its own glyph.
- The ring needs no ASCII fallback: `○` is in the console fonts, like `◇`.
- `⇄` does need a fallback (README item 6). `GlyphSet` gets `remote: "⇄"`, with `"<>"` in `ASCII_GLYPHS` (`glyphs.ts:19-28`). The source-scan test in `test/glyphs.test.tsx` then covers it.
- **OD6 — Wording that the owner did not fix** (pure table, one place):
  - cancel: `○ remote control cancelled · nothing changed`. This is true for a queued on and a queued off alike.
  - The `hopStep` notices for this command say "remote control" in place of "move": `remote control isn't available here`, `a remote control change is already running/queued`, `nothing to cancel`.
  - A failed hop keeps today's `◇` line with the cli's refusal text (unchanged).
  - A moved outcome's `note` (`app-types.ts` `HopRun.done`) is appended as ` — <note>` and escaped. It is never dropped.
  - Menu description: `let your phones follow and drive this session (off · cancel)` (README item 2).
- **OD7 — The paired-phone fact is a laptop read.** It goes through an optional `HopFeed.pairedPhones?(): number | null`:
  - `null` means the registry is unreadable → the bare line `○ remote control on`;
  - an absent port counts as `0`. The line never claims "live on your phone" without knowing it.
  - The count is a pure `phonesForProject(devices, adoptions, key)` in `cli/src/devices-cmd.ts`, beside `entryProject` (`devices-cmd.ts:82-97`). An entry counts when it is bound to `projectKey(cwd)` or is a legacy `unbound` one, which binds to the first project it connects to. `unreadable` does not count.
  - It reads `readRegistry`/`readAdoptions` (`devices-cmd.ts:299,320`). `pair.ts` is not touched.
- **OD8 — The wake rule is unchanged.** A queued `/remote-control` that settles goes through `hopWakeStep` exactly like a queued `/move` (`hop-wake.ts:48-73`, OD6 of session-hop-ux). The ring line replaces only the `Moved to …` wording.

### Load-bearing assumption

**`/remote-control` can reuse `/move`'s machine unchanged and change only the parser and the words.** Proof:
- `requestHop` is the only typed entry. It is `hopStep({ parse: parseHopCommand(raw), … })` (`useHop.ts:320-350`), and its result goes to `startHop` (`useHop.ts:189-311`).
- `hopStep` is parser-agnostic: it takes a `HopParse` (`hop-command.ts:344-375`).
- `parseRemoteControl` returns the same `HopParse` (`hop-command.ts:243`), carrying `target: "daemon"` or `target: "local", remoteOff: true` (`:256-265`).
- The cli feed already takes both specs (`hop-plan.ts:144-172`, `hop-feed.ts:279`).
- The queued spec is kept whole (`hopQueuedRef.current = step.spec`, `useHop.ts:341`), so the outcome wording can be derived from the spec at settle time, with no new state.

### Preconditions

- **Rendering-only stays out of the log.** The laptop persists from `session/log` reads, never from TUI display state (AGENTS.md:193). Rendering-only events are never persisted (AGENTS.md:211). The echo and the ring lines live only in `DisplayState.items`, reached through `stateRef.current` (`App.tsx:1232-1238`). No controller call carries them.
- **The dispatch has one choke point.** Typed `/…` reaches `dispatchCommand` only, from `App.tsx:1986`. The commands come from the registry (`commands/registry.ts:56-80`). A new command is one file plus one line there (`registry.ts:2-7`).
- `/move` is not session-mutating (`commands.ts:182`). It is queued mid-turn rather than refused, and `/remote-control` behaves the same.
- **The badge comes from the target feed.** After a hop, `targetFeed.onTarget` updates `shownTarget` (`App.tsx:584-590`). The cli builds that view's badge in `badgeOf` (`hop-runtime.ts:220-223,263-274`). `statusLayout` fits it through `minBadgeCells`/`targetParts` (`status-line.ts:316-344`) and drops it when it does not fit.
- The `HopPlaceView` `daemon` variant exists (`app-types.ts:577`).

### Design

1. **Pure view-model `tui/src/remote-control-view.ts`**:
   - `remoteSide(spec: HopSpec): "on" | "off" | null`: `target === "daemon"` → on; `remoteOff === true` → off; else null.
   - `remoteLine(event, phones?)` → the exact strings of the owner decisions and OD6, without the glyph. The no-phone constant is `NO_PHONE_YET = "(no phone yet)"`, the one line RA5b edits.
   - `remoteStepText(step notice)` → the OD6 wording.
   - `HopCommandKind = "move" | "remote-control"`.
2. **Command:** `tui/src/commands/remote-control.ts`: `run: (ctx, raw) => ctx.requestHop(raw, "remote-control")`. It goes in `BUILT_INS` right after `move`.
3. **`useHop`:**
   - `requestHop(raw, kind = "move")` picks the parser (`parseRemoteControl` / `parseHopCommand`) and, for `remote-control`, the OD6 texts for the notice, cancel and queue branches. The queue branch pushes the ring "queued" line in place of `HOP_QUEUED_NOTICE`.
   - In `after("moved", …)`, `remoteSide(spec)` decides. A non-null side pushes the ring line for that side, using `hop.pairedPhones?.()` for on. A null side keeps `hopMovedNotice`, so `/move` is unchanged.
   - `CommandContext.requestHop` widens to `(raw: string, kind?: HopCommandKind) => void` (`commands/context.ts:107`).
4. **Ring notices:**
   - `pushNotice(text, level?: "warn" | "ring")`. `pushNoticeItem` maps `"ring"` to `appendNotice(state, text, { mark: "ring" })`, with the text taken literally.
   - `noticeLines` takes the head glyph from `mark ?? level`.
   - `harnessLevel` → `harnessKey` (`warn` / `ring` / `info`).
5. **Echo:**
   - `state.ts` gets `CommandItem { kind: "command"; text }` in `DisplayItem` and `appendCommandEcho(state, raw)`. The text is `oneLine(raw.trim())`; an empty line gets no echo.
   - `render-lines.ts` `itemLinesAt`: `case "command"` → `userLines(item.text, width)`.
   - `dispatchCommand` calls `ctx.echoCommand(raw)` right after the skill branch, only when `again === false`.
   - App implements `echoCommand` like `pushNotice`: set `stateRef`, scroll to the bottom, `flushNow`.
   - Any other exhaustive switch over `item.kind` that `tsc` flags handles `command` as a prompt-like, non-model row.
6. **`/clear` echo (OD4):** in `useSessionLink.ts`'s history branch, when `ownClear && action === "replace"`, apply `appendCommandEcho(…, "/clear")` after `resetHistory`.
7. **Badge:**
   - `target-view.ts`: `TargetBadge = WorkloadBadge | RemoteBadge`, where `RemoteBadge = { readonly remote: true }`. `WorkloadBadge` is today's shape, renamed, so its literal constructors are unchanged.
   - For a remote badge, `badgePrefix` = `${glyphs().remote} ` (grey) and the name is `remote` (accent). `minBadgeCells` is the whole width: the badge is never cut, only kept whole or dropped by `statusLayout`.
   - cli `badgeOf`: `place.kind === "daemon"` → `{ remote: true }`.
8. **Paired phones (OD7):**
   - `HopFeed.pairedPhones?: () => number | null` in `app-types.ts`.
   - cli `HopFeedDeps.pairedPhones` is passed through `createHopFeed`.
   - `main.ts` binds it to `readRegistry` + `readAdoptions` + `phonesForProject(…, projectKey(cwd))`, read at call time.

### Files

1. `packages/cli/src/devices-cmd.ts`: `phonesForProject` (pure, exported).
2. `packages/cli/src/hop-runtime.ts`: `badgeOf` for the daemon place.
3. `packages/cli/src/hop-feed.ts`, `packages/cli/src/main.ts`: the `pairedPhones` dependency and its wiring.
4. `packages/tui/src/glyphs.ts`: `remote` glyph and its ASCII fallback.
5. `packages/tui/src/target-view.ts`, `packages/tui/src/status-line.ts` (types only, if `tsc` asks).
6. `packages/tui/src/remote-control-view.ts` (new).
7. `packages/tui/src/state.ts`: `CommandItem`, `appendCommandEcho`, `NoticeItem.mark`, `pushNoticeItem` ring.
8. `packages/tui/src/render-lines.ts`, `packages/tui/src/harness-group.ts`.
9. `packages/tui/src/app-types.ts`: `HopFeed.pairedPhones`.
10. `packages/tui/src/commands/remote-control.ts` (new), `commands/registry.ts`, `commands/context.ts`, `commands/dispatch.ts`.
11. `packages/tui/src/useHop.ts`, `packages/tui/src/useSessionLink.ts`, `packages/tui/src/App.tsx`, `packages/tui/src/index.ts` (exports).
12. `changelog.d/remote-access-ra5.added.md`: one bullet: `/remote-control` in the TUI (on / off / cancel, queued during a turn), the `⇄ remote` badge, and every slash command echoed in the transcript.

No protocol, daemon or persistence change, so there is no `protocol.d/` note. Not touched: `pair.ts`, which belongs to `feat/pair-offline`.

### Failure modes

| case | how it converges |
|---|---|
| `/remote-control` with no hop feed (`run`/`attach`/`connect`) | `hopStep` → `not available` → the OD6 notice after the echo. Nothing starts |
| typed mid-turn | the ring "queued" line. `hopIfQueued` starts it at the first true idle (`useHop.ts:353-368`). A second `/remote-control` → `already queued` |
| `/remote-control cancel` with nothing queued or running | the OD6 `nothing to cancel` notice |
| queued then cancelled | the queue is cleared, `hop.cancel?.()`, and the ring "cancelled" line |
| daemon start / hop fails (RA4 / cli refusal) | `{ failed }` → today's `◇` line with the cli's words. Badge and session unchanged (`useHop.ts:284-287`) |
| `done` rejects (host bug) | `hopFailureText`, latch released (`useHop.ts:289-295`), unchanged |
| moved with a `note` | the ring line ` — <note>`, escaped, never dropped |
| device registry unreadable | `pairedPhones` → `null` → the bare `○ remote control on`, with no false claim either way |
| status bar too narrow for `⇄ remote` | dropped whole (`statusLayout`), never cut to `⇄ re…` |
| conhost without `WT_SESSION` | `<> remote` |
| echo while a reply streams | the echo is appended at the end. The model's next chunk opens a new assistant item, as after any mid-turn notice today (`AssistantItem.notice` doc, `state.ts:69-75`). Turn scope is unaffected (OD2) |
| own `/clear` | its echo is re-appended after the reset (OD4). A failed clear keeps the echo above its error notice |
| reconnect / attach resync | echoes and ring lines are dropped with every other TUI-only row, except `host` notices (`state.ts:865`). This is accepted: they were never session content |
| `/retry` after an echo | retries the last real prompt (`lastUserText` ignores `command`) |
| version skew | none: TUI ↔ cli in the same binary, and nothing on the wire changes |

### Tests

All tests are red on today's code, on the property's assertion (not on an import error); the executor shows each one red first. Mutations to confirm non-vacuity are noted per test.

1. **`packages/tui/test/remote-control-view.test.ts`** (pure): the exact strings for on (phones 1 / 0 / null), off, queued, cancelled, and a note appended escaped. `remoteSide` for daemon, remoteOff, plain local, and a workload spec.
2. **`packages/tui/test/command-echo.test.ts`** (pure):
   - `appendCommandEcho` produces a `command` item; an empty line produces none;
   - `lastUserText` skips it;
   - after a mid-turn echo, `turnHasAnswerText`/dedupe still see the turn's earlier text (indirectly, through the reducer: a truncated-reply notice is not duplicated);
   - `transcriptToMarkdown` omits it;
   - `itemLines` renders `› /help`.
3. **`target-view` / `status-line`:**
   - a remote badge lays out as `⇄ remote` whole;
   - `setGlyphHost({ platform: "win32", env: {} })` → `<> remote`;
   - a width under 8 cells drops it, and no partial form exists.
4. **`packages/tui/test/remote-control-app.test.tsx`** (ink-testing-library + a fake `HopFeed`, copying `test/session-hop.test.tsx` / `test/app.test.tsx`):
   - a. Idle `/remote-control`, feed settles moved to `{ place: { kind: "daemon" }, badge: { remote: true } }`, `pairedPhones: () => 1`. The frame has `› /remote-control` ABOVE `○ remote control on · live on your phone`, and the status bar shows `⇄ remote`. Mutation: drop the echo call → fails.
   - b. `pairedPhones: () => 0` → `(no phone yet)`, and the frame contains no `/pair` anywhere (the "no hint to a missing command" property).
   - c. Running turn → the queued ring line. Then `/remote-control cancel` → the cancelled line, and the fake feed's `start` count stays 0.
   - d. From daemon, `/remote-control off` → `○ remote control off · local again`, and the badge is gone. Mutation: `remoteSide` ignores `remoteOff` → fails.
   - e. Echo for every command: `/help`, unknown `/nope`, `/retry` refused mid-turn. Each shows `› <line>` before its outcome. A skill activation shows exactly one `›` row.
   - f. Own `/clear` → after the clear's history, the frame shows `› /clear` exactly once. Mutation: remove OD4 → fails.
   - g. Regression: `/move local` still prints `Moved to local — …`.
   - h. Never persisted: a recording fake `SessionController` sees no call whose payload contains `/help` after `/help` runs.
5. **cli**:
   - `badgeOf` / `hop-runtime` emits `{ remote: true }` for the daemon place (in the existing RA3′ test file). Mutation: `null` → fails.
   - `phonesForProject` table: bound here = 1, bound elsewhere = 0, legacy unbound = 1, unreadable = 0.
6. **Gate:** existing tests that pin the command list or `/help` output (`BUILT_INS` order) are updated to include `/remote-control`. Then `bun run check` passes against the clean lint baseline.

## Execution

*— pending*

### Fix round 1 (the post-exec gate)

The gate stopped at `tsc`, so nothing else was checked; five type errors and one red
`remote-control-app.test.tsx` case remained.

- `render-lines.ts` — `hangRows` still took `"info" | "warn"` while its one caller passes
  `harnessKey`, which RA5 widened to include `"ring"`: the parameter is now the same union
  (the value was already being passed; behaviour is unchanged, the ring glyph rides through
  `headGlyph`, which already knew it).
- `remote-control-view.ts` — `remoteSide` read `spec.remoteOff` off the whole `HopSpec`
  union; `remoteOff` exists only on the `local` arm, so the check now narrows to
  `spec.target === "local"` first.
- Badge typing (no behaviour change): `engineTarget` and `EngineRuntime.target` can only
  ever be a WORKLOAD badge, so they now say `WorkloadBadge` (exported from `@tentacle/tui`
  beside `TargetBadge`). Fixes the four pre-existing `engine-target.test.ts` /
  `engine-runtime.test.ts` accesses (`.engine`, `.container`, `.name`) without casting in
  the tests.
- `command-echo.test.ts` — the two `itemLines` calls passed `{ width: 80 }`; `RenderOptions`
  requires `expandAll`.
- `remote-control-app.test.tsx` case e — asserted `› /help` inside the frame. Measured: the
  frame is 23 rows and `/help`'s own list is taller, so the viewport scrolls the echo off
  the top (only the tail is on screen) — the assertion could never hold. The built-in case
  is now `/artifacts`, whose one-line outcome follows the echo (`› /artifacts` at row 4).
  Non-vacuity re-checked by mutation: with `ctx.echoCommand(raw)` disabled, 4 cases in that
  file go red (reverted).

### Fix round 1 — the review's findings

*— claude-code-2.1.332, 2026-11-30* (the agent version from env; no model id is exported to me)

All three HIGH findings fixed. Red evidence first, per finding:

1. **Mobile parity import.** `transcript-parity.test.ts` now imports the TUI's `harnessKey`
   (the rename) and, for the APP side, the app's OWN `harnessLevel`
   (`apps/mobile/src/notice-group.ts:42`) instead of the TUI's — so the level table is
   genuinely compared, not both sides through one function. `Look.level` widens to
   `"info" | "warn" | "ring"`; the phone never shows a ring, so a shared fixture that
   produced one fails instead of being mapped away.
   Red: `SyntaxError: Export named 'harnessLevel' not found in module
   packages/tui/src/harness-group.ts` → 10 pass, 0 fail; `bunx tsc -p apps/mobile` clean.
   Mutation: app `harnessLevel` → `return "info"` ⇒ 2 parity cases red (reverted; before
   this change that mutation could not fail the parity test — both sides called the TUI's
   function).
2. **Lint (8 errors).** `biome check --write` for organizeImports (`cli/src/main.ts`,
   `commands/context.ts`, `target-view.test.ts`) and format (`state.ts`,
   `devices-cmd.test.ts`, `remote-control-view.test.ts`, `glyphs.test.tsx`); hand-fix:
   `echoCommand` added to `handleCommand`'s deps (`App.tsx:2065`, after `cwd` — it is a
   `useCallback([flushNow])`, so the identity is already stable).
   Red: 8 errors in 8 files → 0 in the 12 changed TS/JSON files.
3. **The 11 failing tests, all consequences of the echo (OD3)** — the frames are updated
   to the new truth, not loosened:
   - `app.test.tsx` `/settings`: the `› /settings sync` echo sits between the pending line
     and the outcome, and is not a harness line, so it CLOSES the block: `  Session
     settings synced.` → `◇ Session settings synced.` (same for `  Already syncing…`).
   - `app.test.tsx` item 3 (×2): one `◇` → two — the outcome's, and the `/settings`
     block's below it; `SHOWN MEANWHILE` now opens that second glyph
     (`◇ SHOWN MEANWHILE`) instead of hanging under the outcome's.
   - `/mcp panel mid-turn`: `HEADTAIL` → the echo lands between the deltas, so the text
     continues in a new entry: `HEAD`, `› /mcp`, `TAIL` (asserted by index, not adjacency).
   - `app-frames.test.tsx` S0 ×3 (empty sessions / mcp / skills panels): `bun test -u`,
     and the diff is exactly the three previously blank rows → `› /sessions`,
     `› /mcp`, `› /skills`.
   - Generated artifacts: `bun run skills:gen` (the `/remote-control` line in
     `packages/config/builtin-skills/tentacle/SKILL.md`) and `bun run mockup-kit` (the
     `ring: "○"` glyph in `tools/mockup-kit/generated/kit-data.json`). Both were red
     before (`SKILL.md is stale`, `kit-data.json:86 committed ≠ source`).
   Mutation: `ctx.echoCommand(raw)` disabled ⇒ 4 red in `app.test.tsx` (the four updated
   assertions) + 3 red in `app-frames.test.tsx` (reverted).
   Note: the `/mcp` case would not go red under that mutation — its subject is the turn
   reaching its end, not the echo, so it asserts order, not the echo's presence.

Memory note for the next round: this file was 11 fails / 8 lint errors and NOBODY ran
`tsc`/`bun test` past `tsc` in the first fix round; run the narrow files of every frame
the echo touches before handing over.

## Review

*— pending (cross-module: standard Review; a fresh-context pass is recommended because the dispatch change touches every command)*

### Review round 1

*— claude-opus-5-5, 2026-11-30* (fresh context; same model as the planner, a different model from the executor)

**Verdict: REQUEST-CHANGES.** The gate is red on all three legs. The design holds.

1. **HIGH: typecheck fails.** `apps/mobile/test/transcript-parity.test.ts:18,278,293` still imports `harnessLevel`. `harness-group.ts:392` renamed it to `harnessKey`. Fix: keep a `harnessLevel` export, or update the parity test. Mobile never sees ring notices (they are TUI-only), so `"info"|"warn"` parity is still the right check.
2. **HIGH: lint fails with 8 errors (the baseline is 0).**
   - `App.tsx:1999`: `handleCommand` deps lack `echoCommand` (useExhaustiveDependencies).
   - organizeImports: `cli/src/main.ts`, `tui/src/commands/context.ts`, `tui/test/target-view.test.ts`.
   - format: `tui/src/state.ts`, `cli/test/devices-cmd.test.ts`, `tui/test/remote-control-view.test.ts`, `tui/test/glyphs.test.tsx`.
3. **HIGH: the full `bun run test` has 11 fails** (22866 pass, 14 skip). The echo changes frames that existing tests pin:
   - `app.test.tsx`: `/settings` ×2 and `item 3 … same entry` ×2. The `/settings` echo now sits between the pending line and `SHOWN MEANWHILE`, so the outcome opens a second `◇`. This is a visible consequence of OD3. The tests must be updated, and the doc must say so.
   - `/mcp panel mid-turn`.
   - `S0 frame set` ×3.
   - The generated artifacts are stale: `bun run skills:gen` (T8) and the `tools/mockup-kit/generated` drift.
   - Fix-round 1 never ran past `tsc`, so none of these were seen.

**Touched test files:** 223 pass, 1 fail (the parity file, for the same reason as finding 1).

**Mutation:** not run. My mutation command was blocked by a permission check, and the tree was verified clean afterwards. The executor's echo mutation (4 red) is unverified.

**Attacks tried:**
- Item-kind consumers (`lastUserText`, `turnNotices`, `useQuitClear`, `/save`): they all skip `command`. Holds.
- Single dispatch choke point and `again` double-echo: holds.
- Persistence: echo and ring lines live only in `DisplayState`. Holds.
- Mobile grouping parity: broken at compile time only (finding 1).

### Round 2

*— claude-opus-5-5, 2026-11-30* (fresh context; reviewing `git diff HEAD~1` = 96f8fb3a)

**Verdict: APPROVE-WITH-NITS.** All three round-1 HIGH findings are fixed. The gate is green.

**Gate:**
- `bun run typecheck`: clean.
- `bun run lint`: 0 errors.
- `bun run test`: 22886 pass, 0 fail, 14 skip. The skip count is unchanged from round 1.

**Mutation:** I disabled `ctx.echoCommand(raw)` in `dispatch.ts:55`. 11 tests went red:
- the 4 `/settings` tests and the 2 `same entry` tests in `app.test.tsx`;
- the 3 `S0` frames;
- RA5 cases a, c, e and g.

I reverted the mutation and the tree is clean. The `echoCommand` deps fix is pinned by biome's `useExhaustiveDependencies` rule, which was red in round 1.

**Regressions on the diff:**
- The parity test now feeds the TUI's `harnessKey` against mobile's `harnessLevel`. This still catches divergence, because the fixtures never produce a ring notice, and ring notices are TUI-only.
- The updated `/settings` frames and the `/mcp` frame follow from OD3. The plan's failure-mode table accepts that a streamed reply is split by a mid-turn echo.

**Nit:** the `/mcp` test's new assertion at `app.test.tsx:1938` is vacuous. If the echo is missing, `indexOf("› /mcp")` is −1, so the check passes anyway, and the mutation left this test green. The test should also assert that `› /mcp` is present.
