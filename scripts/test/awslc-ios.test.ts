/**
 * The pure half of the aws-lc build (`scripts/awslc-ios-core.ts`,
 * docs/feat/pq-ios-awslc.md Tests 5): the pin refusal, the stamp decision, the
 * `nm` checks and the notices rule. The driver (`awslc-ios.ts`) is I/O only.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ASM_SYMBOLS,
  AWSLC_PIN,
  BUILD_SCRIPTS,
  SLICES,
  archiveRefusal,
  needsRebuild,
  noticesHeader,
  noticesRefusal,
  prefixSymbolList,
  stampFor,
  symbolProblems,
} from "../awslc-ios-core.ts";

const ROOT = join(import.meta.dir, "..", "..");

describe("the archive pin (O3)", () => {
  test("the pinned hash is accepted, case-insensitively", () => {
    expect(archiveRefusal(AWSLC_PIN.sha256)).toBeNull();
    expect(archiveRefusal(AWSLC_PIN.sha256.toUpperCase())).toBeNull();
  });

  test("a mismatch refuses with both hashes and the commit to check by hand", () => {
    const actual = "0".repeat(64);
    const refusal = archiveRefusal(actual);
    expect(refusal).not.toBeNull();
    expect(refusal).toContain(AWSLC_PIN.sha256);
    expect(refusal).toContain(actual);
    expect(refusal).toContain(AWSLC_PIN.commit);
    expect(refusal).toContain("refusing to build");
  });

  test("the pin is v5.15.0 at its tag commit", () => {
    expect(AWSLC_PIN.tag).toBe("v5.15.0");
    expect(AWSLC_PIN.commit).toBe("4378134b6206a0a0fa62f31367d0729ca0780e4c");
    expect(AWSLC_PIN.url).toBe("https://github.com/aws/aws-lc/archive/refs/tags/v5.15.0.tar.gz");
  });
});

describe("the stamp (idempotent build)", () => {
  const wanted = stampFor("shimhash", "buildhash");

  test("a matching stamp skips the build", () => {
    expect(needsRebuild(JSON.stringify(wanted), wanted)).toBe(false);
  });

  test("a changed build script, or a stamp from before `build` existed, rebuilds", () => {
    expect(needsRebuild(JSON.stringify({ ...wanted, build: "other" }), wanted)).toBe(true);
    expect(needsRebuild(JSON.stringify({ pin: wanted.pin, shim: wanted.shim }), wanted)).toBe(true);
  });

  test("`build` hashes the files that hold SLICES/CMAKE_COMMON and the driver", () => {
    const root = join(import.meta.dir, "..", "..");
    expect([...BUILD_SCRIPTS].sort()).toEqual([
      "scripts/awslc-ios-core.ts",
      "scripts/awslc-ios.ts",
    ]);
    const core = readFileSync(join(root, "scripts/awslc-ios-core.ts"), "utf8");
    expect(core).toContain("export const SLICES");
    expect(core).toContain("export const CMAKE_COMMON");
    const driver = readFileSync(join(root, "scripts/awslc-ios.ts"), "utf8");
    expect(driver).toContain("stampFor(shimHash(), buildHash())");
    expect(driver).toMatch(/BUILD_SCRIPTS\.map\(\(path\) => readFileSync\(join\(ROOT, path\)/);
  });

  test("no stamp, a garbled one, a changed pin or a changed shim rebuilds", () => {
    expect(needsRebuild(null, wanted)).toBe(true);
    expect(needsRebuild("{not json", wanted)).toBe(true);
    expect(needsRebuild(JSON.stringify({ ...wanted, pin: "x" }), wanted)).toBe(true);
    expect(needsRebuild(JSON.stringify({ ...wanted, shim: "other" }), wanted)).toBe(true);
    expect(needsRebuild(JSON.stringify({}), wanted)).toBe(true);
  });

  test("the stamp records the pinned archive hash", () => {
    expect(wanted.pin).toBe(AWSLC_PIN.sha256);
  });
});

describe("the nm checks", () => {
  const good = [
    "_TENTACLE_AWSLC_EVP_PKEY_new",
    ...ASM_SYMBOLS,
    "_tpq_mlkem768_keygen",
    "libtpqawslc.a(bcm.o):",
    "",
  ].join("\n");

  test("a fully prefixed slice with the assembly passes", () => {
    expect(symbolProblems("ios", good)).toEqual([]);
  });

  test("an unprefixed global symbol is flagged", () => {
    const problems = symbolProblems("ios", `${good}\n_EVP_PKEY_new\n`);
    expect(problems.length).toBe(1);
    expect(problems[0]).toContain("1 unprefixed");
    expect(problems[0]).toContain("_EVP_PKEY_new");
  });

  test("a missing assembly entry point is flagged (assembly off)", () => {
    const withoutMlkemAsm = good.replace(`${ASM_SYMBOLS[0]}\n`, "");
    const problems = symbolProblems("sim", withoutMlkemAsm);
    expect(problems).toEqual([`sim: ${ASM_SYMBOLS[0]} is not defined (assembly off?)`]);
  });

  test("both ML-KEM and ML-DSA assembly are required", () => {
    expect(ASM_SYMBOLS).toEqual([
      "_TENTACLE_AWSLC_mlkem_ntt_aarch64_asm",
      "_TENTACLE_AWSLC_mldsa_ntt_aarch64_asm",
    ]);
  });

  test("the prefix list drops the leading underscore, archive headers and duplicates", () => {
    expect(prefixSymbolList("libcrypto.a(a.o):\n_b\n_a\n_b\n\n")).toEqual(["a", "b"]);
  });
});

describe("the slices", () => {
  test("iOS device + simulator at the app's 18.0 floor, macOS for swift test only", () => {
    expect(SLICES.map((s) => [s.name, s.target])).toEqual([
      ["ios", "arm64-apple-ios18.0"],
      ["sim", "arm64-apple-ios18.0-simulator"],
      ["mac", "arm64-apple-macos14.0"],
    ]);
  });
});

describe("the licence notice (O7)", () => {
  const license = "Apache License\nVersion 2.0\n";

  test("header + the archive's LICENSE verbatim passes; any drift refuses", () => {
    expect(noticesRefusal(noticesHeader() + license, license)).toBeNull();
    expect(noticesRefusal(`${noticesHeader()}${license} `, license)).not.toBeNull();
    expect(noticesRefusal(license, license)).not.toBeNull();
    expect(noticesRefusal("", license)).not.toBeNull();
  });

  test("the tracked notices file carries the pin's header and aws-lc's licence", () => {
    const tracked = readFileSync(
      join(ROOT, "apps/mobile/modules/tentacle-pq/ios/THIRD-PARTY-NOTICES.txt"),
      "utf8",
    );
    expect(tracked.startsWith(noticesHeader())).toBe(true);
    expect(tracked).toContain(AWSLC_PIN.commit);
    // aws-lc's LICENSE already carries the mlkem-native / mldsa-native notices.
    expect(tracked).toContain("mlkem-native");
    expect(tracked).toContain("mldsa-native");
    expect(tracked.length - noticesHeader().length).toBe(20338);
  });
});
