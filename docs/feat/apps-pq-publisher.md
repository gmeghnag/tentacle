# feat/apps-pq-publisher — apps publisher: composite Ed25519 + ML-DSA-65

> **Status:** implementation (APPROVED — orchestrator, owner-delegated details)
> **Branch:** `feat/apps-pq-publisher`
> **Type:** feat · **Size:** M · **Blast:** cross-module · **Suited:** strong executor (DeepSeek) + fresh-context Opus review (a security path)
> **Changelog:** `changelog.d/apps-pq-publisher.security.md`

Slice **P6** of `docs/eval/pq-auth.md` (owner 2026-12-05 «andiamo con p6, p4 e p5»). Depends
only on P1 (`feat/pq-native-computer`, merged: `packages/transport/src/pq-bun.ts`). The ML-DSA
context rule is P3's decision O1 (`docs/feat/pq-ios-awslc.md:207`): FIPS 204 `ctx`, here
`"tentacle-apps/2"` exactly as the eval says (`pq-auth.md:404`).

## Context

*— claude-opus-5-5, 2026-12-05*

**Problem.** Every apps-host API call (create, update, renew, delete, live tunnel) is
authenticated by ONE Ed25519 signature: the daemon's key is a JWK in
`<configDir>/apps/publisher.json` (`packages/daemon/src/apps-key.ts:1-7,91-120`), sent as
`Tentacle-Key` + `Tentacle-Signature` (`packages/daemon/src/apps-client.ts:213-239`), verified
by `apps/apps-host/src/signed-request.ts:97-112`, and ownership is `record.ownerKey === key`
(`apps/apps-host/src/host-core.ts:160,740`). A quantum attacker who recovers the Ed25519 secret
from the public key (which travels in every request) could renew, overwrite or delete anyone's
app. This is preparation, not an emergency (`pq-auth.md:27-30`); the eval decided a hybrid:
**both** an Ed25519 and an ML-DSA-65 signature must verify (`pq-auth.md:402-409`).

**Constraints.** Native crypto only (D1: Bun's BoringSSL through `pq-bun.ts`); hybrid always;
no shim for old publishers (requests without `Tentacle-Key-PQ` get "update tentacle"; apps owned
by an old key serve until they lapse, `pq-auth.md:407-408`); deploy order **apps-host first,
then daemons**. The apps-host API is not in `protocol.json` (grep `Tentacle-Key|tentacle-apps|
ownerKey` over `packages/protocol/schema/protocol.json`: 0) → no `protocol.d/` note. Disjoint
from P5 / LV work: `packages/transport` E2E and `apps/mobile` are not touched.

**Step 1 (eval `:420`, `:472`) — does a ≥ 8 KB request header reach apps-host in
production?** **Yes → the header design stands; no signed body envelope.**
- **Caddy (2.11.9, systemd, layer4 listener wrapper).** The production config (copied
  read-only into `.tentacle/tmp/apps-pq-publisher/`) sets **no header limit anywhere**: the
  global block's only `servers :443` option is `listener_wrappers { layer4 … tls }`
  (`Caddyfile:26-37`), and the apps site (`apps/apps-host/deploy/Caddyfile.apps:15-41`, the file
  `04-apps-host.sh:9` installs) has `request_body { max_size 10MiB }` (`:22-24`, body only),
  `header`, and `reverse_proxy 127.0.0.1:4200` (`:31-36`) — no `max_header_size`. The layer4
  wrapper matches the TLS ClientHello SNI only (`Caddyfile:29`) and hands every other connection
  to `tls` unchanged (`Caddyfile:7-12`); it never parses HTTP.
- **Go default under it.** Caddy runs on Go's `net/http`; an unset `MaxHeaderBytes` falls back
  to `DefaultMaxHeaderBytes = 1 << 20 // 1 MB` (Go source, `src/net/http/server.go:913-923`; the
  field doc "If zero, DefaultMaxHeaderBytes is used", `:2937-2938`); HTTP/2's
  `maxHeaderListSize` derives from the same value (`src/net/http/h2_bundle.go:4483-4491`). Read
  from the Go toolchain installed on this Mac. **Not read:** Caddy's own
  `MaxHeaderSize → MaxHeaderBytes` wiring (fetching Caddy's source was not permitted in this
  session); Caddy documents `max_header_size` as defaulting to 1 MB, consistent with the above.
  **Covered by deploy step 1** (a 9 KB-header request against the live host, before deploying).
- **Bun.serve behind it (the binding limit).** Measured: a 15 KiB header passes, 15.9 KiB → 431
  (Repro below; matches `pq-auth.md:208-209`). The full composite request, including the four
  headers `reverse_proxy` adds, is **≈ 7 431 B** → 200. Margin ≈ 8.5 KiB.
- HTTP/3 (Caddy's 443/udp, `Caddyfile:13`) is not on the publisher's path: the daemon's client
  is Bun `fetch`. Not verified from source; deploy step 5 exercises the real path.

**Repro** (2026-12-05, Bun 1.4.3; `.tentacle/tmp/apps-pq-publisher/headers.ts`):

```ts
// P6 step 1 (local half): do the composite publisher headers pass Bun.serve, the
// process Caddy proxies to (127.0.0.1:4200)? Real sizes from pq-bun; the headers
// Caddy's reverse_proxy adds are simulated. Also finds Bun's own header ceiling.
import { bunPq } from "../../../packages/transport/src/pq-bun.ts";

const b64u = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const { pk, seed } = await bunPq.sigKeygen();
const msg = new TextEncoder().encode("tentacle-apps/2\nPOST\napps.tntcl.dev\n/v1/apps\n1\nn\nh");
const ml = await bunPq.sigSign(seed, msg, new TextEncoder().encode("tentacle-apps/2"));
const ed = new Uint8Array(64);
const sig = new Uint8Array(ed.length + ml.length);
sig.set(ed);
sig.set(ml, ed.length);
const composite: Record<string, string> = {
  host: "apps.tntcl.dev",
  "content-type": "text/html; charset=utf-8",
  "Tentacle-Key": b64u(new Uint8Array(32)),
  "Tentacle-Key-PQ": b64u(pk),
  "Tentacle-Date": String(Date.now()),
  "Tentacle-Nonce": b64u(new Uint8Array(16)),
  "Tentacle-Signature": b64u(sig),
  // what reverse_proxy adds upstream
  "X-Forwarded-For": "203.0.113.200",
  "X-Forwarded-Proto": "https",
  "X-Forwarded-Host": "apps.tntcl.dev",
  Via: "1.1 Caddy",
};
const size = (h: Record<string, string>) =>
  Object.entries(h).reduce((n, [k, v]) => n + k.length + 2 + v.length + 2, 0);
console.log(
  `lengths: key-pq ${composite["Tentacle-Key-PQ"]?.length} sig ${composite["Tentacle-Signature"]?.length}; header block ≈ ${size(composite)} B`,
);

const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("ok") });
const url = `http://127.0.0.1:${server.port}/v1/apps`;
const r = await fetch(url, { method: "POST", headers: composite, body: "x" });
console.log(`composite request → ${r.status}`);
for (const kib of [12, 15, 15.9, 16, 17]) {
  const pad = "a".repeat(Math.floor(kib * 1024));
  const s = (await fetch(url, { headers: { "X-Pad": pad } })).status;
  console.log(`X-Pad ${kib} KiB → ${s}`);
}
server.stop(true);
console.log(`bun ${Bun.version}`);
```

```
$ bun headers.ts
lengths: key-pq 2603 sig 4498; header block ≈ 7431 B
composite request → 200
X-Pad 12 KiB → 200
X-Pad 15 KiB → 200
X-Pad 15.9 KiB → 431
X-Pad 16 KiB → 431
X-Pad 17 KiB → 431
bun 1.4.3
```

Capability missing today: `rg -n "ML-DSA|Key-PQ" apps/apps-host/src packages/daemon/src/apps-*.ts`
→ 0 matches; `APPS_HEADERS` has four headers, Ed25519 only (`packages/protocol/src/apps-host.ts:43-58`).

## Implementation

*— claude-opus-5-5, 2026-12-05*

**APPROVED** (orchestrator; the owner delegated the details — no choice below weakens an
AGENTS §7 trust rule: the host is not an RPC peer, the change only adds a required signature).

### Load-bearing assumption

**The composite headers (≈ 7.4 KB with what Caddy adds) reach `Bun.serve` on the production
apps-host intact.** Proved locally for Bun (Repro: 200 at 7 431 B, 431 only from ~15.9 KiB) and
from the production config + Go source for Caddy (Context, Step 1). Residual (Caddy's own
wiring not read) is closed **before** any deploy by deploy step 1, a STOP if it fails.

Second, narrower: **Bun's ML-DSA-65 with `context` works in the compiled `bun-linux-x64`
binary** (`apps/apps-host/deploy/build.ts:14`). Same Bun pin as the Mac (P1 proved it there);
closed at runtime by a startup self-test (Design §6) that makes `systemctl is-active`
(`04-apps-host.sh:15`) fail instead of serving with a broken verifier.

### Preconditions

- **ML-DSA native seam exists:** `bunPq.sigKeygen / sigPublicKey / sigSign / sigVerify`
  (`packages/transport/src/pq-bun.ts:148-195`), ctx ≤ 255 B checked (`:81-85`), `sigVerify` is
  a predicate that returns `false` on any malformed input (`:180-195`); sizes pk 1952, sig
  3309, seed 32 (`packages/transport/src/pq-native.ts:23-27`); subpath export
  `@tentacle/transport/pq-bun` (`packages/transport/package.json:11`).
- **One signing site on the publisher:** `AppsClient.signedHeaders` (`apps-client.ts:213-239`),
  used by every call including the live tunnel's upgrade (`apps-client.ts:131`). Key loaded only
  by `loadOrCreateAppsKey` / `readAppsKey` (`session-apps.ts:120-122`, `share-tunnel.ts:321`).
- **One verify site on the host:** `checkSignedHeaders` (shape, before the body) +
  `verifySignedBody` (signature, then nonce) (`signed-request.ts:56-90,209-247`), called by
  `server.ts:392,420` and `live-server.ts:104,111`. Two pre-crypto *claims* read the raw
  `Tentacle-Key` for renewal priority: `server.ts:379-382`, `live-server.ts:98`.
- **Ownership, limits, nonces and takedowns all key on one string**, `SignedHeaders.key` →
  `ownerKey` (`host-core.ts:160,218-242,350,740`; nonce entry `${key}:${nonce}`,
  `signed-request.ts:152`). Records store it as a plain string (`records.ts:16-17`,
  `store.ts:88`). Operator takedowns accept a key as 43-ch base64url of 32 bytes
  (`operator-files.ts:56`).
- **Errors reach the user as the host's message** when the code is a known one
  (`apps-client.ts:277-291`); an unknown code fails `AppsErrorSchema` and degrades to "the apps
  host answered 400" (`:278-282`). `forbidden` is FINAL for a row (`session-apps.ts:776-782,622`).
- **The apps API carries its own version**, the first line of every signed payload
  (`apps-host.ts:12-13,73-74`) and `/healthz`'s `v` (`server.ts:577`); not `PROTOCOL_VERSION`.
- **Key file creation is race-free** by tmp + `link` (`apps-key.ts:86-119`, test
  `packages/daemon/test/apps-key.test.ts:75`); an unreadable file is refused, never replaced
  (`apps-key.ts:26-29`).

### Design

#### Orchestrator decisions

- **O1 — Headers, not a body envelope.** Step 1 passed (Context). `Tentacle-Key-PQ` is a header.
- **O2 — `APPS_API_VERSION` 1 → 2.** The signed payload's first line becomes `tentacle-apps/2`
  (so a v1 signature can never verify on v2, and vice versa), and `/healthz` answers `v: 2` —
  the deploy-order check (deploy step 4). Rejected: keep 1 (the payload line would lie about
  the scheme).
- **O3 — The v2 key is a NEW file, `<configDir>/apps/publisher-v2.json`, with a fresh Ed25519
  AND a fresh ML-DSA-65 seed, created by the existing tmp + `link` (EEXIST → read the winner's).
  `publisher.json` (v1) is never rewritten or deleted.** Reason: `ownerKey` hashes both keys, so
  keeping the old Ed25519 half buys nothing; a new file reuses the proven race-free primitive
  (two creators converge on ONE key) and keeps "never replaced" literally true; an older binary
  (downgrade) still reads its v1 file. Rejected: in-place upgrade of `publisher.json` (a rename
  or lock dance with a window where two seeds diverge); an ML-DSA seed derived from the Ed25519
  secret (a CRQC that recovers the Ed25519 secret would get both — not hybrid).
- **O4 — `ownerKey = base64url(SHA-256("tentacle-apps-key/2" ‖ edPk ‖ mldsaPk))`** (43 chars,
  32 bytes — the eval's formula, `pq-auth.md:406-407`). On the host it **replaces**
  `SignedHeaders.key`, so `host-core.ts` (ownership, rate limits, live caps, nonces, takedowns)
  is unchanged; operator takedown lines keep their format (`operator-files.ts:56`).
- **O5 — A request without `Tentacle-Key-PQ` → existing `bad_request`** with the message
  "this apps host needs a post-quantum publisher key: update tentacle on this computer". No new
  error code: an older client would fail to parse it and show only "answered 400"
  (`apps-client.ts:278-282`).
- **O6 — apps-host verifies ML-DSA through `bunPq.sigVerify`** (new dependency
  `@tentacle/transport` in `apps/apps-host/package.json`, as `apps/relay/package.json:17`), and
  runs a **startup self-test** (keygen → sign → verify with ctx, and a wrong-ctx verify must be
  `false`) before listening; failure → log + exit 1.
- **O7 — Signature layout `Tentacle-Signature = base64url(Ed25519 sig (64) ‖ ML-DSA sig (3309))`**,
  4498 chars, fixed offsets; Ed25519 checked first, then ML-DSA; **both** must be true.
- **O8 — Host `forbidden` message names the upgrade:** "this app belongs to another publisher
  key (apps published before tentacle's post-quantum publisher key cannot be renewed: publish
  again)". An upgraded daemon renewing a pre-upgrade app gets `forbidden` (FINAL row) — the
  eval's accepted "serve until they lapse".
- **O9 — Daemon `readAppsKey` with only a v1 file** answers the explicit reason "the publisher
  key predates post-quantum signing; apps published with it cannot be renewed — publish again"
  (not "there is no publisher key").

#### 1. Shared truth — `packages/protocol/src/apps-host.ts` (no crypto, as today `:7-8`)

- `APPS_API_VERSION = 2`.
- `APPS_HEADERS.keyPq = "Tentacle-Key-PQ"` (base64url of the 1952-byte ML-DSA-65 public key,
  2603 chars); doc of `signature` → the composite, 4498 chars.
- Constants: `APPS_KEY_BYTES = 32` (unchanged, Ed25519), `APPS_PQ_KEY_BYTES = 1952`,
  `APPS_ED25519_SIGNATURE_BYTES = 64`, `APPS_PQ_SIGNATURE_BYTES = 3309`,
  `APPS_SIGNATURE_BYTES = 3373` (the header's decoded length), `APPS_PQ_CONTEXT =
  "tentacle-apps/2"`, `APPS_OWNER_KEY_LABEL = "tentacle-apps-key/2"`.
- `appsOwnerKeyMaterial(edPk, pqPk): Uint8Array` = UTF-8(label) ‖ edPk ‖ pqPk (length-checked,
  throws on a wrong length). Both ends hash it with `node:crypto` `createHash("sha256")`
  (sync — the host needs it before any await, in the pre-crypto claim) and base64url it.
- `appsSigningPayload` unchanged in shape; its first line follows `APPS_API_VERSION`.

#### 2. Host — `apps/apps-host/src/signed-request.ts`

- `checkSignedHeaders`: if `Tentacle-Key-PQ` is absent → O5's `bad_request`. Else every value
  canonical and of **exact** length via the existing `binary()` (`:47-54`): key 43, key-PQ 2603,
  signature 4498, nonce 22 — so an oversize value is refused before any decode or crypto. Then
  `ownerKey` (O4). `SignedHeaders` becomes `{ key: ownerKey, edKey, pqKey, edSignature,
  pqSignature, date, dateMs, nonce }`.
- `verifies(request, payload)`: Ed25519 over the payload (as `:97-112`) **AND**
  `bunPq.sigVerify(pqKey, payload, pqSignature, utf8(APPS_PQ_CONTEXT))`. Then the nonce, as today
  (a forged request never burns a nonce).
- `claimKeyOf(headers): string` — the owner key the headers claim, or `""` when malformed (the
  pre-crypto renewal claim). Cost: two base64 decodes + one SHA-256 over 1 983 B.
- `pqSelfTest(): Promise<boolean>` (O6).

#### 3. Host wiring

- `server.ts:379-382` and `live-server.ts:98`: the claim key = `claimKeyOf(req.headers)`
  (instead of the raw `Tentacle-Key`), so a live app's owner keeps its renewal priority.
- `main.ts`: `await pqSelfTest()` before the server starts; false → stderr line + exit 1.
- `host-core.ts:741`: O8's message. `records.ts:16`: doc — `ownerKey` is the v2 owner key;
  records written before v2 hold the Ed25519 key and can never match one (different 32-byte
  values; matching would need a SHA-256 preimage).

#### 4. Publisher — `packages/daemon/src/apps-key.ts`, `apps-client.ts`

- File `apps/publisher-v2.json`, 0600 in the 0700 dir (as today):
  `{"v":2,"ed25519":{"kty":"OKP","crv":"Ed25519","d":…,"x":…},"mldsa65":{"seed":"<43-ch b64url>"}}`.
  Read: `v !== 2` or any field malformed → `unusable` (never replaced, never quoting key
  material, as `:80-83`); the ML-DSA public key is derived from the seed with
  `bunPq.sigPublicKey` (one source of truth, nothing stored twice).
- `AppsKey` → `{ publicKey (Ed25519, 43), pqPublicKey (2603), ownerKey (43), sign(bytes) →
  composite 3373 B }`; `sign` = Ed25519 ‖ `bunPq.sigSign(seed, bytes, ctx)`.
- `loadOrCreateAppsKey`: unchanged algorithm, new path and record (O3). `readAppsKey`: O9.
- `apps-client.ts:233-238`: add `[APPS_HEADERS.keyPq]: key.pqPublicKey`; the signature
  header carries the composite (already `encodeBase64Url(signature)`).

#### 5. Ops doc — `docs/ops/apps-host-deploy.md`

`/healthz` examples → `{"ok":true,"v":2}` (`:64,:132`); the manual signed-publish smoke script
(`:142-177`) signs the composite (Ed25519 ‖ ML-DSA with ctx) and sends `Tentacle-Key-PQ`.

#### 6. Deploy — apps-host FIRST, then daemons (orchestrator; the owner runs the root steps)

No server is touched by the executor or the planner. After merge, gate green on `main`:

1. **Pre-deploy probe (read-only, from the laptop — STOP if not 200):**
   `bun -e 'const r=await fetch("https://apps.tntcl.dev/healthz",{headers:{"x-pad":"a".repeat(9000)}});console.log(r.status, await r.text())'`
   → `200 {"ok":true,"v":1}`. This is the production Caddy + Bun path with a header larger
   than the composite one (closes the Caddy residual of Step 1). A 431/400/connection reset →
   do not deploy; reopen the plan (signed body envelope, eval `:472`).
2. **Owner, on the relay host (root):** keep a rollback copy:
   `cp -p /opt/tentacle-apps-host/tentacle-apps-host /opt/tentacle-apps-host/tentacle-apps-host.prev`
   (`04-apps-host.sh:14` replaces the binary with no backup).
3. **Owner:** run the existing `04-apps-host.sh` from the merged `main` (no `SYNC_STATE`). It
   builds `bun-linux-x64`, installs, `systemctl restart apps-host`, checks `is-active` (the
   startup self-test makes a broken ML-DSA fail here) and reloads Caddy
   (`04-apps-host.sh:5,7-9,14-15`; `Caddyfile.apps` is unchanged by this task).
4. **Verify the host:** `curl -sS https://apps.tntcl.dev/healthz` → `{"ok":true,"v":2}`. Optional: a
   publish from a not-yet-upgraded tentacle shows "…update tentacle on this computer".
5. **Then the daemons:** install the new tentacle build (`~/bin/tentacle`), and restart the
   owner's `serve` daemon(s) (ask the owner first — standing rule). One real publish from an
   upgraded daemon → the URL serves; `publisher-v2.json` exists (0600); a renew succeeds (the
   daemon log `renew` line, or `update` of the same page).
6. **Rollback:** `.prev` back + `systemctl restart apps-host` — but then upgraded daemons cannot
   publish (old host refuses the 4498-ch signature as malformed) until the host is re-deployed;
   roll both or neither.

Apps already published keep serving until their leases lapse (no host-side migration).

### Files

Dependency order; smallest diff.

1. `packages/protocol/src/apps-host.ts` — §1. `packages/protocol/test/apps-host.test.ts` —
   `:23` version 2, `:25` headers, `:34` payload line; owner-key material layout.
2. `apps/apps-host/package.json` (+ `@tentacle/transport: workspace:*`) and `bun.lock`
   (`bun install` — workspace link only).
3. `apps/apps-host/src/signed-request.ts` — §2. `server.ts:379-382`, `live-server.ts:98`,
   `main.ts`, `host-core.ts:741`, `records.ts:16` — §3.
4. `packages/daemon/src/apps-key.ts`, `packages/daemon/src/apps-client.ts:233-238` — §4.
5. Tests: `apps/apps-host/test/support/publisher.ts` (composite test publisher with knobs for
   bad variants), `signed-request.test.ts`, `server.test.ts:316` (`v: 2`),
   `publisher-compat.test.ts`, `packages/daemon/test/apps-key.test.ts`,
   `packages/daemon/test/apps-client.test.ts:34,126`; whatever else imports the test publisher
   (`live.test.ts`, `share-tunnel.test.ts` — follow the compiler).
6. `docs/ops/apps-host-deploy.md` — §5.
7. `changelog.d/apps-pq-publisher.security.md` — one bullet:
   `- **Post-quantum apps publishing.** Publishing, renewing and deleting apps is now signed with Ed25519 AND ML-DSA-65 (both must verify), with a new publisher key in \`apps/publisher-v2.json\`. Pages published before this update stay online until their lease lapses; publish them again to keep them (new address).`

Not touched: `packages/transport` (only imported), `apps/mobile`, `PROTOCOL_VERSION` /
`protocol.d/`, `Caddyfile.apps`.

### Failure modes

| Failure | What happens / how it converges |
|---|---|
| Old daemon → new host (no `Tentacle-Key-PQ`) | `bad_request` "…update tentacle on this computer" (O5); shown verbatim. Its apps lapse on TTL. |
| New daemon → old host (deploy order violated) | Old host: 4498-ch signature ≠ 86 → `bad_request` "missing or malformed signature headers" (`signed-request.ts:64-75`). Nothing written. Fixed by deploying the host (hence the order). |
| Upgraded daemon renews/updates a pre-upgrade app | `ownerKey` differs → `forbidden` with O8's message → FINAL row (`session-apps.ts:622`); the page lapses; publish again. |
| Upgraded daemon, only `publisher.json` (v1) on disk, non-create path | O9's explicit reason, no file created (a create path makes v2). |
| Only one half valid (Ed25519 or ML-DSA forged/zero) | `bad_signature`; nonce not burned. |
| Halves swapped / signature of wrong length / Ed25519-only (86 ch) | Swapped: both checks fail at fixed offsets → `bad_signature`. Wrong length → `bad_request` before crypto. |
| Oversize header (any value longer than its exact length) | `bad_request` before decode/crypto; beyond ~15.9 KiB total, Bun answers 431 itself. |
| Mixed keys (victim's Ed25519 + attacker's ML-DSA, or the reverse) | Different `ownerKey` → `forbidden` on the victim's app. |
| ML-DSA signed with another ctx, or over a `tentacle-apps/1` payload | `bad_signature`. |
| Replayed composite request | `replay` (nonce keyed by `ownerKey`), unchanged rule. |
| Two processes create the v2 key at once | `link` EEXIST → both read ONE file (existing race test, new path). |
| `publisher-v2.json` unreadable / unknown `v` / malformed | `unusable`, never replaced, message never quotes key material. |
| ML-DSA missing in the compiled linux binary | Startup self-test fails → exit 1 → `04-apps-host.sh` `is-active` fails; roll back with `.prev`. |
| Production proxy header limit < 8 KB | Deploy step 1 STOPs before anything changes; plan reopens (signed body envelope). |
| Verify cost (DoS) | Rate limits stay before crypto (`server.ts:383-388`); ML-DSA verify ≈ 0.055 ms (`pq-auth.md:98-99`); the claim's SHA-256 over 1 983 B is microseconds. |

### Tests

Red before green (AGENTS §9): each test below is written first and shown failing on the
current code on its assertion (not an import error — where a new export is needed, land the
export as a stub first). Mutations recorded in Execution.

1. **Each half alone refused** (`signed-request.test.ts`, and once through `server.ts`):
   valid Ed25519 ‖ zero ML-DSA → `bad_signature`; zero Ed25519 ‖ valid ML-DSA →
   `bad_signature`; an Ed25519-only 86-ch signature → `bad_request`. Nonce not burned in each
   (a following valid request with the same nonce succeeds).
2. **Swapped halves refused:** ML-DSA ‖ Ed25519 (same total length) → `bad_signature`.
3. **Oversize header refused:** `Tentacle-Key-PQ` of 2604 chars and of 15 000 chars,
   `Tentacle-Signature` of 4499 → `bad_request`; one char short → `bad_request`.
4. **Missing `Tentacle-Key-PQ`** (the v1 header set from an old publisher) → `bad_request`
   whose message contains "update tentacle".
5. **`ownerKey` changes with either key:** pinned derivation vector (fixed ed/pq bytes →
   43-ch value); same Ed25519 + other ML-DSA ⇒ different; other Ed25519 + same ML-DSA ⇒
   different; through the host: create with publisher A, update with A′ (A's Ed25519, another
   ML-DSA) → `forbidden` with O8's message.
6. **Replayed nonce still refused** with a valid composite request → `replay`.
7. **Context bound:** ML-DSA signed with ctx `""` or `"tentacle-apps/1"` → `bad_signature`;
   a payload whose first line is `tentacle-apps/1` → `bad_signature`.
8. **Renewal claim uses the owner key:** a live app's owner renews into a full nonce cache via
   its reserve (existing reserve test, now composite) — proves `claimKeyOf` matches
   `ownerKey`.
9. **Daemon key file:** creates `publisher-v2.json` `{v:2,…}` 0600 in 0700; 4 concurrent
   creators → one key; an existing v1 `publisher.json` is byte-identical afterwards; unknown
   `v`/malformed → `unusable`, file untouched; v1-only + `readAppsKey` → O9 reason;
   `sign` output = 3373 B whose halves verify (Ed25519 with `x`, ML-DSA with the derived pk +
   ctx).
10. **Client headers:** `apps-client` sends exactly the five headers; the composite verifies
    with the protocol constants.
11. **End to end** (`publisher-compat.test.ts`, the real daemon key + client against the real
    host): create → renew → update → delete passes; the stored record's `ownerKey` ===
    `key.ownerKey`.
12. **`/healthz` → `{ ok: true, v: 2 }`**; **startup self-test** true on Bun, and `main`
    exits non-zero when it is false (injected).
13. **Constants agree:** protocol's `APPS_PQ_KEY_BYTES` / `APPS_PQ_SIGNATURE_BYTES` ===
    transport's `MLDSA_PUBLIC_KEY_BYTES` / `MLDSA_SIGNATURE_BYTES`.

Mutations (each must turn a test red, then revert): skip the ML-DSA verify (→ 1); skip the
Ed25519 verify (→ 1); `ownerKey` = the Ed25519 key only (→ 5); drop the ctx on verify (→ 7);
claim key = raw `Tentacle-Key` (→ 8); create v2 with `writeFileSync` over the path instead of
`link` (→ 9, race).

Gate: `bun run check` (typecheck incl. `tsc -p apps/apps-host`, lint clean, full test).

## Execution

*— claude-opus-5-5, 2026-12-05*

**Load-bearing check re-run first** (`bun .tentacle/tmp/apps-pq-publisher/headers.ts`, Bun
1.4.3): `header block ≈ 7431 B`, `composite request → 200`, `X-Pad 15 KiB → 200`,
`15.9 KiB → 431` — identical to the Repro. Holds; proceeded.

**As built, in plan order** (red shown on the assertion before each green; new exports
landed as stubs first):

1. **Protocol** `packages/protocol/src/apps-host.ts` — `APPS_API_VERSION = 2`,
   `APPS_HEADERS.keyPq`, the size/context/label constants, `appsOwnerKeyMaterial`
   (length-checked). Red: 4 fail (`Expected: 2 / Received: 1`, payload line, sizes `0`,
   material `0`) → 9/9.
2. `apps/apps-host/package.json` + `bun.lock` (one line: the workspace link).
3. **Host** `signed-request.ts` — O5 refusal when `Tentacle-Key-PQ` is absent; exact-length
   `binary()` for key 43 / key-PQ 2603 / signature 4498 / nonce 22; `SignedHeaders` =
   `{ key: ownerKey, edKey, pqKey, edSignature, pqSignature, date, dateMs, nonce }`;
   `verifies` = Ed25519 then `bunPq.sigVerify(…, ctx)`; `claimKeyOf`; `pqSelfTest`.
   Red: 14 fail → 20/20. Wiring: `server.ts:381` and `live-server.ts:102` claim via
   `claimKeyOf`; `host-core.ts:741` O8 message; `records.ts` doc; `main.ts` —
   `requirePqSelfTest(selfTest = pqSelfTest, fail = stderr + exit 1)` awaited before
   `startAppsHost`. Red: overload "full address map" (claim key), server O8 test, main
   self-test → green.
4. **Daemon** `apps-key.ts` — `publisher-v2.json` `{v:2, ed25519:{JWK}, mldsa65:{seed}}` via
   the same tmp + `link`; ML-DSA pk derived from the seed; `AppsKey` gains `pqPublicKey`,
   `ownerKey`; `sign` = Ed25519 ‖ ML-DSA(ctx). v1-only → `{ok:false, missing:true}` with
   O9's reason (so the create path still makes v2). Red: 11 fail → 12/12.
   `apps-client.ts:235` adds `Tentacle-Key-PQ`. Red: 1 fail (header `undefined`) → green.
5. **Tests** as listed (1–13); `publisher-compat` asserts the stored `ownerKey ===
   key.ownerKey`.
6. `docs/ops/apps-host-deploy.md` — `/healthz` `v:2`, composite smoke script, the key paragraph.
7. `changelog.d/apps-pq-publisher.security.md` — the bullet as planned.

**Drift from Implementation (and why):**
- `apps/apps-host/tsconfig.json` (not in Files): `"lib": ["ES2023", "DOM", "DOM.Iterable"]`.
  `tsc -p apps/apps-host` failed on `pq-bun.ts`'s `CryptoKeyPair` / `BufferSource` (the root
  project gets them through React's types); `DOM` alone broke `Object.fromEntries(Headers)`
  in `share-tunnel.test.ts`, hence `DOM.Iterable`. `packages/transport` left untouched.
- **Extra test** `live.test.ts` "a full address map: the live app's owner still dials its
  tunnel": the plan's mutation 5 on `live-server.ts` (raw `Tentacle-Key` claim) survived
  every existing test — a gap; this test is red under it.
- The test publisher's `key` is the **owner key** (what the host logs, limits and takes down
  by), plus `edKey` / `pqKey`; `createPublisher({ed|pq})` builds the mixed-key cases.
- `main.ts`'s start log prints `apps API v${APPS_API_VERSION}` (was a literal `v1`).
- O5 applied literally: ANY request without `Tentacle-Key-PQ` (an unsigned one too) gets the
  "update tentacle" `bad_request`.

**Mutations** (each red, then reverted; `git diff` checked for leftovers):

| Mutation | Red |
|---|---|
| skip ML-DSA verify (`return true`) | 4 fail — each-half-alone (unit + server), other key, context |
| skip Ed25519 verify | 3 fail — each-half-alone (unit + server), other key |
| `ownerKey` = Ed25519 key only | 5 fail — pinned vector, mixed-key `forbidden`, names-the-key, … |
| verify with empty ctx | 9 fail — incl. context-bound and v1-payload |
| server claim = raw `Tentacle-Key` | 1 fail — overload "full address map" |
| live claim = raw `Tentacle-Key` | 1 fail — new live test (owner never opens) |
| v2 created by `writeFileSync` over the path | 1 fail — four racing creators |

**Narrow gate:** 28 files (protocol apps-host + json-schema, all `apps/apps-host/test`, daemon
apps-*/session-apps/share tests, posix-only, changelog) → **489 pass, 0 fail**;
`tsc -p apps/apps-host` clean; `biome check` on the 20 changed files clean. Full
`bun run check` left to the orchestrator's gate.

**Unverified:** ML-DSA inside a `bun build --compile` binary (a probe needed an approval I
did not have). Covered by the startup self-test at deploy step 3 (`is-active` fails).

## Review

*— claude-opus-5-5, 2026-12-05* (fresh context; same model as the planner, different from the
DeepSeek executor)

**Verdict: APPROVE-WITH-NITS** — no HIGH/MEDIUM finding.

**Gate.** Touched files (19 files): 349 pass, 0 fail. `bun run lint` clean; `bun run typecheck`
clean (incl. `tsc -p apps/apps-host`). Full `bun run test`: 24 886 pass, 16 skip, 1 fail —
`packages/cli/test/oneshot-session.test.ts` "10: an MCP tool is in the first request" timed
out (10 054 ms) under parallel load; alone 12/12 pass; that file is not in this diff (flake).
Mobile e2e not run: nothing under `apps/mobile` changed.

**Mutations (each red, then reverted; `git status` clean afterwards):** skip ML-DSA verify → 4
fail; ML-DSA ctx dropped → publisher-compat fails; skip Ed25519 → 3 fail; owner key = Ed25519
only → 6 fail; renewal claim = raw `Tentacle-Key` in `server.ts` → 1 fail, in `live-server.ts`
→ 1 fail; v2 create with `writeFileSync` instead of `link` → racing-creators test fails;
O9 reason dropped → 1 fail. **Survives:** `pqSelfTest` `good && !wrongContext` →
`good || !wrongContext` (no test drives a broken verifier through it).

**Attacks tried.** (1) Mixed keys / swapped halves / one half valid → refused at fixed offsets,
owner key covers both halves (tests + mutation). (2) Oversize or short header values →
`binary()` checks exact string length before decoding (`signed-request.ts:65-72`). (3) Malformed
ML-DSA key → `sigVerify` is a predicate (`pq-bun.ts:185-195`), so no throw and no 500. (4) An
upgraded daemon with only v1 keys renewing old rows → `missing` → transient retry until the
lease lapses, then `forbidden` (FINAL) once v2 exists: as planned. (5) Takedowns and limits key
on the stored `ownerKey` string; old records still match old Ed25519 takedown lines. (6) Privacy
scan of added lines: only RFC 5737 or loopback addresses. Nothing found.

**Nits.** N1: the self-test's own logic isn't covered by a test (surviving mutation above).
N2: `apps/apps-host/tsconfig.json` adds the `DOM` lib to a server-only project, so `window` and
`document` would typecheck there. **Unverified:** ML-DSA in a `bun build --compile` binary. The
compile probe needed an approval I didn't have; deploy step 3's self-test plus `is-active`
covers it.

**Executor.** Followed the plan's files and order. Tests are non-vacuous on every planned
mutation. The report was honest about the unverified compile step.
