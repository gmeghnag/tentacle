# ACP

`tentacle acp` makes tentacle an [ACP](https://agentclientprotocol.com) (Agent
Client Protocol) agent, so an editor's agent panel can drive it: the editor is the
UI, tentacle does the work.

## Set it up in Zed

In Zed's settings:

```json
{
  "agent_servers": {
    "Tentacle": { "type": "custom", "command": "tentacle", "args": ["acp"] }
  }
}
```

Any other editor that speaks ACP runs the same command: `tentacle acp`.

## Two ways to run

| Command | Where the session runs |
| --- | --- |
| `tentacle acp` | In the project's daemon (started if none is running), the same one `tentacle` uses: approvals, history and `--resume` are shared with the TUI and the phone. |
| `tentacle acp --local` | In the editor's own `tentacle` process, with no background service. The session is saved on this computer. |

With the daemon:

- The editor's history also lists the sessions the daemon already holds, so a
  thread started in the TUI or on the phone can be picked up and continued there.
- Closing the thread only detaches: the session stays live for the other clients.

With `--local`:

- Resume a session from the editor, with `tentacle --resume <uid>` or from
  `/sessions`.
- The MCP servers the editor configures (stdio and HTTP) are attached to the
  session. An SSE one, or one whose name the config already uses, is reported in
  the thread instead.
- There is no model option in the editor.

## What the editor shows

- **Permissions.** Every file write, shell command and network call still asks you
  first, in the editor's own permission prompt.
- **Auto-accept** is the editor's mode: «Ask» or «Auto-accept». It is the same
  switch the TUI and the phone use, and it never answers the asks that always need
  a person.
- **Edits** arrive as native diffs.
- **Images** pasted in a prompt reach the model. One that cannot be sent (a model
  configured without images, an unsupported type, one over the size cap, more than
  five at once) is refused with the reason.
- **Past sessions** reopen with their whole conversation.
- **The model** can be picked from the same list as `/model` (with the daemon).
- **Sub-agents** show as child sessions, in editors that support them: their
  progress, not their full transcript.

See also: [MCP](mcp.md) · [A2A](a2a.md) · [remote](remote.md)
