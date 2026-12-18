# Architecture

> Living design document. Every locked decision is recorded here as an ADR
> (Architecture Decision Record) with its rationale, so future changes are
> deliberate and traceable. Keep this file in sync with the code.

## 1. Goal & scope

A **SOTA agent harness**: the software layer that turns an LLM into an
autonomous/semi-autonomous agent. It is a *platform*, not a tool. Target
subsystems:

1. **Agent loop** — orchestration: prompt → model → parse tool-calls → execute → feedback → repeat.
2. **Model/provider layer** — provider-agnostic: a `ModelProvider` contract with two native wire formats (OpenAI-compatible `/v1/chat/completions`, Anthropic Messages `/v1/messages`).
3. **Tool system** — extensible registry with schemas, permissions; MCP for third-party tools.
4. **Context engineering** — token budget, compaction/summarization, caching, file-state tracking.
5. **Execution environment** — where tools run (the host, a container, a k8s pod), behind one interface.
6. **Permission & safety** — approval gates, allow/deny policy for destructive actions.
7. **Session/state** — persistence, resume, checkpoints, transcripts.
8. **Reasoning scaffolding** — plan mode, sub-agents, test-feedback loops.
9. **Remote control** — drive & observe a headless agent from a light client.
10. **Observability** — structured logs, traces, token/cost accounting.

Built in **vertical slices** (F0…F6); each slice is production-grade and fully
tested — never a demo.

## 2. Topology

```
Client (CLI/TUI · `attach` · iPhone app)
   │  JSON-RPC 2.0 (ACP-shaped vocabulary) over a DuplexChannel:
   │  in-process port · stdio/exec byte stream · WS · Noise E2E (direct or relay)
   ▼
Agent Daemon (headless): in-process worker · `tentacle daemon` · pod `serve --stdio`
   ├─ Model layer      → any OpenAI-compatible endpoint, or the Anthropic Messages API
   │                      (a pod reaches it back through the laptop: model/stream)
   ├─ Tool executor    → ExecutionEnvironment (host, container, pod) + MCP
   │                      + host-only groups (browser, read-only desktop)
   ├─ Context manager  → token budget, compaction, cache
   ├─ Permission engine → asks on the ONE laptop broker
   └─ Session store    → typed event log `<uid>.jsonl` (+ `<uid>.state.json` on
                          `tentacle daemon`) in `<configDir>/sessions/<projectKey>/`
```

The host daemon is the command `tentacle daemon` (it was `tentacle serve`);
a pod's daemon keeps the internal `serve --stdio` argv. Every byte stream is cut
into lines by ONE framer with a per-line cap (`transport/src/byte-framer.ts`):
a pod cannot grow our memory by never sending a newline. Over the network the
E2E channel (`Noise_IKhfs`, `transport/src/noise-channel.ts`) sends one Noise message
per **binary** WebSocket frame (`E2E_CHANNEL_VERSION` 4, `transport/src/noise-frame.ts`);
an older peer is refused at the handshake, never half-spoken to
(`docs/feat/noise-binary-carrier.md`, `docs/eval/binary-frames.md`). The channel's
key exchange is hybrid — X25519 with ML-KEM-768, so a recording stays private if
either one falls (`docs/feat/e2e-pq-kex.md`). Its authentication is hybrid too:
each end also signs the handshake transcript with ML-DSA-65, and the other end
checks that key against the fingerprint it pinned at pairing (the QR's `q=`, the
registry's `pqId`) before it verifies the signature
(`transport/src/pq-identity.ts`, `docs/feat/pq-identity.md`). Devices paired
before v4 must pair again.

## 3. Decision records (ADRs)

### ADR-001 — Runtime: **Bun**
Native TypeScript execution (no build step in dev), built-in test runner, bundler,
and `bun:sqlite`/native WebSocket reduce the dependency surface. Trade-off: Node
compatibility is strong but not 100% — any native-addon or socket-path integration
is smoke-tested before adoption.

### ADR-002 — Language & repo: **TypeScript (strict) monorepo, Bun workspaces**
One language across core, daemon and clients. Monorepo with `packages/*` keeps the
protocol as a single shared source of truth. `tsc --noEmit` type-checks the whole
tree; Bun runs the sources directly. Lint+format via **Biome** (single fast tool).

### ADR-003 — Model interface: **`ModelProvider` contract, multiple native wire formats**
`/v1/chat/completions` is the de-facto universal format (local and cloud), so the
first and default provider targets it with a configurable `baseURL`. The contract,
however, is wire-format-agnostic: `providers/` ships a **second, native Anthropic
Messages API** provider (`/v1/messages` — top-level `system`, `tool_use`/`tool_result`
content blocks, `content_block_delta` streaming) selected by `model.provider`.
Each provider **normalizes tool-calling differences and capability-detects** per
endpoint (e.g. llama.cpp `reasoning_content`, partial tool-call streaming) — fidelity
is NOT uniform across servers. A new wire format adds a provider + decoder; the agent
loop, protocol, and session path never change.

### ADR-004 — Remote control: **WS + JSON-RPC 2.0, ACP-shaped vocabulary**
Transport/framing is ours (WebSocket, remote-native, multi-client, mid-run inject) —
ACP's stdio/local, single-client assumptions do not fit a networked daemon. But the
*semantics* (session lifecycle, turn, `session/update` streaming, permission
options/outcomes) are modelled on ACP, so an ACP adapter (editors) and an AG-UI
adapter (web UI) are cheap to add later. One deliberate departure: a permission is
session state — a `permission_request` event any attached client answers with
`session/resolve_permission` (first answer wins, no timeout; on `daemon` it
survives a daemon restart and is asked again, `docs/feat/suspended-turn-resume.md`)
— not ACP's agent→client request bound to one connection (`docs/feat/permission-events.md`). A session's
title is daemon state too: generated by the model after the first exchange,
renamable by any client (`session/rename`, which always wins), streamed as
`session_title` and carried by the snapshot and `session/list` — a client never
derives one (`docs/feat/session-titles.md`). One internal event/command model; interop protocols are
optional projections.

**Exported wire schema.** The zod schemas in `@tentacle/protocol` are exported as
one JSON Schema (2020-12) document, `packages/protocol/schema/protocol.json`:
`methods`/`notifications` keyed by wire method, the shared `$defs`, `errorCodes`
and `x-protocol-version`. It is generated, never hand-edited — `bun run
schema:export` regenerates it, and a drift test (`protocol/test/json-schema.test.ts`)
fails the gate when it is stale, so every wire change shows up as a diff in its PR.
Shapes are the *input* shape a receiver accepts; discriminated unions are `oneOf` +
OpenAPI `discriminator`. For Swift, wrap `$defs` as OpenAPI 3.1
`components.schemas` (rewrite `#/$defs/` → `#/components/schemas/`) and run
`swift-openapi-generator` (`generate: [types]`): each discriminated union becomes a
tagged enum (the JSON-RPC envelopes are untagged by design — decode them by key presence).

**`session/update` frames: event classes and the unknown-event catch-all.** Every
frame carries a required `seq` and, iff its update's class is `mandatory`,
`mandatory: true` (omitted for `display`, never `false`). `UPDATE_CLASS` in
`protocol/src/updates.ts` is the source of truth; the export annotates each
`SessionUpdate` member with `x-event-class`. `update` is
`SessionUpdateOrUnknown = anyOf[SessionUpdate, UnknownSessionUpdate]`, so a newer
daemon's event type never fails the frame (and its `seq` still counts). Every
client applies the same rule (TS: `classifyUpdate`, `client/src/mapping.ts`):
- a known valid update → handle it;
- a known `type` that fails its member → error (malformed);
- an unknown `type` with `mandatory` → error ("the daemon is newer, update
  the client");
- otherwise → skip silently.

In Swift the wrapper decodes to `value1` (the tagged enum) or `value2` (the
catch-all, `type` preserved). Why `anyOf` and not an exclusive `oneOf`: making the
catch-all exclusive needs `not`, which `swift-openapi-generator` drops
(`docs/feat/session-wire-classes.md`). Optional fields are omitted, never `null`.
The only `null`s are `BackgroundExit.exitCode` and the JSON-RPC error `id`
(pinned by a test). The tolerance covers the **top-level** update `type` only:
a new nested variant inside a known event (e.g. a new `ContentBlock` type in an
`agent_message_chunk`) makes that event "malformed" for an older client, which
fails the turn, so extending a nested enum is a breaking change (bump the
version). A malformed known frame fails the in-flight turn even when it is not
turn-scoped (e.g. `background_exit`): loud by design.

### ADR-005 — Execution environment: **one interface; compute moves next to the code**
`ExecutionEnvironment` abstracts where tools run; `HostExecution`
(`exec/src/host-execution.ts`) is the host implementation. A container
(docker/podman) or k8s pod is not a second executor: `run`/`attach` start the
daemon itself INSIDE the workload, so its tools run there on the same code path,
while the model, the permissions and the history stay on the laptop.
A model-written shell command runs in bash when the host has one (a fixed probe
list, never a `PATH` search) and in `/bin/sh` otherwise (`exec/src/shell.ts`);
each process probes its own filesystem, so a pod's daemon answers for the pod.

### ADR-006 — Token accounting: **pluggable counter + heuristic fallback**
Local models do not share OpenAI's tokenizer. A `TokenCounter` interface allows
per-model strategies, with a heuristic fallback and optional delegation to a server
`/tokenize` endpoint when available.

### ADR-007 — A live session can change place: **one session path, a second runtime**
`/move` (docs/feat/session-hop.md) builds the next runtime with the SAME
`createLocalRuntime`, the SAME broker and the SAME saver, seeded from the laptop's
own record of the SAME uid — it is the `--resume` path, not a second session loop.
The ordered sequence (read the record, build the target, freeze, close our own
stale copy on the target, open, then commit and only then dispose the old one)
lives in a pure orchestrator (`cli/src/session-hop.ts`) with every effect injected,
so "the session is never lost" is testable without an engine. Joining an EXISTING
workload is a separate, stricter decision: a resident pod daemon is ONE per
workload, so a workload with another live client, or one a detached run owns, is
never joined (`cli/src/hop-plan.ts`), and that check runs before any open.

A session can also change **writer** between the laptop and the project's
`tentacle daemon` without a copy: `session/open{adopt}` makes the daemon claim a
session the laptop handed it (a `host: "daemon"` marker whose log head is the
file's tip, no open turn), and `session/release` hands one back (refused, with
one reason, while a turn, a queue, another client or background work would be
lost: `daemon/src/session-release.ts`). Both arrived with protocol 31
(`docs/feat/remote-access-u0c.md`). The `/remote-control` hop that will drive
them has only its pure decisions on main so far — parser, daemon place, plan
refusals, daemon pick (`cli/src/serve-pick.ts`, `docs/feat/remote-access-ra1.md`);
the dial and the command itself are later slices (`docs/feat/remote-access.md`).

### ADR-008 — Session store: **one directory per project, one writer class per session**
The laptop and the `tentacle daemon` write the SAME store,
`<configDir>/sessions/<projectKey(cwd)>/`, in the same log format. Who may write a
session is named by its sidecar `<uid>.state.json`, through ONE pure classifier
(`daemon/src/session-owner.ts`): no sidecar or a `host: "laptop"` marker → the
laptop's (the daemon never loads it); a daemon state file or a `host: "daemon"`
marker → the daemon's (the laptop refuses to write or list it); unreadable or
unknown → nobody writes it. Both predicates read the one classification, so for
no file may both sides write (`docs/feat/remote-access-u0a.md`,
`docs/feat/remote-access-u0b.md`). The rules this rests on are AGENTS.md §7
"Persistence".

### ADR-009 — Desktop control: **observe through a helper, ask for every call**
The model may see the person's own desktop through the read-only `desktop`
group (`desktop_windows`, `desktop_shot`, `desktop_tree`, `tools/src/desktop.ts`).
Each call is a `desktop_action` ask on the single broker (once-only, owner-only;
observation is disclosure, so it is never auto-approved), a `neverCapture`
window is refused before any helper call, and a helper reply is re-checked
against what was listed before a byte is kept. A native helper
(`tentacle-desktop`) speaks a framed, schema-checked wire
(`tools/src/desktop-wire.ts`, link in `cli/src/desktop-link.ts`): it reports
facts and decides nothing. The group is offered only by the in-process worker
and the host daemon when the helper probes `ok` — never by a pod, which is not
the person's machine. The lease (one window, ≤10 min, inside the turn) is a pure
module (`core/src/desktop-lease.ts`) that no slice grants yet; acting on the
desktop is a later slice (`docs/feat/desktop-control.md`, D0/D1 docs).
Both halves of that group and the browser tools also refuse a page that is a
password-manager site — the hub re-checks the tab's real URL before *and* after
the bytes, the helper reports which page a browser window shows (a window that
gives no address is not looked at: provisional), and no such
refusal ever reaches the broker as an ask
(`core/src/never-capture-origins.ts`, `docs/feat/never-capture-origins.md`).

### ADR-010 — Platforms: **POSIX first, Windows through pure seams**
macOS, Linux and WSL2 are the baseline. Native Windows is added slice by slice
(`docs/eval/windows-support.md`) through pure, platform-as-parameter modules, so
every row is testable on any host and POSIX behaviour is byte-for-byte
unchanged: path comparison, `~` shortening and the case-insensitive store key
(`core/src/platform/paths.ts`); the TUI's non-ASCII markers fall back to ASCII on
`win32` outside Windows Terminal (`tui/src/glyphs.ts`, the only place they are
written). A Windows shell for the shell tool is not on main yet: `exec/src/shell.ts`
names the seam it would extend.

## 4. Testing philosophy (anti-regression)

- **Schemas first, validated both ways**: every protocol/tool schema has tests for
  accepted *and* rejected payloads.
- **Contracts before implementations**: core interfaces are defined and exercised via
  fakes before concrete impls exist.
- **No slice merges red**: `bun run check` (typecheck + lint + test) must pass.
- Pure logic is unit-tested; I/O boundaries are isolated behind interfaces so they can
  be faked deterministically.

## 5. Build phases

- **F0** — monorepo skeleton, `protocol/` (ACP-shaped schemas), `core/` contracts, tests, ADRs.
- **F1** — model layer (streaming + tool-calls) + agent loop + host tools (fs, shell) + in-process CLI → end-to-end agent.
- **F2** — container execution environment.
- **F3** — daemon + remote control (WS) + remote client. Design: `docs/architecture/F3-remote-control.md`.
- **F4** — pod execution (`run`/`attach` over the k8s exec channel, model reverse-tunnel). Design: `docs/architecture/F4-pod-execution.md`. (The original F4 scope — compaction, session persistence/resume, permission engine — shipped outside this numbering.)
- **F5** — MCP client + sub-agents + TUI (Ink).
- **F6** — observability, cost routing, hardening.

Feature references (how a shipped feature behaves, with its limits): Agent Skills — `docs/architecture/skills.md`.
