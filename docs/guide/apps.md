# Apps

The agent can turn a page it built into a **session app**: a public web page at
its own address under `apps.tntcl.dev`, up while the session is open. Off by
default.

## How it works

- The agent first shows you the page (`present`), then asks to publish it
  (`app_publish`). **You approve every publish and every update**, never with
  "always", and the approval shows any secret-looking text found in the page.
- The page is served at `<id>.apps.tntcl.dev` with the network off (it cannot
  call anything), within size, rate and count limits; abuse is reported at
  `https://apps.tntcl.dev/report`.
- **A page is online only while the process running its session is.** Quitting
  the TUI (any way, closing the window included), ending the session or stopping
  `tentacle daemon` takes it offline first (it waits at most 3 seconds). A
  restart never publishes it again by itself. If the process is killed or the
  computer loses power, the page goes offline within 2 minutes.
- `app_unpublish` or `/apps` remove an app for good.
- `/apps` in the TUI (and Session info on the phone) lists the session's apps
  with their state and stops one.

## Configure

| Key | Default | Meaning |
| --- | --- | --- |
| `apps.enabled` | `false` | Offer the agent `app_publish` / `app_unpublish`. |
| `apps.domain` | `apps.tntcl.dev` | The apps host to publish to. |

```jsonc
{ "apps": { "enabled": true } }
```

## Container previews (private)

Separate from public apps: with `previews.enabled` (off by default) on a
`daemon`, the agent can ask to show a running Docker or Podman container's web
port, published on loopback, **only to your paired devices**. You approve each
one; there is no public URL and nothing is kept. The phone viewer comes in a
later release.

| Key | Default | Meaning |
| --- | --- | --- |
| `previews.enabled` | `false` | Offer the agent `container_preview` on `daemon`. |

## Run your own apps host

The apps host is open source (`apps/apps-host`): it keeps one single-file page
per app, with a kill switch and takedowns. Deploy it on a separate domain and
set `apps.domain`. Runbook: [`docs/ops/apps-host-deploy.md`](../ops/apps-host-deploy.md).
Design: [`docs/feat/session-apps.md`](../feat/session-apps.md).
