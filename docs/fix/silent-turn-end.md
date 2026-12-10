# fix/silent-turn-end — say "turn interrupted" when a daemon loss cuts a turn

> **Status:** implementation (APPROVED)
> **Branch:** `fix/silent-turn-end`
> **Type:** fix · **Size:** M · **Blast:** cross-module · **Suited:** a strong model executes (the reconnect path, client + tui); standard Review
> **Changelog:** `changelog.d/silent-turn-end.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-10*

**Problem (owner 2026-11-07, TODO.md `fix/silent-turn-end`).** When a pod daemon dies
mid-turn, the laptop reconnects and the new daemon has never heard of the session, so the
client recreates it from its history. The client fails the turn correctly, and the TUI
adds a `⚠` row for it. But that row is shown only on screen, not in the history. The
recreate's `history` activity then REPLACES the transcript and wipes the row. The TUI goes
idle (`Type a task or /command`) with nothing about the cut. The startup banner goes too,
which shows the whole transcript was replaced. This is not a regression: the 2026-11-07
investigation found the same on `main` and on `feat/session-log`.

**Owner-approved text** (TODO.md item): `⚠ Daemon lost: turn interrupted. Type to continue.`
with no `RpcError:` prefix.

**Out of scope** (owner Q2/Q3 of the investigation, separate tasks): auto-continue after a
recreate (`pod-turn-auto-continue`, TODO.md), and an "interrupted" marker in the history
for the model.

**Repro.** The in-process repro runs the real `App` over the real `createLocalRuntime` ↔
`RemoteClient` ↔ `Connection` stack, with a `SessionHost` that can be swapped out.
Round 1 is a `shell` call. In round 2 the model hangs. Then the host is replaced by an
empty `SessionHost` (a new resident) and the link is closed. Re-run on `main` 86465e17,
2026-12-10, with `bun .tentacle/tmp/silent-turn-end/repro-1210.ts <worktree root>`:

```ts
import { join } from "node:path";
const root = process.argv[2] ?? ".";
const m = (p: string) => import(join(root, p));
const { createElement: h } = await m("packages/tui/node_modules/react/index.js");
const { render } = await m("packages/tui/node_modules/ink-testing-library/build/index.js");
const { App } = await m("packages/tui/src/App.tsx");
const { Agent } = await m("packages/agent/src/index.ts");
const { PermissionBroker } = await m("packages/core/src/index.ts");
const { Connection, SessionHost } = await m("packages/daemon/src/index.ts");
const { ToolRegistry, shellTool } = await m("packages/tools/src/index.ts");
const { createChannelPair } = await m("packages/transport/src/index.ts");
const { createLocalRuntime } = await m("packages/cli/src/local-runtime.ts");
const { SessionSaver } = await m("packages/cli/src/session-saver.ts");
class Gated { // scripted model; "gate" = hang forever (the daemon dies here)
  id = "gated"; calls = 0; waiting = false;
  constructor(private script: any[][]) {}
  async *stream() {
    const steps = this.script[this.calls++] ?? [{ type: "done" }];
    for (const s of steps) {
      if (s === "gate") { this.waiting = true; await new Promise(() => {}); }
      await new Promise((r) => setTimeout(r, 0));
      yield s;
    }
  }
}
const toolCall = { type: "tool_call", toolCall: { id: "c1", name: "shell", arguments: '{"command":"ls"}' } };
const makeHost = (model: any) => new SessionHost({ defaultCwd: "/tmp/w", createAgent: () => {
  const permissions = new PermissionBroker();
  const agent = new Agent({ model, tools: new ToolRegistry().register(shellTool),
    env: { id: "e", exec: async () => ({ stdout: "TOOL-OUTPUT", stderr: "", exitCode: 0 }),
           readFile: async () => "", writeFile: async () => {} },
    requestPermission: async () => ({ allowed: true, scope: "once" }) });
  return { agent, permissions };
} });
const modelA = new Gated([[toolCall, { type: "done" }], ["gate"]]);
let host = makeHost(modelA); let last: any = null;
const connect = () => { const [d, c] = createChannelPair(); new Connection(d, host); last = c; return c; };
const notices: string[] = []; const broker = new PermissionBroker();
const runtime = await createLocalRuntime({ channel: connect(), channelFactory: async () => connect(),
  permissions: broker, saver: new SessionSaver({ write: async () => {}, remove: async () => {} } as any, () => {}),
  cwd: "/tmp/w", model: "m", resume: null,
  notify: (t: any) => notices.push(JSON.stringify(t)),
  onPeerError: (e: Error) => notices.push(`peerError: ${e.message}`) });
const app = render(h(App, { createSession: runtime.createSession, model: "m", cwd: "/tmp/w", permissions: broker }));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
await sleep(50); app.stdin.write("review the code"); await sleep(20); app.stdin.write("\r");
for (let i = 0; i < 300 && !modelA.waiting; i++) await sleep(10);
await sleep(50);
console.log("=== BEFORE KILL (model waiting:", modelA.waiting, ") ==="); console.log(app.lastFrame());
host = makeHost(new Gated([])); last?.close();   // kill + a new resident
await sleep(800);
console.log("=== AFTER KILL + RECREATE ==="); console.log(app.lastFrame());
console.log("=== notices ===", JSON.stringify(notices));
app.unmount(); process.exit(0);
```

Output (blank lines removed):

```
=== BEFORE KILL (model waiting: true ) ===
tentacle
m · /tmp/w
/help for commands
❯ review the code
● Bash ls 0.0s
⠋ Working… 0s · esc/ctrl+c to stop
──────────────────────────────────────────────────── m ─
❯  Queue a task…
────────────────────────────────────────────────────────
/tmp/w · ctx ░░░░░░░░░░ ~0% (~312/128k)   ⏵⏵ auto-accept off (shift+tab)
=== AFTER KILL + RECREATE ===
❯ review the code
❯ Ran 1 command
──────────────────────────────────────────────────── m ─
❯  Type a task or /command
────────────────────────────────────────────────────────
/tmp/w · ctx ░░░░░░░░░░ ~0% (~346/128k)   ⏵⏵ auto-accept off (shift+tab)
=== notices === []
```

It still reproduces. The banner is gone (the transcript was replaced), the prompt is idle,
and there is no line about the cut. In the 2026-11-07 investigation, dropping the one
`history` activity made the `⚠ … the daemon lost the session; the turn in flight was not
re-run` row appear. So the notice exists and the replace then overwrites it.

## Implementation

*— claude-opus-5-5, 2026-12-10*

### Load-bearing assumption

**After a recreate, the reset that replaces the transcript arrives straight after the
turn-loss signal. Both reach `RemoteSession` in that order, in one synchronous delivery.**
So the client can carry the fact "this reset follows a lost in-flight turn" from one output
to the next with no race.
- `client/src/session-reducer.ts:409-414`: `recreated` pushes `{kind:"turn_lost"}` and
  then `{kind:"reset", …, turn:null}`.
- `client/src/remote-client.ts:5160-5161`: `deliver` loops over `outs` in order and calls
  `entry.listener?.output(out)` synchronously for each one.
- `client/src/remote-session.ts:2649-2664`: `output` sends a `reset` to `onReset`.
  `turn_lost` is handled at `:2698-2729` (it fails the foreign turn and every sent
  active turn).

### Preconditions

- The replace is a `history` activity, raised when no live turn takes the snapshot
  (`remote-session.ts:2845-2853`, `!turn || turn.ended`). The turn that was just failed
  has `ended` set, so it goes this way.
- The TUI holds that history while its run is still in flight: `nextStep` returns `hold`
  for a non-compact history (`tui/src/turn-feed.ts:61-62`, `useSessionLink.ts:333-339`).
  The run's rejection then goes to `failTurn` (`useTurnDriver.ts:755-760`, the `⚠` row,
  `state.ts:510-522`). The run's finally then calls `drainHeld()` (`useTurnDriver.ts:829`),
  which applies the history. `historyAction(null)` returns `"replace"`
  (`turn-feed.ts:88-89`), so `resetHistory` wipes the row (`useSessionLink.ts:390-402`).
- A notice pushed in the replace's `.then` lands AFTER the replace. The `/clear` notice
  already uses this seam (`useSessionLink.ts:403-411`), so it is proven.
- The CLI's persisting `watch` wrapper passes a `history` activity through as it is
  (`cli/src/local-runtime.ts:1024-1027`, `listener(activity)`), so a new field survives.
- If a send-now typed while the link was down is waiting (`!lost.sent`,
  `remote-session.ts:2717-2721`), the reset goes into that live turn as a
  `history_reset` event instead (`remote-session.ts:2855-2869`). The TUI's pure reducer
  applies it with `resetHistory` (`tui/src/state.ts:998-999`). That would wipe the `⚠`
  row the same way.
- `SessionActivity` and `SessionEvent` are in-process TypeScript types, not wire schemas.
  The client declares them (`remote-session.ts:265-276`, `mapping.ts:36-50`) and the TUI
  mirrors them structurally (`turn-feed.ts:16-39`, `state.ts:908-913`). An optional field
  needs no protocol note and no persisted-format change. It touches no §7 invariant.

### Design

#### Orchestrator decisions

- **D1: the signal is an optional `lostTurn?: true` field, not a new `reason` value.**
  The field goes on the client's `history` activity and on the `history_reset` event.
  A new `reason: "recreated"` would widen a union that is mirrored in the mobile app
  (`apps/mobile/src/transcript.ts:89`, `apps/mobile/src/queue-trace.ts:91`), so mobile
  code would have to change. An optional field is additive: mobile ignores it, and it
  keeps `reason: null` (a replace) for every existing consumer. *Recommended → chosen.*
- **D2: the owner's text, as one warning notice:**
  `warning("Daemon lost: turn interrupted. Type to continue.")`. It replaces the raw
  `The model returned an error · the daemon lost the session…` row, which the replace
  already wipes. Nothing is added to it: there is one line for the event. The notice
  renderer draws the `⚠` glyph; the executor checks it in the frame.
- **D3: both paths are covered.** These are the held `history` path (the repro) and the
  in-turn `history_reset` path (a waiting send-now). The second path is rare, but it is
  the same bug, and it costs one branch in a pure reducer.
- **D4: the rejected alternative is reordering the reducer** (`reset` before `turn_lost`).
  It breaks the order pinned by the reducer's tests and the queue's push-then-fail
  delivery. Not done.
- **D5: mobile is out of scope.** The phone talks to a persisting `serve` daemon, which
  reloads its sessions instead of recreating them. Phone/Mac parity for this case is a
  possible follow-up, and Review proposes it to the owner (new TODO items need the
  owner's yes). None of D1–D5 weakens a §7 trust rule, so this plan is **APPROVED**.

#### Mechanism

1. **client `remote-session.ts`.** A private flag `lostInFlight` is set in the
   `turn_lost` case whenever it calls `this.fail(...)` on a foreign or active turn. It is
   set before the `!lost.sent` early return can skip it. `onReset` reads the flag and
   clears it **at the top**, on every path, including the `context_reset` early return.
   That way a stale flag can never mark a later, unrelated reset. When the flag was set:
   - the `history` raise (`:2847`) adds `lostTurn: true`;
   - the in-turn `history_reset` push (`:2865`) adds `lostTurn: true`.
   The type at `:265-276` gets an optional `readonly lostTurn?: true`, and so does
   `mapping.ts`'s `history_reset` (`:41-49`).
2. **tui `state.ts` (pure).** Add `export const TURN_LOST_NOTICE = warning("Daemon lost:
   turn interrupted. Type to continue.")` next to `TURN_FAILED_HEADLINE` (`:506`). Its
   home is `state.ts` because `turn-feed.ts` already imports from `state.ts`. The
   `history_reset` mirror type (`:912`) gets `lostTurn?: true`. At `:998`, when
   `event.lostTurn` is set, `resetHistory` runs and then the notice item is appended
   (`append(items, noticeItemOf(TURN_LOST_NOTICE))`, the same helpers `failTurn` uses).
3. **tui `turn-feed.ts` (pure).** The mirror type (`:30-35`) gets `lostTurn?: true`. A new
   `historyNotice({ reason, lostTurn, ownClear }): Notice | null` decides what follows a
   replace: `TURN_LOST_NOTICE` when `lostTurn`; else `CLEARED_NOTICE` or
   `CLEARED_ELSEWHERE_NOTICE` for a clear (this moves the inline choice at
   `useSessionLink.ts:410` into the pure module); else `null`. The two clear notices are
   imported from `clear-command.ts`, which imports only `@tentacle/core`
   (`clear-command.ts:1`), so there is no import cycle.
4. **tui `useSessionLink.ts` (component).** In the replace's `.then`
   (`:403-411`), the `if (cleared) pushNotice(...)` becomes
   `const n = historyNotice({...}); if (n) pushNotice(n);`. Only the call changes.

### Files

In dependency order:
1. `packages/client/src/mapping.ts`: optional `lostTurn` on `history_reset`.
2. `packages/client/src/remote-session.ts`: the activity type, the `lostInFlight` flag
   (set in `turn_lost`, read and cleared in `onReset`), and the two outputs that carry it.
3. `packages/tui/src/state.ts`: `TURN_LOST_NOTICE`, the mirror type, and the
   `history_reset` branch.
4. `packages/tui/src/turn-feed.ts`: the mirror type and `historyNotice`.
5. `packages/tui/src/useSessionLink.ts`: call `historyNotice` in the replace's `.then`.
6. Tests (below), plus `changelog.d/silent-turn-end.fixed.md`:
   `- **A lost daemon no longer ends a turn silently.** When a pod daemon dies mid-turn and the session is restored, the TUI now says "Daemon lost: turn interrupted. Type to continue." under the restored transcript.`

### Failure modes

- **Recreate with no turn in flight** (idle). `turn_lost` fails nothing, so the flag stays
  false and there is no notice. Lost *finished* turns already have their own notice
  (`local-runtime.ts` `onHistoryLost`). A test pins this.
- **Recreate while only an unsent prompt is pending.** The loop returns before any
  `fail`, so there is no flag. Nothing was lost, and the prompt goes to the new session.
- **Lost turn plus a waiting send-now.** The reset goes in-turn and carries `lostTurn` on
  `history_reset` (D3). The pure reducer appends the notice after the reset. A state unit
  test pins this.
- **A foreign turn lost** (another device's turn shown here). It is failed too, so it gets
  the same notice. That is correct: the screen showed it running.
- **A stale flag.** It is cleared at the top of every `onReset`, and `recreated` always
  pushes its reset straight after `turn_lost` (`session-reducer.ts:412-413`). It cannot
  leak to a later resync.
- **No watcher yet.** `raise` keeps only the newest unwatched `history`
  (`remote-session.ts:1131-1134`), so a later history would drop the flag. The TUI watches
  from mount, so this only matters to a frontend that never watches. Accepted and
  documented.
- **Link drops again before the drain.** The held activity keeps its field. A second
  recreate sets the flag again if a turn was lost again. Each replace says it at most once.
- **Version skew.** None: this is an in-process type with no wire or disk change.

### Tests

Each test goes red on `main` first (§9). Use `until` from
`packages/client/test/support/fakes.ts` and no fixed sleeps.
1. **client** `packages/client/test/reattach.test.ts`, beside the
   `UnknownSession` test at `:522`. `session.watch` collects activities. After the kill
   and recreate, there is exactly one `history` activity and it has `lostTurn: true`.
   Negative case: the same setup with no turn in flight (the R7 "NOT shared is still
   recreated" shape, `:580`) gives no `lostTurn`. Red: the field is absent today.
2. **tui** `packages/tui/test/turn-feed.test.ts`: the `historyNotice` cases are `lostTurn`
   → `TURN_LOST_NOTICE`; own clear → `CLEARED_NOTICE`; other clear →
   `CLEARED_ELSEWHERE_NOTICE`; `null` reason with no `lostTurn` → `null`.
3. **tui** `packages/tui/test/state.test.ts`:
   `history_reset{lostTurn:true}` gives the reset messages' items followed by one warning
   item with the text. Without `lostTurn`, there is no extra item.
4. **tui end-to-end** `packages/tui/test/silent-turn-end.test.tsx`: the Repro's shape,
   using the `createLocalRuntime` pattern of `packages/tui/test/clear-resume.test.tsx:16-21`.
   After the kill, poll until the frame contains
   `Daemon lost: turn interrupted. Type to continue.` Then assert three things: the frame
   does not contain `RpcError`; the notice sits BELOW `Ran 1 command` (string index); and
   the prompt is idle (`Type a task`). Red on `main` (see the Repro output).
5. **Mutations** (record them in Execution): remove the `pushNotice` call → 4 goes red;
   stop clearing the flag in `onReset` → add an assertion that a second, idle recreate
   right after carries no `lostTurn`, and confirm it goes red.

## Execution

*— claude-opus-5-5, 2026-12-10*

**Load-bearing check re-run first: holds.** `session-reducer.ts:409-414` still pushes
`turn_lost` then `reset`; `remote-client.ts` `deliver` calls `listener.output` per output in
order; `remote-session.ts` `output` routes both synchronously. The Repro, re-run on this
branch's base (15d05690) before any edit, gives the same idle frame with no line about the
cut and `notices === []`.

**As built, in the plan's order:**
1. `client/src/mapping.ts:50-51` — optional `lostTurn?: true` on `history_reset`.
2. `client/src/remote-session.ts` — `lostTurn?: true` on the `history` activity (`:276-281`);
   private `lostInFlight` (`:459-464`); set right before each `this.fail(...)` of the
   `turn_lost` case (foreign `:2717`, active/sent `:2733`); read and cleared at the top of
   `onReset` (`:2835-2836`, before the `context_reset` early return); spread on the
   `history` raise (`:2868`) and the in-turn `history_reset` push (`:2886`).
3. `tui/src/state.ts` — `TURN_LOST_NOTICE` (`:509-515`); the mirror type (`:919-924`); the
   `history_reset` branch appends `noticeItemOf(TURN_LOST_NOTICE)` after `resetHistory`
   when `lostTurn` (`:1011-1014`).
4. `tui/src/turn-feed.ts` — mirror type (`:36-37`); `historyNotice` (`:100-120`). It now
   value-imports `TURN_LOST_NOTICE` from `state.ts` and the two clear notices from
   `clear-command.ts` (no cycle: neither imports `turn-feed.ts`).
5. `tui/src/useSessionLink.ts:405-413` — the replace's `.then` calls `historyNotice`; the
   now-unused `clear-command.ts` import is dropped.
6. `changelog.d/silent-turn-end.fixed.md` (the plan's bullet).

**Drift from the plan:** none in production code. In the end-to-end test, two pacing
details the plan did not name: (a) before typing it waits (`until`) for Ink's `readable`
stdin listener, the observable "keys are read" condition; (b) a fixed 50 ms between the
typed text and Enter — input pacing as in `clear-resume.test.tsx` `type()`, not a sync
point (every assertion still polls with `until`). Observed: an Enter written right after
the text was already on screen cleared the input and started NO turn (no user row, model
never called). Out of scope here and **unverified as a product bug** (it may be the test
stdin delivering both in one read); verify by typing a prompt and Enter in one write into a
real pty.

**Tests (red → green):**
- `client/test/reattach.test.ts` "a recreate that lost a turn in flight marks its history
  `lostTurn`; a later idle recreate does not" — red with the field never emitted (the
  `main` behaviour: `const lostTurn = false`): `Expected [true] / Received [undefined]`
  at `:580`. Green after.
- `tui/test/turn-feed.test.ts` "historyNotice …" — four cases + the exact notice.
- `tui/test/state.test.ts` "history_reset after a lost turn appends one 'turn
  interrupted' warning …" — reset items unchanged, plus exactly one `warn` item.
- `tui/test/silent-turn-end.test.tsx` — the Repro's shape over the real stack: the notice
  appears, no `RpcError`, it sits below `Ran 1 command`, once, prompt idle. Red with the
  client field disabled (`main`-equivalent): `until: timed out … includes(NOTICE)`.

**Mutations (each reverted, then green again):**
| mutation | test | result |
|---|---|---|
| `onReset` never emits `lostTurn` (`main`-equivalent) | reattach | red: `[true]` vs `[undefined]` |
| `onReset` does not clear `lostInFlight` | reattach (2nd, idle recreate) | red: `[undefined]` vs `[true]` at `:585` |
| `pushNotice` in the replace's `.then` disabled | silent-turn-end.test.tsx | red: `until: timed out … includes(NOTICE)` |
| client field disabled | silent-turn-end.test.tsx | red: same |
| `historyNotice` ignores `lostTurn` | turn-feed | red: `toBe` |
| `history_reset` branch ignores `lostTurn` | state | red: `toEqual` |

**Narrow gate:** 21 covering files (reattach, reattach.e2e, clear-race, send-now,
context-reset, foreign-turns, snapshot-times, and the TUI app/clear/state/turn-feed/
send-now/session-link files plus the new one): `457 pass, 0 fail`. `biome check` on the 9
changed files: clean. Full `bun run check` is the orchestrator's gate.

### Fix round 1

*— claude-opus-5-5, 2026-12-10*

**Review #1 (HIGH, gate red on the notice wording): FIXED with the Review's option (a).**
`TURN_LOST_NOTICE` (`packages/tui/src/state.ts:514-516`) is now
`warning("Connection lost: turn interrupted, type to continue")`. There is no full stop
and no machinery noun, so it follows the owner's later writing rules
(docs/eval/notices-audit.md §3, enforced by `notice-wording.test.ts`). It keeps D2's
meaning and stays one line. **Drift from D2:** the exact text differs from the 2026-11-07
owner-approved text. If the owner wants the original text back, option (b) is a per-line
exemption in the wording test. The same string was updated in `state.test.ts:403`,
`turn-feed.test.ts:78`, `silent-turn-end.test.tsx:34` and the changelog fragment. It
doesn't collide with the dedupe headline `CONNECTION_DROPPED_HEADLINE` ("Connection to the
model dropped").

- **Red** (before the edit): `notice-wording.test.ts` gives `4 pass, 2 fail`: `state.ts:514 Daemon
  lost: turn interrupted. Type to continue.` fails "no full stop" and "no machinery noun".
- **Green:** notice-wording + state + turn-feed + silent-turn-end gives `57 pass, 0 fail`.
  `biome check` on the 4 touched TS files is clean.
- **Mutation** (the old text restored in `state.ts` only, then reverted): notice-wording
  + turn-feed gives `26 pass, 3 fail` (the two wording rules + `historyNotice`'s exact
  notice). After the revert, the 4 files give `57 pass, 0 fail` again.

## Review

*— claude-opus-5-5, 2026-12-10* (fresh context; same model as the plan's author, a different model from the executor)

**Verdict: REQUEST-CHANGES.**

1. **HIGH: the gate is red.** `packages/tui/src/state.ts:514`, `TURN_LOST_NOTICE`, breaks
   `packages/tui/test/notice-wording.test.ts` (two deterministic fails: it ends with a full
   stop, and it contains the machinery noun "daemon"). `ALLOW` there works per file, so one
   line in `state.ts` can't be exempted. The owner-approved text conflicts with the owner's
   writing rules (docs/eval/notices-audit.md §3), so the owner has to choose: (a) reword, e.g.
   `Connection lost: turn interrupted, type to continue` (recommended), or (b) add a
   per-line exemption to the wording test. The executor only ran a narrow gate, so this was
   missed.

**Gate:** `bun run test`: 26524 pass, 24 skip, 3–6 fail. Two of the fails are #1. The others
are 5 s timeouts under load in cli main, mcp and discovery. They change between runs and pass
in isolation, and they aren't caused by this diff. `bun run lint`: clean. `bun run typecheck`:
clean. The touched files: 182 pass.

**Mutations** (all reverted; `git status` clean afterwards). Not clearing `lostInFlight` in
`onReset` turned the reattach test red. `historyNotice` ignoring `lostTurn` turned the
turn-feed test and the e2e test red. Dropping the `state.ts` `lostTurn` branch turned the state
test red.

**Premises:** `session-reducer.ts:409-414` (turn_lost → reset) TRUE. `deliver` in order TRUE.
`onReset` clears the flag at the top TRUE. The held history is drained after `failTurn`
TRUE (the e2e test confirms it).

**Attacks tried:**
- A second `turn_lost` emitter, `remote-client.ts:4985` (a racing device recreated first).
  It is followed by an ASYNC resync, not a synchronous reset, so the load-bearing assumption
  is incomplete. The next reset is still that resync, so the notice is correct (low).
- D3, a send-now waiting behind a lost turn: `settleSendNow` runs in the run's `finally`, after
  `failTurn`, so the notice lands below the reset. Holds.
- The `!lost.sent` early return after an earlier sent turn was failed: the flag stays set.
  Holds.
- Privacy scan of the diff: clean.

**Executor:** production code matches the plan exactly, and the tests are non-vacuous. The
executor skipped the full gate, which is where #1 shows up.

### Round 2

*— claude-opus-5-5, 2026-12-10* (fresh context; same model as the plan's author, a different model from the executor)

**Verdict: PASS.**

- **#1 FIXED** (`bd4e1855`). `TURN_LOST_NOTICE` (`packages/tui/src/state.ts:514-516`) is
  now `Connection lost: turn interrupted, type to continue`, the Review's option (a). The
  same string was updated in the 3 tests and the changelog fragment.
- **Mutation:** with the old text put back in `state.ts`, 4 tests fail: 2 in the wording
  test, `historyNotice`, and the state test. Reverted afterwards; `git status` is clean.
- **Gate:** `bun run test` gives 26527 pass, 24 skip, 0 fail. `bun run lint`: clean.
  `bun run typecheck`: clean.
- **Regressions:** none. The diff changes only text.
- **Low, for the owner:** the shown text no longer matches the text the owner approved on
  2026-11-07 (Execution says so). The owner should confirm the new wording before release.
  Reverting is a one-line change.
