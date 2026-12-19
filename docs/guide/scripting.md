# Scripting: machine-readable messages

Everything tentacle says outside the chat goes to **stderr**. For a script, switch it to one JSON object
per line.

## The switch

JSON messages are on when any of these holds:

- `tentacle --json <command> …`: `--json` before the command word (it mixes with `--model` and
  `--profile` in any order);
- `TENTACLE_OUTPUT=json` in the environment (`text` or empty, the default, is text; any other value
  warns with code `output.unknown_format` and stays text);
- the command's own `--json` (`explain`, `config`, `logs`): its data on stdout stays as today, and its
  messages switch too.

A lead `--json` or `TENTACLE_OUTPUT` never turns on a command's **data** JSON: messages (stderr) and
data (stdout) are two contracts. A `--json` after any other command is an unknown option, as before; the
words of a one-shot prompt and everything after `--` are never edited.

In JSON mode stderr is never a terminal: no colour, no spinner, no y/N question (a confirm needs `--yes`
or is refused).

## The object

One line per message, keys in this order; every key is always there except `errno`:

```json
{"level":"error","code":"usage.invalid","what":"missing argument","why":null,"next":null,"exit":2}
```

| Key | Meaning |
| --- | --- |
| `level` | `error`, `warning`, `info`, `command`, `progress`, `log`, or `text` (a line that is not yet a message) |
| `code` | the stable id of the situation (table below). Words may change; **the code may not** |
| `what` | what happened (`null` for a `command`) |
| `why` | the reason; several lines are joined with `\n`; `null` if none |
| `errno` | the system error code (`EEXIST`), only when there is one |
| `next` | the command that moves you on (a `command` message puts its command here); `null` if none |
| `exit` | the exit code of an `error` (1, 2 or 130); `null` for every other level |

A `log` line adds `at` (UTC, ISO 8601) and `fields` (an object) after `exit`. The usage synopsis is not
in the object: act on `code` and `exit`.

Lines that do not come from a message yet (older code paths) are wrapped as
`{"level":"text","code":"cli.text","what":"…","why":null,"next":null,"exit":null}`, so every stderr
line is one JSON object. Trust the process's **exit code**, not a line: a pod can print a line that looks
like a message.

Codes are append-only: a rename or removal is a breaking change, listed under `changed` in the changelog.

## Exit codes

`0` done, including nothing to do · `1` failed · `2` the command line was wrong (`usage.invalid` and its kin, including a missing `--yes` when there is no terminal to ask on) · `130` interrupted or declined (Ctrl+C, a «no» to a confirm, a cancelled picker) · `129`/`143` hang-up/terminate · `10` `update --check`: an update is available.

## Codes

| Code | What happened |
| --- | --- |
| `usage.invalid` | the command line was refused: fix it and run again |
| `detach.daemon` | you detached; the session keeps running in the daemon |
| `detach.workload` | you detached; the pod or container stays |
| `run.kept` | the run's workload is still running (the `command` gives how to attach) |
| `session.not_saved` | a session could not be saved; the file on disk is from an earlier save |
| `local.worker_failed` | the local agent did not start |
| `mcp.connect_failed` | an MCP server did not connect |
| `resume.invalid_id` | the session id is not valid |
| `resume.not_found` | no such session; a new one starts |
| `resume.failed` | the session could not be resumed |
| `resume.unreadable` | the session file cannot be read |
| `resume.other_project` | the session belongs to another project folder |
| `resume.skipped` | something in the session was skipped while resuming |
| `resume.none_saved` | no saved session; a new one starts |
| `resume.short_ref` | the session id given is too short |
| `resume.ambiguous` | the session id given matches several sessions |
| `resume.no_match` | the session id given matches no session |
| `resume.resuming` | resuming this session |
| `resume.hosted` | the session is hosted by the daemon (the `next` says how to open it) |
| `resume.no_picker` | no terminal for the picker; the newest session resumes |
| `resume.picker_failed` | the session picker could not be shown |
| `session.saving` | sessions are being saved on exit |
| `resume.hosted_failed` | a daemon-hosted session could not be opened |
| `attach.peer_error` | a connection error on an attached daemon |
| `attach.tls_unverified` | TLS verification is off: the daemon's identity is not checked |
| `attach.way_back` | the command to attach again later |
| `attach.queued` | queued messages stay on the daemon |
| `config.read_failed` | the config could not be read; a default is used |
| `attach.key_store` | a pairing key could not go in the keychain, or was not removed |
| `pair.compare` | compare this code with the one the other computer shows |
| `launch.path_failed` | the `--path` folder could not be entered |
| `attach.failed` | could not attach |
| `attach.refused` | the attach command was refused |
| `attach.ambiguous` | the name given matches several workloads |
| `attach.elsewhere` | the workload is in another place than the flags name |
| `attach.closing` | the workload or run is closing and cannot be attached |
| `pair.paste` | paste the pairing line, then Enter and Ctrl+D |
| `pair.failed` | pairing failed |
| `pair.forget_failed` | the computer could not be forgotten |
| `config.load_failed` | the config could not be loaded |
| `config.profile_failed` | a profile could not be loaded |
| `config.diagnostic` | a note about the config, skills, hooks or packages |
| `usage.model_alias` | the model name is an old alias; use the new shape |
| `usage.network_kubernetes` | `--network` was given with the Kubernetes engine |
| `usage.image_missing` | `--image` is required |
| `model.unknown` | the model named is not in the config |
| `daemon.start_failed` | the daemon did not start |
| `run.mount_refused` | the folder mount was refused |
| `run.mount` | a note about the folder mount |
| `run.not_confirmed` | you did not confirm; nothing was created |
| `run.not_recorded` | a detached run needs its kept entry; nothing started |
| `remote.phase` | a step of starting a remote session |
| `remote.on_daemon` | the session runs on the daemon |
| `resume.way_back` | the command to resume this session later |
| `mcp.tool_name` | an MCP tool name was changed or skipped |
| `output.unknown_format` | `TENTACLE_OUTPUT` has an unknown value; text is used |
| `cli.text` | a line from a code path that does not say a message yet |
| `config.unknown_key` | a config key is not known (config, explain); exit 2 |
| `explain.not_found` | explain could not answer; exit 2 |
| `config.bad_key` | a config key is malformed; exit 2 |
| `config.secret_on_argv` | a secret was given on the command line and refused; exit 2 |
| `config.unreadable` | the config file could not be read |
| `config.not_a_file` | the config path is not a regular file |
| `config.write_failed` | the config file or its folder could not be written |
| `config.plan_refused` | the change would make the config invalid; nothing was written |
| `config.no_stdin` | stdin cannot be read for a value; exit 2 |
| `config.needs_object` | a section needs a JSON object value; exit 2 |
| `config.bad_value` | a value does not fit the key's type; exit 2 |
| `config.not_set` | the key is not set |
| `confirm.needs_yes` | a change needs confirming and there is no terminal; pass `--yes`; exit 2 |
| `confirm.declined` | you answered no, or cancelled; nothing changed; exit 130 |
| `config.changed_meanwhile` | the config file changed while it was edited |
| `config.world_readable` | the config file holds a secret and other users can read it |
| `config.no_file` | there is no config file (an error for `get`, a note for `list`) |
| `config.no_settings` | the config file holds no settings |
| `config.no_profile` | the profile is not in the config file |
| `config.not_object` | the config file is not a JSON object |
| `config.ignored_key` | a key a newer tentacle wrote is ignored at start |
| `config.migrate_refused` | `config migrate` could not migrate the file; nothing was changed |
| `rm.not_found` | no kept container or pod has that name |
| `rm.ambiguous` | the name matches more than one kept workload |
| `rm.unreachable` | the engine could not be reached; nothing was removed |
| `rm.in_use` | the workload is running or owned by a detached run; pass `-f` |
| `rm.stop_failed` | the detached run could not be stopped; nothing was removed |
| `rm.index_not_dropped` | the workload was removed but its kept-index entry was not |
| `rm.failed` | the workload could not be removed |
| `rm.not_kept` | the name is no longer a tentacle-kept workload, or names another one |
| `devices.registry_unreadable` | the device registry could not be read |
| `devices.not_found` | no paired device matches the word |
| `devices.ambiguous` | the word matches more than one device |
| `devices.write_failed` | the device registry could not be written |
| `devices.disconnect_failed` | a browser could not be disconnected |
| `pair.refused` | pairing was refused |
| `pair.identity_unreadable` | this computer's identity could not be read |
| `pair.name_ignored` | `--name` was ignored: the computer already has a name |
| `pair.bad_address` | an `--address` is not one a phone can dial; exit 2 |
| `pair.window_failed` | a pairing window could not be opened |
| `pair.offline` | no daemon runs in the project; the phone shows it offline |
| `pair.expired` | the pairing code expired |
| `pair.no_terminal` | a device tried to pair and there is no terminal to confirm |
| `pair.daemon_not_told` | the device is paired, but the daemon was not told |
| `update.source_build` | this tentacle runs from source and cannot update itself |
| `update.not_writable` | the install folder is not writable |
| `update.failed` | the update failed |
| `update.helper_skipped` | a helper beside tentacle was not replaced (a warning), or is not in this release (kept) |
| `update.helper_replaced` | the desktop helper was replaced: permissions or a restart are needed |
| `voice.helper_missing` | the voice helper was not found |
| `desktop.helper_missing` | the desktop helper was not found |
| `desktop.setup_unconfirmed` | desktop setup did not report both grants |
| `package.bad_source` | the package source is not usable |
| `package.git_failed` | git could not clone or update a package |
| `package.invalid` | the folder is not a valid package |
| `package.installed` | the package is already installed |
| `package.disabled` | the installed package is disabled in your config |
| `package.failed` | the package could not be installed |
| `package.not_found` | the package is not installed |
| `package.not_git` | the package was not installed from git and cannot update |
| `package.now_invalid` | the package updated but is now invalid |
| `package.none` | no packages are installed |
| `hooks.none` | no project hooks decisions are stored |
| `hooks.not_found` | no stored decision for the folder |
| `logs.bad_id` | the argument is not a session id; exit 2 |
| `logs.no_session` | no session was found, or its log is unreadable |
| `logs.run_refused` | the word names a run that cannot be followed |
| `logs.needs_id` | `--connect` needs a session id; exit 2 |
| `logs.file_only` | `--summary` and `--usage` read a file on this laptop; exit 2 |
| `logs.file` | which log file is read |
| `logs.older_segments` | older log segments are not shown |
| `logs.segment` | the log's current segment is shown |
| `logs.following` | what `logs -f` is following |
| `logs.turn_running` | a turn is running |
| `logs.unreachable` | the daemon, the run or the engine could not be reached |
| `logs.refused` | the watch was refused or failed |
| `logs.no_engine` | a detached run cannot be dialled in this build |
| `logs.unsupported_update` | the daemon sent an update this tentacle cannot show |
| `logs.daemon_newer` | the daemon is newer than this tentacle |
| `logs.closed` | the watched session closed |
| `logs.overflow` | the watch overflowed; the stream is incomplete |
| `logs.evicted` | the watch was evicted: too many watchers |
| `daemon.log` | a line of `tentacle daemon`'s log: `HH:MM:SS <event> k=v` (the JSON form has `at` and `fields`); the MCP add command is a `command` |
| `relay.log` | a line of a detached run's relay log (`relay.log`) |
| `pod.log` | a line of a pod daemon's log, or a laptop note in a run's `daemon.log` |
| `daemon.local_session` | the daemon was asked to host a local session: it never does; expose it from a TUI |
| `daemon.no_session` | the daemon was asked to host a session that does not exist |
| `run.phase` | a step of starting or attaching a pod or container (creating, waiting, ready) |
| `run.daemon_stopped` | the agent daemon in the pod or container stopped unexpectedly; `why` names its log |
| `run.stays_up` | a `run --detach --rm` never started; its workload stays (`next` removes it) |
| `attach.moved` | the workload's folder is not this one: the attach goes on |
| `run.failed` | a pod or container did not start; `next` removes a workload left up |
| `attach.not_listed` | no run of that name in `tentacle ps`, and no such workload |
| `engine.setup_failed` | the engine could not be reached (or the cluster refused the credentials) |
| `run.detach_failed` | a detached run did not start; its workload stays |
| `run.relay_slow` | a detached run's relay has not started yet; its log says more |
| `attach.waiting` | the attach waits: another terminal is taking the run over, or closing it |
| `attach.session_ended` | the run's session ended (closed by another terminal, ended in the workload, deleted) |
| `run.not_removed` | the workload stays after the quit (`next` removes it) |
| `run.removed` | the workload was removed at the quit (or nothing was there to remove) |
| `daemon.stop_failed` | `daemon stop` did not stop the daemon |
| `daemon.none` | `daemon stop` found no daemon for this folder |
| `attach.deprecated` | `tentacle connect` is an old name: use `tentacle attach` |
| `turn.failed` | a one-shot's turn failed mid-run (it exits 1); `why` says what |
| `run.usage` | a one-shot's spend: `Usage · rounds= prompt= cached= completion= wall=` |
| `logs.no_usage` | `logs --usage`: the session recorded no token usage (stdout is empty) |
