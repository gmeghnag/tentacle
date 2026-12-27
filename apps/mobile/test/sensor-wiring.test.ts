/**
 * The sensor module's native seams, pinned from the SOURCE (docs/feat/mobile-sensors.md,
 * Implementation — S4): Swift cannot run under Bun, so — like `voice-wiring.test.ts` —
 * the load-bearing lines are asserted as text. The behaviour itself is device-only.
 *
 * Mutations, each applied once and seen red (Execution — S4):
 * - pass the restore key unconditionally → "the restore key only under the bluetooth-central check";
 * - delete one `.runOnQueue(.main)` → "every AsyncFunction runs on the main queue".
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, sep } from "node:path";

const APP = join(import.meta.dir, "..");
const MOD = join(APP, "modules", "tentacle-sensors");
const IOS = join(MOD, "ios");
const read = (...p: string[]) => readFileSync(join(...p), "utf8");
const code = (text: string) =>
  text
    .split("\n")
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join("\n");

function files(dir: string, pattern: RegExp): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path, pattern) : pattern.test(name) ? [path] : [];
  });
}
const rel = (p: string) =>
  p
    .slice(APP.length + 1)
    .split(sep)
    .join("/");
const swift = files(IOS, /\.swift$/);
const allSwift = swift.map((p) => code(read(p))).join("\n");
const count = (text: string, needle: string) => text.split(needle).length - 1;

describe("one native seam", () => {
  test("only `sensor-native-expo.ts` names the native module", () => {
    const hits = files(join(APP, "src"), /\.(ts|tsx)$/).filter((p) =>
      code(read(p)).includes('"TentacleSensors"'),
    );
    expect(hits.map(rel)).toEqual(["src/sensor-native-expo.ts"]);
  });

  test("the Swift module, the subscriber, their config and the JS name agree", () => {
    const config = JSON.parse(read(MOD, "expo-module.config.json")) as {
      apple?: { modules?: string[]; appDelegateSubscribers?: string[] };
    };
    expect(config.apple?.modules).toEqual(["TentacleSensorsModule"]);
    expect(config.apple?.appDelegateSubscribers).toEqual(["TentacleSensorsAppDelegate"]);
    const glue = read(IOS, "TentacleSensorsModule.swift");
    expect(glue).toContain("public class TentacleSensorsModule: Module");
    expect(glue).toContain('Name("TentacleSensors")');
    expect(read(IOS, "TentacleSensorsAppDelegate.swift")).toContain(
      "public class TentacleSensorsAppDelegate: ExpoAppDelegateSubscriber",
    );
  });

  test("the podspec links CoreBluetooth", () => {
    expect(read(IOS, "TentacleSensors.podspec")).toMatch(/s\.frameworks\s*=\s*'CoreBluetooth'/);
  });
});

describe("one central, restorable only when the bundle declares bluetooth-central (F-S4-11, F-S4-17)", () => {
  const hub = code(read(IOS, "SensorHub.swift"));

  test("exactly one CBCentralManager( in the module, on the main queue", () => {
    expect(count(allSwift, "CBCentralManager(")).toBe(1);
    expect(hub).toContain("CBCentralManager(delegate: self, queue: .main, options: options)");
  });

  test("the restore key only under the bluetooth-central check", () => {
    expect(count(allSwift, "CBCentralManagerOptionRestoreIdentifierKey")).toBe(1);
    expect(hub).toMatch(
      /if Self\.backgroundDeclared \{\s*options\[CBCentralManagerOptionRestoreIdentifierKey\] = Self\.restoreIdentifier\s*\}/,
    );
    expect(hub).toMatch(
      /Bundle\.main\.object\(forInfoDictionaryKey: "UIBackgroundModes"\) as\? \[String\]\s*return modes\?\.contains\("bluetooth-central"\) == true/,
    );
    expect(count(hub, "static let restoreIdentifier =")).toBe(1);
  });

  test("the AppDelegate subscriber returns early under the same check", () => {
    const sub = code(read(IOS, "TentacleSensorsAppDelegate.swift"));
    expect(sub).toMatch(
      /didFinishLaunchingWithOptions[\s\S]*?\{\s*guard SensorHub\.backgroundDeclared else \{ return true \}/,
    );
    // The hub's own launch path checks it too.
    expect(hub).toMatch(
      /func launch\(\) \{\s*dispatchPrecondition\(condition: \.onQueue\(\.main\)\)\s*guard Self\.backgroundDeclared else \{ return \}/,
    );
  });

  test("no system power alert", () => {
    expect(hub).toContain("CBCentralManagerOptionShowPowerAlertKey: false");
  });
});

describe("scan and drivers", () => {
  test("the scan passes the 0x180D filter, never nil", () => {
    const hub = code(read(IOS, "SensorHub.swift"));
    expect(hub).toContain("scanForPeripherals(withServices: HrsDriver.scanServices");
    expect(hub).not.toMatch(/scanForPeripherals\(withServices: nil/);
    const hrs = code(read(IOS, "HrsDriver.swift"));
    expect(hrs).toContain('static let heartRateService = CBUUID(string: "180D")');
    expect(hrs).toContain("static var scanServices: [CBUUID] { [heartRateService] }");
  });

  test("no Polar outside driver files (device-agnostic)", () => {
    const outside = [
      ...swift.filter((p) => !/Driver\.swift$/.test(p)),
      ...files(join(APP, "src"), /^sensor-.*\.ts$/),
      join(MOD, "app.plugin.js"),
    ];
    const hits = outside.filter((p) => /polar/i.test(code(read(p))));
    expect(hits.map(rel)).toEqual([]);
  });

  test("the plugin adds no audio or location key", () => {
    const plugin = code(read(MOD, "app.plugin.js"));
    expect(plugin).not.toContain('"audio"');
    expect(plugin).not.toMatch(/location/i);
  });
});

describe("threading: the main queue owns the hub (F-S4-14)", () => {
  const glue = code(read(IOS, "TentacleSensorsModule.swift"));
  const source = read(IOS, "SensorHub.swift");
  // The class body only (the sink protocol above it declares requirements, no bodies).
  const hub = source.slice(source.indexOf("final class SensorHub"));

  test("every AsyncFunction runs on the main queue; no synchronous Function", () => {
    const fns = count(glue, "AsyncFunction(");
    expect(fns).toBe(7); // S4's six + S5's `protect`
    expect(count(glue, "}.runOnQueue(.main)")).toBe(fns);
    expect(glue).not.toMatch(/(?<!Async)Function\(/);
  });

  test("every non-private SensorHub method begins with dispatchPrecondition", () => {
    const lines = hub.split("\n");
    const offenders: string[] = [];
    let checked = 0;
    lines.forEach((line, i) => {
      if (!/^\s+func /.test(line)) return;
      // The body starts after the line that ends the signature with `{`.
      let j = i;
      while (j < lines.length && !/\{\s*$/.test(lines[j] ?? "")) j++;
      const first = (lines[j + 1] ?? "").trim();
      checked++;
      if (first !== "dispatchPrecondition(condition: .onQueue(.main))") offenders.push(line.trim());
    });
    expect(checked).toBeGreaterThanOrEqual(15);
    expect(offenders).toEqual([]);
  });
});

/**
 * Review — S4, findings 1–3, the native half (the bridge half is in
 * `sensor-bridge.test.ts`). Mutations seen red (Execution — S4 round 2): drop
 * `jsReady` from the flush guard; drop the `seq` from the snapshot; let a
 * foreground re-run `start()` on a notifying driver.
 */
describe("start-up order and link truth (Review — S4)", () => {
  const hub = code(read(IOS, "SensorHub.swift"));
  const glue = code(read(IOS, "TentacleSensorsModule.swift"));

  test("no batch is flushed to JS before JS took its first snapshot (finding 1)", () => {
    expect(hub).toContain("guard observing, jsReady, sink != nil else { return }");
    expect(glue).toContain("SensorHub.shared.snapshot(ask: ask, forJS: true)");
    expect(hub).toMatch(/if forJS \{ jsReady = true \}/);
  });

  test("the snapshot carries the event seq and each paired sensor's link (finding 2)", () => {
    expect(hub).toMatch(/"seq": eventSeq,/);
    expect(hub).toMatch(/"paired": pairedRecords\(\)\.map \{ record in/);
    expect(hub).toContain('json["link"] = linkJSON(record.id)');
    // Every emitted event takes the next seq, listened to or not.
    expect(hub).toMatch(
      /private func emit\(_ name: String, _ body: \[String: Any\]\) \{\s*eventSeq \+= 1/,
    );
  });

  test("a restored, still-connected peripheral reports connected (finding 2a)", () => {
    expect(hub).toMatch(
      /if !linkUp\.contains\(record\.id\) \{\s*linkUp\.insert\(record\.id\)\s*emitLink\(driver\.sensor, "connected"\)\s*driver\.start\(\)/,
    );
  });

  test("a foreground skips start() on a driver that already streams (finding 3)", () => {
    expect(hub).toMatch(/\} else if !driver\.notifying \{\s*driver\.start\(\)\s*\}/);
    expect(code(read(IOS, "HrsDriver.swift"))).toContain("var notifying: Bool {");
  });
});

// ── S5 (docs/feat/mobile-sensors.md, Implementation — S5): source pins ──────
// Mutations, each applied once and seen red (Execution — S5):
// - add `com.apple.developer.default-data-protection: NSFileProtectionComplete`
//   to app.json → "app.json sets no default data protection";
// - pass `diagnoserFor(id)` to the sensor link → "never the main diagnoser".
describe("S5: the sensor link is session-less and separate", () => {
  const SRC = join(APP, "src");
  const link = code(read(SRC, "sensor-link.ts"));
  const shell = code(read(SRC, "sensor-recorder-expo.ts"));

  test("SensorLink has no `client` and sensor-link.ts names no session method", () => {
    const iface = link.slice(link.indexOf("export interface SensorLink {"));
    const body = iface.slice(0, iface.indexOf("\n}"));
    expect(body).not.toMatch(/\bclient\b/);
    expect(link).not.toMatch(/attachSession|openSession|newSession|session\//);
  });

  test("never the main diagnoser: sensor-link.ts and the shell never call diagnoserFor", () => {
    expect(link).not.toContain("diagnoserFor");
    expect(shell).not.toContain("diagnoserFor");
    const app = code(read(APP, "App.tsx"));
    const sensors = app.slice(app.indexOf("const SENSORS = createAppSensorRecorder("));
    expect(sensors.slice(0, sensors.indexOf("});"))).not.toContain("diagnoserFor");
  });

  test("open order: holdWhile( before suspend( in openSensorLink", () => {
    const open = link.slice(link.indexOf("export async function openSensorLink("));
    const hold = open.indexOf("holdWhile()");
    const suspend = open.indexOf("suspend()");
    expect(hold).toBeGreaterThan(-1);
    expect(suspend).toBeGreaterThan(hold);
  });

  test("only sensor-recorder-expo.ts binds the runtime and the native port", () => {
    const offenders = files(SRC, /\.tsx?$/)
      .concat([join(APP, "App.tsx")])
      .filter((p) => !p.endsWith("sensor-recorder-expo.ts"))
      .filter((p) => {
        const text = read(p);
        return (
          /from "\.\/(src\/)?sensor-native-expo\.ts"/.test(text) ||
          /createSensorRecorder\(/.test(code(text))
        );
      })
      .filter((p) => !p.endsWith("sensor-recorder.ts"))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  test("app.json sets no default data protection (the class-C default stays)", () => {
    const appJson = JSON.parse(read(APP, "app.json")) as {
      expo: { ios?: { entitlements?: Record<string, unknown> } };
    };
    // A key list, not `toHaveProperty`: that reads the dots as a path (vacuous).
    expect(Object.keys(appJson.expo.ios?.entitlements ?? {})).not.toContain(
      "com.apple.developer.default-data-protection",
    );
    expect(read(APP, "app.json")).not.toContain("default-data-protection");
  });

  test("protect sets completeUntilFirstUserAuthentication and the backup exclusion", () => {
    const glue = code(read(IOS, "TentacleSensorsModule.swift"));
    const protect = glue.slice(glue.indexOf('AsyncFunction("protect")'));
    expect(protect).toContain(".completeUntilFirstUserAuthentication");
    expect(protect).toContain("isExcludedFromBackup = true");
  });

  // Review — S5 (second reviewer), finding 1: a file call on a missing path
  // must never create a DIRECTORY under the file's name.
  test("protect creates a directory only when asked (the sensors/ call), never for a file", () => {
    const glue = code(read(IOS, "TentacleSensorsModule.swift"));
    const protect = glue.slice(glue.indexOf('AsyncFunction("protect")'), glue.indexOf("OnCreate"));
    expect(protect).toContain("(uri: String, createDirectory: Bool)");
    const guard = protect.indexOf("guard createDirectory else");
    expect(guard).toBeGreaterThan(-1);
    expect(protect.indexOf("fm.createDirectory(")).toBeGreaterThan(guard);
    expect(code(read(APP, "src", "sensor-native-expo.ts"))).toContain(
      "native.protect(uri, o.createDirectory)",
    );
  });
});
