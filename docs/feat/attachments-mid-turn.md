# feat/attachments-mid-turn — Attachments in queued messages and mid-turn steers

> **Status:** implementation (APPROVED — owner delegated the details, 2026-12-15)
> **Branch:** `feat/attachments-mid-turn`
> **Size:** L · **Blast:** load-bearing · **Suited:** as assigned in `TODO.md` (DeepSeek executes, Opus fresh-context Review)
> **Changelog:** `changelog.d/attachments-mid-turn.added.md`

## Context

*— claude-opus-5-5, 2026-12-15*

**Owner decision 2026-12-15** («Ok», unowned-decisions audit #4): attachments
(images and PDF documents) must be sendable WHILE a turn runs, as a mid-turn
steer and as a queued message, exactly as text is, on every client.

Today every client refuses or holds them:

- TUI: `packages/tui/src/attach-draft.ts:322-327` refuses Enter with chips while
  a turn runs («Can't send an attachment while a turn runs»), per
  `docs/feat/attachments-tui.md` decision 7 (`:390-392`).
- Phone: `apps/mobile/src/composer.ts:91-93` disables Queue with photos
  (`why: "photos"`, notice `PHOTOS_NEXT_PROMPT`, `composer.ts:67`), per
  `docs/feat/mobile-compose.md:197` and its Owner Q2 (`:495-497`), which already
  said «image steers become a later protocol task». This is that task.
- Web: `apps/web/src/web-session.ts:541-557` `queue(text)` sends text only; the
  chips stay in the composer.
- Wire: `EnqueueParamsSchema` (`packages/protocol/src/session.ts:2679-2690`) and
  `SendNowMessageSchema` (`session.ts:2729-2733`) carry `text` only, per
  `docs/feat/attachments-prompt.md` decision 9 (`:445-446`, «enqueue / send_now /
  steer stay text-only» — the «2b decision 9» that tui D7 cites).

Both decisions (tui D7, prompt D9) were orchestrator choices; the owner reverses
them. **Note:** the brief says «attachments-tui.md decisions 7 and 9»; tui D9
(`attachments-tui.md:395-396`) is the in-process fallback and is unrelated. The
decision to supersede is **attachments-prompt.md D9** (the one tui D7 cites).
tui D8 (`/retry` drops images) is audit item #32 and is NOT touched.

Constraints: same shape as `session/prompt` (no second format); limits as for a
prompt (`MAX_ATTACHMENTS_PER_MESSAGE = 5`, `attachment.ts:29`;
`MAX_IMAGE_BYTES = 15 MiB`, `attachment.ts:37`); no silent drop on version
skew; steered/queued images persist like prompt images.

**Repro** (2026-12-15, `.tentacle/tmp/attachments-mid-turn/repro.ts`, run with
`bun .tentacle/tmp/attachments-mid-turn/repro.ts` from the repo root):

```ts
import { EMPTY_DRAFT, submitPlan } from "../../worktrees/attachments-mid-turn/packages/tui/src/attach-draft.ts";
import { EnqueueParamsSchema } from "../../worktrees/attachments-mid-turn/packages/protocol/src/session.ts";
const chip = { bytes: new Uint8Array([1, 2, 3]),
  ref: { id: "a".repeat(64), mimeType: "image/png", size: 3, name: "shot.png" } };
const plan = submitPlan({ text: "what is this?", draft: { ...EMPTY_DRAFT, chips: [chip as never] },
  running: true, compacting: false, dockOpen: false,
  mode: { kind: "upload", maxBytes: 15 * 1024 * 1024 }, onlyPaths: false });
console.log("running + chip ->", JSON.stringify(plan));
const parsed = EnqueueParamsSchema.parse({ sessionId: "s-1", id: "q-1", turnId: "t-1",
  text: "look", attachments: [{ type: "attachment", ref: chip.ref }] });
console.log("enqueue keeps attachments ->", "attachments" in parsed);
```

```
running + chip -> {"kind":"refuse","notice":{"level":"info","text":"Can't send an attachment while a turn runs","detail":"the message is kept here · stop the turn first"}}
enqueue keeps attachments -> false
```

The second line is the skew hazard in miniature: a strip schema silently drops
an unknown `attachments` field. (The executor adjusts the import paths to its
checkout and re-runs it before any edit.)

## Implementation

*— claude-opus-5-5, 2026-12-15*

### Load-bearing assumption

**A steer already becomes a user-role history message at a model-round
boundary, through ONE drain, so carrying refs on that message makes the model
see the image at the next round with no new loop path.** Proven:
`Session.enqueue` pushes into `steering` (`packages/agent/src/session.ts:359-363`);
the loop polls `drainSteering` (`session.ts:404-414`, passed at `:253` and
`:336`) and pushes `{ role: "user", content: text }` + yields `steer` at the
boundary (`packages/agent/src/agent.ts:1908`, `:2016-2019`; same push at
`:2055`, `:2140`, `:2561`). A prompt's refs ride the SAME `ChatMessage` field:
`Session.send` pushes `{ role:"user", content, attachments, media }`
(`session.ts:228-249`), and providers already send `attachments` of user
messages (`protocol/src/model.ts:73-74`). So a steer is a prompt-shaped user
message injected later — the change is widening the drained item from `string`
to `{ text, attachments?, media? }`.

### Preconditions

- **Prompt validation is synchronous and reusable.** `HostedSession.checkPromptImages`
  (`packages/daemon/src/hosted-session.ts:4176-4211`) refuses `images_off`,
  `invalid_ref`, over-size and `not_uploaded` with `AttachmentRefused` before
  anything is recorded. `HostedSession.enqueue` is synchronous
  (`hosted-session.ts:6100-6145`) — the same check runs at its top.
- **Documents resolve before acceptance, async, without a lock.**
  `Connection.promptWithDocuments` (`packages/daemon/src/connection.ts:1733-1769`)
  answers a retry first (`knownTurn`), runs `resolvePromptDocuments`
  (`daemon/src/prompt-documents.ts:77`) and re-looks-up the session. `Connection.enqueue`
  is already `async` (`connection.ts:1176-1187`): the same pattern fits, keyed on
  the enqueue `id` instead of `turnId`. AGENTS §7 «don't serialize the peer»
  holds: no lock, only an await inside one handler.
- **Upload seam exists on every client.** TUI `sendWithImages`
  (`packages/tui/src/useAttachments.ts:363-440`) uploads via the session's
  `attachImage`/`attachDocument` and then calls `run`. Completed blobs are never
  evicted (only stale partials, `daemon/src/attachment-store.ts:8`), so a ref held
  by a queued steer stays valid until drained.
- **The enqueue path is turn-bound and idempotent.** `HostedSession.enqueue`
  dedupes by `id` before the running check and throws `NoTurnRunning` otherwise
  (`hosted-session.ts:6111-6127`). Undrained rows go back to their writer at turn
  end (`hosted-session.ts:5072-5080`, `returned`), never into a later turn.
- **Send-now uses the client's message list** (`hosted-session.ts:4351-4420`),
  joined into one prompt (`session.ts:2701-2712` comment). Extra content rides
  each `SendNowMessage`.
- **Persistence of a message with refs already exists.** Any history message with
  `attachments` is written as the existing critical `media_message` entry
  (`protocol/src/session-log.ts:170-180`); the daemon sidecar already stamps a
  version only when it carries refs (`daemon/src/daemon-state-file.ts:62-78`,
  `:205-226`). A steered message, once drained, is an ordinary history message: **no new
  log entry type.**
- **The steer update is `display`** (`protocol/src/updates.ts:641`), its schema
  `SteerSchema` (`updates.ts:149-153`), mapped at `client/src/mapping.ts:392-393`.
  `turn_start` already carries display `attachments` (`updates.ts:297-303`) —
  the precedent for the steer's.
- **§7 pod trust is unchanged.** The only laptop → pod byte push is an image the
  user attached in this session (AGENTS §7); a mid-turn chip goes through the same
  `attachImage` seam, user-initiated. The pod never requests it.

#### Orchestrator decisions (owner delegated, 2026-12-15)

1. **Version skew → bump `PROTOCOL_VERSION`** (a `protocol.d/attachments-mid-turn.md`
   note; the number is never edited on the branch). *Rejected:* a capability
   flag («send mid-turn attachments only to a daemon that declares it»). AGENTS
   §7 pre-public says breaking changes bump and «do NOT add compat shims,
   fallbacks or capability negotiation for old peers»; a flag is exactly that,
   it adds a third client state (declared/undeclared/unknown) to every client,
   and it would live for ever. With the bump a mixed pair fails at `initialize`
   with `VersionMismatch`, so the silent strip shown in the Repro cannot happen.
   The change IS breaking in meaning: `text` becomes optional when attachments
   are present (`min(1)` today), and the new field must never be stripped.
2. **Shape: reuse the prompt's blocks, additive field.** `EnqueueParams` and
   `SendNowMessage` gain `attachments?: Array<AttachmentContent | DocumentContent>`
   — the very schemas `session/prompt` uses (`protocol/src/content.ts:48-52`,
   `:88-95`), exported as one `MessageAttachmentBlocksSchema`
   (`.min(1).max(MAX_ATTACHMENTS_PER_MESSAGE)` on image blocks, documents counted
   as the prompt counts them). `text` may be `""` only when `attachments` is
   present (`superRefine`). *Rejected:* replacing `text` with a full `content`
   array — a larger diff across ~40 call sites for no gain once the version
   bumps.
3. **Queued and returned rows carry DISPLAY refs**: `QueuedEntrySchema` /
   `ReturnedEntrySchema` (`session.ts:719-740`) and `SteerSchema` gain optional
   `attachments?: AttachmentRef[]` and `media?: MessageMedia[]`
   (`session.ts:101`), so every device shows `[image: name]` on another
   writer's row. A reclaimed/returned row gives back its refs; the writer
   restores the chips from its OWN memory of that row id (bytes never come back
   over the wire). If the writer no longer has the bytes (restart), the row's
   text is restored with a notice naming each lost image — never silent.
4. **Send-now merges**: the new prompt is the joined texts and the
   concatenated blocks; more than `MAX_ATTACHMENTS_PER_MESSAGE` images →
   `AttachmentRefused{invalid_ref}` BEFORE anything is cancelled (rows kept).
5. **Daemon sidecar**: a new conditional version
   `DAEMON_STATE_VERSION_QUEUED_MEDIA = 8`, written ONLY when a steering/queue/
   returned entry carries refs or media (same rule as v2/v3/v5/v7,
   `daemon-state-file.ts:205-226`); an older build refuses that one session
   loudly instead of stripping the steer's images. **Flag:** this is a sidecar
   version, not a new critical LOG entry type — no owner call needed; the
   Reviewer confirms no `session-log.ts` type is added.

### Design

Data flow (one shape end to end):

```
client chip → attachImage/attachDocument (existing upload) → enqueue{ text, attachments:[blocks] }
  → Connection.enqueue: dedupe id → resolve documents (async, like prompt) → lookup again
  → HostedSession.enqueue: checkPromptImages(refs) sync → Session.enqueue({text, attachments, media}, voice, id)
  → drain at next boundary → messages.push({role:"user", content, attachments, media}) + steer{text, attachments}
  → provider sends the image in that round; history → media_message on disk
```

- **agent** (`agent/src/session.ts`, `agent.ts`): `steering: string[]` →
  `SteerItem[]` (`{ text; attachments?; media? }`); `enqueue` takes an item and
  runs `checkAttachmentRefs` (`core/src/attachments.ts:80`) BEFORE pushing (a
  refused one is never queued). The drain returns items; the 4 push sites build
  the message with the same spread as `Session.send` (`session.ts:242-249`). The
  `steer` loop event gains optional `attachments`. `queuedSteering()`-style
  readers and `RunOptions.steering` seed carry items.
- **daemon**: `Connection.enqueue` mirrors `promptWithDocuments` when the blocks
  include a document; `HostedSession.enqueue(id, turnId, item, voice, untrusted)`
  calls `checkPromptImages` first (only when refs are present), and stores the
  item in `queue`/`successor.steers`/`returned`. `sendNow` resolves documents of
  its messages the same way and checks the merged image count before reserving.
  Resume (`hosted-session.ts:1802-1810`) re-enqueues items. Sidecar v8 (decision 5).
- **client**: `RemoteClient.enqueue` (`remote-client.ts:4029-4044`) and
  `RemoteSession.enqueue` (`remote-session.ts:2243`) take optional `attachments`;
  `sendNow` messages carry them; `mapping.ts:392` maps steer `attachments`.
- **cli**: `local-runtime.ts:361-362`, `:992` forwards the field.
- **TUI**: `submitPlan` (`attach-draft.ts:320-327`): `running` → a new
  `{ kind: "steer", text, images, documents }` plan (pure, unit-tested); `compacting`
  → a local queued row WITH the chips (sent with the prompt when the compaction
  ends, as text rows are, `useTurnDriver.ts:1413-1417`); `dockOpen` stays a
  refusal (a child takes no attachments — unchanged). `sendWithImages` ends with
  `enqueue(text, id, blocks)` when the turn still runs at upload end, else
  `run` as today. Queued rows show `[image: name]`. `app-types.ts:213` `enqueue`
  gains the optional blocks; the TUI keeps `id → chips` for its own rows until
  delivered/unqueued (for decision 3).
- **Phone**: `composerAction` (`composer.ts:90-97`): photos with a turn → `queue`
  (remove the `why:"photos"` branch and `PHOTOS_NEXT_PROMPT`); the steer outbox
  item carries `photos`/`documents` like the prompt item already does
  (`compose-controller.ts:1003-1012` vs `:1031-1039`); `handle.steer` passes the
  blocks after the existing upload step.
- **Web**: `queue(text)` → `queue()` taking the ready chips like `send`
  (`web-session.ts:541`), refs to `session.enqueue`.
- Docs: mark `attachments-tui.md` D7 and `attachments-prompt.md` D9
  «superseded by the owner on 2026-12-15 (feat/attachments-mid-turn)»; the phone
  row `mobile-compose.md:197` likewise. tui D8 untouched.

### Files

In dependency order:

1. `packages/protocol/src/content.ts` (`MessageAttachmentBlocksSchema`),
   `session.ts` (`EnqueueParamsSchema`, `SendNowMessageSchema`,
   `QueuedEntrySchema`, `ReturnedEntrySchema`), `updates.ts` (`SteerSchema`);
   `protocol.d/attachments-mid-turn.md` (the break: optional `text` with
   attachments, new must-not-strip field); `schema/protocol.json` regenerated by
   the orchestrator at merge only.
2. `packages/agent/src/session.ts`, `packages/agent/src/agent.ts`.
3. `packages/daemon/src/connection.ts`, `hosted-session.ts`, `queue-view.ts`
   (row shapes), `daemon-state-file.ts` (v8), `web-allowlist.ts` (verify only:
   enqueue already allowed; no new method).
4. `packages/client/src/remote-client.ts`, `remote-session.ts`, `mapping.ts`.
5. `packages/cli/src/local-runtime.ts`.
6. `packages/tui/src/attach-draft.ts`, `useAttachments.ts`, `useTurnDriver.ts`,
   `queued.ts`, `app-types.ts`, `local-session.ts`.
7. `apps/mobile/src/composer.ts`, `compose-controller.ts`, `compose-handle.ts`,
   `outbox.ts`/`outbox-session.ts`/`outbox-driver.ts` (steer item photos).
8. `apps/web/src/web-session.ts`, `screens/Session.tsx` (Queue enabled with chips).
9. Docs: this doc, `docs/feat/attachments-tui.md`, `docs/feat/attachments-prompt.md`,
   `docs/feat/mobile-compose.md`; `changelog.d/attachments-mid-turn.added.md`.

### Failure modes

| Case | Behaviour | Converges |
|---|---|---|
| New client ↔ older daemon / older phone / older web | `VersionMismatch` at `initialize` (bump) — never a stripped field | update the peer |
| Images off on the session (model text-only) | `AttachmentRefused{images_off}` on enqueue; TUI keeps text + chips with the existing off notice | user removes chips |
| Ref not uploaded / over 15 MiB / > 5 images | `AttachmentRefused{not_uploaded|invalid_ref}` before queuing; nothing recorded | Enter retries (put is idempotent) |
| Turn ends DURING the upload | at upload end: not running → sent as a normal prompt with the chips | — |
| Turn ends between check and enqueue | `NoTurnRunning` → the TUI restores text AND chips (not the text-only drop at `useTurnDriver.ts:1397-1408`) | Enter sends as a prompt |
| Retry of an accepted enqueue id after a drop | dedupe before the documents extraction and the running check — no second injection | — |
| Session closed during document extraction | re-lookup refuses (`UnknownSession`); client restores | — |
| Turn cancelled before drain | row → `returned` with its refs; the writer restores text + chips from its own memory; without bytes, text + a notice naming each lost image | reclaim |
| Send-now merging > 5 images | `AttachmentRefused{invalid_ref}` before the cancel; rows kept | user trims |
| `serve` restart with a queued image steer | sidecar v8 carries the item; the resumed turn re-enqueues it with refs; older build refuses that session loudly | — |
| Pod session | upload through the existing user-initiated push; the pod never requests a blob | — |
| Compaction running (TUI `/compact`) | local row keeps chips, sent with the prompt after compaction | — |
| Voice steer with photos | `voice` and attachments are independent fields; both apply | — |

### Tests

Red first on the current code (each on the property's assertion, never an
import error), then green; mutation checks listed.

- **T1 protocol** (`packages/protocol/test/`): `EnqueueParamsSchema` and
  `SendNowMessageSchema` KEEP `attachments` (the Repro's `false` → `true`);
  image-only `text: ""` with attachments passes, without fails; > 5 images
  fails. Mutation: drop the field → red.
- **T2 agent** (`packages/agent/test/`): a steer item with a ref enqueued during
  a fake model's first round → the SECOND round's request contains a user message
  with that ref (the fake provider records `messages`), and a `steer` event with
  `attachments`. Mutation: push only `content: text` at the drain site → red.
- **T3 daemon** (`packages/daemon/test/`, real `HostedSession` + `Connection`):
  enqueue with an uploaded ref mid-turn → history user message with the ref;
  `images_off` → `AttachmentRefused`, nothing queued; not-uploaded →
  `not_uploaded`; retried id → one injection; turn cancelled → `returned` row
  carries the refs; sidecar v8 round-trip on restart (written only with refs;
  a text-only queue stays at its old version).
- **T4 send-now**: two queued rows with images → the new turn's prompt message has
  both refs; 6 images → refusal, the running turn NOT cancelled.
- **T5 TUI** (`packages/tui/test/attach-app.test.tsx`, existing pattern;
  `attach-draft` unit test): `submitPlan` running + chips → `steer` plan (was
  `refuse`: red today); the app with a fake `SessionController` sends
  `enqueue(text, id, [attachment block])` after `attachImage`, and the queued row
  shows `[image: shot.png]`; `NoTurnRunning` → text + chip restored. Replaces
  the old «g running → no enqueue» case (attachments-tui.md T8g).
- **T6 phone** (`apps/mobile` unit tests): `composerAction` with photos + turn →
  `queue` (red today: `none/photos`); the steer outbox item carries the photos.
- **T7 web**: `queue()` with a ready chip → `enqueue` receives the ref.
- **T8 skew**: an `initialize` between a client at the new version and a daemon
  pinned at the old one → `VersionMismatch` (the floor test pattern of
  `packages/protocol/test/version.test.ts`); plus T1 is the «never stripped» half.
- **J1 journey** (gate): *a person on the TUI attaches a screenshot while the
  agent works → the daemon injects it at the next round → the model's next
  request carries the image, and a second client (phone fake, real
  `initialize` capabilities) sees the steer row with `[image: shot.png]`; after
  a `serve` reload the history message still has the ref.* Real `SessionHost` +
  `Connection` + `RemoteClient`, a recording fake model, no fixed sleeps
  (`until`/`untilAsync`). Cross-cutting rules crossed: forward-compat (steer is
  display: an older display client still sees text), persistence ownership
  (daemon writes `media_message`), permission routing unchanged (a steer asks
  nothing). Mutation: TUI `submitPlan` back to `refuse`, or the drain without
  `attachments` → J1 red.
- **J2 journey**: *a queued message with an image, then Send now → the new
  turn's prompt carries the image* (same harness).

Gate before done: `bun run check` (typecheck, lint clean baseline, parallel test
with the five opt-in skips only). Live use on the real target (TUI on the Mac +
the phone) recorded in Execution, else the task stays in `execution`.

## Execution

*— claude-sonnet-5-5, 2026-12-15*

**Load-bearing check** (re-run first): holds. The repro printed `refuse` + `enqueue keeps attachments -> false` on the base; the steer drain is one `drain()` with 6 push sites, all now `steerMessage(item)`.

**As built, in dependency order**
1. protocol: `MessageAttachmentBlocksSchema` (`content.ts`); `attachments?` on `EnqueueParams` and `SendNowMessage`, display `attachments?/media?` on `QueuedEntry`, `ReturnedEntry`, `Steer`; `text` no longer `min(1)`. `protocol.d/attachments-mid-turn.md`; `schema/protocol.json` regenerated. Test `protocol/test/attachments-mid-turn.test.ts` (mutation: field dropped → 4 red).
2. agent: `SteerItem`, `Session.enqueue(string | SteerItem)` with `checkAttachmentRefs` before the push, drain returns items, `steer` event carries refs. Test `agent/test/steering-attachments.test.ts` (mutation: drain pushes text only → 2 red).
3. daemon: `Connection.enqueue` / `sendNow` (documents resolved async, retry answered first via `knownEnqueue`/`knownTurn`), `HostedSession.enqueue` (`checkPromptImages` first), send-now merges refs into the one new prompt and refuses > 5 BEFORE the cancel, queue rows / returned rows carry refs, resume re-enqueues them, sidecar v8 (`DAEMON_STATE_VERSION_QUEUED_MEDIA`, only when a steer / returned row carries refs; `turn.steeringExtra`). Test `daemon/test/attachments-mid-turn.test.ts` (10 tests; mutations: no `checkPromptImages` in enqueue → 2 red; steer mapping without `attachments` → 1 red).
4. client: `RemoteClient.enqueue` / `RemoteSession.enqueue` take blocks, `mapping.ts` maps steer refs, `hand-back.ts` keeps the daemon's ref names. 5. cli: `local-runtime.ts` forwards.
6. TUI: `submitPlan` running + chips → `steer` plan; `useTurnDriver.run` queues it after the upload (`enqueue(text, id, blocks)`), the row shows `[image: name]`; a refused enqueue restores text AND chips. Tests in `attach-draft.test.ts`, `attach-app.test.tsx` (mutation: plan back to refuse → 3 red).
7. phone: `composerAction` → `queue` with photos (`why:"photos"` and `PHOTOS_NEXT_PROMPT` removed), the steer outbox item uploads its photos and the enqueue carries the blocks; the controller routes a queue-with-chips through `driver.steerNow`. Tests `composer-compose.test.ts`, `outbox-driver.test.ts` (mutation: old queue condition → 1 red).
8. web: `queue()` takes the ready chips and passes the blocks; `spy.enqueues` added to the test support; test T7 in `web-attachments.test.ts`.
9. docs: D7 / D9 / mobile-compose row marked superseded; changelog fragment `attachments-mid-turn.added.md`.

**Drift from the plan**
- The «empty text only with attachments» rule is NOT a `superRefine`: `ZodEffects` cannot be exported to JSON Schema (`schema:export` threw). The schema takes `text: ""`; `Connection.enqueue` / `sendNow` refuse it with `InvalidParams` (tested). Existing tests that pinned `text: ""` → invalid were updated.
- TUI `/compact` (and an open child): kept as a refusal with an honest notice, NOT a local row holding the chips (plan §Design). The chips are kept, nothing is dropped; the local-row variant is left as debt.
- `QueuedMessage` on the TUI send-now carries `attachments` (rows keep their blocks); the send-now merge itself is daemon-tested (J2), not driven from the TUI in an app test.
- Journey J1 is at the daemon level (real `Connection` + `SessionHost`, recording model: image steer → next-round request carries the ref → steer update + queue row show it → history keeps it). NOT done: a TUI client + second phone-fake client in one test, and the `serve` reload leg; sidecar v8 write/version is unit-tested only (`sidecarOf`), no parse round-trip of a v8 file with `steeringExtra`.

**Not verified by execution (environment):** `apps/web/test/*` and `apps/mobile/test/compose-controller.test.ts` / `session-view.test.ts` cannot load in this worktree (`Cannot find module '@tentacle/core'` from `apps/mobile/src`; same failure on an untouched web test, so it is pre-existing: `apps/mobile` has no `node_modules`). The web T7 test and the controller's queue-with-chips branch are therefore written but unrun here. No live use (TUI on the Mac, the phone) and no e2e simulator run was done.

### Fix round 1

*— claude-sonnet-5-5, 2026-12-15*

1. **HIGH, FIXED — a returned queued steer lost its chips.** `QueuedRow` now keeps its `images` / `documentChips` (`useTurnDriver.ts` steer branch → `addRow`); `chipsOf` (`queued.ts`) and a `chips` field on `handBackRows`, `afterUnqueue`, `takeAll`, `onCompactionSettled`, `afterCompactionUnsupported`, `onSuccessorError` feed `restoreChips` / `restoreDocuments` at every restore site (`App.tsx` hand-back and ↑, `useTurnDriver.ts` send-now fallback / compaction / cancelled send-now, `useSessionLink.ts` switch). A path that used to SEND the joined text (fallback after the old turn, compaction settle, old-daemon compaction send-now) now RESTORES text + chips when chips are held, because those sends carry no refs. Tests: `queued-chips.test.ts` (8) and an App test in `attach-app.test.tsx` (↑ restores the chip). Mutations: `chipsOf` images → `[]` → 6 red; `restoreChips` removed from the ↑ path in `App.tsx` → the App test red. Seven exact `toEqual`s in `queued.test.ts`, `send-now.test.ts`, `hand-back-rows.test.ts` became `toMatchObject` (a new field).
   Known wording gap: the send-now fallback's restore notice says «transcript was resynced» also in the chips case.
2. **MEDIUM, FIXED — v8 sidecar round-trip.** `attachments-mid-turn.test.ts`: `sidecarOf → JSON → parseStateFile` keeps `turn.steeringExtra` and a returned row's refs; a v1 stamp with `steeringExtra` is refused; `reconcileOnReload` of a cut turn returns the refs. Mutation: `reconcileOnReload` drops `attachments` → red. The real `serve` restart leg (a daemon process reload) is still not driven end to end.
3. **MEDIUM, PARTIAL — journey / live use.** Not done. The simulator gate (`--only 12-steer`, the existing steer flow) could not build: `swift-frontend` crashed compiling the ExpoModulesCore pod (`build-ios26.log` of run 1797300913328; a toolchain failure, not a flow failure), so there is NO GATE line. There is still no photo-picker flow, no TUI-plus-phone-fake journey and no live use. The task stays in `execution`.

Checks run: the 10 touched/covering test files → 170 pass / 0 fail; `biome check` on the changed files → clean. Full gate not run (the script's job).

### Fix round 2

*— claude-sonnet-5-5, 2026-12-15*

1. **HIGH, FIXED — a cancelled turn's returned image steer lost its chip.** Root cause: `onTurnEnd` empties the rows before `queued.returned` arrives, so `handBackRows` had no chips. Now a `ChipMemory` (id → images/documents, `queued.ts` `rememberChips`) lives in `App.tsx` (`chipMemoryRef`), is filled by every `setRows`, outlives the turn end, and `handBackRows(…, memory)` falls back to it for ids no longer in the rows (a restored id is still skipped; handed-back ids leave the memory). Tests: `queued-chips.test.ts` (+2; red before the fix: memory ignored, `chips` empty) and an App test in `attach-app.test.tsx` in the REAL order (turn end, then `onReturned`): text and chip back. Mutation: App passes an empty map instead of `chipMemoryRef.current` → the App test red (32 pass / 1 fail); reverted → 33 pass.
2. **MEDIUM (J1 daemon-only / no live use / no sim gate), PARTIAL — unchanged.** `scripts/e2e-gate.sh <sim> --only 12-steer` (run 1797302327911) again fails to BUILD: `swift-frontend` crashes (xcodebuild exit 65, `build-ios26.log`), a toolchain failure, no GATE line. Stopped after two attempts of the same category (§0). No live use; the task stays in `execution`.
3. Known small gap: the memory is not pruned for delivered steers (a few refs per session).

Checks: `attach-app`, `queued-chips`, `returned`, `hand-back-rows` → 52 pass / 0 fail; biome clean on the 4 changed files.

## Review

*— claude-opus-5-5, 2026-12-15* (fresh context; same model as the plan's author, different from the executor)

**Verdict: REQUEST-CHANGES.**

Findings:

1. **HIGH: the TUI drops a steer's images without telling the user whenever a queued row comes back** (plan D3 and the failure-mode row «Turn cancelled before drain»). The daemon returns the row with its refs (`queue-view.ts`, test `attachments-mid-turn.test.ts:262`). But every TUI restore path rebuilds only the text, and the row's `blocks`/`labels` are discarded:
   - `handBackRows` (`packages/tui/src/queued.ts:266-281`, called from `App.tsx:1664`)
   - `takeAll` (`queued.ts:285`), used by the send-now fallback (`useTurnDriver.ts:600`), compaction settle (`send-now.ts:161,178`) and `afterCompactionUnsupported` (`send-now.ts:224`)
   - the ↑ unqueue path (`App.tsx:2870`, `afterUnqueue`)

   Scenario: Enter with a screenshot chip while a turn runs → the steer is queued → Esc/cancel before the drain (or ↑ on the row) → the input gets the text back, the chip is gone, and there is no «lost image» notice. Re-sending sends no image. The send-now fallback (`runRef.current(text, {fallback:true})`) also sends the joined text without the rows' blocks.
2. **MEDIUM: no v8 sidecar round-trip or `serve` reload test.** `parseStateFile` with `turn.steeringExtra`, the resume re-enqueue (`hosted-session.ts:1818`) and `reconcileOnReload` (`persisted-session.ts:645`) are untested. Only `sidecarOf`'s version is. This is load-bearing persistence (§7), and the plan's T3/J1 reload leg was not done.
3. **MEDIUM: J1 is daemon-only.** There is no TUI client and no phone-fake client with real `initialize` (§8 journey). No live use and no simulator e2e were run, so the task stays in `execution`.

Gate (touched files): 360 pass / 0 fail across 11 files, including `apps/web/test/web-attachments.test.ts`, which does run here. `bun run lint` is clean and `bun run typecheck` is clean. I did not run the full `bun run check` or the e2e simulator gate.

Mutation: removing `attachments`/`media` from `steerMessage` (`agent.ts`) → 4 red (agent T2 ×2, daemon T3/J1 ×2). Reverted; `git status` is clean.

Attacks tried:
- Retry of an accepted document-steer id: answered by `knownEnqueue` before extraction. Holds.
- Send-now with more than 5 images: refused before the cancel. Holds (test :339).
- An older-build sidecar carrying `steeringExtra` or returned refs: refused loudly (`turnProblem` / `returnedRows`). Holds.
- Empty text without attachments: `InvalidParams` on enqueue and on send-now. Holds.
- `RemoteSession.mine` keeps the typed text, so a returned document row does not restore the extracted `<file>` text. Holds.
- Writer-side chip restore: fails (finding 1).

Protocol: there is a `protocol.d` note and `PROTOCOL_VERSION` is not edited. No new `session-log.ts` entry type. Pod trust is unchanged (upload through the existing user-initiated seam).

Executor: Execution honestly lists the gaps in findings 2 and 3. It does not mention the hand-back chip loss.

### Round 2

*— claude-opus-5-5, 2026-12-15* (reviewing `05960c418` + `ff90a9b50`)

**Verdict: REQUEST-CHANGES.**

1. **HIGH, still open: a cancelled turn's returned image steer still loses its chip, with no notice.** The fix restores chips from the TUI's local rows (`chipsOf(rows…)`, `queued.ts` `handBackRows`). But `setRows(onTurnEnd)` (`useTurnDriver.ts:810`, `onTurnEnd = () => []`, `queued.ts:162`) empties those rows at turn end. That is the normal order: the turn ends, then `queued.returned` → `onReturned`, which is exactly what `returned.test.tsx` drives. So by the time `watchReturned` (`App.tsx:1664`) runs, `rows` is `[]`, and `step.chips` is empty.
   - Repro: a temporary App test (removed again; the tree is byte-clean). It used `steerSession` + `onReturned`: paste `a.png`, type `what?` while the turn runs, release the turn, then give `[{id, text:"what?", cause:"cancelled"}]`. Frame: `○ Turn stopped on another device · queued message is back in the input` / `❯ what?`. No `a.png` chip and no lost-image notice.
   - This is the plan's own failure-mode row («Turn cancelled before drain»), and the Esc / other-device stop is its main path.
   - Fix direction: keep `id → chips` outside the rows that the turn end clears (the plan's «own memory of that row id», D3), or have `onTurnEnd` keep the chips of acked rows until a hand-back or delivery. When no bytes are left, name each lost image from `ReturnedRow.attachments` (`hand-back.ts`). Add an App test in the real order (turn end, then give).
2. **Fixed (verified):**
   - ↑ unqueue, the `takeAll` paths (send-now fallback, compaction settle, old-daemon compaction, cancelled send-now) and the session switch: mutating `chipsOf` images to `[]` → 7 red (6 `queued-chips` + the App ↑ test). Reverted.
   - v8 sidecar round-trip and `reconcileOnReload`: dropping `attachments` in `reconcileOnReload` → 1 red. Reverted.
   - Paths that used to send text now restore when chips are present: correct, no silent text-only send.
3. **MEDIUM, unchanged:** the journey test is daemon-only. No simulator gate line (toolchain crash), and no live use, so the task stays in `execution`.

Gate: 11 touched/covering files → 176 pass / 0 fail. `bun run lint` is clean; `bun run typecheck` is clean. No regression on the diff (`toEqual` → `toMatchObject` only adds a field). Minor: the fallback restore notice says «resynced» in the chips case too (the executor noted this).

### Round 3

*— claude-opus-5-5, 2026-12-15* (reviewing `44c7a2ab2` + `05227fc69`)

**Verdict: REQUEST-CHANGES** (one small MEDIUM; the HIGH is fixed).

1. **Round-2 HIGH: FIXED (verified).** `chipMemoryRef` (`App.tsx:385`) keeps each steer's chips by row id past `onTurnEnd`. `handBackRows` reads it when the rows are already empty (`queued.ts`). The new App test drives the real order (turn end, then `onReturned`) and asserts `❯ what?` + `a.png`. Mutation: dropping the `chipMemoryRef.current` argument at `App.tsx:1676` → that App test red; reverted, tree clean. A restored id is not given twice (unit test).
2. **MEDIUM (new in this diff): the chip memory never forgets a delivered steer, and it holds the image BYTES.** `rememberChips` adds on every `setRows` (`App.tsx:390`). The only removal is a hand-back (`App.tsx:1679`). The steer echo (`onSteer`), `onTurnEnd`, ↑ unqueue, send-now hand-off and a session switch leave the entry. `AttachedImage.bytes` can be up to 15 MiB × 5 per steer (`attach-files.ts:73`), so a daily-driver TUI that steers with screenshots grows without bound for the life of the process. Fix: delete the id when it is delivered (`steer` echo / `onSteer`), unqueued, or sent by a send-now, and clear the map on a session switch. Add a unit test that a delivered id leaves the memory.
3. **MEDIUM, unchanged:** the journey test is daemon-only; there is no e2e gate line and no live use, so the task stays in `execution`.
4. **Regressions: none.** The mobile `composer.test.ts` change matches the intended behaviour (photos + running turn → `queue`). Touched/covering files → 159 pass / 0 fail. `bun run lint` is clean; `bun run typecheck` is clean.
### Fix round 3

*— deepseek, 2026-12-15*

**Load-bearing check re-run** (`.tentacle/tmp/attachments-mid-turn/repro.ts`, recreated — the tmp dir was cleared): holds. `running + chip -> {"kind":"steer",…,"images":[{"ref":{"id":"aaaa…","name":"shot.png"}}]}` and `enqueue keeps attachments -> true`.

1. **Round-3 MEDIUM FIXED — the chip memory forgot nothing (a leak of the image BYTES).** Pure `forgetChips(memory, ids)` (`queued.ts:37`, no-op on an empty id list, a copy otherwise) drops an id at each site where its chips can no longer come back:
   - a delivered steer: the driver's `steer` echo (`useTurnDriver.ts:693-701`, `id ?? rowsRef.current[0]?.id` for an older daemon's id-less echo);
   - a send-now: the ids `takeForSendNow` took (`useTurnDriver.ts:1131-1135`);
   - ↑ unqueue: the removed id (`App.tsx:2893-2896`, after its chips are restored from the row);
   - a session switch: every entry (`useSessionLink.ts`, `swapSession` — the old session's chips are back in the input or unreachable).
   `chipMemoryRef` is passed into both hooks as a host field (the `rowsRef` precedent), so the memory stays the App's one ref.
   Tests: `queued-chips.test.ts` — "a delivered id leaves the memory; another row's chips stay" (and a returned row for that id gets none) and "nothing to forget answers the same map (and all ids drop the whole memory)". `attach-app.test.tsx` — the real order at the seam: enqueue a chip steer, the `steer` echo delivers it, the turn ends, THEN a returned row for that id arrives → `❯ what?` back, NO `a.png`.
   Mutations: driver forget call removed (`void chipMemoryRef`) → the App test RED (33 pass / 1 fail); `forgetChips` made a no-op → 2 RED. Both reverted.
2. **Client leg (part of round-3 finding 3, partially closed).** `updateToEvent` keeps a steer's `attachments`/`media`, so a second client (the phone/web path) sees the refs, and a text-only steer carries neither field. `client/test/mapping.test.ts` (+2). Mutation: the mapping spreads `[]` instead of the refs → RED. Reverted.
3. **Round-3 MEDIUM finding 3 (journey/live use) STILL PARTIAL — unchanged.** No TUI-plus-phone-fake journey and no live use. The simulator gate was NOT retried: two earlier runs already failed to BUILD (`swift-frontend` crash, xcodebuild exit 65, a toolchain failure with no GATE line), so a third attempt is the loop AGENTS §0 forbids. The task therefore stays in `execution`; the owner's live use (TUI on the Mac + the phone) is its remaining exit.

Checks: 8 touched/covering files → 147 pass / 0 fail (`tui`: attach-app, queued-chips, returned, hand-back-rows, send-now, queued; `client`: mapping; `daemon`: attachments-mid-turn) plus the two hook structure files → 21 pass. `biome check` on the changed files → clean. Full `bun run check` not run (the orchestrator's gate).

### Fix round 1

*— claude (exact build id not exposed by this harness), 2026-12-15*

1. **Round-3 MEDIUM (the chip memory) — CLOSED, and the turn end now closes it by rule.**
   At HEAD the delivery sites were already there and were re-verified by reading them:
   the steer echo (`useTurnDriver.ts:702`), ↑ unqueue (`App.tsx:2896`), the send-now
   hand-off (`useTurnDriver.ts:1161`), a session switch (`useSessionLink.ts:694`).
   What was still unbounded: a row that never comes back and never hit one of those —
   the turn end itself. Added:
   - `forgetUnacked(memory, rows, pending)` (`queued.ts:56`): at the turn end keep only
     an id whose row the daemon ACCEPTED (`queued.returned` can name it) or whose
     enqueue is still in flight; everything else can never come back. Called at both
     turn-end sites (`useTurnDriver.ts:819`, `:830`), with `enqueuePendingRef`
     (`:494`) filled around the enqueue.
   - a refused enqueue forgets its id (`useTurnDriver.ts:996`) — the row is gone and
     the chips are back in the composer from the closure, never from the memory.
   Tests: `queued-chips.test.ts` «the turn end keeps only a row the daemon accepted or
   is still deciding on»; `attach-app.test.tsx` «a refused enqueue leaves no chip
   behind» (the returned row for that id must not hand the same image back twice:
   `a.png` ×1) and «an enqueue still in flight at the turn end keeps its chip».
   Mutations (each reverted): the echo's `forgetChips` + `forgetUnacked` made a no-op
   → the DELIVERED-steer App test RED (35 pass / 1 fail: `a.png` comes back) — that is
   the requested red for «the memory is empty after a delivered steer»; `forgetUnacked`
   ignoring `pending` → 2 RED (the in-flight App test + its unit test); the refusal's
   `forgetChips` removed → still green, because the turn-end sweep also covers it (two
   guards, either alone keeps the memory bounded).
2. **Round-3 MEDIUM (journey) — CLOSED.** New
   `packages/client/test/attachments-mid-turn-journey.test.ts` (AGENTS §8 J1): a real
   `SessionHost` + `Connection` + `RemoteClient` (the TUI, its real `initialize`), a
   second real `RemoteClient` as the phone (its own channel and capabilities) whose
   frames go through the client's own `updateToEvent` into the phone transcript, and a
   skew client that declares NO `updates` (an older display client). It drives: a
   blocking tool call → the TUI uploads a PNG (`attachImage`) and steers it → the
   model's next round carries the ref; the TUI's own event stream and the phone's
   mapping both carry `attachments: [ref]`, and the phone's transcript shows the text;
   the skew client still receives the steer (display class) — never a silent skip.
   Mutation: the steer branch of `client/src/mapping.ts` dropping `attachments`/`media`
   → the journey RED at its TUI-leg assertion (0 pass / 1 fail).
3. **e2e / live use: not attempted, unchanged.** Two earlier simulator runs already
   failed to BUILD (`swift-frontend` crash) — a third is the loop AGENTS §0 forbids,
   and the owner's live use is still the task's exit. The task stays in `execution`.

Checks: 14 touched/covering files → 223 pass / 0 fail (the tui chip/queue/structure
files, `client`: mapping + the new journey, `daemon`: attachments-mid-turn);
`biome check` on the 6 changed files → clean. Full `bun run check` not run (the
orchestrator's gate).

### Round 4 (chain «Round 2» after the re-run)

*— claude-opus-5-5, 2026-12-15* (reviewing `5ea7ed41b..a1b9d88cf`)

**Verdict: APPROVE** (code). The task stays in `execution` until the owner's live use is recorded.

1. **Round-3 MEDIUM (chip memory leak): FIXED.**
   - `forgetChips` runs at the steer echo, ↑ unqueue, send-now and a refused enqueue. A session switch clears the map.
   - `forgetUnacked` at both turn-end sites keeps only acked or in-flight ids. Those are the only ones a `queued.returned` can still name.
   - Mutation: `forgetChips` made a no-op → 5 red (2 App tests, 3 unit tests). Reverted.
2. **Round-3 MEDIUM (journey): CLOSED at the client level.** `client/test/attachments-mid-turn-journey.test.ts` uses a real `SessionHost` + `Connection`, a TUI `RemoteClient` and a phone `RemoteClient`, each with its real `initialize`, plus a skew client that declares no `updates`. Mutation: removing `attachments` from the daemon's steer mapping (`daemon/src/mapping.ts`) → journey red (0/1). Reverted; `git status` is clean.
3. **LOW (no action needed):** the send-now forget (`useTurnDriver.ts:1161`) is undone at once. `setRows(taken.rows)` keeps the `sending` rows, and `rememberChips` re-adds them. Memory stays bounded anyway: `handOff` drops those rows, and the successor's turn-end `forgetUnacked` sweeps them.
4. **Regressions: none.** The structure-test change only adds `enqueuePendingRef` (driver-owned, not a port field). 11 touched/covering files → 166 pass / 0 fail. `bun run lint` is clean; `bun run typecheck` is clean.
5. **Open, for the owner and not the chain:** no live use (TUI on the Mac + the phone) and no simulator gate line. Two builds failed in `swift-frontend`, a toolchain crash and not a flow failure.

