/**
 * `selectPhoneKem` (docs/feat/pq-ios-cryptokit.md O1, docs/feat/pq-ios-awslc.md
 * Tests 3): CryptoKit when the OS says iOS ≥ 26 AND the module says
 * `cryptoKit === true`; aws-lc (compiled into the app) otherwise on iOS; the
 * Debug-only `backendOverride` forces aws-lc; noble only off iOS, on a bad
 * version, or when the module is missing/unusable — with the reason the startup
 * log line carries. The asserted `kem.backend` is the object the channel is
 * given, not only a label.
 */
import { describe, expect, test } from "bun:test";
import { systemRandom } from "@tentacle/transport/noise";
import { selectPhoneKem } from "../src/pq-select.ts";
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
    ["ios", "18.3.1", cryptoKitOnly, "cryptokit-only", "noble", "module-unavailable"],
    ["ios", "26.0", neither, "neither", "noble", "module-unavailable"],
    ["android", "36", both, "both", "noble", "not-ios"],
    ["android", "26", null, "absent", "noble", "not-ios"],
    ["ios", "26.0", null, "absent", "noble", "module-absent"],
    ["ios", "18.3.1", null, "absent", "noble", "module-absent"],
    ["ios", "abc", both, "both", "noble", "bad-version"],
    ["ios", "", both, "both", "noble", "bad-version"],
    ["ios", "26.0beta", both, "both", "noble", "bad-version"],
  ] as const;

  for (const [os, osVersion, native, label, backend, reason] of rows) {
    test(`${os} "${osVersion}" + module ${label} → ${backend} (${reason})`, () => {
      const selected = selectPhoneKem({ os, osVersion, native, random: systemRandom });
      expect(selected.kem.backend).toBe(backend);
      expect(selected.backend).toBe(backend);
      expect(selected.reason).toBe(reason);
    });
  }

  for (const [osVersion, backend] of [
    ["26.0", "cryptokit"],
    ["18.3.1", "aws-lc"],
  ] as const) {
    test(`the selected ${backend} backend really is the native module's, asked by name`, async () => {
      const native = fakeNativePq(systemRandom);
      const selected = selectPhoneKem({ os: "ios", osVersion, native, random: systemRandom });
      await selected.kem.kemKeygen();
      expect(native.calls).toEqual(["kemKeygen"]);
      expect(native.backends).toEqual([backend]);
    });
  }

  test("noble never touches the native module, even when it is present", async () => {
    const native = fakeNativePq(systemRandom, { cryptoKit: false, awsLc: false });
    const selected = selectPhoneKem({ os: "ios", osVersion: "18.0", native, random: systemRandom });
    await selected.kem.kemKeygen();
    expect(selected.backend).toBe("noble");
    expect(native.calls).toEqual([]);
  });
});
