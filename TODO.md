# TODO

Running backlog of planned work. The near-term roadmap is **skills support** next;
the rest are "value-add" improvements layered on the harness.

## Owner review queue

- [ ] **fix/config-file-guard** (owner 2026-11-26 ~12:45, after the a2a TUI test where the agent ran `sed -n 1,80p ~/.config/tentacle/config.jsonc` and 7 literal `apiKey`s entered the conversation — `tools.redactSecrets` is OFF by default) — «quando il modello prova ad aprire il suo file di config gli viene detto che non va fatto, e in ogni caso mascherare quel file (solo quello)». (1) A tool call that reads tentacle's OWN config file (the resolved `config.jsonc` in the config dir, incl. TENTACLE_CONFIG_DIR) — fs_read, or a shell command naming it — is answered with a clear message: tentacle's config holds credentials, do not read it; use `tentacle config get <key>` / `tentacle explain` for settings. (2) Regardless (a shell can always reach the file some other way), the SECRET VALUES of that file (apiKey and other credential fields, read from the loaded config) are masked by exact value in every tool output before the model sees it — only that file's secrets, not a generic redactor. Draft first for the owner (plan with owner questions). Type: fix · Size: S–M · Blast: cross-module (tool results path) · Suited: Opus plan.

- [ ] **fix/a2a-shell-bypass** (PARKED by the owner 26/11 ~12:28 «la 2 in todo» — not now) (owner 2026-11-26 ~12:20, same TUI test; SECURITY) — the agent reached the remote agent OUTSIDE the a2a permission gate: it `cat`-ed another agent's bearer token file and called the A2A endpoint with `curl` from the shell, so no «Send a task to bravo» ask was raised (the shell command itself went through the shell permission only). In real configs the token sits behind `harnesses.*.tokenCommand`, still runnable from the shell. Design (AGENTS §7: every effect that leaves the laptop toward a remote agent is gated on the laptop through the single broker; secrets never reach the model): e.g. the agent never sees/runs a harness tokenCommand or its output (masking, deny-list of the configured commands/paths, the secret scanner on tool OUTPUT), a shell command that targets a configured A2A endpoint is flagged/asked as an A2A send, and what remains possible is stated honestly (a determined shell can always curl). Red tests first. Type: fix · Size: M · Blast: load-bearing (broker, secrets) · Suited: Opus plan, Sonnet exec, fresh Opus review.

- [ ] **feat/session-apps** (PROMOTED 26/11 ~10:10; umbrella doc docs/feat/session-apps.md; interim domain *.apps.tentacle.so on the current box) — was eval/session-apps: (owner 2026-11-26 ~08:30) — public static HTML/CSS/JS "apps" published by the agent, up while the session lives: GO-with-conditions — upload + lease to a separate apps host on a SEPARATE registrable domain (PSL, wildcard DNS-01, not `apps.tentacle.so`), host-enforced CSP network-off, every publish asked via the single broker (pods via the laptop), abuse/takedown/kill switch before launch; live container ports (owner bonus) = later phase over the relay after feat/a2a-relay, private phone preview first; 8 owner questions; doc docs/feat/session-apps.md. Type: eval · Size: L if built (6 phases) · Blast: load-bearing · Suited: Opus plans + fresh-context Opus review. **Owner answered Q1–Q8 26/11 ~10:00** (all as recommended except Q4: lifetime tied to the session, no 7-day cap) — next: domain availability → P0.

- [ ] **feat/container-apps-devices** (owner 2026-11-26 ~18:30 «partiamo dalla versione privata sui dispositivi») — session-apps P5, PRIVATE first (docs/feat/session-apps.md §7 option 4): a live container port on the `serve`'s host, viewable ONLY on the owner's paired devices — the phone opens it in an in-app WebView through the EXISTING relay/Noise channel; no public URL, no domain, no apps-host. Binding from §7: any local container, the owner approves EACH exposure through the single broker (never allow_always), the prompt names engine/container/image/port as the ENGINE reports them; refused: host-network, privileged, the engine socket, remote engines; the serve dials the container's published 127.0.0.1 port and re-resolves it on every new connection; HTTP/1.1 + WebSocket only; down when the session, the container or the link ends. Phone: entry via the hub (mobile-hub-vision) + the session. Public secret-link exposure stays a later task (after feat/a2a-relay). Type: feat · Size: L (split if needed) · Blast: load-bearing (trust: what the workload can expose; relay streams) · Suited: Opus plan + fresh Opus security review, Sonnet exec.
- [ ] **feat/live-activity-widget** (found 2026-11-28 at the first TestFlight upload; AFTER the launch) — the Live Activity was never complete. Slice L10 (de134ba5) shipped `targets/live-activity/` with LACore + PushCore, but there is NO SwiftUI `@main WidgetBundle` / `ActivityConfiguration` view and NO Expo module `modules/live-activity`. App Store validation refuses the appex («__swift5_entry section is missing»), so fix/store-build-no-widget scoped `@bacons/apple-targets` to `match: "notification-service"`. To do: the SwiftUI views (docs/feat/mobile-live-activity.md Design 6), the Expo module (start, push-to-start token), then widen `match` and update the app-config test; real-device checklist D5. Type: feat · Size: M · Blast: cross-module · Suited: Opus plan, Sonnet exec (simulator/device loop).
- [x] **feat/serve-to-daemon** — **MERGED 29/11 1ee48592** (Opus review PASS r2; gate 22227/0 after one load flake re-run; no on-disk change: the sidecar `host` field was a plan, not code). (owner 2026-11-29 ~20:10 «sì, ora»; slice (1) of docs/feat/remote-access.md «Execution order», promoted from eval/ today) — rename the user-facing command `tentacle serve` → `tentacle daemon`: clean break, NO alias (pre-public; the old name fails with a one-line hint is the planner's call to propose). Everything user-facing follows: CLI dispatch + help, `explain`/key docs, README/ARCHITECTURE/docs, the mobile app's texts and pairing instructions («Run tentacle serve …»), the website sources in .tentacle/site/ only if they are in the repo (else list them for the owner), e2e flows/fixtures that print or parse the command. Internal pod `serve --stdio`: rename optional, same slice (planner decides, keep `DELETE_*_SUBCOMMAND`-style single constants). The sidecar field `host: "serve"` → `host: "daemon"` (docs/feat/remote-access.md:597) — ON-DISK: the owner's live ~/assistant store has 22+ sessions written with the old value; the plan must say how they keep loading (AGENTS §7 on-disk records: refuse unknown, never half-load) — decide with evidence, no silent drop. Wire: check whether any protocol string carries «serve» (client/version-mismatch.ts, remote-client.ts) → a protocol.d note if it is a breaking change. Owner's daily driver: the running serve keeps running; the next installed binary needs `tentacle daemon` (say so in the changelog fragment). Type: feat · Size: S–M (many files, mechanical) · Blast: load-bearing (persisted sidecar value + CLI surface) · Suited: Opus plan, Sonnet exec, fresh Opus review.
- [ ] **feat/mobile-same-names-and-rename** (owner 2026-11-29: AFTER TestFlight build 2; mockups `.tentacle/mockups/mobile-same-names/`; CHOSEN by the owner: **A2** (a second line with the abbreviated path, only on a collision; computers: the detail line) + **B2** («…» → «Rename…» sheet, reset to the computer's own name, real hostname shown; phone-side label)) — the Computers screen shows only the computer name and the folder basename, so two Macs named alike are two identical section titles and `~/work/api` + `~/personal/api` are two «api» rows (repro `.tentacle/tmp/same-names/repro.ts`; identity is already unique: computerId + hash(realpath)). Disambiguate ONLY on a collision; plus **rename a computer from the phone** (owner). Type: feat · Size: M · Blast: contained (mobile) · Suited: Opus plan, Sonnet exec.
- [x] **fix/push-computer-claim** — **MERGED 29/11 ebada428** (app/NSE side only, no daemon binary needed; shared push-contract test; Opus PASS r1, gate 22232/0). (found 29/11 22:14 by build 3's simulator QA, after the envelope fix; blocks TestFlight build 3 + owner device case 3) — a REAL daemon push, tapped cold, now fails `open fail wrong-computer`: the daemon puts the computer's display NAME in the sealed plaintext's `computer` (`cli/serve.ts:380-384` identity.name → `daemon/push-notifier.ts:457`; the protocol agrees: `PUSH_COMPUTER_MAX` «a computer's display name on a push», `protocol/src/push.ts:71`), while the app matches it as the computer's record ID (`mobile/src/notification-action.ts:247` + `computer-store.ts:107 isRecordOfComputer`) and the NSE uses it as `computerId` in the hints (`targets/notification-service/PushCore/PushRender.swift:188`). Both sides' tests are green (each tests its own assumption). QA control: the same push carrying the ID opens the session. Evidence + screenshots: .tentacle/tmp/qa-2911d-testflight/REPORT.md. Decide with evidence which side moves (the pinned key already IS the identity — the claim is a cross-check; names collide, cf. feat/mobile-same-names-and-rename, and a phone-side rename must not break routing): e.g. a separate `computerId` field vs the app routing by the authenticating key only. A wire/plaintext change → protocol.d note; the owner's serve then needs the new binary. ONE contract test shared by both ends (daemon builds → app opens) so this class cannot pass green twice again. Type: fix · Size: S–M · Blast: load-bearing (push trust boundary, NSE) · Suited: Opus plan + fresh Opus review, Sonnet exec.
- [x] **fix/mobile-push-envelope-from-trigger** — **MERGED 29/11 bc2001bd** (review PASS, gate 22159/0; device re-test with build 3). (owner 2026-11-29 ~19:35 «subito in parallelo»; found on the REAL iPhone, TestFlight build 2: a cold tap on a push lands on Computers with «Couldn't open this notification»; device app-log `notify line=tap default cold` → `open fail no-envelope`) — root cause (static, expo-notifications 58.1.9 `NotificationRecords.swift:328-333`): for a REMOTE push (`UNPushNotificationTrigger`) expo sets `content.data = userInfo["body"]` (nil for us) and exposes the full userInfo only as `request.trigger.payload` (`:256-257`, type `push`); our payload puts the envelope at top-level `tp` (daemon `push-notifier.ts:410`, NSE copies `tp` + writes `tn` at top level, `NotificationService.swift:113-115`). `apps/mobile/src/notifications-expo.ts:92` (`toNotificationResponse`) and `:214` (foreground `tn` hints) read only `content.data` → every real push is `no-envelope` (warm taps and notification actions too) and foreground hints are lost. Tests passed because they model local notifications (data = full userInfo). Fix: one pure mapping «expo request → our userInfo»: trigger `push` → `trigger.payload` without `aps`; anything else → `content.data`; used by BOTH sites. Red first: a test with the REAL push shape (data null, trigger {type:'push', payload:{aps, tp, tn}}) failing on today's code. Trust unchanged: the envelope is still re-opened + authenticated (`notification-action.ts`), `isOwnFallbackNotice` keeps keying on trigger type. Then TestFlight build 3 + owner re-tests case 3. Type: fix · Size: S · Blast: contained (mobile) · Suited: Sonnet plan, DeepSeek exec, Sonnet review.
- [x] **feat/session-short-id** — **MERGED 29/11 068c7238** (Opus review PASS r2, gate 22221/0). (owner 2026-11-29; first slice of the eval/remote-access execution order, after feat/job-rows-s2 merges) — a 6-hex-char short session id = the uid prefix (no new hash, no format/protocol change; lengthened git-style only on a collision in the listing). Shown wherever sessions are listed (`/sessions` today shows 8 chars at `packages/tui/src/sessions-panel.ts:133` → align to 6; `connect`'s list; the `--resume` picker); accepted wherever a session is named (`--resume`, `connect --resume`, `/sessions`) as any unique prefix ≥ 4 chars; ambiguous → fail listing the candidates (id · name · folder). FIRST verify the existing hint `connect --resume <short>` (`sessions-panel.ts:326`): no session prefix match was found (only `devices-cmd.ts:253` for devices), so it may be broken today → red test first. Phone: only in the session info. Spec: docs/feat/remote-access.md § «Owner decisions — tentacle ps and session short ids». Type: feat · Size: S · Blast: cross-module · Suited: Sonnet plan, DeepSeek exec.
- [ ] **fix/e2e-local-sim-lock** (found 29/11 21:40) — `scripts/e2e-gate.sh` / `apps/mobile/e2e/run.ts` take NO lock on a LOCAL simulator (only the remote host has `~/.tentacle-e2e/sim.lock`, feat/e2e-remote-host). The orchestrator's `sim.lock` is advisory, so a chain's reviewer running `--only <flow>` on the same udid can collide with a TestFlight gate holding it (29/11: a review e2e at 20:43 during build 3's gate; the restarted gate then had 4 consecutive fails on that sim, cause unconfirmed). Fix: a per-udid lock in the harness itself (same shape as the remote one: owner line, stale-pid takeover, clear message + the rm command), held for the whole run. Type: fix · Size: S · Blast: contained (test harness) · Suited: Sonnet.
- [ ] **fix/e2e-remote-fetchshard-timeout** (found 29/11 20:00) — `fetchShard (fake ssh and rsync on PATH)` tests hit the 5 s bun timeout under load (failed in session-short-id's branch gate while the mobile e2e gate ran; green in the merge gate) → give them an explicit timeout or make the fakes faster. Type: fix · Size: S · Blast: contained · Suited: DeepSeek.
- [ ] **feat/m1-app-build** (owner 2026-11-29: «far compilare l'M1»; after feat/session-short-id, one code chain at a time; the M1 is OFF from 29/11 ~18:15 — start only when the owner says it is back) — the second Mac (M1 Pro, 192.168.1.7, [[second-mac-sim-host]] memory) runs e2e shards today only with the `.app` built on the M4 and rsynced over (feat/e2e-remote-host, 22801567); it cannot build the app itself. Goal: the M1 builds the e2e/QA app from its own checkout (`expo prebuild` + `xcodebuild` for the simulator, same app-cache key as the M4), so a gate or a simulator QA can run there without the M4. FIRST deliverable = evidence (AGENTS §1): run the build on the M1 and capture the actual failure (no blocker is recorded yet — the old note only says «no Homebrew/CocoaPods, copy the .app»; both are installed since 28/11). Then decide: host setup only (no repo code → a runbook in docs/ops/) vs a harness change (`apps/mobile/e2e/` build path, e.g. a remote-build option). Type: feat · Size: S–M · Blast: contained (test harness / host setup) · Suited: Sonnet plan + exec, standard review.
- [ ] **fix/ios-export-compliance-key** (owner 2026-11-29: «sì, e anche in futuro») — every TestFlight build stops at MISSING_EXPORT_COMPLIANCE until someone answers in App Store Connect (build 2 was set by API: usesNonExemptEncryption=false, the owner's build-1 answer «standard algorithms only»). Add `ios.config.usesNonExemptEncryption: false` to `apps/mobile/app.json` (→ `ITSAppUsesNonExemptEncryption = NO` in Info.plist) + extend the app-config test; verify on the next archive's Info.plist. Type: fix · Size: S · Blast: contained · Suited: Sonnet.
- [x] **feat/job-rows-s2** — **MERGED 29/11 9ebbe648** (Opus review APPROVE-WITH-NITS; gate 22145/0). (slice 2 of feat/job-rows-and-notices; owner 2026-11-29 «lancia job-rows s2 subito», ahead of context-exhaustion) — the TUI timeline rows for background jobs and sub-agent status, using s1's launch metadata (docs/feat/job-rows-s1.md): `shell_output` reads = B4 compact rows «Read output · <intent>», state trailing, no ms, output collapsed; `agent_status` = «Status · <intent>»; consecutive reads of the same job/agent aggregated (×N, last state); job/agent ids (bg-N, sa-N) never shown (label = intent, fallback = abbreviated command, duplicate intents → start time). Mockups: `.tentacle/mockups/bg-job-rows/snapshot.html`. TUI only (phone = s3, notices = s4). Type: feat · Size: M · Blast: cross-module · Suited: Opus plan, Sonnet exec.
- [ ] **feat/job-rows-and-notices** (owner 2026-11-28 night, mockups `.tentacle/mockups/bg-job-rows/` — snapshot.html; decisions taken; **s1 merged 29/11 43185cf1** (job launch metadata on the wire); **s2 merged 29/11 9ebbe648** (TUI rows); next → s3 phone rows → s4 notices (needs context-exhaustion s5 `turn_notice`; context-exhaustion s1+s2 merged, s3/s4/s5/s2b open); owner order: AFTER context-exhaustion) — phone + TUI timeline rows for background jobs, sub-agent status and system notices. Owner decisions: (1) `shell_output` reads = **B4** (B + I1): compact rows "Read output · <intent>", state trailing, no ms, output collapsed; (2) `agent_status` = "Status · <intent>"; (3) **consecutive reads aggregated** (×N, last state), for job AND agent reads; (4) job/agent ids (bg-N, sa-N) **never shown** in the UI (phone + TUI dock; reverses the earlier Q5(b)); the model keeps bg-N (no wire rename); label = intent, fallback = abbreviated command, duplicate intents → start time; (5) notices = **NA**: a ring glyph on the step rail with «!» / «–», dashed ring = transient (e.g. stream lost), short sentence-case text ("Empty reply · output limit, retry failed"), full text on tap; colour-blind safe (no meaning by hue). Needs: the job stores its description + launching callId and sends them structured (protocol.d note). Depends on context-exhaustion's typed `turn_notice` (its slice 5) for the notices part. Type: feat · Size: L (split: protocol/daemon job metadata → TUI rows → phone rows → notices) · Blast: cross-module · Suited: Opus plan, Sonnet exec.
- [ ] **feat/doctor** (owner 2026-11-28: «doctor in TODO», idea only) — a `tentacle doctor` diagnostic command: model server reachable (and its real window: llama.cpp `/props` n_ctx, vLLM `max_model_len`) vs config, effective window, API keys resolvable (apiKeyCommand), relay reachable, MCP servers start, serve/pairing state. Does not exist today (`explain` = key docs, `config get` = file value). Type: feat · Size: M · Blast: contained · Suited: Sonnet.
- [ ] **eval/model-managed-context** (owner 2026-11-30: «meno contesto meno input tokens = soldi risparmiati e soprattutto si allontana il context rot»; only this TODO line for now, no doc yet) — evaluate (1) a model-driven `collapse` of finished stretches (failed attempts, closed investigations) with originals archived and retrievable, (2) stripping the reasoning of closed steps from the history (harness-compare analysis/qwen-gap-3011.md: re-sent reasoning = 53–73 % of the Qwen token gap vs pi), (3) measure tokens + prompt-cache hit + quality together (a mid-history edit invalidates the cache after it: collapse rarely and big, the paper's 85 % timing rule), A/B on Qwen and DeepSeek. Touches compaction/persistence → load-bearing, eval before code. Source: "Letting Models Manage Their Own Context: Where We Stand", arXiv 2611.34147 (25/11/2026, harness NOOA), https://arxiv.org/html/2611.34147v1. Relevant to docs/eval/context-exhaustion.md and BENCH-PLAN (harness-compare): model-driven compaction helps at tight budgets but Opus used the API in only 4 % of tasks (→ a harness safety net is needed); "context anxiety" (without a timing instruction Kimi compacted at 29 % instead of 84 %, ≈ −8 points) → possible A/B on tentacle's per-1 % awareness line; models re-retrieve archived content after ~19 % of compactions (cf. our forced-prune arm: +40 % fs_read). tentacle shipped context_reset + context awareness on 26/10 (4fee8337, 4a16573f; v0.2.0, 27/10).
- [ ] **fix/device-refused-log** (owner 2026-11-26 «sì mettilo in todo», from the connect-via-relay e2e) — when the daemon refuses a paired device's key (revoked, unknown), the serve log shows only a bare `relay-open` and no `device-open`: no explicit line. Add one audit line, e.g. `device-refused <short id> (revoked|unknown)` (no key material), for phone and laptop alike, so a stolen-laptop attempt is visible afterwards. Evidence: the e2e in .tentacle/tmp/connect-relay-e2e/ (client error «this laptop's key was refused (revoked?)», serve log without a refusal line). Test red before green. Type: fix · Size: S · Blast: contained (daemon log line) · Suited: Sonnet plan/review, DeepSeek exec.
- [ ] **feat/a2a-reload** (owner 2026-11-25 ~22:45, «mettiamola dopo sta cosa della Tui, intanto c») — after feat/a2a-client merges: a `/a2a` TUI command to reload the remote agents' cards on demand (a2a-client fetches them ONCE at worker/`serve` start-up and refreshes them in the background after each build — option (c), docs/feat/a2a-client.md «Owner decision — finding 2»; `startA2ACards`, `packages/cli/src/wiring.ts`), so a changed card reaches the model one build late. Needs a client→daemon path to re-run `prefetchA2ACards` on the host and rebuild the type text; check phone parity (a hub entry) in the plan. Type: feat · Size: S–M · Blast: cross-module (TUI + daemon RPC) · Suited: Opus plan → Sonnet exec.
- [ ] **feat/a2a-relay** (owner 2026-11-25 ~12:10, «sì, mettila una voce in todo») — after feat/a2a merges: give every `serve` a public A2A URL through the tentacle relay — the relay accepts HTTPS at e.g. `https://relay.tentacle.so/a2a/<id>/…` (Agent Card + JSON-RPC + streaming) and forwards it over the serve's EXISTING outbound relay link (no open port, NAT or domain). Trade-off to state in the plan: today the relay sees NOTHING (phone↔serve is Noise end-to-end, `apps/relay/src/server.ts:16`); a standard A2A client speaks plain HTTPS, so the relay would see A2A payloads in clear. A2A token still checked on the serve; the relay only forwards (rate limits, size caps). **Design direction (owner 2026-11-25 ~12:45, «abbozziamo in TODO inoltro TLS passante»): TLS PASSTHROUGH so the relay can be a FREE public service that still sees nothing** — each serve gets `<id>.a2a.tentacle.so`; the relay reads only the SNI of the TLS ClientHello and pipes the still-encrypted bytes over the serve's existing outbound link (no termination); TLS ends on the user's serve, which obtains its own certificate for its subdomain (ACME, e.g. DNS-01 through a relay-side challenge endpoint the serve authenticates to). The relay then sees only which `<id>` and how many bytes — the same property as Noise today. Open points for the plan: certificate issuance/renewal flow and rate limits (Let's Encrypt per-domain limits → wildcard/registered-domain strategy), the trust gap (whoever controls `tentacle.so` DNS could mis-issue: `tentacle` watches Certificate Transparency logs for its subdomain and warns), HTTP/2 + streaming through the pipe, abuse limits by bytes/connections without reading content. A plaintext relay (TLS terminated on the relay, like ngrok/Cloudflare Tunnel) is acceptable only for the owner's own use and opt-in, stated in clear. Later, optional: an opt-in directory of Agent Cards on the relay («registrazione»; A2A has no standard registry beyond the well-known Agent Card URL). Type: feat · Size: M · Blast: cross-module (relay + daemon relay link) · Suited: Opus plan → Sonnet exec.
- [ ] **feat/browser-inspect** (PROMOTED by the owner 2026-11-25 ~11:45 «partiamo»: doc moved to docs/feat/browser-inspect.md; spike B0 by Sonnet, B2 by Sonnet — owner: «ottimizziamo con sonnet quando possiamo»; was eval, owner 2026-11-24 «ok solo voce todo») — tentacle opens a browser and can SEE the page and TRACE its fetch/XHR/WebSocket traffic. Phone: an in-app WKWebView (`react-native-webview`), screenshot via `takeSnapshot` → `image_view`, DOM as text; traffic via a document-start `WKUserScript` that wraps `fetch`/`XMLHttpRequest`/`WebSocket` and posts each request/response/frame to the app → daemon → a model tool (limits: no native subresource loads, little service-worker visibility, cross-origin iframes need per-frame injection). Mac: drive Chrome via the DevTools Protocol / Playwright — full Network domain incl. WebSockets. One device-agnostic `browser_*` tool group for both. Design points: logged-in sessions → redact tokens/cookies before the model and never persist them raw; prompt injection from page text → consequential actions (submit, pay, delete) through the single broker. Type: eval · Size: L (umbrella) · Blast: load-bearing (new capability surface, credentials) · Suited: Opus eval.
  - **Owner direction (2026-11-24):** a **Chrome extension in the user's REAL profile** (logins/cookies), linked to the Mac daemon via **native messaging** (not a localhost WebSocket); `browser_*` tool group off by default (`browser_open` in a «tentacle» tab group, `browser_read`, `browser_shot` → `image_view`, `browser_click`/`browser_type`, `browser_net` via `chrome.debugger` incl. WebSockets). Decisions: (1) the model sees ONLY its own tab group + tabs the user hands over via the extension icon; (2) secrets (Authorization, cookies, tokens) masked before the model and in the saved log by default, with an **option to show them in clear**; (3) consequential actions (form submit, pay, delete, cross-domain navigation) ask through the single broker by default, with an **auto mode** option; (4) **Chrome only** in v1 (no Safari: no `chrome.debugger` equivalent); (5) the Mac's Chrome is reachable from every session of that computer (incl. phone sessions on its `serve`). DevTools-Protocol attach to the default profile is blocked since Chrome 136; persistent dedicated profile / AppleScript kept as fallbacks. Next: Opus eval (native messaging, `chrome.debugger` limits).
  - **B1–B4 MERGED 2026-11-25 14:29 (87e1a988).** **Bug for B5 (owner's first install, 25/11 15:05):** `tentacle browser install` from the COMPILED binary prints «extension: sources not found next to this build» — `packages/cli/src/browser-install.ts:54` resolves `apps/browser-extension` from `import.meta.url`, which is inside the bun bundle, not the repo. The host side installs fine; the extension was copied by hand to `~/.config/tentacle/browser/extension`. Fix: embed the extension files in the binary (e.g. `import … with { type: "file" }` / a generated asset table) so install works from `~/bin/tentacle`, + a test that runs install against the compiled output. **Owner's first live test (25/11 15:20, real Chrome, phone-capable serve): WORKS** — open/read/shot/search-by-URL on a news site, a 404 self-corrected. Gaps the agent itself reported: no click/type/scroll (= B5, expected) and **no way to close its own tabs** (no `browser_close`; the tab stays open for the user) → add `browser_close` (own tabs only, no ask) to B5. **Owner 25/11 15:25: a tab found closed (e.g. by the user) must NOT be an error — reopen it («credo scelta migliore»).** Today the hub drops the tab on `tab_closed` (`packages/cli/src/browser-host.ts:181`) and the next op on it fails. B5: the tool layer remembers each own tab's last URL; an op on a closed own tab reopens that URL in the session's group (no new ask: same URL already approved) and tells the model «tab N was closed; reopened <url> as tab M — scroll/form state and its traffic log are lost». Proposed limits (confirm at B5 plan): only tabs the agent opened itself (a tab the user HANDED over and then closed stays closed: reopening it would undo the user's choice); a tab closed by `browser_close` is not reopened.
- [ ] **eval/prune-real-usage** (owner 2026-11-23 ~15:25) — the 8-run live A/B of smart-compaction (S4) was STOPPED after run 1 (8–10 h of DeepSeek; 2 runs per arm cannot detect a 25 % difference; pruning may not even trigger below 60 % of the window). Instead: (1) one SAFETY run with pruning forced early (profile `deepseek-ab-prune20`, `run-ab-stop-and-safety.sh`): task success + no sentinel in written files + batches happened; (2) in a few days, measure SAVINGS from the owner's REAL sessions (contextPrune ON since 22/11 night, incl. `~/assistant`): batches, tokens pruned, re-reads of pruned paths, sentinel refusals, from the usage logs. Then decide the default. SAFETY RUN RESULT (23/11 17:01, profile prune20, 1 DeepSeek run): pruning fired; DeepSeek tried TWICE to write a `⟪pruned by tentacle…⟫` placeholder into `fs_multi_edit` (R2 stubs of its own earlier writes) — the guard refused both, no file contaminated; the task ended with 3 red tests (n=1, not attributable). ALSO EVALUATE (owner 23/11 ~17:20): for weaker models (DeepSeek, local Qwen) do NOT prune recent WRITE/EDIT payloads (R2), or make the R2 stub less copyable — measure how often the guard fires in real sessions first. Note: one-shot `--` runs save no session, so their token usage is not logged. Type: eval · Suited: Opus.
- [ ] **eval/endpoint-concurrency** (owner 2026-11-23 ~15:15, NOTE only — «per ora va bene così») — a local single-GPU model server (llama.cpp `--parallel 2 -kvu`, 2 slots sharing one 120k cache) overflows when the main turn + a background sub-agent + a new turn run at once (seen 23/11: «Context size has been exceeded»). Idea: `model.maxConcurrent: N` per endpoint, tentacle queues its own requests instead of overflowing the server (paid APIs unlimited). Verified 23/11: «send now» already aborts the old request (`openai-provider.ts:161-162,223-224,270`) and starts the successor only after the old turn unwinds (`hosted-session.ts:365-375`) — the overlap came from the sub-agent. Type: eval · Suited: Opus.
- [ ] **feat/truncated-tool-call-recovery** (owner 2026-11-23 ~13:35) — on the owner's `~/assistant` serve, Qwen wrote a whole `screen.py` in ONE `fs_write` (21 803 bytes of arguments) and hit the output limit mid-call: tentacle (correctly) did not run the partial call, but the turn just ended «incomplete» and the work stopped. Owner wants AUTOMATIC recovery: when a tool call is cut by the output limit, tentacle continues the turn with an explicit instruction to the model (e.g. «your call was cut at the output limit — write the file in smaller parts: fs_write then fs_edit/append»), bounded (no loop: one or two retries, then stop and say so). First verify what the model receives today after a cut (agent loop), whether the reasoning budget counts against `maxTokens` (32768 in the owner's config; 21.8 KB ≈ 6–7k tokens alone would fit), and llama.cpp's own limit. Related cosmetic bug (not chosen now): `packages/tui/src/model-error.ts:25` appends the remote «check its config and key» hint to ANY error containing «model», including this output-limit cut. Type: feat · Size: S–M · Blast: load-bearing (agent loop) · Suited: Opus plan.
- [ ] **eval/lock-own-window** (owner 2026-11-23 ~12:55, parked) — alternative B for the native-sheets lock problem (spike F5a: an RN-Modal lock cannot present while a native formSheet is up, so Face ID showed over live content): present the app lock from the top-most VC or its own `UIWindow` (native), so it wins over ANY presentation. Not taken now (A = drain the sheet stack on lock/inactive). Type: eval · Blast: load-bearing (privacy) · Suited: Opus.
- [ ] **eval/workflow-script-hash** (owner 2026-11-23 ~10:15) — a workflow's approval hash covers the YAML + its prompt files only (agent-workflows D1 `workflowHash`), so a `run: ./scripts/deploy.sh` step can have its SCRIPT edited after approval and still run unapproved. Options: hash the files a `run` names (which? only repo-relative paths in the command?), refuse `run` of repo scripts unless listed in the YAML (`files:`), or show it in the ask. Type: eval · Size: — · Blast: load-bearing (§7 approval) · Suited: Opus.
- [ ] **eval/e2e-affected-flows** (owner 2026-11-22 ~23:30, idea only) — each e2e flow declares which screens/files it covers; a merge runs only the affected flows, the full suite stays before publish (or nightly). Needs the flow → code map first. Type: eval · Size: — · Blast: cross-module · Suited: Opus.

- [ ] **feat/mobile-artifact-session-trust** (owner 2026-11-22; QUEUED — starts after `feat/agent-workflows`) — part 2 of `feat/mobile-file-view`, split out by the owner: the HTML-artifact scripts confirm gains «Esegui sempre in questa sessione» (trust per session, revocable from the session info sheet; network stays off and per-open; NEVER offered for a pod/container-backed session — if the app cannot tell reliably, it does not offer it, signal proved `file:line`; viewer bar «script attivi · sessione fidata»; dated owner amendment to the Q5 notes of `docs/feat/model-artifacts.md`). Spec: `docs/feat/mobile-file-view.md` §Context "Part 2" (owner decisions 1–6). Type: feat · Size: S–M · Blast: load-bearing (artifact sandbox + pod trust, AGENTS §7) · Suited: plan + exec, fresh-context Opus review red-teaming the pod exclusion.

- [ ] **feat/tool-run-grouping** (owner 2026-11-21, TUI screenshot of a 6-tool run filling the screen) — consecutive tool calls between two model texts collapse into ONE live row: the blinking dot + the action in progress (shell-intent sentence / `Read <file>`), then a summary at the end (`2 comandi · 1 lettura · 2 modifiche note/x.md (+6 −5) · 0.4s`, detail on ctrl+o / click). Agreed guards: edits/writes stay visible as one line each (file + `+N −M`, diff on expand) — a safety check; a failed call (`✗ exit N`) leaves the group and stays fully visible; permission asks unchanged; a model text closes the group. Beta first (like `compactShell`); same grouping on the phone step rail (phone/Mac parity). **Next: animated mockups (≥ 2 variants) built WITH the mockup kit once `feat/mobile-mockup-kit` is ready** (owner: "fai i mockup col kit quando è pronto"). Type: feat · Size: — · Blast: cross-module · Suited: Opus mockups + plan.

- [ ] **feat/live-camera-look** (owner 2026-11-21: "tentacle con accesso alla fotocamera, che può vedere in diretta da una ripresa video realtime del cellulare (e non solo)"; parked in TODO by the owner, "lasciamo solo in todo") — design already in `docs/eval/realtime-media.md` §7.4 "live vision: pull by default". Proposed phases: (A) a `look` tool takes the newest frame from the phone camera on demand (camera on only by hand, always-visible indicator, first `look` of a session through the permission broker, frames not stored by default; reuses BF2 binary frames + pdf-images S1 tool-result images + the phone's attachment upload); (B) "keep an eye" mode — the phone refreshes one frame every N s, the model sees the latest per turn; (C) continuous realtime video + voice to a realtime front (Gemini Live / OpenAI Realtime, ~1 fps), with the voice roadmap V3/V4. Other sources later: Mac screen/webcam, phone screen, IP cams. Open owner question: main use — show-and-ask (A+B) or continuous conversation while it watches (C)? Type: feat · Size: — · Blast: load-bearing · Suited: Opus plan after pdf-images S1.

- [ ] **eval/anthropic-untested** — inventory of what has never been tested
  against an Anthropic model (owner 2026-11-21: "sarebbe bene segnare tutto ciò
  che non è mai stato testato con Anthropic"). No Anthropic API-key profile is
  configured in the owner's tentacle config today, so model-facing measurements
  ran only on DeepSeek + local Qwen. Known item: `feat/shell-intent-line`
  fill-rate (DeepSeek 100 %, Qwen 100 %, Anthropic NOT measured).

- [ ] **review/mobile-decisions** — the owner wants to re-read every mobile
  decision taken on 13–14/11 (owner 2026-11-14). Each doc has the questions with
  the recommendation and the chosen answer:
  - **Decided by the orchestrator** (night delegation, `#### Orchestrator
    decisions (owner night delegation 2026-11-14)`): `docs/feat/mobile-compose.md`
    (13), `docs/feat/mobile-lock.md` (14), `docs/feat/mobile-pairing-screen.md`
    (11b) — plus `docs/feat/session-hop.md` (not mobile, same night).
  - **Approved by the owner "all as recommended"** (`#### Owner decisions`):
    `docs/feat/mobile-relay.md` (15), `docs/feat/mobile-push.md` (16),
    `docs/feat/mobile-notifications.md` (17), `docs/feat/mobile-live-activity.md` (18).
  - Earlier owner answers: `docs/feat/mobile-session-view.md` (12, "all +
    images"), `docs/feat/sibling-discovery.md` (10, "all"). (stale? last touched never mentioned in git/docs)

- [ ] **feat/voice-conversation** (owner 2026-11-15, plan APPROVED) — hands-free voice conversation on the Mac and the iPhone (realtime-voice V2 + phone edge, background/locked screen in v1). Doc: `docs/feat/voice-conversation.md`. `Type: feat · Size: L (10 S/M slices) · Blast: load-bearing (C3 voice-turn profile) · Suited: Opus plan, DeepSeek slices, mandatory fresh review`. Code after `feat/voice-dictation` + `feat/mobile-voice` merge; spikes C1 (Mac) and P1 (iPhone, owner-assisted) can run now.

- [ ] **eval/wake-word** (owner 2026-11-20, after feat/voice-conversation): hands-free voice with tentacle always listening — window in the background, or even terminal CLOSED — woken by "Hey <name>" like Siri/Alexa. Mac: a launchd agent (voice-only client of `serve`, like `connect`; reuse `tentacle-voice`) with an on-device wake-word engine (openWakeWord / Porcupine / Apple on-device speech — compare CPU, accuracy, licence, custom word); nothing leaves the Mac before the wake word; mic indicator always on. iPhone: no always-listening with the app closed (iOS) — use App Intents ("Ehi Siri, chiedi a tentacle…"), the Action button, AirPods; background listening only inside an active audio session (battery, App Review). Check docs/eval/local-relay.md (always-on local process: NO-GO then — say what differs). Type: eval · Size: M · Blast: load-bearing (always-on mic, new client) · Suited: Opus eval.
- [ ] **eval/deepseek-efficiency** (owner 2026-11-17: "deepseek vaneggia e probabilmente va in loop … voglio poterlo usare ma dopo averne efficientato l'utilizzo"; DeepSeek runs ONE task at a time until settled) — [doc](docs/eval/deepseek-efficiency.md): 228 DS logs mined. Causes: model-run verification (20% of calls, 612 full suites where 228 is the floor, suite 487 s > 120 s shell timeout), sleep-polling (30.7 h asleep, 221 timeout kills), read sprawl (50% of calls). Fixes: brief + gate-by-script + watchdog caps (orchestration), `shell_output` wait / sleep guard / usage summary / loop detector (product). 6 owner questions. Type: eval · Size: M · Blast: none (eval) · Suited: Opus.

- [x] **feat/remote-access-u0a** — **MERGED 30/11 f868e470** (Opus review PASS r1, APPROVE-WITH-NITS; gate 22271/0). (owner 2026-11-30 «sì parti con U0a»; slice (2) U0a of docs/feat/remote-access.md «Execution order», table at line ~579 and Q-U3) — pure modules only: the sidecar `host` field and the minimal laptop sidecar schema (`DAEMON_STATE_VERSION` bump), `ownerOf(sidecar | null)`, the reload filter, the laptop write-refusal predicate; table tests. No store move (U0b), no protocol (U0c). Type: feat · Size: S · Blast: contained · Suited: Sonnet plan, DeepSeek exec, Opus review (persisted format).
- [x] **feat/remote-access-u0b** — **MERGED 30/11 0d9356be** (Opus review PASS r1, no findings; gate 22310/0). (owner 2026-11-30 «sì vai»; slice (2) U0b of docs/feat/remote-access.md, after U0a f868e470) — store: the laptop saver and `tentacle daemon` share ONE root, `<configDir>/sessions/<projectKey>/` (Q-U3: reuse, no migration code; a sidecar-less log = a laptop-written local session); the laptop write re-checks `host` under `.<uid>.lock` (U0a `ownerOf` + write-refusal predicate); the daemon reload loads `host: "daemon"` only and stops setting aside sidecar-less logs; old daemon sessions in `<configDir>/daemon/` stay readable per the doc; AGENTS §7 persistence text rewritten in the same branch. Type: feat · Size: M · Blast: load-bearing · Suited: Opus plan + review, DeepSeek exec.
- [x] **feat/remote-access-u0c** — **MERGED 30/11 (protocol v31)** (Opus review r1 HIGH → fixed → r2 PASS; protocol.json conflict regenerated by protocol:bump; gate 22385/0). (owner 2026-11-30 «sì», in parallel with feat/desktop-control-d0; slice (2) U0c of docs/feat/remote-access.md, after U0b 0d9356be) — daemon + protocol: `session/release` (new method) and `session/open{adopt}` (new field); the adopt goes through the one-session reload path; both ends wired; a `protocol.d/` note; tests: a crash at every step of the doc's table converges (in-memory rig + a real store). Type: feat · Size: M · Blast: load-bearing · Suited: Opus plan + review, DeepSeek exec.
- [x] **feat/desktop-control-d0** — **MERGED 30/11 88bb8c76** (Opus review PASS r1, APPROVE-WITH-NITS; gate 22343/0). (owner 2026-11-30 «sì», all four recommendations + tray/menu-bar indicator + phone parity with a live thumbnail; eval promoted to docs/feat/desktop-control.md; slice D0) — the `desktop_action` ask kind (EXTERNAL_ANSWER / autoApproves / onceOnlyAsk, wire mapping in `permission-router.ts` + `external/asks.ts`, `protocol.d/desktop-action.md`) and the pure lease module (grant, scope = one window, expiry ≤ 10 min, extend +10 by a person only — PC or phone, never the model —, end reasons, hard rules). No OS helper, no tools yet (D1+). Type: feat · Size: M · Blast: load-bearing · Suited: Opus plan + review, DeepSeek exec.
- [ ] **eval/relay-pq-kex** (owner 2026-11-30 «apri l'eval per ML-KEM sul relay»); owner: evaluation ONLY — implementing it is not decided, it may stay optional (an opt-in setting); eval written 1b6f9399, owner «ok» to its recommendations 30/11, back in the queue AFTER the launch — post-quantum key exchange for the end-to-end channel through the relay and for pairing: hybrid X25519 + ML-KEM-768 (as TLS/Signal do), against "harvest now, decrypt later". Doc: docs/eval/relay-pq-kex.md. Type: eval · Size: M · Blast: load-bearing (protocol + pairing) · Suited: Opus.
- [x] **feat/remote-access-ra1** — **MERGED 30/11 9a1c0e76** (gate 22450/0). (owner 2026-11-30 «fai partire RA1»; docs/feat/remote-access.md row RA1, after U0a–c) — pure modules: the `/remote-control [off]` parser → `HopSpec`; the daemon place in `HopPlace`; the plan refusals (from a container, jobs/sub-agents, a token-only daemon, attached copy on `off`); the pure daemon pick from sibling records (`projectKey`, alive, loopback): `tui/src/hop-command.ts`, `cli/src/hop-plan.ts`, `cli/src/serve-pick.ts` (new) + tests. Type: feat · Size: S · Blast: contained · Suited: Sonnet plan, DeepSeek exec.
- [ ] **feat/remote-access-ra3** (owner 2026-11-30 «sì, fai partire RA3′»; docs/feat/remote-access.md row RA3′, after RA1 9a1c0e76) — the daemon target factory through freeze → flip → adopt (uses U0c `session/open{adopt}`), and the hop back through `session/release` → seed; no seed copy and no laptop saver for the exposed uid. Type: feat · Size: M · Blast: load-bearing · Suited: Opus plan + fresh-context Opus review, DeepSeek exec. **REMOTE-ACCESS QUEUE — do not lose it (owner 30/11: «è la seconda volta che ti perdi questa feature»):** after RA3′ merges, propose the next at once: RA4 (auto-start the daemon) → RA5 (TUI `/remote-control`, `⇄ remote` badge) → RA6′ (`--resume`/`/sessions` on daemon sessions) → RA7 (live check, changelog, README) → `/pair` + the flags `--remote-control`, `--pair`, `--continue`, `--resume`, `--path` on `tentacle` and `tentacle daemon`.
- [x] **fix/windows-paths-2** — **MERGED 30/11 2eaa7a90** (gate 22465/0; native recount 16:30: see the eval addendum). (owner 2026-11-30 «fai partire seconda passata sui percorsi»; step 3 of the triage order in docs/eval/windows-support.md) — W2 leftovers in PRODUCT code: `scripts/release.ts:101-107` glob keys (19 native fails), basename via `split("/")` in `packages/tools/src/builtins.ts:113` + `packages/tools/src/image-file.ts:52` (10) → path APIs; plus any other `split("/")`-as-basename/dirname found by grep in product code. Not the WS close code (own slice), not W3. Type: fix · Size: S · Blast: cross-module · Suited: Sonnet plan, DeepSeek exec.
- [x] **fix/windows-tui-test-glyphs** — **MERGED 30/11 d681f9c5** (Sonnet XS direct; native TUI 96 → 4 fails; gate 22535/0; 4 leftovers in the task doc). (owner 2026-11-30 «sì, aggiungi il task per i test TUI») — `Type: fix · Size: S · Blast: contained · Suited: any`. Since windows-tui-keys (cbe0fa74) `packages/tui/src/glyphs.ts:43` paints ASCII on `win32` outside Windows Terminal (no `WT_SESSION`), but the TUI tests assert the Unicode glyphs (`›` …), so the native runner (SSH, no WT_SESSION) counts 96 TUI fails on main 2eaa7a90 (`input-view` Expected "› " Received "> "); with `WT_SESSION` set the same files give 3368 pass / 5 fail. Fix the TESTS, not the product: pin the glyph set the tests render with (an explicit host / Unicode set at the seam the tests already use), keep one test that pins the ASCII fallback on win32; then triage the 5 left. Red = the native count on the PC; green = TUI fails ≤ 5 without WT_SESSION.
- [ ] **feat/desktop-control-d1** (owner 2026-11-30 «fai partire D1»; docs/feat/desktop-control.md row D1, after D0 88bb8c76) — helper wire protocol + a FAKE helper; read-only tools `desktop_windows` / `desktop_shot` / `desktop_tree` in a `desktop` tool group OFF by default, offered only by the worker and the daemon (never a pod or sub-agent), gated on the helper probe = ok; reuse the image store for shots. No native helper (D2), no actions (D3). Type: feat · Size: M · Blast: cross-module · Suited: Opus plan + review, DeepSeek exec.
- [ ] **eval/remote-access** (owner 2026-11-29; ALL owner questions answered same day — decisions + execution order at the end of docs/feat/remote-access.md: rename serve → `tentacle daemon`, unified store in `sessions/`, `/remote-control` = hop to the daemon, `/pair`, flags incl. `--path`; starts after W2 merges) — from a session opened LOCALLY (plain `tentacle`, no serve/connect), a TUI command `/remote-control` (owner 29/11: «non accedi solamente ma controlli»; working label — `/remote-access` in the first brief) exposes THAT live session on the relay, i.e. through a `serve` daemon, so the phone (and other `connect` TUIs) can follow and drive it; presumably `/remote-control off` to stop. Prior art to reuse or overturn with reasons: docs/eval/local-relay.md (NO-GO 14/11 for a local relay; left open an eval «local serve as the detachable session»), docs/feat/session-hop.md (`/move` local ⇄ container at a turn boundary; D8 excludes connect), docs/feat/connect-sessions.md, docs/feat/daemon-side-persistence.md. Type: eval · Size: L (umbrella) · Blast: load-bearing (§7 one session path, single broker, persistence single writer) · Suited: Opus eval.
- [x] **feat/windows-platform-core** — **MERGED 29/11 14706d52** (Opus review r2; native Windows re-count after the merge NOT done yet). (W2 of docs/eval/windows-support.md, owner 2026-11-29 «lanciamo W2») — the platform core: `paths` (projectKey, path comparisons in the 4 sites the eval cites, drive letters, separators, case-insensitive compare on win32), config dir on win32, opener/clipboard win32, and a `posixOnly` test marker with a pinned skip count for tests that spawn `sh`/`sleep`/`pkill`/`mkfifo` or assert POSIX modes (the shell TOOL itself stays W3). Evidence + target: the eval's addendum «test suite run natively on Windows» (366 fails in 113 files: paths ~146, sh spawn 96, modes 44, POSIX bins 32…). Done = the Windows fail count drops by the paths/modes/posixOnly classes, measured on the owner's Windows PC (ssh -i ~/.ssh/win-pc-key giuli@192.168.1.2), and macOS/Linux stay green. Type: feat · Size: M · Blast: cross-module · Suited: Opus plan, DeepSeek exec.
- [x] **fix/shell-bash** — **MERGED 30/11 0fa873b1** (Opus review r3 RC → orchestrator fix 8508dbbb mapfile/readarray → r4 PASS; gate 22300/0). (owner 2026-11-30, option O4 of harness-compare analysis/qwen-full-3011.md; to be in the binary of the next Qwen bench) — the shell tool runs `/bin/sh -c` hard-coded (`packages/exec/src/host-execution.ts:405`, tool description `packages/tools/src/builtins.ts:579`); on Debian `/bin/sh` is dash, and Qwen writes bash (arrays, `[[ ]]`, `set -o pipefail`, brace expansion) → ~20 wasted turns per campaign on dash-only errors. Use bash when present (resolved once, absolute path), fall back to `/bin/sh`; the tool description names the shell actually used. Leave a seam for W3 (Windows → Git Bash, docs/eval/windows-support.md), do not implement W3. Check every other `/bin/sh` spawn the shell tool relies on (background jobs, `shell_output`), pods/containers included (an image may lack bash → fallback). Type: fix · Size: S · Blast: cross-module · Suited: Sonnet plan, DeepSeek exec.
- [x] **fix/windows-test-hygiene** — **MERGED 30/11 b1b29259** (Opus review PASS r2; gate 22242/0; native recount pending). (owner 2026-11-30 «lancia 1 e 2»; step 2 of the triage order in docs/eval/windows-support.md, addendum 30/11) — make the TEST-ONLY native-Windows fails (130 of 537) pass or skip honestly: POSIX mode asserts (39) and POSIX binaries spawned by tests (31) behind `posixOnly`-style markers, path literals in tests (37) built with path APIs, `URL.pathname` used as a path (6) → `fileURLToPath`, the stale W2 expectation in `cli/engine-runtime` (3, `tildePath` on win32), other POSIX (14); plus the side finding `scripts/test-env-guard.ts:61` sets only `HOME` (win32 `os.homedir()` reads `USERPROFILE` → tests see the real profile). Tests only + the env guard; no product code. Evidence per file: `.tentacle/tmp/windows-recount/TRIAGE.md`. Verification: macOS gate green here; native recount on the Windows PC by the orchestrator after merge (agents have no ssh). Type: fix · Size: M · Blast: cross-module · Suited: Opus plan, DeepSeek exec.
- [ ] **feat/desktop-control** (PROMOTED 30/11: owner decisions in the doc; slices D0–D5; idea of 2026-11-30, from the orchestrator driving Windows Terminal over SendInput for the W10 checklist: «sarebbe top se su windows dessimo la capacità a tentacle di gestire il pc, mouse, finestre ecc con le api win32») — a desktop-control tool family (screenshot of a window/screen, keyboard + unicode text, mouse move/click/wheel, list/focus/launch windows) on Windows via Win32 (SendInput, EnumWindows, CopyFromScreen) — and the macOS counterpart (CGEvent/AX) for phone/mac parity. To decide: trust model (every action through the single broker, never a lasting approval for a whole desktop; screenshots stay on the laptop unless sent to the model), where it runs (only the user's own host, never a pod), the interactive-session constraint on Windows (a scheduled task /IT, not an ssh session — owner 30/11: the main path is NOT ssh but the relay: phone/laptop → relay → a `tentacle daemon` running in the user's desktop session on that PC, whose tools then act on the desktop), and how it relates to the browser tool. Eval first, no code. Type: eval · Size: L · Blast: load-bearing · Suited: Opus.
- [x] **fix/windows-tui-keys** — **MERGED 30/11 cbe0fa74** (Opus review PASS; first merge auto-reverted on an MCP-connect flake under load, re-merged, gate 22416/0; native re-check on the PC pending). (owner 2026-11-30, from the W10 checklist results in docs/feat/windows-terminal-tui.md) — (1) **Ctrl+Backspace deletes one char instead of one word** in Windows Terminal (row CB of the W10 doc: find how ConPTY/WT encodes Ctrl+Backspace — likely 0x08 or 0x7f with no modifier — and map it to delete-word-left in the pure key module, without breaking plain Backspace or other terminals); (2) **legacy console (conhost) glyph fallback**: `⏵⏵` (packages/tui/src/components/StatusBar.tsx:123) and the prompt glyph render as tofu boxes in the "Windows PowerShell" console window (Consolas) — use ASCII fallbacks (e.g. `>>`, `>`) when on win32 and not inside Windows Terminal (`WT_SESSION` unset), decided in one pure module. Tests: key-sequence tables + a glyph-set selection table. Type: fix · Size: S · Blast: cross-module · Suited: Sonnet plan, DeepSeek exec.
- [x] **feat/windows-terminal-tui** — **MERGED 30/11 7a9486a3** (doc-only: S0 probe + owner checklist 1–10 OK except Ctrl+Backspace; conhost glyph tofu found). (W10 of docs/eval/windows-support.md, owner 2026-11-29 «via»; AFTER feat/serve-to-daemon merges — both touch TUI texts) — the Ink TUI on native Windows Terminal: raw mode (`tui/src/run.tsx` setRawMode on a Windows console), the escape sequences we emit (`tui/src/terminal.ts`: alt-screen, SGR mouse, bracketed paste), key parsing (Alt, Ctrl+Backspace, Shift+Enter, arrows, Esc), the OSC background probe's timeout path, wide glyphs/emoji in Cascadia. Eval says (L223-233): ink-testing-library cannot catch it (no real tty). Evidence path: the owner's Windows PC (ssh -i ~/.ssh/win-pc-key giuli@192.168.1.2; OpenSSH on Windows runs the session in ConPTY like Windows Terminal) — a scripted `ssh -tt` probe that starts the TUI against a mock/offline model, sends key sequences and captures the raw output, PLUS a ≤5-min manual checklist the owner runs in Windows Terminal for what only eyes can judge (glyph width, mouse, colours). Fix what fails; pure logic in pure modules (AGENTS §7). Native recount after W2 (29/11 evening) is the baseline. Type: feat · Size: S–M · Blast: contained (TUI terminal I/O on win32 only; macOS/Linux paths unchanged) · Suited: Opus plan (probe design), Sonnet exec (needs ssh to the PC), standard review.
- [ ] **feat/mobile-visual-baseline** (owner 2026-11-21, after BF2): DETERMINISTIC visual regression for the iPhone app — Maestro flows save screenshots (light+dark, fixed mock-model data, fixed clock/status bar), a script compares them pixel-wise (tolerance) with owner-approved baselines committed under `apps/mobile/e2e/baselines/`; only the CHANGED shots go to a model for review. Why: an Opus QA sweep that looks at every screenshot cost ~7.7 $ (176 turns, 104 shots, 23.5M cache-read tokens, 19/11). The full SMOKE PASS moves to the owner's LOCAL Qwen (vision on, free) via `~/bin/tentacle`; Opus only judges the new features. Gate: `scripts/e2e-gate.sh` reds that are not known reds block the build regardless of any model verdict. Type: feat · Size: M · Blast: contained · Suited: Opus plan, DeepSeek exec.
- [ ] **eval/mobile-file-attachments** (owner 2026-11-20): send PDFs/documents (not only photos) from the phone — today `attachment.ts` accepts `image/*` only. Decide: which providers accept which types (Anthropic PDF yes; qwen local no → text extraction?), size caps, store, pods, the same preview card for sent files. After feat/mobile-file-preview-cards. Type: eval · Size: M · Blast: load-bearing (protocol + provider) · Suited: Opus eval.
- [ ] **feat/mobile-pdf-ocr** (owner 2026-11-20): attaching a SCANNED PDF from the phone fails — repro (`.tentacle/tmp/pdf-attach-repro/`): 2 pages, 0 chars per page → daemon refuses "no extractable text — it looks scanned; OCR is not supported" (`core/src/pdf-text.ts` `attachedPdfText`, `daemon/src/prompt-documents.ts:143`). Proposal: OCR ON THE PHONE before upload (iOS Vision `VNRecognizeTextRequest` on pages rendered with PDFKit; offline, private — the image never leaves the phone), sent as text with a "testo da scansione" note; honest error when OCR finds nothing too. Check Mac TUI parity (macOS Vision on the laptop for `/attach`). Type: feat · Size: M · Blast: cross-module · Suited: Opus plan.
- [x] **feat/default-toolrules** — **MERGED 30/11 610590b3** (Opus PASS r1, gate 22240/0). (owner 2026-11-29: «se anche su DeepSeek va meglio o uguale mergiamo» → DeepSeek A/B = EQUAL (42/42 PASS, A1 −10% median turns), Haiku A/B = BETTER (105/105 PASS, −20% turns, −31% tokens in); harness-compare EXPERIMENTS.md 2026-11-29 entries) — add pi's two tool rules to tentacle's DEFAULT system prompt, exactly as benched in harness-compare `variants/tentacle-ab-toolrules.md`: a `<rules>` block «- Use shell for file operations like ls, rg, find» / «- Use fs_read to examine files instead of cat or sed.» after the Operating principles. Source of the default: `packages/config/src/defaults.ts` (verify it is byte-identical to the variant's first part, and that the bench's `systemPromptFile` path got the same cwd/platform appendix as the built-in default — else say what differs). Keep tool names in sync with the real registry (if a tool is renamed/hidden the rule must not lie: e.g. pick the text from the tool names, or pin with a test). Update every test that pins the prompt text; prompt-cache prefix unchanged otherwise. Changelog fragment (changed). Type: feat · Size: S · Blast: cross-module (every session's prompt) · Suited: Sonnet plan, DeepSeek exec, Sonnet review.
- [ ] **feat/mobile-app-icon-variants** (owner 2026-11-29 ~23:15 «impostazione nell'app per cambiare colore al mascot/background nell'icona nella home» → «sì») — an «App icon» setting (Settings) with a grid of PRE-BUNDLED alternate icons (iOS `setAlternateIconName`: only icons shipped in the bundle, no runtime colours; iOS shows its own «You have changed the icon» alert, not suppressible — never use private APIs). A fixed set of ~6–8 tentacle × background combinations, each also in the iOS 18 dark/tinted variants (today: `apps/mobile/assets/icon-ios-{light,dark,tinted}.png`, app.json `ios.icon`). Combos must differ by CONTRAST/shape too, not hue alone (owner colour-blind). Expo: an alternate-icons module (pick a maintained one; config plugin) + a needs-a-new-build note. MOCKUPS FIRST (.tentacle/mockups/mobile-app-icon-variants/: the icon set on a home-screen grid light/dark/tinted + the Settings picker, ≥2 variants), owner picks the combos. Type: feat · Size: S–M · Blast: contained (apps/mobile + assets) · Suited: Opus mockups, Sonnet exec + simulator check.
- [ ] **feat/mobile-tool-toggles** (owner 2026-11-20, Q8 of [feat/tool-toggles](docs/feat/tool-toggles.md)) — the phone's half of `/tools`: a "Tools" section in Session info (P1 pattern: an iOS switch per group, `~tokens` per row, `skill` locked), reading `session/tools` and switching with `session/set_capability{kind:"tool"}` — the wire is already built by feat/tool-toggles, so this is UI ONLY. **Mockups first**, in the approved mobile-chrome look (as session-capabilities S5); a daemon without `disabledTools` in its snapshot shows no switch (F8). Type: feat · Size: S–M · Blast: contained (apps/mobile) · Suited: Opus mockups, DeepSeek exec + simulator check.
- [ ] **eval/container-sessions-mobile** (owner 2026-11-18: "mi piacerebbe poter da mobile controllare una sessione eseguita in un container") — today NO: the phone sees only `serve` sessions; `run --image`/`attach` and session-hop (`/move` into podman/docker) are TUI-only, `serve` has no `--image`. Options to weigh: (A) `serve` runs chosen sessions' WORKSPACE in a container/pod (daemon + model key stay on the Mac via the existing reverse model tunnel, §7 "compute next to the code, identity with the user"), exposed to the phone like any serve session; (B) a phone "Move to container" (session-hop from the phone); (C) detached `run` sessions listed and attachable from the phone through the laptop. Security: pod not trusted, single broker, persistence. Type: eval · Size: — · Blast: load-bearing if built · Suited: Opus eval.
- [ ] **feat/mobile-masked-view-shimmer** (owner 2026-11-18) — ONLY if the svg-native glyph-clipped Thinking shimmer of feat/mobile-thinking-images (S0-a) does not hold on device: add `@react-native-masked-view/masked-view` (native-driven, glyph-clipped) — a new native dependency, needs a full iOS build. Until then the fallback is a static "Thinking" + seconds. Type: feat · Size: S · Blast: contained · Suited: Opus.
- [ ] **feat/attachment-get** (owner 2026-11-18, from mobile-thinking-images Q2) — a protocol method + daemon handler to fetch a message's image bytes by attachment id, so photos show after reload and on other devices (today only the sending phone's own copies, newest 60 / one week). Type: feat · Size: M · Blast: load-bearing (protocol + daemon) · Suited: Opus plan + exec.

- [ ] **feat/relay-push-split** (owner 2026-11-15; plan done) — public always-on push service decoupled from the closable data relay. Remaining owner questions open. Type: feat · Size: L · Blast: load-bearing.

- [ ] **fix/mobile-dictation-quality** (owner 2026-11-16, iPhone build) — (1) no visible feedback while holding the mic; (2) transcripts of 1–2 nonsense words. First hypothesis: the `auto` locale follows the iPhone language (en-US vs Italian speech). Voice is behind Settings → Beta (off) until this passes. Needs a dev build on the owner's phone. Type: fix · Size: M · Blast: contained.

- [ ] **fix/confinement-emfile** (reviewer of `fix/main-gate-flakes`, 2026-11-17; split out, NOT fixed there) — `packages/exec/src/host-execution.ts` `safeRealpath`/`entryExists` swallow every errno and fall back to the lexical path; under fd pressure `realpathSync` throws `EMFILE`, so a lexical `/var/…` target is compared with a realpath'd `/private/var/…` root and a write INSIDE the project is refused (fails closed, no escape). Evidence: gate log `.tentacle/tmp/main-gate-flakes/mobile-session-actions-gate-main-1.log:17` (confinement F2), probes `probe-realpath-emfile.ts` / `repro-confine-emfile.ts` there. A first attempt (WIP `6b51238a`: errno whitelist + retry + `pathCall` seam) broke `cli/test/wiring.test.ts` "buildAgent always hands the runner config.projectDir" and `model-proxy.test.ts` "hostile pod…" (`ENOENT lstat '/repo/sub'`; exact mechanism not diagnosed) — the redesign must keep non-existent roots working and be red-tested against both. Type: fix · Size: S · Blast: cross-module · Suited: Opus.

- [ ] **fix/serve-log-store-s11-env-leak** (reviewer of `fix/main-gate-flakes`, 2026-11-17) — S11 (`packages/daemon/test/serve-log-store.test.ts`, 200 SIGKILLs) intermittently scores `loads 0/200` ONLY inside the full `bun test` (seen in 15.8 s: the children exited on their own almost at once, since a child that never printed `ready` costs 20 s). It passes alone (3/3) and with all of `packages/daemon` (1383 pass); a later full run (171f42fc) was green. Hypothesis: a test in another package leaks process state (likely `process.env`) that `Bun.spawn` passes to `fixtures/serve-crash-child.ts`. Diagnostic already in place: on failure the message is `loads N; exit X: <stderr>` of the first child that died by itself. Next: capture that message from a red full run, find the leaking test, isolate the child's env (an explicit `env:`) or fix the leak. Pre-existing (main's blind-kill version fails the same way). Type: fix · Size: S · Blast: contained · Suited: Opus.

- [ ] **eval/apple-watch** (owner 2026-11-15, later) — tentacle on the Apple Watch. Free already: push notifications and the Live Activity (watchOS 11 Smart Stack) mirror to the watch. Small next step (S–M): actionable notification buttons (e.g. Deny free, Allow requiring the phone unlocked — keep the "answered only by a tap bound to that ask" rule). Large (L): a native SwiftUI watch app embedded in the iOS app (React Native does not run on watchOS), talking through the phone (the E2E channel and keys live there): sessions, state, last reply, dictated message; hands-free voice later. Recommendation: start with the notification actions.

- [ ] **feat/per-session-model** (owner 2026-11-15: later — "per ora lasciamo fuori") — `serve` is bound to ONE model (its `--profile` at start); no `session/set_model`; the TUI `/model` only SHOWS the model. Idea: `serve` exposes its config profile NAMES and a session picks one at creation or with a real `/model <profile>` (TUI + app), as a phone/Mac parity step. Origin: docs/feat/serve-mcp.md Owner Q3.

- [ ] **eval/mobile-polar** (owner 2026-11-20: "facciamo direttamente le cose fatte bene" — NATIVE Polar support in the mobile app as a deliberate exception, Apple Watch later; ~~blocked until voice-conversation closes~~ — owner 20/11 ~10:30: write the eval/plan NOW (Opus, personal); build order decided after it; **design for future devices from day one** (owner 20/11): a device-agnostic BLE/sensor layer — device registry + pairing/connection lifecycle, a common timestamped sample model (`hr`, `rr`, `ecg`, `acc`, …), store-and-forward, the `sensor/*` protocol and the daemon tools all speak "sensor + channel", never "Polar"; the Polar SDK is ONE driver behind that interface, the standard BLE Heart Rate Service (0x180D) a second driver for any HR strap, so a new device = a new driver, not a redesign) — live data from the owner's Polar H10 while RUNNING OUTDOORS with only the phone (or the Watch, later) reaches a tentacle; first use: a hands-free voice coach with feat/voice-conversation.
  - **Phone (native, in the build):** official Polar BLE SDK — HR, RR (→ HRV), ECG 130 Hz, accelerometer 25–200 Hz, skin contact, battery; pairing UX in Settings; BLE-central (+ location for pace/route?) background modes, screen locked; on-phone live view (HR, zone written not only coloured — owner-colorblind, sparkline) that works OFFLINE; store-and-forward while the network drops, dedup on the daemon; phone-side reduction (e.g. ECG only on request) to save battery/cellular.
  - **To `serve`:** new `sensor/*`-style protocol surface (E2E relay); the daemon keeps a bounded recent window.
  - **Model side:** daemon tools (heart rate / HRV / zones over a window, ECG snapshot, derived respiration, cadence, movement — ectopic beats indicative, never diagnostic) as a `tool-toggles` group (e.g. `sensors`), off when no strap is paired; optional threshold wake-up of a turn (like a background-job end). Data reaches the model only through these tools, never auto-injected.
  - **Privacy:** health data → warning when the model is not local.
  - Parked, not dropped: a GENERIC package-declared phone-capabilities layer (`ble`/`location`/`motion`/`health` catalogue + per-package consent + declarative UI) — reconsider if a second sensor appears. Rejected for live use: HealthKit via Polar Flow, Polar AccessLink (post-session only).
  Open for the eval: Mac parity (no strap on the Mac), pods (sensor data stays on `serve`), battery budget, location in v1 or later, Watch path (the H10 accepts 2 BLE connections). Type: eval · Size: L (umbrella → S/M slices) · Blast: load-bearing (new protocol surface, background modes, health data) · Suited: Opus eval on main, fresh-context review.
- [ ] **eval/mobile-native-swiftui** (owner 2026-11-15, low priority) — could the iOS app be even smoother/more beautiful with native Swift? Stance: stay on React Native/Expo (native UIKit components already) and adopt SwiftUI only where it pays: (1) MEASURE first — the conversation with thousands of streamed rows on the owner's iPhone 12 Pro (frame drops, scroll, memory); (2) candidates: a high-performance virtualized (or native) transcript list, real system sheets/menus, iOS 26 materials (Liquid Glass) via Expo UI / a local Swift module, interactive sheet gestures; widgets/Live Activity are Swift anyway (task 18). A full Swift rewrite is out (Android lost, two codebases) unless the measurements say otherwise.

- [ ] **eval/repo-schedules** (owner 2026-11-22 ~22:20, idea only — «per ora lasciamo stare, solo una voce in todo») — schedules/cron versioned IN the repo, loaded by a tentacle at start (t0), later extended to workflows. Notes from the chat: a schedule = a workflow trigger (`on: cron …` in `workflows/`, one format/approval/run view; a plain prompt = 1-step workflow); runs only after the owner approves the file's content hash on the laptop (a repo file is untrusted input — never approvable from a pod; an edit/pull suspends it); one owner per project (the `serve` daemon, project lock) so it never fires twice — OWNER CONCERN (why parked): two agents in the same folder (two terminals / contexts) would both load and run the same crons; one new session per run; missed fires skipped + noted; model-made `schedule_create` wakes stay for session reminders. Could shape agent-workflows slice 10 (scheduled start). Type: eval · Size: — · Blast: load-bearing (unattended turns, §7 trust) · Suited: Opus.
- [ ] **eval/repo-git-triggers** (owner 2026-11-22 ~23:20, idea only) — start a workflow on a repo event (commit / merge / tag on a branch) via a trigger in its YAML (`on: { git: { branch: main, event: commit } }`, the run gets `{{inputs.sha}}`/branch/message). Notes from the chat: the project's `serve` is the single listener (watches `.git/refs` + `packed-refs`, not per-clone git hooks); an event may only START a workflow whose hash the owner already approved (a commit that edits the workflow file suspends it until re-approval); loop guard (ignore the run's own commits + max runs/hour); coalesce bursts (rebase/pull of 20 commits → one run on the last sha); remote events (GitHub push/PR) need a webhook through the relay — later. Shares the single-owner + hash-approval design with eval/repo-schedules; agent-workflows plan already lists «trigger su push git» under «Dopo». Type: eval · Size: — · Blast: load-bearing (unattended runs, §7 trust) · Suited: Opus.
- [ ] **eval/tui-workflow-editor** (owner 2026-11-22 ~23:15, idea only — «lascia solo una voce in todo, vedremo poi») — creating/editing workflows from the TUI (today: only YAML, written by the model or by hand; slice 6 gives run/view/approve). Options noted: a guided `/workflow new` (questions step by step) or a panel showing the graph with a per-step edit sheet like the iPhone. Mockups before any decision. Type: eval · Size: — · Blast: contained · Suited: Opus mockups.
- [ ] **feat/tui-mascot-anim** (PASS 21/11 21:37, ON HOLD by the owner) — animated tentacle in the TUI header; tentacle is hidden in the TUI (`fix/tui-mascot-hidden`) until the owner decides the Apple Terminal half-block issue. Branch kept, no worktree.
- [ ] **feat/tui-detach** (plan, owner rounds 1–3 answered, H0 probes done; not started; **29/11: to reconcile with eval/remote-access — owner: «il /detach … è simile»; there `/detach` may become the same hop to `tentacle daemon` without the relay hint, decided in that plan, not here**) — `/detach` returns the shell prompt like `/quit`, the TUI process goes headless. Doc on the branch.
- [ ] **feat/remote-control** (promoted from eval 18/11; plan on the branch, uncommitted doc edit in its worktree; not started).

## Open follow-ups (sub-items of done tasks)

Kept by the 2026-11-26 clean-up: open sub-items whose parent task is done.

- [ ] **Design 3 — background tap STILL OPEN**: needs the owner's phone `notify` log line after the next iOS build; then decide/fix.
- [ ] Follow-up (Opus round-3 LOWs, `docs/feat/subagent-tail-view.md` Review → Round 3 → Nits): a cancel with no text still says "cancelled" twice (the model's advice is shown); an empty report draws two blank rows; a spilled report keeps a blank row; a wrapped row can start with a space; a stop reason named like an `Object` member prints garbage (`Object.hasOwn`); Ctrl+O on a trail over the screen height loses its top (live check, maybe pre-existing). Type: fix · Size: S · Blast: contained.
- [ ] 🔵 **Later hardening:** Ed25519-signed `SHA256SUMS` verified by
  `update` (D3 deferred).
- [ ] 🔵 **Debt: no 64-char MCP tool-name warning in the TUI** (K2). It is
  printed only in `--plain` / one-shot mode (`cli/src/main.ts`, after
  `connectMcpServers`). The TUI connects MCP in the worker, which has no
  warning channel (a raw write would corrupt Ink, §7). Route it through
  the worker's MCP status (`McpStatusTracker` / `mcp/status`). Type: feat
  · Size: S · Blast: contained.
- [ ] **Hook model access (LLM-judge seam)** — hooks call a model
  through tentacle (unix-socket HTTP + per-invocation token), judge
  model from a laptop-side `hookModels` map, resolved and capped on the
  laptop; in a pod via a new daemon→client `model/complete` (keys never
  leave the laptop). Owner decisions M1–M8 open. **Eval:**
  `docs/eval/hook-model-access.md`. Type: eval → feat · Size: L (split
  A local / B pod+protocol) · Blast: load-bearing.
- [ ] 🔵 **Nit: re-check pending asks after a throwing send** — a client
  whose send throws in `emit` is dropped without `recheckAsks()` (needs a
  programming error; next attach/detach re-checks). Fix: one
  `recheckAsks()` after the fan-out loop (never inside: `settle` emits).
  Also optional: default `requestTimeoutMs` for requests to a pod.
  Type: fix · Size: S · Blast: contained.
- [ ] device check (from the e2e triage, unverified): on iOS 26 a rightward drag that starts on the hub-opacity track (not on the thumb) may be taken by the stack's content back-swipe and pop Settings — flow 33 hit it with Maestro's swipe; check with a finger, fix with a native gesture if real.

## Quarantined e2e flows

Each quarantined / known-bug flow needs its line here (`apps/mobile/test/e2e-gate.test.ts`).

- [ ] e2e flow `22-notify-approve` is quarantined: its injected notification response is read by DEV builds only (Owner Q7) and the gate runs the Release build; re-enable with a dev-build lane for the notify flows (or drive the action on a device).
- [ ] e2e flow `22-notify-deny` is quarantined: its injected notification response is read by DEV builds only (Owner Q7) and the gate runs the Release build; re-enable with a dev-build lane for the notify flows (or drive the action on a device).
- [ ] e2e flow `22-notify-reply` is quarantined: its injected notification response is read by DEV builds only (Owner Q7) and the gate runs the Release build; re-enable with a dev-build lane for the notify flows (or drive the action on a device).
- [ ] e2e flow `22-notify-forged` is quarantined: its injected notification response is read by DEV builds only (Owner Q7) and the gate runs the Release build; re-enable with a dev-build lane for the notify flows (or drive the action on a device).
- [ ] e2e flow `push-placeholder` is quarantined: Maestro does not see SpringBoard notification banners on the iOS 26 simulator (a plain `simctl push` banner was not found during a 20 s wait), so the banner step cannot be asserted; re-enable when Maestro can read banners (or assert the presentation another way).
- [ ] e2e flow `22-notify-render` is quarantined: Maestro does not see SpringBoard notification banners on the iOS 26 simulator (a plain `simctl push` banner was not found during a 20 s wait), so the banner step cannot be asserted; re-enable when Maestro can read banners (or assert the presentation another way).
- [ ] e2e flow `19-lock-unlock-button` is quarantined: on the simulator a resume auto-prompts Face ID over the Unlock button (by design) and a nomatch cannot be scripted, so the button cannot be driven; re-enable when a failed/cancelled evaluation can be scripted (or drive it on a device). Logic covered by `app-lock.test.ts`.
- [ ] e2e flow `90-perf-stream` is known-bug: the session screen janks under a fast stream on a long session — the AI-free perf gate of feat/mobile-ui-fluidity-s0 (merged; moved to docs/TODO-done.md by the 29/11 cleanup); cleared by the fluidity slices 1–7 (docs/eval/mobile-ui-fluidity.md).

## v0.1.0 stabilization review (in progress)

Full code review, hot-path → polish, to stabilize a v0.1.0. Findings recorded
here as we go; fixes applied in a batch at the end. Severity: 🔴 blocker ·
🟡 should-fix · 🔵 nit/hardening.

### Block 1 — core execution (agent loop, provider/SSE, exec, result-pipeline)

- [ ] 🔵 **Timing flake, not investigated:** `tui/test/queue.test.tsx` "a task
      typed while running is shown queued…" — a spinner-glyph regex timed out
      under full-suite load once (2026-10-23, task 4b's baseline on an
      unchanged tree, 2048/2/1); run alone `--rerun-each 5` → 15/15 green.
      Likely test-only (frame polling under CPU load); confirm before assuming.
      Found in: `docs/feat/send-now-b.md` (Execution, Baseline).
- [ ] 🟡 **Intermittent timeout, not investigated:** `agent/test/session-store.test.ts`
      "JsonSessionStore durability > drain() resolves only after in-flight and
      queued writes settle" timed out at 5 s once in 12 full runs (2026-10-20).
      Unknown whether test-only or a real `drain()` defect — investigate before
      assuming the former (session persistence path).
- [ ] 🔵 **Test residue:** a `HostedSession` from `cli/test/engine-runtime.test.ts` (was `pod-runtime.test.ts`)
      stays reachable from a root closure through its `SpyFakeCluster` fake after
      the file ends (heap snapshot, 2026-10-20). Test-scoped; tidy when touched.
- [ ] 🔵 **The replay ring is unbounded during a long permission suspension**
      (from `feat/permission-events` Review, 2026-10-20): the ring never evicts
      past the cut (`daemon/src/ring.ts`), and the cut cannot move while a turn
      waits on a permission — which now has no timeout. Updates emitted meanwhile
      (background-job exits, a sub-agent's progress before its ask) accumulate
      for as long as the suspension lasts. Bound them (e.g. coalesce
      `background_exit` past a budget) without unpinning the pending request.
- [ ] 🔵 **`BackgroundJobs.jobs` map is never reaped** (`exec/background.ts:78`):
      every finished job keeps its ≤256KB×2 buffers for the session's life. Reap
      old `exited`/`killed` jobs or cap the count.
- [ ] 🔵 **`exec()` buffers all stdout+stderr in RAM** (`host-execution.ts:103`)
      before the pipeline can spill — a multi-GB command can OOM (background jobs
      are capped; foreground exec is not). Consider a capture cap.
- [ ] 🔵 `spillLargeOutput` keeps the whole content inline *and* writes a file
      when `maxInlineChars < previewChars` (misconfig only; defaults are safe).
- [ ] 🔵 `exec` kills with SIGTERM only (no SIGKILL escalation on timeout); tool
      args are JSON-parsed twice (permission gate + registry). Both harmless.
      (still open 29/11: double parse `agent.ts:3661` + `tools/src/registry.ts:81`; the
      SIGTERM-only half is fixed — SIGKILL after grace, `host-execution.ts:424-441`.)
- [ ] 🟡 **Oversize / degenerate tool-call guard (anti-runaway).** A real
      incident (2026-10-16): the local model repetition-looped emitting `"` and
      produced an `fs_multi_edit` tool-call with **167,794-char arguments** →
      the upstream (llama.cpp) returned `500 "parse error col 167795"`, and that
      monster call **poisoned the session file** (had to remove messages 169/170
      by hand with `jq`). One degenerate model loop broke the whole session.
      **Guard, at the harness** (NOT the sampler — a DRY repetition penalty was
      tried and reverted because it breaks `fs_edit`'s verbatim reproduction of
      existing code): when a tool-call's assembled arguments exceed a sane cap
      (and/or show degenerate repetition — a short sequence repeated N× ), reject
      the call *before* executing or persisting it and return an actionable
      tool-error to the model so it can recover, instead of attempting the call
      and saving a corrupt turn. Lives in the tool-call parse/validate path
      (agent loop / provider SSE assembly where `tool_call` args accumulate).
      Precedent: the daemon already caps inbound RPC frames (`maxFrameBytes`,
      Block 4) — this is the analogous cap one layer up, on model output.
      Keeps normal editing untouched. Plan not yet written.
      (UNSURE 29/11: the session-poison half is closed — `repairHistory` swaps invalid
      arguments for a marker, `core/src/history-validity.ts:129`, merged 118fb8f; no
      argument-size cap exists in `agent/src` or `providers/src`.)

### Block 2 — tools (fs_*, shell, background, task/subagent)

- [ ] 🔵 `fs_read` with `offset` past EOF yields a backwards header
      (`lines 500-499 of 10`) + empty body; `shell` labels any `exit=124` as
      "killed/timed out" even when a command legitimately exits 124.

### Block 3 — permissions & agent support (gate, shell-prefix, compact, agent-defs)

- [ ] 🔵 Empty-prefix shell approval is dead/misleading: when `suggestShellPrefix`
      returns `""` (command is only `VAR=val`, bare `sudo`, or empty),
      `PermissionGate.remember` falls through to `grantedTools.add("shell")`, but
      `isRemembered` never consults `grantedTools` for shell — so a session
      approval silently doesn't stick (re-asks). Fails safe, but confusing.
- [ ] 🔵 `programTokens` strips leading `sudo` in both suggest and match, so
      approving `sudo systemctl restart` creates the rule `systemctl restart`
      (and a later non-sudo `systemctl restart` auto-runs, and vice versa).
- [ ] 🔵 `agent-defs.ts`: `parseFrontmatter` needs `\n---\n` → a CRLF file loses
      its frontmatter silently; `tools: foo` (bare string, no `[]`) falls through
      to `"all"` instead of a single-tool list — a footgun that over-grants.

### Block 4 — remote (transport `RpcPeer`, daemon ws-server/connection/host)

- [ ] 🟡 **Worker daemon swallows its own errors → TUI shows bare `RpcError:
      internal error`.** SEEN TWICE on 2026-10-16, both in the local (worker,
      no pod) TUI, both right after a `Read` tool result rendered in the TUI
      (second time: after reading `packages/agent/src/agent.ts`, a 434-line
      file). Chain: the worker's RPC request handler throws a NON-`RpcError`
      → `transport/peer.ts:209` converts it to the generic
      `InternalError(-32603, "internal error")` for the client AND calls
      `reportError` → `onError` — but `cli/src/worker.ts:92` builds its
      `Connection` with NO `onError`, so the real error is dropped and the TUI
      (client side) only ever sees the generic message. ROOT CAUSE UNKNOWN
      (no daemon-side log exists to look at). Suspect: a handler that throws on
      a large tool result / `session/update` payload (both crashes followed a
      big `Read`), or the client's inbound result validation
      (`peer.ts:258`, "invalid result for …") — but neither is confirmed.
      **Observability shipped (2026-10-16) — the error is no longer lost
      (root cause still OPEN):** the worker's `Connection` now wires `onError`
      → `logDaemonError` (`cli/daemon-log.ts`), appending the real message +
      **stack** to `<configDir>/logs/daemon-errors.log` (append-only, ISO
      timestamped; a FILE, not stdout, so it can't corrupt the TUI mid-session).
      AND, because the worker is a local/trusted peer, `Connection` is built
      with `exposeInternalErrors: true` (new `RpcPeerOptions`/`ConnectionOptions`
      flag): a non-`RpcError` handler throw now sends the REAL message (+ stack
      in `data`) to the client instead of the opaque "internal error", so the
      TUI line itself shows the actual cause. Default stays opaque — the remote
      `ws-server` path does NOT set the flag (no leak to untrusted clients).
      Tests: `transport/test/peer.test.ts` (expose on → real message+stack; off
      → generic), `cli/test/daemon-log.test.ts`.
      **When it recurs:** grab `~/.config/tentacle/logs/daemon-errors.log`
      (or the configured `configDir`) — it now has the stack — and/or screenshot
      the (now real) TUI error line, then diagnose. Still TODO: the same
      generic-conversion gap on `ws-server.ts:182` is intentionally left (remote
      = untrusted); a server-side error log there is a possible follow-up.
- [ ] 🟢 **Steering follow-ups (from `fix/steering-over-rpc` Review 2).**
      (a) The TUI removes ⏳ rows by COUNT, so a late `NoTurnRunning` reject
      (one round-trip after `turn_end`) can remove a row belonging to the
      NEXT turn's message (`tui/App.tsx`, reconciliation `.catch`). Cosmetic.
      A real fix needs an id per enqueue, which touches the `Agent` core.
      (b) On a reject the typed text is lost; only the notice remains. It
      could be restored into the input line. (c) Pre-existing, out of scope:
      Esc while the first `send` is still opening the session does not cancel
      the turn (`client/remote-session.ts`, the abort listener is attached
      after `openSession`).
      (UNSURE 29/11: (a) looks fixed — queued rows now carry an id, `tui/src/queued.ts:3`;
      (b) `restoreInput` exists, `useTurnDriver.ts:331`; (c) not re-checked.)

### Block 5 — config (resolve/load/schema)

Solid: key kept in memory only, provenance never carries the secret, precedence
clear, `.strict()` schema is deliberate. Minor notes only:

- [ ] 🔵 MCP server names (record keys) aren't charset-validated; a name
      containing `__` or odd characters could collide with / malform the
      `mcp__<server>__<tool>` tool-name convention. Validate the key shape.
- [ ] 🔵 `apiKeyCommand` failure surfaces `stderr` in the error — ensure a
      key-printing command can't leak the key there on a non-zero exit (low).

### Block 6 — TUI (App.tsx, state, render-lines, scroll, mouse, paste, run)

Reducer (`state.ts`), scroll math, mouse parsing, selection: clean and well-tested.
Findings are in the App glue and terminal lifecycle:

- [ ] 🔵 Live background-exit and `pushNotice` force `setScrollOffset(0)` (jump to
      tail) even when the user is scrolled up reading history — yanks them down.
- [ ] 🔵 `queued` (steering) list is unbounded: queueing many tasks grows the
      bottom area past the terminal height while running (viewport clamps at 3).
- [ ] 🔵 After the Block-1 ① fix, a cancelled turn just stops silently — consider
      a subtle `⎿ cancelled` notice so the user sees it was interrupted, not done.
- [ ] 🟡 **A dropped connection leaks the raw Bun socket error into the TUI.** A
      transport close mid-turn (candidate sources: the model-provider
      `fetch`/SSE stream, an MCP connection, or the local worker channel)
      surfaces verbatim as
      `⚠ Error: The socket connection was closed unexpectedly. For more
      information, pass verbose: true in the second argument to fetch()`
      because `App.tsx:326` does `failTurn(state, String(error))` with no
      mapping. Future iteration: catch transport/network close errors at the
      `session.send()` boundary and surface a clean "connection to the
      provider/daemon dropped — retry the turn?" notice instead of the raw
      message; decide on auto-retry / reconnect semantics. (Reported 2026-10-14
      in a local TUI session — **not** k8s/pod related.)

Daily-driver work (done 2026-10-14):

- [ ] 🔵 **TUI: mouse copy turns tabs into 4 spaces** (owner decision in
      the `fix/tui-diff-tabs` Review, 2026-10-25) — the selection copies the
      rendered rows (`App.tsx` `finishSelection` → `extractSelection`), and
      since that fix a tab is rendered as 4 spaces, so code copied from a
      Read/Bash/diff block loses its tabs (Makefile, Go). The model, the
      store and `/save` are unchanged. Owner: keep "copy what you see" for
      now; a faithful copy needs the source text kept next to each rendered
      row. S–M · contained.

- [ ] 🔵 **TUI: one helper for time-budgeted background work** (owner,
      2026-10-25) — in progress: `feat/tui-run-chunked`
      (`docs/feat/tui-run-chunked.md`) has the three callers moved onto
      `runChunked`; left open for the "measure other candidates" follow-up.
      The "slice into ≤ 6 ms chunks, yield with `setTimeout`,
      cancel by a generation token" loop was hand-written in `App.tsx` for the
      resize re-layout (~:535) and the long-history open (~:789,
      `WARM_THRESHOLD`), and `fix/tui-expand-latency` adds a third (idle warm
      of the other Ctrl+O layout). Extract one pure, tested helper (e.g.
      `runChunked(work, { budgetMs, isStale })`) and move the three callers
      onto it. Then measure other candidates before touching them: syntax
      highlighting of a very large Read, `/sessions` with many sessions.
      After `fix/tui-expand-latency` merges. Type: feat (refactor) · Size: S
      · Blast: contained · Suited: Sonnet executes, Opus reviews.

- [ ] **Default `maxIterations` = `-1` (unlimited), agent and sub-agents** (owner, 2026-10-25,
      from the `context-reset` plan questions) — today 16
      (`packages/config/src/defaults.ts:11`); the commented default in the
      generated config, docs and tests follow. Sub-agents' default too
      (50 → `-1`, `:18`; owner "si grazie"). Type: fix · Size: S · Blast: contained ·
      Suited: Sonnet executes, Opus reviews.

- [ ] 🔵 **TUI: a re-layout at the old width can wipe a fresh resize warm**
      (Review finding 1 of `fix/tui-expand-latency`, 2026-10-25; owner: separate
      task) — if a new item / notice / job exit lands while a resize warm is in
      flight (> 400 ms on a long session), the idle warm restarts at the OLD
      width (`App.tsx` ~:546 and the idle-warm effect ~:636-645) and the
      width-keyed `rowCache` entries just warmed are replaced: the first frame
      after the resize costs ~305 ms instead of ~0.4 ms on a 2.6 MB session.
      Pre-existing in kind on main (a keystroke during a resize). Fix idea:
      while a resize warm is in flight, gate every re-layout on the pending
      width, or key the cache on both widths. S · contained.

- [ ] **fix: engine architecture mismatch** (found live 2026-11-04): an amd64 image on arm64 podman runs the x64 binary under qemu → Bun MemoryExhaustion. Pull/create for the native platform, and refuse a mismatch before copying the binary. Type: fix · Size: S–M · Blast: cross-module.
- [ ] **feat/run-oneshot** (owner 2026-11-04, separate from run-prompt): one-shot streaming run in a container, non-TTY stdin (`--prompt -` without `--detach`). Type: feat · Size: M · Blast: cross-module. (stale? last touched 2026-11-05)
- [ ] **tui-light-theme-followups** (LOW, from its review round 3): (1) the timeout hand-over of a cut UTF-8 character (`carry`) has no repo test — a reviewer mutation survived; (2) after a seeded residue, hex keys typed first are dropped; (3) not live-checked: a terminal that never answers the OSC-11 query (mute), and `connect --resume` against a real `serve`. Type: fix · Size: S · Blast: contained.
- [ ] **fix/detached-autowake-followups** (LOW, from its two reviews, `docs/fix/detached-autowake.md`; R2-1..R2-3 moot: the wake cap was removed by fix/autowake-unbounded, merged e0a5798, owner 2026-11-06 "illimitato"): F6 a refused-wake streak keeps the relay alive (no model calls; accepted); F7 weak bounds `relay.test.ts:2530`, no mutation on R-W4; F8 `handedWakeRef` decision in `App.tsx:1221-1225` and the refusal predicate `relay.ts:403` → pure module. Live oddity: after the woken turn `ps`/log said `running 1 background job(s)` ~10 s with the job already exited. Type: fix · Size: S · Blast: cross-module. (stale? last touched never mentioned in git/docs)
- [ ] **serve-autowake-followups** (LOW, from its reviews + live check): (1) `connect` shows no `n background job(s) ended while you were away` notice on attach (live check 2026-11-07); (2) D6 not pinned with a client attached — no test for Esc/error then another exit while attached (move repro cases A, G into the daemon test); (3) the `connect.test.ts` no-second-waker pin misses a conditional seed (`unflushedExits() > 0 ? { wakePending: true } : {}` stays green; `capturingDial` reports none); (4) docs promise more than `connect` does; (5) stale "nobody attached" wording (`serve.ts:199`, `session-host.ts:182`, daemon test header/describe `:205`, CLI test header, doc title) and `SLOT_LOST_NOTICE` ("another device started a turn") wrong when the daemon's wake took the slot; (6) the tool-bound test is vacuous for the guard; (7) a wake that fails before its flush leaves the exit counted with no notice; (8) Esc pauses daemon wakes until a turn ends normally. Type: fix · Size: S · Blast: cross-module.
- [ ] **run-session-never-saved-stuck-readback** (LOW, owner Q4 2026-11-07, `docs/fix/run-session-never-saved.md` Context "Side finding"): a read-back lost on a link that keeps carrying the pod's `model/stream` traffic delays every later save until liveness (15 s of inbound quiet) replaces the link — saves are delayed, not lost. Separate fix; needs a lost frame on an otherwise healthy stream. Type: fix · Size: S–M · Blast: load-bearing (persistence/liveness).
- [ ] **tui-busy-after-docker-stop** (LOW, owner R3 2026-11-07, `docs/fix/run-session-never-saved.md` Review "Optional repro"): on 65a0f07 the in-process repro (`repro-h6.ts kill`) shows the turn never ends (`busy=true` > 20 s) after the pod link is gone; A/B with the fix disabled is the same, so not caused by that diff; may be a repro artifact. **Confirm on clean `main` first** (one run), then a separate fix/eval. A TUI stuck "busy" after `docker stop` would be user-visible.
- [ ] **remove-in-process** (owner 2026-11-07) — remove `--in-process` / `--no-worker` and the automatic fallback to the in-process path when the worker fails (`packages/cli/src/main.ts:1636-1674`): it is the only second session path (AGENTS §7 "TUI always over RPC") and every persistence/steering/hooks change has to be handled twice. A worker that fails to start → a clear error. After `feat/session-log-laptop-store`.
- [ ] **pod-turn-auto-continue** (owner 2026-11-07, live test of `feat/session-log`) — when a pod daemon dies mid-turn and the laptop recreates the session (reseed), the interrupted turn is NOT resumed: the agent waits for the user. Owner wants an automatic "continue" after the recreate — OPT-IN setting, default OFF, never under manual tool approval unless explicitly enabled (owner 2026-11-07), like the `serve` daemon does for suspended turns (`docs/feat/suspended-turn-resume.md`). Separate task, after `feat/session-log`; size/blast to be planned. Related: the silent turn end after a daemon kill (investigation `.tentacle/tmp/silent-turn-end/findings.md`) — the TUI must at least SAY the turn was interrupted.
- [ ] **fix/silent-turn-end** (S–M · cross-module · no protocol/format; owner 2026-11-07) — NOT a regression of `feat/session-log` (same on main): when a pod daemon dies mid-turn the client fails the turn and the TUI adds a ⚠ row, but the recreate's `history` activity (`client/src/remote-session.ts:1123`, applied in `drainHeld`, `tui/src/App.tsx:1427`) REPLACES the transcript and wipes that display-only row → the TUI goes silently idle. Fix in a pure module (keep/re-add the notice after the restored transcript). Owner-approved text: `⚠ Daemon lost: turn interrupted. Type to continue.` (no `RpcError:` prefix). Findings + in-process repro: `.tentacle/tmp/silent-turn-end/findings.md` (copy into the task doc). (stale? last touched 2026-11-07)
- [ ] **recreate-interrupted-marker** (LOW, owner 2026-11-07) — verify first: after a pod recreate mid-TOOL, is the cut call closed for the MODEL with an explanation (like `serve`'s "interrupted: the daemon restarted during this turn", `daemon/src/persisted-session.ts:516-556`)? Only matters when a tool was killed mid-execution (half-done side effects); if missing, a small load-bearing fix.
- [ ] **feat/session-settings-apply-followups** (LOW, round-2 review): R2-1 no test that re-served snapshot pages do not count as attach progress (mutation `attachMark = 0` stays green; code right by reading); R2-2 a hostile pod can stretch an attach to ~83 h with fabricated pages (finite, `SNAPSHOT_MAX_PAGES`); a failed sync after a session switch is told nowhere. Owner note: likely drop the W rule (container wins) for run/attach — then `// (container)` goes too; decide with project-config eval Q5–Q11. Type: fix · Size: S · Blast: cross-module. (stale? last touched never mentioned in git/docs)
- [ ] **write-tmpdir-followups** (LOW, from its review round 4 + accepted residuals): (1) `README.md:321` and `CHANGELOG.md` say an existing outside file is "never written in place" — too absolute under the shared-root race (the rename over a same-named outside file was not excluded, only never seen in 135k writes); (2) `host-execution.ts:454` would wrongly say "temp file left" on a Linux read-only mount (unverifiable on macOS); (3) accepted residual: on hosts shared with other users, a user controlling a dir on the path in `/tmp` can race a swap and leave hidden `.tt-*` files with our content elsewhere; (4) the dropped-entry notice fires once per `buildAgent` (once per `serve` session); (5) below ~46 columns the permission key-hint footer wraps (pre-existing). Type: fix · Size: S · Blast: contained.
- [ ] **feat/subagent-unknown-type-note** (owner 2026-11-08, rename review Q1): an `agent_task` whose `subagent_type` names no known type still runs on the default `general`, and its tool_result now says so in one line ("unknown type X, ran as general") so the model knows. Separate small task, after the subagent-live tasks. Type: feat · Size: S · Blast: contained. (stale? last touched 2026-11-08)
- [ ] **fix/detached-tui-sighup-kills-tool** (live check of models-map-pod, 2026-11-09, O3; not diagnosed): a SIGHUP to a TUI of a detached run seemed to interrupt the running turn's shell command (`sleep 40` → `exit=124 [killed …]`); AGENTS §7 says it must ONLY detach. First reproduce on main (could be the tool timeout instead). Owner 2026-11-09: repro allowed with the local docker and the DEFAULT config model (local qwen3.8, no cloud key). Type: fix · Size: S · Blast: load-bearing. (stale? last touched never mentioned in git/docs)
- [ ] **eval/task-board** (owner 2026-11-10: start NOW, in parallel): a PUBLIC board on tentacle.so (`/board`) of backlog / in-progress / merged / released tasks with pickup date, who works on it, merge commit, release version — FILTERED fields only (no descriptions; security bugs only after their fix), DERIVED from TODO/docs/git/tags (step A, site-only, S–M) + live events sent by the orchestrator's launchers (step B, M) — agents do nothing extra. Doc `docs/eval/task-board.md` (opus); owner questions Q1–Q7 open (step A runs locally on the recommendations meanwhile, nothing published). Type: eval · Size: — · Blast: contained (site only). OFFLINE since 2026-11-10 evening (owner: "rimuovi https://tentacle.so/board"): launchd unloaded, `/srv/tentacle.so/board` removed (backup `/root/tentacle-site-backup/board-dir.2026-11-10.tgz`), deploy key disabled (`authorized_keys.disabled` of user `board`), nav link removed; code kept in `.tentacle/site/board/`. (stale? last touched 2026-11-10)
- [ ] **feat/attachments** (owner 2026-11-12: attach PHOTOS from the TUI on the laptop first — drag a file into the terminal / paste a path / `/attach`; promoted from eval, [umbrella](docs/feat/attachments.md) §Promotion): sub-tasks in order 1 `attachments-core` **MERGED 9baa0ba 2026-11-12** (silent merge per owner rule: Opus review 1H 3M → fixed, Opus r2 PASS; main gate 7016/3/0; needs `bun install` after pull — providers/client gained a workspace dep) ([doc](docs/feat/attachments-core.md), M load-bearing, bump PROTOCOL_VERSION 23, new critical log entries `media_message`/`media_replace`) → 2a `attachments-upload` → 2b `attachments-prompt` ([doc](docs/feat/attachments-prompt.md), M load-bearing, plan APPROVED by night delegation 2026-11-12, no protocol bump) → 3a `attachments-tui-detect` (may run in parallel) → **3b `attachments-tui` = the owner's goal** → 4 `attachments-durable` → 5 clipboard image paste → 6 **client downscale/resize** (owner: images up to 15 MB, no resize for now — resize later here). Owner: attachments sub-tasks merge WITHOUT asking after Opus PASS + green gate. Type: feat · Size: L (split) · Blast: load-bearing.
- [ ] **eval/attachments-audio-video** (owner 2026-11-13): the mobile app must support attachments — photos/camera in mobile task 13 (compose) via `attachment/put`, image rows in task 12 (transcript) — AND audio/video files. Audio/video is new scope beyond images: which providers/models take audio or video input, a transcription fallback for models that do not, size caps and chunked upload limits, where `serve`/pods store them (durable like attachments-durable), how the TUI and the phone show them. Bonus (owner 13/11): general tentacle support for live VIDEO STREAMS (e.g. a camera or screen stream the model watches, in the TUI and on the phone) — evaluate feasibility (which models take streaming video, frame sampling vs native streams, bandwidth over the E2E channel, cost) as a separate section; may become its own task. Decide here before any code; then promote to feat. Type: eval · Size: — · Blast: load-bearing (protocol, persistence) · Suited: Opus.
- [ ] **eval/binary-frames** — **OWNER VERDICT 20/11: all recs, Q2 = clean break (binary-only, app unpublished); next slice BF2 `feat/noise-binary-carrier` after the current queue** — (owner 2026-11-13: "ogni efficientamento è da perseguire") (owner 2026-11-20: QUEUED — Opus eval on condo after fix/inject-bin-dir-probe): the wire is JSON-RPC TEXT; image bytes travel base64 inside `attachment/put` (256 KiB chunk = 349 528 chars, `protocol/src/attachment-upload.ts:28`) — +33% bytes plus JSON encode/parse and a string copy per chunk, on every hop (laptop→daemon, pod tunnel, Noise E2E channel to the phone). Evaluate a pure-binary path for blobs (and later audio/video/streams, see eval/attachments-audio-video): binary frames next to JSON-RPC on each `DuplexChannel` (WebSocket binary frames, stdio/k8s-exec/docker byte streams with a length-prefixed framing, Noise frames are already bytes), how a request references its binary payload, back-pressure, version negotiation (protocol bump rules §7), Hermes support on the phone; measure before/after (bytes on the wire, CPU, latency for a 15 MB image). Type: eval · Size: — · Blast: load-bearing (transport, protocol) · Suited: Opus.
- [ ] **eval/session-tree** (owner 2026-11-09: FIRST thing after the sub-agent tasks 6b → 8 → 7 → 9 — and, owner 2026-11-10, after the 3 explore-loop tasks — before `feat/logs-cmd`): should the session log become a TREE (each entry has `id` + `parentId`, a moving "current leaf"; branch from any earlier message, the old branch stays in the same file), as pi does (`/tree`, `/fork`; verify pi's format first)? Candidates it could subsume cleanly: `clear-fork-history` (the old chat becomes a branch, not a separate session), superseded history of compaction/`context_reset` (`sessions.keepSuperseded`), rewind/retry from a message, a summary of an abandoned branch, and possibly the §7 rewrite machinery (atomic segment rewrite, set-aside files, "append only what the file lacks") if the log becomes append-only. Costs to weigh: on-disk format change (`schemaVersion` bump, old logs), a file that never shrinks (load time, leaf index), two writers (laptop + `serve` daemon) appending to one tree, `session/log` reads over the wire, sub-agent markers. Type: eval · Size: — · Blast: load-bearing (persistence, §7). Doc `docs/eval/session-tree.md` (opus 2026-11-10: recommends B + "rewind carries its lesson", no format change; owner questions Q1–Q10 open). (stale? last touched 2026-11-10)
- [ ] **fix/detach-open-items** (owner 2026-11-09: right AFTER `eval/session-tree`, before `eval/parallel-tasks`): DeepSeek read-only triage on main 34aab38 of the detach-live candidates + `fix/detached-autowake-followups` (repros were in `.tentacle/tmp/detach-triage/`, gitignored — re-derive). FIXED: footer `↑0 ↓0 · ctx 0%` after attach (e506a1e + 7ee6dc2); `attach` without `--profile` (`main.test.ts` "round 10 / owner A"). OPEN, to group into tasks when planned: (3) Enter typed for `/quit` approves a permission ask that just opened — no age guard, `permission-reply.ts:118`, every key routed to the dialog `App.tsx:2534` (S · contained; safety-relevant, first); (4) `MultiEdit` ask shows `—` — no `fs_multi_edit` case in `describeToolCall` `agent/src/permission-gate.ts:36-64` (S · contained); (5) `[resume] … — (empty)` after exit — the pre-mount line is suppressed only for `live:true` `cli/src/tui-sessions.ts:121-128`, and the title comes from the first non-note user message only `agent/src/session-store.ts:73-80` (S · contained); (9d) `ps` says `1 background job(s) running` ~30 s after the job exited — `job_exit` never clears `jobs`, only the 30 s poll does `cli/src/relay-state.ts:112-113,150-151` (S · contained); (7) `dispose()` takes no `seal` → false `not saved` line, `cli/src/local-runtime.ts:785-791` vs `:797,:861` (S · load-bearing); (2) `thinking…` timer starts at attach — turn start time not on the wire (`TurnStartSchema` / `SnapshotTurnSchema`), `App.tsx:1539` (M · cross-module, protocol field); (8) a TUI closing during ITS model call cancels the turn for the other TUI — `daemon/src/connection.ts:147-153`, no re-routing of an in-flight call (M–L · load-bearing); (9a) F6 refused-wake streak re-arms the relay's idle deadline forever `relay-state.ts:107-113` (S · contained, accepted debt); (9b) F7 weak test bounds `relay.test.ts:2763`, R-W4 no mutation (test debt); (9c) F8 `handedWakeRef` in `App.tsx` and the refusal predicate in `relay.ts:408` → pure modules (S · cross-module). O3 (`fix/detached-tui-sighup-kills-tool`) stays its own entry (needs docker + real keys). (stale? last touched 2026-11-14)
- [ ] **eval/parallel-tasks** (owner 2026-11-09, after `fix/detach-open-items`): relax "one code task at a time" (AGENTS.md §10; today the owner allows 2 with disjoint files) to 3–4 parallel tasks, even on shared files. Pieces: (1) a small merge queue run by the orchestrator — before each merge, rebase the branch on the current `main` and re-run the full gate on the result (catches semantic conflicts git cannot see); the second to merge resolves the conflict; (2) remove hotspots: `TODO.md` and the changelog as per-task fragments (changesets/towncrier style), `PROTOCOL_VERSION` bumped at merge time only ([doc](docs/feat/protocol-version-at-merge.md); done, pending merge), the `App.tsx` key handler extracted (known §7 debt); (3) optionally run only affected tests during iteration. Changing §10 is a rule change → its own `feat` with Review (§10 carve-out (c)). Type: eval · Size: — · Blast: cross-module (process). (stale? last touched 2026-11-13)
- [ ] **eval/multi-model-council** (written 2026-11-08, committed 2026-11-11; [doc](docs/eval/multi-model-council.md)): the smallest architecture that lets several configured models deliberate on one decision with the user, inside the single session path and the §7 invariants — orchestration over the sub-agent runner, a new kind of session, or an external tool. Analysis + proposed 8-task split done; owner questions Q1–Q11 open. Not scheduled. Type: eval · Size: L overall (split) · Blast: load-bearing where marked. (stale? last touched 2026-11-11)
- [ ] **feat/config-show** (owner 2026-11-08, `docs/eval/config-cli.md`, task 5/5): `tentacle config show [key] --origin`: the effective value and where it comes from. Type: feat · Size: M · Blast: cross-module. (stale? last touched 2026-11-08)
- [ ] **attach-unflushed-exits-followups** (LOW, from its reviews): (1) multi-session seed — a session opened later in the same TUI (`/sessions` switch) is not seeded (owner 2026-11-06: follow-up); (2) T-TUI-6b does not exercise the round-3 deferral guard; (3) late-`open` ordering vs the deferred wake untested (`remote-session.ts:1118`); (4) the deferred `setTimeout` can fire `runRef` after an unmount in the same tick (pre-existing `wakeIfPending` pattern); (5) residual race: a count-seeded TUI B whose continuation lands after A's wake turn ended starts an empty turn (needs a daemon-side "nothing unflushed" refusal). Type: fix · Size: S · Blast: contained.
- [ ] **fix/tool-output-location-followups** (LOW, round-2 review, `docs/fix/tool-output-location.md`): (3) on a case-insensitive FS (default APFS) session ids `AB`/`ab` share one spill dir; (4) a swept spill name can be reused by a server that reuses call ids (old banner then reads new content); (5) `HOME=/w`, `cwd=/w/sub` still writes into `/w/.cache` (Q1 only checks root-inside-cwd); (6) tests using the real `toolOutputStore()` (`serve-persistence.test.ts:419,439`) reach the real `$TMPDIR/tentacle-<uid>/tool-output`, outside the test env guard; two `agent-spill-sink` tests leave `project` in tmp. Type: fix · Size: S · Blast: contained. (stale? last touched never mentioned in git/docs)
- [ ] **feat/parallel-agents follow-ups** (task 7 review, 2026-11-06) — items (1) and (3) DONE in fix/parallel-agents-followups, merged 40d86c0 (cells-width rows; `[agents]` prefix, live one-shot shows `[agents] sub-agents capped at 1 at once…`); only the live `-np 2` checklist remains: (1) `tui/src/permission-ui.ts:81` (and `PermissionPrompt.tsx:11-13` `truncate`) cut by UTF-16 length, not cells — a CJK / wide label makes the dialog one row taller than `permissionPromptRows` says; one width-aware helper (string-width, like `cells.ts`). (3) `cli/src/wiring.ts:294` logs `sub-agents capped at N at once…` through `options.log`, which `main.ts` prefixes with `[hook]`: give it its own prefix. (5) DONE in fix/tool-output-location (exclusive-create spills). **Live, not yet run:** fan-out with a server at `-np 2`+ (N=1 vs N=3 timing, `subagents.execution: parallel` vs `sequential`, the permission prompt naming the child, Esc on one child / the parent). Type: fix · Size: S · Blast: contained.
- [ ] **feat/pod-laptop-only-notice** (owner 2026-11-05, config-carry Q5): when a session runs in a pod/container, the laptop says once which of ITS setup does not apply there — `hooks`, `mcpServers`, `PROMPT.md`, `agents/` — like the existing packages line (`main.ts:641-646`; `docs/container-config-sources.md` §3.3, eval project-config rule 10). Right after feat/config-carry. Then an owner discussion: what more can be carried into the pod/container (eval project-config Q9 MCP, skills, sub-agent defs). Type: feat · Size: S · Blast: contained. (stale? last touched 2026-11-05)

### Block 8 — cross-cutting audit (2026-10-17, each verified by a fresh-context sub-agent repro)

- [ ] 🟡 **Pod `--model-proxy` batch fallback waits for the laptop's generation
      to finish after a cancel.** Split off the item above (FIXED, merged to
      main 2026-10-19): the loop fix stops the *actions*, but a
      mixed-version (old-laptop, batch-only) pod still waits for the laptop's
      generation to complete. Low priority — race `send` against the signal in
      `packages/daemon/src/proxy-model.ts:~183`.
- [ ] 🟡 **Remote `/compact` failure shows an opaque `internal error`** (worker
      surfaces the real `CompactError` via `exposeInternalErrors`, but a remote
      `connect` omits the flag — `ws-server.ts:182-187` — so the client gets
      `RpcError: internal error` and the TUI prints `Compact failed: internal
      error`). Correct (history is safe) but unhelpful; fix = a dedicated
      additive `DomainErrorCode` (e.g. `EmptySummary`) mapped to an `RpcError`
      so the message crosses the wire without leaking internals (protocol
      version stays 1). Second review pass, Finding 4, of
      `docs/fix/compact-empty-summary-wipe.md`. Type: feat · Size: S ·
      Blast: cross-module.
- [ ] 🔵 **TUI: close a turn's still-running tool calls when the turn fails**
      (Review of `feat/tui-tool-blink`, 2026-10-30; owner: separate task) — after
      a failed turn a tool call stays `running` in the session state (seen as a
      bullet blinking forever, `App.tsx` ~:701); `feat/tui-tool-blink` only gates
      the blink on the turn running. Close them in the reducer (as cancelled /
      failed) when the turn ends without their result. Type: fix · Size: S ·
      Blast: cross-module · Suited: Sonnet executes, Opus reviews.
- [ ] 🔵 **k8s: recover the real exit code of a failed exec** (Review of
      `feat/detached-runs` S1 fix round 2, finding 3, 2026-10-30; owner: not in
      S1) — `packages/k8s` `exec-run.ts:99-102` maps every `Failure` status to
      exit 1 but keeps `details.causes[0].message`, which on `NonZeroExitCode`
      is likely the numeric code (unverified: no fake pins it, no cluster
      here). If so, a killed `residentGuard` probe (137) on k8s could refuse
      like docker instead of landing on `none`. Verify on kind first. Type: fix
      · Size: S · Blast: contained · Suited: Sonnet executes, Opus reviews.
- [ ] 🟡 **Worker death after handshake hangs the TUI forever** (Bun fires
      `close`; nobody listens). CONFIRMED. **Eval:** `docs/eval/worker-crash-hang.md`.
      Type: eval · Size: S · Blast: contained.
- [ ] 🔵 **Oversize (8–16 MiB) frame on `connect` hangs the request** (null-id
      error can't be correlated). PARTIALLY CONFIRMED (the `--resume` trigger was
      wrong). **Eval:** `docs/eval/oversize-frame-hang.md`. Type: eval · Size: S ·
      Blast: cross-module.
- [ ] 🟢 **Graceful shutdown for background jobs** (follow-up of
      `fix/background-process-groups`). On the worker path, and in practice on
      stdio/ws `serve`, tentacle's exit kills job groups with SIGKILL only — no
      TERM grace (dev servers may leave sockets/temp files). Fix: a `shutdown`
      handshake (worker runs `Connection.close()` → `dispose()`, acks, bounded
      by a timeout) and an awaited grace before `process.exit`; the exit net
      stays the fallback. Likely folded into the v2 `session-registry` child.
      See Notes/debt in `docs/fix/background-process-groups.md`.
      Type: feat · Size: S–M · Blast: load-bearing.

### Block 10 — remote execution model (pod mode: what runs where; 2026-10-17, measured on OCP)

Umbrella and order: `docs/eval/remote-execution-model.md` (proposes a new §7
invariant: "compute next to the code, identity with the user; a pod is not
trusted"). Do them in order. `docs/fix/steering-over-rpc.md` goes right after 1.

- [ ] 🟡 **2. A large payload blocks every other message on the channel** (5 MB
      → ~4 s head-of-line; an end-to-end window W=2×256 KB bounds it to ~0.25 s).
      **Eval:** `docs/eval/rpc-flow-control.md`. Needs 1. Type: eval → feat ·
      Size: M–L · Blast: load-bearing.
- [ ] 🟡 **3. `runOn: "client"` — laptop MCP servers usable by the pod daemon**
      (push `tools/register`, `tool/call`, laptop-side gate). **Eval:**
      `docs/eval/mcp-client-tools.md`. Needs 1 (hard), 2 (soft), §7 invariant.
      Type: eval → feat · Size: L · Blast: load-bearing.
- [ ] 🟡 **4. `runOn: "daemon"` — workspace MCP servers started in the pod**
      (placeholder-only secrets, process-group dispose). **Eval:**
      `docs/eval/mcp-daemon-servers.md`. Type: eval → feat · Size: M · Blast:
      load-bearing.

### `/mcp` follow-ups (from `docs/feat/mcp-status.md` Review, 2026-10-21)

- [ ] 🔵 **A command notice that lands mid-reply splits the reply.** The display
      no longer merges them, and `/copy` skips notices. But `/save` still emits
      the two halves as separate `## Assistant` blocks, and a notice inside an
      open code fence leaves the fence broken in the live view. Options: hold an
      async notice until the reply's text ends, or insert it before the item
      that is still streaming. Display/export only, never persisted.
      Type: fix · Size: S · Blast: contained.
- [ ] 🔵 **`/mcp` polish.**
      - ~~No "probing…" placeholder during the ≤2 s probe.~~ Done by
        `feat/mcp-tools-panel`.
      - The tool list includes tools skipped for a name clash at register time.
      - The `methods.ts:1-6` header says the peer validates `result` before
        replying. Only the receiver validates (`peer.ts:436-444`).
      - ~~With the panel open, a paste or a lone typed `[` still lands in the
        hidden input.~~ Done by `feat/skills-panel` (bracketed paste, its
        timeout flush, a held `[`, and a late Ctrl+V clipboard read).
      Type: feat · Size: S · Blast: contained.

### Block 11 — new capabilities under evaluation (2026-10-19)

- [ ] **Tentacle is not usable from ACP editors (Zed)**: our wire is
      ACP-shaped but not ACP-compatible, and there is no `tentacle acp`. Proposal:
      an adapter frontend over `createLocalRuntime` (no wire change).
      **Eval:** `docs/eval/acp-adapter.md`. Type: eval → feat · Size: M (v1) ·
      Blast: load-bearing.
- [ ] **Sub-agent in an ephemeral Kubernetes pod** (opt-in, e.g. `runOn: "pod"`
      on `agent_task`). Open decisions D1–D8; D1 (what code the pod works on) is
      unanswered. **Eval:** `docs/eval/subagent-in-pod.md`. Type: eval → feat ·
      Size: M–L · Blast: load-bearing.

- [ ] **Sessions re-attach** (parent eval `docs/eval/session-reattach.md`) — core DONE 2026-10-20 (closed in the 29/11 audit, `docs/TODO-done.md`); still open children: `docs/eval/session-handoff.md` (continue a `serve` session from another device), `docs/eval/mobile-app.md` (the mobile app, in progress), `docs/fix/reaper-gc-flaky-test.md` (deferred, low).

      - [ ] **skills-subagent** (`agent_task{skill}`: the parent passes the name,
        the sub-agent loads it before its first round) — eval written 2026-10-21,
        owner decisions Q1–Q8 open: `docs/eval/skills-subagent.md`. Type: eval →
        feat · Size: S–M · Blast: load-bearing (model-facing schema).


- [ ] 🔵 **`/save` still exports the model's spill banner** (Review of
      `tui-spill-note`, 2026-10-25) — the export writes the raw tool content
      (`[large … output: …]` + preview); it could use the structured `spill`
      field like the TUI does. Decide whether an export should show what the
      model saw (today) or the user-facing note. S · contained.
- [ ] 🔵 **TUI: Fn+Delete (forward delete) deletes BACKWARD** (found in the
      `fix/tui-input-wrap-cursor` Review round 2, 2026-10-25; pre-existing) —
      Ink 5.0.1 reports `\x1b[3~` (Fn+Delete) like `\x7f` (Backspace), so the
      prompt deletes the character before the cursor; Alt+Fn+Delete
      (`\x1b[3;3~`) deletes the previous word instead of the next. Needs the
      raw sequence (Ink's `useInput` does not expose it) — check
      `docs/library-bugs.md` and Ink's parser first. S · contained.
- [ ] **The model cannot ask the user a structured question** (owner, 2026-10-30):
      today it can only ask in plain text, which ends the turn. Proposal: an
      `ask_user` tool — one call carries 1–4 questions (short header, 2–4
      options with a description each, recommended first, single or multi
      choice, always a free-text "Other"); the TUI shows a form (one tab per
      question, ←/→ between questions, ↑/↓ choose, space toggles a multi choice,
      Enter confirm, Esc cancel, summary before send); the answers return as
      the tool result and the turn goes on. The tool description + system
      prompt teach when to use it (blocking decisions only; in planning, bundle
      independent questions into one form; always recommend; never ask what the
      model can verify itself). No one to answer (detached run, one-shot, a
      client that did not declare it) → immediate fallback result "no user:
      proceed with the recommended options and state your assumptions"
      (AGENTS §7 *blocking* update: declared + fallback). **Disableable, like
      every other tool, default enabled** — there is no per-tool disable today
      (`config/src/schema.ts` `tools` holds only output options), so the eval
      also decides a generic one (e.g. `tools.disabled: [names]`, per profile).
      Split: (1) tool + protocol + fallback + disable switch, (2) TUI form,
      (3) mobile app. Ties in with detach (a detached run takes the fallback).
      **Eval:** to write (`docs/eval/ask-user-tool.md`), after detach.
      Type: eval → feat · Size: L → split · Blast: load-bearing.

### Block 9 — open legacy plans (moved out of `docs/` root, 2026-10-17)

Pre-§10 docs with no TODO entry until now; not sized yet (size them when picked up).

- [ ] **Self-deleting injected binary on `attach`** (leave-no-trace on a
      user-owned pod). **Eval:** `docs/eval/pod-ephemeral-binary.md`. Type: eval.
- [ ] **React 18 → 19 + Ink 5 → 8** (want-driven, retires two workarounds).
      **Eval:** `docs/eval/react-19-migration.md`. Type: eval.

## Roadmap (ordered)

- [ ] **feat/tui-btw** (owner 2026-11-20: "magari domani ci lavoriamo"; after the
  stabilization week unless the owner makes an exception) — `/btw <question>` in
  the TUI: a side question answered from the current conversation WHILE a turn
  runs, never added to the session history. Shape (to verify in the plan): new
  request method `session/side_question` (added method: no `PROTOCOL_VERSION`
  bump) → daemon takes a snapshot of the session messages, ONE model call with
  no tools, streams the answer back (pods: through `ProxyModelProvider`, key
  stays on the laptop); TUI slash command + a dismissable answer panel, its
  state in a pure module. Concurrent with `session/prompt` (peer dispatch is
  concurrent by design). Not persisted. Phone parity (mobile `/btw`) = a
  separate sub-task. Was parked by option A in `docs/eval/subagent-live.md:76`
  — owner wants it anyway. Estimate ~half a day (Opus plan → DeepSeek exec →
  different-family review). Type: feat · Size: M · Blast: cross-module ·
  Suited: DeepSeek exec, Opus plan + review.

> **Owner queue (2026-10-25, updated 2026-10-26), next code tasks in this order:**
> 3. `context-reset` (`docs/eval/context-reset.md`; re-planned 2026-10-26,
>    3 branches; owner answered CR-Q1/CR-Q2; takes record v8 if it needs one) —
>    slice 1 `feat/context-reset-refresh` DONE, merged `e58d8bf`; slice 2
>    `feat/context-reset-barrier` DONE (protocol v12), merged `031cb52`; slice 3
>    `feat/context-reset` DONE, merged `5fe4d20` (review MERGE; F1 `/compact`
>    resets the `model_request` hook baseline; `[context]` diagnostics). DEBT
>    (slice-2 review F1, owner 2026-10-26): after a `serve` crash right after
>    the barrier, a reloaded send-now answers the restart prompt while in
>    memory it is refused — mark the reset head in the record at the NEXT
>    record bump (permission-reply's v8). Unverified: a real reset under pod
>    `run`/`attach` and across a `serve` restart.
> 4b. **Detached runs** (**S1 `pod-daemon-resident` DONE, merged `9f17376` 2026-10-30, no tag**; **S2 `detached-relay` DONE, merged `e7620d7` 2026-10-31** (live 17/20, items 3, 8, 17 carried to S2b); **S2b + S4 `detached-relay-lifecycle` DONE, merged `4f0fc2f` 2026-10-31**; **S3 `detached-handover` DONE, merged `9ec10d1` 2026-10-31** ([task doc](docs/feat/detached-handover.md); fresh Opus Review + Opus fix + DeepSeek fix; live items 27–57 in the S2b checklist), then the owner's one hand-run live checklist; S5 `/detach` + `adopt` left;  release with protocol 14 after S3 — task doc [`docs/feat/detached-runs.md`](docs/feat/detached-runs.md)) (owner 2026-10-27, draft — eval [`docs/eval/detached-runs.md`](docs/eval/detached-runs.md) written, DR-1…DR-9 DECIDED by the owner 2026-10-27; still to verify: k8s exec survival; AFTER docker E). Leave a `run` working with no TUI and re-attach later. The model stays on the laptop (AGENTS §7), so a detached run needs a LAPTOP-SIDE background relay (keeps the `model/stream` proxy + the single permission broker + session persistence alive without Ink); it stops if the Mac sleeps/powers off.
>    - CLI: `tentacle run --detach` — open question: only in one-shot mode (prompt given on the command line) or also as "start interactive, detach later"? + `--auto-accept[=true|false]` to launch detached with auto-accept on (explicit opt-in; a detached run with auto-accept off would stall on the first permission — say so in the message).
>    - TUI: `/detach` — leaves the session running in the background relay and exits the TUI cleanly (pod/container kept). Requirement (owner 2026-11-06): after `/detach` the relay's auto-wake (fix/detached-autowake + fix/autowake-unbounded) must work on the handed-over session — pin it with a test.
>    - Re-attach: `tentacle attach <name>` (slice E resolves engine/location) reconnects the TUI to the relay; `tentacle ps` shows a DETACHED/ATTACHED state + last activity.
>    - To decide: relay lifetime (until the turn ends? until `rm`?), where its logs go (never the terminal), notifications on finish (mobile app task 17 later), what `--keep=false` means for a detached run (delete when the relay ends).
> 4g. **Order agreed with the owner (2026-11-01):** (1) close detach — `fix/detach-live` (fix round, live re-run incl. owner item 12), release (protocol 14), S5 `/detach`, then the attach/detach/quit cases document (Italian, from the as-built code); (1b) `feat/resume-after-model-loss` (also **Q-N1**: a turn that fails before its first event must still be read back and saved on the laptop — today it is not, and a keep=true run then shows no `not saved`; the F6 test in `relay.test.ts` pins today's behaviour; owner 2026-11-02, after the lid live test: a model stream lost mid-reply — e.g. laptop sleep — pauses the turn, waits for the network (bounded), then continues keeping the partial text, no duplicates, with a visible "connection lost … resumed" note; the cut-and-show path of fix/detach-live round 10 stays the fallback); (2) `permission-reply` (item 6) together with **attachments sub-task 1** `feat/attachments-history` (`docs/eval/attachments.md`, plan of 2026-10-19 to refresh against today's main) — both bump the session record, so one bump or back-to-back; (2b) parallel execution tasks 5 `feat/round-groups-persistence` → 6 `feat/parallel-tools` → 7 `feat/parallel-agents` (owner 2026-11-02: right after permission-reply; 5 also bumps the session record, coordinate with (2)); (3) attachments sub-tasks 2–4 (store, prompt block, TUI paste/path); (4) mobile app task 9 onward. In parallel (disjoint files): mobile task 8 `feat/e2e-channel` (in review), UI mockups approved (`docs/eval/mobile-app.md`). App attachments stay after v1 (decision 11).
> 4d. **Docker live-test bugs** (owner's first `run --engine docker`, 2026-10-27; fix task `fix/pod-binary-staleness`, S–M): (1) a STALE prebuilt pod binary in `<configDir>/bin/tentacle-<target>` (22 Oct) was injected silently — every build says `0.1.0`, so neither `run` nor `attach`'s replace-older-tentacle notices; the old daemon died on `unknown option --context-window` → compare a build id (content hash / commit) not the version string; (2) that daemon stderr never reached the user: only `[container] failed: connection closed` (AGENTS §7 says buffered daemon stderr is flushed on the pre-mount failure path — it was not); (3) the `kept <name> — resume with …` line is printed TWICE — on failure AND on a normal Ctrl+C exit of `run` (owner repro: `tentacle run --engine docker --image node:22`, then Ctrl+C).
> 4e. **`ps`/`rm` follow-ups** (slice E review, 2026-10-27; S): (1) same name on the same engine in two locations (two k8s contexts/namespaces) → `rm` cannot pick one and wrongly suggests `--engine`; add `--context`/`--namespace` filters and print the exact command to re-run (`kept.ts:325`, `kept-cmd.ts:160`); (2) re-attaching to an indexed k8s cluster uses today's `TENTACLE_K8S_TOKEN`, possibly another cluster's (`engine-select.ts` `buildEngineHost`); (3) nit: no uid check between label re-read and delete (`kept-cmd.ts:210-215`); (4) OWNER QUESTION (recommend yes): should `ps` also scan local docker/podman for kept containers missing from the index (created before E or on another machine)?
> 4f. **CI on every push** (owner 2026-10-27; S): `.github/workflows/build.yml` runs only on `v*` tags, so nothing runs `bun run check` on push/PR — add a workflow (install with `--filter '!@tentacle/mobile'`, the three opt-in skips stay skipped), then add a "build passing" badge to the README. (still open 29/11: the workflow exists — `.github/workflows/test.yml` runs on push to main + PRs — but README.md has no test badge.)
> 4. `docker-runtime` (slice A `feat/docker-engine-client` DONE, merged `116d45f`; A2 `feat/docker-ssh-dialer` DONE, merged `1168217`; B `feat/docker-engine-seam` DONE (EngineHost); C `feat/docker-engine-cli` DONE (merged today: `--engine`, `engine:` user config/profiles/`TENTACLE_ENGINE`, podman socket, `--keep[=true|false]` + `keep:` config, DEFAULT TRUE (owner 2026-10-27)), then D `feat/docker-workspace-mount` (cwd bind-mount, masks, y/N gate, labels for E — DONE 2026-10-27, merged (commit `6d1fa2c`; 3 review rounds, case-insensitive file-mask refusal verified live); follow-up: a copy/sync workspace for a remote engine, owner M3), then E `tentacle ps` / `tentacle rm <name>` for kept containers/pods (owner 2026-10-27) — E `feat/engine-ps-rm` DONE 2026-10-27, merged (commit `904a6e9`; review MERGE, live-tested ps/rm on Docker Desktop) (laptop index, one file per workload; `attach <name>` resolves), awaiting the mandatory fresh-context Review ([`docs/feat/engine-ps-rm.md`](docs/feat/engine-ps-rm.md))) — `run`/`attach --engine kubernetes|docker|podman`, default configurable (owner 2026-10-26) (`docs/eval/docker-runtime.md`,
>    owner answers 2026-10-26; promote to `feat/` when picked; slices A
>    `packages/docker`, B neutral `SandboxHost` seam, `ssh://` dial-stdio, C CLI/docs);
   - FUSE name-filter for hidden files on case-insensitive filesystems (agent non-root; removes the refuse rule) — [`docs/feat/docker-workspace-mount.md`](docs/feat/docker-workspace-mount.md) (fix round 2).
> 5. default `maxIterations` = `-1` (agent and sub-agents);

- [ ] **AGENTS.md auto-load — folder-trust gate** (follow-up to the above): v1
      loads a discovered repo's `AGENTS.md` into the prompt UNCONDITIONALLY — a
      prompt-injection surface if tentacle is launched in an untrusted/cloned repo
      (that file becomes instructions for a shell+`fs_edit` agent). The `.git`
      boundary stops *parent*-repo inheritance but not a malicious repo-root file.
      Add a first-run "trust this folder's AGENTS.md?" gate (remembered per path).
      Deferred by the owner when autoload shipped; fine for today's single-user
      trusted-repo use. Type: fix · Size: M · Blast: load-bearing · Suited: strong
      model + mandatory fresh-context review.
- [ ] **Subagents don't receive AGENTS.md** (follow-up to the above): the autoload
      primes only the MAIN session; a spawned subagent (the `agent_task` tool) still
      starts from its agent-definition body (`agent-defs.ts` → `prompt`), not the
      repo rules. Defensible — subagents are handed the executor/reviewer briefs,
      which order reading AGENTS.md — but undocumented, and it partly undercuts the
      weak-model motivation. Decide: inject AGENTS.md into subagent prompts too, or
      document that the briefs are the channel. Type: eval · Size: S · Blast:
      cross-module.

## Result-pipeline transforms

Built on the `ResultTransform[]` pipeline (`packages/agent/src/result-pipeline.ts`),
wired in order: redact → dedup → tabulate → (summarize | spill).

## Context budget (ties in with `/compact`)

- [ ] **Budget-aware spill** — lower the spill threshold as the context meter fills.
- [ ] **Auto-compact** — compact automatically above a fill threshold (manual
      `/compact` already exists).

## Output / file handling

- [ ] **File-handle registry** — hand the model handles (e.g. `#out1`) instead of
      raw paths, expandable via a dedicated `read_output(handle, grep|offset)` tool.
- [ ] **Anchors / citations** — include the line range in a spilled file's preview
      so the model can `fs_read offset/limit` precisely.

## Targeted guidance (not system-prompt bloat)

- [ ] **One-shot contextual hints** — a short note only the first time a tool
      exceeds a threshold, not every turn.

## Earlier deferrals (from prior slices)

- [ ] **MCP — full compatibility across both protocol eras** (2026-07-28 + legacy):
      reconnect & safe re-issue, tool-set change notifications, result content,
      warnings + version in `/mcp`, elicitation, OAuth — six tasks, in order.
      **Eval:** `docs/eval/mcp-full-compat.md` (owner-approved split; deprecated
      Sampling/Roots/Logging/HTTP+SSE excluded by decision). Transport + dual-era
      client: `docs/feat/mcp-remote-transport.md`.
- [ ] **MCP**: resources & prompts; MCP in the `serve` daemon; `headersCommand`
      (secret headers off the config file).
- [ ] **Remote control (F3)**: heartbeat/idle-timeout/reconnect, multi-client
      observers, `config.jsonc` `remote` block, operator docs. **Superseded**
      (heartbeat, reconnect, multi-client) by the protocol-v2 redesign
      `docs/eval/session-reattach.md` (children `session-ttl-limits`,
      `session-registry`, `client-reattach`); the `remote` config block and
      operator docs remain. (still open 29/11: no `remote` block in `config/src/schema.ts`.)

## Branding

- [ ] **Mascot follow-ups**: dark-mode README variant (`<picture>`), small-size
      icon (16–32 px). See
      `docs/feat/mascot.md` (Review).
- [ ] **eval/app-store-release** (owner 2026-11-16) — what an App Store release of the iPhone app needs: Apple Developer account (personal vs company), App Store Connect record, EU DSA trader status, distribution cert/profile, production APNs (relay + PushCore), PrivacyInfo.xcprivacy, usage strings, TestFlight, listing (icon, screenshots, privacy-policy + support URL on tentacle.so, nutrition labels, export compliance), and the review blocker: a reviewer-reachable demo serve or demo mode (guideline 2.1).

## Quarantined e2e flows

- [ ] e2e flow `22-notify-approve` is quarantined: its injected notification response is read by DEV builds only (Owner Q7) and the gate runs the Release build; re-enable with a dev-build lane for the notify flows (or drive the action on a device).
- [ ] e2e flow `22-notify-deny` is quarantined: its injected notification response is read by DEV builds only (Owner Q7) and the gate runs the Release build; re-enable with a dev-build lane for the notify flows (or drive the action on a device).
- [ ] e2e flow `22-notify-reply` is quarantined: its injected notification response is read by DEV builds only (Owner Q7) and the gate runs the Release build; re-enable with a dev-build lane for the notify flows (or drive the action on a device).
- [ ] e2e flow `22-notify-forged` is quarantined: its injected notification response is read by DEV builds only (Owner Q7) and the gate runs the Release build; re-enable with a dev-build lane for the notify flows (or drive the action on a device).
- [ ] e2e flow `push-placeholder` is quarantined: Maestro does not see SpringBoard notification banners on the iOS 26 simulator (a plain `simctl push` banner was not found during a 20 s wait), so the banner step cannot be asserted; re-enable when Maestro can read banners (or assert the presentation another way).
- [ ] e2e flow `22-notify-render` is quarantined: Maestro does not see SpringBoard notification banners on the iOS 26 simulator (a plain `simctl push` banner was not found during a 20 s wait), so the banner step cannot be asserted; re-enable when Maestro can read banners (or assert the presentation another way).
- [ ] e2e flow `19-lock-unlock-button` is quarantined: on the simulator a resume auto-prompts Face ID over the Unlock button (by design) and a nomatch cannot be scripted, so the button cannot be driven; re-enable when a failed/cancelled evaluation can be scripted (or drive it on a device). Logic covered by `app-lock.test.ts`.
