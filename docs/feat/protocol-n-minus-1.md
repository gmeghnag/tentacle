# feat/protocol-n-minus-1 — the daemon serves the phone app one protocol version back

> **Status:** execution (built; fresh-context Review and one live use on the owner's iPhone pending)
> **Branch:** `feat/protocol-n-minus-1`
> **Size:** L · **Blast:** load-bearing · **Suited:** Opus (claude-opus-5-5) executes; mandatory fresh-context Opus review that red-teams the §7 protocol rule, the single broker and auto-accept
> **Changelog:** `changelog.d/protocol-n-minus-1.added.md` — «**The daemon keeps serving the phone app one protocol version back.** An app build that is a release behind (or waiting in App Store review) keeps working after you update tentacle.»

## Context

*— claude-opus-5-5, 2026-12-23*

**Decision (owner, 2026-12-23).** From now on a tentacle daemon keeps serving
the iPhone app ONE protocol version back (N-1). The app is about to be public on
the App Store; Apple review takes days, and an installed app updates on its own
schedule, so the daemon and the app can no longer be assumed to move together.
This ends the pre-public «breaking changes are free, no compat shims» regime
(AGENTS §7) for the app ↔ daemon wire.

**First case.** `main` is `PROTOCOL_VERSION` 45 (`packages/protocol/src/version.ts:249`,
the decision-guard bump, commit `7bd2c9626`). App **build 22**, in Apple review
now, speaks **44** — the number released as **tentacle v0.16.0**
(`git show v0.16.0:packages/protocol/src/version.ts` → `PROTOCOL_VERSION = 44`).
tentacle **0.17** (the next release, carrying 45) must still serve build 22.

**Repro (capability missing), 2026-12-23.** The daemon accepts exactly one
number: `packages/daemon/src/connection.ts:1529`
`if (params.protocolVersion !== PROTOCOL_VERSION)` → `RpcError(VersionMismatch)`
(`:1531-1544`). A 44 `initialize` against a 45 daemon is therefore refused
before any session exists — build 22 against 0.17 shows the «update the
computer/app» notice (`apps/mobile/src/link-diagnosis.ts:101-120`) and nothing
else works. Executor: re-run as a test (`initialize {protocolVersion: 44}` on a
`Connection` built from `main`) and paste the refusal here before any edit.

### What changed between 44 and 45 (exact, from `git diff 0a873add4 7bd2c9626 -- packages/protocol/src`)

The auto-accept switch became three-state `off | on | guarded`
(`AutoAcceptModeSchema`, `packages/protocol/src/session.ts:2137`):

| Where | 44 | 45 | Kind of change |
|---|---|---|---|
| `session/set_auto_accept` params (`session.ts:2505-2509`) | `{sessionId, on: boolean}` | `{sessionId, mode}` | **renamed + widened** |
| its result (`session.ts:2512-2515`) | `{on: boolean}` | `{mode}` | **renamed + widened** |
| `auto_accept` update (`updates.ts:425`, class `display`, `updates.ts:714`) | `{type, on, by?}` | `{type, mode, by?}` | **renamed + widened** |
| `OpenParams.autoAccept` (`session.ts:2189`) | `boolean?` | `mode?` | **type changed** |
| `OpenResult.autoAccept` (`session.ts:2254`) | `boolean?` | `mode?` | **type changed** |
| `HandoverCarry` / `session/hold` result (`session.ts:2151-2154`) | `autoAccept?: true` | `mode?: "on" \| "guarded"` | **renamed** (laptop worker ↔ daemon only) |
| `OpenResult.guard` (`session.ts:2261`) | — | `boolean?` | additive |
| `clientCapabilities.guard` (`session.ts:310`) | — | `boolean?` | additive (client → daemon) |
| `permission_request.guard` (`permission.ts:262`, class `blocking`, `updates.ts:689`) | — | `{blocked: true, reason?}?` | additive, **meaning-bearing** |
| `permission_request.autoAnswer` value `"guard"` (`permission.ts:254`) | free string | new value | additive (string, no enum) |
| `session/record_guard` (`methods.ts:263`, `session-log.ts:282`) | — | new method | additive (laptop → its own worker only) |
| `guard` session-log entry (`session-log.ts`, `critical: false`) | — | new | on-disk, versioned separately — not wire |

Push and Live Activity payloads did **not** change in 45 (no diff under
`packages/protocol/src/push.ts`); the relay protocol did not change.

### What changed between 43 and 44 (to test the method on a second case)

`git diff 8f6a38b45 0a873add4 -- packages/protocol/src` (browser-asks-simplify):
`SessionCapabilities.browser.actions` (a REQUIRED `"ask" | "auto"` in 43) was
**removed**; `session/set_capability {kind: "browser", name: "auto"}` is now
refused with `InvalidParams`; `PermissionOption.field.choices` was added
(additive, gated by the option's `requires`, `permission.ts:31,73`); several
desktop fields were added with `.optional().catch(undefined)` (additive). A
43→44 step would have been: **fill** the removed required field with its
fail-closed value (`browser.actions: "ask"`) in every `capabilities` update and
`OpenResult.capabilities` sent to a 43 client, and **refuse** (already done
natively) the `auto` set a 43 client can still send. So the mechanism must
support four operations, and these two cases exercise all of them: *rename*,
*widen with a fail-closed projection*, *fill a removed required field*, *refuse
what the old shape cannot express*.

### Scope: which clients

| Client | Who updates it | Skew in practice | Covered |
|---|---|---|---|
| **iPhone app** (`device` principal, via relay) | the App Store, on its own schedule; review takes days | **both directions**, routinely | **yes — the guarantee and the journey test** |
| TUI `connect` / `attach` to a `serve` (`token` principal) | the same person, same `tentacle` install usually | rare (a remote `serve` on another machine) | mechanism accepts it (it is per connection, principal-blind), no extra guarantee or journey |
| ACP adapter (`packages/cli/src/acp-*.ts`) | ships inside the CLI | same as TUI | same as TUI |
| Web (`apps/web`, `web` principal) | not deployed yet (`scripts/web-build.ts:1-4`) | none today | mechanism accepts it; a guarantee is decided when web ships |
| Pod daemons (`run`/`attach`, `serve --stdio`) | the laptop uploads its own build | none | untouched: the client **never** falls back for a pod (*rev 1*, D7) — a pod is not trusted and must not pick the version the laptop speaks |
| Hand-over (laptop worker ↔ `serve`: `session/release`, `open{adopt}`, `session/hold`) | the same install | **real on one machine** (*rev 1*): updating tentacle restarts the daemon while old TUIs stay open | **refused** on a below-N connection by BOTH ends (daemon D4, client D7), never translated; converges as in Failure modes |

So: **one mechanism, applied per connection for every client kind**; the
promise (N-1 kept working, journey-tested, release-gated) is made for the
phone only.

## Implementation

*— claude-opus-5-5, 2026-12-23*

### Load-bearing assumption

**Every byte the daemon exchanges with a client after `initialize` passes
through one per-connection choke point that can be given that connection's
negotiated version.** Verified:

- inbound requests: one place, `RpcPeer.handleRequest`, which validates against
  the CURRENT `RequestSchemas` before the handler sees them
  (`packages/transport/src/peer.ts:402-412`) — so an old-shape param must be
  up-translated *before* that `safeParse`, not in the handler;
- request results: the same function, `sendFrame({… result})` (`peer.ts:422-427`);
- session updates: each attachment's `send`, built per connection in
  `Connection.open` (`packages/daemon/src/connection.ts:1826-1827`,
  `send: (update) => this.peer.notify(Notification.SessionUpdate, update)`);
  `notify` itself is unvalidated outbound (`peer.ts:248`) so a translated frame
  costs nothing extra;
- other notifications: `this.peer.notify(…)` calls inside `Connection`
  (`connection.ts:429, 432, 1316`) — the executor greps every
  `peer.notify` / `peer.request` in `connection.ts` and routes each through the
  connection's codec;
- daemon → client **requests** (*rev 1*, finding 2 — the original «laptop-only,
  refused below N» was false): `hooks/trust` goes to the PROMPTING client,
  any principal but web, the phone included (`connection.ts:2117-2125`,
  `this.peer.request(Method.HooksTrust, …)`). Refusing it below N would turn
  every trust answer into `false` — a behaviour change. So outbound requests go
  through the codec too: params down (after native validation,
  `peer.ts:173-180`), result up (before the native result parse,
  `peer.ts:518-519`). No 44→45 step touches them today (identity); the hook
  exists so a future bump that changes one has a place.

The per-connection precedent already exists: `updateTypes`, `hop`, `guard`,
`timeZone` are all per-connection state read once at `initialize`
(`connection.ts:1546-1580`), and the client already gates behaviour on the
daemon's handshake number (`IMAGES_PROTOCOL_VERSION`,
`packages/client/src/image-input.ts:28,176`).

### Preconditions

- `initialize` may be retried on the same socket after a refusal:
  `initialized` is set only after the version check passes
  (`connection.ts:1526-1546`). The app-side fallback (below) relies on this, and
  it holds for **every already-shipped daemon**, including 0.16.0.
- A refusal already carries the daemon's number: `VersionMismatchData.daemon.protocol`
  (`session.ts:414-418`), read by the app (`link-diagnosis.ts:109-120`) and the
  client (`packages/client/src/version-mismatch.ts:27`).
- Payloads are strip schemas (AGENTS §7 forward compat): a 44 client silently
  drops `permission_request.guard` and `OpenResult.guard`. That is exactly the
  desired projection for a guard-held ask (shown as an ordinary ask) — but it is
  *relied on*, so the down-step drops them explicitly too (no reliance on the
  old client's parser).
- A 44 client suppresses ANY ask that carries `autoAnswer`
  (`git show 0a873add4:packages/client/src/permission-router.ts:305`) — so
  `autoAnswer: "guard"` needs no translation.
- Single broker / auto-accept: a TUI requester answers asks itself when its
  (shared) auto-accept reads on (`packages/tui/src/permission-ui.ts:275,508`),
  and only the `guard` marker stops it for a host-held ask
  (`packages/client/src/permission-router.ts:194-201`). **Hence the
  load-bearing safety fact of this task: an old client that is told «on» while
  the host is `guarded` would auto-answer the asks the guard held — the guard
  bypassed.** The projection must be fail-closed.
- Hosted-session state: `setAutoAccept` is synchronous and lock-free
  (`packages/daemon/src/hosted-session.ts:5033-5050`); the guard-held marker is
  set on the ask update (`hosted-session.ts:2474-2479`).

### Design

**D1 — The window: `MIN_PROTOCOL_VERSION`.** (*Rev 2:* «the oldest app build live or in review» is now a file, `apps/mobile/store-builds.json`, and the release gate enforces it — D10.) `version.ts` gains
`export const MIN_PROTOCOL_VERSION = 44 as const;` beside `PROTOCOL_VERSION`.
It names the oldest client the daemon serves and is **set at release time**,
not at merge: «N-1» is one *release* back (the protocol of the app build that
is live or in review), because `protocol:bump` can assign several numbers in
one release window (two notes in one merge → +2). Raising it (dropping an old
app) is an owner decision recorded in the release notes, and deletes the steps
below it.

**D2 — One step per bump, in `@tentacle/protocol`.** A new folder
`packages/protocol/src/compat/` holds one module per breaking note, named by
the task slug (`compat/decision-guard.ts`), exporting a pure, React-free
`WireStep`:

```ts
interface WireStep {
  readonly slug: string;                     // the protocol.d note it belongs to
  // daemon side (new daemon, old client)
  upParams(method: string, raw: unknown, ctx: StepCtx): unknown | Refusal;  // old → new, validated against the OLD schema it carries
  downResult(method: string, result: unknown, ctx: StepCtx): unknown;       // new → old
  downUpdate(update: SessionUpdate, ctx: StepCtx): SessionUpdate | Refusal; // new → old
  // client side (new client, old daemon) — the mirror, D7
  downParams(method: string, params: unknown): unknown | Refusal;
  upResult(method: string, raw: unknown): unknown;
  upUpdate(raw: unknown): unknown;
  readonly touches: { methods: readonly string[]; updates: readonly string[] }; // pass-through for everything else
}
```

The step carries the **frozen old schemas** it needs (e.g.
`SetAutoAcceptParams44 = z.object({sessionId, on: z.boolean()})`), so a 44
frame is still fully validated — first against its own shape, then, once
translated, against the current one by `RpcPeer` as today. `protocol:bump`
writes the registry `compat/steps.ts` (`45 → decision-guard`, …), because the
number is unknown on the branch (AGENTS §7). A `WireCodec` for a negotiated
version `v` is the composition of the steps `(v, PROTOCOL_VERSION]` — identity
(and zero cost) for a native client; for an old one, only the method/update
names in `touches` are mapped (an O(1) set lookup on the streaming hot path).

**D3 — Negotiation (`initialize`).** `connection.ts:1529` becomes: accept
`MIN_PROTOCOL_VERSION ≤ v ≤ PROTOCOL_VERSION`; store
`this.codec = codecFor(v)` and answer `protocolVersion: v` (the version THIS
connection speaks — honest, and what the old client expects to read back,
`remote-client.ts:4567`). Outside the window → the same `VersionMismatch` as
today, and `VersionMismatchData.daemon` gains an optional `min` (additive) so a
newer client knows whether to retry lower (D7) and the notice can say «this
app is too old» vs «the computer is too old». `RpcPeer` gains one optional
option, `codec?: { inbound(method, raw): unknown | Refusal; result(method, r): unknown }`,
applied before `schema.params.safeParse` and before `sendFrame` (`peer.ts:407, 425`);
the `initialize` request itself is never translated (its shape is the one
thing every version shares). `Connection` passes its codec to the peer after a
successful `initialize`, and wraps every outbound `notify` and attachment
`send` (`connection.ts:1827`) through `codec.downUpdate`.

*Rev 1 (finding 2) — the peer hook replaces the two-entry interface above: the
four validated points, for both roles.* The `RpcPeer` `codec` option is
direction-neutral; each entry sits at the line where the peer already
validates, so the native schema still runs on the translated frame:

| Entry | Point in `peer.ts` | Daemon role (new daemon, old client) | Client role (new client, old daemon) |
|---|---|---|---|
| `inRequest(method, raw)` | before `schema.params.safeParse`, `:408` | `upParams` | `upParams` (daemon → client requests, e.g. `hooks/trust`) |
| `outResult(method, r)` | before `sendFrame({result})`, `:422-427` | `downResult` | `downResult` |
| `outRequest(method, p)` | AFTER the native params check, `:173-180` (validate as N, then project) | `downParams` (`hooks/trust` …) | `downParams` |
| `inResult(method, raw)` | before the result parse, `:518-519` | `upResult` | `upResult` |
| `inNotification(method, raw)` | before `NotificationSchemas[…].safeParse`, `:461` | identity (no client notification changed) | `upUpdate` |
| outbound `notify` | unvalidated (`peer.ts:248`): wrapped by the caller | `Connection` wraps with `downUpdate` | identity |

*Rev 2 (round 2, finding 3) — placement that allows a method rename.* The
name checks come before the parse points: `isMethodName` (`peer.ts:403`) and
`isNotificationName` (`:457`); an entry that returned params only would let a
future renamed method die as `MethodNotFound` before the codec. So the inbound
entries `inRequest` and `inNotification` run **before** the name check, and
every entry takes and returns `{method, params}` (results: `{method, result}`):

- inbound request: `codec.inRequest(rawMethod, raw)` → `{method, params}` (the
  N name and shape) → then `isMethodName` → `safeParse` → handler; its result
  goes out through `outResult(method /* N name */, r)`.
- inbound notification: `inNotification(rawMethod, raw)` → `{method, params}`
  → `isNotificationName` → `safeParse`.
- outbound request: native name check + params validation as N (`:172-180`),
  then `outRequest(method, p)` → `{method: wireMethod, params}` on the wire;
  the pending entry keeps the **N** name, so `inResult(pendingN, raw)` and the
  native result parse (`:518-519`) stay keyed on N.
- outbound `notify`: the caller's wrap returns `{method, params}`.

An unknown name the codec does not map passes unchanged and gets
`MethodNotFound` as today. So a rename is translated, not refused; D9 needs no
«rename = refusal» clause.

`WireStep` (D2) is therefore symmetric: `up/downParams`, `up/downResult`,
`up/downUpdate`, used by whichever end is newer. On the client the SAME codec
is installed on **both** peers of a link: the main one and the `blobLink` peer
(`remote-client.ts:4531`) — a blob frame never bypasses it.

*Rev 1 (finding 3) — the codec belongs to a handshake, not to a client.* The
link machine reconnects, and after a tentacle update the next daemon may speak
another version (the common case: app 45 linked at 44 to 0.16, then the
computer updates to 0.17). So:

- the client computes the codec inside `handshake` (`remote-client.ts:4535-4580`)
  from THAT handshake's answered `protocolVersion`, and installs it on the
  peers of THAT link only; a new link starts from identity and renegotiates;
- a command is encoded **at send time, on the current link** — never stored
  pre-encoded: the keyed re-sends (`prompt{turnId}`, `enqueue{id}`, a
  permission answer; `remote-client.ts:15`, `sessionCall(…, "keyed")`,
  `:5736`) and the phone's outbox (`apps/mobile/src/outbox.ts`) keep the
  native N params and pass through the link's codec when they go out;
- the daemon side is per `Connection` by construction (a new socket is a new
  `Connection`).

**D4 — The 45 step (`compat/decision-guard.ts`), exactly.**

| Direction | Frame | 44 client sees / sends | Rule |
|---|---|---|---|
| in | `set_auto_accept {on}` | → `{mode: on ? "on" : "off"}` | `on: false` always allowed (tightening). *Rev 3 (round 3 finding 1, owner answer A — supersedes the «refused» text that follows):* `on: true` while the session is `guarded` is **neutralized**, not refused: the step answers locally `LocalAnswer{result: {on: false}, updates: [auto_accept {on: false}]}` — the mode does not change, the corrective update goes to THIS connection only, **before** the success result (see «D4a»). Superseded rev-1 text: `on: true` **refused** when the session is `guarded`: never a silent loosening by a person who was shown «off». *(Rev 3: read «refused» as «neutralized», D4a; `ProtocolSkew` `auto_accept_guarded` is no longer used — `ProtocolSkew` stays for `same_build_only`.)* *Rev 1 (finding 5):* the refusal is in the step itself — `StepCtx` carries a synchronous read of the session's live mode (`autoAcceptMode(sessionId)`, a getter over the state `hosted-session.ts:5033-5050` sets, no lock, §7), so `upParams` returns the `Refusal` and `Connection` has no per-version branch (D9: translation only in the codec). Error: a NEW domain code `ProtocolSkew` (next free, `-32024`, after `ReleaseRefused: -32023`, `packages/protocol/src/jsonrpc.ts:106`) with `data.reason: "auto_accept_guarded"` and the text «auto-accept is in a mode this app cannot show — update the app». Not `InvalidParams`: a 44 TUI reads `InvalidParams` on a hand-over path as «the daemon does not hold this session» (`packages/cli/src/session-hop.ts:648`). An old client shows an unknown code's `message` verbatim — pinned by a test against the frozen 44 client (T7). |
| in | `session/open {autoAccept: boolean}` | `true → "on"`, `false → "off"` | |
| out | `set_auto_accept` result `{mode}` | `{on: mode === "on"}` | `guarded → false` |
| out | `auto_accept {mode, by}` | `{on: mode === "on", by}` | `guarded → false` (fail-closed, see Preconditions) |
| out | `OpenResult {autoAccept, guard}` | `autoAccept: mode === "on"`, `guard` dropped | |
| out | `permission_request {guard}` | `guard` dropped | the held ask reaches the old client as an ORDINARY ask: a person answers it. `autoAnswer: "guard"` passes as is (the 44 router suppresses any `autoAnswer`). |
| — | `session/record_guard`, `session/hold`, `open{adopt}` | refused on a connection below `PROTOCOL_VERSION` | hand-over and laptop-worker paths are same-build only: `ProtocolSkew` with `data.reason: "same_build_only"`, «hand-over needs the same tentacle version on both ends» (*rev 1*: not `InvalidParams`, see above). Never translated. The client refuses them itself too (D7). |
| — | `session/release` | refused on a connection below `PROTOCOL_VERSION` | *Rev 2 (round 2, finding 1):* NOT `ProtocolSkew` — `ReleaseRefused` (`jsonrpc.ts:106`) with a NEW reason `protocol_skew` added to `ReleaseRefusedReason` / `RELEASE_REFUSED_REASONS` (`packages/protocol/src/session.ts:2719-2741`). Why: the 0.16 release branch knows only `ReleaseRefused` and `UnknownSession`/`InvalidParams`; any other code is read as a LINK error and, the sidecar saying `daemon`, shows «the daemon did not answer — the session stays there; retry» (`git show v0.16.0:packages/cli/src/session-hop.ts`, lines 653-664) — false, and an invitation to retry forever. With `ReleaseRefused` + an unknown reason, 0.16 shows the TRUE generic «the daemon could not let go of this session» (`isReleaseRefusedReason` false, v0.16 lines 643-647; an unknown reason is additive, `jsonrpc.ts:99-104`). A 45 TUI words `protocol_skew` as «hand-over needs the same tentacle version on both ends» (`releaseRefusedText`, `packages/daemon/src/session-release.ts:51`). |
| out | `hooks/trust` (daemon → client request) | unchanged in 45 | identity step; goes through the codec (*rev 1*, finding 2), never refused |

The honest gap, stated: a 44 phone watching a `guarded` session sees the
switch **off** while the host still auto-answers what the guard lets through
(each such ask arrives already answered, `autoAnswer: "guard"`, so the phone
shows it resolved). That is the fail-closed lie (owner answer A); the opposite (`on`) would let
an old TUI requester answer the asks the guard held. *Rev 1 (finding 7):* the 44
phone also loses the «Guardrail: <reason>» line on a held ask
(`apps/mobile/src/ask-card.ts:204`) — it sees a plain ask. And the `on: true`
neutralization (rev 3, D4a) is UX, not a guarantee: a person can still go `guarded` → `off`
(allowed, tightening) → `on` with two informed taps; that is a person's
decision, accepted. **OD1 — decided by the owner: A** (see «Owner answers»).

**D4a — Why a neutralized success, not a refusal (rev 3, round 3 finding 1;
owner answer A).** *(As built after the code review, F2: the step does not
answer by itself — it turns the ON into «set guarded», a no-op the handler
still runs with every caller check; the session re-announces its mode only
after that handler succeeded, then the result goes down. See Execution.)* The deployed 0.16 client sets auto-accept **optimistically**
and does not undo it on an error. `git show v0.16.0:packages/client/src/auto-accept-link.ts`:
`set(on)` first `apply(on, "own")` («Locally at once: OFF bites here, ON grants
what is on screen»), then `sendNow` (lines 157-169); `sendNow` sets
`pendingSet = on` and clears it only on success (`done()`, lines 122-140); on
an error `value` and `pendingSet` stay `true`, and `recovered()` / `sync`
re-send it at every reconnect (lines 185-207). The phone keeps that value on
purpose: «the shown value is the LINK's own» (v0.16
`apps/mobile/src/session-info-controller.ts:849-864`). While `current()` is
true, the phone's sheet answers every eligible NEW ask `allow_once` by itself
(v0.16 `apps/mobile/src/permission-sheet.ts:574-584`, eligibility `:642-658`),
with `AUTO_ACCEPT_RESPONSE = {allowed: true, scope: "once"}` (`:244`), no
marker: the daemon cannot tell it from a tap. A guard-held ask reaches a 44
client with no `guard` and no `autoAnswer` (D4), so it IS eligible. The 0.16
TUI shares the link and also grants the ask on screen at the flip (v0.16
`packages/tui/src/permission-ui.ts:493-511`). So the rev-1 refusal left the old
client's switch ON and let it answer the asks the guard held — the guard
bypassed — and its re-send could later loosen a session a 45 client had moved
`guarded → off`.

The neutralized answer, verified against that code:

1. `auto_accept {on: false}` (to this connection) → `receive(false)` sets
   `value = false` (lines 175-178): the switch shows off, `eligible` is false.
2. the success `{on: false}` → `done()` clears `pendingSet` (`pendingSet === on`):
   nothing is re-sent on reconnect. (The result's value itself is not applied
   by 0.16 — v0.16 `remote-client.ts:5242` only returns it — hence step 1.)
3. **Ordering closes the window for new asks.** Both frames go out
   synchronously from the codec's `inRequest`, before the handler and before
   any later frame of that connection; the client processes one ordered
   channel, so every ask the daemon raises after handling the tap arrives
   after `value = false` and reaches a person.
4. **The daemon keeps no state about it** (owner: no resend on reconnect): a
   re-attach's `OpenResult.autoAccept` is the plain projection (`guarded →
   false`).

Residual, stated: (i) asks the daemon had already sent before it handled the
tap and that the client receives between its tap and the correction (under one
one-way latency) are answered by the 0.16 client; (ii) the 0.16 TUI grants the
ask that is ON SCREEN at the flip — a person's tap with that ask visible;
(iii) a link drop exactly between the corrective update and the result leaves
`pendingSet` true: the client re-sends `on: true` at reconnect, neutralized
again if still `guarded`, applied (and broadcast `on`) if a 45 client moved the
session to `off` meanwhile — the person's own last tap, shown to every client.
Each is `allow_once`, never a lasting approval. The phone shows no error
message (the 0.16 `autoAcceptError` path is not reached): the switch simply
returns to off. That is not a silent drop: the client is told the truth at once.

**D5 — Refusals, generally.** *Rev 3 (round 3 finding 2) — one result type for
every codec entry:*

```ts
type StepOutcome<T> =
  | T                                                         // {method, params} / {method, result} / update
  | Refusal      /* {kind: "refusal", code, message, data?} */ // e.g. ProtocolSkew{reason}, ReleaseRefused{reason: "protocol_skew"}
  | LocalAnswer  /* {kind: "local", result, updates} */;       // inRequest only: answer without the handler (D4a)
```

`inRequest` returns `StepOutcome<{method, params}>`: a `Refusal` becomes the
request's RPC error with its `data`; a `LocalAnswer` sends its `updates`
(through the connection's outbound `notify`, in order) and then its `result`,
and the handler never runs. Other entries return `StepOutcome<T>` without
`LocalAnswer`. A step returns a `Refusal` for what the old shape cannot
express, and a `LocalAnswer` only where an old client's optimistic local state
would not undo itself on an error (D4a); the daemon answers a refusal as an RPC
error (requests) or, for an update it cannot project at all, see Failure modes.
Neither is ever a downgrade of the person's decision (the decision-guard rule
«never downgraded» extends to old clients).

**D6 — Forward-compat classes still hold.** A *new* update kind added at N is
not in the old client's `clientCapabilities.updates`, so a new `blocking` kind
already falls back (§7, `connection.ts:1548-1551`); a new `mandatory` kind must
now come with a step that gives the old client its fallback (e.g. a `resync`) —
or be `display`. The step test (Tests T4) enforces it.

**D7 — App side: the app also accepts a daemon one version back. Yes, needed.**
*Rev 1 (finding 1) — narrowed: the fallback is towards a `serve` only, behind
an explicit trust bit.* `RemoteClient` is shared by the phone, `connect`, the
worker, the hop and pod `run`/`attach`, and `daemonKind` defaults to `"serve"`
(`remote-client.ts:724,1414`), so keying on it would fail OPEN. Instead a new
option `acceptOlderDaemon?: boolean`, default OFF, of the same fail-closed kind
as `sharedAutoAccept` (`remote-client.ts:735-747`): set ONLY by the phone and
`connect`; never by the worker (same build), the hop to the project's `serve`
(hand-over is same-build only), pod `run`/`attach` (a pod is not trusted: with
the bit off, a pod answering `VersionMismatch{daemon.protocol: 44}` gets the
plain refusal — it cannot pick the version the laptop speaks) or the relay.
*Rev 2 (round 2, finding 4) — every `RemoteClient` construction site
(`rg 'new RemoteClient\('`, non-test), and the bit:*

| Site | Who | `acceptOlderDaemon` |
|---|---|---|
| `apps/mobile/src/connection.ts:518` | the phone | **on** |
| `packages/cli/src/connect.ts:325` | `tentacle connect` | **on** |
| `packages/cli/src/local-runtime.ts:1485` (`createLocalRuntime`) | every laptop runtime: the in-process worker (`in-process-runtime.ts:83`), pod `run`/`attach` (`engine-runtime.ts:926,1405`), the hop and ACP via `daemon-dial.ts:188`, the inner one at `local-runtime.ts:2214` | **never** — `createLocalRuntime` does not accept the option at all (not a default to forget), so no caller can pass it |
| `apps/web/src/web-session.ts:269` | the web client | **never** (web ships later; decided then) |
| `packages/cli/src/web-grants-admin.ts:69` | web grants admin (denyAll broker) | **never** |
| `apps/mobile/e2e/seed.ts:66,250,357`, `apps/mobile/e2e/run.ts:2568` | e2e harness | never (they drive the current daemon) |

T5c gains one line: `createLocalRuntime`'s options type has no
`acceptOlderDaemon` (a type-level test), and a `createLocalRuntime` client
given `VersionMismatch{44}` does not retry.

With a negotiated version below N the client also **refuses by itself**, before
any byte, `open{adopt}`, `session/release`, `session/hold` and
`session/record_guard` — the hop shows «hand-over needs the same tentacle
version on both ends». This holds against an already-released daemon (0.16)
that has no daemon-side refusal: a 45 laptop never hands a 45-format carry or
marker to a 44 daemon. The text below is valid within those limits.

The App Store updates the app *before* most people update tentacle, so «app
N+1, daemon N» is the **common** skew, not the rare one. Mechanism, working
against every already-shipped daemon (no daemon change needed): the client
sends `initialize {protocolVersion: N}`; on `VersionMismatch` whose
`data.daemon.protocol` is within the app's own `[MIN_PROTOCOL_VERSION, N)`, it
re-sends `initialize` with that number **on the same socket** (Preconditions)
and installs the mirror codec (`downParams` / `upResult` / `upUpdate`) in its
`RpcPeer`. Lives in `RemoteClient` (`remote-client.ts:~4537-4579`), so the TUI
and ACP get it for free; the app gets it by building. The client-side mirror
of D4: a 45 app on a 44 daemon offers no `guarded` (the daemon answers
`OpenResult` without `guard`, already handled), maps `{on}` back to `mode`, and
never calls `record_guard` (the existing «older daemon answers
`MethodNotFound`» path, `session-log.ts` comment above `RecordGuardParamsSchema`).

**D8 — Push payloads are not gated by `initialize`.** A push/Live Activity
payload (`device/push_*`, sealed, relay) reaches the app whatever it speaks.
New rule (AGENTS text below): a push payload change stays readable by the
`MIN_PROTOCOL_VERSION` app (additive only), or the daemon keeps sending the old
shape to devices registered with an old version (`device/push_register` stores
the device's handshake version — the executor verifies whether that needs a
field). Nothing changed in 45, so no work now beyond the rule and a test.

**D9 — AGENTS §7 rule change (the new text).** Replace the sub-bullet
«Pre-public (now): breaking changes are allowed when they improve the design…
do NOT add compat shims…» with:

> - **N-1: the daemon serves the app one release back (owner 2026-12-23).**
>   A breaking change is still allowed when it improves the design, and still
>   bumps `PROTOCOL_VERSION` through a `protocol.d/` note — but the daemon keeps
>   serving every client from `MIN_PROTOCOL_VERSION` (the protocol of the
>   oldest app build live or in App Store review; raised only at a release, by
>   the owner) up to `PROTOCOL_VERSION`. So every breaking note ships a
>   `WireStep` in `packages/protocol/src/compat/<slug>.ts` that translates its
>   change both ways for one connection: up the old client's params, down the
>   results and updates it receives, and **refuses** — never downgrades, never
>   silently drops — what the old shape cannot express. Where the old client
>   applies a command optimistically and would not undo it on an error, the
>   step instead answers success without effect and at once sends that
>   connection the update that corrects its local state (read the deployed
>   client's code for every command a step refuses). A projection of a new
>   value onto an old field is **fail-closed**: the old client must never be
>   able to answer, allow or loosen more than the person allowed. The version is
>   per connection (negotiated at `initialize`); the translation lives only at
>   the connection's codec, never in `HostedSession`, the agent loop or a
>   component. Same-build-only paths (hand-over, pod, the laptop's worker) are
>   refused below `PROTOCOL_VERSION`, not translated. The client (and so the
>   app) mirrors it: it retries `initialize` one version down on a
>   `VersionMismatch` within its own window. Push payloads are not gated by
>   `initialize`: they change additively only. Design:
>   `docs/feat/protocol-n-minus-1.md`.

and in «Truly breaking»: «→ a `protocol.d/` note **and its `compat/` step**,
folded into a `PROTOCOL_VERSION` bump at merge». The «mandatory» class line
gains «…or a `compat/` step giving the old client its fallback». The
`app-unpublished-compat` working rule (clean breaks until published) ends here.

**D10 — `protocol:bump` and the notes.** A `protocol.d/<slug>.md` note gains a
required section `## N-1`: what an N-1 client sees for each changed frame, what
is refused, and the step's path (or «additive: identity step» — a note that
forces a bump but changes no shape, like 30, still names why the old meaning is
safe or refused). `scripts/protocol-bump.ts` (pure `parseNotes`) refuses a note
without it, checks that `compat/<slug>.ts` exists, writes the number → slug
registry (`compat/steps.ts`), and folds the `## N-1` text into the `// N:`
comment beside the reason. At release, `bun run release` refuses to ship when
the registry does not cover `(MIN_PROTOCOL_VERSION, PROTOCOL_VERSION]`, and
prunes steps at or below a raised `MIN`.

*Rev 2 (round 2, finding 2) — the gate measures the app builds, not the
tag.* The rev-1 bound below (last `v*` tag) equals «the oldest app» only when
tentacle and the app move together — the opposite of this task's case. Example:
build 22 (44) still the latest live, 0.17 (45) and 0.18 (46) ship; at 0.18 the
last tag says 45, so raising `MIN` to 45 would pass and break build 22. So:

- a versioned registry `apps/mobile/store-builds.json` of every app build sent
  to the store: `[{build, protocol, state, date}]`, `state` ∈
  `in_review | live | removed`, parsed by a strict schema in
  `scripts/release-plan.ts` (an unknown state is a refusal, never «removed»).
  Seed: `{build: 21, protocol: 43, state: "removed"}`,
  `{build: 22, protocol: 44, state: "in_review"}`.
- Updated by hand by whoever submits (a row at submission, `in_review`;
  `live` when Apple approves; `removed` only when the owner decides that build
  no longer needs serving — a superseded build is still installed on phones
  that do not auto-update, so «superseded» is NOT «removed»).
- **First bound (the promise):** `bun run release` refuses when
  `MIN_PROTOCOL_VERSION > min(protocol of every non-removed build)`. An empty
  set of non-removed builds refuses too (fail-closed: the registry is wrong).
- **Second bound (kept from rev 1):** `MIN_PROTOCOL_VERSION ≤ PROTOCOL_VERSION@<last v* tag>`.
- Override for both: only the owner's `--drop-protocol <n>`, recorded as a
  `removed` changelog entry.

*Rev 1 (finding 4) — the release gate keeps the promise, not only the
coverage* (now the second bound): `scripts/release.ts` already fetches and lists tags
(`release.ts:98-99,133`). Its pure plan step (`scripts/release-plan.ts`) gains:
read `PROTOCOL_VERSION` at the last released `v*` tag (`git show
<tag>:packages/protocol/src/version.ts`) and **refuse** when
`MIN_PROTOCOL_VERSION > PROTOCOL_VERSION@<last tag>` — that would drop the app
speaking the live release's protocol (build 22 ↔ v0.16.0 ↔ 44). The only
override is an explicit owner flag (`--drop-protocol <n>`), whose use the
release writes into its changelog as a `removed` entry.

### Files (dependency order)

1. `packages/protocol/src/version.ts` — `MIN_PROTOCOL_VERSION`.
2. `packages/protocol/src/compat/{types,codec,steps,decision-guard}.ts` (new) + export from the package index.
3. `packages/protocol/src/session.ts` — `VersionMismatchData.daemon.min?` (additive).
4. `packages/transport/src/peer.ts` — the optional `codec` hook (`:407`, `:425`).
5. `packages/daemon/src/connection.ts` — `initialize` window (`:1529`), codec install, outbound wrapping (`:1827` and every `peer.notify`/`peer.request`), the D4 `set_auto_accept` refusal and the same-build-only refusals (`:706-708` and the hand-over cases).
6. `packages/daemon/src/version-mismatch.ts` — words for «app too old» with `min`.
7. `packages/client/src/remote-client.ts` (`handshake` `:4535-4580`, `blobLink` `:4531`, options `:720-760`) + `version-mismatch.ts` — D7 retry behind `acceptOlderDaemon`, the codec per handshake on both peers, the client-side same-build refusals; `packages/cli/src/connect.ts` and the phone's client setup set the bit (*rev 1*).
8. `apps/mobile/src/link-diagnosis.ts` — read `min` for the notice (text only).
9. `scripts/protocol-bump.ts` (+ its test), `scripts/release.ts` + `scripts/release-plan.ts` (+ test) — D10, the rev-1 tag bound and the rev-2 registry bound; `apps/mobile/store-builds.json` (new, seeded with builds 21 and 22) (*rev 2*).
9a. `packages/protocol/test/release.test.ts:45` (pins `RELEASE_REFUSED_REASONS`) and `packages/daemon/test/session-release.test.ts:43` (iterates the reasons) gain `protocol_skew` (*rev 3*, round 3 nit 4). `packages/protocol/src/session.ts` — `ReleaseRefusedReason` gains `protocol_skew` (`:2719-2741`); `releaseRefusedText` (`packages/daemon/src/session-release.ts:51`, imported at `session-hop.ts:19`) words it (*rev 2*).
9b. `packages/protocol/src/jsonrpc.ts` — `DomainErrorCode.ProtocolSkew` (`-32024`) + its reason enum (*rev 1*).
9c. `packages/cli/src/session-hop.ts` — words for `ProtocolSkew` `same_build_only` (*rev 1*); `apps/mobile/src/outbox.ts` — verify it stores native params, encoded at send (*rev 1*).
10. `AGENTS.md` §7 (D9), `docs/feat/protocol-version-at-merge.md` (note format), `docs/feat/protocol-v10-forward-compat.md` (cross-ref).
11. `changelog.d/protocol-n-minus-1.added.md`.
12. `scripts/compat-vendor.ts` (new) + `packages/daemon/test/compat/v0.16.0/` (generated, Biome/tsconfig-excluded) + its manifest test (*rev 3*, J1).

Splitting (owner may prefer): **slices S1–S4 (1–6, 9–11) are the 0.17 release
blocker**; S5 (7–8, the app/client side) is needed before the next app build is
submitted. One branch is fine (L, no XL); split only if the owner wants 0.17
out before S5.

### Failure modes

| Mode | Convergence |
|---|---|
| Client below `MIN` | `VersionMismatch` as today, with `daemon.min`: the app says «update the app». |
| Client above the daemon (app updated first) | daemon refuses (it cannot know the future); the app retries at `data.daemon.protocol` if within its own window (D7), else the «update the computer» notice. |
| An old daemon (≤ 0.16) and a new app | the retry works there too (Preconditions); no daemon change required. |
| A step throws on a request | `InternalError` for that one request (the peer's existing path, `peer.ts:428-440`); logged. |
| A step cannot project an UPDATE (`Refusal` or throw) | never a silent drop: the connection sends a `resync`-class notice where one exists; for a `blocking` kind (`permission_request`) the attachment is detached so the no-client fallback runs (`docs/fix/web-asks-wait-phone.md` mechanism) and the connection is closed with an error the client shows. Executor: confirm which update kinds can hit this (for the 45 step: none — every 45 shape has a projection). |
| Race: a 45 client sets `guarded` while a 44 one sets `on` | `setAutoAccept` is synchronous with one total order (`hosted-session.ts:5025-5032`); the 44 set is checked against the mode at handling time: neutralized if `guarded` by then (*rev 3*, D4a), else applied and then overwritten by the later `guarded` (the 44 client receives `on: false`). |
| Guard-held ask on a 44 phone | arrives with no `guard`, no `autoAnswer` → an ordinary ask a person answers (desired). |
| 44 phone sets `on` while `guarded` | *Rev 3 (round 3 finding 1 — the rev-1 row «refused, the switch stays off» was false: 0.16 keeps it ON locally):* neutralized — corrective `auto_accept {on: false}` then success `{on: false}`; the 0.16 link goes back to off and clears its pending set (v0.16 `auto-accept-link.ts:122-140,175-178`); the next guard-held ask reaches a person; nothing re-sent on reconnect. Residuals (i)–(iii) in D4a. |
| Hand-over attempted across versions | refused, nothing moves (the laptop's existing refusal path keeps the session where it is). |
| *Rev 1 (finding 6):* same-machine hand-over across an upgrade — tentacle updated, `serve` restarted at 45, an old 44 TUI still open tries `/remote-control` (adopt) or takes a session back (release) | The new daemon refuses with `ProtocolSkew same_build_only`. Adopt: the 44 TUI has already written the `host: "daemon"` marker, so it takes back through its existing `adoptFailed` path (`session-hop.ts:526-528`), the session stays the laptop's. Release (*rev 2*, round 2 finding 1 — the rev-1 text «the 44 TUI shows the message verbatim» was false, 0.16 has no such branch): the daemon answers `ReleaseRefused{reason: "protocol_skew"}`; a refused release changes nothing (`session.ts:2684`), the daemon keeps it; the 0.16 TUI shows «the daemon could not let go of this session» (true, generic), never «did not answer — retry» nor «does not hold this session». Adopt: the premise holds — 0.16's `adoptFailed` puts the daemon's message in parentheses (v0.16 `session-hop.ts:531,545-559`). Opposite direction (45 TUI, 44 daemon still running): the 45 client never falls back on the hop (D7), so it gets `VersionMismatch` at `initialize`, nothing moves. |
| *Rev 2 (round 2, attacks):* a 44 TUI, now past `initialize` thanks to N-1, writes the `host: "daemon"` marker with its 44 carry (`autoAccept: true`) and crashes before the takeBack that the refused `adopt` triggers | an orphan marker, a path new with N-1. Converges: the 45 daemon reads the 44 carry (`DiskCarrySchema` accepts `true \| "guarded"`, `packages/daemon/src/daemon-state-file.ts:533-536`) and claims the session on its next open; nothing lost. `session/hold` goes laptop → its own worker (v0.16 `session-hop.ts:474`), never to the daemon. |
| *Rev 1 (finding 1):* a pod answers `VersionMismatch{daemon.protocol: 44}` | the `run`/`attach` client has `acceptOlderDaemon` off → plain refusal, no retry; the pod cannot downgrade the laptop's wire. |
| *Rev 1 (finding 3):* reconnect to a daemon at another version with a command in flight | the new link renegotiates and installs its own codec; the keyed re-send / outbox entry is encoded on that link at send time; no frame encoded for the old version crosses. |
| *Rev 1 (finding 4):* someone raises `MIN` above the last release's protocol | `bun run release` refuses; only `--drop-protocol` with a changelog `removed` entry passes. |
| Push to an old app | unchanged in 45; future: additive-only rule (D8) + T6. |
| Two bumps in one release window (N-2 app) | codec composes the two steps; release gate checks coverage. |
| Hot path cost | native connection: identity, no allocation; N-1: a set lookup per update, a map only for `touches`. |

### Tests

- **J1 drives the REAL 0.16 phone client (rev 3, round 3 finding 1).** Not
  only the 44 schemas: the fake phone is the v0.16.0 code itself — its
  `RemoteClient`, `auto-accept-link.ts`, `permission-router.ts`, and the
  phone's `permission-sheet.ts` + `session-info-controller.ts`. How:
  `scripts/compat-vendor.ts <tag>` (new) writes a snapshot of the needed
  sources from the tag (`git archive v0.16.0 -- packages/client/src
  packages/protocol/src packages/transport/src packages/core/src` + those
  mobile files and their pure local imports) into
  `packages/daemon/test/compat/v0.16.0/`, rewrites `@tentacle/*` imports to the
  vendored copies, and writes a `MANIFEST.json` (tag, commit, sha256 per
  file). The folder is excluded from Biome and `tsconfig` (it typechecks at
  its own version, not ours) but loaded by J1; a gate test re-hashes it
  against the manifest (no hand edits). CI needs no tags at test time. It is
  pruned with the steps when `MIN` rises (D10). Assertions added: the phone
  taps ON through the 0.16 `session-info-controller.setAutoAccept(true)` while
  the session is `guarded` → no error shown, `link.current()` is false after
  the corrective update, the next guard-held ask is PENDING in the 0.16 sheet
  (reaches a person, not auto-answered), and a reconnect sends no
  `set_auto_accept`. **Mutations:** (a) drop the corrective update → the 0.16
  sheet auto-answers the held ask → J1 red; (b) send the result before the
  update with a dropped link in between → covered by a T3b unit, not J1;
  (c) refuse with `ProtocolSkew` instead → `pendingSet` survives, the reconnect
  re-sends → J1 red.
- **T3b** (*rev 3*) the 0.16 `auto-accept-link` (vendored) against the D4a
  frame orders: update-then-result, result-then-update, and a drop between
  them — the final `value` is false in every case, and `pendingSet` is clear
  in the first two.
- **J1 — journey (the gate, AGENTS §8), `packages/daemon/test/protocol-n-minus-1-journey.test.ts`:**
  the real 45 daemon (`startDaemon`-shaped host with a guard client fake) and a
  **fake 44 phone** at its real boundary — a `device` principal over the
  pairing channel, declaring 44's `clientCapabilities.updates`, every frame
  parsed with the **frozen 44 schemas** (from `compat/decision-guard.ts`, or a
  fixture generated from `git show v0.16.0:packages/protocol/schema/protocol.json`):
  pair (`device/pair` in a pairing window) → `initialize 44` accepted, answer
  `protocolVersion: 44` → open → prompt → an ask arrives, the phone answers it
  → `set_auto_accept {on: true}` → the next ask is host-answered, the phone sees
  `auto_accept {on: true}` → a **45 client sets `guarded`** → the phone sees
  `{on: false}` → a guard-**held** ask reaches the phone as an ordinary ask (no
  `guard`), the phone answers it, the tool runs → the phone's `on: true` is
  neutralized while guarded (*rev 3*, D4a), `on: false` is accepted and every
  client sees `off`.
  Every frame the fake receives must parse under 44. Red on `main` (refused at
  `initialize`); non-vacuity by mutation: map `guarded → true` in the step → J1
  must fail at the held-ask assertion.
- **J2 — app side:** a 45 `RemoteClient` against a fake daemon that answers
  `VersionMismatch {daemon: {protocol: 44}}` then speaks 44 frames: the retry
  happens on the same socket, `set_auto_accept`/`auto_accept` round-trip through
  the mirror, `guarded` is not offered. *Rev 1 (finding 3):* then the link drops
  with a keyed `prompt{turnId}` in flight, the next link answers 45 natively:
  the re-sent prompt arrives in 45 shape, every later frame is native.
- **T1** `initialize`: accepts `MIN` and `N`; refuses `MIN-1` and `N+1` with
  `data.daemon.min`; a refused attempt can be retried on the same connection.
- **T2** step conformance (property): for a corpus of every 45 update/result
  fixture the step touches (*rev 1*, finding 7: including a `session/log` page
  carrying a `guard` entry — the 44 envelope parses and the 44 log reader skips
  it, `critical: false`), `downUpdate`/`downResult` output parses under the
  frozen 44 schema; `upParams` of every valid 44 params parses under 45.
- **T3** fail-closed: for every `AutoAcceptMode`, the 44 projection never says
  `on` unless the mode is exactly `on`.
- **T4** registry/bump: `protocol:bump` refuses a note without `## N-1` or
  without its step; `steps.ts` covers `(MIN, N]`; a new `mandatory` update
  kind with no step fallback fails a test.
- **T5** same-build-only methods refused below N (`record_guard`, `hold`,
  `release`, `open{adopt}`).
- **T5c** (*rev 1*, finding 1) client side: with a negotiated version < N the client refuses `adopt`/`release`/`hold`/`record_guard` with no frame sent; with `acceptOlderDaemon` off (the default, and pod `run`/`attach`, the worker, the hop) a `VersionMismatch{44}` is NOT retried. Mutation: default the bit on → T5c fails.
- **T7** (*rev 1*, findings 5 and 6; *rev 2*, round 2 finding 1) error words against the frozen 0.16 `session-hop` (a fixture from `git show v0.16.0:packages/cli/src/session-hop.ts`): an `adopt` refused with `ProtocolSkew` shows the daemon's message in parentheses (`adoptFailed`) and takes back; a `release` refused with `ReleaseRefused{reason: "protocol_skew"}` shows «the daemon could not let go of this session» — never «the daemon did not answer … retry» nor «does not hold this session» — and nothing moves. The 45 side: `releaseRefusedText("protocol_skew")` gives the same-version text. Mutation: answer the release with `ProtocolSkew` → the 0.16 fixture shows «retry» → T7 fails.
- **T8** (*rev 1*, finding 2) codec on daemon → client requests: a fake step that renames a `hooks/trust` field is applied both ways on the daemon's peer and on both client peers (main + `blobLink`); `hooks/trust` to a 44 phone still reaches it (not refused).
- **T9** (*rev 1*, finding 4; *rev 2*, round 2 finding 2) release gate, pure `release-plan`: with the seed registry, `MIN = 44` passes, `MIN = 45` refuses (build 22 is `in_review`); the round-2 example (registry: build 22 `live` at 44; last tag at 45; `MIN = 45`) refuses on the registry bound although the tag bound passes; marking build 22 `removed` lets 45 pass; `MIN` > last tag refuses even with a registry that allows it; an unknown `state` or an empty non-removed set refuses; `--drop-protocol` passes both. The committed `store-builds.json` parses (a test in the gate).
- **T6** push: a fixture of every push payload shape parses under the `MIN`
  app's schema (guards D8 for future bumps).
- **Native path unchanged:** the full existing suite at N must stay green with
  the codec installed (identity) — `bun run check`.

### App review: keep build 22 or swap now

**Recommendation: keep build 22 in review. Do not pull it.**

- Build 22 speaks 44 = **tentacle v0.16.0, released** (verified above). The
  review computer can only run released builds, so today build 22 is the ONLY
  app build Apple can actually test end to end: reviewer installs 0.16.0,
  pairs, it works.
- A build that speaks 45 cannot pass review now: 45 is not released, so the
  reviewer's computer would run 0.16.0 (44) and the 45 app would hit
  `VersionMismatch` at pairing — an almost certain rejection — unless the app
  already has the D7 fallback, which does not exist yet. Pulling 22 also resets
  the queue (days) for nothing.
- N-1 is exactly what makes keeping 22 safe: once 0.17 ships **with this
  task merged**, build 22 keeps working against 0.17 (and 0.16). Hard
  condition: **0.17 is not released before S1–S4 are merged** (release
  blocker); otherwise every build-22 user breaks the day they update tentacle.
- The next app build (speaking 45, with the D7 fallback) goes through review
  later as a normal update; with D7 it works whether the reviewer runs 0.16
  (44) or 0.17 (45).

## Owner answers

*— recorded by claude-opus-5-5, 2026-12-23*

- **OD1 → A (owner, 2026-12-23).** A 44 phone on a `guarded` session sees
  auto-accept **OFF**, and every guard-held ask reaches the person as a normal
  ask. No refusal of the attach. (D4, J1.)
- **Round 3 → A (owner, 2026-12-24).** When a 44 client asks to turn
  auto-accept on while the session is `guarded`, the daemon answers SUCCESS
  without changing the mode and at once sends a corrective `auto_accept
  {on: false}`, so the old client clears its pending decision and its switch
  shows off; no resend on reconnect. (D4a, D5, D9, J1, T3b.)
- **Build 21 seeded `removed` (owner, 2026-12-24):** it never reached the
  store. (`apps/mobile/store-builds.json`, D10.)

## Plan revision 1

*— claude-opus-5-5, 2026-12-23* — applies all 7 findings of «Plan review»
(`ce7d46f97`, REQUEST-CHANGES), in place, marked *Rev 1* in the text:

1. Client fallback only towards a `serve`, behind the fail-closed
   `acceptOlderDaemon` bit (phone, `connect`); never pods, worker, hop; below N
   the client itself refuses `adopt`/`release`/`hold`/`record_guard` — D7,
   Scope, T5c.
2. Codec also on daemon → client requests (`hooks/trust`,
   `connection.ts:2117-2125`): the five validated points of `peer.ts`
   (`:173-180`, `:408`, `:422-427`, `:461`, `:518-519`) + caller-wrapped
   `notify`, both roles, main and `blobLink` peer — Load-bearing assumption,
   D3, T8.
3. Codec recomputed at every `handshake`; keyed re-sends and the phone outbox
   encoded at send time on the current link — D3, J2, Failure modes.
4. Release gate: `MIN_PROTOCOL_VERSION ≤ PROTOCOL_VERSION@<last v* tag>`,
   override only by an owner flag recorded in the changelog — D10, T9.
5. `on: true` refusal inside the step (`StepCtx` live-mode reader); new
   `DomainErrorCode.ProtocolSkew` instead of `InvalidParams` (misread by
   `session-hop.ts:648`) — D4, T7.
6. Same-machine hand-over across an upgrade: Scope fixed, convergence in
   Failure modes, T7.
7. Nit: `guard` log entry in the T2 fixture; lost «Guardrail» line
   (`ask-card.ts:204`) and «refusal is UX» stated in D4's gap.

## Plan revision 2

*— claude-opus-5-5, 2026-12-23* — applies «Plan review — round 2»
(`c34e9aeba`, REQUEST-CHANGES), in place, marked *Rev 2*:

1. A `release` refused below N answers `ReleaseRefused{reason: "protocol_skew"}`
   (new reason, `session.ts:2719-2741`), so a 0.16 TUI shows the true generic
   «could not let go» instead of the false «did not answer — retry» (v0.16
   `session-hop.ts:653-664`); Failure modes and T7 fixed; orphan-marker row added.
2. Release gate: `MIN_PROTOCOL_VERSION ≤ min(protocol of non-removed builds)` in
   the new `apps/mobile/store-builds.json` (seed: 21/43 removed, 22/44
   in_review); the last-tag bound kept as the second; T9 extended.
3. Codec entries run before `isMethodName`/`isNotificationName`
   (`peer.ts:403,457`) and return `{method, params}`, so a method rename is
   translatable.
4. Every `RemoteClient` construction site listed with its bit;
   `createLocalRuntime` does not take the option; T5c extended.

## Plan revision 3

*— claude-opus-5-5, 2026-12-24* — applies «Plan review — round 3»
(`7089db442`, REQUEST-CHANGES) and the owner's answers, in place, marked *Rev 3*:

1. `on: true` while `guarded` from a below-N client: neutralized success +
   corrective `auto_accept {on: false}` first (owner A), verified against
   v0.16.0 `auto-accept-link.ts:121-167` (+ `175-207`),
   `session-info-controller.ts:849-864`, `permission-sheet.ts:574-584,642-658`,
   `permission-ui.ts:493-511`; residual windows stated — D4a; D5, D9,
   Failure modes fixed.
2. `StepOutcome = T | Refusal{code, message, data?} | LocalAnswer{result,
   updates}` — D5.
3. Build 21 `removed` confirmed by the owner — «Owner answers».
4. Files: `release.test.ts:45`, `session-release.test.ts:43`; the vendoring
   script and snapshot.
5. J1 drives the real v0.16.0 phone code (vendored snapshot with a manifest),
   with mutations; T3b for frame orders.

## Execution

*— claude-opus-5-5, 2026-12-24*

Rebased on `main` (6c34a490c) first. Built in the plan's order, red first.

**Repro (on `main`, before the change)** — `.tentacle/tmp/protocol-n-minus-1/repro.test.ts`:

```ts
const [a, b] = createChannelPair();
const host = new SessionHost({ defaultCwd: "/tmp/x", createAgent: () => { throw new Error("no"); } } as never);
new Connection(a, host);
const peer = new RpcPeer(b);
await peer.request("initialize", { protocolVersion: 44, clientCapabilities: { streaming: true } });
```

```
REFUSED -32002 protocol version mismatch: client 44, daemon 45 — update this client: "tentacle update" {"client":{"protocol":44},"daemon":{"protocol":45},"update":"client"}
```

**As built.**
1. Protocol: `MIN_PROTOCOL_VERSION = 44` (`version.ts`); `ProtocolSkew -32024` + `ProtocolSkewReason "same_build_only"` (`jsonrpc.ts`); `VersionMismatch` `data.daemon.min` (optional); `ReleaseRefusedReason` + `protocol_skew` (`session.ts`); `compat/types.ts` (`WireStep`, `Refusal`, `LocalAnswer`, `StepCtx`), `compat/decision-guard.ts` (the 45 step: frozen 44 schemas, `modeTo44 = mode === "on"`, `guard` dropped from `permission_request`, same-build refusals, D4a neutralization), `compat/steps.ts` (registry between `protocol:bump` markers), `compat/codec.ts` (`codecFor`, `stepsFor` throws on a hole, `servesVersion`). `protocol.json` regenerated (+4 lines). Additive only ⇒ **no `protocol.d/` note**.
2. Transport: `RpcPeer` `codec` / `setCodec()` / `onLocalAnswer`; the six entries applied around the native checks; `initialize` never translated; a refused outbound request sends no frame, a refused notification closes the link.
3. Daemon: `Connection.initialize` accepts `servesVersion(v)`, sets the codec with `autoAcceptMode` reading the session with the SAME check as the handler (`attached.get(id)` + `host.get(id) === entry.hosted`) — nit 1: a set on an unattached session answers `UnknownSession`; `HostedSession.reannounce(update)`; mismatch text `, serves 44–45`; `REFUSED_TEXT.protocol_skew`.
4. Client: `RemoteClient` `acceptOlderDaemon` (fail-closed bit, default off; set only in `apps/mobile/src/connection.ts` `APP_CLIENT_OPTIONS` and `packages/cli/src/connect.ts`), one retry on the same socket via `olderServedProtocol`; phone `link-diagnosis` names the window.
5. Snapshot: `scripts/compat-vendor.ts` (per-symbol closure, type-only imports dropped, `export … from` followed) → `packages/daemon/test/compat/v0.16.0/` (102 files + `MANIFEST.json`, sha256), excluded from tsc/biome; `@noble/*` devDeps on the daemon (the vendored `noise.ts`).
6. `protocol:bump`: `## N-1` note section required, `compat/<slug>.ts` required, step registered under its number in `steps.ts`; write order pin → steps → version.
7. Release gate: `apps/mobile/store-builds.json` (seed 21/43 removed, 22/44 in_review), `release-plan.ts` `parseStoreBuilds` (strict) / `readProtocolWindow` / `readStepNumbers` / `protocolWindowGate` / `droppedProtocolEntry`; `release.ts` runs it after the version parse, `--drop-protocol <n>` adds a synthetic `removed` entry to the changelog only (no file staged or deleted).
8. AGENTS.md §7 D9 text (with the note format and the release bound folded in), `protocol-version-at-merge.md`, `protocol-v10-forward-compat.md` cross-ref, changelog fragment.

**Tests.** J1 `daemon/test/protocol-n-minus-1-journey.test.ts` (REAL vendored 0.16 `RemoteClient` + `PermissionBroker` + `permission-sheet` + `session-info-controller` as the phone, a 45 TUI, held guard): red on the pre-change daemon (`VersionMismatch … client 44 (tentacle-app 0), daemon 45`), green after. J2 + T5c `client/test/protocol-n-minus-1.test.ts` (fake 44 daemon on the vendored 0.16 `RpcPeer`). T1/T3b/T5/T7/T2-live/D4a/nit 1 `daemon/test/protocol-n-minus-1.test.ts`; `compat-snapshot.test.ts`; T2/T3/T4/T6 `protocol/test/compat.test.ts`; T8 `transport/test/peer-codec.test.ts`; D10 in `scripts/test/protocol-bump.test.ts`; T9 in `scripts/test/release.test.ts`.
Mutations (each red, then reverted): corrective update removed (`updates: []`) → J1 red; `modeTo44 = mode !== "off"` → J1 red (held ask auto-answered); neutralize → refuse → J1 red (`autoAcceptError`); `min` dropped from the refusal → T1 red; nit 1 by-id read AND no lookup in `onLocalAnswer` → red; `acceptOlderDaemon` default on → T5c red; registry bound disabled → 4 T9 tests red.
Gate (2026-12-24): `bun run check` exit 0 — typecheck clean, `biome check .` 3991 files no issues, `30480 pass · 29 skip · 0 fail` (skips: the opt-in ones only; the diff adds no skip).

**Drift from Implementation.**
- **D4a corrective update:** updates carry a per-session `seq` (the 0.16 session reducer drops duplicates and reopens on gaps), so a connection-only update is impossible. The `LocalAnswer`'s update is instead **re-announced on the session** (`HostedSession.reannounce`, real seq, every attached client; it accepts only `auto_accept` with the current mode). A 45 client sees an unchanged value (no-op, tested). Still before the result, still translated once.
- The notify-side codec lives inside `RpcPeer.notify`, not as a caller wrap.
- T7: vendoring 0.16 `session-hop` dragged the TUI (213 files, 2.7 MB); pinned instead via the vendored `isReleaseRefusedReason("protocol_skew") === false` + the 45 text.
- T6: structural equality of the push/Live-Activity JSON schemas against 44's (zod-to-json-schema) instead of fixtures.
- J1 builds the device principal directly (device store + authority), not through the pairing flow. Mutations (a)/(c) go red at an earlier assertion than the plan named.
- The release gate **refuses** stale steps (≤ MIN) instead of pruning them.
- Client side: `record_guard` to a 44 daemon is refused `MethodNotFound`; a `guarded` set refused locally on the 44 link is re-sent by the next native link's pending set (J2 asserts every native set is 45-shaped).
- Wider residue (i) (nit 3): asks already on the 0.16 screen or queued when ON is tapped can be granted before the re-announce lands; documented in D4a, T3b drives the tap before the first open.

**Code review fixes (2026-12-24, after «## Review» 61e9336e0).** Each red first, then green; mutation-checked.
- **F1 — the release gate blocked 0.17.** `scripts/release.ts` read the last tag's `version.ts` with `readProtocolWindow`, which needs `MIN_PROTOCOL_VERSION`, absent in v0.16.0. Now the tag is read with `readProtocolVersion` (`scripts/release-plan.ts`, `PROTOCOL_VERSION` only). The T9 fixture's tag now carries a v0.16.0-shaped `version.ts` (`TAG_VERSION_TS`: no `MIN`), and the window, steps and registry are committed after the tag. Red before the fix: the `runRelease` cases failed with `version.ts: expected exactly one MIN_PROTOCOL_VERSION line (found 0)`; 50 pass after. On a throwaway clone with the real tags (`main` = this branch, origin a local bare repo), `bun scripts/release.ts 0.17.0 --dry-run` got past the protocol gate and stopped only at `bun run check`. That check failed on one load-dependent test, H16 `armSharedExitNet`, which hit its 5 s timeout and is not related. With the check gate stubbed (`runRelease(["0.17.0","--dry-run"], {gate: async () => true, …})`), it ends `EXIT 0` with the `[0.17.0]` changelog preview, and the clone stays clean.
- **F2 — the neutralizing step ran before the caller checks.** `Neutralized` (`compat/types.ts`) replaces `LocalAnswer`. The step returns a no-op frame, `set_auto_accept {mode: "guarded"}`, the mode the session already has. `RpcPeer.handleRequest` sends that frame through `onRequest` like any call (`initialize`, the web allowlist, the pairing gate, `lookup`, `assertKnown`). `onNeutralized` re-announces only after the handler succeeded, before the result. The window between the read and the handler is the same tick, with no `await` (`peer.ts` → `onRequest` → `setAutoAccept`). A mode moved since then is skipped, because its own move already announced it. New test: a `read` web grant at 44 gets `Unauthorized` for `on: true`, the same as for `on: false`, and neither client sees an update. It is red on the pre-fix peer, and red by mutation (publishing before the handler).
  **Why the re-announce still goes to every client:** a session's updates share one `seq`, so an update to one connection only would break every other client's order. The re-announce now happens only for a principal that may set the mode, and only when it taps ON while `guarded`. That is exactly the case where a 0.16 client needs it, because 0.16 always applies ON locally first. A 45 client sees an unchanged value. The cost is one `seq` per such tap, bounded by that client's own taps.
- **F3 — watch results.** The step now lists `session/watch` and `session/watch_next`. Down, each `watch_next` update is projected like the live stream, and a watch's `state.pending` asks lose `guard`. Up, a 44 daemon's batch reads as 45. Params are untouched. Two tests in `protocol/test/compat.test.ts`, red without the methods.
- Gate: `bun run check`. Typecheck and lint were clean. The first test run had 9 fails in `providers/test/openai-images.test.ts` (`ECONNREFUSED` on its local server; that file passes alone, 10/10, and is untouched by this branch). The re-run of `bun run test` gave `30483 pass · 29 skip · 0 fail`.

**Unverified.** The store-builds dates (21: 2026-12-18, 22: 2026-12-23) are assumed, not read from App Store Connect. **Live use**: not reachable by the agent — the owner runs build 22 against this branch's daemon; the task stays `execution`.

## Review

*— claude-opus-5-5 (contesto fresco, STESSO modello dell'esecutore: i punti ciechi condivisi sopravvivono — per un task `load-bearing` è consigliata una seconda review di un'altra famiglia, AGENTS §10), 2026-12-24*

**VERDICT: REQUEST-CHANGES.** Il nucleo regge: proiezione fail-closed, ask trattenuto → ask ordinario, ON neutralizzato con correttivo prima del risultato, fallback client solo verso `serve`, codec per handshake e su ogni direzione. Ma il release gate **blocca la release 0.17 stessa** (F1), e la risposta locale del codec salta i gate di principal del daemon (F2).

**Gate (rieseguito):** `bun run check` exit 0 — typecheck pulito, `biome check .` 3991 file senza problemi, **30480 pass · 29 skip · 0 fail** (= Execution; il diff non aggiunge `skip`/`only`/`todo`).

### Findings

1. **[important — blocker di release] `bun run release` rifiuta ogni release il cui ultimo tag precede `MIN_PROTOCOL_VERSION`, cioè la 0.17.** `scripts/release.ts:165-168` legge il `version.ts` dell'ultimo tag `v*` con `readProtocolWindow` (`scripts/release-plan.ts:172-185`), che esige ESATTAMENTE una riga `MIN_PROTOCOL_VERSION`; `v0.16.0` non ne ha (`git show v0.16.0:packages/protocol/src/version.ts | grep -c MIN_PROTOCOL_VERSION` → 0). Repro end-to-end (clone scratch, `main` = questo branch, tag reali): `bun scripts/release.ts 0.17.0 --dry-run` → `release: version.ts: expected exactly one MIN_PROTOCOL_VERSION line (found 0)`. T9 non lo vede: la fixture scrive sempre `VERSION_TS(n, min)` anche nel tag (`scripts/test/release.test.ts:187,530,544`). Fix: dal tag leggere solo `PROTOCOL_VERSION`, e un test di `runRelease` con un tag il cui `version.ts` non ha `MIN` (rosso oggi).
2. **[important] Il `LocalAnswer` del codec risponde prima dei gate di principal di `Connection.onRequest`.** `RpcPeer.handleRequest` chiama `codec.inRequest` e poi `answerLocally` (`packages/transport/src/peer.ts:~490-506`) senza mai passare per `onRequest`, dove stanno `assertWebAllowed` e il gate `pairing` (`packages/daemon/src/connection.ts:631-652`). Repro (`.tentacle/tmp/protocol-n-minus-1-review/web-gate2.test.ts`): sessione `guarded`, una connessione **web con grant `read`** a 44 apre S (consentito) e invia `set_auto_accept {on: true}` → `{"result":{"on":false}}` invece di `Unauthorized` (con `on: false` riceve `Unauthorized`), e ogni chiamata ri-annuncia `auto_accept` a tutti i client della sessione (un nuovo `seq` ciascuna, ripetibile). Il modo non cambia, quindi nessun allentamento; però un gate daemon-side è saltato, e ogni futuro `LocalAnswer` lo erediterebbe. Fix: lo step legge il modo solo per un principal che può chiamare il metodo (p.es. `autoAcceptMode` → `undefined` per un web principal, così la richiesta arriva all'handler e prende il suo `Unauthorized`), oppure il gate di principal gira prima della risposta locale; con un test.
3. **[nit] I risultati `session/watch_next` / `session/watch` non sono tradotti.** `WatchNextResult.updates` contiene `SessionUpdateParams` (`packages/protocol/src/watch.ts:177`) e `WatchState.pending` dei `permission_request` (`:131-136`), ma lo step tocca solo `set_auto_accept`/`open` (`compat/decision-guard.ts`). Un `logs -f --connect` 0.16 riceve `auto_accept {mode}` senza `on`: lo schema 44 non fallisce, lo degrada a `{type: "auto_accept"}` (provato con lo schema 44 vendorizzato). Solo display, read-only; aggiungere `watch_next` a `methods` con `downUpdate` su ogni elemento.

### Premesse

| Premessa | Esito |
|---|---|
| Context: `main` rifiuta `initialize 44` (`connection.ts` `!== PROTOCOL_VERSION`) | TRUE — mutazione M0 sotto (J1 rosso con `VersionMismatch`) |
| Un solo punto di passaggio per connessione (`RpcPeer`, nessun `channel.send` diretto in `connection.ts`, un solo `new RpcPeer`) | TRUE per frame e notifiche; FALSE come «choke point dopo l'autorizzazione»: il codec sta PRIMA dei gate di principal (F2) |
| Il blob peer del client è lo stesso `RpcPeer` (`remote-client.ts:4552`) | TRUE: un codec copre entrambi |
| 0.16 `auto-accept-link`: `set` applica ON localmente, `done()` pulisce `pendingSet`, `receive(false)` non lo pulisce | TRUE (vendorizzato `auto-accept-link.ts:113-207`); residuo (iii) di D4a reale e documentato |
| `session/open{autoAccept}` semina solo alla creazione (`session-host.ts:1673-1677`) | TRUE: un 44 non può allentare `guarded` riaprendo |
| Il tag dell'ultima release ha `MIN_PROTOCOL_VERSION` (assunto implicito di D10) | **FALSE** (F1) |

### Mutazioni (ciascuna applicata, test eseguito, revertita; albero identico dopo, `git status` pulito)

- M0 `initialize` torna a `!== PROTOCOL_VERSION` → J1 **rosso**.
- M1 `modeTo44 = mode !== "off"` → J1 **rosso** (ask trattenuto auto-risposto).
- M2 correttivo rimosso (`updates: []`) → J1 **rosso**.
- M3 `guard` lasciato sul `permission_request` → J1 **rosso**.
- M4 `acceptOlderDaemon` di default on → `client/test/protocol-n-minus-1.test.ts` **1 fail**.
- M5 `RpcPeer.request` salta `outRequest` → peer-codec + client **4 fail**.
- M6 il retry non installa il codec → client **2 fail**.

### Attacchi provati

- **J1 esegue davvero il client 0.16?** Sì: i 102 file vendorizzati, tolti header e import, sono byte-identici a `git show v0.16.0:<path>` (script `fidelity.ts`, 0 differenze di corpo); J1 importa `RemoteClient`, `PermissionBroker`, `permission-sheet`, `session-info-controller` da lì.
- **Gara 45 `guarded` / 44 `on`:** `inRequest` e l'handler girano nello stesso tick (nessun `await` fra codec, `safeParse` e `switch`; `setAutoAccept` sincrono) → un ordine totale; nulla trovato.
- **Fallback client verso pod/hand-over:** `acceptOlderDaemon` compare solo in `apps/mobile/src/connection.ts:88` e `packages/cli/src/connect.ts:378`; `createLocalRuntime` non lo prende; a 44 `hold`/`release`/`record_guard`/`open{adopt}` sono rifiutati prima di qualsiasi byte (M4/M5 rossi). Nulla trovato.
- **Codec per handshake:** `setCodec(undefined)` a ogni handshake, ogni link è un nuovo `RpcPeer`; il re-send con chiave è codificato al momento dell'invio (M6). Nulla trovato.
- **Altre vie per `guarded` → client 44:** `session/list`, `session/log` (T2), push (T6): nessuna; `watch_next` sì (F3, solo display).
- **Autorizzazione prima del codec:** trovato F2.
- **Release gate con il registro reale e i tag reali:** trovato F1.

**Cosa regge:** tutte le proprietà di sicurezza della proiezione (un 44 non vede mai `on` quando il modo è `guarded`; gli ask trattenuti arrivano a una persona; l'ON è neutralizzato con correttivo prima del risultato; nessun re-send salvo il residuo (iii) documentato), single broker invariato, hand-over same-build su entrambi i lati, J1 rosso su `main` e non vacuo per mutazione. Live use: ancora da fare (owner, build 22).

**Come si è comportato l'esecutore:** ordinato e onesto; il drift è dichiarato e motivato (re-announce sulla sessione per via del `seq`; T7 ridotto), e le mutazioni dichiarate si riproducono. Ma ha testato il release gate solo sulla funzione pura, con una fixture che dà per scontato proprio ciò che il primo tag reale non ha, e non ha mai provato `bun run release --dry-run` sui tag veri: è l'unico vero blocco.

## Review — round 2

*— claude-opus-5-5 (contesto fresco, STESSO modello dell'esecutore e del round 1: i punti ciechi condivisi sopravvivono — per un task `load-bearing` resta consigliata una review di un'altra famiglia, AGENTS §10), 2026-12-24*

**VERDICT: APPROVE.** F1–F3 sono chiusi e verificati sul codice; nessun nuovo percorso dà a un client 44 più potere che alla sua versione o gli fa saltare un controllo del daemon. Resta da fare la live use (owner, build 22): il task resta `execution` finché non c'è.

**Gate (rieseguito):** `bun run check` exit 0 — typecheck pulito, `biome check .` 3991 file senza problemi, **30483 pass · 29 skip · 0 fail** (= Execution; skip solo opt-in).

### Chiusura dei finding del round 1

1. **F1 — chiuso.** `scripts/release.ts:167` legge dal tag solo `readProtocolVersion` (`scripts/release-plan.ts:181`). Riprodotto: clone usa e getta con i tag reali (`v0.16.0`, senza `MIN_PROTOCOL_VERSION`), `main` = questo branch, origin un bare locale; `runRelease(["0.17.0","--dry-run"])` con il solo gate `bun run check` stubbato (girato a parte, sopra) → anteprima `[0.17.0]`, **EXIT 0**, clone pulito.
2. **F2 — chiuso.** Il codec non risponde più da solo: `Neutralized` trasforma l'ON in `set_auto_accept {mode: "guarded"}`, che passa per `onRequest` (initialize, allowlist web, gate pairing, `lookup`, `assertKnown`). La pubblicazione avviene solo dopo il successo dell'handler (`peer.ts:546`). Da codec a `setAutoAccept` non c'è nessun `await` (`peer.ts:482-541` → `connection.ts:627-723`), quindi il set «guarded» è un no-op nello stesso tick: `before === mode`, nessun emit, nessun persist, `by` invariato, `acceptsGuarded` mai consultato. Il test web read-only a 44 esiste (`daemon/test/protocol-n-minus-1.test.ts`, «review F2»).
3. **F3 — chiuso.** `watch`/`watch_next` stanno nello step: in discesa `downUpdate44` su ogni elemento del batch e `guard` tolto da `state.pending`; in salita il batch di un daemon 44 viene letto come 45. Verificato anche che nessun altro schema di risultato contiene `SessionUpdateParams`, `PermissionRequestUpdate` o `AutoAcceptMode` (grep su `protocol/src`: solo `watch.ts:137,177`, `session.ts` open/set, e le notifiche).

### Findings (nit, non bloccanti)

1. **[nit] Lo skip in `onNeutralized` (`connection.ts:453`, «a mode moved since») non è coperto da nessun test.** Rimosso, la suite resta verde (M4). È irraggiungibile nella pratica: tra il ritorno dell'handler e `onNeutralized` ci sono solo microtask, e nessuno di questi cambia il modo. È difesa in profondità: senza lo skip, `reannounce` lancerebbe e il client riceverebbe un `InternalError`, non un allentamento. Va bene tenerlo; un commento che lo dichiari irraggiungibile, o un test, lo renderebbe onesto.
2. **[nit] Se `lookup` lanciasse dentro `onNeutralized` dopo un handler riuscito, il client 0.16 riceverebbe un errore per un no-op e terrebbe l'ON locale fino al prossimo `auto_accept`.** È la stessa finestra di microtask del nit 1, quindi irraggiungibile oggi. Lo annoto solo come vincolo: un futuro `await` dentro `setAutoAccept` aprirebbe questa finestra (e anche quella del nit 1).

### Mutazioni (ciascuna applicata, test eseguito, revertita; `git status` pulito dopo)

- M1: il tag torna a essere letto con `readProtocolWindow(...).current` → `scripts/test/release.test.ts` **18 fail**.
- M2: `onNeutralized` spostato prima dell'handler (la forma pre-fix) → test «review F2» **rosso**.
- M3: `watch`/`watch_next` tolti da `methods` → i 2 test F3 **rossi**.
- M4: tolto lo skip «mode moved» → **verde** (nit 1).
- M5: il frame neutralizzato porta `mode: "on"` invece di `"guarded"` (un ON vero che allenta) → J1 **rosso** e D4a **rosso**.

### Attacchi provati

- **Il frame neutralizzato può allentare?** Solo se il modo cambia tra la lettura del codec e l'handler, e non c'è nessun `await` in mezzo. M5 mostra che un allentamento sarebbe preso da J1. Nulla trovato.
- **Gate di principal:** web (`set_auto_accept` non è nell'allowlist, quindi `Unauthorized` sia per ON sia per OFF, nessun update), pairing (`Unauthorized` prima dello switch), sessione non aperta qui (`autoAcceptMode` → `undefined`, quindi «on» tradotto, poi `lookup` → `UnknownSession`). Nulla trovato.
- **Un 44 che dichiara `clientCapabilities.guard: true`** (l'`initialize` non è tradotto): su `serve` `acceptsGuarded` ignora `clientGuard`. Un 44 non può comunque esprimere `guarded`: la neutralizzazione lo imposta solo se c'è già. Nulla trovato.
- **Frame 45 su una connessione 44:** `set_auto_accept {mode}` e `open {autoAccept: "guarded"}` vengono rifiutati `InvalidParams` dallo schema 44; `open{adopt}`, `hold`, `record_guard` e `release` sono rifiutati come same-build. Diff completo `v0.16.0..main` di `protocol/src`: ogni campo cambiato (`mode`, `guard` su ask e open, `HandoverCarry.mode`, `RecordGuard`) è coperto dallo step o same-build-only. Nulla trovato.
- **Spam di re-announce:** solo un principal che supera i controlli dell'handler, solo quando tocca ON mentre il modo è `guarded`; un `seq` per tocco. Accettabile, come dichiarato.
- **Residuo (i)/(iii) di D4a** (ask già sullo schermo 0.16 accettati prima del correttivo): invariato e documentato. Non è nuovo.

**Cosa regge:** tutto ciò che reggeva al round 1, più: il release gate passa sui tag reali; la neutralizzazione eredita ogni controllo del chiamante per costruzione, non per elenco; il watch è proiettato. J1 resta rosso su `main` (M0 al round 1) e non vacuo (M5).

**Come si è comportato l'esecutore:** ha corretto alla radice e non con una toppa. Per F2 ha eliminato la risposta locale, invece di aggiungere un controllo di principal nello step. Ogni fix ha il suo test, rosso prima della fix. Per F1 ha ripetuto la prova sui tag reali che al round 1 mancava, e ha dichiarato onestamente il gate stubbato e il flake H16. Unico punto: lo skip difensivo è stato aggiunto senza test e senza dichiararlo irraggiungibile (nit 1).

## Plan review

*— claude-opus-5-5 (contesto fresco, STESSO modello dell'autore: i punti ciechi condivisi sopravvivono — una seconda review di un'altra famiglia è consigliata, AGENTS §10), 2026-12-23*

**VERDICT: REQUEST-CHANGES.** Il nucleo daemon-side è giusto (proiezione fail-closed `guarded → off`, ask trattenuto → ask ordinario, `on:true` rifiutato), ma D7 (retry lato client) apre percorsi che il piano dichiara chiusi, e il codec non copre tutto il traffico.

Gate non eseguito: il diff è solo questo doc (nessun codice). Nessuna mutazione: niente test ancora.

### Findings

1. **[ALTO] D7 è in `RemoteClient`, quindi vale per OGNI client, non solo per l'app.** Il rifiuto dei percorsi same-build (D4, ultima riga) esiste solo nel daemon NUOVO; un daemon rilasciato (0.16) non ce l'ha. Un laptop 45 che ripiega a 44 su un `serve` 0.16 farebbe quindi il hand-over vero: `toDaemon` → `handToDaemon` → `open{adopt}` (`packages/cli/src/session-hop.ts:517-528`), e `release` (`:636`). Il carry e il marker sono scritti in formato 45 e letti da un daemon 44. Inoltre `run`/`attach` usano lo stesso `RemoteClient`: un pod (non fidato, §7) sceglie da solo la versione con cui il laptop gli parla, rispondendo `VersionMismatch{daemon.protocol: 44}`. La tabella Scope dice «pod: untouched». **Fix:** il ripiego solo per `daemonKind: "serve"` (pod e worker restano rigidi: stesso build per costruzione). Con una versione negoziata < N il client deve rifiutare da sé `adopt`/`release`/`hold`/`record_guard` (il hop dice «stessa versione su entrambi i lati»). Va testato (T5 lato client).
2. **[MEDIO] Il codec non copre le richieste daemon → client.** È falso che quelle in uscita siano «laptop-only, rifiutate sotto N»: `hooks/trust` va al client che sta chiedendo, qualunque principal tranne web, telefono compreso (`packages/daemon/src/connection.ts:2122-2125`). Rifiutarle tutte sotto N cambia il comportamento (i trust diventano `false`). Non coprirle lascia un buco per i bump futuri. Anche lato client l'interfaccia di D3 (`inbound`/`result`) non basta. Servono 4 punti precisi in `peer.ts`: params in uscita DOPO la validazione nativa (`:174`), notifiche in ingresso PRIMA del parse (`:461`), risultati PRIMA del parse (`:519`), richieste in ingresso (`:408`). Da specificare per entrambi i ruoli, e su entrambi i peer del client (principale + `blobLink`, `remote-client.ts:~4528`).
3. **[MEDIO] Codec per handshake, non per client.** La link-machine riconnette, e dopo un aggiornamento può trovare un daemon a un'altra versione (il caso comune 0.16 → 0.17 con l'app 45 già collegata a 44). Il piano non dice che il codec si ricalcola a ogni `handshake` (`remote-client.ts:4535-4580`), né che i comandi rimandati (keyed re-send, outbox del telefono) vanno codificati al momento dell'invio, sul link corrente. Serve un test J2: riconnessione 44 → 45 con un comando in volo.
4. **[MEDIO] Il gate di release controlla solo la copertura `(MIN, N]`, non la promessa.** Niente impedisce di alzare `MIN_PROTOCOL_VERSION` oltre il `PROTOCOL_VERSION` dell'ultimo tag `v*` rilasciato, cioè di rompere l'app live. Il gate deve imporre `MIN ≤ PROTOCOL_VERSION@<ultimo tag>`, salvo un flag esplicito del proprietario registrato nelle note.
5. **[BASSO] Il rifiuto di D4 sta in `Connection` con un ramo per versione.** Questo contraddice D9 («la traduzione vive solo nel codec»). Meglio dare a `StepCtx` un lettore sincrono della modalità, così rifiuta `upParams` stesso. Il codice `InvalidParams` scelto per i rifiuti same-build collide poi con `session-hop.ts:648`, che mappa `InvalidParams` a «the daemon does not hold this session»: un TUI 44 mostrerebbe un testo falso. Serve un codice dominio distinto, o un testo verificato in un test.
6. **[BASSO] Premessa falsa nella tabella Scope: «hand-over: none on one machine».** Aggiornare tentacle riavvia il daemon mentre i TUI vecchi restano aperti: lo sfasamento sulla stessa macchina è normale. Il rifiuto converge comunque (`adoptFailed`/takeBack, `session-hop.ts:526-528`; un `release` rifiutato non cambia nulla, `session.ts:2684`). Va scritto nella tabella dei Failure modes, con un test.
7. **[NIT]** L'entry `guard` del log passa sul filo in `session/log` (envelope a 44, `critical:false` → saltata): va aggiunta alla fixture di T2. Il telefono 44 perde la riga «Guardrail: <motivo>» (`apps/mobile/src/ask-card.ts:204`): va scritto nel «gap onesto». Il rifiuto di `on:true` è UX, non una garanzia: guarded → `off` → `on` sono due tocchi informati di una persona, accettabile, ma va detto.

### Attacchi provati (nessun problema trovato)

- **Ask trattenuto risposto in automatico da un TUI 44 dopo un flip a `on` fatto da un client 45** (l'applyAuto di v0.16 concede l'ask a schermo): l'host stesso risponde a tutti gli ask pendenti al passaggio a `on` (`hosted-session.ts:5061-5064`). Nessun potere in più.
- **`session/open{autoAccept:true}` di un client 44 su una sessione `guarded`**: è ignorato per le sessioni esistenti (`session.ts:2183-2189`). Nessun percorso di allentamento.
- **`autoAnswer:"guard"` verso un client 44**: il router 44 sopprime ogni `autoAnswer` (`0a873add4:permission-router.ts:305`). Il telefono di v0.16 usa lo stesso router.
- **Retry sullo stesso socket contro 0.16**: `initialized` viene impostato dopo il controllo (`v0.16.0 connection.ts:1509-1513`), e `VersionMismatchData` è uno schema strip, quindi `min` è innocuo per i client vecchi.

### Premesse

TRUE: `version.ts:249`, `connection.ts:1529-1546`, `:1827`, `:429/:432/:1316`, `peer.ts:248/:402-412/:422-427`, `session.ts:310/:414-418/:2137/:2151-2154/:2189/:2254/:2261/:2505-2515`, `updates.ts:425/:689/:714`, `permission.ts:254/:262`, `hosted-session.ts:2474-2479/:5033-5050`, `image-input.ts:28,176`, `link-diagnosis.ts:101-120`, `v0.16.0` = 44. FALSE: «richieste in uscita solo laptop» (F2), «hand-over nessuno sulla stessa macchina» (F6). IMPRECISA: «entry `guard`: non sul filo» (F7).

**Comportamento dell'autore:** piano verificato e onesto sul gap fail-closed. OD1 e le raccomandazioni sulla build 22 sono corrette. Il punto cieco è aver ragionato su D7 solo come «l'app», mentre il codice è condiviso da TUI, hop e pod.

## Plan review — round 2

*— claude-opus-5-5 (contesto fresco, STESSO modello dell'autore e del round 1: i punti ciechi condivisi sopravvivono — una review di un'altra famiglia resta consigliata, AGENTS §10), 2026-12-23*

**VERDICT: REQUEST-CHANGES.** La rev 1 chiude i finding 1–5 e 7 e applica la risposta A. Restano due problemi. Il finding 6 si appoggia a una premessa falsa sul codice 0.16, e il test T7 che ne deriva non può passare. Il gate di release protegge l'ultimo tag, non l'app pubblicata.

Gate non eseguito: il diff è solo il doc. Nessuna mutazione possibile, perché i test non esistono ancora.

### Chiusura dei finding del round 1

| # | Esito | Verifica |
|---|---|---|
| 1 | chiuso | Il bit `acceptOlderDaemon` è fail-closed, dello stesso tipo di `sharedAutoAccept` (`remote-client.ts:735-747`). Lo impostano solo il telefono (`apps/mobile/src/connection.ts:518`) e `connect` (`connect.ts:325`). Pod, worker e hop passano da `createLocalRuntime` (`local-runtime.ts:1485`, `daemon-dial.ts:189`) e non lo impostano. Il client rifiuta da sé sotto N. T5c ha la mutazione. |
| 2 | chiuso | Righe vere: `peer.ts:173-180`, `:408`, `:422-427`, `:461`, `:518-519`, `hooks/trust` in `connection.ts:2122-2125`, `blobLink` in `:4531`. Resta il nit 4 sotto. |
| 3 | chiuso | Il codec si ricalcola a ogni `handshake` (`:4535`, richiamato anche a `:4763` alla riconnessione). L'invio è codificato al momento della spedizione. J2 copre la riconnessione 44→45. |
| 4 | parziale | Vedi finding 2. |
| 5 | chiuso | Il rifiuto sta in `upParams` tramite `StepCtx`. `ProtocolSkew -32024` è il primo codice libero dopo `ReleaseRefused: -32023` (`jsonrpc.ts:106`). |
| 6 | **premessa falsa** | Vedi finding 1. |
| 7 | chiuso | La riga `ask-card.ts:204` è vera. Il «gap onesto» è dichiarato. |
| OD1→A | applicata | D4, «Owner answers», J1. |

### Findings

1. **[MEDIO] La convergenza del `release` rifiutato non è quella dichiarata, e T7 è impossibile.** La riga dei Failure modes (finding 6) dice che il TUI 44 mostra il messaggio così com'è, tramite un ramo per codici sconosciuti. Il ramo `release` di v0.16 non ha questo ramo. Riconosce solo `ReleaseRefused` e `UnknownSession`/`InvalidParams`. Ogni altro codice lo tratta come **errore di link**: rilegge il sidecar, trova `daemon` e mostra «the daemon did not answer — the session stays there; retry» (`git show v0.16.0:packages/cli/src/session-hop.ts`, righe 653-664). Il testo è falso e invita a riprovare all'infinito. Un T7 che chiede «il messaggio del daemon» resterebbe rosso contro il codice 44 congelato. **Fix:** sotto N il `release` risponda `ReleaseRefused` con una reason nuova (`protocol_skew`). v0.16 mostra allora «the daemon could not let go of this session» (`isReleaseRefusedReason` falso → testo generico, `session.ts:2741`; `jsonrpc.ts:99-104` dichiara additiva una reason sconosciuta). Il TUI 45 la parola come «hand-over needs the same tentacle version». Va corretto T7. Per `adopt` la premessa è vera: `adoptFailed` mette il messaggio tra parentesi (v0.16, righe 531 e 545-559).
2. **[MEDIO] Il gate di release misura la cosa sbagliata.** D1 definisce `MIN` come «il protocollo della build più vecchia live o in review». Il gate però confronta `MIN` col `PROTOCOL_VERSION` dell'ultimo tag `v*`, e i due coincidono solo se tentacle e app vanno allo stesso passo. Proprio questo task nasce dal caso contrario, l'app in ritardo. Esempio: build 22 (44) è ancora l'ultima build live, escono 0.17 (45) e poi 0.18 (46). Alla 0.18 l'ultimo tag dice 45, quindi alzare `MIN` a 45 (il passo naturale di «una release indietro») passa il gate e rompe build 22. **Fix:** un registro versionato delle build inviate allo store, con il loro protocollo e lo stato live/in-review/ritirata (es. `apps/mobile/store-builds.json`, aggiornato all'invio). Il gate imponga `MIN ≤ min(protocol delle build non ritirate)`. Il controllo sul tag resta come secondo pavimento. Va adeguato T9.
3. **[NIT] L'hook del peer non può rinominare un metodo.** Prima di `:408` e di `:461` ci sono `isMethodName` (`peer.ts:403`) e `isNotificationName` (`:457`). In più le entry restituiscono solo i params. Un bump futuro che rinomina un metodo o una notifica finisce in `MethodNotFound` prima del codec. Due strade: mettere l'hook prima del controllo del nome e fargli restituire `{method, params}`, oppure scrivere in D9 che una rinomina di metodo si traduce come rifiuto.
4. **[NIT] Elencare i punti di costruzione di `RemoteClient` che NON devono propagare il bit:** `createLocalRuntime` (worker, hop, ACP via `daemon-dial.ts`), `apps/web/src/web-session.ts:269`, `web-grants-admin.ts:69`. Serve anche una riga di T5c su `createLocalRuntime`.

### Attacchi provati

- **Un pod sceglie la versione:** chiuso. `run`/`attach` passano da `createLocalRuntime` senza il bit, quindi non c'è retry. Dal lato daemon il pod è il server e non sceglie nulla del laptop.
- **Un percorso N-1 con più potere della propria versione:** non trovato. `set_auto_accept{on:true}` da `off` dà lo stesso potere di 44. Da `guarded` viene rifiutato. `open{autoAccept:true}` vale solo per le sessioni nuove. Un ask trattenuto arriva come ask ordinario che risponde una persona, come in 44. `autoAnswer:"guard"` viene soppresso dal router 44.
- **Hand-over tra versioni con crash a metà:** nessun problema. Con N-1 un TUI 44 ora supera `initialize` e scrive il marker `host:"daemon"` con il carry 44 (`autoAccept: true`) prima che `adopt` venga rifiutato: è un percorso nuovo. Se va in crash prima del takeBack, il marker resta orfano. Il daemon 45 però lo legge correttamente: `DiskCarrySchema` accetta `true | "guarded"` (`daemon-state-file.ts:533-536`), quindi la sessione converge senza perdite. `session/hold` va dal laptop al worker (`old.hold`, v0.16 riga 474), non al daemon. Conviene scrivere la riga nei Failure modes.
- **Release gate con due bump nella stessa finestra:** la copertura `(MIN, N]` e la composizione dei passi reggono. Il buco è solo il finding 2.

**Comportamento dell'autore:** la revisione è puntuale, segna ogni modifica come *Rev 1* e cita righe vere. L'errore è aver dato per scontato il comportamento del client 44 senza leggerlo. È lo stesso punto cieco del round 1: ragionare sul codice nuovo invece che su quello già distribuito.

## Plan review — round 3

*— claude-opus-5-5 (contesto fresco, STESSO modello dell'autore e dei round 1–2: i punti ciechi condivisi sopravvivono — una review di un'altra famiglia resta consigliata, AGENTS §10), 2026-12-23*

**VERDICT: REQUEST-CHANGES.** La rev 2 chiude i quattro finding del round 2 e non fa regredire nulla dei round precedenti. La risposta A è applicata. Resta però un buco di sicurezza nel caso che il piano dichiara chiuso: il rifiuto di `on:true` non protegge da un telefono (o TUI) 0.16. Il client 0.16 accende lo switch in locale PRIMA della risposta, e da lì risponde da solo agli ask trattenuti dal guard.

Gate non eseguito: il diff è solo il doc. Nessuna mutazione possibile, perché i test non esistono ancora.

### Chiusura dei finding del round 2

| # | Esito | Verifica |
|---|---|---|
| 1 | chiuso | v0.16 `session-hop.ts` 641-647 (`ReleaseRefused` + reason sconosciuta → «the daemon could not let go of this session») e 653-664 (codice sconosciuto → «did not answer — retry»): TRUE. v0.16 legge `data.reason` grezzo, senza schema, quindi `protocol_skew` non rompe il parse. `session.ts:2719-2741`, `session-release.ts:51`, `session-hop.ts:19`: TRUE. Il telefono 0.16 non chiama mai `release`, `adopt` o `hold` (`git grep` su `apps/mobile/src`). L'`adopt` del `recover` di v0.16 (`remote-client.ts:4976`) parte solo da `adoptSession`, cioè dal hand-over. |
| 2 | chiuso | Bound sul registro + bound sul tag, T9 copre l'esempio del round 2. `release.ts:98-99,133` e `scripts/release-plan.ts` esistono. Vedi nit 3. |
| 3 | chiuso | `peer.ts:403`, `:457`, `:172-180`, `:518-519`: TRUE. `Pending` tiene `method` (`:183`), quindi la chiave sul nome N regge. Vedi nit 2. |
| 4 | chiuso | La tabella coincide con `rg 'new RemoteClient\('` (non-test). `createLocalRuntime` costruisce le opzioni campo per campo (`local-runtime.ts:1485-1500`), senza spread, quindi «non accetta l'opzione» è vero per costruzione. `in-process-runtime.ts:83`, `engine-runtime.ts:926,1405`, `daemon-dial.ts:188`, `local-runtime.ts:2214`: TRUE. |
| OD1→A | applicata | D4, «Owner answers», J1. |

### Findings

1. **[ALTO] Il rifiuto di `on:true` non ferma un client 0.16: lo switch resta ON in locale e il client risponde da solo agli ask trattenuti.** Nel `AutoAcceptLink` di v0.16, `set(on)` fa prima `apply(on, "own")` («Locally at once: … ON grants what is on screen») e poi invia. Se la richiesta viene rifiutata, **non torna indietro**: `value` resta `true` e `pendingSet` resta `true` (`git show v0.16.0:packages/client/src/auto-accept-link.ts`, righe 121-140 e 156-167). Il telefono lo fa apposta: «the shown value is the LINK's own» (v0.16 `apps/mobile/src/session-info-controller.ts:849-864`). Poi il requester del telefono risponde da solo `allow_once` a ogni nuovo ask idoneo quando `link.current()` è vero (v0.16 `apps/mobile/src/permission-sheet.ts:574-584, 642-658`). Un ask trattenuto arriva al 44 senza `guard` né `autoAnswer`, cioè proprio come ask idoneo. `AUTO_ACCEPT_RESPONSE` è `{allowed: true, scope: "once"}` senza marcatore (`:244`), quindi il daemon non distingue una risposta automatica da un tocco. Risultato: dopo un tocco su ON rifiutato, ogni ask che il guard trattiene in un turno del telefono viene concesso dal telefono stesso. È il «guard bypassed» che le Preconditions chiamano il fatto di sicurezza portante. La riga dei Failure modes «44 phone sets `on` while `guarded` → the switch stays as shown («off»)» è **falsa**: lo switch mostra ON. Lo stesso link è usato dal TUI 0.16. In più `pendingSet` sopravvive e `recovered()`/`sync` lo rimandano a ogni riconnessione. Se nel frattempo un client 45 ha portato la sessione da `guarded` a `off`, quel vecchio `on:true` viene applicato senza una nuova decisione della persona (fail-open). **Fix (da decidere nel piano, verificato contro il codice 0.16 congelato):** dopo ogni `on:true` rifiutato o neutralizzato, il daemon manda subito a quella connessione un `auto_accept {on: false}`. `receive(false)` riporta `value` a false. Va poi scelto come chiudere `pendingSet`, che `receive(false)` non azzera: (a) rispondere un successo `{on: false}` senza cambiare la modalità, così `done()` azzera `pendingSet`; si perde però il messaggio, e va riscritto D5/D9 («never silently drops»). Oppure (b) tenere l'errore e accettare il re-invio, mostrando che con `guarded → off` diventa un allentamento: serve una decisione del proprietario. Va detta anche la finestra che resta: gli ask già in coda o a schermo al momento del tocco vengono concessi prima che la correzione arrivi. **Test:** J1 deve guidare il telefono finto con il **vero** `auto-accept-link` + `permission-sheet` di v0.16 (fixture da `git show v0.16.0:…`), non solo con gli schemi 44. Dopo un `on:true` rifiutato, il prossimo ask trattenuto deve arrivare a una persona. Mutazione: togliere l'update correttivo → J1 rosso.
2. **[NIT] Il tipo `Refusal` non è più coerente.** D5 lo definisce `{code, message}`, ma `ProtocolSkew` e `ReleaseRefused` hanno bisogno di `data.reason`. La rev 2 fa restituire `{method, params}` a ogni entry, ma non dice come `inRequest` restituisce un `Refusal`: è il percorso dei rifiuti di D4. Va scritto `{method, params} | Refusal{code, message, data?}`.
3. **[NIT] Il seed `{build: 21, protocol: 43, state: "removed"}` contraddice la regola del piano stesso.** Il piano dice «`removed` only when the owner decides». La build 21 (≈2026-12-20, prima del bump a 44 del 2026-12-23) parlava davvero 43, e il daemon la rifiuta già da 0.16. La decisione però non è registrata: va confermata dal proprietario e scritta in «Owner answers».
4. **[NIT] Manca un file:** `packages/protocol/test/release.test.ts:45` fissa `RELEASE_REFUSED_REASONS`. La riga 9a deve citarlo, insieme a `packages/daemon/test/session-release.test.ts`, che itera le reason.

### Attacchi provati

- **Telefono 0.16 che tocca ON su una sessione `guarded`:** **trovato**, finding 1.
- **Il telefono 0.16 fa un hand-over e prende `ReleaseRefused`/`ProtocolSkew`?** No. Il telefono non chiama mai `release`/`adopt`/`hold`. L'`adopt` del `recover` parte solo da `adoptSession`. Nessun problema.
- **Un `protocol_skew` sconosciuto rompe il parser di 0.16?** No: `data.reason` è letto grezzo e confrontato con `isReleaseRefusedReason`. Una reason nuova obbliga il `Record` di `REFUSED_TEXT` a darle un testo (typecheck). Nessun problema.
- **Un call site che propaga il bit per sbaglio:** non trovato. `createLocalRuntime` elenca le opzioni una per una, e web e grants-admin non lo passano.
- **Rinomina di un metodo con risposta in volo:** regge. Il pending tiene il nome N, quindi `inResult` e il parse nativo restano coerenti.

### Premesse

TRUE: tutte le righe citate dalla rev 2 su main (`peer.ts:172-185/403/457/518-519`, `session.ts:2719-2741`, `jsonrpc.ts:99-106`, `session-release.ts:51`, `session-hop.ts:19`, `release.ts:98-99,133`, i siti di `RemoteClient`) e su v0.16.0 (`session-hop.ts` 641-664). FALSE: Failure modes, «44 phone sets `on` while `guarded` … the switch stays as shown («off»)» (finding 1).

**Comportamento dell'autore:** la revisione è puntuale e ogni finding del round 2 è chiuso con righe vere, anche sul codice 0.16. Il punto cieco però si ripete per la terza volta. Sono state lette le *risposte* che il client già distribuito riceve, ma non il suo *stato locale* (ottimistico, con re-invio). La prossima revisione dovrebbe leggere, per ogni comando che il piano rifiuta, il codice 0.16 che lo invia.

## Plan review — round 4

*— claude-opus-5-5 (contesto fresco, STESSO modello dell'autore e dei round 1–3: i punti ciechi condivisi sopravvivono — una review di un'altra famiglia resta consigliata, AGENTS §10), 2026-12-24*

**VERDICT: APPROVE** (con tre nit da chiudere in Execution, nessuno bloccante). La rev 3 chiude il finding ALTO del round 3: il successo neutralizzato + l'update correttivo riporta il client 0.16 a `off` e azzera `pendingSet`. L'ho verificato sul codice v0.16.0, non sul testo del piano. I round 1–3 non regrediscono.

Gate non eseguito: il diff è solo il doc. Nessuna mutazione possibile, perché i test non esistono ancora.

### Chiusura dei finding del round 3

| # | Esito | Verifica (v0.16.0) |
|---|---|---|
| 1 | chiuso | `auto-accept-link.ts`: `sendNow` 122-141, `set` 157-169, `receive` 175-178, `sync`/`recovered` 179-207: TRUE. `receive(false)` mette `value = false`, ma NON azzera `pendingSet === true`; lo azzera il successo (`done()`, `pendingSet === on`). Servono quindi entrambi i frame, come dice D4a. In entrambi gli ordini `value` finisce a false e `pendingSet` vuoto (T3b). `auto_accept` non è legato al turno (`remote-client.ts:5612-5621`), quindi il correttivo arriva anche a sessione inattiva. Il risultato non viene applicato (`:5239-5244`): TRUE. Il link nasce con `initial: false` (`remote-session.ts:525-529`). `session-info-controller.ts:849-864`, `permission-sheet.ts:244/574-584/642-658`, `permission-ui.ts:493-511`: TRUE. La riga falsa dei Failure modes («the switch stays as shown») è sparita. |
| 2 | chiuso | `StepOutcome = T \| Refusal{code, message, data?} \| LocalAnswer` (D5). |
| 3 | chiuso | La build 21 `removed` è registrata in «Owner answers». |
| 4 | chiuso | `release.test.ts:45` e `session-release.test.ts:43`: TRUE. |
| J1 | adeguato | Lo snapshot vendorizzato è fattibile: `permission-sheet.ts` e `session-info-controller.ts` di v0.16 importano solo `@tentacle/{client,core,protocol,transport}` e moduli locali puri (`ansi`, `ask-options`, `switch-phase`, `app-log`, `artifact-seen-store`, `session-info`), niente React Native. Le mutazioni (a) e (c) colpiscono la proprietà esatta. |

### Findings (nit)

1. **[NIT] La `LocalAnswer` scavalca il `lookup` del handler.** Il handler nativo risolve la sessione con `this.lookup(sessionId)`, che vuole la sessione aperta su QUESTA connessione, altrimenti dà `UnknownSession` (`connection.ts:706-708`, `:1633-1643`). D4 dice solo «un getter sullo stato» per `StepCtx.autoAcceptMode`. Se l'executor legge lo stato dell'host per id, un set su una sessione non attaccata risponde successo invece di `UnknownSession`, e rivela se una sessione è `guarded`. **Fix:** il getter usa lo stesso `lookup` di questa connessione. Sessione non attaccata → `undefined` → passa al handler. Una riga in T5 o T3b.
2. **[NIT] La forma dell'update correttivo è ambigua.** La tabella D4 scrive `auto_accept {on: false}` (forma 44). D5 lo manda «through the connection's outbound notify», che però applica `downUpdate`. Va detto che la `LocalAnswer` porta un update in forma N (`{type: "auto_accept", mode: "off"}`, con il `sessionId` della notifica) e passa una sola volta dal codec. Oggi funzionerebbe per caso, perché `mode` assente dà `on: false`.
3. **[NIT] Il residuo (i) è sottostimato.** Il caso: una persona tocca ON prima che il primo open sia confermato. Il set resta pendente in locale e parte solo da `sync`, cioè dopo `OpenResult` (`auto-accept-link.ts:160-166`, `:188-192`). Gli ask trattenuti che l'attach ripropone arrivano mentre `value` è ancora true e `shared()` è già true. Il telefono 0.16 li concede tutti, non solo quelli in volo per una latenza. Resta un tocco della persona, `allow_once`, e non supera il potere di un 45 che passa `guarded → on` (l'host concede ogni ask pendente al passaggio, `hosted-session.ts:5061-5064`). È quindi accettabile per la risposta A. **Fix:** riformulare (i) («ogni ask già inviato prima che il daemon gestisca il set, compresi quelli riproposti all'attach se il tocco precede il primo open») e aggiungere il caso a T3b. Dello stesso tipo: il menu dell'ask-card del telefono (`PermissionSheet.tsx:154`, `link.set(!link.current())`) è un secondo punto d'ingresso sullo stesso link. Non concede l'ask a schermo (lo sheet non è iscritto a `onChange`), quindi J1 lo copre tramite il link. Basta citarlo.

### Attacchi provati

- **Un telefono o TUI 0.16 risponde da solo a un ask trattenuto:** solo nelle finestre già dichiarate (i)–(iii) e nel caso del nit 3. Fuori da queste, `guarded → off` (proiezione) e il correttivo prima di ogni ask successivo sullo stesso canale ordinato tengono `value` a false. Un ask trattenuto non ha `guard` né `autoAnswer`, quindi arriva a una persona.
- **Un client 0.16 accende l'auto-accept in una sessione `guarded`:** `set_auto_accept{on:true}` viene neutralizzato. `open{autoAccept:true}` conta solo alla creazione (`session-host.ts:1677`, dopo `build`). Nessun default di config crea sessioni `guarded` (l'unico `"guarded"` è il controllo a `:1647`), quindi una sessione creata da un client 44 non nasce mai guardata. `/clear` fa il seed con `link.current()`, che vale false: la sessione nuova parte `off`. Il hop è same-build (D7). Nessun percorso trovato.
- **Un client 0.16 con auto-accept SOLO locale (link non condiviso), che il correttivo non raggiungerebbe:** non esiste verso un `serve`. Telefono, `connect` e `daemon-dial` di v0.16 hanno tutti `sharedAutoAccept: true` (`apps/mobile/src/connection.ts:71`, `connect.ts:345`, `daemon-dial.ts:203`), e web non ha il bit.
- **Risposta «always» di una persona 44 a un ask trattenuto:** `guardBeforeEmit` (`hosted-session.ts:2449-2483`) cambia solo il marcatore, non le opzioni. Un 45 offre le stesse opzioni, quindi nessun potere in più.
- **Admin dei web grant 0.16 (`web-grants-admin.ts:69`, principal `token`) ora ammesso a 44:** `setWebGrantAutoAccept` (`connection.ts:1270`) non è cambiato tra 44 e 45. La finestra N-1 non dà più potere di un client 45.
- **Regressioni dei round 1–3:** nessuna. Bit `acceptOlderDaemon`, codec per handshake, `ReleaseRefused{protocol_skew}`, registro `store-builds.json` e rifiuti same-build sono invariati.

### Premesse

TRUE su v0.16.0: `auto-accept-link.ts` 122-207, `session-info-controller.ts:849-864`, `permission-sheet.ts:244/574-584/642-658`, `permission-ui.ts:493-511`, `remote-client.ts:5239-5244`. TRUE su main: `connection.ts:706-708`, `hosted-session.ts:2474-2479/5033`, `jsonrpc.ts:106`, `release.test.ts:45`, `session-release.test.ts:43`. Nessuna premessa falsa.

**Comportamento dell'autore:** questa volta il piano ha letto lo stato locale del client distribuito, che era il punto cieco segnalato nei round 1–3. Ogni riga v0.16 citata è vera. Restano imprecisioni di specifica (nit 1–2) e una finestra descritta più stretta del reale (nit 3), non buchi di progetto.
