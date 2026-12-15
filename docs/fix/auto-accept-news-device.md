# fix/auto-accept-news-device — Name the device that switched auto-accept on; stop announcing «off»

> **Status:** implementation (APPROVED — orchestrator decisions below, owner delegated the details)
> **Branch:** `fix/auto-accept-news-device`
> Type: fix · **Size:** M · **Blast:** cross-module · **Suited:** Sonnet executes (no §7 invariant moves; the trust question is decided here) + standard Review by Opus that red-teams the spoof proof
> **Changelog:** `changelog.d/auto-accept-news-device.changed.md` — one bullet: «**Auto-accept news names the device.** When another device switches auto-accept on, the phone and the terminal say which one (`Auto-accept on · from iPhone`); switching it off is no longer announced.»

## Context

*— claude-opus-5-5, 2026-12-15*

Owner 2026-12-15 («si grazie, mi piace l'idea di mostrare il nome del dispositivo da cui è stato fatto»), amending **D12** of `docs/feat/notices-wording.md` (row at `:26`):

1. **Always name the device.** «Auto-accept on · from another device» appears when the flipping client did not declare a name. The setter's name must be resolved by the daemon from the **authenticated principal** (paired device / local TUI / grant), never from free text the client chooses, so a client cannot claim another device's name.
2. **Only the switch-ON is news.** Switching it off from another device is no longer announced (the asks simply come back).

Unchanged: the client's own flip and a snapshot (open, re-attach) are never news; the wording stays English and follows notices-wording's writing rules.

Today's state, verified:
- `by` is picked once at `initialize` from what the client DECLARES: `this.autoAcceptBy = params.clientInfo?.host ?? params.clientInfo?.name` (`packages/daemon/src/connection.ts:1452`), used for `auto_accept` (`:667`) and `capabilities` (`:674`). So a paired phone can declare `host: "MacBook"` and every other client reads «from MacBook»; a TUI with no `host` gets «from tentacle» (the program name).
- Both surfaces announce OFF too: core `autoAcceptNotice(on, who)` renders `Auto-accept ${on ? "on" : "off"}` (`packages/core/src/notice.ts:49-51`); the phone calls it for every remote change (`apps/mobile/src/auto-accept-news.ts:28-37`), the TUI likewise (`packages/tui/src/App.tsx:958-975`).

**Repro** (2026-12-15, `.tentacle/tmp/auto-accept-news-device/repro.ts`, run from the worktree with `bun <path>`; its relative imports resolve to the repo-root checkout of `main`): a TUI (`host: "mac-hostname"`) opens a session on a `sharedAutoAccept` `SessionHost`; a `device` principal declaring `host: "MacBook"` sets auto-accept on, then off; a token client with no `host` sets it on.

```ts
// core of the script (full file in the scratch dir)
const tui = await dial(undefined, { name: "tentacle", version: "1.0.0", host: "mac-hostname" }, true);
const phone = await dial({ kind: "device", id: "ab".repeat(16) },
  { name: "tentacle-mobile", version: "1.0.0", host: "MacBook" });
await phone.peer.request("session/set_auto_accept", { sessionId: SESSION, on: true });
await phone.peer.request("session/set_auto_accept", { sessionId: SESSION, on: false });
const noHost = await dial(undefined, { name: "tentacle", version: "1.0.0" });
await noHost.peer.request("session/set_auto_accept", { sessionId: SESSION, on: true });
console.log("TUI got:", JSON.stringify(tui.aa()));
console.log("core OFF notice:", JSON.stringify(autoAcceptNotice(false, "MacBook")));
// phone: watchAutoAccept over a fake link, then a remote OFF update
```

```
TUI got: [{"type":"auto_accept","on":true,"by":"MacBook"},{"type":"auto_accept","on":false,"by":"MacBook"},{"type":"auto_accept","on":true,"by":"tentacle"}]
core OFF notice: {"level":"info","text":"Auto-accept off · from MacBook"}
phone on remote OFF: ["Auto-accept off · from iPhone"]
```

Three defects: the phone's **declared** name wins (spoofable), a TUI with no `host` is «tentacle», and OFF is announced on both surfaces.

## Implementation

*— claude-opus-5-5, 2026-12-15*

### Load-bearing assumption

**The daemon already knows, from authentication alone, a name for every principal that can flip auto-accept.**
- A **device** connection's principal is the registry entry whose key the Noise IK handshake proved: `authorize(remoteStatic, remotePqId)` (`packages/daemon/src/device-authority.ts:340-368`) admits `kind: "device"` only for an id in the registry snapshot, and the route builds `principal = { kind: "device", id: verdict.id }` (`packages/daemon/src/device-accept.ts:276-278`). Every registry entry has a validated `name` (`PairedDevice.name`, `device-store.ts:205-207`; read-back validation `:417`, `isPairingName` = one bounded line of ≤ 64, `protocol/src/pairing.ts:52,198-200`), made unique per project at pairing (`iPhone` → `iPhone (2)`, `device-store.ts:903-920`). The snapshot keeps only ids today (`device-authority.ts:221,728-750`) — the names are in the same loop's `registry.registry.devices`, so carrying them is a local change.
- A **token** connection on the plain route is either on this computer (loopback peer) or a remote holder of the bearer token (`ws-server.ts:5,29`; a non-loopback bind needs `--token`, `:368-377`). For a loopback peer the daemon names it itself: the computer's identity name (`loadOrCreateIdentity(configDir, { name: hostname() })`, `packages/cli/src/serve.ts:931`; `tentacle pair --name` sets it, `cli/src/pair.ts:513-514`) — the same name the phone already shows for this computer. The peer address is already readable there (`srv.requestIP(req)`, `ws-server.ts:427`).
- A **web** principal can never flip it: `session/set_auto_accept` and `session/set_capability` are in neither web allowlist (`packages/daemon/src/web-allowlist.ts:31-56`), so it is refused before any handler (`connection.ts:585-586`). A **pairing** principal may call only `device/pair` (`connection.ts:595`).
- The principal is fixed at the handshake, "never upgraded in place" (`connection.ts:270-272`), and `by` is already picked once at `initialize`, never per call (`connection.ts:1448-1452`).

### Preconditions

- `by` is a display-only, optional, bounded field already on the wire (`AutoAcceptUpdateSchema`, `packages/protocol/src/updates.ts:403-420`; class `display`, `:693`). Only its SOURCE changes → **no schema change, no `protocol.d/` note**; the doc comments at `updates.ts:403-420` and `session.ts:370-381` are updated to say where it comes from.
- `set_auto_accept` applies and emits `{ type: "auto_accept", on, by }` only on a change (`packages/daemon/src/hosted-session.ts:4835-4842`), to every attachment, own echo included.
- Only a client with the trust bit reads `auto_accept` (`packages/client/src/remote-client.ts:5554-5559`) or calls the setter (`:5180-5186`); a pod's laptop TUI has it off (`wireClientInfo`, `:5150-5153`; `sharedAutoAccept` set only by `connect.ts:345`, `worker.ts:237`, `daemon-dial`), so a pod flip is that TUI's own, local, and never news — nothing to name there (AGENTS §7 «pod is not trusted» untouched).
- Own flip / snapshot never news: phone `source !== "update" || on === was` (`auto-accept-news.ts:30-33`); TUI `was === null || was === on` and `remote()` (`App.tsx:958-966`). Kept as is.
- Surfaces still sanitize `by` (`sanitizeDisplay(oneLine(by))`, `auto-accept-news.ts:35-36`; `oneLine`, `App.tsx:971-974`) — kept: the name is trusted to be the right device's, not to be clean text.

### Design

**Daemon: the setter's name comes from the principal.** One pure function, `setterNameOf(principal, peerName, declaredHost)` in a new `packages/daemon/src/setter-name.ts`:

| principal | name | why |
|---|---|---|
| `device` | its registry name (`principal.name`) | the key the handshake proved; `clientInfo` is **ignored** |
| `token`, loopback peer | the computer's name (`peerName`, given by the transport) | the TUI runs on the daemon's computer; `clientInfo` ignored |
| `token`, no `peerName` (non-loopback `--token` client, or a Connection built without a transport name: worker, in-process) | `clientInfo.host` declared at `initialize` | the bearer token is the owner's own credential (it can approve every ask and run anything), so this is the owner naming their own computer, not one client naming another |
| `web`, `pairing` | `undefined` | cannot call the setter (allowlists above) |

The result is bounded to 64 characters; `clientInfo.name` (a program name) is never used again. `Connection` computes it once at `initialize` (replacing `connection.ts:1452`; rename the field `autoAcceptBy` → `setterName`), and passes it to both `setAutoAccept` (`:667`) and `setCapability` (`:674`) as today.

**Carrying the names.** `DeviceAuthority`'s snapshot gains `names: ReadonlyMap<id, name>` (filled in the `read()` loop for `devices` and `adoptable`, empty in `EMPTY`/broken); the `device` verdict gains `name`; `device-accept.ts` builds `{ kind: "device", id, name }` — extract that verdict → principal mapping into an exported `principalOf(verdict)` so the journey test goes through the real one. `ConnectionPrincipal`'s device member gains `readonly name?: string` (optional so existing test literals compile; absent ⇒ no name). `DeviceAuthority` exposes `computerName(): string | undefined` (the snapshot identity's `name`). `ws-server.ts` stamps `local: true` on a plain-route upgrade whose `requestIP` address is loopback (127.0.0.0/8, `::1`, `::ffff:127.x`; a small pure `isLoopbackAddress`), and gives such a `Connection` `peerName: options.computerName?.()`. `serve.ts` passes `computerName: () => authority?.computerName() ?? hostname()`.

**Clients: only ON is news.** Core `autoAcceptNotice(on, who)` becomes `Notice | undefined`: `undefined` when `on` is false; ON keeps `Auto-accept on · from ${who}` with «another device» only for a missing/blank `who`. ONE rule, in the shared pure module; the phone (`auto-accept-news.ts`) and the TUI (`App.tsx`) just skip `undefined`. Their own-flip/snapshot bookkeeping (`seen`, `autoAcceptSeenRef`) still advances on an OFF, so a later remote ON is still detected.

**Drift found during execution (client half — plan amended).** Verified:
`RemoteClient.output()`'s `auto_accept` branch calls `autoAcceptSnapshot(update.on)`
BEFORE `autoAcceptChanged(update.on, update.by)` (`remote-client.ts:5554-5559`).
The link applies the first as source `snapshot` (the TUI feed treats a snapshot as
not-news) and the second as an `update` whose value did not move — so it notifies
nobody. A real foreign flip therefore announces NOTHING on the TUI today (the
journey test's J1 was red on this, not on the name), while the phone (its own
`on === was` rule, reading the update directly) is unaffected. `autoAcceptSnapshot`
is documented as "the daemon's snapshot on an open/re-attach"; the `receive` path
already clears a matching `pendingSet`. Fix: drop that one call — `auto_accept` is
always an update, carrying its label in the same notification.

**«another device» remains only when the principal truly has no name:** (1) an older daemon that sends no `by`; (2) a non-loopback `--token` client that declares no `host` (an older or third-party client); (3) a `Connection` built with neither a transport name nor a declared host (test seams; the in-process worker serves one TUI, whose flips are its own). A paired device always has one.

#### Orchestrator decisions

1. **Laptop TUI's name: transport-vouched computer name for a loopback peer, declared host only for a remote token holder** — recommended and taken. Rejected: (a) declared host for every token client (free text, and `os.hostname()` differs from the name the phone shows when the user named the computer at pairing); (b) the daemon's computer name for every token client (wrong for a `connect --token` from another laptop). Does not weaken §7: `by` decides nothing, and the only free text left belongs to the owner's own credential.
2. **Device name fixed at the handshake**, like the principal (a re-pair is a new entry and a new connection; there is no in-place rename).
3. **No protocol change**: same field, same class; meaning («who set it») unchanged.
4. **The ON-only rule lives in core `autoAcceptNotice`**, not in each surface (one rule, both surfaces, AGENTS §7 pure modules).
5. **`capabilities.by` follows the same source** (same field today; its notice is hidden by D12 anyway).
6. **Out of scope, noted as debt:** `askedOn` still echoes the declared `clientInfo.host` (`connection.ts:1453`, `hosted-session.ts:2240`) — same spoof class, different feature; for the orchestrator to propose as a TODO item (TODO: ask first).

### Files

In dependency order:
1. `packages/protocol/src/updates.ts`, `packages/protocol/src/session.ts` — doc comments only (where `by` comes from).
2. `packages/core/src/notice.ts` — `autoAcceptNotice` → `Notice | undefined` (OFF ⇒ `undefined`).
3. `packages/daemon/src/setter-name.ts` (new, pure) — `setterNameOf`, `isLoopbackAddress` (or the latter in `ws-server.ts`).
4. `packages/daemon/src/device-authority.ts` — `Snapshot.names`, device verdict `name`, `computerName()`.
5. `packages/daemon/src/device-accept.ts` — `principalOf(verdict)` with `name`.
6. `packages/daemon/src/connection.ts` — device principal `name?`, option `peerName?`, `setterName` via `setterNameOf` at `initialize`.
7. `packages/daemon/src/ws-server.ts` — `SocketData.local`, option `computerName?: () => string | undefined`, `peerName` for a loopback plain connection.
8. `packages/cli/src/serve.ts` — pass `computerName` to `startWsServer` (`:1404`).
9. `packages/client/src/remote-client.ts` — the `auto_accept` branch drops its
   `autoAcceptSnapshot` call (drift above): an update stays an update, label included.
10. `apps/mobile/src/auto-accept-news.ts`, `packages/tui/src/App.tsx` — skip an `undefined` notice.
11. `docs/feat/notices-wording.md` — D12 row (`:26`) amended: «auto-accept switched ON from another device: shown on BOTH surfaces, naming the device (resolved by the daemon from the authenticated principal); switched OFF: not shown (owner 2026-12-15, `docs/fix/auto-accept-news-device.md`); MCP/skill/tool toggles: not shown.»
10. `changelog.d/auto-accept-news-device.changed.md`.

### Failure modes

- **Spoof:** a phone declaring `host: "MacBook"` → ignored, its registry name is used. A local process declaring any `host` over loopback → ignored, the computer's name. A web grant → cannot call the setter. Only a remote bearer-token holder's declared host is used, and that is the owner's credential.
- **A device paired under the computer's name** (the phone proposes «MacBook», the human approves at pairing): shown as named — the human chose it; dedupe is among devices only. Display only.
- **Remote token client behind a local reverse proxy** looks loopback → named as this computer. Display-only mislabel, documented; no decision reads it.
- **Version skew:** older daemon + new client → declared `by` as before, OFF hidden by the new client. New daemon + older client → right name; the older client still announces OFF (its own code). Converges at the next update of either side; nothing is decided by `by`.
- **Registry unreadable / identity missing:** no device is admitted at all (`authorize` returns false, `device-authority.ts:346-347`); `computerName` falls back to `hostname()`.
- **Legacy adoptable device:** name from its legacy entry (the `names` map covers `adoptable`).
- **Races:** ON then OFF quickly → one ON notice, OFF silent; ON, OFF, ON → two ON notices (one per change to on), never zero. The client's `seen` advances on OFF too. A foreign `auto_accept` must reach a surface as ONE `update` notification (drift above), never as a silent snapshot.
- **Empty/hostile name:** registry names are validated single lines ≤ 64; surfaces keep `oneLine`/`sanitizeDisplay`; a blank `by` reads «another device».

### Tests

Red before green on the asserted property (not an import error), each on current code first:
1. `packages/daemon/test/setter-name.test.ts` — the table above, incl. `device` + declared «MacBook» → registry name; token without `peerName` and without `host` → `undefined` (today: «tentacle»).
2. `packages/daemon/test/device-authority*.test.ts` — `authorize` of a registry device named «iPhone» → verdict `name: "iPhone"`; `computerName()` = identity name.
3. Connection-level (`packages/daemon/test/`, the `dial` shape of `web-grant-auto-accept-journey.test.ts:114-142`): device principal `{ id, name: "iPhone" }` declaring `host: "MacBook"` sets ON → every attachment's `auto_accept.by === "iPhone"` (red today: «MacBook»). **Spoof test.**
4. `ws-server` test: a loopback token client declaring `host: "spoof"` → `by` = the injected `computerName` (red today). Port: `port: 0` bound for real, never probe-then-reuse (§9).
5. Core: `autoAcceptNotice(false, "x") === undefined` (red); `autoAcceptNotice(true, "iPhone").text === "Auto-accept on · from iPhone"`; blank → «another device».
6. Phone `apps/mobile/test/auto-accept-news.test.ts`: remote OFF → no notice (red); remote ON with `lastBy` «MacBook» → «Auto-accept on · from MacBook»; own flip → none; snapshot → none; OFF then ON remote → one notice. (Not runnable in this workspace: `apps/mobile` is excluded from the install — CI does the same.)
7. Client `packages/client/test/session-auto-accept.test.ts`: another client's flip reaches `onChange` as source `update` WITH `lastBy` set in that same notification (red today: source `snapshot`, no name — the drift above).
7. TUI `packages/tui/test/session-auto-accept.test.tsx` (frames, `ink-testing-library`): remote ON → frame contains «Auto-accept on · from iPhone»; remote OFF → frame never contains «Auto-accept off» (red); own Shift+Tab → none.

**Core journeys** (AGENTS §8), one test file `packages/daemon/test/auto-accept-news-device-journey.test.ts`: real `SessionHost` (`sharedAutoAccept`), real `DeviceAuthority` over a scratch config dir (identity «MacBook», registry device «iPhone», as `web-grant-auto-accept-journey.test.ts:187-200`), the phone's principal from the real `principalOf(authority.authorize(…))`, the TUI as a token `Connection` with `peerName` = `authority.computerName()`; both clients are real `RemoteClient`s with `sharedAutoAccept: true` (the client fakes of `packages/client/test/session-auto-accept.test.ts`), each surface's notice computed by its real pure module (`watchAutoAccept` for the phone; the TUI feed + `autoAcceptNotice`).
- J1: the phone (declaring `host: "MacBook"`) switches ON → the TUI's notice is «Auto-accept on · from iPhone»; the phone gets none (own flip).
- J2: the TUI switches ON → the phone's notice is «Auto-accept on · from MacBook».
- J3: either switches OFF → no notice anywhere; the switch state still follows on both.
Cross-cutting rules crossed: auto-accept sharing (trust bit, own-echo rule), permission routing untouched (`by` decides nothing), forward-compat (`auto_accept` stays `display`). Red on current code (J1 reads «MacBook», J3 announces OFF); non-vacuity by mutation: make `setterNameOf` return the declared host → J1 and test 3 fail.

## Execution

As built, in the Implementation's dependency order. Reproduced first
(`.tentacle/tmp/auto-accept-news-device/repro.ts`, mobile part trimmed —
`apps/mobile` is not installed here): all three reported defects, i.e. a phone
declaring `host: "MacBook"` produced `by: "MacBook"`, a no-host local TUI
produced `by: "tentacle"`, and «Auto-accept off» was announced.

1. `packages/protocol/src/updates.ts`, `session.ts` — comments only, where `by`
   comes from (authenticated principal). No schema change, no
   `protocol.json` regeneration, `PROTOCOL_VERSION` untouched.
2. `packages/core/src/notice.ts:54` — `autoAcceptNotice(on, who)` is now
   `Notice | undefined` (OFF ⇒ `undefined`). One rule, both surfaces.
3. `packages/daemon/src/setter-name.ts` (new, pure) — `setterNameOf`
   (`:38`) and `isLoopbackAddress` (`:57`).
4. `packages/daemon/src/device-authority.ts` — `Snapshot.names` (`:233`),
   device verdict `name` (`:385`, `:396`), `computerName()` (`:507`).
5. `packages/daemon/src/device-accept.ts:51` — exported `principalOf(verdict)`
   carrying `name`; the pairing path (`:301`) uses it.
6. `packages/daemon/src/connection.ts` — device principal `name?`,
   `ConnectionOptions.peerName` (`:233`), `setterName` computed once at
   `initialize` via `setterNameOf` (`:1466`), used at both setter call sites
   (`:680`, `:687`).
7. `packages/daemon/src/ws-server.ts` — `SocketData.local` stamped from
   `isLoopbackAddress(requestIP)` on the plain upgrade (`:482-483`), option
   `computerName` (`:44`), `peerName` for a loopback plain connection
   (`:499-504`).
8. `packages/cli/src/serve.ts:1410` — `computerName: () => devices?.computerName() ?? hostname()`.
9. `packages/client/src/remote-client.ts` — the `auto_accept` branch
   (`:5561`) no longer calls `autoAcceptSnapshot` (drift below).
10. `packages/tui/src/App.tsx:972-973` — an `undefined` notice renders nothing.
11. `apps/mobile/src/auto-accept-news.ts:39-42` — same skip; the phone's rule
    (`on === was`) unchanged.
12. `docs/feat/notices-wording.md` D12 row amended;
    `changelog.d/auto-accept-news-device.changed.md` added.

**Drift (recorded in Implementation): the client half.** Taken as amended. With
the `autoAcceptSnapshot` call in place the link applied the flip as source
`snapshot` and the following `update` moved no value, so a foreign flip reached
no surface; dropping that one call was the whole fix. Evidence: restoring the
call made `packages/client/test/session-auto-accept.test.ts` read source
`snapshot` with no `lastBy`, and J1 read «MacBook» (the name half) — i.e. the
journey was red on ordering, not on the name. `autoAcceptSnapshot` stays for
the `open`/re-attach snapshot (`:5023`), which is what it documents.

**Tests.** New: `setter-name.test.ts`, `auto-accept-device-name.test.ts`
(spoof), `auto-accept-news-device-journey.test.ts` (J1/J2/J3, real
`DeviceAuthority` over a scratch dir, real `principalOf`, real `RemoteClient`s,
real `routingAutoAccept` feed). Updated: core `notice.test.ts`, TUI
`session-auto-accept.test.tsx`, client `session-auto-accept.test.ts`,
`device-authority.test.ts`, `project-pairing.test.ts`, `ws-server.test.ts`,
daemon `session-auto-accept.test.ts` (its helper now declares
`clientInfo.host`, as an old client does). Two more helpers pinned the OLD
source and were updated the same way (gate re-run): `daemon` and `client`
`session-capabilities.test.ts` declare `clientInfo.host` and still assert the
client's own name as `by` — the label is no longer the program name. The phone
test's hostile-name case now rides a real OFF → ON flip: two ONs in a row are
no change, and the daemon emits only on a change.

**Red before green** (each shown by mutation on the finished code):
- `autoAcceptNotice` forced back to always-`Notice` → core test red
  («Auto-accept off · from iPhone») and the TUI frame test red.
- the `autoAcceptSnapshot` call restored in `remote-client.ts` → client test
  red (source `snapshot`, no `by`) and J1 red.
- `setterNameOf` returning the declared host for a device → 4 fails (J1, two
  `setter-name` cases, the spoof test).
- `ws-server`'s `peerName` forced to `undefined` → 1 fail (loopback
  `computerName` test).

**Green, targeted runs only** (full `bun run check` is the orchestrator's):
setter-name + spoof + journey + ws-server 34 pass / 1 skip / 0 fail; the seven
touched daemon files 97 pass / 1 skip / 0 fail; cli `session-auto-accept` +
`shared-auto-accept` + `serve-devices` + `serve-autoaccept-unattended` + TUI
`auto-accept-feed` + `auto-accept-hint-render` + `notice-wording` 42 pass;
client 8; core 5; TUI `session-auto-accept` 7. `biome check` on the 23 changed
files, clean (it also caught three `env: {}` literals that needed
`as ExecutionEnvironment`, and a `toBe(undefined)`).

**PARTIAL:** item 10's phone test (`apps/mobile/test/auto-accept-news.test.ts`)
is updated but **cannot run here** — CI installs with
`--filter '!@tentacle/mobile'`, same as this workspace; the mobile half of the
journey is therefore exercised at the module's boundary only through its own
rule, never executed. **Not verified here:** `bun run typecheck` at the root
(the orchestrator runs it). Per-package `tsc -p packages/daemon` is noisy with
pre-existing failures (missing `@tentacle/browser`/`config` paths, `--jsx` not
set, so `RoutingAutoAccept` collapses); the only errors it reports in the
touched files are that same collapse class, and the root tsconfig sets
`jsx: react-jsx`, where it resolves.

**Left not done, deliberately:** `askedOn` still echoes the declared
`clientInfo.host` (same spoof class, different feature — debt item 6, for the
orchestrator to propose). `Review` below is left to the reviewer.

*— claude-sonnet-4-5, 2026-12-15*

## Review

*— claude-opus-5-5, 2026-12-15* (fresh context; same family as the planner, different from the DeepSeek executor)

**Verdict: APPROVE.** No HIGH/MEDIUM findings. Scope: `git diff main...HEAD`.

**Gate:** `bun run test` 27803 pass / 24 skip / 0 fail (1959 files; the diff adds no `.skip`/`skipIf`); touched files 135 pass / 1 skip; `apps/mobile/test/auto-accept-news.test.ts` 5/5 (it does run here); `bun run lint` clean; `bun run typecheck` clean. Mobile simulator gate not run: no e2e flow covers auto-accept (`apps/mobile/e2e/flows`), and the mobile change only skips an `undefined` notice, which the unit test covers.

**Premises (TRUE):** `by` came from `clientInfo.host ?? name` at `initialize` (diff of `connection.ts`). The registry name sits in the same `read()` loop (`device-authority.ts:765-768`). Web and pairing principals cannot reach the setter. The drift is real: `sync` applied the value as `snapshot` and `receive` then saw no change (`auto-accept-link.ts:111-119,178-194`). The TUI feed treats a `snapshot` as its own fact (`cli/src/session-auto-accept.ts:150-152`).

**Mutations** (each reverted; `git status` clean afterwards):
1. `setterNameOf` device → declared host: 4 tests fail (setter-name ×2, spoof test, journey).
2. `ws-server` `local = false`: the loopback `computerName` test fails.
3. Restore the `autoAcceptSnapshot` call in `remote-client`: client D12 test and journey fail.
4. `autoAcceptNotice` announces OFF again: core, TUI T4 and journey fail.
5. `principalOf` drops `name`: journey fails.

**Attacks tried:**
- (a) A phone declares another host → registry name used. Holds.
- (b) Dropping `sync` on an update loses a pending set or the confirmation → no. The confirmation still comes from the open snapshot (`remote-client.ts:5023`); a pending set is re-sent by `recovered()`/`sync`; `receive` clears a matching one. Holds.
- (c) Other `Connection` sites (`in-process-runtime`, `worker`, `pod-resident`, stdio, `external/session-driver`) → token with no `peerName` → declared host or `undefined`. Pods do not share auto-accept, so it is display only. Holds.
- (d) Loopback forms: `::1`, `::ffff:127.x`, 127/8 accepted; `127.0.0.999` rejected; the long form of `::1` falls back to the declared host. Display only.
- (e) Privacy scan of the diff: only RFC 5737 / test IPs and the generic names «MacBook»/«iPhone».

**Open (not code):**
- Live use on the owner's phone + TUI is not recorded in Execution (§10), so the task stays `execution` until the owner runs it.
- Nits: Files lists «10.» twice and Tests lists «7.» twice.
- Executor behaviour: it found and documented the real client drift instead of forcing the plan; scoped and honest.
