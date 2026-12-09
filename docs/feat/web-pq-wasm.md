# feat/web-pq-wasm — Safari / Firefox: an aws-lc WASM fallback for the web client's PQ (slice S8)

> **Status:** implementation — **APPROVED** (orchestrator delegation, 2026-12-09); G1/G2 passed and the slice is implemented (Execution, Fix round 1 of 2026-12-09 cont.). Firefox verified end-to-end on the WASM path; Safari NOT yet driven (needs the owner's one-time «Allow remote automation»). Awaiting Review.
> **Branch:** `feat/web-pq-wasm`
> **Size:** L · **Blast:** cross-module · **Suited:** strong model executes; mandatory fresh-context Review (new crypto backend + CSP)
> **Changelog:** `changelog.d/web-pq-wasm.added.md`

## Context

*— claude-opus-5-5, 2026-12-09*

Slice S8 of `docs/eval/web-client.md` (slice table `web-client.md:334`; owner
Q1 `web-client.md:426`: «Safari/Firefox later (S8): WASM aws-lc preferred
over noble, or native when shipped»). Owner 2026-12-09: «lavoriamo subito
anche per supporto Safari e Firefox». Owner rule: native crypto first, the JS
PQ library only if strictly necessary — and it is kept out of the repo by a
guard (`packages/transport/test/pq-noble-guard.test.ts:1-11`), so this slice
does not use it.

Today `apps/web` gets its backend only from WebCrypto:
`detect: () => detectWebCryptoPq(globalThis.crypto?.subtle)`
(`apps/web/src/main.tsx:10`). Any refusal lands on the «unsupported browser»
screen (`apps/web/src/page.ts:96`, `apps/web/src/screens/Screens.tsx:23-25`).
So a browser without WebCrypto ML-KEM-768 / ML-DSA-65 cannot use the web
client at all.

Builds on S1 (`docs/feat/web-pq-webcrypto.md`, merged e2da135a: the backend,
the trial-run detect and the headless-Chrome harness) and S5a/S5b (`apps/web`).

Note: `TODO.md` carries no `feat/web-pq-wasm` item (grep finds none). The
orchestrator should add the index line.

### Finding — native support in Safari / Firefox: NOT verified in this chain

- **Web research was denied.** WebSearch was refused by the permission system
  (3 queries). The web-fetch agent got MDN `SubtleCrypto/sign` (HTTP 200, but
  the compat table renders client-side and is empty in the fetch, and the page
  lists no ML-DSA). `encapsulateBits` returned 404, and the WebKit blog was
  refused. **No source is cited because none could be read.** Nothing here is
  filled in from memory.
- **Installed on the planning Mac** (read from the app bundles' `Info.plist`):
  Safari **27.2** and Firefox **153.8.0**, and `safaridriver` exists at its
  system path. No `emcc`; Homebrew `cmake`; Apple `clang`.
- **Empirical run was blocked:** running Firefox headless, `safaridriver
  --version` and even `clang -print-targets` each **required an approval** that
  this chain cannot get. Per AGENTS §0 (two strikes) the planner stopped there.
- **Why the plan does not depend on the answer.** The backend is chosen at
  run time by a trial run: native first, then WASM (Design). A browser that
  ships both algorithms, with `context`, and a non-extractable key uses the S1
  backend unchanged. Every other browser gets the WASM backend. So the
  research decides only (a) what the Repro shows today and (b) the changelog
  wording. It does not change any file. G0 records it.

**Repro (G0 — the deciding check; the orchestrator or executor runs it).** The
server serves the S1 probe (ML-KEM-768 round trip, ML-DSA-65 sign/verify with
`context`, `typeof WebAssembly`) and prints what the page POSTs back. It runs
from `.tentacle/tmp/web-pq-wasm/` on a port outside the ephemeral range.

```sh
bun probe-server.ts 18473 1 &          # prints the JSON the page posts
/Applications/Firefox.app/Contents/MacOS/firefox --headless --no-remote \
  --profile "$PWD/ffprof" http://127.0.0.1:18473/
# Safari: `safaridriver --enable` once (admin), then a WebDriver session
# (POST /session {"capabilities":{"alwaysMatch":{"browserName":"safari"}}},
#  then POST /session/<id>/url {"url":"http://127.0.0.1:18473/"}).
```

`probe-server.ts`:

```ts
// Serves the S1 probe and prints what the browser POSTs back. Usage: bun probe-server.ts <port> <n>
const port = Number(process.argv[2] ?? 18473);
const html = `<!doctype html><html><body><pre id="out">pending</pre><script>
(async () => {
  const r = {};
  const s = crypto.subtle;
  r.secure = isSecureContext;
  r.supportsFn = typeof SubtleCrypto.supports;
  r.encapsulateBits = typeof s.encapsulateBits;
  r.getPublicKey = typeof s.getPublicKey;
  try {
    const kem = await s.generateKey({ name: "ML-KEM-768" }, false, ["encapsulateBits", "decapsulateBits"]);
    const { sharedKey, ciphertext } = await s.encapsulateBits({ name: "ML-KEM-768" }, kem.publicKey);
    const ss = await s.decapsulateBits({ name: "ML-KEM-768" }, kem.privateKey, ciphertext);
    r.kem = "ok ct=" + ciphertext.byteLength + " ss=" + ss.byteLength + " eq=" + (new Uint8Array(sharedKey).join() === new Uint8Array(ss).join());
  } catch (e) { r.kem = "ERR " + e.name + ": " + e.message; }
  try {
    const k = await s.generateKey({ name: "ML-DSA-65" }, false, ["sign", "verify"]);
    const ctx = new TextEncoder().encode("tentacle-e2e/4 initiator");
    const msg = new Uint8Array(32);
    const sig = await s.sign({ name: "ML-DSA-65", context: ctx }, k.privateKey, msg);
    const ok = await s.verify({ name: "ML-DSA-65", context: ctx }, k.publicKey, sig, msg);
    r.dsa = "ok sig=" + sig.byteLength + " verify=" + ok;
  } catch (e) { r.dsa = "ERR " + e.name + ": " + e.message; }
  r.wasm = typeof WebAssembly;
  r.ua = navigator.userAgent.replace(/\\(.*?\\)/, "(...)");
  await fetch("/result", { method: "POST", body: JSON.stringify(r) });
  document.getElementById("out").textContent = JSON.stringify(r);
})();
</script></body></html>`;
let got = 0;
Bun.serve({
  port,
  hostname: "127.0.0.1",
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/result") {
      console.log(await req.text());
      if (++got >= Number(process.argv[3] ?? 1)) setTimeout(() => process.exit(0), 100);
      return new Response("ok");
    }
    return new Response(html, { headers: { "content-type": "text/html" } });
  },
});
console.log("listening", port);
```

**Output observed (2026-12-09, executor; the Execution harness, which runs the
REAL `selectWebPq`):** headless Chrome 158 → native `ok`, selected
`webcrypto`. Headless Firefox 153 → native `no-ml-kem`, selected
`aws-lc-wasm`. Safari 27.2 → not driven: safaridriver answered «You must enable
'Allow remote automation' in the Developer section of Safari Settings» (owner,
one time). The first planner run got none: the browser launch needed an
approval. Read the result like this: `kem` = `ok ct=1088 ss=32
eq=true` and `dsa` = `ok sig=3309 verify=true` ⇒ that browser ships native
support, and the S1 backend serves it. Any `ERR` ⇒ the WASM backend serves
it. Record both lines (Safari 27.2, Firefox 153.8) here, plus the written
sources (WebKit / Firefox release notes, MDN BCD) once web access exists.
iOS 26 Safari cannot be driven from this Mac. Execution states what was
verified instead (WebKit on macOS shares the WebCrypto implementation; that
is an inference, not a test).

## Implementation

*— claude-opus-5-5, 2026-12-09*

**APPROVED.** Each choice below is the recommended option under the owner's
delegation. None weakens an AGENTS §7 trust rule. The wire, the daemon's
authorize, the registry and the relay are untouched, and the browser stays an
untrusted initiator whose key the phone admits. The one security trade-off,
WASM keys readable by page JS, is the one the brief accepts for v1, and the
X25519 key in the same tab already has it (eval D2). It is stated below and
not widened.

### Load-bearing assumption

**aws-lc v5.15.0's ML-KEM-768 + ML-DSA-65 (with `context`) plus the existing
byte-buffer shim compile to a self-contained `wasm32` module. Its only
imports are a small WASI set, and randomness comes from
`crypto.getRandomValues`. Its outputs equal Bun's (FIPS 203/204 are
implementation-independent).**

- The shim already exists and is the right shape. It uses byte buffers and
  lengths, no OpenSSL type, and covers KEM keygen/encaps/decaps, ML-DSA
  generate/sign/verify with ctx ≤ 255, plus test-only seed/dk imports
  (`apps/mobile/modules/tentacle-pq/awslc/tpq_awslc.h:1-56`). It is the same
  file the phone builds for iOS and Android.
- The pin already exists: `AWSLC_PIN` (tag, commit, archive URL, SHA-256,
  `scripts/awslc-ios-core.ts:9-16`), with download, verify and refuse-on-mismatch
  in `scripts/awslc-ios.ts:90-95`.
- **Unproven:** that aws-lc builds for `wasm32` (no ASM, no threads) with a
  pinned Emscripten. **G1 below proves it before any other step. If G1
  fails, STOP and report: the JS library fallback is an owner decision (the
  guard, `pq-noble-guard.test.ts:1-11`), not the executor's.**

### Preconditions

- **Backend seams (S1):** the handshake consumes `PqKem`
  (`packages/transport/src/pq-native.ts:50-59`), `PqIdentity {publicKey, sign}`
  (`packages/transport/src/noise-channel.ts:153`) and a `sigVerify`. KEM `dk`
  is decapsulated once per keypair (`noise-channel.ts:622`, keygen `:682`).
- **`backend` is a closed union, used for assignment and logs only**:
  `"bun-boringssl" | "cryptokit" | "aws-lc" | "webcrypto" | "none"`
  (`pq-native.ts:55`). Adding a member is additive (S1 verified there is no
  exhaustive switch).
- **S1 API to mirror:** `WebCryptoPq extends PqKem {sigVerify; generateIdentity}`
  (`packages/transport/src/pq-webcrypto.ts:33-37`), `WebPqRefusal`
  (`:39-44`), `WebPqDetection` (`:46-48`), and the trial-run detect that never
  throws (`:225-268`). `apps/web` uses the concrete type in
  `link-driver.ts:9,20,46` and `web-session.ts:32,59`, and the refusal in
  `page.ts:24,50,96`, `strings.ts:7,60` and `Screens.tsx:2,25`.
- **Subpath exports** (`packages/transport/package.json:7-15`): add one entry,
  as for `pq-webcrypto`.
- **CSP, one source + one copy:** `CSP` (`apps/web/build/harden.ts:17-25`) is
  injected as the meta (`harden.ts:83`) and pinned by
  `apps/web/test/harden.test.ts:35-38`. The Caddy header repeats it, plus
  `frame-ancestors`, by hand (`apps/web/deploy/Caddyfile.web:11`). **No test
  compares the two today** (grep for `Caddyfile.web` in tests finds nothing).
  `connect-src` is only the relay (`harden.ts:22`), so the page **cannot
  `fetch` a same-origin `.wasm`** without widening `connect-src`, which the
  brief forbids.
- **SRI covers only what `index.html` references** (`harden.ts:1-8,81`): a
  lazily imported chunk would ship unhashed. So the WASM bytes must reach the
  page inside the SRI-covered entry script (OD3).
- **Virtual-module precedent:** `virtual:lanes.css` (`apps/web/vite.config.ts:16-30`,
  declared in `apps/web/src/virtual.d.ts`).
- **Reproducible page build:** `web:build --verify` builds twice and compares
  `buildDigest` (`scripts/web-build.ts:9,58,64`). A build that runs a C
  toolchain would break that, so the `.wasm` is committed (OD2).
- **KAT vectors exist:** `packages/transport/test/vectors/{mlkem768-acvp,mldsa65-acvp,pq-crosscheck-v1}.json`.
  The phone's aws-lc suites read Bun's outputs from `pq-crosscheck-v1.json`.

### Design

**1. The WASM module** (`packages/transport/wasm/tentacle-pq.wasm`, committed,
`binary` in `.gitattributes`). It is built by `scripts/awslc-wasm.ts`
(thin I/O driver) and `scripts/awslc-wasm-core.ts` (pure: pins, stamp,
import-list check; unit-tested), following the `awslc-ios` split:

- Source: `AWSLC_PIN`, imported from `scripts/awslc-ios-core.ts` (one pin for
  every aws-lc end; it downloads into the existing cache `.tentacle/cache/aws-lc/`
  and refuses on a hash mismatch). The shim is `tpq_awslc.c`, unchanged.
- Toolchain: Emscripten, pinned as `EMSDK_PIN = {version, commit}` in the core
  module and installed by the script into `.tentacle/cache/emsdk/` (the exact
  version is chosen at G1: the latest release that builds; recorded with its
  commit). Flags: `cmake` with `emcmake`, `-DOPENSSL_NO_ASM=1`,
  `-DBUILD_TESTING=OFF -DBUILD_TOOL=OFF -DBUILD_LIBSSL=OFF`, no pthreads; link
  `--no-entry -sSTANDALONE_WASM -sFILESYSTEM=0 -sMALLOC=emmalloc`
  `-ffile-prefix-map=<build>=.`, exporting only the `tpq_*` functions,
  `malloc`, `free` and `memory`. No Emscripten JS glue is shipped: the glue
  `fetch`es and is not needed.
- **Import allowlist:** the module may import only
  `wasi_snapshot_preview1.{random_get, fd_write, fd_close, fd_seek, proc_exit,
  clock_time_get, environ_get, environ_sizes_get}` (the final list is whatever
  G1 shows, minimised). The script fails on any other import, and a test pins
  the list.
- **Stamp:** `packages/transport/wasm/tentacle-pq.stamp.json` = `{awslc: pin
  sha256, emsdk: version+commit, shim: sha256(tpq_awslc.c, .h), script:
  sha256(core+driver), wasm: sha256(tentacle-pq.wasm)}`. A test recomputes
  everything except the toolchain fields, so editing the shim without
  rebuilding is red. `bun scripts/awslc-wasm.ts --verify` rebuilds in a fresh
  directory and fails unless the bytes equal the committed file (G2).
- `THIRD-PARTY-NOTICES` for the wasm: `packages/transport/wasm/NOTICE.txt`
  (aws-lc's LICENSE verbatim at the pin, like the iOS notices).

**2. `packages/transport/src/pq-wasm.ts`**, a new leaf module, subpath
`@tentacle/transport/pq-wasm`. It imports only `./pq-native.ts` and types.
It takes the module **bytes and the randomness source injected**, just as S1
takes `subtle`. Importing it touches no global.

```ts
export type WasmPqRefusal = "no-wasm" | "wasm-blocked" | "wasm-imports" | "wasm-failed" | "wasm-kat";
export function detectWasmPq(deps: {
  readonly WebAssembly: typeof WebAssembly | undefined;
  readonly bytes: () => Uint8Array;                     // the committed module
  readonly random: (out: Uint8Array) => void;          // crypto.getRandomValues
}): Promise<{ ok: true; pq: WebPq } | { ok: false; reason: WasmPqRefusal }>;
```

- **Instantiate** with `WebAssembly.instantiate(bytes, imports)`. The imports
  are built here: `random_get` fills from `random` in ≤ 65536-byte chunks;
  `proc_exit`/`fd_*`/`environ*` are stubs that return errno or trap; nothing
  is wired to `Math.random`. Before instantiating,
  `WebAssembly.Module.imports` is compared to the allowlist, and any
  difference refuses (`wasm-imports`). A CSP `CompileError`/`EvalError` maps
  to `wasm-blocked` (the page forgot `'wasm-unsafe-eval'`, so it is visible,
  not silent).
- **KEM:** same contract as `pq-bun`/`pq-webcrypto`: the same length checks
  and the same `PqError` messages, including the FIPS 203 `ek` modulus
  refusal (the shim's encaps returns 0 → the same message). `dk` is an opaque
  handle around the `tpq_kem_key*`. `kemDecaps` frees it after use (a second
  decaps → `PqError`, which is fine because the channel decapsulates once,
  `noise-channel.ts:622`), and a `FinalizationRegistry` frees a keypair that
  is never decapsulated. Every heap buffer is zeroed and freed in a
  `finally`.
- **Identity:** `generateIdentity()` → `tpq_mldsa65_generate` → `{publicKey,
  sign}`. The 32-byte seed lives in a closure-held `Uint8Array`, never a
  property and never returned. `sign` copies it into the heap, signs, then
  zeroes and frees the heap copy. ctx ≤ 255 and sig = 3309 are checked.
- **Verify:** `sigVerify` returns `false` on bad lengths or on any throw.
- **Detect = a trial run, then a known answer:** (1) one KEM round trip;
  (2) a fresh identity verifies under its context and NOT under another;
  (3) **KAT:** the module verifies one embedded Bun signature, and rejects
  it with one bit flipped (`pq-crosscheck-v1.json`'s pk/msg/ctx/sig, inlined
  as a constant). Self-consistency alone would not catch a miscompiled
  module that agrees only with itself. It never throws. `backend:
  "aws-lc-wasm"`.

**3. Shared type + selection, pure** (`packages/transport/src/pq-web-select.ts`,
subpath `@tentacle/transport/pq-web-select`):

- `pq-webcrypto.ts` gains `export interface WebPq extends PqKem {sigVerify;
  generateIdentity}`. `WebCryptoPq` becomes an alias of it, and
  `WebPqDetection.pq` becomes `WebPq`. `apps/web` switches its imports to
  `WebPq`.
- `selectWebPq({native, wasm}) → {ok:true, pq} | {ok:false, native: WebPqRefusal, wasm: WasmPqRefusal}`:
  it runs `native()` first, and runs `wasm()` **only if native refused** (so
  a browser with native support never compiles WebAssembly). It falls back on
  **any** native refusal, `context-ignored` and `key-extractable` included: a
  broken native implementation is replaced by an independent one whose
  trade-off is the one already accepted below. It never throws.
- `apps/web/src/main.tsx:10` becomes `detect: () => selectWebPq({native: () =>
  detectWebCryptoPq(globalThis.crypto?.subtle), wasm: () => detectWasmPq({WebAssembly:
  globalThis.WebAssembly, bytes: pqWasmBytes, random: (o) => crypto.getRandomValues(o)})})`.

**4. Shipping the bytes without widening the CSP:** a Vite virtual module
`virtual:pq-wasm` (beside `lanesCss`, `vite.config.ts:16-30`) reads the
committed `.wasm` and exports `pqWasmBytes()`, which decodes a base64 string
literal (no `fetch`, no `data:` URL load). It sits in the entry bundle, so the
entry's SRI hash covers it (`harden.ts:81`) and `buildDigest` fingerprints
it. Cost: Chrome users download it too. The build fails if the raw `.wasm`
exceeds **512 KiB** (budget test).

**5. CSP:** `script-src 'self' 'wasm-unsafe-eval'`, and nothing else. It
allows WebAssembly compilation only, not JS `eval`. It changes in `CSP`
(`harden.ts:19`), in the meta (generated from it), and in the Caddy header
(`Caddyfile.web:11`), together. A new test derives the Caddy header from the
file and asserts that it equals `${CSP}; frame-ancestors 'none'`, so the two
can no longer drift.

**6. Unsupported screen:** it stays for a browser with neither path. `page`'s
`detected`/`unsupported` carry `{native, wasm}` refusals, and `strings.ts`
adds the five WASM reasons. The screen shows the base text plus the WASM
reason (the last path tried) in the muted line. That is logic in the pure
`strings.ts`/`page.ts`, and the component only renders it (AGENTS §7).

**Accepted v1 trade-off (stated, not widened):** on the WASM path the ML-DSA
seed and the ML-KEM `dk` sit in WebAssembly linear memory / a JS
`Uint8Array`, so **any script running in the page can read them**. That
differs from S1, where the private key is a non-extractable `CryptoKey`. They
are memory-only, never stored, and dropped on tab close (`pagehide` →
`dispose`, `main.tsx:21-22`). This is the same exposure as the X25519 key the
tab already holds (eval D2). The mitigations stay exactly as they are: CSP
`default-src 'none'`, no inline script, SRI on every script, and the relay as
the only `connect-src`. The phone's admission and expiry still bound what a
stolen key can do. Nothing else is relaxed.

#### Orchestrator decisions (delegated; recommended option taken)

- **OD1 — aws-lc via Emscripten `STANDALONE_WASM` with our own loader.**
  Rejected: Emscripten's JS glue (it `fetch`es the `.wasm` → `connect-src
  'self'`, and it adds code we do not need); wasi-sdk (kept as the G1
  fallback toolchain if Emscripten cannot build aws-lc, with the same
  constraints and the same stop rule).
- **OD2 — commit the `.wasm` + stamp + `--verify` rebuild.** Rejected:
  building it in `web:build`/CI, which would put a C toolchain in the gate and
  break `web:build --verify` reproducibility, and would make the KAT tests
  skip on machines without emsdk (a non-opt-in skip is a fail, AGENTS §6).
  This deliberately differs from the phone's «no binary committed»
  (`docs/feat/pq-ios-awslc.md`), where Xcode/Gradle build it anyway.
- **OD3 — bytes inline in the SRI'd entry.** Rejected: a static `.wasm`
  fetched at run time (needs `connect-src 'self'`, which the brief forbids);
  a lazy JS chunk (escapes SRI, `harden.ts:1-8`).
- **OD4 — fall back on any native refusal** (above). Rejected: falling back
  only on "missing" (a browser with a broken implementation would be locked
  out for no security gain).
- **OD5 — `backend: "aws-lc-wasm"`**, a distinct member so logs tell it from
  the phone's `"aws-lc"`.
- **OD6 — KAT inside detect** (one embedded Bun signature). It is cheap
  (≈7 KB) and catches a module that agrees only with itself.
- **OD7 — Caddy/CSP drift test** added now, since the brief requires editing
  both together.

### Files

Dependency order:

0. `.gitattributes`: `*.wasm binary`.
1. `scripts/awslc-wasm-core.ts` (new, pure) · `scripts/awslc-wasm.ts` (new,
   driver) · `scripts/test/awslc-wasm-core.test.ts` (new). Root
   `package.json` script `pq:wasm` → `bun scripts/awslc-wasm.ts`.
2. `packages/transport/wasm/{tentacle-pq.wasm, tentacle-pq.stamp.json, NOTICE.txt}` (new; built).
3. `packages/transport/src/pq-native.ts`: `"aws-lc-wasm"` in the union
   (`:55`), and a header line.
4. `packages/transport/src/pq-webcrypto.ts`: `WebPq`; `WebCryptoPq = WebPq`.
5. `packages/transport/src/pq-wasm.ts` (new) · `pq-web-select.ts` (new) ·
   `package.json` exports (`:7-15`) `./pq-wasm`, `./pq-web-select`.
6. `packages/transport/test/pq-wasm.test.ts` (new) · `pq-web-select.test.ts` (new).
7. `apps/web/build/harden.ts:19` (CSP) · `apps/web/deploy/Caddyfile.web:11` ·
   `apps/web/test/harden.test.ts` (CSP pin + Caddy drift test + wasm budget).
8. `apps/web/vite.config.ts` (`virtual:pq-wasm`) · `apps/web/src/virtual.d.ts`.
9. `apps/web/src/main.tsx`, `link-driver.ts`, `web-session.ts` (type
   `WebPq`), `page.ts`, `strings.ts`, `screens/Screens.tsx` (two-refusal
   unsupported state), plus their existing tests under `apps/web/test/`.
10. `changelog.d/web-pq-wasm.added.md`: «- **The web client works in Safari
    and Firefox.** Browsers without built-in post-quantum WebCrypto now use a
    bundled aws-lc WebAssembly module; Chrome/Edge keep the native path.»
    (Adjust after G0 if a browser turns out to be native.)

No protocol, daemon, client, relay or wire change. No `protocol.d/` note,
and no `E2E_CHANNEL_VERSION` change.

### Failure modes

| Case | Behaviour / convergence |
|---|---|
| Native present and sound | `selectWebPq` returns it; WebAssembly is never compiled. |
| Native missing / broken, WASM ok | WASM backend; the handshake is identical on the wire. |
| `WebAssembly` undefined (lockdown mode, old engine) | `no-wasm` → unsupported screen with both reasons. |
| CSP lacks `'wasm-unsafe-eval'` (a regression) | the compile throws → `wasm-blocked` → unsupported. Visible, and pinned by the CSP test. |
| A rebuilt module imports something new | `wasm-imports` at run time; the core test and the script fail at build. |
| A miscompiled module (self-consistent but wrong) | `wasm-kat` (the embedded Bun signature fails or the flipped one passes). |
| A peer's malformed `ek` / wrong-length `ct` | same `PqError` as `pq-bun` → `handshake-failed`. |
| A wrong but well-formed `ct` | implicit rejection → a different secret → the AEAD fails closed. |
| `dk` reused / never used | the second decaps → `PqError`; an unused key is freed by the finalizer (bounded leak at worst). |
| WASM OOM / trap inside a call | caught → `PqError` / `sign` throws → `handshake-failed`; heap copies zeroed in `finally`. |
| `random_get` asked for > 65536 bytes | chunked; never `Math.random`. |
| Committed `.wasm` out of date vs shim/pin/script | stamp test red; `--verify` red. |
| Neither path | the unsupported screen stays (owner rule). |
| Tab closed | keys gone (memory only), as in S1. |
| Version skew | none: the wire is unchanged. |

### Tests

**Red first (§9):** add `pq-wasm.ts`/`pq-web-select.ts` as stubs that export
the names and return wrong values (`backend: "none"`, zeroed outputs, detect →
`wasm-failed`, select → native only). Change the CSP pin test to the new
string before editing `harden.ts`. Show each test failing on its
**assertions**, then implement.

1. **ACVP KAT** (`pq-wasm.test.ts`, raw exports through a test-only
   `instantiatePqWasm(bytes)`): every row of `mlkem768-acvp.json` (keyGen via
   `tpq_mlkem768_from_seed`, encap/decap incl. the `from_dk` decaps rows that
   Bun cannot run) and `mldsa65-acvp.json` (keyGen via `pk_from_seed`,
   sigVer, and sigGen where deterministic) match.
2. **Interop with pq-bun:** wasm keygen → bun encaps → wasm decaps, and the
   reverse; a wasm signature verifies under `bunPq.sigVerify` with its
   context and not under another; a bun signature (from `pq-crosscheck-v1.json`)
   verifies in wasm.
3. **Interop with the S1 webcrypto backend** (under Bun's subtle): KEM both
   ways; signatures cross-verify both ways.
4. **Full E2E v4 handshake, daemon side = pq-bun:** `noiseInitiator {kem:
   wasm, identity: await wasm.generateIdentity(), verify: wasm.sigVerify}` ↔
   `noiseResponder` with `bunPq` + `TEST_PQ` over `createByteCarrierPair`
   (the S1 test 4 shape). Both resolve, `remotePqId === pqIdOf(publicKey)`,
   and a message round-trips. Negative: `authorize → false` → `denied`.
5. **Refusal contract** (`describe.each([bunPq, web, wasm])`): wrong
   lengths, the FIPS 203 `ek` modulus refusal, the same messages; ctx 256 →
   rejects; a second decaps → rejects.
6. **Detect:** ok → `backend === "aws-lc-wasm"`. Then one break each:
   `WebAssembly: undefined` → `no-wasm`; an `instantiate` that throws
   `CompileError` → `wasm-blocked`; a module bytes fake with an extra import
   → `wasm-imports`; `verify` patched to always 1 → `wasm-failed` (the
   context check) or `wasm-kat`. It never throws. **Mutation:** wire `random`
   to a constant → two keygens give equal `ek` → the dedicated "fresh
   randomness" assertion fails.
7. **No key surface:** the identity's own keys are exactly
   `["publicKey","sign"]`. After `sign`, the heap range that held the seed
   copy is zero (read through the test-only seam).
8. **Selection** (`pq-web-select.test.ts`): native ok → wasm thunk **never
   called** (spy); native refused (each of the 5 reasons) → wasm called;
   both refuse → `{native, wasm}`; a throwing thunk → refusal, never a throw.
9. **Build artefact:** the import list equals the allowlist; the stamp
   recomputes (shim/script/pin/wasm hashes); the `.wasm` ≤ 512 KiB.
   **Mutation:** edit one byte of the shim's comment → stamp test red.
10. **CSP:** the `CSP` pin includes `'wasm-unsafe-eval'` only in `script-src`
    (no `'unsafe-eval'` anywhere); the Caddy header equals `CSP + "; frame-ancestors
    'none'"`. **Mutation:** revert the Caddy line → red.
11. **apps/web:** existing page/driver tests updated to two refusals; the
    unsupported screen line shows the WASM reason; the S1 browser-bundle guard
    extended to `pq-wasm.ts`/`pq-web-select.ts` (no `node:`, no `Bun.`).
12. **Repro (Execution):** `bun run web:build --verify` (the digest is
    stable with the inlined module). Then G0's harness serving the built
    `dist/`: Chrome headless → `backend webcrypto`; Firefox headless and
    Safari (safaridriver) → the page reaches the QR/pairing screen with
    `aws-lc-wasm` (or native, per G0). If a browser cannot be driven, say
    exactly which, and what was verified instead.

**Execution step 0 — gates (stop on any failure, report, do not improvise):**
G0 the browser probe above, recorded in Context. G1 aws-lc + shim → `wasm32`
with a pinned emsdk, and the import list printed; on failure try wasi-sdk
once, then STOP (the JS-library fallback is the owner's call). G2 two builds
in fresh directories are byte-identical.

## Execution

*— claude-opus-5-5, 2026-12-09*

**STOPPED at Execution step 0, gate G1 (the load-bearing assumption). No
production code, test or artefact was written.**

- **G1 could not be run: no WebAssembly toolchain is reachable.** `emcc` is not
  on `PATH` (`which emcc` → not found). Only Apple `clang`, Homebrew `cmake`,
  `git` and `python3` are present. No `.tentacle/cache/` exists in this worktree
  or in the main checkout, so there is no cached emsdk, wasi-sdk or aws-lc
  archive.
- **Getting one needs approvals this chain does not have:** `git clone
  https://github.com/emscripten-core/emsdk.git .tentacle/cache/emsdk` → «This
  command requires approval». Listing the Homebrew prefix (to look for a
  Homebrew LLVM/`wasm-ld` usable as the wasi-sdk fallback) was blocked too,
  because it is outside the session's allowed directories. Two strikes on
  getting a toolchain (AGENTS §0), so the wasi-sdk fallback was not tried. It
  needs the same network download.
- **G0 was not re-attempted.** The planner's run showed that launching
  Firefox / safaridriver needs an approval, and G1 blocks the slice whatever
  G0 says.
- **Decision needed (owner/orchestrator):** either (a) approve the network
  install of a pinned emsdk into `.tentacle/cache/emsdk/` (plus the aws-lc
  archive download that `scripts/awslc-ios.ts` already does) and the browser
  launches for G0, or (b) pre-install emsdk (or wasi-sdk) on this Mac and
  re-run the executor. Until then the load-bearing assumption is **unproven**,
  and per the plan nothing past step 0 may start.

### Fix round 1

*— claude-opus-5-5, 2026-12-09*

**Still BLOCKED at gate G1. No code, test or artefact written; nothing to
mutation-check.**

- Review Finding 1 (MEDIUM): re-checked. `which emcc wasm-ld` → `emcc not
  found`, `wasm-ld not found`. `.tentacle/cache/` is still empty (no emsdk, no
  wasi-sdk). Its fix needs the owner decision from Execution: (a) approve the
  pinned emsdk download into `.tentacle/cache/emsdk/` + the aws-lc archive +
  the G0 browser launches, or (b) pre-install emsdk/wasi-sdk on this Mac. Not
  fixable inside this chain. The branch must not merge.
- Review note (low, signature): the round-0 Execution was written under the
  `exec (deepseek)` commit. Commits are not rewritten from here; this round is
  signed with the model that actually ran it.

### Fix round 2

*— claude-opus-5-5, 2026-12-09*

**Still BLOCKED at gate G1. No code, test or artefact written; nothing to
mutation-check.**

- Finding 1 (MEDIUM): NOT fixable in-chain. Re-checked: `which emcc wasm-ld`
  → both not found; `.tentacle/cache/` does not exist. Needs the owner
  decision recorded in Execution (approve the pinned emsdk + aws-lc download
  and the G0 browser launches, or pre-install emsdk/wasi-sdk).
- Header (low): FIXED — line 3 now carries a «BLOCKED at G1 … Do not merge»
  marker.
- Signature (low): this round is signed with the real model id of the agent
  that wrote it, `claude-opus-5-5`. Commit subjects are written by the
  orchestrator's script, not by this executor; the `(deepseek)` labels on
  `981ec105` / `088433b9` are the orchestrator's chain labels and are not
  rewritten from here.

### Fix round 1 (G1 unblocked: the slice implemented)

*— claude-opus-5-5, 2026-12-09*

**Review Round 3: Finding 1 (G1 unproven) FIXED; Finding 2 (false toolchain
claim) FIXED.** The orchestrator installed Homebrew `llvm`/`lld` 23.1.7,
`wasi-libc` 34 and `wasi-runtimes` 23.1.7. The earlier rounds' «no `wasm-ld`»
was stale. This is the plan's wasi-sdk fallback path (OD1), not Emscripten.

**Gates.**
- **G1 passed.** The pinned archive was copied from an earlier download in the
  shared scratch dir (a fresh network download needed an approval) into
  `.tentacle/cache/aws-lc/`, and its sha256 equals `AWSLC_PIN.sha256`
  (`66e71325…02921`). `bun run pq:wasm` (cmake `Generic`/`wasm32`,
  `OPENSSL_NO_ASM`, libcrypto only) built aws-lc + the unchanged shim. Its
  imports are `wasi_snapshot_preview1.{clock_time_get, fd_close,
  fd_prestat_dir_name, fd_prestat_get, fd_seek, fd_write, proc_exit,
  random_get}`. Size: 857,564 B at `-O2` → 578,758 B with `-Oz` + LTO →
  **393,476 B** with `-DOPENSSL_SMALL` (budget 512 KiB). The first module
  trapped in `tpq_mldsa65_sign` («Out of bounds memory access»), an ML-DSA
  stack overflow of wasm-ld's default stack. Fixed by linking with a 1 MiB stack
  and `--stack-first`, so an overflow traps at address 0 and never corrupts
  data.
- **G2 passed.** `bun run pq:wasm --verify` → «byte-identical to a fresh
  rebuild», sha256 `62e3c2dc…6e15b1f`. Each build runs in a fresh
  `mkdtemp`, with `-ffile-prefix-map` for every path. No local path is in the
  module (grep, and a test).
- **G0** (the Context's «Output observed»): Chrome 158 → `webcrypto`; Firefox
  153 → `aws-lc-wasm`; Safari not driven (owner switch).

**As built, in plan order.**
`.gitattributes` (`*.wasm binary`) · `scripts/awslc-wasm-core.ts` (pure:
toolchain from `TPQ_WASM_*` env with Homebrew defaults and a refusal naming the
missing variable, flags, stamp, NOTICE header) · `scripts/awslc-wasm.ts`
(driver; `--verify`) · root script `pq:wasm` ·
`packages/transport/wasm/{tentacle-pq.wasm, .stamp.json, NOTICE.txt}` ·
`pq-native.ts` (`"aws-lc-wasm"`) · `pq-webcrypto.ts` (`WebPq`; `WebCryptoPq =
WebPq`) · `pq-wasm.ts` · `pq-wasm-kat.ts` · `pq-web-select.ts` · transport
`package.json` subpaths · `apps/web`: `harden.ts` CSP `script-src 'self'
'wasm-unsafe-eval'` + `Caddyfile.web`, `build/pq-wasm-source.ts` +
`vite.config.ts` `virtual:pq-wasm` + `virtual.d.ts`, `main.tsx`
(`selectWebPq`), `link-driver.ts`/`web-session.ts` (`WebPq`), `page.ts`
(`PqRefusals {native, wasm}`), `strings.ts`, `Screens.tsx` ·
`changelog.d/web-pq-wasm.added.md`.

**Drift from Implementation (and why).**
1. Toolchain = Homebrew clang `wasm32-wasip1` (OD1's fallback), on the
   orchestrator's instruction. No emsdk pin. The stamp's informational
   `toolchain` field records the clang/lld/wasi-libc/wasi-runtimes versions.
2. The import allowlist is G1's real list (above): no `environ_*`, plus
   `clock_time_get` and `fd_prestat_*` (libc start-up). ONE list:
   `PQ_WASM_IMPORTS` in `pq-wasm.ts`, which the build core imports.
   `detectWasmPq` refuses on any difference (extra OR missing).
3. Extra flags `-Oz`, LTO (through cmake's IPO: a raw `-flto` breaks its type
   probes), `OPENSSL_SMALL`, a 1 MiB stack and `--stack-first`: the size budget
   and the sign trap.
4. The KAT lives in a generated `pq-wasm-kat.ts` (base64, from
   `pq-crosscheck-v1.json`; a test pins the copy), which `pq-wasm.ts` imports.
5. Finding: **aws-lc's DRBG advances on stuck entropy**, so two keygens on ONE
   instance differ even if `random` is a constant. That made the plan's mutation
   («two keygens give equal `ek`») vacuous. Fix: the test compares the first key
   of two fresh instances, and `detectWasmPq` also refuses (`wasm-failed`) when
   two 32-byte draws of `random` are equal.
6. ACVP: keyGen rows (ek AND dk), decapsulation rows (via `from_dk`),
   encapsulationKeyCheck rows, ML-DSA keyGen + sigVer. NOT run: the encapsulation
   rows (they need FIPS 203's `m`, and the shim has no deterministic encaps), and
   sigGen (the committed tables have none).
7. The unsupported line shows the WASM reason, then «Built-in: <native
   reason>», so both stay visible. The base text now names Firefox (verified)
   and still not Safari.
8. The 512 KiB budget test is in `scripts/test/awslc-wasm-core.test.ts` (with
   the stamp), not in `harden.test.ts`.
9. Not committed by the executor: `git commit` needed an approval, and the
   brief says never commit. The orchestrator commits.

**Red → green (§9).** Stubs first (`backend:"none"`, zeroed outputs, detect →
`wasm-failed`, select → native only): `pq-wasm.test.ts` **27 fail / 7 pass**
(the passes are the bunPq/webcrypto refusal rows, the bundle guard and refusals
that equal the stub's constant), then 34/34. `pq-web-select.test.ts` **7 fail**
→ 8/8. `harden.test.ts` with the new pin: **2 fail** (pin, «only in
script-src»). With `harden.ts` changed and the Caddy line still old, the drift
test failed (= the plan's mutation 10). Fixed → 8/8. apps/web
strings/driver: **4 fail** → green (the page-machine case changes type only).
`awslc-wasm-core.test.ts`: the stamp test was red on `script` after a core
edit, and green after `pq:wasm`.

**Mutations (each reverted, then green again).**
- Shim comment one byte (`aws-lc` → `aws-lX` in `tpq_awslc.h`) → stamp test
  red on `shim`.
- `random_get` filling a constant → «random_get … chunks» red AND (after drift
  5) «fresh randomness» red.
- KAT check disabled in `detectWasmPq` → both `wasm-kat` cases red.
- The heap wipe removed (`fill(0)` before `free`) → «no key surface … zeroed
  before free» red.

**Evidence.**
- Narrow suites: `bun test scripts/test/awslc-wasm-core.test.ts
  packages/transport/test/{pq-wasm,pq-web-select,pq-webcrypto,pq-noble-guard}.test.ts
  apps/web/test` → **177 pass, 0 fail** (24 files). Changelog tests 21/21.
- `tsc -p apps/web` clean, and a scoped tsc over the new transport/script files
  is clean (its `BufferSource`/`CryptoKeyPair` misses are the scoped program's
  own, shown by the untouched `pq-bun.ts` too).
- `biome check` on all 28 changed files: no fixes.
- `bun run web:build --verify` → both runs `a48b7832…f5fd`, «reproducible:
  OK». The entry is 1,275 kB (443 kB gzip): the inlined module, the plan's
  accepted cost.
- Real browsers, through a scratch harness: it bundles the real `selectWebPq`,
  `detectWebCryptoPq` and `detectWasmPq` with the committed module, serves it
  under a CSP with and without `'wasm-unsafe-eval'`, and has Bun verify the
  browser's WASM signature and the browser decapsulate Bun's ciphertext:
  ```
  Chrome 158  /       selected webcrypto   native ok         wasm ok  bunVerifiesBrowserSig true  browserDecapsBunCt true
  Chrome 158  /strict selected webcrypto   native ok         wasm wasm-blocked
  Firefox 153 /       selected aws-lc-wasm native no-ml-kem  wasm ok  bunVerifiesBrowserSig true  browserDecapsBunCt true
  Firefox 153 /strict {native no-ml-kem, wasm wasm-blocked}
  Safari 27.2 not driven: «You must enable 'Allow remote automation' …»
  ```
- Mobile e2e: not run. No mobile code changed (the shim is read, not edited).

**Unverified (one line each).** Safari 27.2 / iOS Safari: the owner enables
Safari ▸ Settings ▸ Developer ▸ «Allow remote automation», then re-run the
harness with `safari`. Edge: not installed here (same Chromium engine as
Chrome; an inference, not a test). The built page itself was not driven to
its QR screen in Firefox; the harness proves the same detect path.

## Review

*— claude-opus-5-5, 2026-12-09*

**Verdict: REQUEST-CHANGES (blocked, nothing to review).** `git diff main...HEAD`
touches only this doc. Execution stopped at gate G1, as the plan's stop rule
requires, so no code, test or artefact exists to attack.

- **Checked:** `which emcc wasm-ld` → not found (only `/usr/bin/clang`).
  `.tentacle/cache/` does not exist. `packages/transport/src/pq-wasm.ts`,
  `pq-web-select.ts` and `packages/transport/wasm/` are absent. Execution's
  blocker is TRUE.
- **Gate:** `bun run lint` is clean (3464 files). `bun run typecheck` is green.
  No test file was touched, so no tests ran and no mutation was possible. The
  e2e gate did not run because there is no web/mobile code change.
- **Privacy:** the diff's only addresses are loopback (`127.0.0.1`). It
  contains no user name, host name or key path.
- **Finding 1 (MEDIUM, merge-blocking):** the load-bearing assumption (aws-lc →
  `wasm32`) is still unproven, and the header says "implementation — APPROVED".
  Merging now would record a feat that does not exist. The branch must not merge
  until G0–G2 run (owner: approve the emsdk/aws-lc download + browser launches,
  or pre-install emsdk/wasi-sdk) and the slice is built.
- **Note (low):** the commit says `exec (deepseek)`, but the Execution section is
  signed `claude-opus-5-5`. Sign it with the model that ran it (AGENTS §10).
- **Attacks tried:** (1) a privacy scan of the diff found nothing. (2) the
  Execution claims were re-run (toolchain, cache, missing files) and hold.
  (3) lint and typecheck baselines are unchanged.
- **Executor behaviour:** correct. It honoured the G1 stop and the two-strike
  rule and escalated with a precise decision. It did not improvise a JS
  fallback.
- Reviewed by claude-opus-5-5, the same model as the planner (fresh context).

### Round 2

*— claude-opus-5-5, 2026-12-09*

**Verdict: REQUEST-CHANGES (still blocked).** `git diff HEAD~1` adds only
"Fix round 1" prose to this doc. There is no code, so nothing can be
mutation-checked.

- **Finding 1 (MEDIUM): still open, as expected.** Re-checked: `emcc` and
  `wasm-ld` are not found. G1 is still unproven, and the branch must not merge.
  The blocker sits outside the chain: the owner must approve the emsdk + aws-lc
  download and the browser launches, or pre-install emsdk/wasi-sdk.
- **Signature note (low): not fixed.** "Fix round 1" is signed
  `claude-opus-5-5`, but its commit `088433b9` says `(deepseek)` again. One of
  the two is wrong.
- **Header (low):** line 3 still reads "implementation — APPROVED", with no
  "blocked at G1" marker.
- **Gate:** `bun run lint` is clean (3464 files) and `bun run typecheck` is
  green. No test files were touched.

### Round 3

*— claude-opus-5-5, 2026-12-09*

**Verdict: REQUEST-CHANGES (still blocked at G1).** `git diff main...HEAD`
touches only this doc. No code, test or artefact exists (`pq-wasm.ts`,
`packages/transport/wasm/` absent), so there is nothing to mutation-check and
no e2e flow to run (no web/mobile code changed).

- **Finding 1 (MEDIUM, merge-blocking): still open.** G1 (aws-lc → `wasm32`)
  is unproven; `emcc` is not found and `.tentacle/cache/` does not exist. The
  header now says BLOCKED / do not merge, which is correct.
- **Finding 2 (MEDIUM): Fix round 2's toolchain claim is now false.**
  `which wasm-ld` → `/opt/homebrew/bin/wasm-ld` (round 2 says "both not
  found"). The owner decision should be taken on current facts: a Homebrew
  LLVM `wasm-ld` may make the wasi-sdk fallback (OD1) reachable with only a
  wasi sysroot download, not a full emsdk. Re-check and correct the Execution
  record before asking the owner. (I could not inspect what provides it:
  listing the Homebrew prefix needs approval.)
- **Gate:** `bun run lint` clean (3464 files); `bun run typecheck` green. No
  test files touched.
- **Privacy:** only loopback `127.0.0.1` in the diff; no user, host or key path.
- **Executor behaviour:** honoured the G1 stop rule; did not improvise a JS
  fallback.

### Round 2 — the implemented slice

*— claude-opus-5-5, 2026-12-09*

**Verdict: PASS.** `git diff HEAD~1` = the whole slice (34 files).

- **Round 3 Finding 1 (G1 unproven): FIXED.** The module and stamp are
  committed, `pq-wasm.ts` is real, and the Firefox harness evidence is recorded.
  `strings` on the `.wasm` shows no local path (`/Users`, `/opt`, `/tmp`,
  `.tentacle`).
- **Round 3 Finding 2 (stale `wasm-ld` claim): FIXED.** Execution names the
  Homebrew llvm/lld/wasi-libc toolchain, and the stamp records it.
- **Mutations (each reverted, tree clean):** (a) `selectWebPq` running the
  wasm thunk before the native check → «wasm thunk is NEVER called» red (1
  fail). (b) the import check reduced to "every import allowed" (the
  missing-import leg dropped) → **survived**. Low: a module with FEWER imports
  is less capable, not more. The executor's own mutations (stamp/shim, constant
  `random`, KAT off, heap wipe off) are recorded above.
- **§7 checks:** wire, daemon, relay and authorize are untouched. The browser
  stays an untrusted initiator. The CSP widens only by `'wasm-unsafe-eval'`, in
  the meta and Caddy together (drift test). `connect-src` is unchanged, and the
  bytes are inlined in the SRI'd entry. The key-in-page-memory trade-off is the
  one stated in Design, not widened. Logic stays in the pure
  `strings.ts`/`page.ts`.
- **Gate:** touched suites 177 pass / 0 fail (24 files); `bun run lint` clean
  (3475 files); `bun run typecheck` green. No mobile code changed, so no e2e
  run.
- **Open, not merge-blocking:** Safari is not driven (owner switch). The
  changelog honestly claims only Firefox.

## Appendix — browser harness

The Execution's real-browser evidence (Fix round 1, cont.). Run from
`.tentacle/tmp/web-pq-wasm/`: `bun browser-probe.ts <chrome|firefox|safari> <repo root>`.

`browser-probe.ts`:

```ts
// Serves probe-entry.ts under the page's CSP ("/") and without 'wasm-unsafe-eval' ("/strict"),
// launches ONE browser, prints what it posts. Usage: bun browser-probe.ts <chrome|firefox|safari> <repo>
import { mkdtempSync } from "node:fs";
import { join } from "node:path";

const which = process.argv[2] ?? "chrome";
const repo = process.argv[3] ?? ".";
const here = import.meta.dir;
const { bunPq } = await import(`${repo}/packages/transport/src/pq-bun.ts`);
const wasm = new Uint8Array(await Bun.file(`${repo}/packages/transport/wasm/tentacle-pq.wasm`).arrayBuffer());
const built = await Bun.build({
  entrypoints: [join(here, "probe-entry.ts")],
  target: "browser",
  format: "esm",
  define: { PQ_WASM_B64: JSON.stringify(Buffer.from(wasm).toString("base64")) },
});
if (!built.success) throw new Error(built.logs.map(String).join("\n"));
const js = await built.outputs[0]?.text();
const PORT = 18473;
const CSP = {
  "/": "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'",
  "/strict": "default-src 'none'; script-src 'self'; connect-src 'self'",
} as Record<string, string>;
const fromHex = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (x) => Number.parseInt(x, 16));
const toHex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const results: unknown[] = [];

Bun.serve({
  port: PORT,
  hostname: "127.0.0.1",
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/probe.js") {
      return new Response(js, { headers: { "content-type": "text/javascript" } });
    }
    if (url.pathname === "/interop") {
      const b = (await req.json()) as Record<string, string>;
      const s = (k: string) => fromHex(b[k] ?? "");
      const verified = await bunPq.sigVerify(s("pk"), s("msg"), s("sig"), s("ctx"));
      const sent = await bunPq.kemEncaps(s("ek"));
      return Response.json({ verified, ct: toHex(sent.ct), ss: toHex(sent.ss) });
    }
    if (url.pathname === "/result") {
      results.push(JSON.parse(await req.text()));
      return new Response("ok");
    }
    const csp = CSP[url.pathname];
    if (csp === undefined) return new Response("no", { status: 404 });
    return new Response('<!doctype html><script type="module" src="/probe.js"></script>', {
      headers: { "content-type": "text/html", "content-security-policy": csp },
    });
  },
});

const urls = Object.keys(CSP).map((p) => `http://127.0.0.1:${PORT}${p}`);
const procs: Bun.Subprocess[] = [];
const prof = (name: string) => mkdtempSync(join(here, `${name}-`));

if (which === "chrome") {
  const bin = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  for (const u of urls) {
    procs.push(
      Bun.spawn([bin, "--headless=new", "--disable-gpu", "--no-first-run", `--user-data-dir=${prof("chrome")}`, u], {
        stdout: "ignore",
        stderr: "ignore",
      }),
    );
  }
} else if (which === "firefox") {
  for (const u of urls) {
    procs.push(
      Bun.spawn(["/Applications/Firefox.app/Contents/MacOS/firefox", "--headless", "--no-remote", "--profile", prof("ff"), u], {
        stdout: "ignore",
        stderr: "ignore",
      }),
    );
  }
} else {
  const drv = Bun.spawn(["/usr/bin/safaridriver", "-p", "18474"], { stdout: "pipe", stderr: "pipe" });
  procs.push(drv);
  const base = "http://127.0.0.1:18474";
  let session = "";
  for (let i = 0; i < 50 && session === ""; i++) {
    await Bun.sleep(200);
    try {
      const res = await fetch(`${base}/session`, {
        method: "POST",
        body: JSON.stringify({ capabilities: { alwaysMatch: { browserName: "safari" } } }),
      });
      const body = (await res.json()) as { value?: { sessionId?: string; message?: string } };
      if (body.value?.sessionId) session = body.value.sessionId;
      else {
        console.log("safaridriver refused:", body.value?.message);
        break;
      }
    } catch {
      // not listening yet
    }
  }
  if (session !== "") {
    for (const u of urls) {
      const before = results.length;
      await fetch(`${base}/session/${session}/url`, { method: "POST", body: JSON.stringify({ url: u }) });
      for (let i = 0; i < 150 && results.length === before; i++) await Bun.sleep(100);
    }
    await fetch(`${base}/session/${session}`, { method: "DELETE" });
  }
}

for (let i = 0; i < 600 && results.length < urls.length; i++) await Bun.sleep(100);
for (const r of results) console.log(JSON.stringify(r));
console.log(`${which}: ${results.length}/${urls.length} results`);
for (const p of procs) p.kill();
process.exit(0);
```

`probe-entry.ts`:

```ts
// Browser probe (bundled by browser-probe.ts): runs the REAL selection, each path alone,
// and one wasm interop round with Bun on the server. Posts the JSON to /result.
import { selectWebPq } from "../../worktrees/web-pq-wasm/packages/transport/src/pq-web-select.ts";
import { detectWasmPq } from "../../worktrees/web-pq-wasm/packages/transport/src/pq-wasm.ts";
import { detectWebCryptoPq } from "../../worktrees/web-pq-wasm/packages/transport/src/pq-webcrypto.ts";

declare const PQ_WASM_B64: string;
const bytes = () => Uint8Array.from(atob(PQ_WASM_B64), (c) => c.charCodeAt(0));
const hex = (b: Uint8Array) => Array.from(b, (v) => v.toString(16).padStart(2, "0")).join("");
const wasmDeps = () => ({
  WebAssembly: globalThis.WebAssembly,
  bytes,
  random: (o: Uint8Array) => {
    crypto.getRandomValues(o);
  },
});

const r: Record<string, unknown> = { csp: location.pathname, ua: navigator.userAgent };
try {
  const sel = await selectWebPq({
    native: () => detectWebCryptoPq(globalThis.crypto?.subtle),
    wasm: () => detectWasmPq(wasmDeps()),
  });
  r.selected = sel.ok ? sel.pq.backend : { native: sel.native, wasm: sel.wasm };
  const n = await detectWebCryptoPq(globalThis.crypto?.subtle);
  r.native = n.ok ? "ok" : n.reason;
  const w = await detectWasmPq(wasmDeps());
  r.wasm = w.ok ? "ok" : w.reason;
  if (w.ok) {
    const id = await w.pq.generateIdentity();
    const msg = new TextEncoder().encode("from a real browser");
    const ctx = new TextEncoder().encode("tentacle-e2e/4 initiator");
    const kem = await w.pq.kemKeygen();
    const res = await fetch("/interop", {
      method: "POST",
      body: JSON.stringify({
        pk: hex(id.publicKey),
        msg: hex(msg),
        ctx: hex(ctx),
        sig: hex(await id.sign(msg, ctx)),
        ek: hex(kem.ek),
      }),
    });
    const back = (await res.json()) as { verified: boolean; ct: string; ss: string };
    const ct = Uint8Array.from(back.ct.match(/../g) ?? [], (h) => Number.parseInt(h, 16));
    r.bunVerifiesBrowserSig = back.verified;
    r.browserDecapsBunCt = hex(await w.pq.kemDecaps(kem.dk, ct)) === back.ss;
  }
} catch (e) {
  r.error = String(e);
}
await fetch("/result", { method: "POST", body: JSON.stringify(r) });
```
