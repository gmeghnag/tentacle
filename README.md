<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="art/banner-dark.svg">
    <img src="art/banner-light.svg" alt="tentacle: the tentacle mascot next to the wordmark" width="100%">
  </picture>
</p>

<p align="center">
  A coding agent that runs wherever your code lives, and keeps your identity on your machine.
</p>

<p align="center">
  <a href="https://github.com/gmeghnag/tentacle/releases/latest"><img alt="release" src="https://img.shields.io/github/v/release/gmeghnag/tentacle?color=06b6d4"></a>
  <a href="LICENSE"><img alt="license" src="https://img.shields.io/badge/license-Apache--2.0-blue"></a>
  <img alt="macOS" src="https://img.shields.io/badge/macOS-000000?logo=apple&logoColor=white">
  <img alt="Linux" src="https://img.shields.io/badge/Linux-FCC624?logo=linux&logoColor=black">
  <img alt="Windows (beta)" src="https://img.shields.io/badge/Windows-beta-0078D4">
  <img alt="Docker" src="https://img.shields.io/badge/Docker-2496ED?logo=docker&logoColor=white">
  <img alt="Kubernetes" src="https://img.shields.io/badge/Kubernetes-326CE5?logo=kubernetes&logoColor=white">
  <img alt="Podman" src="art/badges/podman.svg">
  <img alt="x64 · arm64" src="https://img.shields.io/badge/x64%20%C2%B7%20arm64-555">
<!-- quality-badges:start -->
  <img alt="coverage 87%" src="https://img.shields.io/badge/coverage-87%25-green">
  <img alt="tests: 24,554 passing" src="https://img.shields.io/badge/tests-24%2C554%20passing-brightgreen">
<!-- quality-badges:end -->
</p>

## Why tentacle

- **Private by design.** The model key, your permission decisions and your
  session history stay on your laptop, even when the agent runs in a container
  or a pod. The remote side is not trusted: what it asks of your machine is
  decided on your machine.
- **Any engine.** Your machine, Docker, Podman, Kubernetes or a remote daemon,
  with the same commands and the same session.
- **Any model.** Local models (any OpenAI-compatible endpoint) are first-class;
  the Anthropic Messages API works too.
- **Safe by default.** File writes stay in the workspace; shell commands ask
  first.
- **Sessions outlive the terminal.** The agent runs in a daemon: quit and come
  back, attach more than one client, reopen archived sessions.

## Install

On macOS or Linux (x64 and arm64), or Windows through WSL2:

```sh
curl -fsSL tentacle.so/install | sh
```

On native Windows (x64 and arm64, **beta**: unsigned binaries, Git Bash as the
shell), in PowerShell:

```powershell
irm https://tentacle.so/install.ps1 | iex
```

Options, the Windows details, and how to point tentacle at your model:
[INSTALL.md](INSTALL.md).

## Quick start

```sh
tentacle                                   # interactive TUI in the current folder
tentacle "summarise src/"                  # one-shot
tentacle run --engine docker --image <ref> # the same agent, in a container
```

In a local session, `/remote-control` lets a paired phone or `tentacle attach` follow and drive it; `/remote-control off` brings it back, and `/pair` pairs a phone without leaving the TUI. At launch: `tentacle --remote-control [--pair] [--continue] [--path <dir>]` ([remote guide](docs/guide/remote.md)).

## Security

From v0.13.0, everything that travels between your devices is protected by a hybrid
post-quantum key exchange, so traffic someone records today stays private even if
the elliptic-curve cryptography it relies on is broken later ("harvest now, decrypt later").

- **End to end, phone or laptop ↔ daemon.** Sessions run over the Noise protocol (`IKhfs`) with X25519 + ML-KEM-768 combined. The relay forwards only ciphertext: it cannot read or change a session. It still sees which devices connect, when, and how much they send.
- **Hybrid, not either-or.** The session keys stay secret as long as X25519 *or* ML-KEM-768 holds.
- **Notifications too.** Pushes and Live Activities are sealed for the phone (HPKE AuthPSK) with a secret the phone sent over that hybrid channel. Apple's push service and the relay deliver them but cannot read them.
- **The hosted relay's TLS** also negotiates the hybrid `X25519MLKEM768` group with clients that offer it. That hop carries only routing data.
- **Your identity stays on your laptop.** The model API key, account tokens, permission decisions and session history never go to a container or pod. A pod is not trusted: every effect it asks for on your laptop is checked and approved on your laptop.
- **Pairing is explicit.** Each side is pinned to the other's key, and a new phone or laptop must be confirmed on the computer.

**What is not post-quantum yet:** authentication (device identity keys, the signature on
published session apps). Forging those would need a quantum computer at the moment of the
attack, not a recording made today, so it is less urgent; hybrid post-quantum
authentication is being designed now, and will ask you to pair your devices again once.
On the computer (the daemon and `tentacle connect`) ML-KEM-768 comes from Bun's built-in
BoringSSL. The phone still uses `@noble/post-quantum`, pinned to an exact version; it has
not been independently audited, and the app will move to the platform's own native crypto
where it exists. Our tests check both against the NIST vectors and against each other.
Update the app and tentacle together; no new pairing is needed for v0.13.0.

Threat model and how to report a vulnerability: [SECURITY.md](SECURITY.md).

## Documentation

| Topic | Where |
| --- | --- |
| Install and first run | [INSTALL.md](INSTALL.md) |
| Ways to run: local, Docker, Podman, Kubernetes, kept workloads, logs | [docs/guide/running.md](docs/guide/running.md) |
| Remote: `daemon` / `attach` | [docs/guide/remote.md](docs/guide/remote.md) |
| MCP: servers in tentacle, tentacle as an MCP server | [docs/guide/mcp.md](docs/guide/mcp.md) |
| A2A: other agents call tentacle, tentacle calls them | [docs/guide/a2a.md](docs/guide/a2a.md) |
| Relay: reach a daemon with no open port, pair a phone or a laptop | [docs/guide/relay.md](docs/guide/relay.md) |
| Apps: pages the agent publishes | [docs/guide/apps.md](docs/guide/apps.md) |
| Configuration: every key, env overrides, `tentacle config` | [docs/guide/configuration.md](docs/guide/configuration.md) |
| Features: tools, permissions, MCP, sub-agents, skills, voice | [docs/guide/features.md](docs/guide/features.md) |
| Hooks and packages | [docs/guide/hooks-and-packages.md](docs/guide/hooks-and-packages.md) · reference: [docs/extensions.md](docs/extensions.md) |
| Architecture and design records | [ARCHITECTURE.md](ARCHITECTURE.md) |
| Building, testing, releasing | [CONTRIBUTING.md](CONTRIBUTING.md) |
| What changed | [CHANGELOG.md](CHANGELOG.md) |
| Security: reporting a vulnerability, threat model | [SECURITY.md](SECURITY.md) |

## License

[Apache-2.0](LICENSE). tentacle is provided "as is", without warranties or
conditions of any kind: you run it, and what the agent does on your machines,
at your own risk (sections 7 and 8 of the license).

## Trademarks

macOS, Linux, Windows, Docker, Kubernetes, Podman and the other names and logos
shown here are trademarks of their respective owners. They appear only to say
what tentacle runs on: tentacle is not affiliated with, sponsored by or endorsed
by any of them.
