# Security policy

tentacle runs commands on your computer on behalf of a model, and the phone app can approve them from anywhere. We take reports about it seriously.

## Reporting a vulnerability

**Please do not open a public issue for a security problem.**

Report it privately through GitHub: **[Report a vulnerability](https://github.com/gmeghnag/tentacle/security/advisories/new)** (Security → Advisories → «Report a vulnerability»). Only the maintainers see it.

Please include:

- what an attacker can do, and from where (another app on the same computer, the same Wi-Fi, the relay, the internet, a container/pod, a malicious repository or MCP server, a model's output);
- the version (`tentacle --version`, the app's build in Settings) and the platform;
- the smallest reproduction you have.

What to expect: tentacle is maintained by a very small team. We aim to acknowledge a report within **3 working days** and to agree on a fix and disclosure date with you. If you would like credit in the advisory, tell us the name to use.

## Supported versions

Security fixes go into the **latest release** and the current `main`. Please update before reporting: older releases are not patched.

## Scope

In scope: everything in this repository.

- **CLI and TUI** (`packages/*`).
- **The host daemon** (`tentacle daemon`), its MCP endpoint and the pairing flow.
- **The relay** (`apps/relay`, run at `relay.tentacle.so`).
- **The session-apps host** (`apps/apps-host`).
- **The iPhone app** (`apps/mobile`).
- **The install scripts** served at `tentacle.so/install` and `tentacle.so/install.ps1` (Windows).
- **The desktop helper** (`tentacle-desktop`, macOS and Windows) and the desktop tools that drive it.

Especially interesting:

- anything that lets a party other than the paired phone or the computer's owner read or drive a session;
- **a permission that is bypassed:** a tool call that runs without the approval it needs, or an approval that applies to more than it says;
- **desktop control:** an action on a window or app the person did not approve, a lease that outlives its window or its time, or a capture of an app on the never-capture list (password managers);
- **the pod/container boundary:** a workload reaching the laptop's model keys, account tokens or files beyond what the laptop allowed;
- **the relay:** reading or altering end-to-end traffic, impersonating a computer or a phone, or crossing between users;
- **secrets leaking** into logs, session files, notifications or the model's context.

Out of scope:

- **What a model chooses to do with the tools you allowed.** Prompt injection that stays inside the permissions you granted is a known risk of every agent. A report that shows a permission check being skipped, though, is in scope.
- Denial of service by volume against `relay.tentacle.so` or `tentacle.so`. Please don't load-test our servers.
- Findings that need an already-compromised computer or phone.
- Missing security headers or best-practice notes without a concrete impact.

## How tentacle is built to be safe (short version)

- **Phone ↔ computer traffic is end-to-end encrypted** with the Noise protocol, over a hybrid X25519 + ML-KEM-768 key exchange, so traffic recorded today stays private even if X25519 is broken later. Each side is pinned to the other's key at pairing time, and a pairing must be confirmed on the computer. Authentication is hybrid as well: each side also signs the handshake with ML-DSA-65, checked against the key fingerprint pinned at pairing, so impersonating either end needs both X25519 and ML-DSA-65 broken. Devices paired before this change must pair again (`docs/feat/pq-identity.md`). The relay only forwards ciphertext and cannot read or alter sessions. Design: `docs/feat/e2e-channel.md`, `docs/feat/e2e-pq-kex.md`, `docs/feat/device-pairing.md`, `docs/feat/mobile-relay.md`.
- **Push notifications are encrypted for the phone** (HPKE) before they reach Apple, also with a secret the phone shared over that hybrid channel, so a recorded notification stays private even if X25519 is broken later. Design: `docs/feat/mobile-push.md`, `docs/feat/push-psk.md`.
- **A container or pod is not trusted.** Model keys and account tokens stay on your laptop. Every effect a pod asks for on the laptop is checked and approved on the laptop. Design: `docs/eval/remote-execution-model.md`.
- **Permissions are decided in one place,** and a tool that needs approval waits for it. See `AGENTS.md` §7 for the invariants we treat as bugs if broken.

Thank you for helping keep tentacle and its users safe.
