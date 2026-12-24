/**
 * Wire protocol version negotiated during `initialize`.
 *
 * Bump on any breaking change to the message shapes. Clients and the daemon
 * compare this during the handshake and refuse incompatible majors.
 */
// 19: a model name on `model/stream*` and `settings.publishedModels`
// (docs/feat/models-map-pod.md): an older laptop would strip the name and serve
// a named call with its main model, silently.
// 20: a `permission_request` may belong to a turn other than the one streaming
// it (a background sub-agent's names its spawning turn in `turnId`; an older
// client would mis-attribute it, auto-accept included); a sub-agent exit rides
// `background_exit` (docs/feat/subagent-background.md).
// 21: `history_replaced.reason` may be `clear` (`/clear` resets the conversation
// inside the session, docs/feat/clear-keeps-jobs.md): a `mandatory` update, so
// an older client would fail the turn on it.
// 22: the `wake-` turn-id prefix is RESERVED for the daemon's own wake turns
// (docs/fix/autoaccept-wake-turns.md): `session/prompt` and `session/send_now`
// refuse a client-minted one, because a TUI with auto-accept on answers a wake
// turn's asks as its own session's. Breaking on purpose — an older `serve` does
// not refuse it, so a hand-crafted client could borrow that auto-accept for one
// `once` approval; bumping makes a mixed pair fail cleanly at `initialize`.
// 23: image refs on messages (`attachments`) plus the CRITICAL log types
// `media_message`/`media_replace` (docs/feat/attachments-core.md): an older
// peer would strip the refs silently on the wire, and an older build would
// half-load a log that holds them.
// 24: `StopReasonSchema` gained `max_token_budget` — a sub-agent's token cap
// (docs/feat/subagent-token-budget.md). A `mandatory` update carries it, so an
// older client would fail the turn on it; `subagents.maxTokens` rides
// `SessionSettings` (an additive optional field on its own, but the enum member
// forces the bump, AGENTS §7).
// 25: Agent workflows (docs/feat/agent-workflows.md D5): a permission_request whose
// tool is workflow_approve (the approval of a workflow's content hash, and a
// workflow's approve step such as a merge) must NEVER be auto-accepted. An older
// client's auto-accept would answer it allow-once, approving a merge with no human,
// so a mixed pair must fail at initialize instead. Additive in the same task: the
// session/workflow and workflow/list methods, the display update workflows, the
// snapshot field workflows, and three non-critical log entry types workflow_start,
// workflow_step and workflow_end.
// 26: Browser actions (docs/feat/browser-inspect.md B5): a permission_request whose
// tool is browser_action (a click, typing or navigation in the user's real Chrome
// that the browser tools classified as consequential: a form submit, destructive or
// payment wording, a new domain, a password field, the first action on a tab the
// user handed over) must NEVER be auto-accepted, and it is offered allow-once or
// deny only. An older client's auto-accept would answer it allow-once, acting as
// the user on the web with no human, so a mixed pair must fail at initialize
// instead.
// 27: workflows-ux: a `workflows` run row carries its definition edges and its history,
// all REQUIRED. Each `WorkflowStepRow` gains `next` (the resolved pass target, null
// = the run ends), `onFail` ({goto, max, taken}, null = stop) and `retry`; each
// `WorkflowRow` gains `history` (the latest 64 finished executions) and
// `historyDropped`. Required so an older daemon fails at `initialize` with
// VersionMismatch instead of an app drawing a run graph with no edges
// (docs/fix/workflows-ux.md D1, S8b). `WorkflowCatalogueParams.sessionId` also
// becomes OPTIONAL (S8b, owner Q1 = A): with no id the daemon answers the catalogue
// a session it creates now would read, the `session/skills`/`session/tools`
// precedent — the TUI's `/workflow` panel is asked before the first message creates
// a session, and `{unavailable: "not open yet"}` was a false claim. Required
// before, so an older peer would refuse the id-less frame: the note covers both.
// `WorkflowCatalogueResult` also LOSES `elsewhere` (S8c, owner Q2): the "workflows
// found higher up" hint was removed end to end (the core lookup, the cli listing,
// the driver, the TUI's empty-catalogue sentence and the phone's row), so nothing
// produces it. A removed field: a peer that still sends it loses it on inbound
// parse (strip schemas, so this is not a parse error for the sender), but a peer
// that still READS it draws a hint no one should see — hence the version bump the
// note asks for.
// 28: A2A client (docs/feat/a2a-client.md C6/C11): a new blocking update
// `question_request` (a remote agent's question to the person) answered by the new
// method `session/answer_question` and settled by `permission_resolved`; a new
// owner-only ask carried by the wire tool `a2a_add_agent`; `PushAsk.question`. The
// number must move: an older client maps `a2a_add_agent` to an ordinary tool ask
// its auto-accept would answer (the kind that forbids it is laptop-side), and an
// older app would render a question push as an allow/deny sheet — push is not gated
// by `initialize`, so only the version check at the app's next connect stops a
// mixed pair.
// 29: Session apps publishing (docs/feat/session-apps-publish.md): a permission_request
// whose tool is `app_publish` (publishing a presented HTML artifact as a public web
// page) must NEVER be auto-accepted, and it is offered allow-once or deny only. An
// older client's auto-accept would answer it allow-once, putting a page on the
// public internet with no human, so a mixed pair must fail at initialize instead.
// Additive in the same task: the display update `apps`, the snapshot field `apps`
// and the method `session/app_unpublish`.
// 30: A `permission_request` whose `tool` is `desktop_action` (a keystroke, click,
// capture or window action on the user's OWN desktop, docs/feat/desktop-control.md)
// must NEVER be auto-accepted, and is offered allow-once or deny only — never
// "always". The schema did not change (`permission_request.tool` is a free string);
// the MEANING did: an older client does not map the tool to a kind, so it reads the
// ask as an ordinary `tool` ask, which its session auto-accept answers on its own
// turn and which it offers "always". That means a model acting on the person's
// machine with no human in the loop, so a mixed pair must fail at `initialize`
// instead of going silent. Same shape as the earlier browser_action bump.
// 31: # protocol.d/remote-access-u0c — `session/release`, `session/open{adopt}`,
// `ReleaseRefused` **What broke.** Three additive-looking changes that a mixed pair
// cannot survive as a hop: - a new method, `session/release` (`Method.Release`); -
// a new field, `session/open` `adopt?: boolean`; - a new error code,
// `DomainErrorCode.ReleaseRefused` (`-32023`), whose `data.reason` is a
// `ReleaseRefusedReason`. **Why the number must move.** Skew is *safe* but *opaque*
// (`docs/feat/remote-access-u0c.md` Preconditions): `OpenParamsSchema` is a strip
// object, so an older daemon silently drops `adopt` and answers `UnknownSession`,
// and an older daemon answers `MethodNotFound` to `session/release`. Both are
// definite errors — no silent drop — but they surface MID-HOP, after the laptop has
// already flipped the session's ownership marker, as two unrelated errors instead
// of one honest "these two builds do not match". The bump turns it into a clean
// `VersionMismatch` at `initialize`, which is the whole point of the rule.
// Pre-public: no compat shim, no capability negotiation. **Concretely.** A laptop
// on this build fails at `initialize` against an older `tentacle daemon` (e.g. a
// long-running `~/assistant` daemon) instead of half-handing a session over. A
// display-class addition would need no bump; a new method and a new error code
// alone would not either. What forces it is that the new field is *consumed by an
// already-written laptop path* (RA3′) whose failure mode on skew is a
// half-completed hand-over. Recorded as a drift from
// `docs/feat/remote-access.md:558` ("no bump is needed"), per U0c D5.
// 32: Image and PDF uploads are byte frames: `attachment/put` (base64 chunks) is
// removed. `blob/open` opens or probes a stream, blob chunk frames carry the bytes,
// `blob/have` acks each one and `blob/close` retires the stream
// (docs/feat/blob-upload.md). Breaking: no compat path.
// 33: A desktop-control GRANT ask now has THREE answers instead of two: a new option id
// `desktop_lease` («Allow 10 min») sits second, and the MEANING of `allow_once` on
// such an ask narrows — it used to open a 10-minute lease and now allows only that
// one action. A mixed pair is unsafe in the silent direction: an old daemon answers
// a person's «Allow once» by opening the lease, and an old client cannot send
// `desktop_lease` at all, so both would act on a different decision than the one
// made. `initialize` must therefore refuse the pair rather than muddle through —
// `PROTOCOL_VERSION` moves.
// 34: # desktop-control-d4c — the chosen lease duration on the wire **What broke:**
// `session/resolve_permission` gains `leaseMinutes` and
// `session/desktop_lease_extend` gains `minutes` (both optional int 1..240; absent
// = the default 10). The person who grants desktop control may now pick the lease
// duration (10 min default, up to 4 h) on the phone and in the PC TUI
// (docs/feat/desktop-control-d4c.md). **Why the number must move:** the new fields
// are free by themselves (an older peer drops an unknown field), and that is
// exactly the problem — an older daemon would parse the answer, **silently drop the
// person's choice** and grant ten minutes, and an older client would never offer
// the field while its lease answer still said «Allow 10 min». A silent drop of a
// person's decision is the one failure mode AGENTS §8 forbids, and pre-public a
// bump costs nothing, so a mixed pair must fail loudly with `VersionMismatch` at
// `initialize`. **Not affected:** the option ids, `DesktopLeaseView` and every
// other desktop method keep their shape; no field changed or was removed.
// 35: pushes and Live Activity states are sealed with a shared secret
// (docs/feat/push-psk.md) `device/push_register` gains a REQUIRED `psk`: the
// 32-byte secret (43 base64url characters, canonical) the phone makes per computer
// and sends once over the hybrid device channel. The daemon stores it beside the
// push key and mixes it into every seal, so HPKE mode moves from Auth (2) to
// AuthPSK (3) and both `info` strings from `/1` to `/2`. This is a clean break with
// no fallback — an optional field or an Auth-mode fallback would be a downgrade
// path to exactly the seal this change retires — so an old app and a new daemon
// (either way round) must fail loudly at `initialize` with `VersionMismatch` rather
// than open each other's traffic as a placeholder. The APNs envelope is NOT part of
// the break: its `v` stays 1 and its shape is unchanged, because the relay parses
// that schema and closes a control socket on a frame it cannot parse.
// 36: live-lv4: new device-only method `session/desktop_live_ice` (the live view's ICE
// servers, asked before the offer) and the relay control frames `turn` /
// `turn-result` (feature `"turn"` in `ready.features`). Additive — an older daemon
// answers `MethodNotFound`, and the relay frames are feature-gated — but recorded
// per the task rule «any wire change → protocol.d note» (docs/feat/live-lv4.md
// OD4-9).
// 37: `turn_notice` replaces `truncated_reply` (docs/feat/context-turn-notice.md D2).
// The old display kind is REMOVED from the union, not kept beside it: two kinds for
// one fact is debt, and pre-public a breaking change is allowed when it improves
// the design (AGENTS §7). A newer daemon's `turn_notice` is display, so an older
// client would skip it — but its `truncated_reply` frames no longer parse, hence
// the number must move so a mixed-version pair fails cleanly with `VersionMismatch`
// at `initialize` instead of dropping a cut-reply notice mid-turn.
// 38: `model/stream`, `model/streamChunked` and `model/countTokens` gained an optional
// `sessionId` (docs/fix/model-switch-in-pod.md D2). The pod daemon stamps it from
// the session that owns the call, and the laptop serves an unnamed call from the
// selection IT committed for that session (`RemoteClient.servingModel`). The
// meaning changed rather than a field merely appearing: a laptop now RELIES on the
// id for correctness, so an older pod that omits it would quietly serve the start
// model after a `/model` switch on the laptop — a silent wrong model instead of a
// clean refusal. The note therefore raises `PROTOCOL_VERSION`, so a mixed pair
// fails with `VersionMismatch` at `initialize`.
// 39: session/enqueue and session/send_now messages gain `attachments` (the prompt's
// attachment/document blocks) and `text` may be "" when they are present; queue
// rows and the steer update carry display attachments/media. An older peer would
// strip the field silently and send or show the message without its images, so a
// mixed pair must fail at initialize with VersionMismatch.
// 40: A scheduled wake's armed table and a session's auto-accept now MOVE with a
// hand-over between the laptop worker and the project's daemon
// (docs/feat/hop-carry-schedules.md): a release / a daemon transition no longer
// refuses armed schedules, `ReleaseRefusedReason` loses `"schedules"`, `OpenParams`
// gains `schedules`, and the new `session/hold` answers the carry as of the hold. A
// mixed pair would silently DROP the carried table (strip schemas) and a client
// would take the daemon's refusal as permanent, so the number must move.
// 41: generic ask on the wire (docs/feat/generic-ask-wire.md): a permission_request
// option drops `kind` and requires `role` (allow/deny/reply, plus optional lasting,
// quick, primary, danger, field, requires); session/resolve_permission
// `leaseMinutes` becomes `value` (checked against the option's field); a refusal
// with words now rides the `reply`-role option instead of `reject_once`. An older
// peer would send unknown ids or strip `value`, so a mixed pair must fail at
// initialize.
// 42: quick answers by flag, not by order (docs/feat/generic-ask-quick.md): a push and
// a Live Activity ask option drop the legacy `kind`
// (allow_once/allow_always/reject_once/reject_always) and require `role`
// (allow/deny), plus optional boolean `quick`, `lasting`, `danger`, `field`;
// `PermissionOptionKind` is removed. An older phone reading a new payload fails
// closed (placeholder / no buttons) and a newer phone rejects an old one, so a
// mixed pair must fail at initialize.
// 43: A remote agent's question becomes an ordinary ask: the blocking update
// `question_request`, the method `session/answer_question` and `PushAsk.question`
// are removed; a question is now a `permission_request` (tool `a2a_question`, kind
// `question`, options `skip` (quick deny) and `answer` (reply)) answered by
// `session/resolve_permission {optionId: "answer", message}`, whose `message`
// ceiling rises from 2000 to 4000 (each ask's own `reply.maxChars` is enforced by
// the daemon). An older client would not declare the question's new shape and an
// older daemon would still send `question_request` / expect `answer_question`, so a
// mixed pair must fail at initialize with VersionMismatch.
// 44: The browser's own auto mode is removed (docs/feat/browser-asks-simplify.md):
// `SessionCapabilities.browser.actions` is gone from the wire and from new
// `capabilities` log entries, and `session/set_capability {kind: "browser", name:
// "auto"}` is refused with `InvalidParams` (only `clear` remains). The session's
// auto-accept now answers a `browser_action` unless it is `human` (the browser's
// hard set: password / card fields, payment); a site the person allowed for this
// session is answered by the host itself with `autoAnswer: "scope"`; the browser
// tools supply their own options (`allow_site`, lasting, response `choice: "site"`;
// `allow_once` with `quick: true`; `reject_once`). An older client would still send
// `auto`, read `actions`, and draw the removed switch, so a mixed pair must fail at
// initialize with VersionMismatch. On disk: an older build reads a new
// `capabilities` entry without `actions` as a malformed known entry and refuses
// that session's log loudly (`serve` leaves it in place; the laptop sets the file
// aside on its next write of that uid); a new build drops an old entry's `actions`
// on parse. Browser link (not a protocol break, no `BROWSER_LINK_VERSION` bump):
// `ElementFacts` gains `page` and `form`; the extension's «Ferma» adds `HubEvent
// {event:"stop"}` (hub → daemon), `HubOp {op:"stop_report", cancelled}` (daemon →
// hub, answered by the hub) and `{event:"stop_result", cancelled, daemons,
// reported}` (hub → extension); an older peer drops them, and the extension then
// says «Not delivered». Desktop (not breaking, S9 — the desktop knows no sites):
// `DesktopLeaseView.pictureEnded` and the `desktop/view_open` reason
// `"page-unknown"` are removed; a new daemon never sends them, and an older client
// that still knows them simply never sees them.
// 45: The session's auto-accept becomes three-state (docs/feat/decision-guard.md D7,
// R4.1): `off | on | guarded`. `session/set_auto_accept` takes `{sessionId, mode}`
// and answers `{mode}` (the boolean `on` is gone), the `auto_accept` update carries
// `{mode, by?}`, `OpenParams.autoAccept` / `OpenResult.autoAccept` are the mode,
// and the hand-over carry (`HandoverCarry`, the `session/hold` result) renames
// `autoAccept: true` to `mode: "on" | "guarded"`. Additive beside it:
// `OpenResult.guard` (the host guards its own automatic answers),
// `clientCapabilities.guard`, `PermissionRequestUpdate.guard {blocked, reason?}`,
// the `autoAnswer` value `"guard"`, a non-critical `guard` session-log entry, and
// the method `session/record_guard {sessionId, entry}` (a laptop's verdict,
// recorded only by its own worker; `InvalidParams` on any other host). An older
// peer would send or read the boolean and could read `guarded` as plain `on`
// (fail-open), so a mixed pair must fail at initialize with VersionMismatch. A
// `guarded` set on a host that cannot guard is refused with `InvalidParams`, never
// downgraded. On disk (versioned separately): the `serve` sidecar and the ownership
// marker are written at state version 10 ONLY when the switch is `guarded`
// (`autoAccept: "guarded"`); an `off`/`on` file stays byte-identical to today's
// v1–v9, and an older build refuses a v10 file and leaves it untouched.
export const PROTOCOL_VERSION = 45 as const;

/**
 * The OLDEST protocol a daemon still serves (docs/feat/protocol-n-minus-1.md D1):
 * the protocol of the oldest iPhone app build live or in App Store review
 * (`apps/mobile/store-builds.json`). A client in `[MIN_PROTOCOL_VERSION,
 * PROTOCOL_VERSION]` is accepted at `initialize` and spoken to through the
 * `compat/` steps above its number; below it, `VersionMismatch`. Set at RELEASE
 * time by the owner (never by `protocol:bump`), and only raised when no app build
 * that speaks the old number still needs serving — `bun run release` refuses
 * otherwise.
 */
export const MIN_PROTOCOL_VERSION = 44 as const;
