# feat/desktop-control-d4 — desktop control on the phone: ask card with the window thumbnail, lease banner with a live thumbnail, Stop / +10 min, the `/tools` desktop row

> **Status:** implementation (APPROVED — orchestrator decisions delegated by the owner, below; the LOOK of the banner and of the ask card waits on the owner's mockup pick, O10)
> **Branch:** `feat/desktop-control-d4`
> Type: feat · **Size:** L · **Blast:** cross-module · **Suited:** Opus executes S1–S3 (protocol, lease store, daemon, client); Sonnet may execute S4–S5 (mobile) + simulator check; **mandatory fresh-context Opus Review** red-teaming AGENTS §7 (person-only extend, pod not trusted, no neverCapture leak)
> **Changelog:** `changelog.d/desktop-control-d4.added.md` — `- **Desktop control from the phone.** When tentacle asks to act on a window of your computer, the phone's ask card shows a thumbnail of that window. While tentacle controls a window, the session shows a banner with that window's live thumbnail, the time left, Stop and +10 min — the same controls as the menu-bar item on the computer.`

## Context

*— claude-opus-5-5, 2026-11-30*

**Why.** Row D4 of `docs/feat/desktop-control.md:281` and the owner's «Phone
parity» decision (`:265`, owner 2026-11-30 «il telefono dovrebbe rispecchiare il
pc» → «si parità»): the phone gets the SAME lease (≤ 10 min, one window) and the
SAME controls as the PC indicator — a banner in the session with who holds
control, the window, time left, **Stop** and **+10 min** (a person's answer,
from the PC or the phone; never the model) — and the banner carries a **live
thumbnail of the controlled window** (only the leased window, the same capture
the tools take, low rate, small, never a `desktop.neverCapture` window). The
eval also asks that the phone's ask card carries the target window's thumbnail
"so the owner approves what they see, not a title" (`desktop-control.md:190-195`),
and D4 owns the `/tools` desktop row on the phone. D3 explicitly left "phone
banner, +10 min from the phone, live thumbnail, per-device detach" to D4
(`docs/feat/desktop-control-d3.md:328`).

Builds on D0–D3b (merged 954a1e6c): the pure lease (`packages/core/src/desktop-lease.ts`),
the lease store and the ten tools (`packages/tools/src/desktop-leases.ts`,
`desktop.ts`), the helper link with events (`packages/cli/src/desktop-link.ts`),
the macOS helper with the menu-bar indicator (`native/desktop-mac`).

**Constraints.** AGENTS §7: the phone's +10 min must be a person's tap and
nothing the model can reach; a pod is not trusted; the thumbnail never shows a
neverCapture window. Protocol additions follow §7 "fields and methods are free;
a display update kind is free". Mockups (≥ 2 variants of the banner and of the
ask card) are being drawn in `.tentacle/mockups/desktop-phone/`: behaviour first,
the look after the owner's pick (like D3 O7).

**Repro** (2026-11-30, `feat/desktop-control-d4` @ 7f418aa1 = main, Bun 1.4.3;
`.tentacle/tmp/desktop-control-d4/repro.ts`, run `bun repro.ts`):

```ts
const W = "<repo>/.tentacle/worktrees/desktop-control-d4";
const { UPDATE_CLASS, Method } = await import(`${W}/packages/protocol/src/index.ts`);
const { DesktopLeases } = await import(`${W}/packages/tools/src/desktop-leases.ts`);
console.log("1. desktop_lease update kind:", Object.hasOwn(UPDATE_CLASS, "desktop_lease"));
console.log("2. desktop RPC methods:", Object.values(Method).filter((m) => String(m).includes("desktop")));
const s = new DesktopLeases({ now: () => 0, arm: async () => {}, disarm: () => {} });
console.log("3. store extend-by-device / change listener:",
  typeof (s as Record<string, unknown>).extend, typeof (s as Record<string, unknown>).onChange);
let hits = 0;
for await (const f of new Bun.Glob("**/*.{ts,tsx}").scan(`${W}/apps/mobile/src`)) {
  if ((await Bun.file(`${W}/apps/mobile/src/${f}`).text()).includes("desktop")) hits++;
}
console.log("4. apps/mobile/src files mentioning desktop:", hits);
```

```
1. desktop_lease update kind: false
2. desktop RPC methods: []
3. store extend-by-device / change listener: undefined undefined
4. apps/mobile/src files mentioning desktop: 0
```

Nothing tells a client a lease exists, nothing lets a device stop or extend it,
no thumbnail crosses the wire, and the app knows nothing about desktop control.

## Implementation

*— claude-opus-5-5, 2026-11-30* — **APPROVED** (owner-delegated; every
orchestrator decision below is the recommended option and none weakens an AGENTS
§7 rule — O3/O4 strengthen D3's; the LOOK waits on the mockup pick, O10).

### Load-bearing assumption

**A lease is lengthened only by `extendLease` with a runtime-validated
`PersonOrigin`, and the phone's origin can be built only from the socket's
authenticated device principal — never from a frame field, and never from a
socket the model can open.** Proven:
- `extendLease` refuses a non-live lease and a non-person origin at runtime
  (`packages/core/src/desktop-lease.ts:283-304`); `isPersonOrigin` accepts
  `{kind:"device", deviceId}` only with a non-empty string id
  (`:262-276`, the comment at `:261` already says "D4 feeds `by` from the wire").
  The `device` origin kind exists since D0 (`:86-88`).
- The ONLY caller today is the helper's `extend` event, with the fixed
  `INDICATOR` origin (`packages/tools/src/desktop-leases.ts:66-67,216-237`); no
  tool path reaches it (D3 test "no tool input can extend",
  `docs/feat/desktop-control-d3.md:318`).
- A connection's principal is decided once at the handshake and never upgraded
  (`packages/daemon/src/connection.ts:200-208`); a device principal comes only
  from the Noise device verdict (`packages/daemon/src/device-accept.ts:213`,
  `device-authority.ts:205-211`), and the code already names the device from the
  socket, "never a frame's claim" (`connection.ts:1234-1237`).
- The model's reachable socket is a **`token`** one, not a device: a shell
  command running as the user can read `serve`'s token and dial it, but cannot
  become a device (that needs the phone's private Noise key; the daemon holds
  only public keys). Hence O3: extend and thumbnails are **device-only**.

### Preconditions (verified)

- **The phone reaches only `serve`, and `serve` alone builds the lease store.**
  The relay splices each phone stream into `acceptDevice` → the same
  `Connection` (`packages/daemon/src/relay-link.ts:1-18`); the desktop toolset
  is built by `serve.ts:673-686` and `worker.ts:477` only (`desktopToolsetOf`,
  `packages/cli/src/desktop-link.ts:62-85`); a pod daemon offers no desktop tool
  (`packages/cli/test/desktop-tools-wiring.test.ts:164,172`).
- **The store already holds what the banner shows** (`active()`, `lookup`,
  `lastEnd`, "D4's banner reads it", `desktop-leases.ts:90-118`) but has **no
  change notification and no lease id** (repro 3; `DesktopLeaseRecord` =
  `{lease, token}`, `:46-49`). The token is the helper latch key and stays
  daemon-side.
- **Extend re-arms the helper with the new expiry** (`desktop-leases.ts:230-236`),
  which is what updates the PC indicator's time left — a device extend reuses it.
  A TS `close` disarms (`:186-192, 283-286`), which clears the helper latch
  (D3 O3, `desktop-control-d3.md:127-136`).
- **The window-only capture**: the helper captures one window with
  `SCContentFilter(desktopIndependentWindow:)` (`native/desktop-mac/Sources/TentacleDesktop/Shot.swift:43`),
  so an overlapping window (a password manager popup) is not in the picture;
  PNG unless over 8 MiB (`Shot.swift:15,109-117`). The tool re-checks that the
  bytes are of the window asked for and not neverCapture before keeping them
  (`packages/tools/src/desktop.ts:543-551`); `shot` takes `{window, maxEdge}`
  (`desktop.ts:539-541`, `desktop-wire.ts:198-206,236`).
- **A neverCapture window is refused before any ask** (rule 1,
  `desktop-lease.ts:177-179`), so it never gets a lease nor an ask card.
- **The ask payload is built field by field**, "never by spread", so a new
  process-internal field on `PermissionRequest` never leaks onto the wire by
  accident (`packages/daemon/src/permission-map.ts:68-99`); the daemon mints the
  `requestId` with the request object in hand (`hosted-session.ts:1668-1672`).
  `desktop_action` is already once-only on the phone (`onceOnlyAsk`,
  `apps/mobile/src/permission-sheet.ts:329-333`).
- **The precedent for per-session host state on the wire is `previews`**:
  injected port (`hosted-session.ts:1431-1434`), full-state display update
  (`packages/protocol/src/updates.ts:468-475`, class `:630`), snapshot field
  (`session.ts:1644-1648`), client routing (`packages/client/src/mapping.ts:406-408`,
  `remote-session.ts:2802-2803`, `RemoteClient.onSessionPreviews`
  `remote-client.ts:1744`), owner-scoped methods (`connection.ts:595-610`,
  `requirePreviewDevice`/`requirePreviewOwner` `:1058-1073`). D4 copies it.
- **Protocol class rules** (AGENTS §7): a `display` update kind is free (an
  older client shows `unsupported` once); fields are free (strip schemas);
  methods are free (`MethodNotFound`). D4 adds only these → **no
  `protocol.d/` note, no `PROTOCOL_VERSION` move**.
- **Bytes: BF5 (daemon → client blob download) is not built.** The client's
  inbound byte frames feed only uploads' `blob/have`
  (`remote-client.ts:3713-3732`); the only `BlobMux` receiver is the daemon's
  intake (`packages/daemon/src/blob-intake.ts:50`, `connection.ts:310`);
  BF5 is a queued slice (`docs/eval/binary-frames.md:627`). See O1.
- **The `/tools` desktop row already exists generically**: the Built-in segment
  is one band per group from `session/tools` (`apps/mobile/src/tools-view.ts:14-17,186-208`),
  `desktop` is a group (`packages/core/src/tool-groups.ts:46-57`), switched by the
  existing `session/set_capability` path (mobile-tool-toggles 0b9fb5c8). D4 pins
  it and adds the row's note; no second switch path.

### Orchestrator decisions (delegated; each the recommended option)

- **O1 — Thumbnails are PULLED by an RPC, base64 in the result, for now.**
  "Prefer bytes" needs a daemon→client byte stream, which is BF5 and not built
  (Preconditions). Building it here would pull a load-bearing slice into a
  cross-module task. A thumbnail is small (≤ 320 px edge, ≤ 256 KiB decoded,
  O7), so base64 costs ≤ 86 KiB extra per frame, at ≤ 1 frame / 3 s, only while
  a phone looks. A pull also gives the rate control to the viewer for free (no
  phone looking → no capture at all). **Debt:** when BF5 lands, the result's
  `data` moves to a blob stream (its own `protocol.d/` note there).
- **O2 — Three session methods, one display update, two optional fields.**
  `session/desktop_lease_stop {sessionId, leaseId}`,
  `session/desktop_lease_extend {sessionId, leaseId, seen}`,
  `session/desktop_thumbnail {sessionId, of: {lease: leaseId} | {ask: requestId}, have?}`;
  update `desktop_lease` (class **display**, full state) + `OpenResult.desktopLease`
  (snapshot, optional); `PermissionRequestUpdate.preview?: {width, height}` (a
  marker: "a thumbnail can be pulled for this ask").
- **O3 — Who may call (stricter than previews):** `extend` and `thumbnail` →
  **device principal only** (a `token` socket is reachable by a shell command
  running as the user, i.e. potentially by the model: it must not extend, and
  must not get pixels outside the ask flow); `stop` → device or token (stopping
  is always safe, as `preview_stop`, `connection.ts:598`). The device id in the
  `PersonOrigin` is `this.principal.id`, never a param. Every method needs the
  session `open` on this connection (`this.lookup`, as `connection.ts:597`).
- **O4 — One tap = one +10, even on a replayed frame.** `extend` carries `seen`
  = the lease's extension count the banner showed; the store extends only when
  `lease.extensions.length === seen`, else answers `{ok: false, reason: "stale",
  lease}` with the current state. A reconnect replay, a double tap, two phones
  at once → exactly one +10. The app never retries an extend by itself.
- **O5 — Time left without clock skew.** The update and the snapshot carry
  `expiresInMs` measured by the daemon at send; the phone's deadline is its own
  receipt time + `expiresInMs` (never the Mac's wall clock compared to the
  phone's).
- **O6 — The ask card's thumbnail is captured AT ASK TIME and frozen**, by the
  toolset's `gate` right before it asks (only when the action names a window and
  is not `display_capture`; a refused window never reaches `gate`). It rides the
  process-internal `PermissionRequest.preview` (bytes + dims), stays in memory
  with the pending ask in `HostedSession` and dies when the ask settles — never
  in the log, the sidecar's pending record, or the `permission_request` update
  (only the `{width, height}` marker). A capture that fails or times out
  (1.5 s) → the ask goes out without a preview; the ask is never delayed or
  dropped for a thumbnail. A daemon restart re-asks a suspended call
  (`docs/feat/suspended-turn-resume.md`), which captures afresh.
- **O7 — "The same capture the tools take" = the same helper `shot` op through
  the same re-checks**, extracted from `desktop_shot` into ONE function
  `checkedShot(window, maxEdge)` (window id equal, app equal, app not
  neverCapture — `desktop.ts:543-551` today) used by the tool, the ask preview
  and the live thumbnail. Not the model's image-store bytes (a different size,
  and the store is the model's). Live thumbnail: `maxEdge` 320, the daemon
  captures at most once per 3 s per lease and serves that frame to every viewer;
  `have` = the frame's hash → `{unchanged: true}` (no bytes) when it did not
  change. Only the leased window: the method takes a lease id or a pending ask
  id, **never a window id** — the phone cannot point the capture anywhere.
- **O8 — Lease ends by detach of the granting device: deferred to a follow-up
  (`feat/desktop-control-d4b`, to add to TODO.md).** It needs the answering
  principal threaded through the broker's answer (`resolvePermission` →
  `HostedSession` settle → `PermissionResponse` → the tool's `gate`), i.e. a
  change to the single-broker seam that deserves its own load-bearing review.
  Not a §7 weakening: no §7 rule names it, and every existing stop path stays —
  turn end, ≤ 10 min, the PC indicator, ⌃⌥⎋, physical input — plus D4's Stop on
  every attached device. (D3 O8 had scheduled it here; this moves it one slice.)
- **O9 — Laptop TUI shows nothing new.** The PC has the menu-bar indicator; the
  client routes `desktop_lease` to a listener (so a `connect` TUI never prints
  `unsupported`) and the TUI does not render it.
- **O10 — Look after the mockup pick.** The executor builds S4–S5 with a plain
  look (text + the thumbnail `Image` + two buttons; mascot + state, not colour
  alone) and swaps in the owner's chosen variants from
  `.tentacle/mockups/desktop-phone/` before Review.

### Design

**Lease store** (`packages/tools/src/desktop-leases.ts`). `DesktopLeaseRecord`
gains `id` (a fresh UUID per lease, distinct from the helper token). New
`onChange?: (sessionId) => void` option fired after `open`, every extend and
every `close`. The helper `extend` branch becomes one method
`extend(sessionId, leaseId, by: PersonOrigin, seen?: number)` →
`{ok: true, record} | {ok: false, reason: "no-lease" | "stale" | "not-live" | "not-a-person"}`,
used by `onHelperEvent` (`INDICATOR`, no `seen`) and by the device RPC; the
re-arm + re-schedule code is unchanged. New `stop(sessionId, leaseId)` =
`close(sessionId, "stop")` when the id matches. All decisions stay in the pure
`desktop-lease.ts` (no change there).

**Toolset** (`packages/tools/src/desktop.ts`). `checkedShot` (O7). `gate`
captures the ask preview (O6) and sets `request.preview`. New
`toolset.thumbnail(sessionId, leaseId, have?)` → `{ok, mimeType, data, width,
height, hash, capturedAt} | {ok: true, unchanged: true} | {ok: false, reason}`,
with the per-lease 3 s cache; refused when the lease is not live or not that id.
New `toolset.leaseView(sessionId)` → the banner state (app, title, window id,
holder label = the store's `labelOf`, `expiresInMs`, `extensions`, `leaseId`)
or `null` + `lastEnd`.

**Daemon.** `SessionHost` option `desktop?: DesktopPort`
(`{view(sessionId), watch(listener), stop, extend, thumbnail}`), passed by
`serve.ts` only (built from the toolset; the worker passes none — since 2026-12-19 it does: `desktop-whole-pc.md`). `HostedSession`
subscribes and emits `{type: "desktop_lease", lease: View | null, ended?}`
(full state, display; never persisted, like previews' OD6) and puts the same in
the snapshot. `permission-map.ts` sets `preview: {width, height}` when
`req.preview` exists; `HostedSession` keeps `req.preview` beside the pending ask
and exposes `askPreview(requestId)` (gone once settled). `Connection` handles
the three methods with O3's principal rules; `extend` builds
`{kind: "device", deviceId: this.principal.id}`.

**Client** (`@tentacle/client`). `mapping.ts`/`remote-session.ts` route
`desktop_lease` to `RemoteClient.onSessionDesktopLease` (as `previews`);
`RemoteSession.onDesktopLease`, `desktopLeaseStop`, `desktopLeaseExtend`,
`desktopThumbnail`. Snapshot read on open/resync.

**App** (`apps/mobile`). Pure `desktop-lease-view.ts`: update + receipt clock →
banner view-model (holder, app, sanitized title, `m:ss` left, `canExtend`,
`canStop`, thumbnail state), a poll plan (`poll every 3 s ⇔ lease live ∧ banner
visible ∧ app active`), the `have`/`unchanged` bookkeeping, and the extend
request built from the shown `seen`. `permission-sheet.ts`: a desktop ask with
a `preview` marker → the card pulls `{ask: requestId}` once. The `+10 min`
call is bound only to the banner button's `onPress` (never a notification
action, never a retry). `tools-view.ts`: the `desktop` band's note ("Your
computer's windows · every action asks you"). Components: `DesktopLeaseBanner.tsx`
in the session screen, the thumbnail in the permission sheet — dumb renderers
(AGENTS §7).

### Files (dependency order)

1. `packages/protocol/src/desktop.ts` (new: the three methods' params/results,
   `DesktopLeaseViewSchema`), `updates.ts` (`DesktopLeaseUpdateSchema`, union,
   `UPDATE_CLASS.desktop_lease = "display"`), `session.ts` (`desktopLease?` in
   the snapshot), `permission.ts` (`preview?` on the update), `methods.ts`,
   `index.ts`; `schema/protocol.json` regenerated by the repo generator
   (`json-schema.test.ts`).
2. `packages/core/src/permission.ts` — `PermissionRequest.preview?` (process-internal).
3. `packages/tools/src/desktop-leases.ts`, `desktop.ts`, `index.ts`.
4. `packages/daemon/src/permission-map.ts`, `hosted-session.ts`,
   `session-host.ts`, `connection.ts`.
5. `packages/cli/src/desktop-link.ts` (`onChange` wiring, the port),
   `serve.ts` (pass the port).
6. `packages/client/src/mapping.ts`, `remote-session.ts`, `remote-client.ts`.
7. `apps/mobile/src/desktop-lease-view.ts` (new), `permission-sheet.ts`,
   `tools-view.ts`, `session-screen-controller.ts`; components
   `DesktopLeaseBanner.tsx` (new) + the permission sheet's thumbnail.
8. `changelog.d/desktop-control-d4.added.md`; TODO.md follow-up line for O8
   (orchestrator); this doc.

Slices: **S1** protocol + core (1–2) → **S2** store + toolset (3) → **S3**
daemon + cli + client (4–6) → **S4** app logic (pure modules + wiring, 7) →
**S5** look after O10 + simulator check → **S6** gate + doc.

### Failure modes

| Case | Converges to |
|---|---|
| Model tries to extend (tool input, shell → `token` socket) | no tool path (D3); `token` principal → `Unauthorized`; the store never sees it |
| Extend replayed / double tap / two phones at once | `seen` ≠ current count → `stale` + current state; exactly one +10 (O4) |
| Extend as the lease expires / after turn end | `not-live` → "control already ended"; banner shows ended |
| Extend of an old lease id | `no-lease`; nothing changes |
| Stop from the phone while the model types | `close("stop")` → disarm → helper latch stops before the next event; the in-flight call fails, next action asks again; PC indicator goes idle |
| Thumbnail of a window id reused by another app / now neverCapture | `checkedShot` refuses (id, app, list) → no frame, `reason: "window changed"`; nothing cached |
| Phone asks a thumbnail with no live lease / settled ask | `{ok: false, reason: "gone"}`; no capture is taken |
| Phone tries to name a window | impossible: the schema has lease/ask ids only (strip drops extra fields) |
| Helper busy or slow while typing | capture timeout 1.5 s → last cached frame with its `capturedAt`, or `reason: "busy"`; never blocks an action (to verify: helper op concurrency, S0 below) |
| Ask preview capture fails | the ask goes out without a preview (never delayed / dropped) |
| Older app (no `desktop_lease`) | display class: `unsupported` once; asks still work without a thumbnail |
| Older daemon (no methods / marker) | `MethodNotFound` → "update tentacle on the computer"; no banner arrives |
| Phone offline / app backgrounded | polling stops (no capture); lease still bounded by turn + ≤ 10 min + PC controls; reconnect → snapshot state |
| Daemon / helper restart | helper exit ends every lease (`helperExited`) → `onChange` → banner null; asks re-raised capture afresh |
| Pod daemon sends `desktop_lease` / `preview` to the laptop | the laptop TUI renders neither (O9); the phone never connects to a pod |
| Window title is injection text | rendered as text via `sanitizeDisplay`, never as an instruction or link |
| A neverCapture window | refused before ask (rule 1) → no ask card, no lease, no banner, no thumbnail |

### Tests (red before green; fakes, never real input)

- `tools/test/desktop-leases-d4.test.ts` (new, injected clock/arm/disarm):
  device extend → `expiresAt + 10 min`, `extensions[].by.deviceId`, one re-arm;
  `seen` mismatch → `stale`, unchanged; `by` = `{kind:"model"}` or deviceId `""`
  → `not-a-person`; expired → `not-live`; wrong id → `no-lease`; `stop` → disarm
  + `lastEnd = stop`; `onChange` fires on open/extend/close exactly once each.
  **Red:** no `extend`/`onChange`/`id` today (repro 3).
- `tools/test/desktop-thumbnail.test.ts` (new, scripted backend): thumbnail of
  the live lease → bytes from `shot{maxEdge: 320}`; a second call inside 3 s →
  no second `shot`; `have` = hash → `unchanged`; backend returns another app or
  a neverCapture app for the leased id → refused, nothing cached; no lease →
  `gone`, zero `shot` calls; gate attaches a preview to a window ask, none to
  `display_capture`, ask still raised when `shot` throws. Mutation: drop the
  neverCapture check in `checkedShot` → the leak test fails.
- `daemon/test/desktop-lease-rpc.test.ts` (new, a fake port + device/token
  connections as the previews tests): `desktop_lease` emitted on change and in
  the snapshot; `extend` from `token` → `Unauthorized`; from a device → the port
  receives `{kind:"device", deviceId: <principal id>}` even when params carry a
  forged `deviceId`; thumbnail from `token` → `Unauthorized`; ask preview served
  while pending, `gone` after settle; the `permission_request` frame carries only
  `{width, height}` (no bytes), and the pending record written to disk has no
  preview. Mutation: build the origin from params → the forged-id test fails.
- `protocol/test/…`: `desktop_lease` is `display` in `UPDATE_CLASS`; schemas
  strip extras (a `window` field on `desktop_thumbnail` is dropped);
  `json-schema.test.ts` green after regeneration; the version test unchanged.
- `client/test/desktop-lease.test.ts`: the update reaches `onDesktopLease`, never
  a turn's stream nor `unsupported`; snapshot seeds it on open.
- `apps/mobile/test/desktop-lease-view.test.ts`: time left from receipt +
  `expiresInMs` (a phone clock 5 min off changes nothing); poll plan table;
  extend request uses the shown `seen`; ended/stale states; title sanitized.
- `apps/mobile/test/permission-sheet.test.ts` (+cases): desktop ask with marker
  → one pull by request id; without → none; options stay once-only.
- `apps/mobile/test/tools-view.test.ts` (+case): a `desktop` group from
  `session/tools` renders one band with its switch and note via the existing
  `Band`/`set_capability` path.
- **S0 check (executor, before S2):** does the macOS helper serve a `shot` while
  an `input` op is in flight (reader thread vs op queue, `main.swift`)? If ops
  are serialised, the 1.5 s timeout + cached frame above holds; if a `shot`
  could delay a keystroke batch, STOP and revise O7's rate.
- Simulator (S5): the banner with a fake lease + thumbnail, Stop, +10 min, the
  ask card with a thumbnail, light/dark.

## Execution

*— claude-sonnet-5-5, 2026-11-30*

**Checks before code.** The load-bearing assumption holds: `extendLease`
validates the origin at runtime (`desktop-lease.ts:283`), its only caller passed
`INDICATOR`, and a device principal comes only from the handshake. **S0 passes:**
the helper runs each op in its own `Task.detached` (`main.swift:132`; only
`probe` is inline, `LineWriter` only serialises reply lines) and the TS link
matches replies by id, so a `shot` does not queue behind an `input`. Read from
the source; not timed on a real Mac. Repro: not re-run; the new tests were red
on the missing API (S2: 17 fail / 7 pass before the code). The desktop row's
note was red on the assertion (`Received: null`). S1, S3 client and daemon, and
`desktop-lease-view` have no assertion-level red (new API / new module): the
mutations below are their proof.

**As built:** S1 → S4 in the plan's order.

**Drift from Implementation (the plan above is amended by these):**
1. `session/desktop_thumbnail`'s `of` is a tagged union
   `{kind: "lease" | "ask", id}`: the schema generator refuses an untagged union
   of objects.
2. `desktop_lease` and `DesktopLeaseState` carry `lease?` (absent = none), not
   `lease: View | null` ("optional fields are omitted, never null").
3. `DesktopPort`'s reader is `leaseView`, so the toolset IS the port (`serve.ts`
   passes it). The store takes `onChange`; `desktopToolsetOf` fans it out
   through the toolset's `watch`.
4. No separate preview store: `HostedSession`'s pending ask already holds the
   `PermissionRequest`, so the preview dies when the ask settles.
5. The snapshot's `desktopLease` is measured at send, not at the cut, and
   `attach` re-emits a live lease last: a replayed frame carries a stale
   `expiresInMs`.
6. The ask marker also needed `PermissionRequestOptions.preview`
   (`core/permission.ts`, `permission-router.ts`, forwarded by `remote-client.ts`
   only under `daemonWakes`). The phone's pull waits for the attach.
7. Existing tests changed, as O6 requires: a window ask now takes one ≤ 320 px
   `shot` BEFORE the broker, so "no `shot` before approval" became "only the
   preview; nothing stored, nothing to the model" (`desktop.test.ts`,
   `desktop-actions.test.ts`, `desktop-tools-wiring.test.ts`). The in-process
   worker takes it too, though its TUI never shows it.
8. Look: the owner's pick recorded under Review (1B ask; 2A compact → 2B
   expanded), built from that TEXT: `.tentacle/mockups/` was outside this
   agent's allowed directories. Compact = app, time left, title, chevron (no
   buttons). The poll plan's "banner visible" is "expanded": compact captures
   nothing.

**Not done — needs a decision.** The second owner note under Review («Allow
once» and «Allow 10 min» separate, phone and PC) is NOT in the approved
Implementation. It changes D3's grant semantics through the single broker, so it
was not built. It needs a plan amendment (or its own task) and a load-bearing
review.

**S5 PARTIAL:** no simulator run (no e2e flow with a fake desktop lease
exists), light/dark unchecked, mockups unseen. The components are only
typechecked. `serve.ts` passing the port has no test of its own.

**Mutations (each red, then restored):**

| Mutation | Result |
|---|---|
| M1 drop `isNeverCaptured` in `checkedShot` | 1 fail (neverCapture leak test) |
| M2 build the device id from params | 1 fail (forged-id) |
| M3 drop the device check | 2 fail (token refused; forged-id) |
| M4 drop the `seen` check | 1 fail (replay → stale) |
| M5 drop the re-emit at attach | 1 fail (fresh frame last) |
| M6 the app retries a refused extend | 4 fail (no retry) |

M2 note: the strip schema already drops a forged `deviceId`, so the mutant reads
`"undefined"`; the id is protected twice.

**Narrow runs:** client + daemon + protocol + desktop tools/cli/core
(`--parallel`): 4021 pass, 1 fail (the daemon's per-type mapping sample, then
added). Rerun of protocol + mobile + D4 + desktop tools + mapping: 7030 pass,
0 fail. `biome check packages apps/mobile`: clean. `tsc -p apps/mobile`: clean.
One root `tsc --noEmit` was run by mistake mid-task (against the brief); the
errors it showed in this change were fixed. The full gate is the orchestrator's.

**Seen, not touched:** `remote-client.ts` never forwards the router's `askedOn`
into the request options, so "also asked on …" cannot reach a surface that way.

**Debt:** O8 (detach ends the lease) stays the `desktop-control-d4b` follow-up;
base64 until BF5 (O1); a banner behind a pushed screen still counts as visible
while expanded. `bun install --frozen-lockfile` was run in the worktree (mobile
deps were missing).

### Fix round 1

*— claude-sonnet-5-5, 2026-12-01*

**Finding 1 (HIGH, «Allow once» / «Allow 10 min» separate): NOT built here.** It
is not in the approved Implementation, and the orchestrator's
`.tentacle/tmp/orchestration/extras/desktop-control-d4b.txt` («Owner decision
30/11 23:10»: three answers on the phone AND in the PC TUI, fresh-context Opus
review) scopes it to `desktop-control-d4b`. Grants still behave as D3. The
orchestrator must confirm that d4 may merge without it, and track d4b (O8 also
uses that name).

**Orchestrator confirmation (2026-12-01 01:10, claude-opus-5-5):** CONFIRMED.
The owner decided on 30/11 (23:10, mockup 1B) that the three answers are a
SEPARATE task: `feat/desktop-control-d4b` is in TODO.md (c09a8012) and queued
after d4. D4 merges without it; until d4b lands, approving a `grants: true`
ask opens the lease as in D3. Reviewers: Finding 1 is out of D4's scope, not
a blocker.

**Finding 2 (MEDIUM, S5 partial): simulator check done; mockups still unseen.**
New flow `51-desktop-control` over the CLI tests' fake helper (a `desktop-helper`
hook installs it and restarts `serve`): the `/tools` desktop band and note, the
ask's thumbnail, compact → expanded banner, +10 min, Stop, light and dark, and
the helper's op log (one `input`, `arm` twice on one token, `disarm`).

It found two defects, both fixed:

- **Deny / Allow once were below the screen edge** on a picture ask at the middle
  detent: the tap on Allow once parked the ask. Such an ask now opens at L
  (`sheet-plan.ts` `picture`, `routes.ts`, `App.tsx`, `SessionScreen.tsx`). A
  remembered detent still wins.
- **Neither picture was full width** (`maxHeight` over `aspectRatio` narrowed
  it, left-aligned in the sheet). The height now comes from `pictureHeight`
  (sheet cap 280, banner cap 220); mockup kit regenerated.

**Drift:** the L detent and those four files are not in the Files list.

**Red** (app built from ef531765 sources + the flow, run 1796081715271;
`Assertion is false: id: desktop-banner is visible`):

```
51-desktop-control  FAIL    114      1
GATE FAIL — 0 passed, 1 failed, 0 known-bug, 0 quarantined (of 1; 114 s)
```

**Green** (run 1796081995166):

```
51-desktop-control  PASS    118      1
GATE PASS — 1 passed, 0 failed, 0 known-bug, 0 quarantined (of 1; 118 s)
```

**Regression** (run 1796082521982: flows 08, 08b, 08c, 10, 50, 51, 35):
`GATE PASS — 7 passed, 0 failed, 0 known-bug, 0 quarantined (of 7; 587 s)`.

**Mutations (each red, then restored):**

| Mutation | Result |
|---|---|
| F1 drop the `picture` rule in `initialDetent` | 1 fail (opens at L) |
| F2 `pictureHeight` returns the cap | 1 fail (height) |
| F3 `App.tsx` drops `route.params.picture` | 1 fail (wiring) |
| F4 the screen drops the `picture` param | 1 fail (wiring) |
| F5 `aspectRatio` back on the sheet picture | 1 fail (wiring) |
| F6 `state` missing from the hook query keys (the first harness build) | 1 fail (`queryOf`) |

**Narrow runs:** mobile tests + mockup kit + three desktop CLI files: 6333 pass,
1 fail (kit drift); after `bun run mockup-kit` the kit and harness files: 44
pass, 0 fail. `biome check apps/mobile packages/cli/test/fixtures tools` and
`tsc -p apps/mobile` clean.

**Not verified:** the look against mockups 1B/2A/2B (outside this agent's
directories); a 667 pt phone and iOS 18; a picture ask queued behind an ask whose
sheet is already up at M keeps that detent (the opening index applies at push);
the full e2e gate. **Seen, not touched:** a short `--only` run that restarts
`serve` prints the seeder's held turn failing («the daemon restarted»); the gate
still passes. The banner's closed chevron (`⌄`) renders smaller than the open one.

## Review

*— <model-id>, <date>*

- **Owner visual pick (30/11 ~22:45, .tentacle/mockups/desktop-phone/):** ask = 1B (full-width thumbnail above the card); lease banner = 2A compact by default, tap or chevron expands it to the 2B layout (live thumbnail, +10 min, Stop), collapses the same way. Expanded/collapsed is view state (pure module), not persisted.
- **Owner (30/11 ~22:47): Allow once and Allow 10 min are SEPARATE** answers, on the phone and on the PC: «Allow once» = this one action, no lease; «Allow 10 min» = opens the lease. Today approving always opens the lease (D3): change it here, with tests on both surfaces (owner-only answers through the single broker).

### Review round — fresh context

*— claude-opus-5-5, 2026-11-30* (fresh context; same model family as the planner, different from the executor, claude-sonnet-5-5)

**Verdict: REQUEST-CHANGES** — the code holds against the red-team; the task is not done against the owner's requirements.

**Findings**
1. **HIGH: an owner requirement is not built.** The owner note under Review asks for «Allow once» and «Allow 10 min» as SEPARATE answers on the phone and the PC. Today the D3 behaviour is unchanged: approving a window ask always opens the lease (`packages/tools/src/desktop.ts:508`, `grantable = decision.grants && …`). Execution flags this honestly as "needs a decision". It changes grant semantics through the single broker, so it needs a plan amendment plus a load-bearing review (or its own task). The orchestrator or the owner must choose which.
2. **MEDIUM: S5 is only partly done.** The look was built from the owner's TEXT, not the mockups (1B/2A/2B unseen). No simulator flow covers the banner or the ask thumbnail, and light/dark were never checked. `DesktopLeaseBanner.tsx` and the preview `Image` in `PermissionSheet.tsx:111` are only typechecked. The design's Tests list asks for a simulator check (S5).

**Gate (this review):** `bun run typecheck` clean; `bun run lint` clean (2964 files). Touched tests: 14 files, 251 pass / 0 fail. The full `bun run test` was not re-run; the orchestrator runs it at merge. Mobile e2e (full gate, iOS 26): **no GATE line**. The run hit the 1 h tool limit and was stopped after 39 flows passed and 0 failed (01–32), including the permission sheet flows 08, 08b, 08c and 10. So there is no evidence of a regression in the touched sheet, but the gate is not complete. There is no e2e flow for the new banner, so there was no red/green to show.

**Mutation (mine):** the marker in `permission-map.ts:100` was changed to spread the whole `req.preview` (bytes included). `desktop-lease-rpc.test.ts` stayed GREEN: the outbound strip schema (`PermissionRequestUpdate.preview = {width,height}`) drops the bytes a second time, so the wire does not leak. The test's "never on the wire" assertion is therefore pinned by the schema, not by the map. This is defence in depth, not a finding. The file was restored and is byte-identical (`git diff --quiet`). The executor's M1–M6 each went red as reported (not re-run).

**Attacks tried**
- Model extends via a `token` socket: refused. `requireDesktopDevice` (`connection.ts:1093`) takes the device id from `this.principal`, and the params schema has no `deviceId` field.
- Replay or double tap: refused. `seen` is required (`int ≥ 0`), and the store compares it with `extensions.length`. The only `seen`-less caller is the indicator.
- Pointing the capture at another window: impossible. `of` is a tagged lease/ask id. The live thumbnail re-checks liveness after the await, and `checkedShot` re-checks the id, the app and neverCapture.
- Ask preview leaking to disk or the wire: none found. It is only on the in-memory `PermissionRequest` and the map passes only dimensions. Persisted files: clean (test).
- Older client: `desktop_lease` is `display`; the fields and methods are additive. No `protocol.d/` note is needed, and none was added (correct).

**Executor behaviour:** honest. It stopped on the unapproved owner note instead of building it, declared S5 partial, and listed its drift (8 items) and its mutations.

### Round 2

*— claude-opus-5-5, 2026-12-01* (fresh context, same model family as the planner)

**Verdict: PASS.**
- **Finding 1 (Allow once / Allow 10 min): closed as out of scope.** The orchestrator recorded the owner's decision (30/11 23:10): it is `feat/desktop-control-d4b`, which is on main's `TODO.md` (line 99), Blast load-bearing. D4 keeps D3's grant behaviour, by decision.
- **Finding 2 (S5): fixed.** The new e2e flow `51-desktop-control` passes in my run: `GATE PASS — 1 passed, 0 failed … (of 1; 119 s)`. For red I rely on the executor's run on ef531765 (`GATE FAIL — 0 passed, 1 failed`); I did not re-run it. The mockups are still unseen by the executor, so the owner's eye on 1B/2A/2B remains the visual check.
- **Mutations (mine, each restored, tree byte-identical):**
  - `pictureHeight` returning the cap → `desktop-lease-view.test.ts` 1 fail.
  - Dropping the `picture` rule in `initialDetent` → `sheet-plan.test.ts` 1 fail.
- **Checks:** `bun run typecheck` clean; `bun run lint` clean (2970 files). Round-2 touched tests (6 files) pass: 235 / 0.
- **Regressions on the diff:** the `picture` detent applies only to `permission`, and a remembered detent still wins. The e2e hook restarts `serve` inside its own run dir/config only. The fake helper's `FAKE_DESKTOP_SHOT` is opt-in and defaults to the 1-px PNG. Nothing found at HIGH or MEDIUM.
