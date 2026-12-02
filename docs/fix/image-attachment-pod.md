# fix/image-attachment-pod — An attached photo is also a file in a `--model-proxy` pod

> **Status:** implementation (APPROVED)
> **Branch:** `fix/image-attachment-pod`
> **Type:** fix · **Size:** M · **Blast:** load-bearing · **Suited:** strong model + mandatory fresh-context Review (red-team §7 "a pod is not trusted")
> **Changelog:** `changelog.d/image-attachment-pod.fixed.md` (and drop the "not covered yet" sentence from `changelog.d/image-attachment-file.fixed.md`)

## Context

*— claude-opus-5-5, 2026-12-02*

This is **slice B** of `docs/fix/image-attachment-file.md`. Slice A (merged
48b70a1d) saves an attached photo in the workspace as
`.tentacle/attachments/<file>` and adds `[image saved at …]` to the model's copy
of the message. It does this wherever the daemon holds the bytes: `serve`, the
worker, and a pod that runs its own model.

A `--model-proxy` pod gets no file. There the laptop runs the model and keeps the
bytes. The pod gets only the reference (`client/src/remote-client.ts:3078-3082`),
and its agent has no byte source (`daemon/src/session-host.ts:1986-1988` passes
`attachments` only for `store`). So slice A's save step never runs there
(`agent/src/agent.ts:1746`).

**Owner decision (2026-12-02 ~10:05, Q1 of the slice A doc): (a) yes, always.**
A photo the user attaches is also copied into a `--model-proxy` pod's workspace.
This **reverses the 2026-11-12 answer "Q2 (a) no bytes in a pod"**
(`docs/feat/attachments-upload.md:660`). The owner was told explicitly that
whoever controls the pod can read the photo until it is deleted or the pod is
removed. PDFs are not included.

What stays true (§7): bytes go laptop → pod only for an image the user attached
in this session. The pod never picks a laptop path. No request from the pod can
pull other blobs. The single broker is not touched. Model credentials never go
into the pod.

**Repro** (2026-12-02): today's tests pin the behaviour this changes. The laptop
sends no frame on attach (`client/test/attach-image.test.ts:219-228`), and no
`blob/open` reaches the pod in an end-to-end turn
(`client/test/pod-attachments-e2e.test.ts:221-224`). Both are green on this
branch's base:

```
$ bun test packages/client/test/pod-attachments-e2e.test.ts packages/client/test/attach-image.test.ts
 15 pass
 0 fail
```

## Implementation

*— claude-opus-5-5, 2026-12-02*

### Load-bearing assumption

**A `--model-proxy` pod already accepts and verifies a laptop upload into the
session's own store. Only the push from the laptop and a handle for the agent
are missing.**

- Every session has an `AttachmentStore`, whatever the image policy
  (`daemon/src/session-host.ts:1963-1964`; `HostedSession.uploads`,
  `daemon/src/hosted-session.ts:1013`).
- `blob/open` writes into it with no policy check
  (`daemon/src/connection.ts:306-307,696-697`; `daemon/src/blob-intake.ts:61-81`).
- The store keeps a blob only if its sha256 equals the id
  (`daemon/src/attachment-store.ts:316-320`), within the per-session budget.
- In `client` mode the prompt does no ref check, so a prompt never fails because
  the pod lacks the bytes (`daemon/src/hosted-session.ts:3897-3899`).

So no protocol change is needed: the laptop calls its existing
`RemoteClient.upload()` (`client/src/remote-client.ts:2915`).

### Preconditions

1. **Only the laptop decides what goes up.** `attachImage` builds the id from the
   laptop's own bytes (`remote-client.ts:3068-3073`). The laptop answers only four
   requests from a daemon (`ModelStream`, `ModelStreamChunked`,
   `ModelCountTokens`, `HooksTrust`); anything else gets `MethodNotFound`
   (`remote-client.ts:3950-3970`). There is no "read a blob" request from the pod.
2. **The resume give-back is limited to this session's own photos.** It reads
   `saver.readBlob(uid, id)` for this session's uid only
   (`cli/src/local-runtime.ts:1597-1598`). That folder holds only what this
   laptop attached in this session (`local-runtime.ts:916-921`). It goes through
   `attachImage` (`local-runtime.ts:886-890`), which hashes the bytes again, and a
   size mismatch is skipped (`cli/src/laptop-blobs.ts:52-55`). A ref the pod
   wrote into the history can only name a photo the user attached in this
   session; anything else is "missing".
3. **The model's images still come from the laptop.** In `client` mode the
   agent's provider is the `ProxyModelProvider`, and the laptop fills in the
   bytes from `LaptopImages`. The agent must NOT get `attachments` (that would
   change the provider's byte source), so the files need their own field.
4. **Slice A's save step is generic.** `saveImages(messages, env, source, …)`
   (`agent/src/saved-images.ts:91`) accepts any `AttachmentSource`. It checks
   size and sha256 and treats `null` as "no file" (slice A, T4).
5. **A pod that claims `upload` while the laptop serves the model stays refused**
   (`client/src/image-input.ts:191-203`). We do not change that: the pod still
   cannot ask for anything. The laptop pushes on its own decision.

### Design

1. **Client** (`RemoteClient.attachImage`, `laptop` branch,
   `remote-client.ts:3078-3082`): keep the bytes first (`this.images.add`, as
   today, so the model works whatever happens next). Then
   `await this.upload(sessionId, bytes, options)` inside `try/catch`. A failure
   (refused, budget full, link dropped) is swallowed: the ref is returned anyway
   and the pod simply has no file. Same function, so the resume give-back
   (precondition 2) copies the newest photos into a fresh pod too.
2. **Daemon** (`AgentContext`, `session-host.ts:135-160`): new optional
   `attachmentFiles?: AttachmentSource`, set to the session's `uploads` **only
   when `images.source === "client"`**, at both agent builds: create
   (`session-host.ts:1986`) and `updateSettings` (`session-host.ts:2152`).
   With `store`, `attachments` already covers it.
3. **Agent** (`AgentConfig`, `agent/src/agent.ts:720`): new optional
   `attachmentFiles`. The save step at `agent.ts:1746` uses
   `attachmentFiles ?? attachments`. It is used **only** there: never on the
   providers (`:1810`, `:2225`, `:2452`, `:2491`) or as `toolImages`.
4. **CLI**: the `--model-proxy` branch of `podSessionHost`
   (`cli/src/serve.ts:1630,1651`) passes `attachmentFiles` to `tunnelledAgent`
   (`serve.ts:1485`, new option), which passes it to `buildAgent`
   (`cli/src/wiring.ts:731,1640`, new option next to `attachments`).
5. **Same file name and line as slice A**: no new code there. The pod works out
   the path itself, inside its own workspace.
6. **Docs and comments that state "no bytes in a pod"** are updated to the new
   rule, citing the owner decision of 2026-12-02:
   - `AGENTS.md` §7 "a pod is not trusted" bullet: one sentence saying the only
     laptop → pod byte push is an image the user attached in this session, copied
     into the pod's workspace (owner 2026-12-02). The pod can read it. The pod
     can never request it or any other blob.
   - `client/src/image-input.ts:4-9,191-198`, `cli/src/serve.ts:1603-1606`,
     `daemon/src/session-host.ts:128-129`.
   - `docs/feat/attachments-upload.md:660` (a note that Q2 changed for photos on
     2026-12-02), `docs/feat/attachments-prompt.md:738`, `docs/feat/pdf-read.md:47`
     (PDFs: unchanged, text only), `docs/eval/realtime-media.md:49`.

#### Orchestrator decisions

Delegated by the owner; the recommended option was taken. None weakens §7 beyond
the owner's own Q1 answer.

1. **Push from the laptop, no pull method.** The laptop uploads in `attachImage`.
   The alternative, a pod request asking the laptop for an id, was rejected: it
   would be a pod-originated pull, the exact thing §7 forbids.
2. **A separate `attachmentFiles` field, not `attachments`.** That keeps the
   model's byte path on the laptop, unchanged.
3. **A failed copy is silent to the user and to the model.** No line, so the
   model is never told about a file that does not exist. The photo itself still
   reaches the model. This is the same rule as a failed save in slice A.
4. **The upload is awaited before the ref is returned.** The file then exists
   when the turn starts. Today's `upload` mode waits the same way.
5. **No config switch.** The owner said "always".

**Implementation APPROVED.**

### Files

In order:

1. `packages/daemon/src/session-host.ts` — `AgentContext.attachmentFiles`; set at
   both builds when `client`; comment at `:128`.
2. `packages/agent/src/agent.ts` — `AgentConfig.attachmentFiles`; the source used
   by the save step.
3. `packages/cli/src/wiring.ts` — `BuildAgentOptions.attachmentFiles` → `AgentConfig`.
4. `packages/cli/src/serve.ts` — `tunnelledAgent` option; the `--model-proxy`
   branch forwards it; comment at `:1603`.
5. `packages/client/src/remote-client.ts` — `attachImage` laptop branch uploads
   (best effort).
6. `packages/client/src/image-input.ts` — comments only.
7. Tests (below).
8. `AGENTS.md` §7, the docs in Design step 6.
9. `changelog.d/image-attachment-pod.fixed.md`; remove "Pods that use
   `--model-proxy` are not covered yet." from
   `changelog.d/image-attachment-file.fixed.md`.

No `protocol.d/` note: no wire or schema change.

### Failure modes

| Case | What happens |
|---|---|
| Upload refused (budget, hash, size) or link dropped | `attachImage` still returns the ref; model sees the photo; no file, no line |
| Pod restarted / new pod on resume | The give-back re-sends the newest 5 of this session's photos; older ones: no file |
| Pod history names an id the user never attached in this session | Give-back finds no blob under this uid → "missing"; nothing uploaded |
| Pod sends `model/stream` naming another id | Bytes go only to the laptop's provider (unchanged); nothing goes to the pod |
| Pod sends an unknown request (e.g. a blob read) | `MethodNotFound` (`remote-client.ts:3970`) |
| Pod lies `upload` while the laptop serves the model | Still `off` (`image-input.ts:191`); no upload |
| Laptop model has no vision (`off`) | `attachImage` throws as today; nothing uploaded |
| PDF attached | Unchanged: text only (`attachDocument`, laptop mode) |
| Same photo twice | Store dedupes (`complete: true`); one file (slice A) |
| `updateSettings` rebuild | Rebuilt agent gets the same `attachmentFiles` |
| Own-model pod / `serve` / worker | Unchanged (`store` → `attachments`) |

**§7 check:** the only new byte flow is laptop → pod, started by the user's own
attach. No new pod → laptop capability. Broker, model link and credentials are
not touched. Nothing new is persisted on the laptop.

### Tests

Red first, failing on the assertion. Mutation in brackets.

| # | File | Property |
|---|---|---|
| B1 | `client/test/attach-image.test.ts` (replaces `:219` "no frame at all") | Laptop mode: `blob/open` goes out with the ref's id, and the bytes are still held in `laptop.images` [no upload → red] |
| B2 | same | Upload rejected (fake daemon errors `blob/open`): `attachImage` resolves with the ref, bytes held [no catch → red] |
| B3 | `client/test/pod-attachments-e2e.test.ts` (replaces `:221-224`) | Real pod `SessionHost` (`client`) + real agent on a temp `HostExecution`: after one turn the file exists with the exact bytes and the model's request (on the laptop) has the `[image saved at …]` line. The provider still gets the laptop's base64 [no `attachmentFiles` in session-host → red] |
| B4 | same, **no pull** | The laptop attaches A only. The pod's daemon side then (i) sends `model/stream` naming photo B, which the laptop holds for another session; (ii) sends a `blob/read`-style request. Asserted: no frame toward the pod carries B's bytes or a `blob/open` for B; (ii) gets `MethodNotFound`. A `blob/open` only ever names A [an upload of every held image → red] |
| B5 | `cli/test/…` give-back (next to the existing restore tests for `imagesToRestore`) | A record whose user message names id X that is not in this uid's blob dir → no `attachImage`/upload for X; an id that IS there → uploaded once |
| B6 | `daemon/test/…` session-host | `client` policy → factory gets `attachmentFiles === hosted.uploads` and no `attachments`; `store` → `attachments` and no `attachmentFiles`; also after `updateSettings` [drop it in `updateSettings` → red] |
| B7 | `agent/test/saved-images.test.ts` | `attachmentFiles` alone writes the file and the line, and the provider request carries no bytes from it (spy provider: `attachments` absent) |

Use the existing fakes: the `link()` frame recorder in `attach-image.test.ts` and
the `towardPod` frame capture in `pod-attachments-e2e.test.ts`. Use `until` for
async waits, never a fixed sleep (§9).

## Execution

*— claude-opus-5-5 (executor), 2026-12-02*

### Repro / load-bearing check, re-run first

```
$ bun test packages/client/test/pod-attachments-e2e.test.ts packages/client/test/attach-image.test.ts
 15 pass  0 fail        # the two tests that pinned the old "no bytes in a pod"
```
Load-bearing assumption VERIFIED before editing (static, then empirically by B3):
`client`-policy `blob/open` has no policy gate (`daemon/src/blob-intake.ts:61-81`,
store resolved at `daemon/src/connection.ts:307`), the store verifies the sha256
(`attachment-store.ts:316-320`), and `prompt` skips the ref check when
`policy.source !== "store"` (`hosted-session.ts:3897`). No wire change:
`PROTOCOL_VERSION`/`protocol.json` untouched, no `protocol.d/` note.

### As built, in dependency order

1. `packages/daemon/src/session-host.ts:169` — `AgentContext.attachmentFiles`;
   set to the session's `uploads` **only** under `images.source === "client"` at
   the create build (`:2004`) and at `updateSettings` (`:2172`); the `client`
   doc of `ImagePolicy` (`:127-134`) now states the copy rule.
2. `packages/agent/src/agent.ts:722-728` — `AgentConfig.attachmentFiles`; the
   save step uses `this.config.attachmentFiles ?? this.config.attachments`
   (`:1756`). Nothing else reads it (no provider/`toolImages` site).
3. `packages/cli/src/wiring.ts:733-738,1647` — `BuildAgentOptions.attachmentFiles`
   → `AgentConfig`.
4. `packages/cli/src/serve.ts:1495-1502,1566` — `tunnelledAgent` option, forwarded
   to `buildAgent`; the `--model-proxy` branch (`:1637`) takes
   `attachmentFiles` from the factory context and forwards it (`:1668`). Comment
   at `:1610-1615` states the rule.
5. `packages/client/src/remote-client.ts:3084-3095` — `attachImage`'s `laptop`
   branch keeps the bytes first (`images.add`), then `await this.upload(...)` in
   a `try/catch` that swallows any failure. Same function, so the resume
   give-back copies too.
6. `packages/client/src/image-input.ts:4-10,190-196` — comments only (the
   `off` refusal of a pod-claimed `upload` is unchanged).

### Tests (B1–B7) and where they ended up

- **B1/B2** `client/test/attach-image.test.ts` (+7): laptop mode sends
  `blob/open` with the ref's id and the pod's store then holds it; a REFUSED
  upload (`uploadBytes: 1`) still resolves with the ref and keeps the bytes.
- **B3** `cli/test/image-hosts.test.ts` (+53) — **drift**: implemented at the
  CLI level with the REAL `podSessionHost(..., {modelProxy: true})` over a real
  `Connection(servesModel: true)` + real `RemoteClient`, not with a hand-built
  host on a temp `HostExecution` in `client/test`. Reason: it proves the same
  property (file with the exact bytes + the `[image saved at …]` line in the
  model's request + the laptop's bytes still the provider's) **and** covers the
  `serve.ts` → `wiring.ts` forwarding that the client-level shape would leave
  untested; `@tentacle/exec` is not a `client` devDependency, so the client
  shape would have needed a lockfile change.
- **B4** `client/test/pod-attachments-e2e.test.ts` (+129): only the attached id
  ever crosses; a pod-originated `model/stream` naming another held id sends
  nothing toward the pod (the laptop's provider reads it HERE), and a forged
  `blob/read` gets `MethodNotFound`.
- **B5** `cli/test/local-runtime.test.ts` (+25): a resumed photo that IS in this
  uid's blob dir is uploaded once and the pod holds it; an id the record names
  but this laptop never kept is not uploaded.
- **B6** `daemon/test/attachment-prompt.test.ts` (+42): `client` →
  `attachmentFiles === hosted.uploads` and `attachments` absent; `store` → the
  reverse; and both again after `session/update_settings`.
- **B7** `agent/test/saved-images.test.ts` (+23): `attachmentFiles` alone writes
  the file and the line, and the provider's request carries no source.

Three existing tests pinned the REVERSED behaviour and were updated, not
deleted: `attach-image.test.ts`'s old "no frame at all" (→ B1/B2),
`model-stream-attachments.test.ts`'s "attachImage sent no upload frame" (→ one
`blob/open`, bytes still held), `pod-attachments-e2e.test.ts` T9's "no
`blob/open` went to the pod" (→ exactly one, naming that ref), and
`local-runtime.test.ts`'s "--model-proxy … ZERO upload frames" (→ the give-back
uploads a copy).

### Mutation checks (each reverted; green again after)

| Mutation | Red (property) |
|---|---|
| drop the laptop upload in `attachImage` | B1, model-stream T8, e2e T9 — 3 fail |
| drop `attachmentFiles` at the create build | B3, B6 (`client`), B6 (settings) — 3 fail |
| drop it at `updateSettings` | B6 settings-sync — 1 fail |
| agent uses `attachments` only | B7, B3 — 2 fail |
| `serve.ts` stops forwarding | B3 — 1 fail |
| `wiring.ts` stops forwarding | B3 — 1 fail |
| upload not swallowed (`await` unguarded) | B2 — 1 fail |
| a second push per attach | B4 + T9 — 2 fail |

### Gate status

Narrow only, per the brief: the 7 touched suites + 5 adjacent image suites, all
green (150 + 76 pass, 0 fail); `biome check` on the 13 changed files: clean.
The full `bun run check` is the orchestrator's. Changelog:
`changelog.d/image-attachment-pod.fixed.md` (new) and the "not covered yet"
sentence removed from `changelog.d/image-attachment-file.fixed.md`. Docs:
`AGENTS.md` §7 "a pod is not trusted", `docs/feat/attachments-upload.md` Q2,
`docs/feat/attachments-prompt.md` finding 1, `docs/feat/pdf-read.md`,
`docs/eval/realtime-media.md`.

### Fix round 1

*— claude-sonnet-5-5, 2026-12-02*

**Finding 1 (HIGH, Esc during a pod attach still sends the prompt): FIXED.**
`attachImage`'s `laptop` branch (`client/src/remote-client.ts`) calls
`this.throwIfAborted(options.signal)` after the best-effort copy. Every other
upload failure stays silent. This adds the missing failure-mode row: **cancel →
`attachImage` rejects `AbortError`**, so the TUI sends nothing. The bytes stay
held in `images`.

Two tests in `client/test/attach-image.test.ts`: a signal already aborted, and an
abort on a copy that succeeds (the pod already holds the bytes). Red before the
fix: `14 pass 2 fail`, both `Expected: "AbortError" Received: "resolved"` (the
second test was then changed to re-attach held bytes, see M1).

| Mutation (reverted) | Result |
|---|---|
| M0: no check at all (the reviewed code) | both cancel tests red |
| M1: check only inside the `catch` | "copy that SUCCEEDS" red (15/1). The first shape of that test stayed green here, hence the change |
| M2: `catch` rethrows every error | B2 "REFUSED copy is silent" and "copy that SUCCEEDS" red (14/2) |

Narrow gate: `attach-image`, `pod-attachments-e2e`, `model-stream-attachments`,
`cli/local-runtime`, `cli/image-hosts`: 124 pass / 0 fail; `biome check` on the
2 changed code files: clean. Full gate: the orchestrator's script.

## Review

*— claude-opus-5-5, 2026-12-02* (fresh context; same model family as the
planner, a different model from the executor)

**Verdict: REQUEST-CHANGES**

1. **HIGH — Esc during a pod attach still SENDS the prompt.**
   `packages/client/src/remote-client.ts:3088-3092` swallows *every* upload
   error, an `AbortError` included. The TUI's Esc (`cancelUpload`,
   `packages/tui/src/App.tsx:2524-2529`) only aborts the controller and does
   not bump `attachGenRef`. So the loop in `packages/tui/src/useAttachments.ts:384-427`
   gets a ref back, passes the `gen` check and calls `runRef.current(text, …)`:
   the message goes to the model after the user cancelled it. Before this
   change the laptop branch had no await, so Esc could not land in it. In
   `upload` mode the abort still rejects. Repro
   (`.tentacle/tmp/image-attachment-pod/abort.ts`, signal already aborted,
   `client` policy): `RESOLVED despite abort: b29814cf pod holds: false`.
   Fix: rethrow when `options.signal?.aborted` (or on an abort error), and add a
   test for it. The plan's failure-mode table has no "cancel" row.

**Gate:** 7 touched files: 150 pass / 0 fail. `bun run lint`: clean.
`bun run typecheck`: clean. The full `bun run check` was not run (orchestrator).

**Mutation:** the agent ignores `attachmentFiles` (`agent.ts` save source =
`attachments`) → B7 (`saved-images`) and B3 (`cli/test/image-hosts.test.ts`) both
fail. Reverted; tree byte-identical (`git status` clean). Note that B3 lives in
`image-hosts.test.ts`, not in `pod-attachments-e2e` as the Tests table says.
The e2e (T9) stays green under this mutation, as expected.

**Attacks tried:**
- (a) Pod-initiated pull: none added. The laptop's inbound handlers are
  unchanged, and the only `upload` call site is `attachImage`. Holds.
- (b) Give-back of an id named in pod-written history: it reads only
  `saver.readBlob(uid, …)`, then re-hashes through `attachImage`. Holds.
- (c) `attachmentFiles` leaking onto a provider or `toolImages`: it is used
  only at the save step (`agent.ts` diff). Holds.
- (d) Other runtimes reaching `laptop` mode: only `servesModel` pods do
  (`serve.ts:1707`, `pod-resident.ts:844`). Holds.
- (e) Cancel/abort: found finding 1.
- (f) A stalled or hostile pod ack now blocks `attachImage`, and the resume
  give-back awaits up to five uploads before the first send. This is within
  the pod's existing power to stall its own turn, and it is orchestrator
  decision 4. Not raised as a finding.

**Executor:** the diff is tight and matches the plan, and the §7 wording is
accurate. It missed the abort path that the new `await` opened.

### Round 2

*— claude-opus-5-5, 2026-12-02*

**Verdict: APPROVE**

- **Finding 1 (Esc still sends the prompt): fixed.** After the swallowed copy,
  `remote-client.ts:3096` now calls `this.throwIfAborted(options.signal)`. That
  covers an abort that breaks the copy and an abort that lands after a copy
  that succeeded. The give-back (`local-runtime.ts:891`) passes no signal, so
  it is unaffected.
- **Mutation:** with that line removed, both new tests in
  `attach-image.test.ts` fail ("aborted during the copy" and "abort lands on a
  copy that succeeds"). Restored; `git status` is clean.
- **Regressions:** an abort now takes the TUI's existing catch path, the same
  one `upload` mode already uses (the chips are kept and the input is put
  back). The bytes stay in `laptop.images`, which costs memory only, and a
  retry reuses them.
- **Gate:** the client/cli image suites (5 files): 124 pass, 0 fail. `bun run
  lint`: clean. `bun run typecheck`: clean. The full `bun run check` is the
  orchestrator's.
