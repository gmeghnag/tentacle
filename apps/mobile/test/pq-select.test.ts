/**
 * `selectPhoneKem` (docs/feat/pq-ios-cryptokit.md O1, Tests 1): CryptoKit only
 * when the OS says iOS ≥ 26 AND the native module says `cryptoKit === true`;
 * noble in every other case, with the reason the startup log line carries. The
 * asserted `kem.backend` is the object the channel is given, not only a label.
 */
import { describe, expect, test } from "bun:test";
import { systemRandom } from "@tentacle/transport/noise";
import { selectPhoneKem } from "../src/pq-select.ts";
import { fakeNativePq } from "./fake-native-pq.ts";

const withModule = fakeNativePq(systemRandom);
const moduleUnavailable = fakeNativePq(systemRandom, { cryptoKit: false });

describe("selectPhoneKem", () => {
  const rows = [
    ["ios", "26.0", withModule, "cryptokit", "ios26"],
    ["ios", "26.1", withModule, "cryptokit", "ios26"],
    ["ios", "27.0", withModule, "cryptokit", "ios26"],
    ["ios", "26", withModule, "cryptokit", "ios26"],
    ["ios", "25.9", withModule, "noble", "ios<26"],
    ["ios", "18.0", withModule, "noble", "ios<26"],
    ["ios", "18.3.1", withModule, "noble", "ios<26"],
    ["android", "36", withModule, "noble", "not-ios"],
    ["android", "26", null, "noble", "not-ios"],
    ["ios", "26.0", null, "noble", "module-absent"],
    ["ios", "26.0", moduleUnavailable, "noble", "module-unavailable"],
    ["ios", "abc", withModule, "noble", "bad-version"],
    ["ios", "", withModule, "noble", "bad-version"],
    ["ios", "26.0beta", withModule, "noble", "bad-version"],
  ] as const;

  for (const [os, osVersion, native, backend, reason] of rows) {
    const label = native === null ? "absent" : native.cryptoKit ? "cryptoKit" : "unavailable";
    test(`${os} "${osVersion}" + module ${label} → ${backend} (${reason})`, () => {
      const selected = selectPhoneKem({ os, osVersion, native, random: systemRandom });
      expect(selected.kem.backend).toBe(backend);
      expect(selected.backend).toBe(backend);
      expect(selected.reason).toBe(reason);
    });
  }

  test("the selected CryptoKit backend really is the native module's", async () => {
    const native = fakeNativePq(systemRandom);
    const selected = selectPhoneKem({
      os: "ios",
      osVersion: "26.0",
      native,
      random: systemRandom,
    });
    await selected.kem.kemKeygen();
    expect(native.calls).toEqual(["kemKeygen"]);
  });

  test("noble never touches the native module, even when it is present", async () => {
    const native = fakeNativePq(systemRandom);
    const selected = selectPhoneKem({
      os: "ios",
      osVersion: "18.0",
      native,
      random: systemRandom,
    });
    await selected.kem.kemKeygen();
    expect(native.calls).toEqual([]);
  });
});
