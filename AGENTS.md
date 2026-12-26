# AGENTS.md

Operating rules for AI agents working in this repository.
Goal: correct results at minimum token cost, with explicit stop rules so work
never degrades into repetitive reasoning loops. These rules are mandatory, not
style suggestions.

## 0. Hard stop rules (anti-loop)

- **Two-strike rule**: if two attempts with the *same approach category*
  (static code reading, the same kind of experiment) fail to advance
  understanding, stop that category. Switch category (static → empirical, or
  vice versa) or ask the user. Never a third iteration of the same approach.
- **Repetition detector**: if you catch yourself re-deriving the same
  calculation, re-reading the same file region, or re-arguing a question you
  already answered — that is a loop. Break it with the single cheapest
  experiment that decides the question, or by asking the user one specific
  question.
- **Escalate, don't spin**: when blocked (missing access, ambiguous
  requirement, repeated failures), stop and report in 2–3 sentences: what was
  tried, what is known, the specific decision needed. Then wait.
- **Clarify constraints early**: if a user constraint is ambiguous ("don't
  write code" — does a throwaway repro in `.tentacle/tmp` count?), ask one short
  question immediately. Do not burn reasoning budget navigating constraints.

## 1. Bugs: reproduce before diagnosing

- The first deliverable for a bug is **evidence, not a hypothesis**: the
  smallest possible reproduction that captures the actual observable
  (rendered frames, command output, state dump). A 20-line before/after diff
  usually contains the answer; 200 lines of code reading may not.
- **Characterize the symptom before reading code** — from the report, or with
  one question to the user:
  1. *Trigger*: which exact action/event causes it (press vs drag vs release;
     first render vs resize; …).
  2. *Magnitude*: how much does it deviate — fixed number, proportional,
     random? A constant tied to content structure ⇒ layout bug. A value tied
     to state (scroll offset, counters) ⇒ state bug.
  3. *Collateral*: what else changes at the same moment (spacing, colors,
     missing/extra lines, messages)?
- Only after a reproduction exists, read code — with the specific question the
  reproduction raised.
- **TUI bugs specifically**: this repo already has `ink-testing-library` and
  SGR mouse helpers in `packages/tui/test/app.test.tsx`. Copy that pattern.
  Do not derive rendering behavior by armchair reasoning over Ink source;
  capture frames and diff them.

## 2. Hypothesis discipline

- One hypothesis at a time. Each must be **falsifiable by a cheap test**
  (a command, a diff, a 10-line script). If you cannot name the cheap test,
  you have a story, not a hypothesis.
- Read code to *generate* hypotheses, not to *prove* them. Proof comes from
  execution.
- **Prove the exact property that kills the bug**, not a weaker correlated
  one. Classic trap: proving "frame height is constant" when the bug needs
  "content position is stable" — it feels like proof, it isn't.
- **One-sentence check** before each significant step on a multi-step task:
  "I know X for sure; my current hypothesis is Y; my next cheapest test is Z."
  If any of X/Y/Z is blank or vague, stop and fix that first.

## 3. Reading discipline

- Never open a file "to get the picture". Open it to answer one named
  question; name the question first.
- If the answer is likely in a file you already read, **re-read it with the
  new question** instead of opening a new file. (Documented failure mode:
  reading the one file that contains the answer and not registering it,
  because the question was aimed at the wrong layer.)
- Use `rg`/`grep` for "where is X" before reading whole files.

## 4. Verification

- During iteration: run only the relevant test file
  (`bun test packages/tui/test/app.test.tsx`), not the full suite.
- Before reporting done: full `bun run test` + `bun run typecheck` + `bun run
  lint`, compared against the pre-existing lint baseline in §6 so the claim
  "no new issues" is true.
- Every fix ships with a regression test that was **shown failing on the
  buggy code** (red) before the fix (green). A test that passes on both
  proves nothing. See §9 for how to write one that actually holds.

## 5. Output discipline

- Report: what changed (file:line), why (root cause in one sentence),
  evidence (command output, before/after). No narrative of the journey.
- Do not include failed-attempt history unless asked. State the unverified
  part in one line: what it is and how to verify it.

## 6. Repo facts (verified)

- Bun workspaces monorepo, **17 packages** (`agent`, `browser`, `cli`, `client`, `config`,
  `core`, `daemon`, `docker`, `exec`, `k8s`, `kernel`, `mcp`, `protocol`, `providers`, `tools`,
  `transport`, `tui`) + **3 apps** (`apps/mobile`, Expo / React Native, React
  19 — the TUI stays on React 18; CI installs with
  `--filter '!@tentacle/mobile'`; `apps/relay`, the mobile relay service —
  a plain Bun process, no React, and it has its own `tsc -p apps/relay`; and
  `apps/apps-host`, the session-apps host — likewise a plain Bun process with
  its own `tsc -p apps/apps-host`), TypeScript strict, Biome. **Bun ≥ 1.4.5 required**
  (`engines.bun`; 1.4.5 is the security floor, the compiled-binary worker path is the
  historical reason for a floor — see the TODO entry).
  - `bun run test` — full suite, PARALLEL (`bun test --parallel`, one worker
    per core, each file in a fresh global and module registry, ~1 min here),
    slowest files first from the committed `scripts/test-timings.json`
    (refreshed by `bun run test:timings`, never written by a gate run). Bare
    `bun test` runs the SAME files serially (~10 min): use it only to bisect an
    isolation question (`bun test <path>` for one file/dir is still the
    iteration form, §4). **Baseline: all pass except the five opt-in
    skips** — live-k8s (`TENTACLE_K8S_SERVER`), live-docker (`TENTACLE_DOCKER_TESTS=1`),
    the real-socket keepalive test (`TENTACLE_SLOW_TESTS=1`, ~12 s), the
    `/remote-control` live check (`TENTACLE_SLOW_TESTS=1`) and the
    real-helper desktop contract (`TENTACLE_DESKTOP_HELPER=<path>`, a Mac with both TCC grants); those skips are NOT failures. The total grows with every
    task, so no exact count is pinned here — it only goes stale; run it, and any
    *new* fail (or a non-opt-in skip) is yours. Parallel is also STRICTER: a
    file that kills its own process is `✗ <file> (worker crashed: …)`, counted
    as a fail, where the serial runner exits 0 and loses it (pinned by
    `scripts/test/test-gate.test.ts`).
  - **Test env guard:** `bunfig.toml` preloads `scripts/test-preload.ts`
    (`scripts/test-env-guard.ts`), which strips `TENTACLE_*`, points
    `KUBECONFIG`/`DOCKER_HOST`/`CONTAINER_HOST` at nonexistent paths and `HOME` at a
    temp dir, so no test reaches real infra; opt-ins `TENTACLE_K8S_SERVER`,
    `TENTACLE_DOCKER_TESTS=1`, `TENTACLE_SLOW_TESTS=1`, `TENTACLE_DESKTOP_HELPER` are kept
    when set explicitly.
  - `bun run typecheck` — `tsc --noEmit && tsc -p apps/mobile && tsc -p apps/relay
    && tsc -p apps/apps-host`.
  - `bun run lint` — `biome check .` (checks TS/JS/JSON; not Markdown).
  - `bun run check` — typecheck **then** lint **then** test, in order (a
    typecheck failure short-circuits before tests run). Green before "done".
- **Lint baseline: clean (0 errors, 0 warnings).** `bun run lint` passes, so
  `bun run check` is green for lint; any new error/warning is yours. Common
  auto-fixable trips: `biome check --write <file>` for formatting; hand-fix
  `noDelete` (use a computed `delete obj[key]`) and `noAssignInExpressions`
  (make the arrow a block body).
- TUI stack: Ink 5.0.1, React 18.3.1, ink-testing-library 4.0.0.
- **Ink gotcha (already bit us once)**: an empty `<Text>` measures as `0×0`,
  so a per-row `<Text>` list collapses blank rows and shifts content up.
  Render blank rows as `" "` (the output grid `trimEnd()`s it back to `""`).
- **Repros run in `<repo root>/.tentacle/tmp/<slug>/`** — always, never `/tmp`
  or elsewhere (one sub-folder per task: evals run in parallel). `.tentacle/*`
  is gitignored **except `.tentacle/workflows/`** (the project's workflows are
  versioned — docs/feat/workflows-ui.md D7 v5), so Biome skips it, and it is
  outside `tsconfig` `include` and
  `bun test` discovery: a repro there can't dirty the tree or the gate. Because
  it is gitignored, the script itself does **not** survive — paste it (and its
  output) into the task doc's **Repro**. Workspace packages import directly
  (`from "@tentacle/providers"`).
- **TUI repro** (from `.tentacle/tmp/<slug>/`): React/Ink live only in
  `packages/tui/node_modules`, so import them by relative path, and use
  `createElement` instead of JSX (avoids `react/jsx-runtime` resolution):
  ```ts
  import { createElement as h } from "../../../packages/tui/node_modules/react/index.js";
  import { Box, Text } from "../../../packages/tui/node_modules/ink/build/index.js";
  import { render } from "../../../packages/tui/node_modules/ink-testing-library/build/index.js";
  import { App } from "../../../packages/tui/src/App.tsx";
  ```
- Git: commit **only on the user's explicit OK**; if on `main`, branch first
  (except the docs/index carve-out in §10).
- Docs: `README.md`, `ARCHITECTURE.md`, per-feature design docs under `docs/`.

## 7. Architecture invariants (mandatory — breaking one is a bug)

These are load-bearing. Verify you are not violating one *before* writing code;
each has bitten us. Cited symbols are the source of truth — read them, don't
assume. Terminology: `serve` below = the host daemon, the command `tentacle
daemon`; pod daemons keep the internal `serve --stdio` word.

- **TUI always over RPC — one session path.** Every runtime (in-process worker,
  pod `run`, pod `attach`, remote `connect`) drives the TUI through the SAME
  `RemoteClient` ↔ `Connection` stack (`createLocalRuntime`). The agent loop +
  tool execution run daemon-side, off the render thread. A new execution target
  adds **only a transport** (a `DuplexChannel`) + lifecycle — never a parallel
  agent loop or a second session code path. If you're copying the send/stream
  logic, stop: you're meant to reuse it.
- **Logic lives in pure modules; components only render.** Any decision with
  branching or computation — editing, history, selection, view projection, key
  routing — goes in a pure, React-free, unit-tested module (`editor.ts`,
  `history.ts`, `input-view.ts` are the pattern), so a behaviour is understood
  and tested in one place, not chased across components. A `.tsx` component is a
  dumb renderer: it maps a precomputed view-model to elements and owns only
  presentation (colours, glyphs, spacing). The split line: *computation/branching
  you'd want to test → pure module; "what it looks like" → component.* Don't push
  presentation into the view-model (that's just ceremony), and don't bury logic in
  a component "because it's small" — the TUI harness strips SGR, so render-time
  logic left in a component is often untestable, which is reason enough to extract
  it. (New code follows this; the `App.tsx` key handler is known debt to extract.)
- **Single-broker invariant.** Exactly ONE `PermissionBroker` instance is shared
  between the runtime (`RemoteClient`) and `startTui`. Two instances **silently**
  decouple: the daemon-side default `allowAll` auto-approves everything and the
  interactive prompt is never reached. See the invariant comment on `runEngineTui`
  (`cli/main.ts`) and its regression test (a *separate* daemon-side broker spy).
- **Persistence lives on the laptop/main thread — and, where the daemon is
  trusted (`serve` on the user's own host), the daemon also persists.** The
  daemon owns the live conversation; the main thread owns its on-disk store —
  one typed event log per session, `<uid>.jsonl` (a file header line, then
  `session/log` entries) — and persists its own copy from `session/log` reads
  at every committed round, turn end and compaction (offline viewing,
  `open{messages}` recovery). It writes only the entries the client VALIDATED
  and re-serialized (known types; a pod's unknown entries are dropped, never
  written). Every write to `<uid>.jsonl` holds the session's lock file (an
  aside is a new file, written outside it). A write that does not continue the
  file's last entry rewrites the current segment atomically, and any content
  it would drop that its own copy does not contain is set aside first (never
  spliced, never silently lost); a writer of the same segment appends only
  what the file lacks, or skips when the file is already ahead. A session cut mid-turn is closed
  when it is LOADED (from the log's turn markers), not when it is saved.
  Superseded history (compaction, `context_reset`) is kept only with
  `sessions.keepSuperseded` (default off); segments already kept survive turning it off.
  A `/clear` keeps the chat it drops as a NEW session (a fork, built from messages only):
  durable before the source's next write; `serve` writes it archived; a pod never. The main owns the session uid
  (passed into `session/open`) so `--resume` keeps the file. Persist only the
  conversation — `ChatMessage`s and the log's typed facts about them
  (turn/call markers, title, checkpoints, sub-agent lifecycle markers with a
  finished sub-agent's report, and the published-app records of a WORKER
  session — the non-critical `apps` entry, which the laptop writes from its own
  worker runtime only — and the decision guard's verdicts, the non-critical
  `guard` entry tied to the call it decided: a `serve` logs its own; the
  laptop's requester hands a worker session's to that worker
  (`session/record_guard`, refused by any other host); a pod session records
  none) — never rendering-only events (e.g.
  `steer`). A
  `serve` daemon additionally writes each session it hosts into the SAME
  per-project directory as the laptop, `<configDir>/sessions/<projectKey(cwd)>/`,
  in the same log format (`<uid>.jsonl`, its OWN entries: the daemon is
  trusted), plus a small whole-file state sidecar `<uid>.state.json` (turn,
  pending asks, keys, title, archive stamp, and the log entry it pairs with),
  written AFTER the log. A write lands when its sidecar does, and a reload
  reads the log only up to the entry the sidecar names (a crash during a
  rewrite, which leaves no such entry, loads the log's last segment instead and
  starts a new lineage). **One writer class per session, named by its sidecar**
  (`daemon/src/session-owner.ts`): no sidecar, or a `host: "laptop"` marker → a
  laptop session: laptop main threads write it; the daemon never loads,
  writes, sweeps or sets it aside, and refuses to create a session under its
  id, so pod-supplied history never reaches the trusted daemon by itself; a
  daemon state file → the daemon's: every laptop write and remove re-reads the
  sidecar under `.<uid>.lock` and refuses, and the laptop lists it read-only
  and resumes it only by attaching to the daemon (`--resume`; it never loads,
  seeds or writes it); an unreadable or unknown sidecar → nobody writes it. A session changes writer class only by a hand-over at an idle boundary: the laptop writes the `host: "daemon"` marker under the lock and the daemon claims it (`session/open{adopt}`); back, the daemon writes the `host: "laptop"` marker as its last write (`session/release`). A TUI on the daemon (`/remote-control`) saves nothing for that uid. The daemon
  reloads its own sessions on start, continuing each session's log lineage.
  There is one daemon per project: the `.lock` in
  `<configDir>/daemon/<projectKey>/`, which also keeps the relay identity and
  the tombstones (daemon-only state, never session files). Session files an
  older build left in `<configDir>/daemon/<projectKey>/` are never loaded,
  moved or written; a start-up notice counts them. On re-attach the daemon's
  copy wins. Pod daemons (`serve --stdio`, `run`/`attach`) and the in-process
  worker never persist — only `startDaemon` gives `SessionHost` a persister. A
  daemon write inside a turn is `SessionPersister.schedule` (synchronous
  capture, never awaited) — the steering window. On reload a turn suspended
  on its own call's permission runs again and is re-asked (pending on disk ⇒
  never started); any other turn cut short is closed honestly. A `serve`
  session that ends (`session/close`, the idle TTL, the detached cap) is kept
  ARCHIVED (its sidecar stamped `archivedAt`, indexed from the sidecar and the log's first line only, reloaded
  only by an explicit `session/open{reopen}` or `session/unarchive` — a reconnect never revives it)
  until `session/delete`; nothing is ever purged automatically. `connect`
  keeps no laptop copy — the `serve` daemon's log is the truth; `--resume`
  and `/sessions` read `session/list`, and quitting only detaches. Design:
  `docs/feat/daemon-side-persistence.md`, `docs/feat/suspended-turn-resume.md`,
  `docs/feat/session-archive.md`, `docs/feat/connect-sessions.md`.
- **Model stays on the laptop (pod reverse-tunnel).** A pod reaches the model
  THROUGH us (`model/stream` over RPC, `ProxyModelProvider`): the daemon is given
  the LOCAL provider so the endpoint + API key never leave the laptop. Never put
  provider creds in a pod/image.
- **Compute next to the code, identity with the user; a pod is not trusted.**
  In `run`/`attach` the pod is the *workspace* (code, shell, builds, MCP servers
  that act on the workspace) and the laptop is the *identity* (model key,
  account tokens, permission decisions, session history). The two bullets
  above are special cases. The daemon runs IN the pod, so whoever controls the
  pod controls the daemon and can write raw RPC frames to the laptop. With the
  resident pod daemon, any same-uid pod process (one approved shell command
  suffices) can dial its socket and take over the POD session — become its
  model link, answer its pod-side asks; accepted, it is inside "not trusted"
  (`docs/feat/detached-runs.md`). Therefore every effect on the laptop that the pod requests is gated **on the
  laptop**: an allowlist of what the laptop itself published, and a prompt
  through the single broker. A daemon-side check is UX, never security. Never
  let a pod-originated prompt create a lasting approval for pod-supplied input.
  This is also why pod daemons store nothing durable: a record a pod wrote is
  pod-supplied history. The ONE laptop → pod byte push is an image the user
  attached in THIS session: the laptop copies it up so the pod can write it as
  a file in its own workspace (owner 2026-12-02, `docs/fix/image-attachment-pod.md`).
  The pod can read that file; it can never REQUEST it, or any other blob — no
  `blob/open` is ever initiated by the pod, and an unknown request gets
  `MethodNotFound`.
  Rationale and design: `docs/eval/remote-execution-model.md`.
- **The desktop program and the browser plugin are separate scopes — always**
  (owner 2026-12-22). Desktop = the `tentacle-desktop` helper, `desktop_*`, the
  desktop leases, its emergency hotkey, the desktop page gate, desktop reads.
  Browser = the Chrome extension, `browser_*`, the browser host, its classifier.
  Neither feeds, unlocks, stops, relaxes, taints or gates the other: no shared
  state, config key or domain module between them. Voice mode is its own scope
  too: it answers the asks that exist and adds no web or desktop rule. Shared
  legitimately — generic infrastructure that holds no state of either scope:
  the single `PermissionBroker` (it routes asks by kind, decides nothing), the
  RPC/transport, the protocol, the session auto-accept (ONE generic switch;
  WHICH ask kinds it answers each scope decides for itself — today the
  auto-accept answers a `browser_action` unless it is `human` (the browser's
  hard set); never a `desktop_action`, `permission.ts` `autoApproves`,
  so this rule never justifies it answering desktop actions), and the
  web-principal rule in `hosted-session.ts` (WHO asks, not which scope).
  **Known debt** (audit table in `docs/feat/desktop-browser-scopes.md`): ~~the
  browser stop fed by the desktop hotkey and by the helper ending, re-applied
  by `meet()` to new sessions~~ (removed: the browser's stop is the extension's
  «Ferma» = Esc); ~~browser pauses/watch through the desktop helper~~ (removed);
  ~~the desktop refusing
  acts when the plugin is linked~~ (removed: every browser is an ordinary app for
  the desktop); ~~the browser
  using `desktop.neverCaptureOrigins`~~ (removed: the browser's sites are
  `browser.neverCaptureOrigins`, the old key deprecated and ignored) and ~~the desktop page gate importing
  `registrableDomain` from `@tentacle/browser`~~ (removed: the desktop knows no sites);
  tests and docs describing one through the other. Removed by the `docs/feat/browser-asks-simplify.md` work
  (which must still plan the items it does not cover yet); new code never adds
  to it.
- **Protocol: one shared truth, versioned honestly.** Schemas in
  `@tentacle/protocol` are the shared truth; wire BOTH ends (request and, if it
  streams back, the update; a new `session/update` variant → a union member +
  its reverse mapping in `client/mapping.ts`).
  - **N-1: the daemon serves the app one release back (owner 2026-12-23).**
    A breaking change is still allowed when it improves the design, and still
    bumps `PROTOCOL_VERSION` — but the daemon keeps serving every client from
    `MIN_PROTOCOL_VERSION` (the protocol of the oldest app build live or in App
    Store review, listed in `apps/mobile/store-builds.json`; raised only at a
    release, by the owner — `bun run release` refuses a MIN that drops a build
    listed there or the last release's protocol) up to `PROTOCOL_VERSION`. So
    every breaking note ships a `WireStep` in
    `packages/protocol/src/compat/<slug>.ts` that translates its change both
    ways for one connection: up the old client's params, down the results and
    updates it receives, and **refuses** — never downgrades, never silently
    drops — what the old shape cannot express. Where the old client applies a
    command optimistically and would not undo it on an error, the step instead
    answers success without effect and the session re-announces the state that
    corrects the client (read the deployed client's code for every command a
    step refuses). A projection of a new value onto an old field is
    **fail-closed**: the old client must never be able to answer, allow or
    loosen more than the person allowed. The version is per connection
    (negotiated at `initialize`); the translation lives only at the
    connection's codec (`transport/peer.ts`), never in `HostedSession`, the
    agent loop or a component. Same-build-only paths (hand-over, pod, the
    laptop's worker) are refused below `PROTOCOL_VERSION`, not translated. The
    client mirrors it: only where it is told to (`acceptOlderDaemon`: the
    phone app, `connect`) it retries `initialize` one version down on a
    `VersionMismatch` within its own window. Push payloads are not gated by
    `initialize`: they change additively only. The deployed client the steps
    are tested against is vendored by `scripts/compat-vendor.ts`. Design:
    `docs/feat/protocol-n-minus-1.md`.
    **You do not edit the number on your branch** (it is one shared line, so
    two parallel breaks would conflict): write `protocol.d/<slug>.md` — one
    note, what broke and why the number must move, with a `## N-1` section
    naming how its `compat/<slug>.ts` step serves the old client — and the
    orchestrator runs `bun run protocol:bump` once at merge, which folds every
    note into `version.ts`, assigns the numbers in slug order, registers each
    step under its number in `compat/steps.ts`, deletes the notes and
    regenerates `protocol.json`. The exact number is pinned in ONE test
    (`packages/protocol/test/version.test.ts`); every other test asserts a
    floor. Design: `docs/feat/protocol-version-at-merge.md`.
  - **Forward compatibility (since v10; holds once public too).** Design:
    `docs/feat/protocol-v10-forward-compat.md`.
    - **Fields and methods are free.** Payloads are strip schemas, never
      `.strict()`: an unknown field is dropped on inbound parse, and known
      fields keep full validation. The JSON-RPC envelope tolerates extra
      members too: a frame is classified by its one `method` / `result` /
      `error` member. An unreadable response to a pending request rejects
      that request. An unknown method → `MethodNotFound` (handle it).
    - **Each update kind has ONE class, in `UPDATE_CLASS`
      (`protocol/updates.ts`):**
      - **display:** free to add. An older client shows `unsupported` once
        per kind.
      - **mandatory:** an older client fails the turn loudly. So it needs a
        `PROTOCOL_VERSION` bump (a `protocol.d/` note, not an edit) or a
        `compat/` step giving the old client its fallback, unless the
        daemon gives a client that did not
        declare it (`initialize` `clientCapabilities.updates`) a fallback,
        e.g. a resync.
      - **blocking:** the daemon WAITS on a client to answer it. It must be
        declared, and it must have a fallback: it is sent `mandatory` only to
        a client that declared it, and as display to the others. When no
        attached client declared it (checked on raise, attach and detach),
        the fallback is taken at once. Anything else the daemon waits on is
        an RPC request.
    - **Truly breaking** (a changed or removed field, a changed meaning) →
      a `protocol.d/` note **and its `compat/` step**, folded into a
      `PROTOCOL_VERSION` bump at merge.
    - **On-disk records are versioned separately from the wire.** A `serve`
      session's log carries the same header `schemaVersion` as the laptop's,
      and its sidecar its own (`DAEMON_STATE_VERSION`); an unknown one of
      either is refused and the files are left untouched (never written by
      that daemon). The laptop's log carries a header
      `schemaVersion` (an unknown one is refused, and the file is set aside,
      never overwritten). Inside it, an entry of an unknown type is refused if
      `critical` and skipped if not; its line is kept on append and set aside,
      never dropped, by a rewrite. What an older build cannot project, it
      refuses loudly; it never half-loads it.
- **Don't serialize the RPC peer.** `transport/peer.ts` dispatches inbound
  requests concurrently (`void handleRequest`, no per-connection mutex) on
  purpose: a long-running `session/prompt` must not block a short
  `session/enqueue` / `session/resolve_permission`. Never add an await/lock that
  serializes `Connection` handlers.
- **Never write raw to the terminal while Ink owns it.** During a TUI session the
  alt-screen is Ink's. Startup diagnostics go through the single `StatusLine`,
  cleared with `finish()` *before* Ink mounts; daemon stderr is buffered
  (`createStderrSink`) and flushed only after unmount or on the pre-mount failure
  path; MCP server stderr is piped+routed, never `inherit`. A stray
  `process.stdout.write` mid-session corrupts the render.
- **Pod/container lifecycle** (every engine: `EngineHost`). `run` creates AND
  KEEPS its pod/container by default (`--rm[=false]`, `rm:` config; `--rm` =
  create+delete); when deleting, the delete-on-exit net (`removeBestEffort`) survives
  `process.exit`/Ctrl+C via a detached child (`exit` handlers still fire; SIGINT
  routes through it). Without `--rm` (the default): no net, no delete, and the
  re-attach command is printed. A `run --detach --rm` is another
  owner of that net and of a delete: its launcher never arms or deletes, its
  relay arms the net under its lock, and removes it only through `exitPlan` (a
  stop, or a clean idle that one fresh read shows nobody else uses), and only
  when the last save landed (its turn ended and that save is on the laptop;
  else it keeps the workload and its record says `not saved — workload kept:
  tentacle rm <name>`) + `removeVerifiedKept`, the net staying ARMED until that
  delete is done — so a crash mid-delete still converges. A detached run's net
  (the relay's, and its TUIs') deletes only when its process confirms, at exit,
  that the latest state is saved on the laptop (no turn running, no save
  pending or failed: `saveConfirmed`); else, and on any crash it cannot tell,
  the workload stays and the net writes `not saved — workload kept: tentacle
  rm <name>` into the run's record; with no handler run (SIGKILL), `ps` shows a
  `--rm` run lost mid-run as `… lost · not saved`. Either stays until
  `tentacle rm` (docs/fix/detach-live.md D4/R6). A plain `run --rm` is
  in no index, so its net still deletes unconditionally. `attach` is
  user-owned: never create, start or delete, no exit net (`attach <name>`'s
  kept-index lookup only picks the engine/location) — with ONE exception, a TUI
  attached to a detached run of `--rm` (record `rm: true`): it inherits the relay's ownership,
  at the hand-over of a live relay (the relay disarms at `prepare`, and after
  `commit` removes nothing) or, with no relay left (an ended or stale run, Q5),
  at the attach itself. A run's record counts only for the workload its
  `created` matches and, under explicit flags, at the place they name. Every TUI
  of that run arms the net, which fires only if no other TUI of the run is
  alive and its save is confirmed (above). So closing the window, SIGHUP or a
  crash of a TUI of a detached run ONLY DETACHES it without `--rm` (no net is
  armed: the workload and the session stay), and with `--rm` it detaches
  too unless it was the run's last TUI: that one deletes after a confirmed save,
  else keeps and says `not saved` (docs/fix/detach-live.md D1/R6, Q7); the TUI whose quit closes the session (a confirmed /quit closes it for
  every TUI on it) removes the workload, through `quitPlan`
  (the last save confirmed, read back and written; the daemon confirmed the
  close; no other session is in use and no terminal is on another session) +
  `removeVerifiedKept`, under the run's
  lock, the net
  staying ARMED until that delete is done. `rm <name>` removes only a
  workload the engine says carries tentacle's managed + `tentacle.kept` labels,
  re-read right before the delete, on the user's explicit command; WHERE to dial
  comes from the laptop index, never from a label. Pass secrets to the
  child via **env, never argv** (argv is visible in `ps`). The child's hidden
  subcommand is ONE shared constant (`DELETE_POD_SUBCOMMAND` /
  `DELETE_CONTAINER_SUBCOMMAND`), pinned by a `main` dispatch test.
- **Bun TLS + k8s specifics.** Bun honours per-call `tls:{ca,cert,key}` on
  `fetch` AND `WebSocket` (and `NODE_EXTRA_CA_CERTS`) — that's how cluster auth
  works with no `kubectl`. Use the `v4.channel.k8s.io` exec subprotocol; stdin
  EOF is a known byte count + command exit (`head -c N`), because v4 can't
  half-close stdin (v5 needs k8s ≥1.29 — don't adopt it as a drop-in).

## 8. Planning a change (write the plan, then follow it)

A feature/fix plan (a doc under `docs/`) must be *verified against the code*, not
narrated from memory. A plan that mis-states the code produces wrong work.

Writing it:
- **Verify every assumption against the source first**, citing `file:line`. Name
  the ONE assumption the change stands or falls on (e.g. "requests are dispatched
  concurrently") and prove it before anything else. If you can't cite it, you
  don't know it.
- Prefer the **reuse-existing-seams** shape (§7); additive by default, breaking
  only when it improves the design (pre-public, §7 protocol rule). List the exact files
  with the smallest diff, in dependency order (protocol → daemon → client → cli →
  tui). Identify the shared source of truth and wire both ends.
- **Core user journey.** A feature that spans more than one client/principal
  (web, phone, TUI, daemon, pod) names its CORE USER JOURNEY(S) in the plan (one
  sentence each: *who does what on which client → what the other principal sees →
  the effect*) and adds ONE end-to-end journey test of each to the gate (§9): the
  real daemon + each client as a fake at its real boundary (its real `initialize`
  capabilities, its real channel), written RED before the feature is merged and
  kept running across every slice merged so far. Name the cross-cutting rules the
  journey crosses (forward-compat fallback, permission routing/single broker,
  auto-accept, persistence ownership) — each is a place two correct rules can collide.
- **Enumerate the failure modes**, not just the happy path: error, disconnect,
  race, empty input, version skew. For each, say how state converges. A silent
  drop is a bug — design it out or surface it.
- Sections: *Problem* (with evidence) · *Preconditions* (verified invariants it
  relies on) · *Design* · *Files to change* (exact) · *Tests* · *Validation* ·
  *Notes/debt* (what you deliberately left, and why).

Following it:
- Implement in the plan's order; run the **narrow** test file per slice (§4).
- If a step contradicts the code, **STOP and fix the plan**, don't force the code
  to match a wrong plan. Update the doc so it stays the source of truth.
- `bun run check` green before declaring done (§4), compared to the lint baseline
  (§6). Report honestly against §5.

## 9. Writing tests (don't fool yourself)

Tests complement §4; these are about *quality*, because a passing test can prove
nothing.

- **Red before green** (mandatory here): show the test failing on the buggy /
  unimplemented code first. A test green on both old and new code tests nothing.
- **Prove the exact property** that the change hinges on (§2), not a weaker
  correlate. When in doubt, confirm **non-vacuity by mutation**: temporarily break
  the code (or wire the wrong dependency) and confirm the test fails, then revert.
  The single-broker test was validated exactly this way.
- **Test the failure modes, not just the happy path** — error, reject, race,
  ordering, empty, boundary. A happy-path-only suite is the classic weak suite;
  the bug lives in the cases you skipped.
- **Use injectable seams and fakes**, not real I/O: injected `fetch`, fake
  `WebSocket` (`FakeWS`), fake spawner, `SpyBroker`/`SpyFakeCluster`, the mock API
  server. Match the existing fakes rather than inventing new ones. Drive async
  deterministically (`open()`/`receive()`/`tick()`); use small timeouts for
  timeout paths.
- Assert the **behavioral contract at the boundary**, not private implementation
  details (those churn).
- Repo style: double quotes, trailing commas, **no `!` non-null assertions**
  (assert conditionally, like the existing tests). Iterate on the single relevant
  file; full suite only before done.
- **Journey tests.** A slice's unit tests prove the slice; a journey test proves
  the product. It drives the user's whole path across clients (e.g. web asks →
  phone approves → tool runs), asserts the user-visible end state, and fails if
  any cross-cutting rule (blocking-update fallback, permission routing,
  auto-accept) breaks it. Use the existing fakes/seams; never a fixed sleep.
- **Two things that only break under concurrency** (the gate is parallel, §6;
  both classes were real failures): never use a fixed sleep as a
  synchronisation point — poll the very condition the next assertion reads,
  with a timeout that THROWS (`until`/`untilAsync` in
  `packages/client/test/support/fakes.ts`); and never probe-then-reuse a
  loopback port (a dual-stack `port: 0` bind is stealable on macOS by an
  explicit `127.0.0.1:P` bind from another process) — a port that must stay
  CLOSED is `127.0.0.1:1`, a port to be REBOUND is picked outside the
  ephemeral range (macOS 49152–65535, Linux 32768–60999) and bound for real,
  retrying on `EADDRINUSE`.

## 10. Task workflow (one task, one living doc)

Every change — feature, fix, or evaluation — is a single task with a single
living doc. A **`feat`/`fix` changes code and gets a branch**; an **`eval` is a
decision record with no code and is committed directly to `main`** (no branch).
This formalises §8 (the plan) and §4/§5/§9 (verify/report/test) into one
lifecycle. It is mandatory.

- **One code task at a time.** Finish the current `feat`/`fix` (through Review)
  and merge it before starting the next; exactly ONE code-task branch off `main`
  at a time. (This is the rule that prevents the parallel-edit / merge-conflict
  mess.) `eval`s do **not** count — they carry no code, commit directly to
  `main`, and any number may be open at once.
- **Folders** under `docs/`, by type:
  - `docs/feat/` — a new capability or improvement, including an **approved**
    refactor or perf change.
  - `docs/fix/` — a defect in existing behaviour.
  - `docs/eval/` — under evaluation: a question being decided (a migration, a
    refactor/perf idea not yet approved). May never be built. An `eval` carries
    **no code** and is committed **directly to `main`** (no branch); any number
    may be open at once.
  A refactor/perf task goes in `feat/` if already approved, `eval/` if still
  being decided. An `eval` that gets approved is **promoted**: `git mv` its doc
  into `feat/` (or `fix/`) **and open the code branch then** — the move is the
  decision.
- **Branch ↔ doc (`feat`/`fix` only), 1:1.** A `feat`/`fix` has branch
  `<type>/<slug>` and doc `docs/<type>/<slug>.md`, same slug, branched off
  `main`. An `eval` has only its doc (`docs/eval/<slug>.md`), committed to `main`
  with no branch. Either way, commit only on explicit OK (§6).
- **The doc has four sections** (copy `docs/TASK-TEMPLATE.md`), each **signed by
  the model that wrote it** — `*— <model-id>, <date>*` — so we can see which
  model did what on a task and how it behaved, and spot drift:
  1. **Context** — why the task exists: problem + evidence, constraints, the
     decision it serves. For an `eval`, the exact question being decided.
  2. **Implementation** — the plan per §8, source-verified (`file:line`),
     structured as §8 sub-sections: **load-bearing assumption · preconditions ·
     design · files · failure modes · tests**. Approved before Execution starts.
     (The §8 seven-part plan lives *here*; a legacy plan's Problem → Context,
     Validation → Execution/Review, Notes/debt → Review.)
  3. **Execution** — the as-built: what was actually done, in order, and **any
     drift from Implementation** (and why). Honest facts, not a re-narration.
  4. **Review** — an **adversarial** pass, never a rubber stamp: re-run the gate
     (`bun run check`, §4), red-team the Implementation's failure modes, confirm
     test non-vacuity (§9). Ideally in a **fresh context** (a subagent or
     `/code-review`) to avoid self-approval. State what holds, what does not, and
     how the implementing model behaved. The reviewer also (a) checks the journey
     test (§8) exists and runs the journey across the slices merged so far, not
     only this slice — red on the pre-feature code, non-vacuous by mutation (§9);
     (b) checks the change against the cross-cutting rules it can interact with —
     forward-compat fallbacks (§7 protocol), permission routing (single broker),
     auto-accept — not only the diff.
- **Size every task on two independent axes** (they are not the same — a
  one-line change in a load-bearing path is small but dangerous; a pile of
  isolated new code is large but safe):
  - **Size** (effort): `S` (one file/module, known approach, ≲50 lines, own
    tests) · `M` (a few files / one package, some design) · `L` (many files or a
    new subsystem/seam, cross-cutting tests). There is **no `XL`** — an XL task
    must be **split** into S/M/L sub-tasks (it would break "one legible branch").
  - **Blast radius** (reach if it breaks), by what it touches: `contained`
    (pure/leaf code in one module; no change to a public API, protocol schema,
    persisted format, or terminal/IO path; behaviour pinned by its own tests) ·
    `cross-module` (a shared util / several packages / a widely-used component;
    still no wire/persistence/invariant change) · `load-bearing` (touches a §7
    invariant, the agent loop, or a seam many depend on).
  Record both in a one-line metadata block at the top of the doc and in the
  `TODO.md` index: `Type: … · Size: … · Blast: … · Suited: …`.
- **Blast radius gates who executes and how hard Review is** — this repo is
  driven by a MIX of models (a strong one and a local Qwen3 27B), and the
  dangerous combination is *high blast × weak model* (the silent-breakage zone:
  the `fs_edit`-corruption / session-poison class we have hit):
  - `contained`, S–M → a weaker model may execute; standard in-context Review.
  - `load-bearing` (any size) **or** `L` → a stronger model executes (or split
    first), and Review is **mandatory fresh-context** (a sub-agent or
    `/code-review`) that red-teams the §7 invariant the change touches.
- **Lifecycle (`feat`/`fix`):** Context → Implementation (approved) → Execution
  → Review → merge. An **`eval`** is just Context + a Review verdict, committed
  straight to `main` (no branch, no merge); its Implementation/Execution stay
  empty until it is promoted (which opens the code branch).
- **Live use before done.** A user-facing feature is not `done` until ONE real
  end-to-end use of its core journey on the real target (the owner's device / the
  deployed site) is recorded in Execution (date, what was done, result). Not
  reachable by the agent ⇒ say so; the task stays in `execution` and the
  orchestrator asks the owner. Rule files, docs and pure-internal code are exempt.
- **Merge step (the orchestrator's, every merge):** `git merge` the branch, then
  run **`bun run protocol:bump`** and a full `bun run check` on the result. That
  one command applies any `protocol.d/` notes (assigning `PROTOCOL_VERSION`
  numbers — never edit the number on a branch, see §7) and **regenerates
  `packages/protocol/schema/protocol.json`**, which is generated and must never
  be hand-merged (`.gitattributes` marks it `-merge`, so git reports a conflict
  instead of auto-merging a chimera; `protocol/test/json-schema.test.ts` proves
  no drift). With no notes it is still the schema refresh — run it either way.
- **Index & registries:** `TODO.md` is the backlog/index — each item links its
  task doc. `docs/library-bugs.md` is the cross-cutting upstream-bug registry (a
  reference, not a task). Docs under `docs/` predating this standard are legacy;
  new work uses this structure.
- **Changelog fragments, not `[Unreleased]`.** A task with user-visible impact
  adds `changelog.d/<slug>.<category>.md` on its own branch — one Keep a Changelog
  bullet (`- **<headline>.** …`), its name the task slug plus one of
  `added|changed|deprecated|removed|fixed|security` — and it **never edits
  `CHANGELOG.md`**, which `bun run release` assembles from the fragments (in
  Keep-a-Changelog order) and then deletes. `[Unreleased]` stays **empty** in the
  tree: a test in `bun run check` fails on an entry there, so there is no shared
  append point left to conflict in or to misfile into a released version. Two
  tasks collide only by reusing one slug+category (the same filename ⇒ a real
  conflict, never a silent overwrite). Internal/dev/test-only work adds no
  fragment — the changelog is curated, not a commit mirror
  (`docs/eval/changelog-discipline.md`). Rules and rationale:
  `docs/feat/changelog-fragments.md`.
- **Docs & index edits are not code tasks (carve-out).** A blast-nil Markdown
  file that carries no code — `TODO.md`, `docs/library-bugs.md`, a folder
  `README`, a standalone decision/notes doc, or **an `eval` doc
  (`docs/eval/<slug>.md`)** — is committed **directly to `main`**, no branch and
  (for loose notes) no four-section doc. This is the exception to §6's "if on
  `main`, branch first": a branch exists to protect *code* from parallel-edit /
  merge conflicts, and prose that touches no code, test, or build path has no
  such blast (Biome does not lint Markdown, §6). **NOT** carved out: (a) a
  **`feat`/`fix` task's own doc** (`docs/feat|fix/<slug>.md`) — it rides that
  code task's branch (an `eval` doc does **not**: it is a direct-to-`main`
  record); (b) a Markdown edit **bundled with a code change** — it rides that
  code's branch; (c) a **substantive change to this file's rules** — those shape
  how everyone works, so they stay a `feat` task with the reasoning trail and
  Review (a typo/link/formatting fix to any doc is fine direct). Unchanged: every
  direct commit still needs the user's explicit OK (§6) — the carve-out removes
  the branch, not the OK. When unsure "does this change code or a rule?", treat
  it as a code task.
- **Agent briefs:** a fresh agent spawned to execute or review a task is given
  `docs/EXECUTOR-BRIEF.md` / `docs/REVIEWER-BRIEF.md` — the spawn-time
  choreography (read AGENTS.md + the task doc, then do / adversarially attack).
  They operationalise this section; they do not restate its rules. A fresh agent
  starts with only its `PROMPT.md`, so the brief is the channel that primes it.
  An agent that draws an HTML mockup (iPhone or TUI) is given
  `docs/MOCKUP-BRIEF.md`: it composes `tools/mockup-kit/` (generated from source),
  marks anything new «nuovo», and hands over an inlined snapshot.
