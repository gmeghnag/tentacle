# Runbook: the App Store review computer

How to stand up a throwaway computer that lets Apple's reviewer pair the app and
drive a session, with **nobody at the computer**. The one thing that makes this
possible is `tentacle daemon --pair-code-file …` (design:
[`docs/feat/review-pairing-code.md`](../feat/review-pairing-code.md)): a phone
that presents the operator's one-time code is accepted with no `[y/N]` and no
human comparing codes, inside a window the operator chose, and each acceptance
leaves an audit line.

Everything below is a **disposable** box. No host names, addresses or keys of
the maintainers appear here; the placeholders (`<server>`, `<your relay>`,
`<store>`) are yours to fill in.

## 1. The server

- One disposable virtual server, reachable from the internet only as far as the
  relay needs (outbound TLS). It needs no inbound port: the daemon and the
  `pair` window both **dial out** to the relay
  ([`docs/guide/relay.md`](../guide/relay.md)).
- A dedicated **non-root user** owns everything below. Rootless podman keeps the
  daemon unprivileged inside the container, and the config dir readable only by
  that user.

## 2. The image

The container holds the **release Linux binary** of the build whose
`PROTOCOL_VERSION` matches the submitted app — a skew shows up as
`VersionMismatch` at the app's `initialize`, which is a review failure, not a
retry. Pin the release, not `main`.

```dockerfile
# Containerfile
FROM docker.io/library/debian:stable-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git \
 && rm -rf /var/lib/apt/lists/*
# The release binary for linux-x64 (or -arm64) from the release artifacts.
COPY tentacle /usr/local/bin/tentacle
RUN chmod 0755 /usr/local/bin/tentacle
RUN useradd --create-home --uid 1000 reviewer
USER 1000
WORKDIR /home/reviewer/project
ENTRYPOINT ["/usr/local/bin/tentacle"]
```

```sh
podman build -t tentacle-review -f Containerfile .
```

## 3. The config dir (named volume)

The config dir holds the computer's identity, `relay.json`, the device registry
and the review state. Put it on a **named volume**, not in the container: the
paste line the review notes point at lives there, and a restart without the
volume loses the identity and the paste line dies.

```sh
podman volume create tentacle-review-config
```

`TENTACLE_CONFIG_DIR` points at `/config` inside the container (mounted from that
volume). The store for the project sits under
`/config/daemon/<projectKey>/` — that is `<store>` below.

## 4. The key

- A **dedicated** model key in its own Console workspace, with a small hard
  spend limit and the cheapest capable model. Nothing else uses it.
- The key sits in a **0600 file** on the host, mounted **read-only**, and the
  config reads it through `model.apiKeyCommand` (`cat /run/secrets/model-key`).
  It is never in the config in clear, never in the environment, never in the
  image.

```sh
# on the host, before starting
install -m 600 /dev/null /home/reviewer/secrets/model-key
# paste the key into that file with an editor, then:
podman run --rm -v /home/reviewer/secrets/model-key:/run/secrets/model-key:ro,Z ...
```

**Known limitation, accepted for a disposable box:** the agent's `shell` runs in
the same container, so it can read the key file and the computer's identity.
The spend limit and the fact that the box is destroyed afterwards bound this.
A later, stricter shape keeps the daemon outside the agent's workload and gives
the agent only `run --image`, so the key never shares a filesystem with it.

**`--network none` does not apply**: the daemon needs egress to the relay and
the model API. Do not neutralize that with a shared key.

## 5. The sample project and one sample session

A small git repo as the daemon's cwd (a few files the reviewer can read), and
**one finished session** so the app opens onto something:

```sh
podman exec -it tentacle-review tentacle connect   # loopback: no pairing needed
# ask one short prompt, let it finish, then quit
```

## 6. Tools

Asks stay **per call** — no auto-accept, no MCP servers, no hooks. The reviewer
sees a real permission prompt; that is part of what they are reviewing.

## 7. The code

Uniform over the 32 Crockford base32 symbols (50 bits — the same strength as a
normal pairing code, which the app parses at that length):

```sh
LC_ALL=C tr -dc '0-9ABCDEFGHJKMNPQRSTVWXYZ' </dev/urandom | head -c 10 > review-code
chmod 600 review-code
```

Never echo it, never paste it in a shell history, never log it (the daemon only
ever hashes it into the state file). Mount it read-only:

```sh
podman run -d --name tentacle-review \
  -v tentacle-review-config:/config \
  -v "$PWD/review-code:/run/secrets/review-code:ro,Z" \
  -v /home/reviewer/secrets/model-key:/run/secrets/model-key:ro,Z \
  -v /home/reviewer/project:/home/reviewer/project:Z \
  -e TENTACLE_CONFIG_DIR=/config \
  tentacle-review daemon --name "App Review" \
    --pair-code-file /run/secrets/review-code \
    --pair-until 2026-12-29T00:00:00Z \
    --pair-max 2
```

- `--pair-until` is at most **14 days** out; a restart after that date refuses
  to start (delete the state, below, if the window must move).
- `--pair-max` is 1 to 3, default 2.
- All three flags are hidden from `--help`. A pod daemon refuses them.

## 8. The paste line

The daemon writes the line the reviewer pastes into the app:

```sh
podman exec tentacle-review cat /config/daemon/<projectKey>/review-pairing.line
```

It is `0600` and survives a restart (same volume). Copy it into the review
notes — the app's paste field accepts it as is.

## 9. What goes in the review notes

- The **paste line**, and how to paste it (the app: add a computer → paste).
- That the code works for **2 phones until <date>**, no conversation with a
  human needed.
- The **sample session** in the sample project, and that new sessions are
  allowed.
- What to try: a prompt, then approving a `shell` ask.
- What is **not** available on this computer: desktop control, browser and
  sensors.

## 10. Checking the audit lines

Every acceptance is one log line, and so is the window's state:

```sh
podman logs tentacle-review | grep -E 'review-pairing'
```

- `review-pairing` — the window opened (`used`, `until`, `line`).
- `review-pairing-accepted` — one phone paired (`id`, `name`, time).
- `review-pairing-closed` — the window ended (`reason`: `used` / `expired` /
  `wrong_codes`, and `used: n/m`).

A wrong code counts against a ceiling of 100 for the whole review; after that
the window closes for good (`wrong_codes`).

## 11. Recovering from a used-up or leaked code

The code, date and limit are pinned in the state file, so a **new code** is a
new state:

```sh
podman stop tentacle-review
podman run --rm -v tentacle-review-config:/config debian:stable-slim \
  sh -c 'rm -f /config/daemon/*/review-pairing.json /config/daemon/*/review-pairing.line'
# generate a new code (§7), then start again (§7)
```

Paired phones keep working: the registry is untouched. Only the window is lost.
Reply in Resolution Center with the new paste line.

## 12. Destroying it after the verdict

```sh
podman rm -f tentacle-review
podman volume rm tentacle-review-config
# then: destroy the server and revoke the model key in the Console
```

Revoking the key matters even though the box is gone: the key file was readable
inside the container (§4).
