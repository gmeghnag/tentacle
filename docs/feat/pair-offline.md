# feat/pair-offline — `tentacle pair` with no daemon running

> **Status:** implementation (APPROVED — orchestrator, delegated by the owner)
> **Branch:** `feat/pair-offline`
> **Type:** feat · **Size:** M · **Blast:** load-bearing (device trust, the relay identity, the project store lock) · **Suited:** Opus plan + fresh-context Opus review, DeepSeek exec
> **Changelog:** `changelog.d/pair-offline.added.md`

## Context

*— claude-opus-5-5, 2026-11-30*

Owner, 2026-11-30: «il senso è che trusto la folder, e poi posso lanciare il
daemon con remote control e già me lo trovo da mobile». `tentacle pair` in a
folder must work with NO `tentacle daemon` running there, and afterwards ANY
daemon for that folder — by hand, RA4's `ensureDaemon`, `/remote-control` —
must accept the phone with no extra step, and the phone must already list the
project (offline until a daemon runs). With a live daemon: today's path,
unchanged.

Today `pairCommand` refuses first thing when no live daemon record matches the
folder: `pairTargetOf` → `{ok:false, reason:"no_serve"}`
(`packages/cli/src/pair.ts:205-228`) → `noServeHint` printed, exit 1
(`pair.ts:259-261`, `pair.ts:294-301`). The reason is structural: the Noise
handshake + `device/pair` run in the daemon (`device-accept.ts:220` builds the
`PairHandler`), and the QR's addresses come from the daemon's record
(`pair.ts:304-307`, `pair-addresses.ts:114-123`).

**Repro** (executor: paste the run on current `main` before any edit; the
script lives in `.tentacle/tmp/pair-offline/`, gitignored):

```ts
// .tentacle/tmp/pair-offline/repro.ts — pair in a folder with no daemon
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pairCommand } from "../../../packages/cli/src/pair.ts";
const configDir = mkdtempSync(join(tmpdir(), "po-"));
const code = await pairCommand({
  configDir, projectDir: process.cwd(), interfaces: [], qr: false,
  out: (t) => process.stdout.write(`OUT ${t}`), err: (t) => process.stdout.write(`ERR ${t}`),
});
console.log("exit", code);
```

Expected today: `ERR [error] No \`tentacle daemon\` is running in … — start it
there first …` and `exit 1` (from `pair.ts:299`).

## Implementation

*— claude-opus-5-5, 2026-11-30*

### Load-bearing assumption

**A daemon started later already accepts a device whose registry entry names
its project, and reaches the phone at an address `pair` can compute without
it.** Both halves are true in the code today:

1. *Trust is one per-computer store, read live by every daemon.* The computer
   key is `<configDir>/devices/identity.json` and the authorised devices are
   `<configDir>/devices/registry.json`, "one truth per COMPUTER, shared by every
   daemon on it", the registry with ONE writer — the CLI — under
   `registry.lock` (`device-store.ts:2-11`, `:89-93`, `:571-615`). Each entry is
   bound to one project (`PairedDevice.project`, `device-store.ts:171-189`);
   `addDevice` writes it under the lock (`device-store.ts:689-749`). Every
   daemon's `DeviceAuthority` stats + reloads the store before each verdict and
   admits a key whose entry is of ITS project (`device-authority.ts:7-13`,
   `:87-99`). `pair` already uses this exact writer (`pair.ts:455-458`, `:487`).
   So an entry written with no daemon running is honoured by the first daemon
   that starts — no daemon-side change is needed for acceptance.
2. *The address a future daemon answers on is a pure function of a per-project
   file.* The serve id = relay id = `relayIdOf(secret)` of
   `<configDir>/daemon/<projectKey>/relay.json` (`relay-secret.ts:1-15`,
   `serve.ts:1186-1200`, `daemonStoreDir` `serve.ts:231-233`), created once
   with `O_EXCL` and stable across restarts (`relay-secret.ts:12-15`,
   `:75-92`). The relay address is `relayAddress(url, id)` =
   `<url>/d/<id>/e2e` (`protocol/src/relay.ts:534-542`), computed locally
   (`serve.ts:1252-1262`), and the relay is ON by default
   (`serve-relay.ts:64-70`, `DEFAULT_RELAY_URL`). A daemon dials the relay
   whenever its authority has a device of its project
   (`device-authority.ts:240-252`, `relay-link.ts:514`). Direct LAN addresses,
   in contrast, are NOT predictable: RA4 starts the daemon on
   `--host 127.0.0.1 --port 0` (`serve-start.ts:226-236`). **Hence the offline
   QR carries the relay address (plus any `--address`), never a guessed LAN
   one;** the phone refreshes addresses later through `daemon/discover`
   (`apps/mobile/src/computer-store.ts:190-191`).

### Preconditions

- **The handshake can run outside `serve` with the same code.**
  `acceptDevice(channel, deps)` (`device-accept.ts:42-86`, `:113`) is the ONE
  responder, used by both the direct route (`ws-server.ts:527`) and the relay
  link's accept legs (`relay-link.ts:775`). For a stranger key during an open
  window it builds a `Connection` with a `pairing` principal + `PairHandler`
  (`device-accept.ts:211-235`); such a connection may call only `initialize`
  and `device/pair` (`connection.ts:425-443`), so it never reaches the
  `SessionHost` beyond `initialize` reading `host.identity`
  (`connection.ts:~970`). `startRelayLink` takes the authority, a
  `SessionHost`, a limiter and a dialer (`relay-link.ts:92-129`).
- **`pair` already runs the human half** (window, claim watch, `[y/N]`,
  registry-first ordering F3): `openPairing` / `readClaim` / `answerClaim`
  (`pair.ts:325-337`, `:405-503`). `PairHandler` reads the window, claims it for
  the channel's `remoteStatic` and waits for `pair`'s decision
  (`pairing-handler.ts:1-31`). Nothing there needs a daemon process — only a
  responder that hosts `acceptDevice`.
- **One daemon per project is the store lock** `<configDir>/daemon/<projectKey>/.lock`
  (`acquireStoreLock`, `session-persister.ts:840-870`, taken by serve at
  `serve.ts:643`); a live holder is a refusal naming the pid. `relay.json` is
  written by its holder ("exactly one writer", `relay-secret.ts:12-14`).
- **The relay keeps ONE registrant per id per control socket**
  (`apps/relay/src/relay-core.ts:505-522`); two processes registering the same id
  is exactly what the store lock must prevent.
- **The phone's row is a keychain record** (key, addresses, project) independent of
  reachability (`computer-store.ts:40-60`, `projectRecordId` `:97`); the e2e
  harness's `createPairingHooks` calls the real `pairCommand` in-process
  (`apps/mobile/e2e/pairing.ts:122-170`) — it is a caller of the seam, not a
  daemon-free seam itself.
- No pod/container detector exists in `packages/` (grep for
  `KUBERNETES_SERVICE_HOST`, `.dockerenv`, `containerenv`: no hit outside tests).

### Design

`pairCommand` keeps its first step: a live daemon record for the folder →
today's path, byte-for-byte. With none (`target.reason === "no_serve"`), the
**offline path**:

1. **Refuse inside a workload** (new pure `insideWorkload(env, exists)`:
   `KUBERNETES_SERVICE_HOST` set, `/.dockerenv`, `/run/.containerenv`). Applied to
   BOTH paths, before the identity is created — a pod would otherwise mint a
   computer identity that a phone then trusts (AGENTS §7: a pod is not trusted;
   identity is with the user). Message: `pair refuses to run inside a
   container/pod: pair from your own computer`.
2. **Relay decision** = `relayChoice({config: config.relay})`
   (`serve-relay.ts:49`), the same function the daemon uses. `off`/`refused` →
   refuse: `no daemon here and the relay is off — start one first: tentacle
   daemon`. Nothing written.
3. **Take the project's store lock** (`acquireStoreLock(daemonStoreDir(config))`)
   for the WHOLE window. A live holder (a daemon starting, or another `pair`) →
   refuse with the lock's own message; no window opened. Holding it makes `pair`
   the project's single relay registrant and single `relay.json` writer for the
   window; a daemon started mid-window loses the lock and exits 1 with the pid
   (RA4 shows that through its log tail, `serve-start.ts:160-175`), and starts
   fine once `pair` returns.
4. **`readRelaySecret(storeDir)`** — creates `relay.json` (0600, O_EXCL) if
   missing, i.e. the SAME file and id a later daemon reads. Failure (unreadable,
   unknown `v`, corrupt) → refuse naming the file, leave it untouched.
5. **Payload addresses** = `[...extraAddresses, relayAddress(url, relayIdOf(secret))]`
   via `pairAddresses` (relay last, dedup, cap 8, `pair-addresses.ts:130-140`).
   Project = `{key: projectKey(dir), cwd: dir}` (the key a later daemon computes
   from its own `cwd`, `serve.ts:231-233`).
6. **Open the window first, then start the pairing-only responder**:
   new `startPairingResponder` (daemon package) = a `DeviceAuthority` for the
   project + `startRelayLink({ url, secret, authority, sessionHost, limiter,
   dial: bunRelayDialer(), pairingOnly: true })`. `pairingOnly` is threaded
   from `RelayLinkOptions` into `AcceptDeviceDeps`: a `device` verdict is
   CLOSED before any `Connection` (audit `device-refused-pairing-only <id8>`),
   so `pair` never serves sessions. The `SessionHost` is a minimal real
   instance whose `createAgent` throws (`pairing-only responder hosts no
   sessions`) — never reached, by the method gate `connection.ts:438`. The
   authority's `wantsReachability()` is true while the window is open
   (`device-authority.ts:251`), so the link dials.
7. **Unchanged human half**: `waitForClaim` / `answerClaim` (SAS prompt,
   registry FIRST then decision, F3).
8. **Teardown (every path, `finally` + `exitHooks`)**: close the window → stop
   the responder (unregisters from the relay) → release the store lock. The
   success line adds: `Start the daemon here (tentacle daemon, or /remote-control)
   and the phone connects; until then it shows the project offline.`

The phone needs no change: it scans the same v1 payload (relay address,
computer key, code, `p=` label), completes Noise + `device/pair` against the
same computer key through the relay, stores the row, and dials that relay
address later — answered by whatever daemon then registers the id.

#### Orchestrator decisions

- **OD1 — the responder is `pair` itself, over the relay, using `acceptDevice`
  unchanged except `pairingOnly`.** Rejected: (a) starting a daemon from `pair`
  (the stopped «pair-autostart» scope; the owner wants trust, not a running
  daemon); (b) a deferred claim completed later by the daemon without a human
  `y` (weakens §7/decision 2: «the link addresses, it never authorises»);
  (c) a second handshake implementation in the CLI (two code paths for trust).
- **OD2 — offline QR carries relay (+ `--address`) only; LAN interfaces are
  not offered** (a future daemon's port is unknowable, `serve-start.ts:233`).
  No direct LAN listener in `pair`: a QR address must be one a later daemon
  answers, else the phone pins a dead address.
- **OD3 — hold the project store lock for the window** (single writer of
  `relay.json`, single relay registrant). A daemon starting mid-window refuses
  cleanly rather than racing.
- **OD4 — an offline-paired device stays valid exactly like a live-paired one**:
  no expiry; revoked with the existing `tentacle devices` commands
  (`removeDevices`, `device-store.ts:760`). Not a weakening: same entry, same
  store, same revocation. (No owner question needed.)
- **OD5 — refuse inside a container/pod on both paths.**
- **OD6 — no protocol change, no `protocol.d/` note** (payload v1 and relay
  addresses already valid, `protocol/src/pairing.ts:143-160`).

### Files

In dependency order:

1. `packages/daemon/src/device-accept.ts` — `AcceptDeviceDeps.pairingOnly?: boolean`;
   on a `device` verdict with it set: audit + `channel.close()` before building
   a `Connection`.
2. `packages/daemon/src/relay-link.ts` — `RelayLinkOptions.pairingOnly?` passed
   to `acceptDevice` (`relay-link.ts:775`).
3. `packages/daemon/src/pairing-responder.ts` (new) + `index.ts` export —
   `startPairingResponder({configDir, project, relayUrl, secret, dial, limiter?,
   onAudit?}) → { stop(): Promise<void> }`; builds authority, minimal host, link.
4. `packages/cli/src/workload.ts` (new, pure) — `insideWorkload(env, exists)`.
5. `packages/cli/src/pair.ts` — offline branch (steps 1–8); new options
   `relay?: RelayOptions["config"]`, `storeDir?: string` (default
   `daemonStoreDir`), `responder?` (injectable `startPairingResponder`),
   `workload?` (injectable detector). `noServeHint` stays for relay-off.
6. `packages/cli/src/main.ts` (`pair` dispatch, `main.ts:212-227`) — pass
   `config.relay` and the store dir.
7. `changelog.d/pair-offline.added.md`; README/`docs/feat/device-pairing.md` one
   paragraph («pair works before the daemon»).

### Failure modes

| Case | Convergence |
|---|---|
| Daemon starts mid-window | It loses the store lock, exits 1 naming the pid; `pair` finishes; next start succeeds and accepts the phone. |
| Live daemon whose record is stale/missing but holds the lock | `pair` cannot take the lock → refuses ("a daemon holds this project"); nothing written. |
| Two `pair`s in one folder | Second refused by the store lock (and the registry lock for writes). |
| `pair` killed (SIGKILL) mid-window | Lock holder dead → taken over by the next start (`session-persister.ts:858-870`); window files refused by pid check (`device-authority.ts:7-13`); relay drops the registration with the socket. |
| Phone already paired dials the id during the window | `pairingOnly` closes it; it retries and connects once a daemon runs. |
| Relay off / unreachable | Off → refused before any write. Unreachable → window expires, `the code expired` (today's text); exit 1, lock released. |
| `relay.json` unreadable / unknown `v` | Refused, file untouched (AGENTS §7 on-disk rule). |
| Daemon later started with another `--relay` URL | Its relay address differs from the QR's; the phone reaches it only by direct addresses/discover. `pair` prints the relay URL it used; documented. |
| `y` after expiry, no terminal, decline | Unchanged (`pair.ts:459-486`). |
| Inside a pod/container | Refused on both paths before the identity exists. |
| Secrets | `relay.json` secret never printed: the payload has the id only (`relay-secret.ts:6-10`); no argv (no child spawned); the relay sees Noise ciphertext only (`relay-secret.ts:6-9`). |

### Tests

Red before green on the property's assertion (not an import error); fakes =
the existing relay-link fake dialer (`packages/daemon/test/relay-link*.test.ts`),
the Noise initiator used by `device-accept` tests, `until` from
`packages/client/test/support/fakes.ts`.

1. `cli/test/pair.test.ts` **offline happy path**: no daemon record, relay on,
   injected responder spy + a claim written by the test → `y` → exit 0;
   registry entry `{project:{key: projectKey(dir)}}`; payload addresses =
   `[relayAddress(url, relayIdOf(secret))]` where `secret` is the bytes in
   `<storeDir>/relay.json`. RED today: exit 1 + `noServeHint`.
2. **Later daemon accepts**: after (1), `new DeviceAuthority({configDir, project})`
   authorises the phone key as `device`; `readRelaySecret(storeDir)` returns the
   same id (`created: false`).
3. `daemon/test/pairing-responder.test.ts` **end-to-end**: responder over the
   fake relay dialer + Noise initiator → `device/pair` resolves once the test
   writes registry + decision; a registered device key is closed (audit
   `device-refused-pairing-only`); any method other than `device/pair` →
   Unauthorized. Mutation: drop `pairingOnly` → the device test goes red.
4. **Lock**: store lock held by a live pid → `pair` refuses, no window, no
   `relay.json`; during an offline window `acquireStoreLock(storeDir)` throws.
5. **Relay off** → refused, nothing written (no window file, no `relay.json`).
6. **Workload** table for `insideWorkload`; `pair` refuses on BOTH paths with
   the detector true (live record present too) and creates no identity.
7. **`relay.json` unknown `v`** → refused, bytes unchanged.
8. **No secret leaks**: base64url of the secret absent from every `out`/`err`.
9. **Teardown**: on expiry, decline and thrown error the responder's `stop` ran
   and the store lock is released (the next `acquireStoreLock` succeeds).
10. Live path regression: existing `pair.test.ts` cases unchanged and green.

## Execution

*— <model-id>, <YYYY-MM-DD>*

## Review

*— <model-id>, <YYYY-MM-DD>*
