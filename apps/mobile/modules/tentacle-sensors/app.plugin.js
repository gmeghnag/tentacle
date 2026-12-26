// The tentacle-sensors config plugin (docs/feat/mobile-sensors.md, Implementation
// — S4, Design 4): the SINGLE writer of `NSBluetoothAlwaysUsageDescription` and of
// the `bluetooth-central` entry of `UIBackgroundModes`.
//
// `UIBackgroundModes` is shared (voice-conversation P2b will add `audio` from the
// speech plugin), so this plugin APPENDS its entry, de-duplicates, and keeps every
// other entry and its order. It never assigns the array.
//
// The App Review gate (F-S4-1): a background mode needs the user-visible feature
// that uses it, which is S6. So `bluetooth-central` is written only when
// `SENSORS_SHIPPABLE` is true (S6 flips it, in the commit that adds the Settings
// section) or the prebuild sets `TENTACLE_SENSORS_DEV=1` (the dev build for the
// device checks). The usage string is written always: the binary links
// CoreBluetooth, and a missing purpose string is an upload rejection (ITMS-90683).
const SENSORS_SHIPPABLE = false;

const BLUETOOTH_USAGE =
  "tentacle connects to your heart-rate strap to record your workout, also while the iPhone is locked";

const BACKGROUND_MODE = "bluetooth-central";

function backgroundEnabled() {
  return SENSORS_SHIPPABLE || process.env.TENTACLE_SENSORS_DEV === "1";
}

function withTentacleSensors(config) {
  config.ios = config.ios ?? {};
  const plist = { ...(config.ios.infoPlist ?? {}) };
  plist.NSBluetoothAlwaysUsageDescription = BLUETOOTH_USAGE;
  if (backgroundEnabled()) {
    const modes = Array.isArray(plist.UIBackgroundModes) ? plist.UIBackgroundModes : [];
    plist.UIBackgroundModes = modes.includes(BACKGROUND_MODE)
      ? [...modes]
      : [...modes, BACKGROUND_MODE];
  }
  config.ios.infoPlist = plist;
  return config;
}

module.exports = withTentacleSensors;
module.exports.SENSORS_SHIPPABLE = SENSORS_SHIPPABLE;
module.exports.BLUETOOTH_USAGE = BLUETOOTH_USAGE;
