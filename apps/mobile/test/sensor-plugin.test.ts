/**
 * The tentacle-sensors config plugin (docs/feat/mobile-sensors.md,
 * Implementation — S4, Design 4, F-S4-1): the single writer of the Bluetooth
 * usage string and of the `bluetooth-central` background mode, which it APPENDS
 * (P2b's `audio` will share the array) and writes only behind the App Review gate.
 *
 * Mutations, each applied once and seen red (Execution — S4):
 * - assign `UIBackgroundModes = ["bluetooth-central"]` → "keeps audio, in order";
 * - ignore the gate → "gate closed: no background mode".
 */
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const APP = join(import.meta.dir, "..");
const SENSORS_DEV = "TENTACLE_SENSORS_DEV";
const PATH = "./modules/tentacle-sensors/app.plugin.js";

type Plist = Record<string, unknown>;
type Config = { ios?: { infoPlist?: Plist } };
const mod = (await import(join(APP, PATH))) as {
  default: (c: Config) => Config;
  SENSORS_SHIPPABLE: boolean;
  BLUETOOTH_USAGE: string;
};
const plugin = mod.default;
const run = (infoPlist?: Plist): Plist =>
  plugin(infoPlist === undefined ? {} : { ios: { infoPlist } }).ios?.infoPlist ?? {};

afterEach(() => {
  delete process.env[SENSORS_DEV];
});

describe("the App Review gate (F-S4-1)", () => {
  test("SENSORS_SHIPPABLE is false until S6 flips it (a visible diff of this line)", () => {
    expect(mod.SENSORS_SHIPPABLE).toBe(false);
  });

  test("gate closed: no background mode, the usage string is still written", () => {
    const out = run();
    expect(out.UIBackgroundModes).toBeUndefined();
    expect(out.NSBluetoothAlwaysUsageDescription).toBe(mod.BLUETOOTH_USAGE);
    expect(String(out.NSBluetoothAlwaysUsageDescription)).toContain(
      "also while the iPhone is locked",
    );
    // A closed gate also leaves another writer's modes alone.
    expect(run({ UIBackgroundModes: ["audio"] }).UIBackgroundModes).toEqual(["audio"]);
  });

  test("TENTACLE_SENSORS_DEV=1 opens it", () => {
    process.env[SENSORS_DEV] = "1";
    expect(run().UIBackgroundModes).toEqual(["bluetooth-central"]);
  });

  test("any other value keeps it closed", () => {
    process.env[SENSORS_DEV] = "true";
    expect(run().UIBackgroundModes).toBeUndefined();
  });
});

describe("the key list (gate open)", () => {
  test("on {} ⇒ [bluetooth-central]", () => {
    process.env[SENSORS_DEV] = "1";
    expect(run({}).UIBackgroundModes).toEqual(["bluetooth-central"]);
  });

  test("keeps audio, in order (P2b's future entry)", () => {
    process.env[SENSORS_DEV] = "1";
    expect(run({ UIBackgroundModes: ["audio"] }).UIBackgroundModes).toEqual([
      "audio",
      "bluetooth-central",
    ]);
  });

  test("run twice ⇒ no duplicate; other keys kept", () => {
    process.env[SENSORS_DEV] = "1";
    const once = run({ Keep: 1, UIBackgroundModes: ["audio"] });
    const twice = run(once);
    expect(twice.UIBackgroundModes).toEqual(["audio", "bluetooth-central"]);
    expect(twice.Keep).toBe(1);
  });

  test("never peripheral, location or the pre-iOS-13 key", () => {
    process.env[SENSORS_DEV] = "1";
    const out = run({});
    expect(out.UIBackgroundModes).not.toContain("bluetooth-peripheral");
    expect(out.UIBackgroundModes).not.toContain("location");
    expect(out.NSBluetoothPeripheralUsageDescription).toBeUndefined();
  });
});

describe("registration", () => {
  const config = JSON.parse(readFileSync(join(APP, "app.json"), "utf8")) as {
    expo: { plugins: readonly unknown[]; ios: { infoPlist: Plist } };
  };

  test("the plugin is registered in app.json, after the speech plugin", () => {
    const plugins = config.expo.plugins;
    expect(plugins).toContain(PATH);
    expect(plugins.indexOf(PATH)).toBeGreaterThan(
      plugins.indexOf("./modules/tentacle-speech/app.plugin.js"),
    );
  });

  test("app.json itself writes no Bluetooth key (the plugin is the single writer)", () => {
    expect(config.expo.ios.infoPlist.NSBluetoothAlwaysUsageDescription).toBeUndefined();
    expect(config.expo.ios.infoPlist.UIBackgroundModes).toBeUndefined();
  });

  test("expo-notifications adds no background mode", () => {
    const entry = config.expo.plugins.find(
      (p) => Array.isArray(p) && p[0] === "expo-notifications",
    );
    expect(
      Array.isArray(entry)
        ? (entry[1] as { enableBackgroundRemoteNotifications?: boolean })
        : undefined,
    ).toMatchObject({
      enableBackgroundRemoteNotifications: false,
    });
  });
});
