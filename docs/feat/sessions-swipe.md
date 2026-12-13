# feat/sessions-swipe — Swipe a session row to Archive / Delete; Archived collapsed

> **Status:** execution (S1–S3 built; awaiting Review and the owner's live use)
> **Branch:** `feat/sessions-swipe`
> **Size:** M · **Blast:** cross-module · **Suited:** Opus executes; Review fresh-context (the daemon slice S1 touches the archive/reload lifecycle of AGENTS §7 «Persistence»)
> **Changelog:** `changelog.d/sessions-swipe.added.md`

## Context

*— claude-opus-5-5, 2026-12-12*

Owner request (2026-12-12 02:44, variant chosen 11:05 «Direi B»): on the iPhone
per-computer sessions screen (`apps/mobile/src/screens/SessionsScreen.tsx`,
owner screenshot `.tentacle/mockups/sessions-swipe/owner-sessions-screen.png`)
a session row can be swiped LEFT to reveal two actions, **Archive** and
**Delete**; archived sessions are collapsed under one «Archived · n» row with a
closed chevron, hidden until tapped — as the drawer already does
(`apps/mobile/src/drawer-list.ts:10-12`, `:161`).

Chosen mockup **B** (`.tentacle/mockups/sessions-swipe/variant-b.inline.html`,
crops `crops/b-0..4.png`): two OUTLINE icon buttons, the word under the icon,
on the row's own background, a hairline between them; **no full-swipe
shortcut** — nothing fires until a tap. Icon shape + word tell them apart,
never colour alone (the owner is colour-blind). Five screens:

1. at rest, Archived collapsed («Archived · n», chevron closed);
2. row swiped: Delete (trash) + Archive (archive box);
3. Delete asks first — the drawer's long-press Delete confirmation, same words;
4. Archived opened: rows dimmed, swipe = Unarchive + Delete;
5. a RUNNING session: the swipe shows «Stop & archive» (+ confirm «Stops its
   running turn, then archives it.»), and Delete adds «Its running turn will stop.».

**Repro (capability missing), 2026-12-12, on `feat/sessions-swipe` = `main` 934500c0:**

```
$ grep -c "PanResponder\|Unarchive\|archiveSession" apps/mobile/src/screens/SessionsScreen.tsx
0
$ grep -n "Unarchive\|unarchive" -r packages/protocol/src packages/client/src | wc -l
       0
$ grep -n "section-archived" -A3 apps/mobile/e2e/flows/02-session-list.yaml
20:    id: "section-archived"
21-- assertVisible:
22-    id: "session-${BRAVO_ID}"        ← archived rows are always shown today
```

The screen renders Archived as an always-open section
(`SessionsScreen.tsx:247-253`), rows have no swipe and no actions (only
`onOpen`, `SessionsScreen.tsx:84-90`), and nothing on the wire can un-archive a
session without attaching to it (below).

## Implementation

*— claude-opus-5-5, 2026-12-12*

### Load-bearing assumption

**An explicit person's «Archive» may send `session/close`; the phone's «never
send `session/close`» rule is about LEAVING the app, not about a person ending a
session.** Proof:

- The rule: `apps/mobile/src/connection.ts:174-176` («DETACHES, never ends: no
  `session/close` is ever sent (decision 4, Hazard 3)») and `:276-279`
  (`leaveComputer`). Its origin, `docs/feat/mobile-session-view.md:88-94`:
  Hazard 3 was `ComputerLink.close()` calling `client.closeSessions()` =
  `session/close{ifLast}` for every held session **on app unmount** — leaving
  the app as the last client ENDED sessions, against decision 4 («sessions
  outlive the phone», F18 at `:362`). It is a rule about an *implicit* close on
  a lifecycle event.
- `session/close` is exactly «archive» on `serve`, the daemon the phone talks
  to: «End the session for everyone: abort its turn, stop its background jobs
  … On a daemon that persists (`serve`) it is kept ARCHIVED: listed
  (`archived: true`), reopenable (`session/open{reopen}`), removed only by
  `session/delete` … Idempotent … Needs no prior `open`»
  (`packages/protocol/src/session.ts:2425-2431`); `SessionHost.close` =
  `this.archive(id).closed` (`packages/daemon/src/session-host.ts:1587-1589`).
- The reaper already does the same thing to every idle session after 24 h
  (`packages/daemon/src/session-reaper.ts:8-11`, `:19`), so archiving is a
  normal, reversible state — the person just does it now.

So an explicit, per-row, person-initiated Archive is compatible with Hazard 3:
the app's exit path (`leaveComputer`) stays close-free, and the new call is
issued only from a tap on «Archive»/«Stop & archive». **No new method is
needed for Archive.** The `connection.ts` comments get one clause: «… on
leaving; a person's explicit Archive of one row is `session/close`
(docs/feat/sessions-swipe.md)».

### Preconditions

- **Unarchive needs a new method.** The only way back today is
  `session/open{reopen:true}` (`session.ts:1831-1841`), which ATTACHES the
  connection (`session-host.ts:1508-1526`: `restore` then `hosted.attach`).
  Client-side, `RemoteClient.attachSession(…, {reopen})` resolves only after the
  full history snapshot (`packages/client/src/remote-client.ts:1733-1751`) and
  waits through a dropped link (bounded by `ATTACH_TIMEOUT_MS`) — i.e. it
  downloads the whole chat and is effectively queued: both wrong for a list
  action that must not open the chat and must never be queued.
- **A restored session's idle clock is its OLD one.** `restore` sets
  `lastActiveAt = restoredActivity(record, now)`
  (`session-host.ts:1972`), which is `record.lastActiveAt` unless a turn was
  cut (`packages/daemon/src/persisted-session.ts:630-632`); `HostedSession`
  seeds `lastDetachAt` from it (`hosted-session.ts:1510-1511`). A session
  restored DETACHED (no attach to refresh it, `hosted-session.ts:2841-2842`)
  would therefore be re-archived by the next sweep (≤ 60 s,
  `session-reaper.ts:21`). Unarchive must stamp activity = now.
- **Reopen already carries the right policy**: the live cap (`admitLive`,
  `session-host.ts:1508-1510` → `TooManySessions`), auto-accept OFF on an
  archived reopen (`:1514-1515`), pin and rename kept (`:1513-1523`). Unarchive
  reuses that branch, minus the attach.
- **The client's close/delete never fail.** `endSession` resolves `false` at
  once while the link is down (`remote-client.ts:2777-2779`) and swallows any
  daemon error into `false` (`:2789-2802`). So today's drawer Delete, wired to
  `link.client.deleteSession` (`apps/mobile/App.tsx:1949-1952`), is a SILENT
  no-op offline — contrary to its own contract «an offline tap fails at once»
  (`apps/mobile/src/drawer-row-actions.ts:11-13`). The rejecting, unqueued
  pattern exists: `mcpStatus` rejects with «not connected to the daemon» when
  `!this.up && this.channelFactory` (`remote-client.ts:1391-1397`), and the
  drawer already maps that message to its own words
  (`drawer-row-actions.ts:78-82`).
- **Delete confirmation words exist and match screen (5)**: `deleteConfirm`
  (`apps/mobile/src/drawer-row-menu.ts:55-70`) — «Deletes this session and its
  conversation.» + «Its running turn will stop.» when running (`:62-64`) + «It
  is open on another device.» when `attached > 0`.
- **Shared controller exists**: `createDrawerRowActions`
  (`drawer-row-actions.ts:97-196`) — per-row busy, one error banner,
  `SessionDeleted` = success (`:91-94`), re-read the listing computer
  (`:139-141`), never queued; wired once in `App.tsx:1942-1959`.
- **Web principals cannot reach a new method**: `assertWebAllowed` is an
  allowlist (`packages/daemon/src/web-allowlist.ts:77-81`), applied before
  dispatch (`packages/daemon/src/connection.ts:528-532`); pairing connections
  are refused everything (`:538-545`).
- **No gesture-handler dependency**: `apps/mobile/package.json` has neither
  `react-native-gesture-handler` nor `reanimated`; the app's swipes use RN
  `PanResponder` (`SessionsDrawer.tsx:147-148`, with `swipeIsHorizontal`,
  `apps/mobile/src/drawer-nav.ts:179`).
- **TUI parity today**: `/sessions` has switch (reopen iff archived) and armed
  delete (`packages/tui/src/sessions-panel.ts:101`, `:299-319`, `:371-385`), no
  archive.

### Design

**Wire (S1).**

1. **Archive / Stop & archive = `session/close{sessionId}`** (no `ifLast`), one
   request. The daemon aborts the turn and stops jobs *inside* the close
   (`session.ts:2425-2426`), so «Stop & archive» needs NO prior
   `session/cancel`: a cancel-then-close pair would open a window where the
   cancelled turn's end lets a queued message start the next turn before the
   close lands, and would add a half-done state (cancelled, not archived) on a
   link drop between the two. One request = atomic daemon-side. Result
   `closed: false` (already archived / gone) is a success: the re-read shows
   the truth.
2. **Unarchive = new additive method `session/unarchive{sessionId}` →
   `{ unarchived: boolean }`.** Daemon: `SessionHost.unarchive(id)` — deleted →
   `SessionDeleted`; live → no-op, `unarchived: false`; archived → load the
   record (the `prepareOpen` reopen load, `session-host.ts:1444-1469`), then the
   SAME reopen branch as `open` (`:1508-1524`, factored into one private helper
   both call — no second copy) WITHOUT `attach`, then stamp activity = now (so
   the idle TTL counts from the unarchive) and `schedule` a state write without
   `archivedAt` (so a daemon restart keeps it unarchived); unknown / no
   persister → `UnknownSession`. The session is then live and DETACHED: the
   normal 24 h idle TTL applies to it like to any other session (honest: it is
   «back in Recent», not «pinned forever»). Additive method ⇒ no
   `PROTOCOL_VERSION` bump, no `protocol.d/` note (AGENTS §7 «Fields and
   methods are free»); an older daemon answers `MethodNotFound`. Not added to
   the web allowlist.
3. **Client**: three STRICT methods on `RemoteClient` in the `mcpStatus`
   shape — reject with «not connected to the daemon» when down, propagate
   daemon errors, never queued, never retried:
   `archiveSession(id): Promise<boolean>` (Close), `unarchiveSession(id):
   Promise<boolean>`, and `removeSession(id): Promise<void>` (SessionDelete).
   They share `endSession`'s bookkeeping (`forget`, `ownCloses`) through one
   `strict` flag — no copy of it. `closeSession`/`deleteSession` keep their
   never-reject contract (main's quit path relies on it, `:2714-2725`).

**Phone pure modules (S2), AGENTS §7 «logic in pure modules».**

4. **One controller**: `drawer-row-actions.ts` gains `archive(computerId, row)`
   and `unarchive(computerId, row)` beside `pin`/`confirmDelete`, through the
   same `run()` (busy, error, re-read). Archiving the OPEN session does not
   navigate (the person stays where they are; the session view already shows
   a session ended by another device). Error text: `MethodNotFound` on
   unarchive → «Update tentacle on this computer to unarchive sessions.»;
   `TooManySessions` → «Too many live sessions on this computer. Archive one
   first.» (by CODE, never message text, `:68-74`). The drawer's `remove` dep
   switches to `removeSession` (fixes the silent offline no-op, above). The
   drawer UI itself is unchanged.
5. **Swipe actions view-model** in `drawer-row-menu.ts` (next to `rowMenu` /
   `deleteConfirm`): `swipeActions(row)` →
   - not archived, not running: `[Delete(trash), Archive(archive-box)]`;
   - running: `[Delete(trash), Stop & archive(archive-box + stop glyph)]`;
   - archived: `[Delete(trash), Unarchive(archive-box-up)]`;
   each `{kind, label, icon, testID, confirm: boolean}`. `archiveConfirm(row)`
   (only when the archive would destroy something): running → «Stops its
   running turn, then archives it.»; `jobs > 0` → «Its background jobs will
   stop.»; `attached > 0` → «It is open on another device.»; confirm label
   «Stop & archive» if running else «Archive». Delete reuses `deleteConfirm`
   unchanged. Order left→right as in mockup B.
6. **Archived collapse**: `session-groups.ts` gains the drawer's rule —
   `archivedView(groups, {open, query})` → `{count, rows | null}`: collapsed
   unless the person opened it, and auto-open while a search query matches
   only archived rows (else the screen would say «no match» with matches
   hidden). The toggle state lives in the screen's controller, not the row.
7. **Swipe state** `swipe-row.ts` (pure): which row is open (at most one), the
   snap decision from `(dx, vx, actionsWidth)` — open past ⅓ of the actions'
   width or a leftward fling, else closed; a right swipe / tap elsewhere
   closes; a scroll of MORE than 40 pt since the row opened closes it, a smaller
   one does not (fix/swipe-axis-lock); **an action never fires from the gesture**
   (variant B). Reuses `swipeIsHorizontal` to not steal vertical scroll, and
   consults the screen's axis lock (`axis-lock.ts`) so a list already scrolling
   is never stolen.

**Phone UI (S3).** `ui/SwipeRow.tsx` (PanResponder + Animated, no new native
dep) renders the actions of (5) as outline `Icon`s with the word under them on
the row's background, a hairline between; `SessionsScreen.tsx` draws the
«Archived · n» row with a chevron (`section-archived-toggle`), dims archived
rows, and opens `ActionSheet` confirmations from (5). Accessibility: each row
carries `accessibilityActions` (Archive/Stop & archive/Unarchive, Delete) so
VoiceOver users never need the gesture. testIDs: `session-<id>-archive`,
`session-<id>-unarchive`, `session-<id>-delete`, `section-archived-toggle`.

**TUI parity**: the TUI `/sessions` would need `a` = archive/unarchive; not
trivial (the in-process worker has no archive: close there means GONE,
`session.ts:2429-2430`, so the key needs per-runtime wording). Not built here —
a follow-up TODO item is proposed in Review.

#### Orchestrator decisions

*(owner delegated the details; none weakens an AGENTS §7 trust rule — an
archived session is still never revived automatically, only by a person's
explicit act; web/pairing principals cannot call the new method; pods keep no
archive.)*

- **D1 Archive = `session/close`**, explicit tap only; exit path unchanged.
  (Alt: a new `session/archive` — rejected: identical semantics, more wire.)
- **D2 Stop & archive = ONE `session/close`**, not cancel→close (atomic,
  no half state).
- **D3 Unarchive = new additive `session/unarchive`** (live + detached, TTL
  from now, persisted at once). (Alts rejected: `attachSession{reopen}`+detach —
  downloads the chat, queues through a drop; «open the chat with Reopen» —
  not what the owner asked.)
- **D4 Archive confirms only when it destroys something** (running turn, jobs,
  another device on it); a plain idle Archive fires on tap (reversible).
- **D5 Strict client calls** for Archive/Unarchive/Delete; the drawer's Delete
  moves to the strict path (fixes the pre-existing silent offline no-op).
- **D6 TUI** not changed (follow-up).

**Implementation APPROVED** (orchestrator-delegated), claude-opus-5-5, 2026-12-12.

### Files

In dependency order:

- S1 `packages/protocol/src/methods.ts` (`SessionUnarchive`),
  `packages/protocol/src/session.ts` (params/result schemas + rule comment),
  `packages/protocol/src/index.ts` export; `protocol.json` is regenerated by the
  orchestrator at merge (no hand edit).
- S1 `packages/daemon/src/session-host.ts` (`unarchive`, shared reopen helper),
  `packages/daemon/src/connection.ts` (dispatch).
- S1 `packages/client/src/remote-client.ts` (`archiveSession`,
  `unarchiveSession`, `removeSession`, `strict` on `endSession`).
- S2 `apps/mobile/src/drawer-row-actions.ts`, `drawer-row-menu.ts`,
  `session-groups.ts`, `session-list.ts` (`jobs` onto `SessionRow`), new
  `swipe-row.ts`; `apps/mobile/src/connection.ts` (comment clause only).
- S3 new `apps/mobile/src/ui/SwipeRow.tsx`; `screens/SessionsScreen.tsx`;
  `App.tsx` (wire the controller to the Sessions screen; drawer `remove` →
  `removeSession`); `e2e/flows/02-session-list.yaml` (tap the Archived toggle
  before asserting the archived row); new `e2e/flows/60-sessions-swipe.yaml`
  (+ helper `.js` if a running session is needed).
- `AGENTS.md` §7 Persistence: «reloaded only by an explicit
  `session/open{reopen}`» → «… `session/open{reopen}` or `session/unarchive`»
  (factual extension, same rule).
- `changelog.d/sessions-swipe.added.md`.

### Failure modes

| # | Case | Behaviour / convergence |
|---|---|---|
| F1 | Offline tap (link down) | strict call rejects at once → banner «Not connected to this computer…»; row unchanged; nothing queued, nothing replayed later |
| F2 | Link drops mid-request | the result is unknown → error banner; the next list re-read (on reconnect) shows the daemon's truth; never auto-retried |
| F3 | Daemon refuses (any `RpcError`) | banner with the code's sentence; row unchanged |
| F4 | Older daemon, Unarchive | `MethodNotFound` → «Update tentacle on this computer to unarchive sessions.»; Archive/Delete still work |
| F5 | Unarchive past `maxSessions` | `TooManySessions` → banner; record stays archived (reopen rule, `session-host.ts:1508-1510`) |
| F6 | Unarchived session idle | TTL counts from the unarchive (activity stamped), never re-archived by the next sweep; re-archived after 24 h idle like any session |
| F7 | Daemon restarts after Unarchive | state written without `archivedAt` at once → reloads live |
| F8 | Archive of an already archived / deleted elsewhere row | `closed:false` / idempotent close → success + re-read; Delete's `SessionDeleted` = success (existing) |
| F9 | Unarchive of a row deleted elsewhere | `SessionDeleted` → treated as done, re-read drops the row |
| F10 | Stale row: idle in the list, turn started since | plain Archive (no confirm) stops that turn — the list's own staleness; the `sessions-stale` banner already says the list is old. Accepted, recorded (no `ifIdle` flag) |
| F11 | Archive the session open on this phone | phone gets `session_closed{closed}` as for another device's close; no navigation |
| F12 | Double tap / two actions | per-row busy (`drawer-row-actions.ts:122-124`): the second sends nothing |
| F13 | Two rows swiped | `swipe-row.ts` keeps one open; opening another closes the first |
| F14 | Vertical scroll vs swipe | `swipeIsHorizontal` gate; a scroll closes an open row only after moving MORE than 40 pt since it opened (fix/swipe-axis-lock — a smaller scroll, and a slightly drifting swipe, leave it open; one axis at a time, `axis-lock.ts`) |
| F15 | Web / pairing principal calls `session/unarchive` | denied by allowlist / pairing gate (unchanged code) |
| F16 | Pod daemon / in-process worker | no archive there; `session/unarchive` → `UnknownSession` |

### Tests

Red before green for every item (shown failing on the pre-change code on the
property's assertion), non-vacuity by mutation for the starred ones.

- **protocol**: `session/unarchive` params/result parse; strip schema (unknown
  field dropped).
- **daemon** (`SessionHost`, existing persister fakes): ★ archived → unarchive
  → listed `archived:false`, `attached: 0`; ★ a reaper sweep at `now + 61 s`
  does NOT re-archive it (mutation: drop the activity stamp → red), at `now +
  TTL` it does; ★ restart (new host on the same dir) → still live; deleted →
  `SessionDeleted`; live → `unarchived:false`; past cap → `TooManySessions`,
  still archived; auto-accept off after unarchive; web principal denied.
- **client**: strict methods reject «not connected…» while down and send
  NOTHING (mutation: route through the non-strict path → red); propagate a
  daemon `RpcError`; `closeSession`/`deleteSession` still never reject.
- **mobile pure** (`apps/mobile/test/`): `swipeActions` for idle / running /
  archived (labels, icons, order, confirm flags); `archiveConfirm` sentences;
  controller `archive`/`unarchive` (busy, re-read, error texts by code,
  `MethodNotFound`, `TooManySessions`, offline); drawer `remove` offline →
  error (★ the pre-existing gap: red today); `archivedView` (collapsed by
  default, opened, auto-open on archived-only match); `swipe-row` snap
  decisions and «gesture never fires an action».
- **wiring**: extend `drawer-row-actions-wiring.test.ts` — the Sessions screen
  and the drawer get the SAME controller instance kind; `remove` →
  `removeSession`.
- **Journey (AGENTS §8)** — *the person swipes Archive on the phone → the
  laptop's `/sessions` (`session/list`) lists it archived → Unarchive on the
  phone → listed live and survives a sweep → Delete → `open` is
  `SessionDeleted`*: real `SessionHost` + `Connection`, the phone as a
  `RemoteClient` with its real `initialize` capabilities on its real channel,
  the laptop as a second client. Crosses: persistence ownership (daemon
  session), the archive/reopen rule, permission routing (a running turn's
  pending ask is withdrawn by Stop & archive). RED before S1.
- **Maestro** `60-sessions-swipe.yaml` against the real `serve` (`05-start-serve.js`
  pattern): swipe a row → Archive → row under «Archived · 1» (collapsed: not
  visible until the toggle) → open → swipe → Unarchive → back in the list →
  swipe → Delete → confirmation text → Delete → row gone. Flow 02 updated.
- **Screenshots**: simulator shots of the 5 mockup states (rest/collapsed,
  swiped, delete confirm, archived open + swipe, running swipe + confirm),
  attached in Execution before `done`.

## Execution

*— claude-opus-5-5, 2026-12-12*

**Load-bearing check re-run (holds):** `session.ts:2426-2431` still says
`session/close` = abort + stop jobs + kept ARCHIVED on `serve`;
`SessionHost.close` = `this.archive(id).closed`; `connection.ts`'s
«no `session/close` is ever sent» is the exit path (`leaveComputer`). Repro on
the base: `grep -c "PanResponder\|Unarchive\|archiveSession" SessionsScreen.tsx`
→ `0`; `grep … unarchive packages/protocol/src packages/client/src | wc -l` →
`0`; flow 02 asserted `session-${BRAVO_ID}` right after `section-archived`.

**S1 wire (done).**
- protocol: `UnarchiveParamsSchema`/`UnarchiveResultSchema`
  (`session.ts`, after `CloseResult`), `Method.Unarchive = "session/unarchive"` +
  `RequestSchemas` (`methods.ts`); `protocol.json` regenerated
  (`bun run schema:export`), fixture added in `json-schema.test.ts`. Additive: no
  `protocol.d/` note.
- daemon: `SessionHost.revive(entry, prepared)` — the reopen branch of `open`
  factored out (admitLive → out of the archive → `restore` with auto-accept
  OFF, pin, rename, reclaim) — used by `open{reopen}` (then `attach`) and by the
  new `SessionHost.unarchive(id)` (`prepareOpen{reopen}`, re-checks
  deleted/live/archived after the await, `revive(...).touch()`).
  `HostedSession.touch()` stamps `lastDetachAt = lastActiveAt = now` and
  `persist()`s (a state without `archivedAt`). `Connection` dispatches
  `Method.Unarchive` → `{ unarchived }`; not added to the web allowlist.
- client: `archiveSession` / `removeSession` = `endSession(…, strict=true)`
  (reject «not connected to the daemon» while down before touching anything;
  on a daemon error `closing` is reset and the error rethrown);
  `unarchiveSession` in the `mcpStatus` shape. `closeSession`/`deleteSession`
  unchanged.

**S2 phone pure (done).** `drawer-row-actions.ts`: deps `archive`/`unarchive`,
methods `archive`/`unarchive` through the same `run()`; error text by code
(`MethodNotFound` per action, `TooManySessions` → «Too many live sessions on
this computer. Archive one first.»); `SessionDeleted` is a success for
unarchive too (F9). `drawer-row-menu.ts`: `swipeActions`, `archiveConfirm`.
`session-groups.ts`: `archivedView`. `session-list.ts`: `jobs` on `SessionRow`.
New `swipe-row.ts` (`swipeClaims`/`swipeOffset`/`swipeRelease`/`swipeReduce`).
`connection.ts`: comment clauses only.

**S3 phone UI (done, e2e below).** New `ui/SwipeRow.tsx`; `Row.tsx` gained
optional `accessibilityActions`/`onAccessibilityAction` (VoiceOver rotor);
`Icon.tsx` gained `tray.and.arrow.up`; `SessionsScreen.tsx`: rows in `SwipeRow`,
«Archived · n» toggle row (`section-archived-toggle`, chevron right/down),
one confirmation `ActionSheet` (`sessions-delete-confirm` /
`sessions-archive-confirm` / `sessions-confirm-cancel`), the action error
banner (`sessions-action-error`), a row tap closes an open row (a scroll only
past 40 pt — fix/swipe-axis-lock).
`App.tsx`: module-level `ROW_ACTION_CALLS` (pin, remove → `removeSession`,
archive, unarchive) spread into BOTH the drawer's controller and a new one in
`SessionsRoute`. Flow 02 updated (collapsed → toggle → row); new flow
`60-sessions-swipe.yaml`, registered in `run.ts` (`FLOWS` + `SWIPE_ID`).
`AGENTS.md` §7: «`session/open{reopen}` or `session/unarchive`».
Fragment `changelog.d/sessions-swipe.added.md`.

**Drift from Implementation (and why).**
1. Icons are SF Symbol names (`trash`, `archivebox`, `tray.and.arrow.up`) and
   «Stop & archive» is `archivebox` + a `badge: "stop.fill"` field — the
   `Icon` seam only draws SF Symbols, so the plan's `archive-box(-up/+stop)`
   names became these.
2. Unarchive uses `admitLive` only (the reopen rule), not the detached cap's
   `admit` (which may ARCHIVE another idle detached session to make room — a
   surprising side effect of one person's Unarchive). A detached session past
   `maxDetachedSessions` is then handled by the normal sweep/admission.
3. `apps/mobile/test/e2e-flows.test.ts`'s «no flow taps a session row itself»
   regex matched `session-${ID}-archive` (an action, not the row); tightened
   to the row id only (`"session-\$\{…\}"\n`). A row tap is still caught.
4. The Archived toggle state lives in the screen (`useState`), not a
   controller; the decision itself is the pure `archivedView`.
5. The journey's «pending ask withdrawn» leg is not driven (no ask tool in the
   rig): it covers the running turn stopped by ONE close on another device's
   attached session. The withdrawal itself is `session_closed` → the existing
   router path, unchanged.
6. The worktree had no `apps/mobile` install; `bun install --frozen-lockfile`
   was run (lockfile unchanged) to run the mobile tests.

**Red → green.** Every new test file was red before its slice (pasted counts):
`unarchive.test.ts` 0 pass / 2 fail; `session-unarchive.test.ts` 0 / 7;
the client, controller and swipe tests failed on the absent API, the wiring
test on `link.client.deleteSession(` (base) vs `removeSession` — then green:
15 touched files, **309 pass / 0 fail**; `tsc -p apps/mobile` clean; biome
clean on every changed file.

**Mutations (each red, then reverted):**
| target | mutation | red |
|---|---|---|
| `HostedSession.touch` | drop the stamp | TTL test + restart test |
| `HostedSession.touch` | drop `persist()` | restart test |
| `archiveSession` | `strict=false` | S1 offline, S2 refusal |
| `endSession` | drop `strict ||` | S2 refusal |
| `archivedView` | `open ?? true` | collapsed-by-default |
| `archivedView` | `open ?? false` | archived-only search |
| `swipeRelease` | `width / 2` | snap ⅓ |
| `archiveConfirm` | jobs clause off | «each loss is said» |
| `archiveConfirm` | running clause off | running swipe + confirm |
| journey | dispatch not wired to `host.unarchive` | journey red |
| journey | `archiveSession` as `ifLast` | journey red (laptop attached → only detached) |

(The journey is NOT red on dropping `touch()`: its session was archived
mid-turn, and `restoredActivity` already stamps `now` for a cut turn; the
idle case is pinned by `session-unarchive.test.ts`.)

**Simulator gate (iOS 26, this branch), run 1797073749050:**

```
flow               result  seconds  tries
02-session-list    PASS    48       1
60-sessions-swipe  PASS    105      1
GATE PASS — 2 passed, 0 failed, 0 known-bug, 0 quarantined (of 2; 153 s)
```

Shots (`60-sessions-swipe-{rest,open,archived,delete-confirm}-{light,dark}`)
are in that run's results dir under `.tentacle/tmp/e2e-mobile/`. The e2e RED
run on the base was NOT made: it needs a build of the base commit (another
worktree; no checkout allowed here). On the base both flows are red by
construction — flow 02's `section-archived-toggle` and flow 60's
`session-<id>-archive` testIDs do not exist there.

**Not done here:** live use on the owner's iPhone (not reachable by the
agent — the task stays `execution` until the orchestrator asks the owner);
the 5 mockup-state screenshots come from flow 60's `_shot` steps (rest, open,
archived, delete confirm) — the RUNNING swipe state is not shot (flow 60's
session is idle). TUI parity: follow-up (D6).

### Fix round 1

*— claude-opus-5-5, 2026-12-12*

- **Review 1 (MEDIUM) — `unarchive` bypassed the detached cap: FIXED.**
  `SessionHost.unarchive` (`packages/daemon/src/session-host.ts`) now runs
  `admit()` (live cap + detached cap: evict the idle detached session idle
  longest, else `TooManySessions`) before `revive`; a refusal leaves the
  record archived. `open{reopen}` is unchanged (it attaches at once).
  Tests (`packages/daemon/test/session-unarchive.test.ts`, rig gains
  `maxDetachedSessions` and a never-ending `Hang` model): (a) cap 1, an idle
  detached B → unarchive A archives B, A is the only detached live session;
  (b) cap 1, B busy and detached → `TooManySessions`, A still archived, B live.
  RED on the pre-fix code: (a) `Received + 1` extra detached id; (b)
  `Expected: -32006, Received: undefined`. GREEN after. Mutation (comment out
  the `admit()` call) → both fail (`7 pass / 2 fail`), reverted → green.
- **LOW (journey «survives a sweep» step vacuous on `touch()`)** — not taken
  (LOW; F6 stays pinned by the unit test).
- Narrow run: `session-unarchive`, `persistence`, `web-allowlist` →
  139 pass / 0 fail; `session-reaper` + `session-unarchive` → 31 / 0. Biome on
  both changed files clean. No e2e run (daemon-only change).

## Review

*— claude-opus-5-5, 2026-12-12* (fresh context; same model family as the plan author, different from the executor)

**Verdict: REQUEST-CHANGES**

1. **MEDIUM — `session/unarchive` bypasses the detached cap.** `revive`
   (`packages/daemon/src/session-host.ts:1566`) runs only `admitLive`; `open{reopen}`
   could skip the detached cap because it attaches at once, but `unarchive`
   (`:1630`) leaves the session DETACHED. Repro (`.tentacle/tmp/sessions-swipe/cap.test.ts`):
   `maxDetachedSessions: 1`, B detached, unarchive A → 2 detached live sessions
   (`Expected <= 1, Received 2`). `serve` defaults to 16 (`DEFAULT_MAX_DETACHED_SESSIONS`),
   so a phone can push past owner decision Q1's bound. Fix: run the detached-cap admission
   (evict the longest-idle idle session, else `TooManySessions`, record still archived) in
   `unarchive`, with a test.
2. LOW — the journey's «survives a sweep» step (`apps/mobile/test/sessions-swipe-journey.test.ts:145`)
   stays green when `touch()`'s activity stamp is removed: the cut turn already restores
   with activity = now. Only the unit test pins F6.

**Gate:** lint clean; typecheck clean; touched files 232 pass / 0 fail; full `bun run test`
27186 pass / 1 fail / 24 skip on the first run, then 0 fail on two reruns (a one-off flake;
the failing test was not identified). **Mutations:** dropping `touch()`'s stamp → 2 unit
tests fail; removing the strict offline guard → the client test fails; both reverted
(`git status` clean). **Attacks tried:** detached cap (finding 1); concurrent delete or
reopen during the `prepareOpen` await (re-checked by `settled()`, holds); web allowlist
(not added, tested, holds); `leaveComputer` exit path (still close-free, holds); the strict
error path keeps following the session (holds). **Not run:** the Maestro e2e gate (no
simulator run in this review), so flow 60 and the screenshots are unverified here.
The executor stayed inside the plan; the cap gap is a plan omission that the executor inherited.

### Round 2

*— claude-opus-5-5, 2026-12-12*

**Verdict: APPROVE-WITH-NITS.** Finding 1 is fixed: `unarchive` now calls `admit()` before
`revive` (`packages/daemon/src/session-host.ts:1634`), so the detached cap applies.
The live cap is still checked first and nothing is evicted before that check.
Mutation: removing the call makes both new ★ tests fail (evict-longest-idle, all-busy →
`TooManySessions`, still archived). After the revert the tree is clean, and the round-1
repro `cap.test.ts` now passes. Touched files 24 pass / 0 fail; lint clean; typecheck clean.
Finding 2 (LOW, a journey step that passes even when the code is broken) is not addressed;
the unit test still covers it, so it does not block. The Maestro e2e gate is still not run here.
