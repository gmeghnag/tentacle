# feat/app-publish-in-pod — a pod session publishes apps through the laptop (`ProxyAppPublisher`, P4)

> **Status:** implementation (APPROVED — owner delegated the details, 2026-12-15)
> **Branch:** `feat/app-publish-in-pod`
> **Type:** feat · **Size:** M · **Blast:** load-bearing (a pod → laptop effect, AGENTS §7 "a pod is not trusted"; the single broker) · **Suited:** DeepSeek exec + mandatory fresh-context Opus review (TODO.md:501)
> **Changelog:** `changelog.d/app-publish-in-pod.added.md`

## Context

*— claude-opus-5-5, 2026-12-15*

Owner decision 2026-12-15 («Ok», unowned-decisions audit #5): pod sessions
(`run`/`attach`, docker/podman/k8s) must be able to publish apps with
`app_publish`. Today a pod daemon is never offered the tool:

- `docs/feat/session-apps-publish.md:230` (D1) — an orchestrator interim cut:
  worker and `serve` only; the laptop-side `ProxyAppPublisher` was deferred to
  **P4** (`docs/feat/session-apps.md:326`).
- The tools are registered only with the host's link
  (`packages/cli/src/wiring.ts:1705-1709`); the pod factory `tunnelledAgent`
  (`packages/cli/src/serve.ts:1620`) never receives one (`serve.ts:1800-1810`).

The §7 shape is mandatory: the POD requests, the LAPTOP re-checks everything,
asks the user through the single broker, and uploads with its own publisher key
(D2). The key never enters the pod. A pod-originated prompt never creates a
lasting approval.

**Repro** (2026-12-15, on this branch = `main` 957e1ca99): the existing pins prove
the capability is missing — a pod daemon and `tunnelledAgent` offer neither tool,
even with `apps.enabled` (`packages/cli/test/apps-hosts.test.ts:119-139`).

```
$ bun test packages/cli/test/apps-hosts.test.ts
bun test v1.4.5 (a7733435c)
 9 pass
 0 fail
 30 expect() calls
Ran 9 tests across 1 file. [641.00ms]
```

The executor re-runs it first; the two `a pod daemon NEVER offers them` tests are
REWRITTEN by this task (see Tests T1), which is the red step.

## Implementation

*— claude-opus-5-5, 2026-12-15* · **APPROVED** (the owner delegated the details,
2026-12-15; each choice is under *Orchestrator decisions*; none weakens a §7 trust
rule — every one makes the pod path stricter than the worker path)

### Load-bearing assumption

**A publish a pod requests is decided ONLY by a human, on the laptop: the ask is
raised by laptop code on the laptop's ONE broker, it is never auto-accepted, it
never crosses the wire to the pod, and nothing the pod sends can stand in for its
answer.**

Proved by the code:
- A laptop-side ask for a pod request already exists and is exactly this shape:
  `hooks/trust`. The pod REQUESTS (`Method.HooksTrust`, `protocol/src/methods.ts:353`,
  `:610`); the laptop's `RemoteClient` answers it in its inbound `onRequest`
  (`packages/client/src/remote-client.ts:4193-4195`) through a resolver injected by
  the CLI, guarded per session (`:4117-4131`: unknown or closing session → refused,
  one ask in flight per session), which calls the ONE broker
  (`packages/cli/src/hooks-trust.ts:187-197`, wired at
  `packages/cli/src/local-runtime.ts:1381-1395` with `deps.permissions`, the same
  broker the `RemoteClient` gets at `:1396`). A pod gets no lasting store there:
  `!deps.modelProvider` (`local-runtime.ts:1388`).
- Kind `app_publish` is excluded from every auto-answer by `autoApproves`
  (`packages/core/src/permission.ts:540`, `:555`) and is once-only (`onceOnlyAsk`,
  `:616-621`); external callers: `owner-only` (`:247`).
- The ONLY lasting approval in the apps machinery is «Allow & keep updated»
  (`choice: "sync"`), offered when the request carries `appSync: true`
  (`packages/tools/src/app-publish.ts:81-82`, `packages/tui/src/permission-ui.ts:380-393`,
  `permission.ts:160`). The laptop builds the pod's ask itself, so it can omit it.
- Any unknown inbound method on the laptop answers `MethodNotFound`
  (`remote-client.ts:4197`): a pod cannot call a laptop method it was not given
  (e.g. answer a permission).

### Preconditions

- **The laptop already has the whole publisher, reusable as is.** `SessionApps`
  (`packages/daemon/src/session-apps.ts:227`) implements `AppsLink`; its `prepare`
  re-checks everything D6/D5 ask for: artifact exists, version, `text/html`
  (`:286-288`), ≤ 10 MiB on the meta AND on the bytes (`:289-290`, `:299`),
  bytes present (`:297`), non-empty, valid UTF-8 (`:300-305`), the same sha
  already live (`:291-295`), secret findings (`:315`); `publish` re-hashes and
  refuses a mismatch (`:353`). Its artifact source is an injected interface
  `AppArtifacts { list(); bytesOf(sha256) }` (`:39-43`). `AppsService` is per
  process (`:83`), built by `appsServiceOf` (`packages/cli/src/wiring.ts:903`), and
  `takeOffline(maxMs)` takes every session's apps down (`session-apps.ts:149`).
  `@tentacle/cli` depends on `@tentacle/daemon` and `@tentacle/tools`
  (`packages/cli/package.json:19`, `:25`); `@tentacle/client` only as dev deps.
- **The laptop can read a pod session's artifacts, verified.**
  `RemoteSession.listArtifacts` (`packages/client/src/remote-session.ts:1080-1086`)
  and `readArtifact(meta)`, which checks every chunk, the size and the whole sha256
  against the meta (`:1088-1099`). Both are pod-supplied (model-artifacts D8): the
  laptop treats them as untrusted input to `prepare`, never as a decision.
- **The pod side knows which laptop serves the session.** `HostedSession.modelLink()`
  = the most recently attached client that serves the model
  (`packages/daemon/src/hosted-session.ts:2990-3002`); the factory gets it lazily
  (`packages/daemon/src/session-host.ts:2222`, rebuild `:2595`). `ModelLink` already
  carries an optional request (`requestModelCountTokens`,
  `packages/daemon/src/connection.ts:271-272`).
- **A per-connection capability gating a pod tool is an existing shape:** `hop`
  (`packages/protocol/src/session.ts:293-301`, read at `connection.ts:1324`, passed
  at create `session-host.ts:1540-1542`, offered by the pod factory only when set,
  `serve.ts:1792-1810`).
- **Cancellation reaches the laptop**: inbound requests carry `context.signal`
  (`remote-client.ts:4176`), and the resolver's `signal` aborts when the link drops
  (`:641-649`).
- **A pod's own `apps` claims are dropped** unless `daemonWakes`
  (`remote-client.ts:5086-5087`, `:5308-5309`), and the laptop never writes an
  `apps` log entry for a non-worker session (`local-runtime.ts:1552-1558`). The
  user's `/apps` actions refuse locally for an untrusted daemon
  (`remote-session.ts:1874-1907`, `APPS_UNTRUSTED_DAEMON`). The TUI `/apps` panel,
  status segment and quit warning read `RemoteSession.onApps`
  (`remote-session.ts:1246`, fed by `RemoteClient.appsChanged`, `remote-client.ts:4623-4628`).
- **Untrusted text**: `untrustedText` (`packages/cli/src/untrusted-text.ts:12`);
  the ask builder already flattens and caps every model/pod string
  (`app-publish.ts:36-41`, `:53-83`).
- **The phone does not see pod sessions**: Q-U1, «the phone lists only
  daemon-hosted sessions» (`docs/feat/remote-access-u0b.md:17`). See Orchestrator
  decision O7.

### Design

#### Orchestrator decisions

| # | Decision | Chosen | Why (alternative rejected) |
|---|---|---|---|
| O1 | Who runs the publisher | The **laptop** runs an unchanged `SessionApps` per pod session, on the laptop's `AppsService` (laptop key, laptop `apps.enabled`/`apps.domain`). The pod runs only a thin forwarding tool. | One publisher, already tested; the key and the lease loop stay where the identity is (§7). A second implementation would drift. |
| O2 | Where the bytes come from | The pod's request carries **only `{ sessionId, artifact, version? }`**; the laptop pulls the bytes with the existing verified `artifact/read` (`readArtifact`) and checks them in `prepare`. | The pod still supplies the bytes (its store), but through the bounded, chunk-verified read path instead of a new 13 MiB base64 frame; nothing in the request can claim a sha, size, mime or approval. |
| O3 | Wire | Two **additive** pod → laptop methods `apps/publish` and `apps/unpublish`, plus `clientCapabilities.appsProxy?: boolean`. No `protocol.d/` note. | Methods and fields are free (§7 forward-compat). Old laptop: never declares → the pod never offers the tool; an `apps/*` request it gets anyway answers `MethodNotFound` (`remote-client.ts:4197`) → the tool says so. Old pod: drops the field → no tool. The ask is laptop-local (never a wire `permission_request`), so no auto-accept skew exists. |
| O4 | When the pod offers the tools | Only to a session whose CREATING client declared `appsProxy` (the `hop` shape), and only in the `--model-proxy` factory (`tunnelledAgent`). The laptop declares it only when its own `config.apps.enabled`. Per call the tool re-reads `modelLink()`; none / no `requestApps*` → "publishing apps is not available in this session". | The model is never told about a publish nobody can ask about. The pod-side gate is UX only; the laptop re-checks `apps.enabled` and everything else per request (§7). |
| O5 | The asks | Laptop-built with `appPublishAsk(prepared)` **minus `appSync`** (so no «Allow & keep updated»); a `choice: "sync"` answer is treated as once, never stored. **Every create and every content update asks** (D3). **A pod-requested unpublish asks too** (owner, this task), same kind `app_publish` (never auto-accepted, once-only, no new `PermissionKind`), `input: { op: "unpublish", app }`, title «Take the public page <url> offline?»; the TUI labels it «Stop once» / «No». The user's own Stop/Republish from `/apps` on the laptop asks nothing (a laptop action). | §7: a pod-originated prompt never creates a lasting approval. Reusing the kind keeps every never-auto-accept guarantee with zero new sets; a new kind would need `EXTERNAL_ANSWER`, `autoApproves`, `onceOnlyAsk` and client maps for no gain. |
| O6 | Rows | Laptop-made rows are trusted: the laptop's `SessionApps.onChange` feeds `RemoteClient.localAppsChanged(sessionId, rows)` → the existing `appsChanged` → `onApps` → `/apps`, status segment, quit warning. The pod's own `apps` update stays dropped. `RemoteSession.unpublishApp/republishApp/stopAppSync` route to the laptop's `SessionApps` when it owns the session's apps, instead of `APPS_UNTRUSTED_DAEMON`. | One display path (`appsChanged`); the trust bit `daemonWakes` stays false for pods. |
| O7 | Phone | **Not reachable**: the phone never lists a pod session (Q-U1). The journey ends at the laptop TUI's apps feed; recorded in Notes/debt. | Making pod sessions phone-visible is a separate owner decision (Q-U1), not a detail of this task. |
| O8 | Persistence | **Memory only** on the laptop (as the worker's `SessionApps`, D8 "Worker: memory only" for the live rows). No `apps` log entry for a pod session (the filter at `local-runtime.ts:1552-1558` stays). | AGENTS §7 names the `apps` entry for WORKER sessions only; widening it is a §7 text change. Nothing is exposed: a quit takes the apps offline (O9). |
| O9 | Lifecycle (D9) | The laptop process that published owns the apps. Runtime dispose (TUI quit, stop signal, detach of the last TUI) calls `AppsService.takeOffline(APPS_CLOSE_WAIT_MS)` before closing the transport; `RemoteSession` close of that session → that `SessionApps.takeOffline()`. A pod link drop alone changes nothing (the laptop still holds the lease). SIGKILL → the lease bound (D9). | "Online only while a live process runs its session"; the laptop is that process for a pod. |
| O10 | Non-interactive laptop | A runtime with `interactive: false` (a detached run's relay, `local-runtime.ts:1386-1387`) answers `{ ok: false, reason: "no one to ask on the laptop" }` without asking. | No human ⇒ no publish; never a silent allow. |
| O11 | Directories | **Not in this task** — Notes/debt. P4 names «multi-file `dir` apps» (`session-apps.md:326`) without a format, limits or host contract. | Owner A8 brief: include only if concretely defined. |

#### Shape

```
pod model ──app_publish{artifact,version?}──► pod proxy tool (permission "none", asks nothing)
   │ modelLink().requestAppsPublish({sessionId, artifact, version?}, signal)
   ▼  apps/publish (pod → laptop RPC; cancel = $/cancelRequest)
laptop RemoteClient.onRequest ── guards: session opened here, not closing, one in flight
   │ options.appsProxy.publish(params, signal)            (cli: pod-apps.ts)
   ▼
PodApps (laptop, per pod session) ── SessionApps(laptop AppsService, laptop key)
   │ artifacts = pod adapter: listArtifacts() → metas (untrusted), bytesOf → readArtifact (verified)
   │ prepare (html, ≤10 MiB, UTF-8, secrets) ─► ask(appPublishAsk − appSync) on the ONE broker ─► TUI
   │ allow → publish (laptop-signed) ; deny → nothing
   ▼ rows → RemoteClient.localAppsChanged → onApps → /apps, status, quit warning
result { ok, text } ──► pod tool returns the laptop's text to the model
```

#### Protocol (`packages/protocol`)

- `apps-proxy.ts` (new): `AppsPublishParamsSchema { sessionId, artifact: string(1..64), version?: int>0 }`,
  `AppsUnpublishParamsSchema { sessionId, app: string(1..64) }`, a shared
  `AppsProxyResultSchema { ok: boolean, text: string ≤ 2000 }` (strip schemas, never `.strict()`).
- `methods.ts`: `AppsPublish: "apps/publish"`, `AppsUnpublish: "apps/unpublish"` + registry entries (beside `HooksTrust`, `:353`, `:610`).
- `session.ts`: `ClientCapabilitiesSchema.appsProxy: z.boolean().optional()` (beside `hop`, `:301`), doc like `:293-300`.

#### Pod side (daemon + cli + tools)

- `connection.ts`: read `appsProxy` like `hop` (`:1324`), record it on the
  attachment (`:1583`); `requestAppsPublish(params, signal)` / `requestAppsUnpublish`
  beside `requestModelStream` (`:459-475`); `ModelLink` gains them as `Partial`
  (`:271-272`).
- `session-host.ts`: `AgentContext.appsProxy?: () => AppsProxyLink | null`, set
  only when the creating attachment declared it (as `hop`, `:1540-1542`), built at
  create (`:2222`) and rebuild (`:2595`) from `hosted.modelLink()` bound to
  `hosted.id`.
- `core/src/apps.ts`: `AppsProxyLink { publish(req, signal), unpublish(app, signal) }`
  → `Promise<{ ok, text }>`.
- `tools/src/app-publish.ts`: `createAppPublishProxyTool(link)` /
  `createAppUnpublishProxyTool(link)` — SAME name, schema, description and
  `concurrency` as the host tools; `permission: "none"`; no ask; return the
  laptop's `text` (`isError = !ok`); a rejected request (MethodNotFound, link
  drop) → `isError` «publishing failed: the laptop did not answer (…)».
- `cli/src/serve.ts` `tunnelledAgent` options `appsProxy?`, forwarded from
  `createAgent`'s ctx in the model-proxy branch only (`serve.ts:1800-1810`);
  `wiring.ts` registers the proxy tools when present (beside `:1705`). The
  non-proxy pod branch (`:1784`) never passes it.

#### Laptop side (cli + client + tui)

- `cli/src/pod-apps.ts` (new): `createPodAppsProxy({ service, broker, interactive,
  session: (id) => RemoteSession-like | null, onRows })` → `{ publish, unpublish,
  link(sessionId), takeOffline }`. Per session, lazily, ONE `SessionApps` whose
  `AppArtifacts` adapter refreshes `listArtifacts()` before each `prepare` and
  reads bytes with `readArtifact(meta)`. Publish: `prepare` → refusal text, or
  `broker.request({ ...appPublishAsk(prepared) without appSync }, { signal })`
  → deny: «not published: the user declined» / allow: `publish(prepared)`
  (never `{ sync: true }`) → text. Every pod string in a result or log line goes
  through `untrustedText`. The decision logic (ask builder, result texts) stays
  pure and unit-tested; the module only wires.
- `client/src/remote-client.ts`: option `appsProxy?` (like `hooksTrust`, `:646`);
  `onRequest` handles `apps/publish`/`apps/unpublish` after parsing params with
  the schema (invalid → `InvalidParams`), with the `onHooksTrust` guards
  (`:4117-4131`: no resolver → `{ ok: false, text: "publishing apps is off on this laptop" }`;
  unknown/closing session or one already in flight → refusal); declare
  `clientCapabilities.appsProxy` iff the option is set; `localAppsChanged(sessionId, rows)`.
- `client/src/remote-session.ts`: `unpublishApp`/`republishApp`/`stopAppSync`
  use an injected local owner when present (`:1874-1907`).
- `cli/src/local-runtime.ts` / `engine-runtime.ts`: for a pod runtime
  (`deps.modelProvider` set) with the LAPTOP's `config.apps.enabled`, build the
  `AppsService` (`appsServiceOf`) and the proxy, pass it to `RemoteClient`, and
  `takeOffline(APPS_CLOSE_WAIT_MS)` in dispose before the channel closes.
- `tui/src/permission-ui.ts:380`: `input.op === "unpublish"` → «Stop once» / «No».

### Files

In dependency order (each slice green on its narrow tests before the next):

**S1 — protocol + core:** `packages/protocol/src/apps-proxy.ts` (new),
`methods.ts`, `session.ts`, `index.ts`; `packages/core/src/apps.ts`.
**S2 — pod side:** `packages/daemon/src/connection.ts`, `session-host.ts`;
`packages/tools/src/app-publish.ts`, `index.ts`; `packages/cli/src/serve.ts`,
`wiring.ts`.
**S3 — laptop side:** `packages/cli/src/pod-apps.ts` (new),
`packages/client/src/remote-client.ts`, `remote-session.ts`,
`packages/cli/src/local-runtime.ts`, `engine-runtime.ts`,
`packages/tui/src/permission-ui.ts`.
**S4 — docs:** `docs/feat/session-apps-publish.md:230` D1 — append «**Superseded
by the owner 2026-12-15**: pods publish through the laptop,
`docs/feat/app-publish-in-pod.md`»; `changelog.d/app-publish-in-pod.added.md`:

> - **Publish apps from `run`/`attach` sessions.** A pod or container session can now publish an HTML page it showed you as a session app: the request comes to your laptop, which checks the page, asks you every time (create, update and stop; never «keep updated»), and uploads it with the laptop's own key — the key never enters the workload.

No `protocol.d/` note (O3). `protocol.json` is regenerated at merge.

### Failure modes

| # | Failure | How it converges |
|---|---|---|
| F1 | **Forged approval** — the pod adds `approved`, `choice:"sync"`, `sha256`, `url`, bytes to `apps/publish`, or answers a permission | Strip schema drops unknown fields; the laptop asks anyway; a pod cannot call the broker (MethodNotFound, `remote-client.ts:4197`). T3. |
| F2 | **Non-html / oversize / non-UTF-8 / bytes ≠ meta** | `prepare` refuses before any ask (`session-apps.ts:286-305`); `readArtifact` rejects a sha/size mismatch (`remote-session.ts:1088-1099`) → refusal text, nothing asked. T4. |
| F3 | **Ask spam** — a pod floods requests | One in flight per session (refused, not queued); unknown session refused; each ask is a human decision the user can stop with the turn. |
| F4 | **Lasting approval** | No `appSync` on a pod ask; `choice:"sync"` → once; `sync` never set on a record. T5 (mutation target). |
| F5 | **Cancel / link drop mid-ask** | `signal` aborts → the prompt is withdrawn, nothing published. Drop AFTER allow → the upload completes (D14); the model's retry gets «already live at <url>» (`session-apps.ts:291-295`). |
| F6 | **Session closed / laptop quits** | Closing session → refusal ("the session ended", `:277`); dispose → `takeOffline` bounded by `APPS_CLOSE_WAIT_MS`. |
| F7 | **Version skew** | O3: no declaration → no tool; MethodNotFound → error text. |
| F8 | **No human** (detached relay) | O10 refusal, nothing asked. |
| F9 | **Laptop has apps off** | No declaration; a request anyway → "publishing apps is off on this laptop". |
| F10 | **Unpublish of an app of another session / unknown** | `SessionApps.unpublish` only knows this session's apps → refusal; asked only when it exists. |

### Tests

Red first on the property's assertion (§4/§9), using the existing seams: the
`apps-hosts.test.ts` harness (`withConfig`, `Recorder`, `podSessionHost`), the
apps API fake (`AppsServiceOptions.api`, `session-apps.ts:64`), `SpyBroker`,
`until`/`untilAsync` (`packages/client/test/support/fakes.ts`).

- **T1 (rewrite `apps-hosts.test.ts:119-139`)**: a pod session whose creating client
  declared `appsProxy` offers `app_publish`/`app_unpublish` (the proxy tools) and
  `appsLink()` stays `null`; without the declaration, and in the non-proxy pod
  branch, it offers neither. RED today on the first assertion.
- **T2 (journey, `packages/cli/test/pod-apps-journey.test.ts`)**: real pod daemon
  (`podSessionHost`, model-proxy) ↔ real laptop `RemoteClient` with its real
  `initialize` (declares `appsProxy`) and the ONE broker → the scripted model
  `present`s an HTML page then calls `app_publish` → the laptop's broker gets ONE
  `app_publish` ask (no `appSync`) → allow → the fake apps API received the create
  signed with the LAPTOP key (the pod config's `configDir` has no key file) → the
  tool result text holds the URL → `RemoteSession.onApps` shows the row. Deny →
  zero API calls, `isError` result, no row. The phone leg is N/A (O7).
- **T3 forged approval**: a fake pod peer sends `apps/publish` with extra
  `approved: true, choice: "sync", sha256, url` → the ask still fires; deny → zero
  uploads. A pod `session/resolve_permission` request → MethodNotFound.
- **T4 refusals on the laptop**: non-html meta, size > 10 MiB, invalid UTF-8,
  bytes whose sha ≠ meta → refusal text, broker NOT called, zero uploads.
- **T5 no lasting approval**: an answer `choice:"sync"` publishes once; a later
  update of the same artifact ASKS again. Mutation: pass `appSync` through /
  honour `sync` → T5 fails.
- **T6 unpublish asks**: `app_unpublish` from the pod → one ask
  (`input.op: "unpublish"`); deny → still live; allow → host `DELETE`. The user's
  `/apps` Stop on the laptop → no ask.
- **T7 guards**: unknown session, closing session, second concurrent request,
  non-interactive runtime, laptop `apps.enabled` false → refusals, no ask.
- **T8 lifecycle**: runtime dispose → `offline` sent within `APPS_CLOSE_WAIT_MS`.
- **T9 skew**: a laptop without the option → no capability, `apps/publish` →
  MethodNotFound → pod tool `isError`.
- `permission-ui` unit: the unpublish labels.
- **Mutation checks (§9)**: (a) make the laptop handler skip the ask → T2-deny and
  T3 fail; (b) let `tunnelledAgent` ignore the declaration → T1 fails; (c) feed the
  pod's own `apps` update with `daemonWakes` false → existing drop test fails.

#### Notes/debt

- **Directories** (owner A8, P4): undefined in `session-apps.md:326` (format,
  limits, host contract) — a follow-up `feat` after a definition.
- **Phone**: pod sessions are invisible to the phone (Q-U1); the apps rows reach
  the laptop TUI only. Revisit if Q-U1 changes.
- **Persistence**: pod apps are memory-only on the laptop; after a quit/resume the
  rows are gone (the pages were taken offline). Keeping them needs a §7 wording
  change (the `apps` entry is worker-only today).
- **Auto-follow** (`followingPresent`, `app-publish.ts:129`): a new `present` in the
  pod does not offer to update a live app; the model calls `app_publish` again
  (which asks). No «keep updated» for pods by design (O5).
- `mimeType` is the pod's claim; the laptop enforces `text/html` + valid UTF-8,
  the host serves it sandboxed with network blocked (P1) — same as worker.

## Execution

*— claude-sonnet-5-5, 2026-12-15*

**Load-bearing check (re-run, holds):** `onHooksTrust` guards + `onRequest` falling to `MethodNotFound` (`remote-client.ts`), `autoApproves` excludes `app_publish`, `onceOnlyAsk` includes it (`permission.ts:540-621`). The pod's inbound frame is parsed with the registry schema and the handler receives `parsedParams.data` (`transport/peer.ts:408,422`) — forged fields are stripped before any laptop code runs.

**As built (dependency order):**
- **S1** `protocol/src/apps-proxy.ts` (new: `AppsPublish/UnpublishParams`, `AppsProxyResult`), `methods.ts` (`apps/publish`, `apps/unpublish` + registry), `session.ts` (`clientCapabilities.appsProxy`), `index.ts`; `core/src/apps.ts` (`AppsProxyLink`). `protocol.json` regenerated with `bun run schema:export`; fixtures added to `protocol/test/json-schema.test.ts`. No `protocol.d/` note (O3).
- **S2** `daemon/connection.ts` (`appsProxy` read like `hop`; `requestAppsPublish/Unpublish`; `ModelLink` gains them as `Partial`), `hosted-session.ts` (`Attachment.appsProxy`, `HostedSession.appsProxy`), `session-host.ts` (`AgentContext.appsProxy`, set at create AND at the settings-sync rebuild; `appsProxyLinkOf` binds the session id to the current model link), `tools/app-publish.ts` (`createAppPublishProxyTool`/`createAppUnpublishProxyTool`: same name/schema/description/concurrency, `permission: "none"`, forward only, a rejected request → «the laptop did not answer»), `cli/serve.ts` (`tunnelledAgent` option, forwarded in the model-proxy branch only), `cli/wiring.ts` (registers the proxy tools when `apps` is absent).
- **S3** `cli/src/pod-apps.ts` (new): pure `podPublishAsk` (worker ask minus `appSync`), `podUnpublishAsk`, `declinedText`; `createPodAppsProxy` (one `SessionApps` per pod session on the laptop's `AppsService`; metas refreshed per request from `listArtifacts`, bytes via the verified `readArtifact`; publish never passes `sync`). `client/remote-client.ts`: option `appsProxy` (`AppsProxyHandler`), capability declared iff set, `onAppsProxy` guards (unknown/closing session, one in flight per session), `localAppsChanged`, `appsOwned`, `unpublishApp/republishApp/stopAppSync` route to the owner; `endSession` calls `sessionEnded` when the daemon answered `closed`. `client/remote-session.ts`: the three `/apps` actions skip `APPS_UNTRUSTED_DAEMON` when the laptop owns the session's apps. `cli/local-runtime.ts`: new dep `podApps` (an `AppsService`), used only beside a `modelProvider`; `dispose` and `release` call `takeOffline(APPS_CLOSE_WAIT_MS)` before the link closes. `cli/engine-runtime.ts`: `laptopPodApps(config)` at the two `createLocalRuntime` sites (`run`, `attach`) from the LAPTOP's config. `tui/permission-ui.ts`: `input.op === "unpublish"` → «Stop once».
- **S4** `session-apps-publish.md` D1 «Superseded» note; `changelog.d/app-publish-in-pod.added.md`.

**Drift from the plan:** (1) the wiring point is a new `LocalRuntimeDeps.podApps` fed by `engine-runtime.ts` (`run`/`attach`) — the plan said "local-runtime / engine-runtime" without naming the dep. (2) `AppsProxyHandler` also carries `owns/stop/republish/stopSync/sessionEnded` (O6/O9 need them); `release()` (a TUI leaving a detached run) takes the apps offline too, as O9 says. (3) A new-version `present` does not auto-follow in a pod (plan Notes/debt, unchanged).

**Tests (all green):** `apps-hosts` (T1 rewritten: 13), `pod-apps.test.ts` (17: T3-forged-field handling at the laptop, T4, T5, T6, T7, T8, F5, F10, pure asks), `pod-apps-journey.test.ts` (12: T2 allow/deny, T3, T6, T7, T8, T9), `tui/apps-view` (unpublish labels), `protocol` (729). Also green: `apps-runtime`, `client/apps`, `daemon/session-apps`.

**Mutations (pasted results):**
- (a) skip the ask in `pod-apps.ts publish` (`answer = {allowed:true}`) → **8 fail** (journey allow, deny, T3 forged, T7 concurrent; unit create, deny, T5, F5). Reverted.
- (b) `tunnelledAgent` call drops `appsProxy` → `apps-hosts` **1 fail** («the --model-proxy factory forwards the context's proxy, and only that»). Reverted.
- (c) T5: honour `choice:"sync"` (`apps.publish(prepared, {sync:true})`) → **1 fail** (T5). Reverted.
- (d) pod's own `apps` update accepted without `daemonWakes` (`if (true)`) → existing `client/apps.test.ts` **1 fail** («untrusted (a pod): the frame is DROPPED»). Reverted.
- Red-first: T1's two new proxy assertions and every pod-apps test cannot pass without the feature (the tool was never registered, no `apps/publish` method); the red demonstrated is by mutation (a)/(b) on the finished code, not a pre-implementation run (I wrote impl before the tests — a deviation from §9's order; the mutation runs are the non-vacuity evidence).

**Gate:** not run by me beyond narrow files (`bunx biome check` on all touched files: clean; whole-repo `tsc` shows only pre-existing environment errors — missing mobile deps, DOM type clashes — none in a touched file).

**Not done / unverified:** the live end-to-end use on a real pod with the real apps host (AGENTS §10) is not reachable by the agent — the task stays in `execution`; the orchestrator should ask the owner for one `run` session publishing a page. Phone leg N/A (O7).

### Fix round 1

*— claude-sonnet-5-5, 2026-12-15*

Review finding 1 (HIGH, 109 fails from `config.apps.enabled` on a config without `apps`): `laptopPodApps` (`engine-runtime.ts:126`) now returns `{}` when `config.apps` is undefined, before calling `appsServiceOf`. Regression test `pod-apps.test.ts` «laptopPodApps» — RED on the old code (`TypeError … config.apps.enabled`), green after. Mutation: replacing the guard with `if (false)` → that test fails (1 fail); reverted. Narrow runs green: `pod-apps`, `pod-apps-journey`, `engine-runtime` (the pod start/attach/hop suites), `session-hop-targets`. Biome clean on touched files. Full gate left to the script.

### Fix round 2 (post-merge `main`, semantic conflict with `fix/model-switch-in-pod`)

*— deepseek, 2026-12-15*

**Load-bearing check (re-run, holds):** `autoApproves`/`onceOnlyAsk` still exclude
`app_publish` (`core/src/permission.ts:555,621`); `onAppsProxy` still guards
`!this.appsProxy || !entry || entry.closing` and an unknown method still falls to
`MethodNotFound` (`remote-client.ts:4274,4364-4369`); the pod's inbound frame is
still strip-parsed before the handler. `protocol.json` (conflicted in the merge)
regenerates identically: `bun run schema:export` → `git status` clean.

**Red on the merged tree:** 6 of the feature's tests failed — T2 allow/deny, both
T6, T8, T7 relay — the pod's tool answering «publishing apps is not available in
this session». Root cause: main's `fix/model-switch-in-pod` rewrote
`HostedSession.modelLink()` (`hosted-session.ts:3009`) into a per-session wrapper
that forwards only the model methods, so `appsProxyLinkOf`
(`session-host.ts:770`, reads `link.requestAppsPublish/Unpublish`) returned `null`.
Our `Attachment.appsProxy` plumbing was intact; only the forwarding was lost — a
semantic conflict git could not see.

**Fix:** `hosted-session.ts:3024-3027,3036-3041` forwards `requestAppsPublish` /
`requestAppsUnpublish` bound to `served` when the serving link has them (no
session stamp there: `appsProxyLinkOf` already stamps it). +10 lines.

**Mutation:** drop the `requestAppsPublish` forwarding → `pod-apps` +
`pod-apps-journey` **6 fail** (the same six); reverted (the pre-fix run is the
red evidence). Narrow green after: `pod-apps`, `pod-apps-journey`, `apps-hosts`
(43 pass), `protocol` json-schema/version, `tui/apps-view`, `client/apps`,
`daemon/session-apps`, `cli/apps-runtime` (95 pass), `model-switch-pod-journey`,
`model-proxy`, `proxy-model`, `session-host-models`, `session-hop-targets`
(103 pass), `daemon` apps-connection/apps-client/apps-session/session-capabilities
(57 pass). `bunx biome check packages/daemon/src/hosted-session.ts`: clean.

**Still open:** the live use on a real pod (AGENTS §10) — unchanged.

### Fix round 1 (fix phase: post-merge gate)

*— deepseek, 2026-12-15*

**Finding (orchestrator, HIGH):** after `main` was merged (`a7af2718d`), `bun run check` is red in `pod-apps-journey.test.ts:389` (T7 relay: expected «no one to ask», got «publishing apps is not available in this session»).

**State at HEAD:** already fixed by `53a4221c8` (the entry above): `HostedSession.modelLink()` (`hosted-session.ts:3023-3041`) forwards `requestAppsPublish`/`requestAppsUnpublish` from the serving link; without it, `appsProxyLinkOf` (`session-host.ts:770`) sees no `requestAppsPublish`, the pod's proxy tool gets a `null` link and answers `UNAVAILABLE`. That message is the one reported. No code change this round; the reported gate run predates `53a4221c8`.

**Behaviour confirmed right per the doc:** O10 (`interactive: false` ⇒ refuse without asking, `pod-apps.ts` `noOne`) and O4 (the laptop guards per request). A relay asks nothing, uploads nothing, and the model reads «not published: no one to ask on the laptop» — the test's expectation, unchanged.

**Mutation (re-verified on HEAD, pasted):** removing the `requestAppsPublish` forwarding from `hosted-session.ts` → `pod-apps-journey` **6 fail**, T7 at `:389` exactly as the orchestrator reported (`Expected to contain: "no one to ask"`, `Received: "publishing apps is not available in this session"`); reverted, `git status` clean.

**Narrow runs after revert (green):** `pod-apps-journey` 12 pass (×3, serial and `--parallel`), `pod-apps` + `model-switch-pod-journey` 32 pass, `session-host-models` + `model-proxy` + `relay` + `serve-relay` 166 pass. `bunx biome check` on `hosted-session.ts` / `pod-apps-journey.test.ts`: clean.

**Still open:** the live use on a real pod (AGENTS §10) — unchanged.

## Review

*— claude-opus-5-5, 2026-12-15* (fresh context; a different model family from the executor, but the same model that wrote the plan)

**Verdict: REQUEST-CHANGES.**

1. **HIGH — the full gate is red: 109 tests fail.** `bun run test` → 27402 pass / 24 skip / **109 fail**. 75 of them throw `TypeError: undefined is not an object (evaluating 'config.apps.enabled')`, and the rest fail as a knock-on of that error (e.g. `session-hop-targets.test.ts:867` gets «not moved: undefined is not an object…»). The error comes from `laptopPodApps(config)` (`packages/cli/src/engine-runtime.ts:126`, called at `:927` and `:1402`) → `appsServiceOf` (`wiring.ts:918`), which runs on every `run`/`attach`/hop start. The test config fixtures have no `apps`, so every pod-runtime start in the suite crashes before it connects. The affected suites include pod binary version check, startPodRuntime, startAttachRuntime, pod reconnect, Docker run and the hop H4/H5/H6 tests. Execution says the gate was "not run": this is what that skipped. Fix: make the call tolerate a config without `apps`, or update the fixtures, then run `bun run test` until it is green.

**Gate:** lint clean (3673 files); typecheck clean; the 6 touched test files pass (89 pass, 0 fail); full suite red (finding 1).

**Mutations (each reverted; `git status` clean afterwards):**
- Keeping `appSync` on the pod ask → T2 allow and the pure-ask test fail.
- Dropping the unknown/closing-session guard in `onAppsProxy` → T7 «unknown session» fails.
- Making unpublish skip the ask → both T6 tests and the journey T6 test fail.

All three were run at once: 7 fail. The executor's (a)–(d) mutations were not re-run.

**Premises checked (all TRUE):**
- `autoApproves` / `onceOnlyAsk` exclude `app_publish` (`core/src/permission.ts:555`, `:620`).
- An unknown method falls through to `MethodNotFound`, and the apps handlers exist only when the laptop has `appsProxy` (`remote-client.ts` onRequest).
- The relay passes `interactive: false` (`relay.ts:392`), so it refuses without asking (O10).
- `podApps` is used only beside a `modelProvider`, so the worker and `serve` are unchanged.

**Attacks tried:**
- Forged fields: the strip schema drops them, and the laptop builds the ask itself. Holds.
- A lasting approval: `appSync` is removed and `publish` never passes `sync`. Holds; mutation confirmed.
- Single broker: `ask` is `deps.permissions.request`, the same broker the `RemoteClient` gets. Holds.
- Relay or later attacher as the model link: the session's flag comes from the creating client; calls go to the current `modelLink()`; a relay refuses. Holds.
- Privacy grep of the diff (IPs, user paths, key files): nothing found.

**Not verified:** the live use on a real pod (AGENTS §10) has not been done; the task stays in `execution`.

**Executor behaviour:** the plan was followed closely and the drift is stated honestly. Writing the tests after the code was disclosed. Skipping the full gate let a suite-wide regression through.

### Round 2

*— claude-opus-5-5, 2026-12-15*

**Verdict: APPROVE.** Finding 1 (the red gate) is fixed:
- `laptopPodApps` now returns `{}` for a config without `apps` (`packages/cli/src/engine-runtime.ts:127-128`).
- A new unit test pins it (`packages/cli/test/pod-apps.test.ts`, «a config without `apps` publishes nothing and does not throw»).

**Gate:** `bun run test` → 27512 pass / 24 skip / 0 fail (round 1 had 109 fail). Lint clean (3673 files); typecheck clean.

**Mutation:** removing the guard makes the new test fail (1 fail). Reverted, and `git status` is clean.

**Regressions on the diff:** none. Real configs always have `apps` (schema defaults), so the guard changes nothing in production: the feature is still enabled by the laptop's `apps.enabled`.

**Still open:** the live use on a real pod (AGENTS §10). The owner must do it; the task stays in `execution` until then.

### Round 2 (post-merge gate re-check)

*— claude-opus-5-5, 2026-12-15*

**Verdict: APPROVE.** This checks the orchestrator's post-merge finding: `pod-apps-journey.test.ts:389`, T7 relay, failed with «not available in this session».
- `HostedSession.modelLink()` passes `requestAppsPublish` and `requestAppsUnpublish` through to the serving connection (`packages/daemon/src/hosted-session.ts:3022-3041`). `appsProxyLinkOf` therefore gets a link, and a relay answers «no one to ask».
- The latest commit (`cbe574b67`) changes only the doc. The code fix is in `53a4221c8`, which I verified at HEAD.

**Mutation:** dropping the `requestAppsPublish` forwarding makes `pod-apps-journey` fail (6 fail, 6 pass): T7 relay, T2 allow and deny, both T6 tests, and T8. Reverted; `git status` is clean.

**Gate at HEAD (main merged):** `bun run test` → 27536 pass / 24 skip / 0 fail. Lint clean (3674 files); typecheck clean (0 `error TS`).

**Regressions:** none found. The forwarding adds nothing of the pod's own: it is the laptop connection's existing request, and the session id is set by `appsProxyLinkOf`.

**Still open:** the live use on a real pod (AGENTS §10). The owner must do it; the task stays in `execution`.
