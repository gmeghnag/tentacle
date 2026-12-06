/**
 * A deterministic ML-KEM-768 for byte-exact tests (docs/feat/pq-native-android.md
 * Design 4, A10): every `(seed → ek)`, `(ek, m → ct, ss)` and `(seed, ct → ss)`
 * a test needs is read from `vectors/mlkem768-fixed-v1.json` (provenance in
 * `vectors/README.md`). No production backend takes `m` from the caller, so the
 * pinned transcript needs recorded values.
 *
 * It SELF-VERIFIES at load against Bun's native ML-KEM-768 (BoringSSL): each
 * seed derives its `ek`, and each recorded ciphertext decapsulates to its
 * secret. Any mismatch throws, and an input not in the fixture throws
 * `not in mlkem768-fixed-v1`: a test never silently gets a random KEM.
 *
 * The secret key it hands out is the 64-byte seed `d ‖ z` itself.
 */
import {
  KEM_CIPHERTEXT_BYTES,
  KEM_MESSAGE_BYTES,
  KEM_PUBLIC_KEY_BYTES,
  KEM_SEED_BYTES,
  KemError,
} from "../../src/pq-native.ts";
import fixture from "../vectors/mlkem768-fixed-v1.json";

export {
  KEM_CIPHERTEXT_BYTES,
  KEM_MESSAGE_BYTES,
  KEM_PUBLIC_KEY_BYTES,
  KEM_SEED_BYTES,
  KEM_SHARED_SECRET_BYTES,
  KemError,
} from "../../src/pq-native.ts";

const FIXTURE = "mlkem768-fixed-v1";
const ALGORITHM = { name: "ML-KEM-768" };
// The ML-KEM methods are not in the DOM typings this repo compiles against.
// biome-ignore lint/suspicious/noExplicitAny: untyped WebCrypto extension
const subtle = crypto.subtle as any;
const hex = (b: Uint8Array): string => Buffer.from(b).toString("hex").toUpperCase();
const bytes = (h: string): Uint8Array => Uint8Array.from(Buffer.from(h, "hex"));

interface Fixture {
  readonly keygen: readonly { readonly seed: string; readonly ek: string }[];
  readonly encaps: readonly {
    readonly ek: string;
    readonly m: string;
    readonly ct: string;
    readonly ss: string;
  }[];
  readonly decaps: readonly { readonly seed: string; readonly ct: string; readonly ss: string }[];
}

/** Throws on the first row Bun's native ML-KEM-768 does not reproduce. */
export async function verifyFixture(rows: Fixture): Promise<void> {
  const keys = new Map<string, unknown>();
  for (const row of rows.keygen) {
    const privateKey = await subtle.importKey("raw-seed", bytes(row.seed), ALGORITHM, true, [
      "decapsulateBits",
    ]);
    const publicKey = await subtle.getPublicKey(privateKey, ["encapsulateBits"]);
    const ek = hex(new Uint8Array(await subtle.exportKey("raw-public", publicKey)));
    if (ek !== row.ek) throw new Error(`${FIXTURE}: seed ${row.seed.slice(0, 8)}… ek mismatch`);
    keys.set(row.seed, privateKey);
    keys.set(row.ek, privateKey);
  }
  const decapsulate = async (key: unknown, ct: string): Promise<string> =>
    hex(new Uint8Array(await subtle.decapsulateBits(ALGORITHM, key, bytes(ct))));
  for (const row of rows.encaps) {
    const key = keys.get(row.ek);
    if (key === undefined) throw new Error(`${FIXTURE}: encaps row to an ek with no seed row`);
    if ((await decapsulate(key, row.ct)) !== row.ss) {
      throw new Error(`${FIXTURE}: encaps row ct ${row.ct.slice(0, 8)}… ss mismatch`);
    }
  }
  for (const row of rows.decaps) {
    const key = keys.get(row.seed);
    if (key === undefined) throw new Error(`${FIXTURE}: decaps row with no seed row`);
    if ((await decapsulate(key, row.ct)) !== row.ss) {
      throw new Error(`${FIXTURE}: decaps row ct ${row.ct.slice(0, 8)}… ss mismatch`);
    }
  }
}

await verifyFixture(fixture);

function check(field: string, value: Uint8Array, length: number): void {
  if (!(value instanceof Uint8Array) || value.length !== length) {
    throw new KemError(`${field} must be a Uint8Array of ${length} bytes`);
  }
}

/** FIPS 203 §7.2 modulus check: every 12-bit coefficient of `ek`'s `t̂` is < q. */
function coefficientsReduced(ek: Uint8Array): boolean {
  for (let i = 0; i < 1152; i += 3) {
    const b0 = ek[i] ?? 0;
    const b1 = ek[i + 1] ?? 0;
    const b2 = ek[i + 2] ?? 0;
    if ((b0 | ((b1 & 0x0f) << 8)) >= 3329 || ((b1 >> 4) | (b2 << 4)) >= 3329) return false;
  }
  return true;
}

function missing(what: string): never {
  throw new Error(`${what} not in ${FIXTURE}`);
}

export function kemKeygen(seed: Uint8Array): { publicKey: Uint8Array; secretKey: Uint8Array } {
  check("seed", seed, KEM_SEED_BYTES);
  const row = fixture.keygen.find((r) => r.seed === hex(seed)) ?? missing("seed");
  return { publicKey: bytes(row.ek), secretKey: seed.slice() };
}

export function kemEncapsulate(
  publicKey: Uint8Array,
  message: Uint8Array,
): { cipherText: Uint8Array; sharedSecret: Uint8Array } {
  check("publicKey", publicKey, KEM_PUBLIC_KEY_BYTES);
  check("message", message, KEM_MESSAGE_BYTES);
  if (!coefficientsReduced(publicKey)) {
    throw new KemError("publicKey failed the FIPS 203 encapsulation-key check");
  }
  const [ek, m] = [hex(publicKey), hex(message)];
  const row = fixture.encaps.find((r) => r.ek === ek && r.m === m) ?? missing("(ek, m)");
  return { cipherText: bytes(row.ct), sharedSecret: bytes(row.ss) };
}

export function kemDecapsulate(cipherText: Uint8Array, secretKey: Uint8Array): Uint8Array {
  check("cipherText", cipherText, KEM_CIPHERTEXT_BYTES);
  check("secretKey", secretKey, KEM_SEED_BYTES);
  const [seed, ct] = [hex(secretKey), hex(cipherText)];
  const row = fixture.decaps.find((r) => r.seed === seed && r.ct === ct) ?? missing("(seed, ct)");
  return bytes(row.ss);
}
