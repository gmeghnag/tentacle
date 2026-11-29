# feat/session-short-id — Name a session by a short id prefix

> **Status:** context · implementation (APPROVED, orchestrator decisions below)
> **Branch:** `feat/session-short-id`
> **Type:** feat · **Size:** M (the TODO row says S: attach, `logs`, `/sessions <id>` and the phone row make it a few files in 5 packages) · **Blast:** cross-module · **Suited:** DeepSeek exec, standard review
> **Changelog:** `changelog.d/session-short-id.added.md`

## Context

*— claude-sonnet-5-5, 2026-11-29*

Spec: TODO.md:17 and `docs/feat/remote-access.md:606-608`. The short id is the first 6 characters of the session uid (no new hash, no format or protocol change), lengthened only when two sessions in one listing share it. It is shown wherever sessions are listed, and any unique prefix of at least 4 characters is accepted wherever a session is named. An ambiguous prefix fails and lists the candidates (id · name · folder). The phone shows it only in the session info.

**Today no prefix works anywhere, and the hint the TUI prints is broken.**

- `--resume` takes the next word only when it is a full UUID (`packages/cli/src/flags.ts:60-61`, `:391-394`). Otherwise the prefix becomes a positional.
- `--resume=<prefix>` passes parsing. Locally it silently starts a NEW session (`packages/cli/src/session-resume.ts:82-89`). On `connect` the daemon refuses it (`packages/cli/src/connect-resume.ts:55-57`).
- The hint at `packages/tui/src/sessions-panel.ts:326` says `connect --resume <8 chars>`. It has a prefix that does not resolve, and no target, which `connect` requires (`packages/cli/src/connect-device.ts:64`).
- `/sessions` shows 8 characters (`sessions-panel.ts:133`). The `--resume` picker shows no id (`packages/tui/src/components/SessionPicker.tsx:26`).

**Repro** (2026-11-29, on `a24fadd9`; script in the Appendix), run from the worktree root:

```
$ bun test /Users/gmeghnag/tentacle/.tentacle/tmp/session-short-id/red.test.ts
tui: "unexpected argument \"ab12cd34\""
(fail) tentacle --resume <8-char prefix> parses as the resume value
connect: "unexpected argument \"ab12cd34\""
(fail) connect <url> --resume <8-char prefix> parses as the resume value
run: {"positional":["ab12cd34"],"flags":[["image","x"]],"bools":["resume"]}   <- the prefix became the PROMPT
attach: "unexpected argument \"ab12cd34\""
(fail) run --resume <prefix> / attach <name> --resume <prefix>
local: {"id":null,"fatal":false,"lines":["[resume] no session \"ab12cd34\"; starting fresh\n"]}
(fail) local resume of a prefix loads the saved session
connect --resume: {"full":"e2a27821-d7d7-4791-b4c7-3b5dd24cf18b","prefix":"e2a27821","attached":null,"error":"no session e2a27821 on this daemon (ended, deleted, or never created)"}
(fail) connect --resume <8-char prefix> attaches that daemon session
 0 pass · 5 fail
```

## Implementation

*— claude-sonnet-5-5, 2026-11-29* · **APPROVED** (details delegated by the owner; no choice weakens an AGENTS §7 trust rule)

#### Orchestrator decisions

| # | Decision (the recommended option, taken) |
|---|---|
| D1 | A full UUID keeps today's path exactly: no list, no matching, `connect` opens it directly. |
| D2 | A hex-looking prefix that matches nothing, or is shorter than 4, **fails** (local and `connect`). A typo must not start a new session. A full UUID or a non-hex word keeps today's behaviour (local: "starting fresh"; `connect`: the daemon answers). |
| D3 | Locally, this folder's sessions are matched first. Only with no match here are other projects searched, and a hit there is refused as today ("belongs to …"). Ambiguity is judged inside one tier. |
| D4 | `connect` and `attach` need a target: a non-UUID word taken by `--resume` is given back to the positionals when there is no other positional (`attach --resume cafe` keeps meaning "attach `cafe`"). |
| D5 | A command the user copies carries the **full** id (never ambiguous). The broken hint also names the target placeholder. |
| D6 | `tentacle logs <uid>` (local and `--connect`) names a session too, so it takes prefixes. A detached run NAME still wins, as today. |
| D7 | `/sessions <id>` switches straight to that session, under the same refusals as Enter in the panel. |
| D8 | Position stays: `/sessions` keeps `title  age · id · marks`; the picker shows `age · id · meta`. No new layout, so no mockup round. |
| D9 | Phone: one `ID` row (6 characters, full id as the accessibility label) in the Session section of the info sheet, from the `session/list` entry. Nothing in the drawer. |
| D10 | Single-session notices that print 8 characters outside `connect` (`tui-sessions.ts:94`, `session-saver.ts:49`, `main.ts:2254`) stay: they are not listings, and 8 characters resolve as a prefix. |

### Load-bearing assumption

**A prefix is expanded to the full id at the edge, so nothing that opens, loads, writes or sends ever sees a prefix.** Every command-line id comes through `parseArgs` into a few readers: local `resolveResume` (`main.ts:1523-1524` → `tui-sessions.ts:121`), `connect` (`main.ts:859-867` → `connect.ts:494-529`), `attach` (`main.ts:2117` → `attach-plan.ts:61`) and `logs` (`logs-cmd.ts:274-279`, `:857-867`). A prefix reaching a store or a daemon is read as another id: a silent new session (`session-resume.ts:82-89`), or an "unrelated session" verdict in `planAttach` (`attach-plan.ts:61`, exact `!==`).

### Preconditions

- Ids are minted as random UUIDs (`packages/client/src/remote-session.ts:2025`, `packages/cli/src/local-runtime.ts:1489`). A client may choose another id (`packages/daemon/src/session-host.ts:1237`, `daemon/src/mcp/tools.ts:533`), so an exact match must always win and non-hex ids must keep working.
- `session/list` is paged: at most 200 per page, with a cursor (`packages/protocol/src/session.ts:2421`, `:2462-2464`). Uniqueness needs every page. Entries carry `sessionId`, `title`, `cwd` (`:2431-2437`).
- The local store can name its ids without reading the files (`packages/daemon/src/session-log-store.ts:1355`, private today) and summarize one (`:1306`). Unreadable files appear only in `list().skipped` (`:1388`), but their ids are in `ids()`.
- `cli`, `tui` and `mobile` all depend on `@tentacle/core` (`packages/tui/package.json` dependencies, `apps/mobile/package.json`).
- A `/sessions …` line reaches the command with its arguments (`packages/tui/src/commands/dispatch.ts`, `found.run(ctx, raw)`; `commands.ts:106`). The switch decisions are pure (`sessions-panel.ts:269`), and `switchTo` is already an App port (`useSessionLink.ts:687`).
- No change to persistence, protocol or pods. Resolution reads only the laptop's store, or a `serve` daemon's own list (trusted, AGENTS §7). `attach` never asks the pod.

### Design

**One pure module, `packages/core/src/session-ref.ts`** (no imports, safe for the phone):

- `SHORT_SESSION_ID = 6`, `MIN_SESSION_REF = 4`.
- `isFullSessionId(word)`: the UUID regex now in `flags.ts:60`.
- `isHexRef(word)`: `^[0-9a-f][0-9a-f-]{0,35}$`, case-insensitive.
- `acceptsResumeWord(word)`: `isHexRef` and length ≥ 4.
- `matchSessionRef(ref, items: {id}[])` → `{kind:"one",item}` | `{kind:"many",items}` | `{kind:"short"}` | `{kind:"none"}`. Order: exact id; else `short` if `ref.length < 4`; else case-insensitive `startsWith`. Items are deduped by id.
- `shortSessionIds(ids)` → `Map<id, short>`: 6 characters, extended until no OTHER id of the listing starts with it; never ending in `-` (take one more); an id shorter than that is shown whole.
- `shortSessionId(id)`: the first 6, for a single session.
- `ambiguousSessionText(ref, rows: {id,name,folder}[])`: the first line `session "<ref>" is ambiguous; type more of the id:`, then `  <short> · <name> · <folder>` per candidate (shortened against the candidates), at most 10, then `… and N more`. Callers pass already-sanitized strings (`oneLine` / `untrustedText`).

**Local (`cli`).** `session-resume.ts`: for a non-full `uid` (after the `isValidSessionId` check), match over `store.ids()`.
- `one`: continue with the full id on today's path (an unreadable file still says "unreadable").
- `many`: summarize the matches (unreadable → name `(unreadable)`), fatal with `ambiguousSessionText`.
- `none`/`short` and `isHexRef`: `none` → ask `scope.matchElsewhere(ref)` (new, in `session-projects.ts`: ids of the other project dirs). One uid → the existing "belongs to <cwd>" refusal; several → ambiguous; zero → fatal `no session matches "<ref>"`. `short` → fatal `give at least 4 characters of the id`.
- `none`/`short` and not hex: today's path, unchanged.

The id/name/folder collection over a set of store dirs is one helper in `session-projects.ts`, used by resume, attach and logs.

**`attach`.** Before `planAttach` (`main.ts:2113-2118`), expand a non-full `--resume` over the ids of the run folder's laptop store (`owner.cwd ?? config.cwd`) plus the owner record's `sessionId`. `one` → replace the flag value in `attachFlags` with the full id. `many` → print the text, exit 1, nothing dialled. Otherwise leave it: the plain path's `resolveResume` refuses it (D2).

**`connect`.** `connect-resume.ts`: `needsList` is also true for an id that is not full. A pure-over-injected-fetch `listAllSessions(fetch)` follows `cursor` (bound: 50 pages; past it, an error asking for the full id); `resumeFirst` uses it when an id was given, and one page as today for the picker and `--continue`. `planConnectResume` with a non-full id: `one` → `open` that full id, `reopen: true`, with the `[resume]` line; `many` → error; `none`/`short` → error if hex, else open as given. A list failure → `listError` (its advice becomes "pass --resume <full id>"). `shortId` (`connect-resume.ts:44`) becomes `oneLine` + `shortSessionId` (6).

**`logs`.** Local `resolve` (`logs-cmd.ts:273`): a non-full uid is expanded over `dirs[0..1]`, then over the rest, before the existing loop; `[logs]` lines then show the full id. `--connect`: one helper after `initialize` in `readDaemon` (`:634`) and `watchChannel` (`:468`) expands over `session/list` pages on the same peer. A full id sends no list.

**Parser.** `flags.ts`: `RESUME.accepts = acceptsResumeWord`. `ArgSpec.optional[name]` gains `yields?: boolean`, set for `connect` and `attach`: after the loop, if a separate non-full word was taken and `positional.length === 0`, push it to `positional` and record the flag as a bool (D4). Update the `--resume` help line (`main.ts:309`) to say a prefix works.

**TUI.**
- `sessions-panel.ts`: drop the 8-character `shortSessionId`. `sessionsView` computes `shortSessionIds` over ALL rows of the view (not the window), keyed on `oneLine(id)`, and passes each to `sessionsRowText`, which also takes the width and shortens the TITLE (…) so `age · id · marks` survive a long title (keep at least 8 title columns).
- `switchRefusedNotice`: ``_… — /exit, then `tentacle connect <url|name> --resume <full id>` (the target you started with)._`` (D5).
- `/sessions <ref>`: pure `sessionsByRef(view, ref)` in `sessions-panel.ts`. `commands/sessions.ts` with an argument calls `sessions.all()` (new required member of `SessionDirectory`, `app-types.ts:525`; `connect.ts:408` implements it with `listAllSessions`), then reads current/busy/switching LIVE from the refs and applies `sessionsChoose`. `switch` → `ctx.switchTo` (new `CommandContext` field, wired at the App's context object, `App.tsx:~1997`); `stay` → notice "already in that session"; `refused`, ambiguous, none, short and a list error → notices. No argument: the panel, as today. Description mentions `/sessions <id>`.
- Picker: `pickerView` (`session-picker.ts:101`) adds `shortId` per row, computed over all choices; `SessionPicker.tsx:26` renders `age · id · meta`.

**Phone.** `apps/mobile/src/session-info.ts` `sessionSection`: after `Project` (`:719-727`), a row `{ title: "ID", value: sanitizeDisplay(shortSessionId(entry.sessionId)), accessibilityLabel: sanitizeDisplay(entry.sessionId) }`.

**`connect`'s exit lines** (`connect.ts:437`, `:441`) show 6 through `shortId`; the command in the first one already has the full id.

### Files

1. `packages/core/src/session-ref.ts` (new), `packages/core/src/index.ts`
2. `packages/daemon/src/session-log-store.ts` (`ids()` public; nothing else)
3. `packages/cli/src/flags.ts`, `session-projects.ts`, `session-resume.ts`, `tui-sessions.ts` (pass `matchElsewhere`), `connect-resume.ts`, `connect.ts`, `logs-cmd.ts`, `main.ts` (attach expansion, help)
4. `packages/tui/src/sessions-panel.ts`, `commands/sessions.ts`, `commands/context.ts`, `app-types.ts`, `App.tsx` (wire only), `session-picker.ts`, `components/SessionPicker.tsx`
5. `apps/mobile/src/session-info.ts`
6. `changelog.d/session-short-id.added.md`: **Short session ids.** Sessions are listed with a 6-character id, and `--resume`, `connect --resume`, `attach --resume`, `logs` and `/sessions <id>` accept any unique prefix of 4 or more characters.

No protocol change, no `protocol.d/` note.

### Failure modes

| Case | Converges to |
|---|---|
| Ambiguous prefix | Fail with candidates; nothing opened, created or dialled further. `connect` exits 1; the TUI keeps its session. |
| No match / shorter than 4 (hex) | Fail with the reason; no new session (D2). |
| Non-hex or client-chosen id | Exact match or today's behaviour. |
| Candidate file unreadable | Counted as a candidate; alone → today's "unreadable" refusal. |
| Same uid in two dirs (`sessions/` and `daemon/`, two projects) | One candidate (dedupe by id). |
| Prefix of 8+ characters spanning a `-`; upper case | Plain string prefix, case-insensitive. |
| Two listed ids share 6+ characters | Both lengthen. |
| Listed 6 characters unique on page 1, shared with an older page | Typing it reports ambiguity (all pages matched). |
| `session/list` fails or is missing | `listError`; a full id still works. |
| A session changes while paging (the cursor can skip it) | It may be missed once; re-running sees it. Accepted: a full id is unaffected, and delete/open still act on one exact id. |
| More than 50 pages | Error asking for the full id; never a partial match. |
| `/sessions <ref>`: a turn or switch starts while listing | Live re-read → the same refusal as Enter. Two quick commands: the second sees the switch latch. |
| Hostile title/cwd/id | Sanitized before `ambiguousSessionText` and rows. |
| Version skew | None: client-side only. |
| `connect`/`attach --resume <hex word>` with no other positional | The word stays the target (D4). |

### Tests

Red first: write each against the current code, see the property assertion fail, then implement. The Appendix script is the evidence for the first group.

- `packages/core/test/session-ref.test.ts` (new): exact beats prefix; 3 vs 4 characters; many/none; case; dedupe; `shortSessionIds` default 6, collision lengthens only the colliding pair, no trailing `-`, short ids whole; candidate text and cap. (New module: assert behaviour; mutate the min length and the collision loop to prove non-vacuity.)
- `packages/cli/test/args.test.ts`: prefix accepted for tui/run/attach/connect; D4 give-back; full UUID and `--resume=` unchanged; non-hex word still positional.
- `session-resume.test.ts`: prefix loads (real `LogSessionStore` + `saveFixture`); ambiguous fatal with both candidates and nothing loaded; hex none fatal; `nope` unchanged; other-project hit refused; local tier beats other tier; unreadable.
- `connect-resume.test.ts` + a real-daemon test (pattern `connect-resume-main.test.ts`, `connectTui` with a fake `startTui`): prefix attaches the full id, archived reopens; ambiguous; a match on page 2 (fake fetch); list failure; full id sends no list. Update the 8-character expectations (`connect-resume.test.ts:136,140`, `connect.test.ts:530`, any `[resume] aaaaaaaa` / `left session`).
- Attach: through `main` with the existing detached-run fakes: a prefix of the run's session joins it; a prefix shared with another saved session exits 1 with nothing dialled.
- `logs-cmd.test.ts`: local prefix, ambiguous, run name wins; `--connect` prefix over the fake channel.
- **TUI on real `App` frames** (`packages/tui/test/connect-sessions.test.tsx`, UUID entries): the `/sessions` column shows 6 and not 8; a colliding pair is longer, a third row stays 6; with a long title at the test width the id is still on screen; `/sessions <prefix>` detaches then opens the full id; ambiguous/none notices with no detach; refused mid-turn; `all()` used (a match only in `all()` switches). `session-picker-ui.test.tsx`: the frame shows the id. `sessions-panel.test.ts:40`: update; hint text carries the full id and `--resume`.
- `apps/mobile/test/session-info.test.ts`: the `ID` row; absent with no entry.
- Before done: `bun run check`.

## Execution

*— deepseek (partial, stopped by the watchdog) + claude-opus-5-5 (resumed, finished), 2026-11-29*

**Load-bearing check.** Holds: every reader expands at its edge before anything opens/loads/sends — `resolveResume` (`session-resume.ts` `expandIfRef`, before `isValidSessionId`/`load`), `connect` (`connect-resume.ts` `planRef` → `open` of the full id), `attach` (`main.ts`, before `planAttach`), `logs` local (`logs-cmd.ts` `resolve`) and `--connect` (`expandUidOnPeer`, after `initialize`, before `openWatch`). Mutating each edge away turns its tests red (below).

**As-built, in plan order.**
1. `core/session-ref.ts` (+ index export) as designed; `daemon/session-log-store.ts`: `ids()` public.
2. `cli`: `flags.ts` (`acceptsResumeWord`, `yields` on `connect`/`attach`, D4 give-back); `session-projects.ts` (`sessionRows`, `findRefInOtherProjects`, `expandRefInStores`/`Store`/`Project`); `session-resume.ts` (tiers D3, D2 fatals); `tui-sessions.ts` (`matchElsewhere`); `connect-resume.ts` (`listAllSessions`, 50-page bound, `planRef`, `shortId` = 6); `connect.ts` (all pages for a ref; `sessions.all()`); `logs-cmd.ts` (local two tiers, `--connect` over the peer's list); `main.ts` (attach expansion, help line).
3. `tui`: `sessions-panel.ts` (shorts over ALL rows, title gives way at `width`, `sessionsArg`/`sessionsByRef`, D5 hint with the full id + `<url|name>`); `commands/sessions.ts` (`/sessions <ref>` → `all()` → live `sessionsChoose` → `switchTo`); `commands/context.ts` + `App.tsx` (wire `switchTo`); `app-types.ts` (`SessionDirectory.all`); `session-picker.ts` + `SessionPicker.tsx` (`age · id · meta`).
4. `apps/mobile/src/session-info.ts`: `ID` row after `Project`.
5. `changelog.d/session-short-id.added.md`.

**Drift (and why).**
- `SessionsEntry` gained optional `cwd` (filled by `sessionsViewFrom`), so the TUI's ambiguity text can name the folder as the spec requires; the plan did not list it.
- `/sessions <own id>` → notice `_Already in that session._` (plan: "stay → notice"; text chosen here).
- A prefix whose only other-project hit is an UNREADABLE file says `belongs to another project and is unreadable` (no folder to name) instead of `belongs to <empty>`.
- `expandRefInStores` (attach): an id named only by the run's owner record (no laptop copy) is still a candidate, shown as `(not saved here)`, so an ambiguity never lists one of two.
- Past 50 pages the error reaches the user through `listError`: `could not list the daemon's sessions: this daemon lists more than 50 pages of sessions; pass --resume <full id>`.
- Cleanups of the partial edit: a duplicated docblock in `session-resume.ts`, a comment glued onto a code line in `logs-cmd.ts`.

**Repro, now** (`.tentacle/tmp/session-short-id/red.test.ts`, Appendix; 0 pass · 5 fail on `a24fadd9` per Context):
```
tui: [["resume","ab12cd34"]]
connect: [["resume","ab12cd34"]]
run: {"positional":[],"flags":[["image","x"],["resume","ab12cd34"]],"bools":[]}
attach: [["resume","ab12cd34"]]
local: {"id":"ab12cd34-0000-4000-8000-000000000001","fatal":false,"lines":["[resume] ab12cd34-0000-4000-8000-000000000001 — hi\n"]}
connect --resume: {…,"prefix":"825b145b","attached":"825b145b-295d-46ea-9c15-769cfcc1f462","error":"",…}
 5 pass · 0 fail
```

**Mutations (each applied, tests run, reverted by hand):**
| Mutation | Red |
|---|---|
| `matchSessionRef` min length 4 → 3 + `shortSessionIds` ignores collisions | core: 4 fail (short, collision, no-trailing-dash, candidate text) |
| `resolveResume` never expands | session-ref-resume: 8 fail |
| `listAllSessions` stops after page 1 | connect-resume (cursor/bound) + logs-watch (page-2 match) fail |
| attach expansion result dropped | main: "prefix of the run's own session joins it" fails |
| D4 give-back removed | args: D4 test fails |
| logs local expansion result dropped | logs-cmd: 2 fail |
| `/sessions <ref>` matches `list()` (page 1) instead of `all()` | connect-sessions: "lists ALL pages…" fails |
| `/sessions <ref>` ignores busy | connect-sessions: "refusal, no detach" fails |
| panel / picker shorts over the window only | sessions-panel + session-picker: 1 fail each |

**Tests run** (narrow, foreground): core/session-ref, cli session-ref-resume, session-resume, tui-sessions, args, connect-resume, connect-resume-main, connect, logs-cmd, logs-watch, main; tui connect-sessions, session-picker(-ui), sessions-panel, app-keys-precedence, app-session-link-structure → **607 pass**; the 3 fails are `scripts/` tests importing `apps/mobile/src/*` (`Cannot find module '@tentacle/core'`): `apps/mobile/node_modules` is absent in this worktree — files untouched here.

**Unverified:** `apps/mobile/test/session-info.test.ts` (new `ID` row test, two row-index updates) was not run (no mobile install here) — verify in the gate. Root typecheck was not run (owner budget; `tsc -p packages/<x>` is noisy with pre-existing resolution errors) — the gate runs it. Biome on every changed file: clean.

### Fix round 1

*— claude-sonnet-5-5, 2026-11-29*

**Finding 1 (MEDIUM, `findRefInOtherProjects` summarized every session of every other project).** FIXED — `packages/cli/src/session-projects.ts:77-108`: the other dirs' `ids()` are collected into `owner: Map<id, store>` first, `matchSessionRef` runs over those ids, and `sessionRows` is called only for the hits (one store each, as `expandRefInStores` already does). `matchRows` (only caller) deleted.

Regression test `packages/cli/test/session-ref-resume.test.ts:174` ("only the matching ids are read…"): six non-matching sessions plus one hit in another project, `spyOn(LogSessionStore.prototype, "summarize")`, asserting the summarized ids are exactly `[HIT]`. **RED before the fix** on that assertion (`+ 9` extra ids summarized, incl. the other project's sessions), green after.

**Mutations (applied, run, reverted — `git status` clean):**
| Mutation | Red |
|---|---|
| summarize every id of `owner`, then filter to hits (same output, old cost) | session-ref-resume: 1 fail, on the spy assertion (`:191`) |
| `many` → `match.items.slice(0, 1)` | session-ref-resume: "several in other projects: ambiguous" fails (`:170`) |

**Tests** (narrow, foreground): session-ref-resume, session-resume, tui-sessions, connect-resume → **57 pass, 0 fail**. `bunx biome check` on both changed files: clean. Gate run by the orchestrator (not run here, per the owner's budget).

## Review

*— claude-opus-5-5, 2026-11-29* (fresh context; different model family from the executor, deepseek)

**Verdict: REQUEST-CHANGES** (one MEDIUM, cheap fix).

**Findings**
1. **MEDIUM — `packages/cli/src/session-projects.ts:77-91` (`findRefInOtherProjects`) summarizes EVERY session of EVERY other project before matching.** `sessionRows` → `LogSessionStore.summarize` reads each whole log (`session-log-store.ts:1306`). The plan said `matchElsewhere` works over the other dirs' *ids*. What goes wrong: a hex typo `tentacle --resume abcd` that matches nothing in this folder reads every log on the laptop (all projects, any size) just to fail with "no session matches". The time grows with the user's whole history. Fix: match over `ids()` first, then call `sessionRows` only for the hits (the same shape `expandRefInStores` already uses).

**Gate.** `bun run typecheck` clean; `bun run lint` clean (2879 files); the 16 touched test files: 452 pass, 0 fail. I did not run the full parallel `bun run check`.

**Mutation (all reverted, `git status` clean afterwards).** Three changes:
- min-ref check `< 4` → `< 1`: 2 tests fail.
- `listAllSessions` stops after page 1: 2 tests fail.
- attach expansion disabled (`main.ts:2120`): 2 `main` tests fail.

Each new test fails on the property it is meant to pin.

**Attacks tried**
- A prefix reaching a store or a daemon. Resume, connect, logs (local and `--connect`) and attach all expand before load/open/planAttach. Holds.
- D4 give-back (`flags.ts:438`) and full-UUID passthrough. Hold.
- `/sessions <ref>` refusals. Busy, switching and current are re-read live after `all()`, then `sessionsChoose` applies Enter's rules. Holds.
- Hostile title/cwd. Sanitized through `untrustedText` and `oneLine` before the ambiguity text. Holds.
- Paging loop guard: an empty page with a cursor stops the loop. Holds.
- §7 trust: resolution reads only the laptop store or the `serve` daemon's own list, and `attach` never asks the pod. Holds.

**Low (not blocking)**
- `connect` with a non-hex, non-full id now needs `session/list`. If the list call fails, it errors instead of letting the daemon answer (a D2 nuance; pre-public, so acceptable).
- Attach expands against a stale record's `sessionId` without checking that its `created` matches (`main.ts:2120`). In a reused-name corner case, the plain path could then say "starting fresh".

**Executor.** Followed the plan closely. Tests are real and non-vacuous. The one drift from the plan is finding 1.

### Round 2

*— claude-opus-5-5, 2026-11-29*

**Verdict: PASS.**

- **Finding 1 is fixed.** The fix is in `0d7bdc81`; the newest commit, `a1a4861a`, only updates expectations that the gate caught (the help text in `app-frames` and `SKILL.md`, and `cwd` in `sessionsViewFrom`). `findRefInOtherProjects` (`session-projects.ts:78-107`) now matches over `ids()` and calls `summarize` only for the hits. Duplicate ids still resolve to the first dir, unreadable hits are still shown as candidates, and too-short or no-match refs still give `[]`, as before.
- **Mutation.** I restored the pre-fix `session-projects.ts` (from `6d6468df`). The new test "only the matching ids are read" fails: it sees `summarize` called for every session instead of `[HIT]`. I then put the file back, and `git status` is clean.
- **Gate.** `bun run typecheck` is clean and `bun run lint` is clean (2879 files). The touched and nearby tests (`session-ref-resume`, `connect-sessions-view`, `app-frames`, `main`, `logs-cmd`, `packages/config`) give 713 pass, 0 fail. I did not run the full `bun run check`.
- **Low items from round 1.** Both are still open (`connect` with a non-hex id needs `session/list`; `attach` can expand against an outdated record). They do not block merge.

### Gate round 2 — three stale expectations, no production change

*— deepseek-v4, 2026-11-29*

The orchestrator gate after round 1 failed on three assertions that still pinned the
shape/description from BEFORE this branch; all three are the intended new behaviour:
- `packages/cli/test/connect-sessions-view.test.ts` "absent `pinned` stays absent":
  the exact-shape row now carries `cwd` (as-built drift 169). Expectation updated to
  `cwd: "/work"`; the mutation guards (`"pinned" in view`) unchanged.
- `packages/tui/test/app-frames.test.tsx` "palette open": `/sessions` now renders its
  `<id>` form (`commands/sessions.ts:31`). Inline snapshot updated; the other 13 frames pass.
- `packages/cli/test/builtin-skills.test.ts` (T8): `packages/config/builtin-skills/tentacle/SKILL.md`
  was not regenerated after the description changed — `bun run skills:gen` rewrote exactly
  that one line.

## Appendix — history

### Red probe (`.tentacle/tmp/session-short-id/red.test.ts`, gitignored)

```ts
// RED probe for feat/session-short-id: does a session-uid prefix work today?
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const W = "/Users/gmeghnag/tentacle/.tentacle/worktrees/session-short-id/packages";
const { ARGS, parseArgs } = await import(`${W}/cli/src/flags.ts`);
const { resolveResume } = await import(`${W}/cli/src/session-resume.ts`);
const { connectTui } = await import(`${W}/cli/src/connect.ts`);
const { loadConfig } = await import(`${W}/cli/src/config.ts`);
const { startDaemon } = await import(`${W}/cli/src/serve.ts`);
const { webSocketChannelFactory } = await import(`${W}/client/src/index.ts`);
const { LogSessionStore } = await import(`${W}/daemon/src/index.ts`);
const { saveFixture } = await import(`${W}/cli/test/session-fixture.ts`);

const UID = "ab12cd34-0000-4000-8000-000000000001";
let dir: string;
let daemon: { url: string; stop(): Promise<void> };

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "short-id-"));
  const configDir = join(dir, "config");
  process.env.TENTACLE_CONFIG_DIR = configDir;
  await mkdir(configDir, { recursive: true });
  daemon = await startDaemon(await loadConfig({ cwd: dir }), { host: "127.0.0.1", port: 0 });
});
afterAll(async () => {
  await daemon.stop();
  await rm(dir, { recursive: true, force: true });
});

const show = (label: string, value: unknown) => console.log(label, JSON.stringify(value));

test("tentacle --resume <8-char prefix> parses as the resume value", () => {
  const p = parseArgs(["--resume", "ab12cd34"], ARGS.tui);
  show("tui:", p.ok ? [...p.flags] : p.error);
  expect(p.ok && p.flags.get("resume")).toBe("ab12cd34");
});

test("connect <url> --resume <8-char prefix> parses as the resume value", () => {
  const p = parseArgs(["ws://h:1", "--resume", "ab12cd34"], ARGS.connect);
  show("connect:", p.ok ? [...p.flags] : p.error);
  expect(p.ok && p.flags.get("resume")).toBe("ab12cd34");
});

test("run --resume <prefix> / attach <name> --resume <prefix>", () => {
  const r = parseArgs(["--image", "x", "--resume", "ab12cd34"], ARGS.run);
  show("run:", r.ok ? { positional: r.positional, flags: [...r.flags], bools: [...r.bools] } : r.error);
  const a = parseArgs(["n", "--resume", "ab12cd34"], ARGS.attach);
  show("attach:", a.ok ? [...a.flags] : a.error);
  expect(a.ok && a.flags.get("resume")).toBe("ab12cd34");
});

test("local resume of a prefix loads the saved session", async () => {
  const store = new LogSessionStore(join(dir, "local"));
  await saveFixture(store, {
    id: UID,
    cwd: dir,
    model: "m",
    createdAt: 1,
    updatedAt: 1000,
    title: "fix login bug",
    messages: [{ role: "user", content: "hi" }],
  });
  await store.drain();
  const got = await resolveResume(store, UID.slice(0, 8));
  show("local:", { id: got.record?.id ?? null, fatal: got.fatal, lines: got.lines });
  expect(got.record?.id).toBe(UID);
});

test("connect --resume <8-char prefix> attaches that daemon session", async () => {
  let id: string | null = null;
  const deps = (opened: (session: unknown) => void) => ({
    dial: webSocketChannelFactory,
    startTui: async (session: unknown, options: { createSession?: () => unknown }) => {
      opened(session ?? options.createSession?.());
    },
  });
  // Seed: the first run creates a session and sends nothing but opens it.
  await connectTui(
    { url: daemon.url, configDir: join(dir, "config") },
    () => {},
    deps((s) => {
      id = (s as { sessionId: string | null }).sessionId;
    }),
  );
  const ws = new WebSocket(daemon.url);
  const replies: Array<{ id?: number; result?: { sessionId?: string } }> = [];
  ws.onmessage = (e) => replies.push(JSON.parse(String(e.data)));
  await new Promise((r) => {
    ws.onopen = r;
  });
  const { PROTOCOL_VERSION } = await import(`${W}/protocol/src/index.ts`);
  const request = async (n: number, method: string, params: unknown) => {
    ws.send(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }));
    for (let i = 0; i < 300 && !replies.some((m) => m.id === n); i++) await Bun.sleep(5);
    return replies.find((m) => m.id === n);
  };
  await request(1, "initialize", {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: { streaming: true },
  });
  const full = (await request(2, "session/open", { create: true }))?.result?.sessionId as string;
  ws.close();
  expect(full).toBeString();
  const prefix = full.slice(0, 8);
  const lines: string[] = [];
  let error = "";
  let attached: string | null = null;
  await connectTui(
    {
      url: daemon.url,
      configDir: join(dir, "config"),
      resume: { id: prefix, resume: false, latest: false },
    },
    (l: string) => lines.push(l),
    deps((s) => {
      attached = (s as { sessionId: string | null }).sessionId;
    }),
  ).catch((e: Error) => {
    error = e.message;
  });
  show("connect --resume:", { seeded: id, full, prefix, attached, error, lines });
  expect(attached as string | null).toBe(full);
});
```
