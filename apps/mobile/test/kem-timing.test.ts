/**
 * The Hermes ML-KEM timing harness (docs/feat/pq-kem-primitive.md, Tests 4):
 * the pure measurement with a fake clock and a fake kem, and the dev-only wiring.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { KemKeyHandle, PqKem } from "@tentacle/transport/pq-native";
import {
  type KemTimingDeps,
  formatKemTiming,
  kemTimingFields,
  measureKem,
  measurePq,
  percentile,
  pqTimingFields,
} from "../src/kem-timing.ts";
import type { PhoneSigner } from "../src/pq-cryptokit.ts";

/** A fake kem on a fake clock: iteration `i` costs `keygen(i)` + `decaps(i)` ms. */
function fake(
  runs: number,
  warmup: number,
  cost: { keygen: (i: number) => number; decaps: (i: number) => number },
) {
  let clock = 1000;
  let iteration = -1;
  const seen: string[] = [];
  const deps: KemTimingDeps = {
    runs,
    warmup,
    now: () => clock,
    seed: (length) => new Uint8Array(length).fill(iteration + 2),
    keygen: (seed) => {
      iteration++;
      seen.push(`keygen ${seed.length}`);
      clock += cost.keygen(iteration);
      return { publicKey: new Uint8Array([iteration]), secretKey: new Uint8Array([iteration, 1]) };
    },
    encapsulate: (publicKey, message) => {
      seen.push(`encaps ${publicKey[0]} ${message.length}`);
      clock += 5000;
      return { cipherText: new Uint8Array([publicKey[0] ?? 0, 2]) };
    },
    decapsulate: (cipherText, secretKey) => {
      seen.push(`decaps ${cipherText[0]} ${secretKey[0]}`);
      clock += cost.decaps(iteration);
    },
  };
  return { deps, seen };
}

describe("percentile (nearest rank)", () => {
  const upTo = (n: number): number[] => Array.from({ length: n }, (_, i) => n - i);

  test("p95 of 1, 2, 20 and 100 samples, given unsorted", () => {
    expect(percentile(upTo(1), 95)).toBe(1);
    expect(percentile(upTo(2), 95)).toBe(2);
    expect(percentile(upTo(20), 95)).toBe(19);
    expect(percentile(upTo(100), 95)).toBe(95);
  });

  test("p50 takes a sample, never an average", () => {
    expect(percentile([4, 1], 50)).toBe(1);
    expect(percentile([3, 1, 2], 50)).toBe(2);
  });

  test("no samples is an error, not zero", () => {
    expect(() => percentile([], 95)).toThrow("no samples");
  });
});

describe("measureKem", () => {
  test("warm-up iterations are excluded; each operation is timed on its own", () => {
    const { deps, seen } = fake(4, 2, {
      keygen: (i) => (i < 2 ? 900 : i - 1),
      decaps: (i) => (i < 2 ? 900 : 10 * (i - 1)),
    });
    const result = measureKem(deps);
    expect(result.runs).toBe(4);
    expect(result.keygen).toEqual({ p50: 2, p95: 4, max: 4 });
    expect(result.decaps).toEqual({ p50: 20, p95: 40, max: 40 });
    // Encapsulation (5000 ms here) is the daemon's cost: in neither figure.
    expect(result.total).toEqual({ p50: 22, p95: 44, max: 44 });
    expect(seen.slice(0, 3)).toEqual(["keygen 64", "encaps 0 32", "decaps 0 0"]);
    expect(seen.length).toBe(18);
  });

  test("total is keygen + decaps of the SAME iteration, not the sum of percentiles", () => {
    const { deps } = fake(2, 0, {
      keygen: (i) => (i === 0 ? 50 : 1),
      decaps: (i) => (i === 0 ? 1 : 50),
    });
    expect(measureKem(deps).total).toEqual({ p50: 51, p95: 51, max: 51 });
  });

  test("a throwing kem propagates", () => {
    const { deps } = fake(2, 0, { keygen: () => 1, decaps: () => 1 });
    const broken: KemTimingDeps = {
      ...deps,
      decapsulate: () => {
        throw new Error("boom");
      },
    };
    expect(() => measureKem(broken)).toThrow("boom");
  });

  test("zero runs is an error", () => {
    const { deps } = fake(0, 3, { keygen: () => 1, decaps: () => 1 });
    expect(() => measureKem(deps)).toThrow("no samples");
  });
});

describe("the report", () => {
  const at = (total: number) =>
    measureKem(fake(50, 0, { keygen: () => 40, decaps: () => total - 40 }).deps);

  test("the line's shape", () => {
    expect(formatKemTiming(at(90))).toBe(
      "kem-timing runs=50 keygen p50=40.00 p95=40.00 decaps p50=50.00 p95=50.00 total p95=90.00 budget=100 ok",
    );
  });

  test("the budget is inclusive: 100 ms is ok, more is OVER", () => {
    expect(formatKemTiming(at(100)).endsWith(" total p95=100.00 budget=100 ok")).toBe(true);
    expect(formatKemTiming(at(100.5)).endsWith(" total p95=100.50 budget=100 OVER")).toBe(true);
    expect(kemTimingFields(at(100)).verdict).toBe("ok");
    expect(kemTimingFields(at(100.5)).verdict).toBe("OVER");
  });

  test("the app log's fields carry every figure", () => {
    expect(kemTimingFields(at(90))).toEqual({
      probe: "kem-timing",
      runs: 50,
      keygenP50: 40,
      keygenP95: 40,
      decapsP50: 50,
      decapsP95: 50,
      totalP95: 90,
      budget: 100,
      verdict: "ok",
    });
  });
});

describe("wiring (App.tsx cannot be parsed by Bun)", () => {
  const app = readFileSync(join(import.meta.dir, "..", "App.tsx"), "utf8");

  test("the harness is imported statically, so Metro's graph holds ML-KEM", () => {
    expect(app).toMatch(
      /^import \{ runKemTiming, runPqProbe \} from "\.\/src\/kem-timing-expo\.ts";$/m,
    );
  });

  test("its one call site is inside `if (__DEV__)` (mutation: drop the guard → red)", () => {
    expect(app.split("runKemTiming(").length).toBe(2);
    expect(app).toMatch(/if \(__DEV__\) \{\s*runKemTiming\(APP_LOG\);\s*\}/);
  });

  test("the G0-AWS probe runs only under the bundle-time EXPO_PUBLIC_ flag (O8)", () => {
    expect(app.split("runPqProbe(").length).toBe(2);
    expect(app).toMatch(
      /if \(process\.env\.EXPO_PUBLIC_PQ_PROBE === "1"\) \{\s*runPqProbe\(APP_LOG, PHONE_KEM_SELECTION, TENTACLE_PQ\);\s*\}/,
    );
  });
});

/** A fake PqKem + PhoneSigner on a fake clock: each op advances it by `cost[op]`. */
function fakePq(cost: Record<"keygen" | "encaps" | "decaps" | "sign" | "verify", number>) {
  let clock = 0;
  const ops: string[] = [];
  const tick = (op: keyof typeof cost) => {
    ops.push(op);
    clock += cost[op];
  };
  const kem: PqKem = {
    backend: "aws-lc",
    async kemKeygen() {
      tick("keygen");
      return { ek: new Uint8Array(1184), dk: {} as KemKeyHandle };
    },
    async kemEncaps() {
      tick("encaps");
      return { ct: new Uint8Array(1088), ss: new Uint8Array(32) };
    },
    async kemDecaps() {
      tick("decaps");
      return new Uint8Array(32);
    },
  };
  const signer: PhoneSigner = {
    async generate() {
      return { pk: new Uint8Array(1952), keyRef: "AA==", keyStore: "software" };
    },
    async sign() {
      tick("sign");
      return new Uint8Array(3309);
    },
    async verify() {
      tick("verify");
      return true;
    },
  };
  return { kem, signer, ops, now: () => clock };
}

describe("measurePq (G0-AWS: keygen + decaps + sign + verify on the native backend)", () => {
  test("times the phone's four operations, never the peer's encapsulation", async () => {
    const pq = fakePq({ keygen: 10, encaps: 1000, decaps: 20, sign: 30, verify: 5 });
    const result = await measurePq({
      runs: 4,
      warmup: 1,
      now: pq.now,
      kem: pq.kem,
      signer: pq.signer,
    });
    expect(result.runs).toBe(4);
    expect(result.keygen.p95).toBe(10);
    expect(result.decaps.p95).toBe(20);
    expect(result.sign.p95).toBe(30);
    expect(result.verify.p95).toBe(5);
    expect(result.total.p95).toBe(65);
    expect(pq.ops.filter((op) => op === "keygen").length).toBe(5);
  });

  test("a failed verification is an error, never a timing", async () => {
    const pq = fakePq({ keygen: 1, encaps: 1, decaps: 1, sign: 1, verify: 1 });
    const signer: PhoneSigner = { ...pq.signer, verify: async () => false };
    await expect(
      measurePq({ runs: 1, warmup: 0, now: pq.now, kem: pq.kem, signer }),
    ).rejects.toThrow("verify");
  });

  test("the log fields name the backend and the inclusive budget", async () => {
    const at = async (total: number) => {
      const pq = fakePq({ keygen: total - 3, encaps: 0, decaps: 1, sign: 1, verify: 1 });
      return pqTimingFields(
        "aws-lc",
        await measurePq({ runs: 2, warmup: 0, now: pq.now, kem: pq.kem, signer: pq.signer }),
      );
    };
    expect(await at(100)).toEqual({
      probe: "pq-timing",
      backend: "aws-lc",
      runs: 2,
      keygenP95: 97,
      decapsP95: 1,
      signP95: 1,
      verifyP95: 1,
      totalP50: 100,
      totalP95: 100,
      budget: 100,
      verdict: "ok",
    });
    expect((await at(101)).verdict).toBe("OVER");
  });
});
