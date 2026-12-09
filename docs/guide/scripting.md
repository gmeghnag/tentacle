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
