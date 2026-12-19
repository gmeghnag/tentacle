# Configuration

Precedence: **environment variables › `config.jsonc` › built-in defaults**.

`tentacle explain` reads this table's source: no argument lists the top-level
keys, `tentacle explain <section>` its sub-keys, `tentacle explain <key>` the
full card (meaning, type, allowed values, default, env, flag, whether a pod
gets it, scope, example), `--all` every leaf, `--json` for scripts. The table
below is generated from that registry (`bun run docs:config`), so a row and a
card cannot disagree; the long notes a row cannot hold are on the card.

`tentacle config docs [key]` prints the same cards, and `tentacle config docs
providers` adds one page on model servers: the local ports a first start asks
(Ollama 11434, llama.cpp 8080, LM Studio 1234, vLLM 8000, SGLang 30000), keys, a
provider name as a model (`"model": "home"`), and the one-request-at-a-time
queue of a local server. Neither reads your config file, so both work when it is
broken.

**First start.** With no `config.jsonc`, a model command writes a short one (a
single comment line, then `providers`, `model` and a `local` profile). It asks
`127.0.0.1` on those ports for `/v1/models` (no key, 300 ms each) and points
`home` at the first answer, else at 11434. The main model is `sonnet` when
`ANTHROPIC_API_KEY` is set, else `home`. Commands that call no model (`ps`,
`rm`, `status`) write no `config.jsonc`. An existing file is never replaced,
even through a link; a name that exists but cannot be read stops the start.
`tentacle config migrate` offers the new file to an untouched old first-run
file, and keeps a model server already answering on 8080.

<!-- config-keys:start -->
| Config key (`config.jsonc`) | Env override | Default | Meaning |
| --- | --- | --- | --- |
| `$schema` | — | — | A JSON-schema pointer for editor completion; accepted and ignored. |
| `apps.domain` | — | "apps.tntcl.dev" | The apps host's domain. |
| `apps.enabled` | — | false | Offer the agent `app_publish` / `app_unpublish`. |
| `autoTitle` | — | true | Ask a model to name each session after its first exchange. |
| `autoWake` | `TENTACLE_AUTO_WAKE` | true | Start a continuation turn when a background job exits while idle. |
| `beta.compactShell` | — | false | No effect on the TUI any more: a `shell` row has one shape (the phone still honours it). |
| `browser.autoApprove` | — | "off" | Auto-approve the browser tools' navigation to a new domain (`navigation`), and form submits too (`navigation+forms`). |
| `context.autoCompact` | — | true | The recovery ladder's compaction step: compact and retry once instead of failing the turn. |
| `contextAwareness.enabled` | — | true | Whether the model is told how full its context is. |
| `contextAwareness.stepPercent` | — | 1 | A line per this many percent of the window (1–100). |
| `contextPrune.enabled` | — | false | Whether the model's copy of the history is pruned in batches. |
| `contextPrune.keepRecentRounds` | — | 6 | The last this-many assistant rounds are never pruned. |
| `contextPrune.minGainPercent` | — | 15 | …and only if it saves at least this percent of the window (1–100). |
| `contextPrune.pruneAtPercent` | — | 60 | A batch starts once the request reaches this percent of the window (1–100). |
| `contextPrune.pruneOutputChars` | — | 2000 | A shell output longer than this keeps only its head and tail once pruned. |
| `contextReset.enabled` | `TENTACLE_CONTEXT_RESET` | true | The model's `context_reset` tool renews its own context, asked like any other tool. |
| `contextReset.maxPerMessage` | `TENTACLE_CONTEXT_RESET_MAX` | -1 | Resets allowed per user message (-1 = unlimited). |
| `desktop.autoAllowApps` | — | false | With auto-accept on, ask about no app at all: fully autonomous (OFF by default). |
| `desktop.liveVideo` | — | false | EXPERIMENTAL: live video of the leased window on a paired phone. |
| `desktop.liveVideo.diagnostics` | — | false | The phone's every-2-s playback report, inside live video (OFF by default). |
| `desktop.neverCapture` | — | the password-manager defaults (see details) | Apps the agent never lists or screenshots; ADDS to the password-manager defaults. |
| `desktop.neverCaptureOrigins` | — | the password-manager sites (see details) | Sites (hosts) the agent never reads or photographs, in Chrome or on screen. |
| `desktop.phoneView` | — | false | Let a paired phone watch a Mac window live without the model (view only, OFF by default). |
| `detach.keepAwake` | — | true | Hold a macOS sleep assertion while a turn of a detached run runs. |
| `engine` | `TENTACLE_ENGINE` | "kubernetes" | Default engine of `run`/`attach`: kubernetes, docker or podman; `--engine` wins, unknown refused. |
| `harnesses.*.adapter` | — | — | Which adapter the instance runs on; defaults to the instance name. |
| `harnesses.*.card` | — | — | An `a2a` agent's card URL (`https:`; `http:` only for localhost). |
| `harnesses.*.command` | — | — | The executable to run (unset: `claude`). |
| `harnesses.*.description` | — | — | Your description of an `a2a` agent, shown to the model first and listed in the system prompt's environment block. |
| `harnesses.*.enabled` | — | — | Offer this harness's sub-agent type (default on). |
| `harnesses.*.idleMinutes` | — | — | Hang guard: a run with no output for this many minutes is stopped (unset: 15; `a2a`: 30). |
| `harnesses.*.inputFrom` | — | — | Who answers an `a2a` agent's questions: `user` (default), `parent` or `both`. |
| `harnesses.*.model` | — | — | The model when an `agent_task` call names none (unset: `opus`). |
| `harnesses.*.tokenCommand` | — | — | A command printing an `a2a` agent's bearer token (never the token itself). |
| `hooks` | — | — | Shell commands run on agent events, with a JSON input on stdin. |
| `imageDetail` | — | — | The detail image_view sends a PDF's picture at: auto, low or high. |
| `liveActivity.enabled` | — | `true` | Whether a daemon starts a live activity at all. |
| `liveActivity.startAfterSeconds` | — | `20` | How long a turn must run before a phone that is not watching it gets an activity. |
| `loadAgentsMd` | `TENTACLE_NO_AGENTS_MD` (inverted) | true | Auto-load a per-repo `AGENTS.md` into the system prompt. |
| `loadSkills` | `TENTACLE_NO_SKILLS` (inverted) | true | Discover Agent Skills and offer the `skill` tool. |
| `maxIterations` | `TENTACLE_MAX_ITERATIONS` | -1 | Max model/tool iterations per turn (-1 = unlimited). |
| `mcpServers.*.args` | — | — | Arguments passed to `command`. |
| `mcpServers.*.command` | — | — | The executable to spawn (a stdio server). |
| `mcpServers.*.cwd` | — | — | Working directory for the server process. |
| `mcpServers.*.env.*` | — | — | One variable of the server's environment. |
| `mcpServers.*.headers.*` | — | — | One header sent with the server's requests. |
| `mcpServers.*.readOnlyTools` | — | — | Which of its tools count as reads: `hint` (default: those it marks `readOnlyHint`), `none`, or a list. |
| `mcpServers.*.startupTimeoutMs` | — | — | Time budget in ms for each startup step of this server (default 10000). |
| `mcpServers.*.type` | — | — | How the server is reached: `stdio` (spawned) or `http` (Streamable HTTP). |
| `mcpServers.*.url` | — | — | The server's MCP endpoint (an http server). |
| `model` | — | — | The run's model: an alias (`"sonnet"`) or the old settings object. |
| `model.apiKey` | `TENTACLE_MODEL_API_KEY` | — | A literal API key — stored in plaintext (prefer `apiKeyCommand`). |
| `model.apiKeyCommand` | — | — | A shell command whose stdout is the key; never written to disk. |
| `model.autoTitle` | — | — | The old-shape spelling of the top-level `autoTitle`; still read. |
| `model.baseURL` | `TENTACLE_MODEL_BASE_URL` | `http://localhost:8080/v1` (openai) or `https://api.anthropic.com/v1` (anthropic) | The endpoint, including its API version. |
| `model.contextWindow` | `TENTACLE_CONTEXT_WINDOW` | 128000 | The context window in tokens: the fill meter and the model's context line. |
| `model.frequencyPenalty` | — | — | Frequency penalty (`frequency_penalty` on the wire), −2–2; unset sends nothing. |
| `model.imageDetail` | — | — | The old-shape spelling of the top-level `imageDetail`; still read. |
| `model.imageTokens` | — | — | Tokens one image costs the context estimate (prune and the meter). |
| `model.images` | — | — | Whether this model takes images at all (an attached screenshot reaches it). |
| `model.input` | — | — | What this model takes in: `["text"]`, or `["text", "image"]` for a vision model. |
| `model.maxImageBytes` | — | — | Raw bytes one image may have on this model's wire (its own limit). |
| `model.maxTokens` | `TENTACLE_MAX_TOKENS` | omitted for openai (the server decides); `64000` for anthropic | Max output tokens per response (`max_tokens` on the wire). |
| `model.minP` | — | — | Min-p sampling (`min_p` on the wire), 0–1; unset sends nothing. |
| `model.model` | `TENTACLE_MODEL` | "default" | The model id sent to the endpoint (`--model <id>` beats it, for that command). |
| `model.presencePenalty` | — | — | Presence penalty (`presence_penalty` on the wire), −2–2; unset sends nothing. |
| `model.provider` | `TENTACLE_PROVIDER` | "openai" | The API flavour: `openai` (chat/completions) or `anthropic` (Messages). |
| `model.reasoningEffort` | — | — | How hard a reasoning model thinks; unset sends nothing. |
| `model.repetitionPenalty` | — | — | Repetition penalty (`repetition_penalty` on the wire), > 0; unset sends nothing. |
| `model.temperature` | — | — | Sampling temperature on the wire, 0–2; unset sends nothing. |
| `model.titleModel` | — | — | The old-shape spelling of the top-level `titleModel`; still read. |
| `model.topK` | — | — | Top-k sampling (`top_k` on the wire), an integer ≥ 1; unset sends nothing. |
| `model.topP` | — | — | Nucleus sampling (`top_p`) on the wire, 0–1; unset sends nothing. |
| `models.*.apiKey` | — | — | A literal API key for this entry — stored in plaintext (prefer `apiKeyCommand`). |
| `models.*.apiKeyCommand` | — | — | A shell command whose stdout is this entry's key; run at startup. |
| `models.*.autoTitle` | — | — | Accepted for the shape of `model`; has no effect inside an entry. |
| `models.*.baseURL` | — | — | The endpoint; unset with no other connection key: `model`'s. |
| `models.*.contextWindow` | — | — | This model's context window in tokens; unset: `model`'s. |
| `models.*.description` | — | — | When to pick this model — shown to the agent when it is selectable. |
| `models.*.frequencyPenalty` | — | — | Frequency penalty (`frequency_penalty`) for this model; unset: `model`'s. |
| `models.*.images` | — | — | Whether this model takes images at all; unset: `model`'s. |
| `models.*.input` | — | — | What this entry takes in; unset: `model`'s. |
| `models.*.maxImageBytes` | — | — | Raw bytes one image may have on this model's wire; unset: `model`'s. |
| `models.*.maxTokens` | — | — | Max output tokens per response; unset: `model`'s. |
| `models.*.minP` | — | — | Min-p sampling (`min_p`) for this model; unset: `model`'s. |
| `models.*.model` | — | — | The model id sent to the endpoint; unset: `model`'s. |
| `models.*.presencePenalty` | — | — | Presence penalty (`presence_penalty`) for this model; unset: `model`'s. |
| `models.*.provider` | — | — | The API flavour; setting it (or any connection key) inherits no endpoint or key from `model`. |
| `models.*.reasoningEffort` | — | — | Reasoning effort for this model; unset: `model`'s. |
| `models.*.repetitionPenalty` | — | — | Repetition penalty (`repetition_penalty`) for this model; unset: `model`'s. |
| `models.*.temperature` | — | — | Sampling temperature for this model; unset: `model`'s. |
| `models.*.titleModel` | — | — | Accepted for the shape of `model`; has no effect inside an entry. |
| `models.*.topK` | — | — | Top-k sampling (`top_k`) for this model; unset: `model`'s. |
| `models.*.topP` | — | — | Nucleus sampling (`top_p`) for this model; unset: `model`'s. |
| `mount.hide` | — | — | The paths to hide — this list REPLACES the default one. |
| `mount.hideExtra` | — | — | Extra paths to hide, ADDED to the default list. |
| `network` | `TENTACLE_NETWORK` | — | Network of `run`'s container: a name, or `none` for air-gapped runs; `--network` wins. |
| `packages.*` | — | — | Whether this installed package is enabled. |
| `previews.enabled` | — | false | Offer the agent `container_preview` on `daemon`. |
| `previews.links` | — | false | Offer the agent `container_share`: a container port on the internet. |
| `providers.*.apiKey` | — | — | A literal key, or `${VAR}` read from the environment when the file loads. |
| `providers.*.apiKeyCommand` | — | — | A shell command whose stdout is this server's key; never written to disk. |
| `providers.*.baseURL` | — | `http://localhost:8080/v1` (openai) or `https://api.anthropic.com/v1` (anthropic) | This server's endpoint, including its API version. |
| `providers.*.contextWindow` | — | — | Context window of this server's models, in tokens; a model may override it. |
| `providers.*.imageTokens` | — | — | Tokens one image costs this server's context estimate (prune and the meter). |
| `providers.*.images` | — | — | Whether this server's models take images at all; a model may override it. |
| `providers.*.input` | — | — | What this server's models take in; a model may override it. |
| `providers.*.maxImageBytes` | — | — | Raw bytes one image may have on this server's wire. |
| `providers.*.maxTokens` | — | — | Max output tokens per response for this server's models. |
| `providers.*.models.*.contextWindow` | — | — | This model's context window in tokens; unset: its provider's, then the default. |
| `providers.*.models.*.description` | — | — | When to pick this model — shown to the agent when it is selectable. |
| `providers.*.models.*.frequencyPenalty` | — | — | Frequency penalty (`frequency_penalty`) for this model, −2–2; unset sends nothing. |
| `providers.*.models.*.id` | — | — | The id this server itself uses for the model (`claude-sonnet-5-5`). |
| `providers.*.models.*.imageTokens` | — | — | Tokens one image costs this model's context estimate. |
| `providers.*.models.*.images` | — | — | Whether this model takes images at all. |
| `providers.*.models.*.input` | — | — | What this model takes in; unset: its provider's. |
| `providers.*.models.*.maxImageBytes` | — | — | Raw bytes one image may have on this model's wire. |
| `providers.*.models.*.maxTokens` | — | — | Max output tokens per response for this model. |
| `providers.*.models.*.minP` | — | — | Min-p sampling (`min_p`) for this model, 0–1; unset sends nothing. |
| `providers.*.models.*.presencePenalty` | — | — | Presence penalty (`presence_penalty`) for this model, −2–2; unset sends nothing. |
| `providers.*.models.*.reasoningEffort` | — | — | Reasoning effort for this model; unset sends nothing. |
| `providers.*.models.*.repetitionPenalty` | — | — | Repetition penalty (`repetition_penalty`) for this model, > 0; unset sends nothing. |
| `providers.*.models.*.temperature` | — | — | Sampling temperature for this model, 0–2; unset sends nothing. |
| `providers.*.models.*.topK` | — | — | Top-k sampling (`top_k`) for this model, an integer ≥ 1; unset sends nothing. |
| `providers.*.models.*.topP` | — | — | Nucleus sampling (`top_p`) for this model, 0–1; unset sends nothing. |
| `providers.*.provider` | — | — | The API flavour of this server: `openai` (chat/completions) or `anthropic`. |
| `providers.*.sensorsWarning` | — | — | Show the health-data notice when this provider's model is offered the sensors tools. |
| `push.enabled` | — | `true` | Whether this daemon pushes notifications to its paired phones. |
| `push.graceSeconds` | — | `30` | How long an unanswered permission request waits before a phone is pushed. |
| `relay.enabled` | — | `true` | Whether `daemon` dials the mobile relay at all. |
| `relay.url` | — | `wss://relay.tentacle.so` | Which relay `daemon` dials. |
| `rm` | — | false | Whether `run` removes its pod/container when the run ends. |
| `schedules.expiryDays` | — | 7 | A recurring wake's life, and its longest interval, in days (1–30). |
| `schedules.maxAheadDays` | — | 7 | How far ahead a one-shot wake may point, in days (1–30). |
| `schedules.maxJobs` | — | 10 | Live scheduled wakes per session (1–100). |
| `schedules.minIntervalMinutes` | — | 1 | The shortest recurring interval, in minutes (1–1440). |
| `schedules.promptMaxChars` | — | 2000 | The longest prompt a scheduled wake may carry (1–20000). |
| `sessionHop.tool` | `TENTACLE_SESSION_HOP_TOOL` | false | Offer the agent `move_session` (OFF by default): it may propose moving this session to another target. |
| `sessions.keepSuperseded` | — | — | Keep the history a compaction or a `context_reset` replaced in the session file. |
| `skills.builtin.*` | — | — | Whether this built-in skill starts on. |
| `subagents.agentTaskDescription` | — | — | Replaces the `agent_task` description (max 4096 bytes; the sub-agent types are appended). |
| `subagents.agentTaskDescriptionFile` | — | — | The same description, read once at start from a file (config dir or absolute; not both). |
| `subagents.enabled` | `TENTACLE_SUBAGENTS` | true | Whether the `agent_task` sub-agent tool is offered. |
| `subagents.execution` | `TENTACLE_SUBAGENT_EXECUTION` | "parallel" | `agent_task` overlap: `parallel` (default; they share one workspace), `read-only`, `sequential`. |
| `subagents.maxIterations` | `TENTACLE_SUBAGENT_MAX_ITERATIONS` | 50 | Step limit for a sub-agent's own loop. |
| `subagents.maxParallel` | `TENTACLE_SUBAGENT_MAX_PARALLEL` | 4 | At most this many sub-agents at once — the only limit; match it to your server. |
| `subagents.maxTokens` | `TENTACLE_SUBAGENT_MAX_TOKENS` | 2000000 | Token budget for a sub-agent's whole life. |
| `subagents.selectableModels` | — | — | `models` entries the agent may pick per `agent_task` call; absent or empty: off. |
| `subagents.twoWay` | `TENTACLE_SUBAGENTS_TWO_WAY` | false | Background sub-agents may message the agent (`agent_notify`); a message wakes an idle agent. |
| `subagents.types.*.model` | — | — | The `models` entry this type runs on (beats the type's `agents/*.md` `model`). |
| `systemPromptEnvironment` | — | true | State the working directory and platform at the end of the system prompt. |
| `systemPromptFile` | `TENTACLE_SYSTEM_PROMPT` (inline, not a path) | `PROMPT.md` in the config dir | The system prompt file: relative to the config dir, or absolute. |
| `titleModel` | — | — | The alias of the model that writes those titles, e.g. a cheaper one. |
| `tools.dedupOutput` | `TENTACLE_DEDUP_OUTPUT` | true | Collapse runs of identical consecutive output lines. |
| `tools.enabled.*` | — | — | Whether this built-in tool or group is offered to the model. |
| `tools.execution` | `TENTACLE_TOOL_EXECUTION` | "read-only" | Tool calls in a round: `read-only` (default; reads together, writes and `shell` alone), `sequential`, `parallel`. |
| `tools.maxInlineOutputChars` | `TENTACLE_MAX_OUTPUT_CHARS` | 16000 | Max characters of a tool result kept inline before it is spilled. |
| `tools.maxParallel` | `TENTACLE_TOOL_MAX_PARALLEL` | 8 | At most this many calls of a round at once (`1` = sequential). |
| `tools.outputRetentionDays` | `TENTACLE_TOOL_OUTPUT_RETENTION_DAYS` | 30 | Days a spilled tool output is kept (swept when the daemon starts). |
| `tools.redactSecrets` | `TENTACLE_REDACT_SECRETS` | false | Mask keys, tokens and credentials in tool output. |
| `tools.summarizeLargeOutput` | `TENTACLE_SUMMARIZE_OUTPUT` | false | Replace large output with a model-written summary (full text still spilled). |
| `tools.tabulateJson` | `TENTACLE_TABULATE_JSON` | false | Render a JSON array-of-objects result as a compact table. |
| `tools.writableDirs` | `TENTACLE_WRITABLE_DIRS` (`:`-separated; empty = `[]`) | the system temp dir (`$TMPDIR`) and `/tmp` | Where `fs_write`/`fs_edit`/`fs_multi_edit` may write besides the project. |
| `tui.chartGlyphs` | — | "braille" | A chart's plot glyphs: `braille` (2×4 dots per cell) or `blocks` for a font with no braille. |
| `tui.theme` | — | "auto" | The palette: `auto` probes the terminal, `dark`/`light` force one; never carried to a pod. |
| `voice.autoStop` | — | false | Finish the dictation on a pause instead of on the key. |
| `voice.autoStopSilenceMs` | — | 500 | The pause that ends a dictation when `voice.autoStop` is on. |
| `voice.bargeIn` | — | true | Conversation mode: talking over the reply stops it and steers. |
| `voice.bargeInThreshold` | — | — | The level (dBFS) that counts as talking over the reply. |
| `voice.conversationIdleMinutes` | — | 10 | Minutes of silence before the conversation mode turns itself off. |
| `voice.conversationKey` | — | — | A direct toggle key for the conversation mode. |
| `voice.conversationSilenceMs` | — | 1500 | The silence that ends your turn in the conversation mode. |
| `voice.earcon` | — | true | A short tone when the conversation mode has heard you. |
| `voice.enabled` | — | false | Whether the terminal's voice features (Ctrl+R dictation; conversation mode later) are on. Off by default. |
| `voice.engine` | — | "apple" | Which on-device recogniser transcribes the dictation. |
| `voice.helperPath` | — | — | The voice helper binary, when it is not next to `tentacle`. |
| `voice.input` | — | "default" | Which microphone the dictation captures from. |
| `voice.key` | — | "ctrl+r" | The key that starts and finishes a dictation. |
| `voice.language` | — | "auto" | The spoken language. |
| `voice.maxSeconds` | — | 300 | The hard cap on one dictation. |
| `voice.modelsDir` | — | — | Where the Parakeet models live. |
| `voice.reasoningOff` | — | true | Conversation mode: spoken turns run with the model's reasoning off. |
| `voice.tts` | — | "system" | Conversation mode: how replies are spoken. |
| `voice.ttsRate` | — | 1 | The speaking rate, as a multiplier of the system default. |
| `voice.ttsVoice` | — | — | The system voice that speaks replies. |
| `voice.voiceProcessing` | — | true | Apple's voice processing (echo cancellation, noise suppression, gain) on the capture. |
| `workloadShell.tool` | `TENTACLE_WORKLOAD_SHELL_TOOL` | false | Offer the agent `workload_shell`: a stateful, non-interactive `sh` on a pod or container. |
<!-- config-keys:end -->

**`--model <id>` and `--profile <name>`** are flags of the commands that start a
session, written **after** the command: `tentacle run --image x --model m`,
`tentacle attach box --model m`, `tentacle daemon --model m`, and for the bare
local session right after `tentacle` (`tentacle --model m`, `tentacle -i
--profile p`, `tentacle --resume --model m`, `tentacle --plain …`, a one-shot
`tentacle --model m "prompt"`). `--model` is `TENTACLE_MODEL`'s twin: that model
id on the active profile's endpoint (the context window stays the profile's),
no config change; `--profile` beats `TENTACLE_PROFILE`. `attach` uses the run's
own model unless one is given. `daemon --model` is the model its `connect`
clients use: `connect` itself, like `ps`, `rm`, `update`, `hooks` and
`package`, refuses both (`tentacle --model m run …`, before the command, is an
error naming the right form).

Key precedence: `TENTACLE_MODEL_API_KEY` › file `apiKey` › file `apiKeyCommand`.
`TENTACLE_CONFIG_DIR` (or `XDG_CONFIG_HOME`) moves the config directory.

## Switching profile in a session

`/profile` (in the TUI; on the phone, the Profile segment of the Model sheet)
lists the config's profiles — `default` is the file without a profile, or
`no profile` when you defined one literally named `default` — and switches THIS
session, from the next message. `/profile <name>` switches directly. New
sessions still start from the config, and a resumed session runs the profile
the run started with.

A switch applies the session's own settings: `model`, `autoTitle`,
`titleModel`, `subagents`, `tools.enabled`, `loadSkills`, `skills`,
`systemPromptFile`, `loadAgentsMd`, `systemPromptEnvironment`, `maxIterations`,
`contextAwareness`, `contextReset` and `contextPrune`. The profile's tool and
skill switches replace the session's (MCP and browser switches stay); approvals
already given in the session are kept. Everything else belongs to the process —
`hooks`, `mcpServers`, `packages`, `tools.writableDirs` and the other `tools.*`,
relay, push, voice and the rest — and is NOT applied: the row says
`restart to apply: …` for each such setting the profile changes, before you
choose it.

The switch uses the config as it was read at start: an edit to the file, or a
changed `${VAR}`, needs a restart. No key command runs: a profile whose key
command failed (or never ran) at start is refused. A container session
(`run`/`attach`) cannot switch — start it with `tentacle run --profile <name>`.
An old-shape config needs `tentacle config migrate` first.

## Desktop control (macOS)

The two `desktop.neverCapture*` keys are this host's, read at start and never
carried to a pod. `desktop.neverCapture` is the apps the read-only `desktop_*`
tools never list or capture; `desktop.neverCaptureOrigins` is the sites
(`host`/`*.host`, each with an optional `:port`) no tool reads, photographs or
drives — in the `browser_*` tools too, because a vault open in a tab is the app
«Google Chrome», which the app list cannot see. Both ADD to a
password-manager default list (nothing can remove an entry; `[]` keeps the
defaults). An entry that is not a site is a config error naming it, never a
silent drop; `desktop.neverCapture` takes any app name.

What the desktop tools do with a browser window:

- **They look only when they know every page it shows.** A window that does not
  say (covered on Windows, still loading) is not looked at: bring it to the front.
  If it still does not say, use the browser tools, or another browser. A browser's
  own start page, which has no web page in it, is looked at and used (so a freshly
  opened browser can take an address). Safari's history and bookmarks are not: they
  name other pages.
- **They look only at a page that stands still.** The window must have shown the same site
  for about a third of a second, and it is checked again right after the look; if the site
  changed, nothing is kept. A page that rewrites its own address (a map, a video) stands
  still. A page that never finishes loading (an advert that does not answer) is looked at
  once it is on screen: on a Mac that is known when the text in the window is the page's
  own, which the Mac helper reads and compares by itself. A page with next to no text, one in
  Greek or Hebrew, which the Mac does not read, and in Chrome some pages with scripts wait
  until they have loaded. After an update the Mac takes up to a minute to get ready for this,
  once. Some other pages wait too, when their text does not match what is on screen, such as
  one under a notice. Until then the model is told that the page is still loading, and you are
  not asked. A click or a key is sent only after a last check too. On a Mac, text typed in
  Chrome's address field counts as a change until it is sent or cleared.
- **A page of the same domain as a site on your list waits until it has loaded**, on a Mac:
  with `online.bank.com` on the list, `www.bank.com` is looked at only then. The two look
  alike, so the text on screen does not tell them apart. This holds for the built-in list too
  (any `google.com` page, because of Google's passwords). On shared hosts such as `github.io`
  every name belongs to someone else, so a listed site there does not make the other sites on
  the same host wait.
- **What can still go wrong, on a Mac:** you go from a site on your list to a page of another
  domain with the same header, footer or layout (a company with two domains), and that page
  is slow to appear. A screenshot taken in that moment can show the old page: photos and other
  images on it are not noticed, nor is a little text, such as a balance. Once the new page is
  on screen this cannot happen. To be safe, add the other site to the list too.
- **A live picture that is already running** does not look at whether a page has loaded. If
  you visit a listed page for under a second and then go to a page that is slow to draw, the
  picture can keep showing the old page until the new one is drawn.
- **The other tabs' titles are not given to the model** by `desktop_tree`, nor is the name of
  a group of tabs: which site they show is not known. They can still be clicked. A **screenshot** shows the tab strip as it
  is, titles included.
- **A browser's own panel** (save, open, a system dialog) follows the page of the
  window it belongs to. If that is not known, the panel is not looked at.
- **A side panel, or developer tools, open beside a page** can refuse the whole
  window: the browser's own pages and extension pages are never looked at. Vivaldi
  draws its whole window that way, so it may always be refused (not tested).
- **One rule for every browser, by what it does, not by name.** A browser is known
  by what it declares (it opens web links) as well as by its name. A window is
  readable if the browser tells its address, and refused if not, with the answer
  «tentacle cannot tell which site this browser window shows». Tested: Chrome, Edge
  and Safari. Any other follows the same rule; one that never gives its address
  (Firefox gave none when measured) is refused, and another browser can be used.
  Firefox is asked once to build its accessibility tree and then tells its address; a
  new Firefox profile's welcome page is refused until it is closed.
  A site installed as an app from Chrome, Edge or Brave ("Install") is an ordinary app
  for the list of sites: add it to `desktop.neverCapture` if you keep a vault in it.
  Under the whole-computer consent it asks at its first contact, like a terminal or a
  browser, and never offers "Whole computer"; once you allow it, it goes on like any
  app. It is recognised by what its bundle declares (macOS only); one that cannot be
  told this way is treated as an ordinary app. A Safari web app ("Add to Dock") is
  treated as a browser: it asks at every act, whatever you answer, and it follows the
  list of sites.
- **A live picture** (on your phone) is checked every second. When its browser goes
  to a listed site it is usually told to stop within a second or two, and in four at
  most; the phone may show a moment more of what it had already received.

**Windows Store apps.** Windows draws the window of many Store apps in a frame that belongs to
one system process, so the process says nothing about the app. tentacle reads the app's own
identity from Windows instead, and an entry of `desktop.neverCapture` for it can be any of:

- the name Windows shows for the app on screen, in the language of Windows (the calculator is
  `Calculator` on an English Windows and `Calcolatrice` on an Italian one: write the one you see);
- the app's executable name, `CalculatorApp` or `CalculatorApp.exe`: the one the package declares,
  which is the name Task Manager shows for the app's own process (Details tab) **when it has one**.
  A web app drawn in a frame has no executable: Task Manager shows only the frame host, and an
  entry for it covers nothing; use the name on screen or the package name;
- the package name `Get-AppxPackage` shows, with or without the publisher part and the `!App`
  (`Microsoft.WindowsCalculator`, `Microsoft.WindowsCalculator_8wekyb3d8bbwe`,
  `Microsoft.WindowsCalculator_8wekyb3d8bbwe!App`). The package name is the same on every Windows,
  so prefer it in a shared config. An entry is compared without case. The full package name with its
version and architecture (`PackageFullName`, `Microsoft.WindowsCalculator_11.2.0.0_x64__8wekyb3d8bbwe`)
matches nothing: write the family name above.

An English name on a Windows in another language matches nothing: the app is then not kept out.
`ApplicationFrameHost` keeps out every Store app drawn this way.

- **An OK for the session on one Store app covers that app only**: each other Store app asks once
  for itself.
- **A Store window whose app cannot be told is refused, and nothing can be allowed for it.** Reopen
  the app and look again; if it stays refused, use another way to reach it.
- **A Store window that shows another app's panel is refused while the
  panel is there.** Close the panel and look again.
- A helper from before this change is not trusted for these windows: reinstall tentacle for the
  new one.

The tools need the helper `tentacle-desktop` — installed next to `tentacle` by
`curl -fsSL tentacle.so/install | sh`, never by `tentacle update` — and two macOS
grants: **Screen Recording** and **Accessibility**. `tentacle desktop setup` asks
macOS for them and opens both Privacy panes; `tentacle desktop status` says which
one is missing, which protocol the helper speaks, and where it looked.
`tentacle desktop remove` revokes nothing for you: it names the two panes where you
remove `tentacle-desktop` by hand. `setup` run twice is harmless (the second says
`already set up`), and `tentacle status` shows this row next to voice and browser.

A grant belongs to `tentacle-desktop` itself, not to the app you start `tentacle`
from: the helper re-spawns into its own permission identity, so ticking Terminal
(or any other app) grants it nothing. Grant the helper, then restart the daemon
(`tentacle daemon`) or start a new session — the offer is decided once per host.
An updated CLI reinstalls a helper of a different version, which loses the grants
(a rebuild is re-signed ad hoc, a different binary); `tentacle desktop status`
then says to run `setup` again. A same-version reinstall keeps the file, and the
grants, untouched.

## Editing config from the CLI

`tentacle config` edits `config.jsonc` for you, keeping its comments, layout and
key order — only the key you name changes (`bun run docs:config` still owns the
table above, so nothing here is generated):

```sh
tentacle config subagents.maxParallel=3     # the shorthand: <key>=<value>
tentacle config set model.model qwen3       # the same, as two words
tentacle config set tools.writableDirs '["/tmp","~/scratch"]'
tentacle config --unset subagents.maxParallel
tentacle config get subagents.maxParallel   # the value as stored (--json)
tentacle config list                        # every KNOWN setting: value + its origin
tentacle config list --set                  # only the settings this file holds
tentacle config path                        # which file these edit
```

`config list` walks the key registry, so a setting you never wrote is listed too,
with the value it really has and where that value comes from:
`model.images = false  # default (openai-compatible)`, `maxIterations = 8  # file`,
`model.model = "work-id"  # profile work`, `engine = "docker"  # env TENTACLE_ENGINE`.
A key with no value at all reads `(unset)  # no default`. `config get <key>` answers
for an unset key with the same line (exit 0) instead of failing; a key the registry
does not know is still refused. `--set` keeps the file-only list for scripts.

A value is typed by the key, not guessed: `true`/`false` for a boolean, a number
for a numeric key, one of the listed values for an enum, and JSON for an array or
an object. A string is taken as written, so no quoting is needed for a URL (a
value that starts with `"` and parses as a JSON string is accepted as that
string). Nothing is written unless the whole file still validates, and every
schema issue is printed — a refused edit leaves the file byte for byte as it was.

`--profile <name>` targets `profiles.<name>.` in the same file, so
`tentacle config model.model small --profile work` only changes that profile.
`unset` of a whole section or profile asks first (`--yes` skips the question).

A secret is never accepted on the command line (it would be visible in your
shell history and in `ps`): pipe it in, or let it prompt without echo — and
`get`/`list` print it as `***` (as they do every MCP server's `env`, `headers`
and `args`). The registry's secret set is the only thing masked: a key it does
not know — a typo, or a key in the wrong place (`"model": { "foo": "x" }`) —
prints its value in clear, so the mistake is visible:

```sh
printf '%s\n' "$KEY" | tentacle config model.apiKey -
tentacle config model.apiKey          # prompts with no echo
```

It is still stored in **plaintext** in that file (mode `0600`), which the
command says when it succeeds; `model.apiKeyCommand` — a command whose output is
the key at startup — keeps it out of the file entirely.

A change applies to **sessions started after it**: a running host daemon keeps
its value until restarted, and on `run`/`attach` the laptop's value is carried to
a pod when a session is opened (a few settings, like `tools.writableDirs`, are
the pod's own and are never carried).

