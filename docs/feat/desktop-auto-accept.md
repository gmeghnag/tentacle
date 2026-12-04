# feat/desktop-auto-accept — Auto-accept covers the session's own desktop actions

> **Status:** implementation (APPROVED)
> **Branch:** `feat/desktop-auto-accept`
> **Size:** M · **Blast:** load-bearing · **Suited:** Opus plan + mandatory fresh-context Review (touches the desktop ask path and the "a pod/remote is not trusted" rule); Sonnet may execute.
> **Changelog:** `changelog.d/desktop-auto-accept.changed.md`

## Context

*— claude-opus-5-5, 2026-12-01*

First real desktop test, owner 2026-12-01: «mi sembrava che mi chiedesse da TUI
il permesso per ogni cosa anche in auto accept, deve essere autonomo». Today a
desktop action is NEVER answered by the session's auto-accept:
`autoApproves` excludes `desktop_action` (`packages/core/src/permission.ts:504`),
the kind is documented «never auto-accepted» (`permission.ts:44-47`, `:84-86`),
and the daemon's own auto-answer reuses the same rule
(`packages/daemon/src/hosted-session.ts:2003-2020`). So with auto-accept ON,
every first action on a window, every list of windows, every launch and every
non-allowlisted chord still prompts a human.

**Owner decisions (2026-12-01):**
1. **Autonomy.** With the session's auto-accept ON, desktop actions requested by
   THIS session's own agent turn run without asking — as if the person had lent
   the window for the turn: an implicit lease per window, same indicator, same
   timer/extend. Unchanged: never for asks raised from a pod or by an external
   caller (A2A/MCP: owner-only stays); never a lasting approval for
   pod-supplied input; the menu-bar/tray indicator always shows control;
   ⌃⌥⎋ / Ctrl+Alt+End and any key/click/scroll of the person stop it at once,
   and a stop is not re-granted in the same turn (the next action asks);
   auto-accept OFF = today's asks exactly. The TUI/phone auto-accept wording
   must say it now includes desktop control.
2. **Prompt line** («sì … a meno di richiesta esplicita dell'utente»), only when
   the desktop group is on, beside the osascript line of
   desktop-windows-usability (`DESKTOP_GUI_ONLY`, `packages/tools/src/desktop.ts:146-147`):
   «To create or change documents or data in bulk (spreadsheets, Word files,
   many rows), generate the file with code and open it; use the desktop only for
   what needs the app's interface — unless the user explicitly asks you to work
   through the app.»

This supersedes desktop-control D0 «never auto-accepted» for the session's own
turns only.

**Repro** (2026-12-01, this branch = `main` @ 4d72a4cc; script in
`.tentacle/tmp/desktop-auto-accept/repro.ts`):

```ts
import { autoApproves, decideDesktopAction, desktopAskRequest } from "@tentacle/core";

const ctx = { sessionId: "s1", turnId: "t1", now: 1_000, neverCapture: [] };
const window = { app: "TextEdit", id: "w1", title: "Untitled" };
const actions = [
  { op: "type", window },
  { op: "keys", window, hard: true },
  { op: "list_windows" },
] as const;
for (const action of actions) {
  const d = decideDesktopAction(null, action as never, ctx);
  const req = d.verdict === "ask" ? desktopAskRequest(d, action as never, "hello") : null;
  console.log(
    `${action.op}${"hard" in action ? " (hard)" : ""} -> ${d.verdict}`,
    req ? `autoApproves(own turn, auto-accept ON) = ${autoApproves(req, true)}` : "",
  );
}
```

```
type -> ask autoApproves(own turn, auto-accept ON) = false
keys (hard) -> ask autoApproves(own turn, auto-accept ON) = false
list_windows -> ask autoApproves(own turn, auto-accept ON) = false
```

Every desktop action of an own turn with auto-accept ON reaches a person: the
decision has no notion of auto-accept, and no surface's auto-accept may answer it.

## Implementation

*— claude-opus-5-5, 2026-12-01*

**APPROVED** (orchestrator, delegated by the owner). No choice below weakens an
AGENTS §7 trust rule: pods and external callers are excluded structurally, not
by a daemon-side check alone, and nothing creates a lasting approval.

### Load-bearing assumption

**The desktop toolset only exists in the person's own hosts (the local worker
and `serve`), and its asks are raised by the tool itself, daemon-side, before
any helper call** — so the "lend the window" decision can be made in the tool,
from facts only the hosting daemon holds, and every ask that remains still goes
through the one broker unchanged.
- Desktop tools are built only from `options.desktop` (`packages/cli/src/wiring.ts:1549-1558`);
  only `worker.ts:474-484` and `serve.ts:687`/`:903` pass it; "a pod daemon and a
  one-shot neither" (`wiring.ts:1560-1562`).
- Every scoped op runs list → `decideDesktopAction` → `gate` → ask
  (`packages/tools/src/desktop.ts:720-765`); the ask precedes the helper call
  (`desktop.ts:593-643`).
- Both hosts share the session's live `autoAccept` with the daemon
  (`sharedAutoAccept: true`: `packages/cli/src/worker.ts:210`, `serve.ts:962`),
  held as `HostedSession.autoAccept` (`hosted-session.ts:1049`, set by
  `setAutoAccept` `:4272-4290`).

### Preconditions

- **P1 — the pure decision is the one place.** `decideDesktopAction`'s rule order
  is the safety property (`packages/core/src/desktop-lease.ts:184-252`), and its
  hard rules (display capture, launch/close/clipboard/list, browser, terminal,
  password, hard chord, another window) are the only ask paths.
- **P2 — leases already carry indicator, timer, extend and person-stop.** `open`
  arms a `lease` token on the helper (`packages/tools/src/desktop-leases.ts:202-226`),
  schedules expiry, and a helper `stopped` event ends it with `stop` /
  `user-input` / `focus-lost` (`desktop-leases.ts:80-89`, `:294-303`); a lease
  dies with its turn (`leaseStatus` `desktop-lease.ts:163-181`, `turnFinished`
  `desktop-leases.ts:277`). Extending stays person-only (`extendLease`
  `desktop-lease.ts:331-358`).
- **P3 — hard ops arm a one-shot token** (`armFor`, `desktop.ts:791-813`), which
  also shows on the indicator (`armOnce`, `desktop-leases.ts:233-251`, `kind: "once"`).
- **P4 — logout/restart/force-quit chords are already REFUSED, never asked**
  (`packages/core/src/desktop-keys.ts:321-329` darwin; `:343-361` win32), so
  "logout-class always asks" is already stronger than asked: nothing to add.
- **P5 — external callers run on their own in-process `Connection`**
  (`packages/daemon/src/external/session-driver.ts:48-55`), built with
  in-process `ConnectionOptions` no wire frame can set (`connection.ts:150-195`);
  turns start via `Connection.prompt` → `hosted.prompt` (`connection.ts:1402-1418`,
  `:1443`) and `enqueue` (`connection.ts:895-897`).
- **P6 — the session's turn id is the tool's `ctx.turnId`** (`ToolContext.turnId`,
  `packages/core/src/tool.ts:212`; agent fills it `packages/agent/src/agent.ts:1536-1538`).
  The executor's red tests (T4) prove it end to end.
- **P7 — the lease `ended` reason is an open string on the wire**
  (`packages/protocol/src/desktop.ts:41-42`): a new reason needs no protocol change.

### Design

**D1 — pure rule (core).** `DesktopContext` gains `auto?: true` ("this action
may be lent without asking"). Under `auto`, `decideDesktopAction` keeps rules
1, 5, 5b, 6 and display capture exactly, and changes the rest:

| case (today) | auto OFF (today) | auto ON |
|---|---|---|
| 1 never-capture | refuse | refuse |
| 2 whole display | ask hard | **ask hard** (discloses every window, not a lent one) |
| 3 `list_windows` | ask hard | run, one-shot |
| 3 `launch`, `close`, `clipboard_write` | ask hard | run, one-shot |
| 3 `clipboard_read` | ask hard | **ask hard** (discloses what the person copied, e.g. a password) |
| 5 browser window | ask hard | **ask hard** (browser tools + their own auto mode) |
| 5b terminal / IDE | ask hard | **ask hard** (could answer tentacle's own prompt / run commands outside the gate) |
| 6 password field | ask hard | **ask hard** |
| 6b hard chord (paste, copy, ⌘Q/⌘W, other ⌘ / ⌃⌥) | ask hard | run, one-shot |
| 7 live lease, its window | run | run |
| 8 another window in a live lease | ask hard | grant (replaces the lease, ended `moved`) |
| 9 no lease | ask, grants | grant (implicit lease) |

New verdicts: `{ verdict: "grant" }` (open an implicit lease, no ask) and
`{ verdict: "run", once: true }` (arm a one-shot, no ask). Logout/restart chords
stay refused (P4). `grantLease` accepts the `grant` verdict; the lease gets
`implicit: true` (display + the revocation rules below).

**D2 — who may set `auto` (daemon).** `HostedSession.desktopAuto(turnId)`:
`this.autoAccept` (LIVE, never cached) **and** `turnId` is in `ownerTurns`, a
per-process set of turn ids POSITIVELY started by a non-external connection:
`Connection.prompt` / `promptWithDocuments` / `enqueue` record it unless the
connection was built with the new in-process `ConnectionOptions.external: true`,
which ONLY `external/session-driver.ts` sets. Fail closed: a turn not in the set
— an external caller's, a scheduled wake, a turn resumed after a restart, a
sub-agent call with no turn — asks exactly as today. The set is cleared at turn
end. Never persisted, never on the wire.

**D3 — reaching the tool.** `AgentContext` (`packages/daemon/src/session-host.ts:136`)
gains a lazy `desktopAuto?: (turnId: string) => boolean`, set at both build
sites (`session-host.ts:1972-1986` and `:2140-2152`, like `apps`) to
`bound.hosted?.desktopAuto(turnId) ?? false`. `worker.ts` / `serve.ts` thread it
to `buildAgent` → `wiring.ts:1552` → `toolset.tools({ …, auto })`
(`DesktopImageLimits.auto?: (turnId) => boolean`). A pod daemon's build passes no
desktop toolset, so the seam is inert there by construction.

**D4 — the toolset.** `decisionCtx` sets `auto` iff `limits.auto?.(turnId)` is
true, the turn id is non-empty, a lease store exists, and the store does NOT
hold a revocation for `(sessionId, turnId)`. `grant` → `leases.open(…, implicit)`
with the default 10 min, no ask; `run once` → `armOnce`, no ask. Before deciding,
a live implicit lease whose `auto` is now false is ended (`auto-off`) — so
switching auto-accept off makes the very next action ask, as today.

**D5 — a person's stop is not re-granted in that turn (store).** `DesktopLeases`
keeps `revoked: Map<sessionId, turnId>`: set when the session's lease ends with
`stop`, `user-input` or `focus-lost` (its `lease.turnId`), and when a `stopped`
event names a one-shot token (`armOnce` takes the `turnId` and remembers the
token's owner until disarmed). Cleared by `turnFinished`. `expiry` and
`window-closed` are not person stops: under `auto` the next action re-grants.

**D6 — surfaces unchanged where it matters.** `autoApproves` keeps excluding
`desktop_action` (comment updated: the session's auto-accept LENDS, daemon-side,
and every remaining desktop ask is a human's), so no client, the phone, the relay
or `autoAnswers` can wave through any ask that is still raised. `EXTERNAL_ANSWER`
stays `owner-only`. No protocol change.

**D7 — wording.** TUI status bar right hint `⏵⏵ auto-accept on` →
`⏵⏵ auto-accept on (+desktop)` when the client controls this computer's desktop
(`hostDesktop`, `packages/client/src/remote-client.ts:1179-1180`) and the
session has desktop tools; decided in a pure helper, the component renders it.
Phone captions (`apps/mobile/src/screens/PermissionSheet.tsx:145`,
`SessionInfoSheet.tsx:488-499`): «Auto-accept · this session, on every device ·
includes desktop control». Tool descriptions (`desktop.ts:1106`, `:1370`, the
keys descriptions `:132`, `:140`) add one clause: «with the session's auto-accept
on, these run without asking except a terminal, a browser, a password field,
the whole screen and reading the clipboard.»

**D8 — prompt line.** A new constant `DESKTOP_BULK_FILES` (the owner's sentence
verbatim) rides beside `DESKTOP_GUI_ONLY` on the same two acting tools'
descriptions, so it is in front of the model exactly when the desktop group is on.

#### Orchestrator decisions

- **OD1 — hard chords:** paste/copy/⌘Q/⌘W/other ⌘ and ⌃⌥ chords run under
  auto-accept on a one-shot token; logout/restart/force-quit stay refused (P4) —
  the owner's recommendation, already stricter for that class.
- **OD2 — still asked under auto-accept:** whole-screen capture, clipboard read,
  terminal/IDE windows, browser windows, password fields. Each discloses beyond
  a lent window or reaches tentacle's own gate; they do not block ordinary
  autonomy (the model works on windows).
- **OD3 — `list_windows`, `launch`, `close`, clipboard write run** under
  auto-accept: without them the agent cannot address a window, and the shell
  could already do the equivalent under auto-accept.
- **OD4 — fail closed on turn origin:** wake turns and turns resumed after a
  restart ask (not positively the owner's). Follow-up if the owner wants
  scheduled desktop runs.
- **OD5 — auto-accept switched off mid-lease:** the implicit lease ends at the
  next action (D4) and at turn end; a person-granted lease is untouched.
- **OD6 — category `changed`** (a documented behaviour changes).

### Files

1. `packages/core/src/desktop-lease.ts` — `auto` in `DesktopContext`, the D1
   table, `grant` / `run once` verdicts, `implicit` on the lease, `moved` /
   `auto-off` reasons.
2. `packages/core/src/permission.ts` — comments only (`:44-47`, `:84-86`, `:502-504`).
3. `packages/tools/src/desktop-leases.ts` — implicit open, `revoked` (D5),
   once-token owners, `moved` on replace.
4. `packages/tools/src/desktop.ts` — `DesktopImageLimits.auto`, `decisionCtx`,
   `armFor` for the new verdicts, D4's auto-off, descriptions + `DESKTOP_BULK_FILES`.
5. `packages/daemon/src/connection.ts` — `ConnectionOptions.external`; record
   owner turns on prompt/enqueue.
6. `packages/daemon/src/external/session-driver.ts` — pass `external: true`.
7. `packages/daemon/src/hosted-session.ts` — `ownerTurns`, `desktopAuto(turnId)`.
8. `packages/daemon/src/session-host.ts` — `AgentContext.desktopAuto` at both sites.
9. `packages/cli/src/worker.ts`, `packages/cli/src/serve.ts`, `packages/cli/src/wiring.ts` — thread it.
10. `packages/tui/src/…` pure hint helper + `components/StatusBar.tsx`;
    `apps/mobile/src/screens/PermissionSheet.tsx`, `SessionInfoSheet.tsx`.
11. `changelog.d/desktop-auto-accept.changed.md`.

### Failure modes

- **External caller's turn** (A2A/MCP): not in `ownerTurns` → asks, owner-only (T5).
- **Pod session:** no desktop toolset at all (load-bearing assumption); and
  `desktopAuto` defaults false where no host provides it (T6).
- **Person stops (hotkey / menu / input / focus lost):** lease ends at once
  (helper, unchanged); `revoked` makes the next action of that turn ask (T3).
  Next turn: auto again (a new turn is a new loan).
- **Stop during a one-shot op:** the op fails `stopped`, the once-token owner
  revokes the turn (T3b).
- **Auto-accept toggled off mid-turn:** next action asks; implicit lease ended
  `auto-off` (T7). Toggled on mid-turn: the next action lends (live read).
- **Lease expiry inside a long auto turn:** re-granted implicitly at the next
  action (not a person stop); a person-granted lease's expiry under auto also
  re-grants — acceptable, auto-accept is on.
- **Helper `busy` / arm refused:** `open` throws and stores nothing (`desktop-leases.ts:212-218`),
  the op reports the error — unchanged.
- **Race: stop event vs next action:** the stop lands in the store synchronously
  on the event; an action already past `decisionCtx` fails with `stopped`/`not_armed`
  from the helper (token gone) — nothing acts on a stopped token.
- **Daemon restart mid-turn:** `ownerTurns` empty → asks (fail closed).
- **Version skew:** no wire change; an older phone shows the old caption only.

### Tests

Red first on current code for every behavioural one (§9); mutation-check T5.
- **T1** `packages/core/test/desktop-lease.test.ts` — the D1 table row by row
  with `auto` on and off; off == today's verdicts (snapshot of the existing table).
- **T2** `packages/tools/test/desktop-actions.test.ts` (fake backend + spy
  broker) — `auto` true: `desktop_type` on a fresh window raises NO ask, arms a
  `lease` token, a second op runs on it; a hard chord arms `once` with no ask;
  terminal / password / display / clipboard-read still ask.
- **T3** same file — helper `stopped` (`user-input`, `hotkey`) on the implicit
  lease → next action in the same turn asks; after `turnFinished`, a new turn
  lends again. **T3b** stop on a one-shot token revokes likewise.
- **T4** `packages/daemon/test/session-auto-accept.test.ts` (or a new
  `desktop-auto-accept.test.ts`) — a hosted session with a fake desktop toolset:
  auto-accept ON + prompt from a normal connection → `desktopAuto(turnId)` true
  and no `permission_request` for the desktop op; OFF → asked as today.
- **T5** external — a turn prompted through `connectSession` (`external: true`)
  with auto-accept ON → `desktopAuto` false, the ask is raised and stays
  owner-only (`external-asks` unchanged). Mutation: drop the `external` flag →
  T5 must fail.
- **T6** wake / resumed turn → `desktopAuto` false.
- **T7** toggle off mid-turn → next op asks, lease ended `auto-off`.
- **T8** `packages/tools/test/desktop.test.ts` + `packages/cli/test/desktop-tools-wiring.test.ts`
  — `DESKTOP_BULK_FILES` present iff the desktop group is on (beside the
  existing `DESKTOP_GUI_ONLY` assertions `desktop.test.ts:907-909`,
  `desktop-tools-wiring.test.ts:328-330`).
- **T9** TUI hint helper unit test; phone caption string test.

## Execution

*— deepseek, 2026-12-01*

### Fix round 1

*— claude-code 2.1.332, 2026-12-01* (the model id the runtime reports, not the reviewer's)

Review round 1's four findings, each with a test RED on the pre-fix code (shown by re-applying the
old behaviour, then reverting) and GREEN after:

1. **HIGH — turn origin fails open (FIXED).** `HostedSession.ownerTurns` replaces the
   `ownTurnActive` boolean: a SET of turn ids the daemon ACCEPTED as the person's, and
   `desktopAuto` answers only for the turn IN FLIGHT (`ownerTurns.has(this.activeTurnId)`), never
   "some turn was once marked". Marking moved to the acceptance point itself: `prompt(..., own?)`
   marks after `assertIdle`/`turns.set` (a `knownTurn` retry, a refused prompt or a throw never
   reach it), `sendNow(..., own?)` marks where it RESERVES the successor. `Connection` passes
   `own` WITH the call (`this.external !== true`) instead of marking beforehand, and **no longer
   marks on `enqueue`**: a steer starts no turn, so marking there lent an external caller's
   running turn (drift from D2, recorded at `connection.ts:913`). `finishTurn`/`endUnstarted` drop
   the entry. Tests: daemon T10 (owner re-sends a finished turn, then an external turn — `lent`
   `[true,false]`, not `[true,true]`) and T11 (an owner's steer on a held external turn).
   Mutation: re-apply the old flag plus the pre-call/enqueue marks → T10, T11 fail, the rest pass;
   reverted, tree back to the fix.
2. **MEDIUM — grants survive off→on (FIXED).** `HostedSession.autoAcceptEpoch` moves on every
   CHANGE of the switch (`setAutoAccept`), threaded as `AgentContext.desktopAutoEpoch` → `wiring`
   → `DesktopImageLimits.autoEpoch`; `DesktopLeases.noteEpoch` (called in `decisionCtx`, i.e. on
   every action) voids the session's grants and ends a LENT lease when the generation moved — so
   off→on with no desktop action in between is a first contact again (amend. 1). A person-granted
   lease is untouched (OD5). Tests: tools T11 (the turn ends, the epoch moves, the next turn asks)
   and daemon T12 (the generation moves on a change, not on a repeated same value). Mutations: drop
   `noteEpoch` → tools T11 red; drop `+= 1` → daemon T12 red; both reverted.
3. **MEDIUM — `launch` of a terminal/IDE was lendable (FIXED).** `DesktopAction` gains
   `terminal?: true` (the tools' classifier, like a window's); the launch tool sets it from
   `isTerminalApp(input.app)`, and core rule 3 answers a hard ask that grants nothing — asked EVERY
   time (amend. 2: launching one with argv runs commands outside the shell gate). Tests: core
   (Terminal/iTerm/Code lend nothing) and tools T12 (two launches, two asks). Mutations: drop the
   tools flag → tools T12 red; disable the core rule → core test red; both reverted.
4. **MEDIUM — lint red (FIXED).** `bunx biome check --write` over the changed files: clean, 0
   errors, 0 warnings.

### Fix round 2

*— claude-code-2.1-332, 2026-12-01*

Scope: Review round 2's one remaining finding (#3 MEDIUM, `launch` of a terminal/IDE reached by a
bundle id or a `.app` path was lendable). Round-2 items #1, #2 and #4 were verified fixed, not
re-touched.

- **#3 MEDIUM — fixed in the classifier, not the tool.** `isTerminalApp`
  (`packages/tools/src/desktop-wire.ts:703`) matched display NAMES only, so
  `desktop_launch{app:"com.apple.Terminal"}` (or `com.microsoft.VSCode`, or
  `/Applications/Utilities/Terminal.app`) carried no `terminal` flag, and one approval of
  «Let tentacle control “com.apple.Terminal”» lent that app key for the session — arbitrary `args`
  thereafter, amend. 2's ask-every-time class bypassed. It now matches every spelling an identifier
  can take: `appForms` adds a path's stem, the form without `.app`/`.exe`, and each bundle-id tail
  (`com.microsoft.VSCode` → `VSCode`, `com.google.android.studio` → `androidstudio`), and the
  comparison folds case and punctuation (`appToken`), so `Visual Studio Code` = `VSCode` =
  `code.exe`. Two opaque spellings are covered by `TERMINAL_BUNDLE_PREFIXES`
  (`com.jetbrains.` — its tails fold to `intellij`/`pycharm`, not to the display names;
  `com.todesktop.` — Cursor/Windsurf ship under a build id; `dev.warp.` — `Warp-Stable`). Both
  callers gain it for free: the launch tool (`desktop.ts:1463`) and a window's own `terminal` flag
  (`desktop.ts:735`). Over-matching only asks more; it never lends.
- **Tests (red first).** `packages/tools/test/desktop-wire.test.ts` — "a terminal/IDE's bundle id
  and `.app` path are the same class": 20 identifiers that must be true (Terminal/iTerm/Ghostty/
  WezTerm/kitty/Alacritty/Warp/Hyper/Tabby/VS Code/Cursor/Zed/IntelliJ/PyCharm/WebStorm/Android
  Studio bundle ids, three `.app` paths, bare `Terminal.app`) and 5 that must stay false
  (`com.apple.Notes`, `com.apple.finder`, `com.apple.Safari`, `com.tinyspeck.slackmacgap`,
  `/Applications/Notes.app`). `packages/tools/test/desktop-actions.test.ts` — T12b: with auto-accept
  on, two launches of each of `com.apple.Terminal` / `com.microsoft.VSCode` /
  `/Applications/Utilities/Terminal.app` (each with a hostile `args`) ask twice. RED on the
  pre-fix code: wire test `Expected: true / Received: false` (line 451), T12b `Expected: 2 /
  Received: 1` — 2 fail / 65 pass. Green after: 68 pass / 0 fail.
- **Mutations.** (a) `appForms(app)` → `[app.trim()]` (display name/path only, no bundle tails):
  T12b red + wire red, 3 fail → reverted. (b) drop the `.app`/`.exe` stem strip: wire test red,
  2 fail → reverted. Tree byte-identical after both (`diff -q` against the saved copy: identical).
- **Gate (this round, narrow).** `bun test packages/tools/test/desktop*` → 152 pass / 0 fail (6
  files); `packages/core/test/desktop-lease.test.ts` → 54 pass / 0 fail; `bunx biome check` on the
  three touched files → clean. Full `bun run check` and the mobile e2e gate are the orchestrator's
  script's job (the phone side is untouched this round — a caption text change only, from round 1).

Deliberately not taken: `desktop_close` of a terminal window is still lent by D1's row 3 (closing
runs no command); only `launch` is amend. 2's ask-every-time class.

### Gate fix 2 — the run wrapper's poll deadlines (not this feature's code)

*— deepseek, 2026-12-01*

The gate after fix round 1 failed six tests in `apps/mobile/test/e2e-remote.test.ts` ("the run
wrapper (real sh, fake run.ts)"), every one of them at ~4010 ms on `until`'s 4 s default. Nothing in
this branch touches `apps/mobile/e2e/remote-plan.ts` or that file: the tests pass alone (serial and
`--parallel`), and in `bun test apps/mobile`.

**Root cause: the deadline, not the wrapper.** Those tests spawn `bash` → `bun apps/mobile/e2e/run.ts`,
and the `bun` start is the slow part on a loaded Mac (the gate's `bun test …` ran beside a full iOS
e2e run: two simulators, maestro/JVM, Xcode). A real hang and a 4 s-slow start were indistinguishable.

**Repro** (`.tentacle/tmp/desktop-auto-accept/slow-start.ts`, not committed — a `bun` shim on PATH that
sleeps 5 s, then `exec` the real bun, the wrapper's own `RUN_SCRIPT`):

```
{"code":7,"ms":5260,"out":"--udid|a b"}   → exit code and args correct, 5.26 s
RED: the old 4 s deadline throws here, though the wrapper did its job
```

**Red/green on the real file** (same mutation twice — the shim prepended to the test's `PATH`, then
only the deadline flipped):

- `"../…/shim:…"` on `env().PATH` + old 4 s default → **6 fail**, `4005–4008 ms`,
  `timed out waiting for the child / the exit / ready` — the gate's signature, reproduced;
- the same shim + `WAIT_MS = 30_000` → **6 pass**;
- shim removed, `WAIT_MS = 30_000` → **48 pass / 0 fail** (19.9 s).

The fix is a deadline, not a speed assertion: `WAIT_MS = 30_000` for every poll in that block
(`childPid`/`expectGone` too — `expectGone`'s 1 s was as tight), `TEST_MS = 120_000` as the per-test
timeout, with the reasoning in a comment at the block's head. A genuinely hung wrapper still fails;
it just fails later. No production code touched.


## Review

*— <model-id>, <YYYY-MM-DD>*

> **Owner amendment (01/12 13:05, supersedes D1 rows 8–9 and OD3's «without asking» for the first contact):**
> «devono chiedere una volta sola per singola app». Under auto-accept, the FIRST desktop action on an
> **app** (macOS bundle id; Windows executable path — the helper's window list already reports the owner
> app) asks ONCE: «Let tentacle control <App> for this session?» (Deny · Allow). After Allow, every later
> action on ANY window of that app in this session runs without asking (implicit leases, indicator on, as D1),
> for as long as auto-accept stays on. The grant is per **session × app**, in memory (a restart, a new
> session, auto-accept switched off, or a person's stop on that app → the next action asks again).
> `list_windows` / `launch` of an app not yet granted: `launch` IS the first contact (asks once for that
> app); `list_windows` runs (it only names windows). OD2's always-ask cases are unchanged (whole screen,
> clipboard read, terminal/IDE, browser windows, password fields) — each still asks every time.
> Tests: first action on app A asks; second on A (any window) does not; first on app B asks; stop on A →
> next A asks; auto-accept off → today's asks; pod/external still ask.

> **Owner amendment 2 (01/12 13:10, supersedes OD2 for three cases):** under auto-accept —
> **browser windows** → ask ONCE per browser app per session, like any other app (amendment 1);
> **whole-screen capture** → ask ONCE per session; **clipboard read** → ask ONCE per session.
> Unchanged, still ask EVERY time: **password fields** and **terminal / IDE windows** (typing there can run
> commands outside tentacle's shell gate and answer tentacle's own permission prompts — the human decision
> must stay human). Tests: one per case (first asks, second does not; password/terminal ask every time).

## Review

*— claude-opus-5-5, 2026-12-01* (fresh context; executor was deepseek — different family)

**Verdict: REQUEST-CHANGES.**

1. **HIGH — turn-origin flag fails OPEN** (`packages/daemon/src/connection.ts:1422`, `:913`, `:1479`;
   `hosted-session.ts:4629-4631`). Drift from D2: a single `ownTurnActive` boolean, set by
   `Connection.ownTurn` BEFORE `hosted.prompt`/`enqueue`/`sendNow` validate. A request that is then
   rejected or answered from `knownTurn` (a retry of a finished turn, a busy prompt, an enqueue with a
   stale turnId → `NoTurnRunning`) leaves it `true`; the NEXT turn — an external A2A/MCP caller's or a
   wake — is lent. Repro (`.tentacle/tmp/desktop-auto-accept/flag.test.ts`, the T4 rig + owner
   re-sends `session/prompt t1` after it ended, then an `external: true` connection prompts `t2`):
   `lent: [true,true] externalAsks: 0` → the external turn ran a desktop action unasked (owner decision 1
   / OD4 / T5 violated). Same root cause: a busy owner prompt during an external turn lends that turn.
   T5/T6 miss it (they never interleave). Fix: mark only after the turn is accepted, keyed to that turn.
2. **MEDIUM — grants survive auto-accept off→on** (`packages/tools/src/desktop.ts:400-407`): grants are
   forgotten only lazily at the next desktop decision; toggling off then on with no desktop action in
   between keeps every app/display/clipboard grant (amend. 1: «auto-accept switched off → the next
   action asks again»). `setAutoAccept` never reaches the store.
3. **MEDIUM — `launch` of a terminal/IDE is lendable** (`desktop.ts:1453`, `desktop-lease.ts:296-306`):
   `isTerminalApp` is applied to windows only. One approved «Let tentacle control “Terminal”…» makes every
   later `launch Terminal/iTerm/Code` with arbitrary `args` run unasked — the class amend. 2 keeps
   ask-every-time (commands outside the shell gate).
4. **MEDIUM — gate red: `bun run lint` 4 format errors** (`SessionInfoSheet.tsx:490`,
   `core/test/desktop-lease.test.ts:806`, `tools/src/desktop.ts`, `tui/src/auto-accept-hint.ts`).

**Gate:** touched files 166 pass / 0 fail (7 files); typecheck clean; lint FAIL (4). Full suite and the
mobile e2e gate not run (phone change is caption text only).
**Mutation:** `revoke()` → no-op ⇒ T3, T3b fail (2/45); reverted, tree byte-identical (`git status` clean).
**Attacks tried:** stale-flag interleave (found #1); toggle off/on (found #2); launch of terminal (found #3);
person stop vs one-shot token (holds: T3b, revocation also drops the app); browser lent only after its
own first contact (holds); `autoApproves` still excludes `desktop_action` (holds, D6).
**Executor:** honest drift comment on the flag (`hosted-session.ts:1057`) but did not re-prove the
fail-closed property the set gave; shipped with lint red.

### Round 2

*— claude-opus-5-5, 2026-12-01* (diff `6fa7542e..HEAD`)

**Verdict: REQUEST-CHANGES** (one MEDIUM left).

- **#1 HIGH — fixed.** `ownerTurns` is marked only where the turn is accepted
  (`hosted-session.ts` prompt/sendNow) and `desktopAuto` checks `activeTurnId ∈ ownerTurns`; enqueue no
  longer marks. The round-1 repro now passes (`lent[1] === false`). Mutation (mark before `knownTurn` +
  `size > 0`) ⇒ T10 red; reverted.
- **#2 MEDIUM — fixed.** The auto-accept epoch is wired through daemon → worker/serve → wiring → `noteEpoch`.
  Mutation (drop `noteEpoch`) ⇒ tools T11 red; reverted.
- **#3 MEDIUM — partly fixed, still open.** `createLaunchTool` (`packages/tools/src/desktop.ts:1463`)
  classifies `input.app` with `isTerminalApp`, which matches display NAMES only (`desktop-wire.ts:670-705`).
  The tool's own description invites bundle ids (`"com.apple.Notes"`), so `launch com.apple.Terminal` /
  `com.googlecode.iterm2` / `com.microsoft.VSCode` (or a `.app` path) is not flagged. One approval of
  «Let tentacle control “com.apple.Terminal”» then lends every later launch of it with arbitrary `args`
  — the same amend. 2 class. Fix: also classify terminal/IDE bundle ids (and `.app` paths), or require the
  helper to resolve the app before deciding. Mutation of the name-path (drop the flag) ⇒ T12 red; reverted.
- **#4 lint — fixed.** `bun run lint` clean (3040 files); typecheck clean.

**Gate:** touched files + repro 173 pass / 0 fail; tree byte-identical after mutations (`git status` clean).

### Script gate after round 2

*— deepseek, 2026-12-01*

`bun run check` came back red with one failure, in a file this task does not touch
(`packages/cli/test/serve-a2a-e2e.test.ts`, the A2A archived-context test). It is this task's gate,
so it was fixed here; no production code changed.

- **Cause — the test's synchronisation, not the product.** `serve --a2a-token`'s "archived context"
  test waited for the writer's lock files to go after the `session-archived` audit line and then
  snapshotted the store. The reaper audits what `SessionHost.archive` **queued**
  (`session-host.ts:1729` → `persister.archive(...)`, `session-reaper.ts:177` emits after
  `reapExpired` returns), and the persister hands the unit over on a microtask
  (`session-persister.ts:314`), whose store write takes the session's lock only after its own
  `mkdir`/first-`sweep` awaits (`session-log-store.ts:700-716`). So "no lock" is momentarily true
  before anything is written: under the gate's load the snapshot was taken with the sidecar still
  missing `archivedAt`, and the assertion read that late archive stamp as `GetTask`'s write.
  The gate's own diff shows exactly that (only `"archivedAt":1796131934396` was added).
- **Fix (test only).** Wait for the commit itself — the state sidecar carrying `archivedAt` (the
  sidecar is a write's last file, AGENTS §7) with no per-session lock left — instead of for the lock
  alone. Same guard, no window.
- **Verification.** `packages/cli/test/serve-a2a-e2e.test.ts`: 11 pass / 0 fail, 13 runs (serial, and
  `--parallel` as the gate runs it, plus 12 repeats); `biome check` on the file clean. Red evidence is
  the gate's own failure output (the journal above). The mobile e2e file in the gate's tail
  (`e2e-remote.test.ts`) passed — its "shard did not end normally" lines are that test's own output.

### Round 3

*— claude-opus-5-5, 2026-12-01* (diff `90787212..HEAD`)

**Verdict: REQUEST-CHANGES** (one MEDIUM, same class as round-2 #3, on Windows).

- **Round-2 #3 (macOS) — fixed.** `isTerminalApp` (`packages/tools/src/desktop-wire.ts:720-770`) now
  folds bundle ids, `.app` paths and JetBrains/todesktop/warp prefixes. Probe (`.tentacle/tmp/desktop-auto-accept/term.ts`):
  `com.apple.Terminal`, `com.googlecode.iterm2`, `com.microsoft.VSCode`, `/Applications/Visual Studio Code.app`,
  `…/Terminal.app`, `com.google.android.studio`, `com.mitchellh.ghostty` → all `true`; `TextEdit`, `Xcode`,
  `com.apple.TextEdit` → `false`. Over-matching only asks more (the terminal rule is stricter, never looser).
  Mutation (`appForms` returns the raw form only) ⇒ 3 tests red (desktop-wire ×2, T12b); reverted.
- **NEW MEDIUM — Windows shells still lendable via `launch`.** The launch tool is offered on win32 too
  (`desktop.ts:1568`), and the helper's `launch` is `CreateProcessW(app + argv)` (`native/desktop-win/src/actions.rs:52-64`).
  `powershell.exe`, `pwsh`, `cmd.exe`, `wt.exe`, `Windows Terminal` and a full `…\powershell.exe` path all
  probe `false`. Under auto-accept, one approval of «Let tentacle control “powershell.exe”» lends every later
  `launch powershell.exe -Command …`: a command outside the shell gate, which is exactly amend. 2's
  ask-every-time class. Fix: add the Windows shells/terminals (`cmd`, `powershell`, `pwsh`, `wt`,
  `WindowsTerminal`, `conhost`) to the class, or, more robustly, never lend a `launch` that carries `args`
  under auto (argv to any interpreter is a command).
- **Test-only change** (`serve-a2a-e2e.test.ts`): polls the committed sidecar instead of the lock; passes.

**Gate:** touched files 1015 pass / 0 fail (core desktop-lease, all `packages/tools/test`, daemon
desktop-auto-accept, cli wiring + serve-a2a-e2e); `bun run lint` clean (3040 files); typecheck 0 errors;
tree byte-identical after the mutation (`git status` clean).

### Fix round 4

*— claude-sonnet-5-5, 2026-12-04*

**Merge of `main`** (2 conflicts): `packages/cli/src/main.ts` — took main's `owningSignals(() => …)`
wrapper (+ `modelLabel`, `onStopSignal`) and re-added the branch's `desktopControl: true` (D7) after
`autoAcceptShared`; `apps/mobile/test/e2e-remote.test.ts` — kept the branch's `WAIT_MS` (30 s load-proof
deadline) over main's literal `10_000` in `expectGone`.

**Review round 3 MEDIUM (Windows `launch` lends a shell).** `isTerminalApp` (`desktop-wire.ts`) now
also classifies, deny-by-default: Windows shells/hosts by name/`.exe` stem/full path (`cmd`, `powershell`,
`pwsh`, `wt`, `WindowsTerminal`, `conhost`, `OpenConsole`, `bash`/`sh`/`zsh`, `wsl`, `ubuntu`/`debian`/`kali`,
`mintty`, `cscript`/`wscript`/`mshta`); Store AUMID prefixes (`Microsoft.WindowsTerminal*`,
`Microsoft.PowerShell*`, Ubuntu) and `%ComSpec%`; a command line or quoted path resolves to its program
(`cmd /c x`, `"C:\…\cmd.exe" /k`); script/shortcut targets (`.bat .cmd .ps1 .psm1 .vbs .vbe .wsf .wsh .lnk`).
Over-matching only asks more. Tests: `desktop-wire.test.ts` (4 new) and `desktop-actions.test.ts` T12c
(launch asks every time). **Mutations, each red then restored:** names dropped → 2 fail; id-prefixes +
script regex dropped → 2 fail; program extraction off → 1 fail.

### Round 4

*— claude-opus-5-5, 2026-12-04* (merge `bc961d3e` + fix `3dc0d309`; same reviewer session as rounds 1–3)

**Verdict: PASS.**

- **Merge dropped nothing.** The branch diff before the merge (`4d72a4cc..629e0370`) and after it
  (`6bb1f734..bc961d3e`) cover the same 33 files with the same +2298/−114. A diff of the two diffs shows only
  index hashes, hunk offsets, re-indented context and main's new neighbours. The two conflict sites
  (`git show --cc`): `cli/src/main.ts` keeps all of main's
  `owningSignals`/`modelLabel`/`onStopSignal`/`detach`/`closeOnQuit`/`othersOnSession` and the branch's
  `desktopControl: true`. `daemon/src/hosted-session.ts` keeps main's `reportTitleError` and the branch's
  `desktopAuto`/`desktopAutoEpoch`. The `ownerTurns`/epoch hunks are intact. The one value that changed:
  main's `1000 → 10_000` in `e2e-remote.test.ts` is now the branch's `WAIT_MS` (30_000), which keeps the longer timeout.
- **Windows = the macOS shape.** `isTerminalApp` (`packages/tools/src/desktop-wire.ts:700-815`) now also
  matches Windows shells and terminals by name, `.exe`, full path, quoted path, command line, Store id and
  `%ComSpec%`, plus `.bat/.cmd/.ps1/.vbs/.lnk` targets. Probe: `cmd.exe`,
  `"C:\…\cmd.exe" /k`, `cmd /c dir`, `…\SysWOW64\…\powershell.exe`, `pwsh`, `wt.exe`,
  `Microsoft.WindowsTerminal_…!App`, `wsl.exe`, `bash.exe`, `x.bat`, `run.ps1` → T. `notepad.exe`, `Excel`,
  `EXCEL.EXE`, `TextEdit` → not flagged. It is a **denylist**, like the macOS one, **not deny-by-default**. Over-matching
  only asks more.
- **LOW (not blocking): interpreters and 8.3 names are not classified** (`python.exe`, `node.exe`,
  `rundll32.exe`, `msiexec.exe`, `POWERS~1.EXE`). This is not a new capability: under auto-accept the shell tool
  is auto-approved on that same host (`autoApproves`, `core/src/permission.ts:490-514` excludes only
  `desktop_action` among these), so `launch python.exe -c …` does nothing the shell could not already do. What this
  class must protect (typing into a terminal or IDE window that answers tentacle's prompts) is rule 5b, on windows,
  and that is unchanged. The robust form, if wanted later: under auto, never lend a `launch` that has `args`.
- **Mutation:** program extraction off + the `cmd`/`powershell` names dropped ⇒ 3 red (desktop-wire ×2,
  T12c). Reverted, `git status` clean.
- **§7:** no broker code touched (the single-broker regression test passes in the gate). A pod gets no desktop toolset
  (`wiring.ts` builds it only from `options.desktop`). An external caller's turn is never lent (`Connection.external` →
  no `own`; T5/T10/T11). Auto-accept is still never an answer to a raised desktop ask (`autoApproves` unchanged).
- **Gate:** `bun run check` → typecheck ✓, lint ✓, **24631 pass / 16 skip / 0 fail** (1690 files, 92.5 s). I did not check the 16
  skips one by one. The five opt-in groups (AGENTS §6) hold several tests each, and this diff adds no skip.
- **Executor:** fixed exactly what was asked, with red mutations recorded in its own notes; it chose the denylist over
  the arg-based rule (acceptable, see LOW).
