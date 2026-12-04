/**
 * `cryptoKitKem` / `cryptoKitSigner` (docs/feat/pq-ios-cryptokit.md Tests 2): the
 * pure adapter between the transport's `PqKem` seam and the `TentaclePq` native
 * module, driven through a fake module with the bridge's exact shape. The
 * handshake proof (pairing + connect through this adapter against a real
 * daemon) is in `pairing-e2e.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { nobleKem } from "@tentacle/transport/kem";
import { systemRandom } from "@tentacle/transport/noise";
import { type KemKeyHandle, PqError } from "@tentacle/transport/pq-native";
import { cryptoKitKem, cryptoKitSigner, fromBase64, toBase64 } from "../src/pq-cryptokit.ts";
import { expoRejection, fakeNativePq } from "./fake-native-pq.ts";

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");

async function refusal(promise: Promise<unknown>): Promise<PqError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof PqError) return error;
    throw new Error(`not a PqError: ${String(error)}`);
  }
  throw new Error("did not reject");
}

describe("the bridge's base64", () => {
  test("round-trips every length class, as Swift's Data(base64Encoded:) reads it", () => {
    for (const length of [0, 1, 2, 3, 4, 5, 32, 1088, 1184]) {
      const bytes = systemRandom(length);
      const text = toBase64(bytes);
      expect(text).toBe(b64(bytes));
      expect(fromBase64(text)).toEqual(bytes);
    }
  });

  test("refuses what is not canonical standard base64", () => {
    expect(fromBase64("@@@@")).toBeUndefined();
    expect(fromBase64("AA-_")).toBeUndefined();
    expect(fromBase64("AAE")).toBeUndefined();
    expect(fromBase64("AB==")).toBeUndefined();
  });
});

describe("cryptoKitKem", () => {
  test("is labelled cryptokit and round-trips through the native table", async () => {
    const native = fakeNativePq(systemRandom);
    const kem = cryptoKitKem(native);
    expect(kem.backend).toBe("cryptokit");
    const { ek, dk } = await kem.kemKeygen();
    expect(ek.length).toBe(1184);
    const sent = await kem.kemEncaps(ek);
    expect(sent.ct.length).toBe(1088);
    expect(await kem.kemDecaps(dk, sent.ct)).toEqual(sent.ss);
    expect(native.liveKeys()).toBe(0);
  });

  test("interoperates with noble in both directions", async () => {
    const kem = cryptoKitKem(fakeNativePq(systemRandom));
    const noble = nobleKem(systemRandom);
    const mine = await kem.kemKeygen();
    const toMine = await noble.kemEncaps(mine.ek);
    expect(await kem.kemDecaps(mine.dk, toMine.ct)).toEqual(toMine.ss);
    const theirs = await noble.kemKeygen();
    const toTheirs = await kem.kemEncaps(theirs.ek);
    expect(await noble.kemDecaps(theirs.dk, toTheirs.ct)).toEqual(toTheirs.ss);
  });

  test("the handle is opaque: an id string, no bytes", async () => {
    const kem = cryptoKitKem(fakeNativePq(systemRandom));
    const { dk } = await kem.kemKeygen();
    const values = Object.values(dk as object);
    expect(values.length).toBe(1);
    expect(values.every((value) => typeof value === "string" && value.length < 64)).toBe(true);
  });

  test("a wrong-length ek or ct is refused BEFORE the native call", async () => {
    const native = fakeNativePq(systemRandom);
    const kem = cryptoKitKem(native);
    const ek = await refusal(kem.kemEncaps(new Uint8Array(1183)));
    expect(ek.message).toContain("ek must be 1184 bytes");
    const { dk } = await kem.kemKeygen();
    const ct = await refusal(kem.kemDecaps(dk, new Uint8Array(1087)));
    expect(ct.message).toContain("ct must be 1088 bytes");
    expect(native.calls).toEqual(["kemKeygen"]);
  });

  test("decapsulation is one-shot: a replay is an unknown key", async () => {
    const kem = cryptoKitKem(fakeNativePq(systemRandom));
    const { ek, dk } = await kem.kemKeygen();
    const sent = await kem.kemEncaps(ek);
    await kem.kemDecaps(dk, sent.ct);
    const replay = await refusal(kem.kemDecaps(dk, sent.ct));
    expect(replay.message).toBe("unknown decapsulation key");
  });

  test("another backend's handle is refused without a native call", async () => {
    const native = fakeNativePq(systemRandom);
    const kem = cryptoKitKem(native);
    const foreign = (await nobleKem(systemRandom).kemKeygen()).dk;
    for (const dk of [foreign, {} as KemKeyHandle, null as unknown as KemKeyHandle]) {
      const error = await refusal(kem.kemDecaps(dk, new Uint8Array(1088)));
      expect(error.message).toBe("unknown decapsulation key");
    }
    expect(native.calls).toEqual([]);
  });

  test("a native refusal becomes a PqError naming only the fixed reason", async () => {
    const native = fakeNativePq(systemRandom);
    const kem = cryptoKitKem(native);
    native.failNext("kemKeygen", expoRejection("kemKeygen", "cryptokit unavailable"));
    expect((await refusal(kem.kemKeygen())).message).toBe("cryptokit unavailable");
    // Text that is not the module's own refusal is never forwarded.
    native.failNext("kemKeygen", new Error("boom 0123456789ABCDEFabcdef0123456789"));
    expect((await refusal(kem.kemKeygen())).message).toBe("cryptokit keygen failed");
    native.failNext("kemEncaps", expoRejection("kemEncaps", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"));
    const encaps = await refusal(kem.kemEncaps(new Uint8Array(1184)));
    expect(encaps.message).toBe("cryptokit encaps failed");
  });

  test("a malformed native answer is refused, never passed on", async () => {
    const native = fakeNativePq(systemRandom);
    const kem = cryptoKitKem(native);
    native.answerNext("kemKeygen", { ek: b64(new Uint8Array(1183)), handle: "h" });
    expect((await refusal(kem.kemKeygen())).message).toContain("ek");
    native.answerNext("kemKeygen", { ek: b64(new Uint8Array(1184)), handle: "" });
    expect((await refusal(kem.kemKeygen())).message).toContain("handle");
    const { dk } = await kem.kemKeygen();
    native.answerNext("kemDecaps", "%%%");
    expect((await refusal(kem.kemDecaps(dk, new Uint8Array(1088)))).message).toContain("ss");
    native.answerNext("kemEncaps", { ct: b64(new Uint8Array(1088)), ss: b64(new Uint8Array(31)) });
    expect((await refusal(kem.kemEncaps(new Uint8Array(1184)))).message).toContain("ss");
  });
});

describe("cryptoKitSigner (no caller on the wire in P2)", () => {
  const context = new TextEncoder().encode("tentacle-e2e/4");
  const message = new TextEncoder().encode("tentacle");

  test("a generated key signs with its context and verifies only with it", async () => {
    const signer = cryptoKitSigner(fakeNativePq(systemRandom));
    const key = await signer.generate(true);
    expect(key.keyStore).toBe("software");
    expect(key.pk.length).toBe(1952);
    const signature = await signer.sign(key, message, context);
    expect(signature.length).toBe(3309);
    expect(await signer.verify(key.pk, message, signature, context)).toBe(true);
    expect(await signer.verify(key.pk, message, signature, new Uint8Array(0))).toBe(false);
  });

  test("a context over 255 bytes is refused before the native call", async () => {
    const native = fakeNativePq(systemRandom);
    const signer = cryptoKitSigner(native);
    const error = await refusal(
      signer.sign({ keyRef: "AAAA", keyStore: "software" }, message, new Uint8Array(256)),
    );
    expect(error.message).toContain("255");
    expect(native.calls).toEqual([]);
  });

  test("an unknown key store from the native side is refused", async () => {
    const native = fakeNativePq(systemRandom);
    native.answerNext("sigGenerate", {
      pk: b64(new Uint8Array(1952)),
      keyRef: "AA==",
      keyStore: "x",
    });
    const error = await refusal(cryptoKitSigner(native).generate(false));
    expect(error.message).toContain("keyStore");
  });
});
