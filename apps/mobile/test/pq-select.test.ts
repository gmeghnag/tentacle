/**
 * `selectPhoneKem` (docs/feat/pq-ios-cryptokit.md O1, docs/feat/pq-ios-awslc.md
 * Tests 3, docs/feat/pq-native-android.md Tests 1): CryptoKit when the OS says
 * iOS ≥ 26 AND the module says `cryptoKit === true`; aws-lc (compiled into the
 * app) otherwise on iOS and always on Android; the Debug-only `backendOverride`
 * forces aws-lc on iOS. There is no noble any more: a bad version, a missing or
 * unusable module, or another OS refuses with `update-app` — exactly when the
 * signer refuses. The asserted `kem.backend` is the object the channel is
 * given, not only a label.
 */
import { describe, expect, test } from "bun:test";
import { systemRandom } from "@tentacle/transport/noise";
import {
  nativeBackendOf,
  phoneSignerLookup,
  selectPhoneKem,
  selectPhoneSigner,
  sigBackendOf,
} from "../src/pq-select.ts";
import { fakeNativePq } from "./fake-native-pq.ts";

const both = fakeNativePq(systemRandom);
const awsOnly = fakeNativePq(systemRandom, { cryptoKit: false });
const cryptoKitOnly = fakeNativePq(systemRandom, { awsLc: false });
const neither = fakeNativePq(systemRandom, { cryptoKit: false, awsLc: false });
const override = fakeNativePq(systemRandom, { backendOverride: "aws-lc" });
const overrideNoAwsLc = fakeNativePq(systemRandom, { backendOverride: "aws-lc", awsLc: false });
const badOverride = fakeNativePq(systemRandom, { backendOverride: "cryptokit" });

describe("selectPhoneKem", () => {
  const rows = [
    ["ios", "26.0", both, "both", "cryptokit", "ios26"],
    ["ios", "26.1", both, "both", "cryptokit", "ios26"],
    ["ios", "27.0", both, "both", "cryptokit", "ios26"],
    ["ios", "26", both, "both", "cryptokit", "ios26"],
    ["ios", "25.9", both, "both", "aws-lc", "ios<26"],
    ["ios", "18.0", both, "both", "aws-lc", "ios<26"],
    ["ios", "18.3.1", both, "both", "aws-lc", "ios<26"],
    ["ios", "18.3.1", awsOnly, "aws-only", "aws-lc", "ios<26"],
    ["ios", "26.0", awsOnly, "aws-only", "aws-lc", "cryptokit-unavailable"],
    ["ios", "26.0", override, "override", "aws-lc", "override"],
    ["ios", "18.3.1", override, "override", "aws-lc", "override"],
    ["ios", "26.0", overrideNoAwsLc, "override, awsLc false", "cryptokit", "ios26"],
    ["ios", "26.0", badOverride, "bad override", "cryptokit", "ios26"],
    ["ios", "18.3.1", badOverride, "bad override", "aws-lc", "ios<26"],
    ["android", "36", awsOnly, "android (aws-lc only)", "aws-lc", "android"],
    ["android", "24", awsOnly, "android (aws-lc only)", "aws-lc", "android"],
    ["android", "36", both, "both", "aws-lc", "android"],
    ["android", "36", override, "override", "aws-lc", "android"],
  ] as const;

  for (const [os, osVersion, native, label, backend, reason] of rows) {
    test(`${os} "${osVersion}" + module ${label} → ${backend} (${reason})`, () => {
      const selected = selectPhoneKem({ os, osVersion, native });
      expect(selected.ok).toBe(true);
      if (!selected.ok) return;
      expect(selected.kem.backend).toBe(backend);
      expect(selected.backend).toBe(backend);
      expect(selected.reason).toBe(reason);
    });
  }

  // Every former noble row now refuses (mutation: fall back to a software KEM → red).
  const refused = [
    ["ios", "18.3.1", cryptoKitOnly, "cryptokit-only"],
    ["ios", "26.0", neither, "neither"],
    ["ios", "26.0", null, "absent"],
    ["ios", "18.3.1", null, "absent"],
    ["ios", "abc", both, "both"],
    ["ios", "", both, "both"],
    ["ios", "26.0beta", both, "both"],
    ["android", "36", null, "absent"],
    ["android", "36", cryptoKitOnly, "no aws-lc (an ABI without the .so)"],
    ["web", "1", both, "both"],
  ] as const;
  for (const [os, osVersion, native, label] of refused) {
    test(`${os} "${osVersion}" + module ${label} → refused: update-app`, () => {
      expect(selectPhoneKem({ os, osVersion, native })).toEqual({
        ok: false,
        reason: "update-app",
      });
    });
  }

  test("KEM refused ⇔ signer refused, for every row of both tables", () => {
    const inputs = [
      ...rows.map(([os, osVersion, native]) => ({ os, osVersion, native })),
      ...refused.map(([os, osVersion, native]) => ({ os, osVersion, native })),
    ];
    for (const input of inputs) {
      const kem = selectPhoneKem(input);
      const signer = selectPhoneSigner(input);
      expect([input.os, input.osVersion, kem.ok]).toEqual([input.os, input.osVersion, signer.ok]);
    }
  });

  test("the Android aws-lc KEM really is the native module's, asked by name", async () => {
    const native = fakeNativePq(systemRandom, { cryptoKit: false });
    const selected = selectPhoneKem({ os: "android", osVersion: "36", native });
    if (!selected.ok) throw new Error("refused");
    await selected.kem.kemKeygen();
    expect(native.calls).toEqual(["kemKeygen"]);
    expect(native.backends).toEqual(["aws-lc"]);
  });

  for (const [osVersion, backend] of [
    ["26.0", "cryptokit"],
    ["18.3.1", "aws-lc"],
  ] as const) {
    test(`the selected ${backend} backend really is the native module's, asked by name`, async () => {
      const native = fakeNativePq(systemRandom);
      const selected = selectPhoneKem({ os: "ios", osVersion, native });
      if (!selected.ok) throw new Error("refused");
      await selected.kem.kemKeygen();
      expect(native.calls).toEqual(["kemKeygen"]);
      expect(native.backends).toEqual([backend]);
    });
  }

  test("a refused selection never touches the native module", () => {
    const native = fakeNativePq(systemRandom, { cryptoKit: false, awsLc: false });
    const selected = selectPhoneKem({ os: "ios", osVersion: "18.0", native });
    expect(selected.ok).toBe(false);
    expect(native.calls).toEqual([]);
  });
});

describe("selectPhoneSigner (pq-identity O8): no noble, no classical fallback", () => {
  const rows = [
    ["ios", "26.0", both, "cryptokit", "ios26", true],
    ["ios", "27.1", both, "cryptokit", "ios26", true],
    ["ios", "25.9", both, "aws-lc", "ios<26", false],
    ["ios", "18.3.1", awsOnly, "aws-lc", "ios<26", false],
    ["ios", "26.0", awsOnly, "aws-lc", "cryptokit-unavailable", false],
    ["ios", "26.0", override, "aws-lc", "override", false],
    ["android", "36", awsOnly, "aws-lc", "android", false],
    ["android", "36", both, "aws-lc", "android", false],
  ] as const;
  for (const [os, version, native, backend, reason, se] of rows) {
    test(`${os} ${version} → ${backend} (${reason}), Secure Enclave preferred: ${se}`, async () => {
      const picked = selectPhoneSigner({ os, osVersion: version, native });
      expect(picked.ok).toBe(true);
      if (!picked.ok) return;
      expect([picked.backend, picked.reason, picked.preferSecureEnclave]).toEqual([
        backend,
        reason,
        se,
      ]);
      // The signer really is addressed to that backend (not only a label).
      native.backends.length = 0;
      await picked.signer.generate(picked.preferSecureEnclave);
      expect(native.backends).toEqual([backend]);
    });
  }

  const refusals = [
    ["android", "14", null, "update-app"],
    ["android", "14", cryptoKitOnly, "update-app"],
    ["ios", "26.0", null, "update-app"],
    ["ios", "26.x", both, "update-app"],
    ["web", "1", both, "update-app"],
    ["ios", "18.3.1", cryptoKitOnly, "update-app"],
    ["ios", "26.0", neither, "update-app"],
  ] as const;
  for (const [os, version, native, reason] of refusals) {
    test(`${os} ${version} ${native === null ? "no module" : ""} → refused: ${reason} (mutation: fall back to noble → red)`, () => {
      expect(selectPhoneSigner({ os, osVersion: version, native })).toEqual({ ok: false, reason });
    });
  }

  test("a stored key signs with ITS binding: an aws-lc key on iOS 26 stays on aws-lc (25 → 26)", () => {
    const lookup = phoneSignerLookup({ os: "ios", osVersion: "26.0", native: both });
    const aws = lookup("aws-lc");
    const se = lookup("cryptokit-se");
    expect(aws.ok && se.ok).toBe(true);
    expect(nativeBackendOf("aws-lc")).toBe("aws-lc");
    expect(nativeBackendOf("cryptokit-se")).toBe("cryptokit");
    expect(nativeBackendOf("cryptokit")).toBe("cryptokit");
  });

  test("a binding this phone lacks refuses (never another backend)", () => {
    expect(
      phoneSignerLookup({ os: "ios", osVersion: "26.0", native: awsOnly })("cryptokit-se"),
    ).toEqual({ ok: false, reason: "update-app" });
    expect(
      phoneSignerLookup({ os: "android", osVersion: "36", native: awsOnly })("cryptokit"),
    ).toEqual({ ok: false, reason: "update-app" });
    expect(phoneSignerLookup({ os: "android", osVersion: "36", native: null })("aws-lc")).toEqual({
      ok: false,
      reason: "update-app",
    });
  });

  test("Android: a stored aws-lc key signs on the module's aws-lc", async () => {
    const native = fakeNativePq(systemRandom, { cryptoKit: false });
    const found = phoneSignerLookup({ os: "android", osVersion: "36", native })("aws-lc");
    if (!found.ok) throw new Error(`refused: ${found.reason}`);
    const key = await found.signer.generate(false);
    native.backends.length = 0;
    await found.signer.sign(key, new Uint8Array([1]), new Uint8Array([2]));
    expect(native.backends).toEqual(["aws-lc"]);
  });

  test("sigBackendOf binds a CryptoKit SE key, a software CryptoKit key and an aws-lc key apart", () => {
    expect(sigBackendOf("cryptokit", "secure-enclave")).toBe("cryptokit-se");
    expect(sigBackendOf("cryptokit", "software")).toBe("cryptokit");
    expect(sigBackendOf("aws-lc", "software")).toBe("aws-lc");
  });
});
