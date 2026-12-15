---
name: tentacle
description: Use when the user asks how to use tentacle - its commands (run, attach, daemon, pair, config), TUI slash commands, settings, resuming or detaching, remote access, or registering it in Claude Code over MCP.
---
# tentacle

Answer from this file and the commands below; do not guess flags.

## Rules

- For settings use `tentacle config get <key>` and `tentacle explain <key>`.
  Never read or print `config.jsonc` (in the config dir): it holds credentials.
- Never read or print a credential key. Give tokens to tentacle through a
  command (`--token-command`, `tokenCommand`, `apiKeyCommand`), never as a
  literal in a file.
- A command that changes settings, removes a workload or revokes a device needs
  the user's OK first.

## Commands

<!-- generated:cli-commands -->
- `tentacle daemon [--host H] [--port P] [--token T|--token-command CMD] [--model <id>] [--profile <name>] [--path <dir>] [--pair] [--resume [uid]|--continue] [...] (see tentacle --help)`
- `tentacle daemon stop [--path <dir>] [-y|--yes]`
- `tentacle run --image <ref> [--engine kubernetes|docker|podman] [--network <name|none>] [-n|--namespace <ns>] [--context <ctx>] [--insecure-docker-tcp] [--no-mount] [--confirm-mount] [--rm[=true|false]] [--bin-dir <dir>] [--resume [uid]|--continue] [--model <id>] [--profile <name>] [--name <n>] [-d|--detach] [--auto-accept[=true|false]] [--prompt <text|->] ["<prompt>"]`
- `tentacle attach [<url|folder|name|id>] [--resume [uid]|--continue] [--token T|--token-command CMD|--ca-cert PEM|--insecure-skip-tls-verify] [--engine kubernetes|docker|podman] [-n|--namespace <ns>] [-c|--container <c>] [--context <ctx>] [--insecure-docker-tcp] [--bin-dir <dir>] [--model <id>] [--profile <name>]`
- `tentacle ps [--sessions|--daemons|--workloads] [-o|--output wide] [-q|--quiet] [-v|--verbose] [--engine kubernetes|docker|podman] [-a|--all] (--engine/--all need --workloads)`
- `tentacle rm [--engine kubernetes|docker|podman] [-f|--force] <name>...`
- `tentacle --plain [--model <id>] [--profile <name>]`
- `tentacle hooks trust --list | --revoke <folder>`
- `tentacle package install <path|git-url>[#ref] | list | remove <name> | update [<name>]`
- `tentacle explain [key] [--all] [--json]`
- `tentacle config set <key> <value> | <key>=<value> | unset <key> | get <key> | list [--set] | path | migrate [--profile <name>] [--json] [--yes]`
- `tentacle update [--check] [--version vX.Y.Z]`
- `tentacle pair ['<tentacle://pair?…>'|-] [--project <dir>] [--address ws(s)://host:port/e2e]... [--name <name>] | pair --forget <name>`
- `tentacle devices | revoke <name|id-prefix> [--project <dir> | --all-projects] | disconnect <grant-id-prefix> | reset [--yes]`
- `tentacle voice setup [--yes] | status | remove [--yes]`
- `tentacle desktop setup [--yes] | status | remove [--yes]`
- `tentacle browser setup [--yes] | status | remove [--yes]`
- `tentacle status`
- `tentacle acp`
- `tentacle logs [<uid>|<run-name>] [--tail N] [--only ask,error,tool] [--json] [--summary] [--usage] [-f|--follow] [--connect ws(s)://host:port [--token T] [--ca-cert FILE|--insecure-skip-tls-verify]]`
- `tentacle [-i] [--resume [uid]|--continue] [--model <id>] [--profile <name>] [--path <dir>] [--remote-control] [--pair]`
<!-- /generated:cli-commands -->

A first word that names a subcommand is that subcommand: prefix a one-shot
prompt with `tentacle -- <prompt>`.

## TUI slash commands

<!-- generated:slash-commands -->
- `/help`: show this help
- `/clear`: clear the transcript and start a fresh session
- `/compact`: summarise the conversation to free up context
- `/rename`: rename this session (the title every device shows)
- `/sessions`: list this daemon's sessions and switch (/sessions <id>: switch to it)
- `/close`: no longer exists — /quit ends the session and leaves
- `/exit`: no longer exists — /quit ends the session and leaves
- `/model`: pick or switch the model (/model, /model <name|id>, /model default)
- `/profile`: pick or switch this session's profile (/profile, /profile <name>)
- `/move`: move this session to a container, or back to local
- `/remote-control`: let your phones follow and drive this session (off)
- `/detach`: leave this session behind, without ending it (cancel)
- `/pair`: pair a phone with this project (scan the code, compare, y)
- `/devices`: connected browsers: list them, or `disconnect <id>` one
- `/retry`: re-send the last prompt
- `/attachment`: attach a file (image, PDF) to your next message
- `/attach`: no longer exists — /attachment attaches a file to your next message
- `/copy`: copy the last assistant reply to the clipboard
- `/save`: save the transcript to a Markdown file
- `/tokens`: show token usage for the session
- `/context`: show the context window: configured · server · in use
- `/mcp`: MCP servers: reachability, tools — and on/off for this session
- `/skills`: every skill found: who can use it, problems — and on/off for this session
- `/tools`: built-in tools: what each costs the context — and on/off for this session
- `/browser`: your Chrome: tabs and switches (on|off|auto|ask|clear|masked)
- `/artifacts`: list the artifacts the model presented here
- `/schedule`: the wakes this session will be woken by — and delete one
- `/apps`: the web pages this session publishes — and stop one
- `/previews`: the containers this session shows — copy a link or stop one
- `/workflow`: the workflow run in this session — run, stop, resume, re-run a step
- `/agents`: background sub-agents and jobs: select, open, stop (ctrl+t)
- `/settings`: the session's settings vs this terminal's (/settings sync to use yours)
- `/quit`: end this session and quit
- `/schedules`: same as `/schedule`
- `/workflows`: same as `/workflow`
<!-- /generated:slash-commands -->

A user skill also runs as `/<skill-name>`.

## Settings

`tentacle config list --set` lists what is set; `config set <key> <value>` writes
one; `--profile <name>` selects a profile. The top-level keys:

<!-- generated:config-sections -->
- `model`: The run's model: an alias (`"sonnet"`) or the old settings object.
- `autoTitle`: Ask a model to name each session after its first exchange.
- `titleModel`: The alias of the model that writes those titles, e.g. a cheaper one.
- `imageDetail`: The detail image_view sends a PDF's picture at: auto, low or high.
- `models`: Named models for sub-agents: each has the keys of `model`; unset keys come from `model`.
- `providers`: The servers tentacle may use, by name: one URL and one key each, written once.
- `hooks`: Shell commands run on agent events, with a JSON input on stdin.
- `systemPromptFile`: The system prompt file: relative to the config dir, or absolute.
- `systemPromptEnvironment`: State the working directory and platform at the end of the system prompt.
- `loadAgentsMd`: Auto-load a per-repo `AGENTS.md` into the system prompt.
- `loadSkills`: Discover Agent Skills and offer the `skill` tool.
- `skills`: Agent Skills settings.
- `maxIterations`: Max model/tool iterations per turn (-1 = unlimited).
- `subagents`: The `agent_task` sub-agent tool: whether, how many, how far.
- `harnesses`: Other agent harnesses that can run a sub-agent, keyed by instance name.
- `contextAwareness`: Tell the model how full its context is, once per step of the window.
- `context`: What the loop does when the context window is nearly full: room-left instructions, then a recovery ladder.
- `contextReset`: The model may renew its own context with the `context_reset` tool.
- `contextPrune`: Smart compaction: prune what later rounds superseded from the model's copy, before any summarising compaction.
- `sessionHop`: The agent may PROPOSE moving this session to another target.
- `workloadShell`: The agent may open a stateful `sh` on another workload (`workload_shell`).
- `previews`: Container previews: the agent shows a container's web port to your paired devices.
- `apps`: Session apps: the agent publishes a presented page as a public web page.
- `desktop`: Your desktop, read only: the agent lists windows, screenshots one, reads its tree.
- `schedules`: This host's limits on the agent's scheduled wakes (`schedule_create`).
- `autoWake`: Start a continuation turn when a background job exits while idle.
- `engine`: Default engine of `run`/`attach`: kubernetes, docker or podman; `--engine` wins, unknown refused.
- `network`: Network of `run`'s container: a name, or `none` for air-gapped runs; `--network` wins.
- `rm`: Whether `run` removes its pod/container when the run ends.
- `detach`: `run --detach`: what the relay holding the run may do.
- `tui`: The TUI's own display settings.
- `beta`: Opt-in display features still being tried; off unless set.
- `sessions`: The laptop's session logs: what they keep of a history that was replaced.
- `browser`: The browser tools: which of their asks the host's config answers without you.
- `voice`: Voice dictation in the local TUI on the Mac: speak instead of typing.
- `relay`: The mobile relay a daemon with paired devices dials out to.
- `push`: Push notifications for the paired phones, through the mobile relay.
- `liveActivity`: Whether this daemon shows a live activity for a running turn on a paired phone.
- `mount`: What a docker/podman run hides from the container's workspace mount.
- `mcpServers`: MCP servers to connect to, keyed by name; their tools join the agent.
- `packages`: Installed packages to switch off: `{ "<name>": false }`.
- `tools`: Tool-output handling: spilling, retention, redaction, overlap.
- `profiles`: Named profiles: the same settings, merged over the file when selected.
- `$schema`: A JSON-schema pointer for editor completion; accepted and ignored.
<!-- /generated:config-sections -->

## How to

### Work in a pod or container, leave, come back

```sh
tentacle run --image <ref>                      # Kubernetes (default)
tentacle run --engine docker --image <ref>      # Docker (also: podman)
tentacle ps                                     # kept runs and their state
tentacle attach <name>                          # come back
tentacle rm <name>                              # remove it
```

`run` keeps the workload on exit and prints the `attach` line; `--rm` removes it. With Docker or Podman the current folder is mounted
(`--no-mount` opts out). `attach` also joins a workload tentacle did
not create (name its engine with `--engine`).

### Resume a session

`--resume` picks a saved session of this folder, `--continue` takes the newest,
and `--resume <uid>` names one. `tentacle logs` prints a saved session without
the TUI.

### Run with no TUI (detach)

```sh
tentacle run -d "<prompt>" --image <ref> --name <name>
tentacle logs -f <name>                         # follow it
tentacle attach <name>                          # take it over, even mid-turn
```

A tool needing permission waits unless `--auto-accept` is set.

### Drive an agent on another machine

```sh
tentacle daemon --host 127.0.0.1 --port 4000     # on the host
tentacle attach ws://<host>:4000               # from the other machine
```

A non-loopback `--host` needs a token (`--token-command`). A typed `/quit`
ends the session; closing the window only detaches it.

### Reach a daemon with no open port (the mobile relay)

On the host run `tentacle pair`. On the other machine run
`tentacle pair '<tentacle://pair?...>'` once, answer `y` on the host
after comparing the code, then `tentacle attach <name>`. Phones pair the same way.

### Let Claude Code (or another MCP client) call tentacle

Start the daemon with its own MCP token, then register it:

```sh
tentacle daemon --mcp-token-command <cmd>
claude mcp add --transport http tentacle http://127.0.0.1:4000/mcp --header "Authorization: Bearer <token>"
```

`daemon` prints the registration line. The owner is asked first;
`--mcp-asks both` also lets the caller answer tool asks. For A2A use the
`tentacle-a2a` skill; for workflows use `tentacle-workflows` (if off, the user
turns one on with `/skills` or `tentacle config set skills.builtin.<name> true`).
