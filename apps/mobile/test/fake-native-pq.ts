/**
 * A fake `TentaclePq` native module (docs/feat/pq-ios-cryptokit.md Tests 2): the
 * SAME shape the Swift bridge exports — base64 strings, an opaque handle table,
 * one-shot decapsulation, `tentacle-pq: <reason>` rejections — backed by noble
 * (ML-KEM) and Bun's WebCrypto (ML-DSA), so the adapter and a real handshake can
 * run in Bun. Its base64 is `Buffer`'s, independent of the adapter's own codec.
 * Every call is recorded, so a test can prove a refusal happened BEFORE the
 * native side was reached.
 */
import { kemDecapsulate, kemEncapsulate, kemKeygen } from "@tentacle/transport/kem";
import type { Random } from "@tentacle/transport/noise";
import { bunPq } from "@tentacle/transport/pq-bun";
import type { NativePq } from "../src/pq-cryptokit.ts";

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");
const raw = (text: string): Uint8Array => Uint8Array.from(Buffer.from(text, "base64"));

/** What an Expo `AsyncFunction` rejection looks like on the JS side. */
export function expoRejection(name: string, reason: string): Error {
  return new Error(
    `Calling the '${name}' function has failed\n→ Caused by: tentacle-pq: ${reason}`,
  );
}

export interface FakeNativePq extends NativePq {
  /** Every native call, in order (name only). */
  readonly calls: string[];
  /** Live decapsulation keys in the fake's table. */
  liveKeys(): number;
  /** The next call of that name rejects with this error instead. */
  failNext(name: string, error: Error): void;
  /** The next call of that name resolves with this value instead (a malformed answer). */
  answerNext(name: string, value: unknown): void;
}

export function fakeNativePq(random: Random, options: { cryptoKit?: boolean } = {}): FakeNativePq {
  const calls: string[] = [];
  const table = new Map<string, Uint8Array>();
  const failures = new Map<string, Error>();
  const answers = new Map<string, unknown>();
  let next = 0;
  const enter = (name: string): { readonly answer?: unknown } | undefined => {
    calls.push(name);
    const failure = failures.get(name);
    if (failure !== undefined) {
      failures.delete(name);
      throw failure;
    }
    if (answers.has(name)) {
      const answer = answers.get(name);
      answers.delete(name);
      return { answer };
    }
    return undefined;
  };
  return {
    cryptoKit: options.cryptoKit ?? true,
    calls,
    liveKeys: () => table.size,
    failNext(name, error) {
      failures.set(name, error);
    },
    answerNext(name, value) {
      answers.set(name, value);
    },
    async kemKeygen() {
      const forced = enter("kemKeygen");
      if (forced !== undefined) return forced.answer as { ek: string; handle: string };
      const keys = kemKeygen(random(64));
      next += 1;
      const handle = `h${next}`;
      table.set(handle, keys.secretKey);
      return { ek: b64(keys.publicKey), handle };
    },
    async kemEncaps(ek) {
      const forced = enter("kemEncaps");
      if (forced !== undefined) return forced.answer as { ct: string; ss: string };
      const sent = kemEncapsulate(raw(ek), random(32));
      return { ct: b64(sent.cipherText), ss: b64(sent.sharedSecret) };
    },
    async kemDecaps(handle, ct) {
      const forced = enter("kemDecaps");
      if (forced !== undefined) return forced.answer as string;
      const secretKey = table.get(handle);
      if (secretKey === undefined) {
        throw expoRejection("kemDecaps", "unknown decapsulation key");
      }
      table.delete(handle);
      return b64(kemDecapsulate(raw(ct), secretKey));
    },
    async sigGenerate() {
      const forced = enter("sigGenerate");
      if (forced !== undefined) {
        return forced.answer as { pk: string; keyRef: string; keyStore: string };
      }
      const keys = await bunPq.sigKeygen();
      return { pk: b64(keys.pk), keyRef: b64(keys.seed), keyStore: "software" };
    },
    async sigSign(keyRef, keyStore, message, context) {
      const forced = enter("sigSign");
      if (forced !== undefined) return forced.answer as string;
      if (keyStore !== "software") throw expoRejection("sigSign", "unknown key store");
      return b64(await bunPq.sigSign(raw(keyRef), raw(message), raw(context)));
    },
    async sigVerify(pk, message, signature, context) {
      const forced = enter("sigVerify");
      if (forced !== undefined) return forced.answer as boolean;
      return bunPq.sigVerify(raw(pk), raw(message), raw(signature), raw(context));
    },
  };
}
