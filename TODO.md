# TODO

Running backlog of planned work. The near-term roadmap is **skills support** next;
the rest are "value-add" improvements layered on the harness.

## Owner review — candidates to drop (07/12)

Nothing here was removed: every item is still in place below, the owner decides. The slug-less points of the stabilization review and the later sections are not listed for age alone (the 29/11 audit re-checked them against the code).

Superseded or duplicate: **decided 07/12** — 14 closed (docs/TODO-done.md «Closed by the owner — drop review 07/12»), 3 narrowed (job-rows-and-notices, mobile-file-attachments, app-store-release).

Parked by the owner or on hold: **decided 07/12** — kept: fix/a2a-shell-bypass (security), eval/live-watch-only, LV5/LV6, feat/session-background; 6 parked ideas closed (docs/TODO-done.md «Parked ideas closed 07/12», with how to reopen).

Older than 3 weeks: **decided 07/12** — 15 closed (docs/TODO-done.md «Closed by the owner — drop review 07/12, group 3»); kept 14 (silent-turn-end and detach-open-items: re-check on today's code first; relay-push-split, session-tree, skills-subagent: owner questions still open).

## Owner review queue

- [ ] **eval/decision-model** (owner 2026-12-08) — Qwen4-35B-A3B as a Jev-like decision model (typed question → probability per answer): logprob baseline on llama.cpp, temperature scaling, fine-tune only if needed; advisory call sites only, never a security gate. `docs/eval/decision-model.md`. Type: eval · Size: M · Blast: contained · Suited: opus.
- [ ] **eval/watch-app** (owner 2026-12-05 «iniziare a lavorare sull'app per Apple Watch») — an Apple Watch app for tentacle: the mascot on the wrist (state of the session: working / done / waiting for you), haptic alert and Approve/Deny for permission asks, push-to-talk dictation into a session, Smart Stack/complication. Decide: companion of the iPhone app (WatchConnectivity, keys stay on the phone) vs standalone (own pairing), how a native watchOS target lives in the Expo app and our TestFlight flow, approval security on the wrist. Mockups ≥ 2 variants. Type: eval · Size: L if built · Blast: cross-module · Suited: Opus.

- [ ] **eval/live-watch-only** — **PARKED (owner 2026-12-07: «ci penso stasera e ti faccio sapere domani»)** (owner 2026-12-06 «Sì grazie», after the LV4 live test) — today live video exists only inside an agent's control lease and stops at its turn end; evaluate a «watch only» mode: the phone watches one Mac window with no agent working. Decide: consent (confirm on the Mac every start vs Face ID on the phone), max duration + always-visible Mac indicator, which windows (one picked vs any, never the protected list), stop paths, threat (a stolen/unlocked phone), protocol/lease shape (a view-only lease, no input token). Options + phone mockups (≥2), owner decides before any code. Type: eval · Size: M · Blast: load-bearing (screen capture, trust) · Suited: Opus.
- [ ] **live TV out of home (LV5) / LV6** — **PARKED, owner deciding (2026-12-07)**. Proposal on the table: keep only LV5 (a TV on ANOTHER network: receiver page in the TV browser or a Cast receiver, single-use QR ticket, WebRTC direct or via our TURN 443) built on the view grant of eval/live-watch-only; DROP LV6 (TV on the home LAN) and the phone→AirPlay/HDMI bridge, because macOS AirPlay mirroring to the LG already does it (owner: «airplay fa la stessa cosa»). Not started.
- [ ] **feat/session-background** — **PARKED, owner deciding (2026-12-07)**. Owner chose the tentacle pattern (round 1 B) and wants it switchable OFF; round 2 mockup .tentacle/mockups/session-background-2/ (B1 lines, B2 coloured mascot stickers, B3 mixed, B4 monochrome, B5 one palette per session — Opus' pick; settings «Chat background» list with None). Variant not chosen yet. Not started.
- [ ] **bench sessions public** (owner 2026-12-06: idea, owner deciding today — NOT started) — publish every session of the Qwen campaign (all 330, failures included) in a separate public repo, with an index (task/harness/rep/pass/turns/tokens/time), configs + versions, cleaned rerun scripts and a simple viewer, together with the results page. Before: automated scrub of IPs/hosts/paths + manual check; licences (Terminal-Bench tasks, the other agents' system prompts); the 7 crafted tasks stop being held-out once public (a new private set for future campaigns). Open decisions: GitHub repo vs Hugging Face dataset; whether to publish the crafted tasks. **Scrub list (scan 06/12 of the 186 main0512 runs, scanner .tentacle/tmp/pwrec/scan.py):** (1) the model-proxy API key in every harness config (conf/tentacle/config.jsonc, conf/pi/models.json, opencode.json) → redact (it is not in requests/transcripts); (2) the bench host's username + podman storage paths, from `mount` output the model ran (requests, transcript.log, trace.jsonl) → `<user>`; (3) the LAN router IP, from resolv.conf (file + the model reading it) → placeholder; (4) the host label in run/unit names → neutral label; (5) leftover sessions under conf/ from older smokes (e.g. a 25/11 pi session) → keep only the run's own; (6) host telemetry (env-start/env-end: load, GPU, lock names; cpus.txt) → keep only hardware facts or drop. Verified absent: the bench host IP, other LAN hosts, internal endpoint names, the private repo name, ssh keys, real emails/keys (the hits are task fixtures: example.com, `sk-…` test strings). Final gate: rerun the scanner (including conf/ subfolders) on the export, must be clean.
- [x] **fix/mobile-hub-spinner-stall** (MERGED c8743cd3) — **07/12: branch MERGED c8743cd3 as a regression guard only (HubArc extraction + e2e flow 55); the stall was NOT reproduced on the simulator (hub hidden, bg→active, back-to-back turns) — bug OPEN until an on-device repro** — (owner 2026-12-07 phone screenshot «La rotella dell'hub non si muove», «riaprendo la sessione sì») — the floating hub's running-turn arc sometimes stays still for a whole turn; reopening the session fixes it. Hypothesis: the native-driven `Animated.loop` (`FloatingActivity.tsx` ~466) starts on `turnRunning` while the hub view is not mounted, or the view remounts mid-turn, so the loop drives a detached node. Repro on the simulator first (e2e flow), fix, regression test red→green. Type: fix · Size: S · Blast: contained · Suited: Sonnet plan + exec, simulator QA.
- [ ] **feat/mobile-tool-group-header** (owner 2026-12-07) — phone: «❯ Ran N …» from the FIRST call with live counts; under it only the step in progress (intent with the dot beside it + its `$ command`); at turn end only the group remains, like the TUI. One setting «Show commands» (ON by default) leaves Beta and replaces «Compact shell rows». Spec = `.tentacle/mockups/mobile-tool-group-header/final.inline.html`. Queued. Type: feat · Size: M · Blast: contained · Suited: strong model.
- [ ] **fix/mobile-remove-project-slow** (owner 2026-12-11, iPhone) — «Remove “<project>” from this iPhone» on an offline / pair-again project does nothing at the tap; the row goes away only seconds–minutes later. Removal is local: it must be immediate, network cleanup in the background, a real failure shown. Repro first. Queued. Type: fix · Size: S · Blast: contained · Suited: Sonnet.
- [ ] **feat/browser-action-outcomes** (owner 2026-12-11 «Si metti in coda E3»; slice E3 of [eval/browser-efficiency](docs/eval/browser-efficiency.md)) — `browser_open` waits for load (bounded); click/type return the outcome (navigation, dialog, new tab); ask-before-outcome ordering. Queued. Type: feat · Size: M · Blast: load-bearing · Suited: Opus + mandatory fresh Review.
- [x] **fix/browser-read-no-selector** (MERGED cfcf376b, live PASS 11/12) (owner live test 2026-12-11) — `browser_read` without a selector fails «nothing matches undefined» on corriere.it (selector `body` works). Queued. Type: fix · Size: S · Blast: contained · Suited: Sonnet.
- [x] **feat/browser-overlays** (MERGED abaf5599, live PASS 11/12) (owner 2026-12-11 «Si»; slice E6a of [eval/browser-efficiency](docs/eval/browser-efficiency.md)) — the extension detects cookie/paywall overlays that cover the page and prepends a `blocked by an overlay` block (wall text + its buttons as refs) to every read; consent/subscribe buttons ask through the broker. Queued. Type: feat · Size: M · Blast: cross-module · Suited: Opus plan/review.
- [x] **fix/browser-tools-need-extension** (MERGED cf681aab) (owner 2026-12-07 «nascondere i tools al modello… così salviamo tokens») — the `browser_*` tools (~1.4–1.5k tokens/request) are offered only when the Chrome extension is set up, like desktop with its helper; `/tools` (TUI + phone) says WHY a group is missing. Queued. Type: fix · Size: S · Blast: cross-module · Suited: Sonnet plan, DeepSeek exec.
- [ ] **fix/windows-desktop-link-test-stall** (owner 2026-12-07 «Si»; split from fix/windows-native-fails row 43; after fix/windows-ws-backpressure) — on native Windows `desktop-actions-e2e` gets `not_armed` instead of the expected answer and the dead-child cases time out; cause unconfirmed (pipe, raw-line fixture and preload-off ruled out on the PC). Find the cause with a Windows-only repro on the test PC, then fix or pin. Type: fix · Size: S–M · Blast: contained · Suited: Sonnet plan, DeepSeek exec, native proof on the PC.

- [ ] **feat/model-providers** (owner 2026-12-02 ~12:30, shape decided in conversation) — config `providers.<name>{baseURL|provider, apiKeyCommand, models.<alias>{id,…}}`, everything else refers to aliases; /v1/models discovery in the picker; minimal default file (anthropic, openai, home with port probe 11434/8080/1234/8000/30000; default model home-if-found else sonnet); subagents 0 on a local provider, 4 on cloud, profile overrides; old configs keep working + `tentacle config migrate`. Owner answers 02/12 15:05 (brief extras/model-providers.txt P1–P9): `apiKey: "${VAR}"`, no concurrency key (local providers auto-serialised), input list `["text","image"]`, JSONC only, interactive `/model` AND new `/profile` pickers (TUI + phone). Slices S1 schema+migrate, S2 discovery+/model picker, S3 template+probe+docs, S4 /profile picker. Type: feat · Size: L · Blast: load-bearing · Suited: strong model. · **S5 «parameters» (owner 2026-12-07):** per-SESSION overrides (context, max tokens, sampling, reasoning, images) from the picker's detail, never written to config.jsonc, surviving resume (new session-log entry, criticality decided with the owner); mockups first; after S4. · **07/12:** S3b merged 093caf18 (post-merge review PASS df3aa82a); S2 → S4 → S5 queued in that order. S5 = `feat/model-session-params`, all owner decisions taken 07/12 (variant B page; only the model in use; keyed by session+model; temperature/topP/effort also in config; no Profile detail; log entry NON-critical) — brief P11/P12, mockups `.tentacle/mockups/session-params/`.

- [ ] **fix/config-file-guard** (owner 2026-11-26 ~12:45, after the a2a TUI test where the agent ran `sed -n 1,80p ~/.config/tentacle/config.jsonc` and 7 literal `apiKey`s entered the conversation — `tools.redactSecrets` is OFF by default) — «quando il modello prova ad aprire il suo file di config gli viene detto che non va fatto, e in ogni caso mascherare quel file (solo quello)». (1) A tool call that reads tentacle's OWN config file (the resolved `config.jsonc` in the config dir, incl. TENTACLE_CONFIG_DIR) — fs_read, or a shell command naming it — is answered with a clear message: tentacle's config holds credentials, do not read it; use `tentacle config get <key>` / `tentacle explain` for settings. (2) Regardless (a shell can always reach the file some other way), the SECRET VALUES of that file (apiKey and other credential fields, read from the loaded config) are masked by exact value in every tool output before the model sees it — only that file's secrets, not a generic redactor. Draft first for the owner (plan with owner questions). Type: fix · Size: S–M · Blast: cross-module (tool results path) · Suited: Opus plan.

- [ ] **fix/a2a-shell-bypass** (PARKED by the owner 26/11 ~12:28 «la 2 in todo» — not now) (owner 2026-11-26 ~12:20, same TUI test; SECURITY) — the agent reached the remote agent OUTSIDE the a2a permission gate: it `cat`-ed another agent's bearer token file and called the A2A endpoint with `curl` from the shell, so no «Send a task to bravo» ask was raised (the shell command itself went through the shell permission only). In real configs the token sits behind `harnesses.*.tokenCommand`, still runnable from the shell. Design (AGENTS §7: every effect that leaves the laptop toward a remote agent is gated on the laptop through the single broker; secrets never reach the model): e.g. the agent never sees/runs a harness tokenCommand or its output (masking, deny-list of the configured commands/paths, the secret scanner on tool OUTPUT), a shell command that targets a configured A2A endpoint is flagged/asked as an A2A send, and what remains possible is stated honestly (a determined shell can always curl). Red tests first. Type: fix · Size: M · Blast: load-bearing (broker, secrets) · Suited: Opus plan, Sonnet exec, fresh Opus review.


- [ ] **feat/live-activity-widget** (found 2026-11-28 at the first TestFlight upload; AFTER the launch) — the Live Activity was never complete. Slice L10 (de134ba5) shipped `targets/live-activity/` with LACore + PushCore, but there is NO SwiftUI `@main WidgetBundle` / `ActivityConfiguration` view and NO Expo module `modules/live-activity`. App Store validation refuses the appex («__swift5_entry section is missing»), so fix/store-build-no-widget scoped `@bacons/apple-targets` to `match: "notification-service"`. To do: the SwiftUI views (docs/feat/mobile-live-activity.md Design 6), the Expo module (start, push-to-start token), then widen `match` and update the app-config test; real-device checklist D5. Type: feat · Size: M · Blast: cross-module · Suited: Opus plan, Sonnet exec (simulator/device loop).
- [ ] **feat/mobile-same-names-and-rename** (owner 2026-11-29: AFTER TestFlight build 2; mockups `.tentacle/mockups/mobile-same-names/`; CHOSEN by the owner: **A2** (a second line with the abbreviated path, only on a collision; computers: the detail line) + **B2** («…» → «Rename…» sheet, reset to the computer's own name, real hostname shown; phone-side label)) — the Computers screen shows only the computer name and the folder basename, so two Macs named alike are two identical section titles and `~/work/api` + `~/personal/api` are two «api» rows (repro `.tentacle/tmp/same-names/repro.ts`; identity is already unique: computerId + hash(realpath)). Disambiguate ONLY on a collision; plus **rename a computer from the phone** (owner). Type: feat · Size: M · Blast: contained (mobile) · Suited: Opus plan, Sonnet exec.
- [x] **fix/e2e-local-sim-lock** (MERGED 10/12 e6888245) (found 29/11 21:40) — `scripts/e2e-gate.sh` / `apps/mobile/e2e/run.ts` take NO lock on a LOCAL simulator (only the remote host has `~/.tentacle-e2e/sim.lock`, feat/e2e-remote-host). The orchestrator's `sim.lock` is advisory, so a chain's reviewer running `--only <flow>` on the same udid can collide with a TestFlight gate holding it (29/11: a review e2e at 20:43 during build 3's gate; the restarted gate then had 4 consecutive fails on that sim, cause unconfirmed). Fix: a per-udid lock in the harness itself (same shape as the remote one: owner line, stale-pid takeover, clear message + the rm command), held for the whole run. Type: fix · Size: S · Blast: contained (test harness) · Suited: Sonnet.
- [x] **fix/e2e-remote-fetchshard-timeout** (closed 10/12, not reproducible after the TMPDIR fix — docs/fix/test-flakes-recheck.md) (found 29/11 20:00) — `fetchShard (fake ssh and rsync on PATH)` tests hit the 5 s bun timeout under load (failed in session-short-id's branch gate while the mobile e2e gate ran; green in the merge gate) → give them an explicit timeout or make the fakes faster. Type: fix · Size: S · Blast: contained · Suited: DeepSeek.
- [ ] **feat/m1-app-build** (owner 2026-11-29: «far compilare l'M1»; after feat/session-short-id, one code chain at a time; the M1 is OFF from 29/11 ~18:15 — start only when the owner says it is back) — the second Mac (M1 Pro) runs e2e shards today only with the `.app` built on the M4 and rsynced over (feat/e2e-remote-host, 22801567); it cannot build the app itself. Goal: the M1 builds the e2e/QA app from its own checkout (`expo prebuild` + `xcodebuild` for the simulator, same app-cache key as the M4), so a gate or a simulator QA can run there without the M4. FIRST deliverable = evidence (AGENTS §1): run the build on the M1 and capture the actual failure (no blocker is recorded yet — the old note only says «no Homebrew/CocoaPods, copy the .app»; both are installed since 28/11). Then decide: host setup only (no repo code → a runbook in docs/ops/) vs a harness change (`apps/mobile/e2e/` build path, e.g. a remote-build option). Type: feat · Size: S–M · Blast: contained (test harness / host setup) · Suited: Sonnet plan + exec, standard review.
- [x] **fix/ios-export-compliance-key** (MERGED 10/12 c77ca0dc) (owner 2026-11-29: «sì, e anche in futuro») — every TestFlight build stops at MISSING_EXPORT_COMPLIANCE until someone answers in App Store Connect (build 2 was set by API: usesNonExemptEncryption=false, the owner's build-1 answer «standard algorithms only»). Add `ios.config.usesNonExemptEncryption: false` to `apps/mobile/app.json` (→ `ITSAppUsesNonExemptEncryption = NO` in Info.plist) + extend the app-config test; verify on the next archive's Info.plist. Type: fix · Size: S · Blast: contained · Suited: Sonnet.
- [ ] **feat/job-rows-and-notices** — s1–s3 merged (last 7c0c2678). ONLY open: check whether s4 is already covered by notice-typed / notices-wording; close if so. (narrowed by the owner 07/12; full text in docs/TODO-done.md)
- [ ] **eval/model-managed-context** (owner 2026-11-30: «meno contesto meno input tokens = soldi risparmiati e soprattutto si allontana il context rot»; only this TODO line for now, no doc yet) — evaluate (1) a model-driven `collapse` of finished stretches (failed attempts, closed investigations) with originals archived and retrievable, (2) stripping the reasoning of closed steps from the history (the private bench analysis/qwen-gap-3011.md: re-sent reasoning = 53–73 % of the Qwen token gap vs pi), (3) measure tokens + prompt-cache hit + quality together (a mid-history edit invalidates the cache after it: collapse rarely and big, the paper's 85 % timing rule), A/B on Qwen and DeepSeek. Touches compaction/persistence → load-bearing, eval before code. Source: "Letting Models Manage Their Own Context: Where We Stand", arXiv 2611.34147 (25/11/2026, harness NOOA), https://arxiv.org/html/2611.34147v1. Relevant to docs/eval/context-exhaustion.md and BENCH-PLAN (the private bench): model-driven compaction helps at tight budgets but Opus used the API in only 4 % of tasks (→ a harness safety net is needed); "context anxiety" (without a timing instruction Kimi compacted at 29 % instead of 84 %, ≈ −8 points) → possible A/B on tentacle's per-1 % awareness line; models re-retrieve archived content after ~19 % of compactions (cf. our forced-prune arm: +40 % fs_read). tentacle shipped context_reset + context awareness on 26/10 (4fee8337, 4a16573f; v0.2.0, 27/10).
- [x] **fix/device-refused-log** (MERGED 10/12 fb1ea600) (owner 2026-11-26 «sì mettilo in todo», from the connect-via-relay e2e) — when the daemon refuses a paired device's key (revoked, unknown), the serve log shows only a bare `relay-open` and no `device-open`: no explicit line. Add one audit line, e.g. `device-refused <short id> (revoked|unknown)` (no key material), for phone and laptop alike, so a stolen-laptop attempt is visible afterwards. Evidence: the e2e in .tentacle/tmp/connect-relay-e2e/ (client error «this laptop's key was refused (revoked?)», serve log without a refusal line). Test red before green. Type: fix · Size: S · Blast: contained (daemon log line) · Suited: Sonnet plan/review, DeepSeek exec.
- [ ] **feat/a2a-reload** (owner 2026-11-25 ~22:45, «mettiamola dopo sta cosa della Tui, intanto c») — after feat/a2a-client merges: a `/a2a` TUI command to reload the remote agents' cards on demand (a2a-client fetches them ONCE at worker/`serve` start-up and refreshes them in the background after each build — option (c), docs/feat/a2a-client.md «Owner decision — finding 2»; `startA2ACards`, `packages/cli/src/wiring.ts`), so a changed card reaches the model one build late. Needs a client→daemon path to re-run `prefetchA2ACards` on the host and rebuild the type text; check phone parity (a hub entry) in the plan. Type: feat · Size: S–M · Blast: cross-module (TUI + daemon RPC) · Suited: Opus plan → Sonnet exec.
- [ ] **feat/a2a-relay** (owner 2026-11-25 ~12:10, «sì, mettila una voce in todo») — after feat/a2a merges: give every `serve` a public A2A URL through the tentacle relay — the relay accepts HTTPS at e.g. `https://relay.tentacle.so/a2a/<id>/…` (Agent Card + JSON-RPC + streaming) and forwards it over the serve's EXISTING outbound relay link (no open port, NAT or domain). Trade-off to state in the plan: today the relay sees NOTHING (phone↔serve is Noise end-to-end, `apps/relay/src/server.ts:16`); a standard A2A client speaks plain HTTPS, so the relay would see A2A payloads in clear. A2A token still checked on the serve; the relay only forwards (rate limits, size caps). **Design direction (owner 2026-11-25 ~12:45, «abbozziamo in TODO inoltro TLS passante»): TLS PASSTHROUGH so the relay can be a FREE public service that still sees nothing** — each serve gets `<id>.a2a.tentacle.so`; the relay reads only the SNI of the TLS ClientHello and pipes the still-encrypted bytes over the serve's existing outbound link (no termination); TLS ends on the user's serve, which obtains its own certificate for its subdomain (ACME, e.g. DNS-01 through a relay-side challenge endpoint the serve authenticates to). The relay then sees only which `<id>` and how many bytes — the same property as Noise today. Open points for the plan: certificate issuance/renewal flow and rate limits (Let's Encrypt per-domain limits → wildcard/registered-domain strategy), the trust gap (whoever controls `tentacle.so` DNS could mis-issue: `tentacle` watches Certificate Transparency logs for its subdomain and warns), HTTP/2 + streaming through the pipe, abuse limits by bytes/connections without reading content. A plaintext relay (TLS terminated on the relay, like ngrok/Cloudflare Tunnel) is acceptable only for the owner's own use and opt-in, stated in clear. Later, optional: an opt-in directory of Agent Cards on the relay («registrazione»; A2A has no standard registry beyond the well-known Agent Card URL). Type: feat · Size: M · Blast: cross-module (relay + daemon relay link) · Suited: Opus plan → Sonnet exec.
- [ ] **eval/prune-real-usage** (owner 2026-11-23 ~15:25) — the 8-run live A/B of smart-compaction (S4) was STOPPED after run 1 (8–10 h of DeepSeek; 2 runs per arm cannot detect a 25 % difference; pruning may not even trigger below 60 % of the window). Instead: (1) one SAFETY run with pruning forced early (profile `deepseek-ab-prune20`, `run-ab-stop-and-safety.sh`): task success + no sentinel in written files + batches happened; (2) in a few days, measure SAVINGS from the owner's REAL sessions (contextPrune ON since 22/11 night, incl. `~/assistant`): batches, tokens pruned, re-reads of pruned paths, sentinel refusals, from the usage logs. Then decide the default. SAFETY RUN RESULT (23/11 17:01, profile prune20, 1 DeepSeek run): pruning fired; DeepSeek tried TWICE to write a `⟪pruned by tentacle…⟫` placeholder into `fs_multi_edit` (R2 stubs of its own earlier writes) — the guard refused both, no file contaminated; the task ended with 3 red tests (n=1, not attributable). ALSO EVALUATE (owner 23/11 ~17:20): for weaker models (DeepSeek, local Qwen) do NOT prune recent WRITE/EDIT payloads (R2), or make the R2 stub less copyable — measure how often the guard fires in real sessions first. Note: one-shot `--` runs save no session, so their token usage is not logged. Type: eval · Suited: Opus.
- [ ] **eval/endpoint-concurrency** (owner 2026-11-23 ~15:15, NOTE only — «per ora va bene così») — a local single-GPU model server (llama.cpp `--parallel 2 -kvu`, 2 slots sharing one 120k cache) overflows when the main turn + a background sub-agent + a new turn run at once (seen 23/11: «Context size has been exceeded»). Idea: `model.maxConcurrent: N` per endpoint, tentacle queues its own requests instead of overflowing the server (paid APIs unlimited). Verified 23/11: «send now» already aborts the old request (`openai-provider.ts:161-162,223-224,270`) and starts the successor only after the old turn unwinds (`hosted-session.ts:365-375`) — the overlap came from the sub-agent. Type: eval · Suited: Opus.
- [ ] **feat/truncated-tool-call-recovery** (owner 2026-11-23 ~13:35) — on the owner's `~/assistant` serve, Qwen wrote a whole `screen.py` in ONE `fs_write` (21 803 bytes of arguments) and hit the output limit mid-call: tentacle (correctly) did not run the partial call, but the turn just ended «incomplete» and the work stopped. Owner wants AUTOMATIC recovery: when a tool call is cut by the output limit, tentacle continues the turn with an explicit instruction to the model (e.g. «your call was cut at the output limit — write the file in smaller parts: fs_write then fs_edit/append»), bounded (no loop: one or two retries, then stop and say so). First verify what the model receives today after a cut (agent loop), whether the reasoning budget counts against `maxTokens` (32768 in the owner's config; 21.8 KB ≈ 6–7k tokens alone would fit), and llama.cpp's own limit. Related cosmetic bug (not chosen now): `packages/tui/src/model-error.ts:25` appends the remote «check its config and key» hint to ANY error containing «model», including this output-limit cut. Type: feat · Size: S–M · Blast: load-bearing (agent loop) · Suited: Opus plan.
- [ ] **eval/workflow-script-hash** (owner 2026-11-23 ~10:15) — a workflow's approval hash covers the YAML + its prompt files only (agent-workflows D1 `workflowHash`), so a `run: ./scripts/deploy.sh` step can have its SCRIPT edited after approval and still run unapproved. Options: hash the files a `run` names (which? only repo-relative paths in the command?), refuse `run` of repo scripts unless listed in the YAML (`files:`), or show it in the ask. Type: eval · Size: — · Blast: load-bearing (§7 approval) · Suited: Opus.
- [ ] **eval/e2e-affected-flows** (owner 2026-11-22 ~23:30, idea only) — each e2e flow declares which screens/files it covers; a merge runs only the affected flows, the full suite stays before publish (or nightly). Needs the flow → code map first. Type: eval · Size: — · Blast: cross-module · Suited: Opus.

- [ ] **feat/mobile-artifact-session-trust** (owner 2026-11-22; QUEUED — starts after `feat/agent-workflows`) — part 2 of `feat/mobile-file-view`, split out by the owner: the HTML-artifact scripts confirm gains «Esegui sempre in questa sessione» (trust per session, revocable from the session info sheet; network stays off and per-open; NEVER offered for a pod/container-backed session — if the app cannot tell reliably, it does not offer it, signal proved `file:line`; viewer bar «script attivi · sessione fidata»; dated owner amendment to the Q5 notes of `docs/feat/model-artifacts.md`). Spec: `docs/feat/mobile-file-view.md` §Context "Part 2" (owner decisions 1–6). Type: feat · Size: S–M · Blast: load-bearing (artifact sandbox + pod trust, AGENTS §7) · Suited: plan + exec, fresh-context Opus review red-teaming the pod exclusion.



- [ ] **eval/anthropic-untested** — inventory of what has never been tested
  against an Anthropic model (owner 2026-11-21: "sarebbe bene segnare tutto ciò
  che non è mai stato testato con Anthropic"). No Anthropic API-key profile is
  configured in the owner's tentacle config today, so model-facing measurements
  ran only on DeepSeek + local Qwen. Known item: `feat/shell-intent-line`
  fill-rate (DeepSeek 100 %, Qwen 100 %, Anthropic NOT measured).


- [ ] **eval/realtime-desktop** (owner 2026-12-16 «riprendiamo la valutazione realtime-media» → «Nuova valutazione», after OpenAI Skydive): realtime computer use — continuous screen video to the model while it acts, voice-driven control and barge-in, the person's mouse/keys interrupting, a fast action loop with a latency budget per action, a timed pause before risky actions, an OSWorld-style benchmark; builds on eval/realtime-media (approved 14/11), desktop-control D0–D5 and desktop-live-video. Doc: `docs/eval/realtime-desktop.md`. Type: eval · Size: — · Blast: load-bearing (desktop lease, §7 model-on-laptop, permissions) · Suited: Opus + web research, fresh design review.
- [x] **eval/desktop-browser** (owner 2026-12-16; Q1–Q5 answered «sì» 2026-12-17, Q3 provisional → slices below queued): where tentacle desktop control and tentacle browser overlap, how they should work together (routing, grants, conflicts on the same window, shared perception, one consent), what to merge or keep apart. Doc: `docs/eval/desktop-browser.md`. Type: eval · Size: — · Blast: cross-module · Suited: Opus.
  - [ ] **fix/desktop-browser-routing** (eval/desktop-browser §7.2 #1, owner Q1+Q2 2026-12-17): with the Chrome extension connected, desktop may only observe browser windows (act → "use the browser tools"); without it a hard ask every time, never lent; stale descriptions; routing hint; desktop on + extension installed → browser group on too. Harness bench vs main before merge. Doc: `docs/fix/desktop-browser-routing.md`. Type: fix · Size: S · Blast: cross-module · Suited: Sonnet.
  - [ ] **feat/turn-taint** (§7.2 #2, owner Q3 «sì, per ora» — provisional, may be relaxed for friction): a web read in the turn → risky actions (terminal, pay, send, delete) get a full confirm instead of the 3 s countdown, whole-PC included; the ask names the source; the escalation set lives in ONE tunable place. Must merge before feat/desktop-whole-pc. After desktop-browser-routing. Doc: `docs/feat/turn-taint.md`. Type: feat · Size: M · Blast: load-bearing · Suited: Opus.
  - [ ] **feat/never-capture-origins** (§7.2 #4, owner Q4): never read or screenshot web password-manager origins (Google Passwords, Bitwarden/1Password web…), for browser and desktop alike. After desktop-browser-routing. Doc: `docs/feat/never-capture-origins.md`. Type: feat · Size: S · Blast: cross-module · Suited: Sonnet.
  - [ ] **feat/browser-person-pause** (§7.2 #5): the person's input pauses the browser tools too, as desktop-person-pause does for desktop. Doc: `docs/feat/browser-person-pause.md`. Type: feat · Size: M · Blast: load-bearing · Suited: Opus.
- [ ] **eval/desktop-fable-ideas** (owner 2026-12-16 «fai fare un giro anche a Fable, magari gli viene qualche idea geniale»): a fresh-eyes ideation pass by Fable on tentacle desktop (+ browser, voice, phone, live video): bold but buildable ideas, ranked. Doc: `docs/eval/desktop-fable-ideas.md`. Type: eval · Size: — · Blast: — · Suited: Fable.
- [ ] **feat/desktop-latency-trace** (owner 2026-12-16 «Sì» to eval/realtime-desktop Q1, slice 1): per-phase spans (capture, encode, store, model TTFT, decode, act) in the desktop tools and the agent loop. Doc: `docs/feat/desktop-latency-trace.md`. Type: feat · Size: S · Blast: contained · Suited: Sonnet.
- [ ] **feat/desktop-act-observe** (owner 2026-12-16, slice 3 — biggest win): `desktop_do` batched steps on accessibility-tree nodes, stop on failure or unexpected change, tree diff + optional crop in the same result, newest 1–2 frames inline. Doc: `docs/feat/desktop-act-observe.md`. Type: feat · Size: M · Blast: cross-module · Suited: Opus plan, Sonnet exec, fresh review + harness bench.
- [ ] **feat/desktop-bench-vm** (owner 2026-12-16 Q5 «VM sull'M1», slice 2): OSWorld-style suite + macOS VM runner + checkers on the second test Mac; baseline on today's tools, then per model. Type: feat · Size: M · Blast: contained · Suited: Sonnet.
- [ ] **feat/desktop-person-pause** (owner 2026-12-16 Q2 «Riprendi esplicito», slice 4): person input = pause (not stop), explicit Riprendi on Mac/phone, 2-min cap, synthetic-event stamping; Windows mirror. Type: feat · Size: M · Blast: load-bearing · Suited: Opus.
- [ ] **feat/desktop-risk-gate** (owner 2026-12-16 Q3 «solo conto alla rovescia», slice 5): under auto-accept every risky action (send/publish/delete/pay) gets a cancellable 3 s countdown; reuses generic-ask danger options — waits for eval/generic-ask promotion. Type: feat · Size: M · Blast: load-bearing · Suited: Opus. **Context to carry (owner 2026-12-17, eval/desktop-decision-grounding Q2):** a page element whose label copies the person's intent or a real button's label (`echo`/`spoof`, `docs/eval/desktop-decision-grounding.md:85-94,242-255`) fools both the LLM and wez about 1 time in 5 at argmax; nothing upstream stops it, so this countdown is the defence that covers label mimicry — design it with that case in mind.
- [ ] **feat/desktop-whole-pc** (owner 2026-12-16 «Sì, due modalità», eval/realtime-desktop Q7): when the person is at the Mac, whole-PC access with one consent for a duration (no per-app asks; neverCapture, risk countdown, pause, indicator, kill switches stay); remote/unattended keeps per-app grants. After desktop-person-pause. Type: feat · Size: M · Blast: load-bearing (desktop lease/grants) · Suited: Opus.
  - [x] **fix/desktop-app-identity** (whole-PC review round 4, 2026-12-18, blocks its merge): the Mac helper names an app only by its display name, so on a macOS that is not in English «Terminale» and «Password» do not match the terminal and never-capture rules. The helper reports an identity that does not depend on the language (bundle id, bundle file name), browsers are recognised by what they declare and not only by a list, and the same wire field serves `desktop-win-store-apps`. Type: fix · Size: M · Blast: load-bearing (helper wire, never-capture) · Suited: Opus + fresh-context Review. Doc: `docs/fix/desktop-app-identity.md`.
- [ ] **feat/desktop-target-recheck** (owner 2026-12-17, idea from the freefall study): right before each `desktop_do` step acts, the helper re-reads the target node and refuses if its pid/role/name/frame changed (stale target, e.g. a background window that moved on while the model thought). Gate: measured on the second test Mac — per-step latency and false-refusal rate vs main must show no slowdown or regression before merge. After desktop-person-pause (same helper files). Type: feat · Size: S · Blast: cross-module · Suited: Sonnet plan/exec, fresh review + bench.
- [x] **eval/desktop-early-done** (PARKED by the owner 2026-12-17: widen round → «do not build», 3 false done on 26 almost-done states, ~1 s saved; reopen only with a profile trained on near-miss states showing 0 false done) (owner 2026-12-17, idea from the freefall study; after desktop-target-recheck; owner 17/12: evaluate the «done?» check with the wez decision model, ~25 ms): measure on the existing desktop bench traces how often the last model round only confirms «done», and how often the tree diff alone could have told; decide whether a parallel «task done?» check (rules on the tree first, a small model only as fallback) is worth building, again with a no-slowdown/no-regression bench gate. Type: eval · Size: S · Blast: nil · Suited: Sonnet.
- [x] **eval/desktop-decision-grounding** (PARKED by the owner 2026-12-17: 97.8 % choice accuracy but no ms saved and unsafe when the target is missing; re-open only when desktop runs are token-bound AND wez-decide is in production — then a live A/B in the agent loop; originally owner 2026-12-17, after the decisions eval gate): the LLM keeps the plan and states the intent; the wez decision model picks WHICH element (choice over filtered accessibility-tree candidates, with calibrated abstain → back to the LLM), then target re-check → act → «done?». Measure on real steps extracted from the desktop bench traces (desktop + browser), on a LARGE and DIVERSE set (many apps, sites and element kinds, hard look-alike negatives), never a few similar cases: accuracy, abstain rate, ms saved, and robustness to hostile page text. Type: eval · Size: M · Blast: nil · Suited: Opus.
- [x] **eval/desktop-finder-failures** (owner 2026-12-17, eval/desktop-early-done Q2): Finder tasks failed 12/12 in the early-done bench (rename, duplicate, move, nested folders: the agent gave up or asked the person). Read the snapshots, find the failing step class, decide whether it is a fix. Its Finder positives feed the early-done widen round. Doc: `docs/eval/desktop-finder-failures.md`. Type: eval · Size: S · Blast: nil · Suited: Opus.
- [ ] **fix/desktop-finder-input** (owner 2026-12-17, eval/desktop-finder-failures Q1 «sì, partendo da RC2»): RC2 first — the «covered» check counts full-display transparent Notification Centre/Dock windows (and, per eval/desktop-foreground-voice, the helper's own windows) as covers and refuses every pointer action; RC1 the Finder rename field closed by the helper re-raising the window after ⌘⇧N; RC3 AXPress on a Finder icon answers ok but selects nothing; W the `wait` description. Doc: `docs/fix/desktop-finder-input.md`. Type: fix · Size: M · Blast: load-bearing · Suited: Opus.
  - [x] **fix/desktop-finder-select** (live check 2026-12-18, owner «teniamolo ma testiamo che funzioni»): on the second test Mac covered clicks and icon view pass, but list/column clicks select nothing and rename fails (bench 2/12). Type: fix · Size: M · Blast: load-bearing · Suited: Opus. Doc: `docs/fix/desktop-finder-select.md`.
- [ ] **eval/desktop-foreground-voice** (owner 2026-12-17, after watching Skydive): should desktop control offer TWO ways of working — today's background accessibility mode (acts without the pointer, the person keeps using the Mac) AND a full-desktop FOREGROUND mode, driven only by voice, where the person watches a custom tentacle pointer move, click and type? When each wins, what the person sees and controls, safety (spoofing, focus, captures), cost, and how it composes with the decided whole-PC/per-app consent and desktop-fable-ideas #1/#15. Doc: `docs/eval/desktop-foreground-voice.md`. Type: eval · Size: — · Blast: nil · Suited: Opus.
- [ ] **eval/desktop-macos27-permissions** (owner 2026-12-18 «3 ok», live after the 17/12 macOS update): macOS 27.3 renamed the helper's Accessibility grant to «System & App Protection Override» (scary consent sheet, no prompt, + only) and left «Accessibility» to designated assistive apps; `desktop setup`/`status` now give wrong instructions and the daemon keeps «helper not available» until restart. What the helper needs pane by pane, whether any narrower path exists (per-app «Choose Apps»; the AT designation is not for us), setup copy IT/EN, live re-probe, failure modes. Doc: `docs/eval/desktop-macos27-permissions.md`. Type: eval · Size: — · Blast: nil · Suited: Opus.
- [ ] **eval/desktop-mac-app** (owner 2026-12-18 «valutiamo … una app per macOS che embeddi tutto»): one signed menu-bar «Tentacle.app» (CLI + daemon LaunchAgent + desktop helper + Sparkle updates) with one guided permissions screen; the three TCC switches stay three, but a Developer ID signature makes them survive updates (today the helper's identity is its cdhash). Recommended in two steps: signed helper app + onboarding first, the full app after. Doc: `docs/eval/desktop-mac-app.md`. Type: eval · Size: — · Blast: nil · Suited: Opus.
- [ ] **lab/decision-datasets-large** (owner 2026-12-17): grow the wez-jev (decision model) gate sets from ~200 items per question type (~100 held-out: ±1 pp per error) to ~1000 per type, diverse, with more REAL data (public sources and traces generated on the second test Mac, never the owner's private sessions), hard look-alike negatives, blind two-model labels, and an owner spot-check sample for the weakest (urgency .865 agreement, task-done). Lab work outside the repo (`.tentacle/tmp/decision-lab/datasets/`); no product code. Type: lab · Size: L · Blast: nil · Suited: Opus.
- [ ] **fix/auto-accept-own-flip** (owner 2026-12-17, build 19 live): switching auto-accept ON from the phone's permission sheet (`PermissionSheet.tsx:154,:188` → `link.set`) skips `autoNews.own()`, so the phone announces its own flip as «Auto-accept on · from another device». Fix: `link.set` notifies with source "own" (never news) and `own()` goes away; regression test with the real `createAutoAcceptHandle`. Type: fix · Size: S · Blast: contained · Suited: Sonnet.
- [ ] **fix/desktop-setup-concise** (owner 2026-12-17): `tentacle desktop setup` output is too verbose (status printed twice, «next: tentacle desktop setup» while running setup, the window-picker note always shown). Make it concise, and have setup WAIT and update in place until both grants land (with a timeout and Ctrl+C), then one line «ready — restart `tentacle daemon`». Type: fix · Size: S · Blast: contained · Suited: Sonnet.
- [ ] **fix/desktop-input-monitoring** (owner 2026-12-17, live): without Input Monitoring the person-pause event tap is created but never enabled; the helper still probes `inputTap:true` (`Control.swift:476-479`, `main.swift:130,166`), so `desktop status` says «ready» and the tools are offered, then every `arm` refuses `not_armed` «kill switch unavailable (event tap)» (`Control.swift:465-469`), and `desktop-wire.ts:603-604` drops the detail, so the model sees only «nothing armed» (and hallucinated a permission popup). Fix: record `tap && tapIsEnabled` and probe via `refreshFacts()`; pass the `not_armed` detail to the model; setup/status check and request Input Monitoring. Tests: Swift ControlTests `tapIsLive {false}` → probe `inputTap:false` (red today); desktop-wire keeps the detail. Type: fix · Size: S · Blast: cross-module · Suited: Sonnet.
- [ ] **fix/desktop-ask-buttons** (owner 2026-12-17 «Sì, tre bottoni»): the desktop app-control ask offers Deny · Allow once (this action only, no app grant) · Allow for this session (the grant); a lock-screen Approve (allow_once) never grants the app for the session (`daemon/permission-map.ts:55`, `desktop.ts:1115-1121`). Also the launch-ask title (`core/src/desktop-lease.ts:572-579`) → «Launch “TextEdit” · asked every time». After generic-ask S4 (clients then draw the third option by fields). Type: fix · Size: S · Blast: cross-module · Suited: Sonnet.
- [ ] **fix/live-video-diagnostics** (owner 2026-12-17, live: the expanded lease banner said «● Live · HD 1172×976» but showed no picture): no evidence exists today — the sidecar's stderr goes to /dev/null (`Sidecar.swift:219-221`), the daemon logs nothing about streams, the phone page reports nothing. Add: sidecar stderr → a rotated helper log; one daemon log line per stream start/stop with its reason; the phone page reports frames decoded, bytes received and the video element's state (play/paused/visible size) back as a diagnostic event. Then re-run the owner's test and find the cause from data. Type: fix · Size: S · Blast: cross-module · Suited: Sonnet.
- [ ] **fix/live-video-not-rendered** (owner 2026-12-18, live on build 20 and 19): the phone receives and decodes the stream (daemon log: `connected size=586x488`, `decoded=351 dropped=0`) but shows no picture → a rendering bug in `apps/mobile/src/screens/DesktopLiveView.tsx`; reproduce on the sim with a screenshot first, test asserts the picture is visible. Type: fix · Size: S–M · Blast: cross-module · Suited: Opus.
- [x] **eval/desktop-live-view-manual** (owner 2026-12-18 «prima il fix poi l'eval»): open the live video of a Mac window from the phone WITHOUT the model (pick from the window list). Decide: view-only vs control, the Mac-side indicator, never-capture respected, paired devices only, a time cap; phone mockups (≥2 variants). After fix/live-video-not-rendered. Doc: `docs/eval/desktop-live-view-manual.md`.
  - [ ] **feat/desktop-live-view-manual** slices 1–2 merged 2026-12-18 (daemon + Mac helper); slices 3–4 = **feat/desktop-live-view-phone** (phone screens, TUI row). Open: a never-capture SITE in a viewed browser window is not refused yet, close it when `never-capture-origins` merges. Type: feat · Size: M · Blast: cross-module · Suited: Opus. Doc: `docs/feat/desktop-live-view-phone.md`.
- [x] **fix/desktop-sheet-dialog** (merged 2026-12-18) (owner 2026-12-18 «ok e ok che tentacle chieda ma in automode deve andare da solo»): live, «Chiudi textedit» → the save sheet's Delete click is refused («could not bring the window to the front») and qwen4 loops cmd+q/escape (51 tools, 21 errors); and it was about to click Delete without asking. Fix the sheet click (repro on 06e2c7ef8 and on main first) + rule: a delete/discard dialog choice asks the owner even with the app allowed, except in auto mode. Type: fix · Size: M · Blast: load-bearing · Suited: Opus.
- [x] **fix/desktop-win-window-scope** (owner 2026-12-18 «sì, correggi i due difetti»): two Windows helper defects on main. (1) HIGH, privacy: `desktop_tree` also returns the windows behind the one asked for, texts included (`native/desktop-win/src/tree.rs` `descend` follows the root's siblings), so a never-capture app can be read and a node of another app's window passes the fingerprint. (2) `ctrl`+letter goes out as a Unicode packet, so `ctrl+w` types «w» in Notepad. Type: fix · Size: S–M · Blast: load-bearing · Suited: Opus + fresh-context Review. Doc: `docs/fix/desktop-win-window-scope.md`.
- [ ] **fix/desktop-win-store-apps** (owner 2026-12-18 «sì, correggi le app dello Store»): on Windows every Microsoft Store app is listed as `ApplicationFrameHost`, so a never-capture entry with the app's own name blocks nothing (measured: listing, tree and screenshot all go through). The helper must report the real app inside the frame, and fail closed when it cannot tell. After fix/desktop-win-window-scope (same files). Facts and recommended fix: `docs/fix/desktop-win-window-scope.md`, «Measured: never-capture and Store apps». Type: fix · Size: S–M · Blast: load-bearing · Suited: Opus plan, Sonnet exec, Opus fresh-context Review. Doc: `docs/fix/desktop-win-store-apps.md`.
- [ ] **fix/desktop-late-dialog** (owner 2026-12-18 «Ok»): a key that can press a button (Enter, Space, a menu letter), sent in a LATER step, confirms a dialog that has just opened without asking, on macOS and Windows; it bypasses the dialog rule of `docs/fix/desktop-sheet-dialog.md`. Before such a key the helper makes sure the app has processed the earlier input and checks for a window opened since the last look; if there is one, the dialog rule decides. No guessed wait. After fix/desktop-win-window-scope, fix/desktop-finder-select and fix/desktop-app-identity (same files). Type: fix · Size: M · Blast: load-bearing · Suited: Opus plan, Sonnet exec, Opus fresh-context Review. Doc: `docs/fix/desktop-late-dialog.md`.
- [ ] **fix/update-desktop-helper** (owner 2026-12-19 «sì, aggiungilo»): `tentacle update` replaces only `tentacle`; the desktop helper (Mac, Windows) and the Mac voice helper stay old, and only the installer updates them — so a security fix in a helper (0.15.0, Windows window scope) does not reach who updates. Wanted: `update` also replaces the helpers that are already installed next to it, with the same SHA256SUMS check, says when the OS will ask for its permissions again, and a helper failure never breaks the update of tentacle itself. Type: fix · Size: M · Blast: cross-module · Suited: Sonnet plan, DeepSeek exec, Sonnet review
- [x] **fix/test-real-home** (owner 2026-12-18 «ok»): the test guard (`scripts/test-env-guard.ts`) sets only `process.env.HOME`; `os.homedir()`, `os.userInfo()` and spawned children still get the developer's real home, and a test rewrote a real browser host file that way. Every route gives the scratch home, under the gate and under a bare `bun test <file>`, with a test that fails when one does not. Type: fix · Size: S · Blast: contained (test tooling) · Suited: DeepSeek. Doc: `docs/fix/test-real-home.md`.
- [ ] **fix/desktop-background-windows** (owner 2026-12-16 «Sì, pianifica e parti», answering Q1 of fix/desktop-app-grant-repeat): a window that is not frontmost no longer blocks or stops desktop control — act via accessibility in the background (AX / UI Automation) without touching the person's mouse, else bring it to the front and proceed; a closed window stays a clear error; the person's input still stops it; also one grant for launch-by-bundle-id + window-by-name. Doc: `docs/fix/desktop-background-windows.md`. Type: fix · Size: L · Blast: load-bearing (desktop safety semantics, native Mac + Windows helpers) · Suited: Opus plan + exec, fresh review.
- [x] **fix/acp-text-whitespace** (owner's live Zed test 2026-12-16): ACP text chunks go through `untrustedText` (one line, trimmed) per delta → words glued, newlines lost in Zed; stream model text verbatim minus control/bidi chars. Type: fix · Size: S · Blast: contained · Suited: Sonnet.
- [ ] **fix/privacy-manifest-device-id** (owner 2026-12-16 App Privacy = Device ID / App Functionality): `expo.ios.privacyManifests` in app.json so PrivacyInfo.xcprivacy declares the same; must merge before build 19. Type: fix · Size: S · Blast: contained · Suited: Sonnet.
- [ ] **feat/live-video-hd** (owner 2026-12-16 «voglio alta definizione (o quantomeno la possibilità di scegliere)» → «Sì, subito»): the live Mac video on the phone is capped at 1440 px, 6 Mbit/s and QP floor 38 (blurry) → a phone choice «Qualità: Automatica / Alta definizione» (native size, ~20–25 Mbit/s locally, low QP floor, HEVC if it helps), additive on the signalling; mockups first; measured on the second test Mac. Doc: `docs/feat/live-video-hd.md`. Type: feat · Size: M · Blast: cross-module (Mac helper stream policy, signalling field, mobile) · Suited: Sonnet exec, Opus review.
- [ ] **feat/voice-conversation** (owner 2026-11-15, plan APPROVED) — hands-free voice conversation on the Mac and the iPhone (realtime-voice V2 + phone edge, background/locked screen in v1). Doc: `docs/feat/voice-conversation.md`. `Type: feat · Size: L (10 S/M slices) · Blast: load-bearing (C3 voice-turn profile) · Suited: Opus plan, DeepSeek slices, mandatory fresh review`. Code after `feat/voice-dictation` + `feat/mobile-voice` merge; spikes C1 (Mac) and P1 (iPhone, owner-assisted) can run now.
  - [ ] **feat/voice-mac-engine** (owner 2026-12-16 «Sì, riparti col Mac»; plan slice C1b): Mac voice helper v2 — sink-node capture, AGC off, voice warm-up, hush; duplex default from the owner's short run (`owner-run-short.sh`, ~2.5 min). Type: feat · Size: M · Blast: contained · Suited: Sonnet.
  - [ ] **feat/voice-tui-conversation** (owner 2026-12-16; plan slice C4): TUI voice conversation — config, adapter, `/voice`, strip; AirPods/Mac mic; then the owner's live C5 checklist. Type: feat · Size: M · Blast: cross-module · Suited: Sonnet + Opus review.
  - [x] **fix/voice-listen-language** (found 2026-12-18 while preparing the owner's live voice test, which it blocks): the conversation mode ignores `voice.language`. `listen` carries no language and the Mac helper hardcodes `.auto` (`native/voice-mac/Sources/TentacleVoice/TentacleVoice.swift:409`), so an Italian speaker on an English Mac is transcribed as English («apri Mail» → «Agrimail»). Type: fix · Size: S · Blast: cross-module (helper protocol) · Suited: Opus. Doc: `docs/fix/voice-listen-language.md`.

- [ ] **eval/wake-word** (owner 2026-11-20, after feat/voice-conversation): hands-free voice with tentacle always listening — window in the background, or even terminal CLOSED — woken by "Hey <name>" like Siri/Alexa. Mac: a launchd agent (voice-only client of `serve`, like `connect`; reuse `tentacle-voice`) with an on-device wake-word engine (openWakeWord / Porcupine / Apple on-device speech — compare CPU, accuracy, licence, custom word); nothing leaves the Mac before the wake word; mic indicator always on. iPhone: no always-listening with the app closed (iOS) — use App Intents ("Ehi Siri, chiedi a tentacle…"), the Action button, AirPods; background listening only inside an active audio session (battery, App Review). Check docs/eval/local-relay.md (always-on local process: NO-GO then — say what differs). Type: eval · Size: M · Blast: load-bearing (always-on mic, new client) · Suited: Opus eval.
- [ ] **eval/deepseek-efficiency** (owner 2026-11-17: "deepseek vaneggia e probabilmente va in loop … voglio poterlo usare ma dopo averne efficientato l'utilizzo"; DeepSeek runs ONE task at a time until settled) — [doc](docs/eval/deepseek-efficiency.md): 228 DS logs mined. Causes: model-run verification (20% of calls, 612 full suites where 228 is the floor, suite 487 s > 120 s shell timeout), sleep-polling (30.7 h asleep, 221 timeout kills), read sprawl (50% of calls). Fixes: brief + gate-by-script + watchdog caps (orchestration), `shell_output` wait / sleep guard / usage summary / loop detector (product). 6 owner questions. Type: eval · Size: M · Blast: none (eval) · Suited: Opus.

- [ ] **feat/mobile-visual-baseline** (owner 2026-11-21, after BF2): DETERMINISTIC visual regression for the iPhone app — Maestro flows save screenshots (light+dark, fixed mock-model data, fixed clock/status bar), a script compares them pixel-wise (tolerance) with owner-approved baselines committed under `apps/mobile/e2e/baselines/`; only the CHANGED shots go to a model for review. Why: an Opus QA sweep that looks at every screenshot cost ~7.7 $ (176 turns, 104 shots, 23.5M cache-read tokens, 19/11). The full SMOKE PASS moves to the owner's LOCAL Qwen (vision on, free) via `~/bin/tentacle`; Opus only judges the new features. Gate: `scripts/e2e-gate.sh` reds that are not known reds block the build regardless of any model verdict. Type: feat · Size: M · Blast: contained · Suited: Opus plan, DeepSeek exec.
- [ ] **eval/mobile-file-attachments** — PDFs already attach from the phone (feat/mobile-pdf-ocr). ONLY open: other document types (txt, csv, docx…). (narrowed by the owner 07/12; full text in docs/TODO-done.md)
- [ ] **feat/mobile-pdf-ocr** (owner 2026-11-20): attaching a SCANNED PDF from the phone fails — repro (`.tentacle/tmp/pdf-attach-repro/`): 2 pages, 0 chars per page → daemon refuses "no extractable text — it looks scanned; OCR is not supported" (`core/src/pdf-text.ts` `attachedPdfText`, `daemon/src/prompt-documents.ts:143`). Proposal: OCR ON THE PHONE before upload (iOS Vision `VNRecognizeTextRequest` on pages rendered with PDFKit; offline, private — the image never leaves the phone), sent as text with a "testo da scansione" note; honest error when OCR finds nothing too. Check Mac TUI parity (macOS Vision on the laptop for `/attach`). Type: feat · Size: M · Blast: cross-module · Suited: Opus plan.
- [ ] **feat/mobile-app-icon-variants** (owner 2026-11-29 ~23:15 «impostazione nell'app per cambiare colore al mascot/background nell'icona nella home» → «sì») — an «App icon» setting (Settings) with a grid of PRE-BUNDLED alternate icons (iOS `setAlternateIconName`: only icons shipped in the bundle, no runtime colours; iOS shows its own «You have changed the icon» alert, not suppressible — never use private APIs). A fixed set of ~6–8 tentacle × background combinations, each also in the iOS 18 dark/tinted variants (today: `apps/mobile/assets/icon-ios-{light,dark,tinted}.png`, app.json `ios.icon`). Combos must differ by CONTRAST/shape too, not hue alone (owner colour-blind). Expo: an alternate-icons module (pick a maintained one; config plugin) + a needs-a-new-build note. MOCKUPS FIRST (.tentacle/mockups/mobile-app-icon-variants/: the icon set on a home-screen grid light/dark/tinted + the Settings picker, ≥2 variants), owner picks the combos. Type: feat · Size: S–M · Blast: contained (apps/mobile + assets) · Suited: Opus mockups, Sonnet exec + simulator check.
- [ ] **eval/container-sessions-mobile** (owner 2026-11-18: "mi piacerebbe poter da mobile controllare una sessione eseguita in un container") — today NO: the phone sees only `serve` sessions; `run --image`/`attach` and session-hop (`/move` into podman/docker) are TUI-only, `serve` has no `--image`. Options to weigh: (A) `serve` runs chosen sessions' WORKSPACE in a container/pod (daemon + model key stay on the Mac via the existing reverse model tunnel, §7 "compute next to the code, identity with the user"), exposed to the phone like any serve session; (B) a phone "Move to container" (session-hop from the phone); (C) detached `run` sessions listed and attachable from the phone through the laptop. Security: pod not trusted, single broker, persistence. Type: eval · Size: — · Blast: load-bearing if built · Suited: Opus eval.
- [ ] **feat/mobile-masked-view-shimmer** (owner 2026-11-18) — ONLY if the svg-native glyph-clipped Thinking shimmer of feat/mobile-thinking-images (S0-a) does not hold on device: add `@react-native-masked-view/masked-view` (native-driven, glyph-clipped) — a new native dependency, needs a full iOS build. Until then the fallback is a static "Thinking" + seconds. Type: feat · Size: S · Blast: contained · Suited: Opus.
- [ ] **feat/attachment-get** (owner 2026-11-18, from mobile-thinking-images Q2) — a protocol method + daemon handler to fetch a message's image bytes by attachment id, so photos show after reload and on other devices (today only the sending phone's own copies, newest 60 / one week). Type: feat · Size: M · Blast: load-bearing (protocol + daemon) · Suited: Opus plan + exec.

- [ ] **feat/relay-push-split** (owner 2026-11-15; plan done) — public always-on push service decoupled from the closable data relay. Remaining owner questions open. Type: feat · Size: L · Blast: load-bearing.

- [ ] **fix/mobile-dictation-quality** (owner 2026-11-16, iPhone build) — (1) no visible feedback while holding the mic; (2) transcripts of 1–2 nonsense words. First hypothesis: the `auto` locale follows the iPhone language (en-US vs Italian speech). Voice is behind Settings → Beta (off) until this passes. Needs a dev build on the owner's phone. Type: fix · Size: M · Blast: contained.

- [x] **fix/confinement-emfile** (MERGED 10/12 86465e17) (reviewer of `fix/main-gate-flakes`, 2026-11-17; split out, NOT fixed there) — `packages/exec/src/host-execution.ts` `safeRealpath`/`entryExists` swallow every errno and fall back to the lexical path; under fd pressure `realpathSync` throws `EMFILE`, so a lexical `/var/…` target is compared with a realpath'd `/private/var/…` root and a write INSIDE the project is refused (fails closed, no escape). Evidence: gate log `.tentacle/tmp/main-gate-flakes/mobile-session-actions-gate-main-1.log:17` (confinement F2), probes `probe-realpath-emfile.ts` / `repro-confine-emfile.ts` there. A first attempt (WIP `6b51238a`: errno whitelist + retry + `pathCall` seam) broke `cli/test/wiring.test.ts` "buildAgent always hands the runner config.projectDir" and `model-proxy.test.ts` "hostile pod…" (`ENOENT lstat '/repo/sub'`; exact mechanism not diagnosed) — the redesign must keep non-existent roots working and be red-tested against both. Type: fix · Size: S · Blast: cross-module · Suited: Opus.

- [x] **fix/serve-log-store-s11-env-leak** (closed 10/12, not reproducible after the TMPDIR fix — docs/fix/test-flakes-recheck.md) (reviewer of `fix/main-gate-flakes`, 2026-11-17) — S11 (`packages/daemon/test/serve-log-store.test.ts`, 200 SIGKILLs) intermittently scores `loads 0/200` ONLY inside the full `bun test` (seen in 15.8 s: the children exited on their own almost at once, since a child that never printed `ready` costs 20 s). It passes alone (3/3) and with all of `packages/daemon` (1383 pass); a later full run (171f42fc) was green. Hypothesis: a test in another package leaks process state (likely `process.env`) that `Bun.spawn` passes to `fixtures/serve-crash-child.ts`. Diagnostic already in place: on failure the message is `loads N; exit X: <stderr>` of the first child that died by itself. Next: capture that message from a red full run, find the leaking test, isolate the child's env (an explicit `env:`) or fix the leak. Pre-existing (main's blind-kill version fails the same way). Type: fix · Size: S · Blast: contained · Suited: Opus.



- [ ] **feat/mobile-sensors** (was eval/mobile-polar; **APPROVED 07/12**, doc `docs/feat/mobile-sensors.md`: S0 spike first, S1→S2→S3 queued, S4–S5 right after the S0 spike passes (owner 07/12: no longer after P2b), S8 parked; privacy warning only for anthropic/openai by default) (owner 2026-11-20: "facciamo direttamente le cose fatte bene" — NATIVE Polar support in the mobile app as a deliberate exception, Apple Watch later; ~~blocked until voice-conversation closes~~ — owner 20/11 ~10:30: write the eval/plan NOW (Opus, personal); build order decided after it; **design for future devices from day one** (owner 20/11): a device-agnostic BLE/sensor layer — device registry + pairing/connection lifecycle, a common timestamped sample model (`hr`, `rr`, `ecg`, `acc`, …), store-and-forward, the `sensor/*` protocol and the daemon tools all speak "sensor + channel", never "Polar"; the Polar SDK is ONE driver behind that interface, the standard BLE Heart Rate Service (0x180D) a second driver for any HR strap, so a new device = a new driver, not a redesign) — live data from the owner's Polar H10 while RUNNING OUTDOORS with only the phone (or the Watch, later) reaches a tentacle; first use: a hands-free voice coach with feat/voice-conversation.
  - **Phone (native, in the build):** official Polar BLE SDK — HR, RR (→ HRV), ECG 130 Hz, accelerometer 25–200 Hz, skin contact, battery; pairing UX in Settings; BLE-central (+ location for pace/route?) background modes, screen locked; on-phone live view (HR, zone written not only coloured — owner-colorblind, sparkline) that works OFFLINE; store-and-forward while the network drops, dedup on the daemon; phone-side reduction (e.g. ECG only on request) to save battery/cellular.
  - **To `serve`:** new `sensor/*`-style protocol surface (E2E relay); the daemon keeps a bounded recent window.
  - **Model side:** daemon tools (heart rate / HRV / zones over a window, ECG snapshot, derived respiration, cadence, movement — ectopic beats indicative, never diagnostic) as a `tool-toggles` group (e.g. `sensors`), off when no strap is paired; optional threshold wake-up of a turn (like a background-job end). Data reaches the model only through these tools, never auto-injected.
  - **Privacy:** health data → warning when the model is not local.
  - Parked, not dropped: a GENERIC package-declared phone-capabilities layer (`ble`/`location`/`motion`/`health` catalogue + per-package consent + declarative UI) — reconsider if a second sensor appears. Rejected for live use: HealthKit via Polar Flow, Polar AccessLink (post-session only).
  Open for the eval: Mac parity (no strap on the Mac), pods (sensor data stays on `serve`), battery budget, location in v1 or later, Watch path (the H10 accepts 2 BLE connections). Type: eval · Size: L (umbrella → S/M slices) · Blast: load-bearing (new protocol surface, background modes, health data) · Suited: Opus eval on main, fresh-context review.
- [ ] **eval/android-parity** (owner 2026-11-30 «sì, aggiungi l'eval Android») — what it takes to ship the phone app on Android at parity with iOS. Today: only `app.json` `android` adaptive-icon assets and a few Android-aware code paths (back button in sheets); NO `android/` project, no build, no emulator e2e, no Play Console. Measure: (1) how much of `apps/mobile/src` runs unchanged (a first internal build on an emulator, the e2e flows that pass); (2) what must be rebuilt — push (APNs via the relay → FCM; relay change), the iOS-only native parts (`targets/`: notification service extension, Live Activity, widget; `modules/`), Face ID → BiometricPrompt, haptics/switch look; (3) the gates (Android e2e lane in scripts/e2e-gate.sh, CI), signing + Play Console; (4) cost per slice and order. Output: docs/eval/android-parity.md, decision for the owner. **Where (owner 30/11):** every Android install (SDK, emulator, JDK, Studio) and build runs on the M1 (the Android dev environment), never on the M4. Type: eval · Size: M · Blast: contained (doc only) · Suited: Opus.
- [ ] **eval/mobile-native-swiftui** (owner 2026-11-15, low priority) — could the iOS app be even smoother/more beautiful with native Swift? Stance: stay on React Native/Expo (native UIKit components already) and adopt SwiftUI only where it pays: (1) MEASURE first — the conversation with thousands of streamed rows on the owner's iPhone 12 Pro (frame drops, scroll, memory); (2) candidates: a high-performance virtualized (or native) transcript list, real system sheets/menus, iOS 26 materials (Liquid Glass) via Expo UI / a local Swift module, interactive sheet gestures; widgets/Live Activity are Swift anyway (task 18). A full Swift rewrite is out (Android lost, two codebases) unless the measurements say otherwise.


## Open follow-ups (sub-items of done tasks)

Kept by the 2026-11-26 clean-up: open sub-items whose parent task is done.

- [ ] **wez-engine: accept an identical duplicate tool-call parameter** (owner 2026-12-08, variant B; NOT a repo task —
      a patch to our audited wez-engine copy on the GPU box): its XML parser refuses a call whose `<parameter=…>`
      repeats (`src/text/tool_call_parser.cpp:487`, DuplicateParameter) and returns the whole call as plain text.
      Accept it when the repeated value is IDENTICAL (keep one), still refuse different values; rebuild, re-run the
      public suite before it becomes the default. tentacle's side is `fix/qwen-xml-toolcall-leak` (queued).
- [ ] **feat/steer-wakes-wait** (owner 2026-12-08, debt of `docs/feat/shell-wait-and-usage.md:237`):
      a user message sent while the model blocks in `shell_output{wait_s}` (cap 600 s,
      `packages/tools/src/background.ts:27`) — or another long foreground wait — is delivered only when
      the wait ends, up to 10 min later. A queued message (`session/enqueue`, steering) must WAKE the
      wait: it returns «[job · wait interrupted: the user sent a message]» (cursor untouched, the job
      keeps running), the loop injects the steer at that boundary and the model answers. Needs an
      agent-loop signal from the enqueue to the tool's AbortSignal-like wake (never abort the job;
      never serialize the RPC peer, AGENTS §7). Tests: steer during a wait → reply within ~1 s; output
      after the wake still readable. Type: feat · Size: M · Blast: load-bearing (agent loop) · Suited: Opus.
- [x] **fix/shell-inner-timeout** (MERGED 9810f83b) (owner 2026-12-08, follow-up of `docs/feat/shell-wait-and-usage.md` B2):
      a command's own `timeout N …` is good hygiene and stays allowed (no «make a job» nudge — a job is
      for a process that keeps running), BUT when N ≥ the call's limit (the shell tool's `timeout`,
      default 120 s, `packages/tools/src/builtins.ts:569`) the tool kills it first and the model sees
      «killed — timed out after 120s» without knowing why. Add a WARNING (not a refusal) to the result:
      «your `timeout 160` is longer than this call's limit (120 s) — set the tool's `timeout` to ≥ 170».
      Pure module beside `sleep-guard.ts` (standalone `timeout N[s|m|h]` statements, same separator
      rules), unit tests red first. Seen live: `timeout 160 chrome --headless …`.
      Type: fix · Size: S · Blast: contained · Suited: Sonnet.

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
- [ ] **pod-turn-auto-continue** (owner 2026-11-07, live test of `feat/session-log`) — when a pod daemon dies mid-turn and the laptop recreates the session (reseed), the interrupted turn is NOT resumed: the agent waits for the user. Owner wants an automatic "continue" after the recreate — OPT-IN setting, default OFF, never under manual tool approval unless explicitly enabled (owner 2026-11-07), like the `serve` daemon does for suspended turns (`docs/feat/suspended-turn-resume.md`). Separate task, after `feat/session-log`; size/blast to be planned. Related: the silent turn end after a daemon kill (investigation `.tentacle/tmp/silent-turn-end/findings.md`) — the TUI must at least SAY the turn was interrupted.
- [x] **fix/silent-turn-end** (MERGED 10/12 880bcda0) (S–M · cross-module · no protocol/format; owner 2026-11-07) — NOT a regression of `feat/session-log` (same on main): when a pod daemon dies mid-turn the client fails the turn and the TUI adds a ⚠ row, but the recreate's `history` activity (`client/src/remote-session.ts:1123`, applied in `drainHeld`, `tui/src/App.tsx:1427`) REPLACES the transcript and wipes that display-only row → the TUI goes silently idle. Fix in a pure module (keep/re-add the notice after the restored transcript). Owner-approved text: `⚠ Daemon lost: turn interrupted. Type to continue.` (no `RpcError:` prefix). Findings + in-process repro: `.tentacle/tmp/silent-turn-end/findings.md` (copy into the task doc). (stale? last touched 2026-11-07)
- [ ] **recreate-interrupted-marker** (LOW, owner 2026-11-07) — verify first: after a pod recreate mid-TOOL, is the cut call closed for the MODEL with an explanation (like `serve`'s "interrupted: the daemon restarted during this turn", `daemon/src/persisted-session.ts:516-556`)? Only matters when a tool was killed mid-execution (half-done side effects); if missing, a small load-bearing fix.
- [x] **feat/subagent-unknown-type-note** (owner 2026-11-08, rename review Q1): an `agent_task` whose `subagent_type` names no known type still runs on the default `general`, and its tool_result now says so in one line ("unknown type X, ran as general") so the model knows. Separate small task, after the subagent-live tasks. Type: feat · Size: S · Blast: contained. (stale? last touched 2026-11-08)
- [ ] **feat/attachments** (owner 2026-11-12: attach PHOTOS from the TUI on the laptop first — drag a file into the terminal / paste a path / `/attach`; promoted from eval, [umbrella](docs/feat/attachments.md) §Promotion): sub-tasks in order 1 `attachments-core` **MERGED 9baa0ba 2026-11-12** (silent merge per owner rule: Opus review 1H 3M → fixed, Opus r2 PASS; main gate 7016/3/0; needs `bun install` after pull — providers/client gained a workspace dep) ([doc](docs/feat/attachments-core.md), M load-bearing, bump PROTOCOL_VERSION 23, new critical log entries `media_message`/`media_replace`) → 2a `attachments-upload` → 2b `attachments-prompt` ([doc](docs/feat/attachments-prompt.md), M load-bearing, plan APPROVED by night delegation 2026-11-12, no protocol bump) → 3a `attachments-tui-detect` (may run in parallel) → **3b `attachments-tui` = the owner's goal** → 4 `attachments-durable` → 5 clipboard image paste → 6 **client downscale/resize** (owner: images up to 15 MB, no resize for now — resize later here). Owner: attachments sub-tasks merge WITHOUT asking after Opus PASS + green gate. Type: feat · Size: L (split) · Blast: load-bearing.
- [ ] **eval/attachments-audio-video** (owner 2026-11-13): the mobile app must support attachments — photos/camera in mobile task 13 (compose) via `attachment/put`, image rows in task 12 (transcript) — AND audio/video files. Audio/video is new scope beyond images: which providers/models take audio or video input, a transcription fallback for models that do not, size caps and chunked upload limits, where `serve`/pods store them (durable like attachments-durable), how the TUI and the phone show them. Bonus (owner 13/11): general tentacle support for live VIDEO STREAMS (e.g. a camera or screen stream the model watches, in the TUI and on the phone) — evaluate feasibility (which models take streaming video, frame sampling vs native streams, bandwidth over the E2E channel, cost) as a separate section; may become its own task. Decide here before any code; then promote to feat. Type: eval · Size: — · Blast: load-bearing (protocol, persistence) · Suited: Opus.
- [ ] **eval/binary-frames** — **OWNER VERDICT 20/11: all recs, Q2 = clean break (binary-only, app unpublished); BF2 `feat/noise-binary-carrier` MERGED 21/11 4ff17b7f; next slice BF3 `feat/channel-bytes`** — (owner 2026-11-13: "ogni efficientamento è da perseguire") (owner 2026-11-20: QUEUED — Opus eval on condo after fix/inject-bin-dir-probe): the wire is JSON-RPC TEXT; image bytes travel base64 inside `attachment/put` (256 KiB chunk = 349 528 chars, `protocol/src/attachment-upload.ts:28`) — +33% bytes plus JSON encode/parse and a string copy per chunk, on every hop (laptop→daemon, pod tunnel, Noise E2E channel to the phone). Evaluate a pure-binary path for blobs (and later audio/video/streams, see eval/attachments-audio-video): binary frames next to JSON-RPC on each `DuplexChannel` (WebSocket binary frames, stdio/k8s-exec/docker byte streams with a length-prefixed framing, Noise frames are already bytes), how a request references its binary payload, back-pressure, version negotiation (protocol bump rules §7), Hermes support on the phone; measure before/after (bytes on the wire, CPU, latency for a 15 MB image). Type: eval · Size: — · Blast: load-bearing (transport, protocol) · Suited: Opus.
- [ ] **eval/session-tree** (owner 2026-11-09: FIRST thing after the sub-agent tasks 6b → 8 → 7 → 9 — and, owner 2026-11-10, after the 3 explore-loop tasks — before `feat/logs-cmd`): should the session log become a TREE (each entry has `id` + `parentId`, a moving "current leaf"; branch from any earlier message, the old branch stays in the same file), as pi does (`/tree`, `/fork`; verify pi's format first)? Candidates it could subsume cleanly: `clear-fork-history` (the old chat becomes a branch, not a separate session), superseded history of compaction/`context_reset` (`sessions.keepSuperseded`), rewind/retry from a message, a summary of an abandoned branch, and possibly the §7 rewrite machinery (atomic segment rewrite, set-aside files, "append only what the file lacks") if the log becomes append-only. Costs to weigh: on-disk format change (`schemaVersion` bump, old logs), a file that never shrinks (load time, leaf index), two writers (laptop + `serve` daemon) appending to one tree, `session/log` reads over the wire, sub-agent markers. Type: eval · Size: — · Blast: load-bearing (persistence, §7). Doc `docs/eval/session-tree.md` (opus 2026-11-10: recommends B + "rewind carries its lesson", no format change; owner questions Q1–Q10 open). (stale? last touched 2026-11-10)
- [ ] **fix/detach-open-items** (owner 2026-11-09: right AFTER `eval/session-tree`, before `eval/parallel-tasks`): DeepSeek read-only triage on main 34aab38 of the detach-live candidates + `fix/detached-autowake-followups` (repros were in `.tentacle/tmp/detach-triage/`, gitignored — re-derive). FIXED: footer `↑0 ↓0 · ctx 0%` after attach (e506a1e + 7ee6dc2); `attach` without `--profile` (`main.test.ts` "round 10 / owner A"). OPEN, to group into tasks when planned: (3) Enter typed for `/quit` approves a permission ask that just opened — no age guard, `permission-reply.ts:118`, every key routed to the dialog `App.tsx:2534` (S · contained; safety-relevant, first); (4) `MultiEdit` ask shows `—` — no `fs_multi_edit` case in `describeToolCall` `agent/src/permission-gate.ts:36-64` (S · contained); (5) `[resume] … — (empty)` after exit — the pre-mount line is suppressed only for `live:true` `cli/src/tui-sessions.ts:121-128`, and the title comes from the first non-note user message only `agent/src/session-store.ts:73-80` (S · contained); (9d) `ps` says `1 background job(s) running` ~30 s after the job exited — `job_exit` never clears `jobs`, only the 30 s poll does `cli/src/relay-state.ts:112-113,150-151` (S · contained); (7) `dispose()` takes no `seal` → false `not saved` line, `cli/src/local-runtime.ts:785-791` vs `:797,:861` (S · load-bearing); (2) `thinking…` timer starts at attach — turn start time not on the wire (`TurnStartSchema` / `SnapshotTurnSchema`), `App.tsx:1539` (M · cross-module, protocol field); (8) a TUI closing during ITS model call cancels the turn for the other TUI — `daemon/src/connection.ts:147-153`, no re-routing of an in-flight call (M–L · load-bearing); (9a) F6 refused-wake streak re-arms the relay's idle deadline forever `relay-state.ts:107-113` (S · contained, accepted debt); (9b) F7 weak test bounds `relay.test.ts:2763`, R-W4 no mutation (test debt); (9c) F8 `handedWakeRef` in `App.tsx` and the refusal predicate in `relay.ts:408` → pure modules (S · cross-module). O3 (`fix/detached-tui-sighup-kills-tool`) stays its own entry (needs docker + real keys). (stale? last touched 2026-11-14)
- [x] **feat/config-show** (owner 2026-11-08, `docs/eval/config-cli.md`, task 5/5): `tentacle config show [key] --origin`: the effective value and where it comes from. Type: feat · Size: M · Blast: cross-module. (stale? last touched 2026-11-08) **Closed 2026-12-18 (owner «sì, chiudilo come già coperto»): `tentacle config list` already shows every effective value with its origin (feat/config-list-effective); no code written.**
- [x] **feat/pod-laptop-only-notice** (owner 2026-11-05, config-carry Q5): when a session runs in a pod/container, the laptop says once which of ITS setup does not apply there — `hooks`, `mcpServers`, `PROMPT.md`, `agents/` — like the existing packages line (`main.ts:641-646`; `docs/container-config-sources.md` §3.3, eval project-config rule 10). Right after feat/config-carry. Then an owner discussion: what more can be carried into the pod/container (eval project-config Q9 MCP, skills, sub-agent defs). Type: feat · Size: S · Blast: contained. (stale? last touched 2026-11-05)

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

- [ ] **Capability-based model switch** (owner 2026-12-08): when the session's model
      lacks a capability the turn needs, a model that has it answers instead —
      e.g. on Qwen4 NVFP4 (wez-engine, text-only) an attached image goes to Haiku
      (or a local vision model) instead of being refused. Today a model with
      `images: false` advertises no image input and the client refuses the attach
      (`packages/config/src/key-docs.ts:370`, `packages/cli/src/image-policy.ts`).
      To decide: per-turn hop vs caption-then-continue (a vision model describes
      the image, the main model answers), what the user sees (which model answered,
      in words), privacy (a local session's image leaving the house only with
      consent), other capabilities (audio, long context), config shape (a
      `fallbacks` map per capability). Type: eval · Size: — · Blast: load-bearing
      (agent loop, model routing) · Suited: Opus.
- [ ] **Interactive 3D in the chat** (owner 2026-12-08): a `scene3d` tool (declarative scene JSON, metres, named variants) drawn by our bundled three.js page — inline on the phone, braille wireframe + browser open on the Mac; physics evaluated (later slice, Rapier). **Eval:** `docs/eval/scene3d.md`. Type: eval · Size: L (to split) · Blast: cross-module · Suited: opus.
- [ ] **Motion in 3D scenes** (S1+S2 MERGED 440a9951: core + tool + viewer + TUI browser page; bench gate PASS static 87/90 = main, motion 18/18; NEXT feat/scene3d-motion-phone: phone + web chrome + e2e, speed control variant A chosen 12/12) (owner 2026-12-12 «un motore v8 in movimento»): scene3d mechanisms that move by themselves — a crankshaft at N rpm driving con-rods and pistons (V8, two banks at 90°), gears, doors — as an optional extension loaded on demand like physics; play/pause/restart + speed. **Doc:** `docs/feat/scene3d-motion.md`. Type: eval · Size: — · Blast: cross-module · Suited: Opus.
- [x] **feat/blender-tool** (MERGED, installable package extras/blender, live use PASS 12/12; was eval/blender-tool) (owner 2026-12-12 «facciamo valutazione se strumento built-in, installabile, mcp»): after the 12/12 bench (Qwen4 writes working bpy for Blender 5.3; renders in .tentacle/tmp/blender-bench/), decide how tentacle drives Blender — built-in tool, installable extension, MCP server (own or community), or just the shell — incl. security (bpy = code execution), sandbox, install/version drift, PNG + glTF to the phone/scene3d viewer. **Eval:** `docs/feat/blender-tool.md`. Type: eval · Size: — · Blast: cross-module · Suited: Opus.
- [x] **feat/session-video** (MERGED 12/12, SV1+SV2 phone verified on the simulator; SV3 web — check the doc; was eval/session-video) (owner 2026-12-12): videos `present`ed in a session (first: blender MP4 animations) play inline in the chat on phone/web/TUI-browser — native player vs WebView, caps, poster, autoplay/accessibility; prototype allowed, merge only on the owner's OK. **Eval:** `docs/feat/session-video.md`. Type: eval · Blast: cross-module · Suited: Opus.
- [ ] **feat/scene3d-gltf** (promoted 13/12: browser path verified on the sim; finishing the in-app path + framing/theme fixes before merge; was eval/scene3d-gltf) (owner 2026-12-12): the scene3d viewer loads glTF/GLB (static + animated) so Blender models are rotatable 3D in the chat — loader, offline CSP/data passing, size, materials, animation reusing the motion controls; prototype allowed, merge only on the owner's OK. **Eval:** `docs/feat/scene3d-gltf.md`. Type: eval · Blast: cross-module · Suited: Opus.
- [ ] **idea (parked): Unreal Engine** (owner 2026-12-12 «lasciamo solo l'idea in cantiere»): realtime photoreal 3D driven by tentacle — editor Python API / Remote Control API / community MCP, Pixel Streaming (WebRTC) to the phone. Open points: needs a concrete interactive use case; the only big GPU (home server) is busy with the model; LLM fit weaker than bpy (Blueprints visual, C++ builds). No work until the owner reopens it. Type: idea.
- [x] **feat/visual-api** (V1–V4 MERGED 12/12; V5 MCP Apps HTML not approved yet; was eval/visual-api) (owner 2026-12-12): one contract for everything the session draws (charts, diagrams, scene3d, images, apps) — a visual artifact + a renderer registry per client — so new visual tools, built-in or via MCP/extensions, render inline on TUI/phone/web without per-client wiring; security of third-party visuals, forward-compat, token cost, migration. **Eval:** `docs/feat/visual-api.md`. Type: eval · Size: — · Blast: load-bearing (protocol + every client) · Suited: Opus.
- [x] **fix/browser-click-coords** (MERGED 9280966e, live use PASS 12/12) (owner 2026-12-12, from Qwen4's feedback after a real run, verified in `.tentacle/tmp/browser-feedback/REPORT.md`): coordinate clicks in screenshot space mapped per shot (any screen/DPR, never one magic number), instant scroll on smooth-scroll pages, loading-tab message, stale-ref wording, outline pagination (owner «aggiungiamo anche paginazione»). Type: fix · Size: M · Blast: cross-module · Suited: Opus.
- [ ] **browser-polish** (owner 2026-12-13, Qwen4's 2nd feedback): spill message says the file is readable with fs_read (spill stays in the cache, decision 2026-11-05), «…» on cut click text, scroll says what is visible, detail-high hint on dense shots, refs-gone note in browser_read; enqueued as eval so nothing merges before an A/B (4 tasks × 3 runs, main vs branch) shows no regression. Type: fix · Size: S · Blast: cross-module · Suited: Sonnet.
- [ ] **feat/browser-auto-approve** (owner 2026-12-13, scope «Navigazione + invio moduli»): config key (default off) that auto-approves new-domain navigation and form submits; password/payment fields, destructive/payment controls and handed-over tabs ALWAYS ask; auto-approvals visible + logged; host config only (a pod can't enable it). Type: feat · Size: S–M · Blast: load-bearing (permission routing) · Suited: Opus + fresh-context review.
- [ ] **fix/browser-ask-banner** (owner 2026-12-13): with the app closed/in background, a browser `browser_action` ask (open a new site) does not show the top ask banner with the hand after reopening; reproduce shell vs browser asks on the simulator first, then fix the root cause. Type: fix · Size: S–M · Blast: cross-module · Suited: Opus.
- [ ] **fix/ask-flash** (owner 2026-12-13): an ask the host answers itself (browser.autoApprove, auto-accept) is still emitted to clients first, so the phone opens the approval sheet and closes it at once; clients must never present approval UI (sheet/banner/push) for it, while the auto-approval stays logged. Type: fix · Size: M · Blast: load-bearing (permission routing) · Suited: Opus + fresh-context review.
- [ ] **fix/swipe-axis-lock** (owner 2026-12-13, iPhone build 17 screenshots in `.tentacle/tmp/swipe-axis-lock/`): the Sessions swipe actions (Delete/Archive) miss the top border; a slight vertical scroll during or after a swipe hides the actions, and the transcript swipe-to-time has the same coupling → axis lock (a claimed horizontal swipe keeps the gesture until finger-up, and vice versa) for both swipes, and an open row closes only on a real scroll (> ~40 pt) or a tap elsewhere (changes sessions-swipe F14). Type: fix · Size: S–M · Blast: cross-module · Suited: Sonnet.
- [ ] **feat/model-sampling-params** (owner 2026-12-13, after the browser A/B bench: Qwen4 35B-A3B fell into 300–450-call repetition loops): per-model `topK`, `minP`, `presencePenalty`, `frequencyPenalty`, `repetitionPenalty` in config, wired like `temperature`/`topP` (OpenAI-compatible: `top_k`/`min_p`/`repetition_penalty` + the standard penalties; Anthropic: `top_k` only, the rest ignored with a notice). Then rerun the loop tasks with Qwen's recommended `topK: 20`, `presencePenalty: 1.5`. Type: feat · Size: S · Blast: cross-module · Suited: DeepSeek.
- [ ] **fix/browser-type-real-input** (owner 2026-12-13, browser A/B bench: Trenitalia's station autocomplete never opens): `browser_type` sets `el.value` at once + synthetic `input`/`change` (`apps/browser-extension/src/page.js:888-917`), no key events and `isTrusted:false` → autocomplete/React inputs ignore it. Repro red on trenitalia.com first, then type like a user (CDP `Input.insertText`/`dispatchKeyEvent`, the old path as fallback), verify in the bench. Type: fix · Size: M · Blast: cross-module · Suited: DeepSeek.
- [ ] **fix/pair-in-container** (owner 2026-12-15 «senza avviso alcuno, il comportamento deve essere lo stesso di un tentacle eseguito su pc»): `tentacle pair` / `daemon --pair` refuse inside Docker/Podman/Kubernetes (`packages/cli/src/workload.ts:14`, `pair.ts:506`; orchestrator decision pair-offline OD5, never asked) → remove the refusal entirely, no warning, no flag; the `[y/N]` gate stays the only control. Replaces the `--container-host` plan of eval/daemon-in-container. Type: fix · Size: S · Blast: load-bearing (pairing trust) · Suited: Opus review.
- [ ] **fix/model-switch-in-pod** (owner 2026-12-15 «Si», unowned-decisions audit #1): `/model` + profile switching are refused in every container/pod session (`client/src/remote-session.ts:122`, `daemon/src/session-host.ts:796`; model-switch.md D7, planner, never asked) → work like on a PC, switch applied on the laptop (the key/endpoint still never leave it; a pod can't pick a model by itself). Type: fix · Size: M · Blast: load-bearing (§7 model on the laptop) · Suited: Opus review.
- [ ] **fix/max-iterations-unlimited** (owner 2026-12-15 «Si», unowned-decisions audit #2): a turn stops after 16 model rounds by default (`config/src/defaults.ts:11`, `agent/src/agent.ts:1890`; never decided, initial commit) → default unlimited (-1); an explicit cap still works; sub-agent cap untouched (owner question). Type: fix · Size: S · Blast: cross-module (agent loop default) · Suited: DeepSeek.
- [ ] **fix/shell-timeout-to-job** (owner 2026-12-15 «Ok», unowned-decisions audit #3): `shell` kills a foreground command at the default 120 s (`tools/src/builtins.ts:570`; never decided) → at the default limit the running process becomes a background job (partial output + job id), no kill; an explicit `timeout` and an abort still kill. Type: fix · Size: M · Blast: cross-module (shell tool, jobs) · Suited: DeepSeek + Sonnet review.
- [ ] **feat/attachments-mid-turn** (owner 2026-12-15 «Ok», unowned-decisions audit #4): attachments are refused while a turn runs (`tui/src/attach-draft.ts:322`; attachments-tui.md decision 7, enqueue/steer text-only, orchestrator) → images/documents in queued messages and mid-turn steers, every client, no silent drop on version skew. Type: feat · Size: M · Blast: load-bearing (protocol + agent loop) · Suited: DeepSeek + Opus review.
- [ ] **feat/app-publish-in-pod** (owner 2026-12-15 «Ok», unowned-decisions audit #5): a pod session is never offered `app_publish` (`cli/src/wiring.ts:1705`; session-apps-publish.md D1, orchestrator interim cut) → build P4 now: the laptop-side `ProxyAppPublisher` (pod requests, laptop re-checks + asks + uploads with its own key). Type: feat · Size: M · Blast: load-bearing (pod → laptop effect, §7) · Suited: DeepSeek + Opus review.
- [ ] **fix/browser-setup-linux-browsers** (owner 2026-12-15 «ok grazie», unowned-decisions audit #6): `browser setup` on Linux knows only Chrome stable + Chromium (`cli/src/browser-install.ts:129`; never decided) → add Brave, Edge (stable/beta/dev), Chrome Beta/Dev; Snap/Flatpak only after a real Linux test (later). Type: fix · Size: S · Blast: contained · Suited: DeepSeek + Sonnet review.
- [ ] **feat/model-switch-persist** (owner 2026-12-15 «ok procedi», unowned-decisions audit #7): a `/model` switch lives only in daemon memory (model-switch.md D3; never decided) → persist it as a non-critical session-log entry and restore it on `--resume`, `serve` restart and reload; a removed model falls back to the start model with a notice; `--model` wins. Type: feat · Size: M · Blast: load-bearing (§7 persistence) · Suited: Opus plan/review.
- [ ] **feat/context-recovery-everywhere** (owner 2026-12-15 «ok procedi», unowned-decisions audit #9): the recovery ladder runs only for the main agent and only once per turn (context-recovery-ladder.md D4/D5; never decided) → sub-agents compact too; it can run again in a turn after a completed round (progress guard, no loop). Core loop: harness bench vs main before merge. Type: feat · Size: M · Blast: load-bearing (agent loop) · Suited: Opus plan/review.
- [ ] **fix/run-model-alias** (owner 2026-12-15 «ok procedi», unowned-decisions audit #10): `run`/`attach --model <alias>` and `TENTACLE_MODEL=<alias>` are refused (model-providers.md OD14; never decided) → record the entry name + provider instead of a bare model ID, so the alias works like on the laptop; a removed entry falls back with a notice. After feat/model-switch-persist. Type: fix · Size: M · Blast: load-bearing (run record, model routing) · Suited: Opus plan/review.
- [ ] **fix/heic-linux** (owner 2026-12-15 «ok procedi», unowned-decisions audit #12): HEIC reading works only on macOS (`tools/src/heic-convert.ts:237`; Linux left as an unasked follow-up) → on Linux use an installed `heif-dec`/`ffmpeg` with the same bounds (temp copy, timeout, memory cap, bwrap if present); none → say what to install. Type: fix · Size: M · Blast: cross-module (image tools, subprocess) · Suited: DeepSeek + Sonnet review.
- [x] **eval/generic-ask** → PROMOTED 2026-12-17 to `docs/feat/generic-ask.md` (all owner questions answered; slices below) (owner 2026-12-15 «ok procedi»): one generic confirmation UI on every client: the daemon sends options (label, allow/deny, danger) + details, clients draw them and answer by option id; no per-kind client code (today `apps/mobile/src/permission-sheet.ts` rebuilds options per kind, duplicating `daemon/src/permission-map.ts`). Eval + mockups first. Type: eval · Blast: load-bearing (all clients, protocol, broker).
  - [ ] **feat/generic-ask-wire** (S1) — wire shape: same names, new option shape (D1–D4). Type: feat · Size: L · Blast: load-bearing · Suited: Opus.
  - [ ] **feat/generic-ask-quick** (S2) — auto-accept, the single broker, lock screen / notifications pick `quick` (D5–D6). Type: feat · Size: M · Blast: load-bearing · Suited: Opus.
  - [ ] **feat/generic-ask-phone** (S3) — the phone draws by fields; danger step variant A (D3, D7). Type: feat · Size: M · Blast: cross-module · Suited: Opus plan, Sonnet exec.
  - [ ] **feat/generic-ask-tui** (S4) — the TUI draws by fields, the same English words. Type: feat · Size: M · Blast: cross-module · Suited: Opus plan, Sonnet exec.
  - [ ] **feat/generic-ask-cleanup** (S5) — remove the old label tables and pickers. Type: feat · Size: S · Blast: cross-module · Suited: Sonnet.
  - [ ] **feat/generic-ask-questions** (S6, owner Q3) — fold `question_request` into the same ask. Type: feat · Size: M · Blast: load-bearing · Suited: Opus.
  - [ ] **feat/generic-ask-web** (S7) — the web client. Type: feat · Size: S · Blast: contained · Suited: Sonnet.
- [ ] **fix/container-share-privileged** (owner 2026-12-15 «ok procedi», unowned-decisions audit #15): privileged containers can never be shared by link (`docker/src/preview-target.ts:25-47`, OD2) → keep the refusal by default, allow a human-only, never-remembered extra confirmation naming the risk. Waits on the generic ask (eval/generic-ask). Type: fix · Size: S · Blast: cross-module · Suited: Sonnet.
- [ ] **feat/hop-carry-schedules** (owner 2026-12-15 «ok procedi», unowned-decisions audit #18): `/remote-control` refuses a session with an armed scheduled wake, and auto-accept is switched off after a hop (`cli/src/session-hop.ts:481`, RA3 D9/D10; never decided) → schedules and auto-accept move with the session in the hand-over, exactly once, both ways. Type: feat · Size: M · Blast: load-bearing (session hand-over) · Suited: Opus plan/review.
- [ ] **fix/remote-control-start** (owner 2026-12-15 «ok procedi», unowned-decisions audit #19): `/remote-control`'s daemon auto-start refuses when `TENTACLE_REMOTE_TOKEN` is set and gives up after 10 s (`cli/src/serve-start.ts:262`, `:38`; RA4 OD2/OD4) → the hop presents the env token like `connect`; wait while the daemon shows progress (no-progress limit 60 s). Type: fix · Size: S · Blast: cross-module · Suited: DeepSeek + Sonnet review.
- [ ] **feat/web-grant-auto-accept** (owner 2026-12-15 «ok procedi», unowned-decisions audit #20): web-client turns are never auto-answered (`daemon/src/hosted-session.ts:2255`, web-grant-core decision 1) → keep as default; add a per-browser opt-in set only from the phone when approving it (and switchable in the browsers list) so that browser follows the laptop's auto-accept rules. Mockups first. Type: feat · Size: M · Blast: load-bearing (permission routing, auto-accept) · Suited: Opus plan/review.
- [ ] **feat/review-pairing-code** (owner 2026-12-15 «si procedi», daemon-in-container Q2): hidden `tentacle daemon --pair-code-file --pair-until --pair-max` so the App Store reviewer pairs with a one-time code (≤ 14 days, ≤ 2–3 phones, audited), no [y/N]; normal daemons unchanged; plus docs/ops/app-review-computer.md. Type: feat · Size: M · Blast: load-bearing (pairing human gate) · Suited: Opus plan/review.
- [ ] **fix/scene3d-version-string** (owner 2026-12-15 «ok», from the V6 3D experiment): scene3d refuses a whole scene when a model sends `"v":"1"` as a string (`validate.ts:116`; DeepSeek 15/15 calls) → normalise "1"/"1.0" to 1, keep everything else strict. Type: fix · Size: S · Blast: contained · Suited: DeepSeek + Sonnet review.
- [ ] **fix/scene3d-repaired-scene-rows** (owner 2026-12-16 «si mettilo in coda e lavoriamolo subito», from the post-fix DeepSeek V6 re-run): the scene3d tool repairs `"v":"1"` and stringified objects, but the TUI and phone rows re-validate the raw scene in strict client mode, so a repaired scene may never open → rows render the tool's repaired scene, one truth. Type: fix · Size: M · Blast: cross-module · Suited: DeepSeek + Sonnet review.
- [ ] **fix/auto-accept-news-device** (owner 2026-12-15 «si grazie»): «Auto-accept on · from another device» → always the device's name (resolved by the daemon from the authenticated principal), and only the ON flip is announced (amends notices-wording D12). After feat/web-grant-auto-accept. Type: fix · Size: S · Blast: cross-module (auto-accept, both clients) · Suited: Sonnet.
- [ ] **browser-keys-fields-find** (owner 2026-12-13 «ok 1 2 3», from the multi-site bench analysis): real keys (Enter/Tab/Esc/arrows: typeahead, date pickers, search by Enter), form fields with values + what an action changed, find-in-page in browser_read; built on top of browser-polish; merge only after the multi-site A/B in a separate Chrome profile. No agent-loop change (owner). Type: feat · Size: M · Blast: cross-module · Suited: Opus.
- [x] **feat/sessions-swipe** (MERGED d643ee4e; live use on iPhone pending) (owner 2026-12-12, mockups `.tentacle/mockups/sessions-swipe/`, variant **B** chosen): on the iPhone sessions screen, swipe a row left → outline Archive + Delete (word under icon, no full-swipe shortcut; Delete confirms like the drawer); archived sessions collapsed under «Archived · n» (chevron closed); archived rows swipe = Unarchive + Delete; a running session = «Stop & archive» with confirm. Type: feat · Size: M · Blast: cross-module · Suited: Opus.
- [ ] **fix/sessions-swipe-row-title** (first attempt `fix/sessions-swipe-title` merged docs-only: needs an opt-in `Row` title-lines prop, approved) (orchestrator 2026-12-12, from flow 60's simulator shots): a swiped row loses its title (content slides off-screen); mockup B keeps it visible, truncated, beside the actions. Type: fix · Size: S · Blast: cross-module · Suited: Sonnet.
- [x] **fix/scene3d-stringified-objects** (MERGED 48ffac5c) (owner 2026-12-12 «Si», found by eval scene3d-motion): Qwen sends scene3d `objects` as a JSON string swallowing the rest of the scene (19 motion-bench failures, 3/30 static); the tool error must say so and how to fix it (base description/schema byte-identical). Before the scene3d-motion merge. Type: fix · Size: S · Blast: contained · Suited: Sonnet.
- [x] **fix/oneshot-image-input** (MERGED fa9098fe) (owner 2026-12-10 «Si aggiungi», found by the wez-vision switch): the one-shot `tentacle` CLI (`--profile gab -- "<prompt>"` with an image file) never enables image input for the model — the file reaches it as raw bytes, while the same model with `input: ["text","image"]` reads images fine through the daemon. Make the one-shot path attach images like the TUI/daemon path does (same capability check, same refusal when the model is text-only). Type: fix · Size: S · Blast: cross-module · Suited: Sonnet/DeepSeek exec + standard Review.
- [ ] **feat/scene3d-labels** (owner 2026-12-10, mockups `.tentacle/mockups/scene3d-labels/`, variant **B** chosen): scene3d labels pile up and hide the model (Arduino scene) → labels declutter by themselves (an occluded label becomes a dot), measures only behind a «Measures» chip, plus a labels on/off toggle (tag icon full/struck + «Labels on/off», never colour alone) next to ↺/⤢; the ^X^O browser page gets the same with keys L/M. Type: feat · Size: M · Blast: cross-module · Suited: Opus.
- [ ] **feat/web-modern-shell** (owner 2026-12-10 «l'interfaccia è bruttina, la modernizziamo?», mockups `.tentacle/mockups/web-modern/`, variant **B** chosen): web.tentacle.so restyle like the phone — centred column + slim left bar (computer, project, scope, approvals, expiry, «1 waiting on your phone»; an icon at ≤ 800 px), grouped tool rows «Ran N tools · 1 error» (words, not colour), header/connection state in words, composer with attach/send/stop, «Waiting for approval on your phone», «Jump to latest». Type: feat · Size: M · Blast: contained (apps/web) · Suited: Opus.
- [ ] **feat/web-scene3d-view** (same owner request): scene3d rows on the web render the SAME generated viewer as the phone (poster → live, chips, ↺ ⤢, labels variant B). After web-modern-shell and scene3d-labels. Type: feat · Size: S–M · Blast: cross-module · Suited: Opus.
- [ ] **fix/e2e-flaky-flows** (owner 2026-12-10): in the full e2e gate of builds 14–16 seven flows failed and passed alone (08-permission «session-view not visible after opening the session», 05-daemon-down, 12-pair-declined, 48-workflow-open-session, 36-preview-cards, 54-turn-error, 50-tool-toggles-shots) + unit test serve-autoaccept-unattended.test.ts once; builds pass only thanks to the rerun. Measure, root-cause, fix (same method as fix/process-tests-parallel-flake). Type: fix · Size: M · Blast: cross-module · Suited: Opus.
- [ ] **feat/session-title-refresh** (owner 2026-12-10): the session title comes from the first exchange (e.g. «Saluto iniziale in italiano» for a session about other things); refresh it once the conversation has a real topic (rule + bounds, cheap, never overwrites a title the user set). Type: feat · Size: S · Blast: cross-module · Suited: Sonnet.
- [ ] **feat/web-v2-rail** (owner 2026-12-10, mockups `.tentacle/mockups/web-v2/`, variant **A** chosen): web transcript like the phone — tool steps on a rail (intent row + `$ command` line), groups «Ran N commands · 1 error» that expand/collapse, the live ∴ breathing + shimmer on «Thinking…» and on the running step's intent (reduced motion = static), error node with its own SHAPE (✕), not colour only. Type: feat · Size: M · Blast: contained (apps/web) · Suited: Opus.
- [ ] **feat/web-inline-visuals** (owner 2026-12-10 «integrati nella conversazione, come su mobile»): charts, diagrams, scene3d, images render INLINE in the conversation flow at the column width, where they arrive — never a side card/panel. Type: feat · Size: M · Blast: contained (apps/web) · Suited: Opus.
- [ ] **fix/web-artifact-read** (owner 2026-12-10 «Sì, solo lettura sessione»): web principals may READ the artifacts of the one session their grant follows (no write, no other session, no filesystem, only while the grant lives) so session images render inline on the web; enforced daemon-side. Type: fix · Size: S–M · Blast: load-bearing · Suited: Opus + fresh-context review.
- [ ] **Vision on the fast engine** (owner 2026-12-10) — **Eval:** `docs/eval/wez-vision.md`, verdict (b) port PR #1's vision into wez; open: where the result lives: fork qwengine (github.com/satellitedown/qwengine, with its PR #1 native Qwen4-VL vision) and port in wez-engine's perf work (≈25 kernel commits: PDL, A8 prefill, INT8-TC lm_head, the 16 GiB conversation cache, the `reasoning_effort` «medium» alias) — OR port PR #1's vision encoder into wez-engine (github.com/wezter96/wez-engine). Evidence: harness-compare EXPERIMENTS.md 2026-12-10 — qwengine+PR1 = drop-in with vision (4/4 images, 256K fits, `--no-vision` costs nothing) but −12% code / −30% prose / −42% prefill vs wez. Decide the direction first (which base is easier to keep in sync with upstream); engine repos, NOT a tentacle code task. Ready fallback today: ~/engines/run-qwengine-vision.sh on the home server. Type: eval→engine work · Size: L · Blast: contained (engine only) · Suited: opus.
- [x] **fix/tui-orphan-spin** (MERGED fa8a323c) (owner 2026-12-09): a TUI whose terminal window was closed (tty fds revoked, ppid 1) stays attached to the daemon and spins one core at 100% (kevent64 re-woken by the revoked stdin) instead of detaching and exiting. Found: two `tentacle attach assistant-2` alive since 7/12 and 8/12. Queued (opus). Type: fix · Size: M · Blast: load-bearing (terminal/exit path) · Suited: opus.
- [ ] **Output voice — one voice outside the chat** (owner 2026-12-09, all six questions answered + JSON output + «always drop superfluous information»). **Eval:** `docs/eval/output-surfaces-audit.md` «Owner decisions». Queued, two lanes: `feat/cli-voice` → `feat/cli-voice-json` → `fix/exit-codes` → `feat/cli-voice-subcommands` → `feat/cli-voice-pod-daemon`; `fix/phone-wording` → `fix/error-detail-clean`. Dropped (owner Q5): `fix/tool-fail-glyph`. Type: feat · Size: L (split) · Blast: cross-module · Suited: opus (cli-voice, pod-daemon) / sonnet.
- [ ] **Web client — chat from any browser, phone-approved** (owner 2026-12-08): path B (the paired phone scans the browser's QR, the daemon issues a scoped, short-lived grant). **Eval:** `docs/eval/web-client.md`. Type: eval · Size: L (to split) · Blast: load-bearing · Suited: opus.

- [ ] **Tentacle is not usable from ACP editors (Zed)** — APPROVED by the owner 2026-12-15 (v1 + v2; v3/--connect not approved), queued as acp-adapter-daemon → acp-sessions-resume → acp-in-process → acp-diffs → acp-images → acp-subagents → acp-load-modes: our wire is
      ACP-shaped but not ACP-compatible, and there is no `tentacle acp`. Proposal:
      an adapter frontend over `createLocalRuntime` (no wire change).
      **Eval:** `docs/eval/acp-adapter.md`. Type: eval → feat · Size: M (v1) ·
      Blast: load-bearing.
- [ ] **Sub-agent in an ephemeral Kubernetes pod** (opt-in, e.g. `runOn: "pod"`
      on `agent_task`). Open decisions D1–D8; D1 (what code the pod works on) is
      unanswered. **Eval:** `docs/eval/subagent-in-pod.md`. Type: eval → feat ·
      Size: M–L · Blast: load-bearing.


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
> 4b. **Detached runs** (**S1 `pod-daemon-resident` DONE, merged `9f17376` 2026-10-30, no tag**; **S2 `detached-relay` DONE, merged `e7620d7` 2026-10-31** (live 17/20, items 3, 8, 17 carried to S2b); **S2b + S4 `detached-relay-lifecycle` DONE, merged `4f0fc2f` 2026-10-31**; **S3 `detached-handover` DONE, merged `9ec10d1` 2026-10-31** ([task doc](docs/feat/detached-handover.md); fresh Opus Review + Opus fix + DeepSeek fix; live items 27–57 in the S2b checklist), then the owner's one hand-run live checklist; S5 `/detach` + `adopt` left;  release with protocol 14 after S3 — task doc [`docs/feat/detached-runs.md`](docs/feat/detached-runs.md)) (owner 2026-10-27, draft — eval [`docs/feat/detached-runs.md`](docs/feat/detached-runs.md) written, DR-1…DR-9 DECIDED by the owner 2026-10-27; still to verify: k8s exec survival; AFTER docker E). Leave a `run` working with no TUI and re-attach later. The model stays on the laptop (AGENTS §7), so a detached run needs a LAPTOP-SIDE background relay (keeps the `model/stream` proxy + the single permission broker + session persistence alive without Ink); it stops if the Mac sleeps/powers off.
>    - CLI: `tentacle run --detach` — open question: only in one-shot mode (prompt given on the command line) or also as "start interactive, detach later"? + `--auto-accept[=true|false]` to launch detached with auto-accept on (explicit opt-in; a detached run with auto-accept off would stall on the first permission — say so in the message).
>    - TUI: `/detach` — leaves the session running in the background relay and exits the TUI cleanly (pod/container kept). Requirement (owner 2026-11-06): after `/detach` the relay's auto-wake (fix/detached-autowake + fix/autowake-unbounded) must work on the handed-over session — pin it with a test.
>    - Re-attach: `tentacle attach <name>` (slice E resolves engine/location) reconnects the TUI to the relay; `tentacle ps` shows a DETACHED/ATTACHED state + last activity.
>    - To decide: relay lifetime (until the turn ends? until `rm`?), where its logs go (never the terminal), notifications on finish (mobile app task 17 later), what `--keep=false` means for a detached run (delete when the relay ends).
> 4g. **Order agreed with the owner (2026-11-01):** (1) close detach — `fix/detach-live` (fix round, live re-run incl. owner item 12), release (protocol 14), S5 `/detach`, then the attach/detach/quit cases document (Italian, from the as-built code); (1b) `feat/resume-after-model-loss` (also **Q-N1**: a turn that fails before its first event must still be read back and saved on the laptop — today it is not, and a keep=true run then shows no `not saved`; the F6 test in `relay.test.ts` pins today's behaviour; owner 2026-11-02, after the lid live test: a model stream lost mid-reply — e.g. laptop sleep — pauses the turn, waits for the network (bounded), then continues keeping the partial text, no duplicates, with a visible "connection lost … resumed" note; the cut-and-show path of fix/detach-live round 10 stays the fallback); (2) `permission-reply` (item 6) together with **attachments sub-task 1** `feat/attachments-history` (`docs/feat/attachments.md`, plan of 2026-10-19 to refresh against today's main) — both bump the session record, so one bump or back-to-back; (2b) parallel execution tasks 5 `feat/round-groups-persistence` → 6 `feat/parallel-tools` → 7 `feat/parallel-agents` (owner 2026-11-02: right after permission-reply; 5 also bumps the session record, coordinate with (2)); (3) attachments sub-tasks 2–4 (store, prompt block, TUI paste/path); (4) mobile app task 9 onward. In parallel (disjoint files): mobile task 8 `feat/e2e-channel` (in review), UI mockups approved (`docs/eval/mobile-app.md`). App attachments stay after v1 (decision 11).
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
- [ ] **Outside-workspace write: refusal that says what to do** (owner 2026-12-04:
      keep the boundary, TODO only). Our Qwen benchmark: 3/6 git-multibranch runs lose
      a turn on `refusing to write outside the workspace` (`packages/exec/src/host-execution.ts:1044`)
      and re-send the file. (1) The message names the way out: `shell` (asks permission)
      or the user adding the dir to `writableDirs`. (2) Maybe later: in an interactive
      session, a one-write prompt («write outside the project: <path>?») — never
      "always", never covered by auto-accept; headless runs keep the refusal.
      Type: fix · Size: S · Blast: cross-module · Suited: Sonnet.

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

## Branding

- [ ] **Mascot follow-ups**: dark-mode README variant (`<picture>`), small-size
      icon (16–32 px). See
      `docs/feat/mascot.md` (Review).
- [x] **eval/app-store-release** (verdict 0affbe59: GO after demo mode + metadata; owner decisions: EU DSA trader status, personal vs organisation account) — TestFlight builds already ship. ONLY open: verify the App Store checklist item by item (account type, EU DSA trader status, production APNs, review notes); nothing redone blindly. (narrowed by the owner 07/12; full text in docs/TODO-done.md)
- [ ] **fix/store-build-config** (owner 2026-12-12 «ok», eval app-store-release D4): drop NSSupportsLiveActivities, expo-notifications mode production, explicit version 1.0.0, pinned by app-config.test.ts. Type: fix · Size: S · Blast: contained · Suited: Sonnet.
- [x] ~~**feat/mobile-demo-mode**~~ DROPPED by the owner 2026-12-12 («non voglio la modalità demo»; merged 8c475a50c by the chain before the stop, reverted 064777218) (eval app-store-release D1): «Try the demo» — a scripted in-process peer behind an in-memory DuplexChannel driving the same RemoteClient stack; never persisted, never networked, badged «Demo»; Maestro flow. Type: feat · Size: M · Blast: cross-module · Suited: Opus plan + fresh-context review.
- [ ] **eval/daemon-in-container** (owner 2026-12-12): can a full `tentacle daemon` (relay, persistence) run inside a container, and should it be a feature (headless server/NAS/VPS host for the phone); first use = the App Store «review computer» (Haiku key with a spend cap, sandboxed workspace, one-time expiring pairing code in the review notes) replacing the dropped demo mode. **Eval:** `docs/eval/daemon-in-container.md`. Type: eval · Size: — · Blast: load-bearing (trust model, pairing) · Suited: Opus.
