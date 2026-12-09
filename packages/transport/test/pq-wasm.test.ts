/**
 * The browser's WebAssembly fallback (docs/feat/web-pq-wasm.md): aws-lc's
 * ML-KEM-768 / ML-DSA-65 in the committed `wasm/tentacle-pq.wasm`, run here on
 * Bun's own WebAssembly. The NIST ACVP tables through the raw module, interop
 * with `bunPq` and the S1 WebCrypto backend, a full E2E v4 handshake with the
 * wire unchanged, the shared refusal contract, the trial-run detect (one break
 * per refusal), no key surface, and a browser-bundle guard.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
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
  KEM_SECRET_KEY_BYTES,
  KEM_SHARED_SECRET_BYTES,
  MLDSA_CONTEXT_MAX_BYTES,
  MLDSA_PUBLIC_KEY_BYTES,
  MLDSA_SEED_BYTES,
  MLDSA_SIGNATURE_BYTES,
  PqError,
  type PqKem,
} from "../src/pq-native.ts";
import {
  PQ_WASM_KAT,
  type PqWasmRaw,
  type WasmPqDeps,
  detectWasmPq,
  instantiatePqWasm,
  wasiImports,
  wasmPq,
} from "../src/pq-wasm.ts";
import { type WebPq, webCryptoPq } from "../src/pq-webcrypto.ts";
import { TEST_PQ } from "./support/pq-test-identity.ts";
import mldsaVectors from "./vectors/mldsa65-acvp.json";
import kemVectors from "./vectors/mlkem768-acvp.json";
import cross from "./vectors/pq-crosscheck-v1.json";

const WASM = `${import.meta.dir}/../wasm/tentacle-pq.wasm`;
const hex = (b: Uint8Array): string => Buffer.from(b).toString("hex").toUpperCase();
const bytes = (h: string): Uint8Array => Uint8Array.from(Buffer.from(h, "hex"));
const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const CTX = enc("tentacle-e2e/4 initiator");

const deps = (over: Partial<WasmPqDeps> = {}): WasmPqDeps => ({
  WebAssembly,
  bytes: () => new Uint8Array(readFileSync(WASM)),
  random: (out) => {
    crypto.getRandomValues(out);
  },
  ...over,
});

const detected = await detectWasmPq(deps());
function pq(): WebPq {
  if (!detected.ok) throw new Error(`detectWasmPq refused: ${detected.reason}`);
  return detected.pq;
}
const web = webCryptoPq(crypto.subtle);

/** The raw module's heap, for the ACVP rows the backend does not expose (test seam). */
function heap(raw: PqWasmRaw) {
  const mem = () => new Uint8Array(raw.memory.buffer);
  const alloc = (n: number): number => raw.exports.malloc(Math.max(n, 1)) >>> 0;
  const put = (b: Uint8Array): number => {
    const p = alloc(b.length);
    mem().set(b, p);
    return p;
  };
  const read = (p: number, n: number): Uint8Array => mem().slice(p, p + n);
  return { alloc, put, read, x: raw.exports };
}

async function until(cond: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting for the condition");
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe("ACVP through the raw module (aws-lc compiled to wasm32)", () => {
  test("ML-KEM keyGen: d ‖ z gives the published ek AND dk", async () => {
    const h = heap(await instantiatePqWasm(deps()));
    for (const row of kemVectors.keyGen) {
      const ek = h.alloc(KEM_PUBLIC_KEY_BYTES);
      const key = h.x.tpq_mlkem768_from_seed(h.put(bytes(row.d + row.z)), ek);
      expect(key).not.toBe(0);
      expect(hex(h.read(ek, KEM_PUBLIC_KEY_BYTES))).toBe(row.ek);
      const dk = h.alloc(KEM_SECRET_KEY_BYTES);
      expect(h.x.tpq_mlkem768_dk(key, dk)).toBe(1);
      expect(hex(h.read(dk, KEM_SECRET_KEY_BYTES))).toBe(row.dk);
    }
  });

  test("ML-KEM decapsulation rows: the published dk and c give k (rows Bun cannot run)", async () => {
    const h = heap(await instantiatePqWasm(deps()));
    for (const row of kemVectors.decapsulation) {
      const key = h.x.tpq_mlkem768_from_dk(h.put(bytes(row.dk)));
      expect(key).not.toBe(0);
      const ss = h.alloc(KEM_SHARED_SECRET_BYTES);
      expect(h.x.tpq_mlkem768_decaps(key, h.put(bytes(row.c)), ss)).toBe(1);
      expect(hex(h.read(ss, KEM_SHARED_SECRET_BYTES))).toBe(row.k);
    }
  });

  test("ML-KEM encapsulationKeyCheck: the module encapsulates exactly to the valid ek", async () => {
    const h = heap(await instantiatePqWasm(deps()));
    for (const row of kemVectors.encapsulationKeyCheck) {
      const ek = bytes(row.ek);
      const ok =
        ek.length === KEM_PUBLIC_KEY_BYTES &&
        h.x.tpq_mlkem768_encaps(
          h.put(ek),
          h.alloc(KEM_CIPHERTEXT_BYTES),
          h.alloc(KEM_SHARED_SECRET_BYTES),
        ) === 1;
      expect([row.tcId, ok]).toEqual([row.tcId, row.testPassed]);
    }
  });

  test("ML-DSA keyGen: the seed gives the published pk", async () => {
    const h = heap(await instantiatePqWasm(deps()));
    for (const row of mldsaVectors.keyGen) {
      const pk = h.alloc(MLDSA_PUBLIC_KEY_BYTES);
      expect(h.x.tpq_mldsa65_pk_from_seed(h.put(bytes(row.seed)), pk)).toBe(1);
      expect(hex(h.read(pk, MLDSA_PUBLIC_KEY_BYTES))).toBe(row.pk);
    }
  });

  test("ML-DSA sigVer: every published verdict matches, with its own context", async () => {
    for (const row of mldsaVectors.sigVer) {
      const verdict = await pq().sigVerify(
        bytes(row.pk),
        bytes(row.message),
        bytes(row.signature),
        bytes(row.context),
      );
      expect([row.tcId, verdict]).toEqual([row.tcId, row.testPassed]);
    }
  });
});

describe("interop with pq-bun (the daemon's backend)", () => {
  test("ML-KEM both ways, at the FIPS 203 sizes", async () => {
    const a = await pq().kemKeygen();
    expect(a.ek.length).toBe(KEM_PUBLIC_KEY_BYTES);
    const toWasm = await bunPq.kemEncaps(a.ek);
    expect(hex(await pq().kemDecaps(a.dk, toWasm.ct))).toBe(hex(toWasm.ss));

    const b = await bunPq.kemKeygen();
    const toBun = await pq().kemEncaps(b.ek);
    expect(toBun.ct.length).toBe(KEM_CIPHERTEXT_BYTES);
    expect(toBun.ss.length).toBe(KEM_SHARED_SECRET_BYTES);
    expect(hex(await bunPq.kemDecaps(b.dk, toBun.ct))).toBe(hex(toBun.ss));
  });

  test("a wasm signature verifies in Bun under its context, not under another", async () => {
    const id = await pq().generateIdentity();
    const msg = enc("from the browser");
    const sig = await id.sign(msg, CTX);
    expect(sig.length).toBe(MLDSA_SIGNATURE_BYTES);
    expect(await bunPq.sigVerify(id.publicKey, msg, sig, CTX)).toBe(true);
    expect(await bunPq.sigVerify(id.publicKey, msg, sig, enc("tentacle-e2e/4 responder"))).toBe(
      false,
    );
  });

  test("Bun's committed signature (pq-crosscheck-v1) verifies in wasm; one flipped bit does not", async () => {
    const sig = bytes(cross.mldsa.sig);
    const args = [bytes(cross.mldsa.pk), bytes(cross.mldsa.msg)] as const;
    expect(await pq().sigVerify(args[0], args[1], sig, enc(cross.mldsa.ctx))).toBe(true);
    sig[100] = (sig[100] ?? 0) ^ 1;
    expect(await pq().sigVerify(args[0], args[1], sig, enc(cross.mldsa.ctx))).toBe(false);
  });

  test("the KAT inlined in pq-wasm.ts IS pq-crosscheck-v1's signature", () => {
    const b64 = (s: string) => Buffer.from(s, "base64").toString("hex").toUpperCase();
    expect(b64(PQ_WASM_KAT.pk)).toBe(cross.mldsa.pk);
    expect(b64(PQ_WASM_KAT.msg)).toBe(cross.mldsa.msg);
    expect(PQ_WASM_KAT.ctx as string).toBe(cross.mldsa.ctx);
    expect(b64(PQ_WASM_KAT.sig)).toBe(cross.mldsa.sig);
  });
});

describe("interop with the S1 WebCrypto backend", () => {
  test("ML-KEM both ways", async () => {
    const a = await pq().kemKeygen();
    const toWasm = await web.kemEncaps(a.ek);
    expect(hex(await pq().kemDecaps(a.dk, toWasm.ct))).toBe(hex(toWasm.ss));
    const b = await web.kemKeygen();
    const toWeb = await pq().kemEncaps(b.ek);
    expect(hex(await web.kemDecaps(b.dk, toWeb.ct))).toBe(hex(toWeb.ss));
  });

  test("signatures cross-verify both ways", async () => {
    const msg = enc("cross");
    const w = await pq().generateIdentity();
    expect(await web.sigVerify(w.publicKey, msg, await w.sign(msg, CTX), CTX)).toBe(true);
    const s = await web.generateIdentity();
    expect(await pq().sigVerify(s.publicKey, msg, await s.sign(msg, CTX), CTX)).toBe(true);
  });
});

describe("an E2E v4 handshake with the wasm backend as initiator (wire unchanged)", () => {
  async function handshake(allow: boolean) {
    const device = generateStaticKeypair(systemRandom);
    const daemon = generateStaticKeypair(systemRandom);
    const wasm = pq();
    const identity = await wasm.generateIdentity();
    const seen: Uint8Array[] = [];
    const [a, b] = createByteCarrierPair();
    const [ini, res] = await Promise.allSettled([
      noiseInitiator(a, {
        kem: wasm,
        identity,
        verify: wasm.sigVerify,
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

describe.each([
  ["bunPq", () => bunPq as PqKem],
  ["webcrypto", () => web as PqKem],
  ["aws-lc-wasm", () => pq() as PqKem],
])("the refusal contract (%s)", (_name, kemOf) => {
  test("wrong lengths and a modulus-failing ek reject with the shared PqError messages", async () => {
    const kem = kemOf();
    const { ek, dk } = await kem.kemKeygen();
    await expect(kem.kemEncaps(ek.subarray(1))).rejects.toThrow(
      new PqError(`ek must be a Uint8Array of ${KEM_PUBLIC_KEY_BYTES} bytes`),
    );
    await expect(kem.kemDecaps(dk, new Uint8Array(KEM_CIPHERTEXT_BYTES - 1))).rejects.toThrow(
      new PqError(`ct must be a Uint8Array of ${KEM_CIPHERTEXT_BYTES} bytes`),
    );
    const bad = Uint8Array.from(ek);
    bad.set([0xff, 0xff, 0xff], ek.length - 35);
    const err = await kem.kemEncaps(bad).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PqError);
    expect((err as Error).message).toBe("ek failed the FIPS 203 encapsulation-key check");
  });
});

describe("the wasm backend's own edges", () => {
  test("backend is aws-lc-wasm; outputs are fresh exact-length arrays", async () => {
    expect(pq().backend).toBe("aws-lc-wasm");
    const { ek, dk } = await pq().kemKeygen();
    const sent = await pq().kemEncaps(ek);
    const ss = await pq().kemDecaps(dk, sent.ct);
    for (const out of [ek, sent.ct, sent.ss, ss]) {
      expect(out.byteOffset).toBe(0);
      expect(out.buffer.byteLength).toBe(out.length);
    }
  });

  test("a dk decapsulates once: the second decaps rejects PqError", async () => {
    const { ek, dk } = await pq().kemKeygen();
    const sent = await bunPq.kemEncaps(ek);
    await pq().kemDecaps(dk, sent.ct);
    await expect(pq().kemDecaps(dk, sent.ct)).rejects.toBeInstanceOf(PqError);
  });

  test("a wrong but well-formed ciphertext answers a different secret (implicit rejection)", async () => {
    const { ek, dk } = await pq().kemKeygen();
    const sent = await bunPq.kemEncaps(ek);
    const ct = Uint8Array.from(sent.ct);
    ct[0] = (ct[0] ?? 0) ^ 1;
    expect(hex(await pq().kemDecaps(dk, ct))).not.toBe(hex(sent.ss));
  });

  test("fresh randomness: two keygens and two identities differ", async () => {
    const [a, b] = [await pq().kemKeygen(), await pq().kemKeygen()];
    expect(hex(a.ek)).not.toBe(hex(b.ek));
    const [c, d] = [await pq().generateIdentity(), await pq().generateIdentity()];
    expect(hex(c.publicKey)).not.toBe(hex(d.publicKey));
    // aws-lc's DRBG advances even on stuck entropy, so ONE instance cannot show
    // it: two fresh instances' FIRST keys can (equal iff the entropy is equal).
    const first = async () => (await wasmPq(await instantiatePqWasm(deps())).kemKeygen()).ek;
    expect(hex(await first())).not.toBe(hex(await first()));
  });

  test("a context over 255 bytes is refused before signing; sigVerify never throws", async () => {
    const id = await pq().generateIdentity();
    await expect(id.sign(enc("m"), new Uint8Array(MLDSA_CONTEXT_MAX_BYTES + 1))).rejects.toThrow(
      new PqError(`context must be a Uint8Array of at most ${MLDSA_CONTEXT_MAX_BYTES} bytes`),
    );
    const sig = await id.sign(enc("m"), CTX);
    const v = pq().sigVerify;
    expect(await v(id.publicKey.subarray(1), enc("m"), sig, CTX)).toBe(false);
    expect(await v(id.publicKey, enc("m"), sig.subarray(1), CTX)).toBe(false);
    expect(await v(id.publicKey, enc("m"), sig, new Uint8Array(256))).toBe(false);
    expect(await v(id.publicKey, new Uint8Array(0), sig, new Uint8Array(0))).toBe(false);
  });

  test("no key surface: the identity is {publicKey, sign}; every heap seed copy is zeroed before free", async () => {
    const raw = await instantiatePqWasm(deps());
    const seeds = new Set<number>();
    const atFree: Uint8Array[] = [];
    const x = raw.exports;
    const spy: PqWasmRaw = {
      memory: raw.memory,
      exports: {
        ...x,
        malloc: (n: number) => {
          const p = x.malloc(n);
          if (n === MLDSA_SEED_BYTES) seeds.add(p >>> 0);
          return p;
        },
        free: (p: number) => {
          if (seeds.has(p >>> 0)) {
            atFree.push(new Uint8Array(raw.memory.buffer).slice(p, p + MLDSA_SEED_BYTES));
          }
          x.free(p);
        },
      },
    };
    const backend = wasmPq(spy);
    const id = await backend.generateIdentity();
    expect(Object.keys(id).sort()).toEqual(["publicKey", "sign"]);
    await id.sign(enc("m"), CTX);
    expect(atFree.length).toBeGreaterThanOrEqual(2); // the generate output + the sign copy
    for (const s of atFree) expect(hex(s)).toBe("00".repeat(MLDSA_SEED_BYTES));
  });

  test("random_get fills from `random` in ≤ 65536-byte chunks, never anything else", () => {
    const memory = new WebAssembly.Memory({ initial: 4 });
    const calls: number[] = [];
    const imports = wasiImports(
      () => memory,
      (out) => {
        calls.push(out.length);
        out.fill(7);
      },
    );
    expect(imports.wasi_snapshot_preview1.random_get(16, 200_000)).toBe(0);
    expect(calls).toEqual([65536, 65536, 65536, 3392]);
    const mem = new Uint8Array(memory.buffer);
    expect([mem[15], mem[16], mem[16 + 199_999], mem[16 + 200_000]]).toEqual([0, 7, 7, 0]);
  });
});

/** A WebAssembly namespace with ONE member replaced. */
function wasmWith(over: Record<string, unknown>): typeof WebAssembly {
  return Object.assign(Object.create(WebAssembly), over) as typeof WebAssembly;
}

/** A tiny valid module that imports `env.evil` (not on the allowlist). */
const EVIL = Uint8Array.from([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x04, 0x01, 0x60, 0x00, 0x00, 0x02, 0x0c,
  0x01, 0x03, 0x65, 0x6e, 0x76, 0x04, 0x65, 0x76, 0x69, 0x6c, 0x00, 0x00,
]);

/** Instantiates for real, then patches `tpq_mldsa65_verify`. */
const patchVerify = (
  fake: (real: (...a: number[]) => number, mem: WebAssembly.Memory) => (...a: number[]) => number,
) =>
  wasmWith({
    instantiate: async (
      m: WebAssembly.Module,
      imp: Parameters<typeof WebAssembly.instantiate>[1],
    ) => {
      const inst = await WebAssembly.instantiate(m, imp);
      const x = inst.exports as Record<string, unknown>;
      const real = x.tpq_mldsa65_verify as (...a: number[]) => number;
      return { exports: { ...x, tpq_mldsa65_verify: fake(real, x.memory as WebAssembly.Memory) } };
    },
  });

describe("detectWasmPq: a trial run plus a known answer, never a name check", () => {
  test("Bun's WebAssembly passes and hands out the aws-lc-wasm backend", () => {
    expect(detected.ok).toBe(true);
    expect(detected.ok && detected.pq.backend).toBe("aws-lc-wasm");
  });

  /** True when the verify call's pk (its first argument) is the KAT's. */
  const katHead = hex(Uint8Array.from(Buffer.from(PQ_WASM_KAT.pk, "base64")).subarray(0, 16));
  const isKat = (mem: WebAssembly.Memory, a: number[]) =>
    hex(new Uint8Array(mem.buffer, a[0] ?? 0, 16)) === katHead;
  const cases: Array<[string, Partial<WasmPqDeps>, string]> = [
    ["no WebAssembly (lockdown mode)", { WebAssembly: undefined }, "no-wasm"],
    [
      "compile refused (CSP without 'wasm-unsafe-eval')",
      {
        WebAssembly: wasmWith({
          compile: () => Promise.reject(new WebAssembly.CompileError("refused by CSP")),
        }),
      },
      "wasm-blocked",
    ],
    ["a module importing something else", { bytes: () => EVIL }, "wasm-imports"],
    [
      "bytes() throws",
      {
        bytes: () => {
          throw new Error("gone");
        },
      },
      "wasm-failed",
    ],
    [
      "randomness stuck at a constant",
      {
        random: (o) => {
          o.fill(1);
        },
      },
      "wasm-failed",
    ],
    [
      "verify always says yes (context ignored)",
      { WebAssembly: patchVerify(() => () => 1) },
      "wasm-failed",
    ],
    [
      "self-consistent but disagrees with Bun (the KAT pk refused)",
      {
        WebAssembly: patchVerify(
          (real, mem) =>
            (...a) =>
              isKat(mem, a) ? 0 : real(...a),
        ),
      },
      "wasm-kat",
    ],
    [
      "self-consistent but accepts a flipped KAT signature",
      {
        WebAssembly: patchVerify(
          (real, mem) =>
            (...a) =>
              isKat(mem, a) ? 1 : real(...a),
        ),
      },
      "wasm-kat",
    ],
  ];
  test.each(cases)("%s → refused", async (_name, over, reason) => {
    expect(await detectWasmPq(deps(over))).toEqual({ ok: false, reason } as never);
  });

  test("never throws, even when WebAssembly's members throw synchronously", async () => {
    const boom = () => {
      throw new Error("sync");
    };
    for (const W of [
      wasmWith({ compile: boom }),
      wasmWith({ instantiate: boom }),
      {} as typeof WebAssembly,
    ]) {
      const r = await detectWasmPq(deps({ WebAssembly: W }));
      expect(r.ok).toBe(false);
    }
  });
});

describe("the browser bundle stays free of Node and Bun", () => {
  test("Bun.build target=browser over pq-wasm.ts + pq-web-select.ts: no Node builtin, no Bun.", async () => {
    const dir = `${import.meta.dir}/../src`;
    const r = (await Bun.build({
      entrypoints: [`${dir}/pq-wasm.ts`, `${dir}/pq-web-select.ts`],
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
    expect(inputs.some(([file]) => file.endsWith("pq-wasm.ts"))).toBe(true);
    const builtins = new Set(builtinModules);
    const nodeImports = inputs.flatMap(([file, info]) =>
      info.imports
        .filter((i) => i.path.startsWith("node:") || builtins.has(i.path.split("/")[0] ?? ""))
        .map((i) => `${file} -> ${i.path}`),
    );
    expect(nodeImports).toEqual([]);
    for (const out of r.outputs) {
      expect((await out.text()).match(/\bBun\.[a-zA-Z]+/g) ?? []).toEqual([]);
    }
  });
});
