# Remote: `daemon` and `attach`

**`daemon` + `attach`: on a remote host.** Run the agent as a daemon on one
machine and drive it from another machine's TUI:

```sh
tentacle daemon --host 127.0.0.1 --port 4000 [--token T | --token-command CMD]
tentacle attach ws://host:4000 [--token T] [--resume [id] | --continue]
```

An implicit exit (closing the window, SIGHUP, a crash) detaches: the session, a
running turn and its background jobs keep going on the daemon, and the exit line
says how to come back (`tentacle attach <url> --resume <id>`). A typed `/quit`
ENDs the session for every device. `--resume` picks one of the daemon's sessions
(or names one; an ended session is reopened), `--continue` takes the newest. In
the TUI, `/sessions` lists the daemon's sessions to switch to or delete (`x`
twice), `/clear` ends it and starts a fresh one. `attach` keeps no laptop copy:
the daemon's record is the truth.

A daemon with no reachable address can be driven the way a paired phone does
it, through the mobile relay ([relay.md](relay.md)): run `tentacle pair` on the host, `tentacle
pair '<tentacle://pair?…>'` once on the laptop (answer `y` on the host
after comparing the code), then `tentacle attach <name>` — direct addresses
are tried first, the relay last. The laptop gets a phone's rights on that one
project; its key is kept in the macOS Keychain, else a `0600` file. `tentacle
pair --forget <name>` drops it here; revoke it on the host with `tentacle devices
revoke`.

**`/detach`: leave the session working in the background.** In a local TUI,
`/detach` hands the session to this folder's daemon — the same hand-over
`/remote-control` does, except that it starts the daemon **local-only** when none
runs (no relay, `127.0.0.1`, any port; a daemon already running is reused as it
is) — and then exits, printing where the session went and the way back:

```
detached · session 3f9a1c2b runs in the daemon for ~/proj (pid 4711) · back: tentacle attach 3f9a1c2b
```

Nothing is lost: a running turn and the queued messages run to the end locally
first (the notice says `detaching after this turn — /detach cancel`), then the
session moves and the TUI exits; a background job or a sub-agent refuses the
detach with the hop's own line (they live in the TUI's worker and would die with
it). `/detach` on the daemon (`--remote-control`, `--resume`) only detaches — a
typed `/quit` is what ENDS the session (`/attach <url|name>`'s too, and the
remote-control one). In a pod (`run`/`attach`) it closes the TUI
and leaves the pod and its resident daemon there (`tentacle attach <name>` comes
back) — but the workload STAYS, it does not keep working: a pod's daemon gets the
model through this window, so `/detach` typed mid-turn answers one line and stays
put (`can't detach mid-turn: the model runs through this window, …`), and
afterwards nothing runs in there until you attach again. On a `--rm` run it is
**refused**: quitting that run would delete the workload, so `/detach` never
pretends otherwise.

**`/pair` and the launch flags.** In a local TUI, `/pair` is `tentacle pair`
without leaving it: the QR (whole, or a note to enlarge the terminal), the
pasteable line (`c` copies it), and the 6-digit code to compare; `y` adds the
phone, `n`/Enter/Esc declines, Esc before a claim cancels. The answer is a key
on this computer only — auto-accept never answers it. It is not offered on a
session attached to a daemon or in a pod (`run`/`attach`): pair on the host with
`tentacle pair`.
The same actions exist at launch, and combine:

```sh
tentacle --remote-control            # start a fresh session on the daemon
tentacle --continue --remote-control # resume the newest session, then expose it
tentacle --remote-control --pair     # /pair runs after the session has moved
tentacle --path ~/proj               # exactly `cd ~/proj && tentacle`
tentacle daemon --continue --pair    # host the newest daemon session; pair in-process
```

`--continue` takes the newest session of the folder, the laptop's or the
daemon's. On `tentacle daemon`, `--continue`/`--resume [id]` make a
**daemon-owned** session live at start (an ended one is reopened); a session the
laptop owns is refused with the TUI command that exposes it (`tentacle --resume
<id> --remote-control`), because a daemon cannot know a terminal is not still
using it. `daemon --pair` needs a terminal for the `[y/N]` and leaves the daemon
running whatever the outcome. `daemon --remote-control` is refused (it is a TUI
flag), and none of these flags combine with a pod daemon (`--stdio`, …).

A non-loopback `--host` requires a token. TLS: `--tls-cert`/`--tls-key` on
`daemon`; `--ca-cert FILE` on `attach` for a private CA. Details:
[`docs/architecture/F3-remote-control.md`](../architecture/F3-remote-control.md).

**A2A, MCP, the relay and apps** each have their own guide: other agents calling
a daemon or being called by it — [a2a.md](a2a.md); Claude Code and other MCP
clients driving a daemon, and MCP servers in tentacle — [mcp.md](mcp.md); a
`daemon` with no open port, pairing a phone or a laptop — [relay.md](relay.md);
pages the agent publishes — [apps.md](apps.md).
