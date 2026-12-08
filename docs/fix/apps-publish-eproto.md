# fix/apps-publish-eproto — a refused TLS handshake names the apps host and says what to check

> Type: fix · Size: S · Blast: contained · Suited: any model, standard Review
> **Changelog:** `changelog.d/apps-publish-eproto.fixed.md`

## Context

*— claude-sonnet-5-5, 2026-12-08*

On 2026-12-08, 18:28–18:35 local, every session-app publish and share from the
owner's `tentacle daemon` (compiled main 0.14.0+c816938d) failed with
`the apps host cannot be reached (EPROTO: The TLS handshake failed. Does the
server speak TLS on this port?)`.

**Root cause: the daemon dialled `apps.tntcl.dev`, and the server refuses the TLS
handshake for that name.** It is not the client's request, not the compiled
binary, not the CA env and not the Mac.

- The manual checks that succeeded (`curl`, `bun -e fetch`) used
  `apps.tentacle.so`, a **different name**. The error never named the host, so
  nothing showed the mismatch.
- The default apps domain is `apps.tntcl.dev`
  (`packages/config/src/defaults.ts:147`, `docs/fix/apps-domain-tntcl.md`). The
  running binary embeds that string, and the owner's host config has
  `apps.enabled` with no `apps.domain` in its `apps` block.
- Both names resolve to the same server address. With SNI `apps.tntcl.dev` that
  server sends a fatal `internal_error` alert; with SNI `apps.tentacle.so` the
  handshake succeeds. A handshake that ends in front of the apps host explains
  why its journal shows nothing.
- Inference (no server was inspected or touched): the infra handover of
  `docs/fix/apps-domain-tntcl.md:214-238` (site block and certificate for
  `apps.tntcl.dev`) is not applied, or its certificate was never issued.

**The code change here does not make publishing work.** Publishing works again
only when the server serves `apps.tntcl.dev` (see «Owner action»). The code
change makes the next such failure say which host and what to check.

**Repro** (run 2026-12-08 17:41Z, `bun` 1.4.5, `NODE_EXTRA_CA_CERTS` set, no
proxy vars). The real `AppsClient` with a dummy key:

```ts
// .tentacle/tmp/apps-publish-eproto/tntcl.ts (imports by relative path)
const key = { publicKey: "AAAA", pqPublicKey: "AAAA", sign: async () => new Uint8Array(64) } as never;
const bytes = new TextEncoder().encode("<p>x</p>");
for (const domain of [DEFAULT_APPS_DOMAIN, "apps.tentacle.so"]) {
  for (const name of [domain, `zz-probe.${domain}`])
    console.log("dns", name, await lookup(name, { all: true }).then((a) => `${a.length} address(es)`, (e) => e.code));
  console.log("bare fetch", domain, await fetch(`https://${domain}/`, { method: "POST" }).then((r) => `HTTP ${r.status}`, (e) => e.message));
  console.log("AppsClient", domain, JSON.stringify(await new AppsClient({ domain, key }).create(bytes)));
}
```

```
dns apps.tntcl.dev 1 address(es)
dns zz-probe.apps.tntcl.dev 1 address(es)
bare fetch apps.tntcl.dev EPROTO: The TLS handshake failed. Does the server speak TLS on this port?
AppsClient apps.tntcl.dev {"ok":false,"code":"network","message":"the apps host cannot be reached (EPROTO: The TLS handshake failed. Does the server speak TLS on this port?)","transient":true}
dns apps.tentacle.so 1 address(es)
dns zz-probe.apps.tentacle.so ENOTFOUND
bare fetch apps.tentacle.so HTTP 405
AppsClient apps.tentacle.so {"ok":false,"code":"bad_request","message":"missing or malformed signature headers","transient":false}
```

Same address, two SNI names (`node:tls` `connect({ host, port: 443, servername })`,
addresses never printed):

```
both names resolve to the same address: true
SNI apps.tentacle.so | handshake OK, cert CN=apps.tentacle.so
SNI apps.tntcl.dev   | ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR
```

What Bun 1.4.5 `fetch` throws against a local fake server:

| the server, after the ClientHello | `code` |
| --- | --- |
| plaintext HTTP answer | `EPROTO` |
| fatal alert (`handshake_failure`, `internal_error`, `access_denied`) | `EPROTO` |
| close or reset | `ECONNRESET` |

So `EPROTO` alone cannot tell a server without a certificate from a middlebox
that answers in its place: the new message names both.

**Not verified:** the compiled repro binary was built but not run (not permitted
to the planner). It is not needed for the cause: the source client reproduces the
exact message.

### Owner action (outside this branch; no executor touches a server)

1. Apply the handover in `docs/fix/apps-domain-tntcl.md:214-238` and run its
   step 3 checks (`https://apps.tntcl.dev/healthz`, then a `x.apps.tntcl.dev`
   URL: neither may fail in TLS).
2. Setting `apps.domain: "apps.tentacle.so"` is **not** a recommended stopgap:
   `*.apps.tentacle.so` did not resolve in the run above, so published links
   would likely not open.

## Implementation

*— claude-sonnet-5-5, 2026-12-08*

**APPROVED** (the owner delegated the details; decisions below). No AGENTS §7
trust rule is touched.

### Load-bearing assumption

Bun's `fetch` rejects a refused handshake with an error whose `code` is
`"EPROTO"`. Proven by execution (table above), and it must stay proven by a test
over the real `fetch`, not a fake one.

### Preconditions

- Every API call goes through `attempt`, whose `catch` builds the only
  `cannot be reached` message (`packages/daemon/src/apps-client.ts:252-300`,
  the message at `:293-296`). `probeTunnel` uses the same path (`:141-144`).
- The client knows the name it dials: `this.domain`; the default base URL is
  `https://<domain>` (`:104-107`). Both production constructors pass the domain
  (`session-apps.ts:124-129`; `share-tunnel.ts:316-323`).
- The publish path shows the message capped at 200 characters
  (`packages/daemon/src/session-apps.ts:189-193`, `:206`, `:223`), so the domain
  must come early and the whole text stay under 200 with the default domain.
- `code` stays `"network"` and stays transient (`apps-client.ts:75-83`): no
  retry or lease behaviour changes.

### Design

In the non-timeout branch of that `catch`:

- `code === "EPROTO"`:
  `the apps host cannot be reached (TLS handshake with <domain> refused (EPROTO): no certificate there for that name, or a firewall or web filter in between; check apps.domain)`
- any other error:
  `the apps host cannot be reached (<domain>: <error.message>)`

Read the code as `(error as { code?: unknown }).code`. Do not match on the
message text. The `timeout` branch is unchanged.

### Files

1. `packages/daemon/src/apps-client.ts` — the `catch` of `attempt` only.
2. `packages/daemon/test/apps-client.test.ts` — the two tests below.
3. `changelog.d/apps-publish-eproto.fixed.md` — one bullet:
   `- **A failed apps publish names the host it dialled.** A refused TLS handshake now says which apps domain was refused and to check its certificate, \`apps.domain\` or a web filter.`

### Failure modes

- Server without a certificate for the name, or a plaintext/alert answer from a
  filter: both are `EPROTO`; the message names both causes and claims neither.
- Close, reset, refused, DNS failure: the generic branch, now with the domain.
- Error with no `code`, or a non-string one: the generic branch.
- A very long custom `apps.domain`: the tail of the text is cut at 200
  characters; the domain and `EPROTO` come first.
- `baseUrl` override (tests only): the message names `domain`, not the base URL.
- Version skew, persistence, protocol: unaffected (a free-text message).

### Tests

Both red on today's code, on the message assertion.

1. **Real `fetch`:** a `node:net` server on `127.0.0.1`, port 0, answers the
   first bytes with the TLS alert `15 03 03 00 02 02 50` (`internal_error`) and
   ends; its socket `error` listener is a no-op. `AppsClient` with
   `baseUrl: https://127.0.0.1:<port>`, no `fetch` override, `renew(ID)` →
   `code: "network"`, `transient: true`; the message contains `DOMAIN`,
   `EPROTO` and `apps.domain`, not `speak TLS`, and is at most 200 characters.
   Close the server in `finally`.
2. **Other network error:** a fake `fetch` throwing `new Error("ECONNREFUSED")`
   → the message contains both `DOMAIN` and `ECONNREFUSED`.

Mutation check: remove the `EPROTO` branch → test 1 fails.

### Orchestrator decisions

- **D1 — keep the default `apps.tntcl.dev`.** *Recommended:* it is the owner's
  decision of 2026-12-05; the missing piece is on the server.
- **D2 — no fallback to a second domain.** *Recommended:* the domain is signed
  and part of every app URL; a silent fallback would hide this kind of fault.
- **D3 — change only the client message.** *Recommended:* the wrapper
  `the apps host refused (network)` (`session-apps.ts:223`) is also inexact for
  a network failure; left as debt to keep the diff to one `catch`.

## Execution

*— claude-sonnet-5-5, 2026-12-08*

**Load-bearing check re-run (passes).** `.tentacle/tmp/apps-publish-eproto/load-bearing.ts`:
a `node:net` server on `127.0.0.1:0` answers the first bytes with
`15 03 03 00 02 02 50` and ends; the real `fetch` (no CA env) rejects with
`code "EPROTO"`, message `EPROTO: The TLS handshake failed. Does the server speak
TLS on this port?`. Nothing contradicted the Implementation; all preconditions
held (`attempt` was the only `cannot be reached` site, both constructors pass
`domain`, `session-apps.ts:189-193` still caps at 200).

As built, in the Implementation's order:

1. `packages/daemon/test/apps-client.test.ts` — new `describe("AppsClient network
   message")`: the real-`fetch` refused-handshake case (loopback TLS-alert
   server, `baseUrl` override, `renew(ID)`; asserts `network`/`transient`, the
   domain, `EPROTO`, `apps.domain`, no `speak TLS`, ≤200 chars) and the fake
   `ECONNREFUSED` case (domain + error text). **Red first**, on the message
   assertion: `Received: "the apps host cannot be reached (EPROTO: …)"` and
   `"… (ECONNREFUSED)"` — 20 pass, 2 fail.
2. `packages/daemon/src/apps-client.ts:293-307` — only the non-timeout branch of
   `attempt`'s `catch`: `code === "EPROTO"` (read as
   `(error as { code?: unknown }).code`) gives the TLS message naming
   `this.domain`; every other error gives `(<domain>: <message>)`. The timeout
   branch and `code`/`transient` are unchanged. **Green:** 22 pass, 0 fail.
3. `changelog.d/apps-publish-eproto.fixed.md` — the one bullet from the plan.

**Mutation checks (pasted).**
- `code === "EPROTO"` → `code === "EPROTOx"`: test 1 fails,
  `Expected to contain: "apps.domain"` /
  `Received: "the apps host cannot be reached (apps.example.so: EPROTO: …)"`.
  Reverted, re-ran: 22 pass.

**Gate:** `bunx biome check` on the two changed files: clean. The full
`bun run check` is the orchestrator's after this; `packages/protocol/schema/protocol.json`
needs no regeneration (no schema change).

**Unverified:** the compiled binary was not rebuilt; the change is source-only
free text, and the failure it describes needs the server fix (Context «Owner
action»), outside this branch.

## Review

**APPROVE** — no HIGH or MEDIUM finding.

- **Gate:** typecheck clean; lint clean (3352 files); `bun run test` 25823 pass,
  24 skip, 0 fail (the diff adds no skip). Touched and neighbouring files: 61 pass.
- **Mutations** (each reverted, tree clean after): EPROTO branch disabled → test 1
  fails; domain dropped from the generic text → test 2 fails; EPROTO text pushed
  past 200 characters → test 1 fails.
- **End to end** (loopback, real `fetch`, `publishErrorText`): the default-domain
  EPROTO text is 179 characters and reaches the publish reason uncut;
  `ECONNREFUSED` shows the domain.
- **Premises:** one `cannot be reached` site, the 200 cap, `code`/`transient`
  unchanged: TRUE. The live symptom against the real domain was **not** re-run.
- **Attacks, nothing found:** a code matching on the old message text (none);
  a lease row or retry depending on it (`apps-lease.ts` uses the code); the
  uncapped share path (`share-tunnel.ts:268`, longer but complete); privacy
  (only loopback addresses; no user, host or key path in the diff).
- **§7:** no invariant touched. **Executor:** stayed within the plan.

*— claude-sonnet-5-5, 2026-12-08* (fresh context; `claude-opus-5-5` was requested
as the signature, but this session runs as `claude-sonnet-5-5`, the same model
that signs the plan and Execution, so shared blind spots are possible)
