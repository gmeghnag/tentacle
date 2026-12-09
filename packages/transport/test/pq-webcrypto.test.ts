/**
 * The browser's post-quantum backend (docs/feat/web-pq-webcrypto.md), run here
 * on Bun's own `crypto.subtle` — the same handle-based WebCrypto calls Chrome
 * makes. Interop with `bunPq`, the same refusals, a handle-only ML-DSA identity,
 * a full E2E v4 handshake with the wire unchanged, the trial-run feature detect
 * and a browser-bundle guard.
 */
import { describe, expect, test } from "bun:test";
import { builtinModules } from "node:module";
import { createByteCarrierPair } from "../src/channel.ts";
import {
  generateStaticKeypair,
  noiseInitiator,
  noiseResponder,
  systemRandom,
} from "../src/noise-channel.ts";
import { NoiseError } from "../src/noise.ts";
import { bunPq } from "../src/pq-bun.ts";
import { pqIdOf } from "../src/pq-identity.ts";
import {
  KEM_CIPHERTEXT_BYTES,
  KEM_PUBLIC_KEY_BYTES,
  KEM_SHARED_SECRET_BYTES,
  MLDSA_PUBLIC_KEY_BYTES,
  MLDSA_SIGNATURE_BYTES,
  PqError,
  type PqKem,
} from "../src/pq-native.ts";
import {
  type WebPqRefusal,
  type WebSubtle,
  detectWebCryptoPq,
  webCryptoPq,
} from "../src/pq-webcrypto.ts";
import { TEST_PQ } from "./support/pq-test-identity.ts";

const hex = (b: Uint8Array): string => Buffer.from(b).toString("hex");
const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const CTX = enc("tentacle-e2e/4 initiator");

type Method = (...args: unknown[]) => Promise<unknown>;
const METHODS = [
  "generateKey",
  "importKey",
  "exportKey",
  "encapsulateBits",
  "decapsulateBits",
  "sign",
  "verify",
] as const;
type Name = (typeof METHODS)[number];
type Override = (next: Method, ...args: unknown[]) => Promise<unknown>;

/** Bun's real `subtle`, with some members replaced: each fake breaks ONE thing. */
function wrapSubtle(over: Partial<Record<Name, Override>> = {}): WebSubtle {
  const real = crypto.subtle as unknown as Record<Name, Method>;
  const out: Partial<Record<Name, Method>> = {};
  for (const m of METHODS) {
    const next: Method = (...args) => real[m].apply(crypto.subtle, args);
    const o = over[m];
    out[m] = o ? (...args) => o(next, ...args) : next;
  }
  return out as unknown as WebSubtle;
}

const algName = (a: unknown): string =>
  typeof a === "string" ? a : String((a as { name?: unknown }).name);

const notSupported = (): Promise<never> =>
  Promise.reject(new DOMException("unsupported", "NotSupportedError"));

const web = webCryptoPq(crypto.subtle);

describe("ML-KEM-768 through the browser's WebCrypto", () => {
  test("interoperates with bunPq both ways, at the FIPS 203 sizes", async () => {
    const a = await web.kemKeygen();
    expect(a.ek.length).toBe(KEM_PUBLIC_KEY_BYTES);
    const toWeb = await bunPq.kemEncaps(a.ek);
    expect(hex(await web.kemDecaps(a.dk, toWeb.ct))).toBe(hex(toWeb.ss));

    const b = await bunPq.kemKeygen();
    const toBun = await web.kemEncaps(b.ek);
    expect(toBun.ct.length).toBe(KEM_CIPHERTEXT_BYTES);
    expect(toBun.ss.length).toBe(KEM_SHARED_SECRET_BYTES);
    expect(hex(await bunPq.kemDecaps(b.dk, toBun.ct))).toBe(hex(toBun.ss));
  });

  test("offset views in, fresh exact-length arrays out", async () => {
    const { ek, dk } = await web.kemKeygen();
    const big = new Uint8Array(ek.length + 8);
    big.set(ek, 8);
    const sent = await web.kemEncaps(big.subarray(8));
    for (const out of [ek, sent.ct, sent.ss]) {
      expect(out.byteOffset).toBe(0);
      expect(out.buffer.byteLength).toBe(out.length);
    }
    const ctBig = new Uint8Array(sent.ct.length + 3);
    ctBig.set(sent.ct, 3);
    expect(hex(await web.kemDecaps(dk, ctBig.subarray(3)))).toBe(hex(sent.ss));
  });

  test("a wrong but well-formed ciphertext answers a different secret (implicit rejection)", async () => {
    const { ek, dk } = await web.kemKeygen();
    const sent = await bunPq.kemEncaps(ek);
    const ct = Uint8Array.from(sent.ct);
    ct[0] = (ct[0] ?? 0) ^ 1;
    expect(hex(await web.kemDecaps(dk, ct))).not.toBe(hex(sent.ss));
  });

  describe.each([
    ["bunPq", bunPq as PqKem],
    ["webcrypto", web as PqKem],
  ])("the refusal contract (%s)", (_name, kem) => {
    test("wrong lengths and a modulus-failing ek reject with the shared PqError messages", async () => {
      const { ek, dk } = await kem.kemKeygen();
      await expect(kem.kemEncaps(ek.subarray(1))).rejects.toThrow(
        new PqError(`ek must be a Uint8Array of ${KEM_PUBLIC_KEY_BYTES} bytes`),
      );
      await expect(kem.kemDecaps(dk, new Uint8Array(KEM_CIPHERTEXT_BYTES - 1))).rejects.toThrow(
        new PqError(`ct must be a Uint8Array of ${KEM_CIPHERTEXT_BYTES} bytes`),
      );
      const bad = Uint8Array.from(ek);
      // The last coefficient of the last vector, pushed to 0xfff ≥ q.
      bad.set([0xff, 0xff, 0xff], ek.length - 35);
      const err = await kem.kemEncaps(bad).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PqError);
      expect((err as Error).message).toBe("ek failed the FIPS 203 encapsulation-key check");
    });
  });
});

describe("the ML-DSA-65 identity is handle-based", () => {
  test("generated non-extractable, only the public key ever exported", async () => {
    const generated: Array<{ name: string; extractable: unknown }> = [];
    const exported: string[] = [];
    const spy = wrapSubtle({
      generateKey: (next, alg, extractable, usages) => {
        generated.push({ name: algName(alg), extractable });
        return next(alg, extractable, usages);
      },
      exportKey: (next, format, key) => {
        exported.push(String(format));
        return next(format, key);
      },
    });
    const identity = await webCryptoPq(spy).generateIdentity();
    const message = enc("transcript hash");
    const signature = await identity.sign(message, CTX);

    expect(generated).toEqual([{ name: "ML-DSA-65", extractable: false }]);
    expect(exported).toEqual(["raw-public"]);
    expect(Object.keys(identity).sort()).toEqual(["publicKey", "sign"]);
    expect(identity.publicKey.length).toBe(MLDSA_PUBLIC_KEY_BYTES);
    expect(signature.length).toBe(MLDSA_SIGNATURE_BYTES);
    expect(await bunPq.sigVerify(identity.publicKey, message, signature, CTX)).toBe(true);
    expect(await web.sigVerify(identity.publicKey, message, signature, CTX)).toBe(true);
    const other = enc("tentacle-e2e/4 responder");
    expect(await bunPq.sigVerify(identity.publicKey, message, signature, other)).toBe(false);
    expect(await web.sigVerify(identity.publicKey, message, signature, other)).toBe(false);
  });

  test("a context over 255 bytes is refused before signing", async () => {
    const identity = await web.generateIdentity();
    await expect(identity.sign(enc("m"), new Uint8Array(256))).rejects.toThrow(PqError);
    // 255 is the FIPS 204 cap, still accepted.
    expect((await identity.sign(enc("m"), new Uint8Array(255))).length).toBe(MLDSA_SIGNATURE_BYTES);
  });

  test("sigVerify is a predicate: malformed input answers false, never throws", async () => {
    const identity = await web.generateIdentity();
    const m = enc("m");
    const sig = await identity.sign(m, CTX);
    expect(await web.sigVerify(identity.publicKey.subarray(1), m, sig, CTX)).toBe(false);
    expect(await web.sigVerify(identity.publicKey, m, sig.subarray(1), CTX)).toBe(false);
    expect(await web.sigVerify(identity.publicKey, m, sig, new Uint8Array(256))).toBe(false);
    const garbage = new Uint8Array(MLDSA_PUBLIC_KEY_BYTES).fill(0xff);
    expect(await web.sigVerify(garbage, m, sig, CTX)).toBe(false);
    // bunPq signs (seed-based), web verifies: one ML-DSA, two backends.
    const s = await bunPq.sigSign(new Uint8Array(32).fill(7), m, CTX);
    expect(
      await web.sigVerify(await bunPq.sigPublicKey(new Uint8Array(32).fill(7)), m, s, CTX),
    ).toBe(true);
  });
});

async function until(cond: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting for the condition");
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe("an E2E v4 handshake with the web backend as initiator (wire unchanged)", () => {
  async function handshake(allow: boolean) {
    const device = generateStaticKeypair(systemRandom);
    const daemon = generateStaticKeypair(systemRandom);
    const identity = await web.generateIdentity();
    const seen: Uint8Array[] = [];
    const [a, b] = createByteCarrierPair();
    const [ini, res] = await Promise.allSettled([
      noiseInitiator(a, {
        kem: web,
        identity,
        verify: web.sigVerify,
        staticKey: device.privateKey,
        remoteStatic: daemon.publicKey,
        remotePqId: TEST_PQ.remotePqId,
        random: systemRandom,
      }),
      noiseResponder(b, {
        kem: bunPq,
        identity: TEST_PQ.identity,
        verify: bunPq.sigVerify,
        staticKey: daemon.privateKey,
        authorize: (_k, pqId) => {
          seen.push(pqId);
          return allow;
        },
        random: systemRandom,
      }),
    ]);
    return { ini, res, identity, seen };
  }

  test("both ends confirm; the daemon sees the browser's ML-DSA id; messages round-trip", async () => {
    const { ini, res, identity, seen } = await handshake(true);
    if (ini.status !== "fulfilled" || res.status !== "fulfilled") {
      throw new Error(`handshake failed: ${String(ini.status === "rejected" ? ini.reason : "")}`);
    }
    const c = ini.value;
    const d = res.value;
    expect(hex(d.remotePqId)).toBe(hex(pqIdOf(identity.publicKey)));
    expect(seen.map(hex)).toEqual([hex(pqIdOf(identity.publicKey))]);
    expect(hex(c.remotePqId)).toBe(hex(TEST_PQ.remotePqId));
    const up: string[] = [];
    const down: string[] = [];
    d.setOnMessage((m) => up.push(m));
    c.setOnMessage((m) => down.push(m));
    c.send("from the browser");
    d.send("from the daemon");
    await until(() => up.length === 1 && down.length === 1);
    expect(up).toEqual(["from the browser"]);
    expect(down).toEqual(["from the daemon"]);
    c.close();
  });

  test("a daemon that denies the key: the initiator rejects `denied`", async () => {
    const { ini } = await handshake(false);
    expect(ini.status).toBe("rejected");
    const reason = ini.status === "rejected" ? ini.reason : undefined;
    expect(reason).toBeInstanceOf(NoiseError);
    expect((reason as NoiseError).kind).toBe("denied");
  });
});

describe("a native result of the wrong length is refused, never passed on", () => {
  const short = (next: (...a: unknown[]) => Promise<unknown>, ...args: unknown[]) =>
    next(...args).then((b) => (b as ArrayBuffer).slice(0, -1));

  test("a 3308-byte signature: sign rejects PqError", async () => {
    const identity = await webCryptoPq(wrapSubtle({ sign: short })).generateIdentity();
    await expect(identity.sign(enc("m"), CTX)).rejects.toThrow(PqError);
  });

  test("a 31-byte shared secret: kemDecaps rejects PqError", async () => {
    const kem = webCryptoPq(wrapSubtle({ decapsulateBits: short }));
    const { ek, dk } = await kem.kemKeygen();
    const sent = await kem.kemEncaps(ek);
    await expect(kem.kemDecaps(dk, sent.ct)).rejects.toThrow(PqError);
  });
});

describe("detectWebCryptoPq: a trial run, never a name check", () => {
  test("Bun's WebCrypto passes and hands out the webcrypto backend", async () => {
    const r = await detectWebCryptoPq(crypto.subtle);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.pq.backend).toBe("webcrypto");
  });

  const cases: Array<[string, WebSubtle | undefined, WebPqRefusal]> = [
    ["no subtle at all", undefined, "no-webcrypto"],
    [
      "ML-KEM generateKey NotSupportedError",
      wrapSubtle({
        generateKey: (next, alg, ...rest) =>
          algName(alg) === "ML-KEM-768" ? notSupported() : next(alg, ...rest),
      }),
      "no-ml-kem",
    ],
    [
      "ML-KEM encapsulateBits missing",
      wrapSubtle({ encapsulateBits: () => notSupported() }),
      "no-ml-kem",
    ],
    [
      "ML-KEM round trip yields a different secret",
      wrapSubtle({
        decapsulateBits: (next, ...args) =>
          next(...args).then((ss) => new Uint8Array(ss as ArrayBuffer).map((b) => b ^ 0xff).buffer),
      }),
      "no-ml-kem",
    ],
    [
      "ML-DSA sign returns a 3308-byte signature",
      wrapSubtle({
        sign: (next, ...args) => next(...args).then((sig) => (sig as ArrayBuffer).slice(0, -1)),
      }),
      "no-ml-dsa",
    ],
    [
      "ML-DSA generateKey NotSupportedError",
      wrapSubtle({
        generateKey: (next, alg, ...rest) =>
          algName(alg) === "ML-DSA-65" ? notSupported() : next(alg, ...rest),
      }),
      "no-ml-dsa",
    ],
    ["verify always false", wrapSubtle({ verify: async () => false }), "no-ml-dsa"],
    [
      "verify ignores context (always true)",
      wrapSubtle({ verify: async () => true }),
      "context-ignored",
    ],
    [
      "the private key exports as pkcs8",
      wrapSubtle({
        exportKey: (next, format, key) =>
          format === "pkcs8" ? Promise.resolve(new ArrayBuffer(16)) : next(format, key),
      }),
      "key-extractable",
    ],
    [
      "generateKey ignores extractable=false",
      wrapSubtle({
        generateKey: (next, alg, _extractable, usages) => next(alg, true, usages),
      }),
      "key-extractable",
    ],
  ];

  test.each(cases)("%s → refused", async (_name, subtle, reason) => {
    expect(await detectWebCryptoPq(subtle)).toEqual({ ok: false, reason });
  });

  test("never throws, even on a subtle whose members throw synchronously or are missing", async () => {
    const throwing = {
      generateKey: () => {
        throw new Error("sync");
      },
    } as unknown as WebSubtle;
    expect(await detectWebCryptoPq(throwing)).toEqual({ ok: false, reason: "no-ml-kem" });
    expect(await detectWebCryptoPq({} as WebSubtle)).toEqual({ ok: false, reason: "no-ml-kem" });
    // A page in an insecure context reads `crypto.subtle` as undefined; `null` is refused the same way.
    expect(await detectWebCryptoPq(null as unknown as WebSubtle)).toEqual({
      ok: false,
      reason: "no-webcrypto",
    });
  });
});

describe("the browser bundle stays free of Node and Bun", () => {
  test("Bun.build target=browser: no Node builtin in the import graph, no Bun. reference", async () => {
    const dir = `${import.meta.dir}/../src`;
    // The browser target STUBS a Node import silently (`var {x} = (() => ({}))`),
    // so the output text cannot show one: the metafile's input graph does.
    const r = (await Bun.build({
      entrypoints: [`${dir}/pq-webcrypto.ts`, `${dir}/noise-channel.ts`],
      target: "browser",
      format: "esm",
      metafile: true,
    } as Parameters<typeof Bun.build>[0])) as Awaited<ReturnType<typeof Bun.build>> & {
      readonly metafile?: {
        readonly inputs: Record<
          string,
          { readonly imports: ReadonlyArray<{ readonly path: string }> }
        >;
      };
    };
    expect(r.logs.map(String)).toEqual([]);
    expect(r.success).toBe(true);
    const inputs = Object.entries(r.metafile?.inputs ?? {});
    expect(inputs.some(([file]) => file.endsWith("pq-webcrypto.ts"))).toBe(true);
    const builtins = new Set(builtinModules);
    const nodeImports = inputs.flatMap(([file, info]) =>
      info.imports
        .filter((i) => i.path.startsWith("node:") || builtins.has(i.path.split("/")[0] ?? ""))
        .map((i) => `${file} -> ${i.path}`),
    );
    expect(nodeImports).toEqual([]);
    expect(r.outputs.length).toBeGreaterThan(0);
    for (const out of r.outputs) {
      expect((await out.text()).match(/\bBun\.[a-zA-Z]+/g) ?? []).toEqual([]);
    }
  });
});
