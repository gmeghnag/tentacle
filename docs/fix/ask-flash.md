# fix/ask-flash — no approval UI for an ask the host answers itself

> **Status:** implementation
> **Branch:** `fix/ask-flash`
> **Size:** M · **Blast:** load-bearing (permission routing) · **Suited:** Opus executes + mandatory fresh-context Review
> **Changelog:** `changelog.d/ask-flash.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-13*

Owner, 2026-12-13: «ogni tanto guardando la sessione mi si apriva il bottom
sheet di approvazione e si chiudeva subito da solo». It started the day
`browser.autoApprove: "navigation+forms"` was turned on in the owner's profile
(docs/feat/browser-auto-approve.md), and happens on every browser step the
config answers.

Cause (verified): every ask, including one the daemon answers itself, is
first streamed to clients as a plain `permission_request` and only then answered.
`awaitDecision` sets `ask.shown = true; this.emit(update)` and then
`this.autoAnswer(requestId)` (`packages/daemon/src/hosted-session.ts:1933-1939`);
the background path does the same (`:2081-2089`). `autoAnswer` resolves
synchronously through `resolvePermission` → `settle` → `permission_resolved`
(`:2262-2275`, `:2371-2387`). So each client gets a request it cannot tell apart
from one a person must answer, followed right away by its resolution. Every
client hands it to `PermissionRouter.request` → a `prompt` action
(`packages/client/src/remote-client.ts:5236-5239`, `:5854-5885`) → the ONE
broker's requester. On the phone that requester is the approval sheet
(`apps/mobile/src/connection.ts:270`). On the web it is the «Waiting for approval
on your phone» row (`apps/web/src/web-asks.ts:49-80`). In the TUI it is the
dialog. Then `permission_resolved` → `abort` closes it (`permission-router.ts:291-301`).
The result is a flash on every surface. The same happens for the session's browser AUTO
switch and for a trusted daemon's auto-accept: all three rules go through
`autoAnswers` (`hosted-session.ts:2221-2250`).

Constraint: the auto-approval must stay recorded and visible
(browser-auto-approve D4: the request/resolved pair on the wire, and the tool
result's `auto-approved by config browser.autoApprove` note). An ask a PERSON
must answer must always be shown.

**Repro** (2026-12-13, current `main` = branch base): the existing journey test
already shows the defect. In `packages/daemon/test/browser-auto-approve.test.ts:203-206`
J1 asserts that the two config-answered asks reach the client as ordinary
`permission_request`s (3 asked, the first 2 resolved `allow_once`). Nothing on
them tells a client that the host is answering.

```
$ bun test packages/daemon/test/browser-auto-approve.test.ts
 5 pass
 0 fail
 26 expect() calls
Ran 5 tests across 1 file. [189.00ms]
```

The red tests below turn this into a failing assertion.

## Implementation

*— claude-opus-5-5, 2026-12-13*

**APPROVED** (owner delegated the details, 2026-12-13; no §7 trust rule weakened, see Failure modes).

#### Orchestrator decisions

1. **Additive marker on the request + client router skip (chosen)** rather than
   "the host does not stream an ask it settles in the same tick". Reasons:
   - The marker keeps D4's request/resolved pair on the wire. Replay, push
     bookkeeping and the session reducer stay unchanged, and `settle`'s "resolved only if shown" rule
     (`hosted-session.ts:2384-2387`) is untouched.
   - Not streaming it would leave no wire record of the auto-approval at all, and it
     would change the shown/settle contract that the OD5 and sweep paths
     (`:4640-4645`, `:4797-4801`) rely on.
   - The client-side decision sits in ONE shared module (`PermissionRouter`),
     which all three clients already use. The phone's presentation code (where
     fix/browser-ask-banner works) is not touched.
2. **Field `autoAnswer?: string`, no enum** on `PermissionRequestUpdateSchema`.
   `permission_request` is a *blocking* update, so an unknown value must never
   make it unparseable (the same rule as `agent`/`askedOn`/`hard`,
   `packages/protocol/src/permission.ts:93-138`). The daemon sends
   `"browser.autoApprove"` (config), `"browser.auto"` (the session's AUTO
   switch) or `"autoAccept"`. Clients act on presence only. The value is display/diagnostic.
3. **No `protocol.d/` note.** The change is additive: a new optional field, and no existing field
   changes meaning ("fields are free", AGENTS §7). Version skew degrades to
   today's behaviour (see Failure modes).
4. **Push: filter explicitly in the notifier**, without relying on the grace.
   `graceSeconds` is configurable (`packages/cli/src/serve.ts:437-438,510`), and
   with grace 0 the rules push at once (`push-rules.ts:637-641`).
5. **Simulator e2e uses the session auto-accept path** if the e2e daemon has no
   browser gate. It is the same marker code: `autoRule` covers all three rules. The substitution is recorded
   as drift in Execution.

### Load-bearing assumption

**The marker is set iff the host answers that ask in the SAME synchronous tick
as the emit.** If it were set on an ask nobody answers, a person's ask would be
hidden and wait forever. Proof of the current shape: emit and `autoAnswer` are
consecutive with no `await` (`hosted-session.ts:1933-1939`, `:2082-2089`), and
`autoAnswer` → `resolvePermission` → `settle` is synchronous end to end
(`:2259-2260` doc, `:2294-2334`, `:2371-2392`). `autoAnswer` answers only if
`ask.shown && ask.offered.has("allow_once") && autoAnswers(...)` (`:2264-2269`).
The marker must therefore be computed by the SAME predicate, on the same live
state, in the same tick, and then *used* by the answer rather than re-evaluated
(design step 2).

### Preconditions

- All client approval UIs are fed only by `PermissionRouter` `prompt` actions.
  The TUI, phone and web all build `RemoteClient` with the one broker
  (`remote-client.ts:5236-5239` routes every `permission_request`/`question_request` to
  `router.request`; phone broker `apps/mobile/src/connection.ts:270`; web
  requester `apps/web/src/web-asks.ts:49`, `apps/web/src/web-session.ts:256`).
  `remote-session.ts:3035` and `:3155` leave asks to the router. No mobile/web
  source reads `permission_request` directly except push code (`apps/mobile/src/push-*.ts`).
- The router dedupes by id and closes on `resolved`
  (`permission-router.ts:274-305`). A `resolved` for an id it never queued is a
  no-op apart from the `resolvedIds` mark (`:292-304`).
- Push: `push-notifier.ts:576-585` maps `permission_request` → rules `ask`, and
  `permission_resolved` → `ask_settled`. `ask_settled` for an untracked id returns
  `NONE` (`push-rules.ts:649-652`).
- `question_request` is never auto-answered: `autoAnswer` needs an offered
  `allow_once` (`:2264`), and a question's options are internal (`:2309-2313`). The
  marker therefore exists only on `permission_request`.
- Single broker (§7): unchanged. No new broker, and the router stays the only
  path to it.

### Design

1. **Protocol** (`packages/protocol/src/permission.ts`): add
   `autoAnswer: z.string().optional()` to `PermissionRequestUpdateSchema`, with a doc
   comment. It means "this host answers this ask itself, in the same tick; draw no approval
   UI. The `permission_resolved` that follows is the record." The class stays
   `blocking` (`updates.ts:660`). Regenerate `protocol.json` locally with
   `bun run protocol:bump`, as at merge (no notes, schema refresh only).
2. **Daemon** (`hosted-session.ts`):
   - Split `autoAnswers` into `autoRule(req, turnId): AutoRule | undefined`, which returns
     `"browser.autoApprove" | "browser.auto" | "autoAccept"` in the existing
     order: the untrusted-turn rule first, then config, then the switch, then auto-accept. Keep
     `autoAnswers = autoRule(...) !== undefined`, so OD5/recheck callers are
     unchanged.
   - Add `answerableRule(ask)` = `ask.offered.has("allow_once") ? autoRule(ask.req, ask.turnId) : undefined`.
   - In both emit sites (`:1933-1939`, `:2081-2089`), compute `rule` right before
     the emit. Emit `rule !== undefined ? { ...update, autoAnswer: rule } : update`.
     Then call `autoAnswer(requestId, rule)`.
   - `autoAnswer(requestId, rule?)`: when given a `rule`, it answers WITHOUT
     re-evaluating, so a marked ask is always answered. It still sets
     `ask.autoBy` only for `"browser.autoApprove"` (D4 note unchanged). With no
     argument (the sweeps at `:4645`, `:4801`, whose asks were shown to people
     unmarked), the behaviour is unchanged.
   - `ask.update`/`reoffer` keep the unmarked object. A marked ask is settled
     before any re-offer can happen, and the replay ring holds the emitted (marked)
     frame.
3. **Client router** (`packages/client/src/permission-router.ts:274`): in
   `request`, an update with `type === "permission_request" && autoAnswer !== undefined`
   is not queued and returns `[]`. It is not marked resolved either: the real
   `permission_resolved` does that. No prompt means no sheet on the phone,
   no dialog in the TUI, and no «waiting» row on the web. Nothing else in the client changes. The reducer's
   `pending` bookkeeping (`session-reducer.ts:322-330`) still pairs it off.
4. **Push** (`packages/daemon/src/push-notifier.ts:576`): a marked
   `permission_request` does not call `rules.apply({type:"ask"})` and is not stored in
   `asks`. Its `permission_resolved` then hits the untracked-id `NONE`.
5. **Phone / web / TUI**: no presentation code changes. They inherit the change from the
   router (minimal overlap with fix/browser-ask-banner). The visible record stays
   the tool result's note (browser.autoApprove) plus the wire pair.

### Files

1. `packages/protocol/src/permission.ts` (field), `packages/protocol/schema/protocol.json` (regenerated)
2. `packages/daemon/src/hosted-session.ts` (`autoRule`, both emit sites, `autoAnswer(rule?)`)
3. `packages/daemon/src/push-notifier.ts` (skip marked asks)
4. `packages/client/src/permission-router.ts` (`request` skip)
5. Tests (below). `changelog.d/ask-flash.fixed.md`.

### Failure modes

- **Marker on an ask nobody answers** (a person's ask hidden). Design step 2
  rules this out: `rule` is computed once and the answer uses it in the same tick.
  Test D2 pins it. A person's ask (rule undefined: no `allow_once`, an untrusted
  turn, auto-accept off, a `hard` browser ask) is emitted unmarked (D3).
- **`autoAccept` toggled between raise and emit.** `rule` is read at emit time
  and is the same value the answer uses. The OD5 re-check (`:1926-1932`) is unchanged.
- **The emit throws** (`reportTurnError`): `autoAnswer` still runs, as today. Clients that missed the
  frame miss its resolved frame too.
- **Replay / re-attach:** the ring re-sends the marked request and then the resolved one. The router
  skips the request again, and the reducer pairs them off. A snapshot never holds it pending, because it is settled in
  the tick.
- **Version skew:** an older client ignores the field and flashes as today (no
  regression). A newer client with an older daemon sees no field, so the sheet is unchanged.
- **Hostile pod daemon sets the marker** (§7 pod not trusted): the marker can
  only SUPPRESS a prompt. It never produces an answer. An unanswered ask never
  allows anything, so the worst case is the pod hanging its own turn, which a pod
  can already do. Laptop-side effects keep their own laptop gate. No §7 trust rule is weakened.
- **Push with grace 0:** handled by decision 4 (test P1).

### Tests

Red before green. Each test must fail on the current code on its property assertion.

- **D1** `packages/daemon/test/ask-flash.test.ts` (reuse the `rig`/`client`
  helpers' shape from `browser-auto-approve.test.ts`): with config
  `navigation+forms`, a new-domain open makes every streamed `permission_request`
  for it carry `autoAnswer: "browser.autoApprove"`. The next frame for that id is its
  `permission_resolved allow_once`, with no client-visible pending ask in between. RED:
  the field is absent.
- **D2** (the load-bearing property): every marked `permission_request` is followed by
  its `permission_resolved` before any other frame, across all three rules
  (config, the `actions: auto` switch, and a trusted daemon's auto-accept from
  `serve-autoaccept-unattended.test.ts`). Mutation check: answer by re-evaluating
  and flip `autoAccept` inside the emit listener. The test must fail.
- **D3**: a password field, a `hard` ask, an untrusted (web) turn and auto-accept off each
  produce an UNMARKED request that stays pending. This pins "a person's ask is always shown".
- **R1** `packages/client/test/permission-router.test.ts`: a marked request
  returns `[]` (no `prompt`), and its later `resolved` returns `[]`. An unmarked request is
  still prompted. RED: a `prompt` is returned.
- **M1** phone (`apps/mobile/test/`): drive the phone's `createLinkBroker()` +
  `RemoteClient` (the connection path) with a marked request followed by resolved. The broker's requester (the
  sheet) is never called. It is called for an unmarked one. RED on the current code.
- **P1** `packages/daemon/test/push-hook.test.ts` pattern, grace 0: a marked
  ask sends no push, and an unmarked one still does. RED with grace 0.
- **Journey** (cross-client, §8): extend D1 with a real `RemoteClient` attached through
  the daemon's real channel and capabilities. A browser open under config runs, the client's
  broker requester is never called, and the tool result still carries the
  auto-approved note (D4 kept).
- **E2E (simulator)**: sim 0FA4B51F or a free one, built with
  `XCODE_XCCONFIG_FILE=…/apps/mobile/e2e/sim-arch.xcconfig`. Add a flow modelled on
  `08-permission.yaml` where an auto-approved ask runs (browser open under config,
  or auto-accept per decision 5). Assert `permission-sheet` is never visible
  while the tool runs and its row completes. Take screenshots before, during and after. Catching
  a flash on `main` in Maestro is timing-bound: red-first proof is M1/D1, and the e2e is
  evidence. If the e2e cannot show a red flash on the base, record that instead of spinning on it (§0).

## Execution

*— claude-opus-5-5, 2026-12-13*

**Load-bearing check (re-run first): holds.** Both emit sites call `emit` then
`autoAnswer` with no `await` between them. `autoAnswer` → `resolvePermission` →
`settle` is synchronous and emits `permission_resolved` before it wakes the gate.

**As built, in order:**

1. Tests first, all RED on the base on their property assertion (output below).
2. `packages/protocol/src/permission.ts`: `autoAnswer: z.string().optional()` on
   `PermissionRequestUpdateSchema`. `protocol.json` regenerated (`bun run protocol:bump`, no notes).
3. `packages/daemon/src/hosted-session.ts`:
   - `type AutoRule` + `markAutoAnswer(update, rule)` (marks only a `permission_request`).
   - `autoRule()` keeps the old order; `autoAnswers` = `autoRule(...) !== undefined`.
   - `answerableRule(ask)` = `allow_once` offered ? `autoRule` : undefined.
   - Both emit sites read `rule` once, emit the marked update and call
     `autoAnswer(requestId, rule)`.
   - `autoAnswer(requestId, rule?)` uses the handed rule. Only the sweeps, with no
     argument, read the live rule. `autoBy` is set only for `browser.autoApprove`.
4. `packages/client/src/permission-router.ts` `request`: a marked request returns `[]`.
5. `packages/daemon/src/push-notifier.ts` `onPushEvent`: a marked request returns
   early. It is not tracked and no `ask` rule is applied.
6. `changelog.d/ask-flash.fixed.md`.

**Tests** (in the files below):
- `packages/daemon/test/ask-flash.test.ts`: D1, D2 (switch + auto-accept), D2
  load-bearing (auto-accept flipped OFF from inside the emit listener: the marked
  ask is still resolved), D3 ×4 (password, `hard`, web turn, auto-accept off:
  unmarked and pending), journey (real `RemoteClient` on a real `Connection`: the
  broker's requester is never called, the open runs, the D4 note is kept).
- `packages/client/test/permission-router.test.ts`: R1 ×3.
- `packages/daemon/test/push-notifier.test.ts`: P1 ×2, grace 0.
- `apps/mobile/test/session-link.test.ts`: M1 ×2. A real daemon with
  `answersAutoAccept`, and the phone's own `createLinkBroker()` with a requester
  (the sheet). With auto-accept on, 0 calls; with it off, 1 call. `daemon()` gained an
  optional `answersAutoAccept`.

**RED on the base** (tests written, no production change):
```
ask-flash.test.ts   (fail) D1 … (fail) D2 every rule marks [Expected "browser.auto", Received undefined]
                    (fail) D2 load-bearing [Expected length: 1, Received length: 0]
                    (fail) journey [asked: + "Open https://other.test"]   → 4 pass 4 fail (D3 guards pass)
permission-router   (fail) R1 a marked request is not prompted …         → 37 pass 1 fail
push-notifier       (fail) P1 grace 0: a marked ask … send nothing        → 31 pass 1 fail
session-link        (fail) M1 auto-accept on … [Expected: 0, Received: 1] → 8 pass 1 fail
```
**GREEN:** all touched or covering files (ask-flash, push-notifier,
permission-router, session-link, browser-auto-approve,
serve-autoaccept-unattended, push-hook, protocol json-schema): `146 pass, 0 fail`.

**Mutation (the plan's target):** `autoAnswer` re-evaluates
(`const by = this.autoRule(...)`, the handed `rule` ignored). Result:
`(fail) D2 load-bearing … 7 pass 1 fail`. Reverted. The other targets are each
the fix itself, and the RED run above is their mutation: dropping the router skip
fails R1/M1/journey, dropping the push skip fails P1, emitting unmarked fails D1.

**Drift from Implementation:**
- P1 lives in `push-notifier.test.ts` (the notifier's own unit rig, grace
  configurable), not `push-hook.test.ts`. The hook test stops before the
  notifier.
- R1's «marked request neither displaces nor queues behind a person's ask» is a
  guard. It is green on the base too, because a queued id is filtered by its
  `resolved`.
- The background emit site (`awaitBackgroundDecision`) is changed the same way,
  but no test drives a marked BACKGROUND ask. Unverified: a sub-agent's
  config-answered browser ask. To verify, use a spawned child under
  `navigation+forms` and expect a marked request plus resolved.
- `apps/mobile` deps were not installed in this worktree. I ran
  `bun install --frozen-lockfile` (the lockfile is unchanged).
- **Simulator e2e: NOT done.** On `serve`, auto-accept is shared by every session
  (`packages/cli/src/serve.ts:1095` `sharedAutoAccept: true`). A gate flow that
  toggles it would auto-answer the asks of the other permission flows (08/08b/08c/09/10
  expect the sheet), and a mid-flow failure would leave it on. The browser
  path needs the extension, which the simulator gate does not have. Doing it safely
  needs e2e infrastructure: its own daemon or a guaranteed reset. That is beyond
  this fix. M1 drives the phone's real broker and link over a real daemon instead.
- **Live use:** not reachable by the agent. Owner: with
  `browser.autoApprove: "navigation+forms"`, watch a session on the phone during a
  browser open and confirm that no sheet flashes.

### Fix round 1

*— claude-opus-5-5, 2026-12-13*

**MEDIUM (Live Activity flashes "asking", can start one): FIXED.**
`packages/daemon/src/live-activity-notifier.ts` `translate`, `permission_request`
case: a marked request (`autoAnswer !== undefined`) returns `[]`, the same way
`push-notifier.ts` skips it. Its `permission_resolved` then matches no shown ask
(`live-activity-rules.ts:597`) and sends nothing.

Test: `packages/daemon/test/live-activity-notifier.test.ts`, describe «ask-flash».
A marked ask and its resolution, with no phone attached: 0 deliveries. Control: the
same ask unmarked: `["start"]`.
```
RED (test only):  (fail) … a marked ask + its resolution start nothing and update nothing
                  Expected length: 0, Received length: 2      → 34 pass 1 fail
GREEN:            35 pass 0 fail
Mutation (skip → `autoAnswer === "MUTATED"`): same test fails, 34 pass 1 fail; reverted → 35 pass
Covering files (live-activity-notifier, ask-flash, push-notifier): 75 pass 0 fail
```
Biome is clean on both files.

**Low (A2A `input-required` / MCP `wake` for one tick): not changed.** The finding was
non-blocking, and the round's scope is HIGH/MEDIUM only, with no production change outside it.
It stays open for the owner/orchestrator.

## Review

*— claude-opus-5-5, 2026-12-13*

**Verdict: REQUEST-CHANGES** (one MEDIUM; the core fix holds).

Gate (narrow + static): the 6 touched test files, 97 pass / 0 fail; `bun run lint` clean
(3663 files); `bun run typecheck` clean. Simulator e2e not run: the branch adds no flow
(Execution records why), and there is nothing new to run.

Non-vacuity by mutation (each reverted, tree clean afterwards):
- `autoAnswer` re-evaluates instead of using the handed `rule` → D2 fails ("auto-accept
  flipped OFF while the marked ask is being emitted — it is still answered").
- Router skip disabled + push skip disabled → R1, M1 (phone sheet), the journey test and P1 all fail.

What holds: the load-bearing assumption. `rule` is read once, right before the emit, and
handed to `autoAnswer`, whose early returns (`!ask`, `!shown`, no `allow_once`) cannot
trip for an ask `answerableRule` marked in the same tick. The single broker is untouched.
The marker can only suppress a prompt, never produce an answer, so a hostile pod gains
nothing it lacks today (§7 pod not trusted). The protocol change is an additive optional
string on a blocking update, with no enum, so no `protocol.d/` note is needed. No owner
data is in the diff.

**MEDIUM: the Live Activity still flashes "asking" on the phone, and can START one.**
`packages/daemon/src/live-activity-notifier.ts:681` forwards every `permission_request`,
marked or not, to `live-activity-rules.ts:557`. That code sets `kind = "asking"` with
Approve/Deny options, pushes an immediate, uncoalesced APNs update, and starts a NEW
activity on any enabled device that has none ("an ask never waits for the 20 s
threshold"). The `permission_resolved` arrives in the same tick and sends a second update
back to "running". So under `browser.autoApprove`, every config-answered browser step
still sends two APNs pushes and an asking/running flicker to the lock screen and Dynamic
Island, and can start an unwanted Live Activity. This is the same defect on the same
device, through the one consumer decision 4 did not cover, and the changelog's claim
("no longer opens … on the phone") overstates the fix. Fix: skip a marked
`permission_request` in the live-activity notifier as `push-notifier.ts:576` does, with a
P1-style test (a marked ask + resolved → no commands; unmarked → asking).

Low (not blocking): `a2a/executor.ts:544` and `mcp/tools.ts:1041` also track a marked ask
for one tick. That is an A2A `input-required` status publish and an MCP `wake`, a flash
for an external peer. Consider the same skip when fixing the above.

Implementing-model behaviour: the plan was followed. Drift (e2e substituted by M1) is
recorded honestly. The tests are well aimed at the exact property, and D2 is a real
mutation-killing test.

### Round 2

*— claude-opus-5-5, 2026-12-13*

**Verdict: PASS.**

**MEDIUM (Live Activity): fixed.** `live-activity-notifier.ts:682` now skips a marked
`permission_request`. The `permission_resolved` that follows matches no shown ask, so it
updates nothing (`live-activity-rules.ts` compares `requestId`).

The test `live-activity-notifier.test.ts` "ask-flash: …" checks two cases:
- A marked ask plus its resolution produce 0 deliveries.
- An unmarked ask still produces `start` (the control).

Mutation: with the skip disabled, the marked-ask test fails (34 pass / 1 fail). After
reverting, the tree is clean.

Regressions:
- live-activity, ask-flash and push-notifier tests: 75 pass / 0 fail.
- `bun run lint`: clean.
- `bun run typecheck`: 0 errors.

Still open (low, not blocking): the a2a and MCP consumers can still show a host-answered
ask as waiting for one tick.
