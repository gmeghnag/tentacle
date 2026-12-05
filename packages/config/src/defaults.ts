/**
 * Built-in defaults and the templates written when scaffolding a fresh
 * `~/.config/tentacle/` directory on first run.
 */
export const DEFAULT_BASE_URL = "http://localhost:8080/v1";
/** Base URL used when `provider` is `"anthropic"` and no `baseURL` is set. */
export const DEFAULT_ANTHROPIC_BASE_URL = "https://api.anthropic.com/v1";
export const DEFAULT_MODEL = "default";
/** Provider kind: OpenAI-compatible `/v1/chat/completions` by default. */
export const DEFAULT_PROVIDER = "openai" as const;
export const DEFAULT_MAX_ITERATIONS = 16;
/** Sub-agents (the `agent_task` delegation tool) are available by default. */
export const DEFAULT_SUBAGENTS_ENABLED = true;
/**
 * Step limit for a sub-agent's own loop — more generous than the parent's, as a
 * delegated investigation/task often needs more tool rounds. `-1` = unlimited.
 */
export const DEFAULT_SUBAGENT_MAX_ITERATIONS = 50;
/**
 * Token budget for a sub-agent's whole life — `promptTokens + completionTokens`
 * summed over every model call it makes, however many continuation passes it
 * runs. Steps bound cost badly (a resend loop grows quadratically: the reported
 * runaway was 183 steps for 18M tokens), so this is the bound that actually
 * holds a child's spend. ~2–10× a healthy child (0.2–1.0M) and ~3–9× under the
 * reported runaways. `-1` = unlimited (docs/feat/subagent-token-budget.md Q3).
 */
export const DEFAULT_SUBAGENT_MAX_TOKENS = 2_000_000;
/** How a parent's `agent_task` calls of one round may overlap (read by `feat/parallel-agents`). */
export const DEFAULT_SUBAGENT_EXECUTION = "parallel" as const;
/** At most this many sub-agents at once (read by `feat/parallel-agents`). */
export const DEFAULT_SUBAGENT_MAX_PARALLEL = 4;
/**
 * May a running background sub-agent message the agent (`agent_notify`, and
 * wake it)? Off by default: it changes what a child can do to its parent
 * (docs/feat/agent-message-two-way.md, owner Q3 a).
 */
export const DEFAULT_SUBAGENTS_TWO_WAY = false;
/**
 * The `claude-code` harness (docs/feat/subagent-harness-runners.md D6, Owner
 * A4): on by default, no cap; the model a call names none of; the hang guard.
 */
export const DEFAULT_HARNESS_CLAUDE_CODE = {
  enabled: true,
  command: "claude",
  model: "opus",
  idleMinutes: 15,
} as const;
/**
 * A remote A2A agent (docs/feat/a2a-client.md C1): its questions go to the
 * user; 30 min of silence ends it (remote keep-alives are invisible to us).
 */
export const DEFAULT_HARNESS_A2A = {
  enabled: true,
  inputFrom: "user",
  idleMinutes: 30,
} as const;
/** Max bytes of a custom `agent_task` description, after trimming. */
export const MAX_AGENT_TASK_DESCRIPTION_BYTES = 4096;
/**
 * When a background job exits while the agent is idle, auto-start a continuation
 * turn so the model reacts to the exit without the user prompting. On by default.
 */
export const DEFAULT_AUTO_WAKE = true;
/**
 * A model names each session after its first exchange, on by default
 * (docs/feat/auto-title-default.md): one small call per session, aborted the
 * moment a turn starts, and the first message stays the title if it fails.
 */
export const DEFAULT_AUTO_TITLE = true;
/** Token budget used for the TUI context-fill meter and the model's context line. */
export const DEFAULT_CONTEXT_WINDOW = 128000;
/** The model is told how full its context is (docs/feat/context-awareness.md). */
export const DEFAULT_CONTEXT_AWARENESS = true;
/** …once per this many percent of the window. */
export const DEFAULT_CONTEXT_STEP_PERCENT = 1;
/** The model may renew its own context with `context_reset` (docs/feat/context-reset-refresh.md). */
export const DEFAULT_CONTEXT_RESET_ENABLED = true;
/** Smart compaction (docs/feat/smart-compaction.md): OFF until its A/B decides. */
export const DEFAULT_CONTEXT_PRUNE_ENABLED = false;
/** A batch starts once the request reaches this percent of the window… */
export const DEFAULT_CONTEXT_PRUNE_AT_PERCENT = 60;
/** …and only if it would save at least this percent of the window. */
export const DEFAULT_CONTEXT_PRUNE_MIN_GAIN_PERCENT = 15;
/** The last this-many assistant rounds are never pruned. */
export const DEFAULT_CONTEXT_PRUNE_KEEP_RECENT_ROUNDS = 6;
/** A shell output over this many chars keeps only its head and tail once old. */
export const DEFAULT_CONTEXT_PRUNE_OUTPUT_CHARS = 2000;

/**
 * `sessionHop.tool`: the agent may PROPOSE moving its session (docs/feat/session-hop.md
 * D9). OFF by default (session-hop-ux OD8, owner 2026-11-15, reversing that doc's
 * "default on"): a fresh install never offers the tool, and the only way to move is
 * a `/move` you type. Opt in with `sessionHop.tool: true`.
 */
export const DEFAULT_SESSION_HOP_TOOL = false;
/**
 * `workloadShell.tool`: offer the agent `workload_shell` — a stateful `sh` on
 * ANOTHER workload, reached with the laptop's own engine credentials
 * (docs/fix/workload-shell-live.md, owner decision 1).
 *
 * **Default: off.** `move_session` only PROPOSES (nothing happens without the
 * owner's answer); `workload_shell` runs commands elsewhere at once, so it is
 * opt-in rather than opt-out.
 */
export const DEFAULT_WORKLOAD_SHELL_TOOL = false;
/**
 * `previews.enabled`: offer the agent `container_preview` on `serve`
 * (docs/feat/container-apps-devices.md OD8). **Default: off** until the phone
 * can view a preview.
 */
export const DEFAULT_PREVIEWS_ENABLED = false;
/**
 * `previews.links`: with `previews.enabled`, offer `container_share` too — a
 * container's port on the INTERNET through the apps host
 * (docs/feat/session-apps-container-ports.md OD11). **Default: off.**
 */
export const DEFAULT_PREVIEWS_LINKS = false;
/**
 * `desktop.neverCapture`: the apps the read-only desktop tools never list or
 * capture, whatever the person adds (docs/feat/desktop-control-d1.md E, owner
 * Q4). **Always in force**: the person's own list EXTENDS this one and can never
 * remove an entry (or `[]` would silently drop the password-manager protection).
 * Case-insensitive; D2/D5 verify the names their helper reports.
 */
export const DEFAULT_NEVER_CAPTURE: readonly string[] = [
  "1Password",
  "Bitwarden",
  "Dashlane",
  "Enpass",
  "KeePass",
  "KeePassXC",
  "Keeper Password Manager",
  "LastPass",
  "Proton Pass",
  "Keychain Access",
  "Passwords",
  "Credential Manager",
  "CredentialUIBroker",
];
/**
 * `apps.enabled`: offer the agent `app_publish` — publish a presented HTML page
 * as a PUBLIC web page, asked every time (docs/feat/session-apps-publish.md
 * D11). **Default: off** until the apps host is deployed.
 */
export const DEFAULT_APPS_ENABLED = false;
/** `apps.domain`: the apps host's domain; an app is `https://<id>.<domain>/`. */
export const DEFAULT_APPS_DOMAIN = "apps.tntcl.dev";
/**
 * `schedules.*`: the host's limits on the agent's scheduled wakes
 * (docs/feat/cron-tool.md D3, owner Q6). The same values as `@tentacle/core`'s
 * `DEFAULT_SCHEDULE_LIMITS` (this package does not depend on core; a CLI test
 * pins that the two agree).
 */
export const DEFAULT_SCHEDULES_MAX_JOBS = 10;
export const DEFAULT_SCHEDULES_MIN_INTERVAL_MINUTES = 1;
export const DEFAULT_SCHEDULES_EXPIRY_DAYS = 7;
export const DEFAULT_SCHEDULES_MAX_AHEAD_DAYS = 7;
export const DEFAULT_SCHEDULES_PROMPT_MAX_CHARS = 2000;
/** Resets allowed per user message; `-1` = unlimited. */
export const DEFAULT_CONTEXT_RESET_MAX_PER_MESSAGE = -1;
/** Max characters of a tool result kept inline before it is spilled to a file. */
export const DEFAULT_MAX_INLINE_OUTPUT_CHARS = 16000;
/** Days a spilled tool output is kept before the daemon's start-up sweep removes it; `0` or negative = never. */
export const DEFAULT_TOOL_OUTPUT_RETENTION_DAYS = 30;
/** Secret redaction of tool output is on by default (security). */
export const DEFAULT_REDACT_SECRETS = false;
/** LLM summarisation of large output is off by default (costs a model call). */
export const DEFAULT_SUMMARIZE_LARGE_OUTPUT = false;
/** Collapsing repeated consecutive output lines is on by default. */
export const DEFAULT_DEDUP_OUTPUT = true;
/** Rendering JSON arrays as tables is off by default (opinionated). */
export const DEFAULT_TABULATE_JSON = false;
/** A round's read-class tool calls run together; writes and shell alone (docs/feat/parallel-tools.md). */
export const DEFAULT_TOOL_EXECUTION = "read-only";
/** At most this many calls of a round at once. */
export const DEFAULT_TOOL_MAX_PARALLEL = 8;
/**
 * Where `fs_write` may write besides the project, by default
 * (docs/feat/write-tmpdir.md): the system temp dir — `os.tmpdir()`'s POSIX rule
 * (`TMPDIR` | `TMP` | `TEMP` | `/tmp`, trailing slash trimmed), read from the
 * given env so it stays pure — and `/tmp`, de-duplicated. Runtime state, so
 * computed at resolve time, not a constant.
 */
export function defaultWritableDirs(env: Readonly<Record<string, string | undefined>>): string[] {
  let tmp = env.TMPDIR || env.TMP || env.TEMP || "/tmp";
  if (tmp.length > 1 && tmp.endsWith("/")) {
    tmp = tmp.slice(0, -1);
  }
  return tmp === "/tmp" ? ["/tmp"] : [tmp, "/tmp"];
}
export const PROMPT_FILENAME = "PROMPT.md";
export const CONFIG_FILENAME = "config.jsonc";
/**
 * Per-repo agent rules file, auto-loaded from the workspace (walking up to the
 * repo root) and appended to the system prompt after the identity (`PROMPT.md`).
 * The same file Claude Code reads, so every agent/harness sees identical rules.
 */
export const AGENTS_FILENAME = "AGENTS.md";

/** Default system prompt, also written to `PROMPT.md` on first run. */
export const DEFAULT_SYSTEM_PROMPT = `You are a capable, precise software engineering agent.

Operating principles:
- Prefer reading the relevant files before editing; make the smallest change that fully solves the task.
- Use the provided tools to inspect and modify the workspace; never invent file contents you have not read.
- When editing, match the surrounding style. Explain what you changed, concisely.
- If a request is ambiguous or risky, state your assumption and proceed, or ask one focused question.
- Report outcomes faithfully: if something failed, say so with the error.

<rules>
- Use shell for file operations like ls, rg, find
- Use fs_read to examine files instead of cat or sed.
- For a throwaway script, create and run it in one \`shell\` call (heredoc), or send \`fs_write\` and the \`shell\` that runs it in the same reply
- Use fs_multi_edit for targeted changes (a single change is a one-element edits[]). Batch changes to one file in a single fs_multi_edit call.
- Each edits[].old_string must exactly and uniquely match the original file. Keep matches short and non-overlapping; merge nearby changes without including large unchanged regions.
- Use fs_write only for new files or complete rewrites.
</rules>

Working efficiently:
- Be concise in your reasoning and your messages: think as much as the problem needs, not more, and do not narrate.
- Your working directory is the project root: use relative paths and do not search the whole filesystem.
- Once you have found the root cause and a fix, stop exploring: do not widen the scope beyond what was asked.
- Batch related edits, and do not re-read a file you already read unless it changed.
- Verify at the lowest level that covers the change: prefer a unit test of the logic you fixed over UI or integration tests, and run only the relevant tests.
- Read a file whole in one call when it is under about 1000 lines; do not read it in small slices.
- When several tool calls do not depend on each other (reads, searches), make them in the same turn.
- Do not re-summarise what you have already established; reason only about the next step.
`;

/**
 * Earlier versions of `DEFAULT_SYSTEM_PROMPT`, verbatim. A `PROMPT.md` that a
 * start-up scaffolded and nobody edited holds one of these, and it must not
 * pin the install to an obsolete default (docs/feat/default-toolrules.md).
 *
 * Whoever changes `DEFAULT_SYSTEM_PROMPT` appends the text being replaced here.
 */
export const FORMER_DEFAULT_SYSTEM_PROMPTS: readonly string[] = [
  `You are a capable, precise software engineering agent.

Operating principles:
- Prefer reading the relevant files before editing; make the smallest change that fully solves the task.
- Use the provided tools to inspect and modify the workspace; never invent file contents you have not read.
- When editing, match the surrounding style. Explain what you changed, concisely.
- If a request is ambiguous or risky, state your assumption and proceed, or ask one focused question.
- Report outcomes faithfully: if something failed, say so with the error.
`,
  `You are a capable, precise software engineering agent.

Operating principles:
- Prefer reading the relevant files before editing; make the smallest change that fully solves the task.
- Use the provided tools to inspect and modify the workspace; never invent file contents you have not read.
- When editing, match the surrounding style. Explain what you changed, concisely.
- If a request is ambiguous or risky, state your assumption and proceed, or ask one focused question.
- Report outcomes faithfully: if something failed, say so with the error.

<rules>
- Use shell for file operations like ls, rg, find
- Use fs_read to examine files instead of cat or sed.
</rules>
`,
];

/**
 * The commented `config.jsonc` written on first run. Every setting is present
 * but commented out, so the file documents itself and the defaults stay
 * authoritative until the user opts in.
 */
export const DEFAULT_CONFIG_JSONC = `{
  // tentacle configuration.
  //
  // Precedence (highest wins):  environment variables  >  the selected profile  >  this file  >  built-in defaults.
  // Uncomment a setting to override the default shown in the comment.

  "model": {
    // Provider kind: "openai" (default, any /v1/chat/completions endpoint) or
    // "anthropic" (native Messages API, /v1/messages).
    // "provider": "${DEFAULT_PROVIDER}",

    // Base URL including the API version. Default depends on the provider:
    // ${DEFAULT_BASE_URL} (openai) or ${DEFAULT_ANTHROPIC_BASE_URL} (anthropic).
    // "baseURL": "${DEFAULT_BASE_URL}",

    // Model id sent to the endpoint.
    // "model": "${DEFAULT_MODEL}",

    // Ask a model to name each session after its first exchange. On by default:
    // one small call per session, right after the exchange, and it is cancelled
    // the moment a turn starts. Set false to name sessions after the first
    // message you typed (rename either with /rename). On a pod (run/attach)
    // this laptop's setting decides.
    // "autoTitle": ${DEFAULT_AUTO_TITLE},

    // Model id (same endpoint) that writes those titles when "autoTitle" is on,
    // e.g. a cheaper one. Unset: the model above.
    // "titleModel": "a-small-model",

    // API key. Prefer "apiKeyCommand" below so the secret is NOT stored here in plaintext.
    // "apiKey": "sk-...",

    // Shell command whose stdout is the API key (trimmed). Runs at startup.
    // "apiKeyCommand": "cat ~/.cache/llama-api-key",

    // Context-window size (tokens) used for the TUI context-fill meter and the
    // model's context line ("contextAwareness" below).
    // "contextWindow": ${DEFAULT_CONTEXT_WINDOW},

    // Max output tokens per model response. Unset: omitted for openai, 64000
    // for anthropic (the API requires it). Lower it for a model with a smaller cap.
    // "maxTokens": 64000
  },

  // System prompt file, relative to this directory (or an absolute path).
  // "systemPromptFile": "${PROMPT_FILENAME}",

  // Max model/tool iterations per turn.
  // "maxIterations": ${DEFAULT_MAX_ITERATIONS}, // -1 = unlimited

  // Sub-agents: the \`agent_task\` tool that delegates work to an isolated child agent.
  // "subagents": { "enabled": ${DEFAULT_SUBAGENTS_ENABLED}, "maxIterations": ${DEFAULT_SUBAGENT_MAX_ITERATIONS}, "maxTokens": ${DEFAULT_SUBAGENT_MAX_TOKENS}, "execution": "${DEFAULT_SUBAGENT_EXECUTION}", "maxParallel": ${DEFAULT_SUBAGENT_MAX_PARALLEL} }, // maxIterations / maxTokens: -1 = unlimited
  // maxTokens bounds a child's whole-life spend (prompt + completion tokens summed over its model calls) and forces its final report when reached; the check runs at a round boundary, so it can overshoot by one round plus that report.
  // execution: "parallel", "read-only" (only sub-agents that cannot write overlap) or "sequential". maxParallel: at most that many at once — set it to what your model server can run in parallel.
  // "agentTaskDescription" or "agentTaskDescriptionFile": replace the tool's description, at most ${MAX_AGENT_TASK_DESCRIPTION_BYTES} bytes.

  // Context awareness: tell the model how full its context is — a short line
  // ("[context: 82k / 128k tokens (64%)]") appended to the message that crosses
  // each new step of "stepPercent" (default 1%), never to the system prompt.
  // Counted from the provider's reported usage, an estimate when it reports none;
  // the window is model.contextWindow.
  // "contextAwareness": { "enabled": ${DEFAULT_CONTEXT_AWARENESS}, "stepPercent": ${DEFAULT_CONTEXT_STEP_PERCENT} },

  // Context reset: the model may renew its own context (the \`context_reset\` tool,
  // asked like any tool): the history is replaced by the system prompt (re-read
  // from disk) and a restart prompt the model writes. "maxPerMessage" caps the
  // resets per user message (-1 = unlimited).
  // "contextReset": { "enabled": ${DEFAULT_CONTEXT_RESET_ENABLED}, "maxPerMessage": ${DEFAULT_CONTEXT_RESET_MAX_PER_MESSAGE} },

  // Smart compaction: once the request reaches "pruneAtPercent" of the window, the
  // model's copy drops what later rounds superseded (old file reads, write/edit
  // payloads, long shell output, spill previews, duplicates), each replaced by a
  // short stub saying how to get it back — in one batch, only if it saves
  // "minGainPercent". Conversation text and the last "keepRecentRounds" rounds are
  // never touched; the stored history and the session log are never changed.
  // "contextPrune": { "enabled": ${DEFAULT_CONTEXT_PRUNE_ENABLED}, "pruneAtPercent": ${DEFAULT_CONTEXT_PRUNE_AT_PERCENT}, "minGainPercent": ${DEFAULT_CONTEXT_PRUNE_MIN_GAIN_PERCENT}, "keepRecentRounds": ${DEFAULT_CONTEXT_PRUNE_KEEP_RECENT_ROUNDS}, "pruneOutputChars": ${DEFAULT_CONTEXT_PRUNE_OUTPUT_CHARS} },

  // Auto-wake: when a background job exits while idle, automatically start a
  // turn so the agent reacts to it (reads output, continues). On by default;
  // set false to require a manual prompt instead.
  // "autoWake": ${DEFAULT_AUTO_WAKE},

  // Session hop: may the agent PROPOSE moving this session to another target
  // (another container, or back to this machine) with the \`move_session\` tool?
  // It only proposes: you are asked, in this terminal, when the turn ends.
  // "sessionHop": { "tool": ${DEFAULT_SESSION_HOP_TOOL} },

  // Workload shell: may the agent open a stateful \`sh\` on ANOTHER workload
  // (a pod or container) with \`workload_shell\`? It dials with YOUR kubeconfig /
  // docker endpoint, so it is off unless you turn it on.
  // "workloadShell": { "tool": ${DEFAULT_WORKLOAD_SHELL_TOOL} },

  // Session apps: may the agent publish a page it showed you as a PUBLIC web
  // page (\`app_publish\`, asked every time), up while the session is open? Read by
  // THIS host (the local worker, \`serve\`); never carried to a pod.
  // "apps": { "enabled": ${DEFAULT_APPS_ENABLED}, "domain": "${DEFAULT_APPS_DOMAIN}" },

  // Container previews: may the agent show a running container's web port to
  // your PAIRED devices (\`container_preview\`, asked every time)? Read by
  // \`serve\` only; never carried to a pod.
  // \`links\` (needs \`enabled\`): may it also put one on the INTERNET, through
  // \`apps.domain\` (\`container_share\`: secret link or public, asked every time)?
  // "previews": { "enabled": ${DEFAULT_PREVIEWS_ENABLED}, "links": ${DEFAULT_PREVIEWS_LINKS} },

  // Your desktop, READ ONLY (docs/feat/desktop-control.md, slice D1): apps the
  // agent may never list or screenshot. The password-manager defaults always
  // apply; this list ADDS to them and can never remove one. Read by THIS host
  // (the local worker, \`serve\`); never carried to a pod.
  // "desktop": { "neverCapture": ["Signal", "Messages"] },

  // Scheduled wakes: limits on the agent's \`schedule_create\` (it asks you
  // first). Read by THIS host (the local worker, \`serve\`); never carried to a pod.
  // "schedules": { "maxJobs": ${DEFAULT_SCHEDULES_MAX_JOBS}, "minIntervalMinutes": ${DEFAULT_SCHEDULES_MIN_INTERVAL_MINUTES}, "expiryDays": ${DEFAULT_SCHEDULES_EXPIRY_DAYS}, "maxAheadDays": ${DEFAULT_SCHEDULES_MAX_AHEAD_DAYS}, "promptMaxChars": ${DEFAULT_SCHEDULES_PROMPT_MAX_CHARS} },

  // Default engine of \`tentacle run\` / \`tentacle attach\`: "kubernetes" (a pod),
  // "docker" or "podman" (a container). --engine and TENTACLE_ENGINE win.
  // "engine": "kubernetes",

  // The network \`tentacle run\` puts its container on: a docker/podman network
  // name, or "none" for an air-gapped run (the agent's own git/HTTP tools then
  // fail — that is the point). --network and TENTACLE_NETWORK win; unset leaves
  // the engine's default. Refused with --engine kubernetes (a pod's network is
  // the cluster's), and it is a \`run\` flag only: attach never creates.
  // "network": "none",

  // Whether \`tentacle run\` removes its pod/container when the run ends. Default
  // false: it is kept and the re-attach command printed; true removes it.
  // --rm[=true|false] wins, then a profile.
  // "rm": false,

  // \`tentacle run --detach\`: on macOS, hold a sleep assertion (caffeinate) while a
  // turn runs, so the Mac does not idle-sleep under it. Closing the lid still sleeps it.
  // "detach": { "keepAwake": true },

  // The TUI's palette: "auto" (default) reads the terminal's background before the
  // first frame and picks a light or dark palette; "dark"/"light" force one and skip
  // that query (useful on a slow link, or when the guess is wrong).
  // "tui": { "theme": "auto" },
  // A chart's plot glyphs: "braille" (default) or "blocks" for a font without the
  // braille patterns (a terminal cannot report a missing glyph, so it is a setting).
  // "tui": { "chartGlyphs": "braille" },

  // Beta: with the model's sentence on a shell row, show the "$ command" row only on
  // failure (the command stays in the permission ask and in the expanded row; a
  // sentence that lies is then caught only by expanding). Default false.
  // "beta": { "compactShell": false },

  // Session files (one log per conversation under <configDir>/sessions/): keep the
  // history a compaction or a context reset replaced in the file too (resume still
  // shows the current context). Default false: superseded history is not kept.
  // "sessions": { "keepSuperseded": false },

  // The mobile relay (docs/feat/mobile-relay.md): a \`serve\` with paired devices
  // dials OUT to it, so a phone reaches this computer from anywhere with no open
  // port (the relay carries Noise ciphertext only). "enabled": false, or
  // \`serve --no-relay\`, turns it off; \`serve --relay <url>\` names another
  // instance. "url" must be wss:// — or ws:// to a loopback host (dev/tests),
  // because the daemon's relay secret travels on that socket.
  // "relay": { "enabled": true, "url": "wss://relay.tentacle.so" },

  // Push notifications (docs/feat/mobile-push.md): a \`serve\` pushes to its paired
  // phones when a permission request has waited \`graceSeconds\` unanswered (0 = at
  // once, max 3600) or a turn ends while nobody is watching. Apple and the relay
  // carry only an opaque, sealed blob. "enabled": false turns it off; it needs
  // the relay, so \`--no-relay\` means no push either. \`serve --push-grace <s>\`
  // overrides graceSeconds.
  // "push": { "enabled": true, "graceSeconds": 30 },

  // \`tentacle run --engine docker|podman\` mounts the current folder into the
  // container; these paths (dirs or files, "~/…" or absolute) are hidden when
  // inside it. "hide" REPLACES the default list (~/.ssh, ~/.aws, ~/.kube,
  // ~/.config/gcloud, ~/.docker/config.json, ~/.netrc), "hideExtra" ADDS to it.
  // tentacle's config dir and the apiKeyCommand key file are always hidden.
  // "mount": { "hideExtra": ["~/.pgpass"] },

  // Hooks: shell commands run on agent events, with a JSON input on stdin
  // (contract: docs/feat/hooks-core.md). "tool_call" can allow / ask / deny /
  // rewrite a call (exit 2 = deny, stderr = reason); "tool_result" can replace
  // a result. "matcher" is a tool name ("shell"), "a|b" names, or a regex
  // ("mcp__.*"). "onFailure": "ignore" (default) | "block". "turn_start" can
  // add context or stop the turn; "turn_end" can continue it (max 3 times);
  // "model_request" is a notification (docs/feat/hooks-turn.md). A profile's
  // "hooks" replaces this list.
  // "hooks": [
  //   { "event": "tool_call", "matcher": "shell", "command": "~/.config/tentacle/hooks/no-rm.sh" }
  // ],

  // MCP servers to connect to (keyed by name). A "command" server is spawned
  // over stdio; a "type": "http" server is reached over Streamable HTTP at its
  // "url" ("headers" are sent only to that url — e.g. a bearer token). Their
  // tools become available to the agent as \`mcp__<name>__<tool>\`.
  // "mcpServers": {
  //   "filesystem": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "."] },
  //   "remote": { "type": "http", "url": "https://mcp.example.com/mcp", "headers": { "Authorization": "Bearer <token>" } }
  // },

  // Tool-output handling.
  //  - maxInlineOutputChars: a result longer than this is spilled to a file in your
  //    cache folder ($XDG_CACHE_HOME or ~/.cache, then tentacle/tool-output/; the system
  //    temp folder if that is not writable) and the model is told to read it selectively (0 = off).
  //  - outputRetentionDays: spilled files older than this are removed when the daemon
  //    starts (env TENTACLE_TOOL_OUTPUT_RETENTION_DAYS; 0 or negative = keep forever).
  //    They are also deleted with their session.
  //  - redactSecrets: mask keys/tokens/credentials in tool output. Off by default.
  //  - summarizeLargeOutput: replace large output with an LLM summary instead of a
  //    preview (full output still spilled to a file). Costs a model call; off by default.
  //  - dedupOutput: collapse runs of identical consecutive lines (log spam). On by default.
  //  - tabulateJson: render a JSON array-of-objects result as a compact table. Off by default.
  //  - execution: how a round's tool calls may overlap — "sequential", "read-only"
  //    (default: reads such as fs_read and read-only MCP tools together; writes and
  //    shell one at a time) or "parallel" (any calls on different files/resources).
  //    Env: TENTACLE_TOOL_EXECUTION. maxParallel: at most this many at once
  //    (env TENTACLE_TOOL_MAX_PARALLEL; 1 = sequential).
  //  - writableDirs: where fs_write/fs_edit may write besides this project (absolute
  //    or "~/…"). Default: the system temp dir ($TMPDIR) and /tmp. A list REPLACES
  //    that default; [] = this project only. "/" is ignored. Env
  //    TENTACLE_WRITABLE_DIRS (":"-separated, empty = []). Not carried to a pod
  //    (run/attach): there the pod's own temp dirs apply. The shell is not confined.
  //    e.g. "tools": { "writableDirs": ["/tmp", "~/scratch"] }
  //  - enabled: switch built-in tools off by group or by name — groups: subagents,
  //    shell, schedule, visuals (chart, diagram, present), context_reset,
  //    move_session, workload_shell. A single tool's entry beats its group's.
  //    "skill" is always on; true never turns on a feature that is off.
  //    e.g. "tools": { "enabled": { "visuals": false, "fs_multi_edit": false } }
  // "tools": { "maxInlineOutputChars": ${DEFAULT_MAX_INLINE_OUTPUT_CHARS}, "outputRetentionDays": ${DEFAULT_TOOL_OUTPUT_RETENTION_DAYS}, "redactSecrets": ${DEFAULT_REDACT_SECRETS}, "summarizeLargeOutput": ${DEFAULT_SUMMARIZE_LARGE_OUTPUT}, "dedupOutput": ${DEFAULT_DEDUP_OUTPUT}, "tabulateJson": ${DEFAULT_TABULATE_JSON}, "execution": "${DEFAULT_TOOL_EXECUTION}", "maxParallel": ${DEFAULT_TOOL_MAX_PARALLEL} },

  // Named profiles, applied with \`--profile <name>\` on the command that starts the
  // session (\`tentacle --profile <name>\`, \`tentacle run … --profile <name>\`,
  // \`tentacle attach <name> --profile <name>\`) or with TENTACLE_PROFILE.
  // \`--model <id>\` picks just a model id on the active profile's endpoint.
  // A profile holds the same settings as this file and is merged over them:
  //  - "model" merges per key, but provider/baseURL/apiKey/apiKeyCommand move as
  //    one unit: set any of them and the others are NOT inherited (a key is never
  //    sent to an endpoint it was not configured for);
  //  - "subagents"/"tools"/"contextAwareness"/"contextReset"/"contextPrune" merge per key; other settings replace;
  //  - "mcpServers" merge by name: a server is replaced whole, null removes it.
  // "profiles": {
  //   "anthropic": {
  //     "model": { "provider": "anthropic", "model": "claude-opus-5-5", "apiKeyCommand": "cat ~/.cache/anthropic-key" },
  //     "mcpServers": { "filesystem": null }
  //   }
  // }
}
`;
