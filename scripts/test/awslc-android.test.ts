/**
 * The pure half of the Android aws-lc build and of the release-APK checks
 * (`scripts/awslc-android-core.ts`, docs/feat/pq-native-android.md Tests 5):
 * the NDK / minSdk decision, the ELF `nm` checks, the 16 KB LOAD-align parse,
 * the JNI-only export filter, the from_seed detector and the prerequisites.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ANDROID_ABIS,
  ANDROID_BUILD_SCRIPTS,
  androidCmakeArgs,
  appToolchain,
  elfSymbolList,
  elfSymbolProblems,
  exportProblems,
  fromSeedProblems,
  loadAlignProblems,
  missingPrerequisites,
  ndkRefusal,
  ndkRevision,
} from "../awslc-android-core.ts";

const ROOT = join(import.meta.dir, "..", "..");
const TOML = `[versions]\nminSdk = "24"\ntargetSdk = "36"\nndkVersion = "27.1.12297006"\n`;

describe("the app's toolchain (A4)", () => {
  test("NDK and minSdk come from react-native's version catalog", () => {
    expect(appToolchain(TOML, "")).toEqual({ ndkVersion: "27.1.12297006", minSdk: 24 });
  });

  test("android.minSdkVersion in gradle.properties overrides the catalog", () => {
    expect(appToolchain(TOML, "android.minSdkVersion=26\n")).toEqual({
      ndkVersion: "27.1.12297006",
      minSdk: 26,
    });
  });

  test("a catalog without ndkVersion is refused, never guessed", () => {
    expect(typeof appToolchain(`[versions]\nminSdk = "24"\n`, "")).toBe("string");
  });

  test("a minSdk below aws-lc's floor (21) is refused", () => {
    expect(appToolchain(TOML, "android.minSdkVersion=19\n")).toContain("below 21");
  });

  test("the repo's react-native catalog resolves (the source the driver reads)", () => {
    const rn = join(
      Bun.resolveSync("react-native/package.json", join(ROOT, "apps/mobile")),
      "..",
      "gradle/libs.versions.toml",
    );
    const tc = appToolchain(readFileSync(rn, "utf8"), "");
    expect(typeof tc).toBe("object");
  });
});

describe("the NDK refusal (one NDK for app and aws-lc)", () => {
  const props = (rev: string) => `Pkg.Desc = Android NDK\nPkg.Revision = ${rev}\n`;

  test("the same revision passes", () => {
    expect(ndkRevision(props("27.1.12297006"))).toBe("27.1.12297006");
    expect(ndkRefusal("27.1.12297006", props("27.1.12297006"), "x")).toBeNull();
  });

  test("a different revision is refused with both versions", () => {
    const refusal = ndkRefusal("27.1.12297006", props("28.0.13004108"), "$ANDROID_NDK_HOME");
    expect(refusal).toContain("27.1.12297006");
    expect(refusal).toContain("28.0.13004108");
    expect(refusal).toContain("$ANDROID_NDK_HOME");
  });

  test("an absent NDK is refused with the install command", () => {
    expect(ndkRefusal("27.1.12297006", null, "<sdk>/ndk")).toContain(
      'sdkmanager "ndk;27.1.12297006"',
    );
  });
});

describe("the cmake flags", () => {
  test("toolchain file, ABI and platform per ABI; libcrypto only", () => {
    const args = androidCmakeArgs("x86_64", "/ndk", 24);
    expect(args).toContain("-DCMAKE_TOOLCHAIN_FILE=/ndk/build/cmake/android.toolchain.cmake");
    expect(args).toContain("-DANDROID_ABI=x86_64");
    expect(args).toContain("-DANDROID_PLATFORM=android-24");
    expect(args).toContain("-DBUILD_LIBSSL=OFF");
    expect(ANDROID_ABIS).toEqual(["arm64-v8a", "x86_64"]);
  });

  test("the stamp's build hash covers the shared iOS core and both Android scripts", () => {
    expect([...ANDROID_BUILD_SCRIPTS]).toEqual([
      "scripts/awslc-ios-core.ts",
      "scripts/awslc-android-core.ts",
      "scripts/awslc-android.ts",
    ]);
  });
});

describe("ELF symbol checks", () => {
  const nm = [
    "",
    "mlkem.o:",
    "TENTACLE_AWSLC_mlkem_ntt_aarch64_asm",
    "TENTACLE_AWSLC_mldsa_ntt_aarch64_asm",
    "TENTACLE_AWSLC_EVP_PKEY_new",
    "",
  ].join("\n");

  test("names without a leading underscore are kept; member headers dropped", () => {
    expect(elfSymbolList("a.o:\nfoo\nbar\n\nfoo\n")).toEqual(["bar", "foo"]);
  });

  test("a fully prefixed arm64 archive with the assembly passes", () => {
    expect(elfSymbolProblems("arm64-v8a", nm)).toEqual([]);
  });

  test("an unprefixed global fails", () => {
    expect(elfSymbolProblems("arm64-v8a", `${nm}\nEVP_PKEY_new\n`)[0]).toContain("unprefixed");
  });

  test("missing aarch64 assembly fails on arm64, not on x86_64", () => {
    const noAsm = "TENTACLE_AWSLC_EVP_PKEY_new\n";
    expect(elfSymbolProblems("arm64-v8a", noAsm).join("\n")).toContain("assembly off");
    expect(elfSymbolProblems("x86_64", noAsm)).toEqual([]);
  });
});

describe("release APK checks", () => {
  const readelf = (align: string) =>
    [
      "Program Headers:",
      "  Type           Offset   VirtAddr           PhysAddr           FileSiz  MemSiz   Flg Align",
      "  PHDR           0x000040 0x0000000000000040 0x0000000000000040 0x000230 0x000230 R   0x8",
      `  LOAD           0x000000 0x0000000000000000 0x0000000000000000 0x0a1b2c 0x0a1b2c R E ${align}`,
      `  LOAD           0x0a4000 0x00000000000a4000 0x00000000000a4000 0x001000 0x002000 RW  ${align}`,
      "  DYNAMIC        0x0a4100 0x00000000000a4100 0x00000000000a4100 0x0001b0 0x0001b0 RW  0x8",
    ].join("\n");

  test("16 KB-aligned LOAD segments pass", () => {
    expect(loadAlignProblems("lib", readelf("0x4000"))).toEqual([]);
  });

  test("a 4 KB-aligned LOAD segment fails (it segfaults on a 16 KB-page kernel)", () => {
    expect(loadAlignProblems("lib", readelf("0x1000"))).toHaveLength(2);
  });

  test("no LOAD segment at all fails", () => {
    expect(loadAlignProblems("lib", "garbage")[0]).toContain("no LOAD");
  });

  test("exports: JNI_OnLoad and Java_* only", () => {
    expect(
      exportProblems("lib", "JNI_OnLoad\nJava_expo_modules_tentaclepq_AwsLcNative_kemKeygen\n"),
    ).toEqual([]);
    expect(exportProblems("lib", "JNI_OnLoad\nTENTACLE_AWSLC_EVP_PKEY_new\n")[0]).toContain(
      "beyond JNI",
    );
    expect(exportProblems("lib", "JNI_OnLoad\ntpq_mlkem768_keygen\n")[0]).toContain("beyond JNI");
  });

  test("the from_seed detector", () => {
    expect(fromSeedProblems("lib", "Java_x_kemKeygen\nJava_x_sigVerify\n")).toEqual([]);
    expect(fromSeedProblems("lib", "Java_x_kemFromSeed\n")).toHaveLength(1);
    expect(fromSeedProblems("lib", "tpq_mlkem768_from_seed\n")).toHaveLength(1);
  });
});

describe("prerequisites → exit 2 with how to install", () => {
  test("each missing tool is named with its install hint", () => {
    const missing = missingPrerequisites((tool) =>
      tool === "go" || tool === "ninja" ? null : `/bin/${tool}`,
    );
    expect(missing).toEqual([
      "ninja: brew install ninja",
      "go: brew install go (aws-lc's symbol prefixing runs a Go tool)",
    ]);
  });

  test("all present → nothing missing", () => {
    expect(missingPrerequisites((tool) => `/bin/${tool}`)).toEqual([]);
  });
});
