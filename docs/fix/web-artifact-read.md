# fix/web-artifact-read — a browser reads the artifacts of its granted session

> **Status:** implementation (APPROVED — orchestrator, owner-delegated 2026-12-10)
> **Branch:** `fix/web-artifact-read`
> **Size:** S · **Blast:** load-bearing (web permission surface, AGENTS §7 "a web principal is not trusted") · **Suited:** strong model executes; mandatory fresh-context adversarial Review red-teaming the grant scope (session, lifetime)
> **Changelog:** `changelog.d/web-artifact-read.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-10*

`feat/web-inline-visuals` draws a presented image inline in the web page through
`createImageReader((meta) => session.readArtifact(meta))`
(`apps/web/src/screens/Session.tsx:57`, `apps/web/src/visual-web.ts:109`), i.e.
`artifact/read`. No web grant admits that method: `WEB_READ_METHODS`
(`packages/daemon/src/web-allowlist.ts:25-33`) and `WEB_CHAT_METHODS`
(`:39-46`) do not list it, and `assertWebAllowed` refuses anything not listed
(`:69-72`). So on the real daemon every image row on the web is the generic
`<details>` tool row — review r1 of `feat/web-inline-visuals`, finding 2
(`docs/feat/web-inline-visuals.md:114,164`). The journey test pins that today
(`apps/web/test/web-inline-visuals-journey.test.ts:10-14,155-158,186-188,199`).

**Owner decision (2026-12-10 ~22:05):** web principals get READ of the artifacts
of the ONE session their grant follows — nothing else: no write, no other
session, no filesystem, only for the grant's lifetime, revoked with it.

**Repro** (2026-12-10, base `c188fb59`, from `.tentacle/tmp/web-artifact-read/`):

```ts
// repro.ts
import { assertWebAllowed } from "../../worktrees/web-artifact-read/packages/daemon/src/web-allowlist.ts";
for (const scope of ["chat", "read"] as const) {
  try {
    assertWebAllowed({ kind: "web", grantId: "g1", sessionId: "S", scope }, "artifact/read", {
      sessionId: "S",
      sha256: "a".repeat(64),
      offset: 0,
    });
    console.log(scope, "allowed");
  } catch (e) {
    console.log(scope, "refused:", (e as { code?: number }).code, (e as Error).message);
  }
}
```

```
$ bun repro.ts
chat refused: -32001 a web connection may not call artifact/read
read refused: -32001 a web connection may not call artifact/read
```

Note for the executor: in this worktree `bun test apps/web/test/web-inline-visuals-journey.test.ts`
currently errors with `Cannot find package 'marked'` (from `apps/mobile/src/markdown.ts`):
the worktree's install lacks the mobile deps. Run a full `bun install` in the
worktree first; that is environment, not this bug.

## Implementation

*— claude-opus-5-5, 2026-12-10*

### Load-bearing assumption

**An `artifact/read` that passes the web gate can only ever return bytes of an
artifact presented in the granted session, and only while that connection is
alive.** Proof, three layers already in the code:

1. The gate pins the session id: every allowed non-watch-id method must carry
   `sessionId === principal.sessionId` (`web-allowlist.ts:73-81`), checked
   synchronously before dispatch (`connection.ts:530-532`).
2. The handler resolves the session through `lookup`, which serves only a
   session OPEN ON THIS CONNECTION and still the live one under that id
   (`connection.ts:831-834` → `:1375-1385`); a web connection can open only its
   granted session, never create/seed/reopen/adopt it (`web-allowlist.ts:82-92`).
3. The store is per session and refuses any sha256 its own `metas` do not list,
   BEFORE touching memory or disk (`artifact-store.ts:209-213`, and `load` re-checks,
   `:267-270`) — so another session's sha256 named under the granted session is
   `ArtifactUnavailable{reason:"unknown"}`, never its bytes.

Lifetime: a grant's end closes its connections — revoke at once
(`device-authority.ts:501-505`), expiry / idle / issuer-gone at the tick
(`:776`) — via the handle that runs `connection.close()` + `channel.close()`
(`device-accept.ts:319-324`); `Connection.close()` clears `attached`
(`connection.ts:419-422`), so every later `lookup` throws. Already pinned for the
close itself by `device-authority-web.test.ts:198-310`.

**The one gap** (found here, closed by this plan): `ArtifactStore.read` awaits
(`artifact-store.ts:214`, a `serve` disk load), and the peer sends the result
with no closed-check of its own (`transport/src/peer.ts:422-426` →
`sendFrame`, `:295-297`). Whether a chunk resolved AFTER the grant ended still
leaves the daemon then depends on the channel's own close semantics
(the in-memory pair drops it, `transport/src/channel.ts:130-131`; the real
transports are not proven here). "Revoked with it" must not rest on that.

### Preconditions

- The method and its wire shape already exist, both ends: `Method.ArtifactRead`
  (`protocol/src/methods.ts:365,607`), params `{sessionId, sha256, offset}`
  (`protocol/src/artifact.ts:138-142`), result one chunk ≤ `ATTACHMENT_CHUNK_B64_MAX`
  (`:151-157`; 349 528 chars, `attachment-upload.ts:40`) — under the web frame cap
  `WEB_MAX_MESSAGE_BYTES` = 1 MiB (`device-authority.ts:50`). The web client already
  calls it (`apps/web/src/web-session.ts:190-191,585`). **No protocol change, no
  `protocol.d/` note.**
- The phone's artifact reads are scoped by exactly layers 2–3 above (same handler,
  `connection.ts:831-834`); the web adds layer 1. "Mirror the phone" = reuse that
  handler unchanged, behind the gate.
- `artifact/read` changes nothing (a store read; `hold` only re-caches bytes the
  session already listed, `artifact-store.ts:274`), so it belongs to the READ scope
  ("follow the granted session, nothing that changes it", `web-allowlist.ts:24`).
- AGENTS §7 "don't serialize the peer": the change adds no lock and no await
  that blocks other handlers (one extra synchronous `lookup` after the existing await).

#### Orchestrator decisions

(Owner-delegated details; none weakens a §7 trust rule — each is at most the owner's
stated grant, several narrower.)

1. **Both scopes** (`read` and `chat`): add `Method.ArtifactRead` to
   `WEB_READ_METHODS` (chat inherits it, `web-allowlist.ts:40`). The owner said "web
   principals", and a read-only viewer seeing the same images is the point of the read
   scope. *Alternative rejected:* chat only — would leave the read grant's page broken
   for no trust gain (the read grant already sees every message and tool row).
2. **`artifact/read` only, NOT `artifact/list`.** The web never calls list (rg:
   no `ArtifactList` in `apps/web/src`); each image row carries its meta. Smallest surface.
3. **Re-check the connection after the await** (closes the gap above): in the
   `Method.ArtifactRead` case, `const hosted = this.lookup(sessionId); const out =
   await hosted.artifacts.read(sha256, offset); this.lookup(sessionId); return out;`
   — the second `lookup` throws `UnknownSession` if the connection closed (grant
   revoked/expired) or detached the session meanwhile, so no chunk is ever returned
   by a connection that no longer holds the session. Applied to every principal (the
   invariant `lookup` documents, `connection.ts:1370-1374`, is principal-agnostic; a
   phone that detached mid-read loses a chunk nobody is waiting for). No lock, no
   serialization.
4. **No new error code, no new reason.** Refusals stay the existing ones:
   `Unauthorized` (gate), `UnknownSession` (lookup), `ArtifactUnavailable{unknown|evicted|store_failed}`
   (store). The web page already maps any rejection to the generic row
   (`visual-web.ts:130,138`).

**Implementation: APPROVED** — orchestrator (owner-delegated), 2026-12-10.

### Design

- `web-allowlist.ts`: `Method.ArtifactRead` joins `WEB_READ_METHODS`; header comment
  and the set's doc comment say why (owner 2026-12-10: read the artifacts of the
  granted session only; `sessionId` pinned by the generic check below; bytes only
  from that session's own store). Nothing else moves: the session check at `:79`
  already covers it, and it is not a watch-id method.
- `connection.ts:831-834`: decision 3's post-await `lookup`, with a one-line
  comment ("a grant revoked or a detach while the chunk loaded: no bytes leave a
  connection that no longer holds the session").
- Shared source of truth: the protocol method + schema (unchanged); the gate is the
  daemon's (`connection.ts:530`), never the browser's.

### Files

1. `packages/daemon/src/web-allowlist.ts` — one set member + comments.
2. `packages/daemon/src/connection.ts` — the `ArtifactRead` case (≈3 lines).
3. `packages/daemon/test/web-allowlist.test.ts` — unit cases.
4. `packages/daemon/test/web-artifact-read.test.ts` — NEW, real `Connection` +
   `SessionHost` + a real `DeviceAuthority`/web-grant store for revoke/expiry.
5. `apps/web/test/web-inline-visuals-journey.test.ts` — flip to «inline image».
6. `changelog.d/web-artifact-read.fixed.md` — one bullet.

### Failure modes

| Case | Converges to |
| --- | --- |
| read of another session (`sessionId: S2`) | `Unauthorized` at the gate; S2's store never consulted |
| another session's sha256 named under S | `ArtifactUnavailable{unknown}` (per-session `metas`) |
| unknown sha256 / evicted / disk failure | `ArtifactUnavailable{unknown|evicted|store_failed}` → generic row |
| web connection that only `watch`es S (no `open`) | `UnknownSession` (lookup); the page opens S, so this is a forged call |
| misaligned / out-of-range offset | `InvalidParams` (`artifact-store.ts:221-226`) |
| grant revoked / expired / idle / issuer gone | connection closed (`device-authority.ts:503,776`); any later read fails on the closed peer; a re-dial is refused at `authorize` (`device-authority-web.test.ts:152`) |
| read IN FLIGHT when the grant ends | post-await `lookup` throws → error, never a data chunk (decision 3) |
| version skew: new page, older daemon | `Unauthorized` → the generic row (today's behaviour) |
| version skew: older page, new daemon | the existing reader just starts succeeding |
| 20 MiB artifact | many independent chunk requests, concurrent with prompts (no lock, `connection.ts:826-828`); each ≤ 1 MiB frame cap |
| read scope reading during a turn | allowed; it changes nothing (store read) |

Unverified here (one line): a ~350 KB chunk response over the relay mailbox path
(`apps/relay/src/server.ts:157,463`, 256 KiB queued-flush limit) — the phone uses the
same chunk size, but the web's mailbox path is checked only by the live use below.

### Tests

Red before green on every case below that the fix changes (§9); refusal cases that
already hold are pinned too (they hold today because the method is refused
outright — they must keep holding for the RIGHT reason, so assert the exact code).

`packages/daemon/test/web-allowlist.test.ts`:
- `artifact/read` with `sessionId: "S"` passes for `read` AND `chat` (RED today).
- `artifact/read` naming another session, or omitting `sessionId` → `Unauthorized`
  for both scopes.

`packages/daemon/test/web-artifact-read.test.ts` (harness: `raw()`/`web()` of
`web-blob.test.ts:91-110`, the present flow of `artifact-connection.test.ts:201-217`,
the authority `setup()`/`advance`/`tick` of `device-authority-web.test.ts`; register
a `DeviceClose` that calls the Connection's `close()` + channel close, exactly
`device-accept.ts:319-324`, under `web:<grantId>`). Session S and S2 each present a
distinct PNG (a trusted client drives them).
1. **Own session → bytes** (RED today): web (`read`, then `chat`) opens S, reads
   S's meta chunk-by-chunk; bytes' sha256 = meta.sha256.
2. **Another session** → `Unauthorized` (assert the code, not "rejects").
3. **S2's sha256 under S** → `ArtifactUnavailable`, `data.reason === "unknown"`.
4. **Unknown sha256** → `ArtifactUnavailable{unknown}`.
5. **After revoke** (`authority.revokeWebGrant`) → the next read rejects; no
   further `result` frame on the daemon side (spy on the daemon end's `send`, as
   `webDialer` does, `apps/web/test/support/daemon.ts:164-169`).
6. **After expiry** (`advance(ttl)` + `tick()`) → same as 5.
7. **In flight at revoke** (RED today — decision 3): hold `ArtifactStore.prototype.read`
   on a deferred (the override pattern of `artifact-connection.test.ts:252`), issue the
   read, `revokeWebGrant`, release the deferred; the daemon-side spy records NO
   frame carrying `result.data` for that id (an error frame or nothing).
   Poll with `until` (never a fixed sleep).

Mutations to show non-vacuity (record each in Execution):
- drop `Method.ArtifactRead` from the set → 1 red (and the journey flip red).
- drop the gate's `sessionId` check (`web-allowlist.ts:79-81`) → 2 red
  (it becomes `UnknownSession`).
- remove the post-await `lookup` → 7 red.

**Journey test** (`apps/web/test/web-inline-visuals-journey.test.ts`, the core
journey of `docs/feat/web-inline-visuals.md:52`: the model presents an image in a
turn on the real daemon → the browser on a `chat` / `read` grant renders it inline):
- both tests flip: `by.present` contains `<img` and `lane-prose`, not `<details`;
  `reader.state(id)?.status === "done"` (`visual-web.ts:97-99`); update the header
  comment (`:10-14`) and the inline comments (`:155-158,186-188`).
- replace the fixed `setTimeout(20)` (`:133`) with `until(() => reader.state(id)?.status !== "loading")` (§9).
- RED before the allowlist change (it asserts the generic row today).

Gate: `bun run check` (typecheck → lint → test), baseline = all pass + the 5 opt-in skips.

**Live use (before done):** on the owner's daemon via web.tentacle.so, a session where
the model presents an image → the image draws inline on a chat grant and on a read
grant; then revoke the grant from the phone → the page loses the link. Not reachable by
the agent ⇒ the orchestrator asks the owner.

## Execution

*— claude-opus-5-5, 2026-12-10*

**Load-bearing check / repro re-run** on the base (`881e18fc`, src untouched): the Context
repro prints `chat refused: -32001 …` / `read refused: -32001 …` — reproduces. `bun install`
in the worktree first (the `marked` note above): environment only.

**As built, in the plan's order** (no drift in design or files):
1. `apps/web/test/web-inline-visuals-journey.test.ts` — both tests flipped (`<img`,
   `lane-prose`, no `<details`, `reader.state(id).status === "done"`), header and inline
   comments updated, the fixed `setTimeout(20)` replaced by
   `until(() => reader.state(imageId)?.status !== "loading")`. RED on base:
   `Expected: "done" Received: "failed"` ×2 (0 pass, 2 fail).
2. `packages/daemon/test/web-allowlist.test.ts` — new case (both scopes: S passes; S2 /
   no `sessionId` → `Unauthorized`; `artifact/list` still `Unauthorized`). RED on base
   (`Expected: false Received: true`, 9 pass 1 fail).
3. `packages/daemon/test/web-artifact-read.test.ts` — NEW, cases 1–7 as planned (1 runs
   for `read` and `chat`). Harness: real `SessionHost` + `Connection`, a real
   `DeviceAuthority` + `WebGrantStore` (principal = the authority's own `web` verdict),
   handle `{connection.close(); channel.close()}` registered under `web:<grantId>`, a
   spied daemon end (frames sent; ids of inbound `artifact/read`). Turn end is polled
   with `untilAsync` on `artifact/list` (trusted client), no fixed sleep. RED on base:
   1 pass (case 2, holds today — asserted on the exact code), 7 fail (`-32001` where
   `-32020` expected; the in-flight case timed out since the read never reached the store).
4. `packages/daemon/src/web-allowlist.ts:26-42` — `Method.ArtifactRead` in
   `WEB_READ_METHODS`, header + set comments. After this alone: 19 pass, 1 fail — case 7,
   the result frame carrying `data` left the daemon after the revoke (the plan's gap,
   now proven on the in-memory pair).
5. `packages/daemon/src/connection.ts:831-838` — decision 3's post-await `lookup`.
   All green: the 6 files (the three above + `artifact-connection`, `web-blob`,
   `device-authority-web`) 53 pass 0 fail; other artifact-read tests
   (`client/artifacts`, `cli/artifacts-durable`, `daemon/artifact-manifest`,
   `client/read-window`, `mobile/session-screen-artifacts`) 56 pass 0 fail.
6. `changelog.d/web-artifact-read.fixed.md`. No protocol change, no `protocol.d/` note,
   `protocol.json` untouched.

**Mutations** (each applied, run, reverted; final diff re-checked):
- drop `Method.ArtifactRead` from the set → journey 2/2 red, web-artifact-read 1 pass 9 fail
  (cases 1 ×2, 3–7).
- drop the gate's `sessionId` check → case 2 red: `Expected: -32001 Received: -32003`
  (`UnknownSession`), as the plan predicted.
- remove the post-await `lookup` → case 7 red (`[true]` expected, `[false]`: a `result.data`
  frame for the in-flight id).

Lint: `biome check` on the 5 changed TS files — clean. Full gate left to the orchestrator's
script (owner budget rule).

**Unverified:** the ~350 KB chunk over the relay mailbox path and the live use (chat + read
grant draw the image, phone revoke cuts the page) — owner's daemon via web.tentacle.so; the
task stays `execution` until the orchestrator gets that from the owner.

## Review

*— claude-opus-5-5, 2026-12-10* (fresh context; SAME model as the planner — shared blind spots possible; executor was DeepSeek)

**Verdict: APPROVE** — no HIGH/MEDIUM finding. Not `done` until the owner's live use (Execution, Unverified).

**Gate:** `bun run lint` clean; `bun run typecheck` clean; `bun run test` run 1: 26983 pass / 24 skip / 1 fail
(the parallel runner did not name it), run 2: 26984 pass / 24 skip / 0 fail — a pre-existing flake, not
attributable to this diff (the new test file passed 3/3 separate runs; it adds no skip). Touched files
+ neighbours (6 files): 53 pass 0 fail. Mobile e2e gate not run: the diff touches no mobile code.

**Premises** (opened): gate pins `sessionId` before dispatch (`web-allowlist.ts:85-90`, `connection.ts:530-532`) TRUE;
`lookup` = attached on this connection + still the live hosted (`connection.ts:1379-1388`) TRUE; store
refuses an unlisted sha256 before memory/disk (`artifact-store.ts:209-213`) TRUE; read awaits a disk load
(`:214`) TRUE; Context repro (base refuses both scopes, -32001) agrees with the RED runs in Execution.

**Mutations** (each applied, run, reverted; `git status` clean after):
- remove the post-await `lookup` → in-flight case red (7 pass 1 fail).
- skip the gate's `sessionId` check for `artifact/read` → 3 red (allowlist ×2, "another session" case).
- drop `Method.ArtifactRead` from the set → journey + new file 1 pass 9 fail.

**Attacks tried:** (1) another session via the gate, and with the gate disabled — still refused by `lookup`
(UnknownSession): two independent layers. (2) S2's sha256 named under S → `unknown`, never bytes.
(3) revoke/expiry before and DURING a read — the in-flight chunk becomes an `UnknownSession` error frame
(the spy records frames even after close, so the assertion is not vacuous). (4) serialization (§7): one
synchronous `lookup` after the existing await, no lock. (5) relay 256 KiB (`apps/relay/src/server.ts:157`) is
only the flush cap of a dropped stream's peer, not a per-frame limit — the plan's "unverified" stays for the live use.
(6) privacy scan of the diff: no owner IP/user/host/key path.

**Executor behaviour:** followed the plan without drift, recorded RED on base and all three planned mutations honestly.
