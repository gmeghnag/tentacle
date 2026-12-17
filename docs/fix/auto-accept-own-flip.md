# fix/auto-accept-own-flip — The phone no longer announces its own auto-accept flip as «from another device»

> **Status:** implementation (APPROVED, owner delegated details 2026-12-17)
> **Branch:** `fix/auto-accept-own-flip`
> **Size:** S · **Blast:** contained · **Suited:** Sonnet executes, standard in-context Review
> **Changelog:** `changelog.d/auto-accept-own-flip.fixed.md`

## Context

*— claude-sonnet-5-5, 2026-12-17*

Owner, build 19 live on the iPhone: turning auto-accept ON from the permission sheet showed «Auto-accept on · from another device» on the phone's OWN new session.

Root cause (one sentence): the sheet's toggle calls `link.set()` directly and skips `autoNews.own()`, and `link.set` notifies as source `"update"` — the same source as another device's flip — so the news watcher treats it as news, and `lastBy()` is empty on a new session → «another device».

Evidence:
- `apps/mobile/src/PermissionSheet.tsx:154` and `:188` call `link.set()`; only `session-screen-controller.ts:2409` (`setAutoAccept`) calls `autoNews?.own(on)` first.
- `packages/client/src/auto-accept-link.ts:158` — `set` → `apply(on, "update")`, no label.
- `apps/mobile/src/auto-accept-news.ts:32` — only `source !== "update"` or no change is silent; `:36` `lastBy()` undefined → `autoAcceptNotice(on, undefined)` = «another device».

**Repro** (run 2026-12-17, `bun .tentacle/tmp/auto-accept-label/repro.ts`, real `createAutoAcceptHandle` + `watchAutoAccept`; the script is gitignored, its core is: new handle `shared:true`, `sync(false)`, `watchAutoAccept`, flip, then the daemon echo `receive(true, "<own device name>")`):

```
sheets pane (controller.setAutoAccept)       sent=[true] notices=[]
permission sheet toggle (link.set)           sent=[true] notices=["Auto-accept on · from another device"]   <- BUG
other device (daemon update)                 sent=[] notices=["Auto-accept on · from MacBook"]
re-attach snapshot ON (same handle)          sent=[] notices=[]
pending own set across drop, then snapshot   sent=[true,true] notices=[]
fresh handle, first snapshot ON              notices=[]
```

## Implementation

*— claude-sonnet-5-5, 2026-12-17*

**Status: APPROVED** (owner delegated the details; no §7 trust rule is touched, see Preconditions).

### Load-bearing assumption

Every local flip goes through `link.set`, and ONLY `link.set` applies a person's own value locally; every other-device change arrives through `handle.receive` (`auto-accept-link.ts:174`, source `"update"`) and every attach through `sync` (`:193`, source `"snapshot"`). So tagging `set`'s notification `"own"` separates "I pressed it" from "someone else did" at the one place that knows, instead of each caller having to announce itself. Proven by the code above (`:156-168` vs `:174-176` vs `:178-194`) and the repro table.

### Preconditions

- The source is display-routing only; it gates nothing. The requester's `autoApproves` rule still decides asks (`auto-accept-link.ts:5-11`), so the trust rules (§7 pod-not-trusted, single broker) are untouched: no new effect, no wire change, no protocol schema, `AutoAcceptSource` is a client-local TS type (`:36`).
- Consumers of `source`: only the phone's `watchAutoAccept` (`apps/mobile/src/auto-accept-news.ts:29-32`) and the journey test's copy of it (`packages/daemon/test/auto-accept-news-device-journey.test.ts:107-109`). `packages/tui/src` does not read the link's `source` (rg: no hit), so the TUI behaviour is unchanged: it names a setter via its own feed (`feed.lastBy()`), not this source. The client test at `packages/client/test/session-auto-accept.test.ts:293-322` pins a RECEIVED update as `"update"` and stays valid.
- Echo of own set: `receive` → `apply(on,"update",label)`; value already equal → no notify (`:113-117`), so no second event.

### Design

#### Orchestrator decisions

1. **Where the "own" tag lives** — chosen: in `link.set` (`apply(on, "own")`), for EVERY caller. Alternative (rejected): keep `own()` and add it to the two sheet call sites — leaves the trap for the next caller (this bug is exactly that).
2. **`own()` on `AutoAcceptNews`** — chosen: REMOVE it (and its call at `session-screen-controller.ts:2409`) and in the journey test's `phoneNews` copy. Alternative: keep as a no-op — dead API, rejected.
3. **Watcher semantics** — `source === "own"`: update `seen = on` and return (never a notice). `"update"` with a real change keeps `from <name>` / «another device». Chosen so a later other-device flip compares against the true current value.
4. Changelog: user-visible → one `fixed` fragment.

Changes: `type AutoAcceptSource = "update" | "snapshot" | "own"` (doc comment: «own» = this client's `set`, never news); `set` → `apply(on, "own")`; `watchAutoAccept` ignores `"own"` but tracks `seen`; delete `own()` from the interface, implementation, controller call, and the journey-test copy (its `news.own(...)` calls at `:193`, `:211` go away).

### Files

1. `packages/client/src/auto-accept-link.ts` — type (`:36` + doc), `set` (`:158`).
2. `apps/mobile/src/auto-accept-news.ts` — drop `own`, handle `"own"` (`:18-22`, `:29-49`).
3. `apps/mobile/src/session-screen-controller.ts:2409` — remove `autoNews?.own(on);`.
4. `packages/daemon/test/auto-accept-news-device-journey.test.ts` — mirror the watcher (drop `own`, ignore `"own"`), remove the `news.own` calls.
5. `apps/mobile/test/auto-accept-news.test.ts` — new regression test; drop `r.news.own(true)` (`:41`).
6. `changelog.d/auto-accept-own-flip.fixed.md`.

### Failure modes

- Own set before the first confirm (`set` returns `undefined`, `pendingSet`, `:159-165`): notifies `"own"` → silent; the later `sync` re-sends it, applies nothing new → silent.
- Own set, send rejects / drop: value stays applied locally, `pendingSet` re-sent on `recovered`/`sync` (unchanged); no notice either way.
- Own ON, then another device's OFF then ON: `seen` was kept in step by `"own"`, so the ON after OFF is a real change → named «from <name>» (test below).
- Another device flips while this phone's set is pending: unchanged semantics (arrival order, `:17-20`).
- Hostile/absent label: unchanged path (`auto-accept-news.ts:35-40`).

### Tests

Red first on current code, then green. In `apps/mobile/test/auto-accept-news.test.ts`, real `createAutoAcceptHandle` via the existing `rig()`:
1. **Regression:** `await link.set(true)` with NO prior `own()` → `said` is `[]` (red now: «from another device»); then the daemon echo `receive(true, "<own name>")` → still `[]`.
2. Own flip must not break real news: `link.set(true)` (silent), `receive(false,"iPad")`, `receive(true,"iPad")` → exactly `["Auto-accept on · from iPad"]`.
3. Own set before confirmation (rig without the initial `sync`): `set(true)` then `sync(false)` → no notice, `current()` true.
4. Existing tests (other device's ON named, OFF silent, snapshot never news, hostile label) keep passing; the journey test (phone ↔ terminal) keeps passing with `own()` removed — it is the cross-client journey (phone sets, terminal names the phone; terminal sets, phone names the computer; OFF silent).
Non-vacuity by mutation: make `set` use `"update"` again → test 1 and the journey test fail; make the watcher notify on `"own"` → test 1 fails.
Gate: `bun test apps/mobile/test/auto-accept-news.test.ts packages/daemon/test/auto-accept-news-device-journey.test.ts packages/client/test/session-auto-accept.test.ts`, then `bun run check`.

## Execution

*— (executor)*

## Review

*— (reviewer)*

### Execution (as built)

*— claude-sonnet-5-5, 2026-12-17*

- Red first: the new regression tests in `apps/mobile/test/auto-accept-news.test.ts` failed on the buggy code (3 new tests plus the existing own-set test once `own()` was removed; 4 fail / 4 pass). The permission-sheet case showed «Auto-accept on · from another device».
- Implemented per Files 1–6: `AutoAcceptSource` gains `"own"`, `set` → `apply(on, "own")`, `watchAutoAccept` tracks `seen` for it without a notice, `own()` removed from the interface and the controller call, the journey test's `phoneNews` copy and its `news.own` calls updated, and the changelog fragment added.
- **Drift (plan said the TUI does not read `source`; it does):** `packages/cli/src/session-auto-accept.ts:150` decided "this is the echo of my set" with `source === "update"`. With `"own"` the pending `awaitingEcho` would linger, so a later other-device flip back to the same value would be treated as the TUI's own flip. A red test (`packages/cli/test/session-auto-accept.test.ts`, "after this TUI's own set, another device's flip back…") failed first. Fix: `source !== "snapshot" && awaitingEcho === on`. TUI behaviour is otherwise unchanged.
- Mutations: (1) `set` back to `"update"` → 5 tests fail (4 in the mobile file plus the journey test). (2) The watcher notifying on `"own"` → 4 tests fail. Both reverted. The cli test's mutation is named in its comment and was proven by the red run.
- Green: `bun test` on the 4 touched files (26 pass, 0 fail), plus `connect.test.ts` and `session-hop.test.tsx`. Biome is clean on the touched files.
- Worktree needed `bun install` (no `node_modules`).
- Not run (owner budget): full `bun run check`, simulator gate. Live use on the phone is not reachable by the agent.

## Review

**Verdict: APPROVE.** No HIGH/MEDIUM findings.

- Gate (touched files): 26 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean. Full `bun run check` and the simulator gate were not run by this review.
- Mutation: `set` → `apply(on, "update")` makes 5 tests fail (mobile news, journey, cli); reverted, tree identical.
- Attacks tried: (1) other consumers of `source` — only the phone watcher, the journey copy and `cli/session-auto-accept.ts:150`; the TUI one was found and fixed correctly (`!== "snapshot"`); `acp.ts:605` and `App.tsx:995` ignore `source`. (2) own flip then another device's OFF→ON still named (test 2). (3) own set before confirmation stays silent (test 3). (4) the TUI echo cleared early by `"own"` is harmless because the daemon echo is equal-valued and silent. (5) Privacy: no IPs, names or key paths in the diff.
- Not verified: live use on the phone (not reachable).

*— claude-opus-5-5, 2026-12-17*
