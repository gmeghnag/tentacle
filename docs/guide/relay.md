# Relay

The relay lets your phone (the tentacle app) and your laptop reach a
`tentacle daemon` that has **no open port and no public address**: a machine
behind NAT, at home, in the office.

## How it works

```
phone or laptop ──TLS──► relay.tentacle.so ◄──TLS── tentacle daemon (dials out)
       └────────────── Noise, end to end ───────────────┘
```

- `daemon` **dials out** to the relay and registers. Nothing listens on your
  network.
- Your device dials the relay too, and the relay joins the two sockets.
- **Two layers of encryption.** TLS on each hop to the relay, and inside it a
  Noise channel (`IK_25519_ChaChaPoly_SHA256`) from your device to your `daemon`.
  The relay holds no key: it sees only ciphertext and cannot read or change a
  byte.
- **Direct first.** A device tries the `daemon`'s direct addresses first and uses
  the relay only when none answers.
- `daemon` knows each device by its own key, per project, and checks it before
  anything runs.

## Pair a device

Pairing is per project: run `tentacle pair` in the folder of a running `daemon`.

No daemon needs to run for it: `tentacle pair` in a folder with none opens its own
pairing window there, over the relay (so the relay must be on, and this `pair`
holds the project's store lock while the window is open). It writes the same
device entry a daemon would, and the same `relay.json` — so any daemon started
there later accepts the phone with no extra step, and the phone lists the project
(offline) until one runs. The QR carries the relay address only: a daemon's LAN
address does not exist yet, and the phone refreshes its addresses
(`daemon/discover`) once one does. `pair` refuses inside a container or pod: trust
is the computer's, not a build sandbox's.

**Phone:** scan the QR code `tentacle pair` shows (or paste its text in the app),
compare the 6-digit code on both screens and confirm on the computer.

**Laptop:**

```sh
tentacle pair                                         # on the daemon host
tentacle connect --pair '<tentacle://pair?…>'         # once, on the laptop: answer y on the host
tentacle connect <name>                               # from then on, from anywhere
```

The laptop's key is kept in the macOS Keychain (else a `0600` file).

Manage devices on the host:

```sh
tentacle devices                          # paired devices, by project
tentacle devices revoke <name|id-prefix>   # cut one off (--project, --all-projects)
tentacle devices reset [--yes]             # forget every device: they must pair again
```

On the laptop, `tentacle connect --forget <name>` drops a pairing.

## Configure

| Key | Default | Meaning |
| --- | --- | --- |
| `relay.enabled` | `true` | Whether `daemon` dials the relay at all (`daemon --no-relay` for one run). |
| `relay.url` | `wss://relay.tentacle.so` | Which relay `daemon` dials (`daemon --relay <url>` for one run). |
| `push.enabled` | `true` | Whether `daemon` pushes notifications to its paired phones. |
| `push.graceSeconds` | `30` | How long an unanswered approval waits before the phone is pushed. |

A daemon with no paired device never dials the relay.

## Run your own relay

The relay is open source (`apps/relay`): a small stateless Bun service that
splices ciphertext and keeps no session. Deploy it behind TLS and point
`relay.url` at it. Runbook: [`docs/ops/relay-deploy.md`](../ops/relay-deploy.md).
Design: [`docs/feat/mobile-relay.md`](../feat/mobile-relay.md),
[`docs/feat/connect-via-relay.md`](../feat/connect-via-relay.md).
