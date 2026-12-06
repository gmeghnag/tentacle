/**
 * The e2e harness's ANDROID device layer (docs/feat/pq-native-android.md,
 * Design 5 / A13): `run.ts --platform android` keeps its whole setup (`serve`,
 * the mock model, the relay, the in-process `tentacle pair`, the seed, the
 * hooks) and swaps only this — `adb` instead of `simctl`. Nothing here starts a
 * second harness: it installs the Release APK, points the emulator's loopback
 * at the host's ports (`adb reverse`), and reads the app's own log.
 *
 * The log is read as root (`adb root`): a Release APK is not debuggable, so
 * `run-as` is refused; an emulator `google_apis` image allows root.
 */
import { join } from "node:path";

/** The app's id on Android (`app.json` `android.package` → `applicationId`). */
export const ANDROID_APP_ID = "so.tentacle.app";

/** Where `./gradlew assembleRelease` leaves the APK, under the generated `android/`. */
export function defaultApkPath(repo: string): string {
  return join(
    repo,
    "apps",
    "mobile",
    "android",
    "app",
    "build",
    "outputs",
    "apk",
    "release",
    "app-release.apk",
  );
}

/** The app's data dir; `Paths.document` is `files/` under it (`app-log-fs-expo.ts`). */
export const ANDROID_LOG_FILES = [
  `/data/data/${ANDROID_APP_ID}/files/tentacle-log.1.txt`,
  `/data/data/${ANDROID_APP_ID}/files/tentacle-log.txt`,
] as const;

/** One `adb reverse` per port, so the emulator's `127.0.0.1:<port>` is the host's. */
export function reverseArgs(serial: string, ports: readonly number[]): string[][] {
  return ports.map((port) => ["-s", serial, "reverse", `tcp:${port}`, `tcp:${port}`]);
}

/**
 * The emulator to drive: the given serial, else the only `device` row of
 * `adb devices`. None, or several without a choice, is a prerequisite failure.
 */
export function pickSerial(
  devicesOutput: string,
  given: string | undefined,
): { readonly serial: string } | { readonly error: string } {
  const ready = devicesOutput
    .split("\n")
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter((cols) => cols.length >= 2 && cols[1] === "device")
    .map((cols) => cols[0] ?? "");
  if (given !== undefined) {
    return ready.includes(given)
      ? { serial: given }
      : {
          error: `e2e:mobile: ${given} is not a ready adb device (adb devices: ${ready.join(", ") || "none"})`,
        };
  }
  if (ready.length === 1 && ready[0] !== undefined) {
    return { serial: ready[0] };
  }
  return {
    error:
      ready.length === 0
        ? "e2e:mobile: no Android emulator is running (start one: emulator -avd <name>)"
        : `e2e:mobile: several adb devices (${ready.join(", ")}): pick one with --udid`,
  };
}

async function adb(
  args: readonly string[],
): Promise<{ readonly code: number; readonly out: string }> {
  const child = Bun.spawn(["adb", ...args], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, out: code === 0 ? out : `${out}${err}` };
}

/** `adb devices`, raw (`pickSerial` reads it); "" when adb itself is missing. */
export async function adbDevices(): Promise<string> {
  return (await adb(["devices"]).catch(() => ({ code: 1, out: "" }))).out;
}

/**
 * A CLEAN install of the Release APK, root for the log, and the reverse ports.
 * Any step that fails is returned as its error text (the run stops, exit 2).
 */
export async function prepareAndroid(options: {
  readonly serial: string;
  readonly apk: string;
  readonly ports: readonly number[];
}): Promise<string | undefined> {
  const { serial } = options;
  await adb(["-s", serial, "uninstall", ANDROID_APP_ID]);
  const install = await adb(["-s", serial, "install", options.apk]);
  if (install.code !== 0) {
    return `adb install ${options.apk} failed: ${install.out.trim()}`;
  }
  const root = await adb(["-s", serial, "root"]);
  if (root.code !== 0) {
    return `adb root failed (a google_apis emulator image allows it): ${root.out.trim()}`;
  }
  await adb(["-s", serial, "wait-for-device"]);
  for (const args of reverseArgs(serial, options.ports)) {
    const reversed = await adb(args);
    if (reversed.code !== 0) {
      return `adb ${args.join(" ")} failed: ${reversed.out.trim()}`;
    }
  }
  return undefined;
}

/** Stop the app (no state carried into the next flow; the flow relaunches it). */
export async function forceStop(serial: string): Promise<void> {
  await adb(["-s", serial, "shell", "am", "force-stop", ANDROID_APP_ID]);
}

/** Relaunch the app once (its launcher activity). */
export async function relaunch(serial: string): Promise<void> {
  await forceStop(serial);
  await adb([
    "-s",
    serial,
    "shell",
    "monkey",
    "-p",
    ANDROID_APP_ID,
    "-c",
    "android.intent.category.LAUNCHER",
    "1",
  ]);
}

/** BOTH of the app's log files, oldest first; a missing file is empty. */
export async function androidLogText(serial: string): Promise<string> {
  const parts: string[] = [];
  for (const file of ANDROID_LOG_FILES) {
    const read = await adb(["-s", serial, "exec-out", "cat", file]);
    parts.push(read.code === 0 ? read.out : "");
  }
  return parts.join("\n");
}
