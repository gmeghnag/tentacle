/**
 * A fake `TentaclePq` native module (docs/feat/pq-ios-cryptokit.md Tests 2,
 * docs/feat/pq-ios-awslc.md Tests 4): the SAME shape the Swift bridge exports —
 * the `cryptoKit` / `awsLc` / `backendOverride` constants, a leading `backend`
 * argument on every function, base64 strings, an opaque handle table per
 * backend, one-shot decapsulation, `tentacle-pq: <reason>` rejections — backed
 * by Bun's WebCrypto (`bunPq`, ML-KEM and ML-DSA), so the adapter and a real
 * handshake can run in Bun. Its base64 is `Buffer`'s, independent of the
 * adapter's own codec. Every call is recorded with its backend, so a test can
 * prove a refusal happened BEFORE the native side was reached, and which
 * backend the adapter asked for.
 */
import type { Random } from "@tentacle/transport/noise";
import { bunPq } from "@tentacle/transport/pq-bun";
import type { KemKeyHandle } from "@tentacle/transport/pq-native";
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
  /** The `backend` argument of every native call, in the same order. */
  readonly backends: unknown[];
  /** Live decapsulation keys in the fake's tables (all backends). */
  liveKeys(): number;
  /** The next call of that name rejects with this error instead. */
  failNext(name: string, error: Error): void;
  /** The next call of that name resolves with this value instead (a malformed answer). */
  answerNext(name: string, value: unknown): void;
}

export interface FakeNativePqOptions {
  cryptoKit?: boolean;
  awsLc?: boolean;
  backendOverride?: string | null;
}

/** `_random` is kept for the callers' shape; Bun's KEM draws its own randomness. */
export function fakeNativePq(_random: Random, options: FakeNativePqOptions = {}): FakeNativePq {
  const calls: string[] = [];
  const backends: unknown[] = [];
  const tables = new Map<unknown, Map<string, KemKeyHandle>>();
  const failures = new Map<string, Error>();
  const answers = new Map<string, unknown>();
  let next = 0;
  const table = (backend: unknown): Map<string, KemKeyHandle> => {
    let found = tables.get(backend);
    if (found === undefined) {
      found = new Map();
      tables.set(backend, found);
    }
    return found;
  };
  const enter = (name: string, backend: unknown): { readonly answer?: unknown } | undefined => {
    calls.push(name);
    backends.push(backend);
    if (backend !== "cryptokit" && backend !== "aws-lc") {
      throw expoRejection(name, "unknown backend");
    }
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
    awsLc: options.awsLc ?? true,
    backendOverride: options.backendOverride ?? null,
    calls,
    backends,
    liveKeys: () => [...tables.values()].reduce((sum, t) => sum + t.size, 0),
    failNext(name, error) {
      failures.set(name, error);
    },
    answerNext(name, value) {
      answers.set(name, value);
    },
    async kemKeygen(backend) {
      const forced = enter("kemKeygen", backend);
      if (forced !== undefined) return forced.answer as { ek: string; handle: string };
      const keys = await bunPq.kemKeygen();
      next += 1;
      const handle = `h${next}`;
      table(backend).set(handle, keys.dk);
      return { ek: b64(keys.ek), handle };
    },
    async kemEncaps(backend, ek) {
      const forced = enter("kemEncaps", backend);
      if (forced !== undefined) return forced.answer as { ct: string; ss: string };
      const sent = await bunPq.kemEncaps(raw(ek));
      return { ct: b64(sent.ct), ss: b64(sent.ss) };
    },
    async kemDecaps(backend, handle, ct) {
      const forced = enter("kemDecaps", backend);
      if (forced !== undefined) return forced.answer as string;
      const secretKey = table(backend).get(handle);
      if (secretKey === undefined) {
        throw expoRejection("kemDecaps", "unknown decapsulation key");
      }
      table(backend).delete(handle);
      return b64(await bunPq.kemDecaps(secretKey, raw(ct)));
    },
    async sigGenerate(backend) {
      const forced = enter("sigGenerate", backend);
      if (forced !== undefined) {
        return forced.answer as { pk: string; keyRef: string; keyStore: string };
      }
      const keys = await bunPq.sigKeygen();
      return { pk: b64(keys.pk), keyRef: b64(keys.seed), keyStore: "software" };
    },
    async sigSign(backend, keyRef, keyStore, message, context) {
      const forced = enter("sigSign", backend);
      if (forced !== undefined) return forced.answer as string;
      if (keyStore !== "software") throw expoRejection("sigSign", "unknown key store");
      return b64(await bunPq.sigSign(raw(keyRef), raw(message), raw(context)));
    },
    async sigVerify(backend, pk, message, signature, context) {
      const forced = enter("sigVerify", backend);
      if (forced !== undefined) return forced.answer as boolean;
      return bunPq.sigVerify(raw(pk), raw(message), raw(signature), raw(context));
    },
  };
}
