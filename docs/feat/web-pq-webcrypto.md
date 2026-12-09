# feat/web-pq-webcrypto — WebCrypto ML-KEM/ML-DSA backend for the browser (slice S1)

> **Status:** context — **BLOCKED** on the precondition check (Chrome stable default-on); Implementation NOT approved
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

Not written: it stands on the default-on fact above, which is unverified.
NOT approved.

## Execution

## Review
