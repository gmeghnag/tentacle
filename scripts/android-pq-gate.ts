/**
 * `bun run test:android` — gate G0-AND (docs/feat/pq-native-android.md Design 5,
 * A15): the mandatory local Android gate, run on the Android dev host with an
 * arm64-v8a emulator running. In order: aws-lc for Android, `expo prebuild`, the
 * instrumented vector + cross-check suite, the Release APK and its checks
 * (16 KB LOAD alignment, JNI-only exports, no `from_seed`, the size report),
 * then the e2e v4 pairing + relaunch reconnect (`run.ts --platform android`).
 *
 * A thin driver: every decision is in `android-pq-gate-core.ts`. Exit 2 names a
 * missing prerequisite; any failed step exits non-zero. Never a silent skip.
 */
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { adbDevices, defaultApkPath, pickSerial } from "../apps/mobile/e2e/android-device.ts";
import {
  type GateStep,
  PQ_LIBRARY,
  e2eStep,
  emulatorAbiProblem,
  gateSteps,
  missingLibraryProblems,
  missingTools,
  pqLibrarySizes,
  sizeReport,
} from "./android-pq-gate-core.ts";
import {
  ANDROID_ABIS,
  exportProblems,
  fromSeedProblems,
  loadAlignProblems,
} from "./awslc-android-core.ts";

const ROOT = resolve(import.meta.dir, "..");
const SCRATCH = join(ROOT, ".tentacle", "tmp", "android-pq-gate");

function capture(cmd: readonly string[]): { code: number; out: string } {
  const r = Bun.spawnSync([...cmd], { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode, out: `${r.stdout.toString()}${r.stderr.toString()}` };
}

async function runStep(step: GateStep): Promise<number> {
  console.log(`\n── ${step.name}: ${step.cmd.join(" ")}`);
  const child = Bun.spawn([...step.cmd], {
    cwd: join(ROOT, step.cwd),
    stdout: "inherit",
    stderr: "inherit",
  });
  return child.exited;
}

/** The NDK's LLVM tools (any recent NDK reads ELF the same way). */
function llvmBin(): string {
  const sdk =
    process.env.ANDROID_HOME ??
    process.env.ANDROID_SDK_ROOT ??
    join(homedir(), "Library/Android/sdk");
  const ndk =
    process.env.ANDROID_NDK_HOME ??
    join(sdk, "ndk", readdirSync(join(sdk, "ndk")).sort().pop() ?? "");
  const host = process.platform === "darwin" ? "darwin-x86_64" : "linux-x86_64";
  return join(ndk, "toolchains", "llvm", "prebuilt", host, "bin");
}

/** Design 5 step 5: the Release APK's `.so` per ABI, and the A14 report. */
function apkProblems(apk: string): string[] {
  const listing = capture(["unzip", "-l", apk]);
  if (listing.code !== 0) return [`unzip -l ${apk} failed: ${listing.out.trim()}`];
  const sizes = pqLibrarySizes(listing.out);
  const problems = missingLibraryProblems(sizes);
  const bin = llvmBin();
  mkdirSync(SCRATCH, { recursive: true });
  for (const abi of ANDROID_ABIS) {
    if (sizes[abi] === undefined) continue;
    const so = join(SCRATCH, `${abi}-${PQ_LIBRARY}`);
    const bytes = Bun.spawnSync(["unzip", "-p", apk, `lib/${abi}/${PQ_LIBRARY}`]).stdout;
    writeFileSync(so, new Uint8Array(bytes));
    const label = `${abi}/${PQ_LIBRARY}`;
    problems.push(...loadAlignProblems(label, capture([join(bin, "llvm-readelf"), "-lW", so]).out));
    problems.push(
      ...exportProblems(
        label,
        capture([join(bin, "llvm-nm"), "-D", "--defined-only", "-j", so]).out,
      ),
    );
    const symbols = capture([join(bin, "llvm-nm"), "-a", so]).out;
    problems.push(...fromSeedProblems(label, `${symbols}\n${readFileSync(so).toString("latin1")}`));
  }
  console.log(`size: ${sizeReport(sizes, statSync(apk).size)}`);
  return problems;
}

async function main(): Promise<number> {
  const missing = missingTools((tool) => Bun.which(tool), process.env);
  if (missing.length > 0) {
    console.error(`test:android: missing prerequisites:\n  ${missing.join("\n  ")}`);
    return 2;
  }
  const picked = pickSerial(await adbDevices(), process.env.ANDROID_SERIAL);
  if ("error" in picked) {
    console.error(`test:android: ${picked.error}`);
    return 2;
  }
  const abi = capture(["adb", "-s", picked.serial, "shell", "getprop", "ro.product.cpu.abi"]);
  const abiProblem = emulatorAbiProblem(abi.out);
  if (abiProblem !== null) {
    console.error(`test:android: ${abiProblem}`);
    return 2;
  }
  for (const step of gateSteps()) {
    const code = await runStep(step);
    if (code !== 0) {
      console.error(`\nG0-AND FAIL — ${step.name} (exit ${code})`);
      return code;
    }
  }
  const apk = defaultApkPath(ROOT);
  const problems = apkProblems(apk);
  if (problems.length > 0) {
    console.error(`\nG0-AND FAIL — Release APK checks:\n  ${problems.join("\n  ")}`);
    return 1;
  }
  console.log("Release APK checks: 16 KB LOAD align, JNI-only exports, no from_seed — OK");
  const e2e = e2eStep(apk);
  const code = await runStep(e2e);
  if (code !== 0) {
    console.error(`\nG0-AND FAIL — ${e2e.name} (exit ${code})`);
    return code;
  }
  console.log("\nG0-AND PASS");
  return 0;
}

if (import.meta.main) {
  process.exit(await main());
}
