# feat/auto-title-default — Model-written titles on by default

> **Status:** implementation **APPROVED** (details delegated by the owner, 2026-12-02)
> **Branch:** `feat/auto-title-default`
> **Type:** feat · **Size:** M (TODO said S; the cross-session rule adds one small module) · **Blast:** cross-module · **Suited:** any executor + fresh-context Review
> **Changelog:** `changelog.d/auto-title-default.changed.md`

## Context

*— claude-opus-5-5, 2026-12-02*

Today a session is named after its first message. The setting `model.autoTitle`
makes a model write a short title instead, but it is off by default
(`packages/config/src/defaults.ts:65`). On 2026-12-02 the owner said «sì» to
turning it on by default. This replaces the owner's 2026-10-24 "default off"
decision (`docs/feat/session-titles.md:1205-1210`).

The owner's conditions:

1. The title call starts after the first exchange ends, has a tiny output limit,
   and never delays a real turn. A new prompt always wins.
2. If the call fails or times out, the title stays the first message. It is never
   empty, and the user never sees an error.
3. A title the user chose is never replaced.
4. Benchmarks pin the setting off.
5. On pods (`run`/`attach`), the laptop's value decides.

**What already works and what is missing** (read in the code, not run):

| Condition | Today | Missing |
|---|---|---|
| 1. Starts after the turn | Yes: `finishTurn` schedules it (`hosted-session.ts:4689`, `:5392`) | — |
| 1. A new prompt wins | Only within the **same** session: prompt `:3973`, send-now `:4157`, compaction `:5578` | A prompt in **another** session of the same daemon does not cancel it |
| 1. Tiny limit | 256 tokens (`session-title.ts`, `TITLE_MAX_TOKENS`) | Smaller limit, reasoning off |
| 2. Fallback | Yes (`hosted-session.ts:5435`; test D5) | Failures are logged as `error: …` |
| 3. User title kept | Yes (`applyGenerated`; tests D4) | — |
| 4. Bench | No bench config in this repo | Pin the phone e2e config; list the external pin |
| 5. Laptop decides | Yes (`carried-settings.ts:58`, `:311`; `remote-client.ts:5485`) | — |

**Repro (not run by the planner; first executor step).** In one `SessionHost`,
hang the title call of session A, then prompt session B. Expected today: A's
title signal is **not** aborted. This is test T1 below, shown red. Paste the
output here.

## Implementation

*— claude-opus-5-5, 2026-12-02*

#### Orchestrator decisions

- **OD1. A turn in any session of the daemon cancels title calls.** One local
  server often serves every session, so a per-session rule is not enough.
- **OD2. Output limit 64 tokens, with `reasoning: "off"`.** A title needs about
  10–30 tokens. Models that ignore the switch may use up the 64 tokens thinking.
  Those sessions keep the first message as title.
- **OD3. At most one title call at a time per daemon.** Otherwise calls queue on
  a one-request server and time out while waiting.
- **OD4. Only sessions that had a turn in this process are titled.** Otherwise,
  turning the default on would send one call for every old session at start-up.
- **OD5. Title failures leave the turn-error channel** and get their own
  optional one. The worker writes it to its log file, `serve` to its daemon log
  as a notice (not an `error:` line), and a pod omits it.
- **OD6. The phone e2e config pins `autoTitle: false`.** Its mock model answers
  a script, and its flows may read the title.

No choice here weakens an AGENTS §7 trust rule. The laptop still decides. With
titles on, a pod can mark a call as a title call, but it could already run any
request on the main model (`session-titles.md:1255-1261`). It reaches
`titleModel` only if the user set one. **APPROVED.**

### Load-bearing assumption

**Cancelling is immediate, and it happens before the turn's own model call.**
In `prompt`, `abortTitle()` (`hosted-session.ts:3973`) runs before
`session.send` (`:3999` area), with no `await` between. Existing test D3
(`packages/daemon/test/session-titles.test.ts:282`) pins the order
`turn, title, title-aborted, turn`. The plan calls the same abort on every
session of the host, at the same point.

### Preconditions

- All slot takers are known: `this.controller = …` is set at
  `hosted-session.ts:1629` (resumed turn), `:3975` (prompt), `:4182` (send-now)
  and `:5580` (compaction). Wakes and scheduled wakes go through `prompt`
  (`:4747`, `:5185`).
- One `SessionHost` holds every session of a process (`session-host.ts:739`).
  Production hosts: `worker.ts:183`, `serve.ts:899`, `serve.ts:1619` (pod).
- Over a pod tunnel, an abort is forwarded to the laptop
  (`daemon/src/proxy-model.ts:253-279`) and `reasoning` crosses the wire
  (`:113`). No protocol change.
- `reasoning: "off"` is safe on servers that refuse it: one retry without it
  (`providers/src/openai-provider.ts:481-494`).
- A one-shot run (`tentacle "<prompt>"`, `main.ts:3392`) and the plain REPL
  (`main.ts:2971`) use only the agent, not the title model. They make no title
  call.
- The default flows from one constant: `resolve.ts:754`, `key-docs.ts:229` and
  the template (`defaults.ts:285`).

### Design

**1. Flip the default.** `DEFAULT_AUTO_TITLE = true`. `applyCarried`'s `absent`
and no-settings cases stay `false`: a pod never turns titles on by itself.

**2. Add `TitleGate`** (`packages/daemon/src/title-gate.ts`, no I/O). Each
`SessionHost` owns one and hands it to its sessions through `SessionTitling`. A
session built without one gets its own.

| Method | What it does |
|---|---|
| `join(member)` | Registers a session; returns `leave()` |
| `takeSlot()` | Aborts every member's title call, synchronously |
| `free()` | True if no member is running a turn and no title call is in flight |
| `wake()` | On the next macrotask (one timer): if `free()`, starts the first waiting member's call |

A member exposes `running`, `titling`, `titleWanted`, `abortTitle()` and
`startTitle()`.

**3. Wire `HostedSession`.**

- At the four slot takers, call `gate.takeSlot()`.
- `kickTitle` sets `titleWanted = true` if this session may get a title, then
  always calls `gate.wake()`. The always matters: B's turn end must also restart
  A's cancelled call. It replaces the per-session `titleKick` timer.
- An **aborted** call stays wanted. A success or failure clears it, so a failure
  is retried only after the session's own next turn, as today.
- When a call settles on its own, call `gate.wake()` so the next session goes.
- `rename` and `clear` set `titleWanted = false`. `close` leaves the gate, then
  calls `wake()`.
- The existing re-checks (`running`, `mayGenerate`) stay, inside `startTitle`.

**4. Request.** `TITLE_MAX_TOKENS = 64`, plus `reasoning: "off"`. The 30 s
timeout stays.

**5. Errors.** Add optional `onTitleError` next to `onTurnError` (OD5).

**6. Bench pin (not in this repo; the orchestrator does it).** In
`harness-compare`, set `"model": { "autoTitle": false }` in the `config.jsonc`
of each config dir a tentacle arm runs with. Include profiles and generated
configs. One-shot arms make no title call, but pin them too.

### Files

1. `packages/config/src/defaults.ts` — constant, its comment, and the template
   comment ("On by default…").
2. `packages/config/src/schema.ts:40-46` — "Default false" becomes "Default true".
3. `packages/config/src/key-docs.ts:223` — details: "On by default: one small
   model call per session, after the first exchange, cancelled when a turn
   starts. `false`: the title is the first user message." Example `"false"`.
4. `packages/daemon/src/title-gate.ts` — new.
5. `packages/daemon/src/session-title.ts` — limit, reasoning.
6. `packages/daemon/src/hosted-session.ts`, `session-host.ts` — wiring,
   `onTitleError`.
7. `packages/cli/src/worker.ts`, `serve.ts` — `onTitleError`.
8. `packages/cli/src/wiring.ts:1711` — drop "opt-in" from the comment.
9. `apps/mobile/e2e/run.ts:276` — pin off.
10. `docs/guide/configuration.md` — run `bun run docs:config`, never by hand.
11. `docs/feat/session-titles.md` — one line at `:1205`: superseded by this doc.
12. `changelog.d/auto-title-default.changed.md`:
    `- **Sessions get a short model-written title by default.** Turn it off with "autoTitle": false under "model".`

`README.md` has no mention of titles (checked with `rg`).

### Failure modes

| Case | What happens |
|---|---|
| Prompt, send-now, wake or compaction in any session | Title call aborted first; retried after the next turn end in the daemon |
| Daemon always busy | Title stays the first message until a quiet moment |
| Error, timeout, empty answer | First message stays; logged quietly; at most 2 tries |
| Model ignores `reasoning: "off"` | May use up 64 tokens; first message stays |
| Server rejects `max_tokens` | Counted as a failure; first message stays |
| Provider ignores the abort | Its late answer is dropped, as today |
| Session closed while others wait | `leave()` then `wake()`: the others continue |
| Daemon restart with many old sessions | No calls until a session has a turn (OD4) |
| Old session continued after the upgrade | Gets a model title after its next turn |
| Laptop off, pod on | Refused on the laptop, as today |

**Known limits, accepted:**

- **Other processes.** Two tentacle processes on one local server do not see
  each other, so a title call in one can briefly delay a turn in the other.
- **Background sub-agents and workflows** are not turns, so they do not cancel a
  title call.
- **Prompt cache.** On a one-slot local server, the title call may push the
  conversation out of the server's cache, so the next turn rereads its prompt.
  **Not measured.** To check: on the local llama.cpp, compare the prompt time of
  turn 2 with titles on and off. If it is clearly slower, open a follow-up.

### Tests

Each is shown red first. Use the fakes in `session-titles.test.ts`
(`TitleModel`, `GatedTurnModel`, `order`). Wait on conditions, never on fixed
sleeps.

| # | Test | Mutation that must turn it red |
|---|---|---|
| T1 | A's title hangs; B prompts: A's signal is aborted synchronously, and the order is `title, title-aborted, turn` | `takeSlot` aborts only its own session |
| T2 | B running when A's turn ends: no title call until B ends, then one | `free()` ignores other sessions |
| T3 | After T1, B's end retries A's title, with no error logged | `kickTitle` skips `wake()` when B is already titled |
| T4 | Two sessions want titles: never two calls at once | `free()` ignores `titling` |
| T5 | Three reloaded sessions, a turn in one: exactly one title call | `titleWanted` starts true |
| T6 | A closes mid-turn while B waits: B still gets its title | `close` skips `wake()` |
| T7 | Title failure reaches `onTitleError`, never `onTurnError`; no `error` update reaches a client (extends D5) | Report through `onTurnError` |
| T8 | `titleRequest`: `maxTokens` 64, `reasoning` `"off"` (updates `session-title.test.ts:65`) | Old values |
| T9 | Config: unset is true, `false` stays false, the template shows `true` (updates `title-model.test.ts:38,48`) | Old default |
| T10 | Pod: no settings, or settings without the key, is still off (`carried-settings.test.ts:468`; keep) | Remove `absent` |
| T11 | e2e config has `autoTitle: false` (`e2e-preflight.test.ts`) | Remove the pin |

Keep D1–D8 and F2 green: D4 is condition 3; D3 and F2 are condition 1 within
one session. D5 moves to `onTitleError`.

**Expected fallout.** `wiring.test.ts:817` assumes the default is off, so set
`autoTitle: false` there explicitly. The planner could not run the suite with
the default flipped. The executor flips it first, runs `bun run test`, and lists
every new failure in Execution. Fix a test that counts model calls by pinning
the setting off, not by loosening its assertion.

## Execution

*— claude-sonnet-5-5, 2026-12-02*

**Load-bearing check, re-run first.** `bun test packages/daemon/test/session-titles.test.ts`
on the branch base: **18 pass, 0 fail** — D3 still pins `turn, title, title-aborted, turn`,
i.e. the abort is synchronous and precedes the turn's own model call.

**As built, in order** (each slice: test written first, shown RED on the property, then green)

1. `packages/daemon/src/title-gate.ts` (new, no I/O): `join`/`leave`, `takeSlot` (aborts
   every member, synchronously, keeping their wish), `free`, `wake` (ONE 0-ms timer, re-reads
   the live state, starts the first waiting member only when free). Its unit test
   `packages/daemon/test/title-gate.test.ts` (7 tests) went in first: RED as
   `Cannot find module '../src/title-gate.ts'` — the feat's missing capability.
2. `session-title.ts`: `TITLE_MAX_TOKENS = 64` and `reasoning: "off"` (T8 RED:
   `Expected: 64, Received: 256`).
3. `defaults.ts` (`DEFAULT_AUTO_TITLE = true` + the template comment), `schema.ts`,
   `key-docs.ts` details/example (T9 RED: `Expected: true, Received: false`, and the
   template lacked `// "autoTitle": true`). `docs/guide/configuration.md` regenerated with
   `bun run docs:config` (never by hand).
4. `hosted-session.ts`: `wantsTitle` + `titling`/`titleWanted` getters, `startTitle`,
   `kickTitle` (sets the wish, then ALWAYS `gate.wake()`), `gate.takeSlot()` at all four slot
   takers (prompt, send-now successor, compaction, a reload's resumed turn), `gate.wake()` on
   every settle, `rename`/`clear` drop the wish, `close` leaves the gate then wakes, and
   `onTitleError`/`reportTitleError`. `session-host.ts`: ONE `TitleGate` per host (passed
   through `SessionTitling.gate`) and `onTitleError` from its opts.
5. `worker.ts` → `logDaemonError`; `serve.ts` (`startDaemon`) → `onNotice("title: …")`, never
   `onError`; the pod daemon deliberately passes no `onTitleError` (OD5); `wiring.ts` comment.
6. `apps/mobile/e2e/run.ts`: `model.autoTitle: false` in the harness `config.jsonc` (OD6),
   with its assertion in `e2e-preflight.test.ts`.
7. `docs/feat/session-titles.md`: the 2026-10-24 "default off" decision marked superseded.
8. `changelog.d/auto-title-default.changed.md`.

**Tests added** (all in `session-titles.test.ts` unless noted): T1 (cross-session abort, order
`turn, title, title-aborted, turn`), T2 (nothing starts while another session's turn runs),
T3 (a titled session's turn end still retries the other's aborted call), T5 (three reloaded
sessions: no call until one has a turn, then exactly one), T6 (a session closing mid-turn lets
the waiter's call run), T7 (`onTitleError` only — `onTurnError` empty, no `turn_end.error`),
plus the gate's own T4 (never two calls at once) and single-timer / leave-then-wake cases. D5
moved to `onTitleError`; D1–D8 and F2 stay green.

**Drift from the Implementation (and why)**

- **T4 is a unit test of `TitleGate`**, not a session-level one. Two real sessions cannot be
  made to race a wake deterministically: a turn start aborts the other's call by design, so
  two "waiting" sessions can only arise from two turn ends, which happen after an await. The
  property `free()` enforces is proved directly on the pure module with fake members.
- **`startTitle` does not clear the wish when it STARTS**, only when it declines; the plan's
  "an aborted call stays wanted" needs that (cleared on a settle, a rename, a clear).
- **`rename`/`clear` also `gate.wake()`** (the plan lists a wake only for `close`): both abort
  this session's call without taking the slot, so a member waiting for quiet would otherwise
  stall until the next turn end.
- **`abortTitle()` is now public** — it must satisfy `TitleGateMember`.
- **Test-fake additions** in `session-titles.test.ts`: `GatedTurnModel.held` (a real sync
  point: the gated call reached its hold) and `gatedDone`. Without `gatedDone` the fake re-hit
  its gate on every later call (a held call never increments `calls`), which held the second
  session's turn too.
- **Predicted fallout, one file more than the plan's**: `wiring.test.ts`'s "off" test now pins
  `autoTitle: false` explicitly; `serve-autowake.test.ts` (both configs) and
  `connect-model-error.test.ts` (`bodies.length` 2 → 3) count model requests, so they are
  pinned off too — the assertions were not loosened.

**Mutations (pasted; each reverted immediately, tree checked)**

```
M1 takeSlot aborts nobody:                          RED   (T1)
M2 free() ignores a running member (any session):    RED   (T2)
M4 free() ignores an in-flight call:                 RED   (title-gate: "free: false while any
                                                            member runs a turn or has a call in flight")
M3 kickTitle wakes only if it wants a title itself:  RED   (T3)
M5 a restored session is titled with no turn:        RED   (T5)
M6 close leaves the gate without a wake:             GREEN — not caught (see below)
M7 a title failure goes through onTurnError:         RED   (T7)
```

- **T5 is green before the change** (OD4 already held), so its non-vacuity comes from M5.
- **M6 is not caught, and cannot be**: `close()` calls `finishTurn` for a turn in flight, and
  `finishTurn` → `kickTitle` → `gate.wake()`. A session closing with NO turn in flight is not
  holding the slot, so no waiter can be blocked by it. The close's own `wake()` is kept as
  belt-and-braces with the intent stated, not as the only path.
- **T10** (pod: no settings / no key → still off) and **T9** (unset is true, `false` stays
  false) stay as they were; **T8**'s red is `Expected: 64, Received: 256`, **T9**'s is
  `Expected: true, Received: false`.

**Gate status.** Not run here (the orchestrator's script runs it). Targeted:
`bun test packages/daemon packages/config packages/cli/test/{wiring,carried-settings,serve-autowake,connect-model-error}.test.ts`
→ **2953 pass, 1 skip (the opt-in one), 0 fail**. `bunx biome check` on every changed file:
clean.

**Unverified, with how to verify**

- `apps/mobile/test/e2e-preflight.test.ts` cannot run in this worktree — `apps/mobile` has no
  `node_modules` (`Cannot find module '@tentacle/client'` from `apps/mobile/e2e/run.ts`), a
  pre-existing environment gap, not this change. The pin and its assertion are in place;
  verify on a checkout where `apps/mobile` is installed.
- `packages/cli/test/ps-cmd.test.ts`: 3 failures (`ps gathers the tty and the paired names`),
  **pre-existing and unrelated** — they fail standalone, and that file touches nothing here
  (presence/tty listing: no config load, no model call). Root cause found and fixed in the
  gate round below: the tests pinned a made-up pid that the real process table must hold.
- The bench pin (Design 6, `harness-compare`) is outside this repo — the orchestrator's.
- The prompt-cache cost on a one-slot local server is not measured (the plan's accepted limit).

### Fix round 1

*— claude-sonnet-5-5, 2026-12-02*

All four MEDIUM findings FIXED. Two production changes, no drift:

1. **`title-gate.ts:79-91` — `wake()` moves on after a DECLINE.** It called one
   waiting member and returned unconditionally; now it returns only when that
   member actually STARTED (`member.titling`), else continues in the same
   macrotask. Fixes findings 1 (S1/S3: `startTitle` clears the wish and returns
   without a `wake()`) and, with 2, finding 2.
2. **`hosted-session.ts:5491-5495` — `generateTitle`'s early return drops the
   wish.** `mayGenerate` cannot see the model, so `startTitle` accepted a session
   whose `titleModel` a settings sync had removed; the call returned kept the
   wish, standing first in the queue forever (S2). The wish is cleared there.

Deliberately NOT changed: `swapAgent`. Clearing the wish on the swap itself is
redundant — the gate's own pass reaches the same early return on the next wake —
and a mutation removing it changes no test. `startTitle`'s existing decline path
(`mayGenerate` false) already cleared the wish; only the queue was stranded.

**Red → green (fixes).** Reviewer's repro
(`.tentacle/tmp/auto-title-default/stall.test.ts`, copied to
`.tentacle/tmp/auto-title-default/fix1/`): on the tree the reviewer measured
(both fixes reverted) `2 pass / 3 fail` (S1-cancel, S2, S3); with the fixes in
`5 pass / 0 fail`. In the suite, three new tests are the per-fix red — `F1`
(cap ⇒ decline), `F2` (model taken away) and the pure gate test `a member that
declines passes the run to the next waiting one` (`38 pass / 3 fail` under the
first mutation, `41 pass / 0 fail` with both fixes).

**Finding 3 — the other three slot takers (cross-session, added).** `F3` ×3
(`session-titles.test.ts`): a send-now (`:4186`), a compaction (`:5644`) and a
resumed turn (`:1654`, a real suspended-on-its-own-ask record through
`host.restore`, which needs a persisting host for `restored` to be passed). Each
asserts the OTHER session's `signal.aborted` synchronously, inside the call.

**Finding 4 — the four "next session goes" wakes (added).** `F4` ×4: hold A's
turn, let B's turn end, release A — A is first in join order and is picked; the
success, the failure, the rename (A's own call aborted by the rename) and the
close (A closing while its title call runs, S4) each must let B go.

| Mutation (re-verified in this round) | Result |
|---|---|
| `wake()` returns after one `startTitle` again (loop reverted) | caught — `F1`, `F2`, the pure gate test: **38 pass / 3 fail** |
| drop `wantsTitle = false` in `generateTitle`'s early return | caught — `F2` (`a.titleWanted` still true): **40 pass / 1 fail** |
| `gate.takeSlot()` → `this.abortTitle()` at `:1654`, `:4186`, `:5644` | caught — the three `F3` tests: **30 pass / 3 fail** |
| remove the `gate.wake()` after a success (`:5547` only) | caught — `F4` success: **32 pass / 1 fail** |
| remove it after a failure (`:5538`) and an unusable reply (`:5543`) | caught — `F4` failure: **1 fail** |
| remove it after a rename (`:5586`) and a close (`:5864`) | caught — `F4` rename and `F4` close (S4): **31 pass / 2 fail** |

Every mutation was reverted by editing back (no git checkout/stash);
`git diff packages/daemon/src` shows only changes 1 and 2.

**Resumed run.** This step's first attempt was cut by a connection reset after
the edits landed; the second run re-ran every mutation above and the suite
rather than trusting the first run's numbers. Two corrections to the first
run's wording: the six wake removals are caught in three groups, not four (the
success wake must be removed ALONE — with the failure wake also gone the
success test's 5 s stall hides it), and the reviewer's `stall.test.ts` is not
per-fix discriminating: with the wish-clear mutated away it still reports 5
pass, because `F2`'s property (`a.titleWanted` false) is asserted only in the
suite. With mutation 1 it is **3 pass / 2 fail** (S1, S3). Both fixes present:
**5 pass / 0 fail**.

**Gate.** Not run here (the orchestrator's script runs it). Targeted:
`bun test packages/daemon/test/session-titles.test.ts
packages/daemon/test/title-gate.test.ts` → **41 pass, 0 fail, 141 expect()
calls**. `bunx biome check` on the four touched files: clean.

### Gate failures after fix round 1 — two TEST-only fixes

*— claude-code (child agent), 2026-12-02*

No production code changed; both failures were assertions the new default
exposed or machine state decided.

1. **`packages/cli/test/serve-autoaccept-unattended.test.ts:160`** waited for
   `requests.length === 2`, but a session now titles itself by default, so the
   fake model sees round 1 (the ask), round 2 (the tool result) and then a
   **title call** — logged: `REQ 2 …role: tool…`, `REQ 3 …<assistant_reply>done
   …Tit…`. The count steps 1 → 3 between polls, so `=== 2` was never observed
   (`timed out: () => requests.length === 2`, reproduced 2/2 with the log, and it
   passed once the log slowed the poll — the definition of a race). The assertion
   is now the property it meant: some request carries a `role: "tool"` message
   (monotone, so no race) → **2 pass / 0 fail**; `packages/daemon`'s sibling file
   **14 pass / 0 fail**.
2. **`packages/cli/test/ps-cmd.test.ts` (T7, 3 tests)** used a made-up pid
   `95199`. Presence is pruned by `holderAlive` (`pod-resident.ts:189`), which
   asks the REAL process table (`pod-resident.ts:603`, `process.kill(pid, 0)`) —
   the injected `procOf` cannot save it. A probe wrote a presence file for 95199
   and `readPresence` deleted it (`terminals/`: `["95199-1.json"]` → `[]`,
   `live: []`), so the row vanished on any host where that pid is free. Pre-existing
   (identical at `96a16a09`), not caused by this branch. The tests now use the
   runner's own `process.pid`, which is alive by construction → **20 pass / 0
   fail, 92 expect() calls**.

## Review

*— claude-opus-5-5, 2026-12-02* (fresh context; the executor was another model)

**Verdict: REQUEST-CHANGES.** One session can block every other session's title.

### Findings

**1. MEDIUM — A session that declines its turn does not pass it on.**
`hosted-session.ts:5444-5447`, `title-gate.ts:79-84`. The gate picks one waiting
session. If `startTitle` declines, it clears that session's wish and returns. It
does not call `wake()`, so the next session waits for another turn somewhere in
the daemon. Reproduced twice:

- **S1:** A's first turn is cancelled with no reply while B waits. The daemon goes
  quiet, and B is never titled. The same test passes if A's turn ends normally.
- **S3:** A has already failed twice. Each A turn cancels B's call, then A is
  picked first and declines. B gets no title if only A keeps running.

Fix: after a decline, continue to the next waiting session.

**2. MEDIUM — A session that loses its title model blocks all the others.**
`hosted-session.ts:4302`, `:5490-5491`. A's call is cancelled, so its wish stays.
A settings sync then turns titles off, and `swapAgent` sets `titleModel` to
undefined. `mayGenerate` does not check the model, so `startTitle` accepts.
`generateTitle` returns early and keeps the wish. A is picked first every time
until it closes or is renamed. Reproduced (**S2**): B had 5 turns and no title.
Fix: clear the wish in that early return (and in `swapAgent`), then continue.

**3. MEDIUM — OD1 is tested for a prompt only.** Replacing `gate.takeSlot()` with
`abortTitle()` survives in a resumed turn (`:1654`), send-now (`:4186`) and
compaction (`:5640`). Add a cross-session test for each.

**4. MEDIUM — The "next session goes" wakes are untested, and Execution gives a
wrong reason.** Removing the wake after a success (`:5543`), a failure (`:5534`),
a rename (`:5582`) or a close (`:5860`) leaves the suite green. Execution says
the close case cannot be caught and two waiting sessions cannot be set up. Both
are false: hold A's turn, let B's turn end, then release A. With that setup,
removing the success wake fails S1's control, and removing the close wake fails
**S4** (A closes while its title call runs).

The four repro tests are in `.tentacle/tmp/auto-title-default/stall.test.ts`.

### Mutations

| Result | Mutations |
|---|---|
| Caught | M1 and M8 (abort), M2 and M4 (`free`), M3 (wake always), M6b (never leaves the gate), M7 (error channel), e2e pin |
| Survived | Findings 3 and 4 |

Every mutation was reverted; `git status` was clean afterwards.

### Gate

- Nine touched test files: 219 pass, 0 fail.
- `e2e-preflight.test.ts`: 30 pass, 0 fail. Execution could not run it; it runs now.
- Lint and typecheck: clean.
- Not run: the full suite, the simulator gate, and M5.

### What holds

- A prompt cancels title calls in every session before its own model call.
- Archive, release, delete and eviction all reach `close()`, which leaves the gate.
- A provider that refuses `reasoning: "off"` gets one retry without it. What it
  remembers affects only other requests that ask for "off".
- Title failures never reach the turn-error channel.
- A compaction's end does not wake the gate. The plan accepts this.

### Round 2

*— claude-opus-5-5, 2026-12-02* (same reviewer as Round 1; commits `453a237b` and `6f8f53a4`)

**Verdict: PASS.** All four findings are fixed, and I found no new problem.

| Finding | Fix | How I checked it |
|---|---|---|
| 1. A session that declines blocks the next one | The gate goes on to the next waiting session | Undoing the fix fails three tests |
| 2. A session without a title model blocks the others | It stops waiting (`hosted-session.ts:5494`) | Undoing the fix fails `F2` |
| 3. Only prompts were tested across sessions | Three new tests | Breaking the resumed turn, send-now or compaction fails its own test |
| 4. The "next session goes" steps were untested | Four new tests | Removing the step after a success, failure, rename or close fails its own test |

My Round 1 repro file failed 3 of 5 tests before; now all 5 pass.

**One mutation survived, and it is harmless.** Keeping the wish when a session
declines (`:5445`) fails no test. The gate now moves on either way.

**The two changed CLI tests:**

- `serve-autoaccept-unattended.test.ts` now waits for a tool result instead of
  counting requests. The plan said to turn titles off in such tests instead. The
  new check still works: it fails when the daemon stops answering the ask. LOW.
- `ps-cmd.test.ts` now uses the test's own process ID. This has nothing to do
  with titles.

**Gate:** 12 test files, 281 pass, 0 fail. `session-titles.test.ts` run 10 times:
330 pass, 0 fail. Lint and typecheck are clean. All mutations were reverted.
Not run: the full suite and the simulator gate.

## Review — Round 3

*— claude-opus-5-5, 2026-12-02* (fresh context, same model as Rounds 1 and 2)

**Verdict: REQUEST-CHANGES.** The product code holds. One existing test now
fails every time, so `bun run check` cannot pass.

### Finding

**1. HIGH: the new default breaks an existing test**
(`packages/tui/test/connect-functest-c.test.tsx:76`).

- **What happens:** the test's fake model answers by request number. Reply 2 is
  meant for `/compact`, but the title call now takes it. The title becomes
  "the gist of it" instead of "fix the login bug".
- **How often:** it failed in the full run and in 6 of 6 runs alone.
- **Cause, proven:** with `DEFAULT_AUTO_TITLE = false`, it passes.
- **Fix:** add `autoTitle: false` before `...config` in
  `packages/tui/test/connect-functest-stack.tsx:157`. With that line, all six
  test files that use this setup pass (7 pass, 0 fail). I removed it again.
- **Why it was missed:** Round 2 did not run the full suite.

### Gate

| Check | Result |
|---|---|
| Full suite | 24131 pass, 16 skip, **1 fail** |
| Touched test files (11) | 176 pass, 0 fail |
| Lint, typecheck | Clean |
| Simulator gate | Not run; its titles are pinned off |

The branch adds no skips. I did not compare the 16 with `main`.

### Attacks tried

| Attack | Result |
|---|---|
| `free()` ignores running turns | 7 tests fail, as they should |
| `takeSlot()` aborts nothing | 11 tests fail, as they should |
| A session leaves the host without `close` | None found: delete, archive and release all reach `close` |
| A refused `reasoning: "off"` changes normal turns | It does not: only requests that ask for "off" read that flag |
| A compaction cancels a title and no turn follows | The first message stays as title, as the plan says |

I reverted every mutation and checked that the tree was clean.

### Fix round 1 — the merge gate's finding (Review Round 3)

*— claude-code (child agent; my exact model id is not exposed in-process), 2026-12-02*

**FIXED — the HIGH (`packages/tui/test/connect-functest-c.test.tsx`).** Test-only,
no production change, and not the cheap pin Review Round 3 proposed (an
`autoTitle: false` in the SHARED `connect-functest-stack.tsx` would have silenced
the new default for all six files). The item's property is the **fallback**
title: it is derived from the first user message and PINNED there, so a
compaction's summary can never become it. A model title reaches that code path
never — so the case pins titles off for itself (`serveStack(..., { autoTitle:
false })`) and keeps asserting it exactly:

- `:110` `expect(before).toBe("fix the login bug in the parser")` — the fallback
  IS the first message, exactly (was `toContain`, which the model title satisfied).
- `:112` `expect(after).toBe(before)` + `not.toContain(SUMMARY_HEAD)`.

And the default's own interaction with `/compact` is covered by a new case,
`C2` (`:116`), titles ON: the model names the session from the FIRST exchange
(`Login parser fix`) and that title survives the compaction — never the summary.
Its fake endpoint is scripted **by kind, never by arrival order** (the stack's
own rule): a title call is the one whose system prompt is `You name
conversations`, a compaction's is `You compress a coding-assistant`. It also
asserts the title call's input really was the first exchange's text, so a
"titles silently off" regression cannot make it pass.

**Red → green.** Before (this branch, `bun test
packages/tui/test/connect-functest-c.test.tsx`): `1 fail` —
`Expected to contain: "fix the login bug in the parser" / Received: "the gist of
it"`. After: `2 pass, 0 fail, 11 expect() calls` (`12.50s`).

**Mutation checks** (each reverted by editing back; `git status` after =
`M packages/tui/test/connect-functest-c.test.tsx` only):

| Mutation | Result |
|---|---|
| drop the `{ autoTitle: false }` pin from C | caught — C fails on its exact assertion (`Expected: "fix the login bug in the parser" / Received: "the gist of it"`); C2 still passes ⇒ C is the fallback path, C2 the model path |
| `DEFAULT_AUTO_TITLE = false` (`config/defaults.ts:69`) | caught — C2: `timed out: the model title`, no title call at all; C passes |
| compaction drops the title (`hosted-session.ts` `compact`'s `finally`: `this.title = { source: "auto" }`) | caught — BOTH: `Received: "Summary of the earlier conversation (compacted to save context): the gist of it"` — the item's own bug class, on the fallback and on the model title |

**Sweep for other tests that assumed the old default** (`rg` over
`packages/{tui,cli,daemon,agent,client}/test`, `apps/mobile`): the only session
`title` expectation driven by a real daemon is this file's (`packages/tui/test/`
has no other `.title` assertion). Elsewhere: `apps/mobile/e2e/run.ts:281` already
pins titles off with this exact reason; `daemon/test/clear.test.ts:349` uses
`rig({ title: true })` (opt-in); `cli/test/local-runtime.test.ts:334` asserts the
record's derived title on a runtime wired with no title model; the
`requests.length === N` races were already fixed (round above). Review Round 3's
full run had exactly one failure, this one.

**Gate.** Not run here (the orchestrator's script runs it). Targeted: the six
`serveStack` files — `bun test packages/tui/test/connect-functest-{a,b,c,e,f}.test.tsx
packages/tui/test/attach-connect.e2e.test.tsx` → **8 pass, 0 fail, 45 expect()
calls** (the new C2 makes 8 where Round 3 saw 7). `bunx biome check
packages/tui/test/connect-functest-c.test.tsx`: clean. Simulator gate: not run —
unchanged code path, its titles stay pinned off.

### Fix round 2 — the gate's six light-Markdown failures

*— claude-code (child agent; my exact model id is not exposed in-process), 2026-12-02*

**The finding.** `bun run test` failed exactly the six light-mode cases of
`packages/tui/test/markdown.test.ts` (`light Markdown paints the md.* tokens`,
`{ toContain }`), while that file **passed on its own** — and passed for the
whole `packages/tui/test` directory, in parallel mode too. So `bun test --parallel` shares
the module registry across files in one worker (the very thing the suite's
`beforeAll`/`afterAll` around `setThemeMode` was written for): an earlier file in
the process had already rendered light Markdown while `chalk.level` was 0, and
`renderMarkdown`'s `Map` cached that renderer for the whole process.

**Root cause (one sentence).** `chalk.hex(…)` reads `chalk.level` in the `hex`
GETTER (chalk 5.6.2 `source/index.js:97-101`) and bakes the level into the
styler's open code, so the cached light `Marked` built at level 0 emitted ansi16
codes (`\u001b[31m`) forever and never the `md.*` truecolor tokens the suite
measured after forcing `chalk.level = 3`. Latent since the light renderer landed;
not caused by this task.

**Evidence (repro, `.tentacle/tmp/auto-title-default/repro.ts`, pasted):**

```ts
chalk.level = 0;
const cold = renderMarkdown("`code`", "light");   // "code"
chalk.level = 3;
const warm = renderMarkdown("`code`", "light");   // "\u001b[0m\u001b[31mcode\u001b[39m\u001b[0m"
const open = chalk.hex(tokens.light.md.code)("X").replace("X\u001b[39m", ""); // "\u001b[38;2;149;56;0m"
warm.includes(open + "code");                      // false
```

**Fix (`packages/tui/src/markdown.ts:117-133`).** The renderer cache is keyed by
`mode` **and** `chalk.level` (`const key = \`${mode}:${chalk.level}\``), so a
render after a level change rebuilds instead of painting the old palette — the
repo's own "read `chalk.level` at call time, never at import" rule. Bounded: 2
modes × 4 levels. No token, option or byte of the dark golden changes (its
assertion still passes), and nothing outside this module is touched.

**Red → green.** The regression case is a **child process**
(`markdown.test.ts:184-215`): this file's own renders already build the cache at
level 3, so only a fresh process can show the poisoning. Red before the fix —
`Expected: "ok" / Received: "bad \"\u001b[0m\u001b[31mcode\u001b[39m\u001b[0m\""`;
green after. Targeted: `bun test packages/tui/test/markdown.test.ts` → 18 pass,
0 fail; `bun test packages/tui/test/theme-contrast.test.ts
packages/tui/test/read-highlight.test.ts packages/tui/test/render-lines.test.ts`
→ 183 pass, 0 fail. `bunx biome check` on both changed files: clean. Full gate:
not run here (the orchestrator's script runs it).

### Round 2

*— claude-opus-5-5, 2026-12-02* (checks the fixes for "Review — Round 3" above; commits `0e139b55` and `601b1130`)

**Verdict: PASS.** My finding is fixed, and I found no new problem.

| Fix | How I checked it | Result |
|---|---|---|
| Test C turns titles off for itself | Removed that setting | C fails, as it should |
| New test C2 covers titles on | Turned the default off | C2 fails, as it should |
| Markdown cache also depends on the color level | Went back to the old cache key | The new test fails, as it should |

**Full suite:** 24134 pass, 16 skip, 0 fail. An earlier run had one failure: a
5-second timeout in `harness-permissions.test.ts`. I was running lint and
typecheck at the same time. Alone, that file passes (17 of 17), and this branch
does not change it.

**Other checks:** lint and typecheck are clean. The two changed test files pass
3 times in a row (60 pass, 0 fail). I undid every mutation and checked that the
tree was clean.

**LOW, no fix needed:**

- The Markdown change is not part of this task. It is small and safe: the cache
  holds at most 8 entries.
- The executor says test files share loaded modules in the parallel run.
  AGENTS §6 says each file gets its own. The six Markdown failures did not
  appear in my Round 3 run, which used the old code. So the bug is real, but I
  could not confirm that it caused those failures.

**Not run:** the simulator gate.
