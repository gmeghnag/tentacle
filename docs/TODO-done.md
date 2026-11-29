# TODO — done / superseded

Items moved out of [TODO.md](../TODO.md) (AGENTS.md §10 index). One line each; the narrative lives in the task doc and in git.

## 2026-11

- fix/mobile-lock-prompts-before-setting — done 2026-11-29 (0aa4d86e) · [doc](fix/mobile-lock-prompts-before-setting.md)
- fix/browser-install-linux — done 2026-11-29 (40ec569d) · [doc](fix/browser-install-linux.md)
- fix/mobile-push-tap-lands-on-computers — done 2026-11-29 (efe5e74e) · [doc](fix/mobile-push-tap-lands-on-computers.md)
- fix/mobile-push-permission-never-asked — done 2026-11-29 (0cbdf334) · [doc](fix/mobile-push-permission-never-asked.md)
- fix/mobile-probe-dead-project — done 2026-11-29 (3bb1589b) · [doc](fix/mobile-probe-dead-project.md)
- feat/job-rows-s1 — done 2026-11-29 (43185cf1) · [doc](feat/job-rows-s1.md)
- fix/mobile-e2e-push-permission-regression — done 2026-11-29 (07d6631a) · [doc](fix/mobile-e2e-push-permission-regression.md)
- feat/windows-wsl2 — done 2026-11-29 (e528f0a7) · [doc](feat/windows-wsl2.md)
- feat/windows-ci — done 2026-11-29 (d79f10cc) · [doc](feat/windows-ci.md)
- eval/windows-support — done 2026-11-29 (no merge: decision/ops record) · [doc](eval/windows-support.md)
- feat/shell-wait-and-usage — done 2026-11-29 (3bbc8b87) · [doc](feat/shell-wait-and-usage.md)
- feat/mobile-ui-fluidity-s0 — done 2026-11-28 (87e90a4f) · [doc](feat/mobile-ui-fluidity-s0.md)
- feat/mobile-ui-fluidity-s1 — done 2026-11-28 (caac0dff) · [doc](feat/mobile-ui-fluidity-s1.md)
- feat/mobile-ui-fluidity-s2 — done 2026-11-28 (ab3a158c) · [doc](feat/mobile-ui-fluidity-s2.md)
- feat/mobile-ui-fluidity-s3 — done 2026-11-28 (d3e98913) · [doc](feat/mobile-ui-fluidity-s3.md)
- feat/mobile-ui-fluidity-s4 — done 2026-11-28 (48316c61) · [doc](feat/mobile-ui-fluidity-s4.md)
- feat/mobile-ui-fluidity-s5 — done 2026-11-28 (0663297c) · [doc](feat/mobile-ui-fluidity-s5.md)
- feat/mobile-ui-fluidity-s6 — done 2026-11-28 (0510b3c3) · [doc](feat/mobile-ui-fluidity-s6.md)
- feat/mobile-ui-fluidity-s7 — done 2026-11-28 (a6da148d) · [doc](feat/mobile-ui-fluidity-s7.md)
- feat/context-exhaustion-s2 — done 2026-11-28 (030ad98d) · [doc](feat/context-exhaustion-s2.md)
- fix/context-window-engines — done 2026-11-28 (f9e0d2af) · [doc](fix/context-window-engines.md)
- feat/context-exhaustion-s1 — done 2026-11-28 (495ca26c) · [doc](feat/context-exhaustion-s1.md)
- ops/caddy-memory-cap — done 2026-11-28 (no merge: decision/ops record)
- feat/e2e-remote-host — done 2026-11-28 (22801567) · [doc](feat/e2e-remote-host.md)
- fix/mobile-fluidity-e2e — done 2026-11-28 (d91ba146) · [doc](fix/mobile-fluidity-e2e.md)
- feat/image-heic — done 2026-11-27 (6b420258) · [doc](feat/image-heic.md)
- feat/model-switch — done 2026-11-27 (5f95746b) · [doc](feat/model-switch.md)
- feat/session-apps-container-ports — done 2026-11-27 (4ecfe1fc) · [doc](feat/session-apps-container-ports.md)
- feat/builtin-skills — done 2026-11-27 (e90734f1) · [doc](feat/builtin-skills.md)
- feat/builtin-skills — done 2026-11-27 (e90734f1) · [doc](feat/builtin-skills.md) [earlier TODO entry of the same slug]
- feat/relay-status — done 2026-11-26 (071b78e3) · [doc](feat/relay-status.md)
- fix/mobile-session-open-empty — done 2026-11-26 (40de2153) · [doc](fix/mobile-session-open-empty.md)
- fix/mobile-workflow-run-jank — done 2026-11-26 (fce60a8e) · [doc](fix/mobile-workflow-run-jank.md)
- feat/mobile-composer-compact — done 2026-11-26 (83a459c3) · [doc](feat/mobile-composer-compact.md)
- feat/mobile-hub-center — done 2026-11-26 (a50b94b1) · [doc](feat/mobile-hub-center.md)
- fix/e2e-26-drawer-pro — done 2026-11-26 (d80656f4) · [doc](fix/e2e-26-drawer-pro.md)
- fix/reask-budget-and-compact-length — done 2026-11-13 (db718660) · [doc](fix/reask-budget-and-compact-length.md)

## v0.1.0 stabilization + roadmap — closed in the 29/11 audit

Points of the slug-less TODO.md sections (stabilization Blocks 1–11, Roadmap, tail) that the current code shows FIXED or OBSOLETE. Evidence is `file:line` or the merge commit.

- Block 2 — `explore` (read-only) sub-agent writes spill files into the project — FIXED: spills go to the daemon host's cache, never the project (`agent/src/agent.ts:3383-3387`, `subagent.ts:377` uses the parent's sink; `fix/tool-output-location` merged 39674758)
- Block 3 — a throw from the permission requester / `gate.authorize` escapes `runMessages` — FIXED: `repairHistory` / `answerOutstandingCalls` close dangling calls (`core/src/history-validity.ts:129,310`; `feat/history-validity-invariant` merged 118fb8f)
- Block 3 — `compactedHistory` can leave two consecutive `user` messages — OBSOLETE: decided to leave them alone, servers in use tolerate them (`core/src/history-validity.ts:13,126`)
- Block 6 — diff bars pad by character count, not display width — FIXED: `stringWidth` (`tui/src/render-lines.ts:334,337`)
- Block 6 — model knows how full its context is (`contextAwareness`) — FIXED: merged 867a4d0, `config/src/schema.ts:513-516`, `docs/feat/context-awareness.md` Status done
- Block 6 — model-initiated context reset (`context_reset`) — FIXED: slices merged e58d8bf, 031cb52, 5fe4d20; `agent/src/context-reset.ts`
- Block 6 — Parallel execution split into 7 tasks — FIXED: all merged (`feat/parallel-tools` a4271214, `feat/parallel-agents` 745cf132, `fix/parallel-agents-followups` 40d86c06)
- Block 6 — Parallel tool calls (eval `parallel-tools`) — FIXED: `feat/parallel-tools` merged a4271214
- Block 8 — `fix/detach-live` — FIXED: merged 0edf0be (the candidates it left live on in `fix/detach-open-items`)
- Block 8 — truncated tool-call persisted when the SSE stream ends before `finish_reason` — FIXED: stop reason `other` fails the turn, only the text is kept, the call is never persisted (`agent/src/agent.ts:1879-1888`; `fix/truncated-reply-silent` merged 6aaf85cb)
- Block 8 — Anthropic provider drops `thinking` blocks — FIXED: signed `thinking` / `redacted_thinking` echoed back (`providers/src/anthropic-provider.ts:34-35,115-119`; `fix/reasoning-echo` merged 262e8cf2)
- Block 8 — OpenAI provider treats an in-band SSE `{"error":…}` as an empty stream — FIXED: `inBandError` throws `ModelServerError` (`providers/src/openai-provider.ts:136-160,559`)
- Block 11 — Sessions die with their connection; no re-attach — FIXED: children 1–8b all merged (`daemon/src/session-host.ts`, `docs/feat/client-reattach.md`); the still-open children stay as a one-line pointer in TODO.md
- Block 11 — Skills support (Agent Skills, `SKILL.md`) parent — FIXED: sub-tasks core / compaction / slash done (`docs/eval/agent-skills.md` Status promoted; `feat/builtin-skills` e90734f1); only the `skills-subagent` child stays open in TODO.md
- Block 11 — No changelog discipline — FIXED: `CHANGELOG.md` + `changelog.d/` fragments, `docs/feat/changelog-fragments.md`, AGENTS.md §10
- Block 11 — Permission prompt "No, let's talk about it" — FIXED: merged 1ee6123 (`permission-reply`)
- Roadmap queue — 1 `connect-sessions` (6319beb), 2 `context-awareness` (867a4d0), 3b skills hot-reload (067cd49), 4c session log JSONL (`feat/session-log-laptop-store` 3031822f, `feat/session-log-serve-store` 79ccf1b3), 6 `permission-reply` (1ee6123), 7 parallel tools + sub-agents (a4271214, 745cf132) — FIXED
- Roadmap queue — DONE notes: `fix/musl-image-detect` cf66a70, `fix/agent-defs-warn`, `fix/tool-duration` 9511c0e, mobile `feat/e2e-channel` e9a1e30 (binary-frames debt lives in `eval/binary-frames`), `fix/detach-live` 0edf0be, `fix/detach-live-followups` 8570e25, eval `docker-runtime` open-note (`feat/engine-ps-rm` 8894e396 merged) — FIXED
- Roadmap — F4 Pod execution (`run --image`, F4.e.2 read-only-rootfs residual) — FIXED: the spill no longer writes to the pod's cwd (`agent/src/agent.ts:3383-3387`, merged 39674758); `--bin-dir` and `scaffold:false` shipped
- Earlier deferrals — Sub-agents: background / parallel execution (SA.d) — FIXED: `feat/parallel-agents` merged 745cf132
- Earlier deferrals — Parallel tool calls within a round — FIXED: `feat/parallel-tools` merged a4271214 (no longer strictly sequential)
- Earlier deferrals — F2 container execution environment — FIXED: Docker/Podman engines (`feat/engine-ps-rm` 8894e396)
- Earlier deferrals — Add `.tentacle/` to the workspace `.gitignore` guidance (spilled output) — OBSOLETE: spills go to the host cache, not the workspace (`agent/src/agent.ts:3383-3387`)
- Branding — Startup pixel mascot (`feat/tui-mascot`) — FIXED: merged 63dceb54 (shipped builds hide the sprite, `fix/tui-mascot-hidden` 3868666d)
