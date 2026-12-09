# feat/web-pq-webcrypto — WebCrypto ML-KEM/ML-DSA backend for the browser (slice S1)

> **Status:** implementation — **APPROVED** (orchestrator delegation, 2026-12-09); gate verified (Chrome 158 stable default-on)
> **Branch:** `feat/web-pq-webcrypto`
> **Size:** M · **Blast:** cross-module · **Suited:** strong model executes; fresh-context Review (transport seam)
> **Changelog:** none (no user-visible surface until `apps/web`, S5)

## Context

*— claude-opus-5-5, 2026-12-09*

Slice S1 of `docs/eval/web-client.md` (slice table, `web-client.md:328`;
design W1, `web-client.md:191`; owner Q1, `web-client.md:426`: v1 =
Chrome/Edge only, native WebCrypto ML-KEM/ML-DSA, no noble/WASM). The
deliverable is a `pq-webcrypto` backend beside `pq-bun.ts` (`bunPq:
PqNative`, `packages/transport/src/pq-bun.ts:100`; interface `PqKem & PqSign`,
`packages/transport/src/pq-native.ts:49-78`), with handle-based ML-DSA (the
private key a non-extractable `CryptoKey`), a browser feature detect, and a
headless-Chrome repro that completes an E2E v4 handshake against a test
daemon. Noise/E2E wire unchanged.

Note: `TODO.md` carries no `feat/web-pq-webcrypto` item yet (grep finds
none); the orchestrator should add the index line.

**Gate before any plan (owner Q1, `web-client.md:411`, `:426`):** re-check
that Chrome **stable** ships WebCrypto ML-KEM/ML-DSA **on by default**. The
eval verified only the Chrome 154 beta notes (`web-client.md:133-138`). If
stable does not ship it, the task stops here: no flag-gated code.

### Finding (2026-12-09 03:40, orchestrator): VERIFIED — Chrome stable ships it on by default

Run by the orchestrator (the planner had no Bash/Chrome): the planner's own
probe (`.tentacle/tmp/web-pq-webcrypto/probe.html`) in **Chrome 158.0.8127.108
stable**, default flags, headless:

```
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --disable-gpu \
  --user-data-dir=<tmp> --virtual-time-budget=5000 --dump-dom file://<…>/probe.html
{"supportsFn":"function","encapsulateBits":"function","decapsulateBits":"function","getPublicKey":"function",
 "kem":"ok ct=1088 ss=32 eq=true","kemRawPub":1184,
 "dsa":"ok sig=3309 pub=1952 verify=true extractable=false","dsaPrivExport":"refused InvalidAccessError",
 "supportsMlDsa":true,"supportsMlKem":true}
```

ML-KEM-768 and ML-DSA-65 (with `context`) work on stable with no flag; a
non-extractable ML-DSA private key refuses `pkcs8` export. The gate holds: the
plan may proceed. The same headless command is the executor's Chrome repro harness.

*— claude-opus-5-5, 2026-12-09 (orchestrator)*

### Finding (2026-12-09): NOT verified — blocked on tool access

- The Chrome installed on the planning Mac is **158.0.8127.108** (stable
  channel; read from the app bundle's `Info.plist`). That is four milestones
  after the 154 beta, so default-on is *plausible*, but plausible is not
  verified.
- Web check: WebSearch and WebFetch (chromestatus, the Chrome 154 beta post,
  the 154/155 release notes) were **denied by the permission system**.
- Empirical check: running Chrome (even `--version`) **requires an approval**
  that the planner could not get in this chain.

So the load-bearing fact is unknown, and per the stop rule (AGENTS §0,
"escalate, don't spin") the planner stops here instead of drafting a plan on
an unverified foundation.

**Repro (the deciding check, not yet run):** run it from
`.tentacle/tmp/web-pq-webcrypto/`. It uses a fresh profile and no
`--enable-features` / `--enable-experimental-web-platform-features`, so what
it prints is stable's default behaviour:

```sh
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new \
  --disable-gpu --no-first-run --user-data-dir="$PWD/profile" \
  --virtual-time-budget=5000 --dump-dom "file://$PWD/probe.html"
```

`probe.html`:

```html
<!doctype html><html><body><pre id="out">pending</pre><script>
(async () => {
  const r = {};
  const s = crypto.subtle;
  r.supportsFn = typeof SubtleCrypto.supports;
  r.encapsulateBits = typeof s.encapsulateBits;
  r.decapsulateBits = typeof s.decapsulateBits;
  r.getPublicKey = typeof s.getPublicKey;
  try {
    const kem = await s.generateKey({ name: "ML-KEM-768" }, false, ["encapsulateBits", "decapsulateBits"]);
    const { sharedKey, ciphertext } = await s.encapsulateBits({ name: "ML-KEM-768" }, kem.publicKey);
    const ss = await s.decapsulateBits({ name: "ML-KEM-768" }, kem.privateKey, ciphertext);
    r.kem = `ok ct=${ciphertext.byteLength} ss=${ss.byteLength} eq=${new Uint8Array(sharedKey).join() === new Uint8Array(ss).join()}`;
    const spki = await s.exportKey("raw-public", kem.publicKey);
    r.kemRawPub = spki.byteLength;
  } catch (e) { r.kem = "ERR " + e.name + ": " + e.message; }
  try {
    const k = await s.generateKey({ name: "ML-DSA-65" }, false, ["sign", "verify"]);
    const ctx = new TextEncoder().encode("tentacle-e2e/4 initiator");
    const msg = new Uint8Array(32);
    const sig = await s.sign({ name: "ML-DSA-65", context: ctx }, k.privateKey, msg);
    const ok = await s.verify({ name: "ML-DSA-65", context: ctx }, k.publicKey, sig, msg);
    const pub = await s.exportKey("raw-public", k.publicKey);
    r.dsa = `ok sig=${sig.byteLength} pub=${pub.byteLength} verify=${ok} extractable=${k.privateKey.extractable}`;
    try { await s.exportKey("pkcs8", k.privateKey); r.dsaPrivExport = "EXPORTED"; } catch (e) { r.dsaPrivExport = "refused " + e.name; }
  } catch (e) { r.dsa = "ERR " + e.name + ": " + e.message; }
  try { r.supportsMlDsa = SubtleCrypto.supports?.("generateKey", "ML-DSA-65"); r.supportsMlKem = SubtleCrypto.supports?.("generateKey", "ML-KEM-768"); } catch (e) { r.supports = "ERR " + e.message; }
  r.ua = navigator.userAgent.replace(/\(.*?\)/, "(…)");
  document.getElementById("out").textContent = JSON.stringify(r);
})();
</script></body></html>
```

**Pass criterion:** `kem` = `ok ct=1088 ss=32 eq=true`, `kemRawPub` = 1184,
`dsa` = `ok sig=3309 pub=1952 verify=true extractable=false`,
`dsaPrivExport` = `refused …` (sizes = `pq-native.ts:17-25`). Any `ERR
NotSupportedError` ⇒ not default-on in stable ⇒ the task stays stopped and the
finding is recorded here. A chromestatus entry marked "Shipped" for the
milestone ≤ 158 is accepted as equivalent written evidence.

**Decision needed (orchestrator):** grant this chain either web access
(chromestatus / developer.chrome.com) or permission to run headless Chrome,
or run the probe above and paste its output here, then re-run the planner.

## Implementation

*— claude-opus-5-5, 2026-12-09*

**APPROVED** — every choice below is a recommended option under the owner's
delegation; none weakens an AGENTS §7 trust rule (the wire, the daemon's
authorize and the registry are untouched; the browser stays an untrusted
initiator), so there are no owner questions.

### Load-bearing assumption

**The E2E v4 handshake needs exactly three things from a crypto backend — a
`PqKem`, a `PqIdentity {publicKey, sign}` and a `PqVerify` — and nothing in the
Noise/client stack it runs on needs Bun or Node.** If true, the web backend is a
leaf module and the wire is untouched.

- The three seams: `NoiseChannelOptions.kem: PqKem`, `.identity: PqIdentity`,
  `.verify: PqVerify` (`packages/transport/src/noise-channel.ts:155-174`);
  `PqIdentity` is `{publicKey, sign(message, context)}` (`:142-146`), called
  only through `signStep` (`:95-106`) and `verifyStep` (`:109-124`). Nothing
  in the handshake reads a seed: the computer and the tests close a seed over
  `sign` (`packages/transport/test/support/pq-test-identity.ts:27`,
  `packages/daemon/src/device-accept.ts:208`), so a closure over a
  non-extractable `CryptoKey` fits the same slot.
- Browser-bundleable, **verified 2026-12-09** (scratch
  `.tentacle/tmp/web-pq-webcrypto/bundle.ts`): `Bun.build({target:
  "browser"})` of an entry importing `noise-channel.ts`,
  `client/src/secure-channel.ts` and `client/src/index.ts`
  (`webSocketCarrierFactory`, `RemoteClient`) →

  ```
  success true outputs 1
  bytes 601394
  node: imports []
  require(node: []
  Bun.* refs []
  process.* refs []
  ```

### Preconditions

- **Chrome stable default-on** — the Finding above (Chrome 158 probe):
  ML-KEM-768 encaps/decaps, ML-DSA-65 with `context`, `raw-public` export,
  non-extractable private key refusing `pkcs8`.
- **Bun's WebCrypto runs the same handle-based calls**, so the backend is
  unit-testable under `bun test` with no browser — verified 2026-12-09
  (`.tentacle/tmp/web-pq-webcrypto/bun-handle.ts`, Bun 1.4.5):

  ```
  {"sig":3309,"pk":1952,"extractable":false,"bunVerify":true,"bunVerifyWrongCtx":false,
   "pkcs8":"refused InvalidAccessError","raw-seed":"refused InvalidAccessError","kemCross":true}
  ```

  i.e. a non-extractable ML-DSA key signs by handle, `bunPq.sigVerify` accepts
  it and rejects a wrong context, and ML-KEM interoperates with `bunPq`.
- `pq-bun.ts` already uses the browser's API shape (`PqSubtle`,
  `packages/transport/src/pq-bun.ts:33-68`; calls `:107-195`), and its
  `getPublicKey`/`raw-seed` members are the only Bun-specific ones — the web
  backend needs neither.
- The seed-based `PqSign` (`pq-native.ts:66-76`) **cannot** be implemented
  with a non-extractable key (`sigKeygen` returns the seed). It has no
  handshake caller; the handshake takes `PqIdentity` (above).
- `PqKem.backend` is a closed union `"bun-boringssl" | "cryptokit" | "aws-lc" |
  "none"` (`pq-native.ts:54`); its only consumers assign it or log it
  (`apps/mobile/App.tsx:433`, `noise-channel.test.ts:1855`) — no exhaustive
  switch, so adding a member is additive.
- The daemon's `/e2e` route has no Origin check (`packages/daemon/src/ws-server.ts:413-417`),
  so a page on `http://127.0.0.1:<port>` can dial a test daemon; an
  unregistered key with no pairing window is denied by the authority.
- Test-daemon pattern to copy for the repro: `store()` + `serve()` + `addDevice`
  + `initialize` over `RpcPeer` (`packages/daemon/test/ws-device-route.test.ts:140-215`).

### Design

One new leaf module, `packages/transport/src/pq-webcrypto.ts`, reached only
through a new subpath `@tentacle/transport/pq-webcrypto` (like `pq-bun`,
`packages/transport/package.json` `exports`). It imports only `./pq-native.ts`
(values) and `import type` from `./noise-channel.ts` (erased).

```ts
export interface WebPqIdentity extends PqIdentity {}          // {publicKey, sign}; no key, no seed exposed
export interface WebCryptoPq extends PqKem {                   // backend: "webcrypto"
  readonly sigVerify: PqVerify;
  generateIdentity(): Promise<WebPqIdentity>;
}
export function webCryptoPq(subtle: SubtleCrypto): WebCryptoPq;
export type WebPqRefusal =
  "no-webcrypto" | "no-ml-kem" | "no-ml-dsa" | "context-ignored" | "key-extractable";
export function detectWebCryptoPq(subtle: SubtleCrypto | undefined):
  Promise<{ readonly ok: true; readonly pq: WebCryptoPq } | { readonly ok: false; readonly reason: WebPqRefusal }>;
```

- **KEM:** `kemKeygen`/`kemEncaps`/`kemDecaps` are `pq-bun.ts:107-146`
  verbatim in behaviour: same length checks, same `PqError` messages (the
  FIPS 203 encapsulation-key refusal), `dk` an opaque handle around a
  non-extractable `CryptoKey`, results copied into exact-length `Uint8Array`s.
  The shared constants come from `pq-native.ts:13-27`.
- **Identity (handle-based ML-DSA):** `generateIdentity()` calls
  `generateKey({name:"ML-DSA-65"}, false, ["sign","verify"])`, exports only
  the public key (`raw-public`, checked = 1952), and returns
  `{ publicKey, sign }` where `sign(message, context)` checks the context
  (≤ 255) and signs by the closed-over private `CryptoKey`, checking the
  signature = 3309. The private key is never returned, never a property, and
  never exported. Keys live in tab memory only (eval D2): nothing here stores.
- **Verify:** `sigVerify` = `pq-bun.ts:185-195` (lengths → `false`, import
  `raw-public`, any throw → `false`).
- **`subtle` is injected**, not read at module load (unlike `pq-bun.ts:70`):
  the browser passes `globalThis.crypto?.subtle`, tests pass Bun's or a
  wrapping fake. Importing the module never touches `crypto`.
- **Feature detect = a trial run, not `SubtleCrypto.supports`:** one KEM
  round trip (secrets equal, sizes right), one identity whose `sign` verifies
  under its context and does NOT verify under a different context, and a
  `pkcs8` export of that private key that must be refused. It returns the
  backend only when all pass, so no caller can hold an unproven backend; it
  never throws (a throw maps to the step's refusal). This mirrors the phone's
  refuse-before-QR rule (`selectPhoneKem`'s `update-app`,
  `apps/mobile/src/pq-select.ts:8-13`); S5 maps every refusal to the one
  «unsupported browser» screen.
- `PqKem.backend` gains `"webcrypto"` (`pq-native.ts:54`), and the module
  header comment (`pq-native.ts:1-11`) names the new backend.
- **Wire unchanged:** no edit to `noise.ts`, `noise-channel.ts`,
  `noise-frame.ts`, `pq-identity.ts`, `client/`, `daemon/`, `protocol/`.
  No `protocol.d/` note (no wire change), no `E2E_CHANNEL_VERSION` change.

#### Orchestrator decisions (delegated; recommended option taken)

- **OD1 — interface:** implement `PqKem` + `PqVerify` + a handle-based
  `generateIdentity()` (what the handshake consumes), **not** the seed-based
  `PqSign`. Rejected: changing `PqSign` to handles for every backend (touches
  the computer, the phone and apps-host for no S1 benefit).
- **OD2 — detect:** trial run (above). Rejected: `SubtleCrypto.supports`
  alone — it proves names, not that `context` is honoured or the key stays
  non-extractable.
- **OD3 — `subtle` injected** (testable under Bun, no import-time side effect).
- **OD4 — repro admission:** the Chrome repro registers the browser's key with
  `addDevice` in a throwaway config dir under `.tentacle/tmp/` (the `web`
  verdict is S2). Product code gains no admission path.
- **OD5 — a committed browser-bundle guard** (test 6 below): cheap, and it
  catches a future `node:`/`Bun.` import that would break S5 silently.

### Files

1. `packages/transport/src/pq-native.ts` — `"webcrypto"` in the `backend`
   union (`:54`); header line naming the backend.
2. `packages/transport/src/pq-webcrypto.ts` — new (above).
3. `packages/transport/package.json` — `"./pq-webcrypto": "./src/pq-webcrypto.ts"`.
4. `packages/transport/test/pq-webcrypto.test.ts` — new (below).

No changelog fragment: no user-visible surface until `apps/web` (S5).

### Failure modes

| Case | Behaviour / convergence |
|---|---|
| No `crypto.subtle` (insecure context, old browser) | `detect` → `no-webcrypto`; no backend handed out. |
| ML-KEM or ML-DSA missing / `NotSupportedError` | `detect` → `no-ml-kem` / `no-ml-dsa`. Never a flag, never a fallback (Q1). |
| A browser that ignores `context` | `detect` → `context-ignored` (else every handshake would fail at the daemon's verify with a confusing error). |
| A browser that leaves the private key exportable | `detect` → `key-extractable`. |
| Peer sends a malformed `ek` / wrong-length `ct` | `PqError` with `pq-bun`'s messages → `kemFailureMessage` → `handshake-failed` (`pq-native.ts:86-90`). |
| A wrong but well-formed `ct` | implicit rejection, a different secret → the AEAD fails → handshake fails closed (as `pq-bun.ts:137-140`). |
| `sign` throws or returns garbage | `signStep` → `handshake-failed "ml-dsa signing failed"` (`noise-channel.ts:95-106`); never key material. |
| Peer signature bad / `verify` throws | `false` → `verifyStep` → `handshake-failed` (`:109-124`). |
| `ArrayBuffer` results / offset views | copied into fresh exact-length `Uint8Array`s, length-checked. |
| Daemon denies the key | authenticated `denied` → `ChannelError("unauthorized")` (`packages/client/src/secure-channel.ts:19-33`): terminal, no retry loop. |
| Version skew | none: the wire is unchanged; a skew stays the existing `version-mismatch`. |
| Tab closed / reload | keys gone (memory only, eval D2) — by design. |

### Tests

New `packages/transport/test/pq-webcrypto.test.ts`, run under Bun's
`crypto.subtle`. **Red first:** create `pq-webcrypto.ts` as a stub that
exports the names and returns wrong values (`backend: "none"`, zero-filled
outputs, `detect` → `{ok:false,"no-webcrypto"}`), show the tests failing on
their **assertions** (not an import error, AGENTS-core §4), then implement.

1. **KEM interop both ways** with `bunPq`: web keygen → bun encaps → web
   decaps (equal); bun keygen → web encaps → bun decaps (equal); sizes 1184 /
   1088 / 32.
2. **KEM refusals, same contract as `bunPq`** (`describe.each([bunPq, web])`):
   wrong-length `ek`/`ct` reject with the same `PqError` message; an `ek` that
   fails the modulus check rejects with the FIPS 203 message.
3. **Identity is handle-based:** a spy `subtle` (wrapping Bun's) records that
   the ML-DSA `generateKey` got `extractable === false` and that no
   `exportKey` other than `raw-public` was ever called; the identity's own
   keys are exactly `["publicKey","sign"]`; `bunPq.sigVerify` accepts its
   signature under the context and rejects it under another; a 256-byte
   context rejects. Mutation (§9): flip to `true` → the spy assertion fails.
4. **Full E2E v4 handshake, wire unchanged:** `noiseInitiator` with
   `{kem: web, identity: await web.generateIdentity(), verify: web.sigVerify}`
   ↔ `noiseResponder` with `bunPq` + `TEST_PQ`, over `createByteCarrierPair`
   (`packages/transport/src/channel.ts:196`; shape: `connected()`,
   `noise-channel.test.ts:268-301`). Both resolve; the responder's
   `remotePqId` equals `pqIdOf(identity.publicKey)`; a message round-trips
   both ways. Negative: responder `authorize → false` → initiator rejects
   `denied`.
5. **Detect:** Bun's subtle → `ok`, `pq.backend === "webcrypto"`; then fakes
   wrapping Bun's, each breaking ONE thing: `undefined` → `no-webcrypto`;
   ML-KEM `generateKey` rejects `NotSupportedError` → `no-ml-kem`; ML-DSA
   likewise → `no-ml-dsa`; `verify` always `true` → `context-ignored`;
   `pkcs8` export succeeds → `key-extractable`. `detect` never throws.
6. **Browser-bundle guard:** `Bun.build({target:"browser"})` of
   `src/pq-webcrypto.ts` + `src/noise-channel.ts` succeeds and its output has
   no `node:` import and no `Bun.` reference. Mutation: add
   `import "node:fs"` to `pq-webcrypto.ts` → fails.
7. **Existing E2E suites unchanged and green** (the wire proof):
   `bun test packages/transport/test/noise-channel.test.ts
   packages/transport/test/pq-identity.test.ts
   packages/client/test/secure-channel.test.ts
   packages/daemon/test/ws-device-route.test.ts`, with
   `git diff --stat main -- packages/transport/src/noise*.ts
   packages/transport/src/pq-identity.ts packages/client packages/daemon
   packages/protocol` empty.

**Chrome repro (executor; script + output pasted into Execution).** In
`.tentacle/tmp/web-pq-webcrypto/`, one Bun harness `repro.ts`:

1. Start a test daemon exactly like `ws-device-route.test.ts:140-215`
   (throwaway config dir, `loadOrCreateIdentity`, `DeviceAuthority`,
   `startWsServer` with `devices`, `port: 0`, then read the bound URL).
2. `Bun.build` a page entry (`target: "browser"`) and serve it from a second
   `Bun.serve` on `127.0.0.1` with three routes: `/` (the page + the daemon's
   `publicKey`, its ML-DSA fp and the `/e2e` URL as JSON), `POST /register`
   (the page's X25519 public key + ML-DSA public key → harness computes
   `pqIdOf` and calls `addDevice`; skipped in the negative run) and
   `POST /result`.
3. The page: `detectWebCryptoPq(crypto.subtle)` → `generateStaticKeypair(systemRandom)`
   + `pq.generateIdentity()` → `/register` →
   `secureChannelFactory(webSocketCarrierFactory(url), {staticKey, random:
   systemRandom, kem: pq, identity, verify: pq.sigVerify, remoteStatic,
   remotePqId})()` → `RpcPeer` `initialize` → `POST /result` with
   `{ok, backend, protocolVersion, error?}`.
4. Launch Chrome with the Finding's command (`--headless=new --disable-gpu
   --no-first-run --user-data-dir=<tmp profile>`, no feature flags) on the
   page URL **without** `--dump-dom`; the harness waits for `/result` with a
   throwing 30 s timeout, then kills Chrome. The harness's `/result` is the
   observable (no reliance on virtual time).

**Pass:** positive run → `{"ok":true,"backend":"webcrypto","protocolVersion":<PROTOCOL_VERSION>}`
and the daemon's audit shows the device connection open; negative run (no
`/register`) → the page reports a `ChannelError` of kind `unauthorized`
(authenticated deny). Chrome version printed alongside.

## Execution

*— claude-opus-5-5, 2026-12-09*

**Load-bearing check re-run first: holds.** `bundle.ts` → `success true … node:
imports [] … Bun.* refs []`; `bun-handle.ts` → `{"sig":3309,"pk":1952,
"extractable":false,"bunVerify":true,"bunVerifyWrongCtx":false,"pkcs8":"refused
InvalidAccessError",…,"kemCross":true}`. Re-verified again with a stronger check
(drift 2): the metafile of the same client+noise bundle lists **208 inputs, no
Node builtin in the import graph**, no `Bun.` reference.

### As built (plan order)

1. `packages/transport/src/pq-native.ts:8-9,55` — header names the new backend;
   `backend` union gains `"webcrypto"`.
2. `packages/transport/package.json` — `"./pq-webcrypto": "./src/pq-webcrypto.ts"`.
3. **Red:** `pq-webcrypto.ts` as a stub (`backend:"none"`, zero outputs, detect →
   `no-webcrypto`), new test file → `5 pass, 16 fail`, every fail on an
   assertion (e.g. `expect(received).toBe(expected)`, the handshake on
   `NoiseError: the connection closed during the secure handshake`). The 5
   passing on the stub: `bunPq`'s refusal row (baseline), `no-webcrypto`, the
   bundle guard and two that the stub's fresh zero arrays satisfy; mutations
   below make those non-vacuous.
4. **Green:** `packages/transport/src/pq-webcrypto.ts` (new) per Design →
   `21 pass, 0 fail`.
5. `packages/transport/test/pq-webcrypto.test.ts` (new): plan tests 1–6, plus
   offset views in / exact arrays out, implicit rejection, `sigVerify` as a
   predicate (malformed → `false`; a `bunPq` seed signature verifies), and
   detect cases `null`, verify-always-false → `no-ml-dsa`, sync-throwing /
   missing members → `no-ml-kem` (never throws).

### Drift from Implementation

1. **Type spelling.** The public signatures take `WebSubtle = typeof
   globalThis.crypto.subtle` (exported), not `SubtleCrypto`: Bun's types
   declare `SubtleCrypto` as a value only, so the name fails `tsc` without
   `lib.dom` (`TS2749`); the internal `PqSubtle` uses `Uint8Array` and an
   inline key pair instead of `BufferSource`/`CryptoKeyPair` for the same
   reason. Same values at runtime. `WebPqDetection` is exported as a name.
2. **The plan's bundle guard (test 6) was blind.** Mutation M2 (`import
   "node:fs"`) **survived** the output-text scan: `Bun.build({target:
   "browser"})` stubs a Node import silently — probe output:
   `var {readFileSync} = (() => ({}));`, `success true`, `logs []`; only the
   metafile keeps it (`inputs[…].imports: [{"path":"node:fs","external":true}]`).
   The guard now builds with `metafile: true` and asserts no input imports a
   `node:` path or a `builtinModules` name; the `Bun.` scan stays on the output
   (kept verbatim). The planner's bundle evidence had the same blind spot;
   re-verified with the metafile (above): still clean.
3. **Detect also checks `privateKey.extractable !== false`** before the `pkcs8`
   probe (one more fake: a `generateKey` that ignores `extractable:false` →
   `key-extractable`).
4. **No changelog fragment**, as the plan says (no user-visible surface until
   S5; AGENTS §10: internal work adds none) — the chain prompt asked for one;
   the approved plan and the rule win.
5. Repro page: `/config` is its own JSON route instead of riding `/`.

### Mutations (all killed; runner `.tentacle/tmp/web-pq-webcrypto/mutate.ts`, restores the file)

```
M1 ML-DSA key extractable: 19 pass, 2 fail   (handle-based spy; detect on Bun)
M2 node: import: 20 pass, 1 fail             (bundle guard — after drift 2; 21/0 before)
M3 detect skips the wrong-context check: 20 pass, 1 fail   (context-ignored)
M4 detect skips the pkcs8 refusal: 20 pass, 1 fail         (key-extractable)
M5 sign skips the context cap: 20 pass, 1 fail             (256-byte context)
M6 encaps drops the FIPS 203 message: 20 pass, 1 fail      (refusal contract, webcrypto row)
M7 Bun. reference: 20 pass, 1 fail                         (bundle guard)
restored true
```

### Test 7 — wire unchanged

`bun test` of `pq-webcrypto`, `noise-channel`, `pq-identity`, `pq-bun-acvp`
(transport), `client/secure-channel`, `daemon/ws-device-route` → `174 pass,
0 fail`. `git diff --stat main -- packages/transport/src/{noise,noise-channel,
noise-frame,pq-identity}.ts packages/client packages/daemon packages/protocol`
→ empty. No `protocol.d/` note, no schema change.

Lint: `bunx biome check` on the 4 changed files → clean. Typecheck: a scratch
`tsconfig` extending the root one, limited to the new files → clean with and
without `lib.dom` (whole-repo typecheck left to the gate).

### Chrome repro (Chrome stable, default flags, real `startWsServer` daemon)

`.tentacle/tmp/web-pq-webcrypto/repro.ts` (+ `page.ts`, bundled with
`target:"browser"`). Positive (`bun repro.ts`) and negative (`bun repro.ts deny`):

```
register: added
Google Chrome 158.0.8127.108
mode: allow (registered)
result: {"ok":true,"backend":"webcrypto","protocolVersion":37}
audit: ["device-open 7228d7e8"]

Google Chrome 158.0.8127.108
mode: deny (not registered)
result: {"ok":false,"backend":"webcrypto","error":"ChannelError(unauthorized): secure channel: the daemon refused this device"}
audit: ["connection-close","device-denied"]
```

<details><summary>page.ts (browser side)</summary>

```ts
import { secureChannelFactory } from "../../worktrees/web-pq-webcrypto/packages/client/src/secure-channel.ts";
import { webSocketCarrierFactory } from "../../worktrees/web-pq-webcrypto/packages/client/src/ws-channel.ts";
import { generateStaticKeypair, systemRandom } from "../../worktrees/web-pq-webcrypto/packages/transport/src/noise-channel.ts";
import { RpcPeer } from "../../worktrees/web-pq-webcrypto/packages/transport/src/peer.ts";
import { detectWebCryptoPq } from "../../worktrees/web-pq-webcrypto/packages/transport/src/pq-webcrypto.ts";

const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (s: string): Uint8Array => Uint8Array.from(s.match(/../g) ?? [], (h) => Number.parseInt(h, 16));
const post = (path: string, body: unknown) =>
  fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

(async () => {
  const cfg = await (await fetch("/config")).json(); // {url, daemonPub, daemonPqId, protocolVersion, register}
  const det = await detectWebCryptoPq(globalThis.crypto?.subtle);
  if (!det.ok) return void (await post("/result", { ok: false, error: `detect refused: ${det.reason}` }));
  const pq = det.pq;
  try {
    const kp = generateStaticKeypair(systemRandom);
    const identity = await pq.generateIdentity();
    if (cfg.register) await post("/register", { x25519: hex(kp.publicKey), mldsa: hex(identity.publicKey) });
    const channel = await secureChannelFactory(webSocketCarrierFactory(cfg.url), {
      staticKey: kp.privateKey, random: systemRandom, kem: pq, identity, verify: pq.sigVerify,
      remoteStatic: unhex(cfg.daemonPub), remotePqId: unhex(cfg.daemonPqId),
    })();
    const peer = new RpcPeer(channel, { onRequest: async () => { throw new Error("no asks"); }, onNotification: () => {} });
    const r = await peer.request("initialize", {
      protocolVersion: cfg.protocolVersion, clientCapabilities: {}, clientInfo: { name: "web-pq-repro", version: "0" },
    });
    await post("/result", { ok: true, backend: pq.backend, protocolVersion: r.protocolVersion });
    peer.close();
  } catch (e) {
    await post("/result", { ok: false, backend: pq.backend, error: `${e.name}(${e.kind ?? "-"}): ${e.message}` });
  }
})();
```
</details>

<details><summary>repro.ts (harness, abridged to its steps)</summary>

```ts
// 1. daemon: configDir = .tentacle/tmp/web-pq-webcrypto/run-<mode>/config
const created = loadOrCreateIdentity(configDir, { name: "repro-computer", now: Date.now(), random });
const daemonPqId = (await computerPq(created.identity.pqSeed)).pqId;
const authority = new DeviceAuthority({ project: PROJECT, configDir, pollIntervalMs: 10, onAudit });
const daemon = startWsServer({ host: "127.0.0.1", port: 0, sessionHost: dummyHost, devices: { authority }, onAudit });
// 2. page: Bun.build({ entrypoints: ["page.ts"], target: "browser" }) served by Bun.serve on 127.0.0.1:
//    "/" (module script) · "/page.js" · "/config" (`${daemon.url}/e2e`, daemon X25519 pub, pq id, PROTOCOL_VERSION, register)
//    · POST "/register" → addDevice(configDir, { publicKey, pqId: pqIdOf(mldsa), name, project }) · POST "/result"
// 3. Chrome: spawn [CHROME, "--headless=new", "--disable-gpu", "--no-first-run", `--user-data-dir=${run}/profile`, pageUrl]
//    (no feature flags, no --dump-dom); await /result raced against a throwing 30 s timer; print
//    `chrome --version`, result, audit; finally kill Chrome, stop both servers, rm the run dir.
```
</details>

### Status

S1 DONE: backend, detect, subpath, tests (red → green, 7 mutations killed),
Chrome repro both ways. Unverified here: the whole-repo gate (`bun run check`) —
run by the orchestrator's script.

### Fix round 1

*— claude-opus-5-5, 2026-12-09*

Review finding 1 (MEDIUM), tests only — `packages/transport/test/pq-webcrypto.test.ts`;
no production code touched.

- **KEM secret equality:** new detect case «ML-KEM round trip yields a different
  secret» (`decapsulateBits` fake flips every byte) → `no-ml-kem`.
- **Length check:** the reviewer's suggested detect case (`sign` → 3308 bytes →
  `no-ml-dsa`) is kept as a refusal contract but is **vacuous for the length
  check** — M9 survived it (a short signature fails `verify` anyway, so detect
  refuses either way). The check is pinned at the backend's output instead: new
  `describe` «a native result of the wrong length is refused, never passed on»
  — `identity.sign` with a 3308-byte native signature and `kemDecaps` with a
  31-byte native secret each reject `PqError`.

Red = mutation (the code was already right; runner
`.tentacle/tmp/web-pq-webcrypto/mutate-fix1.ts`, restores the file):

```
M8 KEM trial ignores secret equality: 24 pass, 1 fail
   (fail) … ML-KEM round trip yields a different secret → refused
M9 exact() skips the length check: 23 pass, 2 fail
   (fail) … a 3308-byte signature: sign rejects PqError
   (fail) … a 31-byte shared secret: kemDecaps rejects PqError
restored true
```

(First pass, before the length `describe` existed: `M9 … 23 pass, 0 fail` — the
reviewer's detect-only case alone did not kill it.)

Green: `bun test packages/transport/test/pq-webcrypto.test.ts` → `25 pass, 0 fail`.
`bunx biome check` on the test file → clean; scratch `tsc` (with `lib.dom`) on
the backend + test → clean. Whole-repo gate: run by the orchestrator's script.

## Review

*— claude-opus-5-5, 2026-12-09* (fresh context; same model as the planner — shared blind spots possible; executor was DeepSeek)

**Verdict: REQUEST-CHANGES** (one MEDIUM, test-only fix).

1. **MEDIUM — two planned detect/length properties are unpinned (surviving mutations).**
   - `pq-webcrypto.ts:233`: mutate `return sameBytes(…)` → `return true` → **21 pass, 0 fail**. The "secrets equal" part of the KEM trial (Design, OD2) has no test: a browser whose ML-KEM round trip yields mismatched secrets would get the backend, and every handshake would then fail with a confusing `handshake-failed` instead of S5's «unsupported browser» — the exact reason the plan gives for `context-ignored`.
   - `pq-webcrypto.ts:112`: drop `check()` in `exact()` → **21 pass, 0 fail**. The failure-mode row "results … length-checked" is unpinned.
   - Fix (tests only): add to `cases` a `decapsulateBits` fake returning 32 other bytes → `no-ml-kem`, and a `sign` fake returning a 3308-byte buffer → `no-ml-dsa`; show both red on these mutations.

**Gate (this review):** `bun test` pq-webcrypto + noise-channel + pq-identity + client/secure-channel + daemon/ws-device-route → 159 pass, 0 fail. `bun run lint` clean (3388 files). `bun run typecheck` clean (all 4 tsc). Full `bun run test` not run here. Mobile e2e not run: no mobile code changed (only a widened `backend` union; typecheck of `apps/mobile` is clean).

**Premises:** `noise-channel.ts:95-106,142-146,155-174` TRUE; `pq-native.ts:54` union TRUE, no exhaustive switch on `PqKem.backend` (`pq-select.ts:135-148` compares `NativeBackend`) TRUE; wire files untouched (`git diff main...HEAD --stat`: 4 code files, none in noise*/client/daemon/protocol) TRUE.

**Attacks tried:** (a) KEM-equality mutation → survived (finding 1); (b) output length-check mutation → survived (finding 1); (c) private key reachable? `Object.keys(identity)` pinned, `privateKey` only returned to `detect` internally, never exported from the module → holds; (d) context ignored in sign only / verify only / both → each maps to `no-ml-dsa` or `context-ignored`, never `ok` → holds; (e) privacy scan of the diff (IPs, user, host, key paths) → none; (f) bundle guard uses metafile (executor's own drift 2 caught a blind spot in the plan) → holds.

**Executor behaviour:** good — honest drift notes, found and fixed the plan's vacuous bundle guard, 7 mutations recorded; missed the two above.

### Round 2

*— claude-opus-5-5, 2026-12-09* (fresh context; same model family as round 1)

**Verdict: PASS.** Finding 1 is fixed; this commit changes tests only (`git diff HEAD~1`: the test file + this doc, no `src/`).

- KEM secrets-equal (`pq-webcrypto.ts:233` → `return true`): **killed**, 24 pass / 1 fail ("ML-KEM round trip yields a different secret").
- `exact()` length check (`pq-webcrypto.ts:112` dropped): **killed**, 23 pass / 2 fail (3308-byte signature, 31-byte secret). The detect "3308-byte signature" case alone would not kill it (`sigVerify`'s own length check answers `false`), but the two direct tests do.
- Both reverted; `git status` clean apart from this doc.
- Gate: the 5 touched/wire test files → 163 pass, 0 fail; `bun run lint` clean (3388 files); `bun run typecheck` clean. No regressions; no new HIGH/MEDIUM.
