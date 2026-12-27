# TODO

Running backlog of planned work. The near-term roadmap is **skills support** next;
the rest are "value-add" improvements layered on the harness.

## Owner review — candidates to drop (07/12)

Nothing here was removed: every item is still in place below, the owner decides. The slug-less points of the stabilization review and the later sections are not listed for age alone (the 29/11 audit re-checked them against the code).

Superseded or duplicate: **decided 07/12** — 14 closed (docs/TODO-done.md «Closed by the owner — drop review 07/12»), 3 narrowed (job-rows-and-notices, mobile-file-attachments, app-store-release).

Parked by the owner or on hold: **decided 07/12** — kept: fix/a2a-shell-bypass (security), eval/live-watch-only, LV5/LV6, feat/session-background; 6 parked ideas closed (docs/TODO-done.md «Parked ideas closed 07/12», with how to reopen).

Older than 3 weeks: **decided 07/12** — 15 closed (docs/TODO-done.md «Closed by the owner — drop review 07/12, group 3»); kept 14 (silent-turn-end and detach-open-items: re-check on today's code first; relay-push-split, session-tree, skills-subagent: owner questions still open).

## Owner review queue

- [ ] **App Store name → «Tentacle Agent», home-screen name → «Tentacle»** (owner 2026-12-26) — today «tentacle agent»; change the App Store Connect name (app info localization) with the NEXT store version, it goes through review. «Tentacle» alone is taken by another app on the store. Home-screen name (under the icon) → «Tentacle» (owner 2026-12-26; today `app.json` expo.name «tentacle»), in the same version.
- [ ] **fix/help-stale-entries** (owner 2026-12-23) — `/help`: `/browser` still lists `auto|ask` (removed by browser-asks-simplify; it takes on|off|clear|masked), and the tombstone commands `/close`, `/exit`, `/attach` («no longer exists») are listed: hide them from `/help`, keep their answer when typed. Type: fix · Size: S · Blast: contained · Suited: sonnet. Doc: [docs/fix/help-stale-entries.md](docs/fix/help-stale-entries.md)
- [ ] **feat/tentacle-devkit** (owner 2026-12-26: «Continuiamo con devkit») — publish tentacle's agent core as an embeddable TypeScript kit: OpenAI-compatible + Anthropic APIs, the core loop, vision, tool-call functions; browser/desktop/accessories OUT; tentacle itself consumes the kernel (one loop). Slices S0–S4 in the doc; first outside consumer, name/npm scope and 0.x promise decided with the owner before the slice that needs them. Type: feat · Size: L (split S0–S4) · Blast: load-bearing (S2, the agent loop) · Suited: opus + fresh review. Doc: [docs/feat/tentacle-devkit.md](docs/feat/tentacle-devkit.md)
- [ ] **feat/tui-clipboard-image** (owner 2026-12-23) — paste an IMAGE from the clipboard into the TUI (screenshot, Paint, «copy image»): today a clipboard image does nothing, silently, on every OS (Windows Terminal sends an empty bracketed paste that `layer-dialog.ts:197` drops; `clipboard.ts:59-65` reads text only). Read the clipboard image into a temp PNG and reuse `routeAttach` (limits, images-off refusal, pod copy); a notice when the clipboard holds nothing usable. Report: `.tentacle/tmp/win-paste/REPORT.md`. Type: feat · Size: M · Blast: cross-module · Suited: ergo + Opus review. Doc: [docs/feat/tui-clipboard-image.md](docs/feat/tui-clipboard-image.md)
- [ ] **fix/ci-browser-journey-linux** (owner 2026-12-23) — `browser-asks-worker-journey.test.tsx` fails on Linux CI: its `beforeAll` `installBrowser` throws «no supported browser found» because on Linux a browser profile dir must exist (`browser-install.ts:205`), the test config home is empty. Test-only fix; blocks the 0.16.0 release (red CI). Report: `.tentacle/tmp/ci-red/REPORT.md`. Type: fix · Size: S · Blast: contained · Suited: sonnet. Doc: [docs/fix/ci-browser-journey-linux.md](docs/fix/ci-browser-journey-linux.md)
- [ ] **fix/ci-flaky-linux-spawn** (owner 2026-12-23) — Bun 1.4.5 `Bun.spawnSync` throws `EINVAL`/`EBADF` from `epoll_ctl` on Linux under `bun test --parallel` (random tests, CI only); register it in `docs/library-bugs.md`, report upstream, a test helper that retries ONLY that error; plus fewer macOS jobs per push (4 → 2) since GitHub often has no macOS runner. Report: `.tentacle/tmp/ci-red/REPORT.md`. Type: fix · Size: S · Blast: cross-module · Suited: sonnet + Opus review. Doc: [docs/fix/ci-flaky-linux-spawn.md](docs/fix/ci-flaky-linux-spawn.md)
- [ ] **fix/windows-hidden-children** (owner 2026-12-23) — on Windows, child processes started by a console-less daemon (`/remote-control`, `tentacle daemon`) open a visible, empty console window that stays open: MCP stdio servers (`mcp/src/transport.ts:32`, no `windowsHide`), plus git, hooks, a2a/process harness. One shared spawn helper with `windowsHide: true`. Repro on the Windows test PC: `.tentacle/tmp/remote-control-win/REPORT.md`. Type: fix · Size: S · Blast: cross-module · Suited: ergo + Opus review. Doc: [docs/fix/windows-hidden-children.md](docs/fix/windows-hidden-children.md)
- [ ] **idea: decision-guard allow cache** (owner 2026-12-23, parked) — reconsider caching the guard's «allow» for an identical action until the person's next message ONLY if the guard proves too slow in real use; removed from feat/decision-guard v1 (every action is checked). Doc: [docs/feat/decision-guard.md](docs/feat/decision-guard.md)
- [ ] **fix/desktop-browser-capability-groups** (owner 2026-12-23 «Si separali») — turning the `desktop` capability group on no longer turns the `browser` group on (`withDesktopCoupling`, `core/capabilities.ts`, from fix/desktop-browser-routing Q2): separate scopes (AGENTS §7); remove the known-debt line. Type: fix · Size: S · Blast: cross-module · Suited: ergo + Opus review. Doc: [docs/fix/desktop-browser-capability-groups.md](docs/fix/desktop-browser-capability-groups.md)
- [ ] **feat/tui-inline-attachment** (owner 2026-12-22) — the TUI shows an attached image as a token IN the input text where it was added, «[Screenshot 17.09.08.png]» (mockup variant A, `.tentacle/mockups/tui-inline-attachment/`), instead of the separate 📎 row; one Backspace removes the token; images sent in token order; upload progress moves to the status line. Type: feat · Size: M · Blast: cross-module · Suited: ergo + Opus review. Doc: [docs/feat/tui-inline-attachment.md](docs/feat/tui-inline-attachment.md)
- [ ] **feat/desktop-browser-scopes** (owner 2026-12-22) — AGENTS.md §7: the desktop program and the browser plugin are SEPARATE SCOPES, always (owner: «da oggi devono essere ambiti separati»); existing couplings listed as debt (audit `.tentacle/tmp/desktop-browser-coupling/REPORT.md`), removed by the browser-asks-simplify work. Type: feat · Size: S · Blast: load-bearing (a rule) · Suited: opus + fresh review. Doc: [docs/feat/desktop-browser-scopes.md](docs/feat/desktop-browser-scopes.md)
- [ ] **feat/browser-show-tab** (owner 2026-12-22) — the browser tools can bring one of tentacle's tabs (and its Chrome window) to the front when the person asks; like every tool it is approved each time except in auto-accept (owner: «i tools vanno sempre approvati, eccetto in auto mode»). Today tabs open in the background only (`apps/browser-extension/src/ops.js:228`). Type: feat · Size: S · Blast: contained · Suited: ergo + Opus review. Doc: [docs/feat/browser-show-tab.md](docs/feat/browser-show-tab.md)
- [ ] **feat/watch-and-chat** (owner 2026-12-21 00:40, after testing «Guarda una finestra» on build 21: «manca un bottone per andare indietro, e la possibilità di chattare col modello per vedere lui che fa cose li sul desktop in realtime») — a «back» that shrinks the live view to a floating thumbnail over the chat (keeps streaming; Close still stops); video + chat on one screen (portrait: video above / chat below; landscape: full video + small input, replies over it); in a Chrome window the model acts via the browser plugin first, else desktop mode; NEW: a click/typing marker drawn in the page for browser actions; a strip saying who acts («Solo visione» / «usa il browser» / «usa il desktop»). ALSO (owner 00:45): an «Intero schermo» row at the top of «Guarda una finestra» (one row per monitor) to watch the whole desktop whatever app he or the model uses, with the chat below; apps on the never-capture list blacked out; notification banners hidden (proposed, owner confirms on the mockups); fits the model's existing whole-PC mode. Mockups ≥2 variants each FIRST; after home-widgets (both touch the chat); not in build 21. — **Design chosen (owner 2026-12-21, mockups `.tentacle/mockups/watch-and-chat/v2/`): all recommended variants: Q1·A «‹ Chat» → floating PiP thumbnail over the chat; Q2·A portrait = video band above the usual chat, Q2·D landscape = video left + chat column right; Q3·A «Intero schermo» rows under «Schermi», nothing leaves the Mac before the choice; Q4·A the arrow-word strip is a band under the video; Q5·A the frame keeps its size during «Mi collego…».**
- [x] **eval/send-countdown** — CLOSED 2026-12-22, absorbed into [feat/voice-full-control](docs/feat/voice-full-control.md) (owner Q6) — (owner 2026-12-21, from the watch-and-chat mockups Q4·A; planned AFTER feat/watch-and-chat) — before an irreversible «send» (a form submit, a mail, a message, a payment) the agent pauses ~3 s showing «Invia tra 3… ■ Ferma» in the live strip, and the person can stop it from the phone. Open questions for the plan: how the agent knows an action is a send, what happens when nobody is watching, interplay with permission asks. `Type: eval · Size: M · Blast: load-bearing · Suited: Opus`
- [ ] **fix/dev-build-pod-binary** (owner 2026-12-21) — a laptop on a DEV build (e.g. 0.15.2+<build>, newer protocol) + `tentacle update` downloads the RELEASED Linux pod binary (older protocol), so `tentacle attach` fails with «protocol version mismatch … update the container's tentacle», which is misleading (the laptop is the newer side). Fix: `update` must not install a pod binary that cannot talk to this laptop (or say how to build the matching one), and the attach error must name the real cause (dev laptop vs released pod binary). Workaround used 21/12: cross-compile the pod binaries from the laptop's own source (`TARGET=bun-linux-x64 bun run compile`). Also: the «already runs tentacle 0.15.2+<build>, this laptop 0.15.2» attach warning prints the laptop version WITHOUT its build suffix, so identical builds look different (owner saw it 21/12; the attach worked). `Type: fix · Size: S · Blast: cross-module · Suited: Ergo + review`
- [ ] **eval/home-widgets** (owner 2026-12-21 «Ti va di farlo ora?») — Home Screen widgets the agent creates on the fly, like the Claude app: one widget in 3 sizes, «Scegli» list, the agent writes a block description, checks the 3 sizes, publishes with an inline preview. Doc `docs/eval/home-widgets.md` (slices W0–W7), mockups `.tentacle/mockups/home-widgets/`. 7 owner decisions open. Code AFTER the App Store submission.
- [ ] **eval/local-model-trials** (owner 2026-12-21 «sì») — put each new open local model through our fixed exams (decision exam, load test, harness bench vs Qwen4-35B-A3B) before any switch; invest in model-independent engine work (scheduling, queues, connections), not model-specific kernels. Queue: Muse Glimmer 30B (Meta, Apache 2.0, text+images; seems dense → measure decode on the 5090), Mistral 5 Nano (wait for Basalt prefill; ~63 GB disk). GPU only when free; one job at a time.
- [ ] **eval/decision-model** (owner 2026-12-08) — Qwen4-35B-A3B as a Jev-like decision model (typed question → probability per answer): logprob baseline on llama.cpp, temperature scaling, fine-tune only if needed; advisory call sites only, never a security gate. `docs/eval/decision-model.md`. Type: eval · Size: M · Blast: contained · Suited: opus.
- [ ] **eval/watch-app** (owner 2026-12-05 «iniziare a lavorare sull'app per Apple Watch») — an Apple Watch app for tentacle: the mascot on the wrist (state of the session: working / done / waiting for you), haptic alert and Approve/Deny for permission asks, push-to-talk dictation into a session, Smart Stack/complication. Decide: companion of the iPhone app (WatchConnectivity, keys stay on the phone) vs standalone (own pairing), how a native watchOS target lives in the Expo app and our TestFlight flow, approval security on the wrist. Mockups ≥ 2 variants. Type: eval · Size: L if built · Blast: cross-module · Suited: Opus.

- [ ] **eval/live-watch-only** — **PARKED (owner 2026-12-07: «ci penso stasera e ti faccio sapere domani»)** (owner 2026-12-06 «Sì grazie», after the LV4 live test) — today live video exists only inside an agent's control lease and stops at its turn end; evaluate a «watch only» mode: the phone watches one Mac window with no agent working. Decide: consent (confirm on the Mac every start vs Face ID on the phone), max duration + always-visible Mac indicator, which windows (one picked vs any, never the protected list), stop paths, threat (a stolen/unlocked phone), protocol/lease shape (a view-only lease, no input token). Options + phone mockups (≥2), owner decides before any code. Type: eval · Size: M · Blast: load-bearing (screen capture, trust) · Suited: Opus.
- [ ] **live TV out of home (LV5) / LV6** — **PARKED, owner deciding (2026-12-07)**. Proposal on the table: keep only LV5 (a TV on ANOTHER network: receiver page in the TV browser or a Cast receiver, single-use QR ticket, WebRTC direct or via our TURN 443) built on the view grant of eval/live-watch-only; DROP LV6 (TV on the home LAN) and the phone→AirPlay/HDMI bridge, because macOS AirPlay mirroring to the LG already does it (owner: «airplay fa la stessa cosa»). Not started.
- [ ] **feat/session-background** — **PARKED, owner deciding (2026-12-07)**. Owner chose the tentacle pattern (round 1 B) and wants it switchable OFF; round 2 mockup .tentacle/mockups/session-background-2/ (B1 lines, B2 coloured mascot stickers, B3 mixed, B4 monochrome, B5 one palette per session — Opus' pick; settings «Chat background» list with None). Variant not chosen yet. Not started.
- [ ] **bench sessions public** (owner 2026-12-06: idea, owner deciding today — NOT started) — publish every session of the Qwen campaign (all 330, failures included) in a separate public repo, with an index (task/harness/rep/pass/turns/tokens/time), configs + versions, cleaned rerun scripts and a simple viewer, together with the results page. Before: automated scrub of IPs/hosts/paths + manual check; licences (Terminal-Bench tasks, the other agents' system prompts); the 7 crafted tasks stop being held-out once public (a new private set for future campaigns). Open decisions: GitHub repo vs Hugging Face dataset; whether to publish the crafted tasks. **Scrub list (scan 06/12 of the 186 main0512 runs, scanner .tentacle/tmp/pwrec/scan.py):** (1) the model-proxy API key in every harness config (conf/tentacle/config.jsonc, conf/pi/models.json, opencode.json) → redact (it is not in requests/transcripts); (2) the bench host's username + podman storage paths, from `mount` output the model ran (requests, transcript.log, trace.jsonl) → `<user>`; (3) the LAN router IP, from resolv.conf (file + the model reading it) → placeholder; (4) the host label in run/unit names → neutral label; (5) leftover sessions under conf/ from older smokes (e.g. a 25/11 pi session) → keep only the run's own; (6) host telemetry (env-start/env-end: load, GPU, lock names; cpus.txt) → keep only hardware facts or drop. Verified absent: the bench host IP, other LAN hosts, internal endpoint names, the private repo name, ssh keys, real emails/keys (the hits are task fixtures: example.com, `sk-…` test strings). Final gate: rerun the scanner (including conf/ subfolders) on the export, must be clean.
- [ ] **fix/mobile-hub-spinner-stall** (MERGED c8743cd3) — **07/12: branch MERGED c8743cd3 as a regression guard only (HubArc extraction + e2e flow 55); the stall was NOT reproduced on the simulator (hub hidden, bg→active, back-to-back turns) — bug OPEN until an on-device repro** — (owner 2026-12-07 phone screenshot «La rotella dell'hub non si muove», «riaprendo la sessione sì») — the floating hub's running-turn arc sometimes stays still for a whole turn; reopening the session fixes it. Hypothesis: the native-driven `Animated.loop` (`FloatingActivity.tsx` ~466) starts on `turnRunning` while the hub view is not mounted, or the view remounts mid-turn, so the loop drives a detached node. Repro on the simulator first (e2e flow), fix, regression test red→green. Type: fix · Size: S · Blast: contained · Suited: Sonnet plan + exec, simulator QA.

- [ ] **fix/windows-desktop-link-test-stall** (owner 2026-12-07 «Si»; split from fix/windows-native-fails row 43; after fix/windows-ws-backpressure) — on native Windows `desktop-actions-e2e` gets `not_armed` instead of the expected answer and the dead-child cases time out; cause unconfirmed (pipe, raw-line fixture and preload-off ruled out on the PC). Find the cause with a Windows-only repro on the test PC, then fix or pin. Type: fix · Size: S–M · Blast: contained · Suited: Sonnet plan, DeepSeek exec, native proof on the PC.

- [ ] **fix/config-file-guard** (owner 2026-11-26 ~12:45, after the a2a TUI test where the agent ran `sed -n 1,80p ~/.config/tentacle/config.jsonc` and 7 literal `apiKey`s entered the conversation — `tools.redactSecrets` is OFF by default) — «quando il modello prova ad aprire il suo file di config gli viene detto che non va fatto, e in ogni caso mascherare quel file (solo quello)». (1) A tool call that reads tentacle's OWN config file (the resolved `config.jsonc` in the config dir, incl. TENTACLE_CONFIG_DIR) — fs_read, or a shell command naming it — is answered with a clear message: tentacle's config holds credentials, do not read it; use `tentacle config get <key>` / `tentacle explain` for settings. (2) Regardless (a shell can always reach the file some other way), the SECRET VALUES of that file (apiKey and other credential fields, read from the loaded config) are masked by exact value in every tool output before the model sees it — only that file's secrets, not a generic redactor. Draft first for the owner (plan with owner questions). Type: fix · Size: S–M · Blast: cross-module (tool results path) · Suited: Opus plan.

- [ ] **fix/a2a-shell-bypass** (PARKED by the owner 26/11 ~12:28 «la 2 in todo» — not now) (owner 2026-11-26 ~12:20, same TUI test; SECURITY) — the agent reached the remote agent OUTSIDE the a2a permission gate: it `cat`-ed another agent's bearer token file and called the A2A endpoint with `curl` from the shell, so no «Send a task to bravo» ask was raised (the shell command itself went through the shell permission only). In real configs the token sits behind `harnesses.*.tokenCommand`, still runnable from the shell. Design (AGENTS §7: every effect that leaves the laptop toward a remote agent is gated on the laptop through the single broker; secrets never reach the model): e.g. the agent never sees/runs a harness tokenCommand or its output (masking, deny-list of the configured commands/paths, the secret scanner on tool OUTPUT), a shell command that targets a configured A2A endpoint is flagged/asked as an A2A send, and what remains possible is stated honestly (a determined shell can always curl). Red tests first. Type: fix · Size: M · Blast: load-bearing (broker, secrets) · Suited: Opus plan, Sonnet exec, fresh Opus review.

- [ ] **feat/live-activity-widget** (found 2026-11-28 at the first TestFlight upload; AFTER the launch) — the Live Activity was never complete. Slice L10 (de134ba5) shipped `targets/live-activity/` with LACore + PushCore, but there is NO SwiftUI `@main WidgetBundle` / `ActivityConfiguration` view and NO Expo module `modules/live-activity`. App Store validation refuses the appex («__swift5_entry section is missing»), so fix/store-build-no-widget scoped `@bacons/apple-targets` to `match: "notification-service"`. To do: the SwiftUI views (docs/feat/mobile-live-activity.md Design 6), the Expo module (start, push-to-start token), then widen `match` and update the app-config test; real-device checklist D5. Type: feat · Size: M · Blast: cross-module · Suited: Opus plan, Sonnet exec (simulator/device loop).
- [ ] **feat/mobile-same-names-and-rename** (owner 2026-11-29: AFTER TestFlight build 2; mockups `.tentacle/mockups/mobile-same-names/`; CHOSEN by the owner: **A2** (a second line with the abbreviated path, only on a collision; computers: the detail line) + **B2** («…» → «Rename…» sheet, reset to the computer's own name, real hostname shown; phone-side label)) — the Computers screen shows only the computer name and the folder basename, so two Macs named alike are two identical section titles and `~/work/api` + `~/personal/api` are two «api» rows (repro `.tentacle/tmp/same-names/repro.ts`; identity is already unique: computerId + hash(realpath)). Disambiguate ONLY on a collision; plus **rename a computer from the phone** (owner). Type: feat · Size: M · Blast: contained (mobile) · Suited: Opus plan, Sonnet exec.

- [ ] **feat/job-rows-and-notices** — s1–s3 merged (last 7c0c2678). ONLY open: check whether s4 is already covered by notice-typed / notices-wording; close if so. (narrowed by the owner 07/12; full text in docs/TODO-done.md)
- [ ] **eval/model-managed-context** (owner 2026-11-30: «meno contesto meno input tokens = soldi risparmiati e soprattutto si allontana il context rot»; only this TODO line for now, no doc yet) — evaluate (1) a model-driven `collapse` of finished stretches (failed attempts, closed investigations) with originals archived and retrievable, (2) stripping the reasoning of closed steps from the history (the private bench analysis/qwen-gap-3011.md: re-sent reasoning = 53–73 % of the Qwen token gap vs pi), (3) measure tokens + prompt-cache hit + quality together (a mid-history edit invalidates the cache after it: collapse rarely and big, the paper's 85 % timing rule), A/B on Qwen and DeepSeek. Touches compaction/persistence → load-bearing, eval before code. Source: "Letting Models Manage Their Own Context: Where We Stand", arXiv 2611.34147 (25/11/2026, harness NOOA), https://arxiv.org/html/2611.34147v1. Relevant to docs/eval/context-exhaustion.md and BENCH-PLAN (the private bench): model-driven compaction helps at tight budgets but Opus used the API in only 4 % of tasks (→ a harness safety net is needed); "context anxiety" (without a timing instruction Kimi compacted at 29 % instead of 84 %, ≈ −8 points) → possible A/B on tentacle's per-1 % awareness line; models re-retrieve archived content after ~19 % of compactions (cf. our forced-prune arm: +40 % fs_read). tentacle shipped context_reset + context awareness on 26/10 (4fee8337, 4a16573f; v0.2.0, 27/10).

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

- [ ] **feat/browser-person-pause** (§7.2 #5; TS side MERGED 2026-12-18 96a10216): the native helpers (B4 Mac, B5 Windows), probe P1 and the live journeys J1/J2 are NOT done, so the TS is dormant until they land. Doc: `docs/feat/browser-person-pause.md`. Type: feat · Size: M · Blast: load-bearing · Suited: Opus.
- [ ] **eval/desktop-fable-ideas** (owner 2026-12-16 «fai fare un giro anche a Fable, magari gli viene qualche idea geniale»): a fresh-eyes ideation pass by Fable on tentacle desktop (+ browser, voice, phone, live video): bold but buildable ideas, ranked. Doc: `docs/eval/desktop-fable-ideas.md`. Type: eval · Size: — · Blast: — · Suited: Fable.

- [ ] **feat/desktop-act-observe** (MERGED 2026-12-16 63c28da1): open only the B1/B2 act-loop bench (needs the second test Mac and a Haiku key) and live use. Doc: `docs/feat/desktop-act-observe.md`.
- [ ] **feat/desktop-bench-vm** (MERGED 2026-12-16 587c8ec1): open only the live baseline (Haiku 5.5 / Sonnet 5.5, 3 repeats), the Step 0 live run, one `needs:"vm"` task and the 2-VM parallel run, on the second test Mac. Doc: `docs/feat/desktop-bench-vm.md`.
- [ ] **feat/desktop-person-pause** (TS slices S1–S4 + S7 MERGED 2026-12-17 81a3c873): open S5 (Mac helper, blocked on probe P0 on the second test Mac), S6 (Windows mirror) and live use. Doc: `docs/feat/desktop-person-pause.md`.
- [ ] **feat/desktop-risk-gate** (owner 2026-12-16 Q3 «solo conto alla rovescia», slice 5): under auto-accept every risky action (send/publish/delete/pay) gets a cancellable 3 s countdown; reuses generic-ask danger options — waits for eval/generic-ask promotion. Type: feat · Size: M · Blast: load-bearing · Suited: Opus. **Context to carry (owner 2026-12-17, eval/desktop-decision-grounding Q2):** a page element whose label copies the person's intent or a real button's label (`echo`/`spoof`, `docs/eval/desktop-decision-grounding.md:85-94,242-255`) fools both the LLM and wez about 1 time in 5 at argmax; nothing upstream stops it, so this countdown is the defence that covers label mimicry — design it with that case in mind.
- [ ] **eval/desktop-foreground-voice** (owner 2026-12-17, after watching Skydive): should desktop control offer TWO ways of working — today's background accessibility mode (acts without the pointer, the person keeps using the Mac) AND a full-desktop FOREGROUND mode, driven only by voice, where the person watches a custom tentacle pointer move, click and type? When each wins, what the person sees and controls, safety (spoofing, focus, captures), cost, and how it composes with the decided whole-PC/per-app consent and desktop-fable-ideas #1/#15. Doc: `docs/eval/desktop-foreground-voice.md`. Type: eval · Size: — · Blast: nil · Suited: Opus.
- [ ] **eval/desktop-macos27-permissions** (owner 2026-12-18 «3 ok», live after the 17/12 macOS update): macOS 27.3 renamed the helper's Accessibility grant to «System & App Protection Override» (scary consent sheet, no prompt, + only) and left «Accessibility» to designated assistive apps; `desktop setup`/`status` now give wrong instructions and the daemon keeps «helper not available» until restart. What the helper needs pane by pane, whether any narrower path exists (per-app «Choose Apps»; the AT designation is not for us), setup copy IT/EN, live re-probe, failure modes. Doc: `docs/eval/desktop-macos27-permissions.md`. Type: eval · Size: — · Blast: nil · Suited: Opus.
- [ ] **eval/desktop-mac-app** (owner 2026-12-18 «valutiamo … una app per macOS che embeddi tutto»): one signed menu-bar «Tentacle.app» (CLI + daemon LaunchAgent + desktop helper + Sparkle updates) with one guided permissions screen; the three TCC switches stay three, but a Developer ID signature makes them survive updates (today the helper's identity is its cdhash). Recommended in two steps: signed helper app + onboarding first, the full app after. Doc: `docs/eval/desktop-mac-app.md`. Type: eval · Size: — · Blast: nil · Suited: Opus.
- [ ] **feat/desktop-helper-signing** (owner 2026-12-26, certificate in the `release` environment): CI signs `tentacle-desktop` + `tentacle-voice` with Developer ID on a `v*` tag (temporary keychain, verified DR, ad hoc otherwise), so TCC grants survive updates in the same path; first signed release re-asks once. Unverified until the first tag run. Doc: `docs/feat/desktop-helper-signing.md`. Type: feat · Size: S · Blast: cross-module · Suited: Opus.
- [ ] **lab/decision-datasets-large** (owner 2026-12-17): grow the wez-jev (decision model) gate sets from ~200 items per question type (~100 held-out: ±1 pp per error) to ~1000 per type, diverse, with more REAL data (public sources and traces generated on the second test Mac, never the owner's private sessions), hard look-alike negatives, blind two-model labels, and an owner spot-check sample for the weakest (urgency .865 agreement, task-done). Lab work outside the repo (`.tentacle/tmp/decision-lab/datasets/`); no product code. Type: lab · Size: L · Blast: nil · Suited: Opus.


- [ ] **feat/live-view-page-wait** (owner 2026-12-19; after iOS build 21): a browser page that takes more than about 1 s to load CLOSES the live view on the phone, because its site is still unknown (unknown site = do not look). Instead, send no frames while the site is unknown, show that the view is waiting, and go on by itself when the site is known and allowed; end it only if the site is listed or still unknown after a longer limit (10 s proposed in `docs/fix/live-video-encoder.md`). No frame of the unknown page may leave, also one already in the encoder. Needs a helper op that mutes the frames and a new waiting screen: mockups (two variants or more) to the owner first. Size M, load-bearing (privacy).
- [ ] **fix/desktop-late-dialog** (owner 2026-12-18 «Ok»): a key that can press a button (Enter, Space, a menu letter), sent in a LATER step, confirms a dialog that has just opened without asking, on macOS and Windows; it bypasses the dialog rule of `docs/fix/desktop-sheet-dialog.md`. Before such a key the helper makes sure the app has processed the earlier input and checks for a window opened since the last look; if there is one, the dialog rule decides. No guessed wait. One exception (owner 2026-12-19): on WINDOWS ONLY, up to 0.5 s more before such a key or click, because some dialogs open late (Explorer's permanent delete); on macOS only if real apps are measured to need it, and then ask the owner. After fix/desktop-win-window-scope, fix/desktop-finder-select and fix/desktop-app-identity (same files). Type: fix · Size: M · Blast: load-bearing · Suited: Opus plan, Sonnet exec, Opus fresh-context Review. Doc: `docs/fix/desktop-late-dialog.md`.
- [ ] **fix/update-desktop-helper** — merged locally 2026-12-19 (074ad3a34); LEFT: one real `tentacle update` on a Mac and on Windows ([doc](docs/fix/update-desktop-helper.md)). (owner 2026-12-19 «sì, aggiungilo»): `tentacle update` replaces only `tentacle`; the desktop helper (Mac, Windows) and the Mac voice helper stay old, and only the installer updates them — so a security fix in a helper (0.15.0, Windows window scope) does not reach who updates. Wanted: `update` also replaces the helpers that are already installed next to it, with the same SHA256SUMS check, says when the OS will ask for its permissions again, and a helper failure never breaks the update of tentacle itself. Type: fix · Size: M · Blast: cross-module · Suited: Sonnet plan, DeepSeek exec, Sonnet review

- [ ] **feat/voice-conversation** (owner 2026-11-15, plan APPROVED) — hands-free voice conversation on the Mac and the iPhone (realtime-voice V2 + phone edge, background/locked screen in v1). Doc: `docs/feat/voice-conversation.md`. `Type: feat · Size: L (10 S/M slices) · Blast: load-bearing (C3 voice-turn profile) · Suited: Opus plan, DeepSeek slices, mandatory fresh review`. Code after `feat/voice-dictation` + `feat/mobile-voice` merge; spikes C1 (Mac) and P1 (iPhone, owner-assisted) can run now. Merged: Mac engine C1b (58fb6699), TUI conversation C4 (a9486cf1), listen language (e29d5fb3). Open: the live checks on the Mac (the owner's C5 checklist, AirPods, knock/breath) and the remaining slices of the doc, iPhone included.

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

- [ ] **feat/mobile-sensors** (S1–S3 MERGED 2026-12-07: protocol, daemon store, tools; open: S0 spike and S4–S8 — native module, phone outbox+upload, UI, ECG, wake-up; was eval/mobile-polar; **APPROVED 07/12**, doc `docs/feat/mobile-sensors.md`: S0 spike first, S1→S2→S3 queued, S4–S5 right after the S0 spike passes (owner 07/12: no longer after P2b), S8 parked; privacy warning only for anthropic/openai by default) (owner 2026-11-20: "facciamo direttamente le cose fatte bene" — NATIVE Polar support in the mobile app as a deliberate exception, Apple Watch later; ~~blocked until voice-conversation closes~~ — owner 20/11 ~10:30: write the eval/plan NOW (Opus, personal); build order decided after it; **design for future devices from day one** (owner 20/11): a device-agnostic BLE/sensor layer — device registry + pairing/connection lifecycle, a common timestamped sample model (`hr`, `rr`, `ecg`, `acc`, …), store-and-forward, the `sensor/*` protocol and the daemon tools all speak "sensor + channel", never "Polar"; the Polar SDK is ONE driver behind that interface, the standard BLE Heart Rate Service (0x180D) a second driver for any HR strap, so a new device = a new driver, not a redesign) — live data from the owner's Polar H10 while RUNNING OUTDOORS with only the phone (or the Watch, later) reaches a tentacle; first use: a hands-free voice coach with feat/voice-conversation.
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

- [ ] **fix/desktop-helper-drop-page-op** (from feat/browser-asks-simplify S9, 2026-12-23): the desktop knows no sites, so the native helpers' `page` op (`native/desktop-mac/…/Page.swift`, `native/desktop-win/src/tree.rs`) has no caller left; remove it and drop `page` from `MAC_HELPER_OPS` (`packages/tools/test/support/mac-helper.ts`, pinned by `cli/test/desktop-mac-helper-offer.test.ts`). Type: fix · Size: S · Blast: contained · Suited: any model.
- [ ] **wez-engine: accept an identical duplicate tool-call parameter** (owner 2026-12-08, variant B; NOT a repo task —
      a patch to our audited wez-engine copy on the GPU box): its XML parser refuses a call whose `<parameter=…>`
      repeats (`src/text/tool_call_parser.cpp:487`, DuplicateParameter) and returns the whole call as plain text.
      Accept it when the repeated value is IDENTICAL (keep one), still refuse different values; rebuild, re-run the
      public suite before it becomes the default. tentacle's side is `fix/qwen-xml-toolcall-leak` (queued).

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

- [ ] **feat/run-oneshot** (owner 2026-11-04, separate from run-prompt): one-shot streaming run in a container, non-TTY stdin (`--prompt -` without `--detach`). Type: feat · Size: M · Blast: cross-module. (stale? last touched 2026-11-05)
- [ ] **pod-turn-auto-continue** (owner 2026-11-07, live test of `feat/session-log`) — when a pod daemon dies mid-turn and the laptop recreates the session (reseed), the interrupted turn is NOT resumed: the agent waits for the user. Owner wants an automatic "continue" after the recreate — OPT-IN setting, default OFF, never under manual tool approval unless explicitly enabled (owner 2026-11-07), like the `serve` daemon does for suspended turns (`docs/feat/suspended-turn-resume.md`). Separate task, after `feat/session-log`; size/blast to be planned. Related: the silent turn end after a daemon kill (investigation `.tentacle/tmp/silent-turn-end/findings.md`) — the TUI must at least SAY the turn was interrupted.

- [ ] **recreate-interrupted-marker** (LOW, owner 2026-11-07) — verify first: after a pod recreate mid-TOOL, is the cut call closed for the MODEL with an explanation (like `serve`'s "interrupted: the daemon restarted during this turn", `daemon/src/persisted-session.ts:516-556`)? Only matters when a tool was killed mid-execution (half-done side effects); if missing, a small load-bearing fix.

- [ ] **feat/attachments** (umbrella [doc](docs/feat/attachments.md); sub-tasks 1–4 and mid-turn MERGED): open are 5 `attachments-clipboard` (clipboard image paste) and 6 `attachments-downscale` (client downscale/resize; owner: images up to 15 MB, no resize for now). Type: feat · Size: L (split) · Blast: load-bearing.
- [ ] **eval/attachments-audio-video** (owner 2026-11-13): the mobile app must support attachments — photos/camera in mobile task 13 (compose) via `attachment/put`, image rows in task 12 (transcript) — AND audio/video files. Audio/video is new scope beyond images: which providers/models take audio or video input, a transcription fallback for models that do not, size caps and chunked upload limits, where `serve`/pods store them (durable like attachments-durable), how the TUI and the phone show them. Bonus (owner 13/11): general tentacle support for live VIDEO STREAMS (e.g. a camera or screen stream the model watches, in the TUI and on the phone) — evaluate feasibility (which models take streaming video, frame sampling vs native streams, bandwidth over the E2E channel, cost) as a separate section; may become its own task. Decide here before any code; then promote to feat. Type: eval · Size: — · Blast: load-bearing (protocol, persistence) · Suited: Opus.

- [ ] **eval/session-tree** (owner 2026-11-09: FIRST thing after the sub-agent tasks 6b → 8 → 7 → 9 — and, owner 2026-11-10, after the 3 explore-loop tasks — before `feat/logs-cmd`): should the session log become a TREE (each entry has `id` + `parentId`, a moving "current leaf"; branch from any earlier message, the old branch stays in the same file), as pi does (`/tree`, `/fork`; verify pi's format first)? Candidates it could subsume cleanly: `clear-fork-history` (the old chat becomes a branch, not a separate session), superseded history of compaction/`context_reset` (`sessions.keepSuperseded`), rewind/retry from a message, a summary of an abandoned branch, and possibly the §7 rewrite machinery (atomic segment rewrite, set-aside files, "append only what the file lacks") if the log becomes append-only. Costs to weigh: on-disk format change (`schemaVersion` bump, old logs), a file that never shrinks (load time, leaf index), two writers (laptop + `serve` daemon) appending to one tree, `session/log` reads over the wire, sub-agent markers. Type: eval · Size: — · Blast: load-bearing (persistence, §7). Doc `docs/eval/session-tree.md` (opus 2026-11-10: recommends B + "rewind carries its lesson", no format change; owner questions Q1–Q10 open). (stale? last touched 2026-11-10)
- [ ] **fix/detach-open-items** (merged 6bbf0454; the rest of its list fixed or closed): open only (8) — a TUI closing during ITS model call cancels the turn for the other TUI, `daemon/src/connection.ts:147-153`, no re-routing of an in-flight call (M–L · load-bearing, split out by decision D4 of `docs/fix/detach-open-items.md`).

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

- [ ] **feat/scene3d-gltf** (promoted 13/12: browser path verified on the sim; finishing the in-app path + framing/theme fixes before merge; was eval/scene3d-gltf) (owner 2026-12-12): the scene3d viewer loads glTF/GLB (static + animated) so Blender models are rotatable 3D in the chat — loader, offline CSP/data passing, size, materials, animation reusing the motion controls; prototype allowed, merge only on the owner's OK. **Eval:** `docs/feat/scene3d-gltf.md`. Type: eval · Blast: cross-module · Suited: Opus.
- [ ] **idea (parked): Unreal Engine** (owner 2026-12-12 «lasciamo solo l'idea in cantiere»): realtime photoreal 3D driven by tentacle — editor Python API / Remote Control API / community MCP, Pixel Streaming (WebRTC) to the phone. Open points: needs a concrete interactive use case; the only big GPU (home server) is busy with the model; LLM fit weaker than bpy (Blueprints visual, C++ builds). No work until the owner reopens it. Type: idea.
- [ ] **feat/visual-api** (V1–V4 MERGED 12/12 8ca2f118): open only V5 — MCP Apps `ui://` HTML, not approved yet (owner questions in `docs/feat/visual-api.md`). Type: eval · Blast: load-bearing (protocol + every client) · Suited: Opus.

- [ ] **browser-polish** (owner 2026-12-13, Qwen4's 2nd feedback): spill message says the file is readable with fs_read (spill stays in the cache, decision 2026-11-05), «…» on cut click text, scroll says what is visible, detail-high hint on dense shots, refs-gone note in browser_read; enqueued as eval so nothing merges before an A/B (4 tasks × 3 runs, main vs branch) shows no regression. Type: fix · Size: S · Blast: cross-module · Suited: Sonnet.

- [ ] **feat/model-switch-persist** (owner 2026-12-15 «ok procedi», unowned-decisions audit #7): a `/model` switch lives only in daemon memory (model-switch.md D3; never decided) → persist it as a non-critical session-log entry and restore it on `--resume`, `serve` restart and reload; a removed model falls back to the start model with a notice; `--model` wins. Type: feat · Size: M · Blast: load-bearing (§7 persistence) · Suited: Opus plan/review.
- [ ] **feat/context-recovery-everywhere** (owner 2026-12-15 «ok procedi», unowned-decisions audit #9): the recovery ladder runs only for the main agent and only once per turn (context-recovery-ladder.md D4/D5; never decided) → sub-agents compact too; it can run again in a turn after a completed round (progress guard, no loop). Core loop: harness bench vs main before merge. Type: feat · Size: M · Blast: load-bearing (agent loop) · Suited: Opus plan/review.
- [ ] **fix/run-model-alias** (owner 2026-12-15 «ok procedi», unowned-decisions audit #10): `run`/`attach --model <alias>` and `TENTACLE_MODEL=<alias>` are refused (model-providers.md OD14; never decided) → record the entry name + provider instead of a bare model ID, so the alias works like on the laptop; a removed entry falls back with a notice. After feat/model-switch-persist. Type: fix · Size: M · Blast: load-bearing (run record, model routing) · Suited: Opus plan/review.

- [x] **feat/mobile-model-chip** (owner 2026-12-27 «si grazie», mockup `.tentacle/mockups/model-chip/` variant A chosen): the model as a filled pill next to «+» in the phone composer (+/mic tint, name + dimmed effort word, no chevron; tap opens the existing model picker; `canModel` false → dimmed + toast «Model is set by this session»); the session header drops the model (title + working folder only). Doc: `docs/feat/mobile-model-chip.md`. Type: feat · Size: M · Blast: contained (mobile UI) · Suited: Sonnet.
- [ ] **feat/mobile-composer-pill-open** (owner 2026-12-28 «si grazie», mockup `.tentacle/mockups/composer-rows/` variant C chosen): the empty phone composer is one row WITHOUT the model pill (+ · placeholder · mic), so «Message tentacle» has room; the pill appears only when the field is open (focused/typing: text on top, + · pill · … · send below). Also fixes the two mobile-model-chip review nits (long name + «Send now» squeezing the input; first-frame jump before onLayout). The owner accepted that at rest the model is visible nowhere. Doc: `docs/feat/mobile-composer-pill-open.md`. Type: feat · Size: S · Blast: contained (mobile UI) · Suited: Sonnet.

- [ ] **fix/container-share-privileged** (owner 2026-12-15 «ok procedi», unowned-decisions audit #15): privileged containers can never be shared by link (`docker/src/preview-target.ts:25-47`, OD2) → keep the refusal by default, allow a human-only, never-remembered extra confirmation naming the risk. Waits on the generic ask (eval/generic-ask). Type: fix · Size: S · Blast: cross-module · Suited: Sonnet.

- [ ] **browser-keys-fields-find** (owner 2026-12-13 «ok 1 2 3», from the multi-site bench analysis): real keys (Enter/Tab/Esc/arrows: typeahead, date pickers, search by Enter), form fields with values + what an action changed, find-in-page in browser_read; built on top of browser-polish; merge only after the multi-site A/B in a separate Chrome profile. No agent-loop change (owner). Type: feat · Size: M · Blast: cross-module · Suited: Opus.

- [ ] **Vision on the fast engine** (owner 2026-12-10) — **Eval:** `docs/eval/wez-vision.md`, verdict (b) port PR #1's vision into wez; open: where the result lives: fork qwengine (github.com/satellitedown/qwengine, with its PR #1 native Qwen4-VL vision) and port in wez-engine's perf work (≈25 kernel commits: PDL, A8 prefill, INT8-TC lm_head, the 16 GiB conversation cache, the `reasoning_effort` «medium» alias) — OR port PR #1's vision encoder into wez-engine (github.com/wezter96/wez-engine). Evidence: harness-compare EXPERIMENTS.md 2026-12-10 — qwengine+PR1 = drop-in with vision (4/4 images, 256K fits, `--no-vision` costs nothing) but −12% code / −30% prose / −42% prefill vs wez. Decide the direction first (which base is easier to keep in sync with upstream); engine repos, NOT a tentacle code task. Ready fallback today: ~/engines/run-qwengine-vision.sh on the home server. Type: eval→engine work · Size: L · Blast: contained (engine only) · Suited: opus.

- [ ] **Web client — chat from any browser, phone-approved** (owner 2026-12-08): path B (the paired phone scans the browser's QR, the daemon issues a scoped, short-lived grant). **Eval:** `docs/eval/web-client.md`. Type: eval · Size: L (to split) · Blast: load-bearing · Suited: opus.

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

- [ ] **eval/daemon-in-container** (owner 2026-12-12): can a full `tentacle daemon` (relay, persistence) run inside a container, and should it be a feature (headless server/NAS/VPS host for the phone); first use = the App Store «review computer» (Haiku key with a spend cap, sandboxed workspace, one-time expiring pairing code in the review notes) replacing the dropped demo mode. **Eval:** `docs/eval/daemon-in-container.md`. Type: eval · Size: — · Blast: load-bearing (trust model, pairing) · Suited: Opus.

## App Store

- [ ] **eval/app-store-release** (verdict 0affbe59: GO after demo mode + metadata; owner decisions: EU DSA trader status, personal vs organisation account) — TestFlight builds already ship. ONLY open: verify the App Store checklist item by item (account type, EU DSA trader status, production APNs, review notes); nothing redone blindly. (narrowed by the owner 07/12; full text in docs/TODO-done.md)
