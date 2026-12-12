# feat/mobile-demo-mode — «Try the demo»: a scripted in-process computer for App Review

> **Status:** implementation (APPROVED — logic; the entry/badge visual waits on the owner's mockup pick, Execution step 0)
> **Branch:** `feat/mobile-demo-mode`
> **Size:** M · **Blast:** cross-module · **Suited:** Opus plan, Sonnet exec, mandatory fresh-context review (red-team: no network, no persistence)
> **Changelog:** `changelog.d/mobile-demo-mode.added.md` (HELD until Design 6/7 land — fix round 1)

## Context

*— claude-opus-5-5, 2026-12-12*

App Review must exercise the iPhone app without a paired computer (guideline
2.1). Today a fresh install shows only the pairing screen, and pairing needs
a person to answer `[y/N]` on the computer (`docs/eval/app-store-release.md:104`).
Eval D1 (`docs/eval/app-store-release.md:118,126`, owner «ok» 2026-12-12) chose
option (a): a built-in demo mode served in-process by a fake peer behind an
in-memory `DuplexChannel`, driving the SAME `RemoteClient` stack. Options (b)
(hosted daemon, weakens the pairing gate) and (c) (video only) were rejected;
the video stays as a supplement in the review notes.

Constraints: AGENTS §7 «one session path» (only a transport is added); the
demo never persists, never touches the Keychain, never dials the network, is
badged «Demo», and exiting returns to pairing. The eval review noted
(`docs/eval/app-store-release.md:193`) that `apps/mobile/e2e/fixtures/` holds
workflow/artifact fixtures, not model replies, and that the mock model
(`apps/mobile/e2e/mock-model.ts:1-28`) is an OpenAI SSE endpoint consumed by a
REAL `serve` — it cannot run on the phone. So the demo script is its own
module (see Orchestrator decisions, OD2).

**Repro** (2026-12-12, `13b1b7f69`, worktree root): no demo exists.

```
$ rg -il "try the demo|demo-mode|DEMO_COMPUTER" apps/mobile/src apps/mobile/App.tsx | wc -l
       0
```

## Implementation

*— claude-opus-5-5, 2026-12-12*

**APPROVED** (orchestrator, under the owner's delegation) for everything below,
except the VISUAL of the entry + badge: Execution step 0 draws the mockups and
STOPS for the owner's pick (the owner is colour-blind: the badge must not rely on
colour alone — text «Demo» + shape).

### Load-bearing assumption

**The app's whole session UI talks to a computer only through a `ComputerLink`
whose `RemoteClient` is built on a `DuplexChannel` factory — so an in-memory
channel to an in-process peer is a complete substitute for the network.**
Proven:
- `openComputer` returns `ComputerLink { client, permissions, init, … }`
  (`apps/mobile/src/connection.ts:142-161`); the client is
  `new RemoteClient(channel, broker, undefined, { ...APP_CLIENT_OPTIONS, channelFactory: gate.dial, … })`
  (`connection.ts:518-545`). The network lives only inside `dial`
  (`connection.ts:481-511`, `firstAnswering` over `computer.addresses`).
- Every screen gets its link from ONE registry, `LINKS = createLinkRegistry<ComputerLink>({ open, close })`
  (`apps/mobile/App.tsx:858-914`), whose `open(id)` reads the record from the
  Keychain source and calls `openComputer` (`App.tsx:861-875`).
- `DuplexChannel` is transport-agnostic (`packages/transport/src/channel.ts:21-43`)
  and `createChannelPair()` gives two in-memory ends with microtask delivery,
  bytes included (`channel.ts:125`), exported from `@tentacle/transport`
  (`packages/transport/src/index.ts:7`). `RpcPeer` takes an `onRequest`
  handler and answers unknown methods with `MethodNotFound`
  (`packages/transport/src/peer.ts:68,404`).

### Preconditions

- **One session path (§7):** the demo link is built by the same `RemoteClient`
  construction as a real one, with `APP_CLIENT_OPTIONS`
  (`connection.ts:64-85`, whose comment requires that «a second construction
  site cannot quietly forget it»). → extract it (Design 3), never copy it.
- **Single broker (§7):** each link owns ONE broker, `createLinkBroker()`
  (`connection.ts:270`, used at `:517`), the same one `permissions` exposes;
  the demo link follows that shape, so the phone's permission sheet answers the
  demo ask through the normal path.
- **Blocking update rule (§7 protocol):** `permission_request` is `blocking`
  (`packages/protocol/src/updates.ts:660`): a daemon sends it mandatory only to a
  client that declared it. The app's client declares every known update
  (`packages/client/src/remote-client.ts:4242-4244`), and the demo peer checks
  that declaration like a daemon does (else it skips the ask; F5).
- **Persistence keyed by computer id:** the registry's `open` writes per id:
  `KEYCHAIN_STORE.setLastAddress` (`App.tsx:874`), push registration
  `PUSH.sync` (`App.tsx:892-894`), discovery fold `foldDiscovery`
  (`App.tsx:895`, writes project/addresses through `SOURCE`,
  `apps/mobile/src/computers.ts:36-39`); per-computer disk stores exist for the
  outbox (`apps/mobile/src/outbox-store.ts:115-125`, `outbox-<computerId>.json`)
  and the artifact cache (`apps/mobile/src/artifact-cache-store.ts:79-92`).
  These are the leak surfaces the demo must bypass.
- **Real record ids** are the computer id or `<computerId>.<hex16>`
  (`apps/mobile/src/computer-store.ts:113-122`); the demo id is a reserved
  constant the store refuses (Design 5), so it can never collide or be written.
- **Pairing/empty screen:** the pair card `computers-pair-card`
  (`apps/mobile/src/screens/ComputersScreen.tsx:137`) and `PairScreen`
  (`apps/mobile/src/screens/PairScreen.tsx:101`); the first route is
  `initialRoute(computers)` (`App.tsx:3829`).
- Protocol `PROTOCOL_VERSION = 37` (`packages/protocol/src/version.ts:164`); the
  demo peer is compiled with the app, so no skew is possible.

#### Orchestrator decisions

- **OD1 — Fake peer = a scripted `RpcPeer` server, not the real daemon.**
  Recommended. `packages/daemon` needs Node (`fs`, processes) and cannot run in
  the RN bundle; a scripted peer is the transport-only addition §7 allows. The
  peer implements only the server side of the methods the demo journey uses; the
  rest is `MethodNotFound`, which the app already handles for an older daemon
  (§7 forward compat).
- **OD2 — Script source = a new pure module `demo-script.ts`, its frames
  validated against `@tentacle/protocol` schemas in a test.** The e2e mock model
  is SSE for a real daemon and its fixtures are e2e-only; shipping e2e files in
  the app bundle is backwards. Texts may be copied from `mock-model.ts`
  (`SHOWCASE_MD`-style markdown); the schema test is what stops drift.
- **OD3 — The demo computer is a reserved id in the SAME `LINKS` registry,
  branched in `open` before any Keychain read, with a pure `demoScope` plan
  that turns every per-id side effect off.** Rejected: a separate screen tree
  (a parallel UI path, and screenshots would not be honest).
- **OD4 — Demo state is in memory only and dies on exit or app kill.** No
  «resume demo»: a relaunch shows the pairing screen again.
- **OD5 — Artifact = a chart** (rendered natively, no WebView dependency on
  the network; bytes served by the peer's `artifact/read` — corrected in
  Execution: `blob/open` is the UPLOAD path, `RemoteClient.readArtifact` reads
  with `artifact/read`, `remote-client.ts:3704`), plus
  one image. scene3d is optional (stretch) — it needs the render WebView; add it
  only if the chart path is green.
- **OD6 — Dictation:** the composer's mic is the real on-device dictation
  (`apps/mobile/src/dictation.ts`); its text is sent to the demo peer like typed
  text. The peer answers any free prompt with a short scripted reply. Not in the
  Maestro flow (the simulator cannot dictate).
- **OD7 — Visual: entry + badge from the owner's mockup pick.** Default if the
  owner says «your call»: variant A (below).

### Design

1. **`demo/demo-script.ts` (pure).** One computer («Demo computer»), one
   project («demo-project»), one session («Tour of tentacle»), with a history
   (two finished turns: markdown + a tool card) and a scripted live turn per
   prompt kind: the first prompt the phone sends runs *stream text → tool card
   (`fs_read`, auto) → `permission_request` for `fs_write` → (on allow) tool
   result + a `present`ed chart artifact + closing text → turn end*; on deny, a
   scripted «declined» text and turn end. Any later prompt → a short scripted
   reply. Steps are data (`{ delayMs, update }`), wire-shaped.
2. **`demo/demo-peer.ts`.** `createDemoPeer(channel, script, clock)`: an
   `RpcPeer` on one end of `createChannelPair()`, handling `initialize`
   (records `clientCapabilities.updates`), `session/list`, `session/open`,
   `session/snapshot`/`session/log` (as the client needs for attach — the
   executor confirms which with the red test), `session/prompt`,
   `session/resolve_permission`, `session/cancel`, `artifact/list`, `artifact/read`;
   everything else → `MethodNotFound`. Timers injected (tests drive time).
   It imports nothing that can do I/O (`fetch`, `WebSocket`, `expo-*`).
3. **`connection.ts`: extract the link construction.** `linkOver(channelFactory, opts)`
   = the existing `RemoteClient` + broker + `initialize` + `ComputerLink`
   shape (`connection.ts:516-569`); `openComputer` calls it with the gated
   network `dial`, `openDemoComputer()` with `() => Promise.resolve(demoEnd)`.
   One construction site, so `APP_CLIENT_OPTIONS` cannot diverge.
   `openDemoComputer` takes NO `WebSocket`/`kem`/`signers` deps — the network is
   not even in scope.
4. **`demo/demo-scope.ts` (pure).** `DEMO_COMPUTER_ID`, `isDemo(id)`, and
   `linkEffects(id)` → `{ lastAddress, push, discovery, outbox: "disk"|"memory", artifactCache: "disk"|"memory" }`;
   for the demo id every effect is off / memory. App.tsx reads this one plan at
   each site instead of sprinkling `if (isDemo)`.
5. **Store guard.** `computer-store.add` (and `setProject`/`setAddresses`)
   refuse `DEMO_COMPUTER_ID` loudly — defence in depth if a path is missed.
6. **App wiring (App.tsx).** «Try the demo» → set an in-memory `demoActive`
   flag → the computers list shows the demo row (badged) → `LINKS.open(DEMO_COMPUTER_ID)`
   branches to `openDemoComputer()` before `SOURCE.get` and skips
   `setLastAddress`/`PUSH.sync`/`foldDiscovery`; outbox/artifact cache use the
   memory variants for that id. Session header shows the «Demo» badge.
   **Exit** («Exit demo» on the demo row menu and the session header) →
   `LINKS` release → link close → clear demo memory stores → `demoActive=false`
   → navigate to the pairing/empty screen.
7. **UI (after the owner's pick).** Entry on the empty computers screen under
   the pair card and on `PairScreen`; testIDs `demo-try`, `demo-badge`,
   `demo-exit`. Mockup variants for step 0 (docs/MOCKUP-BRIEF.md, «nuovo»):
   - **A (recommended):** a secondary text button «Try the demo» under «Pair a
     computer»; badge = an outlined capsule «DEMO» next to the computer/session
     title.
   - **B:** a second card «No computer yet? Try the demo» below the pair card;
     badge = a full-width thin banner «Demo — nothing here is real · Exit».

### Files

1. `apps/mobile/src/demo/demo-script.ts` (new, pure)
2. `apps/mobile/src/demo/demo-peer.ts` (new)
3. `apps/mobile/src/demo/demo-scope.ts` (new, pure)
4. `apps/mobile/src/connection.ts` (extract `linkOver`, add `openDemoComputer`)
5. `apps/mobile/src/computer-store.ts` (refuse the reserved id)
6. `apps/mobile/App.tsx` (registry branch, effect plan, demo flag, exit)
7. `apps/mobile/src/screens/ComputersScreen.tsx`, `PairScreen.tsx`, session header (entry, badge, exit — after the mockup pick)
8. `apps/mobile/test/demo-*.test.ts` (new)
9. `apps/mobile/e2e/flows/61-demo.yaml` (new; number = next free)
10. `changelog.d/mobile-demo-mode.added.md`

No protocol, daemon, client or CLI change.

### Failure modes

- **F1 network reached** (a code path dials from the demo): impossible by
  construction — `openDemoComputer` has no socket deps and the channel factory
  returns the in-memory end; `client.redialNow()` re-runs the same factory.
  Pinned by T3.
- **F2 persistence leak** (outbox, artifact cache, Keychain last address, push
  registration, discovery writes): `linkEffects` turns each off; the store
  refuses the id (Design 5). Pinned by T4/T5. App log lines are allowed (no
  secrets, local) but carry `computer: "demo"`.
- **F3 unscripted method:** `MethodNotFound` → the app's existing older-daemon
  path (a section shows unavailable). Execution lists any screen that shows an
  error in the demo and either scripts the method or accepts it.
- **F4 exit mid-turn / mid-ask:** exit closes the link; the pending ask is
  dropped with the link (the broker's link-down path), timers are cancelled on
  channel close (`createChannelPair` closes both ends). Pinned by T6.
- **F5 client did not declare `permission_request`:** the peer skips the ask
  and runs the denied branch (daemon fallback rule) — never hangs.
- **F6 app backgrounded / killed in demo:** foreground gate suspend/resume works
  on the in-memory factory unchanged; a kill loses the demo (OD4), relaunch
  shows pairing (no demo row because nothing was persisted).
- **F7 a real computer is paired while the demo is active:** both rows coexist;
  the demo row stays badged; exiting removes only the demo.
- **F8 double tap «Try the demo»:** the registry's one-open-per-id rule
  (`apps/mobile/src/link-registry.ts:30-34`) dedups.

### Tests

All red first (on the tree without the module / without the guard), then green;
non-vacuity by mutation where noted.

- **T1 script validity** — every scripted update/result parses with its
  `@tentacle/protocol` schema. Mutation: corrupt one field → red.
- **T2 core journey (unit, real `RemoteClient`)** — `openDemoComputer()` →
  `initialize` → `session/list` → `open` → `prompt` → updates stream → a
  `permission_request` reaches the link's broker → allow →
  `tool_call` with `artifact` → `artifact/list` + `artifact/read` returns the
  chart bytes → turn end. Deny variant. Uses injected clock, `until` from
  `packages/client/test/support/fakes.ts`, no sleeps.
- **T3 no network** — with `globalThis.WebSocket` and `fetch` replaced by
  throwing stubs, T2's journey and a forced `redialNow()` pass. Mutation: make
  `openDemoComputer` call `openComputer` → red.
- **T4 effect plan** — `linkEffects(DEMO_COMPUTER_ID)` is all-off/memory;
  a real id is unchanged.
- **T5 no stored computer** — with a fake `ComputerStore`/Keychain spy: try
  demo → full turn → exit → the store saw zero writes and `list()` is empty;
  `add(DEMO_COMPUTER_ID …)` throws. (The eval's pinned test,
  `docs/eval/app-store-release.md:156`.)
- **T6 exit mid-ask** — exit while the ask is pending: link closed, peer
  timers stopped, no unhandled rejection.
- **Journey (Maestro, `61-demo.yaml`)**: fresh install → `demo-try` → open the
  session → send the prompt → permission sheet → Allow → chart artifact visible
  → `demo-badge` visible throughout → `demo-exit` → pairing screen, no computer
  row. Simulator screenshots of each step (they become the store screenshots).
  Cross-cutting rules crossed: blocking-update fallback (F5), permission routing
  through the link's single broker, auto-accept (off in the demo session; the
  peer never sends `auto_accept`).

## Execution

*— claude-opus-5-5, 2026-12-12 (round 1: logic slices; UI/wiring open)*

**Load-bearing check re-run** (holds): `openComputer` builds the client at
`connection.ts` over `gate.dial` only; `LINKS.open` is the one registry
(`App.tsx:858`); `createChannelPair` is exported from `@tentacle/transport`.
**Repro** re-run: `rg -il "try the demo|demo-mode|DEMO_COMPUTER" apps/mobile/src apps/mobile/App.tsx | wc -l` → `0`.
(The worktree had no `node_modules`; `bun install --frozen-lockfile` first.)

As built, in order:
1. `src/demo/demo-scope.ts` — `DEMO_COMPUTER_ID = "tentacle-demo"`, `isDemo`,
   `linkEffects` (Design 4).
2. `src/computer-store.ts` — `refuseDemo(id)` first in `add`, `setPush`,
   `setAddresses`, `setLastAddress`, `setProject` (Design 5): a loud rejection.
3. `src/demo/demo-script.ts` — pure data: history (2 turns, markdown + `fs_read`
   card), tour turn (`fs_read` → `fs_write` ask → allowed: result + `chart` tool
   + chart artifact + text / denied: refusal), later-prompt reply, cancel.
4. `src/demo/demo-peer.ts` — `createDemoWorld({ sha256, clock })`: every
   `dial()` is a fresh `createChannelPair()` + `RpcPeer` over the SAME state, so
   a redial re-attaches. Handles `initialize` (records `updates`),
   `session/list`, `session/open` (`create` makes an empty session; re-raises a
   pending ask to a re-attaching client), `session/snapshot`, `session/prompt`,
   `session/enqueue`, `session/resolve_permission` (+ `permission_resolved`),
   `session/detach`, `artifact/list`, `artifact/read`, notification
   `session/cancel`; else `MethodNotFound`. Update class per `UPDATE_CLASS`;
   blocking ask only to a declaring client, else the denied branch (F5).
5. `src/connection.ts` — extracted `linkOver(dial, opts)` (the ONE
   `RemoteClient` + broker + gate + `initialize` site); `openComputer` calls it;
   new `openDemoComputer({ world?, clock?, log? })` (no socket deps; `close`
   = `leaveComputer` then `world.close()`).
6. Tests: `test/demo-scope.test.ts` (T4, store half of T5),
   `test/demo-script.test.ts` (T1), `test/demo-link.test.ts` (T2 allow + deny +
   later reply, F5, T3 with `WebSocket`/`fetch` throwing + suspend/resume
   redial, T6 exit mid-ask and mid-stream).

**Drift from Implementation:**
- `blob/open` → `artifact/read`: `blob/open` is the upload path; the client reads
  artifacts with `artifact/read` (`remote-client.ts:3704`). Plan text corrected.
- The phone starts turns with `session/prompt` (`RemoteClient.prompt`), not
  only `enqueue`; both are served. `session/log` is not served — the attach
  path used `session/snapshot` (`resync: true`) and T2 passed without it.
- OD5's «plus one image» is not scripted (chart only); add if the owner wants it.
- Peer API is `createDemoWorld` (state + `dial`) rather than
  `createDemoPeer(channel, …)`: a redial needs a fresh channel to the same state.
- Store guard covers `setPush` too (every writer).

**Red → green:** T4/T5-store red on the property before the guard
(`expect(store.add(demo…)).rejects` → «Received promise that resolved»), green
after. T1/T2/T3/T6 target new modules (red = absent); non-vacuity by mutation:

| Mutation | Test | Result |
|---|---|---|
| denied `turn_end` `stopReason: "done"` | T1 | red (1 fail) |
| demo factory calls `fetch` before `world.dial()` | T3 | red (1 fail) |
| drop `world.close()` from the demo link's `close` | T6 | red (1 fail) |
| always raise the ask (drop `askable` fallback) | F5 | red (timeout, 1 fail) |

All reverted. Narrow run: `bun test` of demo-link, demo-script, demo-scope,
connection, computer-store, bundle-node-free → **87 pass, 0 fail**.
`tsc -p apps/mobile` clean; `biome check` on changed files clean.

**Not done (round 2):**
- Step 0 mockups A/B and the owner's pick (OD7) — still the gate for Design 7.
- Design 6 App wiring: `LINKS.open` branch to `openDemoComputer()` before
  `SOURCE.get`, `linkEffects` at `setLastAddress`/`PUSH.sync`/`foldDiscovery`,
  memory outbox (`outboxOf`, `App.tsx:614`, needs an in-memory `OutboxFs`) and
  memory artifact cache (`ARTIFACT_CACHE` is a module global used by
  `artifact-thumbnail.ts:35`, needs a per-id memory branch), `demoActive` flag
  and exit. T5's full app-level half (try → turn → exit → zero store writes)
  lands with it.
- Maestro `61-demo.yaml` + simulator screenshots; live use on the owner's iPhone.

### Fix round 1

*— claude-opus-5-5, 2026-12-12*

**Review r1 MEDIUM (changelog announces an unreachable feature) — PARTIAL.**
The part an executor can close is closed: the branch no longer ships a
changelog line for a button that does not exist. The rest (Design 6 wiring,
Design 7 entry/badge/exit, `61-demo.yaml`, T5 app half, live use) stays
blocked on the owner's mockup pick (OD7); Design 6 alone would still leave no
entry point, and its exit/badge are visual.

1. `changelog.d/mobile-demo-mode.added.md` removed (held). Re-add it with
   Design 7, text unchanged:
   `- **Try the demo on the iPhone app.** With no computer paired, «Try the demo» opens a scripted demo computer that runs in the app itself: a session with history, a live turn with a permission ask, and a chart. Nothing is stored and nothing leaves the phone; the demo is badged «Demo» and exiting returns to pairing.`
2. Guard test `apps/mobile/test/demo-scope.test.ts` («the changelog announces
   the demo only once the app reaches it»): if the fragment exists, `App.tsx`
   must reference `openDemoComputer` and `ComputersScreen.tsx`/`PairScreen.tsx`
   must carry `"demo-try"`. Vacuous (returns) without the fragment, by design.

**Red → green:** with the fragment present (the r1 tree) →
`expect(app.includes("openDemoComputer")).toBe(true)` «Received: false»,
3 pass / 1 fail; fragment removed → 4 pass / 0 fail. **Mutation:** re-adding
the fragment before the wiring is exactly the red run above (reverted).
`bunx biome check` on the test file: clean. E2E simulator gate not run: no
demo flow exists yet.

## Review

*— claude-opus-5-5, 2026-12-12* (fresh context; the same model family as the
planner, not the executor, which was deepseek)

**Verdict: REQUEST-CHANGES**: the branch cannot be merged yet. The logic slice
(Design 1–5) holds, but the feature is not built yet.

1. **MEDIUM: the feature cannot be reached, yet the branch ships its
   changelog.** `changelog.d/mobile-demo-mode.added.md:1` announces «Try the
   demo». Design 6/7 are still missing (no `App.tsx` branch in `LINKS.open`, no
   `linkEffects` call sites, no entry/badge/exit). So are the Maestro journey
   `61-demo.yaml` (§8/§10), T5's app-level half and live use. Failure: if this is
   merged now, the next release notes describe a button that does not exist.
   Nothing in the app calls `openDemoComputer`, `linkEffects` or `isDemo`
   (only the store guard does). The remaining step needs the owner's mockup
   pick (OD7).

**Gate (scoped):** the 6 touched test files: 87 pass / 0 fail. `bun run lint`:
clean. `bun run typecheck`: clean. Full `bun run test` and the e2e simulator
gate were not run. No demo flow exists to run, and the `linkOver` refactor of
`openComputer` is covered by `connection.test.ts`.

**Mutation:** dropping `refuseDemo` from `setLastAddress` makes
`demo-scope.test.ts` fail (1 fail). Reverted, and `git status` is clean. I did
not re-run the executor's 4 mutations.

**Attacks tried:**
- **F1 (network):** `openDemoComputer` has no socket dependencies. A redial is
  `world.dial()` (in memory), and a dial after close rejects. Holds.
- **F2 (store):** every store writer refuses the id. `isDemo` is an exact match,
  so a project-style id `tentacle-demo.<hex>` would not be refused. This is
  low: no demo path creates one.
- **§7 one session path:** `linkOver` is the single place `RemoteClient` is
  built, and `APP_CLIENT_OPTIONS` is unchanged. Holds.
- **§7 blocking:** the peer sends `permission_request` as mandatory only to a
  client that declared it, and otherwise skips the ask (F5). Holds.
- **Privacy:** no owner IP, user name, host name or key path appears in the
  diff. `/Users/demo/…` is a placeholder.

**Executor:** reported the scope it had not built honestly («Not done (round
2)»), and documented its drift.

### Round 2

*— claude-opus-5-5, 2026-12-12*

**Verdict: PASS** for the logic slice (Design 1–5). The task stays in
execution: Design 6/7, `61-demo.yaml`, the app half of T5 and live use still
wait on the owner's pick between mockup A and B (OD7).

- **r1 MEDIUM is fixed.** The fragment is removed, so the branch no longer
  announces a feature that cannot be reached. A guard in `demo-scope.test.ts`
  fails if the fragment comes back before `App.tsx` references
  `openDemoComputer` and a screen carries `"demo-try"`.
- **Mutation:** re-adding the fragment from the r1 commit gives 3 pass / 1 fail.
  Removed again, and `git status` is clean.
- **Gate (scoped):** the 6 touched test files give 88 pass / 0 fail.
  `bun run lint` and `bun run typecheck` are clean.
- **Regressions:** none. The diff is a test-only addition plus the deleted
  fragment.
- **Low (not blocking):** the guard only checks that the strings are present,
  not that the button actually opens the demo. The Maestro journey is the real
  check for that.
