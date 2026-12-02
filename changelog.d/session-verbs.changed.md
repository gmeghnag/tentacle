- **One verb for getting into a live session: `attach`.** `tentacle attach` now
  reaches a daemon by `ws(s)://` URL, a folder's daemon (no argument = this
  folder's), a paired computer, a session id, or a kept workload — collision and
  ambiguity are refused with the exact command to type, never guessed.
  `tentacle connect` is retired (`tentacle connect` answers with the one line
  that says so); its pairing words moved to `tentacle pair '<line>'` and
  `tentacle pair --forget <name>`. In the TUI, `/quit` is the primary name
  and ends the session (asking first while the agent is working); `/exit` and
  `/close` are gone and answer with one line instead; `/attach` is described as the file command it is.
  A `/quit` whose close the daemon refused (another client is attached) now says
  the session stays open for it, instead of claiming it ended and archived.
